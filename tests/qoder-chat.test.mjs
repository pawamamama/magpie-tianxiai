import { test } from "node:test"
import assert from "node:assert/strict"
import { decodeBody, encodeBody } from "../lib/qoder-codec.mjs"
import {
  CHAT_PATH,
  MAX_OUTPUT_TOKENS,
  buildVpcBody,
  collectVpcChat,
  systemTextOf,
  vpcChatEvents,
} from "../lib/qoder-chat.mjs"
import { VPC_BASE } from "../lib/qoder-models.mjs"

const ENTRY = {
  key: "mmodel",
  name: "MiniMax-M3.1-Flash",
  attachment: true,
  reasoning: true,
  maxInputTokens: 180_000,
  format: "openai",
  source: "system",
}

// 与 2026-12-09 抓包完全一致的信封形状。
function frame(chunk) {
  const envelope = {
    headers: { "Content-Type": ["application/json"] },
    body: JSON.stringify(chunk),
    statusCodeValue: 200,
    statusCode: "OK",
  }
  return `data: ${JSON.stringify(envelope)}\n\n`
}

function statusFrame(status) {
  const envelope = { headers: {}, body: "", statusCodeValue: status, statusCode: "ERR" }
  return `data: ${JSON.stringify(envelope)}\n\n`
}

function doneFrame() {
  return `data: ${JSON.stringify({ headers: {}, body: "[DONE]", statusCodeValue: 200, statusCode: "OK" })}\n\n`
}

function delta(value) {
  return frame({ choices: [{ delta: value, index: 0 }] })
}

const SSE = [
  delta({ reasoning_content: "先想一下", role: "assistant" }),
  delta({ content: "你" }),
  delta({ content: "好" }),
  frame({ choices: [{ delta: {}, finish_reason: "stop", index: 0 }] }),
  frame({ choices: [], usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 } }),
  doneFrame(),
].join("")

test("buildVpcBody 字段与抓包一致", () => {
  const chat = {
    model: "mmodel",
    stream: true,
    max_tokens: 1024,
    messages: [
      { role: "system", content: "你是测试助手" },
      { role: "user", content: "你好" },
    ],
    tools: [{ type: "function", function: { name: "ping", parameters: { type: "object" } } }],
  }

  const body = buildVpcBody(chat, ENTRY, {
    now: 1_796_784_178_706,
    requestId: "req-1",
    requestSetId: "set-1",
    sessionId: "sess-1",
  })

  assert.equal(body.request_id, "req-1")
  assert.equal(body.request_set_id, "set-1")
  assert.equal(body.chat_record_id, "req-1")
  assert.equal(body.session_id, "sess-1")
  assert.equal(body.stream, true)
  assert.equal(body.chat_task, "FREE_INPUT")
  assert.equal(body.is_reply, true)
  assert.equal(body.is_retry, false)
  assert.equal(body.source, 1)
  assert.equal(body.version, "3")
  assert.equal(body.agent_id, "agent_common")
  assert.equal(body.task_id, "common")
  assert.equal(body.session_type, "qoderclicn")
  assert.equal(body.aliyun_user_type, "")

  assert.deepEqual(body.model_config, {
    key: "mmodel",
    display_name: "MiniMax-M3.1-Flash",
    model: "",
    format: "openai",
    is_vl: true,
    is_reasoning: false,
    api_key: "",
    url: "",
    source: "system",
    max_input_tokens: 180_000,
  })

  assert.deepEqual(body.business, {
    product: "cli",
    version: "1.1.69",
    type: "agent",
    id: "set-1",
    name: "",
    begin_at: 1_796_784_178_706,
    stage: "start",
    model_key: "mmodel",
  })

  assert.deepEqual(body.parameters, { max_tokens: 1024, enable_thinking: false })
  assert.deepEqual(body.system, [{ type: "text", text: "你是测试助手" }])
  assert.deepEqual(body.messages, [
    { role: "system", content: [{ type: "text", text: "你是测试助手" }] },
    { role: "user", content: "你好" },
  ])
  assert.deepEqual(body.tools, chat.tools)
})

test("buildVpcBody 无 system 时用默认提示，无 tools 时不写 tools", () => {
  const body = buildVpcBody(
    { messages: [{ role: "user", content: "hi" }] },
    ENTRY,
  )
  assert.equal(body.system[0].text, "你是天禧AI，请用简体中文回答。")
  assert.equal("tools" in body, false)
  assert.equal(body.parameters.max_tokens, MAX_OUTPUT_TOKENS)
})

test("buildVpcBody 把 max_tokens 钳到 32000，内容数组只保留 text 块", () => {
  const body = buildVpcBody(
    {
      max_tokens: 999_999,
      messages: [
        { role: "user", content: [{ type: "text", text: "第一段" }, { type: "image_url", image_url: { url: "x" } }, { type: "text", text: "第二段" }] },
      ],
    },
    ENTRY,
  )
  assert.equal(body.parameters.max_tokens, 32_000)
  assert.deepEqual(body.messages[1].content, [
    { type: "text", text: "第一段" },
    { type: "text", text: "第二段" },
  ])
})

