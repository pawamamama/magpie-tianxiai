// VPC Qoder 最小验证：v4 token -> sat-token -> 模型列表 -> COSY 聊天 -> SSE 文本。
// 只打印 HTTP 状态与回复前 120 字；任何日志都不打印 token 明文。
// 运行：node scripts/probe/vpc-smoke.mjs

import { spawn } from "node:child_process"
import { fileURLToPath } from "node:url"
import { randomUUID } from "node:crypto"

const PS1 = fileURLToPath(new URL("./native-token.ps1", import.meta.url))
const TOKEN_URL = "https://laa.lenovomm.com/xiaotian/api/m/ai/token/out/v2/qoder"
const VPC_BASE = "https://tai-gateway.vpc.qoder.com.cn"
const MODELS_PATH = "/algo/api/v2/model/list?Encode=1"
const CHAT_PATH =
  "/algo/api/v2/service/pro/sse/agent_chat_generation?FetchKeys=llm_model_result&AgentId=agent_common&Encode=1"
const POSITION_ID = "25"
const APP_ID = "1278838902960768"
const MODEL_KEY = process.env.TX_VPC_MODEL || "mmodel"
const USER_AGENT = "Bun/1.4.2"
const SYSTEM_TEXT = "你是天禧AI，请用简体中文简短回答。"

// ---- COSY 编解码（与 Qoder 插件相同的 MIT 实现） ----------------------------
const ALPHABET = "_doRTgHZBKcGVjlvpC,@aFSx#DPuNJme&i*MzLOEn)sUrthbf%Y^w.(kIQyXqWA!"

function segmentEncode(bytes) {
  let s = ""
  let acc = 0
  let nb = 0
  for (const b of bytes) {
    acc = ((acc << 8) | b) & 0xffffff
    nb += 8
    while (nb >= 6) {
      nb -= 6
      s += ALPHABET[(acc >> nb) & 63]
    }
  }
  if (nb > 0) s += ALPHABET[(acc << (6 - nb)) & 63]
  while (s.length % 4) s += "$"
  return s
}

function swapThirds(s) {
  const t = Math.floor(s.length / 3)
  return t ? s.slice(s.length - t) + s.slice(t, s.length - t) + s.slice(0, t) : s
}

const encodeBody = (text) => swapThirds(segmentEncode(Buffer.from(text, "utf8")))

function decodeBody(wire) {
  const s = swapThirds(String(wire).trim())
  const out = []
  for (let g = 0; g + 4 <= s.length; g += 4) {
    const vals = [...s.slice(g, g + 4)].filter((c) => c !== "$").map((c) => ALPHABET.indexOf(c))
    if (vals.some((v) => v < 0)) continue
    let x = 0
    for (const v of vals) x = x * 64 + v
    const n = Math.floor((6 * vals.length) / 8)
    for (let k = 0; k < n; k++) out.push(Math.floor(x / 2 ** (6 * vals.length - 8 * (k + 1))) & 255)
  }
  return Buffer.from(out).toString("utf8")
}

// ---- 本机登录态 -------------------------------------------------------------
function runPs(args) {
  return new Promise((resolve) => {
    const ps = spawn("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", ...args], {
      windowsHide: true,
    })
    let out = ""
    ps.stdout.on("data", (d) => (out += d))
    ps.on("close", () => resolve(out))
  })
}

const getReg = async (name) =>
  (await runPs(["-Command", `(Get-ItemProperty 'HKCU:\\Software\\Lenovo\\AIAgent').${name}`])).trim()

const canonical = (o) =>
  Object.keys(o)
    .sort()
    .map((k) => `${k}=${o[k]}`)
    .join("&")

function runNative(canonicalString) {
  return new Promise((resolve, reject) => {
    const ps = spawn(
      "powershell",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", PS1, "-EmitToken", "-Canonical", canonicalString],
      { windowsHide: true },
    )
    let out = ""
    ps.stdout.on("data", (d) => (out += d))
    ps.on("close", () => {
      const token = (out.match(/^TOKEN_EMIT=(.+)$/m) || [])[1]
      const sig = (out.match(/^SIGN_EMIT=(.+)$/m) || [])[1]
      if (!token || !sig) reject(new Error("native token/signature missing"))
      else resolve({ token, sig })
    })
  })
}

