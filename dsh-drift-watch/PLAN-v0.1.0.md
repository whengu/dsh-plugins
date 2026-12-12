# dsh-drift-watch v0.1.0 — 实施规划

> 依据：[research/goal-drift-watcher-feasibility.md](../research/goal-drift-watcher-feasibility.md)。
> 用户已拍板的三件事：① 审查模型走**独立端点**（baseURL/apiKey/model，仿 `dsh-read-img`）；② 干预要**像用户插话一样立刻插**，不等轮次收尾；③ 要抓的行为是 dev-pipeline 式**在文档上反复打转**（写→审→改→复审，磨格式/标点/措辞），工程零推进。

## 1. 目标与非目标

**目标**：长会话里，主力模型连续在文档上做微改、且窗口内没有任何代码改动与验证运行时，在**下一步就**被插一句带证据的提醒，把它推回实现。

**非目标（v1 不做）**：UI 面板、审计落盘、阻塞工具调用、跨会话汇总、对子 agent 单独判定、自动开新轮（`followup`）、把提醒当硬闸门。

## 2. 机制（出处写查法，不写行号）

| 环节 | 用什么 | 查法 |
|---|---|---|
| 观测 | `ctx.on('session/event')`，读 `tool/call`（`name` + `arguments` 字符串 + `turn`/`step`）、`tool/result`（`error`）、`assistant/message`（正文块）、`user/message`（`source.kind === 'user'`）、`turn/start` | `@deepseek-ai/dsh-session` 的 `src/index.ts` grep `'session/event'`；事件载荷 grep `SessionEventMap` |
| 会话→Agent | `ctx.agents.get(session.id)` | `@deepseek-ai/dsh-agent` 服务目录（`cordis_inspect_query` Service → `agents`） |
| 目标文本 | `ctx.get('goals')?.get(agent)?.objective`（可选服务） | Service → `goals`；`@deepseek-ai/dsh-goal` 的 `src/index.ts` |
| 插话 | `agent.steer(msg)`（用户插话语义）／配置可改 `agent.inject(msg)` | `@deepseek-ai/dsh-agent` 的 `lib/types/runtime-types.d.ts` grep `steer(message: UserMessage)` |
| 审查模型 | 自建 HTTP `POST {baseURL}/chat/completions`（零依赖，`fetch`） | 与 `dsh-read-img/lib/vision.js` 同一形态 |
| 提醒消息形状 | `{role:'user', content:[{type:'text'}], source:{kind:'drift-watch', form:'notice', summary}}` | `@deepseek-ai/dsh-llm` 的 `lib/types/message.d.ts` grep `ContextFormed` |

**两条硬约束**

1. `session/event` 观察者在 `entry.appending = true` 期间**同步**派发，监听器里同步 `append` 会抛 `session append cannot reenter while another append is being published`（`@deepseek-ai/dsh-session` 的 `src/index.ts` grep 这句话）。因此监听器**只读记账**，插话一律延到 `queueMicrotask` 之后（那时 append 边界已出），并额外 try/catch 兜底。
2. 审查层 **fail-open**：超时/非 2xx/JSON 不合法/取消 → 不插话、只记日志。最坏表现是"什么都不做"。

## 3. 判定规则（全部纯函数，可穷举测试）

**分类**（`lib/classify.js`）：按工具名 + 参数把一次调用归为
`doc-write`（`write`/`edit` 且路径是 `.md/.mdx/.rst/.txt/...`）、`code-write`（同两个工具但非文档）、`verify`（`bash`/`pwsh` 且命令命中测试/构建/lint 模式）、`delegate`（`subagent`/`subagent_fork`/`send_message`/`wait_agent`）、`inspect`（`read`/`grep`/`glob`）、`other`。

**微改**：`edit` 取 `|old_string| + |new_string|` ≤ `tinyEditChars`（默认 60）；`write` 取与同一路径上一次写入的 `|Δcontent|` ≤ 阈值。

**窗口**（最近 `windowActions`=14 个动作）统计：文档编辑数、同一路径最大重复数、尾部连续微改链（`inspect`/`other`/`delegate` 对链透明）、代码改动数、验证数。

- **T1 硬触发（不等审查模型，立即插）**：微改链 ≥ 3 且同一文件，且窗口内代码改动 = 0、验证 = 0。
- **T2 软触发（问审查模型）**：文档编辑 ≥ 6、同一路径重复 ≥ 3、代码改动 = 0、验证 = 0，且**存在目标文本**（Goal 或最近一条真人用户消息）；只有 `verdict === 'drifting'` 才插。

**预算**：两次插话间隔 ≥ `minIntervalActions`（6）个动作；每轮 ≤ 3；每会话 ≤ 8；审查判 `aligned`/`unclear` 时退避 ×2（上限 ×8）。真人用户消息到达 → 清窗口、退避归 1（会话总数不清）。

## 4. 交付物

```
dsh-drift-watch/
├── package.json  cordis.patch.yml  README.md  HANDOFF.md  PLAN-v0.1.0.md
├── lib/{index,classify,window,digest,review}.js
├── scripts/check.mjs          ← 语法 + 包契约 + patch 契约 + 零依赖
└── test/{classify,window,digest,review,host}.test.mjs
```

## 5. 测试清单（离线全绿才算完成）

1. `classify`：六类归类、`edit` 微改尺寸、`write` 与上次同路径内容差、坏 JSON 参数不抛。
2. `window`：尾部微改链跳过 inspect/delegate、换文件即断链、统计数与硬/软触发阈值边界。
3. `digest`：目标截断、窗口表格行数上限、总字符上限、提醒文案含计数与下一步。
4. `review`：请求体形状（model/system/user/temperature/max_tokens）、鉴权头、非 2xx、坏 JSON、`verdict` 枚举校验、超时/取消。
5. `host`：桩 ctx 驱动 `apply()` — ① 事件里**同步**不插话、微任务后才插；② 硬触发立刻插且文案含证据；③ 软触发在 `drifting` 才插、`aligned` 不插且退避；④ 预算耗尽不插；⑤ 无目标文本不调审查模型；⑥ 审查模型报错不外泄、不插话；⑦ 用户消息清窗口；⑧ 子会话默认不盯。

## 6. 验收判据

- `pnpm check` 全绿（语法 + 包契约 + 上表全部用例）。
- `npm pack --dry-run` 的白名单只含运行期必需文件。
- **真实会话效果未验证**：本任务明确不安装（用户要求），"提醒是否真能把模型推回实现"必须装进 profile 后另开一轮验证，不得在文档里声称已验证。

## 7. 风险

误报打断合法文档工作（配置阈值 + 审查层看目标原文 + 提醒措辞是"若确属任务请说明"）；审查模型同源时"独立性"只是新上下文；重启后窗口归零。
