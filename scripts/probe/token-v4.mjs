import { readFileSync } from "node:fs"
import { createSign, createCipheriv } from "node:crypto"
const PEM=readFileSync("D:/claudework/magpie-tianxiai/scripts/capture/keys/tianxi-sign.pem","utf8")
const APP_ID="1779738197186944", BASE="https://laa.lenovomm.com/xiaotian/"
const canonical=o=>Object.keys(o).sort().filter(k=>{const v=o[k];return v!==undefined&&v!==null&&v!==""&&!Number.isNaN(v)&&Object.prototype.toString.call(v)!=="[object Object]"&&Object.prototype.toString.call(v)!=="[object Array]"}).map(k=>`${k}=${o[k]}`).join("&")
const sign=s=>{const x=createSign("RSA-SHA256");x.update(s,"utf8");return x.sign(PEM,"base64")}
const call=async(path,extra)=>{const t={appId:APP_ID,sign_type:"RSA2",timestamp:String(Date.now()),nonce:crypto.randomUUID().replace(/-/g,""),version:"1.0",...extra};t.sign=sign(canonical(t));const r=await fetch(BASE+path,{method:"POST",headers:{"Content-Type":"application/json",Origin:"https://tianxi.cn",Referer:"https://tianxi.cn/"},body:JSON.stringify(t)});return{status:r.status,body:await r.text()}}

const KEY=Buffer.from("QUQ1M0MzMTE0MkMwNDYwMkFDQTVFQkU2NDNFMzE5Qjk=","base64")
const IV=Buffer.from("MUM1QTE1QzM3NDYyNEMyNw==","base64")
const aes=(s)=>{const c=createCipheriv("aes-256-cbc",KEY,IV);return Buffer.concat([c.update(String(s),"utf8"),c.final()]).toString("base64")}

const AT=process.argv[2]||""
const LID=process.argv[3]||"10365270560"
const UUID=process.argv[4]||"1a1f47ca3a25d12"
console.log("key len:",KEY.length,"iv len:",IV.length)
console.log("AES(loginid):",aes(LID).slice(0,40)+"...")

const mk=(extra)=>({realm:"tianxi.lenovo.ai",lenovoId:LID,realusername:"",clientVersion:"1.2.0.8071",hashSn:"-",uuid:UUID,mt:"-",version:"1.0",merchantId:1629071491026816,...extra})
for (const [name, extra] of [
  ["v4 sn=AES(loginid) 无lpsust", { ...mk({}), sn:aes(LID) }],
  ["v4 sn=AES(loginid) lpsust=AT", { ...mk({}), sn:aes(LID), lpsust:AT }],
  ["v4 sn=AES(loginid) accessToken=AT", { ...mk({}), sn:aes(LID), accessToken:AT }],
]) {
  const r = await call("api/m/ai/token/v4", extra)
  let code="?"; try{code=JSON.parse(r.body).code}catch{}
  console.log(`${name.padEnd(32)} code=${code} ${r.body.slice(0,150)}`)
}
