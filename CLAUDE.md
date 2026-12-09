# magpie-tianxiai

> 联想天禧AI（Lenovo AIAgent）的 magpie / OpenCode 供应商插件。
> 登录天禧账号，把它的模型接进 magpie，并带每日签到（能量）入口。

---

## 一句话现状

仿 `@magpie-community/opencode-workbuddy-auth` 与 `@kevinfx/magpie-wps-lingxi` 的结构，
做一个 `auth` + `provider` + `auth.checkin` 三件套齐全的插件。

---

## 目标平台（已实测，2026-11-19）

| 项 | 值 |
|---|---|
| 客户端 | 联想天禧AI（Lenovo AIAgent 4.5.1.11131） |
| 安装路径 | `C:\Program Files\Lenovo\AIAgent` |
| 包标识 | MSIX `Lenovo.AIAgent.XLSmartLauncher_81edz0a2fczaj` |
| Agent 引擎 | `Modules\AgentServer\tac-server.exe`（Go 写的本地 daemon） |
| 本地端口 | **3171**（只对 3180 的本机 UI 开放；`GET /health` → `{"ok":true}`） |
| 生产网关 | `https://ai.lenovomm.com/` |
| 模型接口 | **OpenAI 兼容**：`/cloud-ai-core/openai/v2` |
| 测试网关 | `https://cloud-aigc-test.mbgtest.lenovomm.com/cloud-ai-core/openai/v2` |
| 积分体系 | 叫「能量」，接口 `/ai-business-plat/api/v1/energyuser/*` |
| 签到页面 | `skin/dist/js/SignIn.js`（「签到有礼，畅享能量」/「本周签到」） |

### 模型（2026-12-05 更新）

**REST 对话接口**：没有 `/models` 端点，`llm` 字段回显形如 `wenxin/deepseek-v4.1-flash`。
客户端 `config.yaml` / 运行日志里出现过：
- `hsyq-20260520142827-njtih`（dsh / tianxicode 默认）
- `aly-20260603193403-bcxwa`（pi 默认，provider `tianxi`）

**桌面端 / Qoder SDK 的 12 个模型别名**（来源：GitHub `cbhandsun/https-proxy` 的
`lib/proxy/tianxi-sdk-models.js`，2026-10-29 刷新）：

| 别名 | 上游 modelId | 名称 |
|---|---|---|
| `tianxi/auto` | `auto` | Auto |
| `tianxi/fast` | `fast` | Fast |
| `tianxi/qwen3.8-max` | `qmodel_38max` | Qwen3.8-Max |
| `tianxi/qwen3.8-flash` | `qfmodel` | Qwen3.8-Flash |
| `tianxi/qwen3.7-plus` | `qmodel` | Qwen3.7-Plus |
| `tianxi/deepseek-v4-pro` | `dmodel` | DeepSeek-V4-Pro |
| `tianxi/deepseek-flash` | `dfmodel` | DeepSeek-Flash |
| `tianxi/glm-5.3` | `gmodel` | GLM-5.3 |
| `tianxi/glm-5.3-flash` | `gfmodel` | GLM-5.3-Flash |
| `tianxi/kimi-k3.1-pro` | `kmodel_latest` | Kimi-K3.1-Pro |
| `tianxi/kimi-k2.8-preview` | `kmodel` | Kimi-K2.8-Preview |
| `tianxi/minimax-m3.1-flash` | `mmodel` | MiniMax-M3.1-Flash |

> 这 12 个是 **SDK 通道**的别名，不等于 REST `chat/completion` 的 `model` 取值。
> REST 侧认哪些值，需带 v4 JWT 实测（见 `docs/sessions/2026-11-20-stage0.5/REPORT.md` 的遗留项）。

### 鉴权（关键）

天禧前端每个请求带两个头：

```
user_token: <由原生桥 getBaseInfoApi() 注入>
device_id:  <H5_DEVICE_ID，存在 CEF LocalStorage>
```

- `user_token` **不落盘**，由 C++ 层 `NEWPLUGIN_KDCOREPLUGIN_THCP_*` 运行时注入
- 生产环境（`env.production`）请求体会被 `THCP_ENCRYPT_DATA` 加密成 `cipher_text`，
  响应同样加密，靠 `decrypt_sessionid` 头还原
- 测试环境不加密

网关无凭证访问返回标准 OpenAI 错误：

```json
{"error":{"message":"Invalid or missing authentication credentials.",
          "type":"authentication_error","param":"Authorization","code":"invalid_api_key"}}
```

---

## 插件契约（从 workbuddy / wps-lingxi 反推，本机无官方文档）

