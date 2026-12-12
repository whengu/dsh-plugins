# 缺陷登记（dsh-drift-watch）

用户 2026-12-05 指出：D1、D2 会让插件根本不生效，属于最致命一级。
**未经用户核验，不得再安装、发布或宣称可用。**

当前状态：两项都已在源码 0.5.0 修复（离线门禁 79/79 通过），**尚未安装**。装过的是 0.4.4，仍带这两个缺陷。

独立审查两轮：第一轮 CHANGES REQUIRED（抓到 F1–F7），修复后第二轮 **PASS**（F1/F2/F3/F4/F5 关闭，F6 文档残留已补齐，F7 维持升级风险），复审新增的 N1–N4 已处理，见文末。

---

## D1 判别模型的输出预算与它的现实不符（致命）— 源码已修，待实机核验

**原状**：`maxTokens = 1024`、schema 上限 8192、`timeoutMs = 8000`。

**现实**：判别模型是推理模型。送审内容是 12000 字符的过程记录，外加最多 12000 字符的指令/技能。模型先产出思考，思考与正文共享同一个输出预算。

**原后果**：预算被思考吃光，正文为空或不完整 → `answerText()` 抛错 → 捕获后只 warn 一次，fail open → **永不提醒，插件形同虚设**。

**已修**：
- `maxTokens` 默认 60000（schema 上限 200000）；`timeoutMs` 默认 180000（schema 上限 600000）。
- `finish_reason=length` 与"只有 `reasoning_content`、没有正文"都抛出点名 `maxTokens` 的错误，日志不再静默成"没跑偏"。
- 响应体上限从 64 KiB 提到 4 MiB，避免正常的长回答被当成异常。

**核验办法**：插件页把 `maxTokens` 保持 60000，等一次到点的检查；日志应出现 `review requested … (model "…", N steps)` 与 `reviewer verdict "…"`，而不是 `reviewer unavailable`。

---

## D2 触发节奏绑在"轮次"上（致命）— 源码已修，待实机核验

**原状**：检查只挂在 `agent/turn-stopping`，且要求 `turn - lastReviewedTurn >= intervalTurns` 与 `availableTurns >= reviewTurns`（默认 10）。

**现实**：一个轮次 = 一次用户输入触发的完整处理；轮次内 agent 可以跑几百个步骤。用户不发话就没有新轮次。

**原后果**：无人值守的长过程里，检查只在过程结束、用户回来时触发；单轮内 `availableTurns` 长期是 1，永远达不到 10 → **一次检查都不会发生**。

**已修**：
- 观察点下沉到 `session/event` 的 `step/start` / `step/end`；按进程内累计的步骤数计节奏（`intervalSteps`，默认 8），回看最近 `windowSteps`（默认 16）个有内容的步骤。
- 检查在 `queueMicrotask` 里跑，不阻塞 step；`steer` 在下一个 step 边界生效。
- 配置字段由 `reviewTurns` / `intervalTurns` 改为 `windowSteps` / `intervalSteps`（单位变了，旧键不再使用）。
- 摘要以用户自己的话开头（占至多三分之一预算），其次是最新步骤；不再出现轮次/步骤编号。

**核验办法**：在一个只有一条用户消息、随后连续工作很久的会话里观察；`review requested` 日志应随步骤持续出现，而不是等到下一轮才出现。

---

## 独立审查发现、同批修复的缺陷（0.5.0）

审查者：`drift-reviewer`（只读静态审查，对照 dsh 0.2.2-rc.5 源码）。第一轮 CHANGES REQUIRED，下列问题已逐条核实并修复；第二轮 **PASS**。门禁 79/79。

