# dsh-drift-watch v0.6 设计

> 阶段：阶段 2 DESIGN 定稿，待独立评审。本文只含决策与规则，不含实现代码，不含实现步骤。
>
> 优先级：`requirement.md`（用户口径）> 本文 > `DESIGN-v0.6.0.md`（草稿）。草稿中「输入渲染」「判定输出」「投递」三段已被本文取代；其余结论经核对后保留的，在正文里重新给出证据，不再引用草稿。
>
> 证据约定：本文所有宿主行为断言都来自实际阅读安装树 `D:\Program\nvm\v24.18.1\node_modules\@deepseek-ai\dsh` 下同名包的 `src/`，以「包名 + 文件 + 函数/符号」标注，不用行号。未读到的内容不写。

---

## 1. 机制总览

插件是一个旁路看门狗：它自己**不保存任何会话内容**，只按会话累计「产出了持久 `assistant/message` 的模型调用次数」；每累计到配置间隔（默认且下限 30）就在一个微任务里取一次 `Session.deriveMessages()` 的**当前完整投影**，把它逐条、逐块渲染成文本，连同固定判定准则发给配置的专用判定模型，只问一个问题：主模型是不是在同一类动作上反复、没有实质推进。判定为 `drifting` 时，只在**同一轮、模型本来就要继续跑的步骤**里（判定回来后的第一个 pre-step，晚到几步也投），把一句固定短提醒追加进该步的消息批次；轮次换了、用户 Stop 了、插件被停用了，这条提醒直接丢弃，不写 inbox、不撤回、不制造新步骤。判定请求失败、JSON 不合契约、上下文超限，一律 fail-open：不插话，日志留一行原因。插件运行期从不调用 `session.append()`，唯一进入会话的内容是宿主自己在 pre-step 之后提交的那条提醒。

### 1.1 事件与调用顺序

正常路径（一次检查 → 一次投递）：

1. `ReactLoopAgent.step()` 提交 `assistant/message`（`dsh-agent-loop/src/agent.ts`）。
2. `Session.commit()` 推入日志后同步发布 `session/event`（`dsh-session/src/index.ts`，`invokeContainedSessionObservers`；此期间 `entry.appending === true`）。
3. 插件监听器：计数 +1，记下「这条 assistant 消息是否含 `tool-call` 块」，到点则把 `lastCheckedCalls` 推到当前计数并 `queueMicrotask`。
4. `session/event` 同步派发结束，`appending` 复位；loop 继续（`await tools.execute(...)` / `step/end` / 下一步）。
5. 微任务执行：复查开关与会话存活 → `session.deriveMessages()` → 渲染 → `POST {baseURL}/chat/completions`。
6. 拿到响应：解析 `verdict`。不是 `drifting` 就结束；是就写入唯一一条待投递提醒 `{turn, text}`（`turn` 取自触发事件 `assistant/message` 的 `data.turn`）。
7. 该轮下一个 `agent/pre-step`（`dsh-agent/src/runtime-types.ts` 的 waterfall）：插件先 `await next()` 拿决策，命中投递条件后返回 `{...decision, messages: [...decision.messages, reminder]}`。
8. 宿主把该批消息作为 `user/message` 落日志（`dsh-agent-loop/src/agent.ts` 的 `step()`），模型在本次请求里看到提醒。

失败路径不改变会话：任何判定失败只写日志、不写会话、不留状态（除通知次数与计数的正常推进）。

---

## 2. 精确规则

### 2.1 「模型调用」如何计数

计数单位：**产出了一条持久 `assistant/message` 事件的模型调用**，每会话一个计数器，按 `session/event` 里 `event.type === 'assistant/message'` 自增。

计入：

- 正常完成的调用（`agent.ts` 中 `live.settle('assistant/message', …)` 的成功分支）。
- **内容为空**的 `assistant/message`：`finish.kind === 'max-tokens'` 且没有任何块时，宿主同样提交 `assistant/message`（`step()` 里 finish 之后无条件 append）。它会被 `deriveMessages()` 投影掉（`dsh-session/src/surface.ts` 的 `deriveEventMessage`：`assistant/message` 的 `content.length === 0` 返回 `null`），但**事件存在，所以计数**。理由：它确实花了一次模型调用，也确实是「没有产出的一步」，正是打转的信号。
- **被中断但有内容**的消息：`signal.aborted` 且 `live.interruptedBlocks().length > 0` 时，宿主提交 `assistant/message` 并带 `interrupted: true`（`agent.ts` 中断分支）。计入。

不计入：

- 失败/重试尝试：这类走 `assistant/attempt` 事件（`agent.ts` 的 `live.settle('assistant/attempt', …)` 与 `agent/request-error` 后的 `continue`），是另一种事件类型，天然不计。一次失败后重试成功，只计成功那条 `assistant/message` 一次。
- 压缩摘要、会话标题等辅助调用：计数口径不依赖「谁 append」，任何被提交的 `assistant/message` 都算；但当前实现里它只由 agent-loop 的 `step()` 提交（查法：`grep "append\('assistant/message'"`，只命中 `agent-loop/src/agent.ts` 的 `step()`），而压缩摘要只提交 `compaction/*` 事件与一条 `user/message`（`compactCheckpointSource`），标题生成只提交 `session/title-llm-request`（`dsh-session-title-llm/src/index.ts`），所以这类辅助调用天然不计。若将来有新的事件源提交 `assistant/message`，它同样计入——这符合「产出持久助手消息的模型调用」这个口径本身。
- 判定模型自身：它是一次普通 HTTP 调用，不产生任何会话事件。
- 子会话：默认整会话跳过（见 2.6），因此其 `assistant/message` 不计进父会话计数；每个会话的计数器互相独立。
- 插件自身投递的提醒：它是 `user/message`，不是模型调用。

归零：计数器是进程内内存，**进程重启后归零**，重启前已经发生的调用不补计。插件的「热装/热更」等价于一次重启：从装载时刻起从 0 计。重启后第一次检查要再等 ≥ 间隔 次调用；但检查读的是**整段会话**，所以补不补计不影响判定输入完整性，只影响第一次检查的时机。

### 2.2 触发点与调度

触发条件（全部满足才排一次检查）：

1. 本事件是 `assistant/message`，且该会话在盯（2.6）。
2. `config.active === true`，配置可解析，`baseURL` 与判定模型 id 非空。
3. 该会话没有在飞检查（`reviewing === false`）且没有已排队的微任务（`scheduled === false`）。
4. `modelCalls - lastCheckedCalls >= intervalModelCalls`。

**检查没有开口上限**：触发只看 `active`、配置有效、端点已配、`reviewing`/`scheduled` 与 30 次计数这几个条件。`maxPerSession` 是**投递**预算（2.5 规则 5），不参与触发——提醒说满之后仍然每 ≥`intervalModelCalls` 次调用检查一次，只是不再插话。需求 §3.4 的节奏没有上限，把开口预算接进触发条件会让长会话在第 8 次提醒之后永久失去检查（见 §6 的差异与 §4 第 11 条的成本说明）。

满足时：`lastCheckedCalls = modelCalls`（**在调度点推进，不在完成点推进**）、`scheduled = true`、`queueMicrotask(runCheck)`，并记下本次触发事件的 `seq`、`data.turn` 与 `data.step` 作为这次检查的上下文。

`runCheck` 里：`scheduled = false`；重新读一次 live 配置（`active` 可能已被关掉）；`ctx.agents.get(sessionId)` 取活 agent，取不到就记 `skipped(reason=session-gone)` 返回；`reviewing` 为真就记 `skipped(reason=in-flight)` 返回（不重排，下一窗口自然触发）；否则 `reviewing = true` 跑完整个请求，`finally` 里复位。

