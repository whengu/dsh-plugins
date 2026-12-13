# 设计评审 — readimg-visibility（2026-12-13，独立复审）

- **被审对象**：`DESIGN-2026-12-13-readimg-visibility.md`（全文 84 行）。审前核对 SHA256 = `83889C94B53E0F2A08AD44D15CA9AE6EC79E0387F04229AAFB9CFD32D6A0D20D`，与冻结值一致（`Get-FileHash -Algorithm SHA256` 实测）。
- **宿主证据面**：`D:\Program\nvm\v24.18.1\node_modules\@deepseek-ai\dsh\node_modules\@deepseek-ai\`（下以相对包名记，如 `dsh-tools/lib/index.js`；核对时相关包版本均为 `0.2.2-rc.5`）。

## 1. Verdict：有条件通过

主机制成立：`read_img` 是本插件自有注册工具，在其注册上加 `when` 反向能力门（capable 时排除声明与分发）有官方按步缝支撑，§2 六条宿主断言逐条到消费端核实全部属实（见 §2 表），§3.4 三态配合表与 0.1.12 守卫一致，§4 失败处置逐行成立（措辞问题记 N3）。但 §3.2 的 LLM 服务 getter 规格按字面实现会在真实 cordis ctx 上静默失效（N1，major），且 §3.2/§5 的回归护栏计数与现存测试不符（N2，正确的 22 例而非 20 例）。下列条件不并入设计、不按条件实现，则不得进入编码：

- **C1（强制，见 N1）**：改写 §3.2 getter 规格——明确 `ctx.llm` 直达与 `ctx.get("llm")` 两次尝试各自独立受保护（或 `ctx.get` 优先），并指明所捕获 ctx 的来源；§5 增一条真实 ctx 形状用例（捕获 ctx 直达 `llm` 抛错/缺失、`get("llm")` 返回 capable fake 时 `when` 返回 `false`）。仅靠现有 fake（直挂 `llm` 属性）不算覆盖。
- **C2（强制勘误，见 N2）**：§3.2 与 §5 的「hide-tools 20 例」更正为现存 22 例（或写明「现存全数、以实现时实测计数为准」并列明含 D2 两例），否则抽取重构丢掉 D2 哨兵用例仍可声称护栏全绿。
- **C3（随实现落实，见 N3–N5）**：§4「步不挂」改述为「至多延迟一个超时时长」并注明每步一次查询的成本前提；§6①「工具清单」指明以该步 request header 的模型可见 tools 为准；`lib/index.js:5` 头注释「The deployed chat models are text-only」随 §3.3 一并改为条件中性表述。

无 blocker 级发现；N1 为条件 C1 的依据。C1/C2 并入设计稿（或正式勘误）后，本稿可进入实现；实现后代码评审须逐条对照修正后的 §3.2 getter 与 §5 形状用例。

## 2. §2 逐条核查表

等级：CONFIRMED = 断言与宿主消费端代码一致；REFUTED = 与代码不符。

| 设计 §2 | 裁决 | 证据（消费端） |
|---|---|---|
| 1. `when` 是官方按步缝：`ToolRegistrationOptions.when(context)`，context `{agent, modelSelection, signal}`；`false` 同时排除声明与分发；rejection 使整步准备失败；条件不得 mutate/起 tool work | **CONFIRMED** | 契约面 `dsh-tools/lib/types/contracts.d.ts:101-119`（context 三字段 `:101-108`；「False excludes it from both declarations and dispatch; rejection fails step preparation. Conditions must not mutate registrations or start tool work」`:112-114`）。分发排除另见 `dsh-tools/lib/index.js:530-534`（带 toolSet 时按 admitted 集取定义）、`dsh-agent-loop/lib/index.js:974-984`（`tools.execute` 传入本步 `toolSet`） |
| 2. resolver 每步求值一次并 await，逐个 `await when`，抛错升级 `ToolActivationError`；调用点在 `preStep` 以 `model.current()` selection 传入；声明确经此过滤（`definitions(scope, toolSet)` 只含 admitted 集） | **CONFIRMED** | `dsh-tools/lib/index.js:542-558`（顺序循环内 `:551` `await registration.when(context)`，catch 后 `:553-554` 抛 `ToolActivationError`，`:556` `signal.throwIfAborted()`）；`dsh-agent-loop/lib/index.js:684-690`（`selection = this.model.current()` 后传入 `tools.resolve`）；声明消费端 `dsh-tools/lib/index.js:418-424`（systemPrompt 的 tools provider 以 `(scope, toolSet)` 调 `definitions`）与 `:579-581`（带 toolSet 时只返回 `toolSet.view(scope)` 的值）。附注：`toolUpdate` 路由下 provider 声明由历史折叠重建（`dsh-llm/lib/index.js:855-908`，调用点 `:2449`），但其历史基准是已落盘的 request header，而 header 的 tools 正来自本步 `assembly.tools`（`dsh-agent-loop/lib/index.js:881,1034-1038,1043-1053`，`toolHistory` 取样 `:1101`），故 `when` 过滤在 header 落盘前已生效、不被历史重建绕过 |
| 3. selection 即该步真实路由：`model.current()` = `pending ?? lastUsed`，`when` 无需自提取键 | **CONFIRMED**（公式为简写） | `dsh-agent/lib/types/model-selection.js:81-96`：`current()` 先取 `recordedSelection()` 即 `pending ?? lastUsed` 的副本（`:93-96`），无记录时回落 `options` 的 provider/model（`:85-86`），再无则 `undefined`；`preStep` 在 `selection === undefined` 时先抛错（`dsh-agent-loop/lib/index.js:684-685`），故 resolve 实际收到的 selection 必为真实路由，简写成立。selection 形状 `{provider, model, reasoningEffort?}`（`model-selection.js:11-13`，schema 约束 `:37-41`）与 §3.1 取字段一致 |
| 4. 注册面支持 `when`：`tools.register` 存储 `options.when`；`read_img` 为自有工具、无影子注册委托问题 | **CONFIRMED** | `dsh-tools/lib/index.js:433-444`（签名 `(definition, options = {})`，insert 时存 `when: options.when`）；`read_img` 注册为本插件单例（`dsh-read-img/lib/index.js:302-336`），resolver 的同一性复核（`dsh-tools/lib/index.js:568`）对自有工具不构成委托漂移面 |
| 5. 能力查询仍须 race 超时：宿主只透传 signal 无 race，pi-ai 忽略 signal | **CONFIRMED** | `dsh-llm/lib/index.js:2225-2227`（`resolveModelInfoFor` 直接 `await adapter.resolveModel(..., signal)`，无超时 race）；`dsh-llm-pi-ai/lib/index.js:2053-2058`（`resolveModel(provider, model, _signal)` 明文忽略 signal，`Promise.resolve().then(...)` 快照查表） |
| 6. 不缓存跨步结果：模态声明变更无失效事件直达本插件，按步直查 | **CONFIRMED** | `llm/adapters-updated` 仅四处发射（`dsh-llm/lib/index.js:1958,2008,2047,2056`，定义 `:1925-1933`），覆盖注册变更、不覆盖 pi-ai 进程内模态声明变更（承 v3 §2.9 与复审2 N1 的已核证据，本轮复核发射点一致）；现行守卫已是不缓存+pending 去重（`dsh-read-img/lib/hide-tools.js:67-73,162-167`），§3.2 复用同一工厂与该策略一致 |

### §3 机制、§4 处置与 §5 测试计划核对（本节附带）

- **§3.1 `when` 逻辑可行**：selection 缺字段返回 `true` 在真实链路上为防御分支（`preStep` 已保证 selection 非空，见上 §2.3）；capable→`false`、其余→`true`、整体 catch→`true` 与 §2.1 的 rejection 代价论证一致。`context.signal` 与超时 signal 组合后传查询，与现行守卫（`hide-tools.js:138-146`）同构。
- **§3.2 共享实例可行、但 getter 规格有缺陷**，记 N1。
- **§3.4 三态配合表成立**：text-only/unknown 时 `when=true`，守卫 deny 文案指向的 `read_img` 在场（`hide-tools.js:191-218` 两态文案均含改道指引）；capable 时 `when=false` 且守卫在执行时重查放行（`:199-200`）。步内恰逢模态翻转的极窄窗口（`when` 与守卫两次查询结论不同）由 §4「下个步直查生效」行覆盖，属 v3 C1 不缓存策略的固有取舍，不另立项。
- **§4 逐行成立**（「步不挂」措辞除外，记 N3）：步 signal 已 abort 时 resolver 在 `when` 返回后仍以 `throwIfAborted()` 终止（`dsh-tools/lib/index.js:556`），与表中引行一致；子 agent 行由 per-agent `preStep`（`dsh-agent-loop/lib/index.js:684-690`，`agent: this`）支撑；`enabled=false` 行与现行装配一致（`lib/index.js:350-357` 两处 inject 均先判 enabled，工具不注册则 `when` 不存在）。
- **§5 测试计划基本可捕获声称的失效模式**：三态+不 reject、忽略 signal 的永不 settle fake、共用实例计数、描述断言句缺席均对准 §3/§4 的关键面；缺口为 getter 的真实 ctx 形状（N1）与计数勘误（N2）。

## 3. 新发现

无 blocker。以下五条：N1 major（构成强制条件 C1），N2–N5 minor。

### N1 [major] §3.2 getter 字面顺序在真实 cordis ctx 上先抛错、永远到不了 `ctx.get("llm")`

- **证据**：设计 §3.2（`:37`）写 getter「依次试所捕获 ctx 的 `llm` 直达与 `ctx.get("llm")`」，与现行守卫表达式同序（`hide-tools.js:137` `ctx.llm ?? ctx.get?.("llm")`）。但该表达式在守卫侧成立的前提是 ctx 来自 `inject(["llm"])` 回调（`lib/index.js:354-357`）。在 cordis 中，直达本非 inject 服务的属性访问经 proxy 陷阱走纤维链查找，找不到即抛错（`cordis/lib/index.js:1254-1280`，inactive 抛错 `:1270-1272`、链尾抛错 `:1274`）；而 `ctx.get` 是 `reflect.get` 的 mixin（`:1320-1326`），其语义恰为「without the inject requirement……未提供时返回 `undefined`」（`:1340-1355`）。`when` 侧捕获的 ctx 按 §3.2 是 `apply()` 创建实例时捕获的 ctx（或 tools inject 的 ctx，`lib/index.js:350-353`），两者均未 inject `llm`：字面按 `??` 组合实现时，第一步直达访问即抛错，`??` 右侧永不求值，异常落入查询的 catch（`hide-tools.js:149-151`）→ `unknown` → `when` 恒 `true`。
- **影响**：capable 路由上 `read_img` 仍会声明出现，§1 目标静默不达成，且不崩溃、无日志。§5 的 fake ctx 直挂 `llm` 属性（现行 `test/hide-tools.test.mjs:35-42` 形状）测不出此失效——与 v1 评审 F8 同型（mock 与真实形状漂移导致绿假覆盖）；最终只能靠 §6 真机①事后发现。
- **必需修改**：按 C1 改写 §3.2：指明捕获 ctx 来源，并规定两次尝试各自独立受保护（每次尝试单独 safe 包裹）或 `ctx.get("llm")` 优先；§5 增真实形状用例——捕获 ctx 的 `llm` 直达抛错（或 `undefined`）但 `get("llm")` 返回 capable fake 时 `when` 须返回 `false`，且 llm 全缺失时返回 `true`。

### N2 [minor] §3.2/§5 回归护栏计数错误：hide-tools 现存 22 例，非 20 例

- **证据**：`test/hide-tools.test.mjs` 现存 22 个 `test(` 定义、`test/plugin.test.mjs` 17 个（本轮以 `Select-String '^test\('` 计数，合计非 live 套件 84 例与 code-review 增量复核口径一致）。设计 §3.2（`:38`）与 §5（`:74`）两处均称「hide-tools 20 例」——20 是 D2 两例（未定义模态下次重查、迟到 settle 不改结论，`code-review-2026-12-13.md:160-164`）补入前的旧数。
- **影响**：「20 例原样全绿」字面达成时可漏掉恰好与本次抽取（pending 删除/race）同路的两例 D2 哨兵用例，护栏名义保留、实际降级。
- **必需修改**：按 C2 更正计数或改述为「现存全数，以实测为准」并点名 D2 两例必须存活。

### N3 [minor] §4「查询挂死→race 超时→显示；步不挂」表述不准，且每步查询的成本前提未写明

- **证据**：resolver 对每个注册顺序 `await when`（`dsh-tools/lib/index.js:547-557`），`preStep` 每步调用一次 resolve（`dsh-agent-loop/lib/index.js:686`）——与守卫仅在 `read_image` 调用时查询不同，`when` 使能力查询成为**每步一次**。adapter 忽略 signal 且挂死时，race 只能把等待封顶为超时时长（默认 10s，§3.1），该步准备被延迟满一个超时后才 fail-open 显示，连续挂死时每步重复此延迟。当前部署走 pi-ai 快照查表（微任务落定，`dsh-llm-pi-ai/lib/index.js:2053-2058`），成本近零，但设计未把这层前提写出。
- **必需修改**：按 C3 把「步不挂」改述为「至多延迟一个超时时长」，并注明每步查询成本以 pi-ai 快照型 adapter 为前提（IO 型挂死 adapter 下为每步超时上限的延迟，已由 race 封顶）。

### N4 [minor] §6①「工具清单中无 read_img」未指明以哪份清单为准

- **证据**：无 toolSet 的查询面仍返回已注册的 conditional 工具（`dsh-tools/lib/index.js:519-521` `get`、`:579-581` `definitions` 的无 toolSet 分支），注册表/目录口径下 `read_img` 始终在场；模型可见口径则是本步 `assembly.tools`→request header（`dsh-agent-loop/lib/index.js:881,1034-1038`）与 `definitions(scope, toolSet)`。
- **影响**：真机验收若误用目录口径会假阴性（明明声明已排除却判未达成），反之亦然。
- **必需修改**：按 C3 在 §6①写明以该步 request header 的 `tools`（模型可见声明）为准。

### N5 [minor] 同一错误前提在 `lib/index.js:5` 头注释残留副本

- **证据**：`lib/index.js:5`「The deployed chat models are text-only」与 §3.3 要删除的工具描述断言（`:308`）是同一错误前提的两份副本；§3.3 与 §6 文档同步清单均未提此行（该注释非模型可见，故不影响运行，仅文档一致性）。
- **必需修改**：按 C3 随实现改为条件中性表述，并扫一遍插件内同类断言副本（本轮 grep `cannot view/chat model` 在 `lib/` 仅余此行 `:5` 与待改的 `:308`）。

## 4. Scope & evidence

实际读过的文件（未运行被审代码与测试；计数类结论来自 grep/Select-String 静态计数）。下文宿主路径均相对 `D:\Program\nvm\v24.18.1\node_modules\@deepseek-ai\dsh\node_modules\@deepseek-ai\`：

- 被审稿：`dsh-plugins/docs/read-img/DESIGN-2026-12-13-readimg-visibility.md`（全文；SHA256 已核对一致）。
- 背景：`docs/read-img/DESIGN-2026-12-13-capability-hide.md`（全文）、`docs/read-img/INCIDENT-2026-12-12-hide-tools.md`（全文）、`docs/read-img/REVIEWS/design-review-2026-12-13.md`（全文）、`design-review2-2026-12-13.md`（全文）、`code-review-2026-12-13.md`（全文，含 §5 增量复核）。
- 现行代码：`dsh-plugins/dsh-read-img/lib/index.js`（全文）、`lib/hide-tools.js`（全文）、`test/plugin.test.mjs:1-120`、`test/hide-tools.test.mjs:1-100` 及两文件 `test(` 计数与 `package.json` 版本字段（`Select-String`/解析读取）；`README.md` 以关键词 grep 核对断言副本（无命中行另见 N5）。
- 宿主源码：`dsh-tools/lib/types/contracts.d.ts:90-139`、`dsh-tools/lib/index.js:400-434,430-599,600-664`、`dsh-tools/lib/pipeline.js:250-289`、`dsh-agent-loop/lib/index.js:670-819,840-899,965-1009,1025-1106`、`dsh-agent/lib/types/model-selection.js:1-104`、`dsh-agent/lib/types/dispatch.js:85-95`、`dsh-system-prompt/lib/index.js:335-429`、`dsh-llm/lib/index.js:790-924,2215-2259` 及 `adapters-updated`/`projectToolUpdates` 调用点 grep（`:1958,2008,2047,2056,2449`）、`dsh-llm-pi-ai/lib/index.js:2045-2079` 及 `conversationUpdates` grep（`:794-800`）、`cordis/lib/index.js:1250-1356,1455-1489,1595-1705,1724-1843`。

全程只读被审文件；本文件为唯一写入。
