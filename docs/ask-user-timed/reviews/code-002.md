# code-002 — dsh-ask-user-timed 第二轮代码评审

被审对象（冻结版本 sha256，逐一核对，**四份全部一致**）：

| 文件 | sha256 | 核对 |
|---|---|---|
| `lib/index.js` | `D08FF55C7800E8545AC9A59F19ED24C39CC1266F3961EEAF3550131A2DBF073A` | 一致 |
| `cordis.patch.yml` | `20D457D6C517A7C4A82C2D6535D6FFFF11A03B0A821A58861B45633B9123EA0E` | 一致 |
| `package.json` | `A957E71B5F9765FFA0D52ACEFD6A9D6642A34552FFE0282E93568345AE5D4089` | 一致 |
| `README.md` | `94104006910FC963731CC06E2F84D60B02BF264CCEEFF7BC2B87EABAB934C866` | 一致 |

核对环境：DeepSeek Harness 0.2.2-rc.5 安装版本源码（`D:\Program\nvm\v24.18.1\node_modules\@deepseek-ai\dsh`）。静态走读，未运行被审代码或测试。

复审范围：上一轮未闭环项（上游取消与到期定时器竞态）、本轮新改动（`lib/index.js` 的 `cause` 判定、README 更新），以及交付物（README、`cordis.patch.yml`、`package.json`）与实现是否一致。

## 结论

**打回 — FAIL**

上一轮 MINOR（上游取消/到期竞态）已闭环：`withDeadline` 现在用 `cause` 记录先到原因，上游取消先发生时 `timedOut()` 恒为 false，后续定时器不再把结果改写成超时；到期先发生时后续取消也不改变结果。

阻塞项只有一条，但它是交付物对外的核心陈述：`package.json` 的 `description` 仍是已作废的 v2 方案（shadowing + timed schema），并宣称「超时后问题仍可回答」，与本轮冻结的实现、README 以及 requirement G2 相反。插件管理器会把 manifest `description` 作为插件列表的简短描述展示，使用者会据此形成与实现相反的行为预期。该描述修正前不能按当前交付物通过；代码与 `cordis.patch.yml` 无需改动。

## Findings

### MAJOR（阻塞交付）— `package.json` 的 `description` 宣称已作废的 v2 方案，并宣称与 G2 相反的行为

位置：`package.json:5`

判定依据：

1. **实现不是 v2 的遮蔽/注册工具/timed schema**：`lib/index.js` 只 `inject: ['tools']`（L26），只注册 `ctx.on('tools/execute')`（L145），对 `ask_user_question` 替换 `exec.signal`（L148-152）；全文件没有 `ctx.tools.register` / `defineTool`，也没有 timed schema。设计 v3 §0 的演进表明确把 v2（注册自定义工具定义、遮蔽 preset）列为「作废」，§2.1 明确「不注册工具、不改 preset」；需求 G9 同样禁止复制工具 schema。
2. **「the question stays answerable」与需求 G2 正相反**：G2 要求「超时后该问题不再可回答，卡片撤掉；不接受『挂起等迟到回答』」。实现到期后 abort → 内部等待以 `ASK_ABORTED` reject → 返回 `timeoutResult` 失败结果（`lib/index.js:50-79`、`lib/index.js:97-108`、`lib/index.js:145-165`），问题被撤销；README.md:13-22 也写明「超时即作废」，与实现一致。
3. **该字段是用户可见的**：`dsh-plugin-manager/lib/index.js` 从 package manifest 读取 `description`（L1655），并放入 `listBundles()` 的 `BundleInfo.description`（L2318），插件列表/卡片会展示它；它同时与 README 细节页的语义互相矛盾。

影响：使用者会读到「以 timed schema 遮蔽阻塞工具」「超时后问题保持可回答」这两个与实现相反的事实；后者正是需求明确拒绝的行为。代码运行不受影响，但交付物的对外描述不成立，因此按当前 `package.json` 不能通过交付评审。

## 已核实、不构成问题

- **上一轮 MINOR 已闭环**：`lib/index.js:50-79` 的 `cause`（`'timeout' | 'cancel'`）在 timer 与 upstream `forward` 中均先判 `cause !== undefined`；上游先取消时 `cause='cancel'`，随后 timer 提前返回，`timedOut()` 恒 false，返回值是上游取消结果；到期先发生时后续 cancel 也被忽略。`lib/index.js:157-160` 的 catch 同样只在 `timedOut()` 时替换。`test/timed.test.mjs:103-114` 覆盖「到期后取消不改变结果」，与 README.md:82 的覆盖声明一致；README.md:22 的「调用方取消不被伪装成超时」现在与实现一致。
- **README 其余关键陈述与实现一致**：L13-22 的作废语义、L39 的到期话术、L55-56 的配置字段、L64-66 的契约约束；README 已删去上一版「不会马上重问」的未证实宣称。
- **`cordis.patch.yml` 与实现一致**：单条根级 `insert`、`timeout: 120`、未设置 `message` 时使用默认话术；注释中的 `isError=true`、`error.info.code=ASK_TIMEOUT` 与 `timeoutResult` 一致。
- **约束未违反**：`lib/index.js` 无 import、`package.json` 无第三方依赖、未复制/修改 shipped preset（只挂 `tools/execute`，patch 只有一行 insert）。
