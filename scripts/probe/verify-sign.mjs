// 用硬编码私钥复现签名，并真实调用签到接口
import { readFileSync } from "node:fs"
import { createSign } from "node:crypto"

const PEM = readFileSync("D:/claudework/magpie-tianxiai/scripts/capture/keys/tianxi-sign.pem", "utf8")
const APP_ID = "1779738197186944"
const BASE = "https://laa.lenovomm.com/xiaotian/"

// 对应网页版 v(e)：按 key 排序，跳过空值/对象/数组，拼 k=v&k=v
const canonical = (o) =>
  Object.keys(o).sort()
    .filter((k) => {
      const v = o[k]
      return v !== undefined && v !== null && v !== "" && !Number.isNaN(v)
        && Object.prototype.toString.call(v) !== "[object Object]"
        && Object.prototype.toString.call(v) !== "[object Array]"
        && Object.prototype.toString.call(v) !== "[object File]"
    })
    .map((k) => `${k}=${o[k]}`).join("&")

// 对应网页版 T(e)：SHA256withRSA，输出 base64
const sign = (s) => {
  const x = createSign("RSA-SHA256")
  x.update(s, "utf8")
  return x.sign(PEM, "base64")
}

// 对应网页版 I(e)
const signed = (extra = {}) => {
  const t = {
    appId: APP_ID,
    sign_type: "RSA2",
    timestamp: String(Date.now()),
    nonce: crypto.randomUUID().replace(/-/g, ""),
    version: "1.0",
    ...extra,
  }
  t.sign = sign(canonical(t))
  return t
}

const call = async (path, extra) => {
  const body = signed(extra)
  const r = await fetch(BASE + path, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://tianxi.cn", Referer: "https://tianxi.cn/" },
    body: JSON.stringify(body),
  })
  return { status: r.status, body: await r.text() }
}

console.log("=== 待签串示例 ===")
const demo = { appId: APP_ID, sign_type: "RSA2", timestamp: "1700000000000", nonce: "abc123", version: "1.0", bizName: "checkin" }
console.log(canonical(demo))
console.log()
console.log("=== 1) checkin/getDesc（公开，不需要 token）===")
console.log(JSON.stringify(await call("api/m/energy/checkin/getDesc", { bizName: "checkin" }), null, 2).slice(0, 900))