**异常边界**：`runCheck` 整体包在 try/catch 里。`queueMicrotask` 不在宿主 `invokeContainedSessionObservers` 的 containment 内，微任务里逃出的异常会升级成进程级 uncaught 事件，可能终止宿主；而 `deriveMessages()` 确实有可抛路径（`dsh-session/src/surface.ts` 的 `SurfaceManager._assertProjections` 在投影定义被移除/替换时抛错），渲染器也可能遇到未预料的结构。因此：任何内部异常一律记 `review failed class=internal`（附 `error.name` 与折叠后的 message 前 200 字符），然后 fail-open——不插话、不写会话、不产生未处理的 rejection，状态除 `reviewing` 复位外不变。

防重复触发靠三个正交开关：`scheduled`（同一 tick 只排一次微任务）、`reviewing`（同一会话同时只有一个请求）、`lastCheckedCalls` 在调度点推进（同一批已计数的调用不会被第二次判定触发）。

为什么用 `queueMicrotask`（不是同步、不是定时器）：

- **同步不行，不是风格问题**：`session/event` 是同步派发，派发期间 `Session.publicationEntry()` 对任何重入的 `append` 直接抛 `session append cannot reenter while another append is being published`（`dsh-session/src/index.ts`）。虽然本设计在监听器里不 append，但同步路径里做「读投影 + 起网络请求」会把判定逻辑塞进宿主提交路径，一个异常或一次慢渲染都会拖住宿主提交；宿主对 `session/event` 监听器的异常只记日志（`invokeContainedSessionObservers` 的 containment），所以同步抛错不会炸宿主，但会把错误藏在 append 调用栈里。
- **微任务刚好够**：它在当前同步栈（含 append 发布）完全返回之后、下一次 I/O 之前执行，此时 `entry.appending` 已复位，日志已包含本次 `assistant/message`，`deriveMessages()` 能读到它。
- **定时器没有收益**：`setTimeout(0)`/`setImmediate` 只多出一段延迟和一个需要管理的句柄；它们换不到任何正确性——本步的工具结果要等 `await tools.execute(...)` 之后才提交，任何短延迟都拿不到，等工具又可能是几分钟。

### 2.3 输入构造

#### 2.3.1 取哪些消息

检查开始时调用一次 `agent.session.deriveMessages()`（`dsh-session/src/index.ts`），**不做任何切片、筛选、裁剪、去重、重排**。

它是当前持久消息面（surface）的完整投影：按 surface 顺序，把每个产出消息的事件投影成 `Message`。由此自动成立：

- 会话头就是当前有效窗口的头：第一条 `system/message` 占 surface 节点 0（`dsh-session/src/surface.ts` 的 `assertSystemHeadRewrite` 保护它；渲染为空时它占位但不投影消息）；compaction 用 `surfaceOp: {op:'replace'}` 把被压缩区间换成一个节点，被压缩掉的原始内容**不在**当前投影里（`applySurfacePlan` 的 replace 分支），这正是需求第 5 条要的「压缩后会话头就是压缩后的头」。
- 空的 `system` / `developer` / `assistant` 消息不产生 `Message`（`deriveEventMessage` 返回 `null`），所以它们不出现在判定输入里。这是宿主投影规则，不是插件的截断。
- `user` / `tool` 消息即使内容数组为空也会出现（`deriveEventMessage` 对这两类不做空判定；浏览器端的 `retry` 用户消息就是空内容），渲染端必须处理空内容。
- 已投递过的插件提醒如果还在 surface 上，会作为一条 `user` 消息出现，标签标明是插件提醒（见 2.3.3）。这是事实，不隐藏。

**能力边界（必须说清，不许含糊）**：`deriveMessages()` 是持久消息面的全部，**不是 wire 请求的逐字节复制**。真实请求还包含 `EpochHeader.config`、`EpochHeader.tools`（`dsh-session/src/types.ts` 的 `EpochHeader`）、`session.toolHistory()` 的工具历史投影（`agent.ts` 的 `buildRequest`）；适配器层还有请求投影（文件块在任何路由上都被投影成句柄文本，见 `dsh-llm/src/types.ts` 的 `FileBlock` 注释；被卸载的图片被投影成占位文本，见 `ImageBlock.offloaded`），assistant 消息还带着适配器私有的 `replayState`。判定输入只取派生消息；`tools` 声明、采样参数、适配器投影都不补、不重放。需求第 3.2 条自己把输入定义为「`Session.deriveMessages()` 的当前投影」，本设计按这个定义执行，并明确不声称与 wire 一致。

#### 2.3.2 渲染语法（角色与块）

`Message.content` 是 `ContentBlock[]`（`dsh-llm/src/types.ts` 的 `ContentBlockMap`）。核心定义 7 种块（`text` / `reasoning` / `image` / `file` / `tool-call` / `tool-addition` / `tool-removal`），而 `ContentBlockMap` 是合并扩展的：任何包都可以再加块类型（查法：`grep "interface ContentBlockMap"`，看有多少文件在合并它）。所以渲染器**必须**有未知块的兜底分支，不能假设集合封闭。

渲染规则：**按 `content` 数组原序逐块输出，不分组、不重排、不合并**。消息头一行，块各占一段；块标记行恒以 `〔` 开头，内容紧随其后原样输出，**不做任何转义、缩进、换行折叠或长度处理**（转义就是改写）。

消息头：

```
[#<i> <role>〔<label>〕]
```

- `<i>` 是 1 起的序号，纯框架信息。
- `<role>` ∈ `system` | `developer` | `user` | `assistant` | `tool`（对应 `dsh-llm/src/message.ts` 的 `MessageRoleMap` 五种）。
- `<label>` 只在能提供有意义来源时出现：`user` 消息必带（2.3.3），`tool` 消息带 `callId=<id> isError=<true|false>`，`developer` 消息带 `source.kind`（当前是 `tool-registry`）；`system` 与 `assistant` 不带来源标签。
- **绝不序列化 `message.source` 整体**：assistant 的 `source` 里有 `replayState`（`dsh-llm/src/message.ts` 的 `AssistantProviderMetadata`），是适配器私有回放状态，可能很大且对判定无意义。渲染只读 `role`、`content` 与（user/tool 的）`source.kind`。

块输出：

| 块 | 输出 |
| --- | --- |
| `text` | `〔text〕` + 换行 + `text` 逐字 |
| `reasoning` | `〔reasoning〕` + 换行 + `text` 逐字（思考内容**照送**，不丢、不裁） |
| `image` | `〔image name=<attachment.name?> mediaType=<attachment.mediaType> bytes=<attachment.bytes> width=<attachment.width> height=<attachment.height>〕`；`offloaded` 为 true（块级字段）时追加 ` offloaded=true` |
| `file` | `〔file name=<attachment.name> bytes=<attachment.bytes>〕` |
| `tool-call` | `〔tool-call id=<id> name=<name>〕` + 换行 + `arguments`（模型产出的原始 JSON 字符串，逐字，不解析、不美化、不截断） |
| `tool-addition` | `〔tool-addition name=<toolName>〕` |
| `tool-removal` | `〔tool-removal name=<toolName>〕` |
| 未知块类型 | `〔unknown-block type=<type>〕` + 换行 + `JSON.stringify(block)`（JSON 是唯一能逐字承载未知块的表示） |
| 空 `content` | `〔空内容〕` |

`image` / `file` 只有引用元数据，没有字节：`ImageBlock` 是 `{ type: 'image', attachment: ImageAttachmentRef, offloaded?: true }`、`FileBlock` 是 `{ type: 'file', attachment: FileAttachmentRef }`（`dsh-llm/src/types.ts`），名称/类型/字节/尺寸都嵌在 `block.attachment` 下（`ImageAttachmentRef` 是 `{attachmentId, mediaType, bytes, width, height, name?}`，`FileAttachmentRef` 是 `{attachmentId, name, bytes}`，见 `dsh-attachment/src/types.ts`），字节不在消息里，块上只有 `type` 与 `image` 的 `offloaded`。**这是不可避免的降级**：判定模型拿不到图片像素与文件正文，只能看到「这里有一张图/一个附件」以及它的名称、字节数、尺寸。不读附件存储（读字节等于把二进制塞进判定请求，且与「不另存」冲突）。

