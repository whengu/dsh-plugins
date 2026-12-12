# PLAN — dsh-drift-watch v0.3.0（配置保真与独立审查修复）

> 起因：0.2.0 完成后，独立代码审查判 **FAIL**。本文记录那轮审查的发现、我的取舍与修复，以及修完之后的验收方式。
> 0.1.0 规划见 [PLAN-v0.1.0.md](PLAN-v0.1.0.md)，0.2.0 规划见 [PLAN-v0.2.0.md](PLAN-v0.2.0.md)。

## 1. 审查结论与我的态度

审查给出了 3 条阻断、5 条重要、11 条次要。**阻断全认**：

- **B1 文档描述的是另一个版本、另一套默认值、另一种行为**——README 写"0.2.0、未安装、model 默认空 = 不送审、baseURL 默认 frps"，而代码是 0.3.x、已安装、默认跟随会话模型、默认网关是 `192.168.155.44:8000`。照文档走会装错版本、把"不送审"当默认。这是最严重的一类错误：文档被当成验收依据。
- **B2 非法正则在保存/激活时不拦截**——`verifyPatterns` 里写个 `[`，保存成功、激活成功，之后每次工具调用抛一次又被观察者吞掉，检测静默死亡。
- **B3 "不可能触发"的配置被静默接受**——`minDocWrites > windowActions` 合法但软触发永远不成立；`state.actions.length < 3` 硬编码让 1–2 的阈值永不生效。

重要项同样认：I1（"用当前模型"只靠默认值近似）、I2（`inject` + `wakeWhenIdle` 把"排队"记成"已投递"）、I3（300 tokens 可能被推理吃光）、I4（不变量只钉了一部分）、I5（非法 live 配置每事件一条警告，日志无界）。

## 2. 修复清单

| 项 | 修法 |
| --- | --- |
| B1 | 按代码重写 README / HANDOFF / patch 注释；**删除哈希快照表**（仓规约不写快照）；安装命令改为"dist 里最新的 tgz"；验证状态改为"已验收项见 HANDOFF 记录" |
| B2 | `resolveConfig` 逐个编译 `verifyPatterns`，失败抛错并指出是哪条；页面同一规则拦截（`invalid.regex`）；补两条用例 |
| B3 | 补 `minDocWrites ≤ windowActions`；删去可推出的 `samePathRepeats ≤ windowActions`；硬编码 3 改为 `minimumEvidence(config)`（取窗口与阈值的最小值，但不低于 1）；页面镜像同一套规则 |
| I1 | 新增 `followSessionModel`（默认开）：从 `agent.session.requestHeader()?.config.model` 取模型，端点/密钥仍来自配置；无请求头回退配置的 `model`。送审日志带 `model "…"`，切换后一眼可查 |
| I2 | `inject` 永不唤醒：空闲时不投递（日志 `withheld`），运行中记 `queued for the next step`；`wakeWhenIdle` 只对 `steer` 生效，页面 hint 同步 |
| I3 | `maxTokens` 默认 1024；空回答走既有的 `reviewer unavailable` fail-open 日志 |
| I4 | 补用例：schema 每个 volatile 默认值逐项等于 `DEFAULTS`；`maxPerTurn` 在 `turn/start` 复位；`inject` + idle；非法 live 配置只警告一次；非法正则；`session/disposed` 清理；`apiKey` 不进日志；摘要预算优先保留最新动作 |
| I5 | 新增 `currentConfig()`：解析失败只记一次（按错误文本去重）并暂停评估，修好自动恢复 |
| M2/M5 | 失败写入不计入推进/文档编辑/微改链；验证只认 `ok === true`；补用例 |
| M3/M4 | 用户新指令清空 `assistantTail`；审查在途时窗口变化（动作数或用户指令变了）就丢弃结果，避免用旧窗口的证据打断新任务 |
| M6 | 页面允许空 `baseURL`（Host 语义是"不送审"），否则 profile 里一个空值会让整张表单存不了任何东西 |
| M1/M11 | 删死代码（`KINDS`、client 的 `FIELD_BY_PATH` 导出）；`errorMessage` 只留一处并从 `review.js` 导出复用 |
| M8/M10 | 修正 `rawOr` 注释（null→默认，且对 `model` 意味着启用审查）；静态检查补扫 `require(`，浏览器基线模块（react）单独放行 |
| M9 | README 排错不再推荐贴 `--dump-config` 输出（它会打印明文 `apiKey`） |
| 建议 | schema 加 `maxTokens`/`timeoutMs`/`windowActions` 上限；去掉只为测试桩存在的 `ctx.effect` 分支 |

## 3. 明确不修（附理由）

- **M7 `verifyPatterns` 宁宽勿窄**：收紧默认值会让本该安静的会话被提醒（多算一次"验证"只会少提醒一次）。保留宽口径，在 README「已知限制」里写明取舍，字段本身可配。
- **建议里的占位符改名（`target`→`path`）**：会破坏已发布文案的模板，收益只是可读性。留待需要时再做迁移。

## 4. 验收方式（本轮起生效）

1. **离线**：`npm run check`（静态检查 + 行为测试）。
2. **代码审查**：改动先自审，再交独立审查；审查 PASS 之前不做实机验证。
3. **实机**：只在审查通过后做一次，覆盖 U1–U4（见 HANDOFF），结果写进 HANDOFF 的验收记录。

## 5. 本轮教训

- 用字符串替换改代码、改坏了再靠"实机发现"补救，是把测试当发现手段。**改代码用编辑工具；实机只做验收。**
- 文档与代码是同一份契约的两面。改了默认值/行为却不动文档，等于制造一个会误导验收的假规格。
- 配置面要"从源头不可表达"：非法正则、不可能触发的阈值、互相矛盾的 `inject` + `wakeWhenIdle`，都应该在保存/激活时被拒或归一，而不是运行期靠日志解释。
- **安装入口决定"要不要重启"**：`dsh plugin --profile web add` 是另一个进程写 profile，跑着的 Host 不会重新求值模块，所以装完仍是旧代码；`plugin_manager` 的 `remove_bundle` + `install_bundle`（tgz 绝对路径）在进程内完成卸载/装载，`application: applied` 当场生效。把"入口不对"误判成"必须重启"，是我在实机阶段最贵的一次误判。
- 给 `install_bundle` 传**源码目录**会装成 `link:`（运行副本指回工作区），那是开发循环而非发布形态；发布形态一律传 tgz，并用 `LinkType` 为空来判安装形态。
