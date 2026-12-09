# REPORT · 2026-11-20 · 阶段 0.5 额度归属与设备校验

> 角色：执行会话
> PROMPT：`docs/sessions/2026-11-20-stage0.5/PROMPT.md`
> 分支：无（项目非 git 仓库）
> 结论一句话：**Q1/Q2/Q4 已由实测与静态逆向给出明确判定；Q3 只拿到「存储层按账号分目录」的证据，实际余额是否独立仍需用户配合。**

---

## 结论

| # | 问题 | 判定 | 依据强度 |
|---|---|---|---|
| Q1 | 额度按账号还是按设备 | **按账号**（服务端身份标识是 `sn:guest<loginid>`，设备字段不参与） | 强（实测 + 客户端代码 + 规则原文） |
| Q2 | 9 个 `baseData*` 是硬校验还是装饰 | **「存在性」硬校验 + 「内容」完全不校验**；不参与身份归属 | 强（实测：缺字段报错、离谱值照过、返回字节完全相同） |
| Q3 | 客户端能否多账号、额度是否独立 | 客户端**按 loginid 分目录存储**（多账号结构存在）；余额是否独立**未实测** | 中（存储结构实测；余额待用户配合） |
| Q4 | 「只能联想笔记本」是哪种限制 | **(a) 安装/分发层限制，非 (b) 服务端设备指纹**。MSIX 清单无 OEM 限制，对话链路无任何设备校验 | 强（清单实测 + 代码/二进制检索 + 链路实测） |

**对插件方案的直接影响**

1. **可以支持多账号**：每个账号只要一个 `loginid`，各自换 JWT，互不依赖设备。
2. **换机器零成本**：JWT 只由 `loginid` 派生，换电脑只需重新粘贴 loginid，不需要迁移 SN/UUID/MAC。
3. **插件读不到余额**：额度接口 `ai-business-plat/api/v1/energyuser` 需要桌面端那套 2048 位私钥签名，本轮未取得可用密钥（详见 §证据 C）。插件只能保证「能对话」，不能展示「剩余能量」。
4. **风险仍在**：聊天响应带 `banRound` 字段，活动规则明确写「使用虚假账号/刷量将收回权益」。本结论只陈述技术可行性，不构成使用建议。

---

## 根因（如果是修 bug）

不适用（本轮是调研，不是修 bug）。

---

## 改动清单

| 文件 | 改了什么 | 行数变化 |
|---|---|---|
| `scripts/probe/energy-query.mjs` | 新增额度探针（v4 换 JWT + 按 `al()` 构造签名 + 调 `energyuser`） | +205 |
| `docs/sessions/2026-11-20-stage0.5/REPORT.md` | 本报告 | 新建 |
| `docs/额度与设备归属结论.md` | 给决策会话的短摘要 | 新建 |
| `captures/stage0.5/energyuser-context.txt` | app.js 中 `energyuser` 调用上下文摘录（静态证据） | 新建 |
| `captures/stage0.5/energy-query.json` | 探针输出（loginid 已打码，JWT 未落盘） | 新建 |

未改动 `lib/`、`index.mjs`、`tests/`、`CLAUDE.md`、`docs/阶段1-取证报告.md`。
临时提取的私钥副本与 CEF LocalStorage 副本在分析后已删除，未留在工作区。

---

## 证据

### A. v4 签发的 JWT 只由 loginid 决定（Q1 核心）

```bash
node scripts/probe/fake-id.mjs
```

```
loginid=103***60  code=10000 lid_in_jwt=sn:guest10365270560 jwtLen=784
loginid=999***99  code=10000 lid_in_jwt=sn:guest99999999999 jwtLen=784
loginid=1***      code=10000 lid_in_jwt=sn:guest1            jwtLen=744
```

同一 loginid、5 组设备字段变体（默认假值 / 换 uuid / 换 hashSn / 换 mt / 三者全换）：

```
[lid 不变] jwtLen=784 payload.lid="sn:guest10365270560"   ← 5 组完全一致
```

JWT payload 固定为：

```json
{"user_name":"sn:guest<loginid>","lid":"sn:guest<loginid>","scope":["all"],
 "authorities":["ROLE_ADMIN"],"client_id":"1779738197186944","aud":["oauth2-resource","cloud-ai-core"]}
```