function findSat(obj) {
  if (!obj || typeof obj !== "object") return null
  for (const v of Object.values(obj)) {
    if (typeof v === "string" && /^sat-/.test(v)) return v
    if (v && typeof v === "object") {
      const found = findSat(v)
      if (found) return found
    }
  }
  return null
}

const mask = (s) =>
  String(s ?? "")
    .replace(/sat-[A-Za-z0-9._-]+/g, "sat-***")
    .replace(/eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, "JWT***")

async function getSatToken(loginid) {
  const body = {
    positionId: POSITION_ID,
    appId: APP_ID,
    nonce: Array.from({ length: 10 }, () => "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[Math.floor(Math.random() * 32)]).join(""),
    sign_type: "RSA2",
    timestamp: String(Date.now()),
    lenovoId: loginid,
  }
  const { token, sig } = await runNative(canonical(body))
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      Origin: "https://tianxi.cn",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ ...body, sign: sig }),
    signal: AbortSignal.timeout(30_000),
  })
  const text = await res.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {}
  const sat = findSat(json)
  if (!sat) {
    throw new Error(`sat token missing (HTTP ${res.status}) ${mask(text).slice(0, 160)}`)
  }
  return sat
}

// ---- VPC 模型列表 -----------------------------------------------------------
async function fetchModels(sat) {
  const res = await fetch(VPC_BASE + MODELS_PATH, {
    headers: {
      Authorization: `Bearer ${sat}`,
      Accept: "application/json",
      "User-Agent": USER_AGENT,
    },
    signal: AbortSignal.timeout(30_000),
  })
  const text = await res.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {}
  if (!res.ok || !json) {
    throw new Error(`model/list HTTP ${res.status}: ${mask(text).slice(0, 160)}`)
  }
  const chat = Array.isArray(json.chat) ? json.chat : []
  const entry = chat.find((m) => m && m.key === MODEL_KEY)
  if (!entry) {
    const keys = chat.map((m) => m?.key).filter(Boolean).join(",")
    throw new Error(`model ${MODEL_KEY} not in chat scene (HTTP ${res.status}); available: ${keys}`)
  }
  return { status: res.status, count: chat.length, entry }
}

// ---- 请求体与 SSE -----------------------------------------------------------
function buildBody(entry) {
  const requestId = randomUUID()
  const started = Date.now()
  const maxInput = Number.isInteger(entry.max_input_tokens) && entry.max_input_tokens > 0 ? entry.max_input_tokens : 180000
  return {
    request_id: requestId,
    request_set_id: requestId,
    chat_record_id: requestId,
    session_id: randomUUID(),
    stream: true,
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
      display_name: entry.display_name || entry.key,
      model: "",
      format: entry.format || "openai",
      is_vl: !!entry.is_vl,
      is_reasoning: !!entry.is_reasoning,
      api_key: "",
      url: "",
      source: entry.source || "system",
      max_input_tokens: maxInput,
    },
    business: {
      product: "cli",
      version: "1.1.69",
      type: "agent",
      id: requestId,
      name: "",
      begin_at: started,
      stage: "start",
      model_key: entry.key,
    },
    parameters: { max_tokens: 32000, enable_thinking: false },
    system: [{ type: "text", text: SYSTEM_TEXT }],
    messages: [
      { role: "system", content: [{ type: "text", text: SYSTEM_TEXT }] },
      { role: "user", content: "你好，用一句话介绍你自己。" },
    ],
  }
}

