# PLAN v0.2.0 — 在本插件内注册 `interrupt_agent`

状态：**规划待审**。未动任何代码，未动任何线上配置。

## 1. 需求

用户要恢复模型侧的 `interrupt_agent` 工具。它自 dsh **v0.2.2-rc.1** 起被官方在内置组合里关闭：提交 `6cc45f22bd`（2026-11-07，`feat: 在内置配置中关闭 subagent 和 Team 的 interrupt 工具`）给 `dsh-base` 的 Host 行与 Web 的 `standard` / `ptc` / `cordis` preset 都写上 `config.interrupt: false`，并有专门升级指南 `docs/upgrade-guide/v0.2.2-rc.1/subagent-interrupt-default/`。官方对"为什么关"未给理由。**本机不可核的部分（评审 F8）**：提交号与"npm latest 是几"来自当时的发布记录，本机既非 git 树也禁止联网查 npm，故只作为背景；**判据是现查**——`Get-ChildItem <安装根>\node_modules\@deepseek-ai -Recurse -Include *.patch.yml | Select-String interrupt`。**必须用 `-Include *.patch.yml`，不能用 `-Filter cordis.patch.yml`**：后者按文件名匹配，会把 `standard.patch.yml` / `ptc.patch.yml` 静默漏掉——2026-12-04 在 0.2.2-rc.5 上实测 `-Filter` 得 3 处、`-Include` 得 5 处，缺的正是 `presets\ptc.patch.yml` 与 `presets\standard.patch.yml` 这两行。判据：Host 行 + 三个 web preset 行都在位；处数本身随版本变，别把 5 当常量。"升级即恢复"这一判断本身也依赖现查结果，不依赖本句。

官方给的唯一重开路径是**覆盖 preset 声明行**，代价是把整份 `plugins` 清单变成脱离官方的快照（官方原话：*"A user override replaces the complete child list and does not automatically merge future changes to the builtin list"*，`dsh-agent-preset-registry/README.zh.md`）。用户明确否决该路径（维护地狱），本仓库决策 0009 也反对。**因此选择：在自研插件内注册这个工具，完全不碰 preset 声明。**

## 2. 已核实的事实（逐条有出处，均为本机现读）

| 结论 | 出处 |
| --- | --- |
| 该工具全部实现约 32 行，只依赖 `subagents` 的两个方法 | `dsh-tool-subagent-control/lib/index.js` 的 `interrupt_agent` 注册段 |
| 依赖面：`ctx.subagents.resolveName(caller, name, signal)` → Session id；`ctx.subagents.interrupt(targetId, { kind: 'ancestor', agent })` | 同上；`resolveName` 的语义与"解析不授予权限"见 `dsh-subagent/README.zh.md` |
| 该官方插件的 `inject` 是 `['tools','subagents','agents','systemPrompt']`；我们只需要前两个 | 同文件 `const inject = [...]` |
| `defineTool` 由 `@deepseek-ai/dsh-tools` 导出，且**不是**恒等函数：它做参数/输出 JSON Schema 转换并包装校验 | `dsh-tools/lib/index.js` 的 `defineTool` |
| `ctx.tools.register()` 只强制 `output.render` 是函数、`output.schema` 合法；`run_code` 为保留名；**同层重名抛错，跨层是遮蔽** | `dsh-tools/lib/index.js` 的 `register()`；`dsh-scope/README.zh.md`「较近的定义优先」 |
| 官方 `subagent:identity` 提示段**不受** `interrupt` 开关影响，由本插件注册工具时**不要**跟着注册 | 官方 `apply()` 中 `systemPrompt.context` 注册在 `if (!interrupt) return` 之前 |
| 关闭开关只摘模型侧工具；用户侧 `interruptByUser` 与 `ctx.subagents.interrupt()` 不受影响 | 官方 README、`docs/upgrade-guide/v0.2.1-rc.2/subagent-user-controls/` |
| 宿主半边可用普通 ESM `import` 引官方包：本仓库 `dsh-turn-stats/lib/turn-stats.js` 就 `import ... from "@deepseek-ai/dsh-llm"` 且在 rc.5 上在用 | 该文件 + `dsh-plugins/INSTALL.md`（`dsh-app-boot` 拦截 `resolveSync` 做解析路由） |
| 宿主包要写成 **optional peer**，硬 peer 精确锁版会让以后每次宿主升级都报未满足；`engines.dsh` 才是运行门槛 | `dsh-turn-stats/README.md` 0.1.1 变更记要 |
| 顶层改 `tool-subagent-control` 那行（Host 行）这条路官方明令禁止，且会波及无 delegation 组的 preset（如 `minimal`） | 升级指南迁移节「保持该 Host 行禁用」、`dsh-web-app/README.md` |

