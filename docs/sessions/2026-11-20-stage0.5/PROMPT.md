# PROMPT · 2026-11-20 · 阶段 0.5：额度归属与设备校验（前置调研）

> 整段复制给执行会话。自包含。
> 按 `D:\claudework\_templates\claude-workspace-workflow.md` §4.4 编写。

---

## 背景与证据

### 项目

`D:\claudework\magpie-tianxiai` —— 联想天禧AI 的 magpie 插件。
阶段 0/1/2 已完成，阶段 3/4（登录 + 模型接入）待做。

**但在做主线之前，必须先回答一个前置问题**：额度到底怎么算、设备限制能不能绕。
如果额度按设备绑定，多账号和多机器都没意义，插件的价值模型要重写。

### 已确认的事实（不需要重新验证）

**天禧AI 架构**
- 桌面端 `C:\Program Files\Lenovo\AIAgent`，MSIX 包 `Lenovo.AIAGENT.XLSmartLauncher`
- 本地 agent 引擎 `Modules\AgentServer\tac-server.exe`，监听 **3171**
- 真正执行工具的是 `tac-cli.exe` / `qodercli.exe` / dsh
- 桌面端有完整工具能力：`allowedTools: ["Read","Write","Edit","Glob","Grep","AskUserQuestion","Task","Agent"]`
- 网页版**没有**工具调用能力（`tools` 传数组报 500，传字符串只会正文口头提及）

**网页版可用链路（已实测）**

```
1) sn = AES-256-CBC(loginid, key, iv, PKCS7) → base64
   key = base64decode("QUQ1M0MzMTE0MkMwNDYwMkFDQTVFQkU2NDNFMzE5Qjk=")   // 32 字节
   iv  = base64decode("MUM1QTE1QzM3NDYyNEMyNw==")                     // 16 字节

2) POST laa.lenovomm.com/xiaotian/api/m/ai/token/v4
   body = RSA-SHA256 签名后的 {appId:"1779738197186944", sign_type:"RSA2",
          timestamp, nonce, version:"1.0", realm:"tianxi.lenovo.ai",
          lenovoId, realusername:"", sn, clientVersion:"1.2.0.8071",
          hashSn:"-", uuid:"1a1f47ca3a25d12", mt:"-", merchantId:1629071491026816}
   → {"code":10000,"data":{"accessToken":"<784 字符 JWT>"}}

3) JWT 有效期 120 分钟，payload 含 lid 字段
```

**签名算法**（阶段 1 已验证，`scripts/capture/keys/tianxi-sign.pem` 是私钥）
- 待签串 = key 升序、跳过 undefined/null/""/NaN/对象/数组，拼 `k=v&k=v`
- 签名 = `createSign("RSA-SHA256").update(待签串).sign(PEM, "base64")`
- `sign` 字段本身不参与待签串

**已有脚本可直接复用**
- `scripts/probe/fake-id.mjs` —— 用任意 loginid 换 JWT
- `scripts/probe/checkin-jwt2.mjs` —— 带 JWT 调签到接口
- `scripts/capture/cdp-capture.mjs` —— CDP 抓包（token 自动打码）

### 今天新验证的关键事实

```
loginid=10365270560  → JWT.lid = sn:guest10365270560
loginid=99999999999  → JWT.lid = sn:guest99999999999   （假账号也成功）
loginid=1            → JWT.lid = sn:guest1
```

- **服务端不校验 loginid 是否存在**
- `uuid` / `hashSn` / `mt` 用固定假值也能通过
- JWT 身份固定是 `sn:guest<loginid>`，`scope:["all"]`，`authorities:["ROLE_ADMIN"]`
- 签到接口对 guest 返回 `code:500 guest用户不支持`

---

## 要回答的四个问题（按优先级）

### Q1（最重要）额度是按账号算还是按设备算？

判断依据：
- 同一个 `loginid`、不同 `uuid`/`sn` → 额度是否变化？
- 不同 `loginid`、同一设备 → 额度是否独立？
- 桌面端换账号登录，能量余额是否各自独立？

**这决定插件能否支持多账号轮换。如果额度按设备，多账号没意义。**

### Q2：9 个 `baseData*` 设备字段是硬校验还是装饰？

字段清单：
```
baseDataSn / baseDataHashSn / baseDataMt / baseDataUuid
baseDataLudpMac / baseDataOs / baseDataChannel
baseDataClientVersion / baseDataBit
```

已知：签到接口缺这些字段会报 `Validation failed`，但填假值能过校验。
要查清：
- 哪些字段会真正影响业务（额度归属、风控）
- 换设备（改 SN/UUID）是否导致额度重置或封禁
- 桌面端的真实取值从哪来（原生桥哪个接口）

