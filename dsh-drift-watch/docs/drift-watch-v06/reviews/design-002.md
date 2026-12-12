# 设计评审 design-002（复审）

## 1. 结论

**PASS**

冻结版核对：`design.md` 494 行，SHA256 `D0B7AF1777EE0EB3B33383405CABB3EC5402091A014A9408F2ABF539EED69169`，与派发值一致；评审期间未修改该文件。

复审范围：`design-001.md` 中未闭环项是否闭环、本轮修改是否引入新的硬伤。不重开已裁定方向、不加新维度、不提审美偏好。规格为 `requirement.md`；宿主事实源为安装树 `D:\Program\nvm\v24.18.1\node_modules\@deepseek-ai\dsh` 下同名包的 `src/`。

## 2. Findings

**无 BLOCKER / MAJOR / MINOR。**

本轮修改的四处修复（§2.2 无开口上限、§2.5 投递闸门与 step、§2.7.1 内置准则、§2.3.2 `attachment` 字段）与两处新增内容（§2.3.3 user 来源表、§2.2 异常边界）逐项对照宿主源码，未发现会导致错误决策或错误行为的问题。具体核对见第 4 节。

## 3. 上一轮 findings 的闭环结论

- **MAJOR-1（`maxPerSession` 让检查在长会话中永久停止）：已闭环。** 设计 §2.2 的触发条件只有「在盯、配置有效、`reviewing`/`scheduled` 未占用、计数达到间隔」四条，不再包含 `deliveries`/`maxPerSession`；同节明确「检查没有开口上限」；§2.5 规则 5 只把预算用于投递；§2.7 把 `maxPerSession` 定义为「开口上限，用尽后仍按间隔检查」；§4.11 明确「用尽后仍会每次检查发一次完整判定调用」；§6 的 v0.6 列已改为「只限开口、不限检查」。全文再未出现 v0.6 侧「用尽即停送审」的相反副本（§6 的「停送审」只出现在 v0.5 对比列）。需求 §3.4 没有检查次数上限，U1 要求持续检查，两处一致。
- **MINOR-1（`image` / `file` 渲染字段路径）：已闭环。** 设计 §2.3.2 已改为 `name=<attachment.name?>`、`mediaType=<attachment.mediaType>`、`bytes=<attachment.bytes>`、`width`/`height=<attachment.*>`（`file` 为 `attachment.name`/`attachment.bytes`）。宿主 `dsh-llm/src/types.ts` 的 `ImageBlock`/`FileBlock` 都把字段放在 `attachment` 下；`dsh-attachment/src/types.ts` 的 `ImageAttachmentRef` 是 `{attachmentId, mediaType, bytes, width, height, name?}`，`FileAttachmentRef` 是 `{attachmentId, name, bytes}`，与设计一致。
- **MINOR-2（`pending` 只有 `turn`，同一轮内无步骤边界）：已闭环。** 设计 §2.5 的 `pending` 为 `{turn, step, text}`，规则 2 按 `turn` 丢弃跨轮，规则 3 按 `payload.step > pending.step + 1` 丢弃跨过紧接下一步的结论；§3(d) 已改为「轮次 + 步号双闸门」。宿主 `dsh-agent-loop/src/agent.ts` 的 `step()` 以 `{turn, step, message, ...}` 提交 `assistant/message`；`preStep(target, {turn, step})` 以同名字段派发 `agent/pre-step`；`turn()` 每轮从 `phase.step + 1` 取步号，并在 `step/start` 时推进 `phase.step`。因此触发步 N 之后的下一个 pre-step 只能是 N+1，设计的结构性判断成立。
- **MINOR-3（内置 `reviewPrompt` 未指定、旧默认与 v0.6 契约冲突）：已闭环。** 设计 §2.7.1 已给出内置准则必须表达的六条语义（整段输入、打转判定、`aligned` 含正当打磨、`drifting` 定义、`unclear`、只输出单字段 JSON），并明确 JSON 契约由代码追加；同节把 v0.5 的 `DEFAULT_REVIEW_PROMPT`（「最近一段过程」并要求 `reason`/`suggested_next`）**作废、按本节重写**。工作区 `lib/digest.js` 的 `DEFAULT_REVIEW_PROMPT` 与 `REVIEW_CONTRACT` 确实含这两处旧口径，设计已经正面处理，不再存在「实现沿用旧默认」的歧义。
- **上一轮未决（`deriveMessages()`/渲染抛错路径没有 catch）：已闭环。** 设计 §2.2 新增「异常边界」：`runCheck` 整体 try/catch，任何内部异常记 `review failed class=internal`，fail-open；§2.4 失败分类表新增 `internal`。宿主 `dsh-session/src/surface.ts` 的 `SurfaceManager._assertProjections` 确有「projection was removed or replaced」抛错路径，`Session.deriveMessages()` 会调用它；`queueMicrotask` 又不在 `invokeContainedSessionObservers` 的 containment 内。设计已覆盖该支，上一轮未决不再成立。