## 2.1 顺带查出的一处现存缺陷

`lib/index.js` 的 `DISPATCH_REMINDER` 已经写着「只有需要中止时才用 interrupt_agent」（v0.1.2 加入）。自 v0.2.2-rc.1 起该工具对模型不存在——**这条提醒指向一个模型没有的工具**。本版把工具注册回来后，这行文案才重新成立；README 的提醒一节要补这个前提。

## 3. 决定性前提（现状逐条标注，各有硬判据）

三条前提的现状如下；任何一条被推翻就停下重议方案，不硬凑。

- **P1｜global 层注册的工具对 preset agent 可见——已核实，成立。**
  三层证据均可复核：`dsh-tools` 的 `view(scope)` 第一步就把 `layers.global.tools` 整个作为继承起点，preset 声明只往 preset 层加插件、不构成对 global 层的白名单；全安装树里 `tools.restrict()` 的唯一调用点是 `dsh-subagent/src/child-agent.ts` 的子 agent `toolFilter`，没有任何 preset 机制过滤继承来的全局工具；同名遮蔽在读取侧判定，层级 agent > preset > global，同层重名抛错。本机活证据：`read_img` 由本仓库 `dsh-read-img` 以同样的根层 insert 注册，官方安装树里没有这个名字，而 preset 创建的 agent 能看到它。
- **P2｜那条宿主包 import 能否在插件安装位置解析——解析前提已闭环（走查 + 可复算），fiber 实际激活仍待运行。** 走查结论：插件的裸包名不由 profile 目录链回答，而由 launcher 装在 Node ESM/CJS resolver 上的 runtime resolution 拦截层回答，`scope: 'installation'` 的条目对所有 profile 生效；实算本机表 587 条，`@deepseek-ai/dsh-tools`、`@deepseek-ai/cordis` 均在表内且 scope 为 installation（脚本 `scripts/check-runtime-resolution.mjs`，出处与判据见 README「宿主包怎么解析」一节）。**注意反向陷阱**：普通进程里 `require.resolve('@deepseek-ai/dsh-tools')` 失败是预期的（没有那层拦截），profile 的 `node_modules` 下也确实没有这个包，两者都不能当失败证据。
  `dsh-read-img/lib/index.js` 顶部正是 `import { defineTool } from '@deepseek-ai/dsh-tools'` 并用它注册 `read_img`，该包已装在本机 web profile 且工具对 preset agent 可见，说明这条解析链在同一 profile 里已跑通。纯 Node 从插件目录解析仍失败（`ERR_MODULE_NOT_FOUND`，实测），因为它依赖宿主加入的模块路由；测试侧用 `test/host-packages.mjs` 把 specifier 别名到已安装的 dsh。本插件装上去的判据：启动日志无 `Cannot find module '@deepseek-ai/dsh-tools'`、`dsh plugin why` 有记录、roster 上为激活态。
- **P3｜Host ctx 能拿到 `subagents` 并完成一次真实中断——未验证。**
  判据：真实会话里对运行中的子代理调用成功，返回 `accepted: true`，且子代理当前轮确实终止。

### 落地判据（可执行，含未装基线）

「看新会话的工具目录里有没有 `interrupt_agent`」这句话本身不可执行：**session 投影缓存不落工具目录**——`$DSH_HOME\storages\session_projcache\sessions\<id>.json` 的 `record.rows` 只有 title / todos / contextBreakdown / subagentCatalog 一类会话投影字段，没有工具清单；在里面 grep 工具名只会命中提示词与提醒文本，产生假阳性（2026-12-04 实测）。改成三条能跑出 yes/no 的判据：

1. **探测调用（P1+P2 的主判据）**。新会话里让模型调用一次 `interrupt_agent({ agent: "__probe_no_such_agent__" })`。
   - 未装基线（本机 0.1.2 实测，2026-12-04）：`Error: unknown tool "interrupt_agent"`。
   - 装好并生效：结果 `{ accepted: true }`，渲染文本 `interrupt requested for agent __probe_no_such_agent__`。树上没有这个名字，`resolveName` 把它原样当 Session id，服务在 `resident.get()` 未命中时静默返回——**这是一条安全的空探测**，不会碰到任何真实 agent。
   - 若报 `Cannot find module '@deepseek-ai/dsh-tools'` 或插件根本未激活 → P2 不成立。
