// 用真实账号 token 探测 REST 聊天接口是否接受 tools。
// 四种形态：OpenAI tools / Anthropic tools / functions / tools 字符串。
// token 只在内存中使用，绝不打印；只输出状态、code 与是否出现工具字段。

import { spawn } from "node:child_process"
import { readFileSync } from "node:fs"
import { createSign, randomUUID } from "node:crypto"
import { fileURLToPath } from "node:url"

const PEM = readFileSync(new URL("../capture/keys/tianxi-sign.pem", import.meta.url), "utf8")
const PS1 = fileURLToPath(new URL("./native-token.ps1", import.meta.url))
const APP_ID = "1779738197186944"
const CHAT_URL = "https://ai.lenovomm.com/cloud-ai-core/rest/v1/chat/completion"

const canonical = (o) =>
  Object.keys(o)
    .sort()
    .filter((k) => {
      const v = o[k]
      return v !== undefined && v !== null && v !== "" && !Number.isNaN(v)
    })
    .map((k) => `${k}=${o[k]}`)
    .join("&")

const sign = (s) => {
  const x = createSign("RSA-SHA256")
  x.update(s, "utf8")
  return x.sign(PEM, "base64")
}

function nativeToken() {
  return new Promise((resolve, reject) => {
    const ps = spawn(
      "powershell",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", PS1, "-EmitToken"],
      { windowsHide: true },
    )
    let out = ""
    ps.stdout.on("data", (d) => (out += d))
    ps.on("close", () => {
      const token = (out.match(/^TOKEN_EMIT=(.+)$/m) || [])[1]
      if (!token) reject(new Error("native token missing"))
      else resolve(token)
    })
  })
}

const openaiTools = [
  {
    type: "function",
    function: {
      name: "get_weather",
      description: "查询指定城市的天气",
      parameters: {
        type: "object",
        properties: { city: { type: "string", description: "城市名" } },
        required: ["city"],
      },
    },
  },
]

const anthropicTools = [
  {
    name: "get_weather",
    description: "查询指定城市的天气",
    input_schema: {
      type: "object",
      properties: { city: { type: "string", description: "城市名" } },
      required: ["city"],
    },
  },
]

const functions = [
  {
    name: "get_weather",
    description: "查询指定城市的天气",
    parameters: {
      type: "object",
      properties: { city: { type: "string", description: "城市名" } },
      required: ["city"],
    },
  },
]

const cases = [
  ["openai tools", { tools: openaiTools, tool_choice: "auto" }],
  ["anthropic tools", { tools: anthropicTools }],
  ["functions", { functions }],
  ["tools string", { tools: JSON.stringify(openaiTools) }],
]

async function main() {
  const token = await nativeToken()
  console.log(`tokenLen=${token.length}\n`)

  for (const [name, extra] of cases) {
    const body = {
      appId: APP_ID,
      sign_type: "RSA2",
      timestamp: String(Date.now()),
      nonce: randomUUID().replace(/-/g, ""),
      version: "1.0",
      model: "deepseek-v3",
      messages: JSON.stringify([
        {
          role: "user",
          content:
            "如果可用工具，请调用 get_weather 查询北京天气；如果没有工具，只回答：没有工具。",
        },
      ]),
      max_tokens: 128,
      ...extra,
    }
    body.sign = sign(canonical(body))
    const res = await fetch(CHAT_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://tianxi.cn",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(body),
    })
    const text = await res.text()
    let o = null
    try { o = JSON.parse(text.replace(/^data:/, "")) } catch {}
    const data = o?.data || {}
    const fc = data.functionCall
    const tc = data.tool_calls || data.toolCalls
    const keys = data && typeof data === "object" ? Object.keys(data).filter((k) => /tool|function/i.test(k)) : []
    console.log(
      `${name.padEnd(16)} HTTP ${res.status} code=${o?.code ?? "-"} functionCall=${fc ? JSON.stringify(fc).slice(0, 60) : "null"} tool_calls=${tc ? "yes" : "no"} keys=${keys.join(",") || "-"} result=${JSON.stringify((data.result || "").slice(0, 60))}`,
    )
  }
}

main().catch((e) => {
  console.error("失败:", e.message)
  process.exitCode = 1
})
