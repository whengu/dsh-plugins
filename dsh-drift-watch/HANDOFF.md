# HANDOFF — dsh-drift-watch

> 接手先看这页。机制、输入渲染、投递与失败分类看 [README](README.md)；冻结设计看 [docs/drift-watch-v06/design.md](docs/drift-watch-v06/design.md)，需求看 [docs/drift-watch-v06/requirement.md](docs/drift-watch-v06/requirement.md)。

## 一句话状态

源码 `0.6.0`：旁路纠偏看门狗，**已入仓但未开发完、未经验证，禁止安装**（未装入任何 profile）。离线门禁 `pnpm run check` 通过（5 个测试文件全绿，用例数以命令输出为准；含 `test/client.test.mjs`）；`node --check lib/client.js` 退出码 0。实机 **U1–U4 全部未执行**，本仓库没有任何一条 0.6.0 实机通过记录。设计/需求/评审/验证在 `docs/drift-watch-v06/`。

装没装、哪版，现查（不要凭记忆）：

```powershell
Test-Path (Join-Path $env:USERPROFILE '.dsh\profiles\web\node_modules\dsh-drift-watch')  # False = 未安装
dsh plugin --profile web why dsh-drift-watch                                             # 安装后看来源/版本
```

## 立刻要知道的五件事

1. **插件不存任何会话内容。** 每会话状态只有：`modelCalls`、`lastCheckedCalls`、`lastHadToolCalls`、`reviewing`、`scheduled`、`pending {turn, text}`、`deliveries`。没有消息副本、目标原文、步骤缓冲、摘要或判定理由。
2. **节奏只按模型调用计。** 每累计 `intervalModelCalls`（默认且下限 **30**）条持久 `assistant/message` 检查一次；`lastCheckedCalls` 在**调度点**推进。
3. **输入是 `Session.deriveMessages()` 的整段当前投影，从会话头到当前。** 5 种角色、7 种核心块逐字渲染；不切片、不截断、不摘要、不去重、不丢思考、不丢工具参数。**唯一可整条擦除的是工具输出**（`includeToolResults=false`，保留 `callId` 与 `isError`）。
4. **投递只在 `agent/pre-step`。** 同一轮内，判定回来后的第一个 pre-step 就投，不设步数窗口；轮次换了就丢弃。追加进 `decision.messages`，不写 inbox、不 `steer`/`inject`、不撤回、不制造新步骤、不唤醒空闲会话。
5. **判定失败一律 fail-open。** 超时 / 网络 / 非 2xx / 坏 JSON / 截断 / 只有思考 / 坏 `verdict` / 上下文超限 / 内部异常，都不插话、不写会话，只记一行不包含响应正文的日志。

## 源码地图

| 文件 | 职责 |
| --- | --- |
| `lib/index.js` | 宿主半边：14 字段 `Config`、`session/event` 计数与调度、`agent/pre-step` 投递、日志与生命周期 |
| `lib/settings.js` | `DEFAULTS` / `LIVE_FIELDS` / `liveConfig` / `resolveConfig` / `reviewReady` / `TIMEOUT_MAX` |
| `lib/digest.js` | 默认判定准则、固定 JSON 契约、固定提醒文案 |
| `lib/render.js` | `deriveMessages()` 的逐字渲染；5 角色 / 7 块 / 未知块兜底 / 工具输出整条擦除 |
| `lib/review.js` | 独立端点 HTTP、严格 verdict 解析、失败分类 |
| `lib/client.js` | 浏览器半边：配置页 + 表单模型（`exports.form`）；13 个 live 字段，4 组 |
| `locale/{zh,en}.json` · `icon.svg` | 插件页标题/描述与图标 |
| `scripts/check.mjs` | 静态检查（可加载/契约/零依赖/双语 locale/icon） |
| `test/*.test.mjs` | 离线行为测试；`test/host-packages.mjs` 把宿主包解析到已装 dsh |

## 配置面（14 字段）

`enabled`（非 live，装载开关）；live 的 13 个：`active`、`baseURL`、`apiKey`、`model`、`followSessionModel`、`maxTokens`、`timeoutMs`、`intervalModelCalls`、`reviewPrompt`、`reviewReminder`、`includeToolResults`、`maxPerSession`、`includeSubagents`。

