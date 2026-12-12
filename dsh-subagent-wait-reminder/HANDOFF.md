# HANDOFF：dsh-subagent-wait-reminder 交接文档

> 交接目标：读完本文 + [README.md](README.md) + 三份评审档案，接手者应当能在**不问任何历史问题**的前提下维护、升级、回滚本插件。
> 本文写于 2026-11-03，快照基线：dsh `0.2.1-rc.5`、pnpm `12.9.1`、Windows、profile `web`。

## 1. 这是什么，为什么存在

**一句话**：dsh 宿主侧插件。主 agent 查询子智能体状态（`list_agents`）或调用等待工具（`wait_agent`）之后，在该 agent 的下一个 step 边界注入一条**一句话**的 system-reminder：`不要反复查询子智能体状态，完成通知会自动送达；要中止就用 interrupt_agent。`（查看）/ `不要反复调用 wait_agent，完成通知会自动送达。`（等待）。两处各有开关（`poll` / `wait`），值只有一处：代码里的 `SWITCHES`（`poll: false`、`wait: true`）。插件不导出 `Config`，没有任何配置通道，patch 与 profile 都覆盖不了——改值只能改代码发版。另注册模型可见工具 `interrupt_agent`（0.2.0 起）。**派发（`subagent` / `subagent_fork`）不注入**——0.2.3 起收窄范围，见 §5 教训二。

**问题起源**（用户观察到的真实病灶）：agent 派发 subagent 后反复调用 `list_agents` 轮询，每次都要用户喊停才停；后来模型改用反复调用 `wait_agent` 把会话挂起。三层根因，全部在 DSH 运行时源码里定位到可 grep 的语义锚点（见 [README.md](README.md)「机制」一节；按仓库规约那张表只写查法不写行号）：

1. 派发工具返回文本只有 `started subagent <id>`——决策点上没有任何「接下来该做什么」的指引；
2. 防轮询的唯一语句写在 `list_agents` 工具自己的 description 里（"there is no need to keep checking"），模型读到它时已经决定要查了，且 "no need" 是许可语气不是禁止；
3. 派发工具描述里的 "steer it while running" 把运行期监视合法化。

**方案**（用户提出并拍板）：不靠再喊一遍「不要轮询」，而是在决策点注入声明。完成通知机制本身可靠（实测证实：子智能体结束必通知），所以只要让模型在派发后的第一次请求里读到「通知必达、无需查询」，轮询的诱因就消除了。

**已证实的效果**：三类真实场景实测全过（单发/重启冷载/一步扇出 3 个），详见 [README.md](README.md)「生产验证记录」。

## 2. 当前状态快照

