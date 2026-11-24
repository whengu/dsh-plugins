# 规划 v0.3.0：最近 N 次调用平均 + 首 token 延迟

> 状态：**规划待评审**。评审通过后才动 `lib/`。
> 基线：已安装 0.2.0（profile `web`），仓库 HEAD 同源。宿主基线 dsh `0.2.2-rc.1`。
> 本文是实现规划；需求条目落在 [REQUIREMENTS.md](REQUIREMENTS.md) §7（随本次改动一并写入）。

## 0. 需求输入与解释性决定

用户 2026-11-24 的输入：展示**最近 N 次调用的平均速度、平均缓存命中**，不足 N 次按实际次数；另外显示**首 token 延迟**；**不需要持久化**，只要运行时看到当前情况。选定 **N = 5**、TTFT **并入速率那颗药丸**（`1.2s · 210 tok/s`）。

由此定下的解释，逐条写明以免事后各有说法：

| # | 决定 | 依据 |
|---|---|---|
| D1 | "平均" = **分子分母各自求和再相除**（token 加权），不是对各次百分比取算术平均 | 与宿主 `cacheHitPercent` / `decodeSpeed` 同口径；DESIGN §2 明文警告不得改成"对百分比取平均"。N=1 时退化为 0.2.0 现行值 |
| D2 | TTFT 平均 = `Σttft ÷ 有 TTFT 的调用数`（算术平均） | 与宿主 `sessionStats` 的 `ttftMs / ttftSteps` 同式；时长没有合理的加权基 |
| D3 | 刷新时机 = 每次调用**结算**时（`assistant/message`） | 用量与缓存桶随结算事件才落盘；流式中出数是 REQUIREMENTS §2.4 禁止的前端推算，DESIGN §7 已论证否掉 |
| D4 | 不承诺重启/冷读后的窗口完整性 | 用户明确"不需要持久化"。投影 state 落盘是宿主机制自带，插件无法关闭也不需关闭 |
| D5 | 一次调用 = 一个 `assistant/message`，按 `(turn, step)` 去重 | 同 step 的重复结算**覆盖**旧条目而不是追加，对齐宿主"closing the boundary means a defensive duplicate cannot accrue twice" |

## 1. 口径（窗口 = 最近 ≤5 次已结算调用）

```
速率      = Σ decodeTokens ÷ (Σ decodeMs / 1000)
缓存命中  = Σ cacheReadTokens ÷ Σ billedInputTokens        billedInput = input + cacheRead + cacheWrite
首 token  = Σ ttftMs ÷ count(ttftMs != null)               ttft = max(0, 首 token 时刻 − step/start 时刻)
```

三个分子分母**各自独立成窗**：速率与缓存的样本集完全相同（入窗门槛一致，见 §2），TTFT 的样本集是它的子集（缺 `step/start` 的那几次不进 TTFT，但仍进前两项）。这一点必须在文档和边界表里写明，不能藏。

首 token 时刻取法沿用宿主，不自研：`openStep.firstTokenTime ?? assistantStreamFirstTokenTime(stream)`——前者来自 `assistant/attempt`（重试时失败尝试可能已吐字，取最早一次），后者来自结算事件自带的 compact stream。

## 2. 状态与线载荷

```
state = {
  recent: [ entry ]          // 最多 5 条，最新在末尾；入窗即 append 再 slice(-5)
  totals: 聚合 | null        // 由 recent 整体重算（≤5 条，不做增量加减）；见下方「view 必须返回稳定引用」
  openStep: { turn, step, startTime, firstTokenTime } | null
}
entry = { turn, step, decodeMs, decodeTokens, cacheReadTokens, billedInputTokens, ttftMs | null }
聚合   = {
  count,                     // 窗口内条数（1..5）；pill 不显示，供对表与调试
  decodeMs, decodeTokens, cacheReadTokens, billedInputTokens,   // 字段名与 0.2.0 逐字不变
  ttftMs, ttftSteps
}

view = (state) => state.totals     // 空窗时 totals 就是 null——不得 undefined（DESIGN §3 硬约束）
```

