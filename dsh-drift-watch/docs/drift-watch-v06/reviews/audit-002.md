# 独立审查 audit-002 — dsh-drift-watch 0.6.0 增量复核

- 复审对象：BLOCKER-1 修复后的 `lib/index.js`、`test/host.test.mjs`、`design.md`，以及相关 README/HANDOFF/client 测试。
- 宿主事实源：`D:\Program\nvm\v24.18.1\node_modules\@deepseek-ai\dsh`（版本 `0.2.2-rc.5`；下文以 `H` 代表其下 `node_modules\@deepseek-ai`）。
- 只读审查：未安装、未改 profile、未修改任何现有文件；唯一写入是本文件。
- 冻结值复核：
  - `design.md` SHA256 = `5A79C3F34DD64405944A82AB7D87FDE54294C8E7797955B89B62EA5C7011A86C`，与派发值一致。
  - `lib/` + `test/` + `package.json` 共 14 个文件，按路径排序、拼接大写 SHA256、再 SHA256 = `406884907D4A866B09F4FD323301B034DE752D57556AD94DFE039FBCD0F6D8D4`，与派发值一致（大小写归一后一致）。
- 门禁：`pnpm run check` 退出码 `0`，`tests 75 / pass 75 / fail 0 / skipped 0`；插件仍未安装（`Test-Path ...\node_modules\dsh-drift-watch` 返回 `False`）。

## 1. 结论

**BLOCKER-1 已闭环（运行时代码）。** 新的“迟到投递”路径成立：去掉步号闸门后，同一轮内判定返回后的第一个 `agent/pre-step` 就能投递；跨轮由 turn 闸门挡住，pending 不会拉起空闲会话，也不存在“跨到新轮才投递”的路径。

**结论：运行时代码 PASS；按“design/README/HANDOFF 已同步”的交付验收，打回。** 原因不是新的运行时缺陷，而是文档仍未同步：`design.md` 的 §1.1、§2.6 状态表、§4 风险 12，以及 README/HANDOFF 仍在描述已删除的 `pending.step`/`stale-step`/`state.turn`。如果本次只问“插件能不能跑、提醒能不能发”，答案为 PASS；如果“设计已同步”是验收门，则这些文档是一处必须修的阻断项。

## 2. BLOCKER-1 闭环分析

### 2.1 代码路径已符合“投递时机不重要”

- `pending` 现在是 `{ turn, text }`（`lib/index.js:284`），不再保存 step。
- `agent/pre-step` 只保留：pending 存在、`payload.turn !== pending.turn`、`active`/`watched`、预算、`signal.aborted`、以及“不制造下一步”的闸门（`lib/index.js:364-407`）。
- 已删除 `payload.step > pending.step + 1` 的 `stale-step` 分支；`lib/` 中不再有 `pending.step` 或 `stale-step` 的代码路径（grep 只命中 `reminder queued ... step=${trigger.step}` 这条日志）。
- `state.turn` 和 `turn/start` 分支已删除；`session/event` 现在只对 `assistant/message` 计数（`lib/index.js:336-349`）。

### 2.2 迟到投递不会跨轮

- `pending.turn` 取自触发检查的 `assistant/message` 的 `data.turn`（`lib/index.js:342-347`、`:284`）；投递时与 `payload.turn` 比较，不等就丢弃（`lib/index.js:368-373`）。
- 宿主 `turn()` 每次从 `phase.turn + 1` 取轮号并在 `turn/start` 记录（`H/dsh-agent-loop/src/agent.ts:340-346`）；`turnBoundary` 投影用 `turn/start` 更新 `lastTurn`（`H/dsh-agent/src/projection.ts:31-38`）；新 agent 从投影的 `lastTurn` 起步（`H/dsh-agent-loop/src/index.ts:568`）。因此新轮的 turn 号只会更大，不会回退复用。
- 即使判定在触发轮结束后才返回，`pending` 也只在下一个 turn 的第一个 pre-step 被 turn 闸门丢弃；在此之前没有 pre-step 可投递。
- 现有 `a different turn drops the reminder`（`test/host.test.mjs:327-338`）覆盖了“不同 turn 直接丢弃且不复发”。

### 2.3 不会唤醒空闲/Stop 的会话