test("systemTextOf 拼接多个 system/developer 消息", () => {
  assert.equal(
    systemTextOf([
      { role: "system", content: "A" },
      { role: "user", content: "x" },
      { role: "developer", content: [{ type: "text", text: "B" }] },
    ]),
    "A\n\nB",
  )
})

test("vpcChatEvents 发送 COSY 请求并解析 SSE 信封", async () => {
  const sat = "sat-token-value"
  let captured

  const events = []
  for await (const event of vpcChatEvents({
    sat,
    entry: ENTRY,
    chat: { stream: true, messages: [{ role: "user", content: "hi" }] },
    fetchImpl: async (url, init) => {
      captured = { url: String(url), init }
      return new Response(SSE, { status: 200, headers: { "content-type": "text/event-stream" } })
    },
  })) {
    events.push(event)
  }

  assert.equal(captured.url, VPC_BASE + CHAT_PATH)
  assert.equal(captured.init.method, "POST")
  assert.equal(captured.init.headers.Authorization, `Bearer ${sat}`)
  assert.equal(captured.init.headers["Content-Type"], "application/json")
  assert.equal(captured.init.headers.Accept, "text/event-stream")
  assert.equal(captured.init.headers["User-Agent"], "Bun/1.4.2")

  const plain = decodeBody(captured.init.body)
  const body = JSON.parse(plain)
  assert.equal(body.session_type, "qoderclicn")
  assert.equal(body.model_config.key, "mmodel")
  assert.equal(body.business.model_key, "mmodel")
  assert.equal(body.stream, true)

  assert.deepEqual(
    events.filter((event) => event.type === "content").map((event) => event.text),
    ["你", "好"],
  )
  assert.deepEqual(
    events.filter((event) => event.type === "reasoning").map((event) => event.text),
    ["先想一下"],
  )
  assert.equal(events.find((event) => event.type === "finish").reason, "stop")
  assert.deepEqual(events.find((event) => event.type === "usage").usage, {
    prompt_tokens: 5,
    completion_tokens: 2,
    total_tokens: 7,
  })
})

test("collectVpcChat 把事件收成一条完整结果", async () => {
  const result = await collectVpcChat(vpcChatEvents({
    sat: "sat",
    entry: ENTRY,
    chat: { messages: [{ role: "user", content: "hi" }] },
    fetchImpl: async () => new Response(SSE, { status: 200, headers: { "content-type": "text/event-stream" } }),
  }))

  assert.equal(result.content, "你好")
  assert.equal(result.reasoning, "先想一下")
  assert.equal(result.finish, "stop")
  assert.deepEqual(result.usage, { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 })
})

test("上游信封 statusCodeValue 非 200 时产出 error 事件", async () => {
  const events = []
  for await (const event of vpcChatEvents({
    sat: "sat",
    entry: ENTRY,
    chat: { messages: [{ role: "user", content: "hi" }] },
    fetchImpl: async () => new Response(statusFrame(401), { status: 200, headers: { "content-type": "text/event-stream" } }),
  })) {
    events.push(event)
  }
  assert.equal(events.length, 1)
  assert.equal(events[0].type, "error")
  assert.equal(events[0].status, 401)
})

test("上游 HTTP 非 200 时 vpcChatEvents 抛带 status 的错误", async () => {
  await assert.rejects(
    () => collectVpcChat(vpcChatEvents({
      sat: "sat",
      entry: ENTRY,
      chat: { messages: [{ role: "user", content: "hi" }] },
      fetchImpl: async () => new Response("nope", { status: 429 }),
    })),
    (error) => error.status === 429 && !error.message.includes("sat"),
  )
})

test("非 SSE 的 JSON 响应也能解析（整条 envelope）", async () => {
  const payload = JSON.stringify({
    body: JSON.stringify({ choices: [{ message: { role: "assistant", content: "直接回答" } }] }),
    statusCodeValue: 200,
  })
  const result = await collectVpcChat(vpcChatEvents({
    sat: "sat",
    entry: ENTRY,
    chat: { messages: [{ role: "user", content: "hi" }] },
    fetchImpl: async () => new Response(payload, { status: 200, headers: { "content-type": "application/json" } }),
  }))
  assert.equal(result.content, "直接回答")
})

test("COSY 编码的整段响应也能兜底解码", async () => {
  const inner = { choices: [{ delta: { content: "兜底" } }] }
  const wire = encodeBody(JSON.stringify({ body: JSON.stringify(inner), statusCodeValue: 200 }))
  const result = await collectVpcChat(vpcChatEvents({
    sat: "sat",
    entry: ENTRY,
    chat: { messages: [{ role: "user", content: "hi" }] },
    fetchImpl: async () => new Response(wire, { status: 200, headers: { "content-type": "text/plain" } }),
  }))
  assert.equal(result.content, "兜底")
})
