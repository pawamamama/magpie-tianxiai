// 用天禧 sat-token 驱动本机 Qoder 插件的 loader，发一条消息看返回结构。
// 只打印状态、content-type、事件名与文本片段，不打印 token。

import { spawn } from "node:child_process"
import { fileURLToPath, pathToFileURL } from "node:url"
import { randomUUID } from "node:crypto"

const PS1 = fileURLToPath(new URL("./native-token.ps1", import.meta.url))
const PLUGIN = "C:/Users/wangw/.config/magpie/plugins/node_modules/@magpie-community/opencode-qoder-auth/index.mjs"
const ENDPOINT = "https://laa.lenovomm.com/xiaotian/api/m/ai/token/out/v2/qoder"
const APP_ID = "1278838902960768"
const POSITION_ID = "25"
const MODEL = process.env.TX_QODER_MODEL || "mmodel_latest"

const canonical = (o) => Object.keys(o).sort().map((k) => `${k}=${o[k]}`).join("&")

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

async function getRegValue(name) {
  return (await runPs(["-Command", `(Get-ItemProperty 'HKCU:\\Software\\Lenovo\\AIAgent').${name}`])).trim()
}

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
      const f = findSat(v)
      if (f) return f
    }
  }
  return null
}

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
  const res = await fetch(ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      Origin: "https://tianxi.cn",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ ...body, sign: sig }),
  })
  const json = await res.json()
  const sat = findSat(json)
  if (!sat) throw new Error(`sat token missing (HTTP ${res.status})`)
  return sat
}

async function main() {
  const loginid = await getRegValue("loginuid")
  const cisguid = await getRegValue("CISGUID")
  const sat = await getSatToken(loginid)

  const auth = {
    type: "oauth",
    access: sat,
    refresh: "",
    expires: Date.now() + 3600_000,
    accountId: loginid,
    // Qoder 侧的 uid / machine_id（来自 ~/.qoder），不是 Lenovo loginid/CISGUID
    uid: process.env.TX_QODER_UID || "01a138cf-abcb-7dde-a8d7-f637c4a4a9ed",
    machineId: process.env.TX_QODER_MACHINE || "bedc708d-9ceb-4603-a147-b1a6a3633348",
    name: "",
    email: "",
  }

  const { QoderAuthPlugin } = await import(pathToFileURL(PLUGIN).href)
  const hooks = await QoderAuthPlugin({
    client: { auth: { get: async () => auth, set: async () => {} } },
  })
  const loaded = await hooks.auth.loader(async () => auth)
  if (!loaded || typeof loaded.fetch !== "function") {
    console.log("loader 没有返回 fetch")
    return
  }
  console.log(`model=${MODEL} baseURL=${loaded.baseURL}`)

  // 拦截插件实际发出的请求，解码 body，看它带了哪些字段。
  const ALPHABET = "_doRTgHZBKcGVjlvpC,@aFSx#DPuNJme&i*MzLOEn)sUrthbf%Y^w.(kIQyXqWA!"
  const swapThirds = (s) => {
    const t = Math.floor(s.length / 3)
    return t ? s.slice(s.length - t) + s.slice(t, s.length - t) + s.slice(0, t) : s
  }
  const decodeWire = (wire) => {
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
  const origFetch = globalThis.fetch
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url)
    if (u.includes("agent_chat_generation")) {
      console.log(`CHAT_URL ${u.slice(0, 120)}`)
      const h = new Headers(init.headers || {})
      console.log(`headers=${[...h.keys()].join(",")}`)
      const wire = typeof init.body === "string" ? init.body : ""
      try {
        const obj = JSON.parse(decodeWire(wire))
        console.log(`bodyKeys=${Object.keys(obj).join(",")}`)
        const extra = {}
        for (const k of [
          "customModelOverride", "resolvedModelKey", "functionSwitches", "skipCacheWrite",
          "aliyun_user_type", "source", "version", "agent_id", "session_type",
        ]) {
          if (obj[k] !== undefined) extra[k] = obj[k]
        }
        console.log(`bodyFields=${JSON.stringify(extra).slice(0, 400)}`)
      } catch (e) {
        console.log(`decodeFail=${e.message}`)
      }
    }
    return origFetch(url, init)
  }

  const res = await loaded.fetch(`${loaded.baseURL}/v1/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: MODEL,
      stream: true,
      max_tokens: 128,
      messages: [{ role: "user", content: "你好，用一句话介绍你自己。" }],
    }),
  })

  console.log(`HTTP ${res.status} content-type=${res.headers.get("content-type") || "-"}`)
  const text = await res.text()
  console.log(`len=${text.length}`)
  const lines = text.split(/\r?\n/).filter(Boolean).slice(0, 12)
  for (const line of lines) console.log("  " + line.slice(0, 200))
}

main().catch((e) => {
  console.error("失败:", e.message)
  process.exitCode = 1
})
