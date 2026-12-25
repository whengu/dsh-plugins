# dsh-mcp-tool-groups

按组按需加载 MCP 工具：组内工具默认不出现在 agent 的工具列表里，每组提供一个常驻的 loader 工具；agent 需要时调用 loader，该组工具才进入**调用者 agent** 的后续模型步骤。

配置使用 **DSH 官方插件配置机制**：`Config` 中的 `groups` 字段声明为 volatile，由 Plugins 页的行配置表单通过 settings 服务编辑并持久化到 profile/home 的 Cordis patch。插件不再使用独立 JSON 配置文件，也不注册自己的配置 HTTP 路由。默认启用两组：**浏览器组**（`mcp__local__chrome_*`）与**远程思源笔记组**（`mcp__local__siyuan_*`，对应 `local` MCP 服务暴露的远程思源笔记（SiYuan）工具，不是本地笔记/本地文件）。分组是通用的：用户可在 GUI 中自行增加、删除、修改任意数量的分组，并配置精确工具名或通配/前缀模式（如 `mcp__foo__*`）。

它只解决「省上下文」，不是权限控制：loader 对任何 agent 都可调用，不增加审批、拒绝或拦截，也不改变 MCP 服务器端的工具清单。

## 配置

### 官方 Config 与持久化

- Host 导出 `Config = z.object({ groups: ... })`（见 `lib/schema.js`）。`groups` 是唯一字段，标记为 `.volatile()`，因此会出现在 Plugins 页的配置表单中。序列化给 Client 的 schema 保持无回调的纯 Schemastery 结构（保证表单 decode 可重新水合）；Host 侧通过该 schema 实例的 Standard Schema `~standard.validate` 先解析默认值，再用 `parseConfig` 做完整交叉校验，所以保存前 Host 仍会拒绝非法配置。
- 配置由 DSH settings 服务 / config-editor 校验并写入 profile（或覆盖 bundle 行时的 home）`cordis.patch.yml`，由 Loader 维护 volatile 引用、revision 冲突检查和热更新；插件自己不再读写独立文件。
- `config.groups` 省略时使用内置默认两组。`groups: []` 是合法的空配置（不注册 loader、不隐藏工具）；`groups: null` 不是数组，校验会报错。Config 顶层只接受 `groups`，`version` 等未知顶层字段会在写盘前被拒绝。
- 保存时由 Host 对完整 Config 做校验：字段类型、空组、未知字段、名称/描述/工具名不合法、loader 重名、loader 与规则冲突、组间工具重叠（含 64 字符工具名上限）都会在写盘前被拒绝，旧配置与运行时保持不变。插件运行期间还会用当前工具注册表校验新 loader 名（忽略正在被替换的旧 loader 名），与已注册工具冲突的保存同样在写盘前被拒绝。
- 手工编辑 `cordis.patch.yml` 由 DSH Loader 的正常重载路径处理；运行期间推荐通过 GUI 配置页保存。

默认配置的等价 patch 形态：

```yaml
- id: mcp-tool-groups
  name: dsh-mcp-tool-groups
  config:
    groups:
      - name: browser
        loader: load_browser_tools
        description: 加载浏览器操作工具：需要操作浏览器时调用，把浏览器相关的 MCP 工具加入当前会话的工具列表。
        tools: []
        patterns:
          - mcp__local__chrome_*
      - name: note
        loader: load_note_tools
        description: 加载远程思源笔记（SiYuan）操作工具：用于操作远程思源笔记服务中的笔记，不用于本地笔记或本地文件。需要操作远程思源笔记时调用，把相关 MCP 工具加入当前会话的工具列表。
        tools: []
        patterns:
          - mcp__local__siyuan_*
```

### GUI 配置页

Web GUI 侧边栏 **Plugins（插件）** → 找到 `dsh-mcp-tool-groups` bundle → 其 `mcp-tool-groups` 行上的 **Configure / 配置** 按钮 → 配置页：

