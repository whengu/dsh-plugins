# dsh-drift-watch

长会话里的**旁路纠偏看门狗**：主模型可能在同一类动作上来回做、没有实质推进，自己发现不了。插件每隔一段很长的过程读一次会话，判断是否在原地打转；只有判为打转时，才在同一轮本来就要继续的步骤里追加一句很短的提醒。它只提醒，不拦截、不强迫、不唤醒。

**它不保存任何会话内容。** 内存里只有每会话的计数器、布尔值、轮次边界和**一条**待投递的提醒文案；没有消息副本、没有目标原文、没有步骤缓冲、没有摘要、没有工具输出缓存、没有判定理由，运行期也从不写会话日志。

> 状态：源码 `0.6.0`，**已入仓但未开发完、未经验证——禁止安装**。当前未装入任何 profile，实机 U1–U4 **未执行**；离线门禁 `pnpm run check` 通过仅证明离线逻辑，不证明实机可用。验收口径见 [HANDOFF.md](HANDOFF.md)（只存在于源码仓库，不在发布包里）。

## 它怎么工作

1. 监听 `session/event`，只给「产出了一条持久 `assistant/message` 的模型调用」计数。内容为空的 max-tokens 消息、被中断但有内容的消息也计入；失败重试（`assistant/attempt`）、压缩摘要、标题生成、插件自己的提醒都不计。
2. 每累计 `intervalModelCalls` 次（默认且下限 **30**）调用，且会话在监视范围内、`active` 打开、判定端点已配置、没有在飞或已排队的检查时，把 `lastCheckedCalls` 推进到当前计数，并用 `queueMicrotask` 排一次检查。计数在**调度点**推进，不是完成点，所以同一批调用不会触发两次。
3. 微任务里读一次 `agent.session.deriveMessages()` 的**当前完整投影**，逐条、逐块渲染成文本，POST 到配置的判定端点。
4. 判定只读一个字段：`verdict`（`aligned` / `drifting` / `unclear`）。不是 `drifting` 就结束。
5. `drifting` 时写入**唯一一条**待投递提醒 `{turn, text}`，`turn` 取自触发检查的那条 `assistant/message` 事件。
6. 该轮下一个 `agent/pre-step`（waterfall）：先 `await next()` 拿到下游决策；命中投递条件后返回 `{ ...decision, messages: [...decision.messages, reminder] }`。宿主随后自己把这条 `user/message` 落日志，模型在本次请求里看到它。
7. 任何判定失败、坏 JSON、上下文超限、内部异常都 **fail-open**：不插话、不写会话、不改变任何宿主行为，只记一行不含正文的日志。

判定请求在旁路异步执行，不阻塞 `session/event`、`agent/pre-step` 或任何宿主路径；一次检查最多一个在飞请求。

## 判定输入：整段当前会话，逐字

检查开始时调用一次 `agent.session.deriveMessages()`。它是宿主当前持久消息面（surface）的**完整投影**：

- **从会话头到当前**，不做任何切片、筛选、裁剪、去重、重排或摘要。**不截断、不改写、不删除任何内容**（唯一例外：工具输出可整条擦除）。
- 压缩（compaction）之后，投影的会话头就是压缩后的当前头；被压缩掉的内容不补读、不另存。
- `system` / `developer` / `user` / `assistant` / `tool` **5 种角色**全部保留；用户本人说的话与宿主注入的上下文按 `source.kind` 打标签区分（例如 `〔用户〕`、`〔AGENTS.md 基线〕`、`〔技能目录〕`、`〔压缩检查点（摘要，不是用户发言）〕`、`〔drift-watch 纠偏提醒〕`）。
- 内容按 `content` 数组原序输出，**7 种核心内容块**（`text` / `reasoning` / `image` / `file` / `tool-call` / `tool-addition` / `tool-removal`）逐字渲染：文本、思考、工具参数都不转义、不缩进、不折叠、不截断。未来扩展的未知块按 `〔unknown-block type=…〕` + `JSON.stringify(block)` 输出，不丢。
- `image` / `file` 只有引用元数据（名称、mediaType、字节数、尺寸），不读附件字节。
- 空内容的消息输出 `〔空内容〕`，不跳过。

**唯一允许整条擦除的内容是工具输出**（`role: 'tool'` 的消息）：

