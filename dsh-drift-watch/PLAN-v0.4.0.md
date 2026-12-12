# PLAN — dsh-drift-watch v0.4.0（从文件监控改为过程纠偏检查）

> 需求由用户重述，原方向被否决。本文记录为什么要推翻、新方案是什么、闸门怎么定。
>
> **2026-12-05 定位更正**：产品目标是**纠偏**——发现"在同一个问题上来回打转、重复同类动作而无实质推进"并把会话拉回目标；审查历史只是检测手段。下文的"复盘"是当时的用语，问题定义不是"打磨文档"（正当打磨可以是推进），而是打转。

## 1. 被否决的方向

v0.1–0.3 做的是"文件级微改 + 窗口统计"：同一文件连续小改、0 代码改动、0 验证 → 提醒或送审。

否决理由（用户原话要点）：

- "我要的不是盯他反复改一个文件。这个判断不是通过监控文件来判断的。"
- "模型在一整个轮次当中，它可能改的不是一个文件，它可能反复改好几个文件，但是它这个事宏观上是不对的，是跑偏的。"
- 正确做法："把若干轮的模型输出的情况……把这个会话扔给那个判别模型，让判别模型直接审查这个过程。"
- "其实就是一个回顾和复盘……按间隔做一个回顾和复盘，看看过去 N 轮做的有没有问题。"

所以：**判定对象是会话语义过程，不是文件行为**。文件行为只是过程的一个投影，投影会丢掉"为什么要改、改完有没有推进"这些决定性信息。

## 2. 新方案

- **记账**：订阅 `session/event`，按 turn 归集用户指令、助手正文、工具调用（参数去噪）。环形缓冲只留最近 `reviewTurns + intervalTurns + 2` 轮。
- **纠偏检查时机**：`agent/turn-stopping`（turn 边界）检查 `turn - lastReviewedTurn >= intervalTurns` 且 **缓冲轮数 ≥ reviewTurns**（用缓冲而不是 turn 号：中途装载的会话 turn 号很大但历史为空）。
- **不阻塞边界**：请求 fire-and-forget；结论到了再 `steer`。若会话已空闲，`steer` 开新一轮，把纠偏提醒送到模型的下一个 step。
- **输出**：沿用严格 JSON `{verdict, reason, suggested_next}`；只有 `drifting` 开口。
- **配置**：`reviewTurns`（N）、`intervalTurns`、`reviewReminder`、`reviewPrompt`，以及剔除规则；`followSessionModel` 让判别模型跟随会话模型。

## 3. 剔除研究（用户点名要研究的部分）

| 内容 | 默认 | 判断 |
| --- | --- | --- |
| 用户指令 | 保留，`userChars` 上限 | 目标定义，必须给 |
| 助手正文 | 保留，`assistantChars` 上限 | "原地打转/重复同类动作"的主证据 |
| 工具调用 | 名字 + 去噪参数 | `write`/`edit` 的正文/新旧串只记长度；路径、命令保留 |
| 工具结果 | **剔除**，可选 `toolResultChars` | 体量最大；且大多是模型刚下发的命令的回显，对"是否跑偏"判断贡献最低 |
| 推理块 | **剔除**，可选 | 草稿；带进来会让判别模型讨论模型的内心而不是行为 |
| 系统/开发者消息、插件提醒、图片附件 | 剔除 | 不是模型的工作产物，且会带偏判别方向 |
| 总预算 | `maxDigestChars`，超预算先丢最旧轮次 | 问的是"最近在干什么" |

## 4. 闸门

- 离线：`npm run check`（静态检查 + 行为测试；用例数不在本文写死，以命令输出为准）。覆盖记账/剔除/窗口/节奏/预算/配置默认值与 schema 一致/非法关系与占位符/跟随模型/失败静默/开口上限/非法配置暂停但仍记账。
- 代码审查：改动先自审，再交独立审查；不通过不做实机。
- 实机：0.4.0 装入后按 U1–U3 验收（见 HANDOFF）。

## 5. 教训（延续 v0.3.0 的）

- 需求理解错时，"实现质量高"没有意义。先用自己的话复述需求，再动手。
- 判定面要贴着用户能观察的语义（过程/推进），不要贴着实现者好抓的信号（文件/次数）。

## 6. 追加要求（2026-12-05，用户提出；已实现）

**审查模型也必须能读到 AGENTS.md 与各种技能**——否则它不知道这个会话受什么规则约束，"有没有跑偏"就不可靠。

已核对的契约（cordis_inspect_query → Service systemPrompt）：

- ctx.systemPrompt.assemble(context?: AssembleContext): Promise<PromptAssembly>；
- PromptAssembly = { sections: {name, text}[], contexts: {name, text}[], tools }；
- AssembleContext.scope?: ScopeKey 用于按会话作用域装配——按 cwd/per-agent 注册的 section/context 只在会话作用域里出现，所以 fallback 必须用 `assembleContextFor(agent, signal)` 绑定作用域。

**旧假设（已被源码推翻）**：

> ~~指令与技能目录由各自的插件以 prompt section 的形式注册（dsh-agent-instructions、dsh-skill 一类）。~~

真实形态（dsh 0.2.2-rc.5 源码取证，2026-12-05）：

- AGENTS.md 由 `dsh-agent-instructions` 发布为 durable `user/message`：`source.kind === 'agent-instructions'`；baseline 是 `source.baseline === true`，后续变化是增量（`Updated instructions from: <path>` / `Instructions removed: …`）。出处：该包 README 的 "durable conversation content" 一节与 `src/index.ts` 的 `createUserMessage`。
- 技能目录由 `dsh-tool-skill` 发布为 durable `user/message`：`source.kind === 'skill-catalog'`，每条是完整目录，空目录退役旧名称。出处：其 README 的 "durable user-role message" 与 `src/index.ts` 的 catalog 发布。
- 宿主自带的 `dsh-experimental-auto-review` 也是从 `session.surface.nodes` 的 `user/message` 里按 `source.kind === 'agent-instructions'` 取项目指令，而不是从 system prompt 取。

实现要点（已落地）：

1. `session/event` 观察器记录 durable 消息：baseline 覆盖、增量追加（最近若干条、按 `instructionsChars` 约束）、`skill-catalog` 最新完整替换；
2. 首次 review 从 `agent.session.surface.nodes` 逆序 seed（`session.eventAt(seq)`），**只补完全缺失的类别**（指令：无 baseline 且无增量；技能：从未见过 catalog，空目录也算见过）；不覆盖已有 live 状态，两类都不缺时不读 surface——surface 是会话日志投影，compaction 后可能比内存旧；
3. system prompt 装配只作补缺：缺类时 `ctx.systemPrompt.assemble(assembleContextFor(agent, signal))`，扫 `sections` 与 `contexts`，按名字匹配；装配上限 `min(timeoutMs, 3000)`；
4. 两份内容作为 digest 之前的独立 user 消息，标签 `【本会话指令（AGENTS.md 等，节选）】` / `【技能目录（节选）】`；配置 includeInstructions / includeSkills / instructionsChars / skillsChars；
5. 判别提示词末尾："若给出了指令与技能目录，以它为准绳。"；
6. 测试以 `npm run check` 输出为准（不在本文件写死用例数）。

未决项已关闭：ScopeKey 由 `assembleContextFor(agent, signal)` 解决；技能目录已确定为 durable `skill-catalog` 消息（名称 + 描述），不是技能正文。
