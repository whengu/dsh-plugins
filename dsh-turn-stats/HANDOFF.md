# HANDOFF — dsh-turn-stats

给接手的人（或下一次会话里的我）：先读 [REQUIREMENTS.md](REQUIREMENTS.md) → [DESIGN.md](DESIGN.md) → 本文件。DESIGN.md 里有完整证据链，本文件只记「为什么长成这样」和「下一步差什么」。

## 资产地图

| 文件 | 职责 | 改动时要一起看 |
|---|---|---|
| `lib/turn-stats.js` | 纯 fold：`initialTurnStatsState / applyTurnStatsEvent / turnStatsView` + zod 状态/视图/entry schema + `turnStatsProjectionDefinition` + `RECENT_WINDOW`（保留条数=上限）/`DEFAULT_WINDOW`/`WINDOW_PRESETS`。零 I/O、零宿主服务依赖，可在裸 Node 跑。**v4 起 state 是 `{recent[≤20], published, openStep}`；消费 `step/start`、`assistant/attempt`、`assistant/message`、`step/end` 四种事件，其余同引用；`view` 返回 `state.published` 这个引用（不是现算的新对象，原因见 DESIGN §11.2 / §12.2）；每档的和在 fold 里算好，客户端零算术** | `test/turn-stats.test.mjs`；口径来源 `dsh-session-stats/lib/types/projection.js`（`sessionStatsProjectionDefinition.apply`）；引用门控来源 `dsh-session-projection/lib/index.js` 的 `drive()` |
| `lib/index.js` | 宿主半边：把上面那个 definition 注册到 `ctx.sessionProjections`。只 inject `sessionProjections` | 注册返回的是 callable thenable，**必须 `await` 且不要把它 return 出去**（`Invalid effect`） |
| `lib/client.js` | 浏览器半边：lazy-CJS bundle；注册 `turnStats` 双语字典 + 以 `priority: -1` 顶替 `activity`/`usage` 两颗药丸 + 档位弹窗挂在 `activity` 那颗上（0.4.1 起不再自占一格）；内含复制来的 CSS（v3 起含 `sep`，v4 起含 `trigger/panel/title/option/hint`）、图标 symbol 解析、三个格式化函数（tps / 百分比 / **时长**）、宿主的 `reading()` 双读数形状，以及自实现的锚定弹窗（定位 / Escape / 外部点击 / 焦点进出） | 顶替语义的四条运行时事实见 README 表格；弹窗机制与可点药丸的形状照宿主 `StatsPills`（`dsh-client-ui-chat/lib/client.js`：anchor span → `<button type="button" className={css.pill} aria-haspopup="dialog" aria-expanded>`，同一 `.pill` 类同时用于 span 与 button）+ `createPortal(..., document.body)`，DOM 细节照本仓库 `dsh-ability-strip/lib/client.js` 的在用面板；**共享 N 挂 `globalThis` 而不是模块变量**（原因见 DESIGN §12.4）；**两侧档位常量与 locale 窗口口径由 `check.mjs` 第 7 条钉在一起** |
| `scripts/check.mjs` | 包契约静态检查：语法、`package.json` 可解析且 `files`/`exports`/`dsh.*` 与磁盘一致、patch 走 insert 且 id/name 一致、**两处注册都带 priority/order/locale 且 cell id 逐字对得上，另钉"档位入口必须挂在 activity 上 / WindowPanel 必须渲染 / 不许留 `WINDOW_ID` 残留」**、client 不 require Harness 包、双语键集平衡（含带点的引号键）、**两侧 `WINDOW_PRESETS`/`DEFAULT_WINDOW` 常量一致、档位不超上限、locale 文案的「最近 N 次」对 `DEFAULT_WINDOW`、「最多 M 次」对 `RECENT_WINDOW`** | 结构改了要同步改正则——它已经在 `registrations.length === 2` 上防了「正则匹配不到导致空过」（0.4.1 由 3 改 2，改动本身由变异 G4 证明不是空过） |
| `test/turn-stats.test.mjs` | 27 个纯 fold 用例：窗口淘汰、不足 N、**档位表键集与每档各自的和**、加权 vs 均值、TTFT 口径（含 `assistant/attempt` 与 `step/end` 关闭边界）、重复结算去重、时间倒挂、坏数据、**边界事件改状态不改 view 引用**、引用不变性、重放确定性、schema 边界（含拒收 v2/v3 形状、拒收超长 `recent`、拒收多余档位键） | `test/host-packages.mjs` 负责把 `@deepseek-ai/dsh-llm` 与 `zod` 别名到已安装 dsh（插件本身不装依赖） |
| `test/registry.test.mjs` | 3 个**真装配**用例：真 `Context` + 真 `SessionProjectionRegistry`，经 `session/event` 驱动，读 `snapshot()`——即浏览器投影存储走的那条路 | 假 session 只需 `header / inheritedEventCount / seq / snapshotEvents / eventAt`；别名表多带 `@deepseek-ai/cordis`、`@deepseek-ai/dsh-session-projection` |
| `cordis.patch.yml` | `insert` 一行 `id: turn-stats` | **不要**整段重写 `ui-chat` 那行：一条匹配的 patch 覆盖该条目的**全部** config |

## 关键决策（含被推翻的假设）

