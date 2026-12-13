# 设计稿：read_img 按模型能力控制声明可见性（2026-12-13）

> 背景：0.1.12 装入后用户指出——当前模型明明能自己识图，插件仍添加 `read_img`。核查：`read_img` 在激活时无条件注册（`lib/index.js:302`，仅受行开关 `enabled` 门控，`:351`），且其工具描述含「The chat model itself cannot view images」一句，在能力路由上是假陈述并误导模型选工具。用户已于当日指示卸载 0.1.12（profile 现无本插件）。本稿修复这两点；0.1.12 的 `read_image` 能力守卫（设计 v3）原样保留。
> 本稿经独立评审有条件通过（[REVIEWS/design-review3-2026-12-13.md](REVIEWS/design-review3-2026-12-13.md)），条件 C1–C3 已并入本稿（§3.2 getter、§3.2/§5 计数、§3.3/§4/§6 措辞与清单）。实现后代码须再经独立评审。

## 1. 目标与非目标

目标：
- 当前步路由**明确能识图**时，`read_img` 不出现在该步工具声明中（也不可分发），模型走原生 `read_image`；
- 路由为纯文本或能力未知时，`read_img` 照常出现（文字模型需要它，未知时显示是安全侧）；
- 工具描述去掉在能力路由上为假的断言，改条件中性表述。

非目标：不改 `read_img` 执行链路（端点/缓存/重试）；不改 0.1.12 守卫的任何判定；不按路由卸载插件行（行开关语义不变）；不试图隐藏 `read_image` 声明（v3 已证不可行，且本稿不需要）。

## 2. 宿主契约（证据，均为当前安装 rc.5 源码）

1. **`when` 激活条件是官方按步缝**：`ToolRegistrationOptions.when(context)`，context 为 `{agent, modelSelection, signal}`；返回 `false` 同时排除声明与分发；**rejection 使整步准备失败**（`dsh-tools/lib/types/contracts.d.ts:101-119`）。条件「must not mutate registrations or start tool work」（同上 `:114`）——本设计只做只读元数据查询。
2. **resolver 每步求值一次并 await**：`tools.resolve()` 对每个注册逐个 `await registration.when(context)`，抛错升级 `ToolActivationError`（`dsh-tools/lib/index.js:542-558`）；调用点在 `preStep`，以 `model.current()` 捕获的 selection 传入（`dsh-agent-loop/lib/index.js:684-690`）。声明确实经此过滤：assemble 拿到 `toolSet` 后 `definitions(scope, toolSet)` 只含 admitted 集（`dsh-tools/lib/index.js:579-581`）。
3. **selection 即该步真实路由**：`model.current()` = `pending ?? lastUsed`（`dsh-agent/lib/types/model-selection.js:81-96`），preStep 以它调 resolve（上条）。`when` 因此**无需**从 agent 表面提取键——宿主已捕获传入，这是与守卫侧（须自提取）的关键差异。
4. **注册面支持 when**：`tools.register(definition, options)` 存储 `options.when`（`dsh-tools/lib/index.js:441-444`）。`read_img` 是本插件自有工具，不存在 v3 §3.4(b) 影子注册的委托/同一性问题。
5. **能力查询仍须 race 超时**（承 v3 C2）：宿主只透传 signal 无 race（`dsh-llm/lib/index.js:2225-2227`），pi-ai 忽略 signal（`dsh-llm-pi-ai/lib/index.js:2053-2058`）。`when` 每步被 await，挂死即整步挂死，必须 race 强制。
6. **不缓存跨步结果**（承 v3 C1）：进程内模态声明变更无失效事件直达本插件（v3 §2.9），按步直查使翻转声明下个步即生效。

## 3. 设计

### 3.1 `read_img` 注册加 `when`（反向能力门）

- `registerReadImg` 注册时传入第二参 `{ when }`。`when(context)` 逻辑：
  - 取 `context.modelSelection.{provider, model}`；任一非非空字符串 → 返回 `true`（显示，fail-open）；
  - 以共享能力查询（§3.2）判该路由：`capable` → `false`（隐藏）；`text-only` → `true`；`unknown` → `true`（显示）；
  - **永不抛错、永不 reject**：整体 try/catch，任何异常 → `true`。理由：rejection 升级为 `ToolActivationError` 使整步失败（§2.1），而显示一个多余工具的代价远小于整步崩。
  - 不记 warn：`when` 每步求值，未知态每步 warn 即日志洪水；未知态的可观测性由守卫侧承担（v3：真正调用被门控工具时记 warn）。
- 查询 signal：组合 `context.signal`（步准备取消）与超时 signal（同 v3），race 上限同守卫（默认 10s，可注入）。

### 3.2 与既有守卫共享一个能力查询实例

- 从 `hide-tools.js` 抽出查询工厂（pending 去重 + race 超时 + 三态 Outcome，与 v3 §3.1 行为逐字一致，仅增加复用入口），`apply()` 创建单实例，守卫与 `when` 共用：同路由并发只查一次。
- **LLM 服务 getter 规格（C1，评审 N1）**：捕获的 ctx **未** inject `llm`（`when` 侧 ctx 来自 tools inject 或 apply 入参，守卫侧 ctx 来自 inject(["llm"]))。cordis 中直达未 inject 的服务属性经 proxy 陷阱**抛错**（`cordis/lib/index.js:1254-1280`），而 `ctx.get("llm")` 是无 inject 要求、缺失返回 undefined 的读法（`:1340-1355`）。故 getter 必须 **以 `ctx.get("llm")` 为先**，直达访问仅作兜底，且**每次尝试各自独立 safe 包裹**（一次抛错不阻断下一次尝试）；现行守卫的 `ctx.llm ?? ctx.get?.("llm")` 字面序只在 inject-llm 的 ctx 上成立，不照抄到共享 getter。getter 在每次查询时调用求值（激活顺序不保证，步执行时服务必已加载）。
- 抽取不得改变守卫行为：0.1.12 的 hide-tools 现存 **22 例**须原样全绿（回归护栏，含 D2 两例哨兵——「未定义模态下次重查」「迟到 settle 不改结论」；计数勘误见 C2）。

