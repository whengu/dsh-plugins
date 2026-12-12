# 设计评审 design-001

## 1. 结论

**打回 / FAIL**

冻结版核对：`design.md` 474 行，SHA256 `09C4264BFFFC9A948FABE243D3830D36A97FAB9CF04FF2178672935CF478DF1C`，与派发值一致，评审期间未修改。评审对象是 `docs/drift-watch-v06/design.md`；规格是 `requirement.md`；宿主事实源是安装树 `D:\Program\nvm\v24.18.1\node_modules\@deepseek-ai\dsh` 下的同名包 `src/`。

## 2. Findings

### MAJOR-1：`maxPerSession` 让检查在长会话中永久停止，违反“每 ≥30 次调用检查一次”的硬约束与 U1“持续检查”

**设计声称什么**：设计 §2.2 触发条件第 5 条是 `modelCalls - lastCheckedCalls >= intervalModelCalls`，§2.7 写 `intervalModelCalls` 默认且下限 30；§1 与 §5/U1 声称“无人值守的长轮次里持续检查”。同时 §2.2 触发条件第 4 条又要求 `deliveries < maxPerSession`，§2.7 把 `maxPerSession` 默认 8 定义为“每会话累计开口上限，用尽即停送审”，§4.11 明确“maxPerSession 用尽后不再送审（不再花判定调用）”。

**证据显示什么**：`requirement.md` §3.4 的硬约束是“每 ≥30 次 `assistant/message` 检查一次，配置下限 30”，没有“每会话最多检查/最多开口 8 次”的停止条件；§6 U1 的判据是“无人值守的长轮次里**持续检查**，且两次检查间隔 ≥30 次模型调用”。设计 §2.6 又规定 `deliveries` “不随用户新请求重置”。于是当同一会话累计投递 8 条提醒后，`deliveries >= maxPerSession` 使触发条件第 4 条永远为假；`lastCheckedCalls` 不再推进，`queueMicrotask(runCheck)` 不再排队，后续任意多个 `assistant/message` 都不会产生 `review requested`。8 × 30 = 240 次 `assistant/message` 在“长会话/长轮次”目标场景里是可达的，尤其是已经 8 次判为 drifting 的会话。

**为什么会导致错误行为**：这是插件最核心的功能停止：长会话在 8 次提醒后不再被检查，之后真正的打转不会被发现，U1 的“持续检查”无法成立。这不是“提醒预算用完不再开口”，而是“连检查也不再做”——设计 §4.11 的措辞就是“不再送审”。要求 §3.4 的触发规则是一个没有上限的持续节奏，`maxPerSession` 是设计额外引入的停止条件，规格中没有授权。

### MINOR-1：`image` / `file` 的渲染字段写在块级，实际字段嵌在 `block.attachment` 下

**设计声称什么**：设计 §2.3.2 的块输出表把 `image` 写成 `name=<name?> mediaType=<mediaType> bytes=<bytes> width=<width> height=<height>`，`file` 写成 `name=<name> bytes=<bytes>`；同节证据句又正确指出 `ImageAttachmentRef` 是 `{attachmentId, mediaType, bytes, width, height, name?}`、`FileAttachmentRef` 是 `{attachmentId, name, bytes}`。

**证据显示什么**：`dsh-llm/src/types.ts` 的 `ImageBlock` 是 `{ type: 'image', attachment: ImageAttachmentRef, offloaded?: true }`，`FileBlock` 是 `{ type: 'file', attachment: FileAttachmentRef }`；`dsh-attachment/src/types.ts` 的 `ImageAttachmentRef` / `FileAttachmentRef` 才是 `name`、`mediaType`、`bytes`、`width`、`height` 的宿主。渲染器若按表的字面字段读取 `block.name` / `block.mediaType`，拿到的是 `undefined`。

**为什么会导致错误行为**：判定模型会看到 `name=undefined bytes=undefined` 这类占位，而不是设计承诺的图片/附件名称、字节数与尺寸；这不是工具输出擦除（需求允许的唯一擦除），而是渲染层把本可提供的元数据丢了，削弱了设计 §2.3.2/§4.3 声明的“只能看到名称、字节数、尺寸”这一降级边界。严重度限于元数据保真，且证据句给出了正确 ref 形状，故记为 MINOR，不作为单独打回依据。