| `includeToolResults` | 输出 |
| --- | --- |
| `false`（默认） | 该条消息的 `content` 整条替换为 `〔工具输出已擦除〕`；消息头保留 `callId` 与 `isError` |
| `true` | 按上述规则逐字全送，**不截断** |

保留消息头是刻意的：工具调用与结果的配对、以及失败标志，本身就是打转信号。代价也要说清：默认擦除会削弱「同一个错误原文反复出现」这一层证据，只能从工具名、参数与 `isError` 看出重复失败；而开 `includeToolResults` 拿到的也不保证是工具当初输出的原文（宿主的压缩链可能改写过）。

发给判定模型的 `messages[1]` 是固定前言 + 上述全部渲染结果。`messages[0]` 是判定 system 提示：用户可改判定准则，但 JSON 输出契约由代码追加，改不动。

## 投递：同轮下一个 pre-step，绝不制造步骤

- 只在 `agent/pre-step`（waterfall）里投递：**同一轮内，判定回来后的第一个 pre-step 就投**，不设步数窗口；判定晚到几步也投，投递时机不影响是否送达。
- 轮次换了（用户新请求、Stop 后重开）就丢弃（`stale-turn`）。
- `active` 关闭、`watch` 范围不匹配、开口预算用尽（`deliveries >= maxPerSession`）、Stop 已在进行，都不投递。
- **不制造下一步**：只有本步本来就有消息进入（`decision.messages.length > 0`）或上一条已提交的 assistant 消息含 `tool-call`（工具续跑）时才追加；否则保留 `pending` 等下一个 pre-step，本轮结束就丢弃。
- 没有 inbox 写入、没有 `steer`/`inject`、没有撤回、没有新轮次。空闲会话里没有 pre-step 可挂，所以「提醒唤醒空闲会话」在机制上不可达。
- 提醒是固定的 `user` 消息：`source.kind = 'drift-watch'`、`form: 'notice'`、`summary: '疑似原地打转'`；文案没有占位符、没有计数、没有范围、没有依据。`reviewReminder` 留空回落到内置文案。

## 判定请求与失败分类

- 端点：`POST {baseURL 去掉尾部斜杠}/chat/completions`，`content-type: application/json`；`apiKey` 非空时带 `Authorization: Bearer`。
- 模型：默认用配置的专用判定模型；`followSessionModel: true` 时取 `session.requestHeader()?.config.model`，取不到回落到配置值。端点与密钥始终来自插件配置，不走宿主 provider 路由。
- 请求：`temperature: 0`、`stream: false`、`max_tokens = maxTokens`；整体超时 `timeoutMs`，与插件生命周期信号合并。
- 输出契约只认 `{"verdict":"aligned|drifting|unclear"}`；允许被代码块或解释包着，但 `verdict` 必须命中三值之一。**不采集 `reason` / `suggested_next`**。

| class | 触发条件 |
| --- | --- |
| `network` | fetch 抛错（DNS / 连接 / 重置） |
| `timeout` | 整体超时触发 |
| `http` | 非 2xx，且不是 401/403/413、正文也未命中超限特征 |
| `unauthorized` | 401 / 403 |
| `too-large` | 413，或 400 且正文命中 `context length` / `maximum context` / `too many tokens` / `request too large` / `max_tokens` 超限特征 |
| `oversize` | 响应正文超过 4 MiB |
| `bad-json` | 响应正文不是 JSON |
| `truncated` | `choices[0].finish_reason === 'length'` |
| `no-verdict` | 只有 `reasoning_content`、没有 `content` |
| `bad-verdict` | `verdict` 不在三值内 |
| `internal` | `runCheck` 内部异常（投影/渲染/请求构造抛错） |

**错误正文一律不写日志**（它可能回显整段会话），只落 class；超限判断只对正文做特征匹配。失败全部 fail-open。schema 非法的配置在插件装载前就被宿主拒绝；插件自身校验拒绝的值（例如 `reviewReminder` 含 `{{name}}`）会暂停检查并警告一次，修正后自动恢复。

## 配置：14 个字段

`enabled` 是装载开关，不 live：`false` 时完全不注册监听器，需要重载。其余 13 个字段都是 `volatile()`，在插件页保存后立即生效，不需要重载。