- 每个分组可编辑：组名、loader 工具名、loader 工具描述、精确工具名（每行一个）、通配/前缀模式（每行一个，`*` 匹配任意字符，例如 `mcp__local__chrome_*` 匹配该前缀的 MCP 工具）。
- 可自由添加、删除、修改任意数量的分组；「填入默认两组」使用 `form.state.base` 中 DSH 解析出的默认浏览器组与远程思源笔记组；「放弃修改」丢弃未保存编辑。
- 页面使用 `plugins.row.config` slot 注入的官方 `form`：读取 `form.state.value` / `form.state.base` / `form.state.revision` / `form.state.writable`，保存调用 `form.mutate([{ op: 'set', path: ['groups'], value: groups }], revision)`。写入由 DSH settings 服务串行管理并拒绝过期写入；页面异常/只读/加载中状态都有对应提示。
- 保存成功后：新分组立即由 Loader 的 volatile 更新提交，旧 loader 移除、新 loader 注册、所有 live agent 的已加载组重置为默认隐藏；其他工具不受影响。
- 保存被拒绝（配置非法、版本过期等）时，官方 `form.mutate` 只返回 `false`，页面显示通用提示「保存被拒绝：配置未通过校验或版本已过期。」；Host 不落盘，旧配置与运行时保持不变。
- 插件向 settings 服务登记 `configure({ auto: false }, ctx.fiber)`（可选注入 `settings`）：因为自带行配置页，所以关闭 schema 自动生成页面，不产生重复配置入口。
- 配置页文本走客户端 locale（`zh` / `en`），不依赖其他插件页面。

字段规则（顶层只允许 `groups`）：

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `groups` | 否 | 组数组；省略用默认两组，`[]` 不做任何隐藏，`null` 报错 |
| `groups[].name` | 是 | 组名，非空且唯一 |
| `groups[].loader` | 是 | loader 工具名，模型可见；只允许 `[A-Za-z0-9_-]`、最长 64 个字符，不能是保留名 `run_code`，组间唯一，且不能与当前已注册工具重名（运行时保存前由 Host 校验注册表） |
| `groups[].description` | 是 | loader 的工具描述，非空；中文写在这里，不写进工具名 |
| `groups[].tools` | 否 | 精确工具名列表；每个必须是合法工具名 |
| `groups[].patterns` | 否 | 通配模式列表：工具名字符加 `*`（如 `mcp__local__chrome_*`）；纯 `*` 不允许 |

## 机制

- 每个组注册一个全局 loader 工具（`ctx.tools.register`），loader 永远不被本插件隐藏。
- 每个 live agent 通过公开的 `agent.ctx.tools.restrict({ deny })` 挂一条**该 agent 专属**的可见性限制，`deny` 是未加载组的当前工具名。restriction 是 agent 作用域的，所以加载 A 组只影响调用 loader 的那个 agent；其他会话、子代理、fork 各自维护自己的状态。工具名从该 agent 的可见视图（`ctx.tools.getAll(agent)`）读取，因此挂在 Agent preset 作用域里的 MCP 工具（继承层）同样会被通配组识别并隐藏。
- loader 调用成功后，把该组记入调用者 agent 的已加载集合，重算这条 restriction。DSH 的模型步骤在 `ToolStep.capture` 时抓取 `tools.getAll(agent)`，加载后的完整工具定义随路由能力在后续模型步骤的顶层 `tools` 或工具更新消息中送达。loader 的结果按 `- <name>: <summary>` 列出当前该组可见工具的名称与描述摘要（摘要取 trim 后首行、折叠空白、按 UTF-16 code unit 截到 160，空描述输出 `（无描述）`），保证名称与描述成对出现；重复调用返回当前名单，没有可用工具时说明暂无。参数 schema 不重复写入结果，由 DSH 的路由投影提供。
- 监听 `tools/change`：MCP 重连、工具列表刷新或新工具注册时，重新计算每个 agent 的 `deny` 集合。未加载组的新工具自动隐藏；已加载组按当前实际存在的工具保持可见。
- 隐藏某组前，确认该 agent 解析到的 loader 确实是本插件注册的定义；如果 loader 被 preset 里的同名工具遮蔽或被别的 restriction 隐藏，该组保持可见并记警告，避免出现「工具被隐藏却没有可用 loader」。
- 监听 `loader/volatile-update`：GUI 保存后 Loader 提交新的 `config.groups` 引用，插件读取新分组并再次校验 loader 与现有工具的冲突，再同步撤换运行时 generation（旧 loader/restriction 释放、新 loader 注册、所有 live agent 重新挂载为默认隐藏）。正常保存的冲突已由 Host 写盘前的注册表校验拒绝；只有校验与切换之间的极端并发冲突会记录警告并保持旧运行时。
- 插件卸载、配置切换、agent 销毁时释放对应 restriction；未列入配置的工具（内置工具、其他 MCP 工具、loader 本身）可见性不变。
- 加载状态只在进程内、按 agent 保存，不持久化：Host 重启或会话恢复后默认重新隐藏，模型可再次调用 loader（满足需求 A12）。
- 监听 `agent/created` 覆盖之后创建的 agent（含子代理/fork）；启动和配置切换时遍历 `ctx.agents.list()` 覆盖已存在的 agent。

