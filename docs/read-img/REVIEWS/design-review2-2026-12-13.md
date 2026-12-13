# 设计复审 — capability-hide v2（2026-12-13）

- **被审对象**：`DESIGN-2026-12-13-capability-hide.md` v2。审前核对 SHA256 = `FC385902DF8E9A60BEAE0EF25E3B401E221E5F7949BE97DA9854D03C19FC5F57`，与冻结值一致，以下结论以该文件为准。
- **宿主证据面**：`D:\Program\nvm\v24.18.1\node_modules\@deepseek-ai\dsh\node_modules\@deepseek-ai\`（下以相对包名记，如 `dsh-llm/lib/index.js`）。

## 1. Verdict：有条件通过

v2 的主机制——删除 `llm/stream` 声明层 listener、仅保留 `tools/pre-execute` async 守卫、与宿主 `read_image` 门同键判定——经消费端代码核实成立，§2 共 10 条宿主断言除 §2.9 的覆盖面推论外全部属实（逐条见 §2 表注）。v1 的两个 blocker 中 F1 已真正闭环，F2 的失败缓存部分已闭环，但 §3.1/§4 仍有一处与宿主不符的失效面断言（N1）与一处超时强制缺口（N2）。二者均为局部修正，不动主机制，故不打回；但下列条件不并入设计、不按条件实现，则不得进入编码：

- **C1（强制，见 N1/F2/F12）**：§3.1 的「确定性结果入 `known` 永久缓存、仅靠 `llm/adapters-updated` 失效」策略不得按现字面实现。改为确定性结果不跨调用缓存（守卫本就 async 直查，`pending` 仅作并发去重），或确定性条目带短 TTL 并写明陈旧窗口上限；§4「运营者改 profile 模态声明」一行须改写删除「触发失效路径」的表述（与宿主代码不符，证据见 N1）。§5 须增一例：无 `adapters-updated` 事件、仅模态声明变化后同键再调用，按新模态判定。
- **C2（强制，见 N2/F9）**：10s 超时须以 race/放弃 `pending` 强制执行（超时删 `pending` 条目、迟到 settle 不写缓存也不唤醒后续等待），不得只依赖向 `resolveModelInfo` 传 signal；设计须给出超时时长的测试注入点（现 §3.1 为硬编码 10_000、§5 又写「短超时注入」，二者矛盾须消除）。§5 挂起 fake 须为忽略 signal 型。
- **C3（随实现落实，见 N3）**：§3.5 删除 `filterTools` 导出须同步处置其既有测试调用方并更正 §5 的用例计数表述。

条件 C1/C2 并入设计稿（或以正式勘误记入）后，本稿可进入实现；实现后的独立代码评审须逐条对照修正后的 §3.1/§4，而非现字面。

## 2. F1–F12 逐条回应核查表

等级：CONFIRMED = 回应属实且闭环；PARTIAL = 部分属实、残余见所引新发现；REFUTED = 回应与宿主事实不符。

| 条目 | 等级 | 核对结论与宿主证据 |
|---|---|---|
| F1 [blocker] 声明过滤在冻结 options 上不可行 | **CONFIRMED** | v2 选 (a) 放弃声明层，证据链三重堵死均属实：`buildRequest` 先 `deepFreeze(header)`（`dsh-agent-loop/lib/index.js:1090`）再 `Object.freeze({...header.config, messages, tools: header.tools, ...})`（`:1098-1102`）；waterfall 的 `next()` 不接受替换参数、dispatch 复用原 args（`cordis/lib/index.js:910-914`）；`system-prompt/assemble` 返回值在 `:401-412` 被强制覆写 `tools` 为 provider 收集结果（`dsh-system-prompt/lib/index.js:401-412`，注释 `:353-354`「tool declarations stay provider-owned」），官方口径见 `dsh-agent-preset/skills/dsh-doc/references/practices.md:17`；`toolUpdate` 历史重建整体替换 tools（`dsh-llm/lib/index.js:907`，调用点 `:2449`）。§3.4(b) 影子注册的否决论据亦核实属实：`when` 在 resolver 被 await、抛错升级 `ToolActivationError`（`dsh-tools/lib/index.js:551-554`）、契约面 `dsh-tools/lib/types/contracts.d.ts:101-119`、同一性引用比对（`dsh-tools/lib/index.js:568`）、`preStep` 以 `model.current()` 捕获 selection（`dsh-agent-loop/lib/index.js:684-690`）、`agent/created`（`dsh-agent/lib/types/runtime-types.d.ts:255-259`）。 |
| F2 [blocker] 「进程内不变」被证伪、失败永久缓存 | **PARTIAL** | 已闭环部分属实：§3.1 明定 `known` 只写「成功返回且 `inputModalities` 为数组」的确定性结果，失败/未定义/超时只进 `pending`，满足 v1 要求 (1)；事件订阅机制本身存在（发射定义 `dsh-llm/lib/index.js:1925-1933`，类型面 `dsh-llm/lib/types/types.d.ts:15-22`，宿主内同用法 `dsh-acp/lib/index.js:1090`）。未闭环部分：§4「运营者改 profile 模态声明…触发失效路径」与宿主不符——事件仅在注册 commit/替换/处置发射（`dsh-llm/lib/index.js:1958`、`2008`、`2047`、`2056`），而 pi-ai 的注册事实仅 `{provider, displayName, retryPolicy}`（`dsh-llm-pi-ai/lib/index.js:3021-3027`），模态变更走 volatile 更新：`profiles()` 按 raw 身份重建（`:3074-3081`）→ `current()` 快照失效重建（`:2000-2009`）→ `resolveModel` 直接返回新模态（`:2053-2058`），期间 `ensureRegistrationFacts` 深等即返回、不发事件（`:3145-3157`，volatile 监听 `:3159-3167`）；且 `loader/volatile-update` 只投递自有 fiber（`cordis-plugin-loader/lib/index.js:550-553` 过滤 `owner.fiber === fiber`），本插件订阅它也桥接不到 pi-ai 的变更。后果：确定性 `false`（如未声明模态的 `[text]` 默认）在进程内改声明后永不刷新，直至重启/重注册——正是 F2 的核心场景。须按 C1 修正。 |
| F3 [major] `agent.modelSelection()` 不存在 | **CONFIRMED** | 运行时 `ReactLoopAgent` 无此成员：公开面仅 `options/session/model` 等（`dsh-agent-loop/lib/types/agent.d.ts:20-27`），`modelSelection` 是构造入参投影 reader（`:13-15`）；`AgentModel.current()` 存在且回落 options（`dsh-agent/lib/types/model-selection.js:81-87`），构造注入点 `dsh-agent-loop/lib/index.js:554`。v2 §3.3 已删死路径、三路均为真实字段，§5 改用三路真实形状构造，与所读字段面一致（建议其中一例直接以 `AgentModel` 实例构造，非强制）。 |
| F4 [major] 守卫可异步直查 | **CONFIRMED** | 消费端 `const gate = await this.ctx.waterfall(carrier, "tools/pre-execute", exec, ...)`（`dsh-tools/lib/pipeline.js:386`），async handler 返回值被 await 解开；对照面 `ctx.tools.guard()` 的 `checkGuards` 同步求值、无 await（`dsh-tools/lib/index.js:657-662`，`:659`），官方 `practices.md:17` 同述。v2 守卫改 async 并删除 `llm/stream` listener，同步锁仅作背景保留，归因无外推。 |
| F5 [major] catch 无条件 next() 二次调用 | **CONFIRMED** | cordis 一次性守卫在案（`cordis/lib/index.js:910-913`）。v2 §3.2 明定 `nextCalled` 旗标包裹、已调用则原样抛出，§4 有对应行、§5 有「下游 listener 在 next 后抛错」计数用例，逐项满足 v1 要求。 |
| F6 [major] §2.1 机制归因错误 | **CONFIRMED** | 改写属实：waterfall 同步分发并直接返回最外层 handler 返回值（`cordis/lib/index.js:903-918`，`:915`、`:917`）；`streamWithRegistration` 只是 `return ctx.waterfall(...)`、无 `yield*`（`dsh-llm/lib/index.js:2507-2509`）；对话消费端对返回值直接 `for await`（`dsh-agent-loop/lib/index.js:890-894`，`for await` 在 `:894`）。且 v2 已将该约束限定为背景、不再注册该 listener。 |
| F7 [major] 首请求窗口/提取失败永久拒绝 | **CONFIRMED** | async 直查（`dsh-tools/lib/pipeline.js:386`）消除首请求窗口；键序第一路 `session.requestHeader()?.config` 与宿主门同键（`dsh-tool-fs/src/read-image.ts:125-127`）；pending 退役论证属实（请求 header 折叠时匹配 pending 退役为 lastUsed，`dsh-agent/lib/types/model-selection.js:55-59`）。未知态在 §3.2 分文案 + `ctx.logger?.warn`、§4 定级 blocker 级残余、§5 有 warn 计数断言，可观测性满足要求。「永不矛盾」一句过强处记为 N4（minor）。 |
| F8 [major] 测试/真机验证捕获不了失效模式 | **CONFIRMED** | v1 所列项在「选 (a)」下均有着落：真实形状三路提取（§5）、失败重试/不缓存、adapters-updated 失效、called-once 下游抛错、子 agent 异路由（`exec.agent` 按引用即执行者本人，`dsh-agent-loop/lib/index.js:977`，注入面 `dsh-tools/lib/pipeline.js:299,312`）；冻结 options fixture 因声明层整体删除而不再需要。§6④ 改为文字路由上断言守卫文案（含 `read_img` 改道）并留手工切换入口，与 (a) 的保护形态一致。注意：§5 超时例与失效例的有效性以 C1/C2 修正后成立为前提（分别见 F2/F9）。 |
| F9 [minor] pending 无超时 | **PARTIAL** | 方向属实（§3.1 传入 `exec.signal` 与 `AbortSignal.timeout(10_000)` 的组合 signal，签名面 `dsh-llm/lib/index.js:2222-2228`），但强制力不成立：宿主 `resolveModelInfoFor` 只把 signal 透传给 adapter 的 `resolveModel`、无 race（`dsh-llm/lib/index.js:2225-2227`）；pi-ai 的 `resolveModel` 直接忽略 signal 参数（`dsh-llm-pi-ai/lib/index.js:2053-2058` 的 `_signal`），靠微任务查表落定。signal-ignoring 的挂死 adapter 下 `pending` 永不 settle、守卫永挂，与 §3.1「不永久挂起」及 §4 卸载行「至多持有至超时」不符；且 §5「短超时注入」在 §3.1 无对应注入点。当前部署走 pi-ai 不受此影响。须按 C2 修正，记 N2。 |
| F10 [minor] pending 语义与短路求值 | **CONFIRMED** | `AgentModel.current()` 为 `pending ?? lastUsed`（`dsh-agent/lib/types/model-selection.js:93-96`，回落 options 在 `:85-86`）；§3.3 第 2 路补论证（折叠退役 `:55-59`、工具窗内 current() 通常即当前请求路由、与第 1 路冲突以第 1 路为准）与代码一致；§3.3 明定逐个尝试短路，满足要求。残余细节见 N4。 |
| F11 [minor] pi-ai 模态来源声明 | **CONFIRMED** | pi-ai 路由模态恒为已定义数组、来源为声明（含 `[text]` 默认）：合并链 `dsh-llm-pi-ai/lib/index.js:714`、默认 `DEFAULT_INPUT = ["text"]`（`:981`）、输出 `inputModalities: [...resolvedModel.input]`（`:2068`）；「未定义」仅对其他 adapter。用户既有配置核实：magpie `sen/deepseek-flash` 声明 `input: [text, image]`（`cordis.patch.yml:162-164`）、ma-res `ocng/muse-ember-1.1-free` 同声明（`cordis.patch.yml:267-269`），经 `resolveModelInfo`（`dsh-llm/lib/index.js:2222-2228`，归一化副本 `:2235,:2247`）可判定 capable，§2.3/§6 对用户既有配置的结论成立——此为配置事实而非端点探测，v2 已明示。事故记录订正注记已同步（`INCIDENT-2026-12-12-hide-tools.md:33`）。 |
| F12 [minor] generation 混代与键维度 | **PARTIAL** | generation 标记 + 事件清键（§3.1）对注册代次有效；但同注册内 endpoint/模态变更不经该事件（`registrationFacts` 不含之，`dsh-llm-pi-ai/lib/index.js:3021-3027`；快照按 profiles 身份自刷 `:2000-2009` 而注册不变），该维度与 F2 同根，须随 C1 一并修正后闭环。另 `pending` 在 generation bump 后不清表：bump 后新调用可 join 旧代次在飞 promise 一次（结果不入 `known`、下一调用自愈），属有界小窗，C1 新策略下应重述。provider 段区分多 provider 同 model id、键不含 reasoningEffort，均属实无误。 |

§2 其余断言核查小结（与上表互补）：§2.2 属实（`provider/model` 必填无模态字段，`dsh-llm/lib/types/types.d.ts:540-541`）；§2.4 属实（含 `next()` 不替换参数，`cordis/lib/index.js:910-914`）；§2.6 属实（宿主门取键序与判定 `dsh-tool-fs/src/read-image.ts:124-139`，调用点在文件求值之前 `:337`，对比 `:339-344`）；§2.8 属实（无 `modelSelection()`、`current()` 在案、`EpochHeader.config` 形状 `dsh-session/lib/types/types.d.ts:223-225` 且宿主门自身即读此面、`options` 含 provider/model 见 `dsh-agent-loop/lib/index.js:685` 报错文案与 `read-image.ts:126-127`）；§2.10 属实且自带条件（有 `toolUpdate` 且有 history 时替换 `dsh-llm/lib/index.js:907`、调用点 `:2449`；无则透传 `:856-872`，v2 表述与此条件一致）。§2.9 行号与发射定义属实，覆盖面推论问题在 §4 而非 §2.9 本身，记入 N1。

## 3. 新发现

无 blocker 级新发现。以下为复审中新定位的问题；N1、N2 构成 §1 的强制条件 C1、C2。

### N1 [major] `llm/adapters-updated` 不覆盖进程内 profile 模态/endpoint 变更，§4 失效面断言不实

- **证据**：事件仅在 adapter 注册 commit（`dsh-llm/lib/index.js:2008`）、注册处置（`:1958`）、可配置目录 commit/处置（`:2047`、`:2056`）发射。pi-ai 的注册事实函数只取 `{provider, displayName, retryPolicy}`（`dsh-llm-pi-ai/lib/index.js:3021-3027`）；配置 volatile 更新时 `ensureRegistrationFacts` 深等即返回（`:3145-3157`，触发点 `:3159-3167`），不 replace、不发事件。而模态经 `profiles()` 按 raw 身份重建（`:3074-3081`）→ `current()` 快照重建（`:2000-2009`）直达 `resolveModel`（`:2053-2058`）。`loader/volatile-update` 的投递被 `owner.fiber === fiber` 过滤（`cordis-plugin-loader/lib/index.js:550-553`），其他 fiber 的插件订阅收不到 pi-ai 的变更。
- **影响**：§3.1 若按字面实现，确定性 `false`（未声明模态模型在 pi-ai 上恒为 `[text]`，`dsh-llm-pi-ai/lib/index.js:714,:981`）在运营者进程内补上 `input: [text, image]` 后永不刷新——守卫继续误拒已能识图的路由，直至重启或恰逢 adapter 重注册。§4 对该行「触发失效路径」的声明使读者误以为此窗已闭。
- **必需修改**：按 C1 变更缓存策略（不跨调用缓存确定性结果，或短 TTL 并写明上限），改写 §4 该行与 §2.9 的推论句，§5 增「无事件改声明」用例。不得以订阅 `loader/volatile-update` 代替（跨 fiber 不投递）。

### N2 [major] 查询超时不具强制力，signal-ignoring adapter 可使守卫永挂

- **证据**：`dsh-llm/lib/index.js:2225-2227` 仅把 signal 透传给 `adapter.resolveModel(...)` 并 await，无超时 race；`dsh-llm-pi-ai/lib/index.js:2053-2058` 的实现忽略 signal（当前部署安全，但证明 host 层不提供强制超时）。v2 §3.1 的「超时即 unknown，pending 随 settle 删除，不永久挂起」只在 adapter 遵从 signal 时成立；§5 的挂起 fake 若忽略 signal 将使守卫测试本身挂起，正暴露该缺口。
- **影响**：非 pi-ai 的 IO 型 adapter 在 `resolveModel` 挂死又忽略 abort 时，`tools/pre-execute` 守卫永不返回，工具调用与该步永久悬挂——比误拒更重；§4 卸载行「至多持有至超时落定」同理失真。
- **必需修改**：按 C2 以 race 强制超时（超时删 `pending`、迟到 settle 经 generation 标记不写缓存、不唤醒后续等待方），给出可注入的超时参数供 §5 使用，§5 fake 改为忽略 signal 型。

### N3 [minor] §3.5「filterTools 无调用方」与实际不符；§5 计数未对齐

- **证据**：`test/hide-tools.test.mjs:3` 导入 `filterTools`，其用例在 `:39-54`；现行 `llm/stream` 相关用例在 `:58-164`（含同步锁用例 `:207`，grep 定位）。插件测试目录以 `test(` grep 现存定义 78 处，与 §5「既有 60 例」不符。
- **影响**：按 §3.5 字面删导出将使现行套件 import 失败；§5 未列旧用例的删除/改写清单，实现阶段易漏改或误判失败归因。
- **必需修改**：§5 补列 hide-tools 旧用例（声明过滤三例组、同步锁例、能力例）的删除/改写处置与 `filterTools` 用例去向，并更正计数表述。

### N4 [minor] §3.3「与宿主门永不矛盾」仅在 header 命中时成立

- **证据**：宿主门在 header 未命中时第二优先直落 `agent.options`（`dsh-tool-fs/src/read-image.ts:126-127`）；v2 §3.3 在其间插入 `model.current()`（pending 优先，`dsh-agent/lib/types/model-selection.js:93-96`），header 未命中且 pending 在途时插件键与宿主键可不同。执行时 `requestHeader()` 仅在首个 header 事件前返回 undefined（`dsh-session/lib/index.js:1693-1699`），工具执行必在请求之后，窗口极窄。
- **必需修改**：将「永不矛盾」限定为「header 命中时同键」，并在 §5 增一例 header 未命中时三路的实际取键归因；或将顺序改为与宿主一致的 header→options→current() 并更新论证。

## 4. Scope & evidence

实际读过的文件（宿主路径均在 `D:\Program\nvm\v24.18.1\node_modules\@deepseek-ai\dsh\node_modules\@deepseek-ai\` 下相对记）：

- 被审与背景文档：`dsh-plugins/docs/read-img/DESIGN-2026-12-13-capability-hide.md`（全文，SHA256 已核对）；同目录 `INCIDENT-2026-12-12-hide-tools.md`（全文）；`REVIEWS/design-review-2026-12-13.md`（v1 评审全文）；`dsh-plugins/dsh-read-img/lib/hide-tools.js`（全文，背景对照）；`dsh-plugins/dsh-read-img/lib/index.js:335-357`（`installToolHider` 注入点）；`dsh-plugins/dsh-read-img/test/hide-tools.test.mjs`（含 `:55-164` 及 grep 定位的用例行）与插件测试目录 `test(` grep 计数。
- 用户路由配置：`C:\Users\guwh\.dsh\profiles\web\cordis.patch.yml`（全文；重点 `:71-74` magpie、`:158-164` sen/deepseek-flash、`:237,263-269` ma-res、`:335-336` 默认路由）。
- 宿主源码：`cordis/lib/index.js:890-934`；`cordis-plugin-loader/lib/index.js:540-561` 及全宿主 `loader/volatile-update` grep；`dsh-llm/lib/index.js`（`:855-912` projectToolUpdates、`:1918-2064` 注册表与 emit 四发射点、`:2218-2287` resolveModelInfo/normalize、`:2440-2457` adapterStream 投影、`:2498-2517` stream）；`dsh-llm/lib/types/types.d.ts:15-34,:536-581`；`dsh-llm-pi-ai/lib/index.js`（`:705-724` 模态合并、`:975-988` DEFAULT_INPUT、`:1970-2014` 快照注释与 current()、`:2049-2079` resolveModel/modelInfo、`:3015-3044` registrationFacts、`:3070-3169` profiles/volatile 注册维护）；`dsh-agent-loop/lib/index.js`（`:544-565` 构造、`:678-697` preStep、`:884-901` stream 消费、`:970-987` 工具执行、`:1084-1108` buildRequest 冻结）与 `lib/types/agent.d.ts:10-31`；`dsh-agent/lib/types/model-selection.js:44-98`；`dsh-agent/lib/types/runtime-types.d.ts:250-263`；`dsh-session/lib/types/types.d.ts:218-235` 与 `lib/index.js:1688-1703`；`dsh-tools/lib/pipeline.js:290-319,:372-416`；`dsh-tools/lib/index.js:543-577,:640-665` 与 `lib/types/contracts.d.ts:98-122`；`dsh-system-prompt/lib/index.js:348-359,:396-416`；`dsh-tool-fs/src/read-image.ts:115-149,:328-349`；`dsh-agent-preset/skills/dsh-doc/references/practices.md:10-23`；`dsh-acp/lib/index.js:1085-1096`。
- 未修改任何被审文件；本文件为唯一写入。