| # | 字段 | 默认 | live | 说明 |
| --- | --- | --- | --- | --- |
| 1 | `enabled` | `true` | 否 | 装载开关；`false` 时插件行存在但不注册任何监听器 |
| 2 | `active` | `true` | 是 | 运行期总开关：停调度、停投递；计数保留 |
| 3 | `baseURL` | `http://192.168.155.44:8000/llm-router-buss/v1` | 是 | 判定端点基址；空值 = 不送审 |
| 4 | `apiKey` | `''` | 是 | `role('secret')`；空值不带 authorization |
| 5 | `model` | `sen/deepseek-flash` | 是 | 专用判定模型；空值 = 不送审 |
| 6 | `followSessionModel` | `false` | 是 | 改成跟随会话当前模型；默认不跟随 |
| 7 | `maxTokens` | `60000` | 是 | 判定输出预算（思考与答案共用）；schema 不设上限 |
| 8 | `timeoutMs` | `180000` | 是 | 单次判定超时；上限 `2147483647` |
| 9 | `intervalModelCalls` | `30` | 是 | 每多少次 `assistant/message` 检查一次；**下限 30** |
| 10 | `reviewPrompt` | 内置判定准则 | 是 | 只配准则；JSON 契约由代码追加 |
| 11 | `reviewReminder` | 内置固定文案 | 是 | 固定文案，无占位符；清空回落默认 |
| 12 | `includeToolResults` | `false` | 是 | 唯一的内容擦除开关 |
| 13 | `maxPerSession` | `8` | 是 | 每会话累计**开口**上限；用尽后仍按间隔检查，只是不再插话；`0` = 只检查不插话 |
| 14 | `includeSubagents` | `false` | 是 | 是否也盯 `header.origin === 'subagent'` 的会话 |

- 配置只有这 14 个字段；没有任何内容裁剪、截断或字数上限键。
- 检查**没有开口上限**：`maxPerSession` 只限制插话，不限制送审。预算用尽后仍按 `intervalModelCalls` 继续检查。
- `apiKey` 不回显：留空 = 保持已存值，勾选「清除已存密钥」= 删除。
- 端点未配（`baseURL` 或 `model` 为空）：插件照常装载，记一次警告，不送审。schema 非法的配置由宿主在装载前拒绝；插件自身校验拒绝的值会暂停检查并记一次警告，修正后自动恢复。
- 计数器是进程内内存，重启或热装后从 0 开始；第一次检查仍读整段会话，所以热装只影响第一次检查的时机，不影响输入完整性。

### 插件页分组

侧栏 →「插件」→ `dsh-drift-watch` → 配置：

| 分组 | 字段 |
| --- | --- |
| **判定模型** | `baseURL` / `model` / `followSessionModel` / `apiKey` / `maxTokens` / `timeoutMs` |
| **纠偏节奏** | `intervalModelCalls` / `reviewPrompt` / `reviewReminder` |
| **剔除规则** | `includeToolResults` |
| **预算** | `maxPerSession` / `includeSubagents` / `active` |

页面只提交改动过的字段；数字留空保持当前值。v0.6 的提醒没有占位符替换：页面在保存前拒绝任何 `{{name}}`，运行期的 `readReminder` 同样拒绝，两端口径一致。

## 机制查法

| 环节 | 做什么 | 查法 |
| --- | --- | --- |
| 计数 | 只数 `assistant/message` | `lib/index.js` 的 `session/event` 监听器；`grep "assistant/message"` |
| 调度 | 到点推进 `lastCheckedCalls`，`queueMicrotask` | `lib/index.js` 的 `scheduleCheck` / `runCheck` |
| 输入 | `session.deriveMessages()` 整段 | `lib/index.js` 的 `runCheck`；`grep "deriveMessages"` |
| 渲染 | 5 角色 / 7 块逐字；工具输出整条擦除 | `lib/render.js` 的 `renderBlock` / `renderMessage` / `REVIEW_PREAMBLE` |
| 判定 | 独立端点，只读 `verdict` | `lib/review.js` 的 `callReviewer` / `parseVerdict`；失败类见 `classifyHttpFailure` |
| 投递 | `agent/pre-step` 追加进 `decision.messages` | `lib/index.js` 的 `agent/pre-step` 监听器 |
| 提醒形态 | `source.kind = 'drift-watch'` | `lib/index.js` 的 `reminderMessage` |
| 配置 | 14 字段 schema / 默认值 / 运行期校验 | `lib/index.js` 的 `Config`；`lib/settings.js` 的 `DEFAULTS` / `LIVE_FIELDS` / `resolveConfig` |
| 插件页 | `plugins.row.config` slot，key `<package>#<row id>` | `lib/client.js`；`cordis.patch.yml` |
| 语言与图标 | `locale/{zh,en}.json`、`icon.svg` | `scripts/check.mjs` 校验双语键与描述 |

