# PLAN v0.4.1 — 档位入口挪出 dock（不新增状态栏格子）

## 1. 需求（用户 2026-11-24 插话，逐字）

「不要再状态栏加东西 空间不够! 改下」

追问后的选择（选项工具，用户选定）：弹窗入口 **挂在现有速率药丸上**——点速率那颗弹出档位窗；备选「收成纯图标档」被搁置，因为它严格说仍是新增一格。

不变的部分：不进配置文件、不持久化、仍在弹窗里选档、宿主算每档的和、默认 5。

用户第二次插话（同日，逐字）：「而且当前也不对啊 只能选5次, 其他的根本无法选择」

**这条不是新需求，是 0.4.0 那条降级规则在真界面上的样子**：宿主半边当时还没生效（全库 `ver=4` 为 0，安装后新建的子会话仍写 `ver=3` + `{recent,totals,openStep}`），线载荷里没有 `windows` 表 → 1/3/10/20 三档宿主算不出来 → `aggregateOf` 返回 `null` → 弹窗里那些行 `disabled`。**宿主生效（重启 Host）后五档就都能选**，这条判据现查：`node scripts/verify-live.mjs dsh-turn-stats --session <会话 id>`。

但"看起来像坏了"是真缺陷，上一轮复审的非阻塞 ② 正好命中它，本轮一并做：

- 灰档要**自己解释自己**：弹窗底部的 hint 在检测到宿主没下发每档的和时，改成说明这一句（新键 `window.stale`），而不是继续显示"刷新页面回到 5 次"那种与灰档无关的话。每个灰行自己也带同一个 `title`，鼠标停上去能明白。
- 仍然**不**让页面自己按 N 求和：那是 `practices.md:38` 反对、且用户在 §8 就否决过的路线（"客户端自己算"）。数据不在载荷里，缺就是缺。

## 2. 改动边界

**只动浏览器半边**（`lib/client.js`）+ 门禁 + 文档。宿主 fold、`stateVersion`（仍 4）、线格式、投影 key 一字不动 → 不需要重折、不需要重启宿主，装包 + 浏览器硬刷新即可。

- 删第三处 `slots.register`（`turn-stats-window`）与 `WINDOW_ID`；`apply()` 回到 2 处注册。
- `Pill` 加"触发器形态"：传入 `onClick` 时内层元素渲染成 `<button type="button">`，带 `aria-haspopup="dialog"` / `aria-expanded`，并**停用**原来的"截断才给 tooltip"逻辑，改成常驻 `title` 写明可点（一个没人发现的动作等于不存在）。不传 `onClick` 时行为与 0.4.0 逐字相同 → `usage` 那颗零影响。
- `WindowPill` 拆成 `useWindowDialog()`（定位 / Escape / 外部 mousedown / 焦点进出 / 值变空即关，四个 effect 原样搬）+ `WindowPanel`（弹窗内容原样搬），由 `ActivityPill` 持有。**effect 内容不改**，改的只是宿主组件。

## 3. 被这条改变的两条既有设计结论

| 0.4.0 的结论 | 0.4.1 现状 |
|---|---|
| 窗口值常驻可见，同时充当**活性指示**（我们崩了标记消失 = 可见信号） | 常驻可见没了。活性只能靠数字本身判断（崩了会静默回落成宿主整会话口径的数值），信号明显变弱——这是用户"空间不够"裁决的直接代价，不是遗漏 |
| 两颗药丸恒定静态 plain pill、不建 dialog（DESIGN §4） | `activity` 那颗现在是可点开的按钮；`usage` 那颗不变。DESIGN §4 与 §12.5 的对应行已改写 |

顺带一条小的：`activity` 药丸的"文字被截断才显示全文 tooltip"改为常驻的窗口说明 tooltip（两者互斥，选动作可见性优先）。

## 4. 风险与验证

- 风险最高的一处是 hooks 顺序：`ActivityPill` 里 `agg === null` 的早退必须在所有 hook 之后，且早退发生时要把弹窗关掉（否则 `aria-expanded` 指向不存在的 dialog）。沿用 0.4.0 已踩过一遍的写法。
- 弹窗内容与定位代码是从已评审通过的版本整段搬移，不重写。
- 门禁：注册数 3 → 2、`WINDOW_ID` 的 cell id 钉桩随之删除（其余 id 钉桩保留）；变异 M13 的锚点跟着换成"少注册一处"。
- 门禁全绿 + 变异全拦之后照 0.4.0 的规矩送独立评审，PASS 才打包。
- **DOM 行为依旧无法自测**（不动浏览器 + 无 DOM 测试入口），验收仍要用户在界面上点。

