# DSH 0.3.0-rc.4 兼容修复第二轮独立评审（2026-12-22）

## 评审信息

- **评审人**：upgrade-fix-reviewer（独立评审，未参与实现）。
- **对象**：`dsh-plugins` 仓库（分支 `main`，HEAD `f097150`）当前未提交改动与未跟踪的 `docs/upgrade-0.3.0/`。首轮评审 `REVIEWS/code-review-2026-12-22.md` 保留不改，本文件为复审记录。
- **本轮用户收窄后的范围**：只处理本机 `web` profile 实际在用的插件——已启用的 `dsh-turn-stats`，以及已装但禁用、用户要求修 0.3.0 兼容的 `dsh-ability-strip`；本机未安装的 `browser-tab-lifecycle`、`dsh-drift-watch` 的改动已还原，新建的 `browser-tab-lifecycle` tgz 已删除。
- **方法**：只读查看 `git -C dsh-plugins status --short`、`git diff HEAD`（含 `--name-only`、`--check`）、`docs/upgrade-0.3.0/PLAN-2026-12-22.md`、当前 `dsh-ability-strip`/`dsh-turn-stats` 源码与文档、profile 安装副本与 dist 产物，并对照已安装 DSH 0.3.0-rc.4 源码核实引擎判定语义。另用只读命令实测 semver、文件哈希与 profile/install 状态。
- **未复跑测试/门禁**：沿用静态评审方式（测试结果不作为正确性依据），且本轮只允许写本评审文件。作者在 PLAN 中声称的 `check-all`、四门禁、`verify-pack`、turn-stats 3 例结果未独立复现；`PLAN` 也如实说明 `browser-tab-lifecycle`、`dsh-drift-watch` 因不在范围、测试保持原样会在本机 `check-all` 中报 FAIL。

## 结论

**PASS**。

首轮唯一阻塞项 **B-1 已闭环**：`dsh-ability-strip` 的 `engines.dsh` 已从 `>=0.2.0-rc.2` 提到 `>=0.3.0-rc.4`，旧宿主会被宿主引擎校验明确拒绝，不再出现“通过兼容校验、运行时才发现 `getAll` 不存在”；同时版本号、README/HANDOFF/COMMUNITY/check-render 注释、包产物、profile 安装副本与 PLAN 已同步。范围符合本轮用户要求（只动了 `dsh-ability-strip`、`dsh-turn-stats/test/`、根 README 的 ability-strip 行与升级文档）。未发现新的功能性/阻塞问题；下文列 2 条非阻塞文档精确性建议。

## B-1 复核依据（逐项）

### 1. 声明本身已改，且与已安装宿主语义一致

- `dsh-plugins/dsh-ability-strip/package.json:3` 版本为 `0.18.17`，`:18` 为 `"dsh": ">=0.3.0-rc.4"`。
- 宿主兼容判定仍为 `semver.satisfies(runtimeVersion, range, { includePrerelease: true })`，且 `engines.dsh` 存在时单独决定（已装 `$DSH\node_modules\@deepseek-ai\dsh-app-boot\src\plugin-compatibility.ts:51-60`；`$DSH` = `D:\Program\mise\data\installs\node\24.24.0\node_modules\@deepseek-ai\dsh`，运行版本 `0.3.0-rc.4`）。
- 只读实测（用宿主安装自带的 `semver`）：
  ```
  0.2.2            in >=0.3.0-rc.4: false
  0.2.3-alpha.2    in >=0.3.0-rc.4: false
  0.3.0-rc.3       in >=0.3.0-rc.4: false
  0.3.0-rc.4       in >=0.3.0-rc.4: true
  0.3.0-rc.5       in >=0.3.0-rc.4: true
  0.3.0            in >=0.3.0-rc.4: true
  0.4.0-rc.1       in >=0.3.0-rc.4: true
  ```
  即 0.3.0-rc.4 及之后的预发布/正式版本可通过，旧宿主（含提供了 `getAll` 但未验证的 0.2.3-alpha.2..0.3.0-rc.3）会被引擎拒绝；与“只把已验证的 0.3.0-rc.4 当最低版本”的决策一致。
