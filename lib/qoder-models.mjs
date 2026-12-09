// VPC Qoder 模型目录：GET /algo/api/v2/model/list?Encode=1
//
// 2026-12-09 抓包实测：chat 场景 14 个模型，全部 enable。没有 mmodel_latest
// （MiniMax-M4）；mmodel = MiniMax-M3.1-Flash。
//
// 映射口径（按任务要求）：
//   id      = key
//   name    = display_name
//   context = context_config 里最大的 token_count，缺失时用 max_input_tokens
//   output  = 32000
//   toolcall= true
//   attachment = is_vl
//
// 这里同时保留原始条目（raw），因为聊天请求的 model_config 需要 format /
// source / max_input_tokens / is_reasoning 等原始字段。

export const VPC_BASE = "https://tai-gateway.vpc.qoder.com.cn"
export const MODELS_PATH = "/algo/api/v2/model/list?Encode=1"
export const USER_AGENT = "Bun/1.4.2"
export const NPM_PACKAGE = "@ai-sdk/openai-compatible"
export const DEFAULT_OUTPUT_TOKENS = 32_000
const CACHE_MS = 10 * 60 * 1000

// 静态兜底：未登录 / 列表请求失败时，magpie 仍要有 14 个可选模型。
// context 取抓包 context_config 的最大值（1M）；maxInputTokens 是该模型
// 实际可送的上限，写进 model_config。
const STATIC = [
  { key: "auto", display_name: "Auto", max_input_tokens: 200_000, is_vl: true, is_reasoning: true },
  { key: "fast", display_name: "Fast", max_input_tokens: 200_000, is_vl: true, is_reasoning: true },
  { key: "qmodel_latest", display_name: "Qwen4-Max", max_input_tokens: 1_000_000, is_vl: true, is_reasoning: true },
  { key: "qmodel_38max", display_name: "Qwen3.8-Max", max_input_tokens: 180_000, is_vl: true, is_reasoning: true },
  { key: "qfmodel", display_name: "Qwen3.8-Flash", max_input_tokens: 180_000, is_vl: true, is_reasoning: true },
  { key: "jmodel", display_name: "Step-5", max_input_tokens: 1_000_000, is_vl: true, is_reasoning: true },
  { key: "dmodel", display_name: "DeepSeek-V4-Pro", max_input_tokens: 96_000, is_vl: true, is_reasoning: true },
  { key: "dfmodel", display_name: "DeepSeek-Flash", max_input_tokens: 180_000, is_vl: true, is_reasoning: false },
  { key: "gmodel_latest", display_name: "GLM-5.4", max_input_tokens: 180_000, is_vl: true, is_reasoning: true },
  { key: "gmodel", display_name: "GLM-5.3", max_input_tokens: 180_000, is_vl: true, is_reasoning: true },
  { key: "gfmodel", display_name: "GLM-5.3-Flash", max_input_tokens: 1_000_000, is_vl: true, is_reasoning: true },
  { key: "kmodel_latest", display_name: "Kimi-K3.1-Pro", max_input_tokens: 180_000, is_vl: true, is_reasoning: false },
  { key: "kmodel", display_name: "Kimi-K2.8-Preview", max_input_tokens: 180_000, is_vl: true, is_reasoning: true },
  { key: "mmodel", display_name: "MiniMax-M3.1-Flash", max_input_tokens: 180_000, is_vl: true, is_reasoning: true },
].map((raw) => ({ ...raw, context_config: { "1M": { token_count: 1_000_000 }, "400K": { token_count: 400_000 }, "200K": { token_count: 200_000 } } }))

function positiveInt(value) {
  return Number.isInteger(value) && value > 0 ? value : 0
}

/** 模型在 UI 上可用的上下文窗口：context_config 最大值，否则 max_input_tokens。 */
export function contextOf(raw) {
  let max = 0
  const config = raw?.context_config
  if (config && typeof config === "object") {
    for (const item of Object.values(config)) {
      const n = typeof item === "number" ? item : Number(item?.token_count)
      if (Number.isFinite(n) && n > max) max = n
    }
  }
  if (max > 0) return max
  return positiveInt(raw?.max_input_tokens)
}

/**
 * 原始模型条目 -> 本插件内部条目。
 * @param {Record<string, unknown>} raw
 */
export function normalizeEntry(raw) {
  const key = String(raw?.key ?? "").trim()
  if (!key) return null
  return {
    key,
    id: key,
    name: String(raw?.display_name || raw?.name || key),
    context: contextOf(raw),
    output: DEFAULT_OUTPUT_TOKENS,
    attachment: !!raw?.is_vl,
    reasoning: !!raw?.is_reasoning,
    maxInputTokens: positiveInt(raw?.max_input_tokens) || 180_000,
    format: String(raw?.format || "openai"),
    source: String(raw?.source || "system"),
    raw,
  }
}

/** 静态兜底条目（14 个）。 */
export function staticEntries() {
  return STATIC.map(normalizeEntry).filter(Boolean)
}

