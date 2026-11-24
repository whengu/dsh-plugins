# PLAN v0.4.0 — 窗口档位可在页面上改（N 可调，不持久化）

## 1. 需求原文（用户输入，按时间序）

1. 「看下能不能优化下:是否可以跳转N? 当前默认是5, 能允许我随时改吗?」
2. 「不要配置文件, 就在页面上改 不持久化」
3. 「评估风险 不要冒险上」

拍板（本轮问答）：

- 形式：**预设档位点击切换**（否决"页面输入任意 N"与"客户端自己算"）。
- 上限：**20 条**原始调用。
- 默认值沿用 **5**，档位 = `[1, 3, 5, 10, 20]`。

## 2. 口径

| 项 | 口径 |
| --- | --- |
| 档位集合与默认 | 宿主常量 `WINDOW_PRESETS = [1,3,5,10,20]`、`DEFAULT_WINDOW = 5`、`RECENT_WINDOW = 20`（保留的原始调用条数 = 上限）。客户端持有同值副本，由 `scripts/check.mjs` 钉住两侧一致。 |
| 不足 N | 每个档位各按实际条数算（`slice(-n)`），所以档位永远可点，`windows[n].count` 就是这一档的真实样本量。 |
| 平均口径 | 不变：和之比（`Σtokens/ΣdecodeMs`、`ΣcacheRead/Σbilled`、`Σttft/ttftSteps`），且**全部留在宿主 fold**，客户端零算术。 |
| 生效范围 | N 是浏览器进程内的显示选择，不持久化、不落配置、不进会话日志；刷新页面回到 5。两颗药丸与第三格共享同一个 N。 |
| 空态 | 一条都没结算时仍然不出数值（`view` 返回 `null`），与 0.3.0 一致。 |

## 3. 结构

**持久 state**（v4）：`{ recent: ≤RECENT_WINDOW, published: … | null, openStep }`

- `recent` 的条目 schema 不变，只放宽 `max`；
- `published` = 折叠在**追加时**一次性建好的线格式对象，`view` 直接把它交出去。引用稳定是硬约束（注册表按 `Object.is` 比对 state 与 view，见 `dsh-session-projection/lib/index.js` 的 `drive/advanceCell`），派生对象必须在 fold 里建、不能在 `view` 里建。

**线格式**（`published`）：

```
{ count, decodeMs, decodeTokens, cacheReadTokens, billedInputTokens, ttftMs, ttftSteps,   ← 默认档 DEFAULT_WINDOW 的和，字段与 0.3.0 完全一致
  windows: { "1": {…}, "3": {…}, "5": {…}, "10": {…}, "20": {…} }                        ← 每档各自的和 }
```

顶层保持 0.3.0 的形状是**有意的兼容垫**，不是遗留：宿主半边与浏览器半边的代码代次可能短暂不一致（装完包但页面还没刷新，或反之）。加法格式下两个方向都只退化回"今天的行为"，不会让两颗药丸同时消失。

**第三格**（`id: turn-stats-window`，`priority: -1`，`order: -1`，排在两颗统计药丸左侧）：常驻显示当前档位 `近N次`，点击打开一个 `role="dialog"` 小弹窗，列出全部档位 + 每档当前的真实样本量，选中项标 `aria-current`。它同时是**活性指示**——我们的组件一旦崩，该 cell 静默回落到宿主自己的条目（每 entry 独立错误边界，`dsh-client-ui-renderer/lib/client.js` 的 `SlotErrorBoundary`），"近N次"消失就是可见信号。

弹窗机制照宿主 `DialogPill`：`<button aria-haspopup="dialog" aria-expanded>` + `createPortal(..., document.body)` + Escape/外部 `mousedown` 关闭 + 焦点进面板、关闭归还触发器。定位自己实现（宿主那两套 `useAnchoredPosition` / `useDismissOnOutsidePointer` 在不可 require 的 primitives 包里），实现细节搬本仓库 `dsh-ability-strip/lib/client.js` 的在用版本：向上翻/向下翻转 + 视口夹取 + resize 重定位、IME 组合中不响应 Escape、有 `[role="dialog"][aria-modal]` 在场时让位、捕获阶段 `stopPropagation` 以免 Escape 顺带触发宿主的"打断本轮"。

共享 N 放在 `globalThis` 上本插件自己冠名的一个槽里，**不依赖模块加载器只执行一次工厂**这一未复核假设。

