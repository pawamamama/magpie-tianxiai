import { test } from "node:test"
import assert from "node:assert/strict"
import { TianxiAuthPlugin, default as defaultExport } from "../index.mjs"
import { staticEntries } from "../lib/qoder-models.mjs"
import { VPC_BASE } from "../lib/qoder-models.mjs"

const NATIVE_MESSAGE = "未检测到已登录的天禧客户端"

function nativeToken(token = "native-token") {
  return {
    token,
    payload: { lid: "12345678901", exp: Math.floor(Date.now() / 1000) + 3600 },
    expiresAt: Date.now() + 3_600_000,
  }
}

function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  })
}

function chatRequest(overrides = {}) {
  return {
    method: "POST",
    body: JSON.stringify({
      model: "mmodel",
      stream: true,
      messages: [{ role: "user", content: "hi" }],
      ...overrides,
    }),
  }
}

test("导出契约：具名与默认导出都是可调用的插件工厂", async () => {
  assert.equal(typeof TianxiAuthPlugin, "function")
  assert.equal(typeof defaultExport, "function")

  const plugin = await TianxiAuthPlugin()
  assert.equal(typeof plugin.config, "function")
  assert.equal(plugin.provider?.id, "tianxiai")
  assert.equal(typeof plugin.provider?.models, "function")
  assert.equal(plugin.auth?.provider, "tianxiai")
  assert.equal(plugin.auth?.methods?.length, 1)
  assert.equal(plugin.auth.methods[0].type, "api")
  assert.equal(typeof plugin.auth.loader, "function")
  assert.equal(typeof plugin.auth.refresh, "function")
  assert.equal(typeof plugin.auth.usage, "function")
})

test("config() 默认写入 OpenAI 兼容 provider 与 14 个模型快照", async () => {
  const plugin = await TianxiAuthPlugin()
  const config = {}

  await plugin.config(config)

  const provider = config.provider.tianxiai
  assert.equal(provider.name, "联想天禧")
  assert.equal(provider.npm, "@ai-sdk/openai-compatible")
  assert.equal(provider.api, VPC_BASE)
  assert.equal(Object.keys(provider.models).length, 14)
  assert.equal(provider.models.mmodel.name, "MiniMax-M3.1-Flash")
  assert.equal(provider.models.mmodel.tool_call, true)
  assert.deepEqual(provider.models.mmodel.limit, { context: 1_000_000, output: 32_000 })
})

test("config() 不覆盖用户已有字段，但补齐默认模型", async () => {
  const plugin = await TianxiAuthPlugin()
  const config = {
    provider: {
      tianxiai: {
        name: "用户自定义名称",
        npm: "user-package",
        api: "https://user.example/v1",
        patience: 10,
        models: { custom: { id: "custom", name: "自定义" } },
      },
    },
  }

  await plugin.config(config)

  const provider = config.provider.tianxiai
  assert.equal(provider.name, "用户自定义名称")
  assert.equal(provider.npm, "user-package")
  assert.equal(provider.api, "https://user.example/v1")
  assert.equal(provider.patience, 10)
  assert.ok(provider.models.mmodel)
  assert.deepEqual(provider.models.custom, { id: "custom", name: "自定义" })
})

test("provider.models 未登录时回退 14 个静态模型", async () => {
  const plugin = await TianxiAuthPlugin()
  const models = await plugin.provider.models({}, {})
  assert.equal(Object.keys(models).length, 14)
  assert.equal(models.mmodel.capabilities.toolcall, true)
  assert.equal(models.mmodel.limit.output, 32_000)
})

test("provider.models 登录后用实时列表", async () => {
  const entry = { ...staticEntries()[0], key: "live-model", name: "Live", context: 1234 }
  const plugin = await TianxiAuthPlugin({
    getSatToken: async () => "sat",
    fetchVpcEntries: async () => [entry],
  })
  const models = await plugin.provider.models({}, { auth: {} })
  assert.deepEqual(Object.keys(models), ["live-model"])
  assert.equal(models["live-model"].limit.context, 1234)
})

test("provider.models 实时列表失败时回退静态表", async () => {
  const plugin = await TianxiAuthPlugin({
    getSatToken: async () => {
      throw Object.assign(new Error("no sat"), { code: "SAT_UNAVAILABLE" })
    },
    fetchVpcEntries: async () => {
      throw new Error("network")
    },
  })
  const models = await plugin.provider.models({}, { auth: {} })
  assert.equal(Object.keys(models).length, 14)
})

test("auth.methods 只剩本机客户端一种登录方式", async () => {
  const plugin = await TianxiAuthPlugin()
  const method = plugin.auth.methods[0]
  assert.equal(method.type, "api")
  assert.equal(method.label, "使用本机天禧客户端（需已登录）")
  assert.equal(method.prompts.length, 1)
  assert.equal(method.prompts[0].key, "local")
  for (const good of ["local", "LOCAL", "  Local  "]) {
    assert.equal(method.prompts[0].validate(good), undefined)
  }
  for (const bad of ["", "guest", "loginid", undefined, null]) {
    assert.equal(typeof method.prompts[0].validate(bad), "string")
  }
})

test("auth.refresh 返回 undefined：凭证由 loader 每次从本机客户端取", async () => {
  const plugin = await TianxiAuthPlugin()
  assert.equal(await plugin.auth.refresh({ key: "local" }), undefined)
})

test("auth.loader 返回真实 VPC baseURL 与 fetch", async () => {
  const plugin = await TianxiAuthPlugin({ getSatToken: async () => "sat" })
  const loaded = await plugin.auth.loader(async () => ({}))
  assert.equal(loaded.baseURL, VPC_BASE)
  assert.equal(loaded.apiKey, "tianxiai")
  assert.equal(typeof loaded.fetch, "function")
})

