# dsh-auto-continue

轮次被 `max-tokens` 截断时自动续写，不再等人工发送「继续」：主会话**在同一轮内**补全内容（若续写后模型只是调工具，会再开一轮让工具结果被读到），子会话用一个干净的新轮收尾——这样父会话不会收到「没做完」，也就不会把活抢回去。

纯 Host 侧插件，零运行时依赖（只用 `node:crypto`），不注册工具、不写配置、不伪造 assistant/turn 事件。

## 解决什么问题

提供方返回 `finish.kind === 'max-tokens'` 时，核心循环在该步直接返回，并丢弃该步全部工具调用：

```js
// dsh-agent-loop/src/agent.ts
if (finish.kind === 'max-tokens') return { kind: 'max-tokens' }
```

于是轮次以 `max-tokens` 收尾，Web UI 渲染一条「已达到输出 token 上限」提示，等人工发「继续」。

子会话更糟：`dsh-subagent` 把 `max-tokens` 当成「没做完」上报父会话——

```js
// dsh-subagent/src/continuation-messages.ts
case 'max-tokens':
  return `${subject} ran out of room before it finished.`
```

子会话没有人会替它发「继续」，父会话拿到的就是一份未完成的交付。本插件要修的正是这一类：**主会话和子会话都被截断过，子会话那次更具破坏性。**

DSH 自带的可继续通道（`source.kind === 'retry'`）不覆盖 `max-tokens`：

```js
// dsh-api-session-controller/src/continuation.ts
const CONTINUABLE_FAILURES = new Set([
  'RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT', 'EMPTY_RESPONSE', 'STREAM_CLOSED',
])
```

所以这不是「配置没开」，而是原生没有自动续写。

## 机制

全部核对自本机安装的 **dsh 0.2.2-rc.5** 源码。

1. **判定截断**：`agent/assistant-stream` 逐 chunk 转发模型输出，`finish` chunk 携带 `reason.kind`
   （`dsh-agent-loop/src/assistant-stream.ts` 的 `push()`；字面量见 `dsh-llm/src/types.ts` 的 `FinishReasonMap`，其中 `{ kind: 'max-tokens' }`）。
   `chunk` 帧本身不带 turn/step，插件按 `attemptId` 从 `start` 帧继承。

2. **抓住最后机会**：轮次关闭前派发 `agent/turn-stopping`，且派发在「是否 break」之前：

   ```js
   // dsh-agent-loop/src/agent.ts
   if (turnEnds && this.inbox.nextStep.length === 0) {
     await this.dispatch.serial('agent/turn-stopping', { turn, signal })
   }
   if (turnEnds && this.inbox.nextStep.length === 0) break
   ```

3. **不关轮**：在该钩子里 `agent.steer()` 投递一条续写消息，`inbox.nextStep` 非空，循环再走一步。
   官方口径原文（`dsh-agent/src/runtime-types.ts`）：

   > The turn is about to close … Awaited before the boundary commits — a listener that
   > objects steers (`agent.steer(...)`) and the machine re-reads its inbox:
   > **fresh steering runs another step, none closes the turn.**

因此主会话的续写发生在**原轮次内**，不是发一条新用户消息。

## 第二条路径：子会话必须开新轮

`turnEnds` 对 `max-tokens` 是**粘性**的：

```js
// dsh-agent-loop/src/agent.ts
if (turnEnds === null || turnEnds.kind !== 'max-tokens') turnEnds = stepEnd
```

本轮只要截断过，之后即使续写正常完成，`turn/end` 的 reason 仍然是 `max-tokens`。
而子会话的结算原因恰恰取自它**最后一个消费了工作的 `turn/end`**：

```js
// dsh-subagent/src/lifecycle.ts — epochStopReason
switch (end?.data.reason.kind) {
  case 'max-tokens':
    return 'max-tokens'
```

**这意味着：同轮续写再完整，子会话的 `stopReason` 仍是 `max-tokens`，父会话照样会收到
「ran out of room before it finished」并接手。**

唯一能改的是「之后还跑不跑一个干净的轮次」。所以子会话走另一条路径：
在停轮钩子里 `followup` 一条消息，它进入 `next-turn`，本轮关闭后**立刻开新轮**，
新轮以 `completed` 收尾，父会话据此收到正常完成。

`followup` 必须放在 `agent/turn-stopping`：`turn/end` 在 append 发布边界内派发，
从它的监听器里投递会因 `session append cannot reenter while another append is being
published` 被丢弃（只剩一条 warning，消息根本不会进 inbox）。

两条路径的分工：

| 会话类型 | 做法 | 结果 |
| --- | --- | --- |
| 主会话 | `steer`，同轮续写 | 内容同轮补全；`turn/end` 仍标 `max-tokens`（不影响父会话结算，但没有父会话） |
| 子会话 | `followup`，开新轮 | 新轮若正常完成则以 `completed` 收尾 → 父会话收到正常完成，**不接手**；若续轮再次截断且 `maxRounds` 用尽，父会话才会接手 |
| 任一会话：本轮截断过、随后一步只是调工具 | `followup` 开新轮 | 粘性收尾会让轮次在**工具结果还没被模型读到**时关闭；新轮从干净的 `turnEnds` 开始，读得到结果。子会话在截断当轮已走新轮路径，此分支实际主要作用于主会话 |

## 谁优先：人类输入优先于自动续写

续写前插件会读 `agent.inbox`：只要已经排着 `kind: 'user'` 或 `kind: 'retry'` 的消息，
就不续写、也不续轮，直接交还人工。