- `agent/pre-step` 只由 `ReactLoopAgent.turn()` 调用（`H/dsh-agent-loop/src/agent.ts:353`）；`preStep()` 是私有方法，只有这一个调用点（grep 只有 `:289` 定义、`:353` 调用）。
- `turn()` 只由 `wakeDriver()` 启动的 driver 进入（`H/dsh-agent-loop/src/agent.ts:235-256`、`:333-353`）。插件没有 `send`/`steer`/`followup`/`inject` 调用；`pending` 只是内存对象，不会触发 driver。
- 空闲会话没有 pre-step；pending 即使存在，也只会在下一次由用户/steer/维护任务真正开出的新轮 pre-step 上遇到 turn 闸门并丢弃。
- Stop 后 `turn()` 以 aborted 结束；下一轮 turn 号更大，pending 在第一个 pre-step 被 turn 闸门丢弃；`signal.aborted` 分支只保留 pending，不追加消息（`lib/index.js:390-391`）。现有 `signal.aborted` 用例（`test/host.test.mjs:384-400`）覆盖“不投递但保留，几步后仍可投”。

### 2.4 pending 生命周期

- 每会话只有一个 pending 槽（`lib/index.js:127-148`）；新的 drifting 结论遇到已有 pending 会 `already-pending` 丢弃（`lib/index.js:279-282`）。
- 清除条件：跨轮（`:368-373`）、配置无效/`active` 关/不再监视（`:375-381`）、预算耗尽（`:383-388`）、成功投递（`:400-407`）。
- 不满足“本步本来就要跑”的条件时保留 pending（`:393-398`）；若本轮到结束都没有可投递的 pre-step，pending 留到下一轮，在第一个 pre-step 按 turn 丢弃。会话或 agent 销毁时 abort + 删除状态（`:410-419`）；插件卸载时 `lifetime` abort，状态随 fiber 释放。pending 只含配置文案和 turn，不含会话内容。
- 结论：pending 生命周期已收窄到“同一轮内等待可投递的 pre-step”，不会跨轮、不会自行制造 pre-step；最坏情况是一个空闲会话保留一条 pending 文案，直到下一轮或销毁。

### 2.5 turn 闸门

- `payload.turn` 来自宿主 `preStep(target, {turn, step})` 的 `turn`（`H/dsh-agent-loop/src/agent.ts:289-303`、`:353`）；`pending.turn` 来自 `assistant/message` 的 `data.turn`（`H/dsh-agent-loop/src/agent.ts:580-589` 的 append 数据、插件 `lib/index.js:342-347`）。两者是同一 turn 编号域。
- 宿主 turn 号单调递增（`agent.ts:340-346`、`:430-438` 的下一轮 +1；`projection.ts:31-38` 的 `lastTurn`；`index.ts:568` 的 resume 起点）。没有发现同号复用的路径。
- 结论：turn 闸门足以阻止跨轮投递；`pending` 没有 step 后也不会把“旧轮结论”带到新轮。

### 2.6 测试覆盖与仍然存在的测试局限

- 新用例 `a late drifting verdict still delivers at the next pre-step of the same turn, once`（`test/host.test.mjs:301-325`）在 `pendingStep + 5` 的 pre-step 投递，并断言只投一次；它直接覆盖了“迟到”语义。
- `a different turn drops the reminder`（`:327-338`）覆盖跨轮丢弃。
- `an empty step whose assistant had no tool calls is not forced to run`（`:340-354`）现在只验证不追加、不产生 `stale-step`，不再要求丢弃；符合新语义。
- `signal.aborted`（`:384-400`）改为 step+3 仍可投，覆盖 aborted 后的保留。
- 但这些用例仍然使用 fake harness：`seedPending()` 用 30 条纯文本 assistant（`:123-134`、`:172-179`），`runPreStep()` 手动调用监听器（`:143-162`），没有真实 `ReactLoopAgent.turn()`/`step()`/`tools.execute`。真实宿主中无 tool-call 的 assistant 在正常无 inbox 时会结束轮次，因此 `seedPending` 本身仍不是真实长轮的时序；新测试证明的是监听器在“turn 1 + step+5”状态下的行为，不是端到端宿主投递。该限制不推翻代码结论，但它仍是测试真实性的缺口（见 §5）。

## 3. 新发现的问题

### MEDIUM-1：design/README/HANDOFF 仍未同步，和代码直接冲突；这不是运行时缺陷，但“design 已同步”的交付断言不成立

**问题**

这次代码按用户口径删除了 step 闸门、`pending.step`、`state.turn`、`turn/start` 处理，但多份文档仍在描述旧行为；其中 `design.md` 自己同时保留了新旧两套说法。

**证据**