## 5. 验证记录（2026-11-24，改完即跑）

| 项 | 命令（工作目录 `dsh-plugins/dsh-turn-stats`，除注明外） | 结果 |
|---|---|---|
| 语法 | `node --check lib/client.js` / `lib/turn-stats.js` / `scripts/check.mjs` | rc=0 / 0 / 0 |
| fold 用例 | `node test/turn-stats.test.mjs` | 27 pass / 0 fail（宿主半边未改，理应不变；变了就是改错了） |
| 真注册表集成 | `node test/registry.test.mjs` | 3 pass / 0 fail |
| 包契约 | `node scripts/check.mjs` | rc=0，成功行含「两处注册参数与 cell id、档位入口挂在速率药丸上」 |
| 变异（新门禁非空过） | `node ../.mut/gates4.mjs` | G1 摘掉触发器 / G2 不渲染弹窗 / G3 留着 `WINDOW_ID` 残留 / G4 少注册一处 → **全部退出码 1 且原因正确**，还原后 sha256 逐字节一致，基线复跑 rc=0 |
| 仓库级 | `node scripts/check-all.mjs`（在 `d-plugins` 根） | RESULT: PASS（含 README 索引源码 0.4.1 / 实装 0.4.0 对表） |

**未验证**：弹窗与触发器的全部 DOM 行为（点击、定位、焦点、Escape、`disabled` 实渲染）——本仓库没有 DOM 测试入口，本轮按用户规则不动浏览器；入口位置变了，README 真机验收第 2、5 条**必须**由用户重点一次。

## 6. 冻结哈希（评审所见字节；文档 PLAN 本身不在评审集内）

```
184A7575317A8786  dsh-turn-stats/lib/turn-stats.js      ← 与 0.4.0 相同（宿主半边未动）
229A5355A16F1844  dsh-turn-stats/lib/index.js           ← 与 0.4.0 相同
FC262A4D12444815  dsh-turn-stats/lib/client.js          ← 本轮主改动
F701776BE1E157CE  dsh-turn-stats/test/turn-stats.test.mjs
A1B72D7CD97C5315  dsh-turn-stats/test/registry.test.mjs
C36B2C0433A3FEF9  dsh-turn-stats/test/host-packages.mjs
FDC864DDA7A89F68  dsh-turn-stats/scripts/check.mjs      ← 注册数 3→2、新增三条钉桩
850F0BAC9A133D05  dsh-turn-stats/package.json           ← version 0.4.1
D7C21791BBC5B9FF  dsh-turn-stats/cordis.patch.yml
FD09C129457461D1  dsh-turn-stats/locale/zh.json         ← meta 措辞跟入口位置走
38EAE97D199551CF  dsh-turn-stats/locale/en.json
48EC6309F71B60AA  dsh-turn-stats/REQUIREMENTS.md        ← §8.5
31C24F5504AF2B6E  dsh-turn-stats/DESIGN.md              ← §4 / §12.3 / §12.4 改写
8AD2C08911AF80F7  dsh-turn-stats/README.md
85FC1FB443ED50C9  dsh-turn-stats/HANDOFF.md             ← 决策 12
C986D3BE09D6C417  dsh-plugins/README.md
```

## 7. 评审处置与第 2 轮冻结（2026-11-24）

**独立评审（只拿需求原文 + 两轮冻结哈希 + 官方规约 + 宿主源码，看不到本文件与我的自查）：PASS，0 阻塞 / 4 非阻塞。** 评审还独立设计了范围界定方法（0.4.0 tarball 解出的字节 diff + mtime 以打包时刻为界），结论与我声称的改动范围一致，并自己做变异（M1–M5 拦下，**M6 未拦下**——见 F2）。

