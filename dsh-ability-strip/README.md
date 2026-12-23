# dsh-ability-strip

> **AI 编写声明（如实披露）**：本插件的全部代码与文档由 AI 编写（DeepSeek 的 AI 编程智能体，在 DeepSeek Harness 会话中完成）。人类角色是需求方与评审验收方：提出需求、纠正设计、把关 code review、做最终验收和安装决策；代码本身没有人类手写的行。对 AI 生成代码有顾虑的使用者请知悉后再用。

DeepSeek Harness（dsh）Web GUI 输入框下方的**只读**能力条——挂在输入栏自己的 dock 里，和 persona 条同一排。它回答一个 GUI 默认看不见的问题：*这个会话到底有什么可用？*

**状态栏上只有一个标记：MCP**（0.17.0 起）。用户的原话是"状态栏上面只展示一个 mcp 的状态，其他的内容不要放到状态栏上面了，改成改到详细面板里面去。现在状态栏的空间不够用"。在此之前 dock 上有三个标记（火花 / 地球 / 扳手）；技能数、工具数、插件包数现在全部在明细面板里按组给出，一个都没丢，只是不再占状态栏的宽度。

| 位置 | 数据来源 | 显示什么 |
| --- | --- | --- |
| 状态栏·地球标记 | `ctx.tools.getAll(agent)`（本包宿主半边）+ 当前 preset 的 inventory | dock 上恰好一个标记，**没有第二格**。状态词、颜色类别（`tone`）与图标类别（`mark`）由 `lib/client.js` 的 `deriveMcpView()` 单一产出，具体 svg 由 `McpChip()` 按 `mark` 分派——两者是这里唯一的事实源，故不在表格里复写任何状态↔图标对应（会随状态机漂移） |
| 面板·状态条 | 工具读数 + 当前 preset 的 inventory | 顶部一行状态，文字取 `deriveMcpView().word`、配色取 `.tone`、说明取 `.note`，故障态附"查看原因"按钮。可达状态词约 16 个（含读取中、读取失败、已观察到、各类未知/失败/非当前态），完整清单以该函数各分支为准，不在 README 复写 |
| 面板·MCP 行 | 同上 | MCP 工具数与完整公共名（宿主禁止反解服务器名，所有工具收在「服务器归属不可确定」组里）；**当前 preset composition**（或没有 preset 时的 Loader 配置）与资源插件真实 phase |
| 面板·技能 行 | `skills/list`（浏览器 Remote） | 本会话可见的 skill 数量；每个 `/name`、`model+user` / `user-only`、描述、`whenToUse` |
| 面板·工具 行 | 同上（同一次读取） | 本会话 agent 被提供的工具**总数**；"非 MCP"那一列的逐条清单与参数体量 |
| 面板·插件包 行 | `pluginManager/listBundles` | profile 启用的插件包 |

### 工具读数的来源与诚实性

工具数来自宿主半边的 `ctx.tools.getAll(agent)`——与真实模型步骤使用的是同一个调用
（AgentLoop 在每个步骤前用 `ctx.tools.getAll(agent)` 捕获该步的工具集）。所以 `ctx.tools.restrict()` 的按 agent 削减、scoped 注册对全局工具的遮蔽，
都会如实反映在面板的工具行里。

这个读数是**注册表视图**，不是最终请求：插件可以在请求层再过滤一次而注册表看不见（本仓库的 `dsh-read-img` 曾这样做，0.1.15 起已改为只新增 `read_img`、不再过滤）。这不是谁坏了，是"注册了什么"和"这次请求发了什么"两个问题；
面板工具分区直接写出这个限制，免得读者误判数字虚高。

两条边界：

- `getAll(agent)` 返回作用域选中的根注册表条目：native 根下是可见工具，PTC 根下只有 `run_code`。
- 非 MCP 那一桶叫 `local` 而不是"内置"：schema 没有来源字段，插件注册的工具与 Harness 自带的工具在此无法区分，
  名字按已知事实取，不发明区分度。

没有活跃 agent 时，宿主退回**部署级注册表**并在面板标注"部署级注册表"（不是本会话数字，也不印本会话计数）；
如果宿主还记得该会话上次活跃时的答案，则原样返回并标 `stale` + `recordedAt`，面板写"上次活跃时"和时间。
这条记忆在进程内，不写文件、不读会话日志、不进浏览器存储；进程结束自然消失。

### 面板怎么读

点击状态栏那一行（`role="button"`，就是那个标记本身）展开**浮动**面板（fixed，portal 到 `<body>`，不推挤页面）：

1. **顶部状态条**：当前能证明什么就说什么；观察到工具不等于证明所有连接正常。故障时带"查看原因"按钮。
2. **搜索框**：一个框同时过滤 MCP 与工具两组，输入查询时这两行会自动展开，免得命中藏在收起行后。
3. **四行汇总**：MCP / 技能 / 工具 / 插件包，每行右侧给计数。**四行默认全部收起**，点某行才展开它的明细。
4. **判据与限制**：两句规则收进可折叠小节，不占正文高度。

刷新和关闭在面板头部。Escape 在搜索框有内容时先清空搜索、无内容时才关面板；故障弹窗打开时 Escape 归弹窗；
点击面板与锚点行以外的区域关闭（故障弹窗内点击不关面板）。工具描述直接取自模型看到的那份 schema（宿主侧超长截断并标 `…`），面板不掺猜测；每行最多显示两行描述。

### MCP 状态：只认注册表证据，不猜连接

`dsh-mcp-client` 只有在真正连上并列出工具后，才把 `mcp__<server>__<tool>` 注册进工具注册表；连不上就一个都不注册。
所以"注册表里有没有 MCP 工具"是浏览器唯一能拿到的连接证据。但宿主命名契约明确禁止从公共名反解服务器身份
（名字可能被规范化/截断，server 与 raw name 都可能含 `__`），本插件的宿主半边 `summarizeMcpTools()` 只按 `mcp__` 前缀分类，
把所有 MCP 工具收进一个标注"服务器归属不可确定"的组、显示完整公共名。

