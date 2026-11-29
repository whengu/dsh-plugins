# 会话级模型配置 GUI：社区先前实现核查

> **不在本插件需求范围内 — 勿作为决策输入。** 本文研究的是「会话级模型选择/调用参数」的社区实现（provider、`selectModel`、temperature 等），而 `dsh-read-img` 的需求是**插件自己的模型配置进 GUI**（`baseURL`/`apiKey`/`model`/`maxTokens`）。两者是不同机制：前者走 per-session `ModelDirectory`，后者走插件 `Config` + `volatile()` + `plugins.row.config`。看插件配置请读 [read-img-model-config-gui-feasibility.md](read-img-model-config-gui-feasibility.md)。本文仅作为「社区别人怎么绕路」的 prior-art 参考保留。

> 研究日期：2026-11-29  
> 当前宿主：`@deepseek-ai/dsh@0.2.2-rc.1`（版本来自同版 `package.json`）。  
> 范围：只读研究社区包、官方同版文档与类型；未修改源码或线上配置，未安装/启用插件，未启动服务，未操作浏览器，未运行任何被研究插件代码。  
> 下载与解包仅位于工作区 `.mut/model-gui-community/`。  
> 社区实现只是 prior-art，不代表 DSH 官方支持或推荐。

## 1. 结论先行

