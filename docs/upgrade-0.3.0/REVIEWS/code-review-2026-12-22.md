# DSH 0.3.0-rc.4 兼容修复独立评审（2026-12-22）

## 评审信息

- **评审人**：upgrade-fix-reviewer（独立评审，未参与本次实现）。
- **对象**：`dsh-plugins` 仓库（分支 `main`，HEAD `f097150`）工作区未提交改动：`git status --short` 显示的 18 个已修改文件与未跟踪目录 `docs/upgrade-0.3.0/`（含 `PLAN-2026-12-22.md`）。评审时除本文件外未写入任何文件。
- **已装宿主**：`D:\Program\mise\data\installs\node\24.24.0\node_modules\@deepseek-ai\dsh\package.json` 的 `version` 为 `0.3.0-rc.4`。其子包位于该目录下 `node_modules\@deepseek-ai\`，下文简称 `$DSH`。
- **方法**：以 `git -C dsh-plugins diff HEAD`、`git status --short` 为起点通读全部改动及调用链，对照已安装 0.3.0-rc.4 源码与 `$DSH\docs\upgrade-guide\` 官方升级指南核实 API 事实。另执行只读的 semver 判定、已安装包导出名探测、SHA-256 计算、`fs.promises.rm` 选项验证、`git diff --check`。
- **未复跑测试/门禁**：按静态评审纪律，测试结果不作为正确性依据；且本次只读约束只允许写本评审文件。因此 PLAN 中的 `node scripts/check-all.mjs` PASS、四个门禁 PASS、`node --test` 通过均为**作者声明，未经本次独立复现**。本报告的确定性结论来自静态证据（源码/指南/版本/哈希），不依赖测试运行结果。

## 结论

**FAIL**。四个问题本身的修复方向与实现经核对均成立；但存在一个阻塞契约问题：

`dsh-ability-strip` 已把宿主半边迁到 0.2.3-alpha.2 才引入的 `ctx.tools.getAll()`，但 `engines.dsh` 仍声明 `>=0.2.0-rc.2`、README 仍宣称支持该范围。DSH 0.2.0-rc.2 至 0.2.3-alpha.1 会通过安装/启动的引擎校验，但宿主半边第一次读取工具注册表时必然因 `getAll` 不存在而失败；此前用 `schemas()` 的发布在这些版本上可用。这是声明兼容范围与实际契约不一致，且宿主不会给出“不兼容”拒绝，只会表现为面板读取失败。

四个问题逐条结论：

| # | 问题 | 结论 |
|---|---|---|
| 1 | `dsh-turn-stats` 的 registry 测试装配 | 通过（测试侧按 0.3.0 真实 API 适配；`lib/` 未改） |
| 2 | `dsh-drift-watch` 的真实 SessionStore 用例 | 通过（创建路径符合 0.3.0 API；`lib/` 未改） |
| 3 | `browser-tab-lifecycle` Windows 并发快照超时与 engines | 通过（新引擎范围在宿主语义下接受 0.3.0-rc.4；重试保持原子发布；有已文档化的残余风险 N-5） |
| 4 | `dsh-ability-strip` 迁移到现行 tools API | **部分通过 / 阻塞**：迁移本体正确，但 `engines.dsh` 下限与支持范围文档未同步（B-1） |
| — | 版本号、安装状态、dist 哈希、根 README 索引 | 大部分一致；另有非阻塞文档问题 N-1/N-2 |

## 阻塞发现

### B-1（阻塞，高）dsh-ability-strip 迁到 `ctx.tools.getAll()` 后，`engines.dsh` 仍声明支持没有该 API 的旧宿主

**位置**

- `dsh-plugins/dsh-ability-strip/lib/index.js:362`：`const schemas = agent === void 0 ? ctx.tools.getAll() : ctx.tools.getAll(agent);`（无条件调用新 API）
- `dsh-plugins/dsh-ability-strip/package.json:18`：`"dsh": ">=0.2.0-rc.2"`
- `dsh-plugins/dsh-ability-strip/README.md:237`：“DSH `>=0.2.0-rc.2`（声明为 `engines.dsh`，安装和启动时强制）”；`:243` 再次用 `>=0.2.0-rc.2` 说明匹配语义
- `dsh-plugins/docs/upgrade-0.3.0/PLAN-2026-12-22.md:32` 自己已经写明：`ctx.tools.schemas(scope)` 自 **0.2.3-alpha.2** 起被移除，现行是 `ctx.tools.getAll(scope)`。

**宿主事实（已装 0.3.0-rc.4 源码/指南）**

- `$DSH\docs\upgrade-guide\v0.2.3-alpha.2\tool-registry-roots\guide.zh.md:14`：`setExecutor()`/`ToolExecutor` 改为 `setRoot(registry)` 与 `ToolRegistry`（`register()`、`include()`、`get()`、`getAll()`）；`ctx.tools.get()` 与 `getAll()` 返回选中的根注册表条目。
- 同文件 `:16`：`register(tool, { when })`、`resolve()`、`executable()`、`definitions()`、**`schemas()`** 等均已移除。即 `getAll()` 随该版本引入、`schemas()` 在该版本移除。
- 同文件 `:28`：“`schemas()` 与 `definitions()` 没有替代方法：`ctx.tools.getAll()` 列出的是根注册表的条目”。
- 0.3.0-rc.4 的 `ToolsService` 只有 `get(scope?)` 与 `getAll(scope?)`（`$DSH\node_modules\@deepseek-ai\dsh-tools\src\index.ts:373-389`），没有 `schemas()` 方法。
- 宿主兼容判定为 `semver.satisfies(runtimeVersion, range, { includePrerelease: true })`（`$DSH\node_modules\@deepseek-ai\dsh-app-boot\src\plugin-compatibility.ts:51-53`）；`engines.dsh` 存在时由它单独决定（同文件 `:57-60`）。
- 只读实测（用 DSH 安装自带的 `semver`）：
  ```
  0.2.2 in >=0.2.0-rc.2: true
  0.2.3-alpha.1 in >=0.2.0-rc.2: true
  0.2.3-alpha.2 in >=0.2.0-rc.2: true
  0.3.0-rc.4 in >=0.2.0-rc.2: true
  ```
  因此 0.2.0-rc.2 至 0.2.3-alpha.1 的宿主会通过安装/启动校验。

**为什么是问题 / 影响（由代码路径推导）**

1. 旧宿主（0.2.0-rc.2..0.2.3-alpha.1）满足 manifest 的 `engines.dsh`，安装或启动校验放行。
2. 插件激活只注入 `connection`、`tools`（`lib/index.js:60`），激活时不调用 `getAll`，所以宿主半边能加载；但第一次读取能力条时 `readToolSummary` 执行 `ctx.tools.getAll(...)` 得到 `TypeError: ctx.tools.getAll is not a function`，被 `lib/index.js:378-379` 的 `catch` 捕获为 `{ ok:false, error }`，工具/MCP 读数永久失败。
3. 0.18.15 及以前在这些版本使用 `schemas(agent)`（README:281、HANDOFF:11 均如此记录，版本基线亦为 0.2.x），对这些旧宿主原本可用。本次迁移使它们从“可用”变为“通过兼容检查但运行时失败”。
4. 仓库自身已把引擎范围当作契约维护：`browser-tab-lifecycle` 本次就把精确 `0.2.2-rc.5` 改成 `>=0.2.2-rc.5` 以接受 0.3.0-rc.4，并在 README 说明原声明会被拒绝（PLAN:26、browser README:91）。`dsh-ability-strip` 迁移了 API 却未同步声明，属于同类的兼容声明遗漏；这也与本任务“不得改变插件既有契约（除修复必需）”及“文档/索引必须与事实一致”冲突。
5. 本机当前为 0.3.0-rc.4，且插件保持禁用，所以本机功能不触发此问题；问题在 manifest/README 声明的旧宿主范围。修复前不应视为“兼容修复已完成”。

**建议修复（二选一）**

1. **最小、真实的声明修正（推荐）**：将 `engines.dsh` 下限提升到 `getAll()` 首次出现的版本（按指南为 `>=0.2.3-alpha.2`；同时确认插件其余用到的宿主 API 不要求更高版本），并同步 `README.md:237`、`:243` 与 HANDOFF 中相应的 engines 说明；重新打包并在安装副本中更新（若允许启用）。旧宿主此后会在安装/启动时得到明确的 `incompatible-version`，而不是静默读取失败。
2. **保留 0.2.0-rc.2 起兼容**：在宿主半边按能力探测降级（例如 `typeof ctx.tools.getAll === "function" ? ctx.tools.getAll(scope) : ctx.tools.schemas(scope)`），保留/恢复测试桩对旧路径的覆盖，并在 README 说明两种 API 在 PTC/根注册表语义上的差异。注意指南明确 `schemas()` 与 `getAll()` 不等价（PTC 根下 `getAll` 只有 `run_code`），跨版本行为差异需要如实写明。

## 非阻塞发现与建议

### N-1 文档把 `schemas()` 的移除时间写成 0.3.0，与所引用的官方指南（0.2.3-alpha.2）不一致

- **位置**：`dsh-ability-strip/README.md:281`（“0.3.0 移除了 `schemas()`（0.2.3-alpha.2 引导指南）”）；`COMMUNITY.md:34`（“当时的正确姿势是 `tools.schemas(agent)`，0.3.0 起为 `tools.getAll(agent)`”）与 `:106`（“0.3.0 起该 API 移除，改用 `getAll()`”）；`HANDOFF.md:11`（“当年是 `ctx.tools.schemas()`，0.3.0 起改为 `ctx.tools.getAll()`”）。而 PLAN:32 写的是“自 0.2.3-alpha.2 起被移除”。
- **证据**：所安装指南 `v0.2.3-alpha.2/tool-registry-roots/guide.zh.md:14,16,28` 表明移除与引入都发生在 0.2.3-alpha.2；0.3.0-rc.4 只是继续没有 `schemas()`。
- **建议**：统一写成“DSH 0.2.3-alpha.2 起移除 `schemas()`、改用 `getAll()`；0.3.0-rc.4 沿此现状”，与 B-1 的引擎下限一致。说“0.3.0 下 `schemas()` 不存在”是对的；说“0.3.0 移除了它”版本归属不准确。
- 不阻塞（概念上不影响 0.3.0 上的运行），但属于本次改动的文档事实问题，最好随 B-1 一并订正。

### N-2 ability-strip HANDOFF 资产地图哈希/版本是旧快照，本次改了描述行却未同步

- **位置**：`dsh-ability-strip/HANDOFF.md:26`（表头“迁移时点快照”）、`:30`（“哈希与字节数是机器无关的证据，可直接用于任意机器的核对”）、`:34-37`（本次 diff 修改了 `lib\index.js`、`cordis.patch.yml` 两行的说明，但哈希列未动；`package.json` 行仍写“版本 0.4.0”）。
- **只读实测当前 SHA-256 前 16 位与表中值**：

  | 文件 | 当前源码 | HANDOFF 表中 |
  |---|---|---|
  | `lib/index.js` | `14CD775D71E5EF0B` | `E3E8BDD6FBB46C92` |
  | `lib/client.js` | `9F62FC69C103C4CD` | `8E532A4D8C8E355D` |
  | `cordis.patch.yml` | `1B9890470B207E1F` | `6053C78AEE545759` |
  | `package.json` | `0A23E873F298FEE0` | `C1436709097B796B` |

- 说明：该表在本次改动前就已过期（`git show HEAD:` 内容算出的哈希也与表中不符），不是本次引入；但本次把其中两行说明改成当前 API 描述，使“旧快照哈希 + 新描述”混在同一行。`HANDOFF.md:18` 的“安装副本与源一致”经核对成立（`lib/index.js`、`lib/client.js`、`cordis.patch.yml` 字节一致；`package.json` 归一换行后仅 `files`/`scripts` 顺序不同，字段/值相同）。
- **建议**：要么按当前文件刷新整张资产表（同时更新“版本 0.4.0”等旧值），要么整表保留为历史快照、撤回其中的当前 API 描述并明确不可用于当前核对。非阻塞。

### N-3 测试/检查脚本注释未同步（低）

- `dsh-turn-stats/test/registry.test.mjs:20-22` 头部注释仍称 registry “只碰 `header`、`inheritedEventCount`、`seq`、`snapshotEvents` 和 `eventAt`”；本次新增的 `.test.mjs:55-71` 已依赖 `readonlyView()` 及其视图的 `getState/getStates`，注释已不完整，建议更新以免后来者按旧契约改 fake。
- `dsh-drift-watch/test/host-packages.mjs:35-38` 注释仍说“the other two are used by the real-Session counting case”，实际 `HOST_MODULES` 已增至 5 个；`dsh-turn-stats/test/host-packages.mjs:39-40` 注释称列表是“Bare specifiers `lib/index.js` imports from the host”，但新增的 `@deepseek-ai/dsh-session-data`（以及原有的 `cordis`、`dsh-session-projection`）是测试脚手架，并非 `lib/index.js` 的 import。
- `dsh-ability-strip/scripts/check-render.mjs:2087` 注释仍写“The host reads `tools.schemas(agent)`”（该文件本次未改，但已过期）。
- 均为注释问题，不影响行为。

### N-4 drift-watch 的“真实 SessionStore”用例绕过了 `SessionStore.prepare()`（低，测试保真度）

- **位置**：`dsh-drift-watch/test/host.test.mjs:627-631` 直接 `Session.fromData(data, { mode: "create" })`，再 `root.sessions.enter(session)`、`root.sessions.announce(session)`。
- 0.3.0 的 store-owned 创建路径是 `SessionStore.prepare(data, { mode: "create" })`（`$DSH\node_modules\@deepseek-ai\dsh-session-store\src\index.ts:656-662`，随后 `enter` :664、`announce` :711），它会带上 store 的 `messageProjections`。当前测试没有注册任何 projection，且 90 条 `assistant/message`、`deriveMessages()` 与计数断言均不依赖 projection，因此**不构成错误**，原断言仍能真实检验 `Session.append` → `session/event` → 插件计数的链路。
- 建议：改用 `root.sessions.prepare(data, { mode: "create" })` 以更贴近真实装配，或在注释说明直接走 `Session.fromData` 的理由。

### N-5 browser-tab-lifecycle 的 rename 重试是固定约 250ms 的启发式窗口（残余风险，非阻塞）

- 实现：`browser-tab-lifecycle/index.js:13-19`（`RENAME_RETRY_LIMIT = 50`、`RENAME_RETRY_DELAY_MS = 5`）与 `:91-103`。失败码限定 `EPERM/EACCES/EBUSY`；每次失败后等待 5ms，最多 50 次重试（初始尝试 + 50 次重试 = 最多 51 次尝试，约 250ms 等待）；重试期间 `isCurrent()` 失效则删除临时文件并返回 `false`；窗口耗尽仍抛出原错误，`sweep()` 记录安全错误码并跳过本次 sweep（README:49 已如实说明）。
- 这是对真实生产缺陷的修复，不是单纯让测试变绿：修复前，Windows 并发读者短暂持有目标文件即导致 `rename` 失败，`sweep()` 在刷新权威快照处直接 `return`（`index.js:265-272`），连 sweeper 都不启动；新实现保留原子替换语义（不原地改写）并重试同一次 rename。
- 残余风险（推断）：若读者持续持有目标文件超过约 250ms，发布仍会失败并跳过 sweep（与修复前相同结果）；且该重试对所有平台生效，非 Windows 的永久 `EPERM/EACCES` 会额外延迟约 250ms 才报错。并发测试对它只是概率性覆盖，没有确定性断言重试次数/窗口。以上已在 README 边界内说明，不作为阻塞项。

## 已核实的关键事实

### F-1 dsh-ability-strip 的 tools API 迁移本体正确

- 0.3.0-rc.4 的 `ToolsService` 有 `get(scope?)`、`getAll(scope?)`，没有 `schemas()`：`$DSH\node_modules\@deepseek-ai\dsh-tools\src\index.ts:373-389`；`getAll` 返回 `readonly ToolDefinition[]`。
- `ToolDefinition extends ToolSchema`（`dsh-tools/src/contracts.ts:57`）；`ToolSchema` 含 `name`、`description`、`parameters`（`dsh-llm/src/types.ts:517-530`）。下游 `toolEntry`/`summarizeTools` 只读取这些字段，并对 `parameters` 做 JSON 序列化与只读遍历，不修改定义对象，因此传 `ToolDefinition[]` 与旧 schema 在字段层面兼容。
- README 新写的机制与源码一致：`AgentLoop.preStep` 每步调用 `ToolStep.capture(this.loopCtx.tools, this)`（`dsh-agent-loop/src/agent.ts:295`），`ToolStep.capture` 调用 `tools.getAll(agent)`（`dsh-tools/src/step.ts:30-32`）；PTC 根 `getAll()` 只返回 program entry（`dsh-tool-registry-ptc/src/index.ts:107-109`），与指南 `:14` 的“PTC 根下只有 `run_code`”吻合。`tools/change` 仍由 ToolsService 发出（`dsh-tools/src/index.ts:121`）。
- 宿主半边其余入口仍存在：`connection.fetch.register`（`dsh-client-connection/src/rpc.ts:146-172`，`ConnectionFetchRoute` 字段 `path/methods/requestBody/fetch` 与插件 `lib/index.js:560-597` 一致）、`agents.get`（`dsh-agent/src/index.ts:648`）。`lib/client.js` 本次仅注释改动。
- 测试桩：`scripts/check-host.mjs` 中可执行断言全部由 `schemas` 改为 `getAll`（计数、作用域、缓存失效、每会话隔离等原断言意图保持）；对 `dsh-plugins` 的 grep 未发现任何可执行代码还调用 `.schemas(`，仅余文档/历史叙述与 `check-render.mjs:2087` 的过期注释。
- 已知语义变化（事实，非缺陷）：指南 `:14` 明确“`ctx.tools` 上没有任何 API 能列出 PTC 根注册表的绑定”。迁移后 `getAll(agent)` 在 PTC 根下只统计 `run_code`，与旧 `schemas()` 的计数范围不同；README:29、:138 已如实写明，属于宿主移除旧 API 后的不可避免差异。

### F-2 dsh-turn-stats 的测试修复未掩盖被测代码

- 本次 diff 未修改 `dsh-turn-stats/lib/`，版本仍为 0.4.3；变化仅在 `test/registry.test.mjs` 与 `test/host-packages.mjs`。
- 0.3.0 真实实现：`SessionProjectionRegistry` 静态注入 `sessionData`（`$DSH\node_modules\@deepseek-ai\dsh-session-projection\src\index.ts:316`）；`register()` 内调用 `this.ctx.sessionData.register(definition)`（:451）；`snapshot()` 转 `getProjections()`（:588-590）；`getProjections()` 通过 `viewOf(session)` 取 `session.readonlyView()`（:280-282），再调用 `data.getState(key)`（:561-579）。
- `SessionDataService` 是抽象基类（`dsh-session-data/src/data.ts:385`；官方指南 v0.2.3-alpha.3 的 `session-data-package` 也说明“导出抽象的 `ctx.sessionData` 服务”），其基类实现包含 `register()`（:412）、`getState()`（:482）、`getStates()`（:492）以及 `session/event` 驱动的状态推进（`state.ts:218-257`）；`ReadonlySessionData.getState` 绑定其数据视图（`data-array.ts:40-45, 100-114`）。
- 测试 `registry.test.mjs` 新增 `new SessionDataService(ctx)`（:81）和返回稳定视图对象的 `readonlyView()`（:55-71），视图的 `getState/getStates` 转发到真实 `ctx.sessionData`。这与 `SessionProjectionRegistry`/`SessionDataService` 以视图对象（`WeakMap<ReadonlySessionData, ...>`）为键的约定一致，能真实驱动注册、状态推进、快照和变更通知；未代替或绕过 `lib/` 的 fold 逻辑。`SessionDataService` 的抽象 `createData/open` 在本用例不会被调用，因此测试用基类实例（而非完整持久化 provider）不影响本用例；若未来在此装配里调用 `create()`/`open()`，会因未实现抽象方法而失败，届时需换成具体 provider。
- 旧测试 header 的其余断言（wire 值与 fold 相等、变更通知只在状态变化时发出）未被削弱。

### F-3 dsh-drift-watch 的测试修复未掩盖被测代码

- 本次 diff 未修改 `dsh-drift-watch/lib/`，版本仍为 0.6.0；变化仅在测试。
- 只读探测已安装包导出名：`dsh-session-data/lib/index.js` 导出 `ArraySessionData`、`ReadonlyArraySessionData`、`SessionDataService`；`dsh-session-store/lib/index.js` 导出 `Session`、`SessionPreparation`、`SessionStore`、`validateSessionLog`；`dsh-session/lib/index.js` 导出 `buildSessionHeader`、`checkSessionLog` 等。
- 0.3.0 真实实现：`@deepseek-ai/dsh-session` 不再提供 `ctx.sessions`（其 `src/index.ts` 文件头说明“不提供 service：Session Store 插件提供 `ctx.sessions`”；官方指南 v0.2.3-alpha.3 `session-store-package` 记录拆包）；`SessionStore`/`Session` 在 `dsh-session-store/src/index.ts:211, 608`；`Session.fromData` 在 :250，`enter` 在 :664，`announce` 在 :711，`list()` 在 :789；`Session.append` 要求已 enter 且 announcement 完成（`publicationEntry` 在 :461-473）。
- 测试路径 `buildSessionHeader('real-session')` → `checkSessionLog(header.id, header, undefined, 0, 'snapshot')`（`dsh-session/src/validation.ts` 的签名与返回 `{header, inheritedEventCount, events}` 一致）→ `new ArraySessionData(log, root.sessionData)`（`data-array.ts:40-45`）→ `Session.fromData(data, {mode:'create'})` → `root.sessions.enter(session)` → `root.sessions.announce(session)`（`host.test.mjs:627-631`），随后追加 90 条 `assistant/message`（:634-647）。`enter`/`announce` 顺序满足 `Session.append` 的前置约束，事件通过 store 的 `emitCtx` 发出，插件在 `root` 上的 `session/event` 监听能收到；断言（:649-660：30/60/90 触发、`deriveMessages().length === 90`、请求携带完整当前投影、无 `class=internal` 警告）保持原意。
- 测试别名新增 `dsh-session-data`、`dsh-session-store`（`host-packages.mjs:40-46`），`host-loader.mjs` 只替换列出的裸 specifier，包内依赖由 Node 从其安装位置解析到同一模块文件；不会凭空造出与真实宿主不同的类实现。

### F-4 browser-tab-lifecycle 的引擎声明与 Windows 并发修复

- 版本/声明同步：`browser-tab-lifecycle/package.json:3` 为 `1.0.3`、`:23` 为 `"dsh": ">=0.2.2-rc.5"`；`test/index.test.js:780` 的清单断言同步；`README.md:3`、`HANDOFF.md:9` 同步。`dist/browser-tab-lifecycle-1.0.3.tgz` 存在，SHA-256 实测 `e73db7a92362d77422361ec02e3b30347b0828439b8332593140e1b614883bd5`，与 `HANDOFF.md:18` 一致。
- 引擎语义：宿主用 `semver.satisfies(..., { includePrerelease: true })`（`dsh-app-boot/src/plugin-compatibility.ts:51-53`）；只读实测：
  ```
  >=0.2.2-rc.5 => true   (runtime 0.3.0-rc.4)
  0.2.2-rc.5    => false  (runtime 0.3.0-rc.4)
  ```
  旧精确声明会被 0.3.0-rc.4 拒绝，新范围接受；与 README:91 描述一致。
- 超时链路静态可复现：`writeSnapshotAtomically` 的 `rename` 在 Windows 并发读者持有目标文件时抛 `EPERM/EACCES/EBUSY` → `sweep()` 的 `try/catch`（`index.js:265-272`）记录 `warn` 后 `return`，不执行 `runSweeper` → 测试 `waitFor(() => calls.length === index + 1, \`atomic publication ${index}\`)`（`test/index.test.js:573-577`，3s 超时）等待 `calls.length` 从 0 变 1，最终报 `timed out waiting for atomic publication 0`。新实现在 `index.js:91-103` 对同一 `rename` 重试，成功后才继续 sweep。
- 重试实现保持原子发布与既有取消契约：只在 `rename` 失败时重试，不原地写 live 文件；重试前已有 `isCurrent()` 检查，重试等待后再次检查，若实例失效则删除临时文件并返回 `false`；窗口耗尽后抛错，外层 `catch` 负责关闭句柄与删除临时文件；disposer 仍通过 `pendingWrite` 等到发布完成。既有“取消在 rename 之前”“已发起 rename 被 drain”的测试路径未被绕开。
- 测试改动仅：`makeTempDir` 的清理 `rm(..., { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })`（`test/index.test.js:22`；只读验证 `fs.promises.rm` 接受该组选项）与清单断言 `:780`。并发测试本身（`test/index.test.js:546-583`）未放宽，因此不是“测试变松掩盖问题”。
- 本机四个 profile 均未安装 `browser-tab-lifecycle`（只读实测 `acp`、`headless`、`sdk`、`web` 的 `node_modules/browser-tab-lifecycle/package.json` 均不存在）；README:92 的 1.0.2 实测是历史记录。1.0.3 的真实使用机生效未验证。

### F-5 版本号 / 安装状态 / 文档索引核对

- `web` profile：`dsh-ability-strip` 安装版本 0.18.16；依赖为 `file:.../dist/dsh-ability-strip-0.18.16.tgz`；`dsh.profile.bundles` 不含 `dsh-ability-strip`（禁用）。与根 `README.md:41`、`HANDOFF.md:18`、PLAN 的“已装 0.18.16 且禁用”一致。`dist/dsh-ability-strip-0.18.16.tgz` 存在。
- 安装副本与源码：`lib/index.js`、`lib/client.js`、`cordis.patch.yml` 的 SHA-256 相同；`package.json` 归一换行后仅 `files`/`scripts` 两段顺序不同，字段与值相同（HANDOFF:18 的“一致”成立）。安装副本 README 与源码可能不同（HANDOFF:50 有历史说明）。
- 根 README 的源码版本列：`dsh-ability-strip` 0.18.16、`browser-tab-lifecycle` 1.0.3，与各自 `package.json` 一致（`check-all.mjs` 的索引规则要求这一列匹配，静态核对通过；未运行脚本）。根 README:48 的“已装 1.0.2”在本机无法核对（本机未装）；按该仓库 `check-all` 对“本机未装”的处理（出声提示、不判红）与多机同步约定，不能据此判错；是否仍是使用机的实测值由作者/用户确认。
- `git -C dsh-plugins diff --check` 退出码 0（无空白错误）；`git status --short` 仅包含本次的 18 个修改文件与未跟踪的 `docs/upgrade-0.3.0/`（评审另新增本文件）。
- 未独立验证/未决项：测试与门禁未复跑（见评审信息）；`dsh-ability-strip` 启用后的真实宿主读数未验证（插件保持禁用，符合 PLAN:45）；`browser-tab-lifecycle` 1.0.3 在使用机的实机生效未验证；`dsh-ability-strip` 客户端侧其他 Remote（`skills/list`、`pluginInventory/list`、`pluginManager/listBundles`）未在 0.3.0-rc.4 逐项核对（不属本次四条改动，且插件禁用）。

## 总结

- **结论：FAIL**（1 条阻塞：B-1；无其他具有充分证据的正确性问题）。
- 四条问题中 #1、#2、#3 的修复经静态核查成立；#4 迁移本体成立，但需按 B-1 修正 `engines.dsh` 与支持范围文档（或做跨版本 API 兼容），并把 N-1 的移除版本表述一并订正。
- B-1 修复后可复核；其余 N-1 至 N-5 为非阻塞建议。