| 项 | 状态 |
|---|---|
| 安装 | `web` profile。本文不记版本号，现查：`dsh plugin --profile web why dsh-subagent-wait-reminder` |
| 装载 | 已进 `dsh.profile.bundles`，重启冷载实测有效 |
| 生产验证 | 提醒真机记录见 README「生产验证记录」（那批记录是 0.1.x 的时代，判据仍适用） |
| 静态评审 | 0.1.x：v1 FAIL → v2 PASS → v3 PASS（v3 覆盖可安装形态与 step 闩）。0.2.0：第一轮盲审**撤回**（设计前提被推翻，见 §8）；r4 盲审 **READY / 0 阻塞**，10 项 finding 全在文档层，已按其修订（F1 行号出处失效是作者失败） |
| 源码版本 | 0.2.6：开关值只在代码 `SWITCHES`（`poll: false` / `wait: true`），**无 `Config`、无配置通道**；`cordis.patch.yml` 只描述行；文案一句话；派发不注入。打包与安装状态现查 `dist\` 与 `dsh plugin why` |
| 自动化测试 | `pnpm check` 47 例全绿（提醒 33 + 中断 14）；变异验证提醒侧 5/5、中断侧 7/7 命中（§6）；r4 评审者另起 13 个变异体 **13/13 全杀**，覆盖面比自测宽。**跑测试要求本机装有 dsh**（取真 `defineTool`，首行会打印用了哪份安装） |
| 待办 | 无未闭合项。下一版若动代码：重冻结 §3 哈希 → 定向复审改动面 → `pnpm pack`（不覆盖旧 tgz）→ 安装（走 `plugin_manager` 的 `remove_bundle` + `install_bundle`，见 §8 的 0.2.1 条目）→ 真机验收 |

## 3. 资产地图（哈希为 SHA256 前 16 位，交接时点快照）

### 开发源码（权威）：本仓库下的 `dsh-subagent-wait-reminder/` 目录

> 仓库 clone 位置随机器而异，本文不写死路径。哈希与字节数是机器无关的证据，可直接用于任意机器的核对。

| 文件 | 哈希 | 说明 |
|---|---|---|
| `lib\index.js` | `DD25AD5B424E8B9D` | **唯一可执行代码**（字节数现查 `Get-Item lib\index.js`，本文不记，记了就滞后）；运行时依赖缩回 `node:crypto` + 宿主提供的 `@deepseek-ai/dsh-tools`（optional peer；解析机制见 README「宿主包怎么解析」一节，可用下面的检查脚本复核）。0.1.x 那三轮评审的对象是 `878A22AB18B45554`（7268 B）；0.2.0 加 `inject` 与 `interrupt_agent` 注册（用宿主的 `defineTool`）；0.2.3 收窄到只认 `list_agents` / `wait_agent` 并压短文案；0.2.4 加开关；**0.2.6 删 `Config` 与 schemastery 依赖，开关只剩 `SWITCHES`**；0.2.7 handler 前置防御 + latch 时间兜底 + block 跳过 + interrupt 复检信号 |
| `cordis.patch.yml` | `A813DE7448235F72` | bundle patch（`- insert: [{id, name}]`），安装时由 dsh 自动登记。0.2.0–0.2.3 未改；0.2.4 曾带 `config: { poll: false, wait: true }`；**0.2.5 起恢复为纯行描述**，开关值只在 `lib/index.js` |
| `package.json` | `589AA78A55228A7A` | 含 `dsh.bundle.patch` 声明（必需，否则只装不加载）；`engines.dsh >=0.2.2-rc.5`（0.2.0 由 `>=0.2.1-rc.5` 收紧）；optional peer 与 dev 只剩 `@deepseek-ai/dsh-tools`（0.2.6 去掉 schemastery）；`check` / `test` 两个脚本。当前版本号现查文件，本文不抄 |
| `test\reminder.test.mjs` | `7FC0CF74F645B0F0` | 提醒侧 33 例（0.1.1 首建 25，0.1.2 加 wait 类到 32，0.2.3 删派发类与文本兜底后 24，0.2.4 加 5 例开关，0.2.7 加 4 例漂移加固），`node:test` + `node:assert`，零第三方依赖；0.2.0 起经 `test/host-packages.mjs` 取宿主模块，桩 context 补 `tools` / `subagents`。**不在 `files` 内** |
| `test\interrupt.test.mjs` | `BD53DC99A57E8341` | 0.2.0 新增：中断工具 14 例（形状与 `parameters.required`、注册失败不留监听器、两次服务调用与 authority 形状、缺参/错型/非对象全拒且服务零调用、服务侧失败冒泡、resolve 期间中止不发出 interrupt）。**不在 `files` 内** |
| `test\host-packages.mjs` | `1BF31128DDD9DC97` | 定位本机 dsh 安装，把 `@deepseek-ai/dsh-tools` 别名到其中的入口，测试因此跑**真** `defineTool`；定位不到即失败并打印查找路径与 `DSH_HOST_DIR` 用法。0.2.4 曾一并别名 schemastery，0.2.6 删 `Config` 后回到只别名这一个包。与 `dsh-read-img` 的同名文件同一机制——**改一处要想到另一处**。**不在 `files` 内** |
| `test\host-loader.mjs` | `B2E6F39CF019DB1F` | 上面那对别名用到的 resolver hook：只改这几个 bare specifier，其余解析原样交给 Node。**不在 `files` 内** |
| `scripts\check-runtime-resolution.mjs` | 不适用（验证工具，不进包） | 装载前提检查：`node scripts\check-runtime-resolution.mjs <dsh 安装根>` 算出 runtime resolution 表，判 `@deepseek-ai/dsh-tools` / `@deepseek-ai/cordis` 是否 `scope=installation`。退出码 0 成立 / 1 前提破了 / 2 用法或环境错。**升级 dsh 后先跑它再谈安装**；判据细节见 README「宿主包怎么解析」 |
| `PLAN-v0.2.0.md` | `CAF085CBCE8D012E` | 0.2.0 的规划、被否决方案与逐条出处；§3 三条前提的现状、§9 修订记录（含换实现与撤回一轮盲审的经过）。**不在 `files` 内** |
| `README.md` | `D50FDA30B88405C5` | 完整文档：机制表、开关、限制、边界、验证记录、故障排查 |
| `REVIEW-v1-FAIL.md` | `3585DB4BE0B3B6E1` | v1 评审：抓出静默 no-op（见 §5 教训一） |
| `REVIEW-v2-PASS.md` | `5427BDCDC82CB02A` | v2 评审：端到端闭合；裁决出扇出重复注入问题 |
| `REVIEW-v3-PASS.md` | `D948D1F8F435E1B9` | v3 评审：安装链路逐行核实 + step 闩 + 全回归 |
| `dist\*.tgz` | 见下 | 发布产物列表现查 `Get-ChildItem dist\`。**不得覆盖不得删除**（profile lockfile 记录 sha512，dependencies 引用绝对路径）。已登记的：0.1.0 `589D7BB0C41B8A56`，其余哈希现查 `Get-FileHash dist\*.tgz`。**一条必须记住的不一致**：`dsh-subagent-wait-reminder-0.2.0.tgz` 打包于 README 最后一轮修订之前，包内 `README.md` 与源码树已经不同（`lib/index.js`、`package.json`、`cordis.patch.yml` 当时逐字节一致，见 §8 的评审记录）。因为不能覆盖既有 tgz，将来真要安装就得按新版本号重打包并重跑一致性核对，别把那个 tgz 当成源码的当前投影 |

`REVIEW-*.md` 与本文（`HANDOFF.md`）是开发期档案，**不在 `package.json` 的 `files` 白名单内、不随包发布**。

> **2026-11-03 单仓库迁移注记**：插件目录已移入 `default-workspace\dsh-plugins\`，profile 已从新路径重新登记（相同字节重装）。上表哈希为**当前工作区快照**（已含 2026-11-09 的 0.1.1 更新，见下一条注记）；迁移当时 `lib\index.js`、`cordis.patch.yml`、`package.json` 均未动，`README.md` 与本文的路径/引用已更新。

> **2026-11-09 测试补齐（0.1.1）注记**：只新增测试与文档。`lib\index.js`（`878A22AB18B45554` / 7268 B）与 `cordis.patch.yml` **逐字节未改**；`package.json` 仅改版本号与 `scripts`，`README.md` 更新验证段，新增 `test\reminder.test.mjs`。测试**不在 `files` 白名单**（不进包，tarball 形态与 0.1.0 相同）。本次**未打包、未安装**，线上仍 0.1.0。

> **2026-11-30 第三类提醒（0.1.2）**：dsh 更新后 `wait_agent` 暴露给模型，用户观察到模型反复调用它把会话挂起；用户裁决保留工具、扩展本插件，按 `classify()` 新增 `wait` 一类（工具名 `wait_agent`），文案明确「完成通知与是否等待无关；避免反复调用；没独立工作就结束本轮」。**机制完全沿用**：同一条 `tools/post-execute`、同一套每 agent 每步闩、不新增事件、不拦截调用、不读 `timedOut`。用例 25 → 32；去掉 wait 检测的变异令 15 条断言红且退出码 1，还原后哈希逐字节一致。**纯 host 侧改动，按官方口径需重启 Host 才生效**；本轮未重启，生效待真机观察。

### 运行副本（只读）：`$DSH_HOME/profiles/web/node_modules/dsh-subagent-wait-reminder/`

> 默认 `$DSH_HOME` 为 `~/.dsh`；随机器而异，不写死。

- **2026-12-04 现查**：版本 0.1.2；`lib\index.js` = `DB9B27D4168C6894`、`package.json` = `271C84E4F2830827`、`README.md` = `E90FD47DBED31F0F`。
- **现在两边不一致是预期**：源码已 0.2.0 且未安装（§2 与 §3 的 2026-12-04 注记）。0.1.x 时代两边 `lib\index.js` 逐字节一致（`878A22AB18B45554`）——那条对照只对 0.1.x 的副本有意义，别再拿它对 0.2.0。
- `package.json` 经 `pnpm pack` 会规范化键序，源码与副本**字段与值一致即可**，别把键序差异当事故。
- 复查命令是通用写法（用 `$DSH_HOME` 与当前目录拼接，不含写死的本机路径），见 README「运行副本与源码的同步状态」。

### profile 登记（安装状态的事实记录处）

- `$DSH_HOME/profiles/web/package.json`：`dependencies` 中 `dsh-subagent-wait-reminder` 指向**本机** tgz 绝对路径（各机器不同）；`dsh.profile.bundles` 数组含本包名。
- 改动这两个记录的唯一合法途径是 `dsh plugin --profile web add/remove`，**禁止手工编辑**。

> **2026-12-04 中断工具（0.2.0）**（装没装现查 `dsh plugin --profile web why dsh-subagent-wait-reminder`）：本插件职责从「只注入提醒」扩为「提醒 + 注册 `interrupt_agent`」——dsh 自 v0.2.2-rc.1 起在自带组合里关掉该工具，官方唯一重开路径是整体重述 preset 声明（用户否决：维护地狱，见决策 0009 与 preset 注册表 README 的限制节）。动机、被否决方案与逐条出处见 `PLAN-v0.2.0.md` 和 README「中断工具」节。改动面：`lib/index.js` 加 `inject = ['tools','subagents']` 与工具注册（**用宿主的 defineTool**，注册排在挂监听器之前，失败即抛）；`package.json` 加 optional peer `@deepseek-ai/dsh-tools`、`engines.dsh` 收紧到 `>=0.2.2-rc.5`、两个测试脚本带 `--test-isolation=none`；两个测试套件都经 `test/host-packages.mjs` 取真宿主模块，提醒套件的桩 context 另补两个注入服务。**`cordis.patch.yml` 未改**，`files` 白名单未改（`test/`、`scripts/`、`PLAN-*.md` 不进包），装载形态与 0.1.2 相同。中途换过一次实现：前几版手写 definition + schema 基线，其前提「宿主包在宿主外解析不到、因此不可测」被 `dsh-read-img` 推翻（它正是这样 import 且在线上跑着），故改回宿主的 `defineTool`；被撤回的那轮盲审独立比对过，手写件与官方产物逐字等价——换法是为了不养第二份实现，不是说那份实现有错。当时哈希：`lib/index.js` `38B575EB95498400`（15172 B），其余文件的哈希见 §3 资产表（同一冻结时点）。**未验证项 P2/P3 见 PLAN §3，不得据此注记宣布生效。**$



## 4. 工作机制速览（细节与出处查法见 README「机制」表）

1. **检测**：`tools/post-execute` 瀑布，按 `exec.name` 分类（`list_agents` → poll；`wait_agent` → wait；**其余一律不注入**，包括派发 `subagent`/`subagent_fork`）。只看工具名，没有文本兜底（0.2.3 起）。`isError` 跳过（失败/被拒调用没有子智能体在跑）。
2. **注入**：`PostToolDecision.additionalContexts` 携带 user 消息 → 注册表合入结果 → 循环在 step 边界接收 → 进入下一次模型请求。文案一句话、≤120 字符，测试有上限断言。**开关**：值只有一处——`lib/index.js` 的 `SWITCHES`（`poll: false` / `wait: true`）。关掉的那一类直接返回下游决策：不注入、也不占闩。**没有 `Config` 导出、没有配置通道**（0.2.6 起）：`apply()` 的第二个参数只是测试接缝，生产路径上 cordis 无 schema 可校验，patch 与 profile 都传不进值——改开关等于改代码发版。这是需求方的硬要求（「不准耦合 dsh 的配置文件」）。
3. **去重**：`WeakMap<Agent, Set<action>>` 闩，一步内同类动作只注入 1 条（同一步查三次状态只提醒 1 次）；`agent/pre-step` 清闩——**pre-step 在这里只做状态重置，绝不用于检测**（原因见 §5）。
4. **中断（0.2.0）**：注册 `interrupt_agent` → `ctx.subagents.resolveName(caller, name, signal)` → `ctx.subagents.interrupt(id, { kind: 'ancestor', agent: caller })` → `{ accepted: true }`。鉴权、驻留、冷恢复全在服务里，本插件只是转发；服务报错原样冒泡成失败的工具调用。

## 5. 接手必读的教训（踩过的坑，成本已付）

### 教训一：事件载荷的类型声明是唯一可信依据（v1 FAIL，代价一整轮返工）

首版用 `agent/pre-step` 检测「上一步派发过 subagent」——**类型上不可能成立**：该事件载荷是 `messages: UserMessage[]`（查法：api-catalog grep `'agent/pre-step'` 取 signature），实参来自 `inbox.claim()` 的入站批次（查法：dsh-agent-loop grep `inbox.claim(`）；`tool-call` 块属 `AssistantMessage`、工具结果属 `role:'tool'`，两者都进不了这个数组。插件成了静默 no-op，所有下游逻辑（去重、兜底）一并落空。

更刺痛的是：证据当时就在手边——`dsh-tool-skill` 的 `invokedSkillNames` 里有 `if (message.source.kind !== "user") continue`，我读进了上下文却没推下去。评审抓出来后才修。

**接手者的铁律：写任何事件监听前，先查该事件载荷的类型声明（`dsh-tool-cordis/lib/types/api-catalog.js`），逐个确认要读的字段存在于该类型；只读类型确认过的字段。** 官方先例 `dsh-repeat-tool-reminder` 的分工（检测在 post-execute、pre-step 只识别真实用户输入）是现成模板。

### 教训二：提醒文案的两种歧义 + 后来的两条裁决（用户裁决，改措辞三次）

- 「结束通知会**自动到达**」会被读成「查询触发通知」——必须写成「系统会**主动**送达，**与是否查询无关**」；
- 对 `list_agents` 用「**避免**」而非「禁止」（产品决策）；
- 文案不得含会被 `list_agents` 实际返回值证伪的断言（如「查询不带来新信息」——它其实返回 status）。

改文案时保持这三条约束，需求方对措辞敏感。

> **2026-12-10 追加两条（同一位需求方，方向相反地收紧）**：
> 1. **每条提醒 ≤120 字符，只留「一个事实 + 一条指令」**。理由不是省 token，而是这条文本每次调用都会被塞进模型上下文——三句话里把同一件事（通知自动送达、与是否查询/等待无关）说两遍，还多一句「收到通知后再继续」，模型每次都要多读一遍。上限已写进 `test/reminder.test.mjs` 的 `MAX_REMINDER_LENGTH`，改文案别偷偷改回段落。
> 2. **派发（`subagent` / `subagent_fork`）不再注入**。需求方的判据是「本插件只为解决反复轮询」——启动子智能体不是轮询，每次委派塞一条提醒只是噪音。连带删掉了渲染文本兜底（`started subagent `），它本来只为派发服务。**`wait_agent` 一类按同一裁决保留**（那是需求方 0.1.2 亲眼看到的「用等待把会话挂起」，属同一类病灶）。
>
> 3. **「一句话」是字面意思**：删掉「有独立工作就继续做；没有就结束本轮」——需求方裁定「多此一举 / 婆婆妈妈」。提醒只说「要停的那件事」，不附带工作指引。同一轮还要求加开关（`SWITCHES.poll` / `SWITCHES.wait`）以便随时静音，`poll` 置 `false`。**教训**：这轮我先改文案再问批准，被明确批评——「先等我批准了再改」。措辞属需求方，改之前把候选原文发给他看，别在源码里先落地。
>
> 两条都属「范围与措辞归需求方」，不是实现可自行优化的项；有疑问先问，别擅自缩小或扩大注入面。

### 教训三：安装规约（用户纠偏，推翻过我的整个安装方案）

- **只从 tarball 安装**。目录/`link:` 安装 = 符号链接 = 源码即线上，且 `dsh-client-modules` 的路径缓存让坏形态重装都救不回；
- `dsh.bundle.patch` 是自动激活的前提：没有它，`dsh plugin add` 只登记依赖并打印 `declares no dsh.bundle` 警告，**插件永不加载**；
- 每次发布必须递增版本号（tarball 不可覆盖，lockfile 记 sha512）；`dist/` 不可删；
- **改了宿主半边代码 → 必须重启 Host 进程**（Loader 用普通 `import()`，同一 specifier 命中 Node ESM 缓存，`dsh-hmr` 只重组层不重新求值模块）。本插件纯 Host 侧，当年据此记为「每次发版都必须重启 Host 才生效」。**现行口径（2026-12-04 统一）：先按判据现查新代码是否已生效（拿只有新代码会产生的可观察输出作证），未生效才重启；重启 web profile 会带走正在跑的会话，不是免费动作。**也不涉及 `Ctrl+F5`。实测证据与判据见仓库根 `INSTALL.md` §4 与 [README](README.md)「安装」节。

完整规约见仓库根 `..\INSTALL.md`（[INSTALL.md](../INSTALL.md)，跨插件唯一权威：安装隔离 · 目录骨架 · 单仓库）。本插件的具体命令在 [README.md](README.md)「安装」节。

- **教训四（工具侧，2026-12-04）：变异脚本必须把还原写进 `finally`。** 一个「改坏→跑测试→还原」的自查脚本，中途任何异常都会让源码**停在变异态**；这次是 `spawnSync` 没拿到 stdout、`out.match` 抛 `TypeError`，脚本在还原之前崩溃，约一分钟后由后续测试出现 1 例失败才发现（还原后哈希回到 `991ECED4B97D1BF3` / 15579 B，逐字节一致）。要求：先把原文读进内存，`try` 里改与跑，`finally` 里无条件写回，结束时打印还原后的哈希并与基线比对，不一致就非零退出。顺带一条同批踩到的：**别用 shell 拼长文本做替换**——本机 PowerShell 在反引号、引号嵌套与换行上多次造成锚点未命中，而锚点未命中等于「什么都没改却以为改了」；改用 Node 脚本，并把锚点命中数打出来。

## 6. 维护手册

> **动手前先 `git pull`。** 这个仓库有多个会话、多台机器同时改同一个 `main`：push 被拒
> （`rejected (fetch first)`）是常态而不是意外。`fetch` → 看清差异 → `rebase` → 冲突取并集 →
> 双向验证 → 再推；**绝不 `--force`**。完整流程与判据见仓库根 `INSTALL.md` §16。

### 日常验证（改完任何东西后做一次）

1. `pnpm check`（= `node --check lib/index.js` + `node --test --test-isolation=none test/reminder.test.mjs test/interrupt.test.mjs`）→ exit 0，**37 个行为用例全绿**（提醒 24 + 中断 13）。两个脚本都带 `--test-isolation=none`：Windows 沙箱下 `node --test` 默认要为每个测试文件 spawn 子进程，实测 `spawn EPERM`；同进程跑法结果一致。
2. `pnpm test` → 只跑测试（调逻辑或改测试时用；显式文件名，Windows 下不依赖 shell 展开 glob）。
3. 宿主模块解析这一层：两个测试套件能跑，是因为 `test/host-packages.mjs` 把 `@deepseek-ai/dsh-tools` 别名到本机 dsh 安装里的入口。本机没装 dsh 时测试**失败**并打印查找路径与 `DSH_HOST_DIR` 用法（刻意不静默跳过）。插件在真宿主里能否解析是另一件事，即 P2，装完查启动日志。
4. 真实派发一个子智能体 → 派发结果后应紧跟一条 user 角色 `<system-reminder>`（内容即 README「作用」引文）。
5. 子智能体结束后应自动收到完成通知，全程不应有任何 `list_agents` 调用。

测试证明的是**插件自身逻辑**（分类、文本兜底、isError 跳过、step 闩、注入消息形状），**不覆盖**真实事件契约、真实 agent 生命周期与 session log 校验——那部分仍靠第 3、4 步和升级时的契约核对。

#### 测试是否真的有牙（变异验证，0.1.1 已做）

改坏一处机制 → 对应用例必须变红 → 还原后 `lib/index.js` 必须与改前**逐字节一致**（`878A22AB18B45554` / 7268 B）。已做的五条：去掉 step 闩（6 个用例红）、去掉 `result.isError` 跳过（4 个）、去掉文本兜底（2 个）、去掉 `agent/pre-step` 清闩（1 个）、去掉 `exec.agent` 守卫（2 个，报 `TypeError: Invalid value used as weak map key`）。改逻辑后照此自查，别只看“跑绿了”。

**中断工具侧（0.2.0，改用宿主 `defineTool` 之后重做，9/9 命中）**，还原后哈希与变异前逐字节一致（当前基线见 §3 的 `lib\index.js` 行；历史记录里的 `38B575EB95498400` 属于换用宿主 `defineTool` 之前的手写 definition 版，该实现已不在源码树里，**别再拿它比对**）：

| 改坏的机制 | 变红的用例数 |
|---|---|
| 参数 `agent` 不再必填（删掉 `required: true`） | 2（形状断言与缺参校验同时红） |
| 鉴权声明由 `ancestor` + 调用方改成 `{ kind: 'user' }` | 1 |
| 去掉「没有调用方 agent 就报错」守卫 | 1 |
| 工具注册整体不再执行 | 10 |
| 结果 schema 丢掉 `accepted` 必填 | 1（投影形状断言） |
| 参数文档写越界（改成「Any agent, including one in another session.」） | 1（描述语义断言，评审 N5 之后补） |
| 描述里删掉「已结束的目标是 accepted no-op」这句诚实信息 | 1（同上） |
| `render` 文案丢掉目标名 | 1 |
| 中断时用原始名而不是 `resolveName` 的返回值 | 1 |

变异用的脚本与还原用的基线副本留在 `.mut/v0.2.0-mutation/`，只对 `lib/index.js` 做单点替换、跑测试、按副本还原。现行评审快照的判据：`.mut\` 下**与实盘逐字节一致**的那一份（`SHA256SUMS.txt` 逐条校验通过即为现行）；哈希对不上就是过期快照，别拿它下结论。作废旧快照的原因记在 §7 变更时间线。

### 升级发版

```powershell
# 站在本插件目录里
# 1. 改代码 → package.json 递增版本号（如 0.1.1）
pnpm check
pnpm pack --pack-destination dist
tar -tzf dist\dsh-subagent-wait-reminder-0.1.1.tgz     # 应含 package/lib/index.js、package/cordis.patch.yml
dsh plugin --profile web add ./dist/dsh-subagent-wait-reminder-0.1.1.tgz
# 验证：dispatch 一次看提醒；LinkType 为空；dsh plugin --profile web why 有记录
```

### 回滚 / 卸载

- 回滚到旧版：`dsh plugin --profile web add ./dist/dsh-subagent-wait-reminder-<旧版本>.tgz`（站在插件目录里）。
- 彻底移除：`dsh plugin --profile web remove dsh-subagent-wait-reminder`。
- 不要改源码当回滚用——源码与运行副本无任何链接。

### 打包与安装副本怎么比才对

`pnpm pack` 会重写包内 `package.json`：2026-12-05 实测包内比源文件少一个尾部换行（1167 → 1166 B），**JSON 字段级差异为零**（`engines.dsh`、`peerDependencies`、`files` 逐字段相同）。所以判断「装上去的是不是过审的那份」，比的是 **`lib/index.js` 的哈希**（唯一可执行代码，也是安装副本判据），不是 `package.json` 的字节哈希；拿 manifest 字节比对会稳定误报「装错了」。要比 manifest 就 `JSON.parse` 后比字段。

另：本机沙箱里 **msys 的 `tar.exe` 不可用**（`couldn't create signal pipe, Win32 error 5`，与 `diff.exe` 同一类边界），列包内容/解包用 Node（`zlib.gunzipSync` + 512 字节 tar 头），或让 `dsh plugin` 自己解。

- 先跑装载前提检查（不启动 dsh、不写文件）：`node scripts\check-runtime-resolution.mjs <dsh 安装根>`。它判的是本插件唯一的外部硬依赖——宿主包的裸包名能否被 launcher 装在 Node 解析器上的拦截层回答。非 0 就停手，别去改代码。

### 升级 dsh 时必须复查的版本耦合点

本插件对以下运行时行为有版本耦合。**升级后逐条按查法验锚点**：命中且语义未变才算过；命中不到或语义变了，对应机制要重估，别只看测试绿（安装版本现查 `dsh --version`；机器上有多份全局安装时，以测试首行打印的那条路径为准，必要时比对两边文件哈希）。

1. `tools/post-execute` 事件签名与 `PostToolDecision.additionalContexts` 仍存在：`dsh-tool-cordis/lib/types/api-catalog.js` grep `'tools/post-execute'`、grep `PostToolDecision`；
2. `additionalContexts` 合并进结果并到达 step 边界：`dsh-tools/lib/pipeline.js` grep `decisionContexts`；`dsh-agent-loop/lib/index.js` grep `inbox.splice("next-step"`；
3. `user/message` 落盘校验仍接受自定义 `source.kind`：**本轮未能定位到锚点**（原 0.2.1-rc.5 行号已删；在 `dsh-session/lib` 里 grep `source.kind` / `sourceKind` 为 0 命中），**勿据此行事**——要用这条时自己重新定位落盘校验处，别照抄旧行号，也别为了补文档写一个没核过的锚点；
4. 派发工具返回文本仍是 `started subagent `（文本兜底依赖它）：在 `dsh-tool-subagent` 包里 grep `started subagent`；
5. 派发工具默认名仍是 `subagent`、`list_agents` 未改名：`dsh-tool-subagent-control/lib/index.js` grep `list_agents`（`subagent_fork` 来自 web preset 的 `toolName` 配置，改 preset 需同步 `DISPATCH_TOOLS`）。
## 7. 已知限制与扩展点

| 项 | 说明 | 扩展方向 |
|---|---|---|
| 后台 job 轮询不覆盖 | `pwsh run_in_background`/`job_output` 是另一条循环，防轮询只有系统提示层（与子智能体改造前同样弱点） | 观察到 job 轮询成瘾时，把对应工具名加进 `POLL_TOOLS` 并写专属文案 |
| per-agent 变体注册的工具名 | 按 agent 变体注册导致名字不同时不命中 | 同步更新 `DISPATCH_TOOLS`/`POLL_TOOLS` |
| `list_agents` 无改名兜底 | 名字硬编码（`dsh-tool-subagent-control` 中 `name: "list_agents"`，0.2.2-rc.1 实测仍在 `lib\index.js`），当前运行时无改名路径 | 若未来出现配置项，补对应检测 |
| 源码 README 超前于安装副本 | 收尾补文档所致，文档差异不影响行为 | 下次发版自然同步；急同步则重走发版流程 |
| 提醒只到「下一步」 | 提醒是轻推不是硬闸：模型仍可能无视它继续轮询（无运行时拦截） | 备选硬方案 `tools.guard` 直接拒 `list_agents`——被 v1 评审否决（与需求 5「不拦截任何调用」冲突）；若未来要硬闸，需先改需求 |

## 8. 历史与决策记录

| 时间 | 事件 | 决策/结果 |
|---|---|---|
| 2026-11-02 | 用户报告轮询病灶并要求定位工具设计问题 | 实测证实：通知机制可靠，缺口在决策点无提示；方案定为「派发后注入声明」 |
| 2026-11-02 | v1 静态评审 | **FAIL**（静默 no-op）→ 改 `tools/post-execute` 检测 |
| 2026-11-02 | 用户措辞裁决 | 「自动到达」改「系统主动送达、与查询无关」；「禁止」改「避免」 |
| 2026-11-02 | v2 静态评审 | **PASS**；裁决出扇出重复注入 → 加 step 闩（pre-step 仅清状态） |
| 2026-11-02 | 用户指正安装规约 | 推翻目录安装方案 → `dsh.bundle.patch` + tarball（结构改动：package.json、新增包内 cordis.patch.yml） |
| 2026-11-02 | v3 静态评审 | **PASS**（安装链路逐行核实 + step 闩 + 全回归）；采纳 3 处文档精度修正与 engines 收紧 |
| 2026-11-02 | 安装执行 | tarball 装入 web profile，登记形态验证通过 |
| 2026-11-02/03 | 生产验证 | 单发（热载/冷载）+ 扇出×3 三场景全过 |
| 2026-11-03 | 开发收尾 | README 补生产验证记录、故障排查、覆盖边界；本文交接 |
| 2026-11-03 | 单仓库迁移 | 目录移入 `dsh-plugins\`；profile 从新路径重新登记（相同字节重装，安装副本 `lib\index.js` 哈希仍为 `878A22AB18B45554`）；跨插件规约引用改为仓库根 `..\INSTALL.md` |
| 2026-11-04 | 文档归属纠正 | 规约收入仓库根 `INSTALL.md`；曾经抽出的插件级 `INSTALL.md` 撤销，命令并回 [README.md](README.md)「安装」节（同一主题不再两处维护） |
| 2026-11-09 | **dsh 升级兼容复核（0.2.1-rc.5 → 0.2.2-rc.1）** | **兼容，无需改代码**。功能证据：派发子智能体后立即收到本插件注入的 `<system-reminder>`，注入链路完整。契约核对：`tools/post-execute` 签名 `(exec, result, next)` 未变（api-catalog L5220）；`PostToolDecision.additionalContexts` 未变；`ToolExecutionInput.name`/`.agent`、`ToolExecutionSuccess.isError`/`.content` 未变；`started subagent ` 兜底文本未变（dsh-tool-subagent）；`list_agents` 工具名未变（`name: "list_agents"`）；官方 `dsh-repeat-tool-reminder` 仍用同一套 API。**文档漂移**：§6 曾引用 `dsh-tool-subagent-control/lib/types/list-agents.js`，该子路径已变为 `lib/index.js`（包与工具名均未变） |
| 2026-11-09 | **补齐行为测试（0.1.1）** | 新增 `test/reminder.test.mjs`（25 个用例，`node:test` + `node:assert`，零第三方依赖），`pnpm check` 升级为「语法检查 + 行为测试」，新增 `pnpm test`。**生产代码一行未改**：`apply(ctx)` 已是唯一接缝，测试用桩 context 直接驱动 `tools/post-execute` / `agent/pre-step` 监听器，无需导出内部函数。变异验证 5/5：去掉闩 / isError 跳过 / 文本兜底 / pre-step 清闩 / agent 守卫，各自让对应用例变红，还原后 `lib/index.js` 逐字节一致。**未打包、未安装**，线上仍 0.1.0；当时按 §5 教训三记为「必须重启 Host 才生效」——**该口径已于 2026-12-04 统一为「按判据现查是否生效，未生效才重启；重启 web profile 会带走正在跑的会话」**，见 §6 与 README「安装」节（本次 `lib` 未变，行为与 0.1.0 相同） |

| 2026-12-04 | **中断工具（0.2.0）实现换法 + 撤回一轮盲审** | 送审前复核 `dsh-read-img` 发现「宿主包在宿主之外解析不到、因此不可测」这条设计前提不成立 → 实现改用宿主 `defineTool`，测试经 `test/host-packages.mjs` 把 specifier 别名到已装的 dsh；手写 definition 与 `scripts/schema-baseline.mjs`（已删除） 失去对象（等价保护换成 `parameters.required` 与「缺参必须被拒」两条断言）。用例 44→45，中断侧变异自测 7/7。P1（global 层注册对 preset agent 可见）由推演转为已核实 |
| 2026-12-04 | **0.2.0-r4 独立盲审（未参与实现的评审者）** | **READY，0 阻塞**：四条硬性约束实测满足；鉴权在服务端（伪造 caller 不可能、跨树 Session id 受 `ancestors` 双验、`lead` 无路径可中断）；45 例复跑全绿，评审者自构 13 个变异体 **13/13 全杀**（比实现者自报的 7/7 更宽，属**低报**）；线上仍是 0.1.2、未偷装。10 项 finding 全在文档层：F1 行号出处在 0.2.2-rc.5 上失效、含一个不存在的文件——**作者失败，仓库明令禁止行号快照**；F2 同一文档给出相反的重启指令；F3 把派发类的真机记录写得像覆盖了 wait 类；F4–F10 其余为版本、承诺与易变值。**已全部改为查法与判据表述**，可执行面只动了注释与一句工具描述（删掉「A Session id is accepted too.」这句诱导） |

| 2026-12-04 | **0.2.0-r5 定向复审** | **READY，0 阻塞**。评审者剥注释逐行比对：r4→r5 代码级差异 **1 处**（就是删掉那句参数文档），并用双模块探针证明 `apply` / `execute` / `render` 源码、`inject`、监听序列、结果 schema 与 r4 等价；19 个变异体 14 杀 / 2 存活 / 1 对照，存活那两个是「散文内容无用例守护」→ 本轮已给描述加语义断言。新 finding：N1（§5 教训三仍是旧重启口径）、N2（PLAN peer 残留 rc.1）、N3（**我给的同名重开判据命令用 `-Filter cordis.patch.yml`，静默漏掉 `standard`/`ptc` 两个 preset 行——判据命令没覆盖它声称的范围**）、N4（F6 只写了良性一支）→ 全部修入。**流程教训 N6：评审在途不要改实盘文档**；本轮改完即冻结 final，之后只按安装结果补记录 |

| 2026-12-05 | **用户改变目标：不准安装，改为调查与走查确保机制正确性与可维护性** | P2 的解析前提从「类比 `dsh-read-img` + 记忆」升级为可复算证据：官方文档（dsh-app-boot README「Process-local module resolution」/「One runtime resolution」、`docs/user/develop/basic/publish.md` 的 peer 口径）+ `src/profile-resolution/resolver.ts` 的 `routeScoped`/`routeLinked` 源码 + 在普通进程里调用被官方标注为「不写模块解析文件」的 `createRuntimeResolution` 实算：本机表 587 条，`@deepseek-ai/dsh-tools` 与 `@deepseek-ai/cordis` 均 `scope=installation`。据此新增 `scripts/check-runtime-resolution.mjs`（已在两个安装根上跑通，退出码 2/2/0 验过）。**顺带纠正三处错认知**：①profile 的 `node_modules` 里根本没有 `@deepseek-ai/dsh-tools`，靠目录链判解析必然得反结论；②profile 本地若有同名包会**优先于**拦截层；③所谓「两份 dsh 安装」其实是 `nvm-available-nodejs → nvm\v24.18.1` 的 SymbolicLink，是同一份。peer 声明经源码确认**只对 link 型安装是路由条件**，tarball 装的插件走 `routeScoped` 不读 peer（保留声明按官方口径，不是路由需要） |

| 2026-12-05 | **走查补齐注入面** | 两种注入写法的失败模式不同且都静默：模块级 `export const inject`（本插件与官方 control 包同构）未满足 → fiber 置 INACTIVE、不抛错、不留半个监听器，提供方出现后自动重载；`ctx.inject([...], cb)`（本机 `dsh-read-img` 用法）未满足 → 只有回调不跑。本插件只需 `["tools","subagents"]`（官方 control 需要四项，含 `agents` 与 `systemPrompt`）。当前运行环境的活证据：本会话里 `send_message`/`list_agents`/`wait_agent` 可用，即同一注入面注册的工具可达 → `tools` 与 `subagents` 在根组合里确实存在。细节见 README「服务依赖怎么声明」 |

| 2026-12-05 | **0.2.1 发版并装入 web profile** | 用户要求删掉派发提醒里「避免用 list_agents 查看运行中状态」那句（`list_agents` 是取子 agent 名字的唯一来源，与宿主给模型的说明冲突），源码删句 + 测试断言同步，45 例全绿；版本 0.2.0 → 0.2.1（不覆盖旧 tgz）。**安装走 `plugin_manager` 工具而不是命令行**：先 `remove_bundle` 停旧版并删映射，再 `install_bundle` 装 0.2.1 tarball——这是官方 upgrade-guide 对「同包换版本」的口径，好处是新 fiber 立即建立，**不需要重启 Host**，旧会话也在下一次请求里用上新代码（实测：删掉的那句提醒当场不再出现）。验收三条全过：安装副本 `lib/index.js` 与源码逐字节一致；新会话探测 `interrupt_agent({agent:"__probe_no_such_agent__"})` 返回渲染文本（装前基线是 `unknown tool`）；真中断一个跑 60 秒的子代理，它被停在完成之前。**已知噪音**：`pnpm peers check` 报 `missing peer @deepseek-ai/dsh-tools`——那是宿主经 runtime resolution 提供的 optional peer，本机实测功能正常，要消掉它得补 `devDependencies` 副本，尚未做 |

| 2026-12-05 | **0.2.2 补 devDependencies** | 用户要求消掉 `pnpm peers check` 的 `missing peer @deepseek-ai/dsh-tools`。按 publish.md 加 `devDependencies: {"@deepseek-ai/dsh-tools": "0.2.2-rc.5"}`（registry 上有这版，实测确认）。**有效**：重装后 peers 输出里本包 0 命中；剩下的 `missing peer @deepseek-ai/dsh-tools` 归因 `@amaster.ai/dsh-policy`，另有 `@tonydua/dsh-web-search-exa`、`react` 一批——都不是本包的账，别去动。**不会引入第二份实例**：依赖包的 devDependencies 不参与 profile 安装（实测 profile 的 `node_modules\@deepseek-ai\` 只有 cosmokit、schemastery），运行期 `defineTool` 仍来自宿主 runtime resolution。**代价**：作者侧 `pnpm install` 现在要从 registry 拉它——npmmirror 本机可达，装上耗时约 2 分钟（第一次 TCP 超时是暂时故障，重试即成功）。**注意一条解析风险**：dev 副本落在插件自己的 `node_modules\@deepseek-ai\dsh-tools`，而测试靠 `test/host-packages.mjs` 显式定位已安装 dsh 并把裸包名映射过去，所以测的仍是宿主那份；改动测试装配时先看它首行打印的路径，别让它悄悄改用 dev 副本。**打包与安装都不需要 dev 副本就位**：`pnpm pack` 不检查 devDependencies 是否已装。功能复验：重装后新会话探测 `interrupt_agent` 仍返回渲染文本 |

| 2026-12-10 | **0.2.3 文案去啰嗦 + 派发不再注入** | 用户两句话定范围。①「太啰嗦」——提醒是塞给**模型**读的提示，不是说明书：每条从三句压到两句（一个事实 + 一条指令），实测旧文案 148（poll）/ 173（wait）/ 154（dispatch）字符、新文案 88 / 100 字符，上限 120 写进测试（`MAX_REMINDER_LENGTH`）由断言守护。②「只在查看智能体时注入，启动智能体时不要注入」——`classify()` 删掉 `dispatch` 一类，`DISPATCH_TOOLS` / `DISPATCH_REMINDER` / `DISPATCH_RENDER_PREFIX` 三个常量与「只扫 text 块匹渲染前缀」那段一起删除。**`wait_agent` 一类经用户当场确认保留**（0.1.2 的事实依据仍在：模型会用反复等待把会话挂起）。用例 45 → 37（提醒 32 → 24：删 8、加「派发不注入」2）。打包与安装按 §6 流程，不覆盖旧 tgz |

| 2026-12-10 | **0.2.3 打包并装入 web profile，真机验证通过** | `npm pack` → `dist\dsh-subagent-wait-reminder-0.2.3.tgz`（4 文件，23134 B）；解包后 4 个文件与源码逐字节一致（`lib/index.js` = `4842CAA045C9E04C`）。安装走 `plugin_manager`：`remove_bundle`（卸 0.2.2）→ `install_bundle`（装 0.2.3，pnpm `+1 -32`）；核对：`why` 显示 0.2.3、安装副本 `LinkType` 为空、安装副本 `lib/index.js` 哈希与源码相同。**真机验证（本会话，未重启 Host）**：调一次 `list_agents` 后，下一次请求收到 `<system-reminder>`，正文正是新版两句话——新 fiber 已生效。**「派发不注入」只有单元测试覆盖**（`dispatch: starting a subagent injects nothing` + `the fixed render text is no longer a trigger`），本轮没有再跑一次真实派发去取活证据 |

| 2026-12-10 | **0.2.4 加开关（随包 poll=false、wait=true）+ 一句话文案，装入 web profile 并真机验证** | 需求方：「直接搞个开关，把 list agent 那个也关掉，先关掉」。实现：`Config` 加 `poll` / `wait`（默认 true），`apply(ctx, config)` 按开关跳过注入（关掉的那类不注入也不占闩）；包内 patch 写 `poll: false, wait: true`；文案压成一句话并删掉「没有就结束本轮」。用例 37 → 42。打包 `dist\dsh-subagent-wait-reminder-0.2.4.tgz`（4 文件，23954 B），解包与源码逐字节一致；安装走 `plugin_manager` `remove_bundle` → `install_bundle`（pnpm `+1 -32`），`why` = 0.2.4，安装副本 `lib\index.js` / `package.json` / `cordis.patch.yml` 哈希与源码一致。**真机验证（本会话，未重启 Host）**：同一 step 里调 `list_agents` 并调 `interrupt_agent(__probe_no_such_agent__)` —— 下一次请求**没有** `<system-reminder>`（说明 patch 里的 `config` 真传到了 `apply`），而 `interrupt_agent` 返回渲染文本（说明插件是激活的，不是整体失效造成的假象）。**未验项**：`wait` 开关的真机效果（要真发一次 `wait_agent`），仅单元测试覆盖 |

| 2026-12-11 | **0.2.5 开关值移进代码（patch 不再带 config），装入 web profile** | 需求方：「不要把配置写到 cordis.patch.yml 里面，直接写到代码里面」。实现：`DEFAULTS = { poll: false, wait: true }` 成为唯一事实源——`Config` 默认值由它派生，`apply()` 缺 key 也回落到它；`cordis.patch.yml` 恢复为纯行描述。行为与 0.2.4 相同（poll 关、wait 开）。用例仍 42。打包 `dist\dsh-subagent-wait-reminder-0.2.5.tgz`（4 文件，24801 B），四个文件与源码逐字节一致；安装走 `plugin_manager` `remove_bundle` → `install_bundle`（pnpm `+1 -32`），`why` = 0.2.5。**真机验证（本会话，未重启 Host）**：①`list_agents` 之后下一次请求**没有**提醒（出厂 `poll: false` 生效）；②`wait_agent(timeout_ms: 10000)` 返回 `{timedOut:true}` 后，下一次请求**收到** `<system-reminder>`「不要反复调用 wait_agent，完成通知会自动送达。」（`wait: true` 生效）；③同一 step 的 `interrupt_agent(__probe_no_such_agent__)` 返回渲染文本（插件仍是激活的）。开关的两个方向各由一条真机记录坐实，不再只有单元测试 |

| 2026-12-11 | **0.2.6 去掉配置通道（不耦合 dsh 配置文件），装入 web profile 并真机验证** | 需求方：「不准耦合 dsh 的配置文件」。实现：删 `Config` 导出与 `@deepseek-ai/schemastery` 依赖（peer / dev 一并删），`apply()` 第二个参数降级为测试接缝；开关值只剩 `SWITCHES`（`poll: false` / `wait: true`），patch 与 profile 都覆盖不了。用例仍 42。打包 `dist\dsh-subagent-wait-reminder-0.2.6.tgz`（4 文件，24756 B），四个文件与源码逐字节一致；安装 `remove_bundle` → `install_bundle`，`why` = 0.2.6。**真机验证（未重启 Host，同一 step 同时发三个调用）**：`list_agents` → 无提醒（`poll: false`）；`wait_agent(timeout_ms: 10000)` → 下一次请求只收到**一条** `<system-reminder>`「不要反复调用 wait_agent，完成通知会自动送达。」（`wait: true`）；`interrupt_agent(__probe_no_such_agent__)` → 返回渲染文本（插件激活）。**同一步只出现一条提醒**，按动作分别门控在无配置通道下依然成立 |

| 2026-12-12 | **0.2.7 宿主形状漂移加固，装入 web profile 并真机验证** | 质量审查跟进。改动：handler 在 `next()` 之前不再因 `exec`/`result`/pre-step payload 为空抛错；下游 `block` 不注入也不占闩；latch 加 10 分钟时间兜底（pre-step 清除对不上身份时不再终身静默）；`interrupt_agent` 在 resolve 后复检信号。用例 42 → 47。打包 `dist\dsh-subagent-wait-reminder-0.2.7.tgz`，`lib/index.js` = `DD25AD5B424E8B9D`，安装副本与源码逐字节一致。**真机验证（未重启 Host）**：同一 step 内 `list_agents` 无提醒、`wait_agent(10000)` 后收到一条提醒、`interrupt_agent` 探测正常 |

## 9. 接手验收清单（接手者照此自证接手完成）

- [ ] 装好后跑探测调用：新会话里 `interrupt_agent({agent:"__probe_no_such_agent__"})` 应返回 `accepted: true`（未装时实测是 `unknown tool`，那是本机 0.1.2 的基线）；工具目录无法从 session 投影缓存里核，别再走那条路。
- [ ] 通读 README「机制」表与本文 §5，能复述 v1 FAIL 的类型级根因。
- [ ] `pnpm check` 通过（47 例全绿：提醒 33 + 中断 14，**本机需装有 dsh**）；源码 `lib/index.js` 哈希与 §3 资产表一致。
- [ ] `dsh plugin --profile web why dsh-subagent-wait-reminder` 有记录。
- [ ] 调一次 `list_agents`（或 `wait_agent`），亲眼确认两句话的提醒出现在下一次请求、同一步重复调用不重复注入；**派发 `subagent` 后不应出现提醒**（0.2.3 起的刻意行为）。
- [ ] 知道升级、回滚、卸载各用哪条命令（§6）。
- [ ] 知道 dsh 升级后要复查哪些耦合点（§6 末尾五条）。
