# 目标漂移看门狗（goal-drift watcher）可行性研究

> 状态：**可行性研究（2026-12-05 快照）**，尚未产出代码、未安装任何东西。
> 研究的运行环境：dsh `0.2.2-rc.5`（`DSH_INSTALL_DIR/package.json` 现查）、profile `web`、Windows。
> 本文的机制结论一律给「去哪个文件 grep 什么」的查法，不写行号——行号随版本漂移，锚点打不中就说明官方改了实现，结论作废需重查。

## 0. 结论摘要

1. **需求提的机制（把主力模型的输出逐次送审查模型）不建议照做**：长会话里每一步都送审，成本与延迟随步数线性增长，而它要抓的行为在工具调用层面几乎是一眼可见的（写文档 vs 改代码 vs 跑验证）。建议改成**确定性预筛在前、审查模型只在可疑窗口出手**。
2. **技术完全可行**，四块都有现成、已被生产验证过的接缝：观测（`tools/post-execute` / `session/event`）、独立模型调用（`ctx.llm.stream`）、注入提醒（`agent.inject()` 或决策附带 `additionalContexts`）、目标来源（`ctx.goals.get(agent)` + 最近用户消息）。
3. **真正的难点不是检出，是纠正**。"你偏离目标了"这种没有证据的提醒，模型会当噪音甚至写一段解释（更像在抠文档）。提醒必须带**可核对的证据**（近 N 步里几次文档编辑、0 次代码改动、0 次验证）和**一个具体的下一步**，并且有次数预算与退避，否则自己变成新的刷屏源。
4. **一个绕不开的前提**：判定"偏离目标"需要知道目标。只有会话里存在 Goal（`create_goal`）时才有机器可读的目标文本；否则只能用最近一条用户消息当目标参照，判定置信度天然更低。
5. **零成本的一半值得先做**：确定性提醒（不调模型）就能覆盖你描述的"反复抠文档"场景的大部分；审查模型负责的是"这次文档工作到底是不是任务本身"这种歧义。

## 1. 需求再审视

用户原话要解决的问题：长会话中主力模型陷进文档撰写、抠字眼，反复打转没有实质推进，自己发现不了，只能人工纠正。

拆成两个命题：

| 命题 | 判断 | 依据 |
|---|---|---|
| 模型确实会陷进"文档打磨 → 无实质推进" | 真实 | 用户反复观察到；且工作区 `AGENTS.md` 的流程要求（先规划、先评审、证据、变更清单）本身就在奖励写文档，模型照做是合理的，问题在**配比**不在方向 |
| 模型自己发现不了 | 部分成立 | 通用提醒（"注意别跑偏"）会被忽略；但**带具体计数的质问**（"近 10 步 8 次 .md 编辑、0 次测试"）是模型能立刻被点醒的信息。即：关键不是"有个人盯着"，而是"有人把账算给它看" |

由此推出两个设计约束：

- **提醒必须带证据**，不能是空泛的态度纠正。
- **不能每步都送审**：送审频率要和"可疑"挂钩，而不是和"有输出"挂钩。

## 2. DSH 能给插件什么（事实与查法）

### 2.1 观测：一次工具调用从哪看

| 接缝 | 载荷里有什么 | 查法 |
|---|---|---|
| `tools/post-execute`（waterfall） | `(exec, result, next)`：`exec.name` / `exec.arguments`（已 `JSON.parse` 的 lossless JSON）/ `exec.agent?` / `exec.callId`；`result.isError` / `result.content`。**没有 step 字段** | `@deepseek-ai/dsh-tools` 的 `lib/types/contracts.d.ts` grep `interface ToolExecutionInput` |
| `session/event`（emit，post-commit） | `(session, event)`：`assistant/message`（正文/推理块）、`tool/call`（name/arguments）、`tool/result`、`step/end`、`user/message` | `@deepseek-ai/dsh-session` 的 `src/index.ts` grep `'session/event'`；事件表 grep `SessionEventMap` |
| `agent/pre-step`（waterfall） | 只有 `messages: UserMessage[]`（来自 `inbox.claim()` 的入站批次） | 同 api-catalog grep `'agent/pre-step'`。**不能**用来读工具调用——本仓库 `dsh-subagent-wait-reminder` 的首版就是踩这个坑被判 FAIL（见其 README「评审历史」） |

