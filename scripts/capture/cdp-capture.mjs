// 用 Chrome DevTools Protocol 抓天禧网页版的网络请求。
//
// 用法：
//   node cdp-capture.mjs --port 9222 --out captures/run1
//
// 前提：Chrome 用 --remote-debugging-port=9222 启动，并在其中打开 tianxi.cn 登录。
//
// 产出：
//   <out>/requests.jsonl   每条请求一行：url / method / 状态 / 关键请求头 / body
//   <out>/storage.json     localStorage 快照（token 打码）
//
// 只监听，不注入、不改请求。token 类字段一律打码后再落盘。

import { writeFileSync, mkdirSync, createWriteStream } from "node:fs"
import { join } from "node:path"

const argv = process.argv.slice(2)
const arg = (name, fallback) => {
  const i = argv.indexOf(`--${name}`)
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback
}

const PORT = Number(arg("port", "9222"))
const OUT = arg("out", join(process.cwd(), "captures", `run-${Date.now()}`))

// 打码：只对真正敏感的键。sign_type / sign 这类是协议字段，要看
const SECRET_KEYS = /^(access_token|refresh_token|token|ticket|secret|password|passwd|cookie|authorization|user_token|api_key|apikey)$/i
const isSecretKey = (k) => SECRET_KEYS.test(k) || /token$/i.test(k)
const redact = (obj, depth = 0) => {
  if (depth > 6 || obj == null) return obj
  if (typeof obj === "string") return obj.length > 300 ? `${obj.slice(0, 40)}…[${obj.length} chars]` : obj
  if (Array.isArray(obj)) return obj.slice(0, 20).map((v) => redact(v, depth + 1))
  if (typeof obj !== "object") return obj
  const out = {}
  for (const [k, v] of Object.entries(obj)) {
    if (isSecretKey(k) && typeof v === "string" && v.length > 8) {
      out[k] = `[REDACTED ${v.length} chars]`
    } else {
      out[k] = redact(v, depth + 1)
    }
  }
  return out
}

// CDP 的 headers 有时是对象，有时是 [{name,value}]，两种都接
const headersToObj = (list) => {
  const out = {}
  const put = (k, v) => {
    const s = String(v ?? "")
    out[k] = isSecretKey(k) && s.length > 8 ? `[REDACTED ${s.length} chars]` : s
  }
  if (Array.isArray(list)) for (const h of list) put(h?.name ?? "", h?.value)
  else if (list && typeof list === "object") for (const [k, v] of Object.entries(list)) put(k, v)
  return out
}

async function getTargets() {
  const res = await fetch(`http://127.0.0.1:${PORT}/json/list`)
  return res.json()
}

function connect(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url)
    const pending = new Map()
    let id = 0
    const handlers = new Map()

    ws.onopen = () => resolve({ send, on, close })
    ws.onerror = (e) => reject(new Error(`WebSocket error: ${e?.message ?? "unknown"}`))
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data)
      if (msg.id && pending.has(msg.id)) {
        const { resolve: r, reject: j } = pending.get(msg.id)
        pending.delete(msg.id)
        msg.error ? j(new Error(msg.error.message)) : r(msg.result)
        return
      }
      const list = handlers.get(msg.method)
      if (list) for (const fn of list) fn(msg.params)
    }

    function send(method, params = {}) {
      const msgId = ++id
      return new Promise((r, j) => {
        pending.set(msgId, { resolve: r, reject: j })
        ws.send(JSON.stringify({ id: msgId, method, params }))
      })
    }
    function on(method, fn) {
      if (!handlers.has(method)) handlers.set(method, [])
      handlers.get(method).push(fn)
    }
    function close() {
      ws.close()
    }
  })
}

async function main() {
  mkdirSync(OUT, { recursive: true })
  const log = createWriteStream(join(OUT, "requests.jsonl"), { flags: "a" })

  let targets
  try {
    targets = await getTargets()
  } catch (e) {
    console.error(`连不上 Chrome 调试端口 ${PORT}。先这样启动 Chrome：`)
    console.error(`  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" --remote-debugging-port=${PORT} --user-data-dir="%TEMP%\\tx-capture"`)
    process.exit(1)
  }

  const pages = targets.filter((t) => t.type === "page" && t.webSocketDebuggerUrl)
  if (!pages.length) {
    console.error("没有可调试的页面。先在 Chrome 里打开 https://tianxi.cn")
    process.exit(1)
  }

  console.log(`连上 ${pages.length} 个页面，开始录制…`)
  for (const p of pages) console.log(`  - ${p.title} ${p.url}`)

  const requests = new Map() // requestId -> 记录

  for (const page of pages) {
    const cdp = await connect(page.webSocketDebuggerUrl)
    await cdp.send("Network.enable", { maxTotalBufferSize: 100 * 1024 * 1024 })
    await cdp.send("Runtime.enable")

    cdp.on("Network.requestWillBeSent", (e) => {
      const rec = {
        ts: new Date().toISOString(),
        requestId: e.requestId,
        method: e.request.method,
        url: e.request.url,
        headers: headersToObj(e.request.headers),
        postData: e.request.postData ? redact(e.request.postData.slice(0, 4000)) : undefined,
      }
      requests.set(e.requestId, rec)
    })

    cdp.on("Network.responseReceived", (e) => {
      const rec = requests.get(e.requestId)
      if (rec) {
        rec.status = e.response.status
        rec.mimeType = e.response.mimeType
      }
    })

    cdp.on("Network.loadingFinished", async (e) => {
      const rec = requests.get(e.requestId)
      if (!rec) return
      // 只抓 API 响应，不抓 JS/CSS/图片
      const isApi = /\/api\/|\/cloud-|\/ai-business|chat\/completions|openai/.test(rec.url)
      if (isApi && (rec.mimeType ?? "").includes("json")) {
        try {
          const body = await cdp.send("Network.getResponseBody", { requestId: e.requestId })
          if (body?.body) {
            let parsed = body.body
            try {
              parsed = redact(JSON.parse(body.body))
            } catch {
              parsed = body.base64Encoded ? "[base64]" : body.body.slice(0, 2000)
            }
            rec.response = parsed
          }
        } catch {}
      }
      log.write(JSON.stringify(rec) + "\n")
      requests.delete(e.requestId)
    })
  }

  // localStorage 快照：定期把 token 类键名记下来（值打码）
  const dumpStorage = async () => {
    const out = {}
    for (const page of pages) {
      try {
        const cdp = await connect(page.webSocketDebuggerUrl)
        const r = await cdp.send("Runtime.evaluate", {
          expression: `JSON.stringify(Object.fromEntries(Object.entries(localStorage)))`,
          returnByValue: true,
        })
        if (r?.result?.value) {
          try {
            const raw = JSON.parse(r.result.value)
            out[page.url] = redact(raw)
          } catch {}
        }
        cdp.close()
      } catch {}
    }
    writeFileSync(join(OUT, "storage.json"), JSON.stringify(out, null, 2))
  }

  const timer = setInterval(dumpStorage, 15000)
  await dumpStorage()

  console.log(`\n录制中… 产出目录：${OUT}`)
  console.log("现在去浏览器里：1) 登录 2) 点一次签到 3) 发一句话")
  console.log("按 Ctrl+C 结束。")

  process.on("SIGINT", async () => {
    clearInterval(timer)
    await dumpStorage()
    log.end()
    console.log(`\n已保存到 ${OUT}`)
    process.exit(0)
  })
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
