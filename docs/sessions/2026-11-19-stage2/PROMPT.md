# PROMPT · 2026-11-19 · 阶段 2：插件骨架

> 整段复制给执行会话。自包含；新会话不需要回翻对话。
> 按 `D:\claudework\_templates\claude-workspace-workflow.md` §4.4 编写。

---

## 背景与证据

### 项目

`D:\claudework\magpie-tianxiai` —— 联想天禧AI（Lenovo AIAgent）的 magpie / OpenCode 供应商插件。
目标是：登录天禧账号 → 把它的模型接进 magpie → 带签到入口。

### 当前进度

- 阶段 0（工作区）✅ 完成
- 阶段 1（抓包取证）✅ 完成，报告在 `docs/阶段1-取证报告.md`
- **本轮做阶段 2（插件骨架）**

### 阶段 1 已确认的事实（不需要再查）

**天禧架构**
- 桌面端 `C:\Program Files\Lenovo\AIAgent`，本地 daemon `tac-server.exe` 监听 3171
- 推理走云端 OpenAI 兼容网关：`https://ai.lenovomm.com/cloud-ai-core/openai/v2`
- 无凭证访问返回标准 OpenAI 401：`{"error":{"type":"authentication_error","code":"invalid_api_key"}}`

**三套 token（务必分清）**

| token | 来源 | 用途 |
|---|---|---|
| `access_token`（107 字符，`lenovo...idccn`） | Lenovo ID OAuth2，浏览器 localStorage | 换 AI_TOKEN |
| `AI_TOKEN` | `POST laa.lenovomm.com/xiaotian/api/m/ai/token/v5` 的 `data.accessToken` | 对话，`Authorization: Bearer` |
| `user_token` | 桌面端原生桥 `jsbridge.asyncBrowerQuery(...)` | 签到等业务接口 |

**签名算法（已逆向并验证，本轮要落地成代码）**

来源：`tianxi-web-cdn.lenovo.com.cn/projects/tianxi-web/js/app.e13898c2.js`

```js
// 1) 待签串：key 升序，跳过 undefined/null/""/NaN/对象/数组
function v(e) {
  return Object.keys(e).sort()
    .filter(k => {
      const v = e[k]
      return v !== undefined && v !== null && v !== "" && !Number.isNaN(v)
        && Object.prototype.toString.call(v) !== "[object Object]"
        && Object.prototype.toString.call(v) !== "[object Array]"
    })
    .map(k => `${k}=${e[k]}`).join("&")
}

// 2) RSA-SHA256，输出 base64
function T(e) {
  const key = KEYUTIL.getKey(base64decode(d().BXQHLTZRWSM))
  const sig = new KJUR.crypto.Signature({ alg: "SHA256withRSA" })
  sig.init(key); sig.updateString(e)
  return hextob64(sig.sign())
}

// 3) 组装
function I(e = {}) {
  const t = { appId, sign_type: "RSA2", timestamp: String(Date.now()),
              nonce: uuid().replace(/-/g, ""), version: "1.0", ...e }
  t.sign = T(v(t))
  return t
}
```

**环境区分（踩过坑，务必按环境取值）**

| 环境 | APP_ID |
|---|---|
| env.production / env.rt | `1779738197186944` |
| env.test / env.dev / env.development | `1779734534068864`（另一把私钥，签名不匹配） |

**私钥位置**：`scripts/capture/keys/tianxi-sign.pem`（`-----BEGIN PRIVATE KEY-----`，PKCS#8，903 字符）
该文件由阶段 1 从网页 JS 的 `BXQHLTZRWSM` base64 解码得到，**已验证对生产环境真实请求签名匹配**。

**验证过的真实请求（可作测试夹具）**