结论：**观测用 `session/event`（完整、durable、可读 assistant 正文与工具调用）做记账；用 `tools/post-execute` 或延迟执行的异步任务做触发**。

### 2.2 注入：三条通道，语义不同

`@deepseek-ai/dsh-agent` 的 `lib/types/runtime-types.d.ts`（grep `inject(message: UserMessage)`）声明了四个投递方法：

| 方法 | 进哪个队列 | 是否唤醒 | 语义 |
|---|---|---|---|
| `agent.inject(msg)` | `next-step` | **否** | 下一个 pre-step 认领；driver 空闲时一直挂着，直到有别的输入唤醒 |
| `agent.steer(msg)` | `next-step` | 是 | 最近的一步边界；空闲时直接开新一轮 |
| `agent.followup(msg)` | `next-turn` | 是 | 本轮结束之后单独开一轮 |
| `agent.send(msg, target, wakeup)` | 指定 | 可选 | 上面三个的底层 |

`tools/post-execute` 还有一条**官方同类插件在用**的通道：决策里带 `additionalContexts: UserMessage[]`，由工具注册表合入结果、由循环在 step 边界送进下一次请求（`@deepseek-ai/dsh-repeat-tool-reminder` 的 `src/index.ts` grep `additionalContexts`；本仓库 `dsh-subagent-wait-reminder` 用它做线上验证并通过）。

**一条实测级的坑**：`agent.inject()` 内部走 `inbox.splice` → `session.append`，而 `session/event` 观察者是在 `entry.appending = true` 期间同步派发的。因此在 `session/event` 监听器里**同步**调 `inject/steer/followup` 会抛 `session append cannot reenter while another append is being published`（`@deepseek-ai/dsh-session` 的 `src/index.ts` grep 这句话；`dsh-auto-continue/README.md` 记了同一条坑的实测现象）。

> 本设计因此把「记账」与「投递」分开：监听器里只读不写，投递发生在异步任务 / 微任务之后。

### 2.3 审查模型：插件里怎么发一次独立模型调用

`ctx.llm.stream(options)` 是官方唯一受支持的调用方式，`options` 至少含 `provider` / `model` / `messages` / `optional system` / `signal`：

- 官方现成范例：`@deepseek-ai/dsh-experimental-auto-review` 的 `src/index.ts` —— 从 `session.requestHeader()?.config` 取当前 provider/model，`ctx.llm.stream(...)` 拉流，只从 `finish` 之前的最后一个 `text` 块解析严格 JSON（grep `readDecision` 与 `ctx.llm.stream`）。
- 另一条路是完全自建 HTTP（本仓库 `dsh-read-img` 的做法，OpenAI 兼容 `/chat/completions` + 自己的 `baseURL/apiKey/model`）。好处是审查模型可以完全独立于宿主已注册的 provider；代价是插件自己维护请求序列化与配置项。

成本量级（估算，非实测）：仅送"窗口摘要"而非全文，单次约 0.8–1.5k token 输入。若每 10–20 步触发一次，一个 200 步的会话约 15 次、总计 ≪ 会话本身的量级。

### 2.4 "目标"从哪来

| 来源 | 可用性 | 查法 |
|---|---|---|
| 会话 Goal | 仅在用户建过 Goal 时存在 | `ctx.goals.get(agent)` 返回 `GoalView \| undefined`（含 `objective` / `phase` / `activation`），`cordis_inspect_query` 的 `Service` → `goals` |
| 最近用户消息 | 总是存在 | `session/event` 的 `user/message`，`source.kind === 'user'` 的才是真人输入 |
| 配置里的固定目标 | 由用户手填 | 插件 `Config` |

**没有 Goal 时不要假装有目标**：判定要降级为"工程推进量"口径（见 §4），提醒措辞也换成质问而非断言。

## 3. 推荐架构

```
                 ┌──────────────── session/event（只记账，不 append）────────────────┐
 每步事件 ───────▶│ 环形窗口：工具分类(doc/code/verify/other) + assistant 正文字数 + 用户输入 │
                 └───────────────────────────┬────────────────────────────────────┘
                                             │ 窗口满足可疑条件？
                                             ▼
                              微任务／异步任务（离开 append 边界）
                                             │
                              ┌──────────────▼──────────────┐
                              │ 第二层：审查模型（可选、可失败） │─▶ aligned  ⇒ 退避加倍，静默
                              └──────────────┬──────────────┘
                                             │ drifting
                                             ▼
                           agent.inject(带证据的提醒)  —— driver 运行中才投；空闲丢弃(默认)
```

