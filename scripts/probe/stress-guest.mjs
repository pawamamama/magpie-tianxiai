// 保守压力测试：假 loginid，约 30 请求。
// 组：上下文上限（5）/ 并发 4 与 8（12）/ 顺序频率 10 / 输出上限（3）。
// 遇 429/403 或风控关键词立即停止，不继续加压。
// 不打印 token、JWT 或 loginid 明文。

import { createSign, createCipheriv, randomUUID } from "node:crypto"
import { readFileSync } from "node:fs"

const PEM = readFileSync(new URL("../capture/keys/tianxi-sign.pem", import.meta.url), "utf8")
const APP_ID = "1779738197186944"
const TOKEN_URL = "https://laa.lenovomm.com/xiaotian/api/m/ai/token/v4"
const CHAT_URL = "https://ai.lenovomm.com/cloud-ai-core/rest/v1/chat/completion"
const ORIGIN = "https://tianxi.cn"
const MERCHANT_ID = 1629071491026816
const KEY = Buffer.from("QUQ1M0MzMTE0MkMwNDYwMkFDQTVFQkU2NDNFMzE5Qjk=", "base64")
const IV = Buffer.from("MUM1QTE1QzM3NDYyNEMyNw==", "base64")
const LID = process.env.TX_STRESS_LID || "99900000001"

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

const aes = (s) => {
  const c = createCipheriv("aes-256-cbc", KEY, IV)
  return Buffer.concat([c.update(String(s), "utf8"), c.final()]).toString("base64")
}

let blocked = false
const stats = { total: 0, ok: 0, fail: 0, blockedAt: null }

function note(r) {
  stats.total += 1
  if (r.status === 200 && r.code === 10000) stats.ok += 1
  else stats.fail += 1
  const text = `${r.msg || ""}`
  if ([429, 403].includes(r.status) || [429, 403].includes(r.code) || /风控|频繁|限流|rate/i.test(text)) {
    blocked = true
    stats.blockedAt = stats.total
  }
}

async function mint() {
  const t = {
    appId: APP_ID,
    sign_type: "RSA2",
    timestamp: String(Date.now()),
    nonce: randomUUID().replace(/-/g, ""),
    version: "1.0",
    realm: "tianxi.lenovo.ai",
    lenovoId: LID,
    realusername: "",
    sn: aes(LID),
    clientVersion: "1.2.0.8071",
    hashSn: "-",
    uuid: "1a1f47ca3a25d12",
    mt: "-",
    merchantId: MERCHANT_ID,
  }
  t.sign = sign(canonical(t))
  const r = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: ORIGIN },
    body: JSON.stringify(t),
  })
  const j = await r.json()
  if (!j?.data?.accessToken) throw new Error(`换票失败 HTTP ${r.status}`)
  return j.data.accessToken
}

async function chat(messages, { maxTokens = 8, timeoutMs = 180000 } = {}) {
  const body = {
    appId: APP_ID,
    sign_type: "RSA2",
    timestamp: String(Date.now()),
    nonce: randomUUID().replace(/-/g, ""),
    version: "1.0",
    model: "deepseek-v3",
    messages: JSON.stringify(messages),
    max_tokens: maxTokens,
  }
  body.sign = sign(canonical(body))
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), timeoutMs)
  const t0 = Date.now()
  try {
    const res = await fetch(CHAT_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: ORIGIN, Authorization: `Bearer ${jwt}` },
      body: JSON.stringify(body),
      signal: ac.signal,
    })
    const text = await res.text()
    let code = null
    let msg = ""
    let result = ""
    let usage = null
    const lines = text.split(/\r?\n/).filter((l) => l.startsWith("data:"))
    if (lines.length > 0) {
      for (const line of lines) {
        try {
          const o = JSON.parse(line.slice(5).trim())
          if (o.code) code = o.code
          if (o.message) msg = o.message
          if (o.data?.result) result += o.data.result
          if (o.data?.usage) usage = o.data.usage
        } catch {}
      }
    } else {
      try {
        const o = JSON.parse(text)
        code = o.code
        msg = o.message
        result = o.data?.result || ""
        usage = o.data?.usage || null
      } catch {}
    }
    const out = { status: res.status, code, msg, result, usage, ms: Date.now() - t0 }
    note(out)
    return out
  } catch (e) {
    const out = { status: 0, code: null, msg: `${e.name}:${e.message}`, result: "", usage: null, ms: Date.now() - t0 }
    note(out)
    return out
  } finally {
    clearTimeout(timer)
  }
}

const fmt = (r) => `HTTP ${r.status} code=${r.code ?? "-"} ${r.ms}ms prompt=${r.usage?.promptTokens ?? "-"} out=${r.usage?.completionTokens ?? "-"} ${String(r.msg || "").slice(0, 40)}`

let jwt
try {
  jwt = await mint()
  console.log(`假 loginid=${LID.slice(0, 3)}***${LID.slice(-2)}  JWT 已取得\n`)
} catch (e) {
  console.error(`换票失败，终止：${e.message}`)
  process.exit(1)
}

// 1) 上下文上限：字符数递增，max_tokens=1
console.log("== 1. 上下文上限 ==")
for (const chars of [10000, 30000, 60000, 100000, 150000]) {
  if (blocked) break
  const unit = "这是用于测试上下文长度的填充文本，请忽略内容。"
  const filler = unit.repeat(Math.ceil(chars / unit.length)).slice(0, chars)
  const r = await chat([{ role: "user", content: `${filler}\n\n只回复一个“好”字。` }], { maxTokens: 1 })
  console.log(`目标 ${chars} 字符 -> ${fmt(r)}`)
  if (r.status !== 200 || r.code !== 10000) break
}

// 2) 并发
console.log("\n== 2. 并发 ==")
for (const n of [4, 8]) {
  if (blocked) break
  const t0 = Date.now()
  const rs = await Promise.all(
    Array.from({ length: n }, (_, i) => chat([{ role: "user", content: `并发测试 ${i}，只回复 ok` }], { maxTokens: 4 })),
  )
  const ok = rs.filter((r) => r.status === 200 && r.code === 10000).length
  console.log(`并发 ${n}: 成功 ${ok}/${n}  总耗时 ${Date.now() - t0}ms  最慢 ${Math.max(...rs.map((r) => r.ms))}ms`)
}

// 3) 顺序频率：10 次，间隔 500ms
console.log("\n== 3. 顺序频率（10 次，间隔 500ms）==")
for (let i = 1; i <= 10; i += 1) {
  if (blocked) break
  const r = await chat([{ role: "user", content: `顺序测试 ${i}，只回复 ok` }], { maxTokens: 4 })
  console.log(`${i}/10 ${fmt(r)}`)
  await new Promise((resolve) => setTimeout(resolve, 500))
}

// 4) 输出上限
console.log("\n== 4. 输出上限 ==")
for (const maxTokens of [512, 2048, 8192]) {
  if (blocked) break
  const r = await chat([{ role: "user", content: "写一段大约 1500 字的故事。" }], { maxTokens })
  console.log(`max_tokens=${maxTokens} -> ${fmt(r)} 实际文本 ${r.result.length} 字`)
}

console.log(`\n汇总：请求 ${stats.total}，成功 ${stats.ok}，失败 ${stats.fail}${stats.blockedAt ? `，第 ${stats.blockedAt} 次触发限流/风控后停止` : ""}`)