1. **口径 = 宿主口径，不自造**。`decodeMs`/`decodeTokens` 成对累加、首 token 用宿主导出的 `assistantStreamFirstTokenTime`、缓存分母用三个互斥桶之和。这样本插件的数字和宿主会话级数字放在同一张表里不会互相打脸。
2. **定格在 `turn/end`**（用户选定）。中途不动不是懒，是 `usage` 只在 `assistant/message` 落盘——提前出数只能是猜。
3. **空态显示上一轮**（用户选定）；一轮都没有就两颗都不显示。**没有已完成轮 ≠ 显示 0**。
4. 顶替靠 `priority: -1` + 同 id。设计初稿以为「安装型模块会自动拿负 priority」——**错的**：只有动态注册的包会（`dsh-client-ui-renderer/lib/client.js:771`），安装型走 `_register` 不碰 priority（同文件 `:1603`）。不写 `priority` 的后果不是「不生效」，是**注册时抛错、整个插件不激活**。
5. 曾以为可以只改配置达到目的。查完 `dsh-client-ui-chat` Config 全 5 个字段 + `performanceUsage` 两条分支后确认：不可能，两条分支同一算式。
6. 客户端**不折叠会话事件**：`practices.md:38` 禁止，且浏览器只有分页窗口，窗口级折叠的含义会随滚动/压缩漂移。
7. CSS、格式化函数、图标 symbol 一律「复制 + 自己冠前缀」，不 require primitives（`practices.md:35`）。require 到的组件一旦抛错，整个 cell 崩掉并**静默回落**成宿主旧药丸。
8. **v2：口径从「轮」改成「最近一次模型调用」**（用户 11-11 提出，理由是一轮可能跑很久，等 `turn/end` 等于看不到）。
   - **被推翻的假设**：v1 时我把「轮结束后定格」写成了像是宿主给的限制（DESIGN 旧 §1 表里"更新时机"的措辞）。**它从来只是产品选择**——宿主每次调用结算都会随 `assistant/message` 落一份完整的解码窗口与用量，按调用出数不需要任何新数据源。把这个选择当成限制，白让功能难用了一整版。
   - **改完之后 fold 更小**：`open` 累加器、`settledSteps`、`step/start` 的跨轮清理、`turn/end` 的提交点全部删除，只留「`assistant/message` → 覆盖 `last`」。符合用户"越复杂 bug 越多"的要求。
   - **没有跟着改名的东西是故意的**：插件仍叫 `dsh-turn-stats`、投影 key 仍叫 `turnStats`。改 key 要多出一条迁移与共存路径，收益只有命名好看。看到名字以为是轮口径的人（包括下一次的我）——以 REQUIREMENTS §6 为准。
   - **v2 的 state 只剩 `{last}`**，字段形状与 v1 的 `last` 一致 → 线载荷不变 → 客户端只改文案。但持久 state 字段集变了，**`stateVersion` 必须 1 → 2**（`practices.md:27`）。

9. **v3：口径从「最近一次」改成「最近 5 次的平均」，并加 TTFT**（用户 11-24 提出，选项见 REQUIREMENTS §7）。三条只有实现者会踩的点：
   - **平均必须是和之比**（`Σtokens/ΣdecodeMs`、`ΣcacheRead/Σbilled`）。单次口径下"和之比"与"均值"数值相同，所以 v2 从没暴露过这个分歧；一旦成窗，对百分比取平均就是另一种口径，且客户端算等于违反 `practices.md:38`。用例里专门放了一组"一大一小两次调用"，均值口径下会差出一个数量级。
   - **TTFT 需要 `step/start`，解码窗口不需要**。实测 `assistant/message.data` 无任何 timing 字段，请求开步时刻只在开步事件信封里。于是 fold 第一次有了前置事件——DESIGN §3 那句"不再依赖任何前置事件"自此作废（DESIGN §11.3）。**但解码窗口仍用结算那次尝试自己的首 token**：把被放弃的重试折进来算 tok/s 是错的（退避时间会冒充解码），折进 TTFT 才是对的（那是用户实际等的时间）。一个数字两个基线，用例分开钉。
   - **聚合值固化成 `state.totals`，`view` 只回引用**。注册表先按 state 引用决定要不要算 view、再按 view 引用决定要不要下发；v3 的 `step/start` 会改 state，如果 view 现算新对象，等于每开一步白送一帧 + 一次重绘。变异验证：`view` 改成返回 `{...state.totals}` → fold 与真注册表两处断言同时转红。
   - **代价换向**：v2 的代价是抖（REQUIREMENTS §6.2），v3 的代价是慢半拍（§7.3）。不是"修好了"，是换了取舍，别再翻回去。
10. **v3 顺带确认的宿主事实**（都记在 DESIGN §11.1，附复查方法）：投影 fold 永远从 seq 0 起算，分页不影响它；`stateVersion` 不符 = 该 key 全量重折，从不迁移；`wire.view` 抛错的爆炸半径是整个会话的投影快照。

