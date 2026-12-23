# dsh-turn-stats

状态：**本目录里的源码版本以 `package.json` 为准，装到哪个 profile、装的是哪一版、生效没有，一律现查，别照本节任何措辞倒推**：`node ../scripts/verify-live.mjs dsh-turn-stats --session <会话 id>`（源码版本 / profile 实装版本 / 该会话投影行的 `ver` 与 `val` 三项对表，退出码 0 一致 / 1 不符 / 2 无从证明）。历次实现的验证与运行态证据在 [HANDOFF.md](HANDOFF.md)；基线 dsh `0.2.2-rc.1`。
需求见 [REQUIREMENTS.md](REQUIREMENTS.md)，方案与全部证据见 [DESIGN.md](DESIGN.md)，交接与决策见 [HANDOFF.md](HANDOFF.md)，各版实现规划见 [PLAN-v0.3.0.md](PLAN-v0.3.0.md)、[PLAN-v0.4.0.md](PLAN-v0.4.0.md)。

> ✅ **窗口档位可在页面上改**。点**速率那颗药丸**弹一个小窗，列出 1/3/5/10/20 档并显示每档当前的样本量；选择只活在当前页面，刷新回到 5。**状态栏不新增任何东西**（0.4.1 起，按用户「不要再状态栏加东西 空间不够」的裁决把入口挪到已有药丸上）。需求与取舍见 [REQUIREMENTS §8](REQUIREMENTS.md)。装没装上、宿主半边生效没有，按本文开头那条命令现查。
> ✅ **0.3.0 已生效：统计口径是「最近 5 次模型调用的平均」，并含「首 token 延迟」**。需求变更见 [REQUIREMENTS §7](REQUIREMENTS.md)（N=5、不足按实际次数、TTFT 并入速率那颗、空态沿用现状）。
> ✅ **0.2.0 已生效：统计口径曾是「最近一次模型调用」**。统计范围从「最近一个已完成轮次」改为「**最近一次模型调用**」，因为一轮可能持续非常久，等轮末等于看不到（需求变更见 [REQUIREMENTS §6](REQUIREMENTS.md)，决定记录见 DESIGN §1）。药丸文字同时缩短（`缓存命中 72%` → `缓存 72%`，REQUIREMENTS §6.4）。
>
> ⚠️ 下文凡写「本轮」处，0.2.0 起读作「最近一次模型调用」，0.3.0 起读作「最近 5 次模型调用」，0.4.0 起读作「读者选中的那一档（默认 5 次）」。

## 作用

把输入框下方那两颗统计药丸——**（首 token 延迟 +）输出速率（tok/s）**与**缓存命中率（%）**——从「整个会话累计」改成「**最近 N 次模型调用的平均**」（0.3.0 起是固定 5 次，0.4.0 起 N 可在页面上选；0.2.0 是「最近一次」；0.1.x 是「最近一个已完成轮次」）。两颗药丸的外观、位置、**颗数都不变**，N 的切换入口挂在速率那颗上（0.4.1 起；0.4.0 曾另起一格，被用户以"空间不够"否掉）。

为什么默认还是 5：一轮可能跑很久（0.2.0 的动机），但一次调用的样本又太抖（0.3.0 的动机）。抽样 10 个会话**每轮步数的中位数是 9**，5 次调用约等于半轮，既压住单步噪声，又不至于把一次慢调用抹平。重查方法：按 `assistant/message` 的 `usage` 逐轮计数（`zstd -dc session.v4.jsonl.zstd` 后按 `data.turn` 分组）。为什么还要能改：同一颗药丸，看瞬时抖动要用 1，看长期趋势要用 20，写死任何一个都是替读者猜。

## 为什么必须是插件

宿主 `dsh-client-ui-chat` 的 Config 全文只有 5 个字段（`transcriptView / collapseTiming / foldedReplies / performanceUsage / linkOpening`），**没有任何口径开关**；唯一沾边的 `performanceUsage` 只切「紧凑 / 详细」，两条分支读同一个投影、跑同一个算式。分子分母写死在 bundle 里，无 hook。`dsh-session-stats` 无 Config，`dsh-token-meter` 的 `TokenMeterConfig = Record<string, never>`。

