// 用签名调 ai/token/v5 换 AI_TOKEN，再用它调签到接口
import { readFileSync } from "node:fs"
import { createSign, createHash } from "node:crypto"
const PEM=readFileSync("D:/claudework/magpie-tianxiai/scripts/capture/keys/tianxi-sign.pem","utf8")
const APP_ID="1779738197186944", BASE="https://laa.lenovomm.com/xiaotian/"
const canonical=o=>Object.keys(o).sort().filter(k=>{const v=o[k];return v!==undefined&&v!==null&&v!==""&&!Number.isNaN(v)&&Object.prototype.toString.call(v)!=="[object Object]"&&Object.prototype.toString.call(v)!=="[object Array]"}).map(k=>`${k}=${o[k]}`).join("&")
const sign=s=>{const x=createSign("RSA-SHA256");x.update(s,"utf8");return x.sign(PEM,"base64")}
const signed=(extra={})=>{const t={appId:APP_ID,sign_type:"RSA2",timestamp:String(Date.now()),nonce:crypto.randomUUID().replace(/-/g,""),version:"1.0",...extra};t.sign=sign(canonical(t));return t}
const call=async(path,extra,hdr={})=>{const r=await fetch(BASE+path,{method:"POST",headers:{"Content-Type":"application/json",Origin:"https://tianxi.cn",Referer:"https://tianxi.cn/",...hdr},body:JSON.stringify(signed(extra))});return{status:r.status,body:await r.text()}}

const ACCESS_TOKEN = process.argv[2] || ""
console.log("用 access_token 长度:", ACCESS_TOKEN.length)
const r = await call("api/m/ai/token/v5", {
  realm: "tianxi.lenovo.ai",
  lenovoId: "10365270560",
  realusername: "",
  sn: "",
  clientVersion: "1.2.0.8071",
  hashSn: "-",
  uuid: "1a1f47ca3a25d12",
  mt: "-",
  merchantId: 1629071491026816,
  accessToken: ACCESS_TOKEN,
})
console.log("HTTP", r.status)
console.log(r.body.slice(0, 1000))