| # | 内容 | 处置 |
|---|---|---|
| F1 | 撤第三格的清扫漏了旧段落：**`lib/client.js` 模块头注释（随包安装）仍写"第三格是本插件自己的 cell"**；REQUIREMENTS §8.4 的验收清单仍要求"恰好三个"，而 §8.4 又把正确判据指向它 → 自相矛盾，照它验收会误判"没装上"。另 DESIGN/HANDOFF 若干同源措辞 | **修**。`client.js` 头注释重写为 0.4.1 的真实形状，并附宿主 `StatsPills` 同形证据。**顺带查出另一处更严重的假话**：头注释原文写"渲染器按 priority 升序再按 order 排序"，实际比较器是 `[...rows].sort((a, b) => a.order - b.order)`，`priority` 不参与跨格排序——已改。§7.4 第 4 条与 §8.4 的计数判据统一回"恰好两个"，验收清单补第 6 条（灰档必须自带解释）。全仓 sweep 后剩余的 `turn-stats-window` 命中都是历史版本记录或反向门禁本身 |
| F2 | 变异 M6 证明**"不持久化"这条需求没有任何门禁覆盖**（注入 `localStorage` 读写，门禁全绿） | **记为已知缺口**，不改本轮。这是静态门禁的固有边界：`不持久化` 是可观察行为（刷新回默认），不是能在源码里钉死的形状；真判据是 README 真机验收第 5 条。要上门禁只能钉"不许出现 `localStorage`/`sessionStorage`/`document.cookie` 字样"，那会误伤将来的合法用法——记 0.4.2 候选，别现在拍脑袋加 |
| F3 | 速率那颗让掉的"截断才给全文 tooltip"可以零成本要回 | **采纳并已实现**：hover 时测量，未截断 `title` 只写动作，截断时 `完整读数｜动作`。理由不只是成本——用户的 dock 已经窄到嫌挤，截断本就常发生，白让掉不成立 |
| F4 | 装完必须现查宿主半边；五档全亮要宿主生效，`verify-live` 仍 FAIL 就重启 Host | **照做**，且已写进 §8.5 与 README 的验收判据 |

**第 2 轮改动的评审覆盖，如实说**：F1 的注释与文档改动不影响代码路径（新增文案都在模块头块注释内，机械核对：两处新文案的字符偏移均 < 头注释结束位置）。**F3 是评审 PASS 之后新加的 6 行 hover 逻辑，评审没有覆盖它**——它落在本仓库唯一测不到的那一半，我按影响面判断没有为它再走一轮独立评审（不是公共接口/数据结构/构建配置，且宿主在同一颗上有同形先例），改为：分支逻辑走查 + 门禁与变异全重跑 + 把它列进真机验收，由用户那一次点击覆盖。这是选择，不是遗漏。

## 8. 冻结哈希（第 2 轮，取代 §6）

```
184A7575317A8786  dsh-turn-stats/lib/turn-stats.js
229A5355A16F1844  dsh-turn-stats/lib/index.js
B2DDFB44B63A1723  dsh-turn-stats/lib/client.js      ← 含 F1 注释重写 + F3 tooltip 合并
F701776BE1E157CE  dsh-turn-stats/test/turn-stats.test.mjs
A1B72D7CD97C5315  dsh-turn-stats/test/registry.test.mjs
C36B2C0433A3FEF9  dsh-turn-stats/test/host-packages.mjs
FDC864DDA7A89F68  dsh-turn-stats/scripts/check.mjs
850F0BAC9A133D05  dsh-turn-stats/package.json
D7C21791BBC5B9FF  dsh-turn-stats/cordis.patch.yml
FD09C129457461D1  dsh-turn-stats/locale/zh.json
38EAE97D199551CF  dsh-turn-stats/locale/en.json
182982FBF0E2A3EF  dsh-turn-stats/REQUIREMENTS.md
28371BBC59B56299  dsh-turn-stats/DESIGN.md
8EAE70DC4BBFE87D  dsh-turn-stats/README.md
36F887D7F7D1DD07  dsh-turn-stats/HANDOFF.md
C986D3BE09D6C417  dsh-plugins/README.md
```

第 2 轮重跑：`node --check` rc=0、`check.mjs` rc=0、fold 27/27、registry 3/3、变异 G1–G4 全部拦下且逐字节还原、`check-all` RESULT: PASS。

## 9. 实装字节独立完整评审（2026-11-24）

**结论：PASS，0 条阻塞项 / 6 条非阻塞建议。** 本轮评审没有引用旧报告，只拿需求原文、§8 的冻结哈希、官方规约与宿主源码，对源码树和 profile 实装副本做完整评审。报告在仓库根 `.mut/review-shipped.md`（gitignore 一次性产物）。