// 每行 data:{headers,body,...}，body 是 OpenAI chunk 的 JSON 字符串。
function readSse(text) {
  let content = ""
  let reasoning = ""
  let finish = null
  let frames = 0
  let upstreamError = null
  for (const rawLine of String(text).split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || !line.startsWith("data:")) continue
    const payload = line.slice(5).trim()
    if (!payload || payload === "[DONE]") continue
    let frame
    try {
      frame = JSON.parse(payload)
    } catch {
      continue
    }
    frames++
    if (frame.error) {
      upstreamError = frame.error
      continue
    }
    if (frame.statusCodeValue && frame.statusCodeValue >= 400) {
      upstreamError = frame
      continue
    }
    let chunk = frame
    if (frame.body !== undefined) {
      if (typeof frame.body === "string") {
        try {
          chunk = JSON.parse(frame.body)
        } catch {
          continue
        }
      } else {
        chunk = frame.body
      }
    }
    if (chunk?.error) {
      upstreamError = chunk.error
      continue
    }
    const choice = chunk?.choices?.[0]
    if (!choice) continue
    if (typeof choice.delta?.content === "string") content += choice.delta.content
    if (typeof choice.delta?.reasoning_content === "string") reasoning += choice.delta.reasoning_content
    if (choice.finish_reason) finish = choice.finish_reason
  }
  return { content, reasoning, finish, frames, upstreamError }
}

async function main() {
  // 1) 本机登录态 -> v4 token -> sat-token
  const loginid = await getReg("loginuid")
  if (!/^\d{6,20}$/.test(loginid)) throw new Error("loginuid not found in registry")
  console.log("[1/4] 本机登录态已读取，换 sat-token…")
  const sat = await getSatToken(loginid)
  console.log(`[1/4] sat-token 长度 ${sat.length}（不打印内容）`)

  // 2) 模型列表，确认 chat 场景里有目标模型
  console.log("[2/4] GET VPC model/list…")
  const { status: listStatus, count, entry } = await fetchModels(sat)
  console.log(
    `[2/4] 模型列表 HTTP ${listStatus}，chat 场景 ${count} 个；选中 ${entry.key} (${entry.display_name || entry.key})`,
  )

  // 3) 构造最小 body 并 COSY 编码
  const body = buildBody(entry)
  const plain = JSON.stringify(body)
  const wire = encodeBody(plain)
  console.log(`[3/4] 请求体明文 ${Buffer.byteLength(plain)} 字节 -> COSY ${wire.length} 字符`)

  // 4) POST 聊天，读 SSE
  const res = await fetch(VPC_BASE + CHAT_PATH, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${sat}`,
      "Content-Type": "application/json",
      Accept: "text/event-stream",
      "User-Agent": USER_AGENT,
    },
    body: wire,
    signal: AbortSignal.timeout(120_000),
  })
  const raw = await res.text()
  console.log(`[4/4] 聊天 HTTP ${res.status} content-type=${res.headers.get("content-type") || "-"} bytes=${raw.length}`)

  if (!res.ok) {
    final({ ok: false, status: res.status, sample: "", blocker: `chat HTTP ${res.status}: ${mask(raw).slice(0, 240)}` })
    return
  }

  let parsed = readSse(raw)
  // 兜底：个别网关会把整段 body 也做 COSY 编码。
  if (!parsed.frames && !/^\s*\{/.test(raw)) {
    try {
      const decoded = decodeBody(raw)
      if (decoded && decoded !== raw) parsed = readSse(decoded)
    } catch {}
  }

  const sample = parsed.content.trim() || parsed.reasoning.trim()
  if (parsed.upstreamError) {
    final({
      ok: false,
      status: res.status,
      sample: sample.slice(0, 120),
      blocker: `upstream error: ${mask(JSON.stringify(parsed.upstreamError)).slice(0, 240)}`,
    })
    return
  }
  if (!sample) {
    final({
      ok: false,
      status: res.status,
      sample: "",
      blocker: `SSE 无文本（frames=${parsed.frames}, finish=${parsed.finish ?? "-"}）: ${mask(raw).slice(0, 200)}`,
    })
    return
  }

  console.log(`sample(${sample.length} chars): ${sample.slice(0, 120)}`)
  final({ ok: true, status: res.status, sample: sample.slice(0, 120) })
}

function final(result) {
  const out = { ok: !!result.ok, status: result.status ?? 0, sample: result.sample ?? "" }
  if (result.blocker) out.blocker = result.blocker
  console.log(JSON.stringify(out))
  if (!out.ok) process.exitCode = 1
}

main().catch((e) => {
  final({ ok: false, status: 0, sample: "", blocker: mask(String(e?.message || e)).slice(0, 300) })
})
