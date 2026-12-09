import { readFileSync, writeFileSync } from "node:fs"
import { createSign } from "node:crypto"
const PEM = readFileSync("D:/claudework/magpie-tianxiai/scripts/capture/keys/tianxi-sign.pem", "utf8")
const APP_ID = "1779738197186944"
const canonical = (o) => Object.keys(o).sort().filter((k)=>{const v=o[k];return v!==undefined&&v!==null&&v!==""&&!Number.isNaN(v)&&Object.prototype.toString.call(v)!=="[object Object]"&&Object.prototype.toString.call(v)!=="[object Array]"}).map(k=>`${k}=${o[k]}`).join("&")
const sign = (s) => { const x=createSign("RSA-SHA256"); x.update(s,"utf8"); return x.sign(PEM,"base64") }
const t = { appId: APP_ID, sign_type:"RSA2", timestamp:String(Date.now()), nonce:crypto.randomUUID().replace(/-/g,""), version:"1.0", bizName:"checkin" }
t.sign = sign(canonical(t))
const r = await fetch("https://laa.lenovomm.com/xiaotian/api/m/energy/checkin/getDesc", {
  method:"POST", headers:{"Content-Type":"application/json",Origin:"https://tianxi.cn",Referer:"https://tianxi.cn/"},
  body: JSON.stringify(t),
})
const txt = await r.text()
writeFileSync("D:/claudework/magpie-tianxiai/captures/fields-error.txt", txt)
const fields = [...new Set([...txt.matchAll(/on field '([a-zA-Z0-9]+)'/g)].map(m=>m[1]))]
console.log("HTTP", r.status, "| 字段数", fields.length)
console.log(fields.join("\n"))