### Q3：客户端能多账号吗？额度独立吗？

需要用户配合或逆向：
- 桌面端是否支持切换/添加多个联想账号
- 切换后能量余额是否各自独立
- 同一账号在不同机器上额度是否共享

### Q4：「只能联想笔记本用」的限制机制是什么？

要查清是哪种：
- (a) 安装层限制（MSIX 只装联想机型）→ 已被绕过（本机已装）
- (b) 服务端校验设备指纹（SN 在联想白名单）→ 需要伪造
- (c) 只是预装推广，无技术限制

**如果是 (b)，插件换机器就废了，这是关键结论。**

---

## 方法

### 网页版可直接测的（先做，成本低）

1. 固定 `loginid=10365270560`，改动 `uuid` / `sn` / `mt`，换 JWT，比较 JWT 内容与接口返回
2. 用多个 `loginid` 换 JWT，看是否有额度差异字段
3. 尝试调 `energy/*` 系列接口，看是否有能读出额度且不要求非 guest 的
4. 检查 `ai/token/v4` 响应里除 `accessToken` 外是否有其他字段

### 需要客户端/逆向的（用户会配合）

5. 用 REA 工具逆向 `XLAUI.exe` / `KDCoreApp.exe`，找额度查询与设备校验逻辑
   - 搜索 `energy` / `checkin` / `balance` / `quota` / `device` / `sn` 相关字符串
   - 找 `NEWPLUGIN_WRAPPLUGIN_GETMACHINE_BASEINFO` 的原生实现
6. 用户配合：在桌面端切换两个联想账号，对比能量余额（用户提供或截图）
7. 可选：抓桌面端 CEF 流量（需用户重启客户端带调试端口，或 mitmproxy）

**关于用户配合**：执行时先做第 1-4 项，把需要用户操作的步骤列成清单，
写进报告，等用户回来再做 5-7 项。不要卡住等。

---

## 目标

产出一份结论明确的报告，回答 Q1-Q4，并给出**对插件方案的直接影响**：

- 如果额度按账号 → 插件支持多账号，写清怎么管
- 如果额度按设备 → 插件只能单账号，写清原因
- 如果能伪造设备 → 写明可行性与风险（不要鼓励滥用，只陈述技术事实）
- 如果设备校验是服务端强制 → 明确「换机器不可用」这个致命限制

---

## 非目标

- ❌ 不写插件代码（阶段 3/4 才写）
- ❌ 不改 `lib/`、`index.mjs`、`tests/`
- ❌ 不做签到功能的实现（阶段 5 已定案不做）
- ❌ 不批量注册账号、不刷额度——只做可行性验证，最小请求量

---

## 允许改的文件

```
docs/sessions/2026-11-20-stage0.5/REPORT.md   新建
docs/额度与设备归属结论.md                     新建
scripts/probe/                                 可新增 probe 脚本
captures/                                      可新增抓包目录
```

**其余文件只读。** 特别是 `docs/阶段1-取证报告.md`、`CLAUDE.md`、`lib/`、`tests/` 不要动。

---

## 验收标准

1. Q1-Q4 每个都有明确结论，附证据（请求/响应/逆向结果）
2. 至少验证过 3 个不同 `loginid` 的 JWT 差异
3. 至少验证过 2 组不同 `uuid`/`sn` 组合的效果
4. 给出「额度按账号还是按设备」的判定，并说明依据强度（实测 / 推测）
5. 明确写出对插件方案的影响

---

## 必跑命令

```bash
cd /d/claudework/magpie-tianxiai
node scripts/probe/fake-id.mjs
node --test tests/            # 确认没破坏已有测试
```

关键输出贴进 REPORT。

---

## 禁止事项

- **不煽动滥用**：不批量造账号、不刷额度。验证可行性即可，单个请求级别的测试。
- **不打印 token 明文**：JWT、access_token、loginid 在报告里一律打码（loginid 保留前 3 位 + 后 2 位）
- **不写死真实设备信息**：SN/UUID 只在运行时读取，不进仓库
- **不修改天禧安装目录**：只读
- **不伪造验收结果**

---

## 风险提示（必须写进报告）

如果结论是「伪造设备可绕过限制」，报告里必须同时写明：

- 这可能违反联想用户协议
- 可能导致账号封禁
- 本调研仅用于判断技术可行性，不构成使用建议

---

## 报告要求

按 §4.5 模板写 REPORT，放在 `docs/sessions/2026-11-20-stage0.5/REPORT.md`，并另写一份结论摘要到 `docs/额度与设备归属结论.md`（这份是给决策会话看的，要短、要直接）。

---

## 待确认

- 需要用户配合的部分（多账号实测、客户端抓包）先列清单，不要阻塞。
