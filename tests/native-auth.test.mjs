import { test } from "node:test"
import assert from "node:assert/strict"
import { EventEmitter } from "node:events"
import {
  invalidateNativeToken,
  readNativeSignature,
  readNativeToken,
} from "../lib/native-auth.mjs"

const FAR_FUTURE = 9_999_999_999

function base64url(value) {
  return Buffer.from(JSON.stringify(value)).toString("base64url")
}

function makeJwt(payload) {
  return `${base64url({ alg: "none", typ: "JWT" })}.${base64url(payload)}.sig`
}

function makeChild() {
  const child = new EventEmitter()
  child.stdout = new EventEmitter()
  child.stderr = new EventEmitter()
  child.kill = () => child.emit("close", 1)
  return child
}

// 每个 spawn 调用返回一个可控子进程；handler 在微任务里写输出并关闭。
function fakeSpawn(handler) {
  const calls = []
  const spawnImpl = (command, args) => {
    const child = makeChild()
    calls.push({ command, args, child })
    queueMicrotask(() => handler(child, args))
    return child
  }
  return { spawnImpl, calls }
}

test("readNativeToken 解析 TOKEN_EMIT，并用 powershell 调 native-token.ps1", async () => {
  invalidateNativeToken()
  const token = makeJwt({ lid: "user-1", exp: FAR_FUTURE })
  const { spawnImpl, calls } = fakeSpawn((child) => {
    child.stdout.emit("data", `OPEN=ok\nTOKEN_LEN=${token.length}\nTOKEN_EMIT=${token}\n`)
    child.emit("close", 0)
  })

  const entry = await readNativeToken({ spawnImpl })

  assert.equal(entry.token, token)
  assert.equal(entry.payload.lid, "user-1")
  assert.equal(entry.expiresAt, FAR_FUTURE * 1000)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].command, "powershell")
  assert.equal(calls[0].args[0], "-NoProfile")
  assert.ok(calls[0].args.includes("-EmitToken"))
  assert.ok(calls[0].args.some((arg) => String(arg).endsWith("native-token.ps1")))
})

test("readNativeToken 按 exp 缓存：未过期时第二次不再跑原生脚本", async () => {
  invalidateNativeToken()
  const token = makeJwt({ exp: FAR_FUTURE })
  let runs = 0
  const { spawnImpl } = fakeSpawn((child) => {
    runs += 1
    child.stdout.emit("data", `TOKEN_EMIT=${token}\n`)
    child.emit("close", 0)
  })

  const first = await readNativeToken({ spawnImpl })
  const second = await readNativeToken({ spawnImpl })

  assert.equal(runs, 1)
  assert.equal(first, second)
})

test("readNativeToken 在 exp 进入 60 秒保护窗口后重新读取", async () => {
  invalidateNativeToken()
  const soon = Math.floor(Date.now() / 1000) + 30
  const token = makeJwt({ exp: soon })
  let runs = 0
  const { spawnImpl } = fakeSpawn((child) => {
    runs += 1
    child.stdout.emit("data", `TOKEN_EMIT=${token}\n`)
    child.emit("close", 0)
  })

  await readNativeToken({ spawnImpl })
  await readNativeToken({ spawnImpl })

  assert.equal(runs, 2)
})

test("readNativeToken 同一时刻并发只跑一次原生脚本（single-flight）", async () => {
  invalidateNativeToken()
  const children = []
  const spawnImpl = () => {
    const child = makeChild()
    children.push(child)
    return child
  }
  const token = makeJwt({ exp: FAR_FUTURE })

  const first = readNativeToken({ spawnImpl })
  const second = readNativeToken({ spawnImpl })

  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(children.length, 1)

  children[0].stdout.emit("data", `TOKEN_EMIT=${token}\n`)
  children[0].emit("close", 0)

  const [a, b] = await Promise.all([first, second])
  assert.equal(a, b)
  assert.equal(a.token, token)
  assert.equal(children.length, 1)
})

test("readNativeToken 拿不到 TOKEN_EMIT 时抛 NATIVE_UNAVAILABLE，且消息不含 stdout/stderr", async () => {
  invalidateNativeToken()
  const secret = "SECRET_TOKEN_SHOULD_NOT_LEAK"
  const { spawnImpl } = fakeSpawn((child) => {
    child.stdout.emit("data", `OPEN=ok\nLOGIN_STATUS=0\nTOKEN=failed:${secret}\n`)
    child.stderr.emit("data", `stderr ${secret}\n`)
    child.emit("close", 0)
  })

  await assert.rejects(
    () => readNativeToken({ spawnImpl }),
    (error) => {
      assert.equal(error.code, "NATIVE_UNAVAILABLE")
      assert.equal(error.message, "未检测到已登录的天禧客户端")
      assert.ok(!error.message.includes(secret))
      assert.ok(!error.message.includes("LOGIN_STATUS"))
      return true
    },
  )
})

test("readNativeToken 对畸形 JWT 同样抛 NATIVE_UNAVAILABLE", async () => {
  invalidateNativeToken()
  const { spawnImpl } = fakeSpawn((child) => {
    child.stdout.emit("data", "TOKEN_EMIT=not-a-jwt\n")
    child.emit("close", 0)
  })

  await assert.rejects(
    () => readNativeToken({ spawnImpl }),
    (error) => error.code === "NATIVE_UNAVAILABLE",
  )
})

test("readNativeToken 超时抛 NATIVE_UNAVAILABLE", async () => {
  invalidateNativeToken()
  const spawnImpl = () => makeChild() // 永不关闭

  await assert.rejects(
    () => readNativeToken({ spawnImpl, timeoutMs: 10 }),
    (error) => {
      assert.equal(error.code, "NATIVE_UNAVAILABLE")
      assert.equal(error.message, "未检测到已登录的天禧客户端")
      return true
    },
  )
})

test("readNativeSignature 解析 SIGN_EMIT，并把待签串原样传给脚本", async () => {
  const canonical = "appId=1278838902960768&nonce=abc&sign_type=RSA2&timestamp=1&version=1.0"
  const { spawnImpl, calls } = fakeSpawn((child) => {
    child.stdout.emit("data", `TOKEN_LEN=784\nSIGN_EMIT=signed-value\n`)
    child.emit("close", 0)
  })

  const signature = await readNativeSignature(canonical, { spawnImpl })

  assert.equal(signature, "signed-value")
  assert.equal(calls.length, 1)
  // 签名路径不需要把 token 打到 stdout
  assert.ok(!calls[0].args.includes("-EmitToken"))
  assert.ok(calls[0].args.includes("-Canonical"))
  assert.equal(calls[0].args[calls[0].args.indexOf("-Canonical") + 1], canonical)
})

test("readNativeSignature 没有 SIGN_EMIT 时抛 NATIVE_UNAVAILABLE", async () => {
  const { spawnImpl } = fakeSpawn((child) => {
    child.stdout.emit("data", "SIGN_EMIT_FAILED\n")
    child.emit("close", 0)
  })

  await assert.rejects(
    () => readNativeSignature("a=1", { spawnImpl }),
    (error) => error.code === "NATIVE_UNAVAILABLE",
  )
})
