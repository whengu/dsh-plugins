# progress — dsh-ask-user-timed

| 阶段 | 状态 | 制品 |
|---|---|---|
| REQUIREMENT | 完成（G3 按用户裁定降为「尽量不报错」） | requirement.md |
| DESIGN | v3 定稿（最小代价） | design.md |
| DESIGN_REVIEW | v1 FAIL；v2 NOT_READY 后作废；v3 见下方说明 | reviews/design-001.md、reviews/design-002.md |
| IMPLEMENTATION | 完成（wrapper + Failure） | dsh-ask-user-timed/lib/index.js |
| CODE_REVIEW | code-001 PASS（1 MINOR）→ code-002 FAIL（描述过期）→ code-003 PASS | reviews/code-001..003.md |
| VERIFY | 单测 10/10；0.1.1 运行时实测通过（300 秒 + 整段话术） | 本文件 |
| DELIVER | 已装 `web` profile：0.1.1 tarball 拷贝安装，`fiberPhase: active` | — |

## 版本演进

| 版本 | 方案 | 结论 |
|---|---|---|
| v1 | wrapper 返回 Success | FAIL：成功结果被 schema 重校验、render 重算，wrapper 内容全丢 |
| v2 | 注册自定义工具定义，输出 `{noAnswer}` 分支 | 复审 NOT_READY（请求缺 `agent` 字段，答题路由不成立）；且代价过大，作废 |
| v3 | wrapper 返回自定义 Failure | 采用：失败通道保留 wrapper 的正文与 meta |

## v3 跳过独立设计评审的理由

1. v3 回退到 v1 的挂载形态（只挂 `tools/execute`），v1 评审已核实该层的信号融合与归一化行为，并已证明「失败结果保留 wrapper 自写 content/meta」。
2. v2 复审的 BLOCKER 是「自己调 `ask` 时请求缺 `agent` 字段」，v3 不自己调用该服务，问题不存在。
3. 用户裁定：用代价最小的方案，不为语义纯度引入复制 schema、`agent.ctx` 等复杂度。
4. 实现范围只有 `timeoutResult` 一个函数的结果形态，风险面小。

## 安装与运行时实测

- 安装方式：`plugin_manager` `action: install_bundle`，target 为工作区中的绝对包目录（手册指定的唯一入口；CLI `dsh plugin add` 只装依赖、不在 profile 登记 bundle，且被明确禁止）。
- 安装结果：`application: applied`、`changed: true`、`warnings: []`，无需重启；profile 的 `dependencies` 与 `dsh.profile.bundles` 均已登记，包以链接方式指向工作区。
- 运行时实测（第一版话术）：通过上述入口发起一次 `ask_user_question` 且不回答，约 120 秒后工具返回「用户没有回答这个问题。」，turn 未挂死——确认插件已加载、期限生效。
- 话术更新后（第二版，用户逐字指定整段）：因 `link:` 安装且 HMR 不监视包内模块源码，采用卸载 + 重装让 Loader 重新 import；重装结果 `application: applied`。**新话术尚未做运行时实测**。
- 未验证：问题卡片在客户端的撤卡动画与即时可见性（需要浏览器侧观察）；A7/A8 等其余判据由单测覆盖。

## MINOR 修复记录（code-001 之后）

- 缺陷：`withDeadline` 只记「定时器是否触发过」，取消落在到期结算窗口内时会把调用方取消报成超时。
- 修复：改为记录先到原因（`timeout` / `cancel`），后者不覆盖前者。
- 验证：新增用例「到期后调用方再取消不改变结果」，10/10 通过。

## code-002 打回记录

- 缺陷：`package.json` 的 `description` 仍是 v2 方案（shadowing preset、timed schema、「问题保持可回答」），与 v3 实现和需求 G2 相反；该字段会在插件列表展示。
- 性质：送审前应自查发现的低级缺失，属 NOT_READY 级。
- 修复：改写为与实现一致的描述；四份文件重新冻结后 code-003 PASS。

## 最终冻结哈希（code-003）

| 文件 | sha256 |
|---|---|
| lib/index.js | D08FF55C7800E8545AC9A59F19ED24C39CC1266F3961EEAF3550131A2DBF073A |
| cordis.patch.yml | 20D457D6C517A7C4A82C2D6535D6FFFF11A03B0A821A58861B45633B9123EA0E |
| package.json | 83368F1E365545819BE009C711DD8EB68771064BE8827AC9F5E721EEE24F98A1 |
| README.md | 94104006910FC963731CC06E2F84D60B02BF264CCEEFF7BC2B87EABAB934C866 |