## 机制（每条都有源码出处）

| 事实 | 出处 |
|---|---|
| 两颗药丸住在 slot `conversation.composer.dock`，cell key = `options.id`；宿主条目 id 为 `activity`(order 0) / `usage`(order 1) | `dsh-client-ui-chat/lib/client.js:15560-15577`；slot 声明 `dsh-client-ui-conversation/lib/types/client/contract/slots.d.ts:341-349` |
| **复用内置 id 即进入同一 cell 并顶替** | 宿主内置 API 目录原文：`dsh-cordis-client-runner/lib/client.js:3306-3360` |
| 同 id **且同 priority** 在注册时抛错；list slot 先按 `priority` 升序、再按 `order` 升序，每 cell 渲染第一个存活条目 | 运行时 bundle 的判定条件 `(h.options.priority ?? 0) === n` 与排序 `(f,h)=>(f.options.priority??0)-(h.options.priority??0) \|\| (f.options.order??0)-(h.options.order??0)` |
| 安装型 Client 模块**不会**自动获得负 priority（只有动态包会） | `dsh-client-ui-renderer/lib/client.js:1603` 的 `_register` 不碰 priority；动态包见同文件 `:771` `--nextPriority` |
| 数值必须由宿主 `wire.view` 下发，客户端不得自己折会话事件 | `practices.md:38`；投影模型 `dsh-api-session-controller/lib/types/client/sessions/projection-store.d.ts:1-14` |
| 宿主两个投影都只发全会话标量 | `dsh-session-stats/lib/types/projection.js:155-166`（`view` 只吐 8 个总量）、`dsh-token-meter/lib/types/usage-projection.js:118`（`view: state => state.totals`） |

所以本插件 = 宿主半边注册一个自己的投影 key `turnStats` + 客户端半边用 `priority: -1` 顶替那两颗。

## 数值口径（v3 立口径，v4 加档位）

窗口 = 读者选中的那一档 `WINDOW_PRESETS`（`1/3/5/10/20`，默认 `DEFAULT_WINDOW = 5`）内的**已结算**模型调用；该档超过实际条数时按实际条数，不补齐。宿主 fold 保留 `RECENT_WINDOW = 20` 条原始调用（= 可选上限），并把**每一档各自的和**一次性算好随线载荷下发，客户端只按选中的档位取键——客户端不做算术（`practices.md:38`）。

- **速率** = 窗口内 `Σ decodeTokens ÷ (Σ decodeMs / 1000)`。`decodeMs` 与 `decodeTokens` **成对**取自同一次结算，只认报了 `outputTokens` 的调用——单条规则与宿主 `sessionStats` 逐条相同；首 token 时刻直接 `import { assistantStreamFirstTokenTime } from "@deepseek-ai/dsh-llm"`，不自己实现判定。
- **缓存命中** = 窗口内 `Σ cacheRead ÷ Σ(input + cacheRead + cacheWrite)`。三个输入桶按契约互斥（`inputTokens` 只算未命中缓存的输入），故其和就是计费输入。
- **平均是"和之比"不是"比值之和**（v3 必须写明）：分子分母各自求和再相除（token 加权），与宿主 `cacheHitPercent` 同式。把一次 200 token 的小步和一次 8000 token 的大步按百分比取平均是另一种口径，改它要 bump `stateVersion` 并重写用例。
- **首 token 延迟（TTFT，v3 新增）** = 窗口内 `Σ ttft ÷ 有 ttft 的条数`，`ttft = 首 token 时刻 − 该步 `step/start` 时刻`。**开步时刻只存在于 `step/start` 事件里**——实测 `assistant/message.data` 顶层只有 `turn / step / message / usage? / stream / interrupted?`，没有任何 timing 字段，所以 fold 必须跟住开步事件（宿主同一个做法，`dsh-session-stats/lib/types/projection.js:86-99`）。fold 没见过开步的那次调用 → `ttftMs = null`，只进速率与缓存，不进 TTFT，因此 `ttftSteps` 可以小于 `count`（两个数都随线载荷下发）。
- **解码窗口与 TTFT 用不同的首 token**（刻意的）：速率用**结算那次尝试自己的**首 token（分子分母同一次尝试，0.2.0 的规则不变），TTFT 用**该步最早的**首 token（含被放弃的重试尝试）——后者才是用户实际等的时间，与宿主 `ttftMs` 同式。用例把这条分开钉住。
- **更新时机**：每次模型调用结算（`assistant/message`）即刷新；那次调用没报 `outputTokens` 或取不到首 token 时刻 → **不入窗**，沿用上一批的值，绝不写 0 或清空。一次都没有时两颗都不显示。
- **不做**流式中的实时值：结算前没有任何已提交的用量可证，硬出数就是需求 2.4 禁止的前端推算（详见 DESIGN §7）。
- tps、百分比与**时长**的格式化函数**逐字复制**自宿主（含「99.97% 不得显示成 100」这类诚实性规则、`45.2秒 / 2分42秒` 的进位规则），避免对同一组数字给出第二种说法。

