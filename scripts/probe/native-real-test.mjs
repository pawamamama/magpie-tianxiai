// 用原生读取到的真实账号 token 做三项验证：
//   1) REST 聊天是否接受真实 token
//   2) 原生签名 + 真实 token 能否读能量（energyuser）
//   3) 真实 token 调 checkin/getInfo 是否还被当成 guest
// token 只在内存中传递，绝不打印。

import { spawn } from "node:child_process"
import { readFileSync } from "node:fs"
import { createHash, createSign, randomUUID } from "node:crypto"
import { fileURLToPath } from "node:url"

const PEM = readFileSync(new URL("../capture/keys/tianxi-sign.pem", import.meta.url), "utf8")
const APP_ID_WEB = "1779738197186944"
const APP_ID_DESKTOP = "1278838902960768"
const PS1 = fileURLToPath(new URL("./native-token.ps1", import.meta.url))

const canonical = (o) =>
  Object.keys(o)
    .sort()
    .filter((k) => {
      const v = o[k]
      return v !== undefined && v !== null && v !== "" && !Number.isNaN(v)
    })
    .map((k) => `${k}=${o[k]}`)
    .join("&")

const signWeb = (s) => {
  const x = createSign("RSA-SHA256")
  x.update(s, "utf8")
  return x.sign(PEM, "base64")
}

function runNative(canonicalString) {
  return new Promise((resolve, reject) => {
    const ps = spawn(
      "powershell",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", PS1, "-EmitToken", "-Canonical", canonicalString],
      { windowsHide: true },
    )
    let out = ""
    let err = ""
    ps.stdout.on("data", (d) => (out += d))
    ps.stderr.on("data", (d) => (err += d))
    ps.on("close", (code) => {
      const token = (out.match(/^TOKEN_EMIT=(.+)$/m) || [])[1]
      const sig = (out.match(/^SIGN_EMIT=(.+)$/m) || [])[1]
      const safe = out
        .split(/\r?\n/)
        .filter((l) => l && !l.startsWith("TOKEN_EMIT=") && !l.startsWith("SIGN_EMIT="))
        .join(" | ")
      if (!token) {
        reject(new Error(`native token missing (exit ${code}) ${safe} ${err.slice(0, 160)}`))
        return
      }
      resolve({ token, sig, safe })
    })
  })
}

async function main() {
  const nonce = randomUUID().replace(/-/g, "")
  const timestamp = String(Date.now())
  const common = { appId: APP_ID_DESKTOP, nonce, sign_type: "RSA2", timestamp, version: "1.0" }
  const { token, sig, safe } = await runNative(canonical(common))

  console.log(`native: ${safe.replace(/\s+/g, " ").slice(0, 140)}`)
  console.log(`tokenLen=${token.length} signLen=${sig ? sig.length : "-"}`)

  // 1) 聊天
  const chatBody = {
    appId: APP_ID_WEB,
    sign_type: "RSA2",
    timestamp: String(Date.now()),
    nonce: randomUUID().replace(/-/g, ""),
    version: "1.0",
    model: "deepseek-v3",
    messages: JSON.stringify([{ role: "user", content: "说一句你好" }]),
    max_tokens: 16,
  }
  chatBody.sign = signWeb(canonical(chatBody))
  const chat = await fetch("https://ai.lenovomm.com/cloud-ai-core/rest/v1/chat/completion", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: "https://tianxi.cn",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(chatBody),
  })
  const chatText = await chat.text()
  let cj = null
  try { cj = JSON.parse(chatText.replace(/^data:/, "")) } catch {}
  console.log(`chat: HTTP ${chat.status} code=${cj?.code ?? "-"} llm=${cj?.data?.llm ?? "-"} result=${JSON.stringify((cj?.data?.result || "").slice(0, 20))}`)

  // 2) 能量（原生签名）
  if (sig) {
    const body = { sign: sig, ...common }
    const er = await fetch("https://ai.lenovomm.com/ai-business-plat/api/v1/energyuser", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://tianxi.cn",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(body),
    })
    const et = await er.text()
    let ej = null
    try { ej = JSON.parse(et) } catch {}
    const pick = ej?.data
      ? JSON.stringify({
          currPoints: ej.data.currPoints,
          expirePoints: ej.data.expirePoints,
          keys: Object.keys(ej.data).slice(0, 10),
        })
      : ""
    console.log(`energyuser: HTTP ${er.status} code=${ej?.code ?? "-"} message=${ej?.message ?? "-"} ${pick}`)
  }

  // 3) 签到状态（真实 token）
  const base = {
    appId: APP_ID_WEB,
    sign_type: "RSA2",
    timestamp: String(Date.now()),
    nonce: randomUUID().replace(/-/g, ""),
    version: "1.0",
    baseDataSn: "X",
    baseDataHashSn: createHash("md5").update("X").digest("hex"),
    baseDataMt: "82WM",
    baseDataUuid: "1a1f47ca3a25d12",
    baseDataLudpMac: "000000000000",
    baseDataOs: "Windows 11",
    baseDataChannel: "0",
    baseDataClientVersion: "4.5.1.11131",
    baseDataBit: "64",
    bizName: "checkin",
  }
  base.sign = signWeb(canonical(base))
  const cr = await fetch("https://laa.lenovomm.com/xiaotian/api/m/energy/checkin/getInfo", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: "https://tianxi.cn",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(base),
  })
  const ct = await cr.text()
  console.log(`checkin/getInfo: HTTP ${cr.status} ${ct.slice(0, 160)}`)
}

main().catch((e) => {
  console.error("失败:", e.message)
  process.exitCode = 1
})