### MINOR-2：`pending` 只带 `turn`，同一轮内没有步骤/时间边界；§3(d) “一到两步”的陈旧上界不成立

**设计声称什么**：设计 §3(d) 的副作用②写“判定在会话继续跑的同时进行，结论可能属于已经过去的一两步——由 `pending.turn` 的轮次判定兜住”；§2.5 规则 6 写“保留 `pending` 等本次检查所属轮次的下一个 pre-step”。

**证据显示什么**：`dsh-agent-loop/src/agent.ts` 的 `turn()` 在工具未结束、下一轮次没有结束条件时会继续循环并逐个 `preStep()`；一次判定请求允许 `timeoutMs` 默认 180000（设计 §2.4），而 `pending` 只保存 `{ turn, text }`（设计 §2.5/§2.6），投递判定只比较 `payload.turn` 与 `pending.turn`。同一轮里工具步骤可以连续很多步，`pending.turn` 完全不能把“陈旧”限制在一两步；在请求返回时，模型可能已在该轮里走过几十步。

**为什么会导致错误行为**：判定输入是“发起时刻”的快照（设计 §3(d) 自己承认），一个基于很久以前快照的 `drifting` 结论可以在模型早已恢复推进之后被注入，成为一条与当前状态不符的纠偏提醒；设计把这段风险归给 `pending.turn`，但 `turn` 只能防跨轮，防不了同轮内的大跨度陈旧。需求没有规定最大陈旧度，因此记为 MINOR，不单独打回；但它使 §3(d) 的“由轮次判定兜住”成为不成立的论证。

### MINOR-3：内置 `reviewPrompt` 的默认文本没有在设计中指定；现有 v0.5 默认把输入描述成“最近一段过程”并要求 `reason` / `suggested_next`

**设计声称什么**：设计 §2.7 把 `reviewPrompt` 默认写为“内置判定准则”，§2.4 说“只配准则；JSON 契约由代码追加，用户改不动契约”，§2.4/§3(f) 规定输出契约只有 `verdict`；设计 §2.3.2 的固定前言说“从会话头到当前的全部”。

**证据显示什么**：工作区现有插件 `lib/digest.js` 的 `DEFAULT_REVIEW_PROMPT` 写的是“下面给你的是某个编码会话**最近一段过程**”，并在最后要求“`reason` 说清凭什么这么判；`suggested_next` 要具体到下一步该做什么”；`REVIEW_CONTRACT` 还带 `reason` / `suggested_next` 字段。设计的配置表没有说明 v0.6 的内置准则是否重写。

**为什么会导致错误行为**：如果实现沿用现有默认，判定 system 提示与 v0.6 的“整段会话 + 只读 verdict”输入契约相矛盾：模型可能把整段输入当成“最近一段”，也可能按旧提示生成 `reason` / `suggested_next`（虽被解析忽略，但提示与契约不一致会稀释“只认 verdict”的约束）。该问题取决于“内置判定准则”是否重写；设计没有把默认文本写死，故记为 MINOR，而不是直接判为错误。

## 3. 已核对且未发现问题的项

以下逐条对照安装树源码核对，未发现问题：