源码结构：`lib/index.js`（生命周期、Config 读取/volatile 热切换）、`lib/schema.js`（官方 Config schema 与交叉校验）、`lib/runtime.js`（per-agent 可见性 manager）、`lib/config.js`（规则校验/匹配/默认值）、`lib/client.js`（Web 配置页）。依据的是 DSH 官方文档与安装包源码（`dsh-tools` 的 `restrict`/`ToolStep`、`@deepseek-ai/schemastery` 的 volatile Config、DSH settings/config-editor 的持久化、`plugins.row.config` 的 `form` props、`dsh-client-locale`），不修改 DSH 或 mcp-client 源码，不使用 `llm/stream` 声明过滤。

## 安装

仓库级安装隔离、打包与回滚铁律见 [INSTALL.md](../INSTALL.md)。

```powershell
cd dsh-mcp-tool-groups
pnpm check
pnpm pack --pack-destination dist
# plugin_manager: action=install_bundle, target=<本机绝对路径>/dist/dsh-mcp-tool-groups-<版本>.tgz
```

安装后刷新/重新打开 Web GUI，在 Plugins 页该行进入配置页即可修改分组（首次打开显示内置的浏览器组和远程思源笔记组；保存由 DSH settings 服务写入 profile/home 的 Cordis patch）。卸载：

```powershell
# plugin_manager: action=remove_bundle, target=dsh-mcp-tool-groups
```

卸载不会删除 DSH patch 中该行可能留下的配置覆盖；需要清理时使用 DSH 配置编辑流程或手动编辑 patch。旧版本遗留的独立文件 `$DSH_HOME/config/dsh-mcp-tool-groups/config.json` 不再被本版本读取，可手动删除。

## 验证

离线检查（不需要 profile，不需要启动 Host）：

```powershell
npm run check
npm test
```

测试覆盖：

- `test/config.test.mjs`：默认两组（含远程思源笔记描述）、配置校验、通配匹配、模式重叠（含 64 字符上限）。
- `test/schema.test.mjs`：官方 `Config` 默认值、volatile 引用、任意数量自定义分组、规范化、非法分组/重叠/loader 冲突在持久化前被拒绝。
- `test/host.test.mjs`：从本机已安装的 dsh 取真实 `cordis`、`dsh-tools`、`dsh-tool-registry-native`、`dsh-scope`、`schemastery` 搭最小宿主（`agents` 是测试用假服务），验证默认两组、A1–A9/A12 行为、preset 作用域工具、loader 遮蔽保护、空配置 no-op、非法 Config 拒绝加载、volatile 配置更新热切换并重置已加载组、任意自定义分组（前缀 + 精确名单）。
- `test/client.test.mjs`：浏览器 bundle 的模块 ID、`slots`+`locale` 注入、`zh`/`en` 字典键一致且非空、`plugins.row.config` 注册 key 为 `dsh-mcp-tool-groups#mcp-tool-groups`、summary 视图，以及配置页使用 `form.state`/`form.mutate` 而不是自定义 HTTP 路由。

整仓检查：在 `dsh-plugins` 根目录跑 `node scripts/check-all.mjs`，看 summary 中本插件一项。

装进 profile 后的人工验收（离线测试不代替真机 GUI）：

1. Plugins 页 `dsh-mcp-tool-groups` 行出现配置入口，打开显示浏览器组与远程思源笔记组；
2. 在 GUI 中新增一个自定义分组（含 `mcp__xxx__*` 前缀模式）、修改或删除分组并保存；页面提示已保存，配置出现在 profile/home 的 `cordis.patch.yml` 该行 `config.groups`，没有创建旧的独立 JSON 文件；新会话工具列表随之变化；
3. 填非法配置保存时页面显示错误且配置文件/当前工具不变；
4. 新会话第一次模型请求的工具声明里没有组内工具，loader 与未入组工具仍在；调用 loader 后下一次模型步骤出现该组工具且可调用；另一会话/子代理仍看不到；
5. 停用/卸载插件后，所有组内工具恢复原始可见性，配置页入口消失。