```
待签串: appId=1779738197186944&nonce=4fdede34d81840c0aef8b404155d670c&sign_type=RSA2&timestamp=1795103728033&version=1.0
对应签名: BUBujb5Vkcy7YBybubZEdUjszJ4T+Acbg5H4rXr0Hh834Cq/1s80y1i+7P7PSQxVGWcc4QDol9KOJVm0k4hFRlDhnKc698m0VRnOL9taBoGSx4thhSaGm5ptMV8f4eXS47p6hkZXYLAWRsf35Wu3ixapwsFkJimi34pEOizsRAg=
```

（RSA 签名带随机填充，同一个待签串每次签名结果不同，所以测试要用**验签**而不是比对签名值。）

### 插件契约（从 workbuddy / wps-lingxi 源码反推）

```js
export const TianxiAuthPlugin = makePlugin()
// 返回对象：
{
  config(config) {},                    // 注册 provider
  provider: { id, async models(provider, { auth }) {} },
  auth: {
    provider: id,
    refreshLead: ms,
    refresh(auth) {},
    async checkin(getAuth) {},          // 阶段 5 再做
    async usage(getAuth) {},            // 阶段 5 再做
    options: [{ key, label, description, labels: { zh }, default }],
    async loader(getAuth) {},           // 阶段 3 再做
    methods: [                          // 阶段 3 再做
      { type: "api", label, prompts: [...] },
    ],
  },
}
```

参考实现（本机已有，只读）：
- `C:\Users\wangw\.config\magpie\plugins\node_modules\@magpie-community\opencode-workbuddy-auth\index.mjs`（5038 行，签到状态机最全）
- `D:\claudework\magpie-wps-lingxi\index.mjs`（2547 行，国内产品模板，分层清晰）

---

## 目标

搭出一个**能被 magpie 加载、能被 node 直接 import、测试全绿**的插件骨架。
把阶段 1 验证过的签名算法落地成可测试的模块。

完成后应达到的状态：

1. `node -e "import('./index.mjs')"` 无报错
2. `npm test`（等价 `node --test tests/*.test.mjs`）全绿
   —— 注：本机 Node v24.21.0 / Git Bash 下 `node --test tests/` 会失败，属命令形式问题，非代码问题。
3. 签名模块对固定输入能产出**可被对应公钥验签通过**的签名
4. magpie 的 `plugins.json` 里加本地路径后，magpie 能加载不报错（不要求真连上游）

---

## 非目标

本轮**明确不做**：

- ❌ 不实现登录（`auth.methods` 留空数组）
- ❌ 不实现签到（`auth.checkin` 不写）
- ❌ 不实现额度（`auth.usage` 不写）
- ❌ 不发任何真实网络请求（测试里也不许打外网）
- ❌ 不碰 `user_token` 的获取（阶段 1 已判定纯浏览器拿不到，留阶段 5 决策）
- ❌ 不改 `scripts/capture/`、`scripts/probe/` 下的现有脚本
- ❌ 不改 `docs/阶段1-取证报告.md`

---

## 允许改的文件

新建/修改仅限：

```
magpie-tianxiai/
├── package.json                  新建
├── index.mjs                     新建
├── lib/
│   ├── sign.mjs                  新建：签名 + 待签串
│   ├── models.mjs                新建：模型快照
│   └── constants.mjs             新建：APP_ID / BASE / 环境枚举
├── tests/
│   ├── sign.test.mjs             新建：签名验签 + 规范串排序/过滤
│   ├── models.test.mjs           新建：模型快照结构
│   └── plugin.test.mjs           新建：导出冒烟
├── README.md                     新建（简版，写清本轮范围）
└── docs/sessions/2026-11-19-stage2/REPORT.md   新建
```

**清单外的文件一律只读。** 需要改清单外文件，先停下来问。

---

## 验收标准

1. `package.json` 的 `name` 为 `magpie-tianxiai`，`type: "module"`，`exports` 指向 `./index.mjs`
2. `index.mjs` 导出 `TianxiAuthPlugin`（函数）与 `default`
3. `lib/sign.mjs` 导出至少：
   - `canonicalize(obj)` —— 待签串
   - `signPayload(payload)` —— 自动补 `appId/sign_type/timestamp/nonce/version` 并签名
   - `verifyPayload(payload, publicKey)` —— 供测试验签用
