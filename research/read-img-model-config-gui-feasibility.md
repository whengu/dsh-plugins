# dsh-read-img 模型配置 GUI 可行性研究

> 研究日期：2026-11-29
> 运行版本：`@deepseek-ai/dsh@0.2.2-rc.1`，Windows，`web` profile
> 对象：自研看图插件 `dsh-read-img`（仓库源码与 profile 实装均为 0.1.6）
> 范围：只研究，不改源码、不改配置、不安装、不启停服务、不操作浏览器
>
> 需求（按用户原话）：把**看图插件自己的模型配置**（`baseURL / apiKey / model / maxTokens` 等）做成 GUI。不是 DSH 的 provider 模型目录配置，也不是会话级模型配置。
>
> 证据路径约定：下文 `.../` 代表本机 DSH 安装目录下的包根
> `D:\Program\nvm\v24.18.1\node_modules\@deepseek-ai\dsh\node_modules\@deepseek-ai\`。
> 工作区文件用相对仓库路径（如 `dsh-read-img/lib/index.js`）。

## 1. 结论先行

**能做，但不是“给 profile 加个设置页”这么简单。必须同时改 Host 半边并新增 Client 半边。**

两条硬约束（任一条不做，GUI 就是假的）：

1. **Config 字段必须改 `volatile()`。** 官方 settings 表单只投影 volatile 字段；`read-img` 现在所有字段都是普通字段，表单里根本不会出现它们。写入端同样硬卡：`SettingsForms.write()` 对没有 volatile 字段的条目直接抛 `Plugin entry "X" has no volatile fields`，且逐路径校验 `isVolatilePath`（`<.../dsh-settings/lib/index.js#L505-L507>`）。
2. **Host 消费端必须改成每次读 `.get()`。** `apply()` 现在只在插件激活时 `normalizeConfig(config)` 一次并闭包缓存；即使 GUI 写进了 profile，插件仍用旧值。

一条推荐项（**不是**硬约束，见 §3.3 更正）：

3. `apiKey` **建议**走 credential seam（`apiKeyEnv: role("credential-ref")` + `ctx.credentials.resolve()`），但它不是唯一可写通道：自定义页可以用 `form.mutate` 直接写 volatile 的 secret 字段。

**最小可行改动量**（只做 §6 的四个字段）：Host 约 30 行（volatile 标注 + 去掉闭包缓存改成每次 `.get()`），Client 约 150–250 行（单个手写 `__ModuleLoader__` bundle，本地已有两套同款模板：`dsh-turn-stats` 与 `dsh-ability-strip`），`package.json` 加 `dsh.client` / `exports["./client"]` / `files`。没有构建链，一次 pack + install。工作量本身不复杂，复杂的是下面几条契约细节。

推荐承载位置：**侧栏「插件」页 → `dsh-read-img` 的 `read-img` 行 → 配置页**（`plugins.row.config`，key `dsh-read-img#read-img`）。这是官方为“自带配置的插件”准备的入口。

## 2. 现状取证（为什么现在做不了）

| 事实 | 证据 |
|---|---|
| `Config` 十一个字段全部是普通字段，**没有一个 `.volatile()`** | `dsh-plugins/dsh-read-img/lib/index.js:48-73` |
| `apply()` 里 `const normalized = normalizeConfig(config); const getConfig = () => normalized;` —— 配置在激活时定格 | 同上 `:210-212` |
| 工具超时 `timeoutMs: getConfig().timeoutMs + 15_000` 在注册时算一次 | 同上 `:195-201` |
| `enabled` 只在 `ctx.inject` 回调里判断一次，改它没有动态注册/注销工具的效果 | 同上 `:213-220` |
| `apiKey` 是 `z.string().default(...).role("secret")`，**没有 `apiKeyEnv`** | 同上 `:54` |
| `callVision()` 直接把 `config.apiKey` 拼进 `Authorization: Bearer` | 同上 `lib/vision.js:90-98` |
| 配置写在 profile `cordis.patch.yml` 的 `- id: read-img`，插件 bundle patch 只 insert 一行，无浏览器半边 | `dsh-plugins/dsh-read-img/cordis.patch.yml:1-7`；`package.json:7-22,30-38` |
| 插件是 bundle（profile `dsh.profile.bundles` 含 `dsh-read-img`，依赖含 tarball），行 id 为 `read-img` | `C:\Users\guwh\.dsh\profiles\web\package.json:13,31`；effective config `:1629` |