## 已知限制

- **加载状态不持久化**：Host 重启或会话恢复后重新隐藏，模型需重新调用 loader；GUI 保存也会重置所有 live agent 的已加载组为默认隐藏。
- **历史残留与路由边界**：loader 结果是持久 tool result；配置保存重置、fork 继承历史、Host 重启/会话恢复后，旧结果文本及旧 request/header 引用仍在历史中（A10/A12 不改写历史）。当前工具声明/系统提示词/工具目录的严格隐藏保证适用于 `toolUpdate === undefined` 与 `addition-only` 路由；`in-history` 路由在加载期间的新 series 基线包含已加载工具时，DSH 投影仍可能保留未加载工具的顶层声明，插件不保证该路由绝对隐藏。
- **loader 结果可能被截断**：DSH 的 spill/工具结果保留策略可能裁剪大组名单；loader 列表是尽力而为，完整工具定义由 DSH 路由投影提供。
- **工具列表读取失败**：`ctx.tools.getAll(agent)` 抛错时 loader 返回“暂时无法读取当前工具列表，无法确认组内可用工具”说明，不把它误报成“当前没有工具”。
- **不能取消加载 / 再次隐藏**：首期不做；要重新隐藏只能新开会话或重载插件/保存配置。
- **不覆盖其他 restriction**：`ctx.tools.restrict` 的限制是取交集。如果 preset 或其他插件另外隐藏了某工具，本插件的 loader 不会也不能解除那条限制。
- **agent 自身作用域注册的工具无法隐藏**：DSH 的 `restrict` 只作用于继承来的工具，`agent.ctx.tools.register()` 直接注册到该 agent 自身层的工具不受 restriction 影响。典型 MCP 服务器注册在全局层或 preset 层（继承层），可以正常隐藏。
- **loader 被遮蔽时的降级**：若某个 agent 的 preset 作用域存在与 loader 同名的工具，该 agent 的 loader 解析结果不是本插件定义：加载时若该 agent 已存在会报配置冲突；之后才出现的这类 agent 会让对应组保持可见并记录警告，而不是隐藏后失去入口。
- **隐藏集合会保留曾经命中的工具名**：为避免 MCP 重连先注销再注册的窗口内工具闪出，未加载组曾命中的名字会留在 `deny` 集合里；长期频繁改名会残留未注册的旧名，不影响可见性。
- **运行期 loader 冲突的极端并发边界**：插件向 Host 的 Config 校验挂接当前工具注册表检查，正常保存时与已注册工具重名的 loader 会在写盘前被拒绝。若在校验通过之后、generation 切换之前恰好有同名工具被其他插件注册，`loader/volatile-update` 仍会记录警告并保持旧 generation（此时配置已写入，需要改掉 loader 名后保存或重载），这是无法完全消除的并发窗口。
- **已准备但未分派的旧 loader 调用**：配置保存或插件卸载使旧 generation 关闭后，旧 loader 定义若已被调用管线准备，会在执行时明确报错「配置已更新，请重新调用当前 loader」，不会污染新 generation 的已加载状态。
- **`tools/change` 的增量盲区**：per-agent provider 通过 `AgentToolRegistry.set()` 在 agent 创建后增量添加的工具不会触发 `tools/change`；这类工具要等下一次 registry 变更或 agent 重建才会被通配组刷新。当前 MCP 工具经 `ctx.tools.register` 注册，会正常触发。
- **旧独立文件不再生效**：`$DSH_HOME/config/dsh-mcp-tool-groups/config.json` 是 0.2.x 的遗留物，本版本不读取；如存在需手动删除。
- **顶层 `version` 不再接受**：Config 顶层只允许 `groups`；早期手写带 `version` 字段的 patch 会在启动时校验失败，删除该字段即可（GUI 保存的配置不会写入 `version`）。
- **不支持 PTC 模式**：通配发现依赖 native root 对每个 agent 的完整工具列举（`ctx.tools.getAll(agent)`）；PTC root 的 `getAll()` 只返回 `run_code`，因此 PTC 下通配组拿不到 MCP 工具名。标准 native preset 是目标环境。
- **行为随 DSH 版本变化**：依赖 `ToolsService.restrict`、per-agent 作用域、DSH `Config`/volatile/settings 表单和 `plugins.row.config` 等公开契约；升级 dsh 后应按本仓库惯例复核并跑测试。