4. 签名测试用**验签**判断（RSA 随机填充，不能比对签名值），夹具用上面的真实待签串与签名
5. `lib/models.mjs` 至少含 `hsyq-20260520142827-njtih`、`aly-20260603193403-bcxwa` 两项，每项有 `id` / `name` / `limit.context` / `limit.output`
6. `index.mjs` 的 `config()` 能往传入的 config 对象写入 `provider["tianxiai"]`
7. 所有测试不访问网络

---

## 必跑命令

```bash
cd /d/claudework/magpie-tianxiai

npm test
# 等价于 node --test tests/*.test.mjs，也可直接 node --test（自动发现）
# 不要用 node --test tests/：Node 24 + Git Bash 下会把它当模块解析而失败

node -e "import('./index.mjs').then(m => { console.log(Object.keys(m)); console.log(typeof m.TianxiAuthPlugin) })"
```

把关键输出贴在 REPORT 里（不要整屏）。

---

## 禁止事项

- **不扩大范围**：不顺手实现登录/签到/网络请求
- **不提交、不推送**
- **不把私钥内容硬编码进 `lib/sign.mjs`**：从 `scripts/capture/keys/tianxi-sign.pem` 读取，
  并在 `constants.mjs` 里写好相对路径解析（用 `import.meta.url`，不要写死 `D:\`）
- **不把 `.pem` 私钥复制进 `tests/` 或 README**
- **不在测试里打外网**（不 fetch `laa.lenovomm.com`）
- **不为了让测试通过而改测试**
- **不伪造验收结果**：没跑就说没跑

---

## 对抗双审（本轮必做）

写完后，**必须**用两个独立审查，各自独立给出结论，**两者都通过才算完成**。

### 审查者 A · 正确性审（code-reviewer）

关注点：
- 签名算法是否忠实还原阶段 1 的结论（排序、过滤规则、RSA-SHA256、base64）
- 是否有把 `sign` 自身也算进待签串（这是错的，必须排除）
- 路径解析是否与 cwd 无关
- 测试是否真的在验签，而不是比对固定签名值

### 审查者 B · 安全与边界审（security-reviewer / silent-failure-hunter）

关注点：
- 私钥是否被意外写入日志、报错、测试快照
- 是否有静默吞异常（`catch {}` 掩盖签名失败）
- 是否有把真实设备信息（SN / UUID）写进仓库
- 未实现的 hook 是否以「空实现」呈现，而不是假装能用

### 双审规则

1. 两个审查**分别**进行，不合并、不互相参考
2. 任一审查者给出 CRITICAL 或 HIGH，**必须修完再复审**
3. 两者的最终结论都写进 REPORT 的「对抗双审」小节，格式：

```
| 审查者 | 结论 | 关键发现 |
|---|---|---|
| A 正确性 | 通过 / 打回 | ... |
| B 安全边界 | 通过 / 打回 | ... |
```

4. **不允许自己说自己通过了就完事**：必须真的调用审查代理，把它们的结论贴出来

---

## 分支与版本

- 不是 git 仓库，**不用建分支、不用提交**
- 版本号：`package.json` 写 `0.0.1`

---

## 报告要求

按 §4.5 模板写 REPORT，放在 `docs/sessions/2026-11-19-stage2/REPORT.md`，必须包含：

1. 结论（完成 / 部分完成 / 被阻塞）
2. 改动清单（文件 / 改了什么 / 行数变化）
3. 证据（跑过的命令 + 关键输出）
4. 门禁数字（测试通过数 / 失败数）
5. **对抗双审**（两个审查者各自的结论）
6. 未验证项
7. 遗留
8. 建议下一轮 PROMPT 的重点

---

## 待确认

- 无。本轮范围已锁死，遇到清单外的东西停下来问。
