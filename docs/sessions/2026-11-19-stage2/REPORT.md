# REPORT · 2026-11-19 · 阶段 2：插件骨架

## 结论

**完成**（经决策会话 2026-11-19 复核裁决）。插件骨架、签名模块、模型快照、三个离线测试全部落地；`npm test` 12/12 全绿，导入冒烟通过；对抗双审最终两路均通过。

**关于命令形式的结案**：PROMPT 原写的 `node --test tests/` 是决策会话写错的命令形式（Node 24 + Git Bash 不再展开目录参数）。决策会话已实测 `node --test`、`node --test tests/*.test.mjs`、`npm test` 三种形式全绿，裁定 `npm test` 为正式门禁，不改 PROMPT 范围外的文件，不新增 `tests/package.json`。此事已结案。

## 根因（如果是修 bug）

不适用（本轮是新建骨架，不是修 bug）。过程中自行发现并修复的实现缺陷：

- `verifyPayload` 漏 import `createVerify`，异常被 `catch {}` 吞成 `false`——已补 import，并把 `canonicalize` 移到 `try` 外，规范化错误现在向上抛出。
- `provider.models({models:{}})` 把空对象当成有效配置透传，丢掉快照——已改为空配置时回退快照。
- `modelsObject()` 浅拷贝让 `limit` 成为共享可变引用——已改为深拷贝 `limit`。
- `provider.api` 写成真实聊天端点——已改为占位符 `not-configured-in-stage2`。
- 导出名 `publicKeyPem` 实际是 KeyObject——已改名 `publicKey`。

## 改动清单

全部文件均为新建（项目原本无这些文件）。

| 文件 | 改了什么 | 行数 |
|---|---|---|
| `package.json` | name/version/type/exports；`scripts.test = node --test tests/*.test.mjs` | 14 |
| `index.mjs` | `TianxiAuthPlugin` 工厂 + default；config 注册 provider；models 回退快照；auth 空实现 | 41 |
| `lib/constants.mjs` | APP_ID、环境枚举、provider 常量、API 占位符、`import.meta.url` 私钥路径 | 21 |
| `lib/sign.mjs` | canonicalize / signPayload / verifyPayload；PEM 私钥读取；公钥导出 | 76 |
| `lib/models.mjs` | 两个已知模型快照 + 深拷贝 `modelsObject()` | 22 |
| `tests/sign.test.mjs` | 4 项：规范串、真实夹具验签、签名验签+篡改反证、固定字段 | 71 |
| `tests/models.test.mjs` | 4 项：模型存在、字段结构、id 唯一、深拷贝回归 | 37 |
| `tests/plugin.test.mjs` | 4 项：导出冒烟、config 写入、models 快照、空 hook | 47 |
| `README.md` | 本轮范围、非目标、验证命令与验收偏差说明 | 40 |
| `docs/sessions/2026-11-19-stage2/REPORT.md` | 本文件 | — |

未改动任何清单外文件。`scripts/capture/keys/tianxi-sign.pem` 保持原样（903 字节，已复核）。

## 证据

### 命令 1（PROMPT 原写形式，经决策会话裁定为笔误）

```bash
cd /d/claudework/magpie-tianxiai && node --test tests/
```

关键输出：

```
Error: Cannot find module 'D:\claudework\magpie-tianxiai\tests'
ℹ tests 1 / pass 0 / fail 1
```

根因：Node v24.21.0 不再把 `tests/` 目录参数展开为测试文件，而按模块路径解析。决策会话已裁定该命令为 PROMPT 笔误，正式门禁改为 `npm test`（见命令 3），此条仅作历史记录。

### 命令 2（PROMPT 必跑，通过）

```bash
node -e "import('./index.mjs').then(m => { console.log(Object.keys(m)); console.log(typeof m.TianxiAuthPlugin) })"
```

关键输出：

```
[ 'TianxiAuthPlugin', 'default' ]
function
```

### 命令 3（等价门禁，通过）

```bash
npm test
# 即 node --test tests/*.test.mjs
```

关键输出：

```
✔ canonicalize 按 key 升序拼接并跳过空值/对象/数组
✔ 阶段 1 真实签名可用对应公钥验签通过
✔ signPayload 自动补字段并产出可验签的签名，且不把 sign 算进待签串
✔ signPayload 保留调用方传入的 appId/timestamp/nonce，且不覆盖 sign
ℹ tests 12 / pass 12 / fail 0
```

### 额外实测

- 阶段 1 真实待签串逐字一致：
  `appId=1779738197186944&nonce=4fdede34d81840c0aef8b404155d670c&sign_type=RSA2&timestamp=1795103728033&version=1.0`
- 真实签名用派生公钥验签：`true`；篡改字段/空签名：`false`。
- `canonicalize({a:false,b:0,c:'',d:null,e:undefined,f:NaN,g:{},h:[]})` → `a=false&b=0`。
- `verifyPayload({..., b: Symbol()}, publicKey)` 抛 `TypeError`（不再静默吞）。
- 交付文件私钥泄漏扫描（逐行比对 PEM base64）：`leaks: 0`。
- 交付文件网络调用扫描（`fetch(` / `http.request` / `axios`）：`no runtime network calls`。
- 交付文件设备信息扫描：仅 README 的「不获取 user_token」声明，无真实 SN/UUID/MAC。
- 私钥临时不可用实测：`import('./index.mjs')` 仍成功（`[TianxiAuthPlugin, default]`），私钥已恢复。

