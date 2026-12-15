# dsh-subagent-wait-reminder

状态一律现查，本文不记版本快照：打包物看 `Get-ChildItem dist\`；装没装、装的哪版看 `dsh plugin --profile web why dsh-subagent-wait-reminder`。0.2.0 起本插件还注册 `interrupt_agent`（官方在自带组合里关掉了这个工具），机制与限制见「中断工具」节；规划与判据见 [PLAN-v0.2.0.md](PLAN-v0.2.0.md)。

> 注：`REVIEW-*.md` 是开发期评审档案，**不在 `files` 白名单内、不随包发布**——本文件中的评审报告链接只在源码目录有效，安装副本内是死链，属预期。

## 作用

在两种动作之后的下一个 step 边界，向该 agent 注入一条 system-reminder。两处各有一个开关，关掉即不注入：

1. **查看子智能体状态**（`list_agents` 调用后）
   > 不要反复查询子智能体状态，完成通知会自动送达；要中止就用 interrupt_agent。
2. **调用等待工具**（`wait_agent` 调用后）
   > 不要反复调用 wait_agent，完成通知会自动送达。

**开关**：出厂值 `poll`（查看）= **false**、`wait`（等待）= **true**，在插件页「侧栏 → 插件 → dsh-subagent-wait-reminder → 行 → 配置」里以两个复选框改（`lib/client.js` 配置页，字段 `remindOnPoll` / `remindOnWait`，均为 `Config` 的 `volatile()` 字段）。保存后下一次提醒判定即生效，不用重启。未在页面保存过时，代码里的 `SWITCHES`（`lib/index.js`）即出厂值、是唯一回落源。包内 `cordis.patch.yml` 只描述行，不承载开关值。

**派发子智能体（`subagent` / `subagent_fork`）不注入**：派发不是轮询，每次委派都塞一条提醒只是模型要多读一段噪音。判据是「本插件只为解决模型反复轮询」（2026-12-10 用户裁决）；0.2.2 及更早版本在派发后也注入，那种行为连同它的检测兜底（匹配 `started subagent ` 渲染文本）已在 0.2.3 一并删除。

措辞约束（需求）：**一句话**，只说要停的那件事——不写「结束本轮」这类多余指引（2026-12-10 用户裁定「多此一举 / 婆婆妈妈」）；不得写成可能被理解为「查询触发通知」的句子；不用「禁止」类硬词；**每条提醒 ≤120 字符**，该上限由 `test/reminder.test.mjs` 的 `MAX_REMINDER_LENGTH` 断言守护。

## 机制（出处一律写查法，不写行号）

> 行号随版本漂移，本节只写「去哪个文件 grep 什么」。用法：先 `dsh --version` 现查安装版本，再按下表执行；某条锚点命中不到，说明官方改了实现，本节对应结论即作废、需重查，别拿本文档当依据。

| 环节 | 怎么查 |
|---|---|
| 检测点：`tools/post-execute` 瀑布，每次实际执行触发一次 | `dsh-tool-cordis/lib/types/api-catalog.js` grep `'tools/post-execute'`（唯一命中），读其 `signature` |
| 决策可携带 `additionalContexts: UserMessage[]`（accept / block 两种变体都支持） | 同文件 grep `PostToolDecision` |
| 执行字段 `name` / `agent?` / `callId` 是声明字段 | 同文件 grep `ToolExecutionInput` |
| 结果字段 `isError` / `content` / `additionalContexts` 是声明字段 | 同文件 grep `ToolExecutionSuccess` 与 `ToolExecutionFailure` |
| 注册表把决策的 `additionalContexts` 合入结果 | `dsh-tools/lib/pipeline.js` grep `decisionContexts` |
| 循环在 step 边界接收这些 context，因而进入下一次模型请求 | `dsh-agent-loop/lib/index.js` grep `inbox.splice("next-step"` |
| 官方同类插件同一用法：检测在 post-execute，pre-step 只用于识别真实用户输入 | `dsh-repeat-tool-reminder/lib/index.js` grep `ctx.on("tools/post-execute"` 与 `ctx.on("agent/pre-step"` |

**这批真机记录都是「派发 / 扇出」类提醒**（0.1.0 时代）——那一类在 0.2.3 已删除，所以本表不再描述当前行为，只作历史证据。**`wait_agent` 一类没有任何真机观察记录**：判据是查完状态或等待之后，下一次请求应出现一条两句话的 `<system-reminder>`，且同一步内重复调用不重复注入。线上装的是哪个版本、装没装上新代码一律现查，别从本表推断。

**为什么不是 `agent/pre-step` 检测**：该事件载荷是 `messages: UserMessage[]`（api-catalog grep `'agent/pre-step'` 取 signature），实参取自 `inbox.claim()` 的入站批次（`dsh-agent-loop/lib/index.js` grep `inbox.claim(`）。`tool-call` 块属于 `AssistantMessage`，工具结果属于 `role: 'tool'`，两者都不可能出现于该数组。
## 中断工具 `interrupt_agent`（0.2.0 新增）

本插件的第二项职责：把 `interrupt_agent` 这个模型可见工具注册回来。

**为什么需要**：dsh 自 v0.2.2-rc.1 起在自带组合里把它关掉了——`dsh-base` 的 Host 行与 Web 的 `standard` / `ptc` / `cordis` preset 都写了 `config.interrupt: false`（官方提交 `6cc45f22bd`，配套升级指南 `docs/upgrade-guide/v0.2.2-rc.1/subagent-interrupt-default/`；官方未给理由）。插件自身默认值仍是 `true`，但对 web profile 已经不生效。指向这个工具的指针现在挂在**查看提醒**里（0.2.4 起），随 `poll` 开关一起开关；`poll` 关掉时，模型只能从工具清单里这条 description 发现它。

**为什么不走官方给的路**：升级指南对 web/desktop 只给一条——按 Loader 行 id 覆盖 `preset-standard`，而 patch 对 `config` 是整体替换，要把整份 `plugins` 清单重述一遍。注册表 README 自己写明「用户覆盖替换完整子插件列表，不自动合并内置列表的未来更新」。为一个工具换一份与官方脱钩的清单，维护代价不成比例，本仓库决策 0009 也持同一结论。

**为什么不改 Host 那行**：升级指南明令「保持该 Host 行禁用」，`dsh-web-app` README 亦称改它不影响 preset 工具。

**机制（对齐 dsh 0.2.2-rc.5，逐条有出处）**

| 环节 | 出处 |
|---|---|
| 内置实现的形态：解析目标名 → 以 ancestor 身份中断 → 返回 `accepted` | `dsh-tool-subagent-control` 里 `interrupt_agent` 的注册段（约 30 行） |
| `resolveName(caller, name, signal)` 把树内名字映射为 Session id；**解析不授予权限**，不在树上的文本原样当 Session id 返回 | `dsh-subagent` README「命名与解析」段 |
| 中断的鉴权、驻留、冷恢复全在服务里，工具只是转发 | 同上包 README「延伸阅读」与其 `interrupt(targetSessionId, authority)` 声明 |
| `tools.register()`：**同层**重名抛错，**跨层**是近者遮蔽 | `dsh-tools` 的 `register()`；`dsh-scope` README「较近的定义优先」 |
| 注册是 fiber effect，patch 重载重跑 `apply()` 不会叠加第二份 | 同上 `register()` 内部走 `layers.effect()` |
| 关掉开关只摘模型侧工具；用户侧中断与 `ctx.subagents.interrupt()` 不受影响 | 内置包 README「最小配置」节、v0.2.1-rc.2 的 subagent 用户控制指南 |
| **global 层注册为什么能到达 preset 创建的 agent**：`dsh-tools` 的 `view(scope)` 第一步就把 `layers.global.tools` 整个作为起点，preset 声明只是往 preset 层加插件，不构成对 global 层的白名单 | `dsh-tools/src/index.ts` 的 `view()`；全安装树里 `tools.restrict()` 的唯一调用点是 `dsh-subagent/src/child-agent.ts` 的 `toolFilter`（只作用于被委派的子 agent） |
| 同名遮蔽在**读取侧**判定，层级为 agent > preset > global；同层重名抛错 | 同 `view()` 与 `ToolsService.register()`；`dsh-scope` README「较近的定义优先」 |

**用宿主自己的 `defineTool`**：工具定义走 `import { defineTool } from '@deepseek-ai/dsh-tools'`，与本仓库 `dsh-read-img` 注册 `read_img` 的做法同构（它已在线上 profile 跑着，preset 创建的 agent 能看到该工具）。参数校验与 schema 投影因此留在宿主代码路径上，本插件不复制任何一份。宿主包在运行时由 dsh 提供 → `package.json` 里列 **optional peer**，真正的门槛是 `engines.dsh`（与 `dsh-read-img`、`dsh-turn-stats` 同一规约）。测试用 [test/host-packages.mjs](test/host-packages.mjs) + [test/host-loader.mjs](test/host-loader.mjs) 把该 specifier 别名到**已安装的 dsh**，于是跑的是真 `defineTool`；**不是桩、不是跳过**——定位不到就直接失败并打印查找路径与 `DSH_HOST_DIR` 补救办法。

**一条判据的置换**：先前几版手写 definition，靠 `scripts/schema-baseline.mjs`（已删除） 从真 `defineTool` 生成 JSON 基线钉住形状。改用真 `defineTool` 后没有副本可漂，那条基线失去对象；等价保护换成两条断言——发给模型的 `parameters.required` 必须含 `agent`（否则缺省会漏到服务层：服务把无法在树上解析的文本原样当 Session id），以及 `execute` 仍拒绝缺参。两者都有用例，官方哪天改了形状或不再校验，用例会红。

**一处刻意的不做**：**不注册 `subagent:identity` 提示段**——内置插件在 interrupt 闸门**之前**就注册它，web profile 本来就有，再注册一份是噪音。

**影响面**：本插件的 patch 行插在 profile 根组合里 → 它的 context 没有作用域标签 → 工具注册落 `layers.global`，而每个 agent 的工具视图都以 global 层为起点。因此**所有** preset 的会话都会看到这个工具，包括没有 delegation 组的 `minimal`。这不是推演：上表两条源码事实之外，本机还有一个活证据——`read_img` 由 `dsh-read-img` 以同样的根层 insert 注册，官方安装树里没有这个名字，而 preset 创建的 agent 能看到它。要收窄只有两条路：把本插件的行插进某个 preset 的 `plugins` 列表（那就又变成重述 preset 清单，已否决），或改在 agent 作用域注册（本版不做，也没有需要它的证据）。



## 宿主包怎么解析：0.2.0 的装载前提（已走查，附可复核脚本）

本插件 `import { defineTool } from '@deepseek-ai/dsh-tools'`，而这个包**不在 profile 的 `node_modules` 里**（`profiles\web\node_modules\@deepseek-ai\` 下只有 `cosmokit` 与 `schemastery`）。它仍然能解析，原因写在 dsh 官方文档与实现里，逐条给查法：

| 事实 | 出处与查法 |
|---|---|
| 插件的裸包名不由 profile 的目录链回答，而由 launcher 装在 Node 解析器上的一层拦截回答 | `@deepseek-ai/dsh-app-boot/README.md` 的 “Process-local module resolution” 段：`The launcher installs the runtime resolution on Node's internal ESM and CommonJS resolvers before profile rows mount`；中文版同段「进程内模块解析」 |
| 这张表叫 runtime resolution，由「安装优先 + 有序 bundle 广度优先遍历」生成，`scope: 'installation'` 的条目对所有 profile 生效 | 同 README 的 “One runtime resolution” 段；实现见 `src/profile.ts` 里 `createRuntimeResolution` 与 `RuntimeResolutionEntry.scope`（d.ts 注：`Whether every profile or only the active profile receives this entry`） |
| 路由决策：有 entry 且 `scope === 'installation' || layer.active` → 走拦截层；表里没有该名字 → 回落 Node 原生 | `src/profile-resolution/resolver.ts` 的 `routeScoped`（`grep "kind: 'interception'"`） |
| **但先看 importer 所在 profile 的本地候选**：profile 的 `node_modules` 里若出现同名包，就用那份本地副本，不走拦截层 | 同函数里 `localPackageCandidate` / `candidates.length > 0` 那一支 |
| 官方对插件作者的口径：要与宿主共享实例的 dsh 包声明在 `peerDependencies`（+ `devDependencies` 供类型检查与独立测试）；无状态的 dsh 工具包可以放 `dependencies` | `docs/user/develop/basic/publish.md`，短句 `peers present in the running dsh's runtime resolution use the installation's copy` |
| **peer 声明只在 link 型安装里才是路由条件**：`routeLinked` 会检查 importer 所在包 manifest 的 peer 名单（`readPeerNames(directory).has(name)`）；tarball 装进 profile 的插件走的是 `routeScoped`，不读 peer | `src/profile-resolution/resolver.ts` 里 `grep readPeerNames` 的唯一调用点 |

### 怎么复核（不启动 dsh、不写任何文件）

`createRuntimeResolution` 在 dsh-app-boot 里被明确标注为 “Compute the runtime resolution without writing module-resolution files”，所以能在普通 Node 进程里把这张表算出来：

```
node scripts/check-runtime-resolution.mjs <dsh 安装根>   # 例如 npm root -g 拼 @deepseek-ai/dsh
```

判据：`@deepseek-ai/dsh-tools` 与 `@deepseek-ai/cordis` 都在 `entries` 里且 `scope === 'installation'`，脚本退出码 0。0 就成立，非 0 就别装 0.2.0。**别用 `require.resolve` 判成败**——普通进程没有那层拦截，解析失败是预期现象（本机实测如此），把它当失败会得出完全相反的结论。

### 服务依赖怎么声明（两种写法，失败都静默）

cordis 里有两条注入路径，本插件选第一条，因为它与官方同类插件同构：

| 写法 | 谁在用 | 服务缺失时的行为 |
|---|---|---|
| 模块级 `export const inject = [...]` | 本插件、官方 `dsh-tool-subagent-control`（`grep "const inject = \["` 于其 `lib/index.js`） | fiber 不激活：`_refresh()` 发现有注入未满足即置 INACTIVE，不抛错、不留半个监听器；提供方出现后由 `_setEpoch()` 自动重载 |
| `apply()` 内 `ctx.inject([...], callback)` | 本机活证据 `dsh-read-img`（其 `apply` 里对 `tools` 与 `llm` 各一次） | 回调不执行，插件其余部分照常运行 |

查法与判据：注入名就是服务名，提供方在 `@deepseek-ai/dsh-subagent` 里（`grep '"subagents"'`）；该包所在的行可在 `@deepseek-ai/dsh-base/cordis.patch.yml` 里 `grep "name: '@deepseek-ai/dsh-subagent'"` 查到，web profile 继承 base，所以本插件在四个 preset 下都能拿到它。少声明一项依赖就少一个失效面：官方 control 包注入 `["tools","subagents","agents","systemPrompt"]` 四项，本插件只需 `["tools","subagents"]`——`resolveName` 与 `interrupt` 都挂在 `subagents` 上，不需要 `agents`，也不碰 `systemPrompt`。

**最强的活证据不是源码**：本会话（web profile 的 preset 顶层会话）里 `send_message` / `list_agents` / `wait_agent` 都可用，它们正是那个 control 包在同一注入面上注册的工具——说明 `tools` 与 `subagents` 在当前运行的根组合里存在且注入成功。
## 已知限制（显式取舍，不是疏漏）

- **子 agent 自身也会收到提醒**：监听器绑根 context，任何编排子智能体的角色（含子 agent 派自己的子 agent）都会命中。这是有意的——反轮询规则对所有编排者成立。
- **改名场景的覆盖范围（0.2.3 起没有任何兜底）**：`list_agents` 与 `wait_agent` 的名字在源码里硬编码、无可配置项（在 `dsh-tool-subagent-control/lib/index.js` grep `list_agents`：工具名来自模块内常量，无配置项），当前运行时不存在改名路径，因此检测只按工具名、不做文本兜底。0.2.3 之前派发那一类曾按固定返回文本 `started subagent ` 兜底，那套写法随派发类一起删除了。真正未被覆盖的同类风险是按 per-agent 变体注册工具（查法：`dsh-tools/lib/index.js` grep `for a per-agent variant`，那条重名报错就是在建议按 agent 变体注册）导致名字不同——届时需同步更新 `POLL_TOOLS` / `WAIT_TOOLS`。
- **失败或被拒绝的调用不注入**：`result.isError === true` 直接跳过——此时没有子智能体在跑，提醒会误导。
- **`inject` 是硬依赖（0.2.0）**：cordis 只在 `tools` 与 `subagents` 都存在时才激活本插件，因此**没有 subagent 服务的 profile 上整个插件不激活**，连提醒也没有。web / headless 等 profile 都带该服务（`dsh-subagent` 属 `dsh-base`）。若将来要在无该服务的 profile 复用本包，得把提醒与工具拆成两行 `insert`——本版不做。补充：这不是"永久失效"，cordis 的 fiber 在依赖不齐时置 INACTIVE、依赖出现后自动 `_reload()`，服务被撤下则整体卸载（`@deepseek-ai/cordis` 的 `_refresh()` / `_setEpoch()`）。
- **官方若在 Host 层同名重开这个工具，会撞一次同层重名，谁失效取决于注册次序（0.2.0）**：同一层重名是**抛错**而不是覆盖（查法：`dsh-tools/lib/index.js` grep `already registered`），后注册的那一支 fiber 报错并被隔离——不波及整个 profile，但**不会自动复活**（cordis 的 `_setEpoch()` 见 `_error` 直接返回，需显式 `update()`）。两支都可能中招：本插件在后 → 本插件整体失效、**提醒一起消失**；官方 `tool-subagent-control` 在后 → 消失的是 `send_message` / `list_agents` / `wait_agent` 连同 required 的 `subagent:identity` 提示段，**爆炸半径远大于本插件失效**。哪一支在后由根组合里的行序决定，本机**未实测**（不启动宿主无法确定）。两支点法相同：启动日志有 `logger.error`。真撞上时官方重开就是与本插件互斥的变更，摘掉本插件的注册要**改代码发新版**，没有配置开关。
- **跑测试要求本机装有 dsh（0.2.0）**：两个套件都从已安装的 dsh 取真 `defineTool`（机制见「中断工具」节）。干净 checkout 上 `pnpm check` 会失败，信息里列出查找路径与 `DSH_HOST_DIR` 用法——刻意不静默跳过：跳过来的绿色等于没测。另有一条与内置一致的语义顺带记在这里：`defineTool` 由该 spec 生成的参数 schema 不含 `additionalProperties`，多余键照旧透传，本插件不加私规。
- **`engines.dsh` 取的是实测版本而非推导下限（0.2.0）**：`>=0.2.2-rc.5` 是唯一被本机核实过的运行环境；更低版本上 `register()` 的 output 强制与 authority 参数形状是否相同未核实，宁可保守——装不上会明确报门槛，比运行时炸在半路好查。

## 覆盖边界（本插件不管什么）

- **后台任务轮询不在覆盖范围**：`pwsh run_in_background` / `job_output` 的忙碌轮询是另一条循环，本插件只看子智能体的状态查询与等待。后台 job 的防轮询目前只靠系统提示层（`dsh-tool-jobs` 的工具描述），与子智能体改造前同样的弱点——若实践中观察到 job 轮询成瘾，照本插件的模式（post-execute + additionalContexts）扩展 `POLL_TOOLS` 即可。
- **`send_message` 转向运行中的子智能体不触发提醒**：这是运行期合法交互（DSH 设计如此），不是轮询。
- **`interrupt_agent` 不触发提醒**：中止是合法动作。0.2.4 起指向它的那句话在查看提醒里，受 `poll` 开关控制。

## 验证状态

- **行为测试**：`pnpm check` → **42 例全绿**（提醒 29 + 中断 13）。提醒侧实现是 [test/reminder.test.mjs](test/reminder.test.mjs)，只用 `node:test` + `node:assert`，**零第三方依赖**。测试不启动 dsh：用桩 context 收集 `ctx.on` 注册的监听器，再按运行时的方式直接调用 `(exec, result, next)` / `(payload, next)`，对返回的决策断言。（用例数演进：0.1.1 首建 25 → 0.1.2 加 wait 类 32 → 0.2.0 加中断 13 → 0.2.3 删派发类与兜底 8 例、加「派发不注入」2 例，提醒侧 24 → 0.2.4 加开关 5 例，提醒侧 29。）
- `pnpm check` = `node --check lib/index.js` + 两个测试文件，**一条命令跑完**；`pnpm test` 只跑测试。两个脚本都在 `package.json` 里、Windows 下可直接执行（显式文件路径，不依赖 shell 展开 glob；测试带 `--test-isolation=none` 的原因见下面中断工具那条）。两个套件都会向本机 dsh 安装取真 `defineTool`，**本机没装 dsh 就跑不起来**，失败信息里带补救办法。
- 覆盖的机制（每个用例对应一条）：工具分类（`list_agents` → poll、`wait_agent` → wait、其余不动）；**派发（`subagent` / `subagent_fork`）与 `started subagent ` 渲染文本都不注入**；**两个开关各自独立生效**（`poll: false` 只压查看、`wait: false` 只压等待、两个都关就完全不注入且瀑布照走、缺省的 key 视为开）；`result.isError === true` 时两类动作都不注入；无关工具原样返回下游决策、不克隆；`exec.agent` 缺失时不注入也不抛错；step 内去重（同一步重复 poll 只 1 条、重复 wait 只 1 条、两类闩互不影响、按 agent 分开）；`agent/pre-step` 清闩后新 step 重新注入、且只清自己那个 agent；注入消息形状（user 角色、`source.kind`/`form: 'notice'`/`summary`、id 唯一）；**每条提醒 ≤120 字符**；下游 `additionalContexts` 保留在提醒之后且下游决策不被修改；accept / block 两种变体都保持原样；`next()` 对每次调用恰好执行一次。
- **测试自身的有效性（变异验证）**：提醒侧改坏五处机制后重跑，对应用例全部变红；还原后 `lib/index.js` 与改前**逐字节一致**（0.1.1 时点：7268 B，SHA256 前 16 位 `878A22AB18B45554`）。中断侧 7 处见上面那条与 HANDOFF §6。**下表是 0.2.0 时点的记录**，其中与派发相关的机制和用例已在 0.2.3 删除——表保留作历史，不是当前测试清单：

  | 改坏的机制 | 变红的用例 |
  |---|---|
  | 去掉 step 闩（每次都注入） | 6 个（扇出、两种派发名、按 agent、他 agent 的 pre-step、dispatch/poll 分开、重复 poll） |
  | 去掉 `result.isError` 跳过 | 4 个（`subagent`、`subagent_fork`、形似渲染文本的失败调用及父用例） |
  | 去掉文本兜底 | 2 个（改名命中、text 块过滤） |
  | 去掉 `agent/pre-step` 清闩 | 1 个（跨步重新注入） |
  | 去掉 `exec.agent` 守卫 | 2 个（报 `TypeError: Invalid value used as weak map key`，证明该守卫是承重的） |

- **中断工具测试（0.2.0 新增）**：[test/interrupt.test.mjs](test/interrupt.test.mjs) 13 个用例，与提醒套件（29 例）合跑 **42 个全绿**。覆盖：`inject` 与插件 id 不变；definition 键集与投影形状（含 `parameters.required` 必须是 `["agent"]`、结果 schema 的 `required: ["accepted"]`）；注册失败必须原样抛出且不留监听器（半个插件比没有插件更糟）；注册成功后两个提醒监听器照旧；一次调用的两次服务调用与 authority 形状；`render` 文案；缺参 / 非字符串 / 参数不是对象 / 无 `exec.agent` 全部拒绝且**不触碰服务**；服务侧失败原样冒泡；空串目标名按原样透传（记录等价行为，不是私规）。
  这两个套件都通过 [test/host-packages.mjs](test/host-packages.mjs) 取已安装 dsh 的真 `defineTool`，并在首行打印它选中的安装（版本 + 路径），因此**跑测试要求本机装有 dsh**；找不到会失败并打印查找路径与 `DSH_HOST_DIR` 用法，不会静默跳过。**注意测试用的那份路径未必是正在运行的那份**：先 `Get-Item <路径> -Force | Select-Object LinkType,Target` 分清是真两份安装还是同一份的符号链接别名——本机 `D:\Program\nvm-available-nodejs` 就是 `D:\Program\nvm\v24.18.1` 的 SymbolicLink，看起来像两份。判据：看测试首行打印的路径与版本，再解析符号链接比较真实目录；只有真实目录不同才需要比对内容。有意不学 `dsh-read-img` 把它拆成单独的 `test:plugin` 档：那是新功能的核心用例，隔离掉就等于日常不测。
  两个 npm 脚本都带 `--test-isolation=none`：Windows 沙箱下 `node --test` 默认要为每个测试文件 spawn 子进程，实测 `spawn EPERM`；同进程跑法结果一致。
- **未覆盖（0.2.0，如实列出）**：本插件自己在宿主里的装载（那条 `@deepseek-ai/dsh-tools` import 的解析、插件激活态）与真实 `subagents` 服务是否接受这次 ancestor 中断，即 PLAN-v0.2.0.md 的 P2、P3，判据写在规划里，装到线上后开新会话核。可见性（原 P1）不再列为未验证：`view()` 的实现与本机 `read_img` 的活证据都已核实，见「中断工具」节的两行表。
- **未覆盖（如实列出）**：真实 dsh 事件契约（事件是否按声明送达、`additionalContexts` 是否真被注册表合入结果并到达 step 边界）；真实 agent 生命周期与 `Agent` 对象；session log 对自定义 `source.kind` 的落盘校验；`cordis.patch.yml` 的装载与 `engines.dsh` 兼容性；真实模型是否会照提醒行事。测试证明的是**插件自身逻辑**，不是运行时行为——后者仍只能靠“生产验证记录”与升级时的契约核对。
- 下面四条与「生产验证记录」是 **0.1.x 提醒功能**的验证史，不能当作 0.2.0 的验证结论；中断工具自有「中断工具测试」与「未覆盖（0.2.0，如实列出）」两条，且本版尚未安装。
- 已执行：`node --check lib/index.js` → OK。
- 已执行：字段级类型核对（上表逐条对照 api-catalog 声明），确认没有“凭同名猜测字段”。
- 已执行：三轮独立静态评审，v1 FAIL → v2 PASS → v3 PASS（v3 覆盖可安装形态与 step 闩，报告见 [REVIEW-v3-PASS.md](REVIEW-v3-PASS.md)）。
- 已执行：tarball 打包、装入 web profile、登记形态验证（LinkType 为空、`dsh plugin why` 有记录、bundles 自动登记）。
- 已执行：**真实会话验证三类场景**（见“生产验证记录”），唯一遗留的静态风险已闭合。
- PASS 后的文档级修正（engines 下限收紧、tar 条目前缀说明等）：**可执行代码 `lib/index.js` 未动**，与被审版本逐字节一致；文档 delta 未单独立轮评审，理由：修正内容均为评审建议或纯文档，比例原则。

## 生产验证记录

环境：dsh `0.2.1-rc.5`、pnpm `12.9.1`、Windows、profile `web`。

| 日期 | 场景 | 预期 | 实测 |
|---|---|---|---|
| 2026-11-02 | 单次派发（hmr 热载） | 派发后下一次请求出现 1 条提醒；完成通知自动到达；全程零 `list_agents` | 全部符合 |
| 2026-11-03 | 单次派发（重启后冷载） | 同上，且验证 bundle 从 `dsh.profile.bundles` 持久装载 | 全部符合；安装副本哈希与评审版本一致（`878A22AB18B45554`） |
| 2026-11-03 | 同一步扇出 3 个子 agent | 仅注入 **1 条**提醒（step 闩）；3 条结果与 3 条结束通告全部到达 | 全部符合（A/B/C 标记齐全） |

判定「插件在工作」的直接证据：一次 `list_agents` / `wait_agent` 结果之后，会话里紧跟着一条 user 角色的 `<system-reminder>`（内容即上文「作用」一节的引文）；同一步内重复调用不出现第二条。

## 评审历史

- 首版（`agent/pre-step` 检测 + `WeakMap` 按 callId 去重 + 文本兜底）被独立评审判 **FAIL**：检测数据源的载荷类型不可能包含所读字段，插件是静默 no-op。完整评审记录存档于 [REVIEW-v1-FAIL.md](REVIEW-v1-FAIL.md)（对应首版哈希 B20FD8F71CAF706B）。
- 根因：把“pre-step 能追加消息”（正确）误当成“pre-step 能读到会话历史里的工具调用”（错误）。证据当时已在手边——`dsh-tool-skill` 的 `invokedSkillNames` 含 `if (message.source.kind !== "user") continue`，我没有推下去。
- 新增自检项（本类错误的拦截点）：**写任何事件监听前，先查该事件载荷的类型声明，逐个确认要读的字段存在于该类型；只读类型确认过的字段。**
- 同类排查：现版本读取的 `exec.name` / `exec.agent` / `result.isError` / `result.content` / `downstream.additionalContexts` 已全部在声明层核对；pre-step 监听只读 `agent` 一个字段，其存在性由事件签名确认（api-catalog grep `'agent/pre-step'` 取 signature）。
- v2 判 PASS 后按评审裁决落地：① step 内去重（原实现一步扇出 N 个会注入 N 条相同提醒）；② 可安装形态修正（现“安装”一节即修正后的流程）。
- 更早一轮评审的实质建议亦已采纳：`source.form` 改用运行时词汇 `notice`；删除与“不拦截任何工具调用”冲突的 `tools.guard` 备选方案；头注释不再自称 “Host half”（该词在 DSH 指 cordis 动态包的 host 半，那里不能用 Node 内置模块）。

## 安装

已于 2026-11-02 以 tarball 装入 web profile（0.1.0）；2026-11-03 随单仓库迁移移至 `dsh-plugins\dsh-subagent-wait-reminder` 并从新路径重新登记（相同字节重装，安装副本哈希逐字节一致）；2026-11-30 升到 **0.1.2**（现装版本一律现查：`dsh plugin --profile web why dsh-subagent-wait-reminder`）。

跨插件铁律（只从 tarball 安装、`dist/` 不可覆盖不可删、禁止目录/link 安装等）见仓库根 [INSTALL.md](../INSTALL.md)——本文件不复述，只放本插件自己的命令与记录。本插件是**纯 Host 侧**插件（无 `dsh.client`），改了宿主半边**不能只指望热重载**：官方口径是重启 Host 进程才生效（ESM 模块缓存，`dsh-hmr` 不重新求值宿主模块），但仓库 `INSTALL.md` 记着 2026-11-24 一次实测——未重启，新代码照样跑起来了，而那份文档自己声明"解释链不完整、别照抄任何一句当解释"。所以每次发版**用判据现查是否已生效**（判据见 `INSTALL.md`：拿只有新代码会产生的可观察输出作证），不要条件反射重启：重启 web profile 会带走正在跑的会话。也不涉及浏览器 `Ctrl+F5`。

### 打包前检查（只读源码，不碰 profile）

```powershell
# 站在本插件目录里（仓库 clone 在哪都行，各机器不必一致）
pnpm check      # 语法检查 + 42 个行为测试（提醒 29 + 中断 13），任一失败即 exit 1
pnpm pack --pack-destination dist
tar -tzf dist\dsh-subagent-wait-reminder-<版本>.tgz   # 条目带 package/ 前缀；必须含 package/lib/index.js、package/cordis.patch.yml
```

### 安装 / 升级（每次发版递增版本号）

```powershell
# 方式 A：本机打包后安装（站在本插件目录里）
dsh plugin --profile web add ./dist/dsh-subagent-wait-reminder-<版本>.tgz   # 用 ./ 相对路径

# 方式 B：git 源直接安装（免打包、不产生 dist/，任何目录执行，需联网）
dsh plugin --profile web add "git+https://github.com/whengu/dsh-plugins.git#<完整 40 位 SHA>&path:/dsh-subagent-wait-reminder"
```

两种方式等效，可各机器混用；对比与取舍见仓库根 [INSTALL.md §11.2](../INSTALL.md#112-两种方式怎么选)，方式 B 的验证状态见 [§11.4](../INSTALL.md#114-方式-bgit-源直接安装)。本插件是**纯 Host 侧**插件（无 `dsh.client`）：生效与否**按上面的判据现查**（拿只有新代码会产生的可观察输出作证），不要条件反射重启——重启 web profile 会带走正在跑的会话。也不涉及浏览器 `Ctrl+F5`。

### 验证登记形态

```powershell
$prof = Join-Path $(if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh' }) 'profiles/web'
(Get-Item (Join-Path $prof 'node_modules/dsh-subagent-wait-reminder') -Force).LinkType   # 空 = 普通目录（正确）
dsh plugin --profile web why dsh-subagent-wait-reminder
dsh --profile web --dump-config    # 应有本包 patch 插入的 entry
```

功能验证：调用一次 `list_agents`（或 `wait_agent`）→ 工具结果后应紧跟一条 user 角色 `<system-reminder>`；同一步内再调一次不应出现第二条（step 闩）。**派发 `subagent` 后不应出现提醒**——0.2.3 起这是刻意行为，不是故障。

### 回滚 / 卸载

```powershell
# 站在本插件目录里，装回本机 dist/ 中的旧版本
dsh plugin --profile web add ./dist/dsh-subagent-wait-reminder-<旧版本>.tgz   # 回滚到旧版
dsh plugin --profile web remove dsh-subagent-wait-reminder                    # 彻底移除
```

不要改源码当回滚用——源码与运行副本无任何链接。

**换机器**：安装包不跨机器传递，每台机器在自己的 clone 路径上重新 `pnpm pack` 再 `add`。完整五步流程见仓库根 [INSTALL.md §11 跨机器使用](../INSTALL.md#11-跨机器使用多台机器)。

### 安装记录

- **2026-11-02**：0.1.0 首装（旧路径 `default-workspace\dsh-subagent-wait-reminder`）。`pnpm pack` 产物 8471 字节、四文件齐全；`dsh plugin add` 含 lockfile 供应链校验（170 entries）与一次 pnpm 垃圾清理（`+1 -32`，-32 为 extraneous 包）；装后 `LinkType` 为空、`why` 有记录、`dsh.profile.bundles` 末尾自动追加本包。
- **2026-11-03**：随单仓库迁移移至 `dsh-plugins\dsh-subagent-wait-reminder`，profile 从新路径重新登记（相同字节重装：`LinkType` 为空、安装副本 `lib\index.js` 哈希 `878A22AB18B45554` 与源码一致、`why` 有记录、无 `skipping profile bundle` 警告）。

## 故障排查：如果查询/等待后没看到提醒

1. 确认装载：`dsh --profile web --dump-config` 输出里应有本包 patch 插入的 entry；`dsh plugin --profile web why dsh-subagent-wait-reminder` 应有记录。
2. 确认启动日志无 `skipping profile bundle "dsh-subagent-wait-reminder"`（patch 缺失/格式错/版本不兼容都会走这条）。
3. 确认安装副本完整：`node_modules\dsh-subagent-wait-reminder\lib\index.js` 存在，且哈希与源码一致（对照命令见下方“版本”）。
4. 确认安装形态：`(Get-Item <安装副本目录> -Force).LinkType` 为空——若是 Junction/SymbolicLink，说明被目录/link 安装污染，按仓库根 [INSTALL.md](../INSTALL.md) 第 5 节处理。
5. 都正常仍无提醒 → 升级 dsh 后可能命中版本耦合点（README“机制”表写的是 grep 查法，不写行号；行号随版本漂移，所以只给锚点），按新版本重新核对事件契约。

回滚：`dsh plugin --profile web remove dsh-subagent-wait-reminder`。回装旧版用本机 `dist\` 里的历史 tgz（有哪些现查 `Get-ChildItem dist\`，本文不记清单）；**装回旧版也必须走 `dsh plugin add`**，不要手工改 profile 的依赖与 bundles 记录（卸载与回装的铁律见仓库根 [INSTALL.md](../INSTALL.md)）。

## 版本

- 0.2.8 — **两个开关上页面**（用户改判，推翻 0.2.6 的「代码唯一通道」）：`Config` 重新引入两个 `volatile()` 布尔字段（`remindOnPoll` 默认 false、`remindOnWait` 默认 true，均由 `SWITCHES` 派生），新增浏览器半边 `lib/client.js`（插件行配置页，双语复选框，保存下一次判定生效）；`apply()` 每次监视调用现读开关，不再激活时冻结。行为默认不变，用例 47 → 54。经独立代码评审 PASS（零缺陷）。
- 0.2.7 — **宿主形状漂移加固**（质量审查跟进）：两个 handler 在调 `next()` 之前不再因 `exec`/`result`/pre-step payload 为空而抛错挡住整条链；下游返回 `block` 时不注入提醒也不占闩；latch 的清除仍以 pre-step 为主、另加 10 分钟时间兜底（宿主哪天换了 agent 身份语义也不会终身静默）；`interrupt_agent` 在 resolve 后复检调用方信号，已中止就不发出迟到的中断。用例 42 → 47。
- 0.2.6 — **彻底去掉配置通道**。删除 `Config` 导出与 `@deepseek-ai/schemastery` 依赖（peer / dev 一并去掉），`apply()` 的第二个参数降级为测试接缝（生产路径上 cordis 没有 schema 可校验，也就传不进值）。开关值只剩 `SWITCHES`（`poll: false`, `wait: true`），改值必须改代码发版，任何 patch 或配置文件都无法覆盖。行为不变，用例仍 42。
- 0.2.5 — **开关值从 bundle patch 移进代码**。`DEFAULTS`（`poll: false`, `wait: true`）成为唯一事实源：`Config` 的默认值由它派生，`apply(ctx, config)` 缺 key 时也回落到它，`cordis.patch.yml` 恢复成纯行描述（不再带 `config`）。行为不变——`poll` 关、`wait` 开。用例仍 42。
- 0.2.4 — **加两个开关 + 文案压成一句话**。`Config` 新增 `poll` / `wait` 两个布尔（默认 `true`），`apply(ctx, config)` 按开关决定注不注入；随包 `cordis.patch.yml` 把 `poll` 置 `false`（用户要求先关掉 `list_agents` 那条），`wait` 保持 `true`。文案压成一句：查看 = `不要反复查询子智能体状态，完成通知会自动送达；要中止就用 interrupt_agent。`，等待 = `不要反复调用 wait_agent，完成通知会自动送达。`；删掉「有独立工作就继续做；没有就结束本轮」（用户裁定多此一举）。指向 `interrupt_agent` 的那句从派发提醒移进查看提醒。用例 37 → 42（新增 5 例开关行为）。
- 0.2.3 — **提醒文案去啰嗦 + 派发不再注入**。文案从三句压到两句（每句只留一个事实或一条指令，≤120 字符，见「措辞约束」）：原先把同一件事（通知会自动送达、与是否查询/等待无关）说了两遍，还多一句「收到通知后再继续」。**范围收窄**：`classify()` 只认 `list_agents` 与 `wait_agent`，`DISPATCH_TOOLS`、`DISPATCH_REMINDER` 与匹配 `started subagent ` 的渲染文本兜底一并删除——判据是「本插件只为解决反复轮询」（用户 2026-12-10 裁决），`wait_agent` 按同一裁决保留。用例 45 → 37（提醒 32 → 24：删派发与兜底 8 例，新增「派发不注入」2 例）。
- 0.2.2 — 按官方 `publish.md` 的口径（与宿主共享实例的 dsh 包要同时声明 `peerDependencies` 与 `devDependencies`）补上 devDependencies 副本。实测效果：profile 的 `pnpm peers check` 里**本包的 missing peer 条目消失**（输出中包名 0 命中，残留条目都归因其他第三方包）。profile 侧不会因此多出第二份 `dsh-tools`：依赖包的 devDependencies 不参与安装，实测 `profiles\web\node_modules\@deepseek-ai\` 仍只有 `cosmokit`、`schemastery`。代价是作者侧 `pnpm install` 需要能访问 registry，写在 HANDOFF。
- 0.2.1 — 删掉派发提醒里的「避免用 list_agents 查看运行中状态，不要反复确认它是否还在跑。」：list_agents 是取子 agent 名字与路径的唯一来源，宿主给模型的说明又要求用它找协作者，这句与之正面冲突；防轮询的行为约束由查询提醒那段承担。**已装入 web profile 并实测生效**（旧会话也立刻用上了新 fiber，无需重启）。
- 0.2.0 — **新增模型可见工具 `interrupt_agent`**（动机、官方口径与被否决的替代方案见「中断工具」一节）。代码侧：`lib/index.js` 加 `inject = ['tools','subagents']` 与工具注册（用宿主的 `defineTool`，注册排在挂监听器**之前**，失败即抛）；`package.json` 加 optional peer `@deepseek-ai/dsh-tools`，`engines.dsh` 由 `>=0.2.1-rc.5` 收紧为 `>=0.2.2-rc.5`（唯一实测环境）。测试侧：新增 [test/interrupt.test.mjs](test/interrupt.test.mjs)（13 例）与取宿主模块的 [test/host-packages.mjs](test/host-packages.mjs)、[test/host-loader.mjs](test/host-loader.mjs)，提醒套件的桩 context 补上两个注入服务，合计 45 例全绿（提醒 32 + 中断 13）；两个 npm 脚本加 `--test-isolation=none`（沙箱 spawn 边界，见「验证状态」）。`test/`、`scripts/`、`PLAN-*.md` 都不在 `files` 白名单，不进包。本条撰写时未安装（是否已装现查 `dsh plugin --profile web why dsh-subagent-wait-reminder`）：P2 的解析前提已走查并可用脚本复核（见「宿主包怎么解析：装载前提」），**插件 fiber 的实际激活与 P3（真实中断）仍未运行验证**，验收判据见 [PLAN-v0.2.0.md](PLAN-v0.2.0.md)；可见性 P1 已在源码与本机活证据层面核实。
- 0.1.1 — **只加测试，`lib/index.js` 逐字节未改**（仍 7268 B / `878A22AB18B45554`）。新增 `test/reminder.test.mjs`（25 个用例）、`pnpm test`，`pnpm check` 升级为“语法 + 行为测试”。测试不在 `files` 白名单内，不进包。**线上仍是 0.1.0**（本次未打包、未安装）；要上线按上面流程装 0.1.1 并**重启 Host**——行为与 0.1.0 完全相同。
- 0.1.0 — 首个可安装形态（含 `dsh.bundle.patch` 与包内 `cordis.patch.yml`）。2026-11-02 装入 web profile，11-02/03 实测通过。

### 运行副本与源码的同步状态

安装副本里的 README 是打包那一刻的快照——文档不影响行为，两份有差异属正常，不是同步事故。可执行代码是否一致用下面的脚本对照，两行哈希相同即一致；装上去之后就该相同。装没装、装的是哪版一律现查 `dsh plugin --profile web why dsh-subagent-wait-reminder`，别拿本文任何一句当现状。

对照安装副本与源码是否一致（两行哈希相同 = 可执行代码一致）：

```powershell
$prof = Join-Path $(if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh' }) 'profiles/web'
foreach ($side in @((Join-Path $prof 'node_modules/dsh-subagent-wait-reminder'), (Get-Location).Path)) {
  $h = (Get-FileHash (Join-Path $side 'lib\index.js') -Algorithm SHA256).Hash.Substring(0,16)
  Write-Host "$side -> lib/index.js $h"
}
```

> 上面用 `$prof` 与当前目录拼接，不含任何写死的本机路径；在插件目录里执行即可。