- 首轮 B-1 的反面条件已消除：不再存在“声明范围覆盖 `getAll` 不存在的宿主”的情形。`getAll` 的引入版本仍是 0.2.3-alpha.2（升级指南 `v0.2.3-alpha.2/tool-registry-roots`，0.3.0-rc.4 的 `ToolsService` 提供 `getAll`、无 `schemas`），但本包声明从 0.3.0-rc.4 起，故旧宿主在安装/启动前即被拒绝。

### 2. 安装副本、产物、版本号已同步（只读实测）

- `web` profile 的 `node_modules/dsh-ability-strip/package.json`：`version=0.18.17`，`engines={"dsh":">=0.3.0-rc.4"}`。
- profile `package.json` 的依赖：`file:.../dsh-plugins/dsh-ability-strip/dist/dsh-ability-strip-0.18.17.tgz`；`dsh.profile.bundles` 不含 `dsh-ability-strip`（仍禁用）；安装目录 `LinkType` 为空（普通目录）。
- `dist/dsh-ability-strip-0.18.17.tgz` 存在（120825 B，2026-12-22 16:33），`dist/dsh-ability-strip-0.18.16.tgz` 为中间产物（PLAN 已说明）；`dist/` 不入 git。
- 安装副本与源码逐文件比对：`lib/index.js`、`lib/client.js`、`cordis.patch.yml`、`README.md`、`scripts/` 下 6 个文件全部 SHA-256 相同；仅 `package.json` 字节不同（pnpm 打包重排了 `files`/`scripts` 键顺序），逐字段比对无差异（与项目自身 `verify-pack` 对 `package.json` 按值比较的规则一致，README:272）。
- 源码哈希：`lib/index.js` = `14CD775D71E5EF0B`、`lib/client.js` = `9F62FC69C103C4CD`、`cordis.patch.yml` = `1B9890470B207E1F`、`package.json` = `DB306C537A8C966F`；安装副本与之一致（package.json 按值一致）。
- 根 `README.md:41`：源码版本 `0.18.17`、已装版本 **0.18.17**，与上述实测一致；根 README 的 browser-tab-lifecycle 行未变（仍为 `1.0.2`），diff 只含 ability-strip 行。

### 3. 文档与测试桩同步

- `dsh-ability-strip/README.md:237`：环境要求改为 DSH `>=0.3.0-rc.4`；`:243` 的匹配说明改为 `>=0.3.0-rc.4`；`:281` 新增 0.18.17 条目，写明升级指南 `v0.2.3-alpha.2` 的 `tool-registry-roots` 条目已说明 `schemas()` 移除、改用 `getAll()`，`engines.dsh` 提到 `>=0.3.0-rc.4`。
- `HANDOFF.md:18-19`：当前状态为 0.18.17、engines `>=0.3.0-rc.4`；`:11` 把历史叙述标为升级指南 v0.2.3-alpha.2 的变更；`:143` 的兼容边界清单改为 `ctx.tools.getAll()`。
- `COMMUNITY.md:34,106`：原先“0.3.0 起移除/改用”的说法改为引用升级指南 `v0.2.3-alpha.2` 的 `tool-registry-roots` 条目，与官方指南一致。
- `scripts/check-render.mjs:2087` 注释由 `tools.schemas(agent)` 改为 `tools.getAll(agent)`（本次 diff 中该文件仅此一行改动）。
- `scripts/check-host.mjs` 中可执行桩全部由 `schemas` 改为 `getAll`，计数/作用域/缓存断言意图保持；`lib/index.js:362` 的调用与已装 0.3.0-rc.4 的 `ctx.tools.getAll(scope?)` 一致（`$DSH\node_modules\@deepseek-ai\dsh-tools\src\index.ts:387`），README 关于 AgentLoop 每步取工具集的说明也有源码依据（`dsh-agent-loop/src/agent.ts:295`、`dsh-tools/src/step.ts:30-32`）。
- 旧引擎范围 `0.2.0-rc.2` 在 ability-strip 当前陈述中已无残留：只余 HANDOFF §3 历史快照表 `:37`（该表已由 `:30` 明确标为迁移时点历史快照）、README `:281` 与 PLAN 的历史变更说明。`COMMUNITY.md` 里 `v0.2.3-alpha.2` 的表述与指南一致。
- `HANDOFF.md:30` 已明确“下表是迁移时点的历史快照，不可用于核对当前源码”；本次 diff 未再改动表中当前 API 描述（表内已恢复为旧 `schemas()` 描述，未与当前实现混写）。
- PLAN 基准已更新：范围仅列 turn-stats 与 ability-strip；engines/0.18.17/历史资产表/范围还原/验证结果（含 `check-all` 对未安装插件 FAIL 的预期噪音）均与当前工作区一致。