**view 必须返回稳定引用——读注册表后新增的硬约束，不是风格问题**：注册表先按 **state** 引用判 `changed`，只有 changed 才去算 view，然后才按 **view 引用** 决定要不要下发（`dsh-session-projection/lib/index.js:557-567`：`changed = !Object.is(next, previousState)` → `views[1] = wire.view(next)` → `!Object.is(views[0], views[1])` 才 push）。v3 的 `step/start` / `assistant/attempt` / `step/end` 都会改动 state（`openStep`），若 view 每次现算一个新对象，**每开一步、每重试一次都会白送一整帧 7 个数字并触发前端重绘**——正是 `lib/turn-stats.js:127-131` 那条注释警告过的形状，只是这次踩在 view 层而不是 apply 层。所以聚合结果作为 fold 产物存进 `state.totals`：`step/start` 的 `{...state, openStep}` 带着**同一个** totals 引用过去，view 返回同一引用，`Object.is` 命中 → 不发帧。

- 入窗门槛与 0.2.0 完全一致：该次没报 `outputTokens` 或取不到首 token 时刻 → **不追加条目**（窗口保持原样），绝不写 0、不清空。
- `ttftMs` 是 entry 的可选字段：`step/start` 没被 fold 看到（窗口边界、孤立 message）→ `null`，该条不进 TTFT，但照常进速率与缓存。
- `turn`/`step` 保留在 entry 里（不进 view）：checkpoint 里判断"这条来自哪一次"的凭据，DESIGN §1 的原意不变。
- **`stateVersion` 2 → 3**：字段集与 fold 语义同时变（`practices.md:26-27`）。旧 checkpoint 判过期丢弃，属预期。
- 线载荷 7 个标量，比 0.2.0 的 5 个只多两个，且不随 N 增长（聚合在宿主做完，客户端不得自己折——`practices.md:38`）。

## 3. fold 规则

| 事件 | 动作 |
|---|---|
| `step/start` | `openStep = { turn, step, startTime: event.time, firstTokenTime: null }` |
| `assistant/attempt` | `openStep` 匹配 (turn, step) 且尚未记到首 token → 从其 stream 补记 `firstTokenTime` |
| `assistant/message` | 算 entry；`ttft` 取 `openStep.firstTokenTime ?? assistantStreamFirstTokenTime(stream)`，仅当 (turn, step) 与 openStep 匹配才用；同 (turn, step) 已有条目则替换，否则追加并裁到 5；`openStep = null` |
| `step/end` | `openStep = null`（步已退出，不留悬空边界，对齐宿主） |
| 其余一切 | **返回同一引用**（change feed 去抖） |

`openStep` 会改变 state 但不改变 view 的**引用**，因此不产生下发帧——机制见 §2 的注册表引文，用例 §7-10 钉住。

## 4. 客户端

- `ActivityPill`：两个读数合成一颗——`formatDuration(平均 ttft)` + `·` + `{tps} tok/s`。分隔用宿主 `reading()` 的形状与 `sep` 样式（逐字抄 `.bOPqQW_sep{color:var(--dsw-alias-separator-primary);margin:0 6px}`，类名换本插件前缀）。
- 显示门槛各自独立：速率 `view.decodeMs > 0`（§6.5 裁决不变，**不加** `decodeTokens > 0`）；TTFT `view.ttftSteps > 0`。两者都有 → 两读数；只有一个 → 单读数；都无 → 整颗 `null`。
- `UsagePill`：**零改动**（四个字段名不变）。
- 新增文案：`duration.compactSeconds` / `duration.compactMinutes`，逐字抄宿主（zh `{seconds}秒` / `{minutes}分{seconds}秒`；en `{seconds}s` / `{minutes}m{seconds}s`），格式化函数 `formatDuration` 也逐字抄，避免同一个数出现第二种说法。
- `title` / `description` 改为「最近 5 次调用平均」口径描述（不进状态栏，可写全长）。
- `require` 面仍是 `react` / `react-dom`；颜色只用 `--dsw-alias-*`。

## 5. 边界

| 情况 | 行为 |
|---|---|
| 会话内结算调用不足 5 次 | 按实际次数（view.count < 5），不做补齐、不显示"5" |
| 一次都没结算 | view = null → 两颗都不显示 |
| 该次没报 `outputTokens` / 无首 token | 不入窗；窗口保持上次那批（不写 0、不清空） |
| 该次没看到 `step/start` | 入窗，`ttftMs = null`；速率与缓存照常计入 |
| 只有 `assistant/attempt` 没有 `assistant/message`（失败尝试） | 不入窗——没有可证用量 |
| 时间倒挂（时钟回拨/乱序落盘） | 一律 `max(0, …)`，不得从窗口里减出负数 |
| provider 没报 cache 桶 | 该次按 0 计入 → 平均被拉低，与宿主会话级同行为 |
| 重启/重开会话 | 窗口按 fold 重新可得的事件重建，条数可能少于 5。**用户已确认接受（D4）** |
| 只装客户端半边 | `useProjection` 恒空 → 两颗消失，不退回会话累计 |