日志行（都不含会话正文）：

- `drift-watch: review requested session=<id> modelCalls=<n> seq=<seq>`
- `drift-watch: review verdict=<verdict> session=<id> seq=<seq>`
- `drift-watch: review failed class=<class> [status=<n>] session=<id> seq=<seq>`
- `drift-watch: reminder queued session=<id> turn=<n> step=<n>`
- `drift-watch: reminder delivered session=<id> turn=<n> step=<n>`
- `drift-watch: reminder dropped reason=<reason> session=<id>`
- `drift-watch: review skipped reason=<reason> session=<id>`

## 已知限制

1. **整段会话会外发到配置的端点**：当前投影里有什么就送什么——系统提示、AGENTS.md、技能目录、用户全部发言、助手正文与思考、工具调用参数（工具输出默认擦除）。这是有意行为；部署前必须确认该端点可以接收这些内容。
2. **上下文超限时 fail-open**：整段会话加 `maxTokens` 超过判定模型窗口时，请求失败并分类为 `too-large`；不插话、不截断。会话被压缩后会重新变小，检查自然恢复。
3. **默认擦除工具输出会削弱重复错误信号**：模型只能看到「这次工具调用失败了」，看不到报错原文；同一工具、同样参数、连续失败仍可辨认。
4. **图片与文件只送元数据**：判定模型看不到截图像素或附件正文。
5. **思考块体量大**：推理模型的长思考逐字保留，可能比预期更早触发上下文超限。
6. **计数在热装后归零**：从装载时刻起重新计 30 次才会做第一次检查；输入仍是整段会话。
7. **判定端点与密钥由插件自持**：不走宿主凭据体系；`followSessionModel` 只跟随模型 id，不会改变端点、密钥或适配器。
8. **`maxPerSession` 用尽后仍会继续送审**：这是「持续看」的代价；要降成本只能调大 `intervalModelCalls` 或关掉 `active`。
9. **未安装**：本源码版本尚未装入任何 profile，也没有实机验收记录。按需求，未经用户核验不安装。

## 验证状态

- **离线门禁**：`pnpm run check`（静态检查 + `render` / `settings` / `review` / `client` / `host` 全部测试）。当前源码通过，详见 [HANDOFF.md](HANDOFF.md) 的 v0.6 记录。
- **实机**：U1–U4 **未执行**。不得把离线通过当作实机通过；U4 即使执行也只能人工观察、单独报告，不伪装成通过。

## 安装

**当前未安装。** 在用户核验并明确授权之后，安装步骤才是：

```powershell
pnpm run check
pnpm pack --pack-destination dist
```

在运行中的 Host 里：`plugin_manager` 的 `remove_bundle("dsh-drift-watch")` → `install_bundle("<绝对路径>/dist/<最新 tgz>")`。`application: "applied"` 即当场生效，不需要重启。**不要**用 `dsh plugin add` 做在线升级（另一个进程改 profile，运行中的 Host 不会重新求值模块），也**不要**给 `install_bundle` 传源码目录（会装成 `link:`）。

装没装现查：`Test-Path (Join-Path $env:USERPROFILE '.dsh\profiles\web\node_modules\dsh-drift-watch')`（`False` = 未安装）。安装形态：路径存在且 `(Get-Item <路径> -Force).LinkType` 为空 = 副本（正确）；`dsh plugin --profile web why dsh-drift-watch` 看来源与版本。

> 排错时不要把 `dsh --profile web --dump-config` 输出贴出去：它会打印插件 config 原文，含明文 `apiKey`。

## 版本

- `0.6.0` — 重做：不保存任何会话内容；输入改为 `deriveMessages()` 的整段当前会话并逐字渲染；每 ≥30 次 `assistant/message` 检查一次；投递改为 `agent/pre-step` 追加；配置收敛为 14 个字段；判定只读 `verdict`，失败全部 fail-open。**当前未安装。**