2. **启动日志（P2）**：`Get-Content $DSH_HOME\logs\startup-*.log -Tail 200 | Select-String -Pattern 'dsh-subagent-wait-reminder|Cannot find module'`。要求出现本包装载痕迹、且没有 `Cannot find module`。
3. **真实中断（P3）**：新会话里派一个会跑几十秒的子代理，再 `interrupt_agent` 它；判据是该子代理当前轮终止（其输出停止增长、状态转 idle），且父随后可用 `send_message` 续上（本地子级只停当前轮）。

回退：任一判据不成立 → `dsh plugin --profile web remove dsh-subagent-wait-reminder`，回到 0.1.2 现状。


**验证环境的取舍（对上一版的修订，留痕）**：原计划先在工作区隔离 `DSH_HOME` 里起一次性 web profile 验 P1/P2，但隔离 profile 由官方模板初始化，没有本机的模型路由与登录链路，要靠它跑到"agent 起来并被查询"需要另搭鉴权与模型桩，成本高于收益；而三条判据本身就都落在真实会话上。故验证改为落在**线上安装之后**，代价由影响面兜住：本版只新增一个模型可见工具，不碰任何既有配置，判据不成立时从 `dsh.profile.bundles` 摘掉本包即回到现状（需授权）。P1 当时是本方案的决定性前提，现已核实成立（见上）；P2/P3 判据不成立 → 摘 bundle 回退，回到"自定义 preset / 接受官方默认"重议，不做二次硬凑。

## 4. 设计

**落点**：本插件（用户指定）。职责从"注入提醒"扩为"subagent 协作辅助"，包名不改（改名会踩 ESM 模块缓存代际陷阱，见 `dsh-plugins/README.md` 的 dsh-runtime-inspector 教训），但在 `README.md` / `HANDOFF.md` 顶部显著声明职责变化。

**改动文件**

| 文件 | 改动 |
| --- | --- |
| `lib/index.js` | `export const inject = ['tools', 'subagents']`；新增 `interrupt_agent` 注册（照官方语义：解析名字 → `interrupt(targetId, {kind:'ancestor', agent})` → `{accepted:true}`）；不注册任何提示段 |
| `test/reminder.test.mjs` | 扩 stub ctx 支持 `tools.register` / `subagents`，新增用例：注册了哪个工具、参数 schema、`render` 输出、缺 `exec.agent` 时报错、`resolveName` 与 `interrupt` 的调用参数。**修订（评审 F5）**：原列的「`subagents` 缺失时的行为」不做——那是 cordis 对未满足 `inject` 的 fiber 置 INACTIVE 的行为，属框架层，桩 context 测不到；已在 README「已知限制」写明并给出 cordis 源码查法 |
| `package.json` | 版本 `0.1.2 → 0.2.0`；`description` 补工具职责；`engines.dsh` 抬到 `>=0.2.2-rc.5`（修订：原写 `>=0.2.2-rc.1`，交付时按唯一实测环境收紧，见 §9）；加 `peerDependencies: {"@deepseek-ai/dsh-tools": ">=0.2.2-rc.5"}`（修订：原写 `rc.1`，与 engines 同步收紧）+ `peerDependenciesMeta` 标 optional |
| `README.md` / `HANDOFF.md` | 新工具的机制表、契约出处、已知限制；不新增包契约 `scripts/check.mjs`：本包 `files`/`exports`/patch 形态本版均未变，仓库 `scripts/check-all.mjs` 已覆盖跨包一致性，再加一份包内检查是重复门禁（`dsh-turn-stats` 那种量级的双半边包才需要） |

**刻意不做的收窄**：注册落在 global 层，因此**所有** preset 会话（含无 delegation 组的 `minimal`）都会看到这个工具。收窄到"仅根 agent / 仅某 preset"需要 agent 作用域注册，其取 ctx 的路径尚未核实，作为后续可选项，不在本版夹带。

## 5. 影响面与失效模式

- 新会话工具目录多一个工具（含 `minimal`）；已有会话持 preset 快照，不受影响。
- 与官方同名：若将来官方在 preset 内打开 `interrupt`，preset 层的近定义**遮蔽**我们这份 global 注册，插件自然退化、不报错。
- 若将来官方在 **Host 层**同名注册 → 同层重名**抛错**（`tool "interrupt_agent" is already registered`），插件激活失败并可见。这是刻意选择的失效方式：宁可响亮失败，不要静默漂移。
- 本插件被禁用/卸载 → 提醒功能与中断工具一起消失（生命周期耦合，用户选定该落点即接受）。
- 无 subagent 服务的 profile：`inject` 是硬依赖，缺 `subagents` 会导致**整个插件不激活**（连提醒也没有）。web profile 必有该服务（`dsh-subagent` 属 `dsh-base`）；若要在无 subagent 的 profile 复用本包，需拆成两行 `insert`，本版不做，记为已知限制。