## 6. 改动清单

| 文件 | 改什么 |
|---|---|
| `lib/turn-stats.js` | entry/窗口 fold、`openStep`、view 聚合、`RECENT_WINDOW = 5`、`stateVersion` 3 |
| `lib/client.js` | `ActivityPill` 双读数、`sep` CSS、`formatDuration`、两条 duration 文案、title/description 文案 |
| `test/turn-stats.test.mjs` | 见 §7 |
| `test/registry.test.mjs` | 空态与 change feed 断言随 view 形状更新 |
| `scripts/check.mjs` | 文案键断言加 `duration.compactSeconds` / `compactMinutes` |
| `package.json` | version → 0.3.0 |
| `REQUIREMENTS.md` | 新增 §7「需求变更 v3」（按本次用户输入记录，不改写 §1–§6 原文） |
| `DESIGN.md` / `README.md` / `HANDOFF.md` | v3 口径、TTFT 依赖 `step/start` 的代价、风险表补条目 |

不动：`cordis.patch.yml`、投影 key `turnStats`、插件名、slot/id/order/priority 机制。

## 7. 测试改动

保留：坏数据、时间倒挂、重放确定性、schema 边界、viewSchema 一致性（这几条与窗口无关）。

替换（旧断言与 v3 冲突，必须换而不是加）：
1. 「连续两次后者覆盖前者」→ 两次入窗、view.count = 2、值是两次的加权和；
2. 「孤立 `assistant/message` 也能出值」→ 保留，并断言该条 `ttftMs = null`；
3. 「不消费的事件返回同一引用」→ 事件集合要改（`step/start` 现在被消费），改为断言 `turn/start`/工具事件同引用，并单独断言 `step/start` 改 state 而 view 不变。

新增：
4. 6 次调用 → 窗口只留最近 5 条，最旧那条不参与平均（用只有最旧条速率极端的数据钉死）；
5. 缺 `step/start` 的调用进速率不进 TTFT（`ttftSteps` 与 `count` 不同）；
6. `assistant/attempt` 记到更早的首 token → TTFT 用更早那个（对齐宿主"survives an in-step llm/retry"）；
7. 同 (turn, step) 重复 `assistant/message` → 覆盖不追加（D5）；
8. `step/end` 清 `openStep`，跨步不串（step 2 的 message 不得用 step 1 的 startTime）；
9. view 在窗口满/未满/空三种形态下都过 `viewSchema`；
10. **view 引用稳定性**：`step/start`、`assistant/attempt`、`step/end` 三个事件后 `view(state)` 与前一状态**同一引用**（把注册表 `Object.is(views[0], views[1])` 的判定照抄进断言），只有结算事件才换引用——这条用例是 §2 那条硬约束的唯一防线。

变异验证（评审要求，注入旧 bug 必须转红）：把 `slice(-5)` 去掉、把 TTFT 的 `ttftSteps` 计数错成 `count`、把 `max(0, …)` 去掉，三者各至少一条用例转红。

## 8. 验收

1. `node --check` 三个 lib 文件 + `node scripts/check.mjs` + 两个测试文件（`DSH_HOST_DIR` 指向安装目录）。**注意**：`node --test` 与 `pnpm pack` 在本机沙箱内 spawn 子进程被拦（EPERM），实测以 `node test/xxx.test.mjs` 进程内跑；打包需用户环境或提权。
2. 真机：连续发多步请求，观察速率颗从第 2 次结算起变成两读数；与详情页对应 step 的 usage 交叉核对——**与整轮合计、与宿主会话值都不相等属正常**。
3. DOM：`[data-composer-stat]` 仍恰好两个，且 `activity` 颗内出现 `.dshTurnStats-sep`。
4. 运行态判据：checkpoint 里 `turnStats` 的 `ver` = 3、`val` 形状为 `{recent, openStep}`。
5. 控制台无 `already has an entry with id`、无 `slot entry crashed`。
6. 装包与安装**不在本次范围**：产物出好后停下，等用户允许（既定规则：未经允许不装插件）。

