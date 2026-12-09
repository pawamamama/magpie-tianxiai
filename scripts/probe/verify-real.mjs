import { readFileSync } from "node:fs"
import { createSign, createPublicKey, createVerify } from "node:crypto"

const PEM = readFileSync("D:/claudework/magpie-tianxiai/scripts/capture/keys/tianxi-sign.pem", "utf8")

// 真实请求（world-cup/config，成功过）
const real = {"appId":"1779738197186944","sign_type":"RSA2","timestamp":1795103728033,"nonce":"4fdede34d81840c0aef8b404155d670c","version":"1.0","sign":"BUBujb5Vkcy7YBybubZEdUjszJ4T+Acbg5H4rXr0Hh834Cq/1s80y1i+7P7PSQxVGWcc4QDol9KOJVm0k4hFRlDhnKc698m0VRnOL9taBoGSx4thhSaGm5ptMV8f4eXS47p6hkZXYLAWRsf35Wu3ixapwsFkJimi34pEOizsRAg="}

const { sign, ...rest } = real
const canonical = (o) => Object.keys(o).sort().filter(k=>{const v=o[k];return v!==undefined&&v!==null&&v!==""&&!Number.isNaN(v)&&Object.prototype.toString.call(v)!=="[object Object]"&&Object.prototype.toString.call(v)!=="[object Array]"}).map(k=>`${k}=${o[k]}`).join("&")

const msg = canonical(rest)
console.log("待签串:", msg)

const pub = createPublicKey(PEM)
const v = createVerify("RSA-SHA256")
v.update(msg, "utf8")
console.log("签名验证:", v.verify(pub, sign, "base64") ? "✅ 通过" : "❌ 失败")

// 也试几种变体
for (const [name, s] of [
  ["含 sign 空位", canonical({...rest, sign: ""})],
  ["不排序", Object.entries(rest).map(([k,v])=>`${k}=${v}`).join("&")],
]) {
  const v2 = createVerify("RSA-SHA256"); v2.update(s, "utf8")
  console.log(`变体[${name}]:`, v2.verify(pub, sign, "base64") ? "✅" : "❌")
}
