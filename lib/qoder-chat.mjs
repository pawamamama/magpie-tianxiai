// VPC Qoder 聊天：明文 body -> COSY -> POST -> SSE 信封 -> 标准事件。
//
// 请求端点（2026-12-09 抓包确认）：
//   POST https://tai-gateway.vpc.qoder.com.cn/algo/api/v2/service/pro/sse/agent_chat_generation
//        ?FetchKeys=llm_model_result&AgentId=agent_common&Encode=1
//   headers: Authorization: Bearer <sat-token>
//            Content-Type: application/json
//            Accept: text/event-stream
//            User-Agent: Bun/1.4.2
//   body: COSY 编码后的 JSON（字段见 buildVpcBody）。
//
// 响应每行是：
//   data:{"headers":{...},"body":"<OpenAI chat.completion.chunk 的 JSON 字符串>",
//        "statusCodeValue":200,"statusCode":"OK"}
// 末帧 body 为 "[DONE]"。本模块把信封拆成 {type:"content"|"reasoning"|
// "tool_call"|"finish"|"usage"|"error"} 事件，供 index.mjs 转成 OpenAI 兼容响应。

import { randomUUID } from "node:crypto"
import { encodeBody, decodeBody } from "./qoder-codec.mjs"
import { VPC_BASE, USER_AGENT } from "./qoder-models.mjs"

export const CHAT_PATH =
  "/algo/api/v2/service/pro/sse/agent_chat_generation?FetchKeys=llm_model_result&AgentId=agent_common&Encode=1"
export const DEFAULT_SYSTEM = "你是天禧AI，请用简体中文回答。"
export const MAX_OUTPUT_TOKENS = 32_000

function contentText(content) {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  return content
    .filter((part) => part && part.type === "text" && typeof part.text === "string")
    .map((part) => part.text)
    .join("")
}

/** 把 messages 里的 system/developer 拼成一段系统提示。 */
export function systemTextOf(messages) {
  return (Array.isArray(messages) ? messages : [])
    .filter((message) => message && (message.role === "system" || message.role === "developer"))
    .map((message) => contentText(message.content))
    .filter(Boolean)
    .join("\n\n")
}

function toVpcContent(content) {
  if (typeof content === "string") return content
  if (Array.isArray(content)) {
    const parts = content
      .filter((part) => part && part.type === "text" && typeof part.text === "string")
      .map((part) => ({ type: "text", text: part.text }))
    return parts.length ? parts : ""
  }
  if (content === undefined || content === null) return ""
  return String(content)
}

function toVpcMessage(message) {
  const out = { role: message.role, content: toVpcContent(message.content) }
  if (Array.isArray(message.tool_calls)) out.tool_calls = message.tool_calls
  if (message.tool_call_id) out.tool_call_id = message.tool_call_id
  if (message.name) out.name = message.name
  return out
}

/**
 * 组装 agent_chat_generation 的明文字段。
 *
 * @param {Record<string, any>} chat OpenAI 兼容的聊天请求体
 * @param {{key:string,name?:string,attachment?:boolean,reasoning?:boolean,
 *          maxInputTokens?:number,format?:string,source?:string}} entry 模型条目
 * @param {{now?:number,requestId?:string,requestSetId?:string,sessionId?:string}} [options]
 */
