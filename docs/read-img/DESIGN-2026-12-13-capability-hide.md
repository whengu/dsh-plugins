# 设计稿：read-img 按模型能力门控 read_image（2026-12-13，v3）

> 背景：[INCIDENT-2026-12-12-hide-tools.md](INCIDENT-2026-12-12-hide-tools.md)。
> v1 经独立评审打回（[REVIEWS/design-review-2026-12-13.md](REVIEWS/design-review-2026-12-13.md)，F1–F12）；v2 复审有条件通过（[REVIEWS/design-review2-2026-12-13.md](REVIEWS/design-review2-2026-12-13.md)，条件 C1–C3）；v3 并入 C1–C3 与 N4 后冻结。
> 本稿是修复的设计依据。实现前须经独立评审；实现后代码须再经独立评审并逐条对照本稿。

## 1. 目标与非目标

目标：`read_image` 的执行拒绝只对**明确不支持图片输入**的模型生效；能识图的模型保留声明与执行。文字模型上的保护形态如实重述：插件不能在声明层隐藏该工具（证据见 §2.4/§2.5），保护 = 执行时拒绝并给出 `read_img` 改道指引。宿主 `read_image` 执行体内已有同口径能力门（§2.6），本插件守卫与之同键对齐，并把拒绝文案换成改道指引、在任何文件 I/O 之前拒绝。

非目标：不尝试在声明层过滤 `read_image`（两条候选路径均已核查不可行/代价过高，见 §3.4）；不改 `read_img` 本身的读图链路。

## 2. 宿主契约（证据，均为当前安装 rc.5 源码，逐条附消费端位置）

1. **`llm/stream` handler 必须同步**（v1 归因订正，回应 F6）：cordis waterfall 同步分发并直接返回最外层 handler 返回值（`cordis/lib/index.js:903-918`）；`streamWithRegistration` 只是 `return ctx.waterfall(...)`，无 `yield*`（`dsh-llm/lib/index.js:2507-2509`）；对话消费端在 agent-loop 对返回值直接 `for await`（`dsh-agent-loop/lib/index.js:890-894`）——async handler 返回 Promise 不可迭代，当场崩溃。**但本设计不再注册 `llm/stream` listener（§3.4），此约束只作为「为何不走声明层」的背景保留。**
2. **能力信息不在 waterfall options 里**：`GenerateOptions` 无模态字段、`provider/model` 必填（`dsh-llm/lib/types/types.d.ts:540-541`）；公开查询面是异步的 `ctx.llm.resolveModelInfo(provider, model, signal?)`（`dsh-llm/lib/index.js:2222-2228`，结果经 `normalizeModelInfo` 剥离为副本，`:2235,2247`）。
3. **模态来源是配置声明，不是端点探测**（回应 F11）：pi-ai 路由上 `inputModalities` 恒为已定义数组，来源为 profile 声明（含 `[text]` 默认）：模态合并链 `declaredInput(entry.input) ?? base?.input ?? [...request.defaultInput]`（`dsh-llm-pi-ai/lib/index.js:714`），`defaultInput` 缺省 `["text"]`（`:981`），`modelInfo` 输出 `inputModalities: [...resolvedModel.input]`（`:2068`）。「未定义」分支只对其它 adapter 成立。事故两条路由（magpie `sen/deepseek-flash`、ma-res `ocng/muse-ember-1.1-free`）均在 profile 声明 `input: [text, image]`（`cordis.patch.yml:158-164,263-269`），故经 `resolveModelInfo` 可判定为能力路由——这是**配置事实**，设计明示依赖于此。
4. **声明过滤在对话主路径不可行——冻结**（回应 F1）：agent-loop `buildRequest` 用 `deepFreeze(header)` 冻结整个 header（含 tools 数组）（`dsh-agent-loop/lib/index.js:1090`），再以 `Object.freeze({...header.config, messages, tools: header.tools, ...})` 构造请求（`:1098-1102`）；`llm/stream` listener 只能看到这份冻结 options，就地赋值必抛错。且 waterfall 的 `next()` 不接受替换参数（`cordis/lib/index.js:910-914`）。
5. **声明过滤在组装阶段同样不可行——provider-owned**：`system-prompt/assemble` waterfall 的返回值在 `:402-412` 被强制覆写 `tools` 为 provider 收集结果（`dsh-system-prompt/lib/index.js:401-412`，注释 `:353`「tool declarations stay provider-owned」）。官方实践亦明示「Do not listen to `system-prompt/assemble` to add or remove tools」（`dsh-agent-preset` skills `practices.md:17`）。
6. **宿主 `read_image` 执行体内已有能力门（同键参照系）**：`assertImageCapableRoute` 以 `exec.agent.session.requestHeader()?.config` 为先、`agent.options` 兜底取 provider/model，`await llm.resolveModelInfo(provider, model, exec.signal)`，`inputModalities` 未定义或不含 `"image"` 即拒绝（`dsh-tool-fs/src/read-image.ts:124-139`），且在任何文件 I/O 之前（`:337`）。本插件守卫必须与它同键（§3.3 提取链），以免结论互相矛盾。
7. **`tools/pre-execute` waterfall 在消费端被 `await`**（回应 F4）：`const gate = await this.ctx.waterfall(carrier, "tools/pre-execute", exec, ...)`（`dsh-tools/lib/pipeline.js:386`），守卫 handler 可以 `async` 并当场 await 能力查询。同流派的 `ctx.tools.guard()` 是同步的（`dsh-tools/lib/index.js:649-662` 检查点无 await；官方 practices 同述），**不能**满足当场查询，故守卫走 `tools/pre-execute` 而非 `tools.guard()`。
8. **当前模型提取面（回应 F3/F10）**：运行时 `ReactLoopAgent` **没有** `modelSelection()` 方法（`dsh-agent-loop/lib/types/agent.d.ts:20-27`）；`agent.model` 是 `AgentModel` 实例（构造 `dsh-agent-loop/lib/index.js:554`），其 `current()` 返回 `pending ?? lastUsed`（`dsh-agent/lib/types/model-selection.js:81-96`）；`agent.session.requestHeader().config` 形状成立（`dsh-session/lib/types/types.d.ts:223-225`）；`agent.options` 存在（构造 `:547`）。`exec.agent` 按引用注入（`dsh-tools/lib/pipeline.js:299,312`），无浅拷贝丢方法问题——子 agent 同理（独立 agent 实例走同一构造）。
9. **适配器拓扑可进程内变化，但失效事件覆盖面有限**（回应 F2/F12、复审 N1）：pi-ai 快照注释明言配置变更「reaches the next request without a restart」（`dsh-llm-pi-ai/lib/index.js:1975-1976`），`current()` 按 profiles 身份失效重建（`:2000-2009`）。宿主 `llm/adapters-updated` 只在注册 commit/替换/处置发射（`dsh-llm/lib/index.js:1958,2008,2047,2056`）；pi-ai 注册事实仅 `{provider, displayName, retryPolicy}`（`dsh-llm-pi-ai/lib/index.js:3021-3027`），模态/endpoint 变更走 volatile 自刷、不发该事件，`loader/volatile-update` 又只投自有 fiber（跨 fiber 不可订阅，复审 N1 已核）。**结论：任何跨调用缓存都无法靠事件可靠失效，故 §3.1 不缓存结果、每次守卫直查。**
10. **`toolUpdate` 路由重建声明**：终端 `projectToolUpdates` 在有 history 时用历史声明整体替换 `options.tools`（`dsh-llm/lib/index.js:907`，调用点 `:2449`）。声明泄漏在该类路由上不可消除，执行守卫是唯一可靠判定点。

