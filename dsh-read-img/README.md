# dsh-read-img

状态：仓库源码 **0.1.14**，已打包并装入 `web` profile（2026-12-14；0.1.13 曾按能力隐藏 `read_img`，用户改判与官方工具一起常驻，见文末版本记录；是否即时生效以新会话探测为准）。隐藏 `read_image` 改为按模型能力**门控执行**（见 [docs/read-img/INCIDENT-2026-12-12-hide-tools.md](../docs/read-img/INCIDENT-2026-12-12-hide-tools.md) 与 [DESIGN-2026-12-13-capability-hide.md](../docs/read-img/DESIGN-2026-12-13-capability-hide.md)）：模型能识图时调用放行，明确纯文本才拒绝，无法判定按未知态拒绝并记日志。声明层过滤已核查不可行（对话路径 options 冻结、声明 provider-owned），不再尝试。上游请求失败时立即重试（不延迟）：首次 + 最多 5 次重试共 6 次尝试，任何错误都重试（HTTP 状态、网络、超时、响应不可读），全部失败才把最后一次报错返回；调用方主动取消不重试。版本现查为准：`dsh plugin --profile web why dsh-read-img`。0.1.7 起插件带**浏览器半边**：侧栏「插件」→ `dsh-read-img` → `read-img` 行会多一个**配置**入口，可热改 `baseURL` / `apiKey` / `model` / `maxTokens`，保存后**下一次** `read_img` 就用新值（不用重启 Host）。浏览器半边要**刷新页面**才出现；替换已安装包的宿主 JS 是否需重启 Host **不要照字面猜**——本机实测时好时坏（见仓库根 [INSTALL.md §15.1](../INSTALL.md#151-重载与重启官方明文决定改完要不要重启)），以新会话是否出现新代码独有行为为准，探不到再重启。

0.1.8 变更（质量/性能审查跟进，0.1.9 仅撤掉 SVG）：本地文件新增图片魔数门禁——嗅探不到 png/jpeg/gif/webp/bmp 的文件直接拒绝，不再以 `image/png` 回落发出（任意可读文件不再能借此送往端点；SVG 亦拒绝：端点实测不解码，本地拒绝比端点 400 清楚）；像素尺寸上限（1 亿像素/单边 32768，从文件头读取）；读文件改界限读（至多读 `maxBytes+1` 字节、过程中不查大小，不再有 stat 与 read 之间的竞态窗口，可响应取消）；响应体改为流式封顶读取（无 `content-length` 也拦得住，超限即取消）、响应读取失败包装成插件错误信息，超时定时器在响应读完后清除；并发相同调用共享一次在途请求；URL 答案缓存 5 分钟过期，文件答案仍按内容哈希（同文件内容永不过期）；问题截断会明示；数值配置改整数+范围校验、`null` 视为未设置；签名与缓存键改 JSON 编码（不再靠分隔符拼接）；隐藏器改单遍就地过滤（不再重入 `ctx.llm.stream` 丢弃宿主 prepared 调用）；配置页新增「清除已保存的 API Key」勾选。接受的残余：文件缓存命中仍要整读+哈希（内容寻址的固有成本，≤10MB 量级）；请求体本身的拷贝（base64+JSON）是线格式固有的；路由声明 `toolUpdate` 时隐藏可能被宿主重建绕过，pre-execute 守卫仍是最后一道。（0.1.12 起声明层整体移除，上述单遍过滤与本条残余均被取代，见文末版本记录。）

## 作用

给纯文本模型一个读懂**本地图片文件**的工具：模型把图片路径交给它，它把图片发给外部 OpenAI 兼容的视觉模型，拿回文字描述。

```text
read_img(path, question?)
```

- `path`：绝对路径、相对会话工作目录的路径、`file://` URL（主机名必须留空）或 `http(s)://` URL。Windows 网络共享请**直接传 UNC 路径**（`\\server\share\x.png`），不要写成 `file://server/share/x.png`
- `question`：想问什么（最长 1000 字符）；省略则用配置里的默认指令做完整描述 + 文字转录

**典型场景**：浏览器 / 桌面工具把截图存到本地路径 → 模型调用 `read_img(path="…")` → 拿到「图里写了什么、按钮在哪」。

**它不是**：粘贴图片的桥接、消息改写器、OCR 专用工具集合。粘贴进聊天框的图片不经过本插件（dsH 会把图片块直接交给模型或由其他机制处理）。

## 机制（对齐 dsh 0.2.2-rc.1，逐条有源码出处）

| 环节 | 出处 |
|---|---|
| `defineTool` 把参数简写编译成 JSON Schema，并在每次执行前严格校验参数 | `dsh-tools/lib/index.js:310-360`（编译 :320，校验 :322、:352-356） |
| `tools.register` 只校验 `output` 形状与 `timeoutMs`，返回一个 effect 型 disposer | `dsh-tools/lib/index.js:433-444` |
| 工具执行契约：必须转发 `exec.signal`，返回 `output.schema` 声明的规范值 | `dsh-tools/lib/types/contracts.d.ts:23-36` |
| `timeoutMs` 是协作式超时预算，由 `tools/execute` 包装器执行，不下发给模型 | `dsh-tools/lib/types/contracts.d.ts:60-64` |
| 工具声明由 provider 拥有，不再随 `system-prompt/assemble` 瀑布传递 | `dsh-system-prompt/lib/index.js:396-408`（0.2.2 起 `tools` 在瀑布之后才合并） |
| 会话工作目录取自 `exec.agent.session.header.cwd` | `dsh-session/lib/types/index.d.ts:154`（`readonly header: SessionHeader`，`cwd` 为创建元数据） |
| 视觉调用：`POST {baseURL}/chat/completions`，content 为 `text` + `image_url` 两段（OpenAI 兼容） | 本插件 `lib/vision.js` |
| 门控工具：`tools/pre-execute` 守卫 async 直查 `ctx.llm.resolveModelInfo(provider, model, signal)` 的 `inputModalities`；声明层（`llm/stream` options 已冻结、组装后声明 provider-owned）不可过滤 | `dsh-tools/lib/pipeline.js:386`（消费端 await）、`dsh-llm/lib/index.js:2222-2228`、`dsh-agent-loop/lib/index.js:1090,1098-1102`（冻结）、`dsh-system-prompt/lib/index.js:401-412`（provider-owned） |
| 调用兜底：`tools/pre-execute` 返回 `{ kind: "deny", reason }` | `dsh-tools/lib/types/contracts.d.ts:321-326`（`PreToolDecision`） |

**为什么只有一个工具、没有消息改写**：本插件的需求是「模型主动去读一个文件」，属于工具语义。用户粘贴图片的场景由别处负责，所以不改写任何消息，也不注册额外工具——上下文里只多一个 schema（979 字节，约 250 tokens）。**唯一例外**是可关闭的工具隐藏器（`hideTools`），见下文〈隐藏官方的 `read_image`〉。

## 运行要求（`engines.dsh`）

```json
"engines": { "dsh": ">=0.2.2-rc.1", "node": ">=22" }
```

- **只有下限，没有上界**。上界（原先的 `>=0.2.0-rc.2 <0.3.0`）会让 dsh 的版本闸门在**安装时直接拒绝** 0.3.x——一次正常的官方升级就变成「插件不可用」。`check` 现在会拒绝任何带空间隔或 `^`/`~` 的写法。
- **下限为什么从 `0.2.0-rc.2` 抬到 `0.2.2-rc.1`**：0.1.7 的浏览器半边依赖这一版才有的契约——`plugins.row.config` 插件行配置 slot（keyed by `<包名>#<行 id>`）、settings 表单只投影 `volatile()` 字段、以及 `form.mutate(ops, expectedRevision)` 这条写入口。这些在 `0.2.0-rc.2` 里没有，声明支持会更早的版本等于让用户装上后配置页不出现。
- **下限依据（Host 半边）**：`tools/pre-execute` 事件与 `PreToolDecision.kind: "deny"`、`defineTool` 的 `output.schema`/`output.render`、`ctx.llm.resolveModelInfo` 的异步能力查询、会话头的绝对 `cwd`。
- **`peerDependencies` 不参与版本闸门**：dsh 自己的判定逻辑是「有 `engines.dsh` 时由它单独决定，忽略 peerDependencies」（`dsh-app-boot/lib/index.js` 的 `unmetRequirements` 注释）。那两个 optional peer 只是「这些名字来自宿主」的文档，不作为版本要求。

## 配置

**四个字段可以在图形界面里改**：侧栏「插件」→ `dsh-read-img` → `read-img` 行 → **配置**。

- 可改：`baseURL`、`model`、`maxTokens`、`apiKey`。保存后**下一次** `read_img` 即生效，不需要重启、也不需要重开会话。
- `apiKey` 输入框每次打开都是空的：这个值只允许写入、从不回传（`role("secret")` 在描述里被结构性抹掉）。**留空 = 保持已存的值**；填了才会覆盖。写入仍落在 profile 覆盖层，和手改下面的 `config:` 是同一个位置——它不回显，但不是加密存储。
- 不在界面上：`enabled`（决定激活时是否注册工具）、`timeoutMs`（注册工具那一刻算死，改它只会变成"保存成功但硬超时不变"）、`maxImageBytes`、`thinking`、`hideTools`、`prompt`。这些仍写在 profile 里。
- 配置页只在 `read-img` 这一行启用时存在：浏览器半边按包名挂在这一行上，关掉行，入口也一起消失（用插件页自己的行开关开回来）。

其余字段写在 profile 的 `cordis.patch.yml`，条目 id 为 `read-img`：

```yaml
- id: read-img
  config:
    baseURL: http://frps:18080/llm-router-buss/v1
    model: group/vision
    apiKey: "…"
    maxTokens: 20000        # 不写时也是这个默认值
    timeoutMs: 120000
    maxImageBytes: 10485760
    thinking: false         # 默认禁用思考
    hideTools: ["read_image"]   # 默认隐藏官方的 read_image
```

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `enabled` | `true` | 关掉后不注册任何工具 |
| `baseURL` | `http://frps:18080/llm-router-buss/v1` | OpenAI 兼容基址，插件拼 `/chat/completions` |
| `apiKey` | 空 | 以 `Authorization: Bearer` 发送；为空则不发送该头 |
| `model` | `group/vision` | 视觉模型 id |
| `maxTokens` | `20000` | 单次回答上限；开思考时推理内容也占这个预算 |
| `timeoutMs` | `120000` | 单次请求超时；工具级硬超时自动设为该值 +15s |
| `maxImageBytes` | `10485760` | 本地图片大小上限，超了直接报错、不发请求 |
| `thinking` | `false` | 是否允许视觉模型思考。关闭时发送 `chat_template_kwargs: {enable_thinking: false}`；开启时不发，交给端点默认 |
| `hideTools` | `["read_image"]` | 执行时按当前路由能力拒绝的工具名（声明层不隐藏：文字路由仍看得到声明，由守卫拒绝并指向 `read_img`）。默认门控宿主自带的 `read_image`；设为 `[]` 即完全关闭 |
| `prompt` | 见源码 | 未给 `question` 时的默认指令 |

## 数据流向与信任边界

- 本地图片以 base64 形式随请求发给配置的 `baseURL`；插件不在本地另存副本、不上传其他位置。
- `http(s)` 目标由视觉端点去抓，本插件不下载；因此 `maxImageBytes` **只约束本地文件**，URL 目标不受它限制。
- URL 结果按 **URL 字符串 + 配置签名**缓存，同一地址内容变化不会自动失效（LRU 64 条，随进程重启清空）。配置签名覆盖 `baseURL` / `model` / `apiKey` / `maxTokens` / `prompt` / `thinking`，所以在界面上换了模型或端点后，同一张图同一个问题**会重新请求**，不会拿到上一个模型缓存下来的答案。
- 插件能读进程可读的任意图片路径——权限等同于执行它的那个进程。涉密图片不要交给不可信的端点。

## 隐藏官方的 `read_image`

宿主自带的 `read_image`（`@deepseek-ai/dsh-tool-fs`）**始终注册**。在 rc.5 的执行体内它已有能力门：路由未声明图片输入时直接拒绝（不做任何文件 I/O）。本插件在它之前再加一道执行守卫，价值有二：拒绝文案换成改道指引（用 `read_img` 按路径读图），以及把判定做对——旧版按名无差别拒绝，曾把能识图模型的正常调用误拒（2026-12-12 生产事故，见事故记录）。

本插件的处理（只有一层，刻意不做声明过滤）：

- **执行守卫**：`tools/pre-execute` 对 `hideTools` 中的名字按当前路由能力判定——`resolveModelInfo` 明确含 `"image"` 则放行；明确不含则拒绝并指向 `read_img`；无法判定（取不到路由、查询失败/超时、模态未定义）同样拒绝，但文案明示「能力未知」并记 warn 日志，两态可分辨。

**为何不在声明层隐藏**：对话路径上 `llm/stream` 拿到的 options 已被宿主冻结，组装阶段声明又被强制还原为 provider-owned，`toolUpdate` 路由再从历史重建——三条缝全堵死（证据见设计稿 v3 §2）。早期版本声称的声明过滤在主路径上从未生效过。文字模型仍能看到 `read_image` 声明、可能发出一次调用，由守卫一轮拒绝并改道，代价等同宿主自身能力门的拒绝。

**失败策略**：形状异常 fail-open（配置读取异常等原样 `next()`，且守卫绝不二次调用 `next()`）；能力判定 fail-closed。不缓存判定结果：进程内改 profile 模态声明无失效事件直达本插件，缓存会把「已改好的路由」继续误拒——每次守卫调用直查（并发同路由共享一次在途查询，10 秒 race 超时由本插件强制，不依赖适配器遵从 signal）。

不想要这个行为：`hideTools: []`（守卫关闭）。

---

## 已知限制（显式取舍）

- **`file://` 只接受空主机名**：`file:///C:/shots/a.png` 可以；`file://server/share/x.png`、`file://example.com/x.png` 一律拒绝。理由：Node 对带主机名的 `file:` URL **平台行为相反**——Windows 的 `fileURLToPath` 会把它转成 UNC 路径 `\\server\share\x`，POSIX 直接抛错，同一份输入在两个平台语义不同。插件改为自己检查 `URL.hostname`，两端同规则；Windows 上读网络共享仍可**直接传 UNC 路径**（`toTarget` 把它当绝对路径）。`file://localhost/...` 等价于空主机名（URL 解析器会把 `localhost` 归一成空）。
- **单图**：一次调用读一张图。多图请分多次调用；目前没有 `paths` 数组参数。
- **无流式**：等视觉模型整段返回后才把文本交给模型，长图 + 慢端点会让该步变慢（有 120s 上限）。
- **思考默认关闭**：看图描述不需要推理链。关闭用的是 vLLM 系模板开关 `chat_template_kwargs.enable_thinking`——在 group/vision 上实测：不开任何开关时 300 token 全花在推理上、正文为空；`reasoning_effort: "none"` 只把推理压到 265 字符；只有模板开关能让推理归零。`thinking: true` 时端点会先想再答，`maxTokens` 要留足（推理与答案共用预算）。
- **只做「看图」**：不做像素级操作（裁剪、取色、diff、grounding），这些是另一类需求。
- **缓存按内容哈希**：同一张图换个路径读会命中缓存，返回里回显的仍是**本次调用方给的路径**；但缓存不跨进程、重启即失效。
- **不校验视觉模型能力**：`model` 写错或端点不支持图片时，由端点返回的错误透传（HTTP 状态 + 响应片段）。
- **问题截断**：超过 1000 字符的 `question` 会被截断，不报错。

## 覆盖边界（本插件不管什么）

- **粘贴图片**：不进本插件。需要「粘图自动转文字」是另一套机制（`llm/stream` 改写），本插件刻意不做。
- **多图批量**：一次一张。
- **本地 OCR**：不内置任何 OCR，全部依赖配置的视觉端点。

## 验证状态（0.1.6，2026-11-09，Windows + node 24.18.1）

| 项 | 结果 |
|---|---|
| `pnpm check`（语法 + 包契约 + patch 契约 + `engines.dsh` 单一下限） | 通过，5 个 lib 文件 |
| 离线用例 `pnpm test`（cache / image / vision / hide-tools，零依赖） | **42/42 通过** |
| 插件用例 `pnpm test:plugin` | **11/11 通过**，无 `node_modules` 也能跑 |
| live 用例 `pnpm test:live` | 未配置 `VISION_BASE`/`VISION_KEY`/`VISION_MODEL` 时 **1 skipped / exit 0**；本次未打真实端点 |
| 应用内探针（子智能体调用 `read_img`） | 0.1.5 时通过（绝对 / 相对 / 错误路径）；0.1.6 未重跑 |
| 上下文占用 | 1 个工具，schema 979 字节（约 250 tokens）；官方的 `read_image` 声明仍在（声明层不可过滤，见上节），靠执行守卫门控 |

> **`pnpm test:plugin` 不需要 `node_modules`，也不需要软链**。`lib/index.js` 从宿主拿两个包（`@deepseek-ai/schemastery`、`@deepseek-ai/dsh-tools`），而插件自身不依赖它们；测试用 `test/host-packages.mjs` 在本机找已安装的 dsh，把这两个裸标识符别名到该安装里的真实文件（`test/host-loader.mjs` 是解析钩子），所以 `lib/` 一行不用改、也不新增依赖。查找顺序：`DSH_HOST_DIR`（指向已安装的 `@deepseek-ai/dsh` 包目录）→ node 自己的全局模块目录 → PATH 各条目下的模块目录。找不到就**直接失败**并打印查过哪些路径，不会静默跳过。
> `pnpm test` 本身零依赖，任何机器可跑；`pnpm test:live` 没配环境变量时只报一个 skip。

不装 pnpm 时的等价命令（都在本插件目录里执行）：

```powershell
node scripts/check.mjs
node --test test/cache.test.mjs test/image.test.mjs test/vision.test.mjs test/hide-tools.test.mjs
node --test test/plugin.test.mjs        # 干净 checkout 也能跑
node --test test/live.test.mjs          # 无 provider 配置 -> 1 skipped / exit 0
```

## 安装

跨插件铁律（只从 tarball 安装、`dist/` 不可覆盖不可删、禁止目录 / `link:` 安装等）见仓库根 [INSTALL.md](../INSTALL.md)——本文件不复述，只放本插件自己的命令。0.1.7 起本插件**有浏览器半边**：装完或升级后要**刷新页面**，插件页的**配置**入口才会出现；宿主 JS 换新则必须**重启 Host** 才加载新代码（[§15.1](../INSTALL.md#151-重载与重启官方明文决定改完要不要重启)）。

### 打包前检查（只读源码，不碰 profile）

```powershell
# 站在本插件目录里
pnpm check
pnpm pack --pack-destination dist
tar -tzf dist\dsh-read-img-<版本>.tgz   # 条目带 package/ 前缀；必须含 package/lib/index.js、package/cordis.patch.yml
```

### 安装 / 升级（每次发版递增版本号）

```powershell
# 方式 A：本机打包后安装（站在本插件目录里，用 ./ 相对路径）
dsh plugin --profile web add ./dist/dsh-read-img-<版本>.tgz

# 方式 B：git 源直接安装（免打包、不产生 dist/，任何目录执行，需联网）
dsh plugin --profile web add "git+https://github.com/whengu/dsh-plugins.git#<完整 40 位 SHA>&path:/dsh-read-img"
```

两种方式等效，可各机器混用；对比与取舍见仓库根 [INSTALL.md §11.2](../INSTALL.md#112-两种方式怎么选)。

### 验证登记形态

```powershell
$prof = Join-Path $(if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh' }) 'profiles/web'
(Get-Item (Join-Path $prof 'node_modules/dsh-read-img') -Force).LinkType   # 空 = 普通目录（正确）
dsh plugin --profile web why dsh-read-img
dsh --profile web --dump-config    # 应有 `- id: read-img` 条目
```

功能验证：让 agent 调一次 `read_img`（给一张本地 PNG 的绝对路径），应返回图片描述并在末尾带 `(image: <绝对路径>)`；再给一个不存在的路径，应报 `read_img: 文件不存在或不可读：<绝对路径>`。

### 回滚 / 卸载

```powershell
dsh plugin --profile web add ./dist/dsh-read-img-<旧版本>.tgz   # 回滚到旧版
dsh plugin --profile web remove dsh-read-img                    # 彻底移除
```

不要改源码当回滚用——源码与运行副本无任何链接。

### 安装记录

- **2026-11-09（本轮）**：**0.1.6 只改了源码，尚未安装**。装上时替换的是已安装包的宿主 JS（`lib/image.js`、`package.json`、`scripts/check.mjs`），按 [INSTALL.md §15.1](../INSTALL.md#151-重载与重启官方明文决定改完要不要重启) 必须**重启 Host** 才生效；重启前请先按本文〈验证状态〉跑完本地检查。
- **2026-11-09**：0.1.5 装入 `web` profile（仓库构建的 tarball 约 15 KB，7 个条目：`lib/index.js`、`lib/cache.js`、`lib/image.js`、`lib/vision.js`、`cordis.patch.yml`、`package.json`、`README.md`）。装载后 `include:read-img` 为 `active`；`dsh --profile web --dump-config` 中 `- id: read-img` 带完整 config。同一天停用第三方 `dsh-tool-vision`（`enabled: false`），上下文中的视觉工具由 15 个降为 1 个。当日中途曾用开发目录产物装过一次，随后以**本仓库构建的 tarball 重装**，确认运行副本与源码一致（`package.json` 由 `pnpm pack` 规范化，见下）。

## 运行副本与源码的同步状态

发版后安装副本与本仓库源码应当逐字节一致，`package.json` 除外——`pnpm pack` 会把它规范化（`scripts` 移到末尾、去掉文件末尾换行），这是打包器的行为，不是漂移。

对照命令（两行哈希相同 = 一致；基线见 [HANDOFF.md](HANDOFF.md) §3）：

```powershell
$prof = Join-Path $(if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh') } 'profiles/web'
foreach ($file in 'lib/index.js','lib/cache.js','lib/image.js','lib/vision.js','cordis.patch.yml') {
  $src = (Get-FileHash (Join-Path (Get-Location) $file) -Algorithm SHA256).Hash.Substring(0,16)
  $run = (Get-FileHash (Join-Path $prof "node_modules/dsh-read-img/$file") -Algorithm SHA256).Hash.Substring(0,16)
  Write-Host "$file  src=$src  installed=$run"
}
```

## 故障排查：调用报错或不出现工具

1. **工具不在列表里**：`dsh --profile web --dump-config` 是否有 `- id: read-img`；`dsh plugin --profile web why dsh-read-img` 是否有记录；启动日志有无 `skipping profile bundle "dsh-read-img"`。
2. **报「无法完成对 … 的请求」**：端点地址 / 网络 / 超时。先用 curl 验证 `{baseURL}/models` 可达。
3. **报 HTTP 401**：`apiKey` 未配置或错误。
4. **报「视觉模型返回了空内容」**：`model` 写错，或 `maxTokens` 太小被推理内容占满。
5. **报「图片 … 超过上限」**：调大 `maxImageBytes`，或先裁剪图片。
6. **报「不是普通文件」/「文件不存在」**：路径按会话 cwd 解析，相对路径容易指错；报错里已给出解析后的绝对路径。
7. **报「不支持的 file URL」**：看括号里的原因。带主机名的（`file://server/share/x.png`）改成 UNC 路径本身；主机名为空但仍失败的（Windows 上 `file:///tmp/a.png` 没有盘符），改成 `file:///C:/tmp/a.png` 或直接传路径。

## 版本

- 0.1.14 — `read_img` 常驻化（用户改判：原生声明无法隐藏，我方也不隐藏，一起常驻）：代码常量 `READ_IMG_VISIBILITY.hideOnCapable` 默认 `false`，`when` 短路放行且不查能力；拨回 `true` 即恢复 0.1.13 按步隐藏（需重新打包）。守卫与描述不变。
- 0.1.13 — `read_img` 按步可见性（[DESIGN-2026-12-13-readimg-visibility.md](../docs/read-img/DESIGN-2026-12-13-readimg-visibility.md) + 独立设计/代码评审）：注册加 host `when` 反向能力门——路由明确能识图时 `read_img` 不进该步声明、不可分发；纯文本/未知时照常出现。共享抽取后的能力查询实例（守卫与 `when` 共用去重/race）；描述去掉「chat model cannot view images」假断言，改条件表述。装入后被用户卸载的 0.1.12 不复用版本号与字节。
- 0.1.12 — 事故修复重做（设计稿 v3 + 两轮独立评审）：删除 `llm/stream` 声明层（主路径 options 冻结、声明 provider-owned，过滤从未生效；async handler 曾使整会话崩溃）；仅保留 `tools/pre-execute` async 守卫，按 `resolveModelInfo` 能力判定，明确纯文本拒绝 / 未知态拒绝（文案区分 + warn）；不跨调用缓存（进程内改声明无失效事件）；查询 10s race 强制超时。测试计数现查各套件。
- 0.1.11 — 按能力判定的第一版修复：`llm/stream` handler 做成 async 导致宿主分发崩溃（装机即整会话不可用，用户卸载）。版本号作废不复用；工作区后续改为同步+后台缓存，未发版即被 v3 设计取代。
- 0.1.6 — 评审修复四项：`engines.dsh` 去掉上界（`>=0.2.0-rc.2 <0.3.0` → `>=0.2.0-rc.2`，`check` 现在拒绝任何上界写法）；`file://` 带主机名改为**显式检查 `URL.hostname`**、两端一律拒绝（不再依赖 `fileURLToPath` 的平台差异），并在报错里指向 UNC 路径这一可用形式；`image.test.mjs` 与 `plugin.test.mjs` 去掉 POSIX 写死的期望（改用 `resolve`/`pathToFileURL`/`fileURLToPath` 生成，平台差异单独成用例）；`test:plugin` 不再需要 `node_modules`（测试自动从已安装的 dsh 解析两个宿主包）。用例 37→42，插件用例 11/11。live 用例未配置环境变量时改为明确 skip。文档同步「零绝对路径」。
- 0.1.5 — 评审修复：默认值数组不再被共享引用（`hideTools` 每次拷贝、`DEFAULTS.hideTools` 冻结）；`file://` 带主机名的报错带 `read_img:` 前缀；调用方取消不再被误报成超时；媒体类型改为**魔数优先**；响应体超过 4 MB 直接拒绝。用例 32→37、10→11。
- 0.1.4 — 新增 `hideTools`（默认 `["read_image"]`）：在 `llm/stream` 里过滤声明、在 `tools/pre-execute` 里拒绝调用，全程 fail-open。停用宿主那个永远拿不到内容的官方图像工具，避免模型误调。
- 0.1.3 — `maxTokens` 默认改为 20000；新增 `thinking` 配置（默认 `false`）。关闭时发送 `chat_template_kwargs: {enable_thinking: false}`：实测该端点从「300 token 用尽、正文为空」变为「6 token 直接作答」。`reasoning_effort: "none"` 经实测只把推理从 539 字符压到 265 字符、并未关闭，因此不发送。
- 0.1.2 — 修 0.1.1 的两个细节：缓存只存模型答案、路径后缀按调用方回显；工具级硬超时改为跟随配置值（+15s）。
- 0.1.1 — 模块化（`lib/cache.js`、`lib/image.js`、`lib/vision.js`）、补 30 个离线用例与 1 个 live 用例、错误分类。
- 0.1.0 — 首个可安装形态：单工具、单文件实现。
