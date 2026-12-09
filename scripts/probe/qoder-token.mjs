// 用真实 v4 token + 原生签名换 Qoder token。
// 端点与 positionId 来自本机 XLAgentCorePlugin.dll：
//   /api/m/ai/token/out/v2/qoder ，positionId=25
// 只打印状态、字段名、token 前缀/长度，不打印 token 明文。

import { spawn } from "node:child_process"
import { fileURLToPath } from "node:url"
import { randomUUID } from "node:crypto"

const PS1 = fileURLToPath(new URL("./native-token.ps1", import.meta.url))
const ENDPOINT = "https://laa.lenovomm.com/xiaotian/api/m/ai/token/out/v2/qoder"
const POSITION_ID = "25"
const APP_IDS = ["1278838902960768", "1779738197186944"]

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

function getLoginid() {
  return new Promise((resolve, reject) => {
    const ps = spawn(
      "powershell",
      ["-NoProfile", "-Command", "(Get-ItemProperty 'HKCU:\\Software\\Lenovo\\AIAgent').loginuid"],
      { windowsHide: true },
    )
    let out = ""
    ps.stdout.on("data", (d) => (out += d))
    ps.on("close", () => {
      const v = out.trim()
      if (/^\d{6,20}$/.test(v)) resolve(v)
      else reject(new Error("loginid not found in registry"))
    })
  })
}

function mask(s) {
  const v = String(s)
  return v.length <= 6 ? v[0] + "***" : `${v.slice(0, 3)}***${v.slice(-2)}`
}

function walk(obj, path = "") {
  const out = []
  if (obj && typeof obj === "object") {
    for (const [k, v] of Object.entries(obj)) {
      const p = path ? `${path}.${k}` : k
      if (typeof v === "string" && /token|key|secret/i.test(k)) {
        out.push(`${p}: len=${v.length} prefix=${v.slice(0, 6)}`)
      } else if (v && typeof v === "object") {
        out.push(...walk(v, p))
      } else if (typeof v === "string" && /url|endpoint|host|base/i.test(k)) {
        out.push(`${p}=${v.slice(0, 120)}`)
      }
    }
  }
  return out
}

function findToken(obj) {
  if (!obj || typeof obj !== "object") return null
  for (const v of Object.values(obj)) {
    if (typeof v === "string" && /^sat-/.test(v)) return v
    if (v && typeof v === "object") {
      const found = findToken(v)
      if (found) return found
    }
  }
  return null
}

async function main() {
  const loginid = await getLoginid()
  console.log(`loginid=${mask(loginid)}`)

  for (const appId of APP_IDS) {
    const body = {
      positionId: POSITION_ID,
      appId,
      nonce: Array.from({ length: 10 }, () => "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[Math.floor(Math.random() * 32)]).join(""),
      sign_type: "RSA2",
      timestamp: String(Date.now()),
      lenovoId: loginid,
    }
    let native
    try {
      native = await runNative(canonical(body))
    } catch (e) {
      console.log(`appId=${appId} native failed: ${e.message}`)
      continue
    }

    const reqBody = { ...body, sign: native.sig }
    const res = await fetch(ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        Origin: "https://tianxi.cn",
        Authorization: `Bearer ${native.token}`,
      },
      body: JSON.stringify(reqBody),
    })
    const text = await res.text()
    let json = null
    try { json = JSON.parse(text) } catch {}
    console.log(`\nappId=${appId} HTTP ${res.status} code=${json?.code ?? "-"} message=${json?.message ?? "-"}`)
    const hints = walk(json)
    for (const h of hints.slice(0, 12)) console.log("  " + h)
    if (!json) console.log("  raw:", JSON.stringify(text.slice(0, 160)))

    const token = findToken(json)
    if (token) {
      const parts = String(token).split(".")
      if (parts.length === 3) {
        try {
          const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"))
          console.log("  claimKeys:", Object.keys(payload).join(","))
          const pick = {}
          for (const k of [
            "iss", "aud", "sub", "exp", "scope",
            "tenant", "tenant_id", "region", "vpc", "vpc_id",
            "instance", "host", "domain", "org", "org_id",
            "account", "account_id", "type", "user_type",
          ]) {
            if (payload[k] !== undefined) pick[k] = payload[k]
          }
          console.log("  claims:", JSON.stringify(pick).slice(0, 400))
        } catch {}
      }
      for (const url of [
        "https://api3.qoder.sh/algo/api/v2/model/list?Encode=1",
        "https://openapi.qoder.sh/api/v1/model/list",
      ]) {
        try {
          const r = await fetch(url, {
            headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
          })
          const t = await r.text()
          console.log(`  probe ${url} -> HTTP ${r.status} ${t.slice(0, 120)}`)
        } catch (e) {
          console.log(`  probe ${url} -> ${e.message}`)
        }
      }
      break
    }
  }
}

main().catch((e) => {
  console.error("失败:", e.message)
  process.exitCode = 1
})