11. **v4：窗口档位搬到页面上（用户 11-24，REQUIREMENTS §8）**。四条只有实现者会踩的点：
    - **改字段 = 必须 bump，且不是形式**。`dsh-session-projection/lib/index.js:424` 的 `def.stateSchema.parse(row.val)` **没有 try/catch**，而它只在 `row.ver === def.stateVersion` 时执行——所以"改了字段不 bump"不是读到旧数据，是会话打开路径直接抛。别和同一函数里 `:423` 那条抛错混（那条是"行被丢弃且 `baseSeq > 0`"），也别推广到零 I/O 那一级：`viewCheckpoint()` 的同款 parse 是包了 try/catch 的（`:377-382`），坏行只让 key 缺席。
    - **bump 的真实代价是磁盘读，不是本插件的算术**。`restoreFloor`（`:346-355`）对版本不符的行取 `need = 0`，整个读取下界被拉到 seq 0，于是那次冷读读的是整份日志。本机最大会话实测：解压 564 ms / 全量 fold 19.7 ms / 合计 ≈1.35 s，fold 只占约 1.5%，且这是下限。曾有评审意见说"bump 不加额外磁盘读"，与 `restoreFloor` 的这段逻辑不符，已核掉，别照它放宽结论。
    - **线格式用加法不用替换**。顶层七个字段照 0.3.0 原样保留（= 默认档的和），新增 `windows` 表。原因：宿主半边与浏览器半边的代次会短暂不一致（包换了、页面没刷新，或反过来），替换式会让旧客户端读新宿主时 `decodeMs` 缺失、两颗药丸一起消失；加法两个方向都只是退回 0.3.0 的显示。
    - **半升级时宁可少一档，不可错标**。`shownWindow()` + 弹窗里 `disabled`：宿主没算某一档就不给选、标记只说宿主算得出的那一档。原实现"没有 map 就回落到顶层标量"会让标记写着「近 20 次」而画 5 次的数——独立评审与定向核查各自独立命中，属真缺陷，已修（这条也说明"两个互不知情的代理"是有用的，不是仪式）。
    - **档位算术留在宿主**。用户第一反应是"把最近 20 条发下来让页面自己按 N 算"——那等于把 `practices.md:38` 反对的派生计算搬进这个仓库**唯一测不到**的 bundle。宿主每档算一份和、客户端只取键，实测增量在几百字节 / 1 µs 量级（绝对值是快照，量法见 REQUIREMENTS §8.1）。
    - **弹窗的 DOM 半边本轮无法自测**（不动浏览器 + 仓库没有 DOM 测试入口）。机制照宿主 `DialogPill`，DOM 细节（定位翻转、IME 中的 Escape、避让 `aria-modal`、焦点进出与归还）从本仓库 `dsh-ability-strip` 已在跑的实现搬。搬来不等于在这儿也对，验收第 5 条必须用户点。

12. **v4.1：档位入口从 dock 挪回速率药丸（用户 11-24 两条插话，REQUIREMENTS §8.5）**。三点：
    - **"只能选 5 次"不是 bug 是降级，但降级得有话说**。宿主仍是上一代时载荷里没有 `windows` 表，除默认档外全部 `disabled`——规则没错（宁可灰掉也不能把 5 次的数标成「近 20 次」），**灰得什么都不说**才是缺陷，用户直接读成功能坏了。所以灰档自己解释自己（`window.stale`，弹窗底部 + 每个灰行 `title`）。改这类"静默降级"时，判据是：**读者能不能只凭界面知道这是有意的**。
    - **弹窗宿主换了，所以逻辑拆成 `useWindowDialog(visible)` + `WindowPanel`**。关键在 `visible` 参数：速率药丸有两个早退点（没有可用读数就不渲染），弹窗必须跟着宿主一起消失，否则 `aria-expanded="true"` 指向一个不在文档里的 dialog、且宿主回来时面板会在旧坐标自己弹出来。所有 hook 必须仍在早退之前——这条 0.4.0 已经踩过一次，别再犯。
    - **撤销第三格要连带删干净**：`WINDOW_ID` 常量、注册项、`WindowPill` 全部删除，`check.mjs` 反过来钉"不许留残留"（`!/WINDOW_ID|WindowPill/`）并新增两条正向钉桩（触发器必须挂在 `activity` 上、`WindowPanel` 必须在药丸里渲染）——否则"入口静默消失"在这套没有 DOM 测试的架构里毫无信号。四条变异 G1–G4 证明这些断言不是空过的。
## 还差什么

- [x] ~~真注册表是否接受这个 definition~~ —— 已由 `test/registry.test.mjs` 证明（注册不抛、key 在快照里可见、线值过 schema）。
- [x] **已安装并生效**：0.1.0 → 0.1.1（轮口径，见下「安装与实测证据（0.1.x）」）；0.2.0（调用口径，见「安装与实测证据（0.2.0）」）。数值口径全部用服务端 checkpoint 自证，不依赖浏览器。
- [ ] 视觉与文案外观（字号、间距、图标、截断提示）由用户确认。数值口径已用服务端数据自证，见下。
- [x] **v2（0.2.0）实现**：fold 只认 `assistant/message`、去掉 `open`/`settledSteps`/`turn/end` 提交点，`stateVersion` 1→2，客户端只改文案并缩短为 `缓存 {percent}%`（用户要求省状态栏空间，REQUIREMENTS §6.4）。`pnpm check` rc=0、`pnpm test` 18/18。
  **用例有效性做过变异验证**（4 个变异全转红，还原后 md5 与基线一致）：去掉「不可证就不发布」守卫 → 4 红；`stateVersion` 退回 1 → 1 红；`stateSchema` 去掉 `.strict()`（v1 的 `{open,last}` 会被当成 v2 状态静默读走）→ 1 红；去掉时间倒挂夹取 → 1 红。**新增用例里有一条专门拒收 v1 状态形状**，别顺手把 `.strict()` 去掉。
