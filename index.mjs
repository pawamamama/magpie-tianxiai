import { randomUUID } from "node:crypto"
import {
  invalidateNativeToken,
  readNativeSignature,
  readNativeToken,
} from "./lib/native-auth.mjs"
import {
  canonicalizeFields,
  getSatToken,
  invalidateSatToken,
} from "./lib/qoder-auth.mjs"
import {
  NPM_PACKAGE,
  VPC_BASE,
  bareModelKey,
  entryForKey,
  getVpcEntries,
  staticEntries,
  toConfigModels,
  toMagpieModels,
} from "./lib/qoder-models.mjs"
import { collectVpcChat, vpcChatEvents } from "./lib/qoder-chat.mjs"

const PROVIDER_ID = "tianxiai"
const PROVIDER_NAME = "联想天禧"
const API_KEY = "tianxiai"

// 对外固定文案：不含原生脚本输出 / token 片段。
const NATIVE_MESSAGE = "未检测到已登录的天禧客户端"

// 能量接口：桌面端 RSA 签名 + 真实 v4 token。
const ENERGY_URL = "https://ai.lenovomm.com/ai-business-plat/api/v1/energyuser"
const ENERGY_APP_ID = "1278838902960768"
const ENERGY_ORIGIN = "https://tianxi.cn"
const ENERGY_CACHE_MS = 60_000

// input 可能是字符串、URL 或 Request，统一取出 URL。
function requestUrl(input) {
  if (typeof input === "string") return input
  if (input instanceof URL) return input.toString()
  if (input && typeof input.url === "string") return input.url
  return ""
}

function requestMethod(input, init) {
  if (typeof init?.method === "string") return init.method.toUpperCase()
  if (input && typeof input.method === "string") return input.method.toUpperCase()
  return "GET"
}

// OpenAI 兼容错误体；绝不带 token 或上游响应体原文。
function errorResponse(status, type, message) {
  return new Response(
    JSON.stringify({ error: { message, type, code: type } }),
    { status, headers: { "content-type": "application/json" } },
  )
}

function statusOf(error) {
  if (typeof error?.status === "number") return error.status
  if (typeof error?.code === "number") return error.code
  const match = /HTTP\s+(\d{3})/.exec(String(error?.message ?? ""))
  return match ? Number(match[1]) : undefined
}

function isAuthFailure(error) {
  const status = statusOf(error)
  return status === 401 || status === 403
}

function mapError(error) {
  if (error?.code === "NATIVE_UNAVAILABLE" || error?.code === "SAT_UNAVAILABLE") {
    return errorResponse(401, "authentication_error", NATIVE_MESSAGE)
  }
  const status = statusOf(error)
  if (status === 401 || status === 403) {
    return errorResponse(401, "authentication_error", NATIVE_MESSAGE)
  }
  if (status === 429) {
    return errorResponse(429, "rate_limit_error", "天禧上游限流，请稍后重试")
  }
  if (status === 400 || status === 404) {
    const message = String(error?.message ?? "")
    return errorResponse(400, "invalid_request_error", message.startsWith("未知模型") ? message : "请求参数无效")
  }
  return errorResponse(500, "api_error", "天禧上游请求失败")
}

async function readJsonBody(input, init) {
  if (typeof init?.body === "string") return JSON.parse(init.body)
  if (init?.body instanceof Uint8Array) return JSON.parse(new TextDecoder().decode(init.body))
  if (init?.body && typeof init.body === "object") return init.body
  if (input && typeof input.text === "function" && typeof input.method === "string") {
    return JSON.parse(await input.text())
  }
  return null
}

// 把已经取出的第一帧接回剩余帧，保持原始顺序。
async function* replay(iterator, first) {
  if (first.done) return
  yield first.value
  for (;;) {
    const next = await iterator.next()
    if (next.done) return
    yield next.value
  }
}

function isAuthEvent(event) {
  return event?.type === "error" && (event.status === 401 || event.status === 403)
}

function eventErrorResponse(event) {
  const status = Number(event?.status) || 502
  if (status === 401 || status === 403) return errorResponse(401, "authentication_error", NATIVE_MESSAGE)
  if (status === 429) return errorResponse(429, "rate_limit_error", "天禧上游限流，请稍后重试")
  if (status === 400) return errorResponse(400, "invalid_request_error", "天禧上游拒绝了该请求")
  return errorResponse(500, "api_error", "天禧上游请求失败")
}

// 从能量响应里取余额；字段缺失按 0，非数字视为失败。
function energyWindows(data) {
  const current = Number(data?.currPoints ?? 0)
  const expire = Number(data?.expirePoints ?? 0)
  if (!Number.isFinite(current) || !Number.isFinite(expire)) return null
  return [{ name: "能量", balance: current + expire, unit: "能量" }]
}

