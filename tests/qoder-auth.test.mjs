import { test } from "node:test"
import assert from "node:assert/strict"
import {
  canonicalizeFields,
  findSat,
  getSatToken,
  invalidateSatToken,
  satExpiresAt,
} from "../lib/qoder-auth.mjs"

const FAR_FUTURE = Math.floor(Date.now() / 1000) + 86_400

function b64url(value) {
  return Buffer.from(JSON.stringify(value)).toString("base64url")
}

function makeSat(exp = FAR_FUTURE) {
  return `sat-${b64url({ alg: "none", typ: "JWT" })}.${b64url({
    iss: "qoder",
    scope: "chat.completions models.read",
    exp,
  })}.signature`
}

function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  })
}

function entry(lid = "12345678901") {
  return { token: "v4-token-value", payload: { lid, exp: FAR_FUTURE }, expiresAt: FAR_FUTURE * 1000 }
}

test("canonicalizeFields 按 key 升序拼接，跳过空值", () => {
  assert.equal(
    canonicalizeFields({ b: "2", a: "1", empty: "", nil: null, skipped: undefined }),
    "a=1&b=2",
  )
})

test("findSat 在嵌套响应里找 sat- 前缀", () => {
  assert.equal(findSat({ data: { token: "sat-abc" } }), "sat-abc")
  assert.equal(findSat({ a: [{ b: "nope" }, { c: "sat-xyz" }] }), "sat-xyz")
  assert.equal(findSat({ token: "plain" }), null)
})

test("satExpiresAt 从第一段带 sat- 前缀的 JWT 里读 exp", () => {
  const sat = makeSat(1_800_000_000)
  assert.equal(satExpiresAt(sat), 1_800_000_000_000)
  assert.equal(satExpiresAt("sat-not-a-jwt"), 0)
})

test("getSatToken 用 v4 token + 原生签名换 sat，字段与请求头正确", async () => {
  invalidateSatToken()
  const sat = makeSat()
  let captured
  let canonical

  const result = await getSatToken({
    readToken: async () => entry("12345678901"),
    readSignature: async (value) => {
      canonical = value
      return "native-signature"
    },
    fetchImpl: async (url, init) => {
      captured = { url: String(url), init }
      return jsonResponse({ code: 10000, data: { access_token: sat } })
    },
  })

  assert.equal(result, sat)
  assert.equal(captured.url, "https://laa.lenovomm.com/xiaotian/api/m/ai/token/out/v2/qoder")
  assert.equal(captured.init.method, "POST")
  assert.equal(captured.init.headers.Authorization, "Bearer v4-token-value")
  assert.equal(captured.init.headers.Origin, "https://tianxi.cn")

  const body = JSON.parse(captured.init.body)
  assert.equal(body.positionId, "25")
  assert.equal(body.appId, "1278838902960768")
  assert.equal(body.lenovoId, "12345678901")
  assert.equal(body.sign_type, "RSA2")
  assert.equal(body.sign, "native-signature")
  assert.equal(typeof body.timestamp, "string")
  assert.equal(body.nonce.length, 10)

  assert.match(
    canonical,
    /^appId=1278838902960768&lenovoId=12345678901&nonce=[A-Z2-9]+&positionId=25&sign_type=RSA2&timestamp=\d+$/,
  )
  assert.ok(!canonical.includes("sign="))
})

test("getSatToken 按 exp 缓存：第二次不再读 token / 签名 / 网络", async () => {
  invalidateSatToken()
  let tokenReads = 0
  let signatureReads = 0
  let fetches = 0
  const sat = makeSat()

  const options = {
    readToken: async () => {
      tokenReads += 1
      return entry()
    },
    readSignature: async () => {
      signatureReads += 1
      return "sig"
    },
    fetchImpl: async () => {
      fetches += 1
      return jsonResponse({ data: { sat } })
    },
  }

  assert.equal(await getSatToken(options), sat)
  assert.equal(await getSatToken(options), sat)
  assert.equal(tokenReads, 1)
  assert.equal(signatureReads, 1)
  assert.equal(fetches, 1)
})

test("invalidateSatToken 清缓存，下一次重新交换", async () => {
  invalidateSatToken()
  let fetches = 0
  const options = {
    readToken: async () => entry(),
    readSignature: async () => "sig",
    fetchImpl: async () => {
      fetches += 1
      return jsonResponse({ data: { sat: makeSat() } })
    },
  }

  await getSatToken(options)
  invalidateSatToken()
  await getSatToken(options)
  assert.equal(fetches, 2)
})

test("读不到 v4 token 时抛 SAT_UNAVAILABLE，消息固定", async () => {
  invalidateSatToken()
  await assert.rejects(
    () => getSatToken({
      readToken: async () => {
        const error = new Error("native failed")
        error.code = "NATIVE_UNAVAILABLE"
        throw error
      },
      readSignature: async () => "sig",
      fetchImpl: async () => jsonResponse({}),
    }),
    (error) => {
      assert.equal(error.code, "SAT_UNAVAILABLE")
      assert.equal(error.message, "未检测到已登录的天禧客户端")
      return true
    },
  )
})

test("响应里没有 sat-token 时抛 SAT_UNAVAILABLE，且不泄露 token 明文", async () => {
  invalidateSatToken()
  const secret = "v4-token-value"
  await assert.rejects(
    () => getSatToken({
      readToken: async () => entry(),
      readSignature: async () => "sig",
      fetchImpl: async () => jsonResponse({ code: 10000, data: {} }),
    }),
    (error) => {
      assert.equal(error.code, "SAT_UNAVAILABLE")
      assert.ok(!error.message.includes(secret))
      return true
    },
  )
})

test("single-flight：并发调用只交换一次", async () => {
  invalidateSatToken()
  let fetches = 0
  const options = {
    readToken: async () => entry(),
    readSignature: async () => "sig",
    fetchImpl: async () => {
      fetches += 1
      await new Promise((resolve) => setTimeout(resolve, 5))
      return jsonResponse({ data: { sat: makeSat() } })
    },
  }

  const [a, b] = await Promise.all([getSatToken(options), getSatToken(options)])
  assert.equal(a, b)
  assert.equal(fetches, 1)
})
