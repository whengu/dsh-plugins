# 代码评审 — capability-hide 冻结实现（2026-12-13）

评审对象（审前已核 SHA256，四份均与任务冻结值一致）：

- 设计稿 v3：`docs/read-img/DESIGN-2026-12-13-capability-hide.md` = `97C3BE78…5ACB`
- `dsh-read-img/lib/hide-tools.js` = `CE8E02DD…5AFF`
- `dsh-read-img/test/hide-tools.test.mjs` = `87C3085C…07B`（路径约定：`test\hide-tools.test.mjs`）
- `dsh-read-img/test/plugin.test.mjs` = `7532B828…DACD9`

下文行号均为冻结版本行号。宿主路径缩写为 `@deepseek-ai/` = `D:\Program\nvm\v24.18.1\node_modules\@deepseek-ai\dsh\node_modules\@deepseek-ai\`。

## 1. Verdict：有条件通过（代码可打包安装，条件为文档订正与两条显式测试序列的处置）

**运行时代码无 blocker / major 缺陷**：守卫三态、键提取链、不缓存、race 超时、called-once 均与设计 §3.1/§3.2/§3.3 字面一致，§4 十一行处置逐行成立，§5 九条中七条完全落地、两条为「代码路径已覆盖但显式序列缺失」（PARTIAL，见 §2.5 与缺陷 D2）。宿主侧关键契约已逐条到消费端复核（见 §4 的 §2 核对摘要），未发现代码声称与宿主行为不符之处。

打包前条件（均不改变运行时行为）：

- **条件 1（D1，minor 文档）**：订正同一事实的三份未同步副本——`dsh-read-img/README.md:83`、`dsh-read-img/lib/index.js:9-11`、`dsh-read-img/lib/index.js:83` 仍称「从模型声明里移除 / kept out of declarations」，须与同仓已更新的 `README.md:97-101` 新语义（仅执行守卫、声明层可见）一致。纯文档/注释订正，订正后无需代码重审，但修正后文件须进入同一打包。
- **条件 2（D2，minor 测试）**：补齐 §5 两条显式序列——①`inputModalities` 未定义后同键重查；②迟到 settle 为 capable 时不改变已返回的 unknown 结论；**或**在打包记录中按事故防再犯规则 2 明示豁免并写明理由（两路径与已测路径共用同一条 pending 删除 / race 行，见 D2 证据）。补测试须重新冻结测试文件哈希。

设计 §6 真机验证四项与 `install_bundle` 用户批准属装机后步骤，不在本评审证据范围内，本评审不声称已验证。

## 2. 设计逐条符合性表

判定口径：CONFIRMED = 代码/测试位置与设计字面一致且证据充分（静态推演 + 消费端核对，实跑仅作佐证）；PARTIAL = 代码成立但测试字面序列缺失、或同一事实有副本未同步。

### 2.1 §3.1 能力查询（不缓存 + race 超时）

| 条款 | 代码/测试位置 | 判定 | 证据 |
|---|---|---|---|
| 不跨调用缓存，每次守卫直查（C1） | `hide-tools.js:67-73` 仅 `pending` 在飞表、无结果缓存；`:162-166` 任一 settle 即删条目；测试 `test/hide-tools.test.mjs:179-193` 翻转模态断言第二次按新值判定且 `resolveCalls` 计数为 2 | CONFIRMED | 代码中不存在任何写结果的 Map；删除动作对三种 Outcome 无条件执行，故「下次重查」对 text-only/unknown 同样成立（静态） |
| 并发同键去重，settle 后删 | `hide-tools.js:131-133,167` 以 `provider\0model` 为键 join 同一 `raced`；测试 `:195-229` 两并发只查 1 次、settle 后再查计数变 2 | CONFIRMED | 设计明定 join 语义；joiner 共用首个调用者的组合 signal，属设计字面（§3.1「join 同一在飞查询」），且 race 上限封顶等待时间 |
| 结果→Outcome 映射 | `hide-tools.js:146-151`：数组含 `"image"`→capable（`:148`），数组不含→text-only，抛错/缺服务/非数组（含未定义）→unknown | CONFIRMED | 与 §3.1「其余→unknown」逐项对应；宿主侧 `normalizeModelInfo` 对无效 metadata 抛 `LlmError`（`@deepseek-ai/dsh-llm/lib/index.js:2232-2234`），落入同一 catch |
| race 强制超时、不依赖 signal 遵从；迟到 settle 忽略；underlying 附 noop catch | `hide-tools.js:156` `underlying.catch(()=>{})`；`:158-166` `Promise.race([underlying, timeoutOutcome])`，胜者结算后删 pending | CONFIRMED | 宿主仅透传 signal、无 race（`dsh-llm/lib/index.js:2225-2227`），pi-ai `resolveModel(provider, model, _signal)` 明文忽略（`dsh-llm-pi-ai/lib/index.js:2053-2058`），故 race 是唯一强制手段，与设计 C2 一致；败者结果被 race 语义丢弃，无回写路径 |
| 组合 signal：`any(exec.signal, AbortSignal.timeout)`，不支持退化为 exec.signal | `hide-tools.js:138-145` | CONFIRMED | 分支与设计字面一致；宿主 pipeline 的 `exec.signal` 恒为 AbortSignal（`dsh-tools/lib/pipeline.js:443` 直接解引用 `.aborted` 为不变量），`null` 入 `AbortSignal.any` 的路径在真实链路不可达 |
| 超时可注入、默认 10_000、settle 后清 timer | `hide-tools.js:53,61-65,162-164`；测试以 50ms 注入（`:234,259`） | CONFIRMED | 非有限/非正注入值回落默认；`clearTimeout` 在 race 的 `then` 中执行，两条胜出路径都清 |
| 卸载：pending 至多持至超时，迟到 settle 无外部副作用 | `hide-tools.js:73,130-169` 闭包状态；无 dispose 钩子 | CONFIRMED | 监听器由 cordis fiber 卸载自动摘除（`cordis/lib/index.js:921-928` fiber.effect 注册/注销）；pending 与 timer 上限均为 `timeoutMs`，迟到 settle 只落入已无人监听的 race 结果 |

### 2.2 §3.2 执行守卫

| 条款 | 代码/测试位置 | 判定 | 证据 |
|---|---|---|---|
| 注册 async `tools/pre-execute` handler | `hide-tools.js:171`（`async (exec, next)`）；装配 `lib/index.js:353-356` | CONFIRMED | 消费端 `const gate = await this.ctx.waterfall(carrier, "tools/pre-execute", exec, …)`（`dsh-tools/lib/pipeline.js:386`），async 返回值被当场 await，与 `llm/stream` 同步要求解耦 |
| 工具名不在隐藏列表 → `next()` | `hide-tools.js:178-180`，含非字符串名与空列表放行；测试 `:84-96` | CONFIRMED | 隐藏集每次调用由 `hiddenSet(getConfig().hideTools)` 现算（`:180,48-50`） |
| capable → `next()` 放行 | `hide-tools.js:199-200`；测试 `:98-104`（含 `resolveCalls` 精确键断言） | CONFIRMED | 放行不绕过下游 waterfall 监听器（权限等），返回 `next()` 的结果原样上传 |
| text-only（确定性）→ deny 且原文案 | `hide-tools.js:212-218` | CONFIRMED | 文案与事故记录所引原拒绝语逐字一致（`INCIDENT-2026-12-12-hide-tools.md:9`）；测试 `:106-114` 同时断言含 `read_img` 改道、不含未知态字样、`warns.length===0` |
| unknown → deny 且未知态文案可区分 + `ctx.logger?.warn` | `hide-tools.js:182-184,187-211` 两条未知路径均 warn；测试 `:151-177` 三例断言文案与 warn 计数各 1 | CONFIRMED | 两态文案不同（`cannot accept image input` vs `could not be determined`）、未知态 warn 可计数，与 F7 可观测性要求一致；warn 本体被 `safe()` 包裹，日志故障不外泄 |
| deny 返回形状 | `hide-tools.js:191-196,205-210,213-218` 返回 `{kind:"deny", reason}` | CONFIRMED | 消费端 `pipeline.js:387-419`：非 allow 的 gate 即 decision，`kind==="deny"` 时取 `reason` 物化为错误结果 |
| next called-once：已调用则原样抛出 | `hide-tools.js:172-176,219-225`；测试 `:269-281` 下游同步抛错被原样抛出且 next 计数为 1 | CONFIRMED | 旗标在调用前置位（`:174`）；下游同步抛错走 catch 重抛，下游 async 拒绝经 `return callNext()` 的 promise 传播（不经 catch、亦不二次 next），两条路径都不触发 cordis 的 `next() called multiple times`（`cordis/lib/index.js:910-914`） |

### 2.3 §3.3 键提取链

| 条款 | 代码/测试位置 | 判定 | 证据 |
|---|---|---|---|
| 三路顺序尝试、短路、首个「provider+model 均为非空字符串」候选胜出 | `hide-tools.js:100-117`：候选为惰性箭头函数，循环内逐个 `read()`、命中即 return，后两路 getter 不求值 | CONFIRMED | `Array` 字面量只构造闭包不触发宿主 getter（session/model 属性的读取都在箭头内），短路成立 |
| 第 1 路 `session.requestHeader().config` 与宿主门同键 | `hide-tools.js:101`；测试 `:50-52,123-136` assert header 胜出 | CONFIRMED | 宿主门同为第一优先（`dsh-tool-fs/src/read-image.ts:125-127`），且该门在任何文件 I/O 前（`:337`，在 `readBytes` `:344` 之前） |
| 第 2 路 `model.current()`（pending ?? lastUsed） | `hide-tools.js:102`；测试 `:55-60,138-149` assert header 落空时 current 优先于 options | CONFIRMED | `AgentModel.current()` 返回 `pending ?? lastUsed` 的副本（`dsh-agent/lib/types/model-selection.js:81-96`）、无记录时回落 options（`:85-86`），形状 `{provider, model}`（`:11-13`）与 fake 一致；请求 header 折叠退役匹配 pending（`:55-59`）与设计论证一致 |
| 第 3 路 `agent.options` | `hide-tools.js:103`；测试 `:63-69,116-121` | CONFIRMED | `agent.options` 由构造器持有（`dsh-agent-loop/lib/index.js:547,554`） |
| 全形状 safe 包裹、任一路径抛错不外泄；删除 `modelSelection()` 死路径 | `hide-tools.js:76-82,101-103`；全仓搜索 `modelSelection` 在被审代码与测试中无命中（仅注释/文档历史叙述除外） | CONFIRMED | 每候选独立 try/catch 为 `undefined`，继续下一路；`session.requestHeader()` 真实实现可返回 `undefined`（`dsh-session/lib/index.js:1693-1699`），fake 形状忠实 |
| 提取全落空 → unknown 拒绝 + warn | `hide-tools.js:186-197`；测试 `:151-160` | CONFIRMED | 与 §4 blocker 残余行同口径（见 §2.4） |

注（N4 窗口的静态确认）：header 命中时守卫与宿主门同键；header 未命中时本链先取 `current()` 而宿主门直落 `options`，两者可不同——设计已明示并以取键归因用例锁定（`test:138-149`），实现与设计叙述一致。最终宿主门仍在执行体内把关，直读形态为「守卫放行、宿主体内拒绝」而非误读图。

### 2.4 §3.5 与配置面、§4 失败处置逐行

§3.5：

| 条款 | 位置 | 判定 | 证据 |
|---|---|---|---|
| `hideTools` 语义收窄为执行门控名单；README 与设置页说明同步改述 | 代码面：`hide-tools.js` 全文件仅守卫、无声明过滤；README 主体已改（`README.md:33,97-101,226`） | PARTIAL | 同一事实尚有三份副本未同步：`README.md:83`「从模型声明里移除、并在调用时拒绝」与紧随其后 `README.md:97-101` 自相矛盾；`lib/index.js:9-11`「drops names … from the request's tool declarations」；`lib/index.js:83`「kept out of the model's declarations」。详见缺陷 D1 |
| 删除 `filterTools` 导出与旧用例，`hiddenSet` 保留 | `hide-tools.js:48-50` 仅导出 `hiddenSet`；搜索 `filterTools` 在 lib/test 无命中 | CONFIRMED | `lib/index.js:20` 只导入 `installToolHider`，无残留引用 |

§4 逐行（设计 §4 表 11 行）：

| 情形 | 代码/测试位置 | 判定 | 证据 |
|---|---|---|---|
| 成功含 image → capable 放行、不缓存 | `hide-tools.js:148,200,162-166`；测试 `:98-104,179-193` | CONFIRMED | — |
| 成功不含 image（含 pi-ai `[text]` 默认）→ text-only deny 原文案、不缓存 | `hide-tools.js:212-218`；测试 `:106-114` | CONFIRMED | pi-ai 模态恒为已定义数组：合并链 `dsh-llm-pi-ai/lib/index.js:714`、`inputModalities: [...resolvedModel.input]`（`:2068`），数组不含 image 即确定性纯文本，与处置一致 |
| `inputModalities` 未定义 → unknown deny + warn、下次重查 | `hide-tools.js:147,201-211`；测试 `:171-177`（单次） | CONFIRMED（代码） | 代码路径与抛错同走 `unknown` 并删 pending；§5 显式「下次重查」序列缺失见 D2 |
| 查询抛错 / llm 缺失 / 无效 metadata → unknown deny + warn | `hide-tools.js:137,149-151`；测试 `:162-169`（抛错一例） | CONFIRMED（代码） | `ctx.llm ?? ctx.get?.("llm")` 与可选链调用（`:137,146`）使缺服务落 `unknown`；无效 metadata 由宿主 `normalizeModelInfo` 抛错（`dsh-llm/lib/index.js:2232-2234`）被 catch。llm 缺失无独立用例，静态路径单一明确 |
| 查询超时（默认 10s race）→ unknown、删 pending、迟到忽略、deny + warn | `hide-tools.js:53,156-166,201-211`；测试 `:231-242,244-267` | CONFIRMED | 迟到 settle 序列见 D2 |
| 提取全落空 → blocker 级残余：unknown deny + warn、用户侧可分辨 | `hide-tools.js:186-197`；测试 `:151-160` | CONFIRMED | 未知态文案与 warn 均与查询未知共用同一可观测信号，满足「可分辨于正常保护」；发生条件为三路表面全漂移，无代码可做更多（fail-closed 已成立） |
| 进程内改 profile 模态、无失效事件亦无缓存 → 下次直查 | `hide-tools.js:67-73`（无结果缓存）；测试 `:179-193`（无任何事件、只翻转 fake 模态） | CONFIRMED | 宿主 `llm/adapters-updated` 只在注册变更时发（`dsh-llm/lib/index.js:1958,2008,2047,2056`），不缓存使该窗为零，与 C1 一致 |
| 下游 listener 在 `next()` 后抛错 → called-once 原样抛出 | `hide-tools.js:172-176,219-225`；测试 `:269-281` | CONFIRMED | 见 §2.2 末行 |
| 卸载时有 pending → 至多至超时、迟到忽略、无外部副作用 | `hide-tools.js:73,158-166` | CONFIRMED | 见 §2.1 末行；cordis fiber 卸载摘监听器（`cordis/lib/index.js:921-928`） |
| 子 agent（独立 agent/options/session）→ `exec.agent` 本人同路提取 | `hide-tools.js:186`；测试 `:303-311` 父放行/子拒绝；宿主 `exec.agent` 按引用注入（`dsh-tools/lib/pipeline.js:299,312`） | CONFIRMED | 测试以两种 agent 形状喂同一 guard，与守卫唯一依赖面（`exec.agent`）一致 |
| 监听器顺序：无 `llm/stream` listener，注册序依赖非目标 | `hide-tools.js:171` 仅注册 `tools/pre-execute`；测试 `:78-82` 断言无 `llm/stream`；`test/plugin.test.mjs:307-326` 断言启用时事件恰为 `["tools/pre-execute"]`、停用时为 `[]` | CONFIRMED | 声明层三重堵死经消费端复核：options 深冻结（`dsh-agent-loop/lib/index.js:1090`）、组装覆写 tools（`dsh-system-prompt/lib/index.js:401-412`）、`toolUpdate` 历史重建（`dsh-llm/lib/index.js:907,2449`），删 listener 与交付一致 |

§4 隐含项核对：handler `catch` 在未调 `next` 时 `next()`（fail-open）与设计 §3.2 called-once 字面一致；配置读取抛错的 fail-open 有专门用例（`test:283-301`），且文本路由仍有宿主门兜底，属设计内行为而非缺口。

### 2.5 §5 测试计划逐条

| 条款 | 对应测试 | 判定 | 证据 |
|---|---|---|---|
| 能力三态：capable 放行、text-only deny 原文案、unknown deny 未知态断言（含 warn 计数） | `:98-104`、`:106-114`、`:151-177` | CONFIRMED | unknown 三个来源各一例（提取落空/抛错/未定义），每例断言 `warns.length===1` 且文案互斥于另一态 |
| 提取链真实形状三路命中/落空、弃 `modelSelection()` mock、header 未命中取键归因 | 构造 `:49-69`；用例 `:98,106,116,123-149,151` | CONFIRMED | fake 形状与宿主实现逐项对齐（见 §2.3）；不存在 `modelSelection()` 调用 |
| 不缓存：同键两次查两次、失败后重试成功、未定义下次重查、无事件改声明按新模态判定（C1 强制例） | `:179-193`（计数 2 + 翻转判定）；`:244-267`（超时失败后重试成功） | PARTIAL | 「失败后重试成功」由超时例覆盖（失败的一般形态）；「未定义模态下次重查」「抛错后重试成功」两条显式序列缺失，但与已测 text-only/超时路径共用 `hide-tools.js:162-166` 同一删除行、无独立分支。见 D2 |
| 超时：忽略 signal 的永不 settle fake、限时内返回 unknown deny、pending 已删可新建查询、迟到 settle 不改变结论 | `:231-242`（50ms 注入、elapsed<2000、warn=1）；`:244-267`（删后成功） | PARTIAL | 前三项已测且 fake 为忽略 signal 型（`:38` 永不 settle）；「迟到 settle」无用例——现用例的挂起 promise 永不 settle（`:253`），未构造「超时后才 resolve 为 capable」再断言结论与下次计数。race 语义静态保证（败者丢弃），见 D2 |
| 旧用例处置：删 `filterTools` 两例与同步锁用例、改写守卫用例、计数以实测为准 | `test/hide-tools.test.mjs` 全文件（20 例）；实跑计数见 §4 | CONFIRMED | 无 `filterTools` 引用、无同步锁断言；新增「无 llm/stream listener」例（`:78-82`）替代之 |
| called-once：下游 next 后抛错不二次 next（计数） | `:269-281`（nextCalls===1、原样错误对象） | CONFIRMED | 用非隐藏工具路径走同一 `callNext` 包裹；capable 路径共用同一行（`hide-tools.js:200`），无独立分支 |
| 子 agent 异路由：父 capable、子 text-only → 子被拒 | `:303-311` | CONFIRMED | 与 §4 子 agent 行同证 |
| 非隐藏/无名 exec 放行不变；handler 返回 Promise 与同步锁解绑 | `:84-90`（含空 hide 列表 `:92-96`） | CONFIRMED | handler 字面 `async`（`hide-tools.js:171`）且消费端 await 已核（`pipeline.js:386`）；用例全程 `await guard(...)` |
| 全套 + `node --check` 逐文件；check.mjs EPERM 时如实记录并代偿 | 本评审实跑（§4）：冻结两文件 37 例 + 其余非 live 套件 45 例全过；`node --check` 四文件全过 | CONFIRMED | `scripts/check.mjs` 的 spawnSync 检查在沙箱下 EPERM，按任务口径不跑、不据此报缺陷，以 suites + 直连 `--check` 代偿 |

## 3. 代码缺陷发现

**无 blocker，无 major。** 以下为两条 minor（不改变运行时判定，列为打包条件或豁免处置，见 §1）：

### D1 [minor] §3.5 同一事实三份副本未同步：README 与配置注释仍称声明层隐藏

- 位置：`dsh-read-img/README.md:83`；`dsh-read-img/lib/index.js:9-11`；`dsh-read-img/lib/index.js:83`
- 证据：`README.md:83`「从模型声明里移除、并在调用时拒绝的工具名」与同文件 `:97-101`「只有一层，刻意不做声明过滤……文字模型仍能看到 `read_image` 声明」直接矛盾；`lib/index.js:9-11` 称隐藏器「drops names … from the request's tool declarations」；`lib/index.js:83` 称 hideTools 为「kept out of the model's declarations」。设计 §3.5 明定 README 与设置页说明须同步改述，README 主体已改而配置表与源码注释未改。
- 影响：纯文档错误，无运行时影响；但 `hideTools` 只从 profile 配置（`README.md:55` 在界面上不可编辑），用户会按 `:83` 的旧语义误判行为（以为声明层已被隐藏，实际文字路由仍看得到声明、靠一轮拒绝改道）。属「只改被点名段落、同事实副本漂移」型漏改。
- 必需修改：三处改述为执行门控语义（例：「工具执行时按当前路由能力拒绝的名字；声明层不隐藏，文字路由仍可见声明、由守卫拒绝并指向 read_img」），与 `README.md:99` 已更新表述一致。打包内完成即可，无需重跑代码评审。

### D2 [minor] §5 两条显式测试序列缺失（代码分支已覆盖）

- 位置：`dsh-read-img/test/hide-tools.test.mjs`（缺失项）；对应代码 `hide-tools.js:147,162-166`
- 证据：§5 要求「`inputModalities` 未定义下次重查」——现仅 `:171-177` 单次断言，无第二次调用计数/翻转断言；§5 要求「迟到 settle 不改变已返回结论」——现挂起 fake 均为永不 settle（`:38,253`），无「超时后 resolve 为 capable」用例。静态推演：两路径与已测路径（text-only 翻转 `:179-193`、超时删条目 `:244-267`）共用 `hide-tools.js:162-166` 的同一无条件删除，迟到值经 `Promise.race` 语义丢弃且无回写点（全文搜索 pending 写入仅 `:164,167` 两处），故行为正确性可由代码证明、不依赖缺失用例。
- 影响：无运行时影响；缺失仅为冻结 §5 字面案例未逐字落地，未来若 pending 删除改为按 Outcome 分支，这两例是首批应变红的哨兵。
- 必需修改：补两例（未定义→翻转数组后同键第二次按新值；挂起 promise 在超时 deny 发出后才 resolve capable，断言已返回结论不变且再调用重新查询），或在打包记录中明示豁免并注明上述静态理由。补例后须重新冻结该测试文件哈希。

## 4. Scope & evidence

### 实际读过的文件

- 冻结面全文：设计稿 v3（103 行）、事故记录、`lib/hide-tools.js`（227 行）、`test/hide-tools.test.mjs`（320 行）、`test/plugin.test.mjs`（326 行）、`lib/index.js`（357 行，装配点 `:353-356` 及 D1 两处注释）。
- 背景：`REVIEWS/design-review-2026-12-13.md` 与 `design-review2-2026-12-13.md` 的结论、F1–F12/N1–N4 与 C1–C3 段落（定向核对，非逐行全文）。
- 相邻面：`dsh-read-img/README.md` 相关段（配置表、隐藏器章节、版本记录）、`package.json`（版本 `0.1.12` 与 `files` 含 `lib/hide-tools.js`，与设计 §6 一致；非冻结面，仅打包信息核对）。
- 宿主消费端（均为当前安装 rc.5）：`dsh-tools/lib/pipeline.js`（exec 构造 `:299,312`、pre-execute 消费 `:385-436`、signal 不变量 `:438-444`）、`cordis/lib/index.js` waterfall（`:893-918`）、`dsh-tool-fs/src/read-image.ts`（宿主门 `:124-139`、I/O 前调用 `:337,344`）、`dsh-llm/lib/index.js`（`resolveModelInfo`/`normalizeModelInfo` `:2222-2234`、`projectToolUpdates` 挂接 `:2449`）、`dsh-llm-pi-ai/lib/index.js`（模态合并与忽略 signal 的 `resolveModel` `:714,2049-2068`）、`dsh-agent/lib/types/model-selection.js`（全文相关 `:1-104`）、`dsh-agent-loop/lib/index.js`（冻结 `:1090`、agent 构造 `:547,554`）、`dsh-system-prompt/lib/index.js`（tools 覆写 `:401-412`）、`dsh-session/lib/index.js`（`requestHeader()` `:1693-1699`）。

### §2 消费端核对摘要（代码所依赖的宿主行为）

逐条与设计 §2 一致，无 REFUTED：waterfall 同步分发与 next 单次语义（cordis `:903-918`）；pre-execute 被 await 且 deny 形状被消费（pipeline `:386-419`）；能力经 `resolveModelInfo` 异步查询、无模态字段于 options、无效 metadata 抛错（llm `:2222-2234`）；宿主门 header 优先、同键、I/O 前（read-image `:125-139,337`）；`current()` = pending ?? lastUsed、无记录回落 options（model-selection `:81-96`）；pi-ai 忽略 signal 且模态来自声明恒为数组（pi-ai `:714,2053-2068`）；声明层三路堵死（冻结/覆写/历史重建三处证据如上）。pi-ai 忽略 signal 一点直接决定 race 超时为必需品，实现已照办。

### 实跑命令与结果

工作目录 `dsh-plugins\dsh-read-img`，测试方式按任务口径 `node --test --test-isolation=none`（本评审以静态推演为主证据、实跑为佐证；与 code-review-static 技能「不运行测试」通则的偏离理由是本任务与设计 §5 明示要求实跑验证入口）：

- `Get-FileHash -Algorithm SHA256`（设计稿 + 三份冻结文件）：四值全部与任务冻结值一致。
- `node --test --test-isolation=none test/hide-tools.test.mjs test/plugin.test.mjs` → **37 pass / 0 fail，exit 0**（hide-tools 20 例、plugin 17 例，duration ≈270ms）。
- `node --test --test-isolation=none test/cache.test.mjs test/image.test.mjs test/vision.test.mjs test/client.test.mjs` → **45 pass / 0 fail，exit 0**（§5「全套」口径；含冻结两文件共 82 例非 live 全过）。
- `node --check` 逐文件（`lib/hide-tools.js`、`lib/index.js`、`test/hide-tools.test.mjs`、`test/plugin.test.mjs`）→ 全部 exit 0。
- `scripts/check.mjs` 未跑：任务明示沙箱下子进程 spawn EPERM、其 spawnSync 检查不可用，不据此报缺陷；已以上述 suites + 直连 `--check` 代偿（设计 §5 同口径）。
- `test/live.test.mjs` 未跑：需真实端点，不在冻结面与本评审范围。
- 全仓搜索 `filterTools|llm/stream|modelSelection`（`dsh-read-img`）：被审 lib/test 中无 `filterTools`/`modelSelection` 残留，`llm/stream` 仅存于注释与「无 listener」断言。

全程只读被审文件；本文件为唯一写入。

## 5. 增量复核（条件 1/2 闭环，只追加，不改上文结论）

复核范围：仅 §1 条件 1（D1）与条件 2（D2）；不重审全量。结论：**条件 1、条件 2 均已闭环，无新发现，可打包安装。**

### 条件 1（D1，三处副本改述）：闭环

- 新哈希复核：`dsh-read-img/lib/index.js` SHA256 = `33E06110…DB7F`，与处置方声明一致；`git diff` 确认该文件相对仓库 HEAD 只有两处注释块变更（头注释与 hideTools 字段注释），无代码行变更。
- `lib/index.js:9-12` 现为「tool gate … refuses named tools at execution time … declarations are left alone — the host owns those」；字段注释现为 `lib/index.js:84`「Tool names refused at execution when the current route lacks the capability (declarations are not filtered)」，旧表述「drops names … from declarations」/「kept out of the model's declarations」已无残留（全插件搜索无命中）。
- `README.md:83` 配置表现为「执行时按当前路由能力拒绝的工具名（声明层不隐藏：文字路由仍看得到声明，由守卫拒绝并指向 `read_img`）」，与同文件 `:97-101` 一致。`README.md:230` 的 0.1.4 历史记录保留旧语义属版本史叙述；`:70` 示例注释「默认隐藏」为 `hideTools` 名称的泛称，不构成声明层声称。不计入残留。

### 条件 2（D2，两条显式测试序列，未用豁免）：闭环

- 新哈希复核：`test/hide-tools.test.mjs` SHA256 = `D0F2F93C…A5`，与处置方声明一致；运行时 `lib/hide-tools.js` SHA256 仍为 `CE8E02DD…5AFF`，未改。
- 「undefined modalities are re-queried next call…」（`test/hide-tools.test.mjs:313-327`）：第一调用 modalities 为 `undefined` → 未知态 deny，翻转为 `["text","image"]` 后同键第二调用放行且 `resolveCalls.length===2`。断言实质到位，正对 §5「未定义下次重查」字面要求。
- 「late settle after timeout does not change the returned conclusion…」（`:329-368`）：首查挂起、50ms 注入超时 → 未知态 deny；其后迟到 resolve 为 capable 并 flush，断言已返回结论仍为 deny；再调用放行且 `callCount===2`（新查询）。正对 §5「迟到 settle 不改变已返回结论」及 pending 已删要求。

### 实跑复核

- 工作目录 `dsh-plugins\dsh-read-img`：`node --test --test-isolation=none test/cache.test.mjs test/image.test.mjs test/vision.test.mjs test/hide-tools.test.mjs test/client.test.mjs test/plugin.test.mjs` → **84 pass / 0 fail，exit 0**（较首轮 82 例新增 2 例，两条新用例均在通过名单内），与处置方「84/84」一致。

### 打包结论

条件 1、2 闭环，无新增缺陷，运行时代码未变。**可打包安装**（`install_bundle` 0.1.12 仍需用户批准；§6 真机验证四项属装机后冒烟，不在本增量复核范围）。