- `dsh-session/src/index.ts`：`Session.append`/`commit` 先入日志后同步发布 `session/event`，发布期间 `entry.appending === true`，重入 append 抛 `session append cannot reenter while another append is being published`；`invokeContainedSessionObservers` 对监听器同步异常与异步拒绝只记日志；`deriveMessages()` 是 surface 的完整投影、缓存、返回共享冻结消息。设计 §1.1、§2.2、§3(c) 的断言成立。
- `dsh-session/src/surface.ts`：`deriveEventMessage` 对空的 `system`/`developer`/`assistant` 返回 null，对 `user`/`tool` 直接返回；`applySurfacePlan` 的 `replace` 分支会删除被 shadow 的节点；`assertSystemHeadRewrite` 保护节点 0 的 system 提示。设计 §2.3.1 的断言成立。
- `dsh-agent-loop/src/agent.ts`：`step()` 在正常、被中断但有内容、空 `max-tokens` 三种路径提交 `assistant/message`；失败/重试走 `assistant/attempt`，`agent/request-error` 后 `continue`；assistant/message 在 `tools.execute` 之前提交。设计 §2.1、§3(d) 的计数口径与调用时序成立。
- `dsh-agent-loop/src/agent.ts`：`preStep()` 先 `inbox.claim(target, turn)`，随后派发 `agent/pre-step` waterfall；`turn()` 在 `decision.messages.length === 0` 且 `turnEnds` 时 break，也受 `inbox.nextStep.length === 0` 控制；`step()` 把 `decision.messages` 作为 `user/message` 落日志后再 `buildRequest`。设计 §1.1、§2.5、§3(e) 的投递时序与“不制造下一步”的闸门依据成立。
- `dsh-agent-loop/src/inbox.ts`：`claim(target='next-turn')` 同时领取 `next-step` 与一条 `next-turn`；`inject` 走 `next-step`，空闲不唤醒。设计 §3(e) 的 `inject`/`steer` 对比成立。
- `dsh-agent/src/runtime-types.ts`：`agent/pre-step` 声明为 waterfall，payload 含 `agent`/`messages`/`turn`/`step`/`signal`/`modelSelection`；`PreStepDecision` 为 `reject | {kind:'enter',messages,startsRequestSeries?}`；`agent/turn-stopping` 的“反对并 steer 会再跑一步”文档存在；`steer` 空闲开新轮、`inject` 不唤醒。设计 §2.5、§3(e) 的断言成立。
- `dsh-agent/src/index.ts`：`ctx.agents.get(id)` 返回 live Agent；`agent/disposed` 的发出路径存在；`session/disposed` 的发出路径在 `dsh-session/src/index.ts`。设计 §2.2、§2.6、§4.13 的取活 agent 与清理依据成立。
- `dsh-scope/src/index.ts`：`scopeTarget` 的过滤器对未带 scope tag 的监听器返回 true；插件以 profile 级未标 scope 注册时能收到所有会话事件。设计附录“未标 scope 的监听器接收所有会话事件”成立。
- `dsh-session/src/types.ts`：`SessionHeader.origin` 是子会话判据，`parentSession` 的注释明确普通 fork 不以此判定；`dsh-subagent/src/child-agent.ts` 创建子会话时写 `origin: 'subagent'`。设计 §2.6 的判定成立（设计正文对 `parentSession` 的措辞略宽，但不影响其“用 origin”的结论，未记 finding）。
- `dsh-llm/src/message.ts`：`MessageRoleMap` 五种角色；`MessageSourceMap` 为合并扩展；`ToolResultMessage` 的 `toolCallId`/`isError` 是顶层字段；`createUserMessage` 存在；`CONTEXT_SUMMARY_MAX_CHARS` 为 120。设计 §2.3.2、§2.3.3、§2.5 的断言成立。
- `dsh-llm/src/types.ts` 与 `dsh-attachment/src/types.ts`：核心 7 种内容块；`ImageBlock`/`FileBlock` 通过 `attachment` 引用；`ToolCallBlock.arguments` 是模型产出的原始 JSON 字符串；`tool-addition`/`tool-removal` 带 `toolName`。设计 §2.3.2 的块类型与逐字送 `arguments` 成立（字段路径见 MINOR-1）。
- `MessageSourceMap` 来源核对：`user`/`retry`（`dsh-api-session-controller/src/types.ts` 的 `user-rpc`/`retry-rpc`）、`agent-instructions`（`dsh-agent-instructions/src/state.ts`）、`skill-catalog`（`dsh-tool-skill/src/index.ts`）、`skill-invocation`（`dsh-skill/src/index.ts`）、`runtime-context`（`dsh-agent-loop/src/runtime-context.ts`）、`time-context`（`dsh-time-context/src/index.ts`）、`compact-checkpoint`（`dsh-compaction/src/checkpoint.ts`）、`goal`（`dsh-goal/src/domain.ts`）、`session-reference`（`dsh-session-reference/src/types.ts`）、`agent-message`/`subagent-settled`（`dsh-subagent/src/continuation-messages.ts`）、`repeat-tool-reminder`（`dsh-repeat-tool-reminder/src/index.ts`），以上与设计 §2.3.3 的标签及证据一致。补充：设计 §2.3.3 的 fallback 列表把 `tool-registry` 列在 user 来源里，但 `tool-registry` 实际是 `dsh-tools/src/index.ts` 声明的 developer 消息来源；该 kind 不会出现在 user 消息上，fallback 行为不受影响，未作为 finding。
- `dsh-repeat-tool-reminder`、`dsh-agent-instructions`、`dsh-tool-skill`、`dsh-goal-round-driver` 的 `agent/pre-step` 监听器都采用“先 `await next()` 再追加/替换”的手法。设计 §2.5、§3(e) 的“宿主既有手法”成立。
- `dsh-compaction-basic/src/region.ts` 的 `summarizeCompaction`：压缩只写 `compaction/*` 事件并用 `surfaceOp: {op:'replace'}` 提交一条 `user/message` 检查点；`dsh-compaction-tool-result-pruner/src/index.ts` 也只用 surface replace 改 `content`；`dsh-session-title-llm/src/index.ts` 只写 `session/title-llm-request`。设计 §2.1、§2.3.4、§4.2 的“辅助调用不计入”与“压缩后头即压缩头”成立。
- 全安装树 grep `append('assistant/message'` 只命中 `dsh-agent-loop/src/agent.ts` 的两处；`assistant/message` 事件带 `turn`/`step`。设计 §2.1 的计数只由 agent-loop 提交成立。
- `dsh-client-ui-chat/src/client/conversation-nodes/event-projection.ts` 的 `contextProducer` 对未知 `kind` 返回 `{role:'inject', label:kind}`；`dsh-client-ui-chat/src/client/chat/ContextBody.tsx` 的 `contextBody` 对 `notice` 读取并展示 `summary`。设计 §2.5 的提醒来源与 UI 呈现依据成立。
- `dsh-session-log-export/README.md`：`/export` 下载 `dsh-session-<id>.zip`，逻辑日志为 `session.jsonl` 或 `session.vN.jsonl`。设计 §5 的只读导出/比对路径成立。
- 现有插件 `lib/settings.js` 有 `baseURL`/`model` 默认值、`liveConfig()`、`.volatile()` 读法；`lib/index.js` 使用 `ctx.agents.get`、`session/event`、`queueMicrotask`、`SOURCE_KIND = 'drift-watch'`。设计 §2.7 的“沿用现有配置值/现有 liveConfig 读法”与 §2.5 的 source 形态在当前工作区有实现先例。
- 设计 §3(e) 否决 `agent.steer()`/`agent.inject()`/`agent/turn-stopping` 的三条理由与 `dsh-agent/src/runtime-types.ts` 的文档一致；§3(c) 否决同步执行的理由与 `dsh-session/src/index.ts` 的 append 重入保护一致。

## 4. 未决项

- **未决（非打回依据）**：设计 §2.2/§2.4 的失败分类只列出 fetch/HTTP/JSON/截断/verdict 等请求与解析失败；`runCheck` 在 `queueMicrotask` 里调用 `session.deriveMessages()` 与渲染，`queueMicrotask` 不在宿主 `invokeContainedSessionObservers` 的 containment 内。`dsh-session/src/surface.ts` 的 `SurfaceManager._assertProjections` 存在可抛路径（投影定义被移除/替换时）。这种状态在正常 profile 生命周期里是否可达（尤其是热卸载投影插件）未能在不改动环境的前提下证实，因此不记为 finding；但设计“任何判定失败只写日志”（§2.1）在 derive/render 抛错这一支上缺少证据。

其余核对项均未列为未决。
