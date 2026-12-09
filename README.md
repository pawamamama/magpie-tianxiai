# magpie-tianxiai（VPC Qoder 版 · 本机客户端登录 · 14 模型 · 能量查询）

联想天禧AI 的 magpie / OpenCode 供应商插件。登录**只依赖本机天禧客户端**：
本机 DLL 已登录就可用，未登录就明确返回 401，不回落游客。

## 当前能力（2026-12-09 实测）

- **登录**：`auth.methods` 只有「使用本机天禧客户端（需已登录）」一种，输入 `local` 确认。
  **`local` 与 API Key 都只是占位**，不是账号/密码/token；插件不校验它们，真正凭证从本机客户端读取。
  v4 token 由 `scripts/probe/native-token.ps1` 调用 `WrapPlugin.dll` 读取，再用原生 RSA
  签名换成 Qoder 的 sat-token（约 12 小时有效），全程不落盘、不打印。
- **模型**：`GET https://tai-gateway.vpc.qoder.com.cn/algo/api/v2/model/list?Encode=1`
  的 `chat` 场景，14 个模型（auto / fast / Qwen4-Max / DeepSeek-V4-Pro / GLM-5.4 /
  Kimi-K3.1-Pro / MiniMax-M3.1-Flash 等）；失败时回退内置静态表。
- **聊天**：`auth.loader` 注入 OpenAI 兼容 `fetch`，把 `POST /chat/completions` 转成
  VPC `agent_chat_generation`（COSY 编码），再把上游 SSE 信封转回标准 OpenAI
  `chat.completion.chunk` / `chat.completion`。流式与非流式都支持。
- **能量**：`auth.usage` 用原生 RSA 签名 + 真实 v4 token 读 `energyuser`，返回「能量」余额。

## 文件结构

```
index.mjs               插件入口（config / provider.models / auth）
lib/qoder-codec.mjs     COSY 编解码（MIT 归属见文件头）
lib/native-auth.mjs     本机 v4 token / 原生 RSA 签名
lib/qoder-auth.mjs      v4 token -> sat-token 交换与缓存
lib/qoder-models.mjs    VPC 模型列表与 magpie 映射
lib/qoder-chat.mjs      聊天体构建、COSY 请求、SSE 信封解析
tests/                  node --test
scripts/probe/          抓包 / 探针（含 vpc-smoke.mjs）
```

## 明确不做

- 游客登录 / 按 loginid 换票：已丢弃，没登录就是没登录。
- 签到（`checkin`）：会改变账号状态，未实现。
- 思考模式：`parameters.enable_thinking` 固定 `false`，先把文本链路跑稳。

## 已知限制

- `tools` 原样透传到上游，上游返回的 `tool_calls` 也会透传；但工具执行尚未实测。
- sat-token 由本机 v4 token 交换得到，exp 约 12 小时；401 时会丢弃缓存并重试一次。
- 上下文上限按模型目录的 `context_config` 最大值展示（当前 1M）；真正送进
  `model_config.max_input_tokens` 的是各模型自己的上限。

## 验证

```bash
npm test
node scripts/probe/vpc-smoke.mjs
```

## 注意：积分/能量消耗较快

VPC Qoder 通道按上游计费，实测积分/能量消耗较快；长时间或高频使用前请留意账户余额。

## 安装（需本机天禧客户端已登录）

在 `C:\Users\wangw\.config\magpie\plugins.json` 的 `plugins` 数组加入：

```json
{ "spec": "D:\\claudework\\magpie-tianxiai" }
```

重启 magpie 后应能看到「联想天禧」provider，登录方式只有本机客户端。