**只有 `jti` / `exp` 每次不同，`lid` 与设备字段无关。**

`ai/token/v4` 响应也只有一个数据字段：

```
v4 data 字段: ['accessToken', 'expiresIn=7199']
```

不存在「额度」「会员」类字段。

### B. 桌面端额度接口与算法（静态逆向 `skin/dist/js/app.js`）

```
POST https://ai.lenovomm.com/ai-business-plat/api/v1/energyuser
headers: Authorization: Bearer ${window.AI_TOKEN}
         （axiosGateway 拦截器，needGateWayToken 默认 true）
gatewayKey "baseURL" → env.production baseURL = https://ai.lenovomm.com/
```

余额计算（app.js 内 `O()`）：

```js
k().then(e => { const {code,data} = e
  if (code === 1e4 && data) {
    const n = (data.currPoints ?? 0) + (data.expirePoints ?? 0)
    commit("energy/setEnergyNum", n)
  }})
```

→ **余额 = `currPoints + expirePoints`，由服务端按账号返回。**

其他相关接口：`energyuserWithProductList`、`energyrecord/pageQuery/allApps`、
`energyDeductStrategy/queryList`、`energyuser/free/subscribe`、`energyuser/subscribe/info`。
响应 `code:30201` 会弹「能量不足」。

签名构造（拦截器原文）：

```js
const {nonce, appId, timestamp, sign_type, version} = await al()
const toSign = canonical({nonce, appId, timestamp, sign_type, version, ...e.data})
e.data = {sign: await sign(toSign), nonce, appId, timestamp, sign_type, version, ...e.data}
```

`al()` 里的 `lpsust/sn/uuid/hashSn/mt` **不进请求体、也不进待签串**，只用于别处。

### C. `energyuser` 在本轮无法打通（明确的阻塞点）

| 尝试 | 结果 |
|---|---|
| 网页私钥（1024-bit）+ 网页 appId `1779738197186944` | `verify signature failure` |
| 网页私钥 + 桌面 appId `1278838902960768` | `verify signature failure` |
| 桌面私钥（XLSmartUI/uninstall，2048-bit）+ 两个 appId | `verify signature failure` |
| 桌面私钥（XLModelMgrPlugin，2048-bit）+ 两个 appId | `verify signature failure` |
| 全字段签名 / 5 字段签名 / `sign_type=RSA` | 均失败 |
| `https://laa.lenovomm.com/ai-business-plat/...` | HTTP 204（兜底，任何路径含胡编路径都 204） |

桌面端 appId/私钥来源：`XLAUI.exe` UTF-16 字符串区（约 offset 3420200）：

```
appid  key  xl-env  release  env  xiaole_release  1278838902960768
```

私钥位置（分析后已删除副本，需要时可重新提取）：

| 文件 | 偏移 | 位数 | 公钥指纹尾 |
|---|---|---|---|
| `XLSmartUI.exe` | 3,946,525 | 2048 | `m7jiBdI0hM/Nkw4eiTjQPxofPM0qikmzJwIDAQAB` |
| `uninstall.exe` | 3,952,269 | 2048 | 同上（与 XLSmartUI 同一把） |
| `plugins/XLModelMgrPlugin.dll` | 1,166,021 | 2048 | `FtQxxZekNj1bKORl5s9C0WFM0gA9OM9ORQIDAQAB` |
| `scripts/capture/keys/tianxi-sign.pem`（网页） | — | 1024 | `qJuatYHPqXc1ZEXDcxo/DmndLUrnmr92KwIDAQAB` |

**结论**：`ai-business-plat` 的验签密钥不在以上三把之内（或还有额外签名规则）。本轮到此为止，不再扩大逆向范围。

对照：同一套「全字段」签名打 `laa.lenovomm.com/xiaotian/api/m/energy/task/get` 是**通过**的
（返回业务校验错误而非签名错误），说明签名算法本身正确，差异只在 `ai-business-plat` 的服务端密钥。

### D. `baseData*` 字段：存在性硬校验、内容不校验（Q2）

`POST laa.lenovomm.com/xiaotian/api/m/energy/task/get`（带 v4 JWT）：

