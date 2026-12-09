// 插件级真机验证：import index.mjs -> auth.loader -> fetch("你好", model=mmodel)
// 只打印回复文本与状态；任何错误信息先打码，绝不打印 token 明文。
import { TianxiAuthPlugin } from "../../index.mjs"

const mask = (s) =>
  String(s ?? "")
    .replace(/sat-[A-Za-z0-9._-]+/g, "sat-***")
    .replace(/eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, "JWT***")

const MODEL = "mmodel"

async function readSseText(text) {
  let content = ""
  let reasoning = ""
  let finish = null
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim()
    if (!line.startsWith("data:")) continue
    const payload = line.slice(5).trim()
    if (!payload || payload === "[DONE]") continue
    let chunk
    try {
      chunk = JSON.parse(payload)
    } catch {
      continue
    }
    const choice = chunk?.choices?.[0]
    if (!choice) continue
    if (typeof choice.delta?.content === "string") content += choice.delta.content
    if (typeof choice.delta?.reasoning_content === "string") reasoning += choice.delta.reasoning_content
    if (choice.finish_reason) finish = choice.finish_reason
  }
  return { content, reasoning, finish }
}

async function main() {
  const plugin = await TianxiAuthPlugin()
  const loaded = await plugin.auth.loader(async () => ({ type: "api", local: true }))
  console.log(`[loader] baseURL=${loaded.baseURL} apiKey=${loaded.apiKey} fetch=${typeof loaded.fetch}`)

  const body = {
    model: MODEL,
    messages: [{ role: "user", content: "你好" }],
    stream: false,
  }

  const res = await loaded.fetch(`${loaded.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })
  const text = await res.text()
  console.log(`[json] HTTP ${res.status} content-type=${res.headers.get("content-type") || "-"}`)
  if (!res.ok) {
    console.log(`[json] error=${mask(text).slice(0, 200)}`)
    process.exitCode = 1
    return
  }
  const json = JSON.parse(text)
  const message = json?.choices?.[0]?.message ?? {}
  const content = String(message.content ?? "").trim()
  console.log(`[json] object=${json.object} model=${json.model} finish=${json.choices?.[0]?.finish_reason ?? "-"}`)
  console.log(`[json] content(${content.length} chars): ${content.slice(0, 160)}`)

  // 流式再验一次，确保 OpenAI SSE 通道也通。
  const streamRes = await loaded.fetch(`${loaded.baseURL}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...body, stream: true }),
  })
  const streamText = await streamRes.text()
  const parsed = await readSseText(streamText)
  const streamContent = (parsed.content || parsed.reasoning).trim()
  console.log(`[stream] HTTP ${streamRes.status} content-type=${streamRes.headers.get("content-type") || "-"}`)
  console.log(`[stream] finish=${parsed.finish ?? "-"} content(${streamContent.length} chars): ${streamContent.slice(0, 160)}`)

  const ok = !!content && !!streamContent
  console.log(JSON.stringify({ ok, model: json.model, json: content.slice(0, 80), stream: streamContent.slice(0, 80) }))
  if (!ok) process.exitCode = 1
}

main().catch((error) => {
  console.log(`[fatal] ${mask(error?.message || error).slice(0, 300)}`)
  process.exitCode = 1
})
