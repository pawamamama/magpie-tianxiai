# REPORT · 2026-12-09 · 天禧流式文本桥

## 结论

**完成（未装进 magpie 实测）**：插件已实现 Anthropic 协议的流式文本桥，
`npm test` 49/49 通过，真机链路（v4 换票 → 签名聊天 → Anthropic SSE）实跑成功。

## 改动清单

| 文件 | 内容 |
|---|---|
| `lib/auth.mjs` | loginid → AES 算 sn → v4 换 JWT；缓存、single-flight、失效接口 |
| `lib/chat.mjs` | Anthropic → 天禧消息转换；签名请求；SSE 解析；Anthropic 事件序列 |
| `lib/models.mjs` | 只暴露 `tianxi-default`；text-only 能力显式声明（两种形状） |
| `index.mjs` | provider/auth/loader 接线；自定义 fetch；401 重签一次 |
| `tests/auth.test.mjs`、`tests/chat.test.mjs`、`tests/wiring.test.mjs`、`tests/models.test.mjs`、`tests/plugin.test.mjs` | 契约与边界测试 |
| `scripts/probe/live-bridge-smoke.mjs` | 真机流式冒烟 |

## 证据

```bash
npm test
# tests 49 / pass 49 / fail 0

node -e "import('./index.mjs').then(m=>console.log(Object.keys(m)))"
# [ 'TianxiAuthPlugin', 'default' ]

node scripts/probe/live-bridge-smoke.mjs
# HTTP 200  content-type=text/event-stream
# message_start → content_block_start → content_block_delta ×N
# → content_block_stop → message_delta → message_stop
# 拼接文本：我是DeepSeek，由深度求索公司创造的AI助手，随时为你提供帮助和解答问题。
```

## 上游事实（本轮实测）

- 聊天请求**必须签名**；无签名返回 HTTP 500。
- `messages` 必须是 JSON 字符串。
- 流式 `result` 是**增量**；`isEnd` 是字符串 `"true"/"false"`；最后一帧带 `usage`。
- `model` 参数被上游忽略，统一回落到 `wenxin/deepseek-v4.1-flash`。
- REST 通道**没有工具调用**，且是上游校验拒绝：OpenAI / Anthropic `tools` 数组 → HTTP 500，
  `functions` 数组 → HTTP 400；`tools` 字符串能过但 `functionCall` 恒为 null，模型只会回答「没有工具」。
  真工具通道是 Qoder SDK MCP，不属于本插件。

## 压力测试（2026-12-09，假 loginid，30 请求）

| 组 | 结果 |
|---|---|
| 并发 4 / 8 | 4/4、8/8 成功；最慢约 1.6s |
| 顺序 10 次（间隔 500ms） | 10/10 成功；0.6–2.7s；未触发 429 |
| 上下文 | 17,000 字符（8,883 prompt tokens）可用；18,000 字符失败 |
| 输出 | `max_tokens` 未被严格遵守：上限 512 时实际输出 1,645 tokens |

**关键发现：超限是静默失败。** 上游对超长输入返回 HTTP 200 + `code:10000` + `result:"文本长度超限"` + `usage:null`。
插件已加哨兵识别，转成 HTTP 400 `invalid_request_error`；模型目录的 `limit.context`
从假设的 32768 改为实测保守值 8192。

**结论**：游客通道在 30 请求量级没有限流，并发 8 正常；但真实输入上限约 8.9k tokens，
远低于原先假设的 32k。

## 未验证项

1. **未装进 magpie 实测**：需要改 `plugins.json` 并重启 magpie，属于用户环境改动，未执行。
2. 多轮上下文、长文本、并发未压测。
3. 图片/文件输入不支持（已在模型能力里显式关闭）。
4. 上游改版风险：v4 或聊天接口变更会导致失效。

## 遗留

- 装进 magpie 后确认：设置页出现「联想天禧」、粘贴 loginid 能登录、模型列表有 `tianxi-default`、对话有流式输出。
- README 与 `docs/阶段总览.md` 需要同步本轮结论。