```js
export const XxxAuthPlugin = makePlugin(site)
// 返回的对象：
{
  config(config) {},                          // 注册 provider
  "chat.headers"(input, output) {},           // 可选：会话 id 透传
  provider: { id, async models(provider, {auth}) {} },
  auth: {
    provider: id,
    icon,
    refreshLead: ms,                          // magpie 提前续期
    refresh(auth) {},
    async checkin(getAuth) {},                // 签到
    async usage(getAuth) {},                  // 额度卡片
    options: [{ key, label, description, labels: {zh}, default }],
    async loader(getAuth) {},                 // 每次请求注入 baseURL/apiKey/headers/fetch
    methods: [                                // 登录方式
      { type: "oauth", label, authorize() },
      { type: "api",   label, prompts: [...] },
    ],
  },
}
```

### checkin 返回值（magpie 只认这几种）

| outcome | 含义 |
|---|---|
| `claimed` | 今天刚领到，可带 `credit` / `streak` |
| `done` | 今天已签过 |
| `ineligible` | 账号不符合条件 |
| `inactive` | 当天活动未开启 |
| `failed` | 上游明确失败，带 `message` |

**约定**：上游明确答复的失败 → `return {outcome:"failed"}`；
请求根本没发出去 → `throw`，这样 magpie 走 1 分钟重试而不是 30 分钟。

---

## 目录结构

```
magpie-tianxiai/
├── CLAUDE.md            本文件
├── README.md            对外说明
├── index.mjs            主插件（唯一入口）
├── lib/
│   ├── auth.mjs         token 管理与续期
│   ├── energy.mjs       能量 / 签到接口
│   └── models.mjs       模型目录
├── tests/               node --test
├── scripts/             抓包、探针等一次性脚本
└── docs/
    ├── 阶段总览.md       ← 当前阶段与验收
    └── sessions/         PROMPT / REPORT（双会话循环时用）
```

---

## 常用命令

```bash
node --test tests/
node -e "import('./index.mjs').then(m=>console.log(Object.keys(m)))"
```

装进 magpie：在 `C:\Users\wangw\.config\magpie\plugins.json` 的 `plugins` 数组加

```json
{ "spec": "D:\\claudework\\magpie-tianxiai" }
```

然后重启 magpie。

---

## 参考实现

**本机已有**

| 路径 | 用途 |
|---|---|
| `C:\Users\wangw\.config\magpie\plugins\node_modules\@magpie-community\opencode-workbuddy-auth\` | 签到状态机最完整（`checkinOf`，index.mjs:2659） |
| `D:\claudework\magpie-wps-lingxi\` | 国内 AI 产品模板，三条登录路 + 签到 + 额度 |
| `D:\claudework\magpie-snowflake-agentrun\` | `index.mjs` + `lib/` 分层范例 |

**GitHub 上的天禧现成实现（2026-12-05 检索）**

| 仓库 | 用途 | 许可 |
|---|---|---|
| `intp41455/tianxi-bridge` | OpenAI 兼容代理；请求体字段、SSE 结束码 `error_code:1050`、`meechantId` 拼写坑 | MIT |
| `cbhandsun/https-proxy` | 最深：agentCore 协议 + Qoder SDK MCP 工具桥接 + Codex 实测 | **无 LICENSE，只读思路** |
| `xiaohao8/tianxi-auto-checkin` | CDP 直连客户端签到，2026-11-24 实跑成功 | MIT |

---

## 禁止事项

- **不伪造签到结果**。没翻转就是没翻转，写 `failed` 并说明。
- **不改天禧的安装文件**。只读。需要写的一律放到本工作区。
- **不打印 token 明文**。日志、报错、REPORT 里一律打码。
- **不绕过加密去做「看起来能用」的实现**。加密绕不开就降级并写明。
- 不为了让测试通过而改测试。

---

## 已知风险

| 风险 | 状态 |
|---|---|
| 生产环境请求体加密 | **已排除（网页链路）**。网页版走明文 JSON；加密只在桌面端 THCP 通道 |
| `user_token` 不落盘 | **已确认**。签到只能走桌面端 / CDP |
| 签到接口 URL | **已定位**（`api/m/energy/*` 共 5 个），但 guest 身份被拒 |
| 余额接口签名 | **未解决**。`ai-business-plat/api/v1/energyuser` 需桌面端私钥，已试 4 把均失败 |
| 工具调用 | **REST 不支持**。真通道是 Qoder SDK MCP，不属于本插件范围 |
| 网关随时改版 | 需写降级路径 |

---

## 验证标准

任何一轮声称「完成」必须附：

1. 跑了哪条命令
2. 关键输出（不要整屏）
3. 哪部分没验证、为什么