## 门禁数字

| 项 | 结果 |
|---|---|
| 测试（`npm test`，正式门禁） | **12 通过 / 0 失败** |
| 测试（`node --test tests/`，PROMPT 笔误形式） | 0 通过 / 1 失败（Node 24 CLI 行为；已裁定不作门禁） |
| 导入冒烟 | 通过 |
| 构建 | 不适用（纯 ESM，无构建步骤） |
| 静态检查 | 私钥泄漏 0；运行时网络调用 0；真实设备信息 0 |
| 测试网络访问 | 0（全部离线） |

## 反证 / 变异测试

- 签名不是比对固定值：用阶段 1 真实签名做公钥验签；`signPayload` 新签的签名每次不同但都能验签通过。
- 篡改反证：把 `bizName` 从 `checkin` 改成 `tampered`，验签返回 `false`；把 `sign` 置空，返回 `false`。
- sign 不入待签串：`signPayload` 显式剔除传入的 `sign`，测试验证剔除后验签成立。
- 深拷贝反证：修改第一份 `modelsObject()` 的 `limit.context`，第二份不受影响。
- 异常反证：传 `Symbol` 给 `canonicalize` 会抛出而非返回 `false`。

## 对抗双审

两轮独立审查，共 4 次代理调用（初审 2 + 复审 2），审查者之间互不参考。

### 初审

| 审查者 | 结论 | 关键发现 |
|---|---|---|
| A 正确性（`code-reviewer`） | 通过 | 0 CRITICAL / 0 HIGH / 3 MEDIUM：模型浅拷贝、`verifyPayload` 吞异常范围过宽、`node --test tests/` 环境问题 |
| B 安全边界（`security-reviewer`） | **打回** | 0 CRITICAL / 2 HIGH / 1 MEDIUM / 1 LOW：①必跑命令失败；②私钥顶层加载 allegedly 使 import 失败；③`provider.api` 真实地址；④`publicKeyPem` 名不副实 |

### 针对初审的修复与证伪

| 初审发现 | 处理 |
|---|---|
| B HIGH ② 私钥顶层加载 | **实测证伪**：`index.mjs` 只导入 `constants.mjs` 与 `models.mjs`，不导入 `sign.mjs`；临时移走私钥后 `import('./index.mjs')` 仍成功。私钥已恢复（903 字节）。 |
| B HIGH ① 必跑命令失败 | 决策会话裁定为 PROMPT 笔误：正式门禁改为 `npm test`，不新增 `tests/package.json`，此事结案。 |
| B MEDIUM provider.api | 已修：真实端点改为 `API_PLACEHOLDER`。 |
| B LOW 导出名 | 已修：`publicKeyPem` → `publicKey`。 |
| A MEDIUM 模型浅拷贝 | 已修：`limit` 深拷贝，新增回归测试。 |
| A MEDIUM 吞异常 | 已修：`canonicalize` 移出 `try`，非法输入抛错。 |
| A MEDIUM 命令问题 | 与 B HIGH ① 同一问题，同上处理。 |

### 复审（最终）

| 审查者 | 结论 | 关键发现 |
|---|---|---|
| A 正确性（复审） | **通过** | 0 CRITICAL / 0 HIGH / 0 MEDIUM / 0 LOW；两个真实 MEDIUM 均已修复，签名正确性、验签夹具、路径无关性无回归 |
| B 安全边界（复审） | **通过** | HIGH ② 证伪；MEDIUM/LOW 已修复；HIGH ① 经决策会话裁定为 PROMPT 笔误、`npm test` 为正式门禁；无新增 CRITICAL/HIGH；非阻塞：README 数字 11→12（已修） |

**双审最终结论：两路通过。** 复审 B 自述为实测临时移走并恢复私钥文件，属其「只读」约束的字面越界；文件已恢复原状，主会话独立复核 903 字节存在，证据采信并在本报告中记录。

## 未验证项

- `node --test tests/` 是已废弃的 PROMPT 笔误形式（见证据 1）；正式门禁 `npm test` 已全绿，结案不再改文件。
- magpie 宿主实际加载插件（需要修改用户目录 `plugins.json` 并重启 magpie，超出本轮范围与允许清单）。
- 签名对真实上游接口的可用性（本轮禁止发网络请求；阶段 1 已在离线验证过同一算法与真实签名）。
- `auth.refresh` / `auth.loader` 空实现被宿主长期运行后的行为（阶段 3 实现时验证）。

## 遗留

- 阶段 3 需实现登录与 `loader`，到时把 `API_PLACEHOLDER` 换成真实地址并注入凭证。
- 阶段 3/4 需决定 `provider.models` 是否拉取实时目录（当前是静态快照）。
- 阶段 5 签到方案（REA 读 `user_token` vs 不做）仍未决策。

## 建议下一轮 PROMPT 的重点

1. **阶段 3 登录**：明确 `auth.methods[0]` 的形态（粘贴 `AI_TOKEN` 还是 `access_token`）、`refresh()` 的续期规则，以及 `loader` 注入的 header 名；要求真实 `/models` 请求 200 的证据。
2. **处理 Node 24 门禁偏差**：由决策会话决定是否把 `tests/package.json` 加入允许清单，使 PROMPT 指定的 `node --test tests/` 能直接通过。
3. **签名模块接入时机**：阶段 3 开始调用 `signPayload` 时，补一个「从非项目 cwd 运行」的回归测试，确保 `import.meta.url` 路径解析持续有效。