## 3. 官方 GUI 入口（同版契约）

### 3.1 插件行配置页

官方 `ui-plugin-manager` 明确：自带配置的插件在「插件」页渲染，插件通过 `plugins.row.config` 贡献行配置，key 为 `<包名>#<行 id>`。

- 文档：`<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-client-ui-plugin-manager/README.zh.md#L87-L99>`
- slot 契约（`kind: keyed`，`scope: root`，owner 为 `PluginConfigViewProps`）：
  `<.../dsh-client-ui-plugin-manager/lib/types/client/slot-contract.d.ts#L158-L169>`
- 页面把 Host 的 `form.state` 与 `form.mutate(ops, expectedRevision)` 交给贡献组件：
  `<.../dsh-client-ui-plugin-manager/README.zh.md#L147-L151>`；
  `<.../dsh-client-ui-plugin-manager/lib/client.js#L6924-L6925,L7279>`
- key 格式映射：`<.../dsh-client-ui-plugin-manager/lib/client.js#L2962-L2981,L5855,L5873>`

本项目对应：

```
包名  = dsh-read-img
行 id = read-img
key   = dsh-read-img#read-img
```

三条配套约束（同版文档，容易踩）：

- patch 必须以该 id 声明这一行（本仓库已声明 `- id: read-img`），否则不显示配置控件；注册只在组合包开启期间存在。
  `<.../dsh-client-ui-plugin-manager/README.zh.md#L99>`
- `dsh-client-modules` 只把包的浏览器半侧挂在说明符恰为包名的 Loader 行上，**该行被关闭时，为它注册的页面一起消失**——即“关掉 `read-img` 行，配置入口也没了”，要用插件页自身的行开关开回来。
  `<.../dsh-client-ui-plugin-manager/README.zh.md#L151>`
- 页面宿主只在条目“提供可编辑 Config 字段时”传入 `form`，类型上是 `readonly form?: ConfigPageForm`——没有 volatile 字段时页面照样挂载，但拿不到 `form`。
  `<.../dsh-client-ui-plugin-manager/README.zh.md#L149>`；`<.../dsh-client-ui-plugin-manager/lib/types/client/slot-contract.d.ts#L23-L27>`

### 3.2 表单服务

- `ctx.configForms.get(entryId)` 返回该 Host 条目的表单（值为 accepted value、base、user、revision、writable），`set/unset/mutate` 写入；`mutate` 原子提交多个路径操作。
  `<.../dsh-client-ui-settings/README.zh.md#L30-L36>`
- 浏览器必须自己注册页面：通过 `ctx.configForms.whileServed(namespaces, register)` 跟随命名空间，注册进 `plugins.row.config`。官方四个设置页就是这么做的。
  `<.../dsh-client-ui-settings/README.zh.md#L38-L45>`
- `settings` 只投影 volatile 字段；普通字段被排除。
  `<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-settings/README.zh.md#L33>`
- `autoGenerate` 虽默认开，但**目前没有已发布客户端使用它**——所以不能指望“自动出表单”，必须自带 client 半边。
  `<.../dsh-settings/README.zh.md#L39>`

### 3.3 密钥：读被 redact，写并没有被拦（对本报告初稿的更正）

初稿写过“`apiKey` 必须走 credential seam，GUI 无法安全写入”。**这句是错的**，同一版代码里可以证伪：

- **读**确实被结构性 redact：`role("secret")` 字段从 `value` / `base` / `user` / schema 默认值里被剥掉，客户端只拿到 `secrets: [{ path, set }]` 存在性标记。
  `<.../dsh-settings/README.zh.md#L47-L50>`；`<.../dsh-settings/lib/index.js#L22-L87>`；wire 视图保留该标记 `<.../dsh-api-settings-controller/lib/index.js#L283-L286>`
- **写**没有 secret 检查：`write()` 只校验“路径是否 volatile”，`projectForm()` 只按 schema 声明过滤字段，`redactSecrets` 只在 `describe` 路径上调用。所以自定义页用 `form.mutate([{ op: 'set', path: ['apiKey'], value }])` 能真的写进 profile。
  `<.../dsh-settings/lib/index.js#L141-L158,L488-L507,L440-L450>`