- [x] **v3（0.3.0）实现完成并已装包**。窗口口径 + TTFT，`stateVersion` 2→3，线载荷换成 7 标量窗口和。验证：`node scripts/check.mjs` rc=0（其语法步需允许 spawn，受限沙箱里 `node --check` 会 EPERM，其余断言照常跑）、`node test/turn-stats.test.mjs` 23/23、`node test/registry.test.mjs` 3/3（`node --test` 同样因 spawn 被拦，改进程内跑法）。仓库级 `node scripts/check-all.mjs` → **RESULT: PASS**（四个插件 + README 索引行与实测版本一致）。
- [x] **独立评审 PASS**（未参与实现者盲审，只看需求/冻结哈希/官方约束/宿主源码，未运行被审物）：`blocking_issues` 空、无违规嫌疑；6 条非阻塞项逐条处置记在 PLAN §12.1。**评审查出 2 条注释与代码不符 + 1 条 §6.4 口径落点从未落地**，前两条我已改注释，第三条按用户决定补成 `locale/{en,zh}.json`。
- [x] **变异验证 9 项**（每项还原后哈希与变异前逐字节一致）：M1 去 `.slice(-N)` → 淘汰用例红；M2 `view` 返回新对象 → fold + 真注册表**同时**红；M3 TTFT 按 `count` 计数 → 5 条用例红；M4 客户端文案与 `RECENT_WINDOW` 漂移 → check 红；M6 缺 `exports["./locale/*.json"]` → 红；M7 客户端字典里重现 title → 双断言红；M8 `files` 里 glob 匹配不到文件 → 红；M5a–d 四段元数据文案各改一处 → 全红。**M5 抓出我自己门禁的两个真洞**（先 `title||description` 兜住、后 `includes("5")` 被「不足 5 次」兜住），改成必须匹配窗口短语后五个方向全含，含反向「宿主改 N=6 → 四段一起报」。
- [x] **已装入 profile `web`**（2026-11-24）：`dsh plugin --profile web add ./dist/dsh-turn-stats-0.3.0.tgz` → pnpm 报 `- dsh-turn-stats 0.2.0 / + dsh-turn-stats 0.3.0`，实测 `C:\Users\guwh\.dsh\profiles\web\node_modules\dsh-turn-stats\package.json` = **0.3.0**，包内 8 个文件齐（含 `locale/{en,zh}.json`）；同期三个插件版本未受影响（ability-strip 0.16.3 / read-img 0.1.6 / wait-reminder 0.1.1）。
- [x] **生效性已实测：不需要重启。** 判据是内容派生的、不随时间失效：已装包声明 `stateVersion: 3`，而宿主把注册表里的 `def.stateVersion` 原样写进投影行的 `ver`——**只要某会话的行是 `ver=3`，写出它的一定是已装的这份代码**（0.2.0 声明 2，写不出 3）。所以判定不需要任何时间先后。复现用命令，别抄本文里的数字（会变）：

  ```
  node scripts/verify-live.mjs dsh-turn-stats --session <会话 id>   # 仓库根；退出码 0 一致 / 1 不符 / 2 无从证明
  ```

  归因（当天实测）：GUI 宿主进程创建于 2026-11-23 09:38:08，早于 0.3.0 存在，独占 3080 端口；同机其余 node 进程全是它派生的 `dsh-subprocess-local/lib/runner.js`（跑 pwsh / uvicorn / vite），既不持有 Session 也不写 `session_projcache`；用户确认未重启。库里多数会话仍是 `ver 2` 的行，那是没被重写过的惰性旧行，不是反证。
- [x] **这一轮我在同一条消息里连错三次，形状完全相同：给事实配了解释，而解释没落地。** 记下来防复犯：
  1. 「必须重启，因为 ESM 缓存不失效」——未重启就生效了，那条因果链从没跑过。错源：把 §15.1 引用的官方明文 + 一段读码推断当成了实测。
  2. 「本会话的投影是 `ver=3 seq=123`、`turn=1`」——那是**子 agent 会话**的行（文件名是纯 UUID、一轮十几步、几百个事件）；我自己这个会话是 3.2 万事件、turn 158。认法：**按 turn 量级和事件数认会话，绝不按 mtime 抓**（并行会话一定串台）。
  3. 「安装发生在 13:4x」——脑补。文件系统实测安装落盘 10:49:40、tarball 本身 10:49:30，`ver=3` 的行写在 3 小时后。**凡是「什么时候」，只能出自文件系统或进程表，不能出自我对会话顺序的印象。**
  同一条消息里我还现编了缓存命中率的式子（把已含 `cacheReadTokens` 的 `billedInputTokens` 又加了一遍 cacheRead），把 99.8% 说成 50%。**数字要么来自代码里那个式子（`lib/client.js` 的 `formatCacheHitPercent(cacheReadTokens, billedInputTokens)`），要么来自命令输出，不准在叙述里现算。**
