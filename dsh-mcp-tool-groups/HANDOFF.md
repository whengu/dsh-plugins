# HANDOFF — dsh-mcp-tool-groups

## 现在是什么状态

- 源码已按 `docs/mcp-tool-groups/requirement.md` 与 2026-12-23 用户新决策迁移到 **DSH 官方插件配置机制**（`Config` + volatile + `plugins.row.config` 的 `form`），位于本目录；源码版本以 `package.json` 为准；装没装、装的是哪版、是否 active 一律现查（`dsh plugin --profile web why dsh-mcp-tool-groups`）。
- 形态：Host + Client 双半边；包名与目录名 `dsh-mcp-tool-groups`。Host 负责可见性与 volatile 配置应用；Client 在 Plugins 页提供官方行配置表单。
- 用户要求（2026-12-22）：默认两组（浏览器组、笔记组）；笔记组明确是**远程思源笔记（SiYuan）** MCP 工具，不是本地笔记（工具描述已写清）；分组配置交给用户在 GUI 中自行增删改，支持任意分组与前缀/通配匹配。
- 用户决策（2026-12-23）：GUI 配置必须与既有插件统一到 **DSH 官方做法**（`Config` + settings/configEditor + 行 form），不要自建独立配置文件和路由；此前 0.2.x 的独立 JSON 文件方案已被取代。
- 已验证（迁移与评审修复后，见 README 测试说明）：`npm run check`、`npm test`；整仓 `node scripts/check-all.mjs` 中本插件 PASS（其他两个既有插件失败与本插件无关）；真机：官方配置页加载默认两组，新增 `siyuan` 组（`load_siyuan_tools` + `mcp__local__siyuan_*`）保存后写入 profile `cordis.patch.yml`，运行时热切换并成功用 `load_siyuan_tools` 加载思源工具，组内工具在未加载时隐藏；将第三组模式改成与浏览器组重叠后保存被页面拒绝；点击「填入默认两组」再保存后 patch 恢复默认两组；0.3.2 真机确认 `settings/describe` 返回 `autoGenerate: false`，把新组 loader 设为已注册工具 `mcp__local__chrome_navigate` 保存被拒且 patch 不变。旧独立配置文件未被新版本读取/修改。

## 关键决策