三层职责：

1. **记账层（零 token、零延迟）**：把每个工具调用按 `doc-write` / `code-write` / `verify` / `inspect` / `other` 分类，维护长度 N 的窗口；记 assistant 正文长度、step 序号、真人用户消息。
2. **判定层**：先跑确定性规则（§4）。命中才进第二层。**没有第二层时它也产出提醒**（配置可关掉第二层，见 §8-Q1 选项 C）。
3. **干预层**：合成一条 `form: 'notice'` 的 user 消息注入；带预算与退避；可见于对话记录，用户能看见"它什么时候说过话"。

## 4. 第一层：确定性检测（可穷举测试的部分）

窗口（默认最近 12 个动作）里统计：

| 信号 | 默认阈值 | 为什么 |
|---|---|---|
| `doc-write` 次数 | ≥ 6 | 主信号：写的是文档类目标 |
| `code-write` 次数 | = 0 | 有代码推进就不该判"脱实向虚" |
| `verify` 次数（test/build/lint/typecheck/脚本跑测试） | = 0 | 无验证就无"工程推进"的客观证据 |
| 同一路径或同一目录的重复编辑 | ≥ 3 | 区分"新增文档"与"反复打磨同一段话" |
| 距窗口起点 step 数 | ≥ 2 | 单步内连续写多个文档不判 |

同时提供**永不触发**的白名单：`doc-write` 的目标落在会话配置的 `docRoots` 之外（如 `README.md`、`AGENTS.md` 由用户显式保护）时不计数。

这几个量都是纯函数输入输出，符合本仓库既有测试风格（`node:test` + 桩 context，零第三方依赖），可以逐条钉死。

## 5. 第二层：审查模型契约

- 输入：`system` = 固定判定准则；`messages` = 一条 user 消息，内含
  1. 目标（Goal objective，或最近 1–2 条真人用户消息原文，按字符上限截断）；
  2. 窗口摘要表（step / 类别 / 路径 / 字数，逐行）；
  3. 明确的问题："这是否仍在推进用户的目标？"
- 输出：严格 JSON `{"verdict":"aligned|drifting|unclear","reason":"≤200字","suggested_next":"≤200字"}`，只解析最后一个 `text` 块（同 auto-review 的 `readDecision` 做法）。
- 失败策略：**一律 fail-open**——超时（默认 20s）、provider 报错、JSON 不合法、`signal` 取消 → 不注入、只记日志。与 `dsh-warden` 的设计取向一致（"最坏的表现是什么都不做"）。
- 只有 `drifting` 才干预；`unclear` 视为 `aligned` 但退避加倍。

## 6. 干预层

提醒模板（草稿，中文；`<evidence>` 由窗口统计生成，不是模型编的）：

```
<system-reminder>
【推进检查】最近 <n> 步：<k> 次文档编辑（<paths>），0 次代码修改，0 次验证运行。
<goal-or-user-line>
审查结论：<reviewer.reason>
建议的下一步：<reviewer.suggested_next>
如果你认为当前文档工作确属本任务必需，用一句话说明理由后继续；否则立刻回到实现，并先跑一次验证。
</system-reminder>
```

预算与退避（都必须进 `Config`）：

| 项 | 建议默认 | 作用 |
|---|---|---|
| 最小间隔 | 8 步 | 两次干预之间至少隔 8 步 |
| 每轮上限 | 2 次 | 防同一轮刷屏 |
| 每会话上限 | 6 次 | 防长会话疲劳轰炸 |
| 被判定 aligned 后的退避 | ×2（上限 64 步） | 误报自动降频 |
| 真人用户消息 | 清零并复位 | 新指令 = 新目标，旧判定作废 |

## 7. 明确不做 / 已知风险

**不做（v1）**：UI 面板与统计页；审计 jsonl；把提醒升级成"阻塞工具调用"的硬闸门；对子 agent 单独判定；跨会话汇总。

**风险**：