## 6. 执行顺序

1. 本 PLAN 自审（需求理解 / 事实依据 / 可落地 / 影响面）→ 通过才动代码。
2. 实现：`lib/index.js` 注册工具 + `inject`；测试覆盖新分支；`package.json` 版本 / engines / optional peer。
3. 自检：`node --check` + `node --test` + 仓库 `scripts/check-all.mjs`。
4. 冻结 `.mut/v0.2.0/` 记 SHA256 → **独立评审**（未参与实现的 agent，只给 PLAN + 冻结版 + 本文 §2 出处，不给对话历史），按 `anti-process-theater` 执行；评审通过才打包。
5. 打包 `pnpm pack` → 线上安装（`dsh plugin --profile web add ./dist/...tgz`，**需用户授权**，注意 link→实装与模块缓存陷阱，装后按 `INSTALL.md` 判定是否需重启宿主）。
6. 落地确认 P1 / P2：新建会话，按 §3 判据核**本插件的** `interrupt_agent` 是否出现在工具目录、启动日志是否干净。P1 的机制虽已核实（§3），它在**本插件**身上仍是待落地确认；判据不成立 → 摘 bundle 回退，重议方案。
7. P3 验收：派一个长任务子代理，让模型中断它，核对子代理确实停、`send_message` 仍可续。
8. 记 `HANDOFF.md` 与 `docs/history/`，更新 `dsh-plugins/README.md` 表格版本行。

## 7. 回退

卸载本包（`dsh plugin --profile web remove dsh-subagent-wait-reminder`，需授权）或从 `dsh.profile.bundles` 摘掉该 bundle；两条都不留任何配置快照债务。注意卸载要连带清声明行与依赖（`INSTALL.md` 的卸载铁律）。

## 8. 明确不做

- 不覆盖、不重述任何 preset 声明；不改 profile 的 `cordis.patch.yml` 里 subagent 相关任何行。
- 不启用被官方禁用的 Host 层 `tool-subagent-control` 行。
- 不顺手改 `subagent` 的 `maxDepth`、`allowedModels` 等无关配置。

## 9. 修订记录

- **2026-12-04 实现换法（撤回一轮盲审后重做）**：原方案手写工具 definition 并配 `scripts/schema-baseline.mjs`（已删除） 从真 `defineTool` 生成 JSON 基线钉形状，其前提是「宿主包的 import 在宿主之外解析不到，因此插件不可测」。这条前提被本仓库 `dsh-read-img` 推翻：它同样 `import { defineTool } from '@deepseek-ai/dsh-tools'`，并用 `test/host-packages.mjs` + `host-loader.mjs` 把该 specifier 别名到已安装的 dsh，测试跑的是真宿主模块，且该包在线上 profile 正常工作。遂改为直接用宿主的 `defineTool`（参数校验与 schema 投影留在官方代码路径上），并搬用同一套测试别名机制；`scripts/schema-baseline.mjs`（已删除） 因此失去对象（无手写副本可漂），等价保护换成两条断言：`parameters.required` 必须含 `agent`、`execute` 仍拒绝缺参。被撤回那轮的评审者独立比对过：手写件与官方产物逐字等价——**换法是为了不养第二份实现，不是那份实现有错**。用例 44 → 45，中断侧变异验证按新实现重跑 7/7。
- **P1 由未验证转为已核实**（见 §3 该条的三层证据），P2 拆成「同 profile 已跑通的链路」与「本插件自身装载」两层，P3 不变。
- **2026-12-05 目标变更（用户）：不准安装，靠调查与走查确保机制正确性、可维护性**。P2 的解析一半由「待装后确认」提前闭环为可复算判据并落成脚本；同时纠正本文早前一处隐含假设——原以为可以用 profile 的目录布局推断解析结果，实际解析发生在进程内拦截层，据此新增 README 一节与 §3 的反向陷阱说明。P2 剩下的「fiber 是否真激活」与 P3 需要运行环境，**在不安装的前提下不再推进，也不做模拟安装**；它们保持为显式的未验证项，而不是被写成已完成。