## 9. 待核实与风险

| # | 项 | 处置 |
|---|---|---|
| U1 | ~~change feed 按 state 引用还是 view 值去抖~~ **已查实**：先按 state 判 changed，再按 view 引用判下发（`dsh-session-projection/lib/index.js:557-567`） | 已据此把聚合固化成 `state.totals`，见 §2；用例 §7-10 防线 |
| U2 | 真实日志里一个 step 是否可能出现多条 `assistant/message`（max-tokens 场景） | 若存在 → D5 的去重是必需项；若不存在 → 去重仍是无害防御。两种情况实现相同，以调查结论定文档措辞 |
| U3 | **`stateVersion` 2→3 后旧 checkpoint 的读路径**（本次改动影响面最大的一条） | **已查实**：`restoreFloor()` 对 `ver` 不匹配的 key 把读取下界拉到 `seq 0`（`index.js:346-354`），即首次冷读该会话会**全量重放日志**重新 fold；`restore()` 里那句 `cannot restore from seq …` 是对"下界明明是 0 却喂了个 tail"的误用护栏（`:422-423` 与其 doc `:397-399`）。代价 = 每个会话一次全量重放；顺带好处：重启后窗口能拿满 5 条且 `step/start` 齐全。**不是** sessionStats 那条 key，只影响本插件自己的行 |
| R1 | view 抛错会炸掉**整个会话的投影快照**，连宿主药丸一起躺枪 | 空态必须 `null`；用例把注册表的 `viewSchema.parse(view(state))` 照抄为断言 |
| R2 | 组件抛错 → 该 cell 静默回落宿主旧药丸，看起来"装了没用" | 验收第 2 条必须比对数值，不看"有没有药丸" |
| R3 | `1.2s · 210 tok/s` 两个数挤在一颗里，含义靠上下文猜 | 用户已选定此方案。缓解：图标仍是 gauge，`title` 写明「最近 5 次调用平均」 |
| R4 | TTFT 平均被 `step/start` 缺失悄悄拉偏（样本集小于速率样本集） | 边界表写明；view 同时下发 `count` 与 `ttftSteps`，对表时可见 |

## 10. 明确不做

- 流式逐 token 实时刷新（D3）；
- 会话累计口径的既有消费者（不碰 `sessionStats` / `tokenUsage`）；
- 跨会话或跨重启的窗口持久化保证（D4）；
- 第三颗药丸、详情卡、可点开弹窗；
- 写任何会话数据、配置、模型设置（§2.5 继续有效）。

## 11. 送审材料（产出方 = 主 agent 本人）

冻结标识见 HANDOFF「v3」条与本次送审消息；哈希基线：`lib/turn-stats.js BD17FE24C32C81BB`、`lib/index.js 229A5355A16F1844`、`lib/client.js 2BB625B82C8F0F05`、`package.json 717ED2FC87803334`、`cordis.patch.yml D7C21791BBC5B9FF`、`scripts/check.mjs 270001D1BC10BA31`、`test/turn-stats.test.mjs C1E97F694A81A4B9`、`test/registry.test.mjs A9A5E798F0D6DEEF`。

### 11.1 提交声明

- **零已知阻塞问题：是。**
- BLOCKED 项：无。
- 已知非阻塞风险：§9 的 R1–R4 + U2（去重是否必要只到"实测无、防御无害"程度）+ 真机验收未做（需装包，等用户允许）。
- 声明：无保留错误、无推责表达、无"等评审发现"的内容。

### 11.2 自检清单（逐项结论 + 依据）

