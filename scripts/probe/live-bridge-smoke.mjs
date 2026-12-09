// 插件级真机冒烟：走 index.mjs 的 auth.loader → 自定义 fetch → 天禧上游。
// 用法：
//   node scripts/probe/live-bridge-smoke.mjs
//   TX_LOGINID=12345678901 node scripts/probe/live-bridge-smoke.mjs
// 只打印 HTTP 状态与 SSE 事件名/前 80 字符，不打印任何 token。

import { TianxiAuthPlugin } from "../../index.mjs"

const loginid = process.env.TX_LOGINID || "10365270560"

const mask = (s) => {
  const v = String(s ?? "")
  return v.length <= 5 ? v[0] + "***" : `${v.slice(0, 3)}***${v.slice(-2)}`
}

async function main() {
  const plugin = await TianxiAuthPlugin()
  const loaded = await plugin.auth.loader(async () => ({ type: "api", key: loginid }))

  if (!loaded || typeof loaded.fetch !== "function") {
    throw new Error("loader 没有返回 fetch，插件尚未接线")
  }

  const url = `${loaded.baseURL.replace(/\/$/, "")}/messages`
  const body = {
    model: "tianxi-default",
    max_tokens: 64,
    stream: true,
    messages: [{ role: "user", content: "用一句话说明你是谁" }],
  }

  console.log(`loginid=${mask(loginid)}  POST ${url}`)
  const res = await loaded.fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })

  console.log(`HTTP ${res.status}  content-type=${res.headers.get("content-type") || "-"}`)

  if (!res.body) {
    console.log(await res.text())
    return
  }

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buf = ""
  let events = 0
  let text = ""

  while (events < 20) {
    const { value, done } = await reader.read()
    if (done) break
    buf += decoder.decode(value, { stream: true })
    let idx
    while ((idx = buf.indexOf("\n\n")) >= 0) {
      const frame = buf.slice(0, idx)
      buf = buf.slice(idx + 2)
      if (!frame.trim()) continue
      const eventLine = frame.split("\n").find((l) => l.startsWith("event:"))
      const dataLine = frame.split("\n").find((l) => l.startsWith("data:"))
      const name = eventLine ? eventLine.slice(6).trim() : "?"
      let payload = null
      if (dataLine) {
        try { payload = JSON.parse(dataLine.slice(5).trim()) } catch {}
      }
      if (payload?.delta?.text) text += payload.delta.text
      events += 1
      console.log(`[${events}] ${name} ${dataLine ? dataLine.slice(5, 85).trim() : ""}`)
      if (name === "message_stop" || events >= 20) {
        await reader.cancel()
        break
      }
    }
  }

  console.log(`\n拼接文本（前 120 字）：${text.slice(0, 120) || "(空)"}`)
}

main().catch((err) => {
  console.error("冒烟失败：", err?.message || err)
  process.exitCode = 1
})