连上但一个工具都没暴露的服务器，与根本没连上的服务器，在注册表里完全一样。本插件**不把它们判为"已断连"**：
状态字是"本会话视图里没有 MCP 工具"，并说明"可能未连接，也可能被本会话的工具限制挡住"（若仍有配置行在加载中，则写"可能仍在加载，也可能被本会话的工具限制挡住"）。这是未知态，不是故障证明。

### 更新方式：按需重读（0.10.0 起不再推送）

早期版本在共享 `/api` 载体上另开过一条 SSE 路由（`/api/ability-strip/events`），**已移除**。现在这是一份"读数"不是订阅：
读取发生在**挂载、切换会话或预设、打开明细、点刷新**这四件事上。没有推送、没有**轮询**定时器（超时与焦点恢复各用一次性 `setTimeout`），不占常开连接。

代价：**数字是你上次读它的那一刻，不是此刻。** MCP 在你没重读的这段时间里掉线，界面不会自己变；重读才会反映。
打开明细会请求一次重读，但若上一次读取仍在途、或两次答案完全相同，界面不会立即更新——以面板头部的"读取于"为准。
四路读（skill 清单、inventory、bundles、工具）统一受同一个 20 秒上限约束，超时显示"读取超时，已取消"。

### 只有独立失败证据会弹窗；空视图不会

**"本会话视图里没有 MCP 工具"不是连接失败的证明**：`tools.restrict()` 可以合法移除 MCP 工具，MCP 客户端默认在连接失败后
仍保持 Loader row 为 `active`。所以只有 **Loader row 真正到达 `failed`** 才自动弹窗，标题"MCP 客户端加载失败"。
dock、状态条、汇总行和服务器块都消费同一个 `deriveMcpView()`，不再各自推导。

| 情形 | 标记 / 状态条 | 弹窗 |
| --- | --- | --- |
| 注册表观察到 MCP 工具且无失败 row | 已观察到 MCP 工具 | 否 |
| 观察到工具但另一个 row `failed` | MCP 客户端加载失败（绿色计数让位） | **是，一次** |
| Loader row 到达 `failed` | MCP 客户端加载失败 | **是，一次** |
| row 仍 `active`，但视图里没有 MCP 工具 | 本会话视图里没有 MCP 工具（未知） | 否 |
| inventory 读取失败 | MCP 配置读取失败 | 否 |
| 完全没配置 MCP（inventory 成功） | 未配置 MCP | 否 |
| 所有 MCP 行停用 | MCP 已全部停用 | 否 |
| 工具注册表读不动 | 工具清单读取失败 | 否 |

没人配置的功能、故意关掉的服务器、读不到配置、被策略限制掉的工具，都不凭无知定罪。inventory 是
`pending / ok / error / unknown` 四态，失败不会塌成空数组。

**当前 preset 才是当前会话的配置。** 宿主 inventory 同时返回部署 Loader `entries` 与可选 `agentPresets[].rows`。
有 roster 时模型面插件运行在选中 preset 的 composition 里。客户端用 session 标准 hook `useProjection("agentPreset")` 读已提交选择：
明确 id → 消费该 preset 的 rows；`null` → 仅在唯一 default 时推断并标注"按当前 default 推断"；`undefined` → 能力未就绪，配置未知；
id 不存在 / default 不唯一 → 配置未知，不冒充"未配置"；preset `broken` → 按宿主契约它的 rows 为空，状态条报"MCP 配置读取失败"并写明原因
（若 rows 仍有值，则 `broken` 作为"配置审计"提示随正常状态一并显示）；没有 roster → 退回 Loader `entries`。
projection 只带 preset id、没有 composition generation token，面板标题只说 preset id，不冒充 session 实际绑定的代际。

资源插件只有 `fiberPhase === "active"` 才写"已挂载"；`enabled` 只说明配置启用；"已挂载"仍不等于 MCP server 当前连通。
弹窗逐行显示宿主 `entries[].diagnostic`（Loader 启动失败的原文）；preset composition rows 按宿主契约不带该字段，
所以 preset 路径下即使 row `failed`，也只能写"宿主未提供具体报错"——有没有原因都如实呈现。

## 两半如何通话

浏览器看得到 skill 目录、插件包清单、MCP 配置行，但**看不到工具注册表**。缺口由本包宿主半边补上，走 DSH 自己的 RPC 载体
（`connection.rpc.call`），与内置 Remote 同一套鉴权与超时：

```js
browser:  connection.rpc.call("/api", "ability-strip", { sessionId })   // 读一次
host:     { type: 'server-response', rpcId, result: { ok: true, value: {...} } }
```

`result.value` 字段（严格按宿主实现）：`scope`（`agent` / `global`）、`totalTools`、`servers`（一个明确标注"服务器归属不可确定"的
MCP 工具组，含完整公共名、描述、参数体量）、`local`（非 MCP 工具）、`readAt`；记忆作答时另有 `stale: true` 与 `recordedAt`。
一条路由，一个动词（POST），没有流路由。

## 它放在哪，为什么保持窄

能力条注册进 `conversation.composer.dock`——输入栏自己的 dock 元素，在输入行**之后**渲染，所以能力条在输入框下方。
`conversation.input.dock` 在输入框*上方*，别挪回去。

那条 dock 与其他部件共享一条 flex 行（会话统计、persona 条、上下文计等），`width: 100%` 会强迫整行溢出。
所以包裹层是 `flex: 0 1 auto`（按内容定宽），面板是 portal 到 `<body>` 的 fixed 浮层，打开不改布局。
状态栏只有一个 MCP 标记；**唯一的例外**是整次 `load` 抛错时，dock 在该标记下方额外显示一行"读取失败：<原因>"——
这是为了让失败可见，不占横向宽度。

## 构造上就是只读的

