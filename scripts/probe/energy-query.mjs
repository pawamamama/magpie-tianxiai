// 阶段 0.5 探针：额度（能量）归属查询
//
// 依据（桌面端 app.js 静态逆向，2026-11-20）：
//   - 额度接口：POST https://ai.lenovomm.com/ai-business-plat/api/v1/energyuser
//     （gatewayKey "baseURL" → env.production baseURL = https://ai.lenovomm.com/）
//   - 鉴权：axiosGateway 拦截器 `Authorization: Bearer ${window.AI_TOKEN}`
//     即 v4 换来的 JWT，网页版同样可带
//   - 公共参数 al()：lpsust/realm/lenovoId/realusername/sn/appId/timestamp/nonce/
//     sign_type/clientVersion/hashSn/uuid/mt/version/merchantId
//     游客态：sn=AES(loginid)，其余身份字段为空
//   - 签名覆盖 al() 全字段 + 业务字段，body 只保留 {sign,nonce,appId,timestamp,sign_type,version,...业务}
//
// 用法：
//   node scripts/probe/energy-query.mjs              # 默认 3 个 loginid
//   node scripts/probe/energy-query.mjs 10365270560  # 指定 loginid
//
// 隐私：loginid 打码（前 3 + 后 2），JWT 只打印长度与前 12 字符。

import { readFileSync, writeFileSync, mkdirSync } from "node:fs"
import { createSign, createCipheriv, randomUUID } from "node:crypto"

const PEM = readFileSync("D:/claudework/magpie-tianxiai/scripts/capture/keys/tianxi-sign.pem", "utf8")
const APP_ID = "1779738197186944"
const LAA = "https://laa.lenovomm.com/xiaotian/"
const BIZ = "https://ai.lenovomm.com/"
const MERCHANT_ID = 1629071491026816
const KEY = Buffer.from("QUQ1M0MzMTE0MkMwNDYwMkFDQTVFQkU2NDNFMzE5Qjk=", "base64")
const IV = Buffer.from("MUM1QTE1QzM3NDYyNEMyNw==", "base64")

const mask = (s) => {
  const v = String(s ?? "")
  if (v.length <= 5) return v[0] + "***"
  return `${v.slice(0, 3)}***${v.slice(-2)}`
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

const aes = (s) => {
  const c = createCipheriv("aes-256-cbc", KEY, IV)
  return Buffer.concat([c.update(String(s), "utf8"), c.final()]).toString("base64")
}

// ---- 1) 换 JWT（v4，游客通道） ----
async function getJwt(loginid, { uuid = "1a1f47ca3a25d12", hashSn = "-", mt = "-" } = {}) {
  const t = {
    appId: APP_ID,
    sign_type: "RSA2",
    timestamp: String(Date.now()),
    nonce: randomUUID().replace(/-/g, ""),
    version: "1.0",
    realm: "tianxi.lenovo.ai",
    lenovoId: loginid,
    realusername: "",
    sn: aes(loginid),
    clientVersion: "1.2.0.8071",
    hashSn,
    uuid,
    mt,
    merchantId: MERCHANT_ID,
  }
  t.sign = sign(canonical(t))
  const r = await fetch(`${LAA}api/m/ai/token/v4`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://tianxi.cn" },
    body: JSON.stringify(t),
  })
  const j = await r.json().catch(() => ({}))
  const jwt = j?.data?.accessToken || ""
  let payload = null
  if (jwt) {
    try {
      payload = JSON.parse(Buffer.from(jwt.split(".")[1], "base64url").toString())
    } catch {}
  }
  return { httpStatus: r.status, code: j?.code, message: j?.message, jwt, payload, raw: j }
}

// ---- 2) 按 al() 构造公共参数并签名，调业务接口 ----
// 游客态：lpsust/realm/lenovoId/realusername 为空，sn=AES(loginid)
function commonParams(loginid) {
  return {
    lpsust: "",
    realm: "",
    lenovoId: "",
    realusername: "",
    sn: aes(loginid),
    appId: APP_ID,
    timestamp: String(Date.now()),
    nonce: randomUUID().replace(/-/g, ""),
    sign_type: "RSA2",
    clientVersion: "4.5.1.11131",
    hashSn: "-",
    uuid: "-",
    mt: "-",
    version: "1.0",
    merchantId: MERCHANT_ID,
  }
}

