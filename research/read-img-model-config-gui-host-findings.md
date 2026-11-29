# dsh-read-img 自有模型配置 GUI：DSH 0.2.2-rc.1 宿主能力调研

> 范围：为自研 `dsh-read-img` 的 `baseURL` / `apiKey` / `model` / `maxTokens` 提供 GUI。不是 DSH provider 模型目录，不是会话模型配置。平台为 Windows + web profile。任务给定当前 profile 通过顶层 `id: read-img` 配置；本轮未读取线上 profile 内容，以避免把现有密钥带进报告。
>
> 版本：本机 `dsh --version` 实测输出 `0.2.2-rc.1`；官方文档固定在 tag `dsh-v0.2.2-rc.1`。关键安装包（settings、config-editor、api-settings-controller、credentials-local、hmr、client-ui-plugin-manager）的 `package.json` 均标注 `0.2.2-rc.1`。
>
> 证据标记：**[文档]** = 官方同版本文档或安装包 README；**[实现]** = 同版本安装代码或当前插件源码；**[推断]** = 由前两者推导；**[未决]** = 文档未覆盖或按任务约束未实测。报告不包含任何真实密钥。

## 0. 结论先行

1. **[文档 + 实现] 当前源码 0.1.6 不能只靠“纯 client 设置卡”上线。** 它的四个目标字段都是普通 Config，没有 `.volatile()`；`apiKey` 虽有 `.role("secret")`，但普通字段根本不进入 settings schema。包也没有 `dsh.client` / `./client` 导出。证据：[`lib/index.js:47-73`](<dsh-plugins/dsh-read-img/lib/index.js#L47-L73>)、[`package.json:5-22`](<dsh-plugins/dsh-read-img/package.json#L5-L22>)、[`dsh-settings/README.zh.md:24-39`](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-settings/README.zh.md#L24-L39>)。
2. **[文档] rc.1 的第三方插件配置 GUI 应放在侧栏 Plugins 页。** `read-img` 是 bundle 内一行，优先注册 `plugins.row.config`，key 为 `dsh-read-img#read-img`；`plugins.bundle.config` 属于 bundle 自身配置；`plugins.item` 文档定位为官方插件。`settings.section` 是 Settings 导航整页，不是 Plugins 配置页路径。证据：[`ui-plugin-manager/README.zh.md:87-100`](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-client-ui-plugin-manager/README.zh.md#L87-L100>)、[`ui-settings/README.zh.md:42-47`](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-client-ui-settings/README.zh.md#L42-L47>)。
3. **[文档 + 实现] 顶层 `read-img` 可寻址，但当前没有可编辑 namespace。** ConfigEditor 只接受 profile 根 Include 拥有、id 唯一的活动条目；当前 bundle patch 在根层插入 `read-img`，符合任务给定形态。Settings 只为含 volatile 字段的条目生成 namespace，所以 `ctx.configForms.get('read-img')` 目前会处于 unavailable，`whileServed` 也不会注册卡片。嵌套 Include 独立拥有配置，不能通过当前 profile 表单编辑。证据：[`cordis.patch.yml:5-7`](<dsh-plugins/dsh-read-img/cordis.patch.yml#L5-L7>)、[`dsh-config-editor/lib/index.js:27-35`](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-config-editor/lib/index.js#L27-L35>)、[`dsh-settings/README.zh.md:69-74`](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-settings/README.zh.md#L69-L74>)。
4. **[推断] 最小推荐架构是“浏览器半侧 + 既有 settings/config-editor/credentials 服务 + read-img Host 契约小改”。** 不必新建通用设置后端，也不必再发一个空 Host 伴生包；`read-img` 已有 Host 行，可直接增加 `dsh.client` 与 `./client`。但 Host 必须把可热更新字段改为 volatile 并按操作 `.get()`，还必须新增 `apiKeyEnv` 的凭据解析消费；这不是真正的纯浏览器改动。
5. **[文档 + 实现] 密钥应改为凭据引用，而不是继续把字面量当秘密字段回传。** 浏览器用 `ctx.remote.credentials.set/describe/unset`；Host 用 `ctx.credentials.resolve/describe/set/unset`。`role('secret')` 只脱敏表单响应，不改变 profile 明文存储，也不是凭据隔离。证据：[`adding-a-settings-card.zh.md:30-36`](<.mut/read-img-gui-research/tagged-docs/docs__cookbook__adding-a-settings-card.zh.md#L30-L36>)、[`credentials.zh.md:136-178`](<.mut/read-img-gui-research/tagged-docs/docs__subsystems__credentials.zh.md#L136-L178>)、[`credentials.zh.md:229-260`](<.mut/read-img-gui-research/tagged-docs/docs__subsystems__credentials.zh.md#L229-L260>)。
6. **[文档 + 实现] 配置保存不需要重启 Host 进程。** 当前普通字段变化会 remount `read-img` entry、重跑 `apply` 并新建 LRU；改为 volatile 后则同实例就地更新。ConfigEditor 原子写 profile patch，app-boot/Loader 立即应用；HMR 负责串行协调。旧 [`README.md:140`](<dsh-plugins/dsh-read-img/README.md#L140>)/[`HANDOFF.md:24-27`](<dsh-plugins/dsh-read-img/HANDOFF.md#L24-L27>) 中“替换已安装包 Host JS 一律必须重启”的表述过宽，不能作为 rc.1 通用规则。证据：[`dsh-config-editor/README.zh.md:10-12`](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-config-editor/README.zh.md#L10-L12>)、[`cordis-plugin-loader/README.md:61-67`](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/cordis-plugin-loader/README.md#L61-L67>)、[`dsh-hmr/README.zh.md:47-49`](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-hmr/README.zh.md#L47-L49>)。
7. **[实现] volatile 化有一个必须同时修的缓存陷阱。** 当前答案 LRU key 只有 URL 或文件哈希 + question，不含 endpoint/model/maxTokens/key；就地改配置后会命中旧模型答案。必须在 `loader/volatile-update` 时清缓存，并让当前 `apiKeyEnv` 的 `credentials/reference-updated` 也清缓存；或加入不含秘密值的配置代际。还要防止失效前发出的在途响应在失效后重新写入缓存（读取时捕获 generation，返回后仅在同一 generation 下写入）。绝不能把密钥值放进 cache key 或日志。证据：[`lib/index.js:126-166`](<dsh-plugins/dsh-read-img/lib/index.js#L126-L166>)、[`lib/cache.js:5-42`](<dsh-plugins/dsh-read-img/lib/cache.js#L5-L42>)、[`cordis-plugin-loader/lib/index.js:543-557`](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/cordis-plugin-loader/lib/index.js#L543-L557>)。
8. **[推断] 从现有字面量 `apiKey` 无重新输入地迁移，必须有可信 Host 动作。** 浏览器不能、也不应该读回旧密钥；纯 client 无法完成“读旧值 → credentials.set → 从 profile 删除 apiKey → 写 apiKeyEnv”。最小做法是在 read-img Host 内提供一个显式、幂等的迁移动作；若不做该动作，只能让用户重新粘贴密钥，或做一次授权的离线维护。

## 1. 官方支持的 GUI 路径与版本边界

### 1.1 Plugins 页是插件自有配置的文档化位置

**[文档]** rc.1 的 Plugins 管理页明确列出三种配置 slot：

| 机制 | rc.1 文档定位 | 对 read-img 是否适用 |
|---|---|---|
| `plugins.row.config` | bundle 内某一行的配置；key 为 `<包名>#<行 id>`，行上出现 Configure 控件 | **适用，首选**。key 为 `dsh-read-img#read-img` |
| `plugins.bundle.config` | bundle 自身配置；key 为 npm 包名，显示在 bundle 描述与行之间 | 当前 bundle 没有独立于 `read-img` 行的配置，不选 |
| `plugins.item` | 官方插件列表卡片；文档称“用于官方插件” | 不应把第三方 read-img 冒充官方卡片占用 |
| `settings.section` | Settings 导航整页贡献 | 只有产品明确要新增一个 Settings 页面时才用；不是 Plugins 页路径 |
| `settings.plugins.tab` | Settings →“内置插件”分区里的标签页 | 是清单/状态分区，不是本次配置卡路径 |

决定结论原句见 [`ui-plugin-manager/README.zh.md:87-99`](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-client-ui-plugin-manager/README.zh.md#L87-L99>)：“自带配置的插件把配置渲染在本页而不是设置里”；`plugins.row.config`“用于某一行的配置，这一行由此多出一个**配置**控件”。同节明确 `view: 'page'` 渲染带自己保存控件的表单，离开页面丢弃暂存修改。

**[文档]** 自定义页由 Plugins 页所有者提供 `form.state` 与 `form.mutate(operations, expectedRevision)`；自定义页负责草稿和校验提示。见 [`ui-plugin-manager/README.zh.md:147-153`](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-client-ui-plugin-manager/README.zh.md#L147-L153>)。这不是自动保存表单。

**[文档]** `settings.section` 在 rc.1 是 Settings 导航贡献，见 [`ui-settings/README.zh.md:42-47`](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-client-ui-settings/README.zh.md#L42-L47>)：“功能页面注册 `settings.section` 贡献”。rc.1 的 Plugins 配置页章节没有“认领 settings.section”的规则，不能把其他版本文档行为回填。

### 1.2 浏览器半侧需要真实打包，不是一个普通 JS 文件

**[文档]** 包必须声明 `dsh.client`、导出构建后的 `./client`，并由客户端模块系统加载。半侧只挂在 Loader specifier 恰为裸包名的行上；子路径行不带半侧。见 [`adding-a-settings-card.zh.md:56-69`](<.mut/read-img-gui-research/tagged-docs/docs__cookbook__adding-a-settings-card.zh.md#L56-L69>)。

**[实现]** 当前 read-img 包只导出根入口、patch 和 package.json，`files` 也没有 client bundle，且没有 `dsh.client`。见 [`package.json:5-22`](<dsh-plugins/dsh-read-img/package.json#L5-L22>)、[`package.json:30-38`](<dsh-plugins/dsh-read-img/package.json#L30-L38>)。

**[推断]** read-img 已有 Host 行，直接在该包增加 client 导出即可，不需要额外的空 Host 伴生包。只有“页面必须在 read-img 行关闭时仍存在”才需要独立 companion 包。若使用独立纯 client 包，官方模式是空 `apply` 占 Loader 行，再用 `whileServed` 注册页面；见 [`adding-a-settings-card.zh.md:72`](<.mut/read-img-gui-research/tagged-docs/docs__cookbook__adding-a-settings-card.zh.md#L72>)。

## 2. 当前 read-img 的可编辑性、缓存与校验

### 2.1 字段与运行时现状

| 项目 | 当前实现 | 影响 |
|---|---|---|
| `baseURL` / `model` / `maxTokens` | 普通 `z.string()` / `z.number()`，无 `.volatile()` | 不进入 settings schema；普通配置变化走 entry remount |
| `apiKey` | 普通 `z.string().default('').role('secret')` | 当前不会进表单；即使未来设为 volatile secret，也只是响应脱敏，仍明文存 profile |
| `apiKeyEnv` / credential reference | 不存在 | 只改 profile 字段名不会被插件识别 |
| Config 缓存 | `apply()` 调 `normalizeConfig()` 一次，闭包返回同一 `normalized`；其中还有 `String()/Number()` 强转 | 同一 fiber 内不会自动读取新配置；不能只给字段加 `.volatile()`，必须同步重构读取与校验 |
| 答案缓存 | 每次 `registerReadImg()` 新建 LRU；key 为 URL/文件哈希 + question | 普通 remount 会自然清新缓存；volatile 就地更新不会 |
| 工具硬超时 | 注册时由 `getConfig().timeoutMs + 15s` 捕获 | `timeoutMs` 若 volatile 化必须另行处理；本次四个目标字段不包含它 |
| 浏览器半侧 | 无 | 当前没有 GUI 入口 |

证据：[`lib/index.js:28-73`](<dsh-plugins/dsh-read-img/lib/index.js#L28-L73>)、[`lib/index.js:80-110`](<dsh-plugins/dsh-read-img/lib/index.js#L80-L110>)、[`lib/index.js:164-220`](<dsh-plugins/dsh-read-img/lib/index.js#L164-L220>)、[`lib/vision.js:65-98`](<dsh-plugins/dsh-read-img/lib/vision.js#L65-L98>)。

### 2.2 顶层条目与嵌套 Include

**[实现]** ConfigEditor 的 `entries()` 只保留父树属于根 `include` 且 id 唯一的活动条目；重复 id 会被排除。见 [`dsh-config-editor/lib/index.js:27-35`](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-config-editor/lib/index.js#L27-L35>)。

**[文档]** “嵌套 Include 独立拥有配置，不能通过当前 profile 的表单编辑”；“仅可编辑 profile 根 Include 拥有且可唯一定位的条目”。见 [`dsh-settings/README.zh.md:69-74`](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-settings/README.zh.md#L69-L74>)、[`dsh-config-editor/README.zh.md:63-69`](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-config-editor/README.zh.md#L63-L69>)。

**[推断]** 按任务给定的顶层 `id: read-img` 形态，它属于可寻址范围；但“可寻址”不等于“当前有设置表单”。必须先有 volatile 字段，settings 才会描述该 namespace。

### 2.3 校验归属

**[实现]** 当前 schema 只校验类型与默认值；真正的正数/非空检查在 `normalizeConfig()` 中，于 `apply()` 激活时执行。`maxTokens` 当前连整数约束都没有，`baseURL` 也不校验 URL 语法。见 [`lib/index.js:47-73`](<dsh-plugins/dsh-read-img/lib/index.js#L47-L73>)、[`lib/index.js:80-110`](<dsh-plugins/dsh-read-img/lib/index.js#L80-L110>)。

**[实现]** ConfigEditor 在写盘前调用 `fiber.resolveConfig(next)`，它执行 `internal/config` 钩子和 schema，但不执行插件自己的 `normalizeConfig()`。见 [`dsh-config-editor/lib/index.js:77-83`](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-config-editor/lib/index.js#L77-L83>)、[`cordis/lib/index.js:236-249`](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/cordis/lib/index.js#L236-L249>)。

**[推断]** 当前自定义检查若失败，可能先发生一次激活失败，再由 ConfigEditor 恢复旧文档并重载旧 patch；不是干净的“写盘前拒绝”。推荐把单字段约束放进 schema，把跨字段约束放进 `.check()`。官方说明 `.check()` 由 Host 在持久化前执行，见 [`adding-a-settings-card.zh.md:30`](<.mut/read-img-gui-research/tagged-docs/docs__cookbook__adding-a-settings-card.zh.md#L30>)。

**[未决]** endpoint 是否可达、model 是否存在、真实 token 上限只能由视觉端点在请求时判定；settings/Host 不应声称验证了网关能力。

## 3. settings 各机制分别该用在哪里

| 机制 | 适用场景 | 关键限制 / 用法 |
|---|---|---|
| Config `.volatile()` | 需要保存后立即影响下一次操作、且不重启插件的字段 | 业务侧每次操作读取 `.get()`；固定对象路径；数组/dict/union/lazy/transform 内部的独立 volatile 引用受限。见 [`05-config.zh.md:70-95`](<.mut/read-img-gui-research/tagged-docs/docs__cordis-tutorial__05-config.zh.md#L70-L95>) |
| `ctx.configForms.get(entryId)` | 浏览器绑定某个 Host settings namespace，读取共享快照并取得写入队列 | `entryId` 是 profile 条目 id；不是注册 API，也不会把普通字段变成可编辑。见 [`ui-settings/README.zh.md:30-40`](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-client-ui-settings/README.zh.md#L30-L40>) |
| `ctx.configForms.whileServed` | 页面生命周期跟随 namespace 是否被 Host 服务 | namespace 存在时注册卡片；不存在或消失时撤下。返回 disposer 要包进 `ctx.effect` |
| `form.mutate(ops, expectedRevision)` | 自定义表单一次提交多个字段，保留未回传的秘密和普通配置 | **推荐**。路径级 set/unset；一次 revision 栅栏；拒绝后刷新镜像。见 [`config-form-types.d.ts:42-70`](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-client-ui-settings/lib/types/client/config-form-types.d.ts#L42-L70>) |
| `revision` | 乐观并发栅栏 | 生产 UI 应始终传编辑前 revision；冲突时保留草稿、重读，不盲目重试 |
| `writable` | 部署级写入开关 | rc.1 内置 SettingsForms 当前恒为 `true`，SettingsController 的 `hasDocument` 也恒为 `true`；它不保证具体写入不被 home/CLI 覆盖或 revision 冲突拒绝。见 [`dsh-settings/lib/index.js:395-408`](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-settings/lib/index.js#L395-L408>)、[`settings-controller/lib/index.js:393-399`](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-api-settings-controller/lib/index.js#L393-L399>) |
| `settings.section` | 在 Settings 导航新增完整页面 | 不是 Plugins 页卡片；对 read-img 属于可选产品决策，不是最小路径 |
| Plugins 配置页 | 插件/bundle/行自己的配置 UI | read-img 用 `plugins.row.config`；页面自己画草稿与保存控件 |

**[文档]** `update` 合并字段，`replace` 先把即时字段重置为继承值再应用提交，`mutate` 保留客户端未收到的秘密值。见 [`settings.zh.md:11-15`](<.mut/read-img-gui-research/tagged-docs/docs__subsystems__settings.zh.md#L11-L15>)、[`settings.zh.md:50-70`](<.mut/read-img-gui-research/tagged-docs/docs__subsystems__settings.zh.md#L50-L70>)。本需求应避免用 `replace` 提交脱敏表单。

**[文档]** `autoGenerate` 默认开启，但 rc.1 明确“目前没有已发布的客户端这样做”；不能期待声明 schema 后自动出现 GUI。见 [`dsh-settings/README.zh.md:37-39`](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-settings/README.zh.md#L37-L39>)。自定义页应在 Host 用 `settings.configure({ auto: false })` 声明自己的页面策略，避免未来自动页重复。

## 4. API Key 安全与 credentials seam

### 4.1 字面量 `apiKey` 会不会回传或泄露

**[实现]** 当前 `apiKey` 是普通字段，Settings 的 `volatileForm()` 根本不会选它，因此当前表单响应中没有 `apiKey`。见 [`dsh-settings/lib/index.js:118-130`](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-settings/lib/index.js#L118-L130>)。

**[文档 + 实现]** 若把 `apiKey` 改成 volatile secret，远程 `settings.describe` 会从 `value`、`base`、`user`、schema default 中删除它，只在 `secrets[]` 回传路径与存在性；`mutate` 不重述未回传的秘密。见 [`dsh-settings/README.zh.md:42-49`](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-settings/README.zh.md#L42-L49>)、[`dsh-settings/lib/index.js:22-88`](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-settings/lib/index.js#L22-L88>)。

**[实现] 不能把这个存在性标记直接当“密钥已配置”。** Settings 的 secret sidecar 使用 `value !== undefined` 判定 `set`；read-img 的 `apiKey` 默认是空串，若直接 volatile 化会被标为 `set: true`。凭据状态必须用 `credentials.describe().configured`。见 [`dsh-settings/lib/index.js:24-28`](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-settings/lib/index.js#L24-L28>)、[`lib/index.js:28-39`](<dsh-plugins/dsh-read-img/lib/index.js#L28-L39>)。

**[推断] 仍有残留暴露面：** 字面量只要还在 profile YAML，就仍能被原生“打开配置文件”、raw config dump、备份或调试工具看到；官方 dump 明确输出“应用将挂载的确切配置”，没有秘密脱敏承诺，见 [`dsh-app-boot/README.zh.md:73-75`](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-app-boot/README.zh.md#L73-L75>)。`role('secret')` 不加密 at-rest，也不保证任意第三方日志。有证据表明正常 settings 保存路径不会把值放入响应，但不能据此宣称全局日志绝无泄露。浏览器发起 `credentials.set` 时，请求体必然短暂包含密钥，开发者工具/代理/崩溃转储也可能观察它。

**[实现] read-img 自身的请求错误不带 Authorization 头，但会透传视觉端点错误响应片段。** 若上游恶意或错误地把密钥回显在 response body，片段可能进入工具错误。见 [`lib/vision.js:88-120`](<dsh-plugins/dsh-read-img/lib/vision.js#L88-L120>)。这属于残留风险，不是正常保存链泄露。

### 4.2 凭据如何存、如何解析

**[文档]** 配置只保存 POSIX 环境变量形状的引用（如 `apiKeyEnv`），值由 credentials provider 持有。消费方**每次操作** `resolve(ref)`，不能跨操作缓存；轮换后下一次请求立即生效，无需重启。见 [`credentials.zh.md:5-21`](<.mut/read-img-gui-research/tagged-docs/docs__subsystems__credentials.zh.md#L5-L21>)、[`dsh-credentials/README.zh.md:46-61`](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-credentials/README.zh.md#L46-L61>)。

**[文档]** 本地 provider 默认写入 `$DSH_HOME/.credentials.yaml`；优先级为存储文件 → 启动环境 → 项目 `.env` → home `.env`。`set` 写非空值，空值用 `unset`；`describe` 只返回 `configured/source?/writable`。见 [`dsh-credentials-local/README.zh.md:51-80`](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-credentials-local/README.zh.md#L51-L80>)。

**[文档] Windows / 同 UID 边界：** 本地凭据文件不能对 agent 隔离，因为工具进程与用户是同一个 OS 身份；Windows 上不伪造 POSIX mode 检查。见 [`dsh-credentials-local/README.zh.md:113-121`](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-credentials-local/README.zh.md#L113-L121>)。

### 4.3 Client 与 Host 的正确调用面

| 一侧 | API | 用法 |
|---|---|---|
| Browser Client | `ctx.remote.credentials.describe([ref])` | 返回 `RemoteResult<Record<string, CredentialInfo>>`，按 ref 取值；检查 `response.ok`，读取 `configured/source/writable`，不读取值 |
| Browser Client | `ctx.remote.credentials.set(ref, value)` | 只写；检查 `response.ok`；成功后清空输入并 `describe` 回读 |
| Browser Client | `ctx.remote.credentials.unset(ref)` | 删除存储值；环境后备可能重新生效，因此需重新 `describe` |
| Host | `credentialRef(name)` + `ctx.credentials.resolve(ref)` | read-img 每次视觉调用解析当前值；不得把值缓存进 normalized config |
| Host | `ctx.credentials.describe/set/unset` | Host 迁移动作、状态确认、清理 |

证据：[`credentials.zh.md:229-260`](<.mut/read-img-gui-research/tagged-docs/docs__subsystems__credentials.zh.md#L229-L260>)、[`api-settings-controller/README.zh.md:24-30`](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-api-settings-controller/README.zh.md#L24-L30>)、[`typert.remote-client.d.ts:12-33`](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-api-settings-controller/lib/typert.remote-client.d.ts#L12-L33>)。官方 Client 实例可查 [`ui-settings-web-search/lib/client.js:542-562`](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-client-ui-settings-web-search/lib/client.js#L542-L562>)、[`ui-settings-web-search/lib/client.js:643-649`](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-client-ui-settings-web-search/lib/client.js#L643-L649>)。

**[实现]** read-img 当前只把 `config.apiKey` 放进 Bearer，没有任何 `ctx.credentials` 调用。见 [`lib/vision.js:90-98`](<dsh-plugins/dsh-read-img/lib/vision.js#L90-L98>)。因此新增 `apiKeyEnv` 字段而不改 Host 消费逻辑不会生效。

**[文档 + 实现] 同版官方 web-search provider 是可仿照的现成范式：** `apiKeyEnv` 声明为 `z.string().role("credential-ref").default(...).volatile()`，`maxTokens` 使用 `step(1).min(1)`，每次搜索捕获即时 Config 并解析凭据。见 [`dsh-web-search-deepseek/lib/index.js:277-284`](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-web-search-deepseek/lib/index.js#L277-L284>)、[`dsh-web-search-deepseek/lib/index.js:303-317`](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-web-search-deepseek/lib/index.js#L303-L317>)、[`dsh-web-search-deepseek/README.zh.md:46-56`](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-web-search-deepseek/README.zh.md#L46-L56>)。该官方 provider 规定非空字面 `apiKey` 优先于 `apiKeyEnv`；read-img 的优先级是产品语义，本报告推荐迁移期 `apiKeyEnv` 优先且缺失时明确失败，不悄悄回退旧密钥。

## 5. 保存后的生效链与重启结论

### 5.1 Settings / ConfigEditor 保存链

**[推断，高置信度，逐段有文档/实现证据]**

`form.mutate(ops, revision)` → `ctx.remote.settings.mutate` → Settings 检查 namespace、volatile 路径、完整 Config 与 revision → ConfigEditor 读取最新 patch、校验候选、检查更高层覆盖 → 原子替换当前 profile patch 文件 → app-boot `reconcileProfilePatches()` → Loader 对 volatile-only 就地提交，对普通字段 remount → `settings/document-updated` / `app-boot/config-reload` → 浏览器共享镜像刷新。

关键证据：

- Client 写入队列与 revision：[`ui-settings/lib/client.js:1165-1181`](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-client-ui-settings/lib/client.js#L1165-L1181>)。
- Settings 在 ConfigEditor 回调内检查 revision、拒绝非 volatile 路径并保留普通字段：[`dsh-settings/lib/index.js:501-536`](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-settings/lib/index.js#L501-L536>)。
- ConfigEditor 与 profile 文件锁、HMR `runExclusive`、预先重放外部变更、schema 校验、原子写入、失败恢复：[`dsh-config-editor/lib/index.js:69-134`](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-config-editor/lib/index.js#L69-L134>)。
- 更高层 home/CLI 覆盖会被拒绝：[`dsh-config-editor/lib/index.js:116-122`](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-config-editor/lib/index.js#L116-L122>)。
- app-boot 成功重载在生命周期与诊断检查后发事件；仅 volatile 变化由 Loader 提交：[`dsh-app-boot/README.zh.md:93-96`](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-app-boot/README.zh.md#L93-L96>)。
- Loader volatile-only 与普通 remount 的分界：[`cordis-plugin-loader/README.md:61-67`](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/cordis-plugin-loader/README.md#L61-L67>)。

### 5.2 read-img 当前是否需要重启

**[实现 + 推断] 不需要 Host 进程重启。** 当前四个目标字段都是普通字段，保存后 Loader remount `read-img` entry：旧 effect/工具注册释放，`apply()` 重新 `normalizeConfig()`，`registerReadImg()` 新建 LRU。下一次调用使用新 endpoint/model/token/key，旧答案缓存自然消失。见 [`lib/index.js:164-220`](<dsh-plugins/dsh-read-img/lib/index.js#L164-L220>)。

**[推断]** 改造为 volatile 后，保存不再 remount；业务代码必须在每次操作开始读取 `.get()`，并显式清答案缓存。正在执行的请求继续使用其开始时捕获的快照，新配置从下一次操作生效。

### 5.3 纠正旧笔记中的“必须重启”

**[文档]** rc.1 HMR 明确说：Plugin Manager 或 profile 重新组合会替换 profile 目录下已加载文件的变化，**包括 `node_modules` 中的已安装包**，下一次此类重新组合无需重启。见 [`dsh-hmr/README.zh.md:47-49`](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-hmr/README.zh.md#L47-L49>)。Plugin Manager 也明确“有 HMR 时，重新组合替换已加载文件发生变化的运行中插件”，见 [`dsh-plugin-manager/README.zh.md:124-126`](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-plugin-manager/README.zh.md#L124-L126>)。

因此 read-img 自带 [`README.md:140`](<dsh-plugins/dsh-read-img/README.md#L140>)/[`HANDOFF.md:24-27`](<dsh-plugins/dsh-read-img/HANDOFF.md#L24-L27>) 的“替换已安装包 Host JS 必须重启”不能当作 rc.1 通用规则。需要重启或等待的例外包括：无 HMR、`package-moved`、Host/框架依赖图变化、worker/TSX 缓存边界、Plugin Manager 外部 relink、仅改 manifest 而 entry 未重启等。见 [`dsh-hmr/README.zh.md:104-123`](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-hmr/README.zh.md#L104-L123>)、[`dsh-client-modules/README.zh.md:143-150`](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-client-modules/README.zh.md#L143-L150>)。

**[文档]** 浏览器已有 client bundle 的成功重建通常无需页面刷新；被重载插件状态重置，会话/工作区/连接保留。见 [`dsh-client-hmr/README.zh.md:28-48`](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-client-hmr/README.zh.md#L28-L48>)。Host release 不一致或替换 bootstrap/静态平台模块时才需要刷新，见 [`dsh-client-modules/README.zh.md:49-52`](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-client-modules/README.zh.md#L49-L52>)、[`dsh-client-modules/README.zh.md:147`](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-client-modules/README.zh.md#L147>)。本轮未操作浏览器，以上是文档判定而非 GUI 实测。

## 6. 最小可行架构

### 6.1 方案比较

| 方案 | 现有 settings 是否足够 | Host 改动 | 安全/维护结论 |
|---|---|---|---|
| 不改源码，只做纯 client 卡 | **不足**。当前没有 volatile namespace，client 也拿不到普通 Config | 无 | 不可行；最多打开原生配置文件 |
| 四个字段全部 volatile，`apiKey` 继续 `.role('secret')` | 传输层足够 | 需要 volatile 化、`.get()`、缓存失效 | 实现较小，但密钥仍明文在 profile；不满足凭据迁移目标，不推荐 |
| `baseURL/model/maxTokens/apiKeyEnv` volatile，Host 每次解析凭据 | **足够**，无需新通用设置后端 | 需要 schema/消费/缓存/package client 导出改动 | **推荐** |
| 增加独立 Host 设置服务/API | 没必要 | 重复实现 settings/config-editor | 不推荐，除非有额外业务动作 |
| 增加 Host 迁移动作 | 不是常规保存所需 | 仅迁移期需要 | 无重新输入迁移所必需 |

### 6.2 推荐组成

1. **Host 契约**：仅把本次需要热编辑的字段声明为 volatile；`apiKeyEnv` 同时标记 `role("credential-ref")`，`maxTokens` 使用正整数约束。`enabled`、工具注册、`timeoutMs` 等影响注册生命周期的字段保持普通，避免“同实例但工具定义不更新”的不一致。
2. **Host 消费**：每次 `read_img` 操作捕获 `baseURL/model/maxTokens/apiKeyEnv` 的当前快照；若 `apiKeyEnv` 非空，`credentialRef()` 后 `ctx.credentials.resolve()`，只把解析值用于本次 Authorization 头，不写回 config、不缓存跨操作、不日志。
3. **兼容期**：同时接受旧 `apiKey` 与新 `apiKeyEnv`；`apiKeyEnv` 非空时优先，解析失败明确报缺少凭据，不悄悄回退旧密钥。迁移完成后删除旧字段。
4. **浏览器半侧**：在现有 `dsh-read-img` 包增加 `dsh.client`、`./client`、lazy-CJS 构建与发布文件；注入 settings 底座；`whileServed(['read-img'])` 期间注册 `plugins.row.config`，key `dsh-read-img#read-img`。
5. **表单**：使用 Plugins 页 owner 提供的 `form.state/form.mutate`，或等价的 `ctx.configForms.get('read-img')` 共享控制器；保存携带编辑前 revision。Host 声明 `settings.configure({ auto: false })`。
6. **凭据 UI**：走 `ctx.remote.credentials`，不复用 settings secret sidecar 作为配置状态。
7. **缓存**：Host 维护 nonsecret generation；`loader/volatile-update` 与当前引用的 `credentials/reference-updated` 清空 LRU 并推进 generation。每次读取捕获 generation，只有在途响应返回时 generation 未变才写入缓存，避免旧配置/旧密钥响应重新污染缓存。若不监听凭据事件，至少把 `baseURL/model/maxTokens/apiKeyEnv/prompt/thinking` 组成非秘密配置代际加入 cache key；密钥值本身永不进入 key。
8. **无需新增服务**：settings、config-editor、api-settings-controller、credentials-local 已覆盖常规读写。唯一额外 Host 动作是旧密钥迁移。

### 6.3 构建与部署注意

**[文档]** 仓库外的 client bundle 构建预设没有随包发布，第三方需要复刻 lazy-CJS 输出；这不是“加一个 Vue/React 文件”即可。见 [`adding-a-settings-card.zh.md:58-60`](<.mut/read-img-gui-research/tagged-docs/docs__cookbook__adding-a-settings-card.zh.md#L58-L60>)。

**[未决]** 本轮不写实现，因此未验证 read-img 新 client 的确切 external/inject 清单、UI 组件库版本、构建产物与当前 Web shell 的兼容性；实现时须以 rc.1 的 client module shared table 和 package contract 验收。

## 7. 推荐 UI 字段与限制

| 字段 | UI 形态 | Client 校验 | Host / 端点校验 |
|---|---|---|---|
| Base URL | 必填文本；说明“插件会追加 `/chat/completions`” | trim；可解析的 `http:` 或 `https:` URL；拒绝 userinfo、query、hash；可接受内网 HTTP 但提示明文传输风险；建议长度上限 2048 | schema/`.check()` 同样校验；实际可达性由端点请求决定 |
| Model | 自由文本，**不接 DSH provider 目录** | trim 后非空；建议 1–256 字符；拒绝控制字符；允许 `/` 等网关 id 字符 | Host 校验非空；模型是否存在由端点返回 |
| Max output tokens | 数字输入 | 正整数安全整数；默认值沿用插件；不按 DSH provider catalog 推断上限 | schema `min(1).step(1)` 或 `.check()`；真实上限由端点决定 |
| API Key | 只写 password 输入；初始为空；`autocomplete="new-password"`；可选眼睛按钮；留空表示保留已存凭据 | 去首尾空白后非空；只允许 `0x21–0x7E` 可打印 ASCII（与 Bearer header 一致）；拒绝空白/换行；建议上限 8192；保存后清空 | `credentials.set` 拒绝空值；Host 解析到非空值后才加 Authorization |
| Credential reference | 高级设置或状态帮助中显示；基本 UI 仍只显示“API 密钥” | `^[A-Za-z_][A-Za-z0-9_]*$`；修改引用时先 `describe` 新引用，不自动搬运旧值 | Host `credentialRef()` 校验；引用在 `$DSH_HOME` 范围内共享 |
| 保存 / 取消 / 恢复默认 | 显式保存；离开丢草稿；按字段 unset 回继承 | `writable=false` 或 namespace unavailable 时禁用；保存中防重复提交 | revision 冲突拒绝；更高层覆盖拒绝 |

API Key 输入与只读回显的安全模式可直接沿用官方 Models 页，但不把 read-img 放进 Models/provider 目录：输入初始为空、已存凭据从不读入、`credentials.set` 只写、`describe` 只看状态；见 [`ui-settings-models/README.zh.md:42-52`](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-client-ui-settings-models/README.zh.md#L42-L52>)。可打印 ASCII 与并发处理见 [`ui-settings-models/README.zh.md:90-98`](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-client-ui-settings-models/README.zh.md#L90-L98>)。

**[推断]** 不建议 MVP 增加“测试连接”按钮：它需要新的 Host 网络动作、密钥生命周期与错误脱敏设计，且不是保存配置的必要条件。若以后增加，也必须走 Host，不能把密钥暴露给任意浏览器端点。

## 8. 迁移、回滚与并发

### 8.1 从字面量 `apiKey` 平滑迁到 `apiKeyEnv`

**[推断] 推荐显式 Host 迁移动作，顺序如下：**

1. 先发布向后兼容版本：同时识别旧 `apiKey` 与新 `apiKeyEnv`；此时不改线上配置，read-img 仍按旧密钥工作。
2. 用户选择凭据引用名并点击“迁移”。引用名建议采用 read-img 命名空间，避免与其他插件冲突；具体名字需用户确认。候选：`READ_IMG_API_KEY`、`DSH_READ_IMG_API_KEY`、`VISION_API_KEY`。
3. Host 先 `describe(ref)`。若已 configured，默认拒绝覆盖，要求用户选新引用或明确确认覆盖。
4. Host 迁移动作先读取当前条目 raw config 中的旧 `apiKey`，调用 `credentials.set(ref, value)`；随后调用 `configEditor.edit()`，在其写锁/HMR 边界内重新确认旧值未被并发修改，再切换配置。绝不把值返回 Client 或写日志。
5. `describe(ref)` 确认 `configured=true` 且 `writable=true`，再通过 ConfigEditor 把 profile 配置改为 `apiKeyEnv: ref` 并删除 `apiKey`。
6. 确认新配置已应用、下一次调用使用新引用；Client 只接收迁移成功/失败状态与脱敏凭据信息。
7. 清理迁移前受保护备份需按用户的数据保留策略执行，不自动删除。

**为什么 Host 动作不可省：** 普通 `apiKey` 不在 settings 响应中；secret sidecar 也不回传值；Client 没有合法的旧值读取路径。只让用户重新粘贴密钥当然也能迁，但那不属于“无重新输入平滑迁移”。

**部分失败处理：**

- `credentials.set` 失败：不改 profile，旧配置继续工作。
- `set` 成功、ConfigEditor 失败：旧 `apiKey` 仍在，插件继续工作；报告“凭据已写、配置未切换”，允许幂等重试。不要自动 `unset`，以免删掉用户原本已有的同名凭据。
- 配置切换成功但响应丢失：重读 profile 的 `apiKeyEnv` 与 `describe(ref)`，已迁移则按成功收敛。
- 两个文件没有跨服务原子事务；必须按 saga 设计，不能宣称“一键原子迁移”。

### 8.2 回滚

**[推断]** 回滚必须把**插件包与 profile 配置作为一组**处理。旧版 0.1.6 只认识 `apiKey`；只回滚包、保留 `apiKeyEnv` 会导致无密钥。保留迁移前的受保护 profile 备份，回滚时同时恢复旧包与旧配置；credentials 文件中的新引用可以保留，避免破坏其他共享者。任何实际回滚都需要用户明确授权。

### 8.3 并发

- **settings**：始终携带编辑前 revision。冲突 (`settings/conflict`) 时保留草稿、刷新 Host 值，让用户重新确认；不自动覆盖、不盲目重试。
- **credentials**：同一引用的并发 `set` 是后写胜出，没有 revision 栅栏。见 [`dsh-credentials-local/README.zh.md:191-200`](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-credentials-local/README.zh.md#L191-L200>)。UI 保存中禁用重复提交，覆盖前显示 configured/writable；多标签页仍需接受最后写入者胜出。
- **ConfigEditor**：会先吸收外部 patch 变化、锁 profile manifest、拒绝更高层覆盖；见 [`dsh-config-editor/lib/index.js:69-134`](<D:/Program/nvm/v24.18.1/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-config-editor/lib/index.js#L69-L134>)。
- **迁移**：Host 动作必须幂等；以当前 raw config 是否仍含旧 `apiKey`、目标 ref 是否已 configured 作为恢复判据，不靠 Client 缓存。

## 9. 未决项与本轮验证边界

1. **[未决]** 未读取线上 profile，未验证 home/CLI 是否覆盖 `read-img`；若存在更高层覆盖，GUI 写入会被 ConfigEditor 拒绝。
2. **[未决]** 未安装/启动服务、未操作浏览器、未运行 read-img live 测试；因此没有 GUI 视觉、Client HMR、真实视觉端点或 Windows 凭据文件 ACL 的实测结论。
3. **[未决]** 官方文档没有 settings + credentials 的跨服务原子事务保证；迁移部分失败必须由实现处理。
4. **[未决]** rc.1 没有开箱即用的自动 schema GUI；`autoGenerate` 不能被当作已交付能力。
5. **[未决]** endpoint 的真实 model/token 限制、HTTP 可达性不由配置校验保证。
6. **[未决]** 第三方 client bundle 的确切构建参数与当前 shell 的兼容性需实现阶段验证；官方构建预设未随包发布。
7. **[未决]** 本轮确认的是工作区源码 0.1.6；未读取运行副本，插件 [`README.md:183-186`](<dsh-plugins/dsh-read-img/README.md#L183-L186>)/[`HANDOFF.md:21-27`](<dsh-plugins/dsh-read-img/HANDOFF.md#L21-L27>) 对已安装版本的快照互相矛盾，因此不据此断言当前 Host 实际加载 0.1.5 还是 0.1.6。

本轮实际执行的只读核验：`dsh --version` → `0.2.2-rc.1`；读取同 tag 官方文档与安装包 README/实现；下载资料仅写入 `.mut/read-img-gui-research/`。未修改插件源码、未修改线上配置、未安装依赖、未启动服务、未操作浏览器。