| ID | 问题 | 修法 |
| --- | --- | --- |
| F1（致命） | 迟到判定在用户点 Stop 后仍 `steer`，dsh 的 `steer` 会唤醒空闲会话 → 已停止的会话被重新拉起 | 判定结论先排队，只在**同一轮的下一个 `step/start`** 投递；轮次推进/结束即丢弃。投递点本身就是"这一轮还在跑"的证据，取消后不会再有下一步 |
| F2（重要） | 热装/重装后 `goals` 为空，digest 只有过程没有目标，判定模型只能猜 | `seedGoals()` 与 guidance 同路径，从 `session.surface` 补读最近的人类 `user/message`（仅当内存为空） |
| F3（重要） | `maxPerSession` 用尽后仍按间隔送审，每次可能 60000 输出 token | `scheduleCheck` 在送审前检查开口预算，用尽即停 |
| F4（次要） | 旧 profile 键 `reviewTurns`/`intervalTurns` 被静默忽略，节奏悄悄变成步骤制 | 激活时警告一次旧键已废弃；只有新键缺失时才警告，设好新键后不再重复 |
| F5（次要） | 插件页只有 min 校验，超 schema max 的值能"保存成功"，运行值不变，下次启动可能起不来 | 页面字段补 max 并在 `editsOf` 拒绝越界；`invalid.number` 文案改为"整数且在允许范围内" |
| F6（次要） | locale 与页面文案仍说"轮"、HANDOFF/README 判据仍是旧日志格式 | 全部改为步骤制；HANDOFF 判据改 `N steps`；README 的 `steer` 行改为"只在同一轮下一个 step 前投递，不唤醒空闲会话" |
| F7（升级风险，未改） | `session.eventAt` 在 0.2.2-rc.5 标记 deprecated（"new calls are prohibited"），`snapshotEvents` 同样 deprecated | 保留现实现：两个同步读 API 都已弃用，换投影需要单独验证；记为升级风险 |

### 第二轮复审新增（N1–N4，非阻断，已处理）

| ID | 问题 | 处理 |
| --- | --- | --- |
| N1 | 已 `steer` 进 inbox 的提醒，在随后的 Stop 中不会被撤回；下一次用户发言会在 pre-step claim 到它，旧提醒出现在新请求开头（修复前已存在，非回归） | 投递时记住消息 id；`turn/end` 时对同一轮调用 `agent.inbox.remove(id)` 撤回未被 claim 的那条。**必须在 `queueMicrotask` 里调用**：`inbox.remove` 会 append `agent/inbox/spliced`，在 `session/event` 发布期间同步调用会触发 "session append cannot reenter" |
| N2 | `state.turnEnded` 写而不读，死状态 | 删除；撤回靠 `state.delivered`，不再需要它 |
| N3 | 旧键告警文案说"插件页保存一次即可"，但页面写入不会删除旧键，会每次启动重复告警 | 改为"旧键不会自动删除"；警告只在 `windowSteps`/`intervalSteps` 都缺失时出现 |
| N4 | `invalid.number` 文案在"超过上限"时误导（300000 是正整数） | 文案改为"必须是整数，且在允许的范围内" |

### 审查同时确认没有问题的项

事件名与载荷（`step/start`/`step/end`/`assistant/message`/`tool/call`/`tool/result` 都带 `turn`/`step`）、`session/event` 是提交后同步派发（microtask 排队不会重入）、根上下文监听器覆盖子会话且 `origin` 过滤有效、节奏无重复触发且 `state.reviewing` 在 `finally` 释放、判定失败全部经 `ReviewError` 走 fail-open、提醒消息形状满足 `UserMessage` 要求、schema 默认值与 `DEFAULTS` 一致、digest 硬预算与剔除规则、安装契约与 `files` 白名单。

---

## 待确认

- **60000 `max_tokens` 是否被真实网关接受**：未验证。若网关按模型上限返回 400，日志会带状态码与响应体片段（最多 300 字），不会静默。
- 实机核验要用户点头后才做；核验通过前不安装。
- 提醒是否真的把模型拉回目标（U2）仍然只能靠真实跑偏过程观察，不属于本次修复范围。
