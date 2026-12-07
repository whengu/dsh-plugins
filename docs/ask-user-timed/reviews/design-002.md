# design-002 — 冻结设计复审（v2）

- 被审对象：`docs/ask-user-timed/design.md`（v2）
- 声明哈希：`9F45A9FFC6EDC51423DA18DF9CE43815F34C000F52EBD5E27936A73FE4D16C00`
- 实测哈希：`9F45A9FFC6EDC51423DA18DF9CE43815F34C000F52EBD5E27936A73FE4D16C00`（一致）
- 核对环境：DeepSeek Harness 0.2.2-rc.5 安装版本源码，静态走读，未运行被审对象或测试
- 复审范围：v1 未闭环项 + v2 新增硬伤

## 结论

**打回 — NOT_READY**

v2 的挂载方向经源码核实可行：preset 作用域是 agent 作用域的父，agent 层遮蔽 preset 层；`tools.register` 的同名重复报错本身就建议用 `agent.ctx` 注册 per-agent 变体。v1 的两条 BLOCKER 已闭环。

但 `§4.3` 的 execute 契约有一条确定性硬伤：请求没有携带 `agent`。按冻结算法字面实现（只带 `questions` + `signal`），`userQuestions.ask` 会走未加 agent 作用域的 waterfall，Web 端没有任何宿主侧答案源接收，每次调用立刻 `NO_PROVIDER`；`§4.4` 声称的「服务侧撤销、卡片撤掉」也不会发生。这是冻结契约与自身 4.4 的矛盾，不是实现细节。补全请求的角色字段后，本设计可以进入实现。

## Findings

### BLOCKER — `§4.3` execute 第 2 步的请求未携带 `agent`，Web 端答题路由不成立

位置：`design.md:70`（execute 第 2 步）；与 `design.md:78`（4.4 作废语义）矛盾

判定依据：

1. 请求类型把 agent 定义为「在 transit 中投影到对应 Client Context 的 Agent 身份」（`dsh-user-questions/src/types.ts` L146-150，`agent?: Agent`）。
2. `ask` 只在 `request.agent !== undefined` 时把请求派发到 agent 作用域；否则走未命名的 `ctx.waterfall`（`dsh-user-questions/src/index.ts` L344-352）。`request.agent` 是唯一的路由信息，调用侧上下文不参与该判断。
3. Web 端唯一的宿主侧答案源是 `dsh-api-remotes` 的转发监听：它先取派发载体的作用域，无作用域就直接 `next()`（`dsh-api-remotes/src/index.ts` L60-66；`carrierKeyOf` 定义在 `dsh-scope/src/index.ts` L201-204），并要求 `request.agent === carrierAgent`。未加 agent 作用域的派发根本到不了客户端，卡片不会出现。
4. 没有兜底答案源：全量检索 `user-questions/request` 的监听，只有 api-remotes 转发、SDK 桥（同样要求 agent，`dsh-sdk-jsonrpc-server/src/user-questions.ts` L20-32）、client 端（经远程事件）与类型/目录声明。
5. 请求落空后由 `noAnswerer` 以 `NO_PROVIDER` 拒绝（`dsh-user-questions/src/index.ts` L340-343）。`§4.3` 的第 4/5/6 步只定义了「正常返回」「本插件到期」「调用方取消」三种分支，该错误没有落点。

后果：按冻结算法实现，问题永远到不了用户，A1 / A5 / G1 / G2 全部失效；`§4.4` 的作废链路没有起点。`§4.4` 断言卡片会撤掉，与该请求形状直接矛盾。

### MINOR — R2 的前提与源码不符（`agent.ctx` 是公开声明字段）

位置：`design.md:90`

- `Agent` 接口声明 `readonly ctx: Context`（`dsh-agent/src/runtime-types.ts` L203），且该模块由 `dsh-agent/src/index.ts` L21 `export * from './runtime-types.ts'` 公开导出。
- 更直接的证据：`tools.register` 的同名重复报错本身就写「for a per-agent variant, register through that agent's `agent.ctx` instead」（`dsh-tools/src/index.ts` L69）。

影响：R2 的「取不到即跳过并记日志」防御针对一个不存在的风险；不改变 v2 可行性，但冻结事实表应更正。

### MINOR — `§4.3` 的 `parameters` 未区分 DSL 与编译后的 JSON Schema

位置：`design.md:61`

- `tools.register` 只对 `output.schema` 做 `assertSupportedJsonSchema` 校验（`dsh-tools/src/index.ts` L130-141）；`parameters` 原样投影给模型（`projectToolSchema` 只做 JSON 快照，不做 DSL 编译）。
- preset 源码里的逐属性 `required: true` 是 DSL；`defineTool` 会把它提升为根 `required: [...]`（`dsh-tools/src/schema.ts` L284-288、L555-586）。
- 本插件不能 import `defineTool`（G8），只能手写 `parameters`；若照「与 preset 的定义逐字段一致」抄 DSL，会把布尔型 `required` 直接送进模型请求。

影响：模型侧工具 schema 可能非法；实现时可核对，但「逐字段一致」的措辞会引导错误复制，应在冻结契约里写明按编译后的 JSON Schema 书写。严重度 MINOR（不改变设计方向）。

## 已核实、不构成问题

- **v1 BLOCKER 1 已闭环**：`§2 F5/F6` 与源码一致（`dsh-tools/src/pipeline.ts` L577-596 成功结果一律重校验与重渲染；L285-288 工具体失败被 catch 成 Failure）。v2 自持工具定义后，`createSuccessResult` 用的是本插件定义（`dsh-tools/src/pipeline.ts` L589-591 经 `executable` 取到 agent 层的遮蔽定义），`{ noAnswer: true }` 可按本插件 output.schema 通过，正文由本插件 render 给出。
- **v1 BLOCKER 2 已闭环**：v2 不再依赖 `next()` 抛错。
- **F8 成立**：Agent 实例本身就是 scope key（`dsh-agent-loop/src/agent.ts` L148 `createScope(loopCtx, this)`）；preset 用 generation key 建 scope 并把它设为 agent key 的父（`dsh-agent-preset-registry/src/index.ts` L121、L282）；`view()` 按作用域链合并且本层最后覆盖（`dsh-tools/src/index.ts` L199-226）→ agent 层遮蔽 preset 层。
- **注册时机成立**：`agent/created` 声明于 `dsh-agent/src/runtime-types.ts` L291，在 setup 之后、首个 prompt 装配之前（`dsh-agent/src/index.ts` L105-120 的契约说明，L564 的 serial 派发）。
- **F9 成立**：`register` 校验 `output.schema` 与 `render`（`dsh-tools/src/index.ts` L128-141）。
- **4.4 的作废链路**：在请求携带 agent 的前提下成立——request.signal 中止会让网关 cancel 远程事件并推 `cancel` 帧（`dsh-api-gateway/src/index.ts` L666-691、L745-762）。
- `output.schema` 的 oneOf 两分支可在 enforced subset 内表达（`dsh-tools/src/json-schema.ts` L289-299）。
- A6 / A11 的配置校验、G7 / G8 约束、2147483 秒上限未见问题；A7 的调用方取消路径（execute 重抛 → pipeline 归一化为取消结果）成立。

## 说明

本轮未运行被审对象，结论来自安装版本源码的静态走读与契约推演。方案方向（在 agent scope 注册同名定义遮蔽 preset）已被源码证实可行，不需要重开；上述 BLOCKER 属于 execute 契约的字段补全。
