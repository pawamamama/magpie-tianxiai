import { readFileSync } from "node:fs"
import { createSign } from "node:crypto"
const PEM=readFileSync("D:/claudework/magpie-tianxiai/scripts/capture/keys/tianxi-sign.pem","utf8")
const APP_ID="1779738197186944", BASE="https://laa.lenovomm.com/xiaotian/"
const canonical=o=>Object.keys(o).sort().filter(k=>{const v=o[k];return v!==undefined&&v!==null&&v!==""&&!Number.isNaN(v)&&Object.prototype.toString.call(v)!=="[object Object]"&&Object.prototype.toString.call(v)!=="[object Array]"}).map(k=>`${k}=${o[k]}`).join("&")
const sign=s=>{const x=createSign("RSA-SHA256");x.update(s,"utf8");return x.sign(PEM,"base64")}
const call=async(path,extra)=>{const t={appId:APP_ID,sign_type:"RSA2",timestamp:String(Date.now()),nonce:crypto.randomUUID().replace(/-/g,""),version:"1.0",...extra};t.sign=sign(canonical(t));const r=await fetch(BASE+path,{method:"POST",headers:{"Content-Type":"application/json",Origin:"https://tianxi.cn",Referer:"https://tianxi.cn/"},body:JSON.stringify(t)});return{status:r.status,body:await r.text()}}

const AT = process.argv[2] || ""
const LID = process.argv[3] || "10365270560"
const UUID = process.argv[4] || "1a1f47ca3a25d12"
const common = { realm:"tianxi.lenovo.ai", lenovoId:LID, realusername:"", sn:"", clientVersion:"1.2.0.8071", hashSn:"-", uuid:UUID, mt:"-", version:"1.0", merchantId:1629071491026816 }

console.log("--- v3 + lpsust (=access_token) ---")
console.log(await call("api/m/ai/token/v3", { ...common, lpsust: AT }).then(r=>r.status+" "+r.body.slice(0,400)))
console.log("--- v5 + accessToken ---")
console.log(await call("api/m/ai/token/v5", { ...common, accessToken: AT }).then(r=>r.status+" "+r.body.slice(0,400)))
