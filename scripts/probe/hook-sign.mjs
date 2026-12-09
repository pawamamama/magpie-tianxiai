// 在页面里 hook fetch，抓一次完整请求体，然后离线复算签名
const list = await (await fetch("http://127.0.0.1:9222/json/list")).json()
const page = list.find(t => t.type === "page" && /tianxi\.cn/.test(t.url))
if (!page) { console.log("无天禧页面"); process.exit(1) }

const ws = new WebSocket(page.webSocketDebuggerUrl)
let id = 0; const pending = new Map()
ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) } }
const send = (method, params={}) => new Promise(r => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({id:i, method, params})) })
await new Promise(r => { ws.onopen = r })

// hook 住 XHR（axios 底层用 XHR），把完整 body 存到 window.__cap
const hook = `
(() => {
  if (window.__capHooked) return 'already';
  window.__capHooked = true;
  window.__cap = [];
  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function(m, u) { this.__u = u; this.__m = m; return origOpen.apply(this, arguments) };
  XMLHttpRequest.prototype.send = function(b) {
    if (this.__u && /energy|world-cup|token/.test(this.__u) && typeof b === 'string') {
      window.__cap.push({ url: this.__u, method: this.__m, body: b, headers: {} });
    }
    return origSend.apply(this, arguments);
  };
  return 'hooked';
})()
`
await send("Runtime.evaluate", { expression: hook, returnByValue: true })

// 触发一次请求：调用页面自己的接口（world-cup/config 无需登录）
const trigger = `
(async () => {
  try {
    const r = await fetch('https://laa.lenovomm.com/xiaotian-op/api/world-cup/config', {
      method: 'POST',
      headers: {'Content-Type':'application/json'},
      body: JSON.stringify({appId:'1779738197186944', sign_type:'RSA2', timestamp:String(Date.now()), nonce:'probe', version:'1.0', bizName:'x'})
    });
    return 'direct:' + r.status;
  } catch(e) { return 'err:' + e }
})()
`
await send("Runtime.evaluate", { expression: trigger, awaitPromise: true, returnByValue: true })

// 刷新页面，让应用自己发请求
await send("Page.enable", {})
await send("Page.reload", { ignoreCache: false })
await new Promise(r => setTimeout(r, 6000))

const got = await send("Runtime.evaluate", { expression: "JSON.stringify(window.__cap||[])", returnByValue: true })
const arr = JSON.parse(got.result?.result?.value || "[]")
console.log("捕获", arr.length, "条")
for (const x of arr.slice(0, 3)) {
  console.log("\n=== ", x.url)
  console.log("body:", x.body.slice(0, 800))
}
ws.close()