## 3. 设计

### 3.1 能力查询：不跨调用缓存，race 强制超时（C1/C2）

- **不缓存结果**（C1）：守卫本就 async，每次守卫判定都现查 `resolveModelInfo`。理由：进程内模态声明变更不发失效事件（§2.9），任何跨调用缓存都有「改完声明仍按旧值误拒」的永不刷新窗；直查使该窗为零。代价：每次被守卫工具调用多一次元数据查询——宿主 `read_image` 执行体内本就查一次（§2.6），同量级；pi-ai 实现为内存快照查表（`Promise.resolve().then(...)`，`dsh-llm-pi-ai/lib/index.js:2053-2058`）。
- 并发去重：仅 `pending: Map<key, Promise<Outcome>>`，同键并发调用 join 同一在飞查询；Outcome ∈ `capable | text-only | unknown`，settle 后删条目，下次调用重新查询。
- 结果→Outcome：成功返回且数组含 `"image"` → `capable`；数组不含 → `text-only`；其余（抛错、llm 服务缺失、`inputModalities` 未定义、超时）→ `unknown`。
- **超时强制（C2）**：不依赖 adapter 遵从 signal——宿主只透传 signal、无 race（`dsh-llm/lib/index.js:2225-2227`），pi-ai 还忽略 signal（复审 N2）。实现以 `Promise.race([underlying, timerPromise])` 强制：超时判 `unknown`、删 pending 条目、迟到 settle 被 race 忽略不产生后续效果（underlying 须附 noop catch 防迟到 rejection 变 unhandled）。同时把组合 signal（exec.signal 与 `AbortSignal.timeout(capabilityTimeoutMs)` 的 any，不支持时退化为 exec.signal）传给 `resolveModelInfo` 作协作式取消。
- 超时时长可注入：`installToolHider(ctx, getConfig, opts?)`，`opts.capabilityTimeoutMs` 默认 `10_000`；§5 用例以短超时注入验证。timer 在 race settle 后清除。
- 卸载：pending 至多持有至超时；迟到 settle 只写已孤儿化的闭包状态，无外部副作用（不称「无悬挂」）。

