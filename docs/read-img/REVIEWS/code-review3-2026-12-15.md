# dsh-read-img 0.1.15 独立代码评审（code-review3，2026-12-15）

评审对象：`dsh-plugins/dsh-read-img` 工作区源码 0.1.15 与 `dist/dsh-read-img-0.1.15.tgz`，及用户 `web` profile 已装副本。
评审性质：独立复审（评审员未参与实现）。全程只读被审文件，仅本文件为写入产出；未改任何代码、未动 profile。

## 1. Verdict

**保留（通过）。**

理由一句话：约束标准一的全部拆除项（`when` 按步隐藏、`tools/pre-execute` 执行守卫、`llm/stream` 声明过滤、`hideTools` 配置、能力查询）在发布字节内确已整段消失，`read_img` 注册与执行链未受删除牵连，且已装 profile 副本与冻结工作区字节逐文件一致。仅发现 1 项 minor 文档残留（R-1），不影响运行、不要求回滚或重装，建议下次打包时顺带修正。

### 冻结版本核对（审前，约束标准二）

| 文件 | 冻结 SHA256 | 实测 | 结论 |
|---|---|---|---|
| lib/index.js | 853F1E15…6872321 | 一致 | CONFIRMED |
| lib/client.js | AC0FCB28…4990FA352A | 一致 | CONFIRMED |
| lib/cache.js | F7A806C1…CAC8A24607C | 一致 | CONFIRMED |
| lib/image.js | F5C46A63…AB25494FF | 一致 | CONFIRMED |
| lib/vision.js | EFEA3096…91CDAF6D4 | 一致 | CONFIRMED |
| test/plugin.test.mjs | 6A8ADE3B…537F71D41 | 一致 | CONFIRMED |
| package.json | 756FD470…45A6CAB0 | 一致；version=0.1.15（package.json:3），files 无 hide-tools.js（package.json:34–42） | CONFIRMED |