| # | 检查项 | 结论与依据 |
|---|---|---|
| 1 | 需求逐条落地 | N=5（`RECENT_WINDOW`）、不足按实际（`sumWindow` 以条数为分母 + 用例「fewer calls than the window size」）、TTFT 并入速率颗（`ActivityPill` 双读数）、空态沿用现状（`view → null`，两颗不渲染）——四条都能指到代码与用例 |
| 2 | 平均算法与宿主一致 | 和之比，非均值；用例 `the window averages as a ratio of sums` 用一大一小两次调用把两种口径的差拉出来断言 |
| 3 | 解码窗口未被 TTFT 规则污染 | `decodeMs` 只用 `firstTokenOf(event.data.stream)`；`ttftMs` 才用 `openStep.firstTokenTime ?? ownFirstToken`；用例 `a retried step keeps its own decode window and the step's original latency` 同时钉 700 / 600 两个值 |
| 4 | fold 前置事件缺失时的诚实性 | 无 `step/start` → `ttftMs = null` 且 `ttftSteps` 不增；3 条用例覆盖（孤立 message、无 step 号、`step/end` 关闭后被拒用） |
| 5 | 不写 0 占位 | `outputTokens` 缺失或取不到首 token → **整条不入窗**（`return state`）；两条用例断言 view 与入窗前 deepEqual |
| 6 | change feed 不白送帧 | `view` 返回 `state.totals` 引用；fold 用例逐事件断言 `Object.is`，真注册表用例断言 `step/start`/`assistant/attempt`/`step/end` 不产生第二帧 |
| 7 | 空态必须是 `null` 不是 `undefined` | `totals` 初值 null；用例 `the wire view always satisfies its own viewSchema` 覆盖 init/单次/零宽窗口/带开步/淘汰后 5 种状态 |
| 8 | 旧 checkpoint 不会被误读 | `stateVersion` 3；schema 用例显式拒收 `{last: …}` 与混合形状；宿主侧 `restore` 用 `stateSchema.parse(row.ver 匹配的行)`（`dsh-session-projection/lib/index.js:424`），版本不匹配走 `init` 全量重折（`:422` + `restoreFloor`） |
| 9 | 状态不被撑大 | `recent` 只 append + `slice(-N)`，schema 侧 `.max(N)` 双保险；用例同时断言条数与"被淘汰那条不再参与平均" |
| 10 | 客户端不折叠会话事件 | 只做格式化；`useProjection` 取值，无 `useChat` 节点遍历（`practices.md:38`） |
| 11 | 依赖纪律 | `require` 面只有 `react`（`react-dom` 已不需要，check 第 4 条仍允许两者）；CSS 与三个格式化函数逐字复制；颜色只用 `--dsw-alias-*` |
| 12 | 半半边错配不炸 | 新客户端 + 旧宿主：`ttftSteps` 缺失 → 只显速率；旧客户端 + 新宿主：所需四个字段名未变 → 正常显。两个方向都不抛错（按 0.2.0 客户端源码字段读法核对） |
| 13 | 文案插值真的能出数（定向核查，非推断） | 宿主 `LocaleRuntime.translate` 只有一行：`template.replace(/\{(\w+)\}/g, (m,name)=> name in params ? String(params[name]) : m)`——任意多个具名占位符、值 `String()` 不取整。插件的 `"duration.compactMinutes": "{minutes}分{seconds}秒"` 与宿主 chat 包同名字符串**逐字节相同**（宿主 8 个 locale 块都在跑）。探针实测：`formatDuration(162000)→"2分42秒"`、`(1234)→"1.2秒"`、`(45200)→"45.2秒"`；未注册 locale（ja/es/fr/de/ru/pt）沿 `fallback:"en"` 落 en，不会露裸 key |
| 14 | 语法/契约/用例 | `node --check` ×3 = 0；`node scripts/check.mjs` rc=0；fold 23/23；registry 3/3（进程内跑法，`node --test` 在本机沙箱 spawn EPERM） |
| 15 | 用例有效性（变异） | M1 去 `.slice(-N)` → 1 红；M2 `view` 返回新对象 → fold + 真注册表同时红；M3 TTFT 按 `count` 计数 → 5 红；M4 客户端 title 写 3 而宿主 N=5 → `check.mjs` 报漂移。四项还原后文件哈希与变异前逐字节一致 |
| 16 | 文档同步 | REQUIREMENTS §7（需求）、README（口径/限制/版本/验收）、DESIGN §11（含"本文被推翻的结论"表）、HANDOFF（资产地图/决策/待办）、仓库根 README 索引行都已改到 v3；PLAN 保留本规划与自检 |
| 17 | 未做的事 | 未装包、未起服务、未动浏览器；`dist/` 里仍是 0.2.0 的产物，0.3.0 出包等评审 PASS 后执行 |

### 11.3 核查带出的一个加固项（不阻塞本次）