### 4. turn-stats 测试装配（本轮唯一其他在用插件改动）

- `git diff HEAD --name-only` 显示 `dsh-turn-stats` 下只有 `test/host-packages.mjs`、`test/registry.test.mjs` 改动，`lib/` 与版本 0.4.3 未动；与首轮核实结论一致（0.3.0 `SessionProjectionRegistry` 需 `sessionData`，状态按 `session.readonlyView()` 视图键读取；测试注入真实 `SessionDataService` 并让 fake session 提供稳定视图转发）。
- 首轮非阻塞建议已落实：`test/registry.test.mjs:20-24` 的头部注释补充了 `readonlyView()` 及其 `getState/getStates`；`test/host-packages.mjs:39` 注释已从“lib/index.js imports”改为“plugin runtime imports plus test scaffolding”。
- 测试仍未复跑；作者 PLAN 声称 registry 3 例 PASS、四门禁/verify-pack PASS，本次仅确认代码/文档/产物事实，不以其作为正确性证明。

## 范围核对

- `git -C dsh-plugins status --short` 当前只有：根 `README.md`；`dsh-ability-strip/` 下 9 个文件（`lib/index.js`、`lib/client.js`、`cordis.patch.yml`、`scripts/check-host.mjs`、`scripts/check-render.mjs`、`package.json`、`README.md`、`HANDOFF.md`、`COMMUNITY.md`）；`dsh-turn-stats/test/host-packages.mjs`、`test/registry.test.mjs`；未跟踪 `docs/upgrade-0.3.0/`。没有其它插件或 profile 文件在 git 工作区中被改动（profile 变更在仓库之外，属用户授权的安装动作）。
- `browser-tab-lifecycle` 与 `dsh-drift-watch` 的修改文件相对 HEAD 均为 clean；根 README 的 browser-tab-lifecycle 行未变；`browser-tab-lifecycle/dist` 目录已不存在（新建的 1.0.3 tgz 已删）。`dsh-drift-watch` 测试已回到 HEAD。
- 本轮用户明确排除本机未安装的插件；PLAN 承认这些被还原的测试在 0.3.0-rc.4 下会在 `check-all` 中失败（预期噪音），但这属于用户选定范围的后果，不是本轮引入的回归。`dsh-ability-strip` 虽在本机禁用，但用户要求修其 0.3.0 兼容（仍保持禁用），属于本轮范围。
- `git -C dsh-plugins diff --check` 退出码 0；仅有 git 关于 `dsh-ability-strip/lib/index.js` CRLF 的既存提示。

## 非阻塞发现/建议

### N-1（低，文档精确性）README 把“本包声明下限”写成“宿主从 0.3.0-rc.4 起才提供 `getAll()`”

