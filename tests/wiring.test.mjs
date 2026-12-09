import { test } from "node:test"
import assert from "node:assert/strict"
import { TianxiAuthPlugin } from "../index.mjs"
import { decodeBody } from "../lib/qoder-codec.mjs"
import { VPC_BASE, staticEntries } from "../lib/qoder-models.mjs"

function frame(chunk) {
  return `data: ${JSON.stringify({
    headers: { "Content-Type": ["application/json"] },
    body: JSON.stringify(chunk),
    statusCodeValue: 200,
    statusCode: "OK",
  })}\n\n`
}

const SSE = [
  frame({ choices: [{ delta: { role: "assistant", reasoning_content: "想" }, index: 0 }] }),
  frame({ choices: [{ delta: { content: "你" }, index: 0 }] }),
  frame({ choices: [{ delta: { content: "好" }, index: 0 }] }),
  frame({ choices: [{ delta: {}, finish_reason: "stop", index: 0 }] }),
  frame({ choices: [], usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 } }),
  `data: ${JSON.stringify({ headers: {}, body: "[DONE]", statusCodeValue: 200, statusCode: "OK" })}\n\n`,
].join("")

function sseResponse() {
  return new Response(SSE, { status: 200, headers: { "content-type": "text/event-stream" } })
}

function request(overrides = {}) {
  return {
    method: "POST",
    body: JSON.stringify({
      model: "mmodel",
      stream: true,
      messages: [{ role: "user", content: "打个招呼" }],
      ...overrides,
    }),
  }
}

test("loader.fetch 流式：OpenAI 请求 -> VPC COSY -> OpenAI SSE", async () => {
  const sat = "sat-live"
  let chatCall
  const plugin = await TianxiAuthPlugin({
    getSatToken: async () => sat,
    fetchVpcEntries: async () => [],
    fetchImpl: async (url, init) => {
      chatCall = { url: String(url), init }
      return sseResponse()
    },
  })

  const loader = await plugin.auth.loader(async () => ({}))
  const response = await loader.fetch(`${VPC_BASE}/chat/completions`, request())

  assert.equal(response.status, 200)
  assert.match(response.headers.get("content-type"), /text\/event-stream/)

  const text = await response.text()
  assert.match(text, /\ndata: \[DONE\]/)

  const chunks = text
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data: "))
    .map((line) => line.slice(6))
    .filter((data) => data !== "[DONE]")
    .map((data) => JSON.parse(data))

  assert.equal(chunks[0].object, "chat.completion.chunk")
  assert.equal(chunks[0].model, "mmodel")
  assert.equal(chunks[0].choices[0].delta.role, "assistant")

  const contents = chunks.flatMap((chunk) => chunk.choices.map((choice) => choice.delta.content)).filter(Boolean)
  assert.deepEqual(contents, ["你", "好"])
  const reasoning = chunks.flatMap((chunk) => chunk.choices.map((choice) => choice.delta.reasoning_content)).filter(Boolean)
  assert.deepEqual(reasoning, ["想"])

  const final = chunks[chunks.length - 1]
  assert.equal(final.choices[0].finish_reason, "stop")
  assert.deepEqual(final.usage, { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 })

  // 上游请求是 COSY 编码的，解出来核对关键字段
  assert.equal(chatCall.init.headers.Authorization, `Bearer ${sat}`)
  assert.equal(chatCall.init.headers["User-Agent"], "Bun/1.4.2")
  const body = JSON.parse(decodeBody(chatCall.init.body))
  assert.equal(body.model_config.key, "mmodel")
  assert.equal(body.business.model_key, "mmodel")
  assert.equal(body.session_type, "qoderclicn")
  assert.equal(body.stream, true)
  assert.deepEqual(body.messages[1], { role: "user", content: "打个招呼" })
})

test("loader.fetch 非流式：返回 OpenAI chat.completion JSON", async () => {
  const plugin = await TianxiAuthPlugin({
    getSatToken: async () => "sat",
    fetchVpcEntries: async () => [],
    fetchImpl: async () => sseResponse(),
  })
  const loader = await plugin.auth.loader(async () => ({}))

  const response = await loader.fetch(`${VPC_BASE}/chat/completions`, request({ stream: false }))
  assert.equal(response.status, 200)
  assert.match(response.headers.get("content-type"), /application\/json/)

  const payload = await response.json()
  assert.equal(payload.object, "chat.completion")
  assert.equal(payload.model, "mmodel")
  assert.deepEqual(payload.choices[0].message, {
    role: "assistant",
    content: "你好",
    reasoning_content: "想",
  })
  assert.equal(payload.choices[0].finish_reason, "stop")
  assert.deepEqual(payload.usage, { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 })
})

test("上游 401 时换新 sat 重试一次", async () => {
  let satReads = 0
  let invalidations = 0
  let calls = 0
  const seen = []

  const plugin = await TianxiAuthPlugin({
    getSatToken: async () => {
      satReads += 1
      return satReads === 1 ? "sat-one" : "sat-two"
    },
    invalidateSatToken: () => {
      invalidations += 1
    },
    fetchVpcEntries: async () => [],
    fetchImpl: async (url, init) => {
      calls += 1
      seen.push(init.headers.Authorization)
      if (calls === 1) return new Response("unauthorized", { status: 401 })
      return sseResponse()
    },
  })

  const loader = await plugin.auth.loader(async () => ({}))
  const response = await loader.fetch(`${VPC_BASE}/chat/completions`, request())

  assert.equal(response.status, 200)
  assert.match(await response.text(), /"text":"你"|"content":"你"/)
  assert.equal(invalidations, 1)
  assert.deepEqual(seen, ["Bearer sat-one", "Bearer sat-two"])
})

test("上游 429 返回 OpenAI rate_limit_error", async () => {
  const plugin = await TianxiAuthPlugin({
    getSatToken: async () => "sat",
    fetchVpcEntries: async () => [],
    fetchImpl: async () => new Response("too many", { status: 429 }),
  })
  const loader = await plugin.auth.loader(async () => ({}))

  const response = await loader.fetch(`${VPC_BASE}/chat/completions`, request())
  assert.equal(response.status, 429)
  const payload = await response.json()
  assert.equal(payload.error.type, "rate_limit_error")
})

test("模型 id 带 provider 前缀时也能解析", async () => {
  const plugin = await TianxiAuthPlugin({
    getSatToken: async () => "sat",
    fetchVpcEntries: async () => [],
    fetchImpl: async () => sseResponse(),
  })
  const loader = await plugin.auth.loader(async () => ({}))
  const response = await loader.fetch(
    `${VPC_BASE}/chat/completions`,
    request({ model: "tianxiai/mmodel" }),
  )
  assert.equal(response.status, 200)
})

test("静态回退表仍然包含 14 个模型", () => {
  assert.equal(staticEntries().length, 14)
})