async function postBiz(path, body, jwt) {
  const al = commonParams(body.__loginid)
  const biz = { ...body }
  delete biz.__loginid
  // 关键：拦截器只把 al() 里的 5 个字段带进请求体，身份字段（lpsust/sn/uuid/...）
  // 既不入 body 也不入待签串。见 app.js 模块 7687 第三个 request 拦截器。
  const common = {
    nonce: al.nonce,
    appId: al.appId,
    timestamp: al.timestamp,
    sign_type: al.sign_type,
    version: al.version,
  }
  const s = sign(canonical({ ...common, ...biz }))
  const payload = { sign: s, ...common, ...biz }
  const headers = {
    "Content-Type": "application/json",
    Origin: "https://tianxi.cn",
    Referer: "https://tianxi.cn/",
  }
  if (jwt) headers.Authorization = `Bearer ${jwt}`
  const r = await fetch(BIZ + path, { method: "POST", headers, body: JSON.stringify(payload) })
  const txt = await r.text()
  let json = null
  try { json = JSON.parse(txt) } catch {}
  return { httpStatus: r.status, json, text: txt }
}

// 摘要：只保留能判断归属的字段
function digest(json) {
  if (!json) return null
  const d = json.data
  if (d === null || d === undefined) return { code: json.code, message: json.message, data: null }
  if (typeof d !== "object") return { code: json.code, message: json.message, data: d }
  const keys = Object.keys(d)
  const pick = {}
  for (const k of keys) {
    if (/energy|balance|amount|total|left|remain|quota|num|count|level|vip|member|status/i.test(k)) {
      pick[k] = d[k]
    }
  }
  return { code: json.code, message: json.message, keys, pick }
}

// 写入前脱敏：JWT payload 的 lid/user_name/username 内嵌 loginid，必须打码
function sanitize(value) {
  if (typeof value === "string") {
    let out = value
    // 长 id 优先，且要求 id 后不再接数字，避免 "1" 命中 "103***60" 的前缀
    const ids = [...loginids].sort((a, b) => b.length - a.length)
    for (const lid of ids) {
      out = out.replace(new RegExp(`sn:guest${lid}(?![0-9])`, "g"), `sn:guest${mask(lid)}`)
    }
    return out
  }
  if (Array.isArray(value)) return value.map(sanitize)
  if (value && typeof value === "object") {
    const o = {}
    for (const k of Object.keys(value)) o[k] = sanitize(value[k])
    return o
  }
  return value
}

const results = []
const outDir = "D:/claudework/magpie-tianxiai/captures/stage0.5"
mkdirSync(outDir, { recursive: true })

const argIds = process.argv.slice(2).filter((a) => /^\d+$/.test(a))
const loginids = argIds.length ? argIds : ["10365270560", "99999999999", "1"]

console.log("=== A. 多 loginid：v4 换 JWT + 额度查询 ===\n")
for (const lid of loginids) {
  const t = await getJwt(lid)
  console.log(`loginid=${mask(lid)}  v4 http=${t.httpStatus} code=${t.code} jwtLen=${t.jwt.length}`)
  console.log(`  JWT.payload = ${JSON.stringify(t.payload)}`)
  const q = await postBiz("ai-business-plat/api/v1/energyuser", { __loginid: lid }, t.jwt)
  console.log(`  energyuser http=${q.httpStatus} -> ${JSON.stringify(digest(q.json) ?? q.text.slice(0, 200))}`)
  console.log()
  results.push({ kind: "loginid", loginid: mask(lid), jwtLen: t.jwt.length, payload: t.payload, query: q.json ?? q.text })
}

console.log("\n=== B. 同一 loginid，改 uuid/hashSn/mt：JWT 与额度是否变化 ===\n")
const base = loginids[0]
const variants = [
  { name: "默认假值", uuid: "1a1f47ca3a25d12", hashSn: "-", mt: "-" },
  { name: "换 uuid", uuid: "ffffffffffffffff", hashSn: "-", mt: "-" },
  { name: "换 hashSn", uuid: "1a1f47ca3a25d12", hashSn: "0123456789abcdef0123456789abcdef", mt: "-" },
  { name: "换 mt", uuid: "1a1f47ca3a25d12", hashSn: "-", mt: "82WM" },
  { name: "三者全换", uuid: "0000000000000001", hashSn: "deadbeefdeadbeefdeadbeefdeadbeef", mt: "21BN" },
]
for (const v of variants) {
  const t = await getJwt(base, v)
  const sig = t.jwt ? t.jwt.split(".")[2].slice(0, 12) : "-"
  console.log(`[${v.name}] uuid=${v.uuid} hashSn=${v.hashSn.slice(0, 8)} mt=${v.mt}`)
  console.log(`  jwtLen=${t.jwt.length} payload=${JSON.stringify(t.payload)} sigHead=${sig}`)
  const q = await postBiz("ai-business-plat/api/v1/energyuser", { __loginid: base }, t.jwt)
  console.log(`  energyuser -> ${JSON.stringify(digest(q.json) ?? q.text.slice(0, 160))}`)
  results.push({ kind: "device-variant", variant: v, jwtLen: t.jwt.length, payload: t.payload, query: q.json ?? q.text })
  console.log()
}

writeFileSync(`${outDir}/energy-query.json`, JSON.stringify(sanitize(results), null, 2))
console.log(`完整结果已存到 ${outDir}/energy-query.json`)