test("未登录时 loader.fetch 返回 401，不回落游客", async () => {
  const plugin = await TianxiAuthPlugin()
  const loaded = await plugin.auth.loader(async () => undefined)

  const response = await loaded.fetch(`${VPC_BASE}/chat/completions`, chatRequest())
  assert.equal(response.status, 401)
  const payload = await response.json()
  assert.equal(payload.error.type, "authentication_error")
  assert.equal(payload.error.message, NATIVE_MESSAGE)
})

test("sat 读取失败时 loader.fetch 返回 401，消息固定且不含原始错误", async () => {
  const secret = "SECRET_TOKEN_SHOULD_NOT_LEAK"
  const plugin = await TianxiAuthPlugin({
    getSatToken: async () => {
      throw Object.assign(new Error(`failed: ${secret}`), { code: "SAT_UNAVAILABLE" })
    },
  })
  const loaded = await plugin.auth.loader(async () => ({}))
  const response = await loaded.fetch(`${VPC_BASE}/chat/completions`, chatRequest())

  assert.equal(response.status, 401)
  const payload = await response.json()
  assert.equal(payload.error.message, NATIVE_MESSAGE)
  assert.ok(!payload.error.message.includes(secret))
})

test("loader.fetch 只处理 POST /chat/completions", async () => {
  const plugin = await TianxiAuthPlugin({ getSatToken: async () => "sat" })
  const loaded = await plugin.auth.loader(async () => ({}))

  const wrongMethod = await loaded.fetch(`${VPC_BASE}/chat/completions`, { method: "GET" })
  assert.equal(wrongMethod.status, 400)

  const wrongPath = await loaded.fetch(`${VPC_BASE}/messages`, { method: "POST", body: "{}" })
  assert.equal(wrongPath.status, 400)

  const badJson = await loaded.fetch(`${VPC_BASE}/chat/completions`, { method: "POST", body: "not json" })
  assert.equal(badJson.status, 400)
})

test("未知模型返回 400", async () => {
  const plugin = await TianxiAuthPlugin({
    getSatToken: async () => "sat",
    fetchVpcEntries: async () => [],
  })
  const loaded = await plugin.auth.loader(async () => ({}))
  const response = await loaded.fetch(
    `${VPC_BASE}/chat/completions`,
    chatRequest({ model: "does-not-exist" }),
  )
  assert.equal(response.status, 400)
  const payload = await response.json()
  assert.match(payload.error.message, /未知模型/)
})

test("auth.usage 用真实 token + 原生签名读能量", async () => {
  const captured = {}
  let signatureCanonical

  const plugin = await TianxiAuthPlugin({
    readNativeToken: async () => nativeToken("real-native-token"),
    readNativeSignature: async (canonical) => {
      signatureCanonical = canonical
      return "native-signature"
    },
    fetchImpl: async (url, init) => {
      captured.url = String(url)
      captured.headers = init.headers
      captured.body = JSON.parse(init.body)
      return jsonResponse({ code: 10000, data: { currPoints: 100, expirePoints: 20 } })
    },
  })

  const result = await plugin.auth.usage(async () => ({}))
  assert.deepEqual(result, { windows: [{ name: "能量", balance: 120, unit: "能量" }] })
  assert.equal(captured.url, "https://ai.lenovomm.com/ai-business-plat/api/v1/energyuser")
  assert.equal(captured.headers.Authorization, "Bearer real-native-token")
  assert.equal(captured.headers.Origin, "https://tianxi.cn")
  assert.equal(captured.body.sign, "native-signature")
  assert.equal(captured.body.appId, "1278838902960768")
  assert.match(
    signatureCanonical,
    /^appId=1278838902960768&nonce=.+&sign_type=RSA2&timestamp=.+&version=1\.0$/,
  )
  assert.ok(!signatureCanonical.includes("sign="))
})

test("auth.usage 缓存 60 秒", async () => {
  let tokenReads = 0
  let signatureReads = 0
  let fetches = 0

  const plugin = await TianxiAuthPlugin({
    readNativeToken: async () => {
      tokenReads += 1
      return nativeToken()
    },
    readNativeSignature: async () => {
      signatureReads += 1
      return "sig"
    },
    fetchImpl: async () => {
      fetches += 1
      return jsonResponse({ code: 10000, data: { currPoints: 1, expirePoints: 2 } })
    },
  })

  const first = await plugin.auth.usage(async () => ({}))
  const second = await plugin.auth.usage(async () => ({}))
  assert.deepEqual(first, second)
  assert.equal(tokenReads, 1)
  assert.equal(signatureReads, 1)
  assert.equal(fetches, 1)
})

test("auth.usage 失败时只返回固定文案", async () => {
  const secret = "SECRET_TOKEN_SHOULD_NOT_LEAK"
  const plugin = await TianxiAuthPlugin({
    readNativeToken: async () => nativeToken(),
    readNativeSignature: async () => "sig",
    fetchImpl: async () => jsonResponse({ code: 500, message: secret, data: null }),
  })
  const result = await plugin.auth.usage(async () => ({}))
  assert.deepEqual(result, { error: "读取天禧能量失败" })
  assert.ok(!JSON.stringify(result).includes(secret))
})

test("不实现 checkin：签到会改变账号状态，用户未要求", async () => {
  const plugin = await TianxiAuthPlugin()
  assert.equal(plugin.auth.checkin, undefined)
})