浏览器半边只调三个只读 Remote（`skills/list`、`pluginInventory/list`、`pluginManager/listBundles`）加本包宿主路由；
宿主半边按需读 `ctx.tools.getAll(agent)`：命中当前答案缓存（且 scope 与 agent 存活状态一致）时直接返回、不读注册表；未命中时**先读一次注册表**，若此刻没有活跃 agent 且本会话有历史记忆，则用那份带时间戳的记忆覆盖刚读到的部署级结果。因此记忆路径也会读一次注册表——回退发生在读取之后。`tools/change` 会失效当前缓存。不写文件、不读会话日志、不持久化任何东西。唯一的运行时状态是本进程内的两张有界表
（当前答案缓存 + 每会话上次读数），`dispose()` 时清掉。自带控件，不加载 Harness Client 包；主题色引 `--dsw-alias-*` 变量，圆角用 `--dsw-radius-lg`。只有少数几处 token 带字面回退值（如面板背景、边框、圆角），多数颜色 token 无回退——宿主提供这些变量，缺失时那部分按浏览器默认渲染。

## 已知限制

- **数字是上次读数的那一刻**，不是此刻；重读发生在挂载、会话/预设切换、打开明细、点刷新四处。
- **连上但零工具、与没连上无法区分**：两者都落到"本会话视图里没有 MCP 工具"这一未知态，不判定是否断连。
- **服务器名不可反解**：宿主禁止解析 MCP 公共名，面板只给未归属组 + 完整公共名。
- **preset 路径没有失败原文字段**：composition rows 按契约不带 `diagnostic`，只能显示"宿主未提供具体报错"。
- **四路读统一 20 秒上限**，超时显示"读取超时，已取消"；补偿读用最新调用方的意图。
- **没有常开连接**，没有轮询定时器（超时/焦点用一次性 `setTimeout`）；旧版 SSE 已移除。
- **数字是注册表视图**，请求层的二次过滤（如 `dsh-read-img` 隐藏 `read_image`）不在其中。
- **PTC 根注册表下只计 `run_code`**：`getAll(agent)` 返回的是根注册表的条目，不是程序内绑定的全部工具。


Loader 行带 `entryId`、`moduleName`、`meta`、`enabled`、`fiberPhase`，失败时还带 `diagnostic`（真实报错）——**没有配置**，所以配置里的 `serverName` 从 inventory 拿不到。宿主明确禁止把 MCP 公共工具名反解成服务器名（名字可能被规范化/截断，server 与 raw name 都可能含 `__`），所以面板把所有 MCP 工具收进一个标注「服务器归属不可确定」的组、显示完整公共名；Loader 行保留自己的行 id（按 `entryId` 现取，不在这里写死具体值）。

## 安装

**安装形态（按查法现取）**：本机历史实测是 `file:` tarball 拷贝安装、不是 link（`node_modules/dsh-ability-strip` 是解包的普通目录，编辑这份源码树影响不到运行中的安装）。**是否仍为 link、当前登记版本与路径、安装介质一律按 [INSTALL.md](../INSTALL.md) 的查法现查**，这里不写死现状（会过期）。

跨插件铁律（只从 tarball 安装、为什么禁 `link:`、发版流程、排错表）见仓库根 [INSTALL.md](../INSTALL.md)——本文件不复述，只放本插件自己的命令。历史决策（为什么改名、为什么拒绝 link）见文末附录。

### 打包 / 安装 / 升级

```powershell
# 方式 A：本机打包后安装（站在本插件目录里；仓库 clone 在哪都行）
pnpm check                                   # 四项检查，必须全部 RESULT: PASS
pnpm pack --pack-destination dist
node scripts/verify-pack.mjs dist\dsh-ability-strip-<版本>.tgz
# plugin_manager: action=install_bundle, target=<本机绝对路径>/dist/dsh-ability-strip-<版本>.tgz
# 有浏览器半边，刷新页面一次即可

# 方式 B：git 源直接安装（免打包、不产生 dist/，任何目录执行，需联网）
# plugin_manager: action=install_bundle, target="git+https://github.com/whengu/dsh-plugins.git#<完整 40 位 SHA>&path:/dsh-ability-strip"
```

