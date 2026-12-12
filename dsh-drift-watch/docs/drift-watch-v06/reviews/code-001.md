# 代码评审 code-001

## 1. 结论

**PASS**

冻结版核对：评审面按 `lib/`、`test/`、`package.json` 共 14 个文件；按路径排序后拼接各文件大写 SHA256 再取 SHA256，得到 `cd7f51b3ec5f0766eb84d2d774d6bb9d504f50b756681802e3887af21e26e6d7`，与派发值一致。`docs/drift-watch-v06/design.md` 的 SHA256 为 `D0B7AF1777EE0EB3B33383405CABB3EC5402091A014A9408F2ABF539EED69169`，与派发值一致。评审期间未修改任何被评文件；本文件不在评审面内，写完本文件后复核组合指纹仍为同一值。

离线门禁：在 `D:\Users\guwh\Documents\deepseek-harness\default-workspace\dsh-plugins\dsh-drift-watch` 执行 `pnpm run check`，退出码 0；`scripts/check.mjs` 通过，`node --test` 共 74 个测试，74 pass / 0 fail / 0 skipped。

## 2. Findings

### MINOR-1：判定请求在飞期间会话结束，在飞请求没有被中止（设计 §2.6 未落地）

**声称什么**：设计 §2.6 写“会话结束：`session/disposed` / `agent/disposed` 删除该会话状态，正在飞的请求随生命周期信号中止，结果丢弃”。

**代码或宿主证据**：
- `lib/index.js` 的 `apply` 只创建插件级的 `lifetime`：`ctx.effect(() => () => lifetime.abort())`；`runCheck` 传入的 signal 是 `AbortSignal.any([lifetime.signal, AbortSignal.timeout(config.timeoutMs)])`，其中只有插件卸载会 abort `lifetime`。
- `lib/index.js` 的 `ctx.on('session/disposed', ...)` 与 `ctx.on('agent/disposed', ...)` 只 `states.delete(...)`，没有任何按会话的 AbortController 或 abort 调用。
- `lib/index.js` 的 `runCheck` 在 `await callReviewer(...)` 返回之后才用 `states.get(sessionId) !== state` 与 `ctx.agents.get(sessionId) !== agent` 丢弃结果。
- 宿主 `dsh-session/src/index.ts` 的 `emitDisposed(entry)` 通过 `invokeContainedSessionObservers(..., 'session/disposed', ...)` 派发会话销毁事件；`dsh-agent/src/index.ts` 的 `AgentRegistry.emitDisposed(entry)` 派发 `agent/disposed`。这两个事件确实会到达未标 scope 的插件监听器。

**为什么会导致错误行为**：用户在判定请求在飞时关闭会话或代理后，宿主状态已删除，但判定 HTTP 请求不会被中止，可能继续等待到 `timeoutMs`（默认 180s）并消耗一次判定调用；设计承诺的“随生命周期信号中止”没有发生。结果随后会被丢弃，因此不会把错误提醒投递到已关闭的会话，不构成错误决策；这是生命周期行为的偏差，记 MINOR。

## 3. 已核对且未发现问题的项

以下逐项对照 `requirement.md`、`design.md` 与安装树 `D:\Program\nvm\v24.18.1\node_modules\@deepseek-ai\dsh` 下同名包的 `src/`（均实际读过）核对，未发现问题：

