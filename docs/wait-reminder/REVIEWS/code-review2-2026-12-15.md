# dsh-subagent-wait-reminder 0.2.8 第二轮独立代码评审

评审对象：已冻结的 0.2.8 实现（lib/index.js、lib/client.js、test/reminder.test.mjs、test/client.test.mjs、package.json）。
评审方式：只读走读被审文件 + 到宿主源码消费端逐项核对声称的宿主行为 + 运行约束标准三的测试命令。未读任何既有评审文件，未改动任何被审文件。
评审日期：2026-12-15。

## 1. Verdict

**通过。** 这版已装代码可以保留。两个提醒开关已满足原始需求：默认 poll 关、wait 开；未保存时代码默认值生效；保存后无需重载、下一条提醒判定即按新值执行；分类、去重、文案、`interrupt_agent` 注册与分发不注入的既有行为未见回退。仅 1 条 LOW 级非阻塞观察（见 §3 D-1），不影响保留。

## 2. 逐条核查

审前 SHA256 核对（与冻结值逐一相等，5/5）：

| 文件 | 实测 SHA256 | 结果 |
| --- | --- | --- |
| lib/index.js | DBDFFC15D4F9BB20ADF018949D22CF6E4633C14D8A0826FEFAA919CE6E8D0ED7 | 一致 |
| lib/client.js | 1197C082861DEFA3506A840DD21DE25A53A74C85BD7B9F595DA5F28FEEC60706 | 一致 |
| test/reminder.test.mjs | 701B880C5D3A016581F3D59D7320C1BA64B96A8056D1E19B9D2E32A32E7AB25A | 一致 |
| test/client.test.mjs | 646837F91BED155D8D1430729CCD85D1D1AAF0239A518C5540D6DBDCCCAAAEE6 | 一致 |
| package.json | FB6B0CB1487034039FE83B2A541F1672800A2E875D2EE8D2F9FCB417E084F635 | 一致 |

### 2.1 默认行为 → CONFIRMED

- 位置：`lib/index.js:132`（SWITCHES）、`:135-138`（Config）。
- 证据：`SWITCHES = { poll: false, wait: true }` 冻结；`Config.remindOnPoll = z.boolean().default(SWITCHES.poll).volatile()`、`remindOnWait` 同理取 `SWITCHES.wait`，默认值单一来源、无第二份手写值。
- 宿主侧：schemastery `Schema.resolve` 对 volatile 字段先解析内层（缺失时落 `meta.default`）再 `createVolatile` 包装（宿主 `schemastery/lib/index.mjs:265-276`，缺失落默认在 `:279-288`），故未保存时 `get()` 即出厂布尔值。
- 测试静态证据：`test/reminder.test.mjs:632-638`「shipped switches」断言无第二参数时 poll 静默、wait 注入。

### 2.2 保存后现读生效 → CONFIRMED

- 位置：`lib/index.js:366`（每次被看调用现读 `readSwitches(config)[action]`）、`:148-151`（`readVolatileBoolean` 调 `.get()`）、`lib/client.js:112-128`（`save()` → `form.mutate(ops, revision)`）、`:76-85`（只发已变更布尔的 `set` op）。
- 宿主消费链逐环核对：
  1. 保存写路径：client `mutate` → 设置服务 `mutate`（宿主 `dsh-settings/src/index.ts:368-376`）→ `write()` 先验 volatile 路径（`:386-390`）→ `configEditor.edit` 把新 config 持久化进 profile 的 patch 文档（宿主 `dsh-config-editor/src/index.ts:100-127`），并在写入前 `resolveConfig` 校验（`:103`）。
  2. 活更新：Loader 判 volatile-only 变更（宿主 `cordis-plugin-loader/src/config/entry.ts:148-154`；`equalExceptVolatile` 对 schema 声明的 volatile 固定路径视作相等，`src/config/diff.ts:18,43-44`）→ `_commitVolatile` 对同一引用原地 `updateVolatile`（`entry.ts:184-188`；`cosmokit/src/volatile.ts:84-86` 只改内部 current）。
  3. 插件侧闭包持有的是同一 resolved config 对象：Cordis 在 fiber 执行时以 `resolveConfig` 结果调用 `apply(ctx, config)`（宿主 `cordis/src/fiber.ts:254-266`），且插件不缓存布尔值、每次判定重读 `.get()`，故保存后下一条提醒判定即新值，无需重载或重挂插件。
- 测试静态证据：`test/reminder.test.mjs:642-668` 同一挂载实例上翻转 fake volatile 的 `get()` 返回值、不断言重挂，poll/wait 判定随之翻转。
- 边界声明：真实 GUI 点击保存的端到端实测不在本次只读评审范围内（见 §4）；上列每一环均已在消费端源码核对，无缺环。

### 2.3 未保存回落 → CONFIRMED