- [x] **仓库新增运行态判据工具 `scripts/verify-live.mjs`**（2026-11-24，起因就是本文件上面那三条误判）：读磁盘给出「源码版本 / profile 实装版本 / 该会话投影行的 `ver`·`seq`·`val`」，退出码 `0` 已证明一致、`1` 不符、`2` 无从证明，并把"证明不了什么"打印在结果里。**已接进 `check-all`**（跑它的 `--self-test`，11 条判定分支用工作区内的夹具覆盖，跑完即删，故 `.gitignore` 收了 `.verify-live-selftest/`）。
  - **它自己抓出过我两个缺陷**，都是手工跑不出来的：① `exec()` 返回 `null` 我按 `!== undefined` 判 → 任何"注册投影但无 `initial*State()`"的插件会让它抛 TypeError；② FAIL 分支的提示写「看下面 mtime」，可那条路径下面什么都没打印 → 改成把两个时间戳打进消息本身。
  - **沙箱事实（实测）**：`check-all` 要派生 `npm`/`git` 子进程，受限沙箱里会 `spawnSync git EPERM` 把四个插件全部假红；`verify-live.mjs` 是零 spawn 的纯 `node:fs`，同环境下照跑。所以"运行态判据"这类工具写成不派生子进程是有实际收益的，不是洁癖。
