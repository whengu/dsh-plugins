# 设计稿：read_img 常驻化（代码常量开关，2026-12-14）

> 背景：0.1.13 让 `read_img` 在能力路由按步隐藏。2026-12-14 用户改判：原生 `read_image` 声明无法隐藏（v3 已多重证实），我方工具也不必隐藏，直接与官方工具一起常驻；加一个代码常量开关控制该选择，允许不隐藏（用户原话：常量开关「允许不隐藏」，且默认不要隐藏）。
> 本稿须经独立评审通过后才可实现；实现后代码须再经独立评审。0.1.13 的 `read_image` 执行守卫不变。

## 1. 目标与非目标

目标：
- `read_img` 默认常驻：所有路由、每一步都出现在声明中且可分发（与原生 `read_image` 同形态）；
- 代码常量开关可切回 0.1.13 的「能力路由隐藏」行为，切换只改常量值、不动结构、不走配置面；
- 守卫配合关系简化且不落空：守卫 deny 文案指向的 `read_img` 恒在场（三态全成立）。

非目标：不改 `read_image` 守卫任何判定；不改 `read_img` 执行链路；不把开关放进 profile 配置文件（代码常量，用户既有规则：不耦合 dsh 配置文件）。

## 2. 依据（承既有评审已核证据，不重复取证）

1. 原生声明不可隐藏、执行门为唯一可靠层：DESIGN-…-capability-hide.md v3 §2.4/§2.5/§2.10 与 design-review/code-review 结论。
2. `when` 按步缝与 resolver 语义：contracts.d.ts:101-119、dsh-tools/lib/index.js:542-558（见 DESIGN-…-readimg-visibility.md §2，已独立复核）。
3. 注册时传 `{ when }` 存储：dsh-tools/lib/index.js:441-444，0.1.13 已实装并测试。

## 3. 设计

### 3.1 代码常量与默认行为

- 在 `lib/index.js` 的 `registerReadImg` 定义附近导出冻结常量（风格同 wait-reminder 的 `SWITCHES` 先例）：
  ```js
  export const READ_IMG_VISIBILITY = Object.freeze({ hideOnCapable: false });
  ```
  注释写明：`false` = 常驻（当前用户决定）；改 `true` = 恢复 0.1.13 能力路由隐藏。改常量须重新打包安装（宿主 JS 变更需重启 Host），与本插件一切代码常量同寿。
- `registerReadImg` 签名增第四参 `visibility = READ_IMG_VISIBILITY`（测试接缝，沿 `installToolHider` 的 opts 先例）；`apply()` 装配不传该参、吃默认值。
- `when` 逻辑改动仅一处前置短路：`visibility.hideOnCapable !== true` 时直接返回 `true`（不查能力、不记任何状态）。开关为 `true` 时走 0.1.13 原逻辑逐字不变。选择保留 `when` 结构（而非删除注册条件）正是为使开关切换零结构变更。

### 3.2 随默认行为变化的连带项

- 描述文案复核：现描述「Use this when the chat model cannot view images itself …」为条件表述，常驻后在能力路由亦成立（句首条件自限），**不改**。头注释同理（0.1.13 已改条件式）。
- 能力查询成本：默认路径下 `when` 不再每步查询（短路），0.1.13 的每步成本前提（visibility §4）自动消解；守卫侧查询不变（仅被门控工具调用时）。

### 3.3 配合表（默认态）

| 路由态 | `read_img` | `read_image` |
|---|---|---|
| capable | 常驻可见 | 可见、可执行 |
| text-only | 常驻可见 | 可见、执行被守卫拒绝并指向 `read_img` |
| unknown | 常驻可见 | 可见、执行被守卫拒绝（未知态+warn），指向 `read_img` |

两工具常驻并存是用户明示取舍；模型在能力路由选哪条由其描述与上下文决定，不在插件控制面。

## 4. 失败模式与处置

| 情形 | 处置 |
|---|---|
| 开关 false（默认） | `when` 恒 true；查询层故障面整体绕开（能力查询坏掉也不影响 `read_img` 在场） |
| 开关 true | 完全回到 0.1.13 行为与测试基线（含 race 超时、永不 reject、C1 getter） |
| `visibility` 入参畸形（测试/未来调用方） | 非 `hideOnCapable === true` 一律按常驻（安全侧：显示工具） |
| 守卫侧 | 不变 |

## 5. 测试计划

- 默认常驻：`registerReadImg` 不传第四参时，capable-selected 的 `when` 返回 `true`（与 0.1.13 旧断言相反，须改写该期望并注明本设计引用）；text/unknown 仍 `true`。
- 开关接缝：传 `{ hideOnCapable: true }` 时旧行为全套复现（capable→false、其余→true、超时→true、真实 ctx 形状→false）——0.1.13 既有 visibility 用例改走此接缝，断言不放宽。
- 描述断言不变（无旧假断言句）。守卫 23 例、plugin 其余用例原样全绿；全套件 + 逐文件 `node --check`；check.mjs EPERM 代偿记录。

## 6. 发布与验证

- 版本 **0.1.14**（0.1.13 已装入且版本号/字节停用，dist 内 tarball 不覆盖）。
- 安装：`install_bundle` 0.1.14（需用户批准）；回滚 `remove_bundle dsh-read-img`。
- 真机验证（宿主重启后新会话）：能力路由会话 request header 的 `tools` 中 `read_img` 与 `read_image` **同时在场**，原生识图与按需 `read_img` 均可用；文字路由维持拒绝+改道。
- 文档同步：插件 README 状态行/版本条目与「隐藏官方 read_image」节下 `read_img` 可见性表述、根索引行、HANDOFF 哈希行（现写 0.1.13 的 `when` 描述须更正为开关默认常驻）。