- 位置：`lib/index.js:148-151`（解析为 undefined 时按字段出厂值）、`:160-172`（per-field 回落，poll 缺省 false、wait 缺省 true）、`lib/client.js:51-54`（`effectiveOf` undefined → DEFAULTS）。
- 宿主侧：无保存值时 schemastery 以 schema default 建 volatile 引用（同 2.1）；设置服务 describe 的表单值来自 `projectForm(form, plainConfig(effectiveConfig))`（宿主 `dsh-settings/src/index.ts:319`），`plainConfig` 对 volatile 调 `.get()` 展开（`src/schema.ts:10-11`），故页面读到的也是出厂值，草稿与实际运行一致。
- 测试静态证据：`test/reminder.test.mjs:623-630`（缺 key 取出厂值）、`:670-677`（`remindOnPoll` 缺失时 poll 取 false 且 plain 布尔可用）。

### 2.4 既有行为无回退 → CONFIRMED

- 分类：`lib/index.js:186-189` 只看 `list_agents`/`wait_agent` 工具名；`:262-267` 失败（isError）不提醒；分发工具 `subagent`/`subagent_fork` 不在任何集合内，文本兜底不存在。测试静态证据：`test/reminder.test.mjs:306-320`（分发不注入）、`:322-336`（失败跳过）。
- 去重：`lib/index.js:358-391` per-agent WeakMap 闩 + `agent/pre-step` 清闩 + 10 分钟 TTL 兜底，poll/wait 分闩（`:378-380` 按 action 存时间戳）；开关关闭时 `:366` 在落闩前返回，关掉的调用不占用闩、之后同一步打开仍可提醒。测试静态证据：`:383-468`（跨步重臂、per-agent、分 action）、`:517-529`（block 决策不耗闩）、`:568-585`（TTL 兜底）。
- 文案与消息形状：`lib/index.js:213-223` 两条提醒原文一字未动（poll 含 `interrupt_agent` 指引）；`:235-250` 冻结消息 `role:'user'`、`source.form='notice'`、`kind='subagent-wait-reminder'`。测试静态证据：`:247-271`（标记词、长度上限 120、无硬词）、`:472-489`（形状与唯一 id）。
- `interrupt_agent` 注册与分发：注册先于监听器挂载（`lib/index.js:338` 在 `:361/:388` 之前），注册失败整插件抛出、不留半挂监听器；工具体 `:306-317` 经 `resolveName` + ancestor 授权 + 中止复检分发。`inject`（`:180`）仍为 `['tools','subagents']`，`name`（`:113`）未变——挂载点与 Loader 行地址不变。测试静态证据：`test/interrupt.test.mjs:97-155`（注入声明、形状同构、失败不留监听器）。
- 瀑布完整性：每条路径恰好一次 `next()`、无关工具与 block 决策原样返回（`lib/index.js:362-369`），开关判定在 `await next()` 之后且只决定是否注入、不改动下游决策对象。测试静态证据：`test/reminder.test.mjs:288-302`（恰一次 next）、`:374-379`、`:531-536`（同一引用返回）。

### 2.5 client 装配 → CONFIRMED

- 位置：`lib/client.js:22-24`（bundle id 与包名同名）、`:36`（slot `plugins.row.config`）、`:39`（KEY `<包名>#<行 id>`）、`:227`（inject `slots`+`locale`）、`:230-237`（`locale.register` + `slots.inject` → `slots.register({name,key,locale}, ConfigPage)`）、`:193-224`（中英双语字典，键集对齐）。
- 宿主侧：`plugins.row.config` 为 keyed slot、键格式 `<package name>#<row id>`（宿主 `dsh-client-ui-plugin-manager/src/client/slot-contract.ts:160-167`）；行详情页以此键渲染并传入 `form`（`PluginManagerPage.tsx:688,711`），form 按行 id 取设置命名空间（`:1565-1568,1801`）；官方 README 的组合包示例正是 `slots.inject('plugins.row.config', () => slots.register({name, key, locale}, ({t, view}) => …))` 形态（该包 `README.md:91-97`），且子 slot 同生、注册方 inject 等待其出现（同文件 `:151`）。locale 注册接受 `{zh,en}` 字典对（宿主 `dsh-client-locale/src/client/index.ts:403-404`）。
- 键一致性：KEY 的行 id `subagent-wait-reminder` 与 `cordis.patch.yml:12` 的行 id、`package.json:2` 的包名三者对齐；`cordis.patch.yml:7-10,11-13` 只描述行且不写 `config`（保存时由宿主写入 profile patch，不回写 bundle patch）。
- revision/草稿时序：宿主 loading 快照 revision 为 undefined、ready 后才赋宿主 revision（宿主 `dsh-client-ui-settings/src/client/config-form.ts:76-83,195-203`），故以 revision 为键的重播种（`lib/client.js:107-110`）在初次加载完成时必触发、不会拿着出厂草稿覆盖已保存值；`mutate` 的布尔返回与抛错双通道均有提示处理（`:120-127`）。
- 测试静态证据：`test/client.test.mjs:70-108`（bundle id、仅 slot/locale 两个 inject、槽已贡献、键与 patch 行对齐、中英键齐）。