1. **可见性机制用公开的 per-agent restriction**：`agent.ctx.tools.restrict({ deny })`，而不是 `llm/stream` 过滤或改写对话声明。`ToolStep.capture` 在每步开始时从 `tools.getAll(agent)` 抓取声明，restriction 走宿主正常语义，下一步生效，历史不改写。工具名发现用每个 agent 自己的 `getAll(agent)`，覆盖 preset 作用域继承的 MCP 工具。
2. **状态按 agent 独立**：每个 manager 维护 `Map<Agent, { loaded, hidden, warned, dispose }>`；子代理/fork 各自走 `agent/created`，不继承父 agent 已加载集合（用户确认「一视同仁」）。
3. **加载状态不持久化**：重启/会话恢复默认重新隐藏，模型重新调 loader（用户确认）；GUI 保存配置也会重置 live agent 为默认隐藏。
4. **精确名单 + 通配模式**：`tools` 精确名，`patterns` 支持 `*` 通配/前缀匹配（用户确认）；组间重叠静态求交判定，带 64 字符工具名上限。
5. **loader 永远可见**：配置校验拒绝任何会匹配 loader 的规则；运行时隐藏集合强制剔除 loader 名与保留名 `run_code`；隐藏前校验 `ctx.tools.get(loader, agent) === 本插件定义`，被 preset 遮蔽或被他方 restriction 隐藏的 loader 对应组保持可见并记警告。
6. **不做权限/拦截**：不注册审批、不挂执行水位、不改 MCP 工具清单。
7. **空配置 no-op**：用户保存 `groups: []` 时不注册 loader、不挂 restriction（A9）；未提供 `groups` 时用默认两组，不走空配置。
8. **官方 Config 与持久化**：`lib/schema.js` 导出 `Config = z.object({ groups: z.array(z.any()).default(defaultConfig().groups).volatile() })`，保持可被 Client 重新水合的纯 Schemastery schema（不能带 transform 回调，否则 settings 表单 decode 会失败）；Host 侧覆盖该 schema 实例的 `~standard.validate`：拒绝顶层未知字段（含 `version`）与 `groups: null`，先做 schema 解析/默认值，再用 `parseConfig` 做完整字段、重复、重叠、保留名与 loader 规则校验；`apply` 通过 `setHostGroupChecker` 注入当前工具注册表检查（忽略本 generation 旧 loader 名），在保存写盘前拒绝与已注册工具重名的 loader。DSH settings 服务 / config-editor 写入 profile/home 的 `cordis.patch.yml`，不再有独立 JSON 文件、`store.js`、`api.js` 或自定义 HTTP 路由；旧文件 `~/.dsh/config/dsh-mcp-tool-groups/config.json` 不再读取（不自动删除）。
9. **GUI 配置页**：Client 注册 `plugins.row.config`（key `dsh-mcp-tool-groups#mcp-tool-groups`）与 `mcpToolGroups` locale（zh/en）；页面接收官方 `form` props，读取 `form.state.value/base/revision/writable`，用 `form.mutate([{op:'set', path:['groups'], value}], revision)` 保存。支持任意增删改分组、精确工具名、通配/前缀模式、填入默认两组（来自 `form.state.base`）、放弃修改；不直接读写文件或发自定义 fetch。
10. **配置热更新**：Host 监听 `loader/volatile-update`，读取新的 `config.groups`（volatile ref `.get()`），再次校验 loader 与当前工具冲突后同步换 generation（撤旧 loader/restriction、注册新 loader、重挂 live agent）；成功保存重置 live agent 已加载状态。正常保存的 loader 冲突已在 Host 写盘前被 schema 校验拒绝；只有校验与切换之间的极端并发冲突会记录警告并保持旧运行时。`lib/runtime.js` 的 `load`/`ensureAgent` 在 disposed 时明确拒绝旧 loader 调用（“配置已更新，请重新调用当前 loader”）。
11. **默认两组**：`browser`（`load_browser_tools`，`mcp__local__chrome_*`）与 `note`（`load_note_tools`，`mcp__local__siyuan_*`，描述明确为远程思源笔记（SiYuan）、不用于本地笔记/本地文件；模型-facing 描述不写工具前缀等实现细节），定义在 `lib/config.js` 的 `defaultConfig()`，由 `lib/schema.js` 的 Config 默认值使用；locale 元数据同步说明。注意：`mcp__note__*` 是早期错误假设（实际思源工具经 `local` MCP 服务以 `mcp__local__siyuan_*` 暴露），已纠正并同步测试/文档；当前 profile 配置由用户自行修改（pattern 已指向 siyuan，描述为旧文案），插件源码默认描述已去除多余前缀说明。
12. **包元数据与页面策略**：`@deepseek-ai/schemastery` 作为 optional peer；`dsh.client.platform=web` 与 `dsh.client.inject`（locale、plugin-manager）；`cordis.patch.yml` 单行无 config；`files` 包含 `lib/*`（index/config/schema/runtime/client）、locale、icon、README；删除 store/api。`apply` 内可选注入 `settings` 并注册 `configure({ auto: false }, ctx.fiber)`，因为自带行配置页，关闭 schema 自动生成页面。
13. **loader 结果成对返回当前工具名与描述摘要**：DSH 按步捕获工具定义并按路由投影（`toolUpdate === undefined`，如当前 `magpie` 的 openai-completions 路由，发送完整当前 `tools` 并移除 developer 更新；`in-history` / `addition-only` 按 `ToolHistory` 投影）。插件在 loader 成功结果中按 `- <name>: <summary>` 列出当前可见工具（摘要算法除空描述占位（有意差异）外与 DSH MCP on-demand 摘要一致：trim 后首行、折叠空白、UTF-16 160 code units 截断；空描述用 `（无描述）`），保证名称与描述成对出现；不增加未加载工具的常驻目录，不重复参数 schema，读取失败与当前无工具分开说明。已知边界：历史消息和旧 request/header 引用不重写；`in-history` 路由的 series 基线可能保留未加载工具的顶层声明，不对该路由作绝对隐藏保证；loader 不可用时该组保持可见（A12 降级）。

## 资产与核对方式

- 不要在本文件抄版本号、测试条数、行号或哈希（会过期）。现查：`git status --short`、`node scripts/check.mjs`、`npm test`、`node scripts/check-all.mjs`。
- 真实宿主测试依赖本机已安装的 dsh（`DSH_HOST_DIR` 或 Node 全局模块根定位到 `@deepseek-ai/dsh`）；找不到时直接失败并提示。宿主测试用真实 `cordis`、`dsh-tools`、`dsh-tool-registry-native`、`dsh-scope`、`schemastery`，`agents` 为测试假服务；不碰真实 profile。
- 安装/发布/回滚命令与跨插件纪律见 [INSTALL.md](../INSTALL.md)；本插件具体命令见 [README.md](README.md)。

## 维护手册

