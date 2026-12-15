# 独立代码评审：dsh-subagent-wait-reminder 0.2.8（两提醒开关页面可配置）

评审日期：2026-12-15
评审对象：冻结版本（六文件 SHA256 已与冻结清单逐一核对，全部一致，见第 4 节）
评审范围：只读被审文件；本文件为唯一写入。下文行号均为冻结文件行号，宿主文件为安装目录当前版本源码。

## 1. Verdict

**通过（PASS）。可以打包安装。**

冻结实现正确、安全地满足需求「poll/wait 两开关做成插件页开关，保存后生效，出厂默认不变」，且关键宿主行为（volatile 字段投影、settings 写路径、保存后不经重新激活而更新运行引用、slots/locale 注入、schemastery `boolean().volatile()` 支持）均已在宿主消费端逐项核对属实。无阻塞、无 major、无 minor 缺陷（详见第 3 节）。

## 2. 逐条符合性

### 2.1 默认行为不变（poll 关 / wait 开）→ CONFIRMED

- 位置：`lib/index.js:132` `SWITCHES = Object.freeze({ poll: false, wait: true })`；`lib/index.js:135-138` `Config` 两字段 `z.boolean().default(SWITCHES.poll/wait).volatile()`，即出厂默认仍由同一常量单点定义，schema default 与常量同源（`remindOnPoll` 默认 false、`remindOnWait` 默认 true）。
- 未保存时（patch 无 `config`，`cordis.patch.yml:11-13`），解析路径：schemastery `Schema.resolve` 对 volatile 字段先以 schema default 解析再包装为引用（宿主 `schemastery/src/index.ts:521-530`、`533-543`），故运行引用 `.get()` 即出厂值；插件侧 `readVolatileBoolean`（`lib/index.js:148-151`）对 `undefined` 再回落 `SWITCHES`，双保险一致。
- 无二参调用 `apply(ctx)` 走 `readSwitches(undefined)` → `{...SWITCHES}`（`lib/index.js:160-161`）。
- 测试证据：`test/reminder.test.mjs:632-638`「shipped switches」断言无二参时 poll 不注入、wait 注入（实跑通过，见第 4 节）。

### 2.2 页面保存后现读生效（不缓存激活值）→ CONFIRMED

- 插件侧：每次被监视调用在 `next()` 之后以 `readSwitches(config)[action]` 现读（`lib/index.js:361-366`），`config` 正是 cordis 解析后的 Config 对象（volatile 字段为引用），`readVolatileBoolean` 每次调用 `.get()`（`lib/index.js:149`）。`apply` 不把开关快照存入任何变量（`lib/index.js:335` 全文仅闭包引用 `config`）。
- 宿主侧（消费端核对）：保存写入 profile 的 patch config 后，`cordis-plugin-loader` 判定纯 volatile 变更（`lib/index.js:513-515` `volatileOnly`/`equalExceptVolatile`），经 `_commitVolatile()`（`lib/index.js:526-557`）把新解析候选值以 `updateVolatile(ref, source)`（cosmokit `src/volatile.ts:84-86`）写回运行 fiber 的同一批引用，并 emit `loader/volatile-update`，不重新 `apply`、不重启该行。插件的 `.get()` 因此下一次判定即读到新值——与页面文案「保存后下一次提醒判定生效」（`lib/client.js:201`）一致。
- 写路径核对：页面 `form.mutate(ops, revision)`（`lib/client.js:121`）→ 客户端 `config-form.ts:129-148` 以期望 revision 调宿主 settings；宿主 `dsh-settings/src/index.ts:368-376` `mutate` 支持 `set` 路径 op，`378-390` 写前校验 `volatileForm` 存在且每条路径 `isVolatilePath`，非 volatile 路径抛错拒绝；`schema.ts:74-79` 路径在 volatile 节点之下即放行。本插件两字段本身即 volatile，`path: ['remindOnPoll'|'remindOnWait']` 合法。
- 测试证据：`test/reminder.test.mjs:642-668` 以可变 `.get()` 引用模拟保存翻转，断言同一已挂载实例翻转后判定随之翻转（实跑通过）。

### 2.3 未保存字段回落出厂值 → CONFIRMED