- **冻结版与门禁**：14 个被评文件的组合指纹与派发值一致；`design.md` SHA256 与派发值一致；`pnpm run check` 通过（74 个测试全部通过）。
- **计数口径**：`dsh-agent-loop/src/agent.ts` 的 `step()` 在正常完成、空 `max-tokens`、被中断但有内容的路径提交 `assistant/message`；失败/重试走 `assistant/attempt`；全安装树 `append('assistant/message'` 只命中该文件的两处。`lib/index.js` 的 `session/event` 监听器只对 `event.type === 'assistant/message'` 自增 `modelCalls`，空消息与中断有内容的消息都会计，`assistant/attempt` 不计；子会话按 `header.origin` 跳过；插件自身提醒是 `user/message`，不计。测试覆盖 29 次零触发、30/60/90 各触发一次，以及真实 `SessionStore` 90 条的 30/60/90 与 `seq`。
- **触发与调度**：`scheduleCheck` 的条件是 watched、配置有效、`reviewReady`、`scheduled`/`reviewing` 未占用、`modelCalls - lastCheckedCalls >= intervalModelCalls`；`maxPerSession` 不参与触发。`lastCheckedCalls` 在调度点推进；`reviewing`/`scheduled` 防重复；`queueMicrotask` 不在同步 append 路径；`runCheck` 整体 try/catch，`ReviewFailure` 记 class，其它异常记 `class=internal` 并截断到 200 字符。
- **输入与渲染**：`runCheck` 只调用一次 `agent.session.deriveMessages()`，没有切片、筛选、裁剪、去重或重排；`dsh-session/src/index.ts` 的 `deriveMessages()` 与 `dsh-session/src/surface.ts` 的 `deriveEventMessage` 确认空 `system`/`developer`/`assistant` 不投影、`user`/`tool` 空内容仍投影。`lib/render.js` 按原序渲染 5 种角色与 7 种核心块，覆盖空内容与未知块；`test/render.test.mjs` 用整段输出等值覆盖了顺序与全部块。消息头按 `user`/`tool`/`developer` 的 `source.kind` 打标签，系统与 assistant 不带标签；`source.kind` 表与宿主 `AgentInstructionSource`、`SkillCatalogSource`、`SkillInvocationSource`、`runtime-context`、`GoalMessageSource`、`SessionReferenceSource`、`agent-message`/`subagent-settled`、`repeat-tool-reminder` 的字段一致。`lib/render.js` 的 `renderMessage` 只在 `role === 'tool'` 且 `includeToolResults !== true` 时整条擦除内容并保留 `callId`/`isError`；assistant 的 `replayState` 从未序列化；文本、思考、`tool-call.arguments` 无转义、无裁剪、无长度处理。
- **判定请求**：`lib/review.js` 的 `callReviewer` 使用 `POST {baseURL 去掉尾部斜杠}/chat/completions`、`content-type: application/json`、非空 `apiKey` 才带 `authorization: Bearer`；`model`、`messages[0]` 的准则 + 代码追加的契约、`messages[1]` 的固定前言 + 整段渲染、`temperature: 0`、`max_tokens: maxTokens`、`stream: false` 均符合设计；`timeoutMs` 通过 `AbortSignal.any([lifetime, AbortSignal.timeout(...)])` 传入。`parseVerdict` 只取 `verdict`，容忍代码块/解释，大小写与空白规范化；`reason`/`suggested_next` 不采集。`network`/`timeout`/`http`/`unauthorized`/`too-large`/`oversize`/`bad-json`/`truncated`/`no-verdict`/`bad-verdict`/`internal` 均覆盖；错误正文不进入 `ReviewFailure` 消息或日志；测试断言错误标记不出现在日志与栈中。`maxTokens` 在测试中核对到请求体，`timeoutMs` 的 signal 由代码静态核对（见未决项的测试覆盖说明）。
- **投递**：`lib/index.js` 的 `agent/pre-step` 监听器先 `await next()`，再按 `decision.kind`、`pending`、`turn`、`step > pending.step + 1`、`active`/`watched`、`deliveries >= maxPerSession`、`signal.aborted`、`decision.messages` 为空且 `lastHadToolCalls !== true` 的顺序处理；只有全部通过才返回 `{...decision, messages: [...decision.messages, reminder]}`，同时 `pending = null`、`deliveries += 1`。`dsh-agent/src/runtime-types.ts` 的 `PreStepDecision` 与 `dsh-agent-loop/src/agent.ts` 的 `preStep()`/`turn()` 确认 `agent/pre-step` 是 waterfall、`decision.kind === 'enter'`、`pending` 的 turn/step 边界与“不制造下一步”的闸门依据。插件没有调用 `session.append`、`inbox`、`steer` 或 `inject`；测试断言 `session.append` 调用次数为 0，以及空消息批次不强制追加、轮次切换与跨步丢弃、Stop 不投递、预算耗尽只丢投递不停止检查。
- **配置**：`lib/index.js` 的 `Config` 与 `lib/settings.js` 的 `DEFAULTS` 都是 14 个字段；`LIVE_FIELDS` 是除 `enabled` 外的 13 个 live 字段，客户端页面恰好这 13 个（`enabled` 为非 live 装载开关，设计 §2.7 明确不 live）。`intervalModelCalls` 的 schema `.min(30)` 与 `resolveConfig` 的 `readInteger(..., 30)` 一致；`maxPerSession` 的 `.min(0)` 与 `readInteger(..., 0)` 一致，0 合法；`timeoutMs` 上限为 `TIMEOUT_MAX`；`enabled` 非 `.volatile()`，其余 13 个均 `.volatile()`。非法配置由 `currentConfig` 捕获、记一次警告并暂停，不抛到宿主；修好后下一次事件恢复；空 `baseURL`/`model` 装载成功、记一次警告、不送审。测试覆盖 schema/DEFAULTS 一致、29 被 schema 拒绝、非法 live 配置暂停并恢复、空端点警告并恢复。
- **客户端**：`test/client.test.mjs` 核对 `GROUPS` 字段集合与 `LIVE_FIELDS` 完全一致（13 个 live 字段）、zh/en 两份字典键一致、页面文案与 locale 文件就位；`editsOf` 对 `reviewReminder` 的 `{{name}}` 与宿主 `resolveConfig` 使用同一规则拒绝，且测试同时断言宿主也会拒绝；`apiKey` 在 `draftOf` 中始终为空、`form.state.value.apiKey` 不回显，空值不写、填写才写、清除开关写空串；slot 的 `name`、`key`（`dsh-drift-watch#drift-watch`）、`locale` 与 `cordis.patch.yml` 的行 id/包名一致。宿主 `dsh-client-ui-plugin-manager/src/client/slot-contract.ts` 的 `plugins.row.config` 契约与 `dsh-client-ui-settings/src/client/config-form-types.ts` 的 `ConfigFormSnapshot`/`mutate` 形状与页面使用方式一致；`settings.describe` 的 `volatileForm` 与 `redactSecrets` 确认页面只看到 live 字段、密钥不回声。该部分与 v0.4.4 的 `client.js` 行为（summary 返回 null、密钥空值保持、slot 键）保持一致。
- **不存会话内容与不写日志**：`states` 的每会话字段只有计数、布尔、`pending {turn, step, text}`；`text` 是配置文案；日志只含 session id、计数、seq、turn/step、verdict class 与失败 class；`review.js` 的解析错误不带正文，错误路径不把正文写进日志。测试用“透传错误标记不出现在日志/栈”与“append 次数为 0”做了反证。
- **测试真实性**：渲染测试使用整段输出等值（非子串）覆盖 5 角色 × 7 块、块序、空内容、未知块；计数测试使用真实 `SessionStore` + 真实插件模块，投递测试使用真实插件模块加手工构造的 pre-step waterfall 决策与 fake session/agent（设计 §5 允许的落地方式）；配置测试与客户端测试分别与 `DEFAULTS`/`LIVE_FIELDS`/`resolveConfig` 交叉核对；未发现恒真断言、自证断言或“测试生成器与实现共用同一段代码”的断言。

