// v4 token -> Qoder sat-token 交换。
//
// 链路（2026-12-09 抓包确认）：
//   POST https://laa.lenovomm.com/xiaotian/api/m/ai/token/out/v2/qoder
//   headers: Content-Type: application/json; charset=utf-8
//            Origin: https://tianxi.cn
//            Authorization: Bearer <v4 token>
//   body:  { positionId:"25", appId:"1278838902960768", nonce, sign_type:"RSA2",
//            timestamp, lenovoId, sign }
//   sign 由天禧原生 RSA 私钥对「除 sign 外的字段按 key 升序拼接」签名。
//
// 返回体里找 `sat-...` 字符串；它的 exp 约 1 天。sat 是账号级凭证，
// 只缓存在内存里，绝不打印、绝不落盘。

const TOKEN_URL = "https://laa.lenovomm.com/xiaotian/api/m/ai/token/out/v2/qoder"
const POSITION_ID = "25"
const APP_ID = "1278838902960768"
const ORIGIN = "https://tianxi.cn"
const CACHE_SKEW_MS = 60_000
const DEFAULT_TTL_MS = 60 * 60 * 1000
const NONCE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"

function unavailable(message = "无法获取天禧 Qoder 凭证") {
  const error = new Error(message)
  error.code = "SAT_UNAVAILABLE"
  return error
}

/**
 * 天禧的待签串规则：key 升序，跳过 undefined/null/空串，其余原样拼接。
 * 只用于构造签名串，不含 sign 本身。
 * @param {Record<string, unknown>} obj
 * @returns {string}
 */
export function canonicalizeFields(obj = {}) {
  return Object.keys(obj)
    .sort()
    .filter((key) => {
      const value = obj[key]
      return value !== undefined && value !== null && value !== ""
    })
    .map((key) => `${key}=${obj[key]}`)
    .join("&")
}

function nonce() {
  return Array.from({ length: 10 }, () => NONCE_ALPHABET[Math.floor(Math.random() * NONCE_ALPHABET.length)]).join("")
}

/**
 * 从任意嵌套的响应里找 sat-token。
 * 优先 `/^sat-/`；个别网关会把 token 放在 access_token/token 字段，值里仍有 sat- 前缀。
 * @param {unknown} value
 * @returns {string|null}
 */
export function findSat(value) {
  if (typeof value === "string") return /^sat-/.test(value) ? value : null
  if (!value || typeof value !== "object") return null
  for (const child of Object.values(value)) {
    const found = findSat(child)
    if (found) return found
  }
  return null
}

/**
 * 从 sat token 里读 exp（毫秒）。sat 形如 `sat-<base64url>.<base64url>.<sig>`，
 * 第一段带前缀，逐段尝试 base64url 解码。读不到返回 0。
 * @param {string} sat
 * @returns {number}
 */
export function satExpiresAt(sat) {
  for (const part of String(sat ?? "").split(".").slice(0, 3)) {
    const cleaned = part.replace(/^sat-/, "")
    if (!cleaned) continue
    try {
      const payload = JSON.parse(Buffer.from(cleaned, "base64url").toString("utf8"))
      const exp = Number(payload?.exp)
      if (Number.isFinite(exp) && exp > 0) return exp * 1000
    } catch {
      // 不是 JWT 段就继续看下一段
    }
  }
  return 0
}

// 模块级缓存：sat 是账号级的，与具体请求无关。
const state = { entry: null, inflight: null, generation: 0 }

/** 401/403 后强制丢弃缓存，下一次调用会重新交换。 */
export function invalidateSatToken() {
  state.entry = null
  state.inflight = null
  state.generation += 1
}

function claimsOf(token) {
  const parts = String(token ?? "").split(".")
  if (parts.length < 2) return null
  try {
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"))
    return payload && typeof payload === "object" ? payload : null
  } catch {
    return null
  }
}

function lenovoIdOf(entry, token) {
  const fromEntry = String(entry?.payload?.lid ?? "")
  if (/^\d{6,20}$/.test(fromEntry)) return fromEntry
  const claims = claimsOf(token)
  const fromClaims = String(claims?.lid ?? "")
  if (/^\d{6,20}$/.test(fromClaims)) return fromClaims
  return ""
}

/**
 * 把本机 v4 token 换成 Qoder sat-token。
 *
 * @param {{
 *   readToken?: () => Promise<{token:string,payload?:object}|string>,
 *   readSignature?: (canonical:string) => Promise<string>,
 *   fetchImpl?: typeof fetch,
 *   now?: () => number,
 * }} [options]
 * @returns {Promise<string>} sat-token；失败抛 SAT_UNAVAILABLE（消息固定，不含 token）
 */
export function getSatToken({
  readToken,
  readSignature,
  fetchImpl = globalThis.fetch,
  now = () => Date.now(),
} = {}) {
  const at = now()
  if (state.entry && at < state.entry.expiresAt - CACHE_SKEW_MS) {
    return Promise.resolve(state.entry.sat)
  }
  if (state.inflight) return state.inflight
  if (typeof readToken !== "function" || typeof readSignature !== "function") {
    return Promise.reject(unavailable())
  }

  const generation = state.generation
  const task = (async () => {
    let entry
    try {
      entry = await readToken()
    } catch {
      throw unavailable("未检测到已登录的天禧客户端")
    }
    const token = typeof entry === "string" ? entry : entry?.token
    if (typeof token !== "string" || !token) throw unavailable("未检测到已登录的天禧客户端")

    const lenovoId = lenovoIdOf(entry, token)
    if (!lenovoId) throw unavailable()

    const fields = {
      positionId: POSITION_ID,
      appId: APP_ID,
      nonce: nonce(),
      sign_type: "RSA2",
      timestamp: String(at),
      lenovoId,
    }

    let sign
    try {
      sign = await readSignature(canonicalizeFields(fields))
    } catch {
      throw unavailable()
    }
    if (typeof sign !== "string" || !sign) throw unavailable()

    let response
    try {
      response = await fetchImpl(TOKEN_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          Origin: ORIGIN,
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ ...fields, sign }),
      })
    } catch {
      throw unavailable("天禧凭证交换请求失败")
    }

    if (!response?.ok) {
      throw unavailable(`天禧凭证交换失败（HTTP ${response?.status ?? "?"}）`)
    }

    let payload
    try {
      payload = await response.json()
    } catch {
      throw unavailable("天禧凭证交换返回无法解析")
    }
    const sat = findSat(payload)
    if (!sat) throw unavailable("天禧凭证交换未返回 sat-token")

    const expiresAt = satExpiresAt(sat) || now() + DEFAULT_TTL_MS
    // 期间被 invalidate 过就不再写回，避免旧结果覆盖新状态。
    if (generation === state.generation && expiresAt > now()) {
      state.entry = { sat, expiresAt }
    }
    return sat
  })()

  state.inflight = task
  const clear = () => {
    if (state.inflight === task) state.inflight = null
  }
  task.then(clear, clear)
  return task
}
