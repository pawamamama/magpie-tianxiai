// 直接用 Qoder 插件的 _internal 构造原始聊天请求，看上游返回结构。
// 只打印状态、body 字段与解码后的响应片段，不打印 token。

import { spawn } from "node:child_process"
import { fileURLToPath, pathToFileURL } from "node:url"

const PS1 = fileURLToPath(new URL("./native-token.ps1", import.meta.url))
const PLUGIN = "C:/Users/wangw/.config/magpie/plugins/node_modules/@magpie-community/opencode-qoder-auth/index.mjs"
const TOKEN_URL = "https://laa.lenovomm.com/xiaotian/api/m/ai/token/out/v2/qoder"
const CHAT_PATH = "/algo/api/v2/service/pro/sse/agent_chat_generation?FetchKeys=llm_model_result&AgentId=agent_common&Encode=1"
const APP_ID = "1278838902960768"
const MODEL = process.env.TX_QODER_MODEL || "mmodel_latest"

// MIT: 与插件相同的编解码（ALPHABET / segmentEncode / swapThirds）
const ALPHABET = "_doRTgHZBKcGVjlvpC,@aFSx#DPuNJme&i*MzLOEn)sUrthbf%Y^w.(kIQyXqWA!"
function segmentEncode(bytes) {
  let s = "", acc = 0, nb = 0
  for (const b of bytes) {
    acc = ((acc << 8) | b) & 0xffffff
    nb += 8
    while (nb >= 6) { nb -= 6; s += ALPHABET[(acc >> nb) & 63] }
  }
  if (nb > 0) s += ALPHABET[(acc << (6 - nb)) & 63]
  while (s.length % 4) s += "$"
  return s
}
const swapThirds = (s) => { const t = Math.floor(s.length / 3); return t ? s.slice(s.length - t) + s.slice(t, s.length - t) + s.slice(0, t) : s }
const encodeBody = (text) => swapThirds(segmentEncode(Buffer.from(text, "utf8")))
function decodeBody(wire) {
  const s = swapThirds(wire)
  const out = []
  for (let g = 0; g + 4 <= s.length; g += 4) {
    const vals = [...s.slice(g, g + 4)].filter((c) => c !== "$").map((c) => ALPHABET.indexOf(c))
    let x = 0
    for (const v of vals) x = x * 64 + v
    const n = Math.floor((6 * vals.length) / 8)
    for (let k = 0; k < n; k++) out.push(Math.floor(x / 2 ** (6 * vals.length - 8 * (k + 1))) & 255)
  }
  return Buffer.from(out).toString("utf8")
}

const canonical = (o) => Object.keys(o).sort().map((k) => `${k}=${o[k]}`).join("&")

function runPs(args) {
  return new Promise((resolve) => {
    const ps = spawn("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", ...args], { windowsHide: true })
    let out = ""
    ps.stdout.on("data", (d) => (out += d))
    ps.on("close", () => resolve(out))
  })
}

const getReg = async (n) => (await runPs(["-Command", `(Get-ItemProperty 'HKCU:\\Software\\Lenovo\\AIAgent').${n}`])).trim()

function runNative(c) {
  return new Promise((resolve, reject) => {
    const ps = spawn("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", PS1, "-EmitToken", "-Canonical", c], { windowsHide: true })
    let out = ""
    ps.stdout.on("data", (d) => (out += d))
    ps.on("close", () => {
      const t = (out.match(/^TOKEN_EMIT=(.+)$/m) || [])[1]
      const s = (out.match(/^SIGN_EMIT=(.+)$/m) || [])[1]
      t && s ? resolve({ token: t, sig: s }) : reject(new Error("native missing"))
    })
  })
}

function findSat(o) {
  if (!o || typeof o !== "object") return null
  for (const v of Object.values(o)) {
    if (typeof v === "string" && /^sat-/.test(v)) return v
    if (v && typeof v === "object") { const f = findSat(v); if (f) return f }
  }
  return null
}

async function main() {
  const loginid = await getReg("loginuid")
  const cisguid = await getReg("CISGUID")
  const body0 = {
    positionId: "25", appId: APP_ID,
    nonce: Array.from({ length: 10 }, () => "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[Math.floor(Math.random() * 32)]).join(""),
    sign_type: "RSA2", timestamp: String(Date.now()), lenovoId: loginid,
  }
  const native = await runNative(canonical(body0))
  const tr = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8", Origin: "https://tianxi.cn", Authorization: `Bearer ${native.token}` },
    body: JSON.stringify({ ...body0, sign: native.sig }),
  })
  const sat = findSat(await tr.json())
  if (!sat) throw new Error(`sat missing HTTP ${tr.status}`)

  const { _internal } = await import(pathToFileURL(PLUGIN).href)
  const site = _internal.SITES.qoder
  const cred = { uid: loginid, access: sat, name: "", email: "", machineId: cisguid }

  const listing = await _internal.fetchListing(site, cred)
  const entry = (listing.chat || []).find((m) => m.key === MODEL)
  if (!entry) throw new Error(`model ${MODEL} not in listing`)
  const m = _internal.modelInfo(entry)
  console.log(`model=${MODEL} source=${m.source} key=${m.key} ctx=${JSON.stringify(m.config?.context_config ?? m.context ?? {}).slice(0, 80)}`)

  const chat = {
    model: MODEL,
    messages: [{ role: "user", content: "你好，用一句话介绍你自己。" }],
    max_tokens: 128,
    stream: true,
  }
  const qbody = _internal.qoderBody(chat, m, "", undefined, site)
  console.log(`body keys=${Object.keys(qbody).join(",")} tools=${qbody.tools ? qbody.tools.length : 0}`)
  const wire = encodeBody(JSON.stringify(qbody))
  const url = site.api + CHAT_PATH
  const headers = _internal.chatHeaders(url, cred, wire, site, m, {})

  const res = await fetch(url, { method: "POST", headers, body: wire })
  console.log(`HTTP ${res.status} content-type=${res.headers.get("content-type") || "-"}`)
  const raw = await res.text()
  console.log(`raw=${JSON.stringify(raw.slice(0, 300))}`)
  let text = raw
  if (!/json/i.test(res.headers.get("content-type") || "")) {
    try { text = decodeBody(raw) } catch {}
  }
  console.log(`len=${raw.length}`)
  for (const line of text.split(/\r?\n/).filter(Boolean).slice(0, 10)) console.log("  " + line.slice(0, 220))
}

main().catch((e) => { console.error("失败:", e.message); process.exitCode = 1 })