1. **`dsh-view-manager@0.2.2` 已核实，但它不是模型配置插件。** 它枚举 `conversation.view`，在会话页头注入管理按钮，并对已渲染标签做隐藏、排序、改名；配置写浏览器 `localStorage`。它没有 provider/model/session 配置链路。[证据](#3-dsh-view-manager-核实)
2. **社区里没有找到“一个会话视图标签统一配置 provider/model/reasoning/temperature/maxTokens”的完整正例。** 现有实现分成四类：替换原生模型位、composer 快捷预设、模型弹窗内改上下文/输出上限、子代理模型选择。**当前真正可借鉴的正例是前两类（C1/C2）**；C3 有 slot 契约与 maxTokens 棘锁问题，C4 依赖已移除的旧 settings API 且路由改写在当前宿主会被拒绝，二者主要作为反例。[证据](#5-候选对比表)
3. **当前 DSH 已经支持会话级 `provider / model / reasoningEffort` GUI。** 应复用 `ctx.modelDirectories.directoryFor(sessionId)` 或 `remote.session.selectModel`，不要把模型选择真源写进视图插件的 `localStorage`。官方同版文档与类型明确：选择从下一个 step 生效，运行中的 step 保留旧选择；`selectModel` 还会在后台保存新 Agent 默认模型。[官方证据](#4-当前-dsh-的官方边界)
4. **`temperature / maxTokens / stop` 不能仅靠社区 client 插件诚实地做成当前版本的一等会话配置。** 同版 `agent/request` 已标记 deprecated，并明确要求不要新增监听器；`maxTokens` 只在 `AgentOptions` 创建期提供，其他逐请求控制没有替代 API。社区里的采样滑杆和上下文选择器都绕过了这一边界，不能当作官方支持路径。[官方证据](#4-当前-dsh-的官方边界)、[反例](#8-风险与反例)
5. **推荐 MVP：** 若需求是“会话模型选择”，新增 `conversation.view` 或 `conversation.session.header.utilities` 入口，复用官方 `ModelDirectory`，只编辑 provider/model/reasoning，并显示 pending、下次 step 生效、不可用保留值以及“同时更新新会话默认模型”的副作用。若必须编辑 temperature/maxTokens/contextWindow，先设计宿主的一等会话调用配置 API，不做假控件。[推荐](#9-推荐)

## 2. 证据等级与范围

- **事实**：有 npm/GitHub 源码、官方同版文档或类型直接支持。
- **推断**：由源码数据流静态推导，已标注依据；未运行插件。
- **OPEN**：公开材料无法证明，或需要真实宿主运行/用户业务取舍。

本次社区目录快照为 [plugins.json](../../dsh-guard-research/_catalog/package/plugins.json)，其 `updated` 为 2026-11-01；npm 当前版本可能与快照不同，报告中以实际核查版本为准。用户纠正后的研究范围是**会话级模型配置 GUI**，不是 `Settings → Models` 的 provider/baseURL/key 配置。

## 3. `dsh-view-manager` 核实

### 3.1 身份与真实功能

- npm：[`dsh-view-manager@0.2.2`](https://www.npmjs.com/package/dsh-view-manager/v/0.2.2)；GitHub：[runcat-tommy/dsh-view-manager](https://github.com/runcat-tommy/dsh-view-manager)，核查 commit [`c648d314`](https://github.com/runcat-tommy/dsh-view-manager/commit/c648d3142e7f2649f2980f199e1d8dc08b442295)。
- 目录快照把它描述为会话页头“对话/轨迹”标签的启停、隐藏、排序、重命名工具，并带 npm 更新提醒；这与源码一致。[目录证据](../../dsh-guard-research/_catalog/package/plugins.json#L32854-L32883)
- `collectViews()` 调用 `slots.entries("conversation.view")`，读取每个注册项的 `id` 与 `label`；`apply()` 在 `conversation.session.header.utilities` 注册“逃咪-视图管理”按钮。[client.js:197–210、629–660](https://github.com/runcat-tommy/dsh-view-manager/blob/c648d3142e7f2649f2980f199e1d8dc08b442295/lib/client.js#L197-L210)
- `loadConfig()/saveConfig()` 使用 `localStorage["dsh.viewManager.config"]`，数据结构为 `{ version: 1, views: { [id]: { enabled, label, order } } }`；没有 host/session/provider 写入。[client.js:158–185](https://github.com/runcat-tommy/dsh-view-manager/blob/c648d3142e7f2649f2980f199e1d8dc08b442295/lib/client.js#L158-L185)
- `applyDom()` 在 `[role="tablist"]` 内按注册顺序对齐按钮，用 `style.display` 隐藏、`style.order` 排序、`textContent` 改名；`MutationObserver` 在 DOM 变化后重新应用。[client.js:214–261](https://github.com/runcat-tommy/dsh-view-manager/blob/c648d3142e7f2649f2980f199e1d8dc08b442295/lib/client.js#L214-L261)
- 更新功能是真实存在的额外能力：node 半端注册 `/view-manager-api/version|check-update|update`，检查 npm latest，并在用户确认后 `spawn('dsh', ['plugin', '--profile', profile, 'update', 'dsh-view-manager'])`；路由有 loopback/Host/Origin 检查。[index.js:165–250](https://github.com/runcat-tommy/dsh-view-manager/blob/c648d3142e7f2649f2980f199e1d8dc08b442295/lib/index.js#L165-L250)

### 3.2 不能证明与不能照搬

- **OPEN：无法证明这是用户本人“之前做的”。** 公开材料只能证明仓库 owner 是 `runcat-tommy`、npm 包名为 `dsh-view-manager`、版本为 0.2.2；没有用户本地 authorship、安装记录或历史工作证据。目录里的 `added` 日期也不是作者证据。
- **没有模型配置能力。** 全文没有 `session.selectModel`、`modelDirectories`、provider/model 设置或请求参数写入；它只改视图标签的浏览器呈现。[client.js:629–671](https://github.com/runcat-tommy/dsh-view-manager/blob/c648d3142e7f2649f2980f199e1d8dc08b442295/lib/client.js#L629-L671)
- **schema/并发/备份很弱。** 读取只校验 `version === 1`，不深入校验 `views` 形状；若 localStorage 是 `{version:1}` 而缺 `views`，`entryConfig()`/`applyDom()` 会因访问 `cfg.views[id]` 抛错。保存直接覆盖整个 key，没有 revision、CAS、备份或跨标签页协调。[client.js:164–185、214–244](https://github.com/runcat-tommy/dsh-view-manager/blob/c648d3142e7f2649f2980f199e1d8dc08b442295/lib/client.js#L164-L185)
- **DOM 方案脆弱。** 它靠按钮数量、前两个标签文本和 DOM 结构猜测目标；`textContent` 会替换 React 管理的子节点。宿主结构变化时可能失效或误伤，不能作为模型配置真源。[client.js:218–244](https://github.com/runcat-tommy/dsh-view-manager/blob/c648d3142e7f2649f2980f199e1d8dc08b442295/lib/client.js#L218-L244)

## 4. 当前 DSH 的官方边界

以下均来自当前安装的 `@deepseek-ai/dsh@0.2.2-rc.1` 同版文档/类型，而不是社区 README。官方 GitHub 同 tag 对照：[模型选择 README](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.1/packages/client/ui-model-selection/README.zh.md)、[ModelDirectory](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.1/packages/client/ui-model-selection/src/client/directory.ts)、[Session 类型](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.1/packages/api/session-controller/src/types.ts)、[Agent runtime 类型](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.1/packages/core/agent/src/runtime-types.ts)、[Agent loop](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.1/packages/core/agent-loop/src/agent.ts)、[Settings](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.1/packages/settings/settings/src/index.ts)、[Conversation slots](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.1/packages/client/ui-conversation/src/client/contract/slots.ts)。

- `ModelSelection` 只有 `provider`、`model`、可选 `reasoningEffort`。[types.d.ts:79–84](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-api-session-controller/lib/types/types.d.ts#L79-L84>)
- `ModelDirectory` 是每个 session 的共享控制器，提供 `load()` 与 `select()`；类型明确“最新选择操作获胜，旧响应不会覆盖新结果”，并随 session scope dispose。[directory.d.ts:26–70](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-client-ui-model-selection/lib/types/client/directory.d.ts#L26-L70>)
- 官方模型选择文档：composer 与 `/model` 共用同一 session directory；完整选择从下一次请求/step 开始生效，运行中的 step 保留启动时选择；session directory 处理 pending、代次、连接重置与清理。[README.zh.md:12–14、74–76](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-client-ui-model-selection/README.zh.md#L12-L14>)
- `selectModel` 成功即记录会话选择，不等待默认 profile 设置保存；默认设置后台按提交顺序保存，失败只告警，不撤销会话选择。省略 reasoning effort 会清除显式强度，回到适配器默认。[README.zh.md:93–95](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-api-session-controller/README.zh.md#L93-L95>)
- `AgentOptions` 只有 route、reasoning 与 `maxTokens`；没有 temperature/stop。[runtime-types.d.ts:22–36](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-agent/lib/types/runtime-types.d.ts#L22-L36>)
- `agent/request` 已弃用，官方注明“保留给既有监听器；不要新增监听器”，并称其他逐请求控制没有替代 API。[runtime-types.d.ts:340–367](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-agent/lib/types/runtime-types.d.ts#L340-L367>)
- `conversation.view` 是 session-scoped list slot；`conversation.session.header.utilities` 也是 session-scoped list slot。新增视图或页头按钮有官方契约可依。[slots.d.ts:259–264、288–293](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-client-ui-conversation/lib/types/client/contract/slots.d.ts#L259-L264>)
- **当前 settings API 已变化。** 同版 `@deepseek-ai/dsh-settings@0.2.2-rc.1` 不再导出 `settingsNamespace`，`ctx.settings` 也没有 `register()`；可用的是 `describe/update/replace/mutate`，namespace 是 profile entry id，写入可带 `expectedRevision`。只有插件 `Config` 中显式 `.volatile()` 的字段会进入 Settings 表单并可经这套 API 编辑，普通 Config 字段不能这样写。[lib/index.js:544](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-settings/lib/index.js#L544>)、[types/index.d.ts:92–114](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-settings/lib/types/index.d.ts#L92-L114>)、[README.zh.md:12、47](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-settings/README.zh.md#L12>)

## 5. 候选对比表

| 插件 | GUI 位置 / slot | 读什么 | 写什么、写到哪里 | 能改哪些字段 | 外部调用 | 持久性与生效 | 结论 |
|---|---|---|---|---|---|---|---|
| [`@kialajin/dsh-model-picker@0.1.3`](https://www.npmjs.com/package/@kialajin/dsh-model-picker/v/0.1.3) | 替换 `conversation.input.model` | session 的 `modelSelection` 投影 + `remote.session.modelCatalog()` | `remote.session.selectModel({sessionId,...})`；插件自己不存配置 | 既有 provider/model/reasoning | 仅浏览器 Remote；host 只有 ping 路由 | 官方 session 选择链路；下一个 step 生效 | 最直接的会话模型 GUI 正例；但替换原生控件且许可证为非商业 |
| [`@moruteaven/dsh-model-quickslots@1.0.1`](https://www.npmjs.com/package/@moruteaven/dsh-model-quickslots/v/1.0.1) | `conversation.input.dock` | 当前 session 的 model directory + 浏览器预设 | 预设写全局 localStorage；选择写 `directoryFor(sessionId).select()` | 既有 provider/model/reasoning | 仅官方 client service | 预设跨会话共享；选择走官方 session 链路 | 最适合借鉴“快捷预设 + 官方选择”分层 |
| [`dsh-context-window-picker@0.1.0`](https://www.npmjs.com/package/dsh-context-window-picker/v/0.1.0) | 原生模型弹窗内追加行，注册 `conversation.input.model.label` | model metadata + host 内存 Map | override 真源写 `Map<sessionId,...>`；生效值仍由宿主写入 request 事件 | contextWindow 与派生 maxTokens | loopback HTTP + 公开 API 的非官方原型包装 | 同 session 后续请求持续生效；重启丢失；maxTokens 有单向棘锁 | 有真实 GUI，但违反 label slot 契约且预算恢复语义错误，应作反例 |
| [`dsh-subagent-model-picker@1.0.0`](https://github.com/ringoage/dsh-subagent-model-picker) | `conversation.input.right` | 全局模型目录 + 当前 root session 的 plugin settings | 旧 API 设计：`subagent-model-picker` settings namespace 的 `sessionId -> selection` map | 仅子代理 provider/model/reasoning | 旧 settings register + Typert Remote + 已弃用 `agent/request` | **当前 0.2.2-rc.1 不兼容**：无 `settingsNamespace`/`settings.register`，且 `agent/request` 不能改路由 | 只能借鉴 root-session 隔离与 inherit 语义，不能直接复用 |

## 6. 候选详细证据

### C1. `@kialajin/dsh-model-picker@0.1.3`

来源：[npm](https://www.npmjs.com/package/@kialajin/dsh-model-picker/v/0.1.3)、[GitHub 仓库](https://github.com/kialajin-l/DSH_Plus/tree/main/dsh-model-picker)、核查 commit [`a236a21b`](https://github.com/kialajin-l/DSH_Plus/commit/a236a21bd00efb602b2d767909318ea2100f7780)。

**README 声称**：替换 composer 模型显示，列出 profile 全部 provider/model，支持四档推理力度，选择按会话记忆，并在包内禁用原生选择器。[README.md:3–9](https://github.com/kialajin-l/DSH_Plus/blob/a236a21bd00efb602b2d767909318ea2100f7780/dsh-model-picker/README.md#L3-L9)

**代码事实**：

- `apply()` 注入 `conversation.input.model`；`inject(sessionId)` 从 `sessions.binding(sessionId).session.projections.faceOf("modelSelection")` 取投影，用 `remote.session.modelCatalog()` 读目录，用 `remote.session.selectModel({sessionId,...selection})` 写选择。[client.js:365–399](https://github.com/kialajin-l/DSH_Plus/blob/a236a21bd00efb602b2d767909318ea2100f7780/dsh-model-picker/client/client.js#L365-L399)
- UI 的 effort 来自当前模型的 `reasoning.efforts`，不是硬编码四档；README 的“四档”只是描述性宣传，实际数量随模型目录变化。[client.js:151–157、304–325](https://github.com/kialajin-l/DSH_Plus/blob/a236a21bd00efb602b2d767909318ea2100f7780/dsh-model-picker/client/client.js#L151-L157)
- host 半端只注册 `/model-picker/ping`，没有配置写入、fs、CLI 或上游 HTTP。[lib/index.js:1–28](https://github.com/kialajin-l/DSH_Plus/blob/a236a21bd00efb602b2d767909318ea2100f7780/dsh-model-picker/lib/index.js#L1-L28)
- `cordis.patch.yml` 插入插件行并 `disabled: true` 原生 `ui-model-selection`；因此插件崩溃时错误边界只能显示“模型选择不可用”，不会自动恢复原生控件。[cordis.patch.yml:1–9](https://github.com/kialajin-l/DSH_Plus/blob/a236a21bd00efb602b2d767909318ea2100f7780/dsh-model-picker/cordis.patch.yml#L1-L9)、[client.js:339–355](https://github.com/kialajin-l/DSH_Plus/blob/a236a21bd00efb602b2d767909318ea2100f7780/dsh-model-picker/client/client.js#L339-L355)
- 许可证是 `PolyForm-Noncommercial-1.0.0`，不是 MIT；不能默认把代码复制进商业/内部闭源项目。[package.json:28](https://github.com/kialajin-l/DSH_Plus/blob/a236a21bd00efb602b2d767909318ea2100f7780/dsh-model-picker/package.json#L28)

**借鉴**：官方 session 选择 API、投影当前值、目录驱动 effort、切换中状态与错误提示。  
**不要照搬**：禁用原生 seat、错误时留下不可用死控件、把 README 的“四档”当契约、非商业许可证代码直接复用。

### C2. `@moruteaven/dsh-model-quickslots@1.0.1`

来源：[npm](https://www.npmjs.com/package/@moruteaven/dsh-model-quickslots/v/1.0.1)、[GitHub](https://github.com/MoruTeaven/dsh-model-quickslots)，核查 commit [`12c3f612`](https://github.com/MoruTeaven/dsh-model-quickslots/commit/12c3f612a4504f1db754693e330f956fc1946202)。GitHub main 已是 `1.0.2-dev.1`，本报告 pinned 到 npm stable 1.0.1 的 gitHead，避免混版本。

**README 声称**：composer 上方一排预设按钮，左键切当前会话 provider/model/reasoning，右键编辑；预设本地保存。[README.md:9–20](https://github.com/MoruTeaven/dsh-model-quickslots/blob/12c3f612a4504f1db754693e330f956fc1946202/README.md#L9-L20)

**代码事实**：

- `apply()` 注册 `conversation.input.dock`，`inject(sessionId)` 调 `models.directoryFor(sessionId)`；`buildEntryProps()` 把 `directory.select(selection)` 暴露给 UI。[src/client.tsx:39–58](https://github.com/MoruTeaven/dsh-model-quickslots/blob/12c3f612a4504f1db754693e330f956fc1946202/src/client.tsx#L39-L58)、[src/session-props.ts:86–117](https://github.com/MoruTeaven/dsh-model-quickslots/blob/12c3f612a4504f1db754693e330f956fc1946202/src/session-props.ts#L86-L117)
- `handleClick()` 提交 `{provider, model, reasoningEffort}`；`result.ok === false` 或异常会把按钮标红，但不展示具体错误。[src/QuickSlots.tsx:55–71](https://github.com/MoruTeaven/dsh-model-quickslots/blob/12c3f612a4504f1db754693e330f956fc1946202/src/QuickSlots.tsx#L55-L71)
- 预设固定写 `localStorage["dsh-model-quickslots:presets"]`，load/save 不接收 sessionId；因此预设是**全局浏览器配置，不是 per-session**。[src/storage.ts:3–20](https://github.com/MoruTeaven/dsh-model-quickslots/blob/12c3f612a4504f1db754693e330f956fc1946202/src/storage.ts#L3-L20)
- **存储 schema 很弱**：只校验“是数组”，不校验元素；若 localStorage 是 `[null]` 或非对象元素，`QuickSlots` 直接读 `p.id/p.model` 会在渲染时异常。[src/storage.ts:5–12](https://github.com/MoruTeaven/dsh-model-quickslots/blob/12c3f612a4504f1db754693e330f956fc1946202/src/storage.ts#L5-L12)、[src/QuickSlots.tsx:100–123](https://github.com/MoruTeaven/dsh-model-quickslots/blob/12c3f612a4504f1db754693e330f956fc1946202/src/QuickSlots.tsx#L100-L123)
- **弹窗 portal 契约**：EditDialog 的 `.dsh-mqs-overlay` 是 `position: fixed`，却在 dock 内直接渲染，没有 portal 到 body；同版 `conversation.input.dock` 契约明确要求 fixed overlay portal，避免被 docked composer 包含/裁剪。[src/EditDialog.tsx:65–67](https://github.com/MoruTeaven/dsh-model-quickslots/blob/12c3f612a4504f1db754693e330f956fc1946202/src/EditDialog.tsx#L65-L67)、[src/styles.ts:80–90](https://github.com/MoruTeaven/dsh-model-quickslots/blob/12c3f612a4504f1db754693e330f956fc1946202/src/styles.ts#L80-L90)、[同版 slots.d.ts:326–334](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-client-ui-conversation/lib/types/client/contract/slots.d.ts#L326-L334>)
- 编辑器从当前 session 的真实 catalog 生成 provider/model/effort 选项；provider 变化会清空 model/effort，model 变化会重置 effort 默认值。保存只要求 provider/model 非空，不拒绝已失效的旧 ID。[src/EditDialog.tsx:20–49、61–63](https://github.com/MoruTeaven/dsh-model-quickslots/blob/12c3f612a4504f1db754693e330f956fc1946202/src/EditDialog.tsx#L20-L49)
- `safeStore()` 捕获目录 store 异常；directory 解析失败返回 inert props，并在 10 秒窗口内最多重注册 3 次，避免 slot 崩溃后整页消失。[src/session-props.ts:38–58、92–117](https://github.com/MoruTeaven/dsh-model-quickslots/blob/12c3f612a4504f1db754693e330f956fc1946202/src/session-props.ts#L38-L58)、[src/client.tsx:16–22、89–123](https://github.com/MoruTeaven/dsh-model-quickslots/blob/12c3f612a4504f1db754693e330f956fc1946202/src/client.tsx#L89-L123)
- host 是空 `apply(){}`；没有 fs、HTTP、CLI、provider 配置或密钥处理。[src/host.ts:1–2](https://github.com/MoruTeaven/dsh-model-quickslots/blob/12c3f612a4504f1db754693e330f956fc1946202/src/host.ts#L1-L2)

**借鉴**：把“快捷预设”与“会话选择真源”分开；composer dock 的低侵入入口；live catalog；safeStore/inert/revive 降级。  
**不要照搬**：localStorage 无 schema 深校验、无备份、无 revision、静默丢写入失败；不要把全局预设误称为会话配置。

### C3. `dsh-context-window-picker@0.1.0`

来源：[npm](https://www.npmjs.com/package/dsh-context-window-picker/v/0.1.0)、[GitHub](https://github.com/luyiheng1111/dsh-context-window-picker)，核查 commit [`d6a543a6`](https://github.com/luyiheng1111/dsh-context-window-picker/commit/d6a543a657293f2eab1807e9a8c977049aa3b5dd)。

**README 声称**：模型弹窗内新增会话级上下文窗口行；按 sessionId 存内存，不写 profile/session log；同时收紧 maxTokens。[README.md:43–66](https://github.com/luyiheng1111/dsh-context-window-picker/blob/d6a543a657293f2eab1807e9a8c977049aa3b5dd/README.md#L43-L66)

**代码事实与同版宿主对照**：

- client 注册 `conversation.input.model.label`，只在 `placement === 'menu'` 时通过隐藏锚点找原生菜单容器，再用 React portal 追加一行；trigger/option 仍渲染原模型名。[client.js:157–181、219–240、347–357、518–536](https://github.com/luyiheng1111/dsh-context-window-picker/blob/d6a543a657293f2eab1807e9a8c977049aa3b5dd/client.js#L157-L181)
- **这违反官方 label slot 契约。** 同版文档明确 `conversation.input.model.label` 只能渲染非交互内联内容，点击、搜索、焦点、禁用与无障碍由 owner 管理；C3 却渲染 `role="menuitem"` 按钮、portal 和自管面板，并直接插入原生菜单 DOM。[官方 README.zh.md:50–54](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-client-ui-model-selection/README.zh.md#L50-L54>)、[C3 client.js:368–405、459–515](https://github.com/luyiheng1111/dsh-context-window-picker/blob/d6a543a657293f2eab1807e9a8c977049aa3b5dd/client.js#L368-L405)
- `choose()` POST `/dsh-context-window-picker/api/set`，body 为 `{sessionId, provider, model, window}`；host `handleSet()` 校验正整数、minimumWindow、不超过模型 base，随后 `overrides.set(sessionId, requested)`。[client.js:320–345](https://github.com/luyiheng1111/dsh-context-window-picker/blob/d6a543a657293f2eab1807e9a8c977049aa3b5dd/client.js#L320-L345)、[index.js:323–376](https://github.com/luyiheng1111/dsh-context-window-picker/blob/d6a543a657293f2eab1807e9a8c977049aa3b5dd/index.js#L323-L376)
- key 明确是 `sessionId`：`currentSessionId()` 从 `registry.currentInitiator().session.id` 取 id，override 与 resolved 均为 `Map<sessionId,...>`。同版 agent registry 用 `AsyncLocalStorage` 保存 initiator，agent loop 用 `withInitiator(this, () => kick())` 包住驱动链，因此正常 driver 链的并发归因有官方静态依据；agentless 调用没有 session override 是正常降级。[C3 index.js:40–43、62–93](https://github.com/luyiheng1111/dsh-context-window-picker/blob/d6a543a657293f2eab1807e9a8c977049aa3b5dd/index.js#L40-L93)、[同版 agent:443、499–501](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-agent/lib/index.js#L443-L501>)、[同版 agent-loop:632](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-agent-loop/lib/index.js#L632>)
- **maxTokens 单向棘锁（HIGH）。** C3 在 `prepareCall` 的 configure 回调里只对 `seeded.maxTokens` 做 `Math.min`，第一次缩小后写入的是显式低值；同版 llm 只在 proposed 未提供 maxTokens 时才把它标为 adapter default。[C3 index.js:117–159](https://github.com/luyiheng1111/dsh-context-window-picker/blob/d6a543a657293f2eab1807e9a8c977049aa3b5dd/index.js#L117-L159)、[同版 llm:2241–2243](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-llm/lib/index.js#L2241-L2243>)
- 同版 agent loop 在已记录 header 后，用 `requestProposal(session.requestHeader())` 作为下一次请求 controls；因此调大窗口仍沿用旧低 maxTokens。即使 `handleSet(null)` 或选回 base 清掉 override，`activeOverride` 为空后原 `prepareCall` 仍收到旧 header 的显式低值，不会恢复默认。UI `describe()` 却按当前窗口报告新的派生上限，出现显示与实参不一致。[同版 agent-loop:480–485、989](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-agent-loop/lib/index.js#L480-L485>)、[C3 index.js:248–258、339–369](https://github.com/luyiheng1111/dsh-context-window-picker/blob/d6a543a657293f2eab1807e9a8c977049aa3b5dd/index.js#L339-L369)
- **session log 表述必须限定。** override 真源只在内存 Map，不直接持久化到 session log；但 C3 修改后的有效 config/context 会被宿主正常写入 `request/header` 与 `request/context`。这些事件是实际请求记录，不是 override 恢复真源。[同版 agent-loop:1021–1075](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-agent-loop/lib/index.js#L1021-L1075>)
- **目录描述需要纠正**：若“applies to the next request of that session only”被理解为只影响下一次请求，代码并不支持这个语义。contextWindow override 会持续影响同一 session 的后续请求，直到用户清除、选择值等于 base、超过 512 条被淘汰或宿主重启；maxTokens 不保证随之恢复。[index.js:339–375](https://github.com/luyiheng1111/dsh-context-window-picker/blob/d6a543a657293f2eab1807e9a8c977049aa3b5dd/index.js#L339-L375)
- **生命周期残留**：`agent/disposed` 只删除 `resolved`，不删除 `overrides`；同一 sessionId 若以后恢复，旧 override 可能重新生效。[index.js:241–244](https://github.com/luyiheng1111/dsh-context-window-picker/blob/d6a543a657293f2eab1807e9a8c977049aa3b5dd/index.js#L241-L244)
- **非官方原型包装风险**：`prepareCall/resolveModelInfo/requestHeader` 本身是同版公开方法，但 C3 用原型 monkey patch 改变全局服务行为，不是受支持的按会话扩展点。卸载时只有当前方法仍等于自己的 wrapper 才恢复；若其他插件再包装，可能无法完整回滚。[index.js:181–190、206–239](https://github.com/luyiheng1111/dsh-context-window-picker/blob/d6a543a657293f2eab1807e9a8c977049aa3b5dd/index.js#L181-L239)
- 有 loopback/trustedHosts、`sec-fetch-site`、Origin 检查与 body 上限；没有密钥、provider/baseURL 或 fs/CLI 操作。[index.js:269–284、488–503](https://github.com/luyiheng1111/dsh-context-window-picker/blob/d6a543a657293f2eab1807e9a8c977049aa3b5dd/index.js#L488-L503)

**借鉴**：sessionId 隔离键、请求体/来源校验，以及“必须测试调小→调大→清除”的预算恢复语义。  
**不要照搬**：违反 label slot 契约的交互 DOM、公开 API 的原型 monkey patch、maxTokens 单向棘锁、内存状态无持久化/备份、dispose 不清理 override、把 contextWindow 当普通用户旋钮。

### C4. `dsh-subagent-model-picker@1.0.0`（旧 API 设计，当前宿主不可用）

来源：[GitHub](https://github.com/ringoage/dsh-subagent-model-picker)、核查 commit [`771082e6`](https://github.com/ringoage/dsh-subagent-model-picker/commit/771082e64f3a1a8a1ab8b2f4e44d073b3d27ea2b)；npm 目录快照为 null，本报告以 GitHub 源码为准。

**README 声称**：主模型位旁的子代理模型选择器，按 session 选择 provider/model/reasoning，覆盖所有进程内子代理，重启后仍保留。[README.md:11–18、32–46](https://github.com/ringoage/dsh-subagent-model-picker/blob/771082e64f3a1a8a1ab8b2f4e44d073b3d27ea2b/README.md#L11-L46)

**当前同版兼容性阻断（事实）**：

- 它顶层 `import { settingsNamespace } from '@deepseek-ai/dsh-settings'` 并调用 `sctx.settings.register(...)`；当前 `@deepseek-ai/dsh-settings@0.2.2-rc.1` 没有该命名导出，也没有 `register()`。若解析到同版包，模块实例化/注册路径失败；即使由旧 peer 包提供 helper，当前 `ctx.settings` 仍无 `register`，map 写入与路由不可用。[C4 lib/index.js:26–33、66–76](https://github.com/ringoage/dsh-subagent-model-picker/blob/771082e64f3a1a8a1ab8b2f4e44d073b3d27ea2b/lib/index.js#L26-L76)、[同版 settings 导出](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-settings/lib/index.js#L544>)、[同版 settings 类型](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-settings/lib/types/index.d.ts#L92-L114>)
- 它在 `agent/request` 的 `await next()` 后直接改 `provider/model/reasoningEffort`；当前同版 agent loop 在 waterfall 返回后强制校验三者必须等于 step 捕获的 selection，否则抛错并提示使用 `agent.model.select()`。因此即使修复 settings API，任何实际切换子代理模型的请求也会在 `prepareCall` 前失败。[C4 lib/index.js:82–109](https://github.com/ringoage/dsh-subagent-model-picker/blob/771082e64f3a1a8a1ab8b2f4e44d073b3d27ea2b/lib/index.js#L82-L109)、[同版 agent-loop:994–1001](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-agent-loop/lib/index.js#L994-L1001>)

**旧设计代码事实（不代表当前可运行）**：

- client 在 `conversation.input.right` 注册控件，`inject(sessionId)` 注入 sessionId；通过 Typert Remote `get/set/clear` 读写当前 root session 的选择。[lib/client.js:508–547](https://github.com/ringoage/dsh-subagent-model-picker/blob/771082e64f3a1a8a1ab8b2f4e44d073b3d27ea2b/lib/client.js#L508-L547)
- host 注册 `subagent-model-picker` settings namespace，schema 是 `sessionId -> {provider, model, reasoningEffort}` map；`writeSelection()` 复制整张 map 后 `scope.replace(map)`。[lib/index.js:30–33、198–221](https://github.com/ringoage/dsh-subagent-model-picker/blob/771082e64f3a1a8a1ab8b2f4e44d073b3d27ea2b/lib/index.js#L198-L221)
- 路由只拦截 `agent.options.subagentDepth >= 1` 的请求，沿 parent chain 找 root session；主 agent 不变。切换模型时若没有显式 effort，会删除继承来的旧 effort，避免把上一模型的档位带到新模型。[lib/index.js:82–112、134–173](https://github.com/ringoage/dsh-subagent-model-picker/blob/771082e64f3a1a8a1ab8b2f4e44d073b3d27ea2b/lib/index.js#L82-L173)
- **旧设计次要风险—并发**：整张 map 的 `replace()` 没有 expectedRevision/CAS；两个会话并发写可能后写覆盖前写。代码没有锁、版本或合并提交。[lib/index.js:198–221](https://github.com/ringoage/dsh-subagent-model-picker/blob/771082e64f3a1a8a1ab8b2f4e44d073b3d27ea2b/lib/index.js#L198-L221)
- **旧设计次要风险—schema**：schema 把 `reasoningEffort` 写成必需的 `z.string()`，但 `writeSelection()` 在该字段为空时会省略它。即使未来适配新 API，也应先修正这个契约不一致；当前同版首先被 settings API 阻断。[lib/index.js:31–33、209–220](https://github.com/ringoage/dsh-subagent-model-picker/blob/771082e64f3a1a8a1ab8b2f4e44d073b3d27ea2b/lib/index.js#L209-L220)
- client 的写入异常只关闭菜单并清 loading，没有可见错误文案；模型/effort 只做字符串与非空校验，不校验是否仍在目录或该模型是否支持该 effort。[lib/client.js:224–245](https://github.com/ringoage/dsh-subagent-model-picker/blob/771082e64f3a1a8a1ab8b2f4e44d073b3d27ea2b/lib/client.js#L224-L245)、[lib/index.js:175–195](https://github.com/ringoage/dsh-subagent-model-picker/blob/771082e64f3a1a8a1ab8b2f4e44d073b3d27ea2b/lib/index.js#L175-L195)
- 没有 fs、HTTP、CLI 或密钥处理；旧设计的持久化动作是 settings scope，而不是 session log；备份/迁移策略不在本插件源码中。

**借鉴**：明确标注“只作用于子代理”；root session 归因；默认继承；换模型时清理旧 effort；host-owned per-session map + Remote 传输。  
**不要照搬**：整 map 无 CAS 覆盖、schema/写入形状不一致、静默失败、无目录能力复核、无清理/备份策略。

## 7. 可复用模式

1. **模型选择走官方 session service。** `ModelDirectory` 或 `remote.session.selectModel` 已处理目录、pending、旧响应、连接重置与 session scope；社区正例 C1/C2 都复用这条链路。[C1 证据](https://github.com/kialajin-l/DSH_Plus/blob/a236a21bd00efb602b2d767909318ea2100f7780/dsh-model-picker/client/client.js#L372-L398)、[C2 证据](https://github.com/MoruTeaven/dsh-model-quickslots/blob/12c3f612a4504f1db754693e330f956fc1946202/src/session-props.ts#L86-L117)
2. **UI 预设与会话真源分层。** localStorage 可存快捷槽位、标签偏好；provider/model/reasoning 的真源应是官方 session 选择。C2 的分层值得借鉴，但它缺少预设 schema/备份/并发。[C2 storage](https://github.com/MoruTeaven/dsh-model-quickslots/blob/12c3f612a4504f1db754693e330f956fc1946202/src/storage.ts#L3-L20)
3. **额外参数若要会话隔离，key 必须是 sessionId。** C3 按 sessionId 存内存；C4 的旧设计也按 root sessionId 建 map，但当前 settings API 与路由钩子均不兼容，不能直接复用。二者都不是把 override 真源写进 session log。[C3 map](https://github.com/luyiheng1111/dsh-context-window-picker/blob/d6a543a657293f2eab1807e9a8c977049aa3b5dd/index.js#L38-L43)、[C4 map](https://github.com/ringoage/dsh-subagent-model-picker/blob/771082e64f3a1a8a1ab8b2f4e44d073b3d27ea2b/lib/index.js#L198-L221)
4. **参数一致性必须包含恢复语义。** C3 试图同时处理 contextWindow、defaultMaxTokens、prepared maxTokens 与 requestHeader，但只 clamp 不 restore，形成单向棘锁；可借鉴的是“调小→调大→清除都要测试”的验收要求，不是它的实现。[C3 clamp](https://github.com/luyiheng1111/dsh-context-window-picker/blob/d6a543a657293f2eab1807e9a8c977049aa3b5dd/index.js#L117-L216)、[同版 requestProposal](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-agent-loop/lib/index.js#L480-L485>)
5. **降级要可见、可恢复。** C2 的 safeStore/inert/revive 比 C4 的静默 catch 更成熟；C1 的错误边界则因禁用原生 seat 而留下死控件，是反例。[C2 revive](https://github.com/MoruTeaven/dsh-model-quickslots/blob/12c3f612a4504f1db754693e330f956fc1946202/src/client.tsx#L67-L123)、[C1 fallback](https://github.com/kialajin-l/DSH_Plus/blob/a236a21bd00efb602b2d767909318ea2100f7780/dsh-model-picker/client/client.js#L339-L355)
6. **会话 GUI 不碰密钥。** 四个主样本都没有把 baseURL/key 放进浏览器配置；provider/key 管理应留在 `Settings → Models`/credential service，不应混入会话视图。

## 8. 风险与反例

### 8.1 `dsh-sampling-sliders`：有温度/输出 UI，但不是会话级

- 它在 `conversation.input.right` 提供 temperature/maxTokens 滑杆，旧设计依赖 `settings.register('sampling-sliders', ...)` 注册全局 namespace，并在 `agent/request` 中把值合并进**每一个**请求配置；没有 sessionId 分支。[src/index.ts:21–62](https://github.com/Semidia/dsh-sampling-sliders/blob/19eb0c65bd71500233e581d034894683e4dc2528/src/index.ts#L21-L62)
- **当前同版不可用**：`@deepseek-ai/dsh-settings@0.2.2-rc.1` 没有 `register()`，因此 host 的 `scope` 为 null，只能 fallback 到插件 row config；client 的 settings describe/update/replace 也没有对应可配置 entry。README 的 hot/persist 不能视为当前已验证功能。[src/index.ts:27–49](https://github.com/Semidia/dsh-sampling-sliders/blob/19eb0c65bd71500233e581d034894683e4dc2528/src/index.ts#L27-L49)、[同版 settings 类型](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-settings/lib/types/index.d.ts#L92-L114>)
- 即使修复 settings API，旧语义仍是全局覆盖：“hot”只表示下次启动清除，不是“当前会话临时”。[src/index.ts:34–45](https://github.com/Semidia/dsh-sampling-sliders/blob/19eb0c65bd71500233e581d034894683e4dc2528/src/index.ts#L34-L45)
- 当前 DSH 明确不要新增 `agent/request` 监听器，因此它只能作为 UI 形状/旧 API 反例，不能作为新实现基础。[官方同版 deprecated 说明](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-agent/lib/types/runtime-types.d.ts#L340-L367>)
- README 写 maxTokens 512–32768，client 实际滑杆是 512–256000；说明 README 不能代替代码证据。[README](https://github.com/Semidia/dsh-sampling-sliders/blob/19eb0c65bd71500233e581d034894683e4dc2528/README.md#L9-L17)、[dist/client.js:173–176](https://github.com/Semidia/dsh-sampling-sliders/blob/19eb0c65bd71500233e581d034894683e4dc2528/dist/client.js#L173-L176)

### 8.2 `@gaoyinxin/dsh-mode-switcher`：按模式记忆，不等于按会话记忆

- 它确实通过 `remote.session.selectModel()` 切当前会话模型，但 plan/build 两个模型预设固定在全局 localStorage key `dsh.mode-switcher.presets.v3`，不含 sessionId。[client.js:16、90–118、136–146](https://github.com/gaoyinxin/dsh-mode-switcher/blob/39fa42c5b23b0b7f5d53c01a623c122b09609da9/client.js#L90-L146)
- 因此它适合借鉴“模式 → 模型预设”的交互，不能作为 per-session 配置持久化证据。

### 8.3 Provider 配置插件不属于本需求

研究过程中核到的 `dsh-integration-settings` 目录项指向的 GitHub 仓库当前返回 404，无法完成一手源码核查，故不采用其 README 声称作为证据。[目录项](../../dsh-guard-research/_catalog/package/plugins.json#L2265-L2282)、[仓库 API](https://api.github.com/repos/2384418321/dsh-integration-settings)

即使 provider 管理 GUI 可编辑 baseURL/key/model catalog，那也改变 profile 全局路由，不等于会话级配置；本报告不把它当主答案。

### 8.4 其他明确风险

- **官方 API 副作用**：`selectModel` 会后台更新新 Agent 默认模型；若产品语义要求“只改当前会话”，当前 API 并不严格 session-only，需要 UI 明示或宿主扩展。[官方同版说明](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-api-session-controller/README.zh.md#L93-L95>)
- **视图管理器兼容性**：`dsh-view-manager` 用 DOM 改标签，不能保证未来 More/pin/新宿主结构下仍可靠；新视图不能被它的 localStorage 管理逻辑“自动证明”兼容。[view-manager DOM 逻辑](https://github.com/runcat-tommy/dsh-view-manager/blob/c648d3142e7f2649f2980f199e1d8dc08b442295/lib/client.js#L214-L261)
- **许可证**：C1 为 PolyForm-Noncommercial；C2/C3/C4 为 MIT。借鉴设计不等于可复制代码，需分别核对许可与署名。
- **运行时未验证**：本次没有安装/运行插件，所有“生效”结论均来自静态调用链或官方文档，不等于真机验收。

## 9. 推荐

### 9.1 如果需求是会话模型选择：推荐纯 client 视图/页头入口

- 新增 `conversation.view` 的 `session-model` 项，或在 `conversation.session.header.utilities` 放“会话模型”按钮。官方同版 slot 契约支持这两种入口。[slots.d.ts](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-client-ui-conversation/lib/types/client/contract/slots.d.ts#L259-L293>)
- 组件通过 `ctx.modelDirectories.directoryFor(sessionId)` 读目录并 `select()`；不要自己实现 RPC 状态机，不要用 localStorage 作为模型真源。[ModelDirectory 类型](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-client-ui-model-selection/lib/types/client/directory.d.ts#L26-L70>)
- 只暴露 provider/model/reasoning；effort 只能来自模型公布的 `reasoning.efforts`，不做任意文本框。[官方模型选择文档](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-client-ui-model-selection/README.zh.md#L38-L44>)
- UI 明确显示：当前已保存值、pending、下次 step 生效、运行中 step 不切换、目录不可用时保留旧 ID、选择会顺带更新新会话默认模型。
- 可借鉴 C2 的 dock/预设与降级，但预设若要持久化，补 schema 版本、备份、stale-ID 处理和跨标签页并发策略。

### 9.2 如果需求包含 temperature/maxTokens/contextWindow：先停做 UI，设计宿主扩展

- 不要把 C3 的原型包装/交互 slot 或 C4/采样反例的 `agent/request` 监听器当作新架构。当前官方同版已明确该 hook 弃用且无替代 API。[runtime-types.d.ts:340–367](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-agent/lib/types/runtime-types.d.ts#L340-L367>)
- 需要宿主定义一等“会话调用配置”事件/投影与 Remote，至少处理：next-step 合并、运行中 step 冻结、fork/restore、并发写、默认继承、**调小后调大/清除的恢复语义**、实际 `request/header` 记录、版本迁移与备份。
- 若插件需要持久化自己的配置，当前同版应使用插件 `Config` 的 **`.volatile()` 字段** + `ctx.settings.describe/update/replace/mutate` 与 `expectedRevision`；只导出普通 `Config` 不会得到可编辑表单。不要沿用 C4/sampling 的 `settingsNamespace`/`settings.register` 旧 API。[同版 settings README](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-settings/README.zh.md#L12-L47>)、[同版 settings 类型](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-settings/lib/types/index.d.ts#L92-L114>)
- `contextWindow` 是模型路由能力；不应让用户任意放大。若允许缩小，必须同步收紧输出预算与压缩头，并保证调大/清除后恢复；C3 的单向棘锁说明只做 `Math.min` 不够。
- 在宿主 API 存在之前，最多提供只读“本次请求实际配置”检查器，不能把历史 `request/header` 当作用户可编辑真源。

### 9.3 最小验收清单（后续实现时）

- 新视图与 composer、`/model` 显示同一 session 的同一选择。
- 选择写入官方 session 记录；刷新/恢复会话后保留。
- 下一次 step 使用新值；运行中 step 不中途换模型。
- 旧响应不覆盖新选择；目录失败/模型暂时消失不清除已保存 ID。
- subagent、无 Agent、被占用会话按官方规则禁用或报错。
- 不读取/展示/写入任何 key；provider/baseURL 仍只在全局设置中管理。
- 验证“同时更新默认模型”是否符合用户预期；不符合则先改宿主 API 语义。

## 10. OPEN 项

1. **OPEN：用户真正需要的字段。** 是 provider/model/reasoning，还是 temperature/maxTokens/contextWindow？前者可直接做 client GUI；后者需要宿主扩展。
2. **OPEN：配置生命周期。** 仅下一次请求、当前 session 后续请求、跨刷新、跨重启、跨浏览器，哪一种才算“会话配置”？社区样本四种语义都出现过。
3. **OPEN：是否必须严格只影响当前会话。** 当前 `selectModel` 会顺带保存新 Agent 默认模型。
4. **OPEN：`dsh-view-manager` 与用户的历史关系。** 无法从公开包证明是用户之前制作或本地使用过。
5. **OPEN：真实运行兼容性。** 未安装/运行插件；C3 的 maxTokens 棘锁已由同版源码静态确认，C4 的 settings/路由双重不兼容也已静态确认。任何移植都需要真机或宿主契约测试。
6. **OPEN：未来官方会话调用配置 API。** 当前 `0.2.2-rc.1` 没有 temperature/stop 的会话 setter；不能把社区 hack 说成官方支持。