## 已知限制（显式取舍）

| 限制 | 原因 |
|---|---|
| 一次调用**流式进行中**不刷新，结算那一刻才跳 | `usage` 随 `assistant/message` 才落盘，流式中的那次调用没有任何已提交数据；提前出数就是需求 2.4 禁止的前端推算 |
| 速率会比轮口径**抖**（v2 新增） | 样本只有一次调用，小步只吐几百 token 时算出的速率噪声天然大。这是"少等"的代价，REQUIREMENTS §6.2 已确认接受。**v3 把样本扩到 5 次，抖动下降，代价换成"慢半拍"**：最旧那条调用会把当前变化拖后一点才平均出来（REQUIREMENTS §7.3） |
| 缓存命中更常显示 `0%`（v2 起更明显） | provider 只在**部分** `assistant/message` 上带 `cacheReadTokens`（2026-11-11 实测：turn 31 有 137,088，turn 32–34 为 0）。轮口径会被同轮其他调用摊平，调用口径不会——但**宿主会话级同样是「无上报即 0」**，两颗同源 |
| 带重试的轮，缓存分母可能比宿主会话值少一次尝试 | 我们对齐 `sessionStats`（按 `assistant/message` 计），宿主会话缓存对齐 `tokenUsage`（按计费尝试计）。两者定义本就不同 |
| 一次调用可能显示 `0 tok/s` | 该次调用报 0 输出 token，或真实速率低于 0.05 token/s（`formatTokensPerSecond` 一位小数）都会印成 `0`。**这是测出来的 0，不是占位数字**，与 §2.5 不冲突——2026-11-11 用户裁决接受（REQUIREMENTS §6.5），评审别再当 bug 提 |
| TTFT 的样本数可能少于速率（v3 新增） | TTFT 需要 `step/start` 事件给出请求开步时刻，fold 没看到它的那次调用不进 TTFT 平均（`ttftSteps < count`）。宁可少一个样本也不编 0；两个数都随线载荷下发，对表时可见 |
| 速率颗一条塞两个数（v3 新增，用户选定） | `1.2秒 · 30 tok/s` 里哪个是延迟靠上下文与图标判断。用户当时明确不选"第三颗"（§2.3 不新增药丸）也不选"点开详情"。缓解：分隔符与 `formatDuration` 全部逐字照抄宿主；点开这颗能看到当前窗口和每档的实际样本量 |
| 窗口值不再常驻可见，入口要靠点（v4.1 新增，用户裁决） | 用户：「不要再状态栏加东西 空间不够!」——于是第三格撤了，窗口值只在弹窗与那颗的 `title` 里。**代价两条，都是实打实让掉的**：① 一眼看不到"现在算的是几次"；② 0.4.0 那枚标记兼作的**活性指示**没了（我们这半边崩掉时只会静默回落成宿主整会话口径的数字，得靠数值本身的大小才看得出来）。原本还要让掉第三条（文字被截断时的全文 tooltip），评审指出可零成本要回，已合并：未截断 `title` 只写动作，截断时变成 `完整读数｜动作` |
| 弹窗那半边**我无法自测**（v4 新增） | 定位、焦点进出、Escape、外部点击关闭全是 DOM 行为，本仓库没有 DOM 测试入口，且本轮按用户规则不动浏览器。实现是从本仓库 `dsh-ability-strip` 里已在跑的锚定面板搬的（向上翻/向下翻、避让 `aria-modal`、IME 组合中不响应 Escape），但"搬来了"不等于"在这儿也一样跑得通"——验收要用户在界面上点一次 |
| 装完后每个会话**第一次冷读**要重放整份日志（v4 新增） | `stateVersion` 3→4 后，`restoreFloor` 把版本不符的行的读取下界拉到 seq 0（`dsh-session-projection/lib/index.js` 的 `restoreFloor`：`row.ver !== def.stateVersion → need = 0`），于是这次读的是整份日志而不是 checkpoint 之后那一小段尾巴。本机最大会话（压缩后 26.6 MB / 解压 90.4 MB / 33,514 行）实测：解压 564 ms、全量 fold 19.7 ms，三项合计 ≈1.35 s——**开销大头是读盘+解压+`JSON.parse`，本插件的 fold 只占约 1.5%**；这是下限（宿主每行还要 `decodeRow`）。一次性、每会话一次，量法见 PLAN §6 |
| 半升级期间只能选宿主算得出的那一档（v4 新增，v4.1 补说明） | 包换好了、宿主还是旧的（或反之）时，若宿主没下发每档的和，其余档位在弹窗里**灰掉不可点**，而不是把 5 次的数字标成「近 20 次」。**0.4.1 起灰档自己解释自己**：底部提示与灰行的 `title` 都写明"宿主仍是上一代，重启宿主后全部可选"——此前它灰着什么都不说，用户在真界面上读成了"功能坏了"（0.4.1 的直接起因）。宿主生效判据现查：`node ../scripts/verify-live.mjs dsh-turn-stats --session <会话 id>` |
| 每会话多一帧值为 `null` 的下发（v3 新增） | 注册表的视图缓存初值是 `void 0`，本会话第一次改动状态的事件（现在是 `step/start`，v2 是那带数字的 `assistant/message`）会发一帧空值。渲染上无副作用（`null` 不画药丸），每会话仅一次；真注册表用例把它钉成预期行为，改动它必须是有意的 |
| 图标依赖宿主 sprite 的 `<symbol>` id | 不可 require primitives；id 找不到时该颗只显示文字，不显示破图 |
| 悬停提示用原生 `title`，只在文字被截断时出现 | 宿主用 primitives 的 `Tooltip`（`onlyWhenClipped`），同样不可 require。可观察契约（截断才给全文）保留，延迟由浏览器决定 |
| 只装客户端半边时两颗消失 | 不退回会话累计——否则等于伪装成功径 |

