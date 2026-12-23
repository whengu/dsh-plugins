# HANDOFF — dsh-auto-continue

## 1. 状态快照

| 项 | 值 |
| --- | --- |
| 插件形态 | 纯 Host 侧（无 `dsh.client`、无浏览器半边） |
| 源码版本 | 以 `package.json` 为准 |
| 安装状态 | 不写进文档；装没装现查 `dsh plugin --profile web why dsh-auto-continue`。2026-12-12 用户裁定：先不装 |
| 目标运行时 | 以 `package.json` 的 `engines.dsh` 为准 |
| 运行时依赖 | 零（只用 `node:crypto`） |
| 本地验证 | `node test/self-test.mjs`、`node scripts/check.mjs`（以退出码为准） |
| 端到端验证 | 需要在真实 profile 中遇到一次 `max-tokens` |

## 2. 资产哈希（0.1.0）

| 文件 | SHA256 前 16 位 | 字节 |
| --- | --- | --- |
| `lib/index.js` | `F975B60A0FF7B669` | 17555 |
| `test/self-test.mjs` | `98E5C46E3841BE06` | 24693 |
| `README.md` | `A5BE88E78FECB681` | 10485 |
| `scripts/check.mjs` | `5235B184C5DFA3C6` | 4530 |
| `cordis.patch.yml` | `B29273A3A997DB5D` | 66 |
| `package.json` | `E2D476586AEC7AA1` | 801 |

`dist/dsh-auto-continue-0.1.0.tgz` 已按上表重新打包并逐文件核对：包内 `lib/index.js`（`F975B60A0FF7B669`）、`README.md`（`A5BE88E78FECB681`）、`cordis.patch.yml`（`B29273A3A997DB5D`）与源文件哈希一致；`package/package.json` 比源文件少 1 字节末尾换行，JSON 深度相等（pnpm 规范化所致）。

哈希对应评审冻结版本；任何改代码都必须递增版本号并重新记录，不要原地覆盖。

## 3. 为什么做这个插件

用户在 Web 会话里反复遇到：

> 已达到输出 token 上限
> 回答被截断，已有输出保留在对话中。发送「继续」可让模型接着输出。

诉求：**不要停下来等人工**。并且明确指出——**实际那次截断发生在 subagent 会话上**，所以不许排除子会话。

核查结论（DSH 0.2.2-rc.5）：

- 原生没有自动续写。`finish.kind === 'max-tokens'` 时核心循环在该步直接返回并丢弃该步工具调用（`dsh-agent-loop/src/agent.ts`），轮次以 `max-tokens` 收尾。
- 内置可继续通道（`source.kind === 'retry'`）的 `CONTINUABLE_FAILURES` 白名单**不含** max-tokens（`dsh-api-session-controller/src/continuation.ts`）。
- `dsh-subagent` 把 `max-tokens` 当「没做完」上报父会话（`continuation.ts` 的 `ran out of room before it finished`）。
- 唯一可用的官方口子是 `agent/turn-stopping`：文档明说「a listener that objects steers and the machine re-reads its inbox: fresh steering runs another step, none closes the turn」。

## 4. 决策记录