- **位置**：`dsh-ability-strip/README.md:237`：“DSH `>=0.3.0-rc.4`（……0.3.0-rc.4 起宿主提供 `ctx.tools.getAll()`，旧宿主会被引擎校验拒绝）”。
- **事实**：按官方指南 `v0.2.3-alpha.2/tool-registry-roots`，`getAll()` 自 DSH 0.2.3-alpha.2 就已引入；`0.3.0-rc.4` 只是本包选择并验证的最低版本，不是 `getAll()` 的起始版本。同一文件 `:281` 也写的是“升级指南 v0.2.3-alpha.2 的条目说明 `schemas()` 已移除、改用 `getAll()`”，两处放在一起会显得矛盾。
- **建议**：改为“本包只在 DSH 0.3.0-rc.4 上验证过（`getAll()` 自 0.2.3-alpha.2 起提供），因此 `engines.dsh` 下限取 `>=0.3.0-rc.4`；未验证的旧宿主会被引擎校验拒绝”。仅为措辞订正，不影响 B-1 的修复结论。

### N-2（低，文档一致性）HANDOFF §3 的历史快照说明只覆盖表格，“运行副本/profile 登记”仍以现在时写旧事实

- **位置**：`dsh-ability-strip/HANDOFF.md:30` 的新说明是“**下表**是迁移时点的历史快照……当前状态以第 2 节与仓库源码/package.json 为准”；但同一 §3 下方的 `:45-56` 仍写：
  - `:50` “`README.md` 是打包时的**英文旧版**……有意不同步”——实测安装副本 `README.md` 与源码 `README.md` 的 SHA-256 相同（当前为 0.18.17 包，10 个非 `package.json` 文件全部与源码一致，包括 README 与 `scripts/`）。该句现为假。
  - `:55` “依赖指向 `file:<本仓库路径>\dist\dsh-ability-strip-0.3.0.tgz`；`dsh.profile.bundles` 含本包名”——当前依赖是 `...dist/dsh-ability-strip-0.18.17.tgz`，且 `bundles` 不含该包（禁用中），与 §2 `:18-21` 矛盾。
  - 另 `:21` “安装副本与源码内容一致（按换行归一比对）”：按字节/换行归一后 `package.json` 因 pnpm 重排 `files`/`scripts` 键顺序并不逐字节一致，按字段值才一致（`verify-pack` 自身对 `package.json` 按值比较，README:272）。
- **说明**：这些行不是本轮新写的（本轮只改了 `:30` 的说明与表格定位），属于历史遗留；但本轮把 §3 明确定位为“迁移时点快照”，应将适用范围说全或同步更新，否则读者按新说明仍会在 §3 读到与当前状态相反的事实。
- **建议**：把 `:30` 的说明扩为“本节（含下方运行副本/profile 登记条目）是迁移时点快照”，或直接把 `:49-56` 更新为 0.18.17/禁用现状。文档级，不影响运行。

## 已核实的关键事实汇总

- B-1 已闭环：`engines.dsh >=0.3.0-rc.4` 在宿主 `includePrerelease` 语义下接受 0.3.0-rc.4 及之后版本、拒绝 0.2.x/0.3.0-rc.3；安装副本、profile 依赖、dist tgz、根 README/插件 README/HANDOFF 的版本与状态一致（0.18.17，web profile 已装且禁用）。
- 范围符合用户要求：仅 `dsh-ability-strip`、`dsh-turn-stats/test/`、根 README ability-strip 行与 `docs/upgrade-0.3.0/`；`browser-tab-lifecycle` 与 `dsh-drift-watch` 全部还原，`browser-tab-lifecycle` 新 tgz 与 dist 已删除。
- 首轮其它非阻塞建议（N-1 移除版本表述、N-2 资产表定位、N-3 turn-stats 注释、check-render 注释）已落实；剩余为上述 N-1/N-2 两条文档措辞/旧段落问题。
- 未独立验证项（与首轮相同）：测试/门禁/verify-pack 未复跑（作者声明）；`dsh-ability-strip` 启用后的真实宿主读数未验证（插件保持禁用，符合用户决定）；`dsh-turn-stats` 的 DOM/实机验证未验证（PLAN 未声称）；旧宿主上 `browser-tab-lifecycle`/`dsh-drift-watch` 的 0.3.0 失败按本轮范围保留，不属于本轮交付。
