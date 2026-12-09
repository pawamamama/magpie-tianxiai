// 在页面上下文里直接调用签到接口（借用页面自己的签名函数与配置）
const list = await (await fetch("http://127.0.0.1:9222/json/list")).json()
const page = list.find(t => t.type === "page" && /tianxi\.cn/.test(t.url))
if (!page) { console.log("无页面"); process.exit(1) }
const ws = new WebSocket(page.webSocketDebuggerUrl)
let id=0; const pending=new Map()
ws.onmessage=ev=>{const m=JSON.parse(ev.data);if(m.id&&pending.has(m.id)){pending.get(m.id)(m);pending.delete(m.id)}}
const send=(me,pa={})=>new Promise(r=>{const i=++id;pending.set(i,r);ws.send(JSON.stringify({id:i,method:me,params:pa}))})
await new Promise(r=>{ws.onopen=r})

const expr = `
(async () => {
  const out = {};
  // 1) 看 window.AI_TOKEN 有没有（页面自己换来的 AI token）
  out.aiToken = window.AI_TOKEN ? ('len=' + window.AI_TOKEN.length + ' head=' + window.AI_TOKEN.slice(0,16)) : 'absent';

  // 2) 直接用页面的 localStorage access_token 调 getInfo，试 Authorization Bearer
  const at = localStorage.getItem('access_token') || '';
  const body = { appId: '1779738197186944', sign_type: 'RSA2', timestamp: String(Date.now()),
                 nonce: crypto.randomUUID().replace(/-/g,''), version: '1.0', bizName: 'checkin' };
  try {
    const r = await fetch('https://laa.lenovomm.com/xiaotian/api/m/energy/checkin/getInfo', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + (window.AI_TOKEN || at) },
      body: JSON.stringify(body),
    });
    out.getInfo = r.status + ' ' + (await r.text()).slice(0, 300);
  } catch (e) { out.getInfoErr = String(e); }
  return JSON.stringify(out, null, 2);
})()
`
const r = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true })
console.log(r.result?.result?.value ?? JSON.stringify(r))
ws.close()