**规划期被推翻的方案**：本文初稿写的是"点一下循环切档"，用户随后要求"在弹窗中控制切换"，遂改为本方案。循环版的好处（零 DOM 新增面）被"五个口径只能一次看见一个"抵掉，弹窗能同时显示每档的实际样本量。

## 4. 为什么 `stateVersion` 必须 3 → 4

- 字段集变了（`totals` → `published`），`stateSchema` 是 `.strict()`；
- 注册表对同一 key 拒绝两个 stateVersion 并存（`register()` 抛）；
- `restore()` 只在 `row.ver === def.stateVersion` 时才 `stateSchema.parse(row.val)`，**这一句没有 try/catch** → 改了字段不 bump 会让会话打开路径直接抛，不是"读到旧数据"那么轻。

代价：ver 不匹配把该 key 的读取地板拉到 0（`restoreFloor`），每个会话**首次冷读**重放整份日志。重放的计算成本按夹具量过：2 万事件 / 2000 次结算（每条 compact stream 300 记录）毫秒级；**读盘与解压那一半未量**。

## 5. 风险与处置

| # | 风险 | 等级 | 处置 |
| --- | --- | --- | --- |
| R1 | bump 后每会话首次冷读全量重放 | 中（一次性） | 计算部分已量；I/O 部分留待装机后开一个大会话实测，不预先声称不卡 |
| R2 | 改字段忘 bump → 会话打开抛 | 高，可完全避免 | 用例把 `TURN_STATS_STATE_VERSION` 与 v3 行形状钉住（v3 行必须过不了 v4 `stateSchema`） |
| R3 | 新旧半边混跑 | 中 | 线格式用加法：顶层字段与 0.3.0 同义；客户端 `windows` 缺失时退回读顶层 |
| R4 | 浏览器半边无法自证（本轮不动浏览器） | 中 | 档位写进药丸文字，兼作活性指示；验收由用户在界面上看，我不代报"已生效" |
| R5 | 三格各自独立 cell，N 需要同步 | 低 | `globalThis` 共享槽 + 订阅 |
| R6 | 偏离官方 `practices.md:22`（可调值放 Config） | 有意偏离 | 用户明文否决配置文件路径；写进 DESIGN 偏离表，含偏离的原句与理由 |
| R7 | 新占一格 dock，未来与宿主 id 相撞 | 低 | id 带插件名前缀 |

## 6. 怎么复量（不写现状快照）

- 单条 `recent` entry 的字节 / 整行 val 字节：读 `<dshHome>/storages/session_projcache/sessions/<会话文件>.json` 的 `record.turnStats.val`，`JSON.stringify` 后量长度。
- 每帧 zod 成本：用真 zod 对 `stateSchema`/`viewSchema` 跑 2000 次取均值。
- 重放的折叠成本：合成日志 `reduce(applyTurnStatsEvent, init())`，按真实比例铺 `assistant/message` 与 300 记录的 compact stream。
- 判"装上去到底生效没"：`node scripts/verify-live.mjs dsh-turn-stats --session <会话 id>`，别用 `ls -t`，别推断"有没有重启"。

## 7. 验收

1. `node --test test/turn-stats.test.mjs test/registry.test.mjs` 全绿，且新增用例覆盖：档位聚合表每档 = 该档 `slice(-n)` 的和、不足 N 取实际、`published` 引用在边界事件上不变、v3 行过不了 v4 `stateSchema`。
2. `node scripts/check.mjs` 通过：三处注册参数齐全、两侧档位常量一致、locale 口径与默认档一致。
3. 仓库闸门 `node scripts/check-all.mjs` PASS（含 README 索引与版本一致性）。
4. 独立评审通过（未参与实现者）。
5. 界面侧（用户看）：第三格出现且显示 `近5次`；点击后数值立刻按新档重算；刷新页面回到 `近5次`。

## 7. 提交自查与声明（产出方＝主 agent 本人，2026-11-24）

### 7.1 自查清单（逐项结论 + 依据，不是打勾）

