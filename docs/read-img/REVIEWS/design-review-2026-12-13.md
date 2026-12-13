# 设计评审 — capability-hide（2026-12-13）

- **Verdict：打回（重做 §2/§3）**。核心方向（守卫按能力判定 + 异步查询）可挽救，且对用户两条实际路由（magpie `sen/deepseek-flash`、ma-res `ocng/muse-ember-1.1-free`）守卫路径经核查**确实能修好事故**；但设计 §2 有两条证据性断言与宿主运行时不符（§2.1 机制归因、§2.5 第 1 条路径不存在），§3.2 声明过滤机制在主路径（prepared + frozen request）上**不可行**，§3.1「进程内不变」缓存假设被宿主动态配置机制直接证伪。以下四个阻断项不修，重新评审不通过。

## Scope & evidence（实际读过的文件）

宿主版本：DSH **0.2.2-rc.5**（`dsh/package.json` 及 `dsh-llm`/`dsh-llm-pi-ai`/`dsh-agent-loop` 的 package.json 均为 `"version": "0.2.2-rc.5"`），根目录 `D:\Program\nvm\v24.18.1\node_modules\@deepseek-ai\dsh\node_modules\@deepseek-ai\`（下以相对包名记）。

- 设计稿：`dsh-plugins/docs/read-img/DESIGN-2026-12-13-capability-hide.md`（全文 99 行）；事故记录：同目录 `INCIDENT-2026-12-12-hide-tools.md`（全文）。
- 实现草案（仅作可行性对照，裁决对象是设计）：`dsh-plugins/dsh-read-img/lib/hide-tools.js:1-188`。
- `dsh-llm/lib/index.js`：`callConfigEquals:416-420`、`projectToolUpdates:855-909`、adapter 基类 `prepareCall:1855-1860`、注册表 `emitAdaptersUpdated:1925-1933`、`resolveModelInfo:2222-2228`、`normalizeModelInfo:2230-2274`、`prepareCall:2319-2372`、`registration:2373-2377`、`adapterStream:2420-2492`、`stream/streamWithRegistration:2504-2509`；`dsh-llm/lib/types/types.d.ts:538-580`（GenerateOptions）。
- `cordis/lib/index.js:903-918`（waterfall 分发）、`941-958`（监听器随 fiber 注销）。
- `dsh-llm-pi-ai/lib/index.js`：`declaredInput:303-305`、`resolveRouteModels` 模态合并 `:714`、`DEFAULT_INPUT:981`、modelFields schema `:1044-1051`、profile schema `:1068`、快照动态性注释与 `current():1975-2010`、`modelOf:2018-2024`、`listModels:2049`、`resolveModel/modelInfo:2053-2073`、`prepareCall:2075-2080`。用户实际配置：`C:\Users\guwh\.dsh\profiles\web\cordis.patch.yml:71-74`（magpie）、`:158-164`（`sen/deepseek-flash` 的 `input: [text, image]`）、`:237,263-269`（ma-res 的 `ocng/muse-ember-1.1-free` 的 `input: [text, image]`）、`:335-336`（默认路由 ma-res/ocng/muse-ember-1.1-free）。
- `dsh-agent-loop/lib/index.js`：Agent 构造 `:544-562`、`step` 消费流 `:890-894`、工具执行 `:974-984`、`prepareRequest:999-1028`、`buildRequest:1031-1106`；`dsh-agent-loop/lib/types/agent.d.ts:13-27`。
- `dsh-agent/lib/types/model-selection.js:46-60,72-97`（投影与 `AgentModel.current()`）、`dsh-agent/lib/index.js:358-362`（fused 负载）、`dsh-agent/lib/types/runtime-types.d.ts:27-36,46-64,164-170`（Agent 接口面）。
- `dsh-tools/lib/pipeline.js:293-312`（createExecution）、`:375-437`（prepare 与 pre-execute 门）、`dsh-session/lib/index.js:1693-1699`（requestHeader）、`dsh-session/lib/types/types.d.ts:223-234`（EpochHeader）、`dsh-util-values/lib/index.js:809-831`（deepFreeze）。

## §2 主张裁决（逐条）

| 设计 §2 | 裁决 | 证据 |
|---|---|---|
| §2.1 同步要求 | **结论成立，机制归因错误（REFUTED 细节）**，见 F6 | waterfall 同步返回最外层 handler 返回值 `cordis/lib/index.js:903-918`；`streamWithRegistration` 只是 `return ctx.waterfall(...)`，无 `yield*`（`dsh-llm/lib/index.js:2507-2509`）；真正以 `for await` 消费的是 `dsh-agent-loop/lib/index.js:890-894` |
| §2.2 options 无模态、只有 provider/model | **CONFIRMED** | `GenerateOptions` 无模态字段、`provider/model` 必填（`dsh-llm/lib/types/types.d.ts:540-541`）；prepared 路径 options 由 `...header.config` 展开（`dsh-agent-loop/lib/index.js:1099`）；模态在 `adapterStream` 内经 `prepareCall` 解析（`dsh-llm:2429-2430`） |
| §2.3 宿主 text-only 口径 | **CONFIRMED** | `modelInfo.inputModalities !== undefined && !includes("image")` 才投影（`dsh-llm:2448`） |
| §2.4 toolUpdate 历史重建覆盖声明 | **CONFIRMED（附条件）** | 有 `toolUpdate` 且有 history 时以历史声明整体替换 `tools: [...declarations.values()]`（`dsh-llm:907`，调用点 `:2449`）；`toolUpdate` 未定义或 history 缺失时声明原样透传（`:856-867`） |
| §2.5 提取链四路 | **第 1 路 REFUTED；第 2/3/4 路 CONFIRMED（语义有坑，见 F3/F10）** | 运行时 Agent 无 `modelSelection()`（`dsh-agent-loop/lib/types/agent.d.ts:20-27`、`runtime-types.d.ts:164-170`）；`agent.model` 是 `AgentModel` 实例（`dsh-agent-loop:554`），其 `current()` 存在（`model-selection.js:81-87`）；`session.requestHeader().config` 形状成立（`dsh-session/types.d.ts:223-225`，宿主自身在 `model-selection.js:132` 同样读法）；`options` 字段存在（构造 `:547`） |

## Findings

### F1 [blocker] §3.2 声明过滤在主路径上不可行：options 被冻结，就地赋值必抛错

- **Claim**：设计 §3.2 要求「就地过滤 `options.tools` 后 `next()`」，草案实现为 `options.tools = tools`（`hide-tools.js:160`）。
- **Evidence（我读到的）**：agent-loop 的 `buildRequest` 用 `deepFreeze(header)` 冻结整个 header（含 `header.tools` 数组，`dsh-agent-loop/lib/index.js:1090`），再以 `Object.freeze({...header.config, messages, tools: header.tools, ...})` 构造请求（`:1098-1102`）；`deepFreeze` 为递归冻结（`dsh-util-values/lib/index.js:809-831`）。prepared 路径正是经此 `request` 调用 `preparedCall.stream(request)`（`dsh-agent-loop:890`）。ESM 严格模式下对冻结对象赋值抛 TypeError，被草案 `try/catch` 吞掉后 `return next()`（`hide-tools.js:162-164`），过滤**静默不发生**。
- **Why it matters**：声明过滤在对话主路径上全程失效（与 toolUpdate 路由无关），事故记录根因链第 2 条（`INCIDENT:17`）的归因不完整——冻结同样会让过滤失效。纯文本路由上 `read_image` 声明将始终泄漏、靠守卫拒绝烧一轮，与设计 §1「文字模型上的原有保护保持不变」不符。测试计划若用可变 mock options（见 F8）会全绿而真机失效。
- **Required change**：设计必须二选一并写明：(a) 放弃「声明过滤有效」的主张，明确声明层在 prepared 路径不可达、保护只剩守卫（§1/§3.2/§3.3  accordingly 改写，§6 验证加纯文本路由声明检查）；或 (b) 找到冻结之前的合法过滤点（如工具集解析/组装阶段的可变对象）并给出证据。注意 waterfall 的 `next()` 不接受参数替换（`cordis:910-914`），且 prepared 调用只能分发一次（`dsh-llm:2360-2363`），「返回新流/重入 `ctx.llm.stream`」都绕不开设计自己否决的重入问题，须正面论证——不能再默认 `options.tools = ...` 可行。

### F2 [blocker] §3.1「进程内不变」假设被宿主证伪；失败被永久缓存

- **Claim**：设计 §3.1/§4 假设模型元数据进程内不变，解析失败同样缓存 `false` 不失效（`DESIGN:50-51,75,81`），草案 `catch` 后 `capabilityKnown.set(key, false)`（`hide-tools.js:92-93`）、未定义模态同样落 `false`（`:91`）。
- **Evidence**：pi-ai 快照注释明言「a configuration change reaches the next request without a restart」（`dsh-llm-pi-ai:1975-1976`），`current()` 按 profiles 身份失效重建（`:2000-2009`）；宿主有 `llm/adapters-updated` 事件（`dsh-llm:1925-1926`、`types.d.ts:22`）且 `prepareCall` 专门把能力结果绑定到 adapter generation 以防 HMR 混代（`dsh-llm:2320-2322,2335-2337`），官方文档警告 standalone `resolveModelInfo`「does not bind a later dispatch」（`:2278-2279`）。
- **Why it matters**：用户修配置（给模型补 `input: [text, image]`、改 endpoint）后不重启，缓存的 `false` 永不更新，事故在「配置已修好」后依然复现。更糟的是暂时性失败（启动竞态 `NO_ADAPTER`、`registration()` 抛错见 `dsh-llm:2373-2377`；pi-ai 配置重建窗口 `INVALID_CONFIG`，见 `dsh-llm-pi-ai:2020-2021`）被永久缓存为隐藏，进程内无任何恢复路径——这正是「进程内不变（假设）」要掩盖的失败面。
- **Required change**：(1) 失败（抛错/服务缺失/模态未定义）不得写入永久缓存：至少区分「确定性结果（数组已返回）」与「未决」，未决只进 pending 且落定后可重试；(2) 监听 `llm/adapters-updated` 清缓存（或以 generation 计键）；(3) §4 删除「接受陈旧」的处置，改为「何种事件失效、何时重试」的可验证规则。

### F3 [major] §2.5 第 1 路 `agent.modelSelection()` 运行时不存在；§5 测试按不存在的形状写

- **Claim**：§2.5 列「`agent.modelSelection()` → `{pending, lastUsed}`」为首选路径，草案 `hide-tools.js:123-126` 据此实现，§5 测试计划要求「经 modelSelection 与 options 两条提取路径各一」（`DESIGN:87`）。
- **Evidence**：`ReactLoopAgent` 无此成员——公开面只有 `options/session/model` 等字段（`dsh-agent-loop/lib/types/agent.d.ts:20-27`），Agent 接口亦无（`dsh-agent/.../runtime-types.d.ts:164-170`）。`{pending,lastUsed}` 状态宿主在 `LoopProjections.modelSelection`（构造入参，`agent.d.ts:13-15`）与投影定义（`model-selection.js:46-60`）里，**不是 agent 方法**。agent-loop 构造处 `this.model = new AgentModel(projections.modelSelection, ...)`（`:554`）证明投影 reader 已被封装进 `AgentModel`，外部不可直达。`fused()` 的负载拼装为 `{...payload, agent}` 按引用注入（`dsh-agent/lib/index.js:359-362`），`createExecution` 中 `agent` 同样按引用入 exec（`dsh-tools/lib/pipeline.js:299,312`）——不存在「浅拷贝丢方法」问题，`exec.agent` 就是真实的 loop Agent 实例；方法丢不丢的担心不成立，但这条路径本身不存在。
- **Why it matters**：首选路径恒为 `undefined`（靠 `?.` + `safe()` 兜住，无害但纯死代码）；§5 测试若按此形状造 mock 会绿、真机该路永不执行，给出虚假覆盖。设计 §2.5 还出现「三条可达路径」与四条列举不一致的粗疏。
- **Required change**：§2.5 删除该路（或更正为投影 reader 不可达的说明）；提取链以 `model.current()`（第 2 路，运行时确认可用）为主，§5 测试改用真实 `ReactLoopAgent` 形状（或直接以 `AgentModel` 实例构造 exec.agent）。

### F4 [major] §3.2「两 handler 都须同步」过度概括：守卫（tools/pre-execute）可异步，首请求窗口是自找的

- **Claim**：§3.2 要求两处 handler 都同步，守卫按同步缓存判定，未决即误拒首个调用（`DESIGN:62,78`）。
- **Evidence**：`tools/pre-execute` 的 waterfall 结果在消费端被 `await`（`const gate = await this.ctx.waterfall(...)`，`dsh-tools/lib/pipeline.js:386`），终局返回 `Promise.resolve({kind:"allow"})`（同行）。async handler 返回 Promise 在此**会被 await 解开**，与 llm/stream 无人 await 的情形（F6）本质不同。
- **Why it matters**：守卫完全可以 `await ctx.llm.resolveModelInfo(...)` 当场判定，首个调用误拒窗口、对该路再维持一套同步缓存/pending 逻辑，全部是非必要复杂度。设计把 llm/stream 的约束（F6，仅限该事件）不加论证地推广到守卫，导致 F7 的误拒窗口被写进 §4 当作可接受残余。
- **Required change**：守卫改为 async handler 并直接 await 能力查询（失败时按 F2 规则处置）；同步缓存只为 llm/stream 一处保留。§5 回归锁拆开：llm/stream 钉同步、pre-execute 不钉。

### F5 [major] §3.2「任何路径抛错 → next()」会触发 cordis 二次 next

- **Claim**：§3.2 规定「任何路径抛错 → `next()` 放行（fail-open 于形状异常）」（`DESIGN:62-63`），草案两处 handler 的 `catch` 均无条件 `return next()`（`hide-tools.js:162-164,184-186`）。
- **Evidence**：cordis waterfall 的 `next` 有一次性守卫，二次调用抛 `Error("next() called multiple times")`（`cordis/lib/index.js:910-913`）。若错误发生在 `next()` 已被调用之后（如下游 listener 同步抛错经 `next()` 冒出），catch 再调 `next()` 必抛且逃出 waterfall（llm/stream 路径上即在 `preparedCall.stream` 同步站点炸，`dsh-agent-loop:890`）。
- **Why it matters**：设计让「fail-open」在特定下游故障下变成整条链崩溃，与 fail-open 意图相反。草案继承了该缺陷。
- **Required change**：设计写明 called-once 守卫：记录 `nextCalled`，catch 中仅未调用时才 `next()`，已调用则原样抛出（或返回已得结果）； §5 加「下游 listener 抛错」用例。

### F6 [major] §2.1 证据归因错误：没有 yield* 消费点，崩溃机制须改写

- **Claim**：§2.1 称「`streamWithRegistration` 把 waterfall 结果直接交给 `adapterStream` 的迭代」「宿主以 `yield*` 展开」，并引 2026-12-12 第一版实测（`DESIGN:16-20`）。
- **Evidence**：`streamWithRegistration` 仅 `return this.ctx.waterfall(this, "llm/stream", options, () => this.adapterStream(...))`（`dsh-llm:2507-2509`）；waterfall 同步分发并直接返回最外层 handler 返回值（`cordis:903-918`）；`stream()` 是同步函数（`dsh-llm:2504-2506`）；对话消费端在 agent-loop「`for await (const chunk of stream)`」（`dsh-agent-loop:894`）——Promise 不具 async-iterator，`for await` 当场抛 TypeError。设计称的 `yield*` 站点在 `dsh-llm/lib/index.js` 中不存在（全文无此消费）。
- **Why it matters**：结论（该 handler 必须同步）成立，但证据链写错：未来读者按设计描述去宿主源码找 `yield*` 会扑空，且「Promise 解析为 iterable 是否可行」的判定依据（无人 await 水位线返回值）被掩盖。§2 自称「均为当前安装 rc.5 源码」证据，此条不达标。
- **Required change**：§2.1 改写为准确机制：waterfall 同步返回 → `stream()` 同步返回 → agent-loop 对返回值直接 `for await`（`:890-894`）；并限定范围：「llm/stream handler 必须同步」仅对该事件及其同步消费端成立，不得外推（见 F4）。

### F7 [major] 「首请求窗口」论证偷换条件：提取键与请求键不一致时窗口是永久拒绝

- **Claim**：§3.2/§4 称首请求代价仅「多隐藏一轮声明/守卫同理可能误拒首个调用——窗口为一次元数据查询时长」（`DESIGN:57-58,78`）。
- **Evidence**：该论证成立的前提是守卫提取出的 `provider/model` 与 llm/stream 的 `options.provider/model` 同键（草案 `hide-tools.js:83` 键构造，`:150` 与 `:176-177` 两处调用点）。提取链确认可用后（F3），第 2 路 `model.current()` 返回 pending 优先的「下一步选择」（`model-selection.js:81-87,93-96`，接口注释明言 not-yet-prepared step 语义，`runtime-types.d.ts:49-54`），与当前步真实路由可以不同；四路全落空时草案直接按未知拒绝（`hide-tools.js:82,177`）且**不启动查询、不缓存**，每次调用都拒——§4 表把此写成「回到旧行为（按名拒绝）」的平静处置（`DESIGN:79`），实际是事故原样复现且无任何日志/信号面。
- **Why it matters**：设计 §4 把覆盖面最大的风险（提取失败=永久误拒）写成与「首请求一轮」同级的小窗口。这是事故记录「兜底只论证异常拦截、不推导正常伤害」的重演（对照 `INCIDENT:25-26` 的自我批评）。
- **Required change**：(1) 守卫改 async 后（F4）以实时查询为主判定，键来源问题降级为查询键选择问题并论证（工具结果由下一步请求消费，pending 路由论证须写明，见 F10）；(2) 提取全落空时在设计中定级为 blocker 级残余：给出发生条件、可观测信号（建议守卫拒绝文案区分「明确文本路由」与「能力未知」两态，未知态拒绝须可计数/可日志），不得再以「四路冗余」一笔带过。

### F8 [major] §5/§6 测试与真机验证无法捕获 F1/F3 的失效模式

- **Claim**：§5 回归锁 + 能力落定前后判定 + 两条提取路径；§6 真机三连（对话正常、`read_img` 可用、能力路由下 `read_image` 出现且可调用）（`DESIGN:83-98`）。
- **Evidence**：§5 的判定用例若用普通可变对象 mock options，将测不出 F1 的冻结失效；若按 §5 字面「经 modelSelection 路径」造 mock，将测不出 F3 的死路径。§6 三连中第 ③ 项在当前实现下**天然通过**（过滤从未生效 → `read_image` 必然出现），不能证明能力判定工作；且无「纯文本路由上声明确实被过滤」一项——而这正是 F1 会让其失败的检查。
- **Why it matters**：验证计划与缺陷同盲：改错方向测不出来，发版结论不可信。
- **Required change**：§5 增：(a) 以 `Object.freeze` + 冻结 tools 数组构造 options（复刻 `buildRequest:1098-1102`）的声明过滤用例；(b) 以真实 Agent 形状（`model: AgentModel` 实例）构造 exec.agent；(c) 失败后重试成功、adapters-updated 后缓存失效、对手方 listener 抛错不双调 `next()` 三例。§6 增纯文本路由真机检查：工具清单中 `read_image` 缺席且守卫拒绝文案为能力拒绝而非隐藏拒绝。

### F9 [minor] 悬挂的 pending 无超时：非 pi-ai adapter 可让该键永久「未知」

- **Evidence**：草案以无 signal 调用 `resolveModelInfo`（`hide-tools.js:90`），`finally` 才删 pending（`:94-95`）；pi-ai 的 `resolveModel` 是内存快照查表（`Promise.resolve().then(...)`，`dsh-llm-pi-ai:2053-2057`），不会挂。但抽象 adapter 的 `resolveModel` 可做 IO（`dsh-llm` 基类与各 adapter 签名均带 signal，`dsh-llm:2226`），一旦挂死，该键 pending 永不清、known 永不写、每请求恒按未知拒绝，且无重试——与 F2 的永久缓存叠加。
- **Required change**：设计对查询加超时/AbortSignal 与过期重试（例如 pending 超时即清除并允许下请求重查），或明确声明「仅支持同步解析型 adapter」并在 §2 列证据。§4「插件卸载时 pending 随 fiber 回收、无悬挂副作用」（`DESIGN:80`）亦须修正：promise 闭包持有 `ctx` 直至落定，卸载后仍会写已孤儿化的 Map（无害）并在挂死时长期持有引用——表述「无悬挂副作用」过强。

### F10 [minor] 提取语义未论证：pending 与 lastUsed 之争；草案急切求值四路

- **Evidence**：`AgentModel.current()` 返回 `pending ?? lastUsed`（`model-selection.js:83-86,93-96`），且文档定位为「next step 的选择」（`runtime-types.d.ts:49-54`）；投影 fold 在 `request/header` 到达时把匹配的 pending 退役为 lastUsed（`model-selection.js:55-59`）。工具结果由**下一步**请求消费，故守卫用 pending 优先其实可辩护（结果图片按下一步路由投影）——但设计对此只字未提，§2.5 把 `pending` 列在 `lastUsed` 之前无任何理由。草案另有两个小毛病（旗标级，非裁决主因）：候选数组急切求值四路（`hide-tools.js:122-130`），`requestHeader()` 每次调用折叠日志（`dsh-session:1693-1698`），无谓开销与副作用面；设计 §3.2「任一路径拿到即停」（`DESIGN:60`）与实现不符。
- **Required change**：设计补一段 pending-vs-lastUsed 的取舍论证（守卫判「消费结果的路由」），并要求短路求值。

### F11 [minor] §2.3 对齐表述与 pi-ai 现实不符：未声明模态在 pi-ai 上根本不是 undefined，而是 [text]

- **Evidence**：pi-ai 模态合并链 `declaredInput(entry.input) ?? base?.input ?? [...request.defaultInput]`（`dsh-llm-pi-ai:714`），`defaultInput` 缺省 `["text"]`（`:981,1068,1150`）——magpie/ma-res 这类无安装目录的自定义路由中，未声明 `input` 的模型拿到的是**明确的 `["text"]`** 而非未定义（对照配置 `cordis.patch.yml:82-127` 多数模型未声明）。`modelInfo` 恒输出 `inputModalities: [...resolvedModel.input]`（`:2068`）。
- **Why it matters**：设计 §4 把「未定义 → false」列为有意偏离宿主口径（`DESIGN:76`），但对用户实际路由而言偏离点不存在、真正的判定量是「用户在 profile 里声明了什么」。结论（两条事故路由可修，见下）靠的是用户已声明 `input: [text, image]`（`cordis.patch.yml:162-164,267-269`）这一配置事实，而非端点能力探测；任何未声明的模型在 pi-ai 上都会被当作确定性纯文本。设计对这层依赖沉默，读者会误以为判定来自模型真实能力。
- **Required change**：§2.3/§4 注明：pi-ai 路由上模态恒为已定义数组、且来源为配置声明（含 `[text]` 默认），「未定义」分支仅对其他 adapter 成立；事故记录 §四「与宿主口径一致」（`INCIDENT:33`）的表述须同步更正——插件侧 undefined→隐藏与宿主 undefined→不投影是相反取向，设计 §4 已承认（`DESIGN:76`），事故记录不应再称一致。

### F12 [minor] §3.1/§3.2 未处理 generation 混代与键的其它维度（已核查项）

- **Evidence**：独立 `resolveModelInfo` 用调用时刻的当前 registration（`dsh-llm:2222-2227`），与随后 `prepareCall` 绑定的 generation 可不同代次（宿主 `prepareCall` 的防混代设计见 `dsh-llm:2320-2322`）。设计缓存按 `provider+"\0"+model` 计键（`DESIGN:43`）：同 provider 同 model id 不同代次时键碰撞（旧代次能力 + 新代次 endpoint）。多 provider 同 model id 由 provider 段区分、无碰撞；`reasoningEffort` 与模态无关、不入键正确；缓存规模受已配置路由数限制、无界增长在本部署形态下可忽略。以上三项经核查**无问题**，仅代次维度是设计缺口，归入 F2 的失效机制一并修复即可（监听 `llm/adapters-updated` 清键）。

## 对用户两条事故路由的直接回答（Mandatory Check C）

**结论：设计（守卫路径）能修好这两条路由的事故，但修好的机制与设计自述有两处不符，读者须按下面这条链理解。**

链条：用户 profile 中 `magpie` 下 `sen/deepseek-flash` 声明 `input: [text, image]`（`cordis.patch.yml:158-164`），`ma-res` 下 `ocng/muse-ember-1.1-free` 声明 `input: [text, image]`（`:263-269`，注意 provider 注册名是 **ma-res** 不是 ocng，模型 id 带 `ocng/` 前缀，默认路由见 `:335-336`）。pi-ai `resolveEntry` 经 `declaredInput` 把声明放入模型 `input`（`dsh-llm-pi-ai:714`），`resolveModel` 回 `inputModalities: [...resolvedModel.input]`（`:2068`），`LlmRuntime.resolveModelInfo` 归一化透传（`dsh-llm:2222-2227,2235-2247`）。故 `ctx.llm.resolveModelInfo("magpie","sen/deepseek-flash")` 与 `("ma-res","ocng/muse-ember-1.1-free")` 均返回含 `"image"` 的数组，判定为 `true`。

接口面：`resolveModelInfo(provider, model, signal?)` 确实存在于运行时类（`dsh-llm:2222`），pi-ai 实现为内存快照查表、不会挂、重复调用安全、返回数组为拷贝（`normalizeModelInfo` 的 `detachedModalities`，`:2182-2184,2235`）。提取键正确的前提下，首请求代价对这两路实际近似为零：产生工具调用的那一步请求已在 `llm/stream` 以同一键启动查询（草案 `:150`），pi-ai 查询在微任务内落定，到守卫执行时 `known=true`。

所以事故的**用户可见修复**（守卫不再误拒能力模型）成立，前提是 F2/F7 不发作（缓存不被暂时失败污染、提取键不错位）。若要说「设计已足够」，则不成立——理由见 F1–F8。

## 残余风险（设计未提及）

1. **子 agent 会话**：子 agent 有其独立 session/options/`AgentModel`（构造入参全部来自自身创建路径，`dsh-agent-loop:544-555`；执行入口 `agent: this` 按引用传入，`:977`）。守卫从 `exec.agent` 取键在原理上对子 agent 正确，`llm/stream` 从请求 options 取键亦然，缓存按键共享无碍——但设计从未论证，且 §5 无子 agent 异路由（父能力/子纯文本、反之）用例。fork 种子带入的 lastUsed 可能让子 agent 首步守卫用父路由判定，须测试。
2. **中途切换模型（pending 在途）**：工具执行窗口内模型被 select，`current()` 返回 pending——结果消费路由与产生调用路由不一致时的判定对错，见 F7/F10，设计无论证。
3. **辅助请求共用 llm/stream**：标题/压缩等辅助调用同样经过该 waterfall（`GenerateOptions.purpose`，`types.d.ts:574-579`），隐藏列表过滤与缓存预热会一并作用于它们；其 options 可冻结性因调用方而异（F1 的失效范围随调用方变化），设计按「对话请求」单模型推理，未覆盖。
4. **守卫拒绝的可观测性**：设计未要求区分「明确纯文本拒绝」与「能力未知拒绝」的文案/日志——事故复现（F7 全落空态）与正常保护在用户侧不可分辨，下一次同类事故只能再靠用户亲测发现。
5. **监听器顺序**：排在隐藏器之前的 `llm/stream` listener 看到未过滤清单（草案注释 `hide-tools.js:156-159` 已述，设计 §3.2 未提）；waterfall 按注册序外层先行（`cordis:894-901` 文档注），插件加载序变化即改变观测面，设计应声明此依赖或将其列为非目标并给出理由。
6. **配置热更新的其它面**：除模态外，provider 的 endpoint/api 亦可进程内变更（同一快照机制 `:2000-2009`）；能力缓存与端点代次脱钩的窗口（F12）在「用户改 profile 验证识图」这一最自然操作下必然出现，设计须以失效机制正面回答，不能以假设回避。

## 复核要求（重做稿须逐项回应）

F1（二选一：放弃声明过滤主张，或给出冻结前过滤点的证据）、F2（失败不永久缓存 + adapters-updated 失效）、F3（删死路径，测试用真实 Agent 形状）、F4（守卫改 async 直查）、F5（next called-once 守卫）、F6（§2.1 机制改写）、F7（未知态定级与可观测性）、F8（冻结 fixture + 纯文本真机检查）、F9（查询超时/仅同步 adapter 声明）、F10（pending 语义论证 + 短路求值）、F11（pi-ai 模态来源声明）、F12（代次失效并入 F2）。重做稿 §2 每条断言须附文件与行号；凡称「宿主机制」处须给出消费端代码位置，不得以类型声明代替运行时证据。