`locale.register` 的**运行时**校验只有两条（locale tag 合法、同 (ns, locale) 不重复注册），**不校验键集齐备、不校验值是字符串**——d.ts 里的"双基线 + 键并集"是编译期 overload，对手写 lazy-CJS bundle 不生效。后果：字典拼错 → 界面露裸 key；值写成非字符串且带 params → `template.replace is not a function` 在组件里抛 → 该 cell 静默回落。本插件字典值全是字面量字符串、`check.mjs` 已做 zh/en 键集平衡（含带点的引号键），因此当前无暴露面；值得补的是**同一条 check 里再加一句"值必须是字符串"**，属 dev-only 脚本加固，随下次改动一起做，不为此单开出包。

## 12. 独立评审结论与处置（2026-11-24）

评审方：未参与实现的独立 subagent，盲审（只看 REQUIREMENTS、冻结哈希清单、官方约束文档与宿主源码；本 PLAN 与 README/DESIGN/HANDOFF 作为产出方自述**排除在依据之外**）。作业纪律：只读，未运行被审物。

**verdict = PASS，`blocking_issues` 空，`violation_suspected` = false。** 冻结的 8 个文件哈希经评审方独立复算一致，且评审结束时二次复核未被改动。

### 12.1 六条非阻塞项的逐条处置

| # | 评审项 | 我的核实 | 处置 |
|---|---|---|---|
| 1 | `client.js` 头注释声称"只用 `--dsw-alias-*` token"，实际 CSS 还引用 `--dsw-radius-sm` 与两个 `--dsh-content-font-*-secondary` | **成立**。0.2.0 继承（CSS 逐字抄宿主 StatsPills.module.css），但**我本轮改了这段注释却没核对它的断言，是自查漏项** | 已改注释：颜色只走 alias token，另外三个非颜色 token 保留的理由（保住照抄的外观度量，两个带字面回退值）写明。不改 CSS：删掉它们才是真的偏离"逐字复制"，会改变外观 |
| 2 | `test/host-packages.mjs` 头注释把依赖写成 `schemastery` / `dsh-tools(defineTool)` | **成立**，是从别的插件抄脚手架时留下的错注释，会误导下一个维护者 | 已重写：`lib/` 真实 import `dsh-llm` + `zod`（optional peers），`cordis` / `dsh-session-projection` 是测试脚手架、刻意不是 peer |
| 3 | `DICTIONARIES.title/description` 在客户端无任何读取点，插件管理页因此回落 `package.json` 的英文 description | **成立**，且我复核了官方实现：元数据取 `<pkg>/locale/<lang>.json` 的 `{meta:{title,description}}`（`dsh-app-boot/lib/index.js` 的 `readPluginMeta` / `dictionariesOf`），缺省回落 name/description；包内既无 `locale/*.json` 也无 `./locale/*.json` 导出。**这意味着 REQUIREMENTS §6.4「口径含义由插件说明文案承载」在 0.2.0 起就没真正落地** | **已按用户决定补齐**（选项「本次一并补」）：新增 `locale/{en,zh}.json`，`exports["./locale/*.json"]` + `files` 各一条，客户端两个死键删除，`check.mjs` 加元数据契约断言 + 窗口短语漂移门禁。§6.4 的落点自此真正成立（详见 §12.2 第 3 项与 §12.4） |
| 4 | `decodeMs===0 且 ttftSteps>0` 时 activity 会出单读数；且两个读数**第 1 次结算就可能出现**，比 §7.4-1 写的"第 2 次"更早 | 成立。前者是"没有可测解码窗口但有可测等待"，显示等待比整颗隐藏更诚实；后者是**我把验收判据写保守了** | 代码不动；REQUIREMENTS §7.4-1 与 README 验收第 1 条改为"第 1 次结算后即应有两个读数"，并写明"只有一个读数=那次调用没被 `step/start` 开过步，属已知限制不是 bug" |
| 5 | 解码窗口用结算 attempt 自己的首 token，与宿主 `sessionStats` 用该步最早 token 不同 | 成立且是**本轮刻意的选择**，代码注释与用例都钉着（需求只把 TTFT 钉成宿主同式，速率未钉） | 不动。README「数值口径（v3）」已有专条 |
| 6 | 冻结清单漏了被两个测试 import 的 `test/host-loader.mjs` / `test/host-packages.mjs` | **成立**，冻结范围不完整是我的疏漏 | 已并入冻结清单（见 §12.2）。评审方自己也复核了这两个文件的哈希 |

