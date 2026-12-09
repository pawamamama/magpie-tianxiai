// 注入钩子：通过 NODE_OPTIONS=--require 加载到天禧 runner 进程，
// 把它的 stdin 行记录到本地日志。仅本地诊断，读取时打码。
const fs = require("node:fs")

const LOG = "C:/claudework/magpie-tianxiai/captures/runner-stdin.log"

function log(line) {
  try {
    fs.appendFileSync(LOG, line + "\n")
  } catch {
    // 日志写失败不影响 runner
  }
}

log(`HOOK_LOADED pid=${process.pid} argv=${process.argv.slice(0, 3).join(" ")}`)

// 1) 包装 readline.createInterface，监听 line 事件（不消费数据）
try {
  const readline = require("node:readline")
  const orig = readline.createInterface
  readline.createInterface = function (opts) {
    const rl = orig.call(this, opts)
    rl.on("line", (line) => log(line))
    return rl
  }
  log("HOOK_READLINE_PATCHED")
} catch (e) {
  log("HOOK_READLINE_ERROR " + e.message)
}

// 2) 包装 process.stdin.on('data')，兜底记录原始 chunk
try {
  const origOn = process.stdin.on
  process.stdin.on = function (event, handler) {
    if (event === "data") {
      const wrapped = function (chunk) {
        try {
          log(String(chunk))
        } catch {}
        return handler.apply(this, arguments)
      }
      return origOn.call(this, event, wrapped)
    }
    return origOn.call(this, event, handler)
  }
  log("HOOK_STDIN_PATCHED")
} catch (e) {
  log("HOOK_STDIN_ERROR " + e.message)
}