两种方式等效，可各机器混用；对比与取舍见仓库根 [INSTALL.md §11.2](../INSTALL.md#112-两种方式怎么选)，方式 B 的验证状态见 [§11.4](../INSTALL.md#114-方式-bgit-源直接安装)。

每次发版**递增版本号**；同一包换版本走 `plugin_manager` 的 `remove_bundle` + `install_bundle`（已装包直接 `install_bundle` 会被 `already-installed` 拒绝）。方式 A 的 `dist/` 留在原地（profile 记录 tarball 的本机绝对路径，之后重装还要用）。卸载：`plugin_manager` `remove_bundle`。

**换机器**：每台机器用上面任一方式装各自的一份。完整流程见仓库根 [INSTALL.md §11 跨机器使用](../INSTALL.md#11-跨机器使用多台机器)。

### 验证

- 页面输入框下方出现**一个** MCP 标记（状态词/颜色/图标类别以 `deriveMcpView()` 的 `word`/`tone`/`mark` 为准，不在此写死对应关系）；点击它展开面板：顶部状态条 + 四行汇总可见，**四行默认全部收起**，点某行才展开该行明细；再点收起。
- 安装形态是普通目录而非源码链接（`$prof` 的取法见 [INSTALL.md §11.5](../INSTALL.md#115-升级)）：
  ```powershell
  $prof = Join-Path $(if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh' }) 'profiles/web'
  (Get-Item (Join-Path $prof 'node_modules/dsh-ability-strip') -Force).LinkType   # 空 = 普通目录
  ```
- `dsh plugin --profile web why dsh-ability-strip` 有记录；`dsh --profile web --dump-config` 能看到本包 entry。

### 回滚

```powershell
# 用 plugin_manager: remove_bundle → install_bundle（target 传本机旧包绝对路径）+ 刷新页面
```

不要改源码当回滚用——源码与运行副本无任何链接。

### 安装记录

- **2026-10-28**：0.3.0 首装（旧路径 `default-workspace\dsh-ability-strip`）；页面实测 `skill | 22 | MCP | 29`、明细展开/收起、29 个工具名、故障弹窗全过。
- **2026-11-03**：随单仓库迁移移至 `dsh-plugins\dsh-ability-strip`，profile 从新路径重新登记（相同字节重装，`lib\client.js`/`lib\index.js` 安装副本哈希与源码一致、`LinkType` 为空、`why` 有记录）。

`dsh plugin add` 会转发给 profile 内的 pnpm，并自动把包追加进 `dsh.profile.bundles`（因为声明了 `dsh.bundle.patch`）。

**两半的生效方式**：
- 只改浏览器半边（`lib/client.js`）→ 刷新页面即可，Host 不用管。
- 改宿主半边（`lib/index.js`）→ **不要预设"必须重启"**：本机 0.2.0 / 0.3.0 / 0.4.1 都有装完未重启即生效的实测记录，而通用文档说"必须重启"。这条分歧未归因；判生效用运行态行为现查（例：MCP 工具是否以完整公共名显示），探不到再考虑重启。详见仓库根 [INSTALL.md](../INSTALL.md) §15.1 的实测记录。

## 附录：为什么拒绝 `link:` 和目录安装（历史决策记录，不是当前形态）

以下记录当初的决策依据：为什么安装介质必须是 tarball、为什么坚决不用 `link:`。**当前安装不是 link**（见上节）；跨插件的通用机制分析见仓库根 [INSTALL.md](../INSTALL.md) 第 1 节，这里只留本插件独有的实测记录。

### 为什么在这里 `link:` 安装不安全——实测，不是假设

`dsh-client-modules` 用 `sourceKey(loaderName, baseUrl)`（即 `${baseUrl}\0${loaderName}`）把 `sources` / `table` 表里的客户端 bundle 绝对路径记下来，`captureArtifactBaseline()` 再 stat 这个路径推导 revision。该表在 Loader 行变化前不重解析——`processOne()` 会在行变化时 `sources.delete(sourceKey)` 清掉旧项（不是无条件"永不失效"）。

`link:` 安装记下的就是源码目录。卸载、从 tarball 重装、改 profile 都不清这个缓存：Host 会一直发工作树的文件，直到重启。这在本机实测到过——boot graph 发的是源文件的 revision，profile 里的拷贝原封未动。

不需要重启的修复是**换包名**：新的 specifier 就是新的缓存 key，第一次解析发生在 tarball 进 profile 之后，钉住的就是拷贝。这就是本包叫 `dsh-ability-strip` 而不是早先 `dsh-runtime-inspector` 身份的原因。

### 为什么是 tarball 而不是目录 / `link:`

已对照 pnpm 文档和 DSH 自己的 spec 解析器验证：

| spec 形态 | pnpm 结果 | DSH 解析为 |
| --- | --- | --- |
| `<绝对路径>.tgz` | store 里的解包拷贝 | `tarball` |
| `<绝对目录>` | **符号链接**，等同 `pnpm link` | `path` |
| `link:<绝对目录>` | **符号链接** | `path` |

pnpm 文档直说：从目录安装"会在 `node_modules` 里创建符号链接，等同于运行 `pnpm link`"。符号链接意味着改这棵树会不经评审直接改活的 UI，所以两种非 tarball 形态都被有意拒绝。

## 文件

| 路径 | 角色 |
| --- | --- |
| `README.md` | 插件说明 + 本插件安装命令（跨插件规约见仓库根 `../INSTALL.md`） |
| `HANDOFF.md` | 交接档案（状态快照/哈希/教训/决策记录） |
| `cordis.patch.yml` | 往 Loader 插入承载本包的 Host 行 |
| `lib/index.js` | 宿主半边：读 `ctx.tools.getAll(agent)`，按需服务 `POST /api/ability-strip`，并在内存里记住每个会话上一次由活 agent 给出的答案 |
| `lib/client.js` | 浏览器半边：能力条本体，lazy-CJS `__ModuleLoader__` 形态 |
| `scripts/` | 四项验证检查（见下） |
| `dist/*.tgz` | 构建出的安装介质，不入 git |

## 环境要求

- DSH `>=0.3.0-rc.4`（声明为 `engines.dsh`，安装和启动时强制；本包只在 DSH 0.3.0-rc.4 上验证过——`ctx.tools.getAll()` 自 0.2.3-alpha.2 起提供——因此下限取 0.3.0-rc.4，未验证的旧宿主会被引擎校验拒绝）

`engines.dsh` 很重要：没有它，一次改变客户端 slot API 的 DSH 升级会在运行时静默失败，而不是拒绝安装。有意不声明 `engines.node`——本包不添加任何 Node 版本相关的 Host 代码；Node 版本下限由 DSH 自己约束（本机宿主声明 `engines.node: >=24.9.0`，具体值按宿主 `package.json` 现查），本包不重复声明一个可能过期的范围。

按官方 manifest 参考：

- `engines.dsh` 独自决定；声明它时 `peerDependencies` 被忽略，且预发布版本参与范围匹配——这就是 `>=0.3.0-rc.4` 能匹配本仓库实测范围内的预发布版本的原因。当前运行版本按查法现取（`dsh --version` 或宿主 `package.json` 的 `version`），不在这里写死——版本会变，写死就过期。
- `dsh.manifestVersion: 1` 标记 manifest 格式（与 npm、Session 版本无关）。
- `dsh.bundle.patch` 可以是一个路径或有序列表；本包用一个。
- 不兼容的 **bundle** 在启动时跳过并列入 `skippedBundles`，不会崩掉应用；不兼容的 **tarball 安装**在安装后判定再回滚。这就是范围要声明在这里而不是留空的原因。
- `dsh.client.external` 只用于非基线模块请求。本 bundle 只 import `react` 和 `react-dom`，两者都在 shell 的静态表里，所以不需要 `external` 条目。**不加载任何 Harness Client 包**是刻意的，理由见「已知限制」与仓库根 `INSTALL.md` §15.3。

## 构建

没有构建步骤。`lib/client.js` 直接按模块系统期望的 lazy-CJS 形态编写——一次 `window.__ModuleLoader__.load({ id, factory })` 注册，factory 只 `require` 基线模块。Host 原样发这个文件，revision 由 mtime/size 推导，无需编译。`scripts/` 里的检查就是编译器本该提供的安全网，且不需要浏览器就能跑。

## 验证

不涉及浏览器。四项检查直接对着真实源码跑：

```sh
node scripts/check-host.mjs              # mcp__ 前缀分类（不反解服务器名）、路由信封契约
node scripts/check-bundle-contract.mjs   # loader 注册 + slot + inject 契约
node scripts/check-render.mjs            # 渲染能力条的每一种显示状态 + 按需读取契约
node scripts/check-equivalence.mjs .     # 收起态与冻结基线逐节点比对
pnpm check                               # 以上四项一起（package.json 的 scripts.check）
node scripts/verify-pack.mjs <tarball>   # 单独一项：tarball 与本树一致，引用齐全（不在 pnpm check 内）
```

每项钉死什么（按当前四个检查脚本，0.10.0 移除推送后重写）：

- **check-host** 导入 `lib/index.js`，钉死宿主半边：MCP 工具只按 `mcp__` 前缀分类，**不再按最后一个 `__` 反解服务器名**（宿主命名契约明确禁止反解，server 与 raw name 都可能含 `__` 且可能被规范化）；所有 MCP 工具落在一个标注"服务器归属不可确定"的组、显示完整公共名，非 MCP 名不得混入。随后检查：工具描述与参数体量如何上 wire（超长截断但 `schemaChars` 仍是完整测量）、`collectParamNames` 的深度/宽度/扇出三重边界与自引用收敛、`localeCompare` 排序、`Config` 默认值与三个常量一致且拒绝负值。读路径用真实链路驱动 `createToolSummaryReader`：自定义上限必须同时到达 `local` 和 MCP 工具，`maxRememberedSessions` 必须真的把记忆表限制在 N 条（用多个 live-agent 会话驱动，而不是平凡真值）。缓存部分：`tools/change` 恰好失效一次、重复读取不碰注册表、活跃 agent 的 liveness 变化强制重读；两个 map 的上界彼此独立——`maxRememberedSessions: 1` 时记忆表只剩 1 条，而当前答案缓存仍保持 `MAX_CACHED_SCOPES`（用 `scopes` getter 断言，防止一个 knob 悄悄缩掉另一个上界）。
- **check-bundle-contract** 用一个桩 `window.__ModuleLoader__` 求值 `lib/client.js`，断言 factory id 等于包名、只 require 基线模块（`react`、`react-dom`）、导出的 `inject` 列表覆盖实际读取的每个 Remote 和 service（含 `connection`），且 `apply()` 恰好往 `conversation.composer.dock` 注册一个组件、inject face 暴露 `load` 且*不*遮蔽内置 `sessionId` prop。基线允许表只留 React，并单列一条断言：**只要 `require` 里出现任何 `@deepseek-ai/*` 就失败**——把官方那条「不加载 Harness Client 包」从注释变成会红的检查。读取路径还钉死 abort 与超时表达式（`activeRead`、`pendingOptions`、`void run(pending)`），并**行为性地**驱动真实的 `load` face：让四个 Remote 永不返回再 abort，断言 `loadAll` 仍然落地、且四块都报"读取超时，已取消"——文字断言抓不到这种挂起。
- **check-render** 用一个保真的 hook 运行时构建树：槽位按组件实例隔离、`useEffect`/`useCallback`/`useMemo` 做依赖比较。断言每种状态下读者可见的文本：首绘、已加载、**Loader row `failed` → MCP 客户端加载失败并弹窗**、**连通服务器 + 另一个 failed row → 故障优先于绿色计数**、**`active` + agent 视图零 MCP 工具 → 未知不弹（`tools.restrict()` 反例）**、**global/stale 带服务器时汇总、徽标与服务器块都标非当前**、**ready → refresh throw → 旧成功状态失效**、**preset-only failed row 与资源插件 loading phase**、**inventory 单独失败 / 全禁用 / 未配置各自区分**、展开态四个分区、skills/bundles/工具各自独立失败、load 抛错。还钉死：收起态不构建任何明细树、无 Markdown 星号泄漏、Enter/Space 键盘往返、关闭面板后焦点回到行、**故障标记可点击且点击真的打开对话框**、**同一次挂载内 live→stale 的转换**、技能读取失败不渲染「0」徽标、**搜索同时过滤非 MCP 与 MCP 两个分区**（含按参数名命中）、以及不可序列化 schema 明确标「参数体量未知」。
- **check-equivalence** 用工作区渲染一组 payload（含能触发 MCP 故障的分支），把**收起态整棵树**与 `scripts/collapsed-baseline.json` 里冻结的那棵树逐节点比对；单测只钉住具体事实，改一个 tooltip 或某个状态的胜出顺序仍会通过，这个能抓住。基线**放在仓库里**而不是做成一个 git revision：0.17.0 有意把 dock 从三个标记收成一个，而任何包含新树的提交都晚于这次改动本身，revision pin 表达不了这个决定；冻结成 JSON 之后，契约变更在 diff 里可见，`--write-baseline` 是唯一接受它的动作。基线还要求「恰好一个 MCP 标记、且没有技能 / 工具 / 插件包标记」，所以重基线没法把删掉的标记又洗回来。它同时**收集并执行每个点击处理器**（抛异常单独报告，与树差异区分），并渲染**展开态**确认面板确实打开、不为空。基线文件与比对双方都会把完整的日期时间子串归一化为 `<datetime>`：客户端按读者语言环境格式化 `recordedAt`，形状保真、文案随环境；日期缺失仍然比对得出。
- **verify-pack** 解开 `.tgz` 与本树逐条比对（`package.json` 按值比，因为 pnpm 会重写其格式），并检查 `main` / `exports` / `files` / `dsh.bundle.patch` 引用的每个文件确实在载荷里。

这些检查各自做过变异验证：把承重的一行改回去，对应的检查必须变红并打印具体差异，然后还原到字节一致。已验证过的包括：`samePayload` 漏比 `stale`/`scope`/schema 字段、hook 桩退回共享槽位、工具数改用 `local.length`、`collectParamNames` 的 `allOf` 不递增深度、`readToolSummary` 与 `summarizeMcpTools` 丢掉 `limits`、`bound()` 不限制、MCP 分区不按 query 过滤、展开按钮 aria-label 改掉、等价性展开态强制为空、四路读取里少一路 `abortable`（挂起与文字两条断言同时变红）、`cached` 与 `remembered` 共用 `maxRememberedSessions`（`scopes` 断言变红）、超时文案退回"读取已取消"（四块同时变红）。

这些能抓住 `node --check` 抓不住的：未定义标识符、写错的 slot 名、读了 Remote 却没声明对应 inject、以及与 MCP 客户端约定不一致的工具名拆分。

## 验证状态

- `pnpm check`（check-host / check-bundle-contract / check-render / check-equivalence）在当前树上全部通过（跑一遍，输出就是证据）。
- **0.18.18 · 宿主半边适配 DSH 0.3.0：`ctx.tools.schemas(agent)` → `ctx.tools.getAll(agent)`**（2026-12-22）。升级指南 `v0.2.3-alpha.2` 的 `tool-registry-roots` 条目说明 `schemas()` 已移除、改用 `getAll()`；0.3.0-rc.4 已确认没有 `schemas()`。`getAll()` 返回作用域选中的根注册表条目（native 根下即可见工具），字段与旧 schema 同源（name/description/parameters）。测试桩与文档同步更新；四个门禁 PASS。`engines.dsh` 由 `>=0.2.0-rc.2` 提到 `>=0.3.0-rc.4`（只有该版本起的行为经过验证；旧宿主会被宿主拒绝，而不是通过校验后静默读取失败）。插件仍保持禁用。0.18.18 在 0.18.17 基础上订正复审指出的两处文档表述（README 对 `getAll()` 引入版本、HANDOFF 运行副本/profile 登记）。
- **0.18.0 · 修正 0.17.2 复审的 3 条阻塞**（2026-11-26）。0.17.2 独立评审 FAIL：①读数没绑定 preset 代次，切换预设/失败重试会把旧值当当前；②stale/global 读数压制独立的 Loader `failed`；③按最后一个 `__` 反解 MCP 公共名会误归属。0.18.0：读成功时记录 `sessionId + presetId` provenance，代次不符即隐藏旧明细；失败优先级前移，非当前读数仍保留限定词；宿主 `summarizeMcpTools()` 取消服务器反解，改为单一未归属组 + 完整公共名。16 条变异全部被抓并逐字节还原；四个门禁与仓库级校验通过。宿主半边本版有改动，是否已生效按运行态判据现查（工具名是否以完整公共名显示），不预设「必须重启」。
- **0.18.13 · 状态↔图标对应彻底写查法**（2026-11-27）。0.18.12 评审 2 阻塞：L11 仍写死 4 组图标↔状态对应却称"不枚举"，L12 称"颜色取自 `.word`"与代码相反（实际 `.tone` 配色、`.mark` 定图标类别，svg 在 `McpChip()`）。本版删除全部具体对应与状态词清单：L11/L12/L174 一律指向 `deriveMcpView`（word/tone/mark）与 `McpChip`（svg）作唯一事实源，历史条目措辞同步。代码未改，四个门禁与仓库级校验通过。**宿主半边未改，客户端刷新即可。**
- **0.18.12 · 状态枚举改为写查法，终止漂移循环**（2026-11-27）。0.18.11 评审 2 阻塞：README 表格枚举 9 个状态词却称"说全"（实际 16 个）、把配置读取失败与客户端加载失败混为同一种红色图标。连续多轮评审都在追 README 静态枚举与代码动态状态机的差异，本版不再补枚举：L11/L12 改为指向 `deriveMcpView`（唯一事实源），不写会漂移的清单；故障矩阵的状态词"读取失败"写准为"工具清单读取失败"；安装形态写成纯查法。代码未改，四个门禁与仓库级校验通过。**宿主半边未改，客户端刷新即可。**
- **0.18.11 · 修正 0.18.10 评审的 1 条阻塞 + 2 条建议**（2026-11-27）。阻塞：验收条目写"未连接"图标，但代码里零工具是未知态、图标类别由 `deriveMcpView().mark` 决定而非固定对应；改为不写死图标与状态的关系、指向代码函数。另修正历史条目措辞。代码未改，四个门禁与仓库级校验通过。**宿主半边未改，客户端刷新即可。**
- **0.18.10 · 修正 0.18.9 评审的 2 条阻塞 + 3 条建议**（2026-11-27）。阻塞：README 说"所有 token 都带字面回退"与代码相反（25 处 alias token 仅 2 处有回退）；README 说"DSH 不声明 Node 范围"与宿主相反（宿主声明 >=24.9.0）。两条改为按实际/按查法。另在提示语中补入圆角 token（`--dsw-radius-lg`）、删一段孤立 JSDoc。代码仅注释与脚本提示语字符串变化，无行为改动；四个门禁与仓库级校验通过。**宿主半边未改，客户端刷新即可。**
- **0.18.9 · 修正 0.18.8 评审的 1 条阻塞 + 3 条建议**（2026-11-26）。阻塞：README 说"自带控件只引 `--dsw-alias-*`"，但代码还用了 `--dsw-radius-lg`；改为分别说明颜色/圆角 token，脚本注释同步。另把安装形态写成纯查法、修正一处 TAB 排版。代码未改，四个门禁与仓库级校验通过。**宿主半边未改，客户端刷新即可。**
- **0.18.8 · 修正 0.18.7 评审的 2 条阻塞 + 3 条建议**（2026-11-26）。B1：README"改用会话记忆时不读注册表"是错的——宿主在记忆回退判断前已无条件读一次注册表，现按代码事实改正；B2：验证命令块错把 verify-pack 当第四项、pnpm check 写成"前三项"，现对齐四项 check + 单独的 verify-pack。另清理写死的 Loader 行 id、安装形态快照，弹窗文案不再把 preset 结构性无报错字段说成"这次没给"。代码仅改一处弹窗文案（N3）；四个门禁与仓库级校验通过。**宿主半边未改，客户端刷新即可。**
- **0.18.7 · 移除过期的运行时版本快照**（2026-11-26）。0.18.6 评审的 1 条阻塞：README 写死"运行中的 0.2.1-rc.2"是过期事实（宿主实际 0.2.2-rc.1）。改为查法（`dsh --version` / 宿主 package.json），不写死版本；并清理版本历史里的字段名复述。代码未改，四个门禁与仓库级校验通过。**宿主半边未改，客户端刷新即可。**
- **0.18.6 · 修正 0.18.5 评审的 3 条阻塞 + 3 条建议**（2026-11-26）。README 三处描述与代码相反：①preset broken 实为"配置读取失败"而非"配置未知"；②宿主半边有缓存，不是每次都读注册表；③Escape/外部点击关闭有前提（搜索优先清空、弹窗让位、锚点排除）。另修正 pending 分支条件、"没有定时器"字面、附录里缓存字段名的错误表述（正文已用宿主实际的 `sourceKey` / `sources.delete`，此处不再复述旧字段名）。代码未改，四个门禁与仓库级校验通过。**宿主半边未改，客户端刷新即可。**
- **0.18.5 · 通篇重写 README 描述性正文**（2026-11-26）。0.18.4 评审 FAIL 的 6 条阻塞全部来自 README 保留的旧结构（tools 标记章节、"报未连接"、"打开必新"、"全局注册"、收起态不印读取失败等）与当前代码/宿主契约不符。0.18.5 不再逐行补丁，而是把描述性正文整体重写为与当前状态模型一致的版本：工具读数的来源与诚实性、面板读法、MCP 只认注册表证据、按需重读四处时机、失败弹窗与 preset 配置、两半通话字段清单、放置与只读构造、已知限制。同时清理非阻塞建议里的计数/路由数/安装快照等过期断言。代码未改，四个门禁与仓库级校验通过。**宿主半边未改，客户端刷新即可。**
- **0.18.4 · 修正 0.18.3 评审的 4 条文案阻塞**（2026-11-26）。评审逐条审查用户可见字符串，判定四条与宿主契约/代码不符：①README 三处仍说「原因只在 Host 日志里 / 能力条说不出为什么」，但代码已渲染 `diagnostic`；②弹窗把宿主字段名 `diagnostic` 直接给用户、并把 preset 路径结构性无该字段说成「这次没返回」；③判据折叠区说「只在打开明细或点刷新时重读」，实际挂载/会话/预设切换也读；④README 说面板按服务器分组，实际因宿主禁止反解只给未归属组。0.18.4 成套修正文案，并加 M22/M23 变异与重读时机断言。23 条变异全部被抓并逐字节还原；四个门禁与仓库级校验通过。**宿主半边未改，客户端刷新即可。**
- **0.18.3 · 修正 0.18.2 评审的 2 条阻塞**（2026-11-26）。评审判定两条用户可见文案不合格：①故障弹窗写「具体报错只写在宿主日志里，页面上拿不到」，但宿主 `pluginInventory/list` 的 `entries[].diagnostic` 确实返回失败原文，插件读入却从不渲染——是假陈述；②面板 preset 标题里的「运行代次可能不同」不对应任何宿主字段，读者无法指代或验证。0.18.3：故障弹窗逐行渲染 `diagnostic`（无值时明确写「宿主未提供具体报错」）；preset 标题去掉不可验证的从句；新增 M19/M20/M21 变异。20 条变异全部被抓并逐字节还原；四个门禁与仓库级校验通过。**宿主半边未改，客户端刷新即可。**
- **0.18.2 · 移除无法对应宿主字段的免责话术**（2026-11-26）。用户指出 0.18.1 状态条里的「其余连接状态未知」不知所指——宿主没有任何逐服务器连接状态字段，这句话不是在报告状态，而是用状态语气说"我没数据"，且同时出现在状态条、MCP 汇总 tooltip、dock tooltip 三处。0.18.2：观察到工具的 note 置空，只保留 `已观察到 MCP 工具` 这一条能被注册表证明的事实；配置状态由下方 MCP 行呈现。新增门禁：状态条只能有状态词、MCP tooltip 不得出现「其余 / 未知 / 已启用客户端」；新增 M18 变异专门抓这类免责话术。17 条变异全部被抓并逐字节还原；四个门禁与仓库级校验通过。**宿主半边未改，客户端刷新即可。**
- **0.18.1 · 两处界面修正**（2026-11-26）。用户指出：①状态条在观察到 29 个 MCP 工具时仍写「0 个已启用客户端 · 其余连接状态未知」，自相矛盾；②面板明细默认展开，用户要求默认收起。0.18.1：状态条 note 不再拼客户端行数，面板四行默认全部收起，点击某行才展开。新增「状态条文案不得与观察值矛盾」与「四行默认收起」回归；16 条变异全部被抓并还原；四个门禁与仓库级校验通过。该版 note 里残留的「其余连接状态未知」于 0.18.2 移除。**宿主半边未改，客户端半边刷新即可。**
- **0.17.2 · 统一 MCP 状态模型，修正 0.17.1 复审的 5 条阻塞**（2026-11-26）。0.17.1 复审 FAIL：连通项掩盖失败项、global/stale 在面板冒充当前值、整次重读失败保留旧成功态、inventory 忽略 preset rows 且资源 phase 误判、全禁用误报未配置。0.17.2 不再分散拼状态：`projectMcpInventory()` 按当前 session preset 解析配置，`deriveMcpView()` 一次产出 dock / 状态条 / 汇总 / 服务器块共用的视图。14 种 payload、14 条变异全部通过并逐字节还原；四个门禁与仓库级校验重新通过。宿主半边未改。
- **0.17.1 · 修正 0.17.0 评审的两条状态语义阻塞**（2026-11-26）。0.17.0 独立评审 FAIL：`tools.restrict()` 移除 agent 可见 MCP 工具会被误报为连接故障；inventory 单独失败会塌成“未配置/0 个”。0.17.1 把自动故障收窄到 **Loader row 真正 `failed`**，并把 inventory 建模为 `pending / ok / error` 三态。新增两条回归场景与两条变异（M5/M6），六条变异全部被拦下且逐字节还原。四个门禁重新通过；宿主半边未改。
- **0.17.0 · 状态栏只剩一个 MCP 标记，面板换成"状态条 + 汇总行"**（2026-11-25）。验证记录：四个门禁全绿；四个变异全部被拦下且还原到字节一致 —— M1 往 dock 加回第二个标记（check-render 与 check-equivalence 同时转红）、M2 默认展开全部四行、M3 把"MCP 客户端加载失败"写成"连接正常"、M4 让搜索不再自动展开被过滤的行。**DOM 行为仍未自动化**（本仓库没有 DOM 测试入口），"点标记真的弹出面板、点行真的展开、Escape 真的只关面板"必须由用户在界面上点一次；宿主半边（`lib/index.js`）本版一字未动。
- **0.10.0 真机验证**（2026-11-09）：活跃会话上显示 `工具 72`，tooltip "本会话 agent 被提供的工具总数（含 MCP）：72"；面板 `工具 44 · 注册表 · 本会话 agent 视图 · 共 72 个：下列 44 个非 MCP，上方 MCP 分区 28 个`。早期的推送路由（0.4.0–0.9.x，`GET /api/ability-strip/events`）已移除，其历史验证记录不再适用。
- **0.5.0（剥离 primitives）已在真机上验证**：装 0.5.0 后硬刷新，自绘 3 个 svg 正常渲染（`stroke` 计算值 = `--dsw-alias-label-primary`），面板布局与 tag 对齐正常、刷新按钮确实发出请求，20 秒空闲零请求，源码零 `setInterval`/`setTimeout`。宿主半边未改，故当时无需重启。
- **0.6.0（历史记录）**：新增 `local` / `scope` 字段时，当时按文档流程重启过 Host 才验证宿主半边。旧宿主下 `totalTools` 仍能显示，非 MCP 清单会空、scope 显示部署级注册表（**不是本会话数字**）。这段是历史实测，不代表后来版本必须重启——生效判据现查，见上文「两半的生效方式」。
（**已重启验证**：tools 72、标注"本会话 agent 可见"、非 MCP 工具名清单非空）
> 以下 0.3.0–0.9.x 的记录是**历史归档**：那时插件有一条 SSE 推送路由
> （`GET /api/ability-strip/events`）和 `openEventStream`，0.10.0 起这些代码
> 与其测试已全部移除，改为按需读取。当前检查内容以「每项钉死什么」一节为准。

- **0.7.0（图标化 + 工具描述）已部分真机验证**：收起态三个标记只剩图标与数字（`23 / 28 / 72`），行宽 132px → **114px**；`aria-label` 与 tooltip 保留完整状态文案。**工具描述需再重启一次宿主**才出现——描述由宿主产出，运行中的宿主仍是 0.6.0；客户端已按"旧宿主只给名字"降级（`asTool`），不会渲染成 undefined。
- 变异矩阵（0.4.0 本轮实测，19 条，每条都确认检查会失败并逐条还原到字节一致）：去掉隐藏标签页护栏、去掉 `samePayload` 抑制、去掉 in-flight 闩、去掉"打开面板即读"、去掉卸载时关流、重新加回 15 秒 `setInterval`、让变更流去读注册表、去掉宿主 unload 关流、重命名宿主路由名、只改浏览器侧路由名、去掉宿主 abort 监听、**去掉 `error` 监听、去掉"一次故障只补读一次"这层闸、不重置这道闸、去掉"切回标签页重开死流"、把重开改成无条件重开（会重复开流）、去掉拆除时的 `detach`、去掉拆除时对 unload 集合的删除**——全部被对应检查抓到。
- 同上但**未被任何断言覆盖**的一处，如实记下：`openEventStream` 里 `send()` 的 `catch`（`controller.enqueue` 抛错时走 `shutdown`）目前**没有任何可触发的路径**——只有"流被关闭/置错但拆除没跑"才会走到它，而代码里所有关闭点都先走 `shutdown`。把 `catch` 改回"只置标志不拆除"，检查仍然全绿。这条修复是对的安全网，不是被测试证明的行为；加测试只能靠给生产代码塞一个测试专用入口，判定不划算。
- `verify-pack` 是打包介质比对：0.3.0 / 0.4.0 / 0.5.0 打包时均通过。README 这类文档改动会让已打包的 tarball 与当前树不一致——发下一版时重新 `pnpm pack` 后再跑。
- **0.3.0 曾在运行中的 Host 上验证**（2026-10-28，本机）：Loader 加载了宿主半边，`/api/ability-strip` 路由注册成功，浏览器→宿主 RPC 往返成功；页面实测收起态 `skill | 22 | MCP | 29`，点击行展开明细、列出 29 个工具名称，再次点击收起；MCP 故障弹窗的触发与关闭也实测过。0.4.0 的同一组实测待装后进行。
- 早期版本的实测记录：能力条渲染在 `[data-composer-dock]`、编辑器下方；所发 bundle 的 revision 等于已安装拷贝的 `artifactRevision`，而不是源码树的——这个测量证明 `lib/` 下的代码已不是页面运行的代码。
