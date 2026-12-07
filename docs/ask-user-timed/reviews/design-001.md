# design-001 — 冻结设计评审

- 被审对象：`docs/ask-user-timed/design.md`
- 声明哈希：`EE692C4DE95EAA321DDE870073ED70125B66D2191B2C5A1C8FB4A9BAB588EEE2`
- 实测哈希：`EE692C4DE95EAA321DDE870073ED70125B66D2191B2C5A1C8FB4A9BAB588EEE2`（一致）
- 核对环境：DeepSeek Harness 0.2.2-rc.5 安装版本源码（`D:\Program\nvm\v24.18.1\node_modules\@deepseek-ai\dsh`），全文静态走读，未运行被审对象或测试
- 评审范围：只判「能否进入下一阶段」

## 结论

**打回 — FAIL**

不选 NOT_READY：问题不是资料缺口或未验证，而是设计的事实基础被安装版本源码反证，选定机制（方案 C）在 0.2.2-rc.5 的工具管道里不可实现。
不选 VIOLATION：设计没有触碰约束（不改 preset、无第三方依赖、不 import `@deepseek-ai/*`）。

阻断理由：`§2 F5` 与管道实际行为相反，`§4.4` 的超时结果在返回途中必被重新规范化成 `isError:true`（校验失败）或被改写正文，因此 G3 / A2 / A3 / A4 / A5 不可能达成；`§4.3` 的分支模型又假设 `next()` 抛错，而该层 `next()` 恒 resolve，到期路径在设计里没有被定义。两条互相独立，均需重做后重审。

## Findings

### BLOCKER 1 — `tools/execute` wrapper 返回的 Success 会按「可见工具的 output 契约」重新规范化，`§4.4` 的结果形状不可能存活

位置：`design.md:19`（F5）、`design.md:46`（4.3 第 4 步）、`design.md:52-66`（4.4）

判定依据（全部来自 0.2.2-rc.5 源码）：

1. F5 断言「waterfall wrapper 返回的是最终结果，不再过该 schema」。实际相反：`dsh-tools/src/pipeline.ts` 的 `dispatch()` 在 waterfall 返回后**无条件**调用 `normalizeDispatchResult`（L306-310）；该方法只对 registry 自己产出、且命中 `canonicalResults` 令牌的结果跳过（L578-579），插件构造的对象不可能命中，于是走 `createSuccessResult(exec, tool, result.value)`（L589-591）。
2. `createSuccessResult`（L545-575）先用 `validateJsonSchemaValue(tool.output.schema, detached, 'value')` 校验（L547），违规即 `throw new ToolOutputError`（L548）；通过后用 `tool.output.render(exec.arguments, value)` **重算** content（L552），`meta` 只从 `output.presentationMeta` 产生（L558-563）。也就是说 wrapper 自己写的 `content` 和 `meta` 都不会保留。
3. `ask_user_question` 的（legacy 阻塞定义）output.schema 在 `dsh-tool-ask-user/src/index.ts` L77-98：根节点 `type:'object'` + `additionalProperties:false`，属性只有 `answers` 且 `required:true`；`defineTool` 编译时把逐属性的 `required:true` 提升为根 `required:['answers']`（`dsh-tools/src/schema.ts` L284-288 的 `property-map-tail`，`defineTool` 在 L555-586，输出 schema 由 `valueSchemaSpecToJsonSchema` 编译）。
4. 因此 `value: { noAnswer: true }` 会同时触发两类违规：`missing required property "value.answers"` 与 `"value.noAnswer" is not a declared property (additionalProperties: false)`（`dsh-tools/src/json-schema.ts` L561-579）。`ToolOutputError` 的文本是 `tool "ask_user_question" returned invalid output: …`（`dsh-tools/src/contracts.ts` L328-337），随后 `dispatch()` 的外层 catch 把它变成 `final-result`（`pipeline.ts` L329-331），最终结果是 `isError: true`。
5. 反过来把 value 改成能通过 schema 的形状（例如 `{ answers: [] }`）也不行：content 会被 `render` 覆盖为 `JSON.stringify(value)`（`dsh-tool-ask-user/src/index.ts` L97），配置话术仍然到不了模型，并且 `{answers: []}` 还会被投影解释成「用户跳过」（`dsh-tool-ask-user/src/index.ts` L32、`dsh-tool-ask-user/src/timed.ts` L28-29），与 F6 冲突。

后果：`§4.4` 声明的那一个结果对象，模型永远看不到。到期后模型拿到的是 `INVALID_TOOL_OUTPUT` 错误（或一句 JSON），A2 / A3 / A4 / A5 全部失败，G3、G4、G5 均落空。这是选定方案 C 与管道契约的结构性冲突，不是编码细节。

### BLOCKER 2 — `§4.3` 的分支判据（`next()` 抛错）与实际控制流相反，到期路径没有被设计

位置：`design.md:43-50`（4.3 第 3–5 步）、`design.md:80`（R5）

判定依据：

