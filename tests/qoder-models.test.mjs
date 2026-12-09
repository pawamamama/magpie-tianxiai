import { test } from "node:test"
import assert from "node:assert/strict"
import {
  MODELS_PATH,
  VPC_BASE,
  bareModelKey,
  clearModelCache,
  entryForKey,
  fetchVpcEntries,
  fetchVpcModels,
  getVpcEntries,
  normalizeEntry,
  staticEntries,
  toConfigModels,
  toMagpieModels,
} from "../lib/qoder-models.mjs"

function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  })
}

test("静态兜底有 14 个模型，key 与抓包一致", () => {
  const entries = staticEntries()
  assert.equal(entries.length, 14)
  const keys = entries.map((entry) => entry.key)
  for (const key of [
    "auto", "fast", "qmodel_latest", "qmodel_38max", "qfmodel", "jmodel",
    "dmodel", "dfmodel", "gmodel_latest", "gmodel", "gfmodel",
    "kmodel_latest", "kmodel", "mmodel",
  ]) {
    assert.ok(keys.includes(key), `缺少模型 ${key}`)
  }
  assert.ok(!keys.includes("mmodel_latest"), "不应有 mmodel_latest")
})

test("模型映射：id=key、name=display_name、context 取 context_config 最大值、output=32000", () => {
  const [entry] = staticEntries().filter((item) => item.key === "dfmodel")
  assert.equal(entry.id, "dfmodel")
  assert.equal(entry.name, "DeepSeek-Flash")
  assert.equal(entry.context, 1_000_000)
  assert.equal(entry.output, 32_000)
  assert.equal(entry.maxInputTokens, 180_000)
  assert.equal(entry.attachment, true)
  assert.equal(entry.reasoning, false)
})

test("normalizeEntry 在 context_config 缺失时回退 max_input_tokens", () => {
  const entry = normalizeEntry({
    key: "xmodel",
    display_name: "X",
    max_input_tokens: 96_000,
    is_vl: false,
    is_reasoning: true,
    format: "openai",
    source: "system",
  })
  assert.equal(entry.context, 96_000)
  assert.equal(entry.attachment, false)
  assert.equal(entry.reasoning, true)
})

test("toMagpieModels 返回 magpie 运行时形状", () => {
  const models = toMagpieModels(staticEntries())
  assert.equal(Object.keys(models).length, 14)
  const model = models.mmodel
  assert.equal(model.id, "mmodel")
  assert.equal(model.providerID, "tianxiai")
  assert.equal(model.name, "MiniMax-M3.1-Flash")
  assert.deepEqual(model.limit, { context: 1_000_000, output: 32_000 })
  assert.equal(model.api.npm, "@ai-sdk/openai-compatible")
  assert.equal(model.api.url, VPC_BASE)
  assert.equal(model.capabilities.toolcall, true)
  assert.equal(model.capabilities.attachment, true)
  assert.equal(model.capabilities.input.image, true)
  assert.equal(model.capabilities.output.text, true)
})

test("toConfigModels 返回 config 钩子的下划线形状", () => {
  const models = toConfigModels(staticEntries())
  const model = models.mmodel
  assert.equal(model.name, "MiniMax-M3.1-Flash")
  assert.equal(model.tool_call, true)
  assert.equal(model.attachment, true)
  assert.deepEqual(model.modalities, { input: ["text", "image"], output: ["text"] })
})

test("fetchVpcEntries 只取 chat 场景里 enable 的模型，并发出正确请求", async () => {
  let captured
  const sat = "sat-test"
  const response = {
    chat: [
      {
        key: "mmodel",
        display_name: "MiniMax-M3.1-Flash",
        enable: true,
        is_vl: true,
        is_reasoning: true,
        max_input_tokens: 180_000,
        context_config: { "1M": { token_count: 1_000_000 }, "200K": { token_count: 200_000 } },
      },
      { key: "disabled", display_name: "Disabled", enable: false },
    ],
    app: [{ key: "app-only", enable: true }],
  }

  const entries = await fetchVpcEntries(sat, {
    fetchImpl: async (url, init) => {
      captured = { url: String(url), init }
      return jsonResponse(response)
    },
  })

  assert.equal(entries.length, 1)
  assert.equal(entries[0].key, "mmodel")
  assert.equal(entries[0].context, 1_000_000)
  assert.equal(captured.url, VPC_BASE + MODELS_PATH)
  assert.equal(captured.init.method, "GET")
  assert.equal(captured.init.headers.Authorization, `Bearer ${sat}`)
  assert.equal(captured.init.headers.Accept, "application/json")
  assert.equal(captured.init.headers["User-Agent"], "Bun/1.4.2")
})

test("fetchVpcEntries 在 HTTP 非 200 时抛错并带 status", async () => {
  await assert.rejects(
    () => fetchVpcEntries("sat-test", {
      fetchImpl: async () => new Response("unauthorized", { status: 401 }),
    }),
    (error) => error.status === 401,
  )
})

test("fetchVpcModels 直接返回 magpie 模型表", async () => {
  const models = await fetchVpcModels("sat-test", {
    fetchImpl: async () => jsonResponse({
      chat: [{ key: "mmodel", display_name: "MiniMax-M3.1-Flash", enable: true, is_vl: true }],
    }),
  })
  assert.deepEqual(Object.keys(models), ["mmodel"])
  assert.equal(models.mmodel.capabilities.toolcall, true)
})

test("getVpcEntries 缓存同一 sat，force 时重新请求", async () => {
  clearModelCache()
  let calls = 0
  const fetchImpl = async () => {
    calls += 1
    return jsonResponse({ chat: [{ key: "mmodel", enable: true }] })
  }

  const first = await getVpcEntries("sat-a", { fetchImpl })
  const second = await getVpcEntries("sat-a", { fetchImpl })
  assert.equal(calls, 1)
  assert.equal(first, second)

  await getVpcEntries("sat-a", { fetchImpl, force: true })
  assert.equal(calls, 2)

  await getVpcEntries("sat-b", { fetchImpl })
  assert.equal(calls, 3)
})

test("bareModelKey 去 provider 前缀，entryForKey 精确匹配", () => {
  assert.equal(bareModelKey("mmodel"), "mmodel")
  assert.equal(bareModelKey("tianxiai/mmodel"), "mmodel")
  assert.equal(bareModelKey("tianxiai:mmodel"), "mmodel")
  assert.equal(bareModelKey(""), "")

  const entries = staticEntries()
  assert.equal(entryForKey(entries, "tianxiai/mmodel").key, "mmodel")
  assert.equal(entryForKey(entries, "nope"), null)
})