- 宿主投影只含已保存/有效值：`dsh-settings` `describe`以 `projectForm(form, plainConfig(entry.fiber.effectiveConfig))` 生成表单值（`src/index.ts:319`）；`projectForm`（`src/schema.ts:59-67`）跳过 `undefined` 字段，只投影 schema 声明字段。故只保存过一个开关时，另一字段不在下发 `form.state.value` 中。
- 客户端回落：`effectiveOf`（`lib/client.js:51-54`）对 `undefined` 取 `DEFAULTS`（`lib/client.js:48`，与 `SWITCHES` 一致：poll false / wait true）；草稿初值与编辑 diff 均经此函数（`lib/client.js:62-85`），未动字段不产生 op，已保存字段也不被另一字段的保存覆盖。保存只发变化项的 `set` op（`lib/client.js:76-85`），从不 `replace`，未知/未存字段在宿主侧由 `mergeLayers` 保留合并（`dsh-settings/src/index.ts:397-421`，`strip` 只剥 volatile 路径再与新值合并，原 raw 其余键保留）。
- 服务端回落：运行引用缺省即 schema default（2.1），`readVolatileBoolean` 对 `undefined` 再回落。测试证据：`test/reminder.test.mjs:670-677`（`remindOnWait:false` 单字段时 poll 回落出厂关）；`test/reminder.test.mjs:623-630`（纯 switches 缺 key 回落）。

### 2.4 测试接缝兼容（apply 无二参 / 纯 switches 对象）→ CONFIRMED

- `readSwitches`（`lib/index.js:160-172`）三态分流：`null`/非对象 → 出厂默认；含 `remindOnPoll`/`remindOnWait` 任一键 → Config 形态（每项经 `readVolatileBoolean`，引用取 `.get()`、纯布尔直取、`undefined` 回落出厂）；否则纯 switches 对象 `{poll, wait}`，缺 key 用 `??` 回落出厂、严格 `=== true` 求值。
- 兼容性细节核对：Config 形态混入纯布尔（如手建 `{remindOnWait:false}`）可用；任一 Config 键在场即整体按 Config 语义、另一字段缺失回落出厂——与旧测试以 `{poll,wait}` 二参挂载的全部用例（`test/reminder.test.mjs:164-167` `mount`）不冲突，旧用例无需改写即可运行（实跑全绿，见第 4 节）。
- 闩与开关的交互：开关关闭在 `next()` 后、设闩前短路返回（`lib/index.js:364-366`），注释与实现一致——关时不消耗本步闩、重新打开同一步仍可提醒；该顺序经静态走读确认，无副作用（短路只返回下游决策）。

### 2.5 client 装配（slot/key/locale）→ CONFIRMED

