// 用 CDP Fetch 域截获请求的完整 body（CDP 的 postData 会被截断）
const list = await (await fetch("http://127.0.0.1:9222/json/list")).json()
const page = list.find(t => t.type === "page" && /tianxi\.cn/.test(t.url))
if (!page) { console.log("无页面"); process.exit(1) }

const ws = new WebSocket(page.webSocketDebuggerUrl)
let id = 0; const pending = new Map(); const handlers = new Map()
ws.onmessage = ev => {
  const m = JSON.parse(ev.data)
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return }
  for (const f of handlers.get(m.method) ?? []) f(m.params)
}
const send = (method, params={}) => new Promise(r => { const i=++id; pending.set(i,r); ws.send(JSON.stringify({id:i,method,params})) })
const on = (m,f) => { if(!handlers.has(m)) handlers.set(m,[]); handlers.get(m).push(f) }
await new Promise(r => { ws.onopen = r })

const found = []
on("Fetch.requestPaused", async (p) => {
  const url = p.request.url
  if (/energy|world-cup|ai\/token/.test(url)) {
    found.push({ url, method: p.request.method, postData: p.request.postData })
    console.log("\n=== ", url)
    console.log(p.request.postData ?? "(no body)")
  }
  await send("Fetch.continueRequest", { requestId: p.requestId })
})

await send("Fetch.enable", { patterns: [{ urlPattern: "*laa.lenovomm.com*" }], requestStage: "Request" })
console.log("已开启拦截，刷新页面触发请求…")
await send("Page.enable", {})
await send("Page.reload", {})
await new Promise(r => setTimeout(r, 9000))
console.log("\n共捕获", found.length, "条")
ws.close()
