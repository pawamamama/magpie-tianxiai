// 直接驱动天禧内置 AgentServer runner（Modules/AgentServer/index.js）：
// stdin 发 {"type":"query",...}，auth 用 serviceAccount + 天禧 sat-token。
// 只打印事件类型、文本片段与工具名；token 一律打码。

import { spawn } from "node:child_process"
import { fileURLToPath } from "node:url"
import { randomUUID } from "node:crypto"

const PS1 = fileURLToPath(new URL("./native-token.ps1", import.meta.url))
const RUNNER = "C:/Program Files/Lenovo/AIAgent/Modules/AgentServer/index.js"
const CLI = "C:/Program Files/Lenovo/AIAgent/Modules/AgentServer/qodercli.exe"
const RUNNER_CWD = "C:/Program Files/Lenovo/AIAgent/Modules/AgentServer"
const TOKEN_URL = "https://laa.lenovomm.com/xiaotian/api/m/ai/token/out/v2/qoder"
const APP_ID = "1278838902960768"
const MODEL = process.env.TX_QODER_MODEL ?? "qfmodel"
const PERSISTENT = process.env.TX_PERSISTENT === "1"
const AUTH_TYPE = process.env.TX_AUTH_TYPE || "serviceAccount"
const PROMPT = process.env.TX_PROMPT || "你好，用一句话介绍你自己。"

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

async function getSatToken(loginid) {
  const body = {
    positionId: "25", appId: APP_ID,
    nonce: Array.from({ length: 10 }, () => "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[Math.floor(Math.random() * 32)]).join(""),
    sign_type: "RSA2", timestamp: String(Date.now()), lenovoId: loginid,
  }
  const { token, sig } = await runNative(canonical(body))
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8", Origin: "https://tianxi.cn", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ ...body, sign: sig }),
  })
  const sat = findSat(await res.json())
  if (!sat) throw new Error(`sat missing HTTP ${res.status}`)
  return sat
}

const mask = (s) => String(s).replace(/sat-[A-Za-z0-9._-]{20,}/g, "sat-***")

async function main() {
  const loginid = await getReg("loginuid")
  const sat = await getSatToken(loginid)
  console.log(`model=${MODEL} loginid=${loginid.slice(0, 3)}***${loginid.slice(-2)}`)

  const cmd = {
    type: "query",
    task_id: "probe-1",
    text: PROMPT,
    cwd: "D:/claudework/magpie-tianxiai",
    cli_path: CLI,
    options: {
      auth:
        AUTH_TYPE === "accessToken"
          ? { type: "accessToken", accessToken: sat }
          : { type: "serviceAccount", token: sat },
      ...(MODEL ? { model: MODEL } : {}),
      ...(PERSISTENT ? { persistentSession: true } : {}),
      includePartialMessages: true,
    },
  }

  const child = spawn(process.execPath, [RUNNER], { cwd: RUNNER_CWD, windowsHide: true })
  let buf = ""
  let done = false
  const timer = setTimeout(() => {
    console.log("TIMEOUT 120s，结束")
    child.kill()
  }, 120000)

  child.stdout.on("data", (d) => {
    buf += d.toString()
    let i
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim()
      buf = buf.slice(i + 1)
      if (!line) continue
      let m
      try { m = JSON.parse(line) } catch { continue }
      if (m.type === "delta") console.log(`delta: ${mask(m.content || "").slice(0, 120)}`)
      else if (m.type === "tool") console.log(`tool: ${m.name || "?"}`)
      else if (m.type === "started") console.log("started")
      else if (m.type === "completed") { console.log(`completed: ${mask(m.content || "").slice(0, 160)}`); done = true }
      else if (m.type === "failed") { console.log(`failed: ${mask(m.message || "").slice(0, 200)}`); done = true }
      else if (m.type === "debug") console.log(`debug: ${mask(JSON.stringify(m)).slice(0, 600)}`)
      else console.log(`event: ${m.type}`)
      if (done) { clearTimeout(timer); child.kill(); return }
    }
  })
  child.stderr.on("data", (d) => {
    const s = mask(d.toString()).trim()
    if (s) console.log(`stderr: ${s.slice(0, 200)}`)
  })
  child.on("close", (code) => {
    clearTimeout(timer)
    if (!done) console.log(`runner 退出 code=${code}`)
  })

  child.stdin.write(JSON.stringify(cmd) + "\n")
  if (PERSISTENT) {
    setTimeout(() => {
      child.stdin.write(JSON.stringify({ type: "send", task_id: "probe-1", text: PROMPT }) + "\n")
      console.log("sent prompt")
    }, 8000)
  } else {
    child.stdin.end()
  }
}

main().catch((e) => { console.error("失败:", mask(e.message)); process.exitCode = 1 })