- 结论：credential seam 是**更优**通道，不是**唯一**通道。收益是密钥不落在 profile 明文里、状态查询内建、轮换后下一次请求即生效；代价是 Host 侧异步解析 + 迁移回退逻辑。
- 官方推荐形态仍是 credential：`dsh.client.inject` 四件套 + 密钥框“每次加载为空、只报是否已配置、留空保存等于保留现有密钥”。
  `<.../dsh-client-ui-settings-web-search/package.json#L29-L39>`；`<.../dsh-client-ui-settings-web-search/README.zh.md#L28>`
- “是否已配置”不能从 `form.state` 拿：`ConfigPageForm` 里的 `ConfigFormSnapshot` 没有 `secrets` 字段
  （`<.../dsh-client-ui-settings/lib/types/client/config-form-types.d.ts#L6-L29>`；`<.../dsh-client-ui-plugin-manager/lib/types/client/slot-contract.d.ts#L203-L208>`）。
  要么额外读一次 `settings.describe`，要么 MVP 直接用“留空=不变更”规避。

### 3.4 热更新链

- `settings/document-updated` 在配置变化后让表单描述符失效；消费者如需刷新注册信息用 `loader/volatile-update`。
  官方同版文档：<https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.1/docs/subsystems/settings.zh.md#编辑>
- 官方范式：`web-search-deepseek` 的 Config 全字段 `.volatile()`，`apply()` 里 `config.apiKey.get()` 等每次读取，`options()` 闭包每次调用都拿到最新值。
  `<.../dsh-web-search-deepseek/lib/index.js#L277-L285,L303-L328,L367-L384>`
- `config-editor` 写入是“校验完整候选 → 原子替换 profile 配置覆盖 → 与 HMR 串行化”，非法值或更高层覆盖会让文件保持不变。
  `<.../dsh-config-editor/README.md#L10-L12,L41>`

## 4. 必须改 Host 半边的具体内容

| 改动 | 原因 |
|---|---|
| `Config` 所有可编辑字段加 `.volatile()` | 否则表单不显示、写了也不热更新 |
| 新增 `apiKeyEnv: z.string().role("credential-ref").default("READ_IMG_API_KEY").volatile()` | **可选**：GUI 写密钥的更优通道；不做也能用 `mutate` 写 `apiKey` |
| `apply()` 不要 `normalizeConfig(config)` 一次定格；改成 `getConfig = () => normalizeConfig(config)`，用 `config.xxx.get()` | volatile 值每次读才生效 |
| 若做 credential：`callVision()` 改为从 seam 异步解析 apiKey，保留字面量 `apiKey` 作为兼容回退 | 现有配置里已有明文密钥；不能静默去掉 |
| `timeoutMs` 工具级预算改为注册时取一个上界，或在 execute 内用inner timeout；否则 GUI 改 `timeoutMs` 后工具硬超时仍是旧值 | `defineTool({timeoutMs})` 在注册时定格 |
| `enabled` 若要 GUI 可改，需要接受“改后需重开会话/重 compose”，或明确不放进 GUI | 工具注册/注销只在注入时发生 |

## 5. Client 半边的最小结构

- `package.json` 增加 `dsh.client: { platform: "web", inject: [...] }` 与 `exports["./client"]`，把 `lib/client.js` 放进 `files`。
- `lib/client.js` 用 `window.__ModuleLoader__.load({ id: "dsh-read-img", factory })`（与本仓库 ability-strip 同款手写 bundle，不需要构建链）。
- `inject` 依赖：`@deepseek-ai/dsh-client-ui-plugin-manager`、`@deepseek-ai/dsh-client-ui-settings`、`@deepseek-ai/dsh-client-runtime`、`@deepseek-ai/dsh-client-locale`、`react`。
- 注册 `plugins.row.config` key `dsh-read-img#read-img`，组件用 owner 传入的 `form.state` / `form.mutate` 做草稿与保存。
- 密钥控件：空输入保留现状，`describe` 报“已配置/未配置”，非空才 `credentials.set`，明文不回显。
- 文案走 `ctx.locale.register/bind`，`locale/*.json` 提供 `meta.title/description` 与表单标签。

## 6. 字段范围建议