1. **误报打断合法文档工作**（用户此刻的任务就是写文档）。缓解：审查层看到目标原文；提醒措辞是"若确属任务请说明"而不是"停止"；预算封顶。**无法根除**，这是判定语义本身的模糊性。
2. **提醒可能加剧本行为**：模型收到提醒后写一大段"我为什么在写文档"的解释，本质上还是文字。缓解：提醒里给"下一步做什么"，并限定回应用一句话。
3. **空闲即丢弃**：默认只在 driver 运行中注入，模型已经收尾的轮次不会被追着改。代价：用户发出一条指令后模型很快收尾的情况覆盖不到；要覆盖得开 `steer/followup`（见 §8-Q2）。
4. **重启后状态归零**：窗口是内存态，恢复的会话从零计数。这与 `dsh-repeat-tool-reminder` 的取舍一致（它是启发式提醒，不是不变量）。
5. **审查模型 ≠ 独立判断**：若用会话同一个模型/同一条路由，所谓"独立"只是"新上下文 + 固定准则"。真正的独立性要靠不同模型（§8-Q1 选项 B）。
6. **每步都送审的诱惑要顶住**：一旦为了"不漏判"提高送审频率，成本与延迟立刻变成这条路上最贵的一环。

## 8. 待决策（四个岔口，都不该由实现者替用户拍）——**已决，见 §9**

- **Q1 审查模型后端**：会话当前路由（零配置）／独立端点（仿 `dsh-read-img`）／先只做第一层。
- **Q2 干预强度**：只在运行中异步注入／加轮次收尾 `steer`（同轮续命）／加空闲 `followup`（自动开新轮）。
- **Q3 判定口径**：只抓"文档压过工程"／通用无进展 churn／两者都要。
- **Q4 落地与命名**：本仓库新建插件目录，名字候选见评审对话。

## 9. 决策结果（2026-12-05，研究之后）

用户已拍板，落地形态见 [dsh-plugins/dsh-drift-watch](../dsh-drift-watch/README.md)：

| 岔口 | 决定 | 与原提案的差异 |
|---|---|---|
| Q1 审查模型后端 | **独立端点**（baseURL/apiKey/model，自建 `fetch`） | 不走向会话路由的默认；端点无默认 `model`，缺了在激活时抛错 |
| Q2 干预强度 | **`agent.steer`，下一个 step 边界**（"像用户插话一样立刻插"） | 不等到轮次收尾；空闲时默认丢弃（`wakeWhenIdle: false`），不自动开新轮 |
| Q3 判定口径 | **只抓"文档压过工程"**，以"同一文件连续微改"为主信号 | 硬触发（连续微改）不问模型，软触发（文档体量）才送审 |
| 审查超时 | 默认 **8s**（早前草稿写过 20s） | 为"及时插话"收紧；超时按 fail-open 处理 |

## 10. 验证计划（装了之后怎么证明它有用）

分三段，后一段没完成就不能说"这个插件解决了问题"：

1. **离线**：分类与规则的纯函数用例；桩 context 驱动 `apply()` 钉住"命中才送审""fail-open""预算耗尽不注入""reentrant 不抛"四条。
2. **宿主装载**：装进 web profile，开一个新会话，确认插件 fiber 激活（`cordis_inspect_query` 的 `Config.listConfigs` 按包名查条目；不要只看 `list_plugins`）。
3. **真实会话**：故意让模型进入"反复改一个 md、不跑测试"的状态，观察（a）窗口是否命中；（b）提醒是否在下一步真的出现且带正确计数；（c）模型之后是否回到代码/验证。第 (c) 条才是需求是否被满足的判据——**未验证前不许声称有效**。

## 11. 未验证清单（如实列出）

- `agent.steer()` 在真实宿主里被 driver 取用、并出现在下一次请求里（源码语义清楚，未跑过；实现选的是 `steer`，不是 `inject`）。
- `ctx.llm.stream` 走非会话路由是否可用（最终实现没走这条路：审查端点是自建 `fetch`，因此不受宿主 adapter/凭据约束，但也没有得到验证）。
- `session/event` 观察者里"微任务延后投递"在**真实**宿主上的表现：离线用例已证明"同步不插话、微任务后才插"，真实 append 边界上的行为仍未观察。
- 提醒文案对真实模型行为的影响（可能被忽略，也可能引发解释性长文）。
