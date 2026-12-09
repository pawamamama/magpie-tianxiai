const list = await (await fetch("http://127.0.0.1:9222/json/list")).json()
const page = list.find(t => t.type === "page" && /tianxi\.cn/.test(t.url))
if (!page) { console.log("无页面"); process.exit(1) }
const ws = new WebSocket(page.webSocketDebuggerUrl)
let id=0; const pending=new Map()
ws.onmessage = ev => { const m=JSON.parse(ev.data); if(m.id&&pending.has(m.id)){pending.get(m.id)(m);pending.delete(m.id)} }
const send=(method,params={})=>new Promise(r=>{const i=++id;pending.set(i,r);ws.send(JSON.stringify({id:i,method,params}))})
await new Promise(r=>{ws.onopen=r})
const r = await send("Runtime.evaluate", { expression: `
(() => {
  const ls = Object.fromEntries(Object.entries(localStorage));
  const st = ls.AI_BROWSER_AUTH_STATE ? JSON.parse(ls.AI_BROWSER_AUTH_STATE) : null;
  return JSON.stringify({
    at_len: (ls.access_token||'').length,
    at_head: (ls.access_token||'').slice(0,24),
    rt_len: (ls.refresh_token||'').length,
    at_time: ls.access_token_time,
    auth_state_keys: st ? Object.keys(st) : null,
    auth_state_token_len: st?.token?.length ?? null,
  });
})()`, returnByValue: true })
console.log(r.result?.result?.value ?? JSON.stringify(r))
ws.close()