## 4. 未决项

以下不作为打回依据：

- **`oversize` 是否覆盖非 2xx 错误正文（设计口径）**：设计 §2.4 把 `oversize` 写成“响应正文超过 4 MiB 上限”，未区分成功/错误；代码在 `lib/review.js` 的 `callReviewer` 里先 `await response.text()` 读完整错误正文再分类，4 MiB 的 `MAX_RESPONSE_BYTES` 检查只在成功响应路径执行。设计 §4.9 又承认网关错误体可能回显整段会话，因此错误正文在字面上可能属于“响应正文超过 4 MiB”。判定失败仍 fail-open，不产生错误提醒；这是设计口径的歧义与潜在内存压力，不是当前判定错误，故未记为 finding。
- **测试覆盖弱点（非 finding）**：`test/review.test.mjs` 的 timeout 用例让 fetch 自己抛 `TimeoutError`，没有断言 `callReviewer` 把 `signal` 交给 fetch（代码静态核对已传，`lib/review.js` 的 `callReviewer` 在 `init` 里展开 `signal`）；`test/render.test.mjs` 的 50k 长文本用 `includes` + `rendered.length >= long.length`，没有断言“原文总量 + 框架行”的精确长度（整段等值夹具覆盖了固定样例，长文本只证明未截断）；`test/host.test.mjs` 的 29 次零触发与空消息用例使用 fake session，真实 `SessionStore` 用例覆盖 90 条的 30/60/90，但没有真实 Session 的 29 次零触发与“中断有内容”消息；`test/client.test.mjs` 没有断言 `TYPE_TO_CONTROL` 覆盖 `GROUPS` 用到的全部 type（`lib/client.js` 的注释声称有；当前 5 种 type 都在表内，无现状缺陷）。这些不影响本次 PASS 判定。