### 3.2 执行守卫（唯一判定层，async）

- 注册 `tools/pre-execute` async handler（消费端 await，§2.7）。
- 工具名不在隐藏列表 → `next()`。
- 提取键（§3.3）→ 能力 Outcome：
  - `capable` → `next()` 放行；
  - `text-only`（确定性）→ `deny`，文案为原文案（明确文本路由拒绝）；
  - `unknown`（提取全落空 / 查询失败 / 超时 / 模态未定义）→ `deny`，文案明确区分「能力未知」态，并 `ctx.logger?.warn` 记录（回应 F7 可观测性：两态文案不同、未知态可计数）。
- **next called-once 守卫**（回应 F5）：handler 内以 `nextCalled` 旗标包裹 `next()`；catch 中仅未调用时 `next()`，已调用则原样抛出（下游 listener 故障不二次 next）。

### 3.3 键提取链（与 host 门同键优先，短路求值）

顺序逐个尝试（回应 F10 短路要求），取第一个 provider+model 均为非空字符串的候选：

1. `agent.session?.requestHeader?.()?.config` —— 与宿主 `read_image` 门的第一优先键一致（§2.6），反映发出该调用的请求路由；header 命中时守卫与宿主门同键、结论不矛盾（限定语见 N4：header 未命中时宿主直落 `options`，本链插入 `current()`，极窄窗口内可不同，§5 增取键归因用例）。
2. `agent.model?.current?.()` —— `pending ?? lastUsed` 语义（§2.8）。`request/header` 折叠在请求到达时把匹配 pending 退役为 lastUsed（`model-selection.js:55-59`），故工具执行窗口内 current() 通常即当前请求路由；仅当用户在窗口内切换且 pending 在途时 current() 返回下一步路由，此时它代表工具**结果将被消费**的路由——与第 1 路冲突时以第 1 路为准（已在第 1 路命中即停），current() 只在 header 不可达时兜底。
3. `agent.options` —— 折叠前兜底。

全部形状读取逐个防御（safe 包裹），任一路径抛错不外泄。**删除 v1 的 `agent.modelSelection()` 死路径**（回应 F3，运行时不存在）。提取全落空 → `unknown` 拒绝 + warn（blocker 级残余面见 §4，不再以「四路冗余」带过）。

### 3.4 为何放弃声明层（F1 二选一：选 (a)，并记录 (b) 评估）

- (a) **声明层不可达，保护只剩守卫**：主路径冻结（§2.4）、组装阶段 provider-owned 覆写（§2.5）、`toolUpdate` 历史重建（§2.10）三重堵死。代价如实记录：文字模型仍能看到 `read_image` 声明，可能发出一次调用，由守卫拒绝并改道 `read_img`——与宿主门自身拒绝（§2.6）同为一轮拒绝，只是文案多改道指引。移除了原 `llm/stream` listener：同步崩溃面（§2.1）与冻结静默失效（v1 草案 `options.tools =` 对冻结对象抛 TypeError 被吞、过滤从未发生）一并消失。
- (b) 影子注册（已评估并否决）：host 有按步激活缝 `tools.register(def, {when})`（`dsh-tools/lib/types/contracts.d.ts:101-119`，`resolve:551` await when，preStep 在 `dsh-agent-loop:684-690` 以 `model.current()` 捕获 selection 调用）。理论上可在 `agent/created`（`dsh-agent/lib/types/runtime-types.d.ts:255-259`）时按 agent 注册一份委托原定义的影子 `read_image` 并以 `when` 按能力门控声明。否决理由：① 插件热加载时已存在的 agent 漏注册；② 委托执行需复制定义面（output/present/timeoutMs 等）且与 host 原定义的同一性在 resolver 中按引用比对（`dsh-tools/lib/index.js:568`），漂移风险高；③ `when` 抛错升级为 `ToolActivationError` 使整步准备失败（`contracts.d.ts:113-114`），能力查询失败面被放大。收益仅省「文字路由看到声明」这一项，而宿主门+守卫已把代价压到一轮拒绝。不做。

### 3.5 与配置面关系

- `hideTools` 语义收窄：从「声明+执行隐藏」变为「执行门控名单」。插件 README 与设置页说明须同步改述（实现阶段办，见 §5 清单）。`filterTools` 导出随声明层删除，`test/hide-tools.test.mjs` 中其用例（`:39-54`）同步删除（复审 N3）；`hiddenSet` 保留。

## 4. 失败模式与处置