### 2.6 包结构 → CONFIRMED

- 位置：`package.json:3` 版本 0.2.8、`:7-13` main/exports（`.`、`./client`、`./cordis.patch.yml`、`./package.json` 均指向现存文件）、`:14-16` engines `dsh >=0.2.2-rc.5`、`:20-31` dsh-tools/schemastery 均为可选 peer、`:32-40` dsh 清单 `bundle.patch=./cordis.patch.yml` 与 `client.platform=web`、`:45-50` files 含 lib 两文件、patch、README。
- 宿主供给面：`lib/index.js:109-110` 从宿主取 `dsh-tools` 与 `schemastery`，与已装同类插件（`dsh-plugins/dsh-read-img/lib/index.js:17` 同样 import `@deepseek-ai/schemastery`）同构；测试侧别名只在 `test/host-packages.mjs`（不随包发布，见 `package.json:45-50`）。
- 发布包清单：`dist/dsh-subagent-wait-reminder-0.2.8.tgz` 存在，`tar -tzf` 列出恰 5 项（lib 两文件、package.json、README、cordis.patch.yml），与 `files` 字段一致（仅核对清单，未解包比对内容，见 §4）。

## 3. 缺陷发现

仅 1 条 LOW 级非阻塞观察，无 CRITICAL/HIGH/MEDIUM。

### D-1（LOW，非阻塞）：client 默认值与服务端 SWITCHES 重复定义、无相等性钉子

- 文件:行号：`lib/client.js:48`（`DEFAULTS = { remindOnPoll: false, remindOnWait: true }`）对 `lib/index.js:132`（`SWITCHES`）。
- 证据：两处当前值相等（已读核对），但冻结测试中没有任何用例断言两份定义相等——`test/client.test.mjs` 只测装配与 locale 键，`test/reminder.test.mjs:632-638` 只测服务端出厂行为。将来若只改 SWITCHES 而漏改 client，页面在「表单值缺字段」路径（`effectiveOf` 的 undefined 分支）会显示错误草稿，且保存比较基线随之偏移。
- 影响：当前版本无实际影响——describe 投影的是已解析的出厂值（见 §2.3），`DEFAULTS` 仅在字段缺失时兜底，两份值现状一致。
- 必需修改：无（不阻塞本版保留）。建议（下次改版顺手）：在 client 测试加一条断言钉住 `DEFAULTS` 与 `lib/index.js` 的 SWITCHES 相等，或删去重复定义、完全依赖 describe 投影值。

## 4. Scope & evidence

- 范围内已读：`lib/index.js`（392 行全）、`lib/client.js`（243 行全）、`package.json`、`cordis.patch.yml`、`test/reminder.test.mjs`（677 行全）、`test/client.test.mjs`（108 行全）、`test/interrupt.test.mjs`（静态核对回归面）、`test/host-packages.mjs`（测试接缝）。未读包内任何既有评审/交接文档；`dist/*.tgz` 仅以 `tar -tzf` 列清单、未解包。
- 宿主消费端已核（宿主根 `D:\Program\nvm\v24.18.1\node_modules\@deepseek-ai\dsh\node_modules\@deepseek-ai\`）：schemastery 的 `volatile()`/默认包装/property 兜底；cosmokit 的 `createVolatile`/`updateVolatile`；cordis fiber 的 resolved config 传递；Loader 的 volatile-only 判定与原地提交、`equalExceptVolatile`；dsh-settings 的 `volatileForm`/`projectForm`/`isVolatilePath`/describe/mutate/write；dsh-config-editor 的持久化 `edit`；插件管理页的 slot 契约、行键、formFor 与官方注册示例；设置镜像 `ConfigFormController` 的 loading/ready/revision 时序；locale `register` 签名；宿主内同类声明 precedent（`z.boolean().default(...).volatile()` 五处 + `config.enabled.get()` 活读一处）。
- 测试执行（佐证，非结论唯一依据）：工作目录 `dsh-plugins\dsh-subagent-wait-reminder`，命令 `node --test --test-isolation=none test/reminder.test.mjs test/interrupt.test.mjs test/client.test.mjs`，退出码 0，54 pass / 0 fail（未遇沙箱 EPERM）。静态结论均建立在上述代码走读之上，测试结果仅作交叉印证。
- 未验证项：真实 GUI 中点击保存后的端到端行为（只读评审约束下未执行，链路已逐环静态闭合）；发布包内文件内容与冻结文件的字节一致性（仅核对了清单）；bundle 行之外的 profile 覆盖层（home patch / 命令行 overlay 拒绝写入）属宿主语义、非本插件引入。
- 结论重申：**通过——可以保留这版已装代码**；唯一记录为 D-1（LOW，非阻塞，建议下次改版处理）。本评审只写了本文件一个文件，未改动被审代码。