- `design.md:24`（§1.1 正常路径第 6 步）仍写“写入唯一一条待投递提醒 `{turn, step, text}`，`turn` / `step` 取自触发事件”；同文件 `design.md:217`（§2.5）已改为 `{turn, text}`。同一设计内自相矛盾。
- `design.md:250`（§2.6 状态表）仍列 `turn 当前轮号（由 turn/start 事件更新）`；代码已删除 `state.turn` 和 `turn/start` 分支。用户声称“§2.6 状态表更新”，实际没有。
- `design.md:402`（§4 风险 12）仍写“运行期再校验一次，非法则暂停送审并记一次警告，恢复合法后自动继续”；同文件 `design.md:279` 已改为“schema 校验在宿主装载/更新前完成，非法候选进不到插件；插件自身校验拒绝才暂停”。这条是上一轮 MEDIUM-2 要求同步的内容，仍留着旧口径。
- `design.md:226` 仍写“按规则 7 的括注丢弃”，但当前规则 7 是“投递”，规则 6 才是“不制造下一步”；交叉引用已过期。
- `design.md:13` 仍写“只在同一轮、模型本来就要继续跑的下一个步骤上”，现在允许判定晚若干步后在第一个 pre-step 投递；“下一个步骤”措辞已不准确。
- `README.md:15` 仍写 `drifting` 时写入 `{turn, step, text}`；`README.md:45` 仍写“只投给触发检查那一步的紧接下一步（`payload.step <= pending.step + 1`）”；`:46` 仍写 `stale-step`；`:48` 仍写“等不到就按跨轮/跨步丢弃”；`README.md:5` 仍写“轮次/步骤边界”。这些都与代码/新设计冲突。
- `HANDOFF.md:18` 仍列状态 `pending {turn, step, text}` 和 `turn`；`:21` 仍写“紧接下一步、跨过下一步就丢弃”；`:53-62` 的投递闸门仍把 `payload.step > pending.step + 1` 作为第 3 条 `stale-step`。
- 反过来，`README.md:73/99` 与 `HANDOFF.md:46` 的配置非法口径已修好；`HANDOFF.md:7/72` 的测试数已改成“以命令输出为准”；`test/client.test.mjs:235-247` 已补 `TYPE_TO_CONTROL` 覆盖用例。文档修了一部分，但投递语义这组没有修。

**后果**