function errorWithStatus(status, message) {
  const error = new Error(message)
  error.status = status
  return error
}

/**
 * 拉取 chat 场景里 enable 的模型。
 * @param {string} sat
 * @param {{fetchImpl?: typeof fetch, signal?: AbortSignal}} [options]
 * @returns {Promise<Array<ReturnType<typeof normalizeEntry>>>}
 */
export async function fetchVpcEntries(sat, { fetchImpl = globalThis.fetch, signal } = {}) {
  if (typeof sat !== "string" || !sat) throw errorWithStatus(401, "缺少 sat-token")

  const response = await fetchImpl(VPC_BASE + MODELS_PATH, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${sat}`,
      Accept: "application/json",
      "User-Agent": USER_AGENT,
    },
    signal,
  })

  if (!response?.ok) {
    throw errorWithStatus(response?.status ?? 0, `模型列表请求失败（HTTP ${response?.status ?? "?"}）`)
  }

  let json
  try {
    json = await response.json()
  } catch {
    throw errorWithStatus(response.status, "模型列表返回不是合法 JSON")
  }

  const chat = Array.isArray(json?.chat) ? json.chat : []
  return chat
    .filter((m) => m && m.enable !== false && String(m.key ?? "").trim())
    .map(normalizeEntry)
    .filter(Boolean)
}

// 单槽缓存：sat 换新后旧列表自然失效。
let cache = { sat: "", entries: null, expiresAt: 0 }

/**
 * 带缓存的模型列表读取。失败直接抛错，调用方负责回退静态表。
 * @param {string} sat
 * @param {{fetchImpl?: typeof fetch, signal?: AbortSignal, force?: boolean, now?: number}} [options]
 */
export async function getVpcEntries(sat, { fetchImpl, signal, force = false, now = Date.now() } = {}) {
  if (!force && cache.entries && cache.sat === sat && now < cache.expiresAt) {
    return cache.entries
  }
  const entries = await fetchVpcEntries(sat, { fetchImpl, signal })
  cache = { sat, entries, expiresAt: now + CACHE_MS }
  return entries
}

/** 清空模型缓存（测试或凭证失效时用）。 */
export function clearModelCache() {
  cache = { sat: "", entries: null, expiresAt: 0 }
}

/**
 * 任务契约里的入口：拉取并直接映射成 magpie 模型表。
 * @param {string} sat
 * @param {{fetchImpl?: typeof fetch, signal?: AbortSignal}} [options]
 */
export async function fetchVpcModels(sat, options = {}) {
  return toMagpieModels(await fetchVpcEntries(sat, options))
}

/**
 * provider.models 返回的形状（magpie 运行时模型）。
 * @param {Array} entries
 * @param {{providerID?: string}} [options]
 */
export function toMagpieModels(entries, { providerID = "tianxiai" } = {}) {  const out = {}
  for (const entry of entries ?? []) {
    if (!entry?.key) continue
    const images = !!entry.attachment
    out[entry.key] = {
      id: entry.key,
      providerID,
      name: entry.name,
      api: { id: entry.key, url: VPC_BASE, npm: NPM_PACKAGE },
      status: "active",
      headers: {},
      options: {},
      cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
      limit: { context: entry.context ?? 0, output: entry.output ?? DEFAULT_OUTPUT_TOKENS },
      capabilities: {
        temperature: true,
        reasoning: !!entry.reasoning,
        attachment: images,
        toolcall: true,
        input: { text: true, image: images, audio: false, video: false, pdf: false },
        output: { text: true, image: false, audio: false, video: false, pdf: false },
        interleaved: false,
      },
      release_date: "",
      variants: {},
    }
  }
  return out
}

/**
 * config 钩子里的静态模型形状（带下划线的 tool_call + modalities 数组）。
 * @param {Array} entries
 */
export function toConfigModels(entries) {
  const out = {}
  for (const entry of entries ?? []) {
    if (!entry?.key) continue
    const images = !!entry.attachment
    out[entry.key] = {
      name: entry.name,
      limit: { context: entry.context ?? 0, output: entry.output ?? DEFAULT_OUTPUT_TOKENS },
      attachment: images,
      modalities: { input: images ? ["text", "image"] : ["text"], output: ["text"] },
      tool_call: true,
      temperature: true,
    }
  }
  return out
}

/** 去掉 magpie 可能加的 provider 前缀，得到 VPC 模型 key。 */
export function bareModelKey(model) {
  const text = String(model ?? "").trim()
  if (!text) return ""
  const at = Math.max(text.lastIndexOf("/"), text.lastIndexOf(":"))
  return at >= 0 ? text.slice(at + 1) : text
}

/** 在条目列表里按 key 查找；找不到返回 null。 */
export function entryForKey(entries, model) {
  const key = bareModelKey(model)
  if (!key) return null
  return (entries ?? []).find((entry) => entry?.key === key) ?? null
}