```powershell
cd dsh-plugins/dsh-mcp-tool-groups
pnpm check                 # 语法 + 包契约/patch/元数据契约
npm test                   # 配置/schema/宿主/客户端注册测试
pnpm pack --pack-destination dist
# plugin_manager: remove_bundle → install_bundle（target 传绝对 tarball 路径）
```

配置由 DSH 管理：GUI Plugins 页进入配置页保存，或按 DSH 配置编辑流程修改 profile/home `cordis.patch.yml` 的 `mcp-tool-groups` 行 `config.groups`。

## 下一步（需用户授权/决策）

- 设计与实现的独立评审记录见下；当前源码版本、安装与激活状态以 `package.json` 和官方 `plugin_manager` 现查为准，发布流程见 [INSTALL.md](../INSTALL.md)。
- 按需要提交代码（用户明确授权后才做）。
- 旧独立配置文件与旧 `dist/*.tgz` 的清理需要用户明确授权。

## 独立评审

- 2026-12-22 reviewer2 评审的是 0.2.x 自建文件/路由实现；发现已修复并在 0.2.1 验证。该存储方案已被 2026-12-23 的官方 Config 迁移取代，历史评审记录不再适用于当前实现。
- 2026-12-23 reviewer3 评审 0.3.1 官方配置迁移：无 blocking；1 个 major、6 个 minor。已实际运行 `npm run check`、`npm test`（41/41 通过）。
  - **M1（已修）**：运行期 loader 与已注册工具冲突时保存成功但运行时未切换。修复：schema 校验支持 Host 注册表检查钩子，`apply` 注册 `setHostGroupChecker`（忽略当前 generation 旧 loader 名），Host 写盘前拒绝冲突；测试覆盖冲突拒绝、复用旧 loader 名允许、卸载后释放检查。
  - **m1（已修）**：Config 顶层 `version`/未知字段绕过校验。修复：`validateConfig` 拒绝任何非 `groups` 顶层字段；schema 测试覆盖 `version`/未知字段；README 说明。
  - **m2（已修）**：`groups: null` 在 schema 与 parseConfig 语义不一致。修复：统一拒绝 `null`（不是数组）；schema/config 测试覆盖；README 说明。
  - **m3（已修）**：旧独立配置方案残留注释。修复：更新 `cordis.patch.yml`、`lib/config.js`、`lib/runtime.js` 注释；`scripts/check.mjs` 增加对运行时文件旧方案残留的检查。
  - **m4（已修文档）**：README 称会显示 DSH 拒绝原因，实际官方 `form.mutate` 只返回 boolean，页面显示通用拒绝文案；README 已改为如实描述。
  - **m5（已修）**：未登记 `settings.configure({ auto: false }, ctx.fiber)`。修复：可选注入 `settings` 并注册策略；host 测试使用假 settings 服务验证 `{auto:false}` 与 owner、卸载释放。
  - **m6（已修）**：旧 loader 在切换/卸载后仍可返回已加载。修复：`runtime.js` 的 `load()` / `ensureAgent()` 对 disposed manager 明确拒绝；A7 测试覆盖旧 loader 调用被拒。
  - 未决/真机确认：保存提示与 revision effect 时序在 0.3.1 真机保存验证中已确认“已保存并立即生效”提示能留存；自动化测试仍未贯穿真实 Loader/config-editor/React，继续以真机验收补充。

## 已知边界

- `restrict` 对 agent 自身作用域注册的工具无效（DSH 语义）；目标场景 MCP 工具在全局层或 preset 继承层，可正常隐藏。
- PTC root 的 `getAll(agent)` 只返回 `run_code`，通配发现不支持 PTC（需求非目标）。
- 未加载组的旧命中工具名会保留在 `deny` 集合中以避免重连窗口闪出；长期改名会残留未注册的旧名，不影响功能。
- 保存成功会重置 live agent 已加载状态；配置页只在本机 Web GUI 的 Plugins 页出现。
- 正常保存的 loader 与现有工具冲突由 Host 注册表校验在写盘前拒绝；只有校验通过后、generation 切换前出现同名工具的极端并发窗口会告警并保持旧 generation（配置已写入，需改掉 loader 名后保存或重载）。Config 顶层只接受 `groups`，0.3.1 以前手写带 `version` 的 patch 会在启动时被拒绝，需要去掉 `version`。
- `AgentToolRegistry.set()` 增量添加的工具不触发 `tools/change`（第三方 per-agent provider 盲区）。
- 旧独立文件 `$DSH_HOME/config/dsh-mcp-tool-groups/config.json` 不再生效，需手动删除。