export function buildVpcBody(chat = {}, entry, options = {}) {
  if (!entry || !entry.key) throw new TypeError("buildVpcBody 需要带 key 的模型条目")
  const now = options.now ?? Date.now()
  const requestId = options.requestId ?? randomUUID()
  const requestSetId = options.requestSetId ?? randomUUID()
  const sessionId = options.sessionId ?? randomUUID()

  const messages = Array.isArray(chat.messages) ? chat.messages : []
  const systemText = systemTextOf(messages) || DEFAULT_SYSTEM

  // 文本链路先把思考关掉；上游开启思考会带 reasoning_content，插件暂不消费。
  const thinking = false
  const asked = Number(chat.max_tokens ?? chat.max_completion_tokens)
  const maxTokens = Number.isFinite(asked) && asked > 0
    ? Math.min(Math.floor(asked), MAX_OUTPUT_TOKENS)
    : MAX_OUTPUT_TOKENS

  const body = {
    request_id: requestId,
    request_set_id: requestSetId,
    chat_record_id: requestId,
    session_id: sessionId,
    stream: chat.stream === true,
    chat_task: "FREE_INPUT",
    is_reply: true,
    is_retry: false,
    source: 1,
    version: "3",
    agent_id: "agent_common",
    task_id: "common",
    session_type: "qoderclicn",
    aliyun_user_type: "",
    model_config: {
      key: entry.key,
      display_name: entry.name || entry.key,
      model: "",
      format: entry.format || "openai",
      is_vl: !!entry.attachment,
      is_reasoning: !!entry.reasoning && thinking,
      api_key: "",
      url: "",
      source: entry.source || "system",
      max_input_tokens: Number(entry.maxInputTokens) > 0 ? Number(entry.maxInputTokens) : 180_000,
    },
    business: {
      product: "cli",
      version: "1.1.69",
      type: "agent",
      id: requestSetId,
      name: "",
      begin_at: now,
      stage: "start",
      model_key: entry.key,
    },
    parameters: { max_tokens: maxTokens, enable_thinking: thinking },
    system: [{ type: "text", text: systemText }],
    messages: [
      { role: "system", content: [{ type: "text", text: systemText }] },
      ...messages
        .filter((message) => message && message.role !== "system" && message.role !== "developer")
        .map(toVpcMessage),
    ],
  }

  if (Array.isArray(chat.tools) && chat.tools.length) body.tools = chat.tools
  return body
}

function upstreamError(status, message) {
  const error = new Error(message)
  error.status = status
  return error
}

function decodeMaybeCosy(text) {
  const trimmed = String(text ?? "").trim()
  if (!trimmed) return trimmed
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) return trimmed
  try {
    const decoded = decodeBody(trimmed)
    if (decoded.trim().startsWith("{") || decoded.trim().startsWith("[")) return decoded
  } catch {
    // 不是 COSY 就按原文处理
  }
  return trimmed
}

// 逐行读 SSE；兼容 ReadableStream(getReader) 与异步可迭代 body。
async function* sseLines(body) {
  if (!body) return
  const decoder = new TextDecoder()
  let buffer = ""

  function* drain(final = false) {
    const parts = buffer.split(/\r?\n/)
    buffer = final ? "" : (parts.pop() ?? "")
    for (const line of parts) yield line
  }

  if (typeof body.getReader === "function") {
    const reader = body.getReader()
    try {
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        yield* drain()
      }
      buffer += decoder.decode()
      yield* drain(true)
    } finally {
      reader.releaseLock?.()
    }
    return
  }

  for await (const chunk of body) {
    buffer += typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true })
    yield* drain()
  }
  buffer += decoder.decode()
  yield* drain(true)
}

function parseDataLine(line) {
  const trimmed = String(line ?? "").trim()
  if (!trimmed.startsWith("data:")) return null
  const payload = trimmed.slice(5).trim()
  if (!payload) return null
  if (payload === "[DONE]") return { done: true }
  try {
    return { value: JSON.parse(payload) }
  } catch {
    return null
  }
}

function* chunkEvents(chunk) {
  if (!chunk || typeof chunk !== "object") return
  if (chunk.error) {
    const status = Number(chunk.error.status) || 502
    yield { type: "error", status, message: "上游返回错误" }
    return
  }

  const choices = Array.isArray(chunk.choices) ? chunk.choices : []
  const choice = choices[0]
  if (choice && typeof choice === "object") {
    // 流式帧用 delta；少数网关把整条 chat.completion 塞进 body，用 message。
    const source = choice.delta && typeof choice.delta === "object"
      ? choice.delta
      : (choice.message && typeof choice.message === "object" ? choice.message : {})
    if (typeof source.reasoning_content === "string" && source.reasoning_content) {
      yield { type: "reasoning", text: source.reasoning_content }
    }
    if (typeof source.content === "string" && source.content) {
      yield { type: "content", text: source.content }
    }
    if (Array.isArray(source.tool_calls)) {
      for (const toolCall of source.tool_calls) yield { type: "tool_call", toolCall }
    }
    if (choice.finish_reason) {
      yield { type: "finish", reason: String(choice.finish_reason) }
    }
  }

  if (chunk.usage && typeof chunk.usage === "object") {
    const prompt = Number(chunk.usage.prompt_tokens) || 0
    const completion = Number(chunk.usage.completion_tokens) || 0
    const total = Number(chunk.usage.total_tokens) || prompt + completion
    yield { type: "usage", usage: { prompt_tokens: prompt, completion_tokens: completion, total_tokens: total } }
    return
  }

  // 没有 choices / usage、但带 4xx/5xx 业务 code 的帧，按失败处理。
  if (!choices.length && Number(chunk.code) >= 400) {
    yield { type: "error", status: Number(chunk.code), message: "上游返回错误" }
  }
}

