import { spawn } from "node:child_process"
import { fileURLToPath } from "node:url"

// 本机原生读取器：只读天禧客户端，不修改安装目录。
// 脚本会轮询登录状态约 10 秒，然后取 v4 token；总耗时约 10-15 秒。
const SCRIPT_PATH = fileURLToPath(new URL("../scripts/probe/native-token.ps1", import.meta.url))
// 对外固定文案：不携带 stdout/stderr 原文，避免把 token 泄露到错误信息里。
const NATIVE_MESSAGE = "未检测到已登录的天禧客户端"
const CACHE_SKEW_MS = 60_000
const DEFAULT_TIMEOUT_MS = 30_000

function nativeUnavailable() {
  const error = new Error(NATIVE_MESSAGE)
  error.code = "NATIVE_UNAVAILABLE"
  return error
}

// 从脚本输出里取一行 KEY=value；找不到返回空串。
function extract(stdout, name) {
  const match = new RegExp(`^${name}=(.+)$`, "m").exec(String(stdout ?? ""))
  return match ? match[1].trim() : ""
}

/**
 * 跑一次 native-token.ps1，返回 stdout。
 * 失败、超时、进程异常统一转成 NATIVE_UNAVAILABLE，绝不把输出原文带进 error。
 */
function runNativeScript(args, { spawnImpl = spawn, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    let child
    try {
      child = spawnImpl(
        "powershell",
        ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", SCRIPT_PATH, ...args],
        { windowsHide: true },
      )
    } catch {
      reject(nativeUnavailable())
      return
    }

    let stdout = ""
    let settled = false

    function finish(callback, value) {
      if (settled) return
      settled = true
      clearTimeout(timer)
      callback(value)
    }

    const timer = setTimeout(() => {
      try {
        child.kill?.()
      } catch {
        // 杀进程失败不影响拒绝结果
      }
      finish(reject, nativeUnavailable())
    }, timeoutMs)
    timer.unref?.()

    child.stdout?.on("data", (chunk) => {
      stdout += String(chunk)
    })
    // 只消费 stderr，不保存内容：脚本异常时可能带出 token 片段。
    child.stderr?.on("data", () => {})
    child.on("error", () => finish(reject, nativeUnavailable()))
    child.on("close", () => finish(resolve, stdout))
  })
}

// JWT 第二段是 base64url JSON；解析失败按原生不可用处理，避免把坏数据当凭证用。
function decodePayload(token) {
  const parts = String(token).split(".")
  if (parts.length < 2) throw nativeUnavailable()
  try {
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"))
    if (!payload || typeof payload !== "object") throw new Error("payload")
    return payload
  } catch {
    throw nativeUnavailable()
  }
}

// 模块级缓存：token 是账号级的，与请求无关；同一时刻并发只读一次客户端。
const tokenState = { entry: null, inflight: null, generation: 0 }

// 401 后强制丢弃缓存，下一次 readNativeToken 会重新打开客户端读取。
export function invalidateNativeToken() {
  tokenState.entry = null
  tokenState.inflight = null
  tokenState.generation += 1
}

/**
 * 读取本机已登录账号的 v4 token。
 * - 成功：{ token, payload, expiresAt }
 * - 按 JWT 的 exp 缓存，提前 60 秒视为过期
 * - 同一时刻并发只跑一次原生脚本（single-flight）
 * - 未安装/未登录/初始化失败/超时：抛 NATIVE_UNAVAILABLE，message 固定
 */
export function readNativeToken({ spawnImpl, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const now = Date.now()
  if (tokenState.entry && now < tokenState.entry.expiresAt - CACHE_SKEW_MS) {
    return Promise.resolve(tokenState.entry)
  }
  if (tokenState.inflight) return tokenState.inflight

  const generation = tokenState.generation
  const task = (async () => {
    const stdout = await runNativeScript(["-EmitToken"], { spawnImpl, timeoutMs })
    const token = extract(stdout, "TOKEN_EMIT")
    if (!token) throw nativeUnavailable()

    const payload = decodePayload(token)
    const exp = Number(payload.exp)
    const expiresAt = Number.isFinite(exp) && exp > 0 ? exp * 1000 : 0
    const entry = { token, payload, expiresAt }

    // 没有 exp 的票不缓存，避免把过期凭证一直留在内存里。
    // 期间被 invalidate 过就不再写回，避免旧的读取结果覆盖新状态。
    if (expiresAt > Date.now() && generation === tokenState.generation) {
      tokenState.entry = entry
    }
    return entry
  })()

  tokenState.inflight = task
  const clear = () => {
    if (tokenState.inflight === task) tokenState.inflight = null
  }
  task.then(clear, clear)
  return task
}

/**
 * 用原生 RSA 私钥签一段待签串。
 * 每次调用都需要重新签名（含 nonce/timestamp），因此不缓存。
 * 这里不传 -EmitToken：只需要 SIGN_EMIT，避免 token 出现在 stdout。
 */
export async function readNativeSignature(canonical, { spawnImpl, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const stdout = await runNativeScript(
    ["-Canonical", String(canonical)],
    { spawnImpl, timeoutMs },
  )
  const signature = extract(stdout, "SIGN_EMIT")
  if (!signature) throw nativeUnavailable()
  return signature
}