| 变体 | 结果 |
|---|---|
| 9 个字段齐全，真实 SN | 200 / `code:10000` / 2976 字节 |
| 9 个字段齐全，假 SN `PF0FAKE0001` | 200 / `code:10000` / 2976 字节（内容相同） |
| 9 个字段齐全，全假设备（UUID/MT/MAC 全假） | 200 / `code:10000` / 2976 字节（内容相同） |
| 缺 `baseDataSn` | 400 / `Validation failed for argument [1]` |
| 缺 `baseDataUuid` | 400 / `Validation failed for argument [1]` |
| 离谱值：`Sn=X, Os=Linux, Bit=99, Mt=UNKNOWN, Channel=999` | 200 / `code:10000` / 2976 字节（内容相同） |

**判定**：字段必须出现（Spring 参数校验），但取值完全不校验、不参与身份与数据筛选。
它们的作用是**风控/统计采集**，不是身份凭据。

### E. 账号维度：接口返回不含账号状态，规则按账号（Q1/Q3）

3 个不同 loginid 调 `energy/task/get`：

```
103***60  len 2934
999***99  len 2934
1***      len 2934
三账号返回是否完全相同: true
```

返回字段只有活动规则：

```
id / groupName / groupDesc / taskList / groupTips / groupTitle /
curDate / checkinWeek / startAt / endAt
```

其中规则原文（`groupTips`）：

```
1.同一联想天禧AI账号每天仅可签到1次
2.如用户存在作弊领取、刷量、使用虚假账号等行为，我们将有权收回赠送的权益
3.本活动最终解释权归联想天禧AI所有
```

`energy/checkin/getInfo` → `{"code":500,"message":"guest用户不支持"}`，
说明服务端是按 **JWT 里的 `lid`（账号派生）** 判断身份，不是按设备。

客户端本地存储也按账号分目录：

```
C:\ProgramData\Lenovo\AIAgent\kd\user\10365270560\{db,cusnote,filenote,...}
C:\ProgramData\Lenovo\AIAgent\kd\user\defaultUser\...
```

→ 客户端**结构上支持多账号**（换账号就换目录）；同一台机器上不同账号的数据物理隔离。

### F. Q4：「只能联想笔记本」的限制机制

1. **MSIX 清单无 OEM 限制**（解包 `XLSmartLauncher.msix` 读 `AppxManifest.xml`）：

```xml
<Identity Name="Lenovo.AIAgent.XLSmartLauncher" ... />
<TargetDeviceFamily Name="Windows.Desktop" MinVersion="10.0.19043.0" MaxVersionTested="10.0.65535.0" />
<Capabilities><Capability Name="runFullTrust"/><Capability Name="unvirtualizedResources"/></Capabilities>
```

无 `Manufacturer`、无机型白名单、无 `HardwareRequirement`。

2. **客户端代码无「非联想拒绝」逻辑**：`app.js` 与核心二进制中未检索到
`非联想` / `仅支持联想` / `IsLenovo` / 白名单等判断；只有 `brandType` 字段被采集并放进 `baseData`。

3. **对话链路无设备指纹**：v4 换 JWT 与 `chat/completion` 全程只用 loginid（§A）。

4. **真实限制在哪**：分发渠道（联想预装 / LeAppStore）。属于 **(a) 安装/分发层 + (c) 预装推广**，
   不是 **(b) 服务端设备指纹**。

> 保留意见：`energy/签到` 通道要 `user_token`（原生桥换取），是否隐含「已授权联想设备」条件，
> 本轮未验证，见 §未验证项。

### G. 聊天接口的风控字段（补充证据）

`POST ai.lenovomm.com/cloud-ai-core/rest/v1/chat/completion` 响应字段：

```
id / object / created / sentenceId / isEnd / result / reasoningContent /
needClearHistory / banRound / llm / usage / functionCall / searchInfo /
consumeSerialNum / refused / fileStatuses / finishReason / llmName /
memoryCall / inputSensitive / outputSensitive
```

- `consumeSerialNum`：能量消费流水号（说明对话会计入能量消耗）
- `banRound`：疑似风控轮次字段
- 无任何额度/余量响应头

---

## 门禁数字