### 3.3 描述文案修正

- 删除断言句「The chat model itself cannot view images; this tool is how it learns the content.」，改为条件中性表述，例如「Use this when the chat model cannot view images itself — it sends the image to an external vision model and returns the content as text.」。描述是静态文本、只在 `read_img` 出现时可见（非能力路由），新表述在三态下均成立。
- 同一错误前提的另一份副本：`lib/index.js:5` 头注释「The deployed chat models are text-only」一并改为条件中性表述（评审 N5；实现时全仓扫 `cannot view`/`text-only` 断言副本，逐处同步）。

### 3.4 三态配合（验收表）

| 路由态 | `read_img` 声明 | `read_image` 守卫 | 期望行为 |
|---|---|---|---|
| capable | 隐藏（when=false） | 放行 | 原生识图，无插件介入 |
| text-only | 可见 | 拒绝，文案指向 `read_img` | 模型改用在场的 `read_img` |
| unknown | 可见（when fail-open） | 拒绝（未知态文案 + warn），文案指向 `read_img` | 同上，改道目标在场 |

关键一致性：守卫 deny 文案指向 `read_img` 的前提「该工具在场」在 text-only/unknown 两态恒成立（when 在这两态返回 true）。

## 4. 失败模式与处置

| 情形 | 处置 |
|---|---|
| `when` 内查询抛错/服务缺失/模态未定义 | `unknown` → 显示 `read_img`（fail-open 可见性） |
| 查询挂死（忽略 signal） | race 超时 → 显示；该步准备至多延迟一个超时时长后继续（`when` 每步求值一次，成本前提：当前部署 pi-ai 为内存快照查表、近零成本；IO 型挂死 adapter 下每步重复此上限延迟，已由 race 封顶） |
| `modelSelection` 缺字段 | 显示 |
| `when` 本身任何异常 | catch → 显示，绝不 reject（防整步失败） |
| 步 signal 已 abort | 查询即以 unknown 收场返回 true；resolver 随后的 `signal.throwIfAborted()`（`dsh-tools/lib/index.js:556`）终止该步，属宿主既有行为 |
| 模态声明进程内翻转 | 无缓存：下个步 `when` 直查新值，`read_img` 出现/消失立即跟随 |
| 子 agent | `when` 收到子 agent 自己的 selection（preStep 捕获 per-agent，§2.2），按子路由判定 |
| 插件行 `enabled=false` | 既有门控不变：工具根本不注册，`when` 不存在 |

## 5. 测试计划

- 注册形状：fake `tools.register` 捕获 `(definition, options)`，断言 `options.when` 为函数、定义名仍为 `read_img`。
- `when` 三态：capable→`false`、text-only→`true`、抛错→`true`、模态未定义→`true`、selection 缺失→`true`；每例断言返回值且 promise 不 reject。
- `when` 超时：忽略 signal 的永不 settle fake + 注入短超时 → 限时内返回 `true`。
- 共用查询：守卫与 `when` 同路由并发调用只查一次（计数）；`when` capable 后守卫同键再判仍放行（共享实例一致性）。
- 真实 ctx 形状（C1 强制例，评审 N1）：捕获 ctx 的 `llm` 直达以 getter 抛错（复刻 cordis proxy 陷阱）且 `get("llm")` 返回 capable fake 时，`when` 须返回 `false`；llm 全缺失（直达抛错且 get 返回 undefined）时 `when` 返回 `true`。
- 描述文案：断言不含旧断言句（`/chat model itself cannot view images/`）。
- 回归护栏：0.1.12 既有 hide-tools **22 例**（含 D2 两例哨兵）与 plugin 17 例原样全绿（fake register 签名改为捕获两参，断言不放宽）；全套件 + 逐文件 `node --check`；`scripts/check.mjs` 沙箱 EPERM 时如实记录并代偿。

## 6. 发布与验证

- 版本 **0.1.13**（0.1.12 已打包装机又被用户卸载，不得复用其版本号与字节；其 tarball 留在 dist 不覆盖）。
- 安装：`install_bundle` 0.1.13 tgz（需用户批准）；装前 profile 无本插件（用户已卸载），装后回滚 = `remove_bundle dsh-read-img` 回到无插件态。
- 真机验证（宿主重启后的新会话）：
  ① 能力路由会话：该步 request header 的模型可见 `tools` 声明中**无** `read_img`（以 header 为准——注册表/目录口径下已注册工具始终在场，不作此项判据），调用 `read_image` 原生识图成功；
  ② 文字路由会话（若有可用路由）：`read_img` 在场且可用，`read_image` 被守卫拒绝且文案指向 `read_img`；
  ③ 本会话对话正常。
- 文档同步：插件 README 状态行与版本条目、仓库索引行（现写 0.1.12 已装，须更正：0.1.12 已卸载、0.1.13 为现行）、HANDOFF 哈希行。