- Slot 与 key：`lib/client.js:36-39` `SLOT='plugins.row.config'`、`KEY='dsh-subagent-wait-reminder#subagent-wait-reminder'`。宿主消费端：`dsh-client-ui-plugin-manager` 以 `rowConfigKey(bundle,rowId)='${bundle}#${rowId}'`（`src/client/config-ledger.ts:36-38`）登记行配置键，与 patch 行 id `subagent-wait-reminder`（`cordis.patch.yml:12`）拼得同串；页面在 `src/client/index.ts:144` 声明子 slot `plugins.row.config`（keyed/root），`PluginManagerPage.tsx:711` 以 `{view:'page', form}` + `entryKey` 渲染，`:706` 以 `view:'summary'` 作描述缺失时的回落——插件页在 `lib/client.js:130` 对非 `page` 返回 `null`，与该回落语义一致（包有 description 时 summary 不渲染本页，无害）。未误用官方占位 `plugins.item`（`slot-contract.ts:144-153` 明示 bundle 配置用 `plugins.row.config`）。
- form 装配：页面 `formFor(openRow.rowId)`（`PluginManagerPage.tsx:1801`）→ `configForm(id)`，`{state, mutate}` 透传（`:1565-1569`）。行 id 即 settings 命名空间（宿主 `dsh-settings/src/index.ts:327` `ns: entry.options.id`），插件客户端不硬编码命名空间，无错配面。
- form 契约：客户端 `ConfigFormSnapshot`（`dsh-client-ui-settings/src/client/config-form-types.ts:8-31`）含 `status:'loading'|'ready'|'unavailable'`、`value`、`revision`、`writable`，与插件 `lib/client.js:92-139` 的读取（`snapshot.status/revision/value/writable`、`form.mutate(ops, revision)` 返回布尔，`:121-122`）逐项吻合；op 形状 `{op:'set', path:[field], value}` 与宿主 `config-form.ts:109-111` 的 `set()` 构造及 `mutate` 的 `SettingsPathOpView` 一致。加载/不可用/只读三态均有对应渲染（`lib/client.js:130-139,173-175`），保存忙碌锁、revision fencing 与宿主 `SettingsConflictError` 拒绝路径闭合（失败走 `refused`/`failed` 文案，`:122-124`）。
- locale：`lib/client.js:227,231` `inject=['slots','locale']`、`ctx.effect(()=>ctx.locale.register(NS, DICTIONARIES))`。宿主运行时 `register(ns, dictsObject)`（`dsh-client-locale/src/client/index.ts:404-425`）以 `Object.entries` 接受 `{zh,en}` 对、校验 BCP-47 locale id、重复 (ns,locale) 抛错，`ctx.effect` 保证卸载注销；typed 的 `LocaleNamespaceMap` 仅编译期约束，JS 束运行时不受影响——与镜像插件 dsh-read-img 同一装配（其 `lib/client.js:287-293` 相同两行），且本插件 zh/en 键集一致（`test/client.test.mjs:99-108`，实跑通过）。
- slot 注册形态：`ctx.slots.inject(SLOT, ()=>ctx.slots.register({name:SLOT, key:KEY, locale:NS}, ConfigPage))`（`lib/client.js:234-236`）与宿主 slot-contract 的 keyed slot 注册面一致（`slot-contract.ts:160-167`），与 dsh-read-img `lib/client.js:288-293` 逐行同构。接线测试 `test/client.test.mjs:75-97` 断言 inject 仅两服务、slot 名、key 与 patch 行 id 拼串一致（实跑通过）。

### 2.6 包结构（exports / dsh.client / files / 版本）→ CONFIRMED

- `package.json:3` version `0.2.8`（与冻结清单要求一致）；`:8-13` exports 含 `.`、`./client`、`./cordis.patch.yml`、`./package.json`；`:37-39` `dsh.client.platform='web'`，与镜像 dsh-read-img 的包面同构（其 `package.json` 同样 exports `./client` + `dsh.client` web）；`:45-50` files 含 `lib/index.js`、`lib/client.js`、`cordis.patch.yml`、`README.md`，打包后页面束与服务端同在。
- 依赖面：`lib/index.js:109-110` 顶层 import `@deepseek-ai/dsh-tools` 与新建的 `@deepseek-ai/schemastery`；后者在 `package.json:20-31` 列为 optional peer 且 `engines.dsh>=0.2.2-rc.5` 为真实门禁——与既有 dsh-tools 口径及 dsh-read-img 对 schemastery 的 optional peer 处理一致，宿主 bundle 运行时由宿主依赖树供给（测试经 `test/host-packages.mjs:37` 别名同一 specifier 实跑通过）。新增 import 未引入新的宿主外依赖，安全面无扩张（页面仅写两布尔、服务端校验拒绝非 volatile 路径）。

### 2.7 schemastery `boolean().volatile()` 支持 → CONFIRMED（宿主消费端）

- `Schema.prototype.volatile` 存在并可叠加于任意 schema（`schemastery/src/index.ts:480-483`），`boolean` 为内置方法（`:937`）且 resolver 严格要求布尔（`:709-711`，保存坏值在宿主校验期即被拒，不会流入 `.get()`）。
- volatile 放置校验通过：`validateVolatileSchema`（`:488-509`）要求 volatile 字段处于固定对象路径且无外层 volatile——本 Config 根对象非 volatile、两字段直挂根对象，合规；解析时 volatile 分支剥离 volatile 元数据后内层解析、再 `createVolatile` 包装（`:521-530`）。
- 投影侧：宿主 `volatileForm`（`dsh-settings/src/schema.ts:37-47`）对对象 schema 递归只保留 volatile 子树并 `plainSchema` 去 volatile 元数据——两布尔字段恰被选中生成表单 schema，无多余字段泄漏。