function* envelopeEvents(envelope) {
  if (!envelope || typeof envelope !== "object") return

  const status = Number(envelope.statusCodeValue)
  if (Number.isFinite(status) && status !== 200) {
    yield { type: "error", status, message: `上游状态 ${status}` }
    return
  }
  if (envelope.error) {
    yield { type: "error", status: Number(envelope.error.status) || 502, message: "上游返回错误" }
    return
  }

  let inner = envelope.body !== undefined ? envelope.body : envelope
  if (typeof inner === "string") {
    const trimmed = inner.trim()
    if (!trimmed) return
    if (trimmed === "[DONE]") return
    try {
      inner = JSON.parse(trimmed)
    } catch {
      try {
        inner = JSON.parse(decodeBody(trimmed))
      } catch {
        return
      }
    }
  }
  yield* chunkEvents(inner)
}

function* textEvents(text) {
  const decoded = decodeMaybeCosy(text)
  if (!decoded) return
  let parsed
  try {
    parsed = JSON.parse(decoded)
  } catch {
    return
  }
  if (Array.isArray(parsed)) {
    for (const item of parsed) yield* envelopeEvents(item)
    return
  }
  // 有些网关直接回一整条 chat.completion；转成 delta 形状复用 chunkEvents。
  if (Array.isArray(parsed?.choices) && parsed.choices[0]?.message) {
    const message = parsed.choices[0].message
    yield* chunkEvents({
      choices: [{ delta: message, finish_reason: parsed.choices[0].finish_reason }],
      usage: parsed.usage,
    })
    return
  }
  yield* envelopeEvents(parsed)
}

/**
 * 发起一次 VPC 聊天，逐条产出标准化事件。
 * 非 200 直接抛错（带 status）；错误信息不含响应体，避免带出凭证。
 *
 * @param {{sat:string, entry:object, chat:object,
 *          fetchImpl?:typeof fetch, signal?:AbortSignal}} input
 */
export async function* vpcChatEvents({
  sat,
  entry,
  chat,
  fetchImpl = globalThis.fetch,
  signal,
} = {}) {
  if (typeof sat !== "string" || !sat) throw upstreamError(401, "缺少 sat-token")
  const body = buildVpcBody(chat, entry)
  const wire = encodeBody(JSON.stringify(body))

  const response = await fetchImpl(VPC_BASE + CHAT_PATH, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${sat}`,
      "Content-Type": "application/json",
      Accept: "text/event-stream",
      "User-Agent": USER_AGENT,
    },
    body: wire,
    signal,
  })

  if (!response?.ok) {
    throw upstreamError(response?.status ?? 0, `Qoder 聊天请求失败（HTTP ${response?.status ?? "?"}）`)
  }

  const contentType = response.headers?.get?.("content-type") ?? ""
  if (!/event-stream/i.test(contentType)) {
    const text = await response.text()
    yield* textEvents(text)
    return
  }

  for await (const line of sseLines(response.body)) {
    const parsed = parseDataLine(line)
    if (!parsed) continue
    if (parsed.done) return
    for (const event of envelopeEvents(parsed.value)) {
      yield event
      if (event.type === "error") return
    }
  }
}

/**
 * 把事件流收成一条非流式结果。
 * @param {AsyncIterable<object>} events
 */
export async function collectVpcChat(events) {
  let content = ""
  let reasoning = ""
  let finish = ""
  let usage = null
  const toolCalls = []

  for await (const event of events) {
    if (event.type === "error") throw upstreamError(event.status || 502, event.message || "上游返回错误")
    if (event.type === "content") content += event.text
    if (event.type === "reasoning") reasoning += event.text
    if (event.type === "tool_call") toolCalls.push(event.toolCall)
    if (event.type === "finish") finish = event.reason
    if (event.type === "usage") usage = event.usage
  }

  return {
    content,
    reasoning,
    toolCalls,
    finish: finish || (toolCalls.length ? "tool_calls" : "stop"),
    usage,
  }
}