1. 同一份设计的 F3（`design.md:17`）自己写着「`next()` 返回规范化结果」，而 4.3 的第 4/5 步却按 `next()` 抛错分支，内部自相矛盾。
2. 实际控制流：waterfall 的 `next` 就是 `dispatchToolBody`（`pipeline.ts` L302-309，实现 L263-293），工具 body 抛错在 L285-288 被 catch 并转成 `toolErrorResult(...)`；方法本身只有 resolve，没有 reject 路径。到期时 body 抛的 `UserQuestionError`（`dsh-user-questions/src/index.ts` L46、L53-58、L291-293、L353-358）是 `HarnessError`，带身份，不会被识别为「未分类取消」（`pipeline.ts` L286 + L704-712），于是直接变成 `isError:true` 的 Failure。
3. 同层的官方实现可以对照：`dsh-tool-call-timeout-policy/src/index.ts` L67-79 的做法是 `await next()` 之后用 `timeoutOf(d.signal)` 判定本插件计时器是否触发，只在**结果通道**替换；它替换的内容也是 `isError:true`（L41-48）。这印证该层是「结果」语义，不存在「抛错」语义。
4. 4.3 缺少「`next()` 正常返回但已到期」这一分支：到期时按字面实现，只能把 `ASK_ABORTED` 的 Failure 原样返回（第 3 步的字面条件「未到期」不满足，第 4 步不可达），行为未定义。

后果：按设计字面实现，超时后模型看到的仍然是 `ask_user_question was aborted before the user answered`（`ASK_ABORTED`）——正是 `§1` 要消除的现象。A1 形式上「不悬挂」可满足，但 A2 失败、G3 不成立；A7 所写的「原样抛出」在该层并不存在，只能表现为「原样返回 Failure」。

### MINOR — `§4.4` 的 `meta.code` 在成功通道必然丢失

位置：`design.md:65`

判定依据：`normalizeDispatchResult` 的成功分支只额外保留 `additionalContexts`（`pipeline.ts` L589-595），`createSuccessResult` 的 `meta` 只来自 `output.presentationMeta`（L558-563、L568-574）。`ask_user_question` 的工具定义没有 `presentationMeta`（`dsh-tool-ask-user/src/index.ts` L77-98），设计声称「供需要按 code 路由的策略插件使用」的 `meta.code` 不会进入最终结果。

影响：不影响 G1–G6 的判定，但这是一条写进设计的对外契约，按它写的下游策略插件会永远读不到 `ASK_TIMEOUT`。在 BLOCKER 1 之下该路径本就不通，但即使 value 通道被修通，此条仍会独立成立。

## 已核实、不构成问题的部分

以下为对照源码确认成立，记录在此以免复审重复取证：

- F1 ✓：standard preset 的 `tool-ask-user` 行只有 `id`/`name`，没有 `config`，默认走阻塞定义（`dsh-web-app/presets/standard.patch.yml`）。
- F3 的信号部分 ✓：`tools/execute` 允许 wrapper 换 `exec.signal`，registry 会把替换信号与调用方信号融合并在 body 结束后还原（`dsh-tools/src/events.ts` L19-29、`pipeline.ts` L263-293、`fuseToolSignals` L737-764）；`ToolDispatchExecution` 的类型注释同样如此声明（`contracts.ts` L226-238）。
- F4 ✓：结果是判别联合，`ToolExecutionSuccess` 为 `isError:false/value/content/meta?`，Failure 为 `isError:true/error`（`contracts.ts` L340-349、`pipeline.ts` L719-726）。
- F6 ✓：空 `selected` 在工具描述里明确定义为「用户跳过」（`dsh-tool-ask-user/src/index.ts` L31-32、`timed.ts` L28-29）。
- 4.5 的作废链路在**行为上**成立（但机制描述不准）：到期 abort 会经 `projectRemoteEventRequest` 取出请求信号（`dsh-api-gateway/src/stream-protocol.ts` L140-173），信号中止时 `cancelRemoteEvent` 撤下挂起事件并向客户端推 `cancel` 帧（`dsh-api-gateway/src/index.ts` L666-691、L745-762）；宿主侧 `ask` 随后以 `ASK_ABORTED` reject（`dsh-user-questions/src/index.ts` L291-293、L353-358）。注意 legacy 调用根本不进 `userQuestions` 投影（`dsh-user-questions/src/projection.ts` L247-259 的 `fold.timed` 门），所以「卡片撤掉」不是靠投影撤销，而是靠网关的 cancel 帧——设计 4.5 的因果描述与实际不符，但结论方向可用。该链路终点恰好是 BLOCKER 2 描述的那个 Failure。
- 4.2 的上限 2147483 秒与 `setTimeout` 的 2^31−1 ms 上限自洽；A11 的挂载期校验可落地。
- 方案 A / B / D 的否决理由不受本评审影响：A 触 G7 ✓；B 的官方 timed 确为保活语义（`dsh-tool-ask-user/src/timed.ts` L34-46、L199-203 返回 `pending`，投影标 `continued`），触 G2 ✓；D 触 G3 的说法未复核（不影响结论）。
- G7 / G8 与「profile 层无 `@deepseek-ai/*` 解析」约束在设计中未被违反。
- F2（patch 只能定位顶层条目、config 整体替换、`insert` 只能进 `group:true` 行）本次未逐条复核；它不改变本结论，因为 A/B 的否决另有 G7/G2 依据。

## 说明

本次评审未运行任何被审代码或测试，全部结论由安装版本源码的静态走读与契约推演得出。设计 `§7` 自述的行为级判据缺口（A1–A8 未做真实会话验证）本身不是打回理由，但在 BLOCKER 1、2 未解决前，补验证也无法让该设计进入实现阶段。