| 项 | 结论 | 依据 |
|---|---|---|
| 需求四条是否都落地 | 是 | 「随时改」= 第三格 + 弹窗；「不要配置文件」= 未新增 `Config` 字段、`cordis.patch.yml` 相对 0.3.0 零改动（哈希 `D7C21791BBC5B9FF` 未变，git 状态里也不在改动列表）；「不持久化」= 只写 `globalThis` 一个槽，无 fs/无投影回写（`grep` 无 `writeFile`/`localStorage`/`sessionProjections` 客户端写入）；「弹窗中控制」= `role="dialog"` 列档位 |
| 上限与档位口径 | 一致 | `RECENT_WINDOW = 20` = 保留条数 = 可选上限；`WINDOW_PRESETS = [1,3,5,10,20]` ⊆ 上限，用例 `a preset the fold cannot be asked for is not offered` + `check.mjs` 第 7 条双向钉 |
| 不足 N 的处理 | 不补数 | 每档 `slice(-size)`，`count` 如实变小；用例 `every preset is published…` 用 12 条会话同时覆盖 size<n 与 size>n |
| 持久化状态变更是否 bump | 是，4 | `restore()` 对版本相符的行**无 try/catch** 地 `stateSchema.parse`；用例 `both schemas are the boundaries…` 断言 v3 行（字段名 `totals`）过不了 v4 `stateSchema` |
| 引用稳定性 | 保持 | `view` 返回 `state.published`；用例 `boundary-only events…` 断言 `step/start`/`attempt`/`step/end` 后 `Object.is(view, published)` |
| 混合代次（半升级） | 退化不消失 | `aggregateOf`：无 `windows` → 读顶层标量（0.3.0 宿主 + 0.4.0 页面）；有 `windows` 缺键 → 返回 `null` 不冒充别的口径（0.4.0 宿主 + 0.3.0 页面读顶层，仍是 0.3.0 的显示） |
| React hooks 契约 | 未被破坏 | `WindowPill` 五个 hook 全在 `if (stats == null) return null` 之前；`stats` 变化时的 `setOpen(false)` 走 effect，不在渲染里 |
| 自查中发现并修掉的缺陷 | 1 条 | 弹窗开着时切到无结算调用的会话：面板不渲染但 `open` 留在 true → `aria-expanded=true` 指向不存在的 dialog，下次出数还会带旧坐标自己冒出来。修法：`useEffect(… [stats])` 里 `stats == null` 即 `setOpen(false)` |
| 新增门禁是否空过 | 7 条变异全拦下 | `.mut/gates.mjs`（跑完已删）：M10 客户端档位表漂移 / M11 默认档漂移 / M12 cell id 改裸词 / M13 少注册一处 → `check.mjs` 红；M14 每档都按整窗求和 / M15 `view` 现算新对象 / M16 `stateVersion` 退回 3 → 用例红。每条还原后 sha256 与基线逐字节一致（基线 client `2f98eaf806801f60`、turn-stats `184a7575317a8786`） |
| 验证入口是否真跑 | 是 | `node scripts/check.mjs` rc=0；`node test/turn-stats.test.mjs` 27/27；`node test/registry.test.mjs` 3/3；仓库级 `node scripts/check-all.mjs` → RESULT: PASS；`node scripts/verify-live.mjs dsh-turn-stats --session 1de4a5fa…` 如实 FAIL(1)（源码 0.4.0 vs 实装 0.3.0），是工具在起作用 |

### 7.2 提交声明

**零已知阻塞问题。** 本轮自查发现的那一条（`open` 残留）已修，修法与理由记在上一条。

### 7.3 已知非阻塞风险（不藏）

1. **弹窗 DOM 行为零自动化覆盖**：定位翻转、焦点进出、Escape 语义、外部 `mousedown` 关闭全部未经真实浏览器执行。机制与细节分别照宿主 `DialogPill` 与本仓库 `dsh-ability-strip` 在用实现，但那是"照抄"，不是"在这儿验证过"。
2. **Escape 的 `stopPropagation` 与宿主统计弹窗可能互抢**：宿主 `DialogPill` 的 `role="dialog"` 不带 `aria-modal`，我的让位判据只认 `aria-modal`。两者同时打开时 Escape 会被我这侧吃掉一次（实际很难同时打开：我这侧的外部 `mousedown` 会先关掉面板）。
3. **`stateVersion` bump 后每会话首次冷读全量重放**：重放的**计算**部分实测约 2 ms / 2 万事件，**读盘 + zstd 解压**部分未量（最大日志压缩后 25 MB）。
4. **第三格宽度**：`近5次` + 英文 `last 5` 在窄 dock 上的表现未量（dock 是否横向滚动/换行未验证）。
5. **`globalThis` 上多一个全局键** `__dshTurnStatsWindow`：本插件冠名，无第三方共享，但与宿主共存于同一 `globalThis` 是事实。
6. **`react-dom` 进入客户端 `require` 面**：宿主 bundle 自己也 `require("react-dom")`（其 `createPortal` 用法即证据），但本插件此前 `require` 面只有 `react`；若加载器对可解析 id 有白名单，这会在浏览器侧暴露——属于第 1 条同一未验证面。