## 3. 代码缺陷发现

**无。** 无 blocker、无 major、无 minor 确定性缺陷。

静态走读中逐一核查并排除的疑点（均有行级依据，非缺陷）：

- `readVolatileBoolean` 对非布尔真值（字符串等）按 `=== true` 判关（`lib/index.js:150`），为 fail-closed；宿主 boolean resolver 已在保存期拒绝非布尔（2.7），运行期不可达，行为安全。
- `lib/client.js:179` `BUTTON_STYLE` 常量定义在 `ConfigPage` 函数之后：函数体在渲染时才求值，模块工厂执行完毕时常量已初始化（TDZ 不可达）；与 dsh-read-img 把样式前置仅风格差异，无行为影响。
- 保存时以渲染闭包捕获的 `revision` 作 fence（`lib/client.js:93,121`）：别处窗口已保存导致 revision 前移时，宿主以 `SettingsConflictError` 拒绝并返回 false，页面显示 `refused`，不产生错误写入。
- 开关在同一步内 关→开 翻转：关期间不设闩（`lib/index.js:366` 短路在设闩之前），重开后同一步仍可提醒一次，符合「关只是不注入」语义，无重复注入（闩在首次注入时才置位）。
- `Config` 未声明任何非 volatile 字段：宿主 `volatileOnly` 判定恒真，纯开关保存走引用更新而非重新激活，`interrupt_agent` 注册不会被保存操作重复执行——无「保存一次多一个工具」风险。

## 4. Scope & evidence

实际读过的被审/对照文件：

- 冻结文件（全文）：`dsh-subagent-wait-reminder/lib/index.js`、`lib/client.js`、`package.json`、`cordis.patch.yml`、`test/reminder.test.mjs`、`test/client.test.mjs`、`test/host-packages.mjs`。
- 镜像对照：`dsh-read-img/lib/index.js`（Config/`liveConfig`/`apply` 段）、`dsh-read-img/lib/client.js`（全文）、`dsh-read-img/package.json`。
- 宿主消费端（安装目录 `D:\Program\nvm\v24.18.1\node_modules\@deepseek-ai\dsh\node_modules\@deepseek-ai\`）：
  - `schemastery/src/index.ts`（volatile 定义/校验/解析、boolean resolver）
  - `cosmokit/src/volatile.ts`（`createVolatile`/`updateVolatile`）
  - `cordis-plugin-loader/lib/index.js`（`volatileOnly` 判定与 `_commitVolatile`）
  - `dsh-settings/src/schema.ts`（`volatileForm`/`projectForm`/`isVolatilePath`）、`dsh-settings/src/index.ts`（`describe`/`mutate`/`write`）
  - `dsh-client-ui-settings/src/client/config-form-types.ts` 与 `config-form.ts`（snapshot 与 mutate 契约）
  - `dsh-client-ui-plugin-manager/src/client/slot-contract.ts`、`config-ledger.ts`、`index.ts`、`PluginManagerPage.tsx`（slot 声明、key 拼串、form 装配与渲染）
  - `dsh-client-locale/src/client/index.ts` 与 `lib/types/client/index.d.ts`（`locale.register(ns, dicts)` 运行时签名）

实跑命令与结果（工作目录 `dsh-plugins\dsh-subagent-wait-reminder`）：

- 审前 SHA256 核对：`Get-FileHash -Algorithm SHA256` 于六冻结文件，与清单逐一相等（`lib/index.js` DBDFFC…、`lib/client.js` 1197C0…、`test/reminder.test.mjs` 701B88…、`test/client.test.mjs` 646837…、`test/host-packages.mjs` 2B5B26…、`package.json` FB6B0C…），复跑亦一致。
- `node --test --test-isolation=none test/reminder.test.mjs test/interrupt.test.mjs test/client.test.mjs` → **54 pass / 0 fail，退出码 0**。
- `node --check lib\index.js` 与 `node --check lib\client.js` → 均退出码 0。

说明：测试结果仅为佐证；上述符合性结论均由静态走读插件代码与宿主消费端独立推出，未以「测试通过」替代正确性证明。沙箱子进程 EPERM 项未出现于本次实跑（三套件全绿），无环境限制干扰。

**结论重申：通过，可以打包安装（0.2.8）。**