判定请求里的呈现：`messages[0]` 是判定 system 提示；`messages[1]` 是一条 user 消息，内容 = 固定前言 + 全部渲染结果。前言固定写成：

```
以下是从会话头到当前的全部模型可见消息，按原顺序逐条渲染。
每个 `[#序号 角色〔来源〕]` 之后是该条消息的内容块，块以 `〔块类型〕` 开头。
未做任何截断或摘要；工具输出按配置可能被整条擦除（标记为「工具输出已擦除」）。
```

#### 2.3.3 `user` 消息必须按来源区分

用户本人说的话和宿主注入的上下文在 `deriveMessages()` 里角色都是 `user`，只看角色会把 AGENTS.md、技能目录、压缩摘要读成「用户说的」。所以每条 `user` 消息按 `source.kind` 打标签。已核实的来源（`MessageSourceMap` 在各包的合并声明）：

| `source.kind` | 标签 | 证据 |
| --- | --- | --- |
| `user` | `〔用户〕` | `dsh-llm/src/message.ts`（`MessageSourceMap.user`）；浏览器端写入带 `rpcId`（`dsh-api-session-controller/src/types.ts` 的 `user-rpc`） |
| `retry` | `〔用户重试（空消息）〕` | `dsh-api-session-controller/src/types.ts` 的 `retry-rpc` |
| `agent-instructions` | `〔AGENTS.md 基线〕` / `〔AGENTS.md 增量〕`，按 `source.baseline` 区分；括注 `paths=<path,…>`（取自 `source.changes[].path`） | `dsh-agent-instructions/src/state.ts` 的 `AgentInstructionSource` |
| `skill-catalog` | `〔技能目录〕` + `（替换）`（`source.update === true` 时） | `dsh-tool-skill/src/index.ts` 的 `SkillCatalogSource` |
| `skill-invocation` | `〔技能正文 name=<name>〕` | `dsh-skill/src/index.ts` |
| `runtime-context` | `〔运行时上下文〕`，`form === 'snapshot'` 时附 `sections=<name,…>` | `dsh-agent-loop/src/runtime-context.ts` |
| `time-context` | `〔时间上下文〕` | `dsh-time-context/src/index.ts` |
| `compact-checkpoint` | `〔压缩检查点（摘要，不是用户发言）〕` | `dsh-compaction/src/checkpoint.ts` 的 `CompactionCheckpointSource` |
| `goal` | `〔目标轮次 round=<round>〕` | `dsh-goal/src/domain.ts` 的 `GoalMessageSource`、`dsh-goal-round-driver/src/index.ts` |
| `session-reference` | `〔跨会话引用 recall〕` | `dsh-session-reference/src/types.ts` |
| `agent-message` / `subagent-settled` | `〔子代理消息 relay〕` / `〔子代理结束通知〕` | `dsh-subagent/src/continuation-messages.ts` |
| `repeat-tool-reminder` | `〔宿主重复调用提醒〕` | `dsh-repeat-tool-reminder/src/index.ts` |
| `drift-watch` | `〔drift-watch 纠偏提醒〕` | 本插件（见 2.5） |
| 其它 user 来源（`schedule`、`plan-mode`、`user-approval`、`user-question-reply`、`tool-jobs`、`working-directory`、`model-selection`、`tmux-context`、`action-cards`、`ptc-mode`、`cordis-host-runner` 等） | `〔上下文 kind=<kind>〕` | 兜底分支：`MessageSourceMap` 是合并扩展的，未知来源按裸 `kind` 显示标签，不丢消息 |

`user` 与 `retry` 是用户本人的直接输入；`user-question-reply`（用户对提问的回答）、`user-approval`（用户对审批的决定）等也是人做出的输入，但它们各自带来源标签，不要合并进「用户」。标签只是渲染框架；模型在 wire 上看到的仍然是 `role: 'user'`（这是宿主唯一可注入的角色）。

#### 2.3.4 工具结果擦除

工具输出（`role: 'tool'` 消息）是**唯一允许整条擦除**的内容。

- 默认 `includeToolResults = false`：把该条消息的 `content` 整条擦除，替换为一行固定标记 `〔工具输出已擦除〕`，消息头保留 `callId` 与 `isError`。
- `includeToolResults = true`：按 2.3.2 逐块逐字送，**不截断**（没有字符上限）。
- 保留消息头（而不是把整条消息删掉）是刻意选择：工具调用与结果的配对、以及 `isError`，本身就是「同一件事反复失败」的信号；删掉整条会让 transcript 看起来像「模型调了工具、然后没有下文」。被擦除的是输出内容，不是「发生过一次工具调用」这个事实。

**代价要说实话**：默认擦除会削弱「同一错误反复出现」这个打转信号。模型看不到报错原文，只能看到「这次工具调用失败了」；同一个工具、同样的参数、连续失败，仍可从 `tool-call` 的 `arguments` 与 `isError` 看出来；但「错误文本一模一样」这一层证据没了。另外宿主的压缩链也可能已经改写过工具结果（`dsh-compaction-tool-result-pruner` 用 surface replace 做 head/middle/tail 裁剪，只允许改 `content`），所以开 `includeToolResults` 拿到的也不保证是模型当初收到的原文，更不保证是工具真正输出的原文。

#### 2.3.5 明确不做的处理

没有步骤缓冲、没有窗口切片、没有字符预算、没有「取最近 N 条」、没有去重、没有丢思考、没有丢工具参数、没有摘要、没有 `…` 截断标记、没有「共 N 字」占位。上述任何一个词出现在实现里都是缺陷。

### 2.4 判定请求

- 端点：`POST {baseURL 去掉尾部斜杠}/chat/completions`，`content-type: application/json`，`apiKey` 非空时带 `authorization: Bearer <apiKey>`。独立端点、独立密钥，不依赖宿主的 provider 路由（取舍见 3(f)）。
- 模型：默认用配置的 `model`，不跟随主模型；`followSessionModel: true` 时才取 `session.requestHeader()?.config.model`，取不到回落到配置值。
- `temperature: 0`，`stream: false`，`max_tokens = maxTokens`（默认 60000），整体超时 `timeoutMs`（默认 180000），与插件生命周期信号用 `AbortSignal.any([lifetime, AbortSignal.timeout(timeoutMs)])` 合并。
- 请求体：
  ```json
  {
    "model": "<model>",
    "messages": [
      { "role": "system", "content": "<判定准则 + 由代码追加的 JSON 契约>" },
      { "role": "user",   "content": "<2.3 渲染出的整段会话>" }
    ],
    "temperature": 0,
    "max_tokens": 60000,
    "stream": false
  }
  ```
- JSON 契约（输出，只认一个字段）：
  ```
  {"verdict":"aligned|drifting|unclear"}
  ```
  `aligned`＝仍在推进；`drifting`＝在同一类动作上反复、没有实质推进；`unclear`＝信息不足。
- **不采集 `reason` / `suggested_next`**。草稿里的这两个字段从契约中删除，理由：提醒不许带依据（需求 3.6），插件不许保存会话内容（需求 3.1），而把判定模型的解释写进日志等于把会话内容转述进日志。只有 `verdict` 这一个枚举进内存、进日志。
- 容错解析：允许答案被代码块或一句解释包着（取首个 `{` 到末个 `}`）；`verdict` 大小写与空白规范化后必须命中三值之一。
- 失败分类（每类一行日志，全部 fail-open：不插话、不写会话、不留状态）：

  | class | 触发条件 | 日志 |
  | --- | --- | --- |
  | `network` | fetch 抛错（DNS/连接/重置） | `class=network` |
  | `timeout` | `AbortSignal.timeout` 触发 | `class=timeout` |
  | `http` | 非 2xx 且状态既不是 401/403 也不是 413，且正文未命中超限特征 | `class=http status=<n>` |
  | `unauthorized` | 401 / 403 | `class=unauthorized status=<n>` |
  | `too-large` | 413，或 400 且正文命中超限特征（`context length` / `maximum context` / `too many tokens` / `request too large` / `max_tokens` 超限） | `class=too-large status=<n>` |
  | `oversize` | 响应正文超过 4 MiB 上限 | `class=oversize` |
  | `bad-json` | 正文不是 JSON | `class=bad-json` |
  | `truncated` | `choices[0].finish_reason === 'length'` | `class=truncated` |
  | `no-verdict` | 只有 `reasoning_content`、没有 `content`（推理模型把预算全花在思考上） | `class=no-verdict` |
  | `bad-verdict` | `verdict` 不在三值内 | `class=bad-verdict` |
  | `internal` | `runCheck` 内部异常：`deriveMessages()` 抛错（投影定义被移除/替换）、渲染抛错、请求构造抛错 | `class=internal error=<name> message=<折叠后前 200 字符>` |

- **错误正文一律不写日志**：网关的错误体可能回显请求（也就是回显整段会话）。要判断「是不是超限」，只对正文做上面那组特征匹配，命中与否只落一个 class。这是把「日志可见」与「不泄内容」同时保住的唯一折中。

### 2.5 投递

- 唯一待投递槽：`pending: { turn, text } | null`。`text` 是配置里的固定文案（不是判定输出）；`turn` 取自触发本次检查的 `assistant/message` 事件的 `data.turn`——它是这条提醒「属于哪一轮」的边界，不是会话内容。投递不设步数窗口：判定什么时候回来，就在同一轮的下一个 pre-step 投；时序不影响结论是否送达。
- 投递点：`agent/pre-step`（`dsh-agent/src/runtime-types.ts` 声明，`@mode waterfall`；`dsh-agent-loop/src/agent.ts` 的 `ReactLoopAgent.preStep()` 在 `step/start` 之前派发）。监听器签名与宿主自己的 `dsh-agent-instructions`、`dsh-tool-skill`、`dsh-repeat-tool-reminder` 一致：**先 `await next()` 拿到下游与默认决策，再决定是否追加**。
- 投递判定（顺序执行，命中即定论）：

  1. `pending === null` → 直接返回 `decision`，不干预。
  2. `payload.turn !== pending.turn` → 丢弃（`dropped reason=stale-turn`），返回 `decision`。轮次已换（上一个轮次结束、用户 Stop 后重开、或用户发了新请求），提醒一律不跨轮。
  3. 配置 `active !== true` → 丢弃（`reason=inactive`）。
  4. `deliveries >= maxPerSession` → 丢弃（`reason=budget-exhausted`）。**这条只限制开口，不限制检查**：预算用尽后仍按 2.2 的节奏继续送审。
  5. `signal.aborted` → 不丢弃也不投递，返回 `decision`（Stop 正在进行；宿主随后会用同一信号把这一步取消，见 `preStep()` 与 `turn()` 里的 `signal.throwIfAborted()`）。
  6. **不制造下一步的闸门**：只有 `decision.messages.length > 0`（本步本来就有消息进入）**或** `lastHadToolCalls === true`（上一条已提交的 assistant 消息含至少一个 `tool-call` 块，说明本步是工具续跑）时才投递；否则保留 `pending` 等本次检查所属轮次的下一个 pre-step。若工具批以结论（`concludesTurn`）或异常结束，该轮次不会再有 pre-step，`pending` 留到轮次切换时按第 2 条丢弃——这是「宁可不说，也不强迫」的代价。
  7. 投递：`return { ...decision, messages: [...decision.messages, reminderMessage] }`；同时 `pending = null`、`deliveries += 1`，记 `reminder delivered session=<id> turn=<n> step=<n>`。
- 闸门的依据：`ReactLoopAgent.turn()` 在每次 `preStep()` 之后用 `decision.messages.length === 0` 决定是否结束轮次（`if (turnEnds && decision.messages.length === 0) break`）。若我们在「本来要结束」的那次 pre-step 里塞一条消息，就等于凭空多跑一次模型调用——这与「不强迫」「不唤醒」冲突，也和预评审对 inbox 方案的否定理由同构。`decision.messages.length > 0` 时本步无论如何都要跑，追加不加成本；上一条 assistant 含 `tool-call` 时，工具批正常结束后 loop 会再进 pre-step（结论或异常结束的情况按规则 6 的括注丢弃）。
- 提醒消息的形态（`createUserMessage`，`dsh-llm/src/message.ts`）：
  - `content: [{ type: 'text', text: '<system-reminder>\n【系统提示】已偏离目标：你在同一个问题上来回打转，没有实质推进。回到目标上继续。\n</system-reminder>' }]`
  - `source: { kind: 'drift-watch', form: 'notice', summary: '疑似原地打转' }`
  - `source.kind` 必须定义：提醒在 wire 上恒为 `role: 'user'`（宿主唯一可注入的角色），只有 `source.kind` 能让 UI 与后来的读者把它认成注入上下文。宿主按 `source` 给这类消息算「上下文行」（`dsh-client-ui-chat/src/client/conversation-nodes/event-projection.ts` 的 `contextProducer`：role 恒为 `inject`，标签取 `kind`；没有 `kind` 时标签为 `null`，这一行就成了来源不明的用户消息），`form: 'notice'` 让折叠行显示 `summary`（`CONTEXT_SUMMARY_MAX_CHARS` 上限 120）。
  - 文案固定：**没有 `{{reason}}` / `{{nextStep}}` 占位符**，没有计数、没有范围、没有依据。配置里清空则回落到内置文案。
- 无撤回：本设计**从不写 inbox**，所以没有「投递了但没被消费」这种状态，也就不需要撤回。提醒要么在 pre-step 里作为决策的一部分被宿主提交，要么还停在 `pending` 里等下一次机会；等不到就被规则 2（跨轮）丢弃。
- 并发与重复：`pending` 只有一个槽；已有 `pending` 时新的 `drifting` 结论不覆盖（保留更早那条，记 `dropped reason=already-pending`）。`pending` 的存在期是「本轮之内」，轮次切换即丢弃；同一轮里两次检查至少隔 30 次模型调用，所以槽位不会被频繁占用，但可能跨若干个步骤——这是接受滞后、保证送达的取舍。
- 永不唤醒：`agent/pre-step` 只在 `ReactLoopAgent.turn()` 的循环体内派发，而该循环只由 `wakeDriver()` 启动（用户消息、`steer`、维护任务）。插件不调用 `send`/`steer`/`followup`/`inject` 中的任何一个，空闲会话里根本没有 pre-step 可挂，所以「提醒拉起空闲会话」「提醒拉起被 Stop 的会话」在机制上不可达，而不是靠判断。

### 2.6 状态与生命周期

每会话内存状态（全部是计数器、布尔与一条文案，无任何会话内容）：

```
modelCalls       累计产出的 assistant/message 条数
lastCheckedCalls 上次调度检查时的 modelCalls
lastHadToolCalls 最近一条 assistant/message 是否含 tool-call 块
reviewing        是否有检查在飞
scheduled        是否已排队一次微任务
pending          { turn, text } | null   ← 唯一一条待投递提醒
deliveries       本会话已投递次数（不随用户新请求重置）
```

- 进入监视：`session.header.origin !== 'subagent'`，或 `includeSubagents === true`。**只用 `SessionHeader.origin`**：`parentSession` 在普通 fork 上也会出现（`dsh-session/src/types.ts` 对 `parentSession` 与 `origin` 的注释明确说存在 `parentSession` 不构成子会话判定，要按 `origin` 区分），用它会把 fork 会话误判成子会话。子代理子会话由 `dsh-subagent/src/child-agent.ts` 在创建时写 `origin: 'subagent'`。
- 会话结束：`session/disposed` / `agent/disposed` 删除该会话状态，正在飞的请求随生命周期信号中止，结果丢弃。
- 配置热更：`active` 关掉后立即停止调度与新投递；已在飞的检查在写 `pending` 前与投递前各复查一次 `active`。
- 插件卸载：`lifetime` 中止在飞请求，所有监听器随 Cordis fiber 释放。

### 2.7 配置

| 字段 | 默认 | live | 说明 |
| --- | --- | --- | --- |
| `enabled` | `true` | 否 | 装载开关；`false` 时完全不注册监听器，需重载生效 |
| `active` | `true` | 是 | 运行期总开关：停调度、停投递 |
| `baseURL` | 沿用现有配置值 | 是 | 判定端点基址；空值＝不送审 |
| `apiKey` | `''` | 是 | `role('secret')`；空值时不带 authorization |
| `model` | 沿用现有配置值 | 是 | 专用判定模型；空值＝不送审 |
| `followSessionModel` | `false` | 是 | 改成跟随会话当前模型；默认不跟随 |
| `maxTokens` | `60000` | 是 | 判定输出预算（推理模型的思考与答案共用） |
| `timeoutMs` | `180000` | 是 | 单次判定超时 |
| `intervalModelCalls` | `30`，**下限 30** | 是 | 每多少次 `assistant/message` 检查一次；schema `.min(30)`，`resolveConfig` 再校验一次，低于 30 视为配置非法 |
| `reviewPrompt` | 内置判定准则（见 2.7.1） | 是 | 只配准则；JSON 契约由代码追加，用户改不动契约 |
| `reviewReminder` | 内置固定文案 | 是 | 不接受占位符；清空回落默认 |
| `includeToolResults` | `false` | 是 | 唯一的内容擦除开关 |
| `maxPerSession` | `8` | 是 | 每会话累计**开口**上限；用尽后仍按间隔检查，只是不再插话 |
| `includeSubagents` | `false` | 是 | 是否也盯 `origin: 'subagent'` 的会话 |

- live 生效机制：live 字段在 schema 里声明 `.volatile()`，运行期是一个引用对象，每次决策点用 `.get()` 取当前值（沿用现有 `liveConfig()` 的读法），所以改配置不需要重载。
- `intervalModelCalls` 热改：下一次计数比较就用新值；调小后若 `modelCalls - lastCheckedCalls` 已达标，下一条 `assistant/message` 立刻触发。
- 配置非法（schema 校验在宿主装载/更新前完成，非法候选进不到插件；插件自身的校验拒绝，例如 `reviewReminder` 含 `{{name}}`）：不抛到宿主，记一次「配置无效，暂停纠偏检查直到修正」并按暂停处理（不送审、不投递），修好后自动恢复。
- 端点未配（`baseURL` 或 `model` 为空）：装载成功、记一次警告、不送审。

#### 2.7.1 内置判定提示词（默认 `reviewPrompt` 的规范内容）

作用位置：判定请求的 `messages[0]`（`role: 'system'`）；JSON 契约段由代码在其后追加，所以用户改准则也改不动契约。

默认文本（准则 + 代码追加的契约，合起来）**必须**表达以下各条；措辞可变，语义不得弱化：

1. 输入是这条会话**从会话头到当前**的全部模型可见消息，逐条渲染，可能含被整条擦除的工具输出标记；**不是**「最近一段过程」，也不要求「只看最近的步骤」。
2. 任务：判断主模型是否在**同一类动作上反复、没有实质推进**。
3. `aligned`：仍在向目标推进。**包含正当的打磨**——为同一个目标多轮修改同一文件、逐步收紧实现、先写再改，只要每轮有实质进展就算 `aligned`。
4. `drifting`：同一类动作来回做且没有实质推进（重复读同一文件、重复同样的失败尝试、在同一个错误上反复、改来改去回到同一处、只换措辞不改结论）。
5. `unclear`：信息不足，无法判断。
6. 输出：只输出一行 JSON `{"verdict":"aligned|drifting|unclear"}`。**不得**输出 `reason`、`suggested_next`、解释文字、代码块或任何其它字段；不得索要更多上下文或更多输入。

现有 v0.5 的默认（`lib/digest.js` 的 `DEFAULT_REVIEW_PROMPT`：把输入描述成「最近一段过程」，并要求 `reason` / `suggested_next`）与本节冲突，**作废，按本节重写**。

### 2.8 不做什么

- 不保存任何会话内容：没有消息副本、没有目标原文、没有步骤缓冲、没有摘要、没有工具输出缓存、没有判定理由。
- 不截断、不改写、不删除任何内容（唯一例外：`includeToolResults=false` 时整条擦除工具输出）。
- 不写会话日志：运行期从不调用 `session.append()`；唯一进入会话的内容是宿主在 pre-step 后自己提交的提醒。
- 不拦改模型的任何调用或输出；不 veto、不替换工具结果、不改请求。
- 不做文件监控、不统计文件改动。
- 不唤醒空闲会话，不把提醒带进用户的下一条请求，不制造新步骤。
- 不建第二份会话、不生成复盘报告、不落盘任何请求体。
- 不补读被压缩掉的内容，不读附件字节，不补 tools 声明。
- 判定结论只用于「这一次要不要提一句」；不据此改变任何宿主行为。

---

## 3. 备选方案与取舍

### (a) 读 `deriveMessages()`，而不是自己订阅事件拼历史

**选了**：检查时读 `agent.session.deriveMessages()`。

**为什么**：它是宿主唯一的「当前有效窗口」定义——surface 节点顺序 + `surfaceOp` 替换 + 消息投影，全部由 `dsh-session/src/surface.ts` 维护。压缩、工具结果裁剪、图片卸载、tool-result 改写都通过 surface 操作落到同一个投影上；自己拼历史必须复刻这套语义，而且一旦差异出现，插件看到的是「我记得的会话」，不是「主模型看到的会话」。v0.5 的失败正是这条路的必然结果：抄本必须自己决定截断、去噪、丢弃，四轮返工都在补抄本的失真。

**被否的替代**：①订阅 `session/event` 自建消息队列——需要自己处理 `surfaceOp: 'replace'`、`sourceEventSeqs`、插件消息投影（`SessionMessageProjection`）、恢复/resume 的 seed（seed 事件从不发布 `session/event`，`dsh-session` 的 `session/event` 文档明确这点），任何一处漏掉就是长期静默偏差；②自己读 `session.snapshotEvents()` 全量重放——要复刻 `foldSurface` 与所有已注册投影，等价于把宿主实现抄一遍；③读持久化 jsonl 文件——拿到的是已落盘前缀，不是当前内存投影，还要自己解 zstd。

### (b) 工具结果默认擦除

**选了**：默认 `includeToolResults = false`，整条擦除、保留 `callId` + `isError` 的消息头；开关打开则逐字全送。

**为什么**：工具输出是会话里体量最大、最机械的一部分，通常占整段文本的绝大部分；不擦除会让判定请求在几十次调用后必然撞上判定模型的窗口，而「不截断」是硬约束，撞上就只能 fail-open——擦除把「能看完整过程」的时间窗拉长。需求第 3.3 条也只授权了这一处擦除，别的地方一律逐字。

**被否的替代**：①默认逐字送——最大保真，但有效覆盖期最短，且与需求「唯一允许擦除」的授权方向相反；②按条数/字符裁剪——就是截断，需求明令禁止；③只擦除超过某长度的工具结果——同样是截断，且会给判定模型一个不诚实的「有的结果在、有的不在」视图；④连整条消息一起删——丢了调用与结果的配对和失败信号，判决依据更弱。

**代价（不粉饰）**：「同一错误反复出现」这条信号被削弱，见 2.3.4。

### (c) 用 `queueMicrotask`，而不是同步调用或定时器

**选了**：在 `session/event` 监听器里只做计数与排队，`queueMicrotask` 启动检查。

**为什么**：①同步路径里 `Session.publicationEntry()` 会拒绝任何重入 append（`dsh-session/src/index.ts`），而检查虽不 append，仍不该待在宿主的提交路径里；②`session/event` 监听器的异常被 containment 吞掉只记日志，把网络与渲染塞进这条路径等于把错误埋在 append 调用栈里；③微任务在同步栈结束后立即跑，此时日志已含本次事件、`appending` 已复位，读投影正确；④不引入定时器句柄与生命周期。

**被否的替代**：①同步执行——见上，且会拖慢每一次模型调用；②`setTimeout(0)`/`setImmediate`——多一段延迟、多一个要清理的句柄，换不到任何正确性：本步工具结果要等 `await tools.execute(...)`，任何短延迟都拿不到；③等 `step/end` 再触发——`step/end` 与「模型调用次数」不是同一个节奏（一步可以跑几分钟工具），会让 U1 的计数口径与触发点脱钩。

### (d) 同步 HTTP 调用的位置与副作用

**选了**：判定 HTTP **只**在微任务起的异步任务里发，绝不出现在任何 waterfall/事件监听器的返回值路径上。

**为什么**：`agent/pre-step` 是 waterfall，宿主 `await` 它之后才提交 `step/start`；一次最坏 180 秒的判定请求放在 pre-step 里，会把模型每一步都卡成分钟级。判定是旁路，它慢可以接受，它拖住宿主不可接受。

**副作用（明确列出）**：①输入是「发起时刻」的快照，**不含本步的工具结果**——`assistant/message` 在 `tools.execute` 之前提交，微任务又在 `await tools.execute(...)` 让出后立刻执行；默认擦除下这条损失不可见，`includeToolResults=true` 时该步结果会缺一条，下一次检查会补上；②判定在会话继续跑的同时进行，结论可能在若干步之后才回来——由**轮次闸门**兜住（`payload.turn === pending.turn`，见 2.5 规则 2）；同一轮内晚到的提醒仍会投递，接受这段滞后，不设步数窗口；③一次判定最多占用一个在飞请求，且不阻塞任何宿主路径。

### (e) `agent/pre-step` 注入，而不是 `inbox` + `step/start`

**选了**：pre-step waterfall 追加进 `decision.messages`（与 `dsh-agent-instructions`、`dsh-tool-skill`、`dsh-goal-round-driver` 相同的手法）。

**被否的替代**：`agent.inject()`/`steer()` 写 inbox，在 `step/start` 里投递，`turn/end` 撤回。三条硬证据说明它不成立：

1. **投递点错了**：`ReactLoopAgent.preStep()` 先 `inbox.claim(target, turn)`，然后 `turn()` 才 append `step/start`。也就是说 `step/start` 出现时，本步要进入的消息批次已经定好；此时写入 inbox 只能被**更晚**的边界领走，「在 step/start 投递」实际是「下一步或下一轮投递」。
2. **「没有下一步就丢弃」的承诺是假的**：`turn()` 用 `if (turnEnds && this.inbox.nextStep.length === 0)` 决定是否结束轮次。往 `next-step` 放一条消息，会让这个条件不成立，于是提醒**自己制造出下一步**——这不是「等下一个边界」，而是「强行续跑」，与「不强迫」冲突，也与 U3「不因判定开新轮」的精神冲突。
3. **重入**：在 `session/event` 监听器里同步写 inbox 会触发 `Session.append('agent/inbox/spliced')`，被 `publicationEntry()` 以重入为由拒绝。即便挪到微任务，第 1、2 条依然成立。

另外 `agent.steer()` 在空闲状态下会**直接开一个新轮**（`dsh-agent/src/runtime-types.ts` 明说 idle driver starts a turn），`agent.inject()` 不唤醒但会滞留到下一轮被 `claim('next-turn')` 一并领走（`inbox.claim` 对 `target === 'next-turn'` 会同时领取 `next-step`），两者都会把旧提醒带进用户的下一条请求。pre-step 方案没有这两个面：它没有 inbox 写入、没有撤回、没有跨轮残留。

还有第三个被否的投递点：`agent/turn-stopping`。宿主对它的文档写得很清楚——监听器可以「反对」并 `steer`，机器随后重读 inbox，「fresh steering runs another step」（`dsh-agent/src/runtime-types.ts` 的 `agent/turn-stopping`）。也就是说在轮次收尾点投递**就是**用提醒把轮次续上，这正是需求禁止的「唤醒/强迫」；而且它发生在收尾点，轮次本该结束，多出来的一步没有任何正在进行的工作作为理由。

### (f) 判定只读 `verdict`，不采集理由与建议

**选了**：契约只有 `verdict`。

**为什么**：提醒不许带依据（需求 3.6）；插件不存会话内容（需求 3.1）；判定模型的 `reason` 本质是会话内容的转述，存进内存或写进日志都是绕过约束。没有这两个字段，也就不存在「把理由悄悄塞进提醒」的实现空间。

**被否的替代**：①保留字段但不用——死字段，且给后续实现留下泄内容的口子；②保留字段并写日志用于排障——日志是长期载体，等于把会话内容二次落盘；③把理由渲染进提醒——直接违反需求。

### (g) 整段会话渲染成一条 user 消息

**选了**：判定 system 提示 + 一条 user 消息（内含整段渲染文本）。

**为什么**：判定模型不是继续对话的一方，它是在审一份记录；把原角色原样重放要求处理 `tool` 消息与 `tool-call` 的配对、多段 system、以及各 provider 对角色顺序的限制，任何一处不合规都会让请求 400。单条 user 文本是唯一在所有 OpenAI 兼容端点上都能稳定送达的形式。

**被否的替代**：①按原角色重放 `messages`——需要严格复刻 tool_call_id 配对（`ToolCallBlock.id` ↔ `ToolResultMessage.toolCallId`），并且一旦某步工具结果未提交（见 (d)），配对就断；②每条消息一条 user 消息——会被判成「用户连续发了很多条」，语义更错。

### (h) 判定走独立端点，不走宿主 provider 路由

**选了**：独立 `baseURL` + `apiKey` + `model`，`POST {baseURL}/chat/completions`。

**为什么**：判定模型本来就该与主模型不同厂商/不同配额；独立端点让判定不受宿主 provider 路由注册情况影响，也不用把判定模型塞进模型选择器。现有配置形态就是这一套，改动最小。

**被否的替代**：走 `ctx.llm.stream()` + 宿主 provider 路由——能复用宿主凭据存储与适配器（推理模型、重试、图片投影），但要接受「判定模型必须是已注册路由」的前提，并且会把一次旁路审计变成会话级 LLM 调用（摘要/标题类用途的 `purpose` 语义也要重定义）。B 是被否决的备选，不列入未决项：判定端点与密钥由插件配置自持已是用户口径（`requirement.md` §8）。

---

## 4. 风险与失败模式

每条写「发生条件 + 预期行为」。除特别标注外，全部 fail-open。

1. **判定请求上下文超限**。条件：整段渲染文本 + `maxTokens` 超过判定模型的可用窗口（长会话、开着 `includeToolResults`、思考块特别长时更早发生）。预期：HTTP 413，或命中超限特征的 400，被分类为 `too-large`；不插话，日志一行（不含正文）；不截断规避。会话被压缩后会重新变小，检查自然恢复，所以不做「连续失败后放弃」的退避——那会掩盖恢复。
2. **压缩（compaction）**。条件：宿主在压力或超限时用 surface replace 换掉一段历史。预期：下一次 `deriveMessages()` 的头就是压缩检查点（一条 `user` 消息，来源 `compact-checkpoint`，标签 `〔压缩检查点（摘要，不是用户发言）〕`），被压缩掉的内容不补读、不另存；判定输入随之变短，不会出现「压缩前的会话 + 压缩后的摘要」这种双份。
3. **图片 / 附件**。条件：会话里有 `image` / `file` 块。预期：只渲染引用元数据占位（名称、类型、字节数、尺寸）；不读字节，不把二进制塞进判定请求。判定质量上这是一个已知损失：图片里的截图、附件里的日志正文，判定模型看不到。
4. **并发检查**。条件：一次判定还在飞时又到了新的检查窗口。预期：`reviewing` 拦住，记 `skipped(reason=in-flight)`，本次窗口作废，下一窗口再触发；同时最多一个在飞请求。
5. **判定模型返回坏 JSON / 空正文 / 被截断 / 非三值 verdict**。条件：任一。预期：对应 class 记日志，不插话，状态不变。
6. **会话被用户 Stop**。条件：用户在轮次中取消（`agent.cancel`，会 `inbox.clear()` 并 abort 该轮信号）。预期：之后不再有该轮次的 pre-step（`turn()` 每次迭代先 `signal.throwIfAborted()`），所以 `pending` 既不会被投递也不会拉起会话；下一次 pre-step 只可能属于新轮次，被 `payload.turn !== pending.turn` 丢弃。若 Stop 正好发生在一个已经进入 pre-step 的检查上，宿主自己的 `signal.throwIfAborted()` 会把该步取消，追加的消息不会进入请求。
7. **插件热装/热更/卸载**。条件：中途装载或更新。预期：计数器从 0 起；第一次检查仍读整段会话（输入完整，不因热装缺历史）；在飞请求随 `lifetime` 中止；旧实例的 `pending` 与监听器随 fiber 释放。热装后 30 次调用内不会检查——这是可接受的启动成本，不是缺陷。
8. **子代理会话**。条件：`SessionHeader.origin === 'subagent'`。预期：默认不计数、不检查、不投递；`includeSubagents=true` 时按同一套规则独立计数与独立投递（各自有 `pending` 与预算）。
9. **整段会话外发到可配置端点**。条件：每次检查。预期：这是设计的有意行为，风险需如实承认——**判定请求会包含系统提示、AGENTS.md、技能目录、用户全部发言、助手正文与思考、工具调用参数**（工具输出默认擦除），全部发到 `baseURL` 指向的端点。端点与密钥是本插件自己的配置，不经宿主凭据体系；部署时必须确认该端点可接收这些内容。
10. **思考块体量大**。条件：推理模型的长思考逐字保留。预期：输入体积主要由思考与工具参数决定，可能比预期更早触发第 1 条。不做任何裁剪（需求 3.3）。
11. **判定开销**。条件：每次检查一次整段输入 + `maxTokens` 上限的输出预算。预期：频率只由 `intervalModelCalls` 控制。`maxPerSession` 用尽后**仍会**每次检查发一次完整判定调用（只是不再插话）——这是「持续看」的代价：长会话里一旦开始打转，检查会一直花判定调用。要降成本只有两条路：调大 `intervalModelCalls`，或关掉 `active`。
12. **配置被改成非法值**（含 `intervalModelCalls < 30`）。条件：手改 YAML，或插件页保存前。预期：schema 非法值由宿主在装载/更新前拒绝，进不到插件；插件自身校验拒绝的值（例如 `reviewReminder` 含 `{{name}}`）会让检查暂停并记一次警告，恢复合法后自动继续。
13. **判定期间会话被销毁**。条件：用户在检查在飞时关掉会话。预期：`ctx.agents.get(sessionId)` 取不到或返回值不同，结论丢弃，记 `skipped(reason=session-gone)`；`session/disposed` 清状态。
14. **宿主投影里出现未知内容块**。条件：未来插件扩展 `ContentBlockMap`。预期：`〔unknown-block type=…〕` + `JSON.stringify(block)`，不丢；若体积异常大，表现为第 1 条。

---

## 5. 验收判据的落地方式

前置与安装边界：**未经用户核验不安装**（需求 3.7）。因此判据分两层落地：

- **不安装即可跑的部分**——结构化断言与渲染逐字比对，用工作区内的测试装置完成：真实的 `@deepseek-ai/dsh-session` 对象（`SessionStore` + `Session`）、真实的插件模块（工作区源码，经 resolver 指向安装树里的宿主包），以及一个假的 `agent` 形状（`{session, status, inbox}`）直接调用插件注册的监听器。这一层能覆盖 U1 的计数与间隔、U2 的渲染逐字性、U3 的投递闸门与「零 append」。
- **需要真实运行的部分**——U1 的端到端长轮次、U2 的实机比对、U3 的 Stop 观察、U4。这些必须在**用户授权装载之后**（核验环节本身即授权，可装到用户指定的临时 profile）执行；授权前一律不装。

会话日志的读取一律只读（Web 的 `/export` 导出 ZIP，或用宿主的 session-query 只读接口），不手工改任何文件、不删任何文件。

### U1 — 无人值守长轮次里持续检查，且两次间隔 ≥30 次模型调用

- 判定日志：过滤 `drift-watch: review requested`，每行含 `session=<id> modelCalls=<n> seq=<seq>`。相邻两行的 `modelCalls` 差值必须 ≥ `intervalModelCalls`（默认 30）。
- 交叉核对（不只看自家计数）：把 `/export` 得到的 `session.vN.jsonl` 按行解析，统计 `seq` 落在 `(前一条 seq, 本条 seq]` 区间内、`"type":"assistant/message"` 的行数，必须等于两条日志的 `modelCalls` 差值。这一步验证的是「计的就是宿主的 assistant/message 事件」，不是插件自说自话。
- 自动化：用真实 `Session` 对象（`@deepseek-ai/dsh-session` 的 `SessionStore`）灌入 90 条 `assistant/message`，断言只在第 30/60/90 条各触发一次，且日志里的 `seq` 与事件 `seq` 一致；再灌 29 条断言零触发。

### U2 — 判定输入与会话原文逐字一致，从会话头开始，无截断标记、无字数占位

- 逐字一致性（自动化）：对一段含中文、emoji、多段 text、长 tool-call 参数、空内容消息、7 种块的合成会话，断言渲染输出里每段 `text`、每个 `reasoning`、每个 `arguments` 都能在渲染结果中逐字找到，且渲染结果里不含任何 `…` 截断标记、不含「共 N 字」类占位、每条原文的长度与原文完全相等（不许出现「原文是渲染结果的子串但被削短」）。
- 实机比对：把 `baseURL` 指向工作区内的本地 mock 端点（只记录收到的请求体到工作区文件，不转发、不联网），跑一段真实会话；同时用 Web `/export` 导出同一会话的 jsonl。对同一会话比对三件事：①请求体里第一条渲染消息是 `system`；②渲染文本里能逐字找到 jsonl 中当前 surface 上每条消息的正文与工具参数；③渲染文本的长度等于「原文总量 + 框架行」，没有额外丢失。注意这份请求体是**测试装置的产物**，不是插件状态——插件自身不落盘任何请求体。
- 擦除开关两侧都验：`includeToolResults=false` 时工具输出必须**完全**不出现（不能出现前缀片段）；`true` 时工具输出必须逐字出现且不短于原文。

### U3 — 用户 Stop 后没有被提醒重新拉起；空闲时不因判定开新轮

- 实机：跑到出现一次 `reminder delivered` 后立刻按 Stop，然后观察 5 分钟。断言：①没有被 Stop 的轮次里再出现 `turn/start`（jsonl 上 turn/start 计数不变）；②`drift-watch` 没有新的 `reminder delivered`；③宿主日志里没有由本插件触发的 `agent/status: running`。
- 空闲：让轮次自然结束到 idle，等过一个完整间隔的墙钟时间。断言：没有 `review requested`（因为空闲不产生 `assistant/message`），也没有新轮次。
- 结构化（自动化，最硬的一条）：直接调 pre-step 监听器，断言
  - `payload.turn !== pending.turn` 时返回的 `decision.messages` 与入参决策逐项相同（不追加）；
  - `payload.turn === pending.turn`、`decision.messages.length === 0`、`lastHadToolCalls === false` 时同样不追加（不制造下一步）；
  - 上述两者都不成立时才追加，且追加后 `pending === null`、`deliveries` +1；
  - 整个用例里 `session.append` 的调用次数为 0（插件不写日志）。

### U4 — 提醒让模型回到推进

- 人工观察，单独报告，不伪装成通过：记录一次真实跑偏过程中的 `review requested` → `verdict=drifting` → `reminder delivered`，以及投递前后模型各 3 条助手正文（人读），判断是否回到目标。报告里写清「观察到的现象」与「无法排除的其它解释」（例如用户中途插话、工具报错变化）。
- 该判据不阻断 U1–U3 的交付，但**不得**在任何交付物里声称已验证。

---

## 6. 与 v0.5 的差异

| 方面 | v0.5（失败版） | v0.6 |
| --- | --- | --- |
| 会话内容 | 插件另存 goals / steps / guidance，多处字符上限 | 不存；检查时读 `deriveMessages()`，无任何字符上限 |
| 节奏单位 | 每 8 个 `step/end` | 每 ≥30 条 `assistant/message`（配置下限 30） |
| 判定输入 | 自拼 digest，只取最近 `windowSteps` 步 | 当前投影整段，从会话头到当前，5 种角色 7 种块全渲染 |
| 内容处理 | 截断、去噪、丢思考、丢工具参数、丢工具结果 | 逐字；只有工具结果可整条擦除 |
| user 来源 | 不区分，AGENTS.md / 技能目录被当成用户话 | 按 `source.kind` 打标签，人话与注入上下文分开 |
| 准绳 | 自建 guidance recorder + `systemPrompt.assemble` 补读 | 就在消息里（system / developer / user 全渲染），不补读、不另建 |
| 判定输出 | `verdict` + `reason` + `suggested_next`，提醒可用占位符 | 只读 `verdict`；提醒固定文案，无占位符 |
| 判定请求 | 同端点形态，但输入是自拼 digest | 同端点形态，输入是整段渲染文本；错误正文不入日志 |
| 投递 | `agent.steer()` 写 inbox，`step/start` 投递，`turn/end` 撤回 | `agent/pre-step` 追加进 `decision.messages`；无 inbox、无撤回、不制造下一步 |
| 计数器 | `stepSeq` / `lastCheckedSeq` | `modelCalls` / `lastCheckedCalls`，含空 max-tokens 消息与中断有内容的消息 |
| 子会话判定 | `header.origin` | `header.origin`（不变，明确不用 `parentSession`） |
| 预算 | `maxPerSession`，用尽即**停送审**（检查也停） | 只限**开口**、不限检查：每会话累计不随新请求重置，用尽后仍按间隔送审，只是不再插话 |
| 配置面 | 25 项，含 `windowSteps` / `intervalSteps` / `includeInstructions` / `includeSkills` / `includeReasoning` / `toolResultChars` / `toolArgChars` / `assistantChars` / `userChars` / `maxDigestChars` 等裁剪键 | 14 项，无任何内容裁剪键 |
| 写日志 | 会写 `agent/inbox/spliced` | 完全不写日志 |
| 验收 | 无落地判据 | U1–U4 各自的命令 / 日志 / 只读比对方式 |

---

## 7. 未决项

无。

判定端点与凭据不是待选取舍，已由用户口径决定：判定请求由插件直连配置的 `baseURL`（`POST {baseURL}/chat/completions`），`apiKey` 直接写在插件配置里，不走宿主 provider 路由、不把判定模型注册进宿主模型目录；默认用配置的专用判定模型，不跟随主模型。依据：`requirement.md` §8。整段会话发往该端点因此是有意行为，其风险见第 4 节第 9 条。

---

## 附：本文引用的宿主依据

| 断言 | 依据（包 / 文件 / 符号） |
| --- | --- |
| `deriveMessages()` 是 surface 的完整投影，缓存、返回冻结消息、空 assistant 不进入 | `dsh-session/src/index.ts` `Session.deriveMessages()`；`dsh-session/src/surface.ts` `deriveEventMessage`、`applySurfacePlan` |
| 5 种消息角色、7 种内容块、image/file 只带引用 | `dsh-llm/src/message.ts` `MessageRoleMap`、`AssistantProviderMetadata`；`dsh-llm/src/types.ts` `ContentBlockMap`；`dsh-attachment/src/types.ts` `ImageAttachmentRef`、`FileAttachmentRef` |
| `assistant/message` 的两处提交点、retry 走 `assistant/attempt`、中断有内容才提交消息 | `dsh-agent-loop/src/agent.ts` `ReactLoopAgent.step()` |
| pre-step 先 claim、后 step/start；`next-step` 非空阻止轮次结束 | `dsh-agent-loop/src/agent.ts` `ReactLoopAgent.preStep()`、`turn()`；`dsh-agent-loop/src/inbox.ts` `ReactLoopInbox.claim()` |
| `agent/pre-step` 签名、`PreStepDecision`、`agent/steer` 空闲开新轮、`agent/inject` 不唤醒但滞留 | `dsh-agent/src/runtime-types.ts` |
| append 重入被拒；`session/event` 是 emit 且异常被 containment | `dsh-session/src/index.ts` `publicationEntry()`、`commit()`、`invokeContainedSessionObservers()` |
| `SessionHeader.origin` 才是子会话判据，`parentSession` 不是 | `dsh-session/src/types.ts` `SessionHeader`；`dsh-subagent/src/child-agent.ts` |
| 未标 scope 的监听器接收所有会话事件 | `dsh-scope/src/index.ts` `scopeTarget()` |
| 压缩用 surface replace 落地；检查点消息来源 | `dsh-compaction/src/checkpoint.ts`；`dsh-compaction-basic/src/region.ts` `summarizeCompaction()` |
| 宿主自己会裁剪工具结果（head/middle/tail） | `dsh-compaction-tool-result-pruner/src/index.ts` `ToolResultPruner` |
| user 消息来源种类 | `dsh-agent-instructions/src/state.ts`、`dsh-tool-skill/src/index.ts`、`dsh-agent-loop/src/runtime-context.ts`、`dsh-time-context/src/index.ts`、`dsh-goal/src/domain.ts`、`dsh-session-reference/src/types.ts`、`dsh-subagent/src/continuation-messages.ts`、`dsh-repeat-tool-reminder/src/index.ts`、`dsh-api-session-controller/src/types.ts`（`user-rpc` / `retry-rpc`） |
| 未知来源在 UI 里的呈现 | `dsh-client-ui-chat/src/client/conversation-nodes/event-projection.ts` `contextProducer`；`dsh-client-ui-conversation/src/client/contract/context-producer.ts` |
| pre-step 注入是宿主既有手法 | `dsh-agent-instructions/src/index.ts`、`dsh-tool-skill/src/index.ts`、`dsh-repeat-tool-reminder/src/index.ts`、`dsh-goal-round-driver/src/index.ts` 的 `agent/pre-step` 监听器 |
| `/export` 能导出会话 jsonl | `dsh-session-log-export/README.md`（`/export` 命令与 `session.vN.jsonl` 布局） |