| 字段 | 建议 | 备注 |
|---|---|---|
| `baseURL` | GUI 可编辑 | 需校验非空、合法 URL |
| `model` | GUI 可编辑 | 非空字符串；本插件不校验模型能力 |
| `maxTokens` | GUI 可编辑 | 正整数，开思考时与推理共用预算 |
| `apiKey` / `apiKeyEnv` | GUI 可编辑 | 读不回显；写入二选一：`mutate` 写 `apiKey`（落 profile 明文，同今天），或 credential seam（落 `.credentials.yaml`） |
| `timeoutMs` | GUI 可编辑，但需在 Host 修工具级超时定格问题 | 否则是假热更新 |
| `maxImageBytes` | 可编辑 | 正整数 |
| `thinking` | 可编辑 | 布尔 |
| `hideTools` | 建议高级折叠区，或暂不进 MVP | 字符串数组 |
| `prompt` | 建议高级折叠区，或暂不进 MVP | 默认指令 |
| `enabled` | 不建议进 MVP | 改它不会动态注册/注销工具 |

## 7. 风险与反例（必须避免）

1. **只加 client 页面不改 Host** → 保存成功但插件继续用旧配置。最危险的假实现。
2. **只把字段改成 volatile 不改 apply 的 `.get()`** → 同样不生效。
3. **以为 `apiKey` 读不回来就等于写不进去**（我初稿的错误）→ 表单 `mutate` 能写；真正的代价是密钥以明文落在 profile YAML 里（与今天相同），以及用 `replace` 一保存就把它抹掉（见第 4 条）。
4. **用 `replace` 而不是 `mutate` 保存** → 会清掉未回传的 secret 字段。
5. **并发写不传 `expectedRevision`** → 多窗口/外部编辑时静默覆盖。
6. **把 `enabled` 当普通热更新字段** → 用户以为开关立即生效，实际工具还在/还没注册。
7. **profile 里 apiKey 当前是明文** —— 迁移时不能删除它，否则现有安装立刻失效；应“保留回退 + 引导写入 credential”。
8. **`plugins.item` 是官方插件保留位**，第三方 bundle 用 `plugins.row.config`，不要用错 slot。
9. **不要照搬 `dsh-view-manager` 的 DOM MutationObserver 方案** —— 那是它没官方扩展点时的妥协；配置有官方 slot/form 契约。

## 8. 推荐实施顺序（后续若确认执行）

1. **P0 契约**：`dsh-read-img` 版本递增，Host `Config` volatile 化 + credential-ref + `.get()` 消费 + 工具超时修正；新增 client 半边与 locale。
2. **门禁**：纯 Node 测试覆盖“volatile 字段写入后 getConfig 返回新值”“credential 解析优先于/回退到字面量”“mutate 不清 secret”“revision 冲突”；包契约检查 `dsh.client` / exports / files。
3. **评审**：独立评审（需求原文 + 冻结哈希 + 同版官方契约），通过后才打包安装。
4. **安装**：`pnpm pack` → `dsh plugin --profile web add ./dist/...tgz`；client 半边需刷新页面，Host 若变 JS 按项目 INSTALL.md §15.1 判定是否需重启（以实测为准，不臆断）。
5. **真机验收**：插件页出现配置入口 → 改 baseURL/model/maxTokens 保存 → 下一次 `read_img` 用新值（无需重启）→ 密钥写入后 describe 显示已配置且明文不出现在任何界面/日志 → 改 apiKey 后下一次请求用新密钥。

## 9. 需要用户决策的点

1. 密钥通道：**沿用 profile 明文 `apiKey` + 页面空输入不变更**（最省，无 Host 异步改动，与今天同一份文件），还是加 `apiKeyEnv` 走 credential（更正规，+异步解析与回退逻辑）？
2. GUI 字段范围：只做 `baseURL / model / maxTokens / apiKey` 四项，还是包含 `timeoutMs / maxImageBytes / thinking / hideTools / prompt`？
3. `timeoutMs` 是否进 GUI：进就得同时改工具级超时定格（`defineTool({ timeoutMs })` 在注册时算一次），否则是假热更新；不进就当高级配置留在 YAML。

## 10. 状态

本轮只完成研究，未修改任何源码、配置或安装状态。子智能体完整报告到达后会与本文件交叉复核；如有冲突以本文件的同版一手取证为准。