- [x] **运行期验收（§7.4）已过**：服务端侧判据由 `scripts/verify-live.mjs` 核对（见上条），界面侧由**用户目视确认**——硬刷新后 activity 那颗显示成两个读数（`时长 · 速率`）。注意归因：DOM 那半是用户看到的，不是我测的，我本轮按规则未动浏览器。
- [x] **重启悬案已结（2026-11-24）：不需要重启。** 这条曾按用户 11-11 的裁决"接受重启代价、不再追踪"挂起，但把它当成**事实**用是错的——0.3.0 装完（用户确认未重启）活着的进程立刻写出 `ver 3`，加上 0.2.0 那次，两次实测都与官方明文和代码层推断冲突。结论与归因见上一条与 INSTALL.md §15.1「实测三」。**留在文档里的教训**：官方明文 + 读码推断都不算实测；"用户有没有重启"直接问用户。
- [x] ~~源码比已装的 0.2.0 多了几处注释/文案订正，未发版~~ —— **已过时**：0.3.0 已把这些订正连同窗口口径一起装进 profile `web`，不存在"源码领先已装版本"的状态。留这一条只提醒一件事：**别拿文档里的版本列当实装状态**，要现查——`node scripts/verify-live.mjs dsh-turn-stats`（不给 `--session` 时它只核版本，够用）。
- [x] ~~下期若做实时值，改动点是宿主 fold 增加 `open` 快照下发~~ —— **v2 走了另一条路**：不新增 `open` 下发，而是**取消跨调用求和**，直接发每次调用的结算值，代码反而变少。真·流式实时（接 `agent/assistant-stream`）已明确否决，理由写在 DESIGN §7。
- [ ] **v4（0.4.0）代码完成 + 独立评审 PASS，尚未打包安装**（2026-11-24，REQUIREMENTS §8）。已完成的验证：`node scripts/check.mjs` rc=0、`node test/turn-stats.test.mjs` 27/27、`node test/registry.test.mjs` 3/3（进程内跑法，原因见上）、`node scripts/check-all.mjs` → RESULT: PASS、`node scripts/verify-live.mjs dsh-turn-stats --session <id>` 如实报 **FAIL(1)**（源码 0.4.0 vs 实装 0.3.0）——装完并让某会话重折后应转 0。
  - **变异验证 10 项**（每项还原后 sha256 与基线逐字节一致）：M10 档位表漂移 / M11 默认档漂移 / M12 cell id 改裸词 / M13 少注册一处 / M17–M18 单侧缺文案键 / M14 每档按整窗求和 / M15 `view` 现算新对象 / M16 `stateVersion` 退回 3 → 全部拦下。**M19 专门证明新加的「`t("…")` 调用点派生」门禁不是空过的**：M17/M18 命中的其实是既有双语平衡规则，只有把同一个键从两侧同时删掉（平衡仍通过）才轮到新规则开口。
  - **独立评审（未参与实现者，只拿需求原文 + 冻结哈希 + 官方规约 + 宿主源码，看不到我的自检与疑点）：PASS，0 阻塞 / 7 非阻塞**；另有 7 条我自己的疑点交定向核查逐条证实或证伪（结论落 DESIGN §12.6）。评审与核查各自独立命中的混合代次标注缺陷、以及评审查出的 `practices.md:34` 字面色违规，都已修（修完重跑全套验证 + 重新冻结）。报告在 `.mut/review-v0.4.0.md`、`.mut/verify-v0.4.0.md`（gitignore，一次性产物）。
  - **未做的验证（别当成已做）**：弹窗的 DOM 行为（定位翻转、焦点进出、Escape 语义、外部点击关闭）没有任何自动化覆盖，本轮按用户规则未动浏览器；窄视口下药丸收缩表现未实测（0.4.1 撤销第三格后仍未测）。这两条是放行后仅剩的验证缺口，前者由用户按 README「真机验收」第 5 条点一次。
  - **增量复审（第 2 轮改动，同样不知情于作者与上一轮评审）：PASS，0 阻塞**。11 个文件哈希独立复算全部对得上冻结表，改动落点逐一定位到字节、无夹带，并自己造了 5 条变异复核我的新门禁（M1 两侧同时删 `window.hint` → 只有新门禁报红，证明 N1 的洞真被堵住）。报告 `.mut/rereview-v0.4.0.md`。
  - **一个 mtime 现象的成因（复审要求作者说明，记下来防下次误判）**：`lib/turn-stats.js` 的 mtime 与 `lib/client.js` 同秒，但哈希等于第 1 轮值——是变异脚本 M14/M15/M16 注入后 `writeFileSync` **原字节还原**留下的：内容没变，mtime 变了。**所以核对本插件的改动范围只能看哈希与 `git diff`，mtime 会骗人**（复审也是这么判的）。
  - **复审留下的 6 条非阻塞，全部推迟到 0.4.1，不在装机前重开改动**（每条都会让刚通过的增量复审失效，收益不值这个循环）：① 禁用行 hover 仍高亮，宿主先例是 `:hover:not(:disabled)`（`dsh-client-ui-schedule/lib/client.js:14530`）；② 半升级时弹窗 hint 不解释为什么有灰档；③ `--dsw-elevation-stroke-color` 未跟着重绑（观感，宿主两种先例都有）；④⑤ `check.mjs` 的 6b 只认字面量 `t("…")`，注释里举不存在的键会误报；⑥ 宿主降级且页面不刷新时，读者取不回自己选的档位。复审还建议**把冻结点提交或打 tag**，别让范围核对依赖外部哈希表——这条与"原子提交"一致，装机验证通过后照做。
  - **已装入 profile `web`（2026-11-24 18:57）**：`dsh plugin --profile web add ./dist/dsh-turn-stats-0.4.0.tgz` → pnpm 报 `- dsh-turn-stats 0.3.0 / + dsh-turn-stats 0.4.0`；包内 8 个文件与源码 sha256 逐个一致，落盘后 profile 里的 `lib/client.js` 仍是 `38F4E7C8E5C2AFB8`；同期三个插件版本未受影响（ability-strip 0.16.3 / read-img 0.1.6 / wait-reminder 0.1.1）。
  - **⚠️ 宿主半边尚未证明生效**（同日）：装完整库是 `ver=2` 280 个 / `ver=3` 19 个 / **`ver=4` 0 个**；一个完全产生于安装之后的全新子会话（40 个事件，全在安装后）仍写 `{ver:3, val:{recent,totals,openStep}}`，不可能继承旧行。**这与 0.2.0/0.3.0 两次"未重启即生效"的记录相反**，完整记录与未排除的混淆项（子会话可能复用父 Session 树的 registry，因此未必能代表整个进程的模块代际）在 [INSTALL.md §15.1 实测四](../INSTALL.md#151-重载与重启官方明文决定改完要不要重启)。**别把任何一次经验当规律**：要宿主半边确定生效就重启 Host，不想重启就按 `verify-live` 现查，判据只有 `ver`。
  - **仍待做的两件只有用户能做的事**：① 重启 Host（或界面新开一个顶层会话）后跑 `node scripts/verify-live.mjs dsh-turn-stats --session <会话 id>`，期望 FAIL → PASS；② 浏览器硬刷新后按 README「真机验收」第 5 条点一次弹窗（DOM 行为至今无自动化入口）。
- [x] **v4.1（0.4.1）已评审、已装入 profile `web`（2026-11-24 19:23）**。评审：PASS，0 阻塞 / 4 非阻塞（处置见 [PLAN-v0.4.1.md](PLAN-v0.4.1.md) §7：F1 修、F3 采纳并实现、F2 记为门禁缺口、F4 照做）。装完包内 8 个文件与源码 sha256 逐个一致（`package.json` 由 pnpm 重排排版，字段级比对无差异），其余三个插件未受影响。**运行态判据当场转 PASS**：`ver=4`、`published.windows` 键为 `1,3,5,10,20` 且各档 count 分别 1/3/5/10/20——**没有重启 Host**，故先前"必须重启才生效"的说法作废，完整记录与未归因部分在 [INSTALL.md §15.1 实测五](../INSTALL.md#151-重载与重启官方明文决定改完要不要重启)。**剩一件事**：用户在浏览器硬刷新后按 README「真机验收」第 2、5 条点一次（入口位置变了，且 DOM 行为至今无自动化覆盖）。
- [x] **0.4.2 已实现并装入 profile `web`：状态栏密度与缓存文案**（2026-11-24，REQUIREMENTS §9）。用户要求「尽量压缩空间」「缓存这两个字不用写出来，直接用百分数」：pill 左右内边距 `8px → 4px`，图标/文字 gap 与双读数 sep margin `6px → 4px`，zh/en `cacheHit` 统一为 `{percent}%`。只改浏览器半边；fold、`stateVersion=4`、线格式、窗口弹窗均不变。`scripts/check.mjs` 新增三条 CSS 声明与两条文案模板门禁；`npm run check` rc=0、30/30 测试通过。打包校验 PASS 后经 `plugin_manager install_bundle` 安装 `0.4.2`；当前会话 `verify-live` 退出码 0，checkpoint 为 `ver=4` + `{recent,published,openStep}`。本地隔离渲染 computed style 全部为 `4px`，同内容两颗总宽约 `221.8px → 170.0px`，缓存文本为 `72%`，console 错误为空。GUI 实测受浏览器登录态错误阻断，未伪称已做真机目视验收。
- [ ] **后续候选（原 0.4.2 清单）**（评审与自查留下的，都不是缺陷）：① 灰行 hover 仍高亮，宿主先例 `:hover:not(:disabled)`；② "不持久化"无门禁覆盖（评审 M6 证明注入 `localStorage` 也全绿）——真要钉只能钉"不许出现存储 API 字样"，会误伤将来合法用法，先不做；③ 宿主降级且页面不刷新时取不回自己选的档位；④ `check.mjs` 的文案键门禁只认字面量 `t("…")`。（同日）。两条用户插话的处置：第三格撤销、入口挂回速率药丸；灰档加解释（`window.stale`）。**只动浏览器半边**——fold / `stateVersion=4` / 线格式一字未动，所以装完不需要重启宿主、不需要重折（宿主半边何时生效仍按上一条现查）。已完成验证：`node --check` ×3 rc=0、fold 27/27、registry 3/3、`check.mjs` rc=0、变异 **G1–G4 全部拦下且逐字节还原**（G1 摘掉触发器 / G2 不渲染面板 / G3 留着第三格残留 / G4 少注册一处）、`check-all` PASS。独立评审、0.4.1 打包与安装、运行态 PASS 均已完成；剩用户按 README 真机验收第 2、5 条点一次（入口位置变了，这条必须重点）。对最终实装字节的独立完整评审见下一条。
- [x] **实装字节独立完整评审 PASS（2026-11-24）**：0 条阻塞 / 6 条非阻塞，报告 `.mut/review-shipped.md`，逐项处置见 [PLAN-v0.4.1.md](PLAN-v0.4.1.md) §9。评审对象仍是 `lib/client.js` = `B2DDFB44B63A1723`、`lib/turn-stats.js` = `184A7575317A8786`；源码 10/10 命中冻结表，profile 6 个运行文件逐字节一致，`package.json` 仅打包归一化。六条建议全部推迟到 0.4.2：NB-1 priority 安装路径注释、NB-2 解码窗口分歧注释、NB-3 compact 档决定、NB-4 Escape 让位菜单、NB-5 sprite 首帧时序、NB-6 弹窗样式/焦点环。**本次没有为这些非阻塞项改动运行代码或重打包。** 评审另证明条件化 hook 回归没有任何自动门禁，DOM 行为仍只能由用户按 README 第 2、5 条验收；普通刷新即可拿到内容派生 `rev` 的新客户端清单，README/HANDOFF 中残留的「硬刷新」是保守旧措辞，统一在 0.4.2 纠偏。

## 回滚

```bash
# plugin_manager: action=remove_bundle, target=dsh-turn-stats   # 宿主重启 + 硬刷新后回到宿主原药丸
```

`dist/` 里的 tarball 不可改动，只追加新版本。

## 本目录之外的相关事实

- 打包安装纪律（tarball only、`dist/` 只追加、重载与重启）：仓库根 [INSTALL.md](../INSTALL.md)。
- 官方插件规约：`official-plugins` 技能的 `references/practices.md`（禁 require 客户端包、客户端不折事件、patch 整条覆盖等）。
- 顺带发现：`dsh-ability-strip` 的 `pnpm check` 偶发 FAIL（同代码连跑两次又 PASS）。不是本插件引入的，11-11 复查 13 次全 PASS 无法复现，见下「已知遗留」。

## 安装与实测证据（0.1.x）

安装走官方入口，不手写 profile 的 `package.json` / `cordis.patch.yml`：

```bash
install -m 644 dist/dsh-turn-stats-<版本>.tgz /plugins/dist/     # 持久 bind mount，包只追加
# plugin_manager: action=install_bundle, target=file:/plugins/dist/dsh-turn-stats-<版本>.tgz
```

`install_bundle` 三次返回均为 `application: "applied"`、`warnings: []`、**没有 `restart-required`** —— 与官方明文一致：*安装新 bundle 可经 HMR 激活；替换已安装的包才需要重启换新 JS 代际*。

### 宿主半边确实活着（非视觉、可复跑）

投影 checkpoint 会把每个 key 的 `(ver, seq, val)` 落盘，直接读它就能证明注册与 fold 发生在**真宿主**上，不必碰浏览器：

```bash
cd /data/storages/session_projcache/sessions && python3 -c "
import json,glob
d=json.load(open('<该会话的>.json'))
f=[]
def w(o):
    if isinstance(o,dict):
        for k,v in o.items():
            f.append(v) if k=='turnStats' and isinstance(v,dict) and 'val' in v else w(v)
    elif isinstance(o,list): [w(v) for v in o]
w(d); print(f)"
```

0.1.0 装好后立刻在该目录看到 `turnStats` 的 checkpoint（`ver: 1`，`open` 落在当时正在跑的那一轮），证明 HMR 已激活。

### 口径正确性的逐字对表

原始 durable log（`session.v4.jsonl.zstd`，`zstd -dc` 后按 `assistant/message` 的 `usage` 按轮求和）对 turn 33：

> ⚠️ **这套按轮求和的对表法只适用于 0.1.x**。v2 起投影发的是**单次调用**的值，核对对象换成**那一个 `assistant/message` 事件自己带的量**（同一事件里的解码窗口与 `usage`），不要再按轮求和——那是被废弃的口径，按它比会得出「插件少算了」的假结论。

| 量 | log 求和 | 本插件 checkpoint 的 `last`（turn 33） |
|---|---|---|
| 计费输入 | 850,598 | 850,598 |
| 缓存读 | 0 | 0 |
| 输出 | 2,989 | 2,989 |

> 途中一次**误判被数据推翻**：见 turn 33 的 `cacheReadTokens=0` 而宿主 `tokenUsage.totals.cacheReadTokens=80,456,192`，一度判定自己的 fold 漏了缓存桶。按轮求和后证实：80M 全部来自更早轮次（turn 31 有 137,088），turn 32–34 该 provider 确实没上报缓存读。**结论：缓存桶只在部分消息上出现，本轮无上报时显示 0% 与宿主会话口径同源**，不是丢数。

### 已知遗留（都不是本插件引入；11-11 已全部定位，前两条已处置）

- `install_bundle` 每次报 `[WARN] Issues with peer dependencies found`：**已定位**，11-11 在 profile 依赖清单的**隔离副本**里复现（`pnpm install --lockfile-only --ignore-scripts`，不碰真 profile）后用 `pnpm peers check` 点名：`@deepseek-ai/dsh-web-search-exa`、`dsh-context`、`dshmarket`、`@nonamelego/dsh-catppuccin` 四家报缺失，**本包出现 0 次**。属"运行时由宿主提供"的 peer 在依赖树里天然不可见，无需处理。
- `dsh --dump-config` 报 `entry "ability-strip" not found`：**已消失**。当时 `dsh-ability-strip` 包未启用，patch 层没进树而 patch 里引用了其条目 id。11-11 又发现同一文件里遗留 `- id: ability-strip / disabled: true`（条目级二次关闭，GUI 的开关只动包层、不会清理它），已按 `config-change-protocol` 删除并现查确认启用。
- `dsh-ability-strip` 的 `pnpm check` 偶发 FAIL：11-11 连跑 **13 次全 PASS**，无法复现。**教训在我这边**：第一次 FAIL 时我只 `tail -8`，把失败的脚本名与断言文本丢掉了，所以现在无从归因。下次遇到同类一次性的 check 失败，**先留全量输出再重跑**。

## 安装与实测证据（0.2.0）

```bash
# 打包产物自检（files 清单以包为准，不是以工作区为准）
tar xOf dist/dsh-turn-stats-0.2.0.tgz package/lib/turn-stats.js | grep -c "TURN_STATS_STATE_VERSION = 2"
tar xOf dist/dsh-turn-stats-0.2.0.tgz package/lib/client.js | grep 'cacheHit:'
install -m 644 dist/dsh-turn-stats-0.2.0.tgz /plugins/dist/    # 只追加，sha256 与仓库产物一致
# plugin_manager: action=install_bundle, target=file:/plugins/dist/dsh-turn-stats-0.2.0.tgz
```

读运行态只有一条路，且**必须按会话 id 钉死文件**：

```bash
python3 -c "
import json
d=json.load(open('/data/storages/session_projcache/sessions/<该会话的id>.json'))
out=[]
def w(o):
    if isinstance(o,dict):
        for k,v in o.items():
            out.append(v) if k=='turnStats' and isinstance(v,dict) and 'val' in v else w(v)
    elif isinstance(o,list): [w(v) for v in o]
w(d); print([(v['ver'], v['seq'], v['val']) for v in out])"
```

1. **跑的是 v2**：同一个 checkpoint 文件从 0.1.x 时代的 `ver 1` + `{open,last}` 变成 `ver 2` + `{last}`。旧行被替换而不是被静默沿用——`stateVersion` 与 `.strict()` 那两层守卫在真宿主上是起作用的。
2. **重启是否必需：当前未归因，保守下限仍是重启。** 观察到"未重启即生效"：`install_bundle` 返回 `applied` 后，在未重启的进程里（`ps` 显示 dsh `etimes 973`，远早于安装；容器内只有一个 node 进程、无 worker）读到的就是 `ver 2`。**但反证同样硬**：`cordis-plugin-loader` 用裸 `import(name)`、无 cache-busting（`/opt/conda/lib/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/cordis-plugin-loader/lib/index.js:342-349`），且 `node_modules/dsh-turn-stats` 是真实目录、不是版本化软链（换版本不换路径），按此不可能拿到新代际；仓库 INSTALL.md §15.1 还记着 11-09 一次"新路由 404 = 宿主仍是旧代际"。**两条都是实测，谁也没被解释掉**，所以本仓库的操作口径不变（照 §15.1 重启）。**11-11 已裁决：不做这个实验，用户接受每次重启的代价；本条只留档备查，见 REQUIREMENTS §6.5。**能确定的一件事：**判生效要用运行态形状，别拿文件差异当结论**。工作区笔记同步记在 `/workspace/deepseek-harness/default-workspace/notes/config/quick-facts.md`。
3. **§6.3 验收通过（同轮内就刷新）**：同一轮 `turn 43` 内两次读取，`seq 5829 → 5836`、值 `7051ms / 1396 tok → 3728ms / 921 tok`。轮还没结束，数值已经属于本轮并随每次调用改写——0.1.x 的 `turn/end` 提交点做不到，也不允许做到。
4. **踩过的取数坑**：`ls -t` 取最新 checkpoint 会抓到**并行会话**的文件（本 profile 同时有多个会话在写）。当时表现为"轮号从 42 跳到 72"，看着像 fold 坏了，其实是读错文件。判据：先固定会话 id，再看 `seq` 是否单调。
  - **已装 tarball 里那份 README 是旧文案（已知的、无运行影响）**：`dist/dsh-turn-stats-0.4.0.tgz` 打包早于一次 README 措辞订正，而本仓库规约是**已发布 tarball 不得改动、只追加新版本**（profile lockfile 记它的 sha512）。所以 profile 里那份 `README.md` 还写着"待安装"，源码里的是对的，下一次发版自然带走。别为此重打 0.4.0 覆盖 tarball。