### 7.4 冻结版本（评审只读此版本；此后任何改动使当轮结论作废）

```
184A7575317A8786  dsh-turn-stats/lib/turn-stats.js
229A5355A16F1844  dsh-turn-stats/lib/index.js
2F98EAF806801F60  dsh-turn-stats/lib/client.js
F701776BE1E157CE  dsh-turn-stats/test/turn-stats.test.mjs
A1B72D7CD97C5315  dsh-turn-stats/test/registry.test.mjs
C36B2C0433A3FEF9  dsh-turn-stats/test/host-packages.mjs
C88CEE156A37CAFE  dsh-turn-stats/scripts/check.mjs
28A1780F6F45D12B  dsh-turn-stats/package.json
D7C21791BBC5B9FF  dsh-turn-stats/cordis.patch.yml
28F1D0E2DE8D06E6  dsh-turn-stats/locale/zh.json
7B768189EAC57901  dsh-turn-stats/locale/en.json
E18C1C2945640BFB  dsh-turn-stats/REQUIREMENTS.md
547DCB0AC205F6B2  dsh-turn-stats/DESIGN.md
C81B5EDAE169B9E2  dsh-turn-stats/README.md
421E18848966F11A  dsh-turn-stats/HANDOFF.md
512F566981AA0144  dsh-turn-stats/PLAN-v0.4.0.md
9E745F90C1944F73  dsh-plugins/README.md（索引行）
```

（sha256 前 16 位，Windows `Get-FileHash`。）

## 8. 评审与定向核查的处置（2026-11-24）

两个互不知情的角色：**独立评审**（只拿需求原文 + 冻结哈希 + 官方规约 + 宿主源码，看不到本文件、我的自检与我的疑点）判定 **PASS，0 阻塞 / 7 非阻塞**；**定向核查**（拿我自己列的 7 条待证假设）逐条证实/证伪。产物：`.mut/review-v0.4.0.md`、`.mut/verify-v0.4.0.md`（gitignore，一次性）。

### 8.1 评审 7 条非阻塞的逐条处置

| # | 内容 | 处置 | 证据 / 落点 |
|---|---|---|---|
| N1 | 门禁对 v4 新增的 `window.*` 文案键静默漏过（写死的四键清单覆盖不到后加的键） | **修** | `check.mjs` 新增 6b：从 `t("…")` 调用点**派生**所需键集，逐键要求 zh/en 都有；`usedKeys.length >= 6` 防门禁自己被掏空。有效性由 **M19** 证明：把 `window.label` 从两侧同时删掉（双语平衡规则因此仍然通过）→ 只有新规则报红 |
| N2 | **第三条未声明偏离**：面板 `box-shadow` 用裸字面色，违反 `practices.md:34`（字面色仅限美术） | **修**（是真违规，不是风格偏好） | 改成宿主 16 个客户端包同款 `var(--dsw-elevation-prominent)`；DESIGN 纪律表新增 `:34` 一行并记下这次违规 |
| N3 | REQUIREMENTS §7.4 第 4 条「恰好两颗」与 §8.4「恰好三个」自相矛盾且未废止 | **修** | §8.4 显式声明覆盖先前所有"恰好两颗"的计数判据；§7.4 第 4 条就地标注作废 |
| N4 | 新客户端 + 旧宿主时第三格标签谎报样本量（五档样本数相同、标记写「近 20 次」画的是 5 次） | **修**（与定向核查 H5 独立命中同一处） | 新增 `shownWindow()`：宿主没算每档时标记只说默认档；弹窗里无样本的档位 `disabled`；两颗药丸也走 `shownWindow`，保证标签与数字同代次 |
| N5 | DESIGN §4 的注册示例带已不存在的 `inject` 字段，且只有两处注册 | **修** | 示例改成与 `apply()` 同形的三处注册，并补上"跨格顺序只看 `order`、`priority` 只决定同格存活"的渲染器出处 |
| N6 | 文档里的 816 B / 3.6 µs 绝对值不可复现（评审同机实测 763 B / 2.85 µs） | **修**，并按文档纪律改成"怎么查 + 怎么判" | REQUIREMENTS §8.1 改为量法 + 量级判定，绝对值删除；同一条改动的口径也写进 HANDOFF 决策 11 |
| N7 | README 第 3 行是现状快照，会被打进 tarball | **修** | 改成"版本以 `package.json` 为准 + 一条现查命令"，不再写当前装了哪一版 |
| — | 评审附带结论「bump 不加额外磁盘读，风险低于文档自述」 | **不接受**，已核掉 | `restoreFloor`（`dsh-session-projection/lib/index.js:346-355`）对版本不符的行取 `need = 0`，读取下界被拉到 seq 0 → 这次冷读读的是整份日志而非 checkpoint 之后的尾巴。评审把 `:423`（行被丢弃且 `baseSeq > 0` 才抛）与 `:424`（无 try/catch 的 parse）两条不同的抛错混成一条；后者才是"不 bump 会抛"的依据，我们的结论成立且已把三个点分开写进 DESIGN 纪律表与 HANDOFF 决策 11 |

