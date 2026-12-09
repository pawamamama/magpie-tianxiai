// 天禧签到接口探针。
// 签名算法已从网页版 JS 逆向并验证通过（生产环境私钥硬编码在前端）。
// 用法：node scripts/probe/checkin-test.mjs
import { readFileSync, writeFileSync } from "node:fs"
import { createSign, createHash } from "node:crypto"
import { execSync } from "node:child_process"

const PEM = readFileSync("D:/claudework/magpie-tianxiai/scripts/capture/keys/tianxi-sign.pem", "utf8")
const APP_ID = "1779738197186944"
const BASE = "https://laa.lenovomm.com/xiaotian/"

const ps = (cmd) => {
  try {
    return execSync(`powershell -NoProfile -Command "${cmd}"`, { encoding: "utf8" }).trim()
  } catch {
    return ""
  }
}

const sn = ps("(Get-CimInstance Win32_BIOS).SerialNumber") || "UNKNOWN-SN"
const baseData = {
  baseDataSn: sn,
  baseDataHashSn: createHash("md5").update(sn).digest("hex"),
  baseDataMt: ps("(Get-CimInstance Win32_ComputerSystem).Model") || "82WM",
  baseDataUuid: ps("(Get-CimInstance Win32_ComputerSystemProduct).UUID") || "UNKNOWN",
  baseDataLudpMac: "000000000000",
  baseDataOs: "Windows 11",
  baseDataChannel: "0",
  baseDataClientVersion: "4.5.1.11131",
  baseDataBit: "64",
}

const canonical = (o) =>
  Object.keys(o)
    .sort()
    .filter((k) => {
      const v = o[k]
      return (
        v !== undefined && v !== null && v !== "" && !Number.isNaN(v) &&
        Object.prototype.toString.call(v) !== "[object Object]" &&
        Object.prototype.toString.call(v) !== "[object Array]"
      )
    })
    .map((k) => `${k}=${o[k]}`)
    .join("&")

const sign = (s) => {
  const x = createSign("RSA-SHA256")
  x.update(s, "utf8")
  return x.sign(PEM, "base64")
}

const signed = (extra = {}) => {
  const t = {
    appId: APP_ID,
    sign_type: "RSA2",
    timestamp: String(Date.now()),
    nonce: crypto.randomUUID().replace(/-/g, ""),
    version: "1.0",
    ...baseData,
    ...extra,
  }
  t.sign = sign(canonical(t))
  return t
}

const call = async (path, extra) => {
  const r = await fetch(BASE + path, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://tianxi.cn", Referer: "https://tianxi.cn/" },
    body: JSON.stringify(signed(extra)),
  })
  return { status: r.status, body: await r.text() }
}

console.log(`SN: ${sn}`)
console.log(`UUID: ${baseData.baseDataUuid}`)
console.log("")

const out = []
for (const biz of ["checkin", "checkin-task", "energy"]) {
  for (const path of ["api/m/energy/checkin/getDesc", "api/m/energy/checkin/getInfo"]) {
    const r = await call(path, { bizName: biz })
    let code = "?"
    try { code = JSON.parse(r.body).code } catch {}
    const filled = /"title":"[^"]+"/.test(r.body)
    console.log(`${path.padEnd(34)} biz=${biz.padEnd(13)} HTTP ${r.status} code=${String(code).padEnd(6)} ${filled ? "✅有数据" : ""}`)
    out.push({ path, biz, status: r.status, body: r.body })
  }
}

writeFileSync("D:/claudework/magpie-tianxiai/captures/checkin-probe.json", JSON.stringify(out, null, 2))
console.log("\n完整响应已存到 captures/checkin-probe.json")