评审对象与 §8 一致：`lib/client.js` = `B2DDFB44B63A1723`、`lib/turn-stats.js` = `184A7575317A8786`。评审独立复核：源码 10/10 命中冻结表；profile 的 6 个运行文件逐字节一致，`package.json` 仅打包归一化、JSON 语义相同；测试与门禁脚本按 `files` 白名单不发布。主 agent 在提交前又独立重跑了同一组哈希核对，结果相同。

主 agent 的提交前复验（工作目录 `dsh-plugins/dsh-turn-stats`，仓库级命令在 `dsh-plugins`）：

- `node --check lib/client.js` / `lib/turn-stats.js` / `scripts/check.mjs`：全部 rc=0；
- `node scripts/check.mjs`：rc=0；
- `node test/turn-stats.test.mjs`：27 pass / 0 fail；
- `node test/registry.test.mjs`：3 pass / 0 fail；
- `node scripts/check-all.mjs`：`RESULT: PASS`；
- `node scripts/verify-live.mjs dsh-turn-stats --session <被审会话 id>`：`RESULT: PASS`，该行 `ver=4`，`published.windows` 齐 `1/3/5/10/20`。

### 9.1 六条非阻塞建议的处置

| # | 内容 | 本次处置 |
|---|---|---|
| NB-1 | `client.js` 头部关于 `priority: -1`「不带就不激活」的安装路径说明与宿主 runner 相反：profile bundle 走 `guardedSlots`，runner 会无条件分配负 priority；`-1` 只在静态组合时是保险 | **推迟到 0.4.2，只改注释/门禁报错文案，不改行为。** 同源说法还在 `scripts/check.mjs`、`DESIGN.md`、`HANDOFF.md`，届时一起纠偏 |
| NB-2 | `turn-stats.js` 头部「与宿主逐字段一致、不会分歧」掩盖了有意的解码窗口分歧：本插件用结算 attempt 自己的首 token，宿主用 step 最早的 first token | **推迟到 0.4.2，只补头部例外说明，不改行为。** 重试时排除退避等待是有意口径 |
| NB-3 | 未跟随宿主的 compact 档，紧凑模式仍显两项 | **推迟。** 展示 TTFT 是立身之本；0.4.2 先把「紧凑档不降级」写成明确决定 |
| NB-4 | Escape 让位判据只认 `[role="dialog"][aria-modal]`，未包含宿主也用的 `[role="menu"]` | **推迟为行为候选。** 改动会触及交互，必须重新评审与真机验收 |
| NB-5 | `symbolIdOf` 在 render 中读 DOM；sprite 晚挂载时可能静默缺图标 | **推迟。** 当前宿主 sprite 存在且 id 规则正确；改动要重新评估首帧时序 |
| NB-6 | 弹窗底框样式与宿主统计弹窗不同，聚焦目标 `outline:none` | **推迟为观感/可访问性候选。** 当前是更紧凑的自选面板，不影响功能正确性 |

### 9.2 必须保留的验证边界

- 评审的变异 D 证明：把 `useWindowDialog` 移到早退 `return` 之后，`node --check` 与 `check.mjs` **全绿**。当前字节的 hooks 顺序正确，但这类条件化 hook 回归没有自动门禁，只能靠代码审查与界面验收守住。
- 全部 DOM/hover/点击/焦点/Escape 行为仍未验证；本仓库无 DOM 测试入口，本轮按用户规则不动浏览器。README 真机验收第 2、5 条仍必须由用户完成。
- `ver=4` 与 `windows` 只证明**宿主半边**这一代在跑，不证明浏览器标签页加载的是哪一代客户端 bundle。

### 9.3 文档旧判据的替代关系

本节不修改运行代码，也不重打包。§1 / §2 中「重启 Host 后五档可选」与「浏览器硬刷新」的旧措辞，以 [INSTALL.md §15.1 实测五与机制补充](../INSTALL.md#151-重载与重启官方明文决定改完要不要重启) 为准：0.4.1 装机后未重启即出现 `ver=4`；客户端 bundle URL 自带内容派生的 `rev`，普通页面刷新即可拿到新清单。README 中「三处注册」是 0.4.0 遗留口径，当前门禁与运行代码均为两处。上述文档纠偏与 NB-1 / NB-2 的注释修正统一留到 0.4.2，避免让本次已评审、已安装的字节失去对应关系。
