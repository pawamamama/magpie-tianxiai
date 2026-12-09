// 用天禧服务账号 sat-token + 本机 Qoder 插件的 COSY 实现，试 Qoder 模型列表。
// 插件是 MIT，_internal.fetchListing/cosyHeaders 可直接复用。
// 只打印状态与模型名，不打印 token。

import { spawn } from "node:child_process"
import { fileURLToPath, pathToFileURL } from "node:url"
import { randomUUID } from "node:crypto"

const PS1 = fileURLToPath(new URL("./native-token.ps1", import.meta.url))
const PLUGIN = "C:/Users/wangw/.config/magpie/plugins/node_modules/@magpie-community/opencode-qoder-auth/index.mjs"
const ENDPOINT = "https://laa.lenovomm.com/xiaotian/api/m/ai/token/out/v2/qoder"
const APP_ID = "1278838902960768"
const POSITION_ID = "25"

const canonical = (o) =>
  Object.keys(o).sort().map((k) => `${k}=${o[k]}`).join("&")

function runPs(args, input) {
  return new Promise((resolve, reject) => {
    const ps = spawn("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", ...args], {
      windowsHide: true,
      stdio: [input ? "pipe" : "ignore", "pipe", "pipe"],
    })
    let out = ""
    ps.stdout.on("data", (d) => (out += d))
    ps.on("close", () => resolve(out))
    if (input) ps.stdin.end(input)
  })
}

async function getRegValue(name) {
  const out = await runPs([
    "-Command",
    `(Get-ItemProperty 'HKCU:\\Software\\Lenovo\\AIAgent').${name}`,
  ])
  return out.trim()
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

function decodeSat(token) {
  const parts = String(token).split(".")
  for (const part of parts.slice(0, 3)) {
    try {
      const p = JSON.parse(Buffer.from(part, "base64url").toString("utf8"))
      if (p && typeof p === "object" && (p.sub || p.uid)) return p
    } catch {}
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
  const machineId = cisguid || randomUUID()
  console.log(`loginid=${loginid.slice(0, 3)}***${loginid.slice(-2)} machineId=${machineId.slice(0, 8)}***`)

  const sat = await getSatToken(loginid)
  const claims = decodeSat(sat)
  console.log(`satLen=${sat.length} claims=${JSON.stringify({ sub: claims?.sub, iss: claims?.iss, exp: claims?.exp }).slice(0, 200)}`)

  const { _internal } = await import(pathToFileURL(PLUGIN).href)
  const site = _internal.SITES.qoder
  console.log(`site=${site.name ?? "qoder"} api=${site.api}`)

  const variants = [
    ["uid=loginid", { uid: loginid, access: sat, name: "", email: "", machineId }],
    ["uid=sub", { uid: String(claims?.sub || loginid), access: sat, name: "", email: "", machineId }],
  ]

  for (const [name, cred] of variants) {
    try {
      const listing = await _internal.fetchListing(site, cred)
      const chat = listing?.chat
      console.log(`${name}: OK keys=${Object.keys(listing).slice(0, 8).join(",")} chatLen=${Array.isArray(chat) ? chat.length : "-"}`)
      if (Array.isArray(chat)) {
        for (const m of chat) {
          const ctx = m.context_config ?? {}
          const ctxText = Object.entries(ctx)
            .map(([k, v]) => `${k}=${v?.token_count ?? v}`)
            .join("/")
          const label = m.name || m.display_name || m.model_name || m.title || ""
          console.log(`  - ${m.key}${label ? ` (${label})` : ""} enable=${m.enable} ctx=${ctxText || "-"}`)
        }
      } else {
        console.log("  chat shape:", JSON.stringify(chat).slice(0, 240))
      }
    } catch (e) {
      console.log(`${name}: ERR ${String(e.message || e).slice(0, 180)}`)
    }
  }
}

main().catch((e) => {
  console.error("失败:", e.message)
  process.exitCode = 1
})