## 4. 已核对且未发现问题的项

以下为本轮实际读取源码后核对的内容：

- **无开口上限（MAJOR-1 的修复）**：设计 §2.2 触发条件 1–4 无 `deliveries`；§2.5 规则 5 只限制投递；§2.7 `maxPerSession` 说明；§4.11 成本说明；§6 v0.6 列；§5/U1 仍要求每 ≥30 次调用检查。各副本一致。
- **投递与 step 闸门（MINOR-2 的修复）**：`dsh-agent-loop/src/agent.ts` 的 `step()`/`preStep()`/`turn()`；`assistant/message` 的 `turn`/`step`；`pre-step` payload 的 `turn`/`step`；`turn()` 的轮号递增与 `step` 归零；§2.5 规则 2/3；§3(d)。未发现宿主事实与设计冲突。
- **内置准则（MINOR-3 的修复）**：设计 §2.7.1；`lib/digest.js` 的 `DEFAULT_REVIEW_PROMPT` 与 `REVIEW_CONTRACT`；旧默认的描述与字段。设计已声明作废并给出替代语义。
- **`image`/`file` 字段（MINOR-1 的修复）**：`dsh-llm/src/types.ts` 的 `ImageBlock`/`FileBlock`；`dsh-attachment/src/types.ts` 的 `ImageAttachmentRef`/`FileAttachmentRef`。设计 §2.3.2 已按 `attachment.*` 写。
- **异常边界（上一轮未决的修复）**：`dsh-session/src/surface.ts` 的 `_assertProjections`；`dsh-session/src/index.ts` 的 `deriveMessages()`、`commit()`、`invokeContainedSessionObservers()`；`queueMicrotask` 的执行边界；设计 §2.2、§2.4 `internal`。
- **user 来源表（本轮新增）**：`dsh-api-session-controller/src/types.ts` 的 `user-rpc`/`retry-rpc`；`dsh-agent-instructions/src/state.ts` / `render.ts` 的 `AgentInstructionSource` 与 `baseline`/`changes[].path`；`dsh-tool-skill/src/index.ts` 的 `SkillCatalogSource.update`；`dsh-skill/src/index.ts` 的 `SkillInvocationSource.name`；`dsh-agent-loop/src/runtime-context.ts` 的 `runtime-context` source 与 `sections`；`dsh-time-context/src/index.ts` 的 `time-context` source；`dsh-compaction/src/checkpoint.ts` 的 `CompactionCheckpointSource`；`dsh-goal/src/domain.ts` 的 `GoalMessageSource.round`；`dsh-session-reference/src/types.ts`；`dsh-subagent/src/continuation-messages.ts` 的 `agent-message`/`subagent-settled`；`dsh-repeat-tool-reminder/src/index.ts` 的 source；`dsh-tools/src/index.ts` 的 `tool-registry`（developer 来源）。设计 §2.3.3 的标签与字段与这些声明一致；`MessageSourceMap` 的合并扩展与兜底分支成立。
- **提醒消息与 UI 呈现**：`dsh-llm/src/message.ts` 的 `MessageSourceMap`、`ContextFormed`（含 `notice` + `summary`）、`CONTEXT_SUMMARY_MAX_CHARS`、`createUserMessage`；`dsh-client-ui-chat/src/client/conversation-nodes/event-projection.ts` 的 `contextProducer`（未标 kind 时 label 为 null）；`dsh-client-ui-chat/src/client/chat/ContextBody.tsx` 的 `contextBody`（`notice` 显示 `summary`）；`dsh-client-ui-conversation/src/client/contract/context-producer.ts` 的 `KnownContextForm`。设计 §2.5 的提醒来源、`form: 'notice'`、`summary` 与 UI 结论成立。
- **`deriveMessages()` 与 surface**：`dsh-session/src/index.ts` 的 `deriveMessages()`（缓存、返回共享冻结消息、空 assistant 消息投影为 null）；`dsh-session/src/surface.ts` 的 `deriveEventMessage`（空 `system`/`developer`/`assistant` 返回 null，`user`/`tool` 直接返回）、`applySurfacePlan` 的 `replace` 分支、`assertSystemHeadRewrite`。设计 §2.1、§2.3.1 的结论成立。
- **计数口径**：全安装树 `append('assistant/message'` 只命中 `dsh-agent-loop/src/agent.ts` 的两处（正常完成、流错误且 `interruptedBlocks` 非空）；`step()` 中失败/重试走 `assistant/attempt`，`agent/request-error` 后 `continue`；空 `max-tokens` 消息在 finish 分支前被无条件提交。设计 §2.1 的计入/不计入口径成立。
- **`session/event` 与 reentrancy**：`dsh-session/src/index.ts` 的 `commit()` 先入日志后同步发布 `session/event`，发布期间 `entry.appending === true`；`publicationEntry()` 对重入 append 抛 `session append cannot reenter while another append is being published`；`invokeContainedSessionObservers` 对监听器同步异常与异步拒绝只记日志。设计 §1.1、§2.2、§3(c) 的结论成立。
- **pre-step 投递点**：`dsh-agent/src/runtime-types.ts` 的 `agent/pre-step` 为 waterfall，payload 含 `messages`/`turn`/`step`/`signal`；`PreStepDecision` 为 `reject | {kind:'enter', messages, startsRequestSeries?}`；`dsh-agent-loop/src/agent.ts` 的 `preStep()` 先 `inbox.claim(target, turn)`，随后派发 waterfall；`turn()` 在 `decision.messages.length === 0` 且 `turnEnds` 时 break，也受 `inbox.nextStep.length` 控制；`step()` 把 `decision.messages` 作为 `user/message` 落日志后在请求中可见。设计 §1.1、§2.5、§3(e) 的投递时序与「不制造下一步」的闸门依据成立（本轮复审不重开「pre-step 而非 inbox」这一已裁定方向）。
- **`inbox` 与替代方案**：`dsh-agent-loop/src/inbox.ts` 的 `claim('next-turn')` 同时领取 `next-step` 与一条 `next-turn`；`splice`/`clear` 的持久化路径；`dsh-agent/src/runtime-types.ts` 关于 `steer` 空闲开新轮、`inject` 不唤醒的文档；`dsh-agent-loop/src/agent.ts` 的 `turn-stopping` 派发。设计 §3(e) 的对比依据成立。
- **子会话判据**：`dsh-session/src/types.ts` 的 `SessionHeader.origin` 与 `parentSession` 注释（存在 `parentSession` 不构成子会话，按 `origin` 区分）；`dsh-subagent/src/child-agent.ts` 的子会话创建路径。设计 §2.6 的判据成立。
- **scope**：`dsh-scope/src/index.ts` 的 `scopeTarget` 对未标 scope 的监听器返回 true（`scopeOf(ctx) === undefined` 时放行）。设计附录「未标 scope 的监听器接收所有会话事件」成立。
- **压缩**：`dsh-compaction/src/checkpoint.ts` 的 `CompactionCheckpointSource`；`dsh-compaction-basic/src/region.ts` 的 `summarizeCompaction()`/`commitCompactionBody()` 以 `surfaceOp: {op:'replace'}` 提交检查点 `user/message`；`dsh-compaction-tool-result-pruner/src/index.ts` 的 surface replace 裁剪；`dsh-session-title-llm/src/index.ts` 只写标题请求事件。设计 §2.1、§2.3.4、§4.2 的「压缩后不补读、辅助调用不计数」结论成立（本轮不重开压缩方向的已核对项）。
- **配置 live 读法**：工作区 `lib/settings.js` 的 `DEFAULTS`、`LIVE_FIELDS`、`liveConfig()`（`.volatile()` 字段经 `.get()` 读取）与设计 §2.7 的「沿用现有 `liveConfig()` 读法」一致；`reviewReady` 的 `baseURL`/`model` 非空判定与设计 §2.7「端点未配不送审」一致。
- **U1–U4 的落地**：设计 §5 的 U1 计数/交叉核对、U2 逐字比对与擦除两侧、U3 Stop/空闲与结构化断言、U4 人工观察不伪装通过；需求 §6/§7 的判定方式与「U4 不阻断但不得声称已验证」一致。U4 属人工观察，不作设计通过依据。
- **requirements 覆盖**：需求 §3.1–§3.7、§5（工具输出唯一擦除、compaction、上下文超限 fail-open 不截断、子会话默认不盯）、§8（独立 `baseURL`/`apiKey`/`POST {baseURL}/chat/completions`）与设计正文逐条对应，未发现冲突。

## 5. 未决项

**无。**

上一轮评审的未决项（derive/render 抛错无 catch）已由设计 §2.2/§2.4 补齐；本轮核对未发现需要列为未决的决策缺口。设计 §7「未决项：无」与复核结果一致。
