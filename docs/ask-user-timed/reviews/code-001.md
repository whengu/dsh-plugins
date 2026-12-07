# code-001 — dsh-ask-user-timed 独立代码评审

被审对象（冻结版本 sha256，逐一核对，**三份全部一致**）：

| 文件 | sha256 | 核对 |
|---|---|---|
| `lib/index.js` | `3DB9A6CB4C504CB82A760CCD471B7C82ED5E0CDE00997F4499D7A4BF3E0113E6` | 一致 |
| `cordis.patch.yml` | `20D457D6C517A7C4A82C2D6535D6FFFF11A03B0A821A58861B45633B9123EA0E` | 一致 |
| `package.json` | `A957E71B5F9765FFA0D52ACEFD6A9D6642A34552FFE0282E93568345AE5D4089` | 一致 |

评审方式：源码静态走读、调用链推演，并以安装版本 `D:\Program\nvm\v24.18.1\node_modules\@deepseek-ai\dsh`（0.2.2-rc.5）的源码核实运行时语义。未运行被审代码，未运行测试。

## 结论

`PASS`

未发现阻塞交付的问题。关键运行时假设均已在安装版源码中得到证实：

- **`tools/execute` 可替换 `exec.signal` 且会与调用方信号重新融合**：`@deepseek-ai/dsh-tools/src/pipeline.ts` 的 `dispatchToolBody` 读取 `exec.signal`，经 `fuseToolSignals(callerSignal, wrapperSignal)` 后赋给工具体；`finally` 恢复 wrapper 信号。根级（无 scope tag）监听器会被 `scopeTarget` 的过滤器全局接纳（`@deepseek-ai/dsh-scope/src/index.ts` 的 `scopeTarget`），因此 profile 根层插入本插件确实能收到 agent 作用域的 `tools/execute`。
- **失败结果保留 wrapper 自写 content/meta**：`pipeline.ts` 的 `normalizeDispatchResult` 在 `result.isError` 分支原样保留 `content`、`error`、`meta`，只有成功分支才 `createSuccessResult` 重校验/重渲染。本插件只走失败通道，故话术正文不会被 `output.schema`/`render` 覆盖。
- **`ask_user_question` 确实会把 `exec.signal` 传到等待链并响应中止**：`@deepseek-ai/dsh-tool-ask-user/src/index.ts` 的 legacy `execute` 把 `exec.signal` 传给 `ctx.userQuestions.ask`；`@deepseek-ai/dsh-tool-ask-user` 的预设行在 `@deepseek-ai/dsh-web-app/presets/standard.patch.yml` 中无 `config`，默认 `mode: 'legacy'`（阻塞式），与设计 F1 一致。
- **中止会撤销问题、撤掉卡片**：`@deepseek-ai/dsh-api-gateway/src/index.ts` 在宿主请求 signal 中止时 `pending.source.reject(...)` 并下发 `cancel` 帧；客户端 `remote-events.ts` 以该帧中止 delivery signal，`@deepseek-ai/dsh-client-ui-user-questions/src/client/contract/slots.ts` 的 `createWaterfallRequest` 随之以 `ASK_ABORTED` 结束 channel，`client/index.ts` 的 `answerQuestion` 在 `finally` 中 `card.remove()`。该路径与设计 2.5「问题撤销、卡片撤掉」相符。
- **预设未被触碰**：插件只是一条根级 `insert`（`cordis-plugin-include/src/patch.ts`：无 target id 的 insert 追加到根），没有复制或改写 preset 声明。
- **零依赖、无 `@deepseek-ai/*` import**：`lib/index.js` 无 import；`package.json` 无 `dependencies`；`engines.dsh: ">=0.2.2-rc.5"` 对 0.2.2-rc.5 在 `includePrerelease` 下满足。
- **默认话术逐字为「用户没有回答这个问题。」**，`timeout` 默认 120、范围 1–2147483，与需求 A3/G4/G6 及设计 2.2/2.4 一致。
- **非目标工具不受影响**：`apply` 在 `exec.name !== 'ask_user_question'` 时直接 `next()`，不替换 `exec.signal`（A8）。
- **非法配置在挂载时抛错**：`validateTimeout` 对非整数、越界、`Number.isInteger` 失败均抛错；`validateMessage` 对非字符串/空白串抛错（A11）。

## Findings

### MINOR — 上游取消与到期定时器的竞态仍可能把取消伪装成超时

- 位置：`lib/index.js:50-71`（`withDeadline`）、`lib/index.js:146-156`（`apply` 的返回值判定）。
- 判定依据：
  - `fired` 只在定时器回调中置 `true`；上游 abort 触发的 `forward`（`lib/index.js:59-61`）既不清除定时器，也不记录「谁是先到的原因」。
  - `next()` 的结算与定时器是两条独立路径：上游在 `t=deadline-Δ` 中止后，`dispatchToolBody` 仍要等工具体到达静止（`pipeline.ts:263-293` 的注释与实现）才会让 `next()` 结算。若这期间定时器触发，`timedOut()` 为 `true`，`apply` 会返回 `timeoutResult`，而实际先发生的是调用方取消。
  - 对照安装版 DSH 自身的超时策略：`@deepseek-ai/dsh-tool-call-timeout-policy/src/index.ts:61-79` 用 `deadline()` 生成 `AbortSignal.any([upstream, timer.signal])`，`timeoutOf(d.signal, 'TOOL_TIMEOUT')` 只在超时原因确实是本层的 `TimeoutReason` 时才替换；`@deepseek-ai/dsh-timeout/src/index.ts` 的 `deadline` 利用 `AbortSignal.any` 的「先 abort 者原因获胜」语义。本插件用布尔量而非「先到原因」，不具备这一性质。
- 影响：A7「调用方取消不被伪装成超时」在窄窗口（取消落在到期前数毫秒到结算延迟之间）可能被破坏：`tools/result` 观察者与持久化结果会记录 `ASK_TIMEOUT`，而非调用方的 `ASK_ABORTED`。窗口窄、且调用方取消时 turn 已中止、结果通常不会续送给模型，未观察到会改变会话数据或造成悬挂的路径，故判 MINOR，不阻断交付。