| 项 | 结果 |
|---|---|
| `node scripts/probe/fake-id.mjs` | 3/3 成功，`code:10000`，`lid` 与 loginid 一致 |
| `node --test tests/` | **失败 1/1**：`Cannot find module 'D:\claudework\magpie-tianxiai\tests'`（Node v24.21.0 不展开目录参数，阶段 2 已记录同一偏差） |
| `npm test`（`node --test tests/*.test.mjs`） | **12 pass / 0 fail** |
| 构建 | 不适用（纯 JS 插件，无构建步骤） |
| 静态检查 | 未跑（本轮无代码改动，只有新增探针脚本） |

`node --test tests/` 的失败**不是本轮引入的**，与阶段 2 交接记录一致；实际门禁以 `npm test` 为准。

---

## 反证 / 变异测试

- **反证 Q2**：若设备字段参与身份，则假 SN 与真 SN 的返回应不同。实测三者字节数一致、内容相同 → 反证成立。
- **反证 Q1**：若额度按设备，则 3 个 loginid 在同一设备上应拿到同一份额度状态；实测返回的 `checkinWeek` 全为 `status:0` 且三账号完全相同，说明该接口不返回账号级状态，不能据此反推设备绑定。**这是本轮的证据边界**。
- **反证 Q4**：若服务端校验联想设备指纹，则网页链路（无任何真实设备信息）应被拒绝；实测 v4 + 对话均成功 → 服务端设备指纹假设不成立（至少对对话通道）。
- **变异测试**：未做（本轮无生产代码改动）。

---

## 未验证项

1. **真实会员余额对比**（Q1 最强的验证）：需要在桌面端用两个联想账号各看一次「当前能量剩余」。
   本轮卡在 `ai-business-plat` 验签密钥，网页版读不到余额。
2. **额度是否真的账号独立**（Q3）：同 1，需要用户切账号后对比余额。
3. **同一账号在两台机器上额度是否共享**：需要第二台机器或第二台联想设备的登录态。
4. **`user_token` 是否隐含设备授权**：签到通道是否只对「已授权的联想设备」签发 `user_token`，未验证。
5. **客户端是否允许同时登录多个账号**：`kd/user` 有多账号目录结构，但 UI 是否支持并行登录未确认。
6. **`banRound` 的触发条件**：未做任何触发试验（合规考虑，不做）。
7. **`ai-business-plat` 的完整签名规则**：只确认了「不是已提取的三把私钥」，未继续逆向。

### 需要用户配合的清单（不阻塞本轮）

| # | 操作 | 产出 |
|---|---|---|
| 1 | 打开天禧客户端，记录当前账号与「当前能量剩余」 | 账号 A 余额 |
| 2 | 退出登录，换第二个联想账号，登录后记录余额 | 账号 B 余额 |
| 3 | 切回账号 A，确认余额未变 | 证明余额跟随账号 |
| 4 | （可选）在另一台 Windows 机器用账号 A 登录，看余额是否相同 | 证明跨机器共享 |
| 5 | （可选）抓一次客户端真实 `energyuser` 请求（Fiddler/mitmproxy） | 取得真实请求体与签名，可反推 appId/key 规则 |

> 第 5 项能一次性解决「插件读余额」的问题，但需要用户改代理或用调试端口，非必须。

---

## 遗留

- 插件阶段 3/4 **不需要** `ai-business-plat` 的密钥：对话只走 v4 + `cloud-ai-core`，已通。
- 若要给插件加「余额显示」，必须先解决 §C 的验签，优先级低。
- `scripts/probe/energy-query.mjs` 保留（探针，loginid 打码，JWT 不落盘）。
- `captures/stage0.5/energy-query.json` 是脱敏输出，可留作证据。

---

## 建议下一轮 PROMPT 的重点

1. **直接进入阶段 3（登录）**：结论已足够支撑「粘贴 loginid 单字段登录 + 多账号并存」的插件形态。
2. 若要闭环 Q1/Q3，写一份「需要用户配合」的短指令，只要求 3 步：记录账号 A 余额 → 切账号 B 记录 → 切回 A 确认。不要把它混进代码阶段。
3. 明确写死：插件**不读余额、不做签到**，README 里同步说明原因（`user_token` 与 `ai-business-plat` 两道壁垒）。