export async function TianxiAuthPlugin(options = {}) {
  // 测试注入点：spawnImpl / readNativeToken / readNativeSignature / getSatToken /
  // fetchVpcEntries / invalidateSatToken / fetchImpl。
  const spawnImpl = options.spawnImpl
  const readToken = options.readNativeToken
    ?? (() => readNativeToken({ spawnImpl }))
  const readSignature = options.readNativeSignature
    ?? ((canonical) => readNativeSignature(canonical, { spawnImpl }))
  const invalidateNative = options.invalidateNativeToken ?? invalidateNativeToken
  const callFetch = (...args) => (options.fetchImpl ?? globalThis.fetch)(...args)

  const getSat = options.getSatToken
    ?? (() => getSatToken({ readToken, readSignature, fetchImpl: callFetch }))
  const invalidateSat = options.invalidateSatToken ?? invalidateSatToken
  const fetchEntries = options.fetchVpcEntries
    ?? ((sat) => getVpcEntries(sat, { fetchImpl: callFetch }))

  // 能量卡片缓存：避免每次打开设置页都跑一次原生初始化。
  let energyCache = null

  // 先试实时列表，失败再落到 14 个静态模型。返回条目而不是模型对象，
  // 因为聊天请求还需要 model_config 的原始字段。
  async function resolveEntry(sat, model) {
    let entries = null
    try {
      entries = await fetchEntries(sat)
    } catch {
      entries = null
    }
    const live = entryForKey(entries, model)
    if (live) return live
    return entryForKey(staticEntries(), model)
  }

  /**
   * 同一请求内最多重试一次鉴权失败：丢弃旧 sat，换新 sat 再来。
   * 非鉴权错误原样抛出。
   */
  async function openChat({ chat, model, stream }) {
    let force = false
    for (;;) {
      const sat = await getSat()
      const entry = await resolveEntry(sat, model)
      if (!entry) {
        const error = new Error(`未知模型：${bareModelKey(model)}`)
        error.status = 400
        throw error
      }

      const iterator = vpcChatEvents({ sat, entry, chat, fetchImpl: callFetch })[Symbol.asyncIterator]()
      try {
        const first = await iterator.next()
        if (!first.done && isAuthEvent(first.value) && !force) {
          invalidateNative()
          invalidateSat()
          force = true
          continue
        }
        return { iterator, first, entry }
      } catch (error) {
        if (!force && isAuthFailure(error)) {
          invalidateNative()
          invalidateSat()
          force = true
          continue
        }
        throw error
      }
    }
  }

  async function respondStream({ chat, model }) {
    const { iterator, first, entry } = await openChat({ chat, model, stream: true })
    if (!first.done && first.value?.type === "error") return eventErrorResponse(first.value)

    const encoder = new TextEncoder()
    const id = `chatcmpl-${randomUUID()}`
    const created = Math.floor(Date.now() / 1000)
    const modelName = entry.key

    const body = new ReadableStream({
      async start(controller) {
        const send = (payload) => {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`))
        }
        const chunk = (delta, finishReason = null, usage) => ({
          id,
          object: "chat.completion.chunk",
          created,
          model: modelName,
          choices: [{ index: 0, delta, finish_reason: finishReason }],
          ...(usage ? { usage } : {}),
        })

        try {
          send(chunk({ role: "assistant" }))
          let finish = ""
          let usage = null
          for await (const event of replay(iterator, first)) {
            if (event.type === "error") {
              const error = new Error(event.message || "天禧上游请求失败")
              error.status = event.status || 502
              throw error
            }
            if (event.type === "reasoning") send(chunk({ reasoning_content: event.text }))
            if (event.type === "content") send(chunk({ content: event.text }))
            if (event.type === "tool_call") send(chunk({ tool_calls: [event.toolCall] }))
            if (event.type === "finish") finish = event.reason
            if (event.type === "usage") usage = event.usage
          }
          send(chunk({}, finish || "stop", usage))
          controller.enqueue(encoder.encode("data: [DONE]\n\n"))
          controller.close()
        } catch (error) {
          // 头已发出，只能让流以错误结束，由 SDK 侧感知。
          controller.error(error)
        }
      },
    })

    return new Response(body, {
      status: 200,
      headers: {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
      },
    })
  }

  async function respondJson({ chat, model }) {
    const { iterator, first, entry } = await openChat({ chat, model, stream: false })
    if (!first.done && first.value?.type === "error") return eventErrorResponse(first.value)

    const result = await collectVpcChat(replay(iterator, first))
    const message = { role: "assistant", content: result.content }
    if (result.reasoning) message.reasoning_content = result.reasoning
    if (result.toolCalls.length) {
      message.tool_calls = result.toolCalls
      message.content = result.content || null
    }

    const payload = {
      id: `chatcmpl-${randomUUID()}`,
      object: "chat.completion",
      created: Math.floor(Date.now() / 1000),
      model: entry.key,
      choices: [{ index: 0, message, finish_reason: result.finish || "stop" }],
      ...(result.usage ? { usage: result.usage } : {}),
    }
    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: { "content-type": "application/json" },
    })
  }

  return {
    config: async (config) => {
      config.provider ??= {}
      const was = config.provider[PROVIDER_ID] ?? {}
      config.provider[PROVIDER_ID] = {
        name: PROVIDER_NAME,
        npm: NPM_PACKAGE,
        api: VPC_BASE,
        ...was,
        // 快照在前、用户配置在后：不覆盖宿主已有的同名模型。
        models: { ...toConfigModels(staticEntries()), ...(was.models ?? {}) },
      }
    },

    provider: {
      id: PROVIDER_ID,
      // 实时列表为主；失败回退 14 个静态模型。
      async models(_provider, { auth } = {}) {
        const fallback = toMagpieModels(staticEntries())
        if (!auth) return fallback
        try {
          const sat = await getSat()
          const entries = await fetchEntries(sat)
          if (entries?.length) return toMagpieModels(entries)
        } catch {
          // 未登录 / 上游不可用都回退静态表，不阻断宿主启动
        }
        return fallback
      },
    },

    auth: {
      provider: PROVIDER_ID,
      // token 由 loader 每次从本机客户端读取，不做续期。
      refresh: async () => undefined,
      methods: [
        {
          type: "api",
          label: "使用本机天禧客户端（需已登录）",
          prompts: [
            {
              type: "text",
              key: "local",
              message: "输入 local（占位，不是账号；Key 同样只是占位）",
              // magpie 契约：通过返回 undefined，失败返回错误字符串（不是布尔值）。
              validate: (value) =>
                String(value ?? "").trim().toLowerCase() === "local"
                  ? undefined
                  : "请输入 local",
            },
          ],
        },
      ],
      async loader(getAuth) {
        const auth = await getAuth?.()
        // 没走登录流程就明确 401；绝不用游客/匿名身份回落。
        const signedIn = !!auth

        async function authFetch(input, init) {
          try {
            if (!signedIn) return errorResponse(401, "authentication_error", NATIVE_MESSAGE)

            const url = requestUrl(input)
            const method = requestMethod(input, init)

            // 少数 SDK 会先探 /models；用静态表回答，避免多跑一次原生读取。
            if (method === "GET" && /\/models(?:\?|$)/.test(url)) {
              const data = Object.values(toMagpieModels(staticEntries())).map((model) => ({
                id: model.id,
                object: "model",
                created: 0,
                owned_by: PROVIDER_ID,
              }))
              return new Response(JSON.stringify({ object: "list", data }), {
                status: 200,
                headers: { "content-type": "application/json" },
              })
            }

            if (method !== "POST" || !/\/chat\/completions(?:\?|$)/.test(url)) {
              return errorResponse(400, "invalid_request_error", "只支持 POST /chat/completions 请求")
            }

            let body
            try {
              body = await readJsonBody(input, init)
            } catch {
              return errorResponse(400, "invalid_request_error", "请求体不是合法 JSON")
            }
            if (!body || typeof body !== "object" || Array.isArray(body)) {
              return errorResponse(400, "invalid_request_error", "请求体不是合法 JSON 对象")
            }

            const chat = body
            const model = bareModelKey(body.model)
            if (!model) return errorResponse(400, "invalid_request_error", "缺少 model")

            return chat.stream === true
              ? await respondStream({ chat, model })
              : await respondJson({ chat, model })
          } catch (error) {
            return mapError(error)
          }
        }

        return { baseURL: VPC_BASE, apiKey: API_KEY, fetch: authFetch }
      },
      // 能量卡片：原生签名 + 真实 token 读 energyuser；失败只回固定文案。
      async usage(getAuth) {
        void getAuth
        if (energyCache && Date.now() < energyCache.expiresAt) {
          return energyCache.value
        }

        try {
          const { token } = await readToken()
          const common = {
            appId: ENERGY_APP_ID,
            nonce: randomUUID().replace(/-/g, ""),
            sign_type: "RSA2",
            timestamp: String(Date.now()),
            version: "1.0",
          }
          const sign = await readSignature(canonicalizeFields(common))
          const response = await callFetch(ENERGY_URL, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Origin: ENERGY_ORIGIN,
              Authorization: `Bearer ${token}`,
            },
            // 待签串覆盖公共字段；请求体只带 sign + 公共字段。
            body: JSON.stringify({ sign, ...common }),
          })

          if (!response?.ok) throw new Error("energy request failed")
          const payload = await response.json()
          if (!payload || payload.code !== 10000 || !payload.data) {
            throw new Error("energy response rejected")
          }

          const windows = energyWindows(payload.data)
          if (!windows) throw new Error("energy response invalid")

          const value = { windows }
          energyCache = { value, expiresAt: Date.now() + ENERGY_CACHE_MS }
          return value
        } catch {
          return { error: "读取天禧能量失败" }
        }
      },
    },
  }
}

export default TianxiAuthPlugin