### 12.2 送审版与发布版的差异（诚实声明）

评审 PASS 之后动过四类东西，逐类列清：

1. **两处注释**（第 1、2 条处置）：`lib/client.js` 头注释、`test/host-packages.mjs` 头注释。无行为差异。
2. **验收判据措辞**（第 4 条）：REQUIREMENTS §7.4-1 与 README 验收第 1 条改成"第 1 次结算后即应有两个读数"——我自己把判据写保守了。
3. **元数据落点**（第 3 条，**用户批准的范围扩张**）：新增 `locale/{en,zh}.json`；`package.json` 的 `exports`/`files` 各加一条；客户端字典删掉两个死键；`scripts/check.mjs` 相应加断言并修好它对 glob 的 `files` 校验（原来会对 `locale/*.json` 这个字面路径 `existsSync` 直接误报）。
4. **门禁自身的两个真洞**（见 §12.4）：漂移判据被变异证伪两次后重写。

`lib/turn-stats.js`、`lib/index.js`、两个测试用例文件、`cordis.patch.yml` **逐字节未变**。所以"评审 PASS 的那份实现"与"装进环境的这份实现"在**投影 fold、线载荷、schema、注册参数**上没有差异，差异集中在包元数据表面与 dev 检查脚本——逐文件 diff 可核，不是"应该没问题"。

改完重跑（全部实际执行）：fold 23/23、registry 3/3、`node scripts/check.mjs` rc=0、仓库级 `node scripts/check-all.mjs` **RESULT: PASS**（四个插件 + README 索引行与实测版本一致）。

### 12.4 门禁自己也被变异证伪过两次（记下来防同类）

新加的「文案里的窗口值必须与 `RECENT_WINDOW` 一致」门禁：第一版 `title || description` 有单字段兜底洞；第二版 `value.includes("5")` 被同一句文案里的「不足 **5** 次」兜住——**两次都是"把标题改成 3 而 check 仍绿"**。终版判据必须匹配窗口**短语**（`最近 N 次` / `last N calls`），五个方向（zh title / zh desc / en title / en desc / 反向把宿主改成 6 → 四段一起报）全部转红。

教训不是"下次写严一点"，而是：**新加的门禁必须当场变异它本身**，否则它只是一段读起来像断言的代码。第一版能过 M4 是因为 M4 变异的是它自己已经覆盖的那一条路径。

### 12.3 发布版冻结哈希与产物

`lib/turn-stats.js BD17FE24C32C81BB`、`lib/index.js 229A5355A16F1844`、`lib/client.js 2CE22EA80FC30AE8`、`package.json 0752FC29A000FD44`、`cordis.patch.yml D7C21791BBC5B9FF`、`scripts/check.mjs 746DDB7D09FB539A`、`test/turn-stats.test.mjs C1E97F694A81A4B9`、`test/registry.test.mjs A9A5E798F0D6DEEF`、`test/host-loader.mjs BEC8CA2AC7431F44`、`test/host-packages.mjs C36B2C0433A3FEF9`、`locale/en.json C975090881275F9F`、`locale/zh.json 86DE38B88B84E00D`。

产物：`dist/dsh-turn-stats-0.3.0.tgz` 21892 字节 sha256 前 16 位 `C57E192F25843C39`，`pnpm pack` 列出的 8 个文件与安装后 profile 里读到的 8 个文件一致。已装入 profile `web`，**未重启 Host 即已生效**（替换后活着的进程写出的 checkpoint 就是 `ver 3` + 新形状，见 HANDOFF「生效性已实测」）。我曾在交付说明里断言"必须重启 Host 才加载宿主半边"，**那是没实测就照文档下的结论，已被实测推翻**——判据是 `ver`/`val` 形状，与 §12.4 是同一种错的两个实例：一个是新写的门禁没变异它，一个是新断言的事实没探测它。

评审留下的第二个问题（谁来跑验证）：评审方按纪律一行未跑，全部由我在本机执行，命令与退出码见 HANDOFF「验证（0.3.0）」。§7.4 的服务端侧判据已用**运行态 checkpoint** 核对（本会话 `ver 3`、窗口 5 条、`ttftSteps 5`，数值见 HANDOFF），只剩浏览器目视那一项（DOM 两颗 + 双读数），本轮按用户规则未动浏览器。