- `intervalModelCalls` 下限 30；`maxPerSession` 下限 0（0 = 只检查不插话）；`timeoutMs` 上限 2147483647；`maxTokens` 只设下限 1，schema 不设上限。
- `maxPerSession` 只限制**开口**，不限制送审：用尽后仍每 ≥`intervalModelCalls` 条消息检查一次。
- `reviewReminder` 是固定文案，没有占位符、没有计数、没有依据；清空回内置文案。
- 没有任何内容裁剪、截断或字数上限键。
- schema 非法的初始配置在插件 `apply()` 之前就被宿主拒绝（不会进入插件的暂停路径）；插件自身校验拒绝的值（例如 `reviewReminder` 含 `{{name}}`）会让检查暂停并警告一次，修正后自动恢复。端点未配：装载成功、警告一次、不送审。
- `apiKey` 不回显；插件页留空 = 保持已存值，勾选清除 = 删除。**不要把 `dsh --profile web --dump-config` 输出贴出去**，它含明文 `apiKey`。

## 占位符

`reviewReminder` 没有占位符：页面在保存前拒绝任何 `{{name}}`，运行期 `readReminder` 同样拒绝，两端口径一致。

## 投递闸门（顺序命中即定论）

1. `pending === null` → 不干预。
2. `payload.turn !== pending.turn` → 丢弃 `stale-turn`。
3. `active !== true` 或会话不再被监视 → 丢弃 `inactive`。
4. `deliveries >= maxPerSession` → 丢弃 `budget-exhausted`。
5. `payload.signal.aborted` → 保持 `pending`，什么也不加。
6. `decision.messages.length === 0` 且 `lastHadToolCalls !== true` → 保持 `pending`（不制造下一步）。
7. 追加提醒；`pending = null`、`deliveries += 1`、记 `reminder delivered`。

## 源码内的失败分类

`network` / `timeout` / `http` / `unauthorized` / `too-large` / `oversize` / `bad-json` / `truncated` / `no-verdict` / `bad-verdict` / `internal`。错误正文不入日志；超限判断只对正文做特征匹配。

## 验收记录（只保留 v0.6）

| 日期 | 版本 | 项 | 结果 |
| --- | --- | --- | --- |
| 2026-12-06 | 0.6.0 | 离线门禁 `pnpm run check` | **通过**：`render` + `settings` + `review` + `client` + `host` 全部通过；`node --check lib/client.js` 退出码 0；用例数以命令输出为准 |
| 2026-12-06 | 0.6.0 | 实机 U1–U4 | **未执行**：源码未安装；按需求 §3.7 未经用户核验不安装。不得声称通过 |

## 未验证项

| 编号 | 判据 | 状态 |
| --- | --- | --- |
| U1 | 无人值守长轮次里持续检查，相邻两次 `review requested` 的模型调用差值 ≥ `intervalModelCalls`，并与 `/export` 的 `assistant/message` 计数交叉核对 | **未执行**（需安装授权） |
| U2 | 判定输入与会话原文逐字一致，从会话头开始，无截断标记、无字数占位；`includeToolResults` 两侧都验证 | **未执行**（需安装授权 + 本地 mock 端点） |
| U3 | 用户 Stop 后没有被提醒重新拉起；空闲时不因判定开新轮；pre-step 闸门的结构化断言 | **未执行**（结构化部分已有离线用例，实机部分未做） |
| U4 | 提醒让模型回到推进（真实跑偏过程） | **未执行**；即使执行也只能人工观察、单独报告，不伪装成通过 |

## 安装边界与后续

- 当前**未安装**，未装入任何 profile；`dist/` 里的历史包不能证明当前源码的实机状态。
- 安装必须等用户核验并明确授权；核验环节本身即授权，可装到用户指定的临时 profile。授权前一律不装。
- 安装后按 `docs/drift-watch-v06/design.md` §5 执行 U1–U3，U4 单独观察；会话日志只读（Web `/export`），不手工改、不删任何文件。
- 热装后计数器从 0 开始，第一次检查要再等 ≥30 次调用；输入仍是整段会话。