### 8.2 定向核查 7 条假设的结论

H1 `require("react-dom")` 可解析、H2 同 key 三处 `useProjection` 安全、H3 第三格不被 dock 裁掉、H4 `order:-1` 排最左（且跨格比较器里没有 priority）、H5 代次错配两方向都不消失（但 (a) 方向有语义降级 → 见 N4，已修）、H6 类名与属性不与宿主样式互染、H7 冷读开销此前确实无实测 → 已量化（解压 564 ms / fold 19.7 ms / 合计 ≈1.35 s，fold 占约 1.5%）。逐条出处落在 **DESIGN §12.6**。

**仍未决**：窄视口下第三格的表现（未做 resize 实测）；弹窗全部 DOM 行为（本轮不动浏览器，只能由用户点一次）；README 里"动态包自动获得负 priority"那句官方说法的反向穷证。

### 8.3 重新冻结（第 2 轮；第 1 轮的哈希见 §7.4，已被下面这组取代）

修完 N1–N7 后重跑：`node --check` ×3 rc=0、fold 27/27、registry 3/3、`check.mjs` rc=0、变异 M10–M18 + M19 全部拦下且逐字节还原、`check-all.mjs` RESULT: PASS。

```
184A7575317A8786  dsh-turn-stats/lib/turn-stats.js
229A5355A16F1844  dsh-turn-stats/lib/index.js
38F4E7C8E5C2AFB8  dsh-turn-stats/lib/client.js
F701776BE1E157CE  dsh-turn-stats/test/turn-stats.test.mjs
A1B72D7CD97C5315  dsh-turn-stats/test/registry.test.mjs
C36B2C0433A3FEF9  dsh-turn-stats/test/host-packages.mjs
B0DD457AC7A74791  dsh-turn-stats/scripts/check.mjs
28A1780F6F45D12B  dsh-turn-stats/package.json
D7C21791BBC5B9FF  dsh-turn-stats/cordis.patch.yml
28F1D0E2DE8D06E6  dsh-turn-stats/locale/zh.json
7B768189EAC57901  dsh-turn-stats/locale/en.json
7AA029331DACBFD3  dsh-turn-stats/REQUIREMENTS.md
90909EB311BA5FB3  dsh-turn-stats/DESIGN.md
A9F68FC64E0777B6  dsh-turn-stats/README.md
F23CBEF2B6D35EC1  dsh-turn-stats/HANDOFF.md
9E745F90C1944F73  dsh-plugins/README.md
```

第 1 轮评审的 PASS 覆盖的是 §7.4 那组哈希；本轮改动全部源于评审与核查自身的发现（N1–N6 是评审提出、N4 与 H5 双向命中），属"按评审意见返工"，因此按流程记为**修复后待复认**：变更集中在 `lib/client.js`（`shownWindow` + `disabled` + token 化阴影）与 `scripts/check.mjs`（6b 派生门禁），宿主 fold 与测试文件一字未动（哈希相同即为证据）。