## 安装

跨插件铁律见仓库根 [INSTALL.md](../INSTALL.md)。本插件是 **host + client 双半边**：客户端半边**只需浏览器硬刷新**；宿主半边**别照文档默认重启，现测**（[§15.1](../INSTALL.md#151-重载与重启官方明文决定改完要不要重启)：官方说必须重启，本机 0.2.0 与 0.3.0 两次实测都是未重启即生效）。**必须按会话 id 钉死文件路径核对**，`ls -t` 会抓到并行会话（并行子代理会话的行长得一模一样）。装完的判据就是那一条：checkpoint 里 `turnStats` 的 `ver`（应等于源码 `TURN_STATS_STATE_VERSION`，0.3.0 是 `3`、0.4.0 是 `4`）与 `val` 形状（0.4.0 应为 `{recent: […], published: …, openStep: …}`，`recent` 至多 `RECENT_WINDOW` 条）——写得出 `ver 4` 就说明新代码在跑，写不出就是没跑。checkpoint 实际位置：`<dshHome>/storages/session_projcache/sessions/<sessionId>.json`（外层是 per-record 信封 `{version, record}`，行在 `record.rows.turnStats = {ver, seq, val}`）。库里没被重写的会话仍是旧 `ver` 的行，那是惰性旧行，不是反证。

```bash
# 站在本插件目录里
pnpm check
pnpm pack --pack-destination dist
# plugin_manager: action=install_bundle, target=<本机绝对路径>/dist/dsh-turn-stats-<版本>.tgz
# 然后：浏览器 Ctrl+F5；宿主半边先按上面的 checkpoint 判据现查，不确定再重启 Host
```

卸载：`plugin_manager` `remove_bundle`，`target=dsh-turn-stats`。

**插件管理页的标题/描述走 `locale/{en,zh}.json` 的 `meta.title` / `meta.description`**（宿主 `readPluginMeta` → `dictionariesOf`，空值会被 `textOf` 拒掉并回落 `package.json` 的英文名）。0.2.0 之前这两条文案写在客户端字典里，**没有任何读取点**，管理页一直在显示英文 description——0.3.0 起文案搬到这里，`scripts/check.mjs` 第 7 条把里面的「最近 N 次 / last N calls」钉到宿主 `DEFAULT_WINDOW`、把「最多 M 次 / up to M」钉到宿主 `RECENT_WINDOW`（任一处漂移即红），并把两侧 `WINDOW_PRESETS` / `DEFAULT_WINDOW` 常量钉成同一份。

**这次装完没重启就已经生效。** 判据是一条命令，别靠记忆、也别靠本文档的措辞：

```
node ../scripts/verify-live.mjs dsh-turn-stats --session <正在看的会话 id>
```

它核对源码版本 / profile 实装版本 / 该会话投影行的 `ver` 与 `val` 字段。**核心判据是 `ver`：`ver=3` 只有声明 `stateVersion: 3` 的这份代码写得出来**（宿主把注册表里的 `def.stateVersion` 原样写进行里），0.2.0 只能写 `ver 2`——所以判定不需要任何时间先后。库里大量会话仍是 `ver 2` 的行，那是**没被重写过的惰性旧行**，不是反证。两次替换（0.2.0、0.3.0）都与 [INSTALL.md §15.1](../INSTALL.md#151-重载与重启官方明文决定改完要不要重启) 那句"替换已装包必须重启"正面冲突。浏览器半边仍需硬刷新（浏览器自己的缓存，机制不同，本轮未实测）。

## 验证

```bash
pnpm check                    # 包契约 + 两处注册参数与 cell id + 双语平衡 + 两侧档位常量与 locale 窗口口径 + 语法
pnpm test                     # 30 个用例（零网络、零浏览器）
#   test/turn-stats.test.mjs  27 个 fold 口径用例（窗口/淘汰/档位表/加权/TTFT/边界/引用稳定性/schema）
#   test/registry.test.mjs     3 个真装配用例：真 cordis Context + 宿主 SessionProjectionRegistry
#                              走客户端读的同一条 snapshot() 路径，证明注册成功、key 可见、
#                              线值过 viewSchema、数字与 fold 一致、change feed 行为符合预期
```

> 在受限沙箱里 `pnpm test` / `node --test` 会因**spawn 子进程**被拦（`EPERM: spawn`），`pnpm check` 的 `node --check` 同理。这不是插件的问题：改用进程内跑法即可——`DSH_HOST_DIR=<dsh 安装目录> node test/turn-stats.test.mjs`、`… node test/registry.test.mjs`、`node scripts/check.mjs`（后者的语法步仍会 EPERM，其余断言照常执行；要全绿就在允许 spawn 的环境里跑）。

真机验收（对应 REQUIREMENTS §3 + §6.3 + §7.4 + §8.4）：

1. 发一个会走多步的请求，**第 1 个 step 结算后**（不必等轮末）`[data-composer-stat="activity"]` 应已出现**两个读数**（`时长 · 速率`），值就是那一次调用的 TTFT 与速率；窗口攒到 5 条后仍是两个读数，值变成 5 条的加权结果；
2. DOM 里 `[data-composer-stat]` **恰好两个**：`activity` / `usage`（宿主那两颗被顶替、不该再多出第三颗），`activity` 那颗内出现 `.dshTurnStats-sep`，且它带 `aria-haspopup="dialog"`；
3. 与**窗口内那几次调用**（详情页对应 step 的 usage 与 TTFT）交叉核对；此时它与整轮合计、与宿主会话值**不相等属正常**；
4. 跑到第 6 次调用结算后，最旧那次不再影响数值（把某一步刻意跑得极慢即可观察）；
5. 档位（0.4.1 入口在速率药丸上）：点 `[data-composer-stat="activity"]` 应弹出 `role="dialog"`，列出 1/3/5/10/20 且每行带该档实际样本量；选 1 后两颗药丸立刻等于最近一次调用的值，选 20 后等于全部已结算调用；Escape 关闭且**不会**顺带打断正在跑的一轮；点面板外关闭；刷新回到默认档。**若宿主半边还没生效**，除默认档外应全部灰掉，且弹窗底部**写明为什么灰**（那句话本身也是验收项：说不出原因的灰档 = 0.4.1 之前的缺陷回归）；
6. 控制台无 `already has an entry with id`、无 `slot entry crashed`。

⚠️ 验收不能只看「有没有药丸」：组件抛错时该 cell 会**静默回落**成宿主旧药丸，看起来像「装了但没生效」。必须核对数值口径。

## 版本

- 0.4.3 — **审查跟进：fold 身份与数值口径收紧，客户端挂死面堵住**（2026-12-12）。turn/step 改整数专用校验（分数身份不再写入持久化 state、不会在恢复时砖住会话打开）；`step/start` 重复开同一 step 不再覆盖已有 firstToken，`step/end` 与结算只认自己命中的那一步，未匹配结算不清仍开着的边界；attempt 取时间上最早的首 token 而非先到者；结算先于自家首 token（时钟倒流）整条不入窗、负 TTFT 只清延迟样本不再钳成 0；usage 桶「出现但非法」整条拒绝（缺席仍是合法 0）；重复结算继承前一份测得的 TTFT。整数/桶非法与流解析抛错都有回归用例（30 → 36 例）。客户端：缓存命中率函数拒绝 `cacheRead > prompt` 与非有限输入（原先负差值会让缩放循环永不终止、同步渲染挂死）；弹窗测量改到实际放置宽度、resize/scroll 合并到 rAF 且位置不变不重渲、焦点只在打开时抢一次；图标 id 解析结果缓存、hover 测量对同一标签同一读数只测一次且读数变更清掉旧 title。`stateVersion` 与线格式不变，旧 checkpoint 直接可读。未做浏览器真机验收（DOM 判据仍按上文第 2、5 条由用户点一次）。
- 0.4.2 — **状态栏再压缩，缓存只显示百分数**（用户 2026-11-24：「尽量压缩空间」「缓存这两个字不用写出来，直接用百分数」）。两颗药丸左右内边距 `8px → 4px`，图标/文字间距和双读数分隔间距 `6px → 4px`；`usage` 文案从 `缓存 {percent}%` / `Cache {percent}%` 改为 `{percent}%`，数据库图标继续承担语义。只动浏览器样式与文案，统计口径、窗口弹窗、宿主 fold 与 `stateVersion=4` 均不变。
- 0.4.1 — **档位入口挪出 dock，灰档自己解释自己**（REQUIREMENTS §8.5，用户两条插话：「不要再状态栏加东西 空间不够!」与「而且当前也不对啊 只能选5次, 其他的根本无法选择」）。第三格 `turn-stats-window` 删除，弹窗改由 `activity` 那颗持有（`Pill` 传入触发器时内层渲染 `<button type="button">` + `aria-haspopup`/`aria-expanded`，不传时与 0.4.0 逐字相同，`usage` 那颗零影响）；弹窗逻辑整段拆成 `useWindowDialog(visible)` + `WindowPanel`，行为与已评审过的 0.4.0 一致，只换宿主组件。**宿主半边一字未动**（fold、`stateVersion=4`、线格式全同），所以这一版不需要重折、不需要重启宿主。"只能选 5 次"不是控件坏了：当时宿主仍是 0.4.0 之前的一代，只算得出默认档，其余档位按设计灰掉——但**灰得没有解释**是缺陷，新增 `window.stale` 一句（弹窗底部 + 灰行 `title`）。速率那颗原有的"截断才给全文 tooltip"合并进常驻 `title` 而没有丢（截断时 `完整读数｜动作`）。让掉的东西记在「已知限制」表里，不粉饰。
- 0.4.0 — **窗口档位可在页面上切**（REQUIREMENTS §8，用户要求：不要配置文件、就在页面上改、不持久化）：宿主保留窗口从 5 条放宽到 `RECENT_WINDOW = 20`，`view` 从「一份 7 标量」换成 `{7 标量, windows: {"1"|"3"|"5"|"10"|"20": 7 标量}}`，即**每档的和都由宿主算好**，客户端只按选中档位取键（`practices.md:38` 的字面与精神都不破）。fold 状态 `{recent[≤20], published, openStep}`，**`stateVersion` 3 → 4**（字段集变了就必须 bump：`restore()` 只对版本相符的行做 `stateSchema.parse` 且**无 try/catch**，改了字段不 bump 不是读到旧数据，是在会话打开路径里抛）。顶层七个字段 = 默认档 `DEFAULT_WINDOW = 5` 的和，是**有意的兼容垫**：宿主半边与浏览器半边代次不一致的那段窗口里（包换了、页面没刷新，或反之），两个方向都只退化回 0.3.0 的显示，不会两颗药丸一起消失。客户端新增 `turn-stats-window` 一格：常驻显示 `近5次`、点开弹窗列出各档 + 该档实际样本量（**该格 0.4.1 已撤销**，入口并入速率药丸）；选择放 `globalThis` 上本插件自己冠名的槽（不依赖"工厂只执行一次"这个未复核假设），不写配置、不投影回写、刷新回默认。`react-dom` 只为了 `createPortal` 被 require —— 宿主自己的统计弹窗也是这么离开 dock 的裁剪上下文的。
- 0.3.0 — **口径改为最近 5 次调用的平均，并新增首 token 延迟**（REQUIREMENTS §7）：fold 状态从 `{last}` 变成 `{recent[≤5], totals, openStep}`，**`stateVersion` 2 → 3**（旧 checkpoint 由注册表把读取下界拉回 seq 0 全量重折，`restoreFloor` 那条路，属预期）；线载荷改为 7 个标量的窗口和（字段名 `decodeMs/decodeTokens/cacheReadTokens/billedInputTokens` 逐字不变，新增 `count/ttftMs/ttftSteps`，去掉 per-call 的 `turn`）。`view` 返回 `state.totals` 而**非现算的新对象**——注册表按 state 引用判是否算视图、再按 view 引用判是否下发，边界类事件因此不再白送帧。客户端：速率颗合成 `时长 · 速率` 双读数（宿主 `reading()` 的形状与 `sep` 样式），新增逐字照抄的 `formatDuration` 与两条 duration 文案。**另修掉一个 0.2.0 就存在的老洞**：口径说明原本写在客户端字典的 `title`/`description` 里，而那两个键没有任何读取点，插件管理页实际一直回落 `package.json` 的英文 description；0.3.0 把文案搬到 `locale/{en,zh}.json` 的 `meta.*`（宿主真正的元数据入口，`exports` 与 `files` 各加一条），删掉那两个死键，并把窗口值的漂移门禁改到必须匹配「最近 N 次 / last N calls」短语——裸数字版被变异验证证明会漏。
- 0.2.0 — **口径改为最近一次模型调用**：fold 去掉跨调用累加（`open` 累加器、`settledSteps`、`step/start` 跨轮清理、`turn/end` 提交点全部删除，只认 `assistant/message`），状态从 `{open, last}` 塌成 `{last}`，**`stateVersion` 1 → 2**；线载荷形状不变故客户端只改文案。副作用：不可证的调用一律不发布（宁可留着上一个数），且 change feed 不再有多余的 `null` 帧。药丸文字缩短为 `缓存 {percent}%`。装完按运行态判据现查（HANDOFF「安装与实测证据（0.2.0）」第 1、2 条），不确定就重启 Host。
- 0.1.0 — 首版：`turnStats` 投影 + 顶替两颗药丸（轮口径，`turn/end` 定格）。
- 0.1.1 — `@deepseek-ai/dsh-llm` 与 `zod` 改为 **optional peer**（`engines.dsh` 才是运行门槛），与 `dsh-read-img` 同规约。装 0.1.0 时 pnpm 报 `Issues with peer dependencies`：把宿主包写成硬 peer 且精确锁版，会让以后每次宿主升级都报未满足。
