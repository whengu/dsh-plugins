# 代码评审 — readimg-visibility 冻结实现（2026-12-13，独立复审）

- **被审对象**：`lib/hide-tools.js`、`lib/index.js`、`test/hide-tools.test.mjs`、`test/plugin.test.mjs`（`dsh-plugins/dsh-read-img/` 下）。审前以 `Get-FileHash -Algorithm SHA256` 实测四文件（及设计稿）哈希，与任务冻结值逐一一致（设计稿 `300DB29B…`、hide-tools `8982F80E…`、index `FEFA4594…`、hide-tools.test `BD4D3C93…`、plugin.test `F1C3ADD9…`）。
- **对照基准**：冻结设计稿 `DESIGN-2026-12-13-readimg-visibility.md`（含并入的 C1–C3）、`REVIEWS/design-review3-2026-12-13.md`、守卫设计 `DESIGN-2026-12-13-capability-hide.md` v3。
- **宿主证据面**：`D:\Program\nvm\v24.18.1\node_modules\@deepseek-ai\dsh\node_modules\@deepseek-ai\`（相对包名记，如 `dsh-tools/lib/index.js`）。

## 1. Verdict：有条件通过——代码可打包安装，但须先满足打包前置条件，无代码修改要求

冻结代码逐条符合冻结设计（含 C1 getter 规格、C2 的 22 例计数、C3 措辞与清单），未发现 blocker/major 代码缺陷；两文件实跑 46/46、其余非 live 套件 45/45、两文件 `node --check` 退出码 0（详见 §4）。**能打包安装**，条件为打包步骤事项（非冻结代码缺陷）：

- **P1（打包前，强制）**：`package.json:3` 现仍为 `"version": "0.1.12"`，`README.md:3` 状态行仍写「0.1.12 已打包并装入」。设计 §6 明令版本用 0.1.13 且不得复用 0.1.12 版本号与字节。以现状直接 pack 会产出与 §6 直接冲突的 0.1.12 新字节包。打包前须改版本为 0.1.13 并按 §6 同步 README 状态行/版本条目、仓库索引行、HANDOFF 哈希行。
- **P2（安装后）**：按 §6 以**该步 request header 的模型可见 tools** 为准做真机验证 ①②③（能力路由无 `read_img` 声明 + `read_image` 原生成功；文字路由 `read_img` 在场可用 + 守卫拒绝指向它；本会话正常）。`install_bundle` 需用户批准（既定流程，非本评审新增）。

下列 minor（§3 的 M1–M3）不阻塞打包安装。

## 2. 设计逐条符合性表

判定：CONFIRMED = 代码/测试与设计一致且有证据；PARTIAL = 部分一致（注明缺口）；REFUTED = 与设计不符。

### 2.0 §2 宿主契约（本轮到消费端复核，作为机制前提）

| 设计 §2 | 裁决 | 证据（本轮实读） |
|---|---|---|
| 1. `when(context)` 上下文三字段、false 排除声明与分发、rejection 使整步失败、不得 mutate/起 tool work | CONFIRMED | `dsh-tools/lib/types/contracts.d.ts:101-119`（三字段 `:101-108`，语义句 `:112-114`）；分发排除 `dsh-tools/lib/index.js:530-534`（带 toolSet 按 admitted 集、无 toolSet 时条件注册不可执行） |
| 2. resolver 每步逐个 await、抛错升级 `ToolActivationError`、preStep 以 `model.current()` 传入、声明仅含 admitted 集 | CONFIRMED | `dsh-tools/lib/index.js:542-558`（`:551` await、`:553-554` 升级、`:556` `throwIfAborted`）、`:579-581`（带 toolSet 只返回 admitted）；`dsh-agent-loop/lib/index.js:684-690`（selection 捕获后传入 resolve，selection 为空先抛错 `:685`） |
| 3. selection 即真实路由（`pending ?? lastUsed` 简写） | CONFIRMED | `dsh-agent/lib/types/model-selection.js:81-96`（`current()` 取副本、无记录回落 options，两者皆无为 undefined——preStep `:685` 已保证非空） |
| 4. 注册面存储 `options.when` | CONFIRMED | `dsh-tools/lib/index.js:433-444`（insert 时存 `when: options.when`） |
| 5. 宿主只透传 signal 无 race、pi-ai 忽略 signal | CONFIRMED | `dsh-llm/lib/index.js:2225-2227`（直 await adapter，无超时）；`dsh-llm-pi-ai/lib/index.js:2053-2058`（`_signal` 忽略、快照查表） |
| 6. 无失效事件直达模态变更、不缓存按步直查 | CONFIRMED（本轮核 publish helper；发射点枚举承 design-review3） | `dsh-llm/lib/index.js:1926`（`llm/adapters-updated` publish helper）。本设计的不缓存策略在代码侧无条件成立（工厂 settle 即删条目），不依赖该枚举 |

### 2.1 §3.1 `when` 逻辑

| 设计要求 | 代码位置 | 裁决 | 证据 |
|---|---|---|---|
| 注册传第二参 `{ when }` | [index.js:370](<dsh-plugins/dsh-read-img/lib/index.js>) `:370` `register(tool, { when })` | CONFIRMED | 与宿主 `register(definition, options)` 签名一致（`dsh-tools/lib/index.js:433`） |
| 任一 provider/model 非非空字符串 → `true` | index.js:317-328 | CONFIRMED | 先于查询判定；另加 `capabilityQuery` 非函数亦 `true`（额外防御，不改变设计语义） |
| capable→`false`、text-only→`true`、unknown→`true` | index.js:329-330 `outcome !== "capable"` | CONFIRMED | unknown 与任何非 capable 返回值一律显示（fail-open） |
| 永不抛错/reject，整体 catch→`true` | index.js:315-334 | CONFIRMED | 整体 try/catch；`context?.modelSelection`、query 同步抛错与 reject 均在 try 内 |
| 不记 warn | index.js:305-372 | CONFIRMED | `registerReadImg` 内无 logger 调用（全文走读） |
| signal 组合 context.signal + 超时 signal | hide-tools.js:107-114 | CONFIRMED | `AbortSignal.any([execSignal, timeoutSignal])`，不支持 any 时退化为 `execSignal ?? timeoutSignal`；race 另行封顶 |

### 2.2 §3.2 共享实例与 getter 规格（C1）

| 设计要求 | 代码位置 | 裁决 | 证据 |
|---|---|---|---|
| 抽出查询工厂，pending 去重 + race 超时 + 三态，与 v3 §3.1 行为一致 | hide-tools.js:89-139 `createCapabilityQuery` | CONFIRMED | pending Map 同键去重（:100-102）、settle/超时删条目（:131-135，身份比对防误删新条目）、迟到 settle 被 race 忽略 + noop catch（:125,:131）、timer settle 后清除（:132）；22 例原样全绿（§2.6）证明行为未变 |
| `apply()` 创建单实例，守卫与 when 共用 | index.js:392-396、:400、:405 | CONFIRMED | 单实例经参数传入 `registerReadImg`（:400）与 `installToolHider` 的 `opts.capabilityQuery`（:405）；install 侧优先使用注入实例（hide-tools.js:155-158） |
| getter 以 `ctx.get("llm")` 为先，直达仅兜底，两次尝试各自独立 safe | hide-tools.js:75-78 `resolveLlmService` | CONFIRMED | `safe(() => ctx.get?.("llm")) ?? safe(() => ctx.llm)`——get 先行、各自 `safe` 包裹，一次抛错不阻断下一次。宿主侧依据本轮复核：直达非 inject 服务经 proxy 陷阱抛错（`cordis/lib/index.js:1254-1280`），`ctx.get` 为无 inject 要求的 store 读、缺失返 undefined（`:1340-1356`，strict 时服务纤维未激活亦返 undefined——有直达兜底覆盖该瞬时） |
| 捕获 ctx 来源指明；getter 每次查询求值 | index.js:385-396 | CONFIRMED | 三候选 ctx 按序求值：llm-inject ctx（:402-403 捕获）、tools-inject ctx（:397-398 捕获）、根 ctx；闭包变量调用时读取，激活顺序不敏感。getLlm 在每次新查询的 underlying 内调用（hide-tools.js:106） |
| 现行守卫的 `ctx.llm ?? ctx.get?.()` 字面序不照抄 | hide-tools.js:158 | CONFIRMED | 守卫自建查询路径亦改走 `resolveLlmService(ctx)`（get-first）；守卫 ctx 来自 inject(["llm"])（index.js:402），两序同达同一服务，无回归（22 例含直挂 `llm` 属性的 fake ctx 全绿） |

### 2.3 §3.3 文案（C3/N5）

| 设计要求 | 代码位置 | 裁决 | 证据 |
|---|---|---|---|
| 删除工具描述断言句，改条件中性表述 | index.js:339-344 | CONFIRMED | 现文案 "Use this when the chat model cannot view images itself and you need to see…" 为条件式建议；旧断言句 `The chat model itself cannot view images; …` 全仓无残留（见下行扫描） |
| 头注释同类副本一并改（N5），全仓扫 `cannot view`/`text-only` 断言副本 | index.js:5-7；全 `lib/` grep | CONFIRMED | 头注释已改条件中性（"Chat models that cannot view images learn…"）。本轮 grep `cannot view\|text-only\|cannot accept image` 于 lib/ 共 10 命中，逐条核：均为条件式（index.js:5、:341）、路由限定（hide-tools.js:6、:19、:35）、类型名（:87、:95、:117、:236）或仅 text-only 已证分支可达的拒绝文案（:240，且仅当 outcome 为 text-only）。无无条件断言残留 |

### 2.4 §3.4 三态配合表

| 路由态 | 要求 | 代码/测试证据 | 裁决 |
|---|---|---|---|
| capable | when=false 隐藏、守卫放行 | when→false（plugin.test.mjs:371-375）；守卫 capable→next（hide-tools.test.mjs:127-133）；同路由并发双判一致（plugin.test.mjs:457-458） | CONFIRMED |
| text-only | when=true 可见、守卫以指向 `read_img` 的文案拒绝 | when→true（plugin.test.mjs:378-387）；守卫 deny 文案含 `cannot accept image input` 与 read_img 指引且无 warn（hide-tools.test.mjs:135-143；文案本体 hide-tools.js:237-242） | CONFIRMED |
| unknown | when=true、守卫未知态文案+warn 且指向 `read_img` | when→true（plugin.test.mjs:378-387 两例）；守卫两子类（提取落空 :180-189、查询失败 :191-198）reason 均为 `could not be determined` + read_img 指引 + warn 计数 1（hide-tools.js:215-234） | CONFIRMED |

### 2.5 §4 失败处置表（逐行）

| 行 | 代码位置 | 裁决 | 证据 |
|---|---|---|---|
| when 内查询抛错/服务缺失/模态未定义 → unknown → 显示 | hide-tools.js:104-121；index.js:329-330 | CONFIRMED | llm 缺失/无 resolveModelInfo/非数组 modalities/抛错一律 unknown（:115-120）；测试三例覆盖（plugin.test.mjs:378-387） |
| 查询挂死 → race 超时 → 显示，至多延迟一个超时时长 | hide-tools.js:127-135；index.js:329 | CONFIRMED | race 以注入预算封顶（C3 措辞已落实于设计 §4）；挂死 fake + 50ms 注入限时内返 true（plugin.test.mjs:398-404） |
| modelSelection 缺字段 → 显示 | index.js:320-328 | CONFIRMED | 缺失/空串/非串全返 true 且不发起查询（plugin.test.mjs:389-396，calls 计数 0） |
| when 本身任何异常 → catch 显示不 reject | index.js:331-333 | CONFIRMED | 含 context 取值、query 同步抛错、reject 三路（reject 路径无专测，见 M1） |
| 步 signal 已 abort → unknown 返 true、宿主随后续终止该步 | hide-tools.js:111-115；宿主 `dsh-tools/lib/index.js:556` | CONFIRMED（终态一致） | signal 遵循型 adapter：组合 signal 已中止 → 查询 unknown → true → 宿主 `:556` throwIfAborted 终止；pi-ai 忽略型：查得 capable → when 返 false，宿主仍在 `:556` 终止该步。两分支步终态同为宿主终止，符合该行处置意图 |
| 模态声明翻转 → 无缓存下个步直查 | hide-tools.js:97-102、:131-137 | CONFIRMED | 无跨调用缓存；翻转用例（hide-tools.test.mjs:208-222）同键再判按新模态，计数 2 |
| 子 agent → 按子 selection 判定 | index.js:317-329；宿主 agent-loop:684-690 | CONFIRMED | when 只消费 context.modelSelection（宿主 per-agent preStep 捕获）；守卫侧子 agent 形状用例存活（hide-tools.test.mjs:332-340） |
| 插件行 enabled=false → 不注册、when 不存在 | index.js:398-399、:403-404 | CONFIRMED | tools-inject 回调在 enabled 后才注册；用例（plugin.test.mjs:122-126、:323-342）断言零注册 |

### 2.6 §5 测试计划（逐条；计数以本轮实测为准）

计数勘误核查（C2）：`Select-String '^test\('` 实测 hide-tools 23 例、plugin 23 例；原 22/17 经构成核对完整存活（hide-tools 多出的是新增 getter 单测 :73-100，plugin 多出 visibility 6 例 :371-460），D2 两例哨兵在位（hide-tools.test.mjs:342-356「未定义模态下次重查」、:358-397「迟到 settle 不改结论」）。

| 设计 §5 条目 | 测试位置 | 裁决 | 证据 |
|---|---|---|---|
| 注册形状：捕获 (definition, options)，断言 when 为函数、名仍为 read_img | plugin.test.mjs:360-367（helper，每例复用）、:39-54 fake 签名 | CONFIRMED | 两参捕获（:44-47），helper 内断言 name 与 `typeof options.when === "function"`，6 个 visibility 例全经此路径 |
| when 三态各值 + promise 不 reject | plugin.test.mjs:371-396 | CONFIRMED | capable→false（:374）、text-only→true、llm 抛错→true、modalities 未定义→true（:378-387）、selection 缺失→true（:392-395）；`await`+`assert.equal` 语义下 reject 即用例失败。注：抛错在 llm 层注入；query 本身 reject 的 when-catch 路径无专测（M1） |
| when 超时：忽略 signal 永不 settle + 短超时限时返 true | plugin.test.mjs:398-404 | CONFIRMED | hang fake + 50ms 注入，断言 true 且 <2000ms |
| 共用查询：同路由并发只查一次；when capable 后守卫再判仍放行 | plugin.test.mjs:427-460 | CONFIRMED | 并发形态（:454-455 同时发起）：双判结果（guard next / when false）且 llm.calls 恰 1（:459）。顺序形态未直测，由 settle 删条目语义 + hide-tools 不缓存例（:208-222）组合覆盖（M2） |
| 真实 ctx 形状：llm 直达抛错 + get 返 capable → false；全缺失 → true | plugin.test.mjs:406-425；hide-tools.test.mjs:73-100 | CONFIRMED | proxyLikeCtx（throwing getter + get）→ false（:415）；全缺失 → true（:424）；另有 getter 单测覆盖 get 抛错回落直达、null/undefined ctx（:86-99） |
| 描述文案不含旧断言句 | plugin.test.mjs:375 | CONFIRMED | `doesNotMatch /chat model itself cannot view images/`（与设计正则逐字一致） |
| 回归护栏 22+17 原样全绿、断言不放宽；全套件 + node --check；check.mjs EPERM 代偿 | 全文件 | CONFIRMED | 本轮实跑：冻结两文件 46/46（23+23）、其余非 live 套件 45/45、退出码均 0；`node --check lib/hide-tools.js` 与 `lib/index.js` 均退出 0。原用例断言经全文走读未见放宽（两参捕获仅收紧注册形状断言）。`scripts/check.mjs` 沙箱 spawn EPERM 属已知环境限制，按任务约定不据此报缺陷，已由套件+直连 --check 代偿（设计 §5 认可形态） |

## 3. 代码缺陷发现

**无 blocker，无 major。** 以下 3 项 minor 均不阻塞打包安装：

### M1 [minor] §5「抛错→true」仅在 llm 层注入，when 对 query reject/同步抛错的 catch 无专测

- 文件:行号：`test/plugin.test.mjs:381`（fake error 注入点）
- 证据：when 的 catch 在 `lib/index.js:331-333`，工厂 never-reject 在 `lib/hide-tools.js:118-120`；测试的「抛错」例是 llm.resolveModelInfo 抛错、经工厂转 unknown（:378-387）。若 capabilityQuery 本身 reject 或同步抛错（生产路径为工厂实例，合同上不发生；仅 registerReadImg 的外部调用者可注入此类 query），预期由 when catch → true。
- 影响：低。生产调用链（apply 注入工厂实例）下该路径不可达；catch 代码静态存在且简单。
- 必需修改：无（不阻塞）。建议后续补一例以任意拒绝 query 断言 when 返 true，成本一例。

### M2 [minor] §5 共用查询条目以并发形态测试，未直测设计字面的顺序形态

- 文件:行号：`test/plugin.test.mjs:454-459`
- 证据：设计写「when capable 后守卫同键再判仍放行」，实现用例为 guard/when 并发同查一次（已证共享实例一致性）。顺序形态（when 先行 settle、守卫再判）依赖「settle 后删 pending」语义，该语义由 hide-tools 不缓存例（`test/hide-tools.test.mjs:208-222`，计数 2）与并发例 settle 后复查断言（:255-257）覆盖。
- 影响：极低，两形态共享同一判定面（无缓存 + 同键同判）。
- 必需修改：无。

### M3 [minor，存量观察、非本次引入] capabilityTimeoutMs 无上界校验

- 文件:行号：`lib/hide-tools.js:90-91`、`lib/hide-tools.js:151-154`
- 证据：预算仅校验有限正数。极端注入值（如 1e12）下 `setTimeout` 溢出会立即触发、race 判 unknown——方向 fail-safe（守卫为未知态拒绝、when 为显示），不产生挂死或误放行。生产路径恒为常量 `DEFAULT_CAPABILITY_TIMEOUT_MS`（index.js:395），不受影响；该形态与 v3 既有行为逐字一致（§3.2 要求）。
- 影响：仅测试/未来注入方误传极端值时查询提前判 unknown，可观测、无正确性危害。
- 必需修改：无。

另经静态走读排查而确认非缺陷、记录备查：① pending 去重时 join 者共享先行者 signal——先行者中止致 unknown 时两方均落 fail-safe 侧（when 显示 / 守卫未知拒绝），符合 §4；② underlying 在 pending.set 之前同步执行至首个 await，getter 无重入面；③ timer 在 race settle 必经路径清除、挂死路径至多持有预算时长，无资源泄漏；④ `AbortSignal.timeout`/`any` 不可用环境均有退化分支且 race 兜底在任何组合下成立。

## 4. Scope & evidence

**实际读过的文件（全部只读；本文件为唯一写入）：**

- 被审冻结四文件全文：`lib/hide-tools.js`（251 行）、`lib/index.js`（407 行）、`test/hide-tools.test.mjs`（406 行）、`test/plugin.test.mjs`（460 行）；`package.json`（版本核查）；`README.md` 以 grep 核状态行。
- 设计面全文：`DESIGN-2026-12-13-readimg-visibility.md`、`REVIEWS/design-review3-2026-12-13.md`、`DESIGN-2026-12-13-capability-hide.md` v3。
- 宿主源码（消费端实读）：`dsh-tools/lib/types/contracts.d.ts:90-139`、`dsh-tools/lib/index.js:430-589`、`dsh-agent-loop/lib/index.js:675-699`、`dsh-agent/lib/types/model-selection.js:75-99`、`dsh-llm/lib/index.js:2215-2259` 及 `adapters-updated` grep（publish helper `:1926`）、`dsh-llm-pi-ai/lib/index.js:2045-2079`、`cordis/lib/index.js:1245-1364`。

**实跑命令及结果（工作目录 `dsh-plugins/dsh-read-img`）：**

- `Get-FileHash -Algorithm SHA256` 五文件：全部与冻结值一致（§评审头）。
- `Select-String '^test\('`：hide-tools 23 例、plugin 23 例。
- `node --test --test-isolation=none test/hide-tools.test.mjs test/plugin.test.mjs`：**46 pass / 0 fail，退出码 0**（duration ~0.4s）。
- `node --test --test-isolation=none test/cache.test.mjs test/image.test.mjs test/vision.test.mjs test/client.test.mjs`：**45 pass / 0 fail，退出码 0**。
- `node --check lib/hide-tools.js`、`node --check lib/index.js`：均**退出码 0**。
- 未运行 `scripts/check.mjs`（其 spawnSync 在沙箱下 EPERM，按任务约定属已知环境限制，已由上列直跑代偿）；未运行 `test/live.test.mjs`（需真实端点，不在本轮范围）。

**结论重申**：冻结代码忠实实现冻结设计，C1–C3 逐条落实，无须改代码。打包前按 P1 改 0.1.13 并同步 §6 文档，安装后按 P2 真机验证，即可交付。