- `lib/hide-tools.js`、`test/hide-tools.test.mjs`：`Test-Path` 均为 False。CONFIRMED
- tarball `dist/dsh-read-img-0.1.15.tgz`（SHA256 `5DEFC701…64BE85`）条目共 8：`package/lib/{cache,client,image,index,vision}.js`、`package/package.json`、`package/README.md`、`package/cordis.patch.yml`。与 `files` 白名单（5 lib + cordis.patch.yml + README.md）加 npm 自动附带的 package.json 恰好相等，无 hide-tools 条目。CONFIRMED
- 已装副本：`C:\Users\guwh\.dsh\profiles\web\node_modules\dsh-read-img\` 版本 0.1.15，lib 目录恰 5 文件；5 文件 SHA256 与冻结工作区逐一相等，即「审的字节 = 装的字节」。CONFIRMED

## 2. 逐条核查表（约束标准三 1–4）

### （1）全 lib 无对宿主工具/事件的干预面

lib 五文件已全读（index 352 行、client 300 行、cache 55 行、image 244 行、vision 274 行）。对 `ctx.on(`、`pre-execute`、`post-execute`、`resolveModelInfo`、`llm`、`when:`、`stream`、`slots`、`inject`、`effect` 在 `lib/` 全量 grep，命中枚举如下，逐项裁决：

| 子项 | 位置 | 判定 | 证据 |
|---|---|---|---|
| 事件监听（ctx.on） | lib 全域 | CONFIRMED（无） | grep `ctx\.on\(` 在 lib 零命中。仅有的宿主触点是 `lib/index.js:348` 的 `ctx.inject(["tools"], …)`（等自己注册工具所需的 tools 服务就绪）与 `lib/client.js:288` 的 `ctx.effect(() => ctx.locale.register(…))`（locale 注册的清理句柄写法）。无任何 `tools/*`、`llm/*`、会话/步骤事件监听 |
| 执行拦截（tools/pre-execute、tools/post-execute） | lib 全域 | CONFIRMED（无） | grep `pre-execute\|post-execute` 在 lib 零命中（全插件命中仅 README/HANDOFF 的历史版本记录与 lib/index.js:11 注释）。宿主侧该 waterfall 默认放行（`dsh-tools/lib/pipeline.js:386`），本插件不再挂载任何 handler |
| 声明过滤（llm/stream） | lib 全域 | CONFIRMED（无） | lib 内 `llm` 字样仅 `lib/index.js:31` 的默认端点 URL 字符串与 `:346` 注释；无 `ctx.llm` 访问、无 stream 改写（index.js:7 声明 no prompt/message rewriting，walk 代码无反例） |
| slots 注入宿主侧 | lib/client.js:284, 291–292 | CONFIRMED（不构成干预） | 唯一的 slots 使用是浏览器半边把自己的配置页注册进宿主插件页为该行声明的子槽 `plugins.row.config`，键 `dsh-read-img#read-img`（client.js:40–43），与 `cordis.patch.yml:12` 的行 id 对齐。这是插件自有行配置页的官方挂载点，不声明、不覆盖、不触碰任何工具槽（含官方 read_image 的展示/声明），与标准一禁止的「slots 注入宿主侧」不是同一物 |
| when 按步隐藏 | lib/index.js:297 | CONFIRMED（已拆除） | `ctx.tools.register(defineTool({...}))` 单参调用，options 缺省。宿主 `dsh-tools/lib/index.js:433,443` 以 `options.when` 存条件，缺省即 undefined；`:551` resolve 时 `when === void 0` 直接 enabled，`:533` executable 同样放行。冻结测试 plugin.test.mjs:343 断言 `registeredOptions[0]?.when === undefined`，钉死无条件 |
| 能力查询（resolveModelInfo） | lib 全域 | CONFIRMED（无） | lib 零命中。官方 read_image 的自带能力门仍在宿主内部（见下「行为残留」），插件不再查询、不再干预 |
| 官方 read_image 处置 | 宿主 dsh-tool-fs | CONFIRMED（宿主自管） | `dsh-tool-fs/lib/index.js:1698–1705`（`assertImageCapableRoute`）在任何文件 I/O 前以路由模态判定：无 llm 服务/无路由抛不可用错误，路由未声明 image 输入抛 `IMAGE_UNSUPPORTED_MODEL`。守卫拆除后官方工具的误调代价由宿主自身拒绝文案承担，插件无需亦不得再介入 |

小结：lib 对宿主的触点只剩两处且均为「注册自己的东西」——server 侧 `ctx.inject(["tools"])` 后注册 `read_img`（index.js:348–351），client 侧注册自己的 locale 与配置页槽（client.js:288, 291–292）。

### （2）删除后无悬空引用

| 子项 | 位置 | 判定 | 证据 |
|---|---|---|---|
| imports | lib/index.js:16–21 | CONFIRMED | 仅 node:crypto、schemastery、dsh-tools（defineTool）、./cache.js、./image.js、./vision.js，四个本地文件均存在且导出面齐（cache/audio 见各文件顶部导出）；无 hide-tools import。client.js:33 的 `require("react")` 是浏览器半边既有契约，与删除无关 |
| exports | lib/index.js:23–351；package.json:8–13 | CONFIRMED | index 导出 name/TOOL_NAME/DEFAULTS/MAX_QUESTION_CHARS/CACHE_LIMIT/LIVE_FIELDS/Config/normalizeConfig/liveConfig/createReader/registerReadImg/apply，无任何 hide 相关导出；package.json exports 为 `.`、`./client`、`./cordis.patch.yml`、`./package.json`，无已删模块条目 |
| Config | lib/index.js:62–85 | CONFIRMED | 9 字段（enabled + 4 volatile + timeoutMs/maxImageBytes/thinking/prompt），无 hideTools；volatile 恰 4 字段（:66,68,70,72）与 LIVE_FIELDS（:59）一致，plugin.test.mjs:124–131 对真实 schemastery `Config.dict` 断言此等式 |
| normalizeConfig | lib/index.js:92–115 | CONFIRMED | 显式字面量构造 9 键（:98–108），从不读 `raw.hideTools`；plugin.test.mjs:76 断言 `"hideTools" in normalized === false` |
| package files | package.json:34–42 | CONFIRMED | 白名单 5 lib + cordis.patch.yml + README.md；scripts/check.mjs:65–73 按实际 lib 目录动态生成必需清单逐项核对 files，删除文件不会被误要。tarball 条目已在冻结核对中比对一致 |
| test 引用 | test/ 全域 grep | CONFIRMED | `hide-tools\|hideTools` 在 test/ 仅 plugin.test.mjs:76 一处（断言已消失）；package.json:29–30 的 test/test:plugin 脚本均不引用已删套件。HANDOFF.md/README.md 中有历史叙述命中（含 0.1.4–0.1.14 版本记录），属归档文字非可执行引用，其中 README 一处现行命令残留另见 R-1 |

### （3）read_img 注册与执行链未受损

| 子项 | 位置 | 判定 | 证据 |
|---|---|---|---|
| 注册链 | lib/index.js:293–332, 339–352 | CONFIRMED | apply 以 `getConfig = () => normalizeConfig(liveConfig(config))` 每次现读（:344），inject 回调内 enabled 门控（:349）后 registerReadImg；defineTool 含 name/description/parameters/output/timeoutMs/execute 全字段（:298–330，其中 output.schema+render 满足宿主 register 的硬性校验 dsh-tools/lib/index.js:436）。删除点（when/守卫）不在此链上，walk 注册路径无断裂 |
| reader/cache/vision 链 | lib/index.js:205–282；lib/cache.js；lib/image.js；lib/vision.js | CONFIRMED | createReader 每次调用现取 getConfig（index.js:240），缓存签名 answerSignatureOf 覆盖 baseURL/model/apiKey/maxTokens/prompt/thinking（:170–186）后按内容哈希/URL+TTL 分流（:254–281），再经 readImageFile（魔数门禁 image.js:227–230）→ callVision。五文件与冻结哈希一致，删除未触及此链（冻结基线即删后字节，链路完整性由全读 + 测试双证） |
| enabled 门控 | lib/index.js:349；Config :64 | CONFIRMED | enabled 非 volatile、仅决定是否注册，与 cordis.patch.yml:9–10 的文档声明一致；plugin.test.mjs:114–118（disabled 注册 0）、:315–334（disabled 无工具且无监听器）覆盖 |
| volatile 现读 | lib/index.js:141–151, 344；lib/client.js:46–51 | CONFIRMED | liveConfig 对 LIVE_FIELDS 逐字段 `.get()` 现读（:144–149），明文对象（测试手搓）走原值分支（:146）；client 编辑面 FIELDS 恰为同 4 字段（client.js:46–51），保存走 path ops 不 replace 整节、空 apiKey 不发送（client.js:109–114）。plugin.test.mjs:139–181 实测改 volatile 后下一调用命中新端点/模型/key 且无需重激活；:183–200 实测换模型不吃旧缓存。注：timeoutMs 在注册时定格（index.js:326）是非 volatile 的已知设计，非缺陷（cordis.patch.yml:10 已声明） |

### （4）删除的行为残留：profile 旧 hideTools 值进新 schema

| 子项 | 位置 | 判定 | 证据 |
|---|---|---|---|
| 实查 web profile 现状 | C:\Users\guwh\.dsh\profiles\web\cordis.yml、package.json | CONFIRMED（无残留键） | 两文件 grep `read-img\|hideTools`：cordis.yml 无命中，package.json:14 仅依赖行指向 0.1.15.tgz；`~/.dsh` 全域 grep hideTools 的配置类命中为零（仅已装包内 README 历史记录与会话缓存）。即当前被装 profile 里根本不存在待处置的旧键 |
| 机制处置（纵深） | 宿主 schemastery/cordis-loader + lib/index.js:98–108 | CONFIRMED（即使有也惰性） | 宿主 schemastery object 解析非 strict 时 `merge(result, data)` 并入未知键、不抛错（`schemastery/lib/index.mjs:518–526`）；cordis-plugin-loader 明确「unknown fields keep strict raw equality」（`cordis-plugin-loader/lib/index.js:405` 注释），未知字段不拒绝加载。插件侧 normalizeConfig 的显式字面量（index.js:98–108）从不读 raw.hideTools，liveConfig 展开携带后亦在归一化时丢弃，且有 plugin.test.mjs:76 钉定。双层均证明旧键只会静默失效、不报错、不生效 |

## 3. 代码缺陷发现

结论：**无 blocker，无 major。** 仅 1 项 minor（文档）。

### R-1（minor）README 现行测试命令仍引用已删的 hide-tools 套件

- 位置：`dsh-read-img/README.md:133`（另 :120 表文同源残留）。
- 证据：README:133 的 powershell 代码块写 `node --test test/cache.test.mjs test/image.test.mjs test/vision.test.mjs test/hide-tools.test.mjs`，而 `test/hide-tools.test.mjs` 已不存在（冻结核对确认删除）；照抄执行将因缺文件报错，误导后续维护者以为套件损坏。README:120「离线用例 pnpm test（cache / image / vision / hide-tools）42/42」同属未随 0.1.15 更新的残留表述（该节标题标注 0.1.6 快照，计数本身为历史值，但套件名已失效）。顺带：test/plugin.test.mjs:315 用例名仍写「registers neither the tool nor the hider」，hider 已不存在，属内部测试的纯措辞残留，无功能影响。
- 影响：仅文档可执行性；README 随 tarball 发行但不参与运行，已装 0.1.15 的行为不受影响。
- 必需修改：**不阻断本次保留**；下次打包前把 README:133 的命令改为现行四套件（cache/image/vision/client，口径与 package.json:29 一致）并同步 :120 表述，顺手改 plugin.test.mjs:315 用例名。不要求为此单独回滚重发一版。

（说明：`HANDOFF.md` 内决策 6 等为 0.1.14 时代的归档叙述，不在 tarball files 内、非现行操作手册，本评审不计为缺陷。）

## 4. Scope & evidence

### 实际读过的文件

- 被审面全读：`dsh-read-img/lib/index.js`、`lib/client.js`、`lib/cache.js`、`lib/image.js`、`lib/vision.js`、`package.json`、`cordis.patch.yml`、`test/plugin.test.mjs`、`scripts/check.mjs`。
- 相关选读：`README.md`（重点 :112–151 及 grep 命中的版本记录段）。
- grep 级覆盖（未全读，在此声明）：`HANDOFF.md`、其余 test 套件文件（cache/image/vision/client/live/host-*）仅做 `hideTools` 引用扫描。
- 宿主源码：`dsh-tools/lib/index.js:425–564`（register/when/resolve）、`dsh-tools/lib/pipeline.js:386` 与 events.d.ts（pre/post-execute 定义）grep 定位、`dsh-tool-fs/lib/index.js:1680–1724`（read_image 能力门）、`schemastery/lib/index.mjs:470–549`（object 解析/merge）、`cordis-plugin-loader/lib/index.js:378–413`（unknown fields 注释）。
- profile 只读核查：`~/.dsh/profiles/web/package.json`、`cordis.yml`（grep）、已装 `node_modules/dsh-read-img/package.json` 与 lib 目录清单及 5 文件哈希。

### 实跑命令与结果（工作目录 dsh-read-img，除注明外）

| 命令 | 结果 |
|---|---|
| `Get-FileHash -Algorithm SHA256`（工作区 7 文件） | 与冻结清单逐一相等（见 §1 表） |
| `Test-Path lib/hide-tools.js / test/hide-tools.test.mjs` | 均为 False |
| `tar -tzf dist/dsh-read-img-0.1.15.tgz` | 8 条目，与 files 白名单 + package.json 一致，无 hide-tools |
| `Get-FileHash`（profile 已装副本 5 lib 文件） | 与冻结哈希逐一相等 |
| `node --test --test-isolation=none test/cache.test.mjs test/image.test.mjs test/vision.test.mjs test/plugin.test.mjs test/client.test.mjs` | **63 tests / 63 pass / 0 fail，exit 0**（含 plugin.test.mjs:338 无 when 用例、:315 无监听器用例、:139 volatile 现读用例；沙箱 EPERM 未出现） |
| `node scripts/check.mjs` | 通过：5 个 lib 文件语法正常，包契约与 patch 契约一致（read-img / dsh-read-img），exit 0 |
| lib/test 目录 grep（`ctx.on(`、`pre-execute`、`post-execute`、`resolveModelInfo`、`when:`、`hideTools` 等组合） | 命中枚举见 §2 表；lib 内无干预面命中，test 内 hideTools 仅断言一处 |

方法说明：按任务约束三实跑了既有五套件作为执行证据（评审技能的静态走读为主证据，测试结果仅作删后链路未断的旁证，未构造额外探针、未以测试通过替代代码阅读）；全程未修改被审文件——工作区重测哈希与审前冻结值一致可证。