| 情形 | 处置 |
|---|---|
| `resolveModelInfo` 成功、数组含 image | `capable` → 放行（不缓存，下次仍查） |
| `resolveModelInfo` 成功、数组不含 image（含 pi-ai `[text]` 默认，§2.3） | `text-only` → deny（原文案；不缓存） |
| `inputModalities` 未定义（非 pi-ai adapter） | `unknown` → deny（未知态文案）+ warn；下次重查 |
| 查询抛错 / llm 服务缺失 / 无效 metadata | `unknown` → deny（未知态文案）+ warn |
| 查询超时（默认 10s，race 强制） | `unknown`，pending 条目删除、迟到 settle 忽略 → deny（未知态文案）+ warn |
| provider/model 提取全落空 | **blocker 级残余**：deny（未知态文案）+ warn；发生条件 = host 改 Agent 表面且三路全漂移；可观测信号 = 未知态文案 + warn 日志，用户侧可分辨于正常保护 |
| 运营者进程内改 profile 模态声明 | 无失效事件亦无缓存：下一次守卫调用直查即得新声明（§2.9） |
| 下游 listener 在 `next()` 后抛错 | called-once：已调用则原样抛出，不二次 next |
| 插件卸载时有 pending | 至多持有至超时；迟到 settle 忽略，无外部副作用 |
| 子 agent（独立 agent/options/session） | `exec.agent` 即子 agent 本人（§2.8），提取链同路工作（§5 用例） |
| 监听器顺序 | 无 `llm/stream` listener（§3.4）；守卫对 waterfall 注册序的依赖列为非目标 |

## 5. 测试计划（回应 F8：fixture 必须复刻真实形状）

- 守卫能力三态：`capable` 放行、`text-only` deny（原文案）、`unknown` deny（未知态文案断言，含 warn 调用计数）。
- 提取链：以真实形状构造 exec.agent（`model: { current }`、`session.requestHeader()`、`options` 三路分别命中/逐路落空）；**不再**以不存在的 `modelSelection()` 造 mock。header 未命中时断言实际取键归因（current() 优先于 options，与宿主门的第二优先键差异见 §3.3/N4）。
- 不缓存规则（C1）：同键两次调用查两次（计数）；失败后下次重试成功；`inputModalities` 未定义下次重查；**无 `adapters-updated` 事件、仅模态声明变化（fake 侧翻转 modalities）后同键再调用，按新模态判定**（C1 强制用例）。
- 超时规则（C2）：fake `resolveModelInfo` 为忽略 signal 的挂起型（永不 settle），以注入短 `capabilityTimeoutMs` 断言守卫在限时内返回 `unknown` deny，且随后同键新查询可正常发起（pending 已删）；迟到 settle 不改变已返回结论。
- 旧用例处置（N3）：删除 `filterTools` 两例、`llm/stream` 声明过滤与同步锁相关用例，改写为本节守卫用例；计数以实现时全套件实测为准（v2「既有 60 例」表述作废）。
- called-once：下游 listener 在 next 后抛错 → handler 不二次调用 next（计数）。
- 子 agent 异路由：父 capable、子 text-only 形状 → 子调用被拒（残余风险 1）。
- 非隐藏工具 / 无名 exec 放行不变；handler 返回 Promise 在 pre-execute 允许（与 llm/stream 的同步锁解绑，回应 F4：删除 v1 同步回归锁中对守卫的绑定）。
- 全套（含既有 60 例中 hide-tools 之外不因本节改动而动）+ `node --check` 逐文件；`scripts/check.mjs` 在当前沙箱 spawn EPERM 时如实记录并以 suites + 直连 `--check` 代偿，不静默跳过。

## 6. 发布与验证

- 版本 0.1.12（0.1.11 已装出崩溃版并被用户卸载，不得复用该版本号与字节）。
- `remove_bundle` 不适用（已卸载），直接 `install_bundle` 0.1.12 tgz（需用户批准）。
- 真机验证：
  ① 本会话对话正常（无 `llm/stream` listener 后同步崩溃面消失的直接冒烟）；
  ② `read_img` 读 fixture PNG 返回描述（端点链路未动）；
  ③ 能力路由下 `read_image` 调用原生识图成功（守卫放行 + host 门放行双证）；
  ④ 文字路由检查（回应 F8）：工具清单中 `read_image` **在声明层可见属设计内行为**（§3.4a），改为断言守卫拒绝文案为能力拒绝（明确文本态）而非隐藏拒绝、且文案含 `read_img` 改道——在文字路由会话中调用 `read_image` 验证。若当前会话路由为能力路由，本项以单测 + 手工切换路由验证并如实记录。
- 回滚：`remove_bundle dsh-read-img`（与装前状态一致：无此插件）。