这堵住一个真实的抢跑：`turn-stopping` 只在 `nextStep` 为空时派发，所以用户直接
steer 的消息天然挡住续写；但**排队在 `nextTurn` 的消息不挡**——没有这道检查，
用户说「停」、插件说「继续」，模型会先执行「继续」。

插件自己注入的消息 `kind` 是 `auto-continue`，不会被误判成人类输入。

## 作用域：主会话与子会话都生效

监听器绑定在根 context，**不按 `session.header.origin` 过滤子会话**。这是刻意的：

- 子会话被截断时没人能替它发「继续」，父会话只会收到 `ran out of room before it finished`；
- 子会话往往跑着长任务（大批量采集、逐文件改写），正是最容易撞输出上限的场景。

## 配置

在 profile 的 `cordis.patch.yml` 里覆盖该插件的 `config`（`config` 是整体替换，未写的键取默认值）：

```yaml
- id: auto-continue
  name: 'dsh-auto-continue'
  config:
    maxInTurn: 2
```

| 键 | 默认 | 含义 |
| --- | --- | --- |
| `enabled` | `true` | 关掉监听器注册 |
| `maxInTurn` | `2` | **每轮最多自动续写几次**（同轮路径）；用完即交还人工。`0` 等于只注册不续写 |
| `emptyGiveUp` | `2` | 连续几次「截断且没有任何输出」就放弃；`0` 关闭此防护 |
| `maxRounds` | `2` | **自动开新轮的次数**（子会话续轮与任意会话的工具结果救援共用此预算）；用完即交还人工，`0` 全部关闭 |
| `text` | `继续` | 注入给模型的续写指令，默认就是裸的「继续」 |
| `summary` | `自动续写` | 折叠行显示的一行说明（实际写入会追加「（第 N 次）」并按运行时上限截断到 120 字符） |

**默认就是裸的「继续」**，不带任何解释。实测（`2b28ec01`）：模型抽风空转被截断时，模型看到一句「继续」即可恢复；任何额外的续写指令只是噪音，反而可能让模型继续跑偏。

**为什么默认只续 2 次**：每次续写都是一次**全量上下文重发**。实测的一次父子会话截断里 `inputTokens` 已达 191 824，续写 2 次就是把这份输入再计两遍。次数给用户，默认取保守值。

非法的配置值会**在激活时抛错**（`resolveConfig`），不会静默退回默认值——写错 `maxInTurn: 0` 和写错 `maxInTurn: "2"` 必须能被看见。

## 已知限制

1. **主会话轮次结束原因仍是 `max-tokens`。** 核心循环里该判定是粘性的，续写后的那一步即使正常完成，`turn/end` 的 reason 也不会被降级。**内容已经续全**，但 Web UI 仍可能显示「已达到输出 token 上限」提示条——它反映的是「本轮曾发生截断」这一事实。子会话不受此影响：它走新轮，收尾是 `completed`。
2. **被截断的工具调用无法复原。** 核心循环已经丢弃该步全部工具调用，插件只能提示模型重新完整发起；参数已丢，重新生成的不保证与原意逐字一致。
3. **子会话、以及主会话的工具结果救援，会多一次轮次边界。** 这是让父会话不接手、以及让模型读到工具结果的代价——粘性收尾决定了无法在同一个 turn 里改掉 `stopReason`。
4. **只处理 `max-tokens`。** `error` / `aborted` / `refusal` 结束不续写（那是另一种故障，续写会把问题藏起来）。
5. **空转防护只看「有没有输出」。** `text-delta`、`reasoning-delta`、`tool-call-delta` 都算输出；只有三样都为空的白卷截断才计入 `emptyStreak`。该计数按 Agent 保存、**在 `max-tokens` 轮次之间累计**；任何一个正常完成且有输出的轮次（或续写步骤）都会把它清零。
6. **续写会增加费用与延迟**，熔断只有「每轮次数」「连续轮次」「空转次数」三项，没有跨会话的全局预算。

## 安装

安装规约与发版流程见仓库根 [`INSTALL.md`](../INSTALL.md)，本插件命令如下（站在本目录内执行）：

```powershell
pnpm check
pnpm pack --pack-destination dist
# plugin_manager: action=install_bundle, target=<本机绝对路径>/dist/dsh-auto-continue-0.1.0.tgz
```

本插件是**纯 Host 侧**：装完重启 Host 进程；若未生效，按 [`INSTALL.md` §15.1](../INSTALL.md) 的判别法探测「只有新代码才有的行为」，不要只凭重启与否推断。无浏览器半边，不需要硬刷新。

回滚：

```powershell
# plugin_manager: action=remove_bundle, target=dsh-auto-continue
```

## 验证状态

| 项 | 状态 |
| --- | --- |
| 决策逻辑自测（37 条：主会话同轮续写、子会话开新轮、工具结果救援、人类输入优先、跨轮空转、熔断、隔离、冻结、抛错不外泄） | ✅ `node test/self-test.mjs` |
| 静态检查（manifest / patch / 零依赖 / 导出 / 配置校验） | ✅ `node scripts/check.mjs` |
| 机制出处逐条核对源码（0.2.2-rc.5） | ✅ 见「机制」「第二条路径」两节 |
| **在真实 Host 中跑通一次截断 → 自动续写** | ❌ **未验证**：需要装进 profile 并遇到一次真实 `max-tokens`。安装与验证由用户执行 |

未验证项不能当作已验证：本插件对 `agent/turn-stopping` 的用法有官方文档与当前源码双重依据，但端到端效果必须装进真实 profile 才能确认。