| # | 决策 | 理由 | 推翻条件 |
| --- | --- | --- | --- |
| D1 | 不改模型 `maxTokens` 配置 | 用户判定「不是上限问题」；实测 glm5.3 配置 168000 却只输出 7814 token 就被判 max-tokens，截断发生在提供方侧，本地配置无权 | —— |
| D2 | 不排除 subagent | 用户明确要求；子会话截断时无人能替它发「继续」 | 若子会话续写导致成本失控 |
| D3 | 自研而非装第三方 `dsh-auto-continue-inturn` | 第三方包把 `agent.steer` 的返回值当 `false` 判断，但本版本 `steer()` 返回 `void`，那条防护是死代码；且默认续 5 次过激进 | —— |
| D4 | 子会话在 `turn-stopping` 里 `followup` 开新轮，不走 `steer` | 子会话的 `stopReason` 取自最后一个消费工作的 `turn/end`（`epochStopReason`），粘性固定为 `max-tokens`；同轮续写改不了它，父会话仍会接手。`followup` 必须放在 `turn-stopping`：`turn/end` 在 append 发布边界内，从它的监听器投递会因 `session append cannot reenter` 被丢弃 | 上游提供「同轮降级收尾原因」的 seam |
| D5 | 默认 `maxInTurn: 2`、`maxRounds: 2` | 每次续写都是全量上下文重发；实测一次截断的 `inputTokens` 已达 191824 | 用户按自己成本偏好调 |
| D6 | 零依赖、自建冻结消息 | profile 的 node_modules 解析不到 `@deepseek-ai/dsh-llm`，依赖它会让安装后加载失败 | —— |
| D7 | 接受会话级侵入，宿主级保持零侵入 | 自动续写的本质就是「让模型知道要接着写」，必须往模型输入里加东西。`agent.steer()`/`followup()` 只接受 `UserMessage`，所以注入的消息模型侧看到的是 `role: 'user'`；`source.kind: 'auto-continue'` 只是 UI/审计元数据。无法用 system/developer 角色绕开 | 上游若提供非 user 角色的续写通道 |
| D8 | 人类输入优先于自动续写 | `turn-stopping` 只在 `nextStep` 为空时派发，用户直接 steer 天然挡住；但排在 `nextTurn` 的消息不挡。没有这道检查会出现「用户说停、插件说继续，模型先执行继续」 | —— |

## 4.1 侵入面清单（回答「是否侵入式」）

**不侵入宿主**：不修改 DSH 源码、不 patch、零运行时依赖、不伪造会话事件（不 append 自定义事件类型，不改写 `turn/end` 的 reason）。

**侵入会话**：

| 侵入点 | 具体表现 | 能否避免 |
| --- | --- | --- |
| 写入历史消息 | 每次续写在会话里多一条 `role: 'user'` 消息 | 不能：`steer`/`followup` 只收 UserMessage |
| 模型可见输入被改变 | 模型看到的是一句「继续」 | 不能；按用户要求只发裸的「继续」，不带任何解释 |
| 轮次控制流被改变 | `steer` 阻止本轮关闭、`followup` 开新轮 | 不能，这就是功能本身 |
| 可能与人类抢跑 | 已在 D8 修掉 | 已解决 |
| 历史不可撤销 | 插件停用后，已写入的消息仍留在会话里 | 只能删会话 |

**可逆性**：`enabled: false` 或 `dsh plugin remove` 即停止触发；已产生的历史不回收。

## 5. 维护手册

### 改代码后

```powershell
cd dsh-plugins\dsh-auto-continue
node --check lib\index.js
node test/self-test.mjs
node scripts/check.mjs
```

注意：`node --test` 在受限沙箱里会 `spawn EPERM`，用 `node test/self-test.mjs` 单进程跑。

### 发版

递增 `package.json` 的 `version` → 重跑上面三条 → `pnpm pack --pack-destination dist` → `dsh plugin --profile web add ./dist/dsh-auto-continue-<版本>.tgz`。安装由用户执行，见仓库根 `INSTALL.md`。

### 怎么确认它在工作

1. 看 Host 日志里有没有 `dsh-auto-continue:` 开头的行（触发时才写，不会刷屏）。
2. 造一次真实截断：把某个路由的 `maxTokens` 临时设为很小的值（例如 64），发一条会长输出的请求，观察轮次是否在提示条之后继续产出。
3. 子会话场景：派一个 subagent 做长输出任务，观察父会话是否还收到 `ran out of room before it finished`。

### 排错

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| 日志里完全没有 `dsh-auto-continue:` | 插件没激活 / `enabled: false` | `dsh --profile web --dump-config` 看 entry；检查 profile patch 是否覆盖成 false |
| 截断后不续写 | `maxInTurn: 0`，或空转防护触发 | 看日志里「已达到续写上限」「停止续写」 |
| 续写后多出一条轮次 | 子会话开新轮，或本轮截断后调工具触发的工具结果救援 | 属预期，见 README「第二条路径」 |
| 界面仍显示截断提示条、但内容完整 | `turn/end` reason 粘性 | 已知限制，非缺陷 |

## 6. 教训