- 运行不受影响；但读者会按 README/HANDOFF 以为 `pending` 含 step、`stale-step` 存在、投递只到紧接下一步，和实际代码相反。
- 如果 design 是本次验收的规格（项目规则如此），`design.md:24/250/402` 与代码的冲突意味着“设计已同步”不成立，不能以 PASS 记录；至少应把 §1.1、§2.6、§4 风险 12、``design.md:226` 的交叉引用、README/HANDOFF 的投递语义全部同步。
- 这不是运行时阻断项；如果只问插件能不能跑，PASS 不受影响。

### LOW-1：新增“迟到投递”测试仍未模拟真实宿主循环，不能单独证明跨轮/唤醒

**证据**

- `test/host.test.mjs:301-325` 的 late 用例仍由 `seedPending()` 产生：30 条纯文本 assistant（`:123-134`、`:172-179`），然后 `await flush()`，再手动 `runPreStep()`（`:143-162`）。真实宿主中第一条无 tool-call 的 assistant 在正常无 inbox 时会结束轮次（`H/dsh-agent-loop/src/agent.ts:592-593`、`:401-405`），不会产生 30 步。
- `runPreStep()` 手动调用监听器，不执行 `turn()`/`step()`，没有真实 `tools.execute`，也无法观察 idle/Stop 下的 driver 行为。
- 现有 `a different turn` 用例（`:327-338`）只证明“手动把 pre-step 的 turn 改成 2 会丢弃”，没有真实“turn 结束后再开新轮”的宿主路径；idle/Stop 的不唤醒仍主要靠静态推导（`agent.ts:235-256`、`:333-353`）。

**后果**

- 代码结论（跨轮/唤醒不可达）仍可由宿主源码证明；但测试不是端到端证据。新测试能证明监听器的 late delivery 逻辑，不能单独证明“真实长轮里一定送达”。
- 这是测试覆盖缺口，不是本次改动引入的运行时错误；如果要求“测试即证明”，则应在临时 profile 或真实 `ReactLoopAgent` 上补一条：判定 unresolved 时先跑 pre-step，再释放判定，观察下一可运行 pre-step；以及 turn 结束/新轮/Stop 的路径。当前“只读、不安装”的限制下无法执行。

### RISK-1：迟到投递会接受相当旧的判定

用户已明确“投递时机不重要”，因此这不是缺陷，但必须记住：判定可能在很多步之后才回来；`pending` 会一直保留到第一个可投递的同轮 pre-step，模型可能已经自行恢复推进。提醒可能对当前状态不再准确；这是设计取舍，不是新 bug。若需要收敛，只能在“接受滞后”和“丢弃”之间重新选，不再有步号窗口可依赖。

### RISK-2：BLOCKER-2/HIGH-1 按用户口径不再阻断，但事实仍在

默认 `active=true` + 明文 HTTP 私网 `baseURL` + 非空 `model`（`lib/settings.js:31-40`），且当前 profile 旧 `drift-watch` 块仍会被组合覆盖（`C:\Users\guwh\.dsh\profiles\web\cordis.patch.yml:548-555`，含旧 `apiKey`，未复述）；按用户口径不阻断，安装前确认端点并处理旧块即可。

### RISK-3：上一轮未修的响应大小上限仍存在

`MAX_RESPONSE_BYTES` 仍是 `response.text()` 之后的检查（`lib/review.js:123-133`、`:212-215`；非 2xx 路径 `:197-209`），不是读取阶段上限。坏网关返回超大正文仍可能造成内存压力；这不是本次改动引入的，且与 BLOCKER-1 无关，故不阻断本次结论。

### RISK-4：实机 U1–U4、真实网关仍未验证

`HANDOFF.md:79-82` 与 `verify-001.md` 仍写明未执行；离线 75/75 不能替代真实宿主。尤其 U4 的“提醒让模型回到推进”仍未验证；本次只证明提醒有机会送达，不证明它有效。

## 4. 会阻止“能用”的问题

按运行时代码：**没有发现新的阻断项。** BLOCKER-1 的旧竞态已消除；跨轮、唤醒、pending 生命周期、turn 闸门均未发现新的可达错误路径。

按交付一致性：**MEDIUM-1（文档未同步）是唯一必须修的阻断项**，因为它直接推翻了“design 已同步”的验收断言；如果本次验收不把 design/README/HANDOFF 一致性算进门禁，则它可以降为文档问题，不阻断运行。

按实机可信度：U1–U4 未执行，不能声称“真实长会话已验证”；这属于验证缺口，不是代码缺陷。

## 5. 测试/评审复核

- `pnpm run check` 当前 75/75、退出码 0；`test/client.test.mjs:235-247` 的 `TYPE_TO_CONTROL` 覆盖用例已生效；`HANDOFF.md:7/72` 已改为以命令输出为准。上一轮 LOW-2/LOW-3 的修复成立。
- `README.md:73/99`、`HANDOFF.md:46` 的配置非法口径已修；`design.md:279` 已修，但 `design.md:402` 仍留旧口径。上一轮 MEDIUM-2 只修了一半。
- `test/host.test.mjs:301-325` 的新 late 用例成立，但它仍不是宿主循环；真实 `ReactLoopAgent` 没有在测试中出现。`seedPending` 的 30 条纯文本 assistant 在真实宿主会提前结束轮次，因此该测试不是端到端证明。
- 新增/修改的 `a different turn`、`empty step`、`signal.aborted` 用例覆盖了 turn 丢弃、不制造步骤、aborted 保留；`stale-step` 相关断言已删除，测试与代码一致。
- 未发现新的死代码：`pending.step`、`state.turn`、`stale-step` 在 `lib/` 中已无路径；`trigger.step` 仅用于日志（`lib/index.js:286`），符合“检查上下文”的残留用途。
- 未发现新的 wake 路径：`preStep` 只有 `turn()` 一个调用点；插件没有 `send`/`steer`/`followup`/`inject`；pending 不会触发 driver。
- 未发现新的跨轮路径：turn 号单调；`pending.turn`/`payload.turn` 同域；不同 turn 丢弃；resume 从 `lastTurn` 起步。
- 仍未覆盖：真实宿主 long turn、真实 Stop、真实 idle、真实 U1–U4、真实网关 `max_tokens`/`temperature`、插件卸载的测试 disposer（fake `effect` 从未调用 disposer）、真实 `SessionStore` 的 compaction/empty/interrupted 变体。

## 6. 结论

- **BLOCKER-1：闭环。** 代码去掉了 step 窗口；迟到投递在同一轮第一个 pre-step 生效；跨轮由 turn 闸门挡住；不会唤醒空闲/Stop 会话；pending 生命周期有明确清除条件。
- **新运行时问题：未发现。** 需注意的只是“迟到结论可能很旧”这一用户已接受的取舍。
- **交付结论：打回（仅文档同步）；运行时代码 PASS。** `design.md:24/250/402/226`、`README.md:15/45/46/48`、`HANDOFF.md:18/21/53-62` 仍在描述旧 step 闸门/`state.turn`/旧配置非法口径；“design/README/HANDOFF 已同步”不能成立，修完这些文档后即可按运行时 PASS 收口。若本次只验收“插件能不能用”，则不受这些文档条目阻断。