- **先看会话日志再下结论。** 最初以为是「配置上限太小」，但解压会话日志后发现另一次截断发生在配置 168000 的模型上、只输出 7814 token——说明提供方会自行截断，本地调配置治不了。
- **「模型抽风」是主要成因，不是长任务。** 实测 `2b28ec01`（turn 1, max-tokens）：`inputTokens 191824`、`outputTokens 20000`（正好撞 profile 的 `maxTokens`）、**reasoning 64500 字符、正文仅 210 字符且首尾完全重复**、toolCalls 0。输出预算几乎全被思考链吃掉。**用户实测结论：这种状态下发一个「继续」即可恢复。** 因此本插件不需要检测「思考占比」或加特殊的思考预算指令——盲目检测反而会误伤正常的长思考任务（DeepSeek 复杂任务的 reasoning 上万字符是常态）。
- **粘性收尾是隐形陷阱。** 只看 `turn-stopping` 钩子会漏掉「续写后调工具」这条路径；必须把 `turn/end` 的粘性一起读。这类问题静态读单文件发现不了，要把 `turn()` 的 break 条件连起来读。
- **`session/event` 的 `turn/end` 监听器里不能投递输入。** 实测会被 `session append cannot reenter while another append is being published` 拒绝，且异常被逐监听器吞掉、只留一条 warning——消息静默丢失。所有注入必须在 `agent/turn-stopping`。
- **第三方插件要读源码再装。** 市场索引里 `zhou734463636/dsh-auto-continue` 是 404；另一个的防护分支是死代码（`agent.steer` 返回 `void` 却判断 `!== false`）。索引不是可信目录。
- **沙箱里 `node --test` 跑不了。** 需要 spawn 的测试命令在受限会话里必然 `EPERM`，单进程跑同一文件即可。

## 7. 验收清单（装进 profile 后逐项打勾）

- [ ] `dsh plugin --profile web why dsh-auto-continue` 有记录
- [ ] `dsh --profile web --dump-config` 里有 `auto-continue` entry，无 skipping 警告
- [ ] profile `node_modules\dsh-auto-continue` 的 `LinkType` 为空（普通目录，非链接）
- [ ] 重启 Host 后，日志出现插件加载
- [ ] 主会话制造一次截断 → 无需人工「继续」即续写
- [ ] subagent 会话制造一次截断 → 自动开新轮续写，父会话收到的是 completed 而不是 `ran out of room before it finished`
- [ ] 子会话连续截断超过 `maxRounds` → 父会话才接手（保底行为，符合预期）
- [ ] 主会话的工具结果救援同样消耗 `maxRounds`，用尽后不再自动开轮
- [ ] 续写后模型调用工具 → 工具结果被读到（第二条路径生效）
- [ ] 截断后立刻发一条用户消息 → 插件让位，不抢先续写
- [ ] `maxInTurn` / `maxRounds` 设小值后能观察到熔断日志

## 8. 评审记录

四轮独立评审（评审者未参与实现），最终 **PASS，零阻塞**：

| 轮次 | 结论 | 关键发现 |
| --- | --- | --- |
| 1 | FAIL | ①`turn/end` 监听器里 `followup` 会撞 `session append cannot reenter`，该救援实为死代码；②子会话 `stopReason` 仍取粘性 `max-tokens`，父会话照样接手；③dist 是旧包 |
| 2 | PASS | 无阻塞；指出 `emptyGiveUp` 按 turn 存导致子会话失效、主会话工具结果救援缺失 |
| 3 | PASS | 无阻塞；指出主会话成功续写未清零 `emptyStreak`，会让下一次空截断提前放弃 |
| 4 | PASS | 无阻塞；只剩 README 一处过期条数（已改） |

另有两次定向核查（`verifier`），用实测证明：`turn/end` 监听器内 `session.append` 重入必被拒；`turn-stopping` 里 `followup` 的 A/B/C/D 四条时序成立，且 `dsh-subagent` 的结算被推迟到新轮完成之后。两处结论均为「源码证据 + 控制流仿真」，**未实跑活 Agent**。

**未做**：真实 Host 端到端验证。安装与验收见 §7。
