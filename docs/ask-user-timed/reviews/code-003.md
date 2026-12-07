# code-003 — dsh-ask-user-timed 第三轮复审（仅修复项）

被审对象（冻结版本 sha256，逐一核对，**四份全部一致**）：

| 文件 | sha256 | 核对 |
|---|---|---|
| `lib/index.js` | `D08FF55C7800E8545AC9A59F19ED24C39CC1266F3961EEAF3550131A2DBF073A` | 一致 |
| `cordis.patch.yml` | `20D457D6C517A7C4A82C2D6535D6FFFF11A03B0A821A58861B45633B9123EA0E` | 一致 |
| `package.json` | `83368F1E365545819BE009C711DD8EB68771064BE8827AC9F5E721EEE24F98A1` | 一致 |
| `README.md` | `94104006910FC963731CC06E2F84D60B02BF264CCEEFF7BC2B87EABAB934C866` | 一致 |

核对环境：DeepSeek Harness 0.2.2-rc.5 安装版本源码。静态走读，未运行被审代码或测试。

复审范围：上一轮唯一未闭环项（`package.json` 的 `description` 与实现/规格不符）。上一轮已闭环的竞态修复与其余三份冻结文件哈希均未变化，不重开。

## 结论

PASS

上一轮 MAJOR 已闭环：`package.json:5` 的新描述逐句与实现、README、需求一致。

- 「bounded wait」：`lib/index.js` 的 `timeout`（默认 120 秒、可配置）与 `withDeadline`。
- 「when nobody answers in time, the wait is aborted, the question is withdrawn」：到期 abort → 内部等待以 `ASK_ABORTED` reject → 问题撤销；与需求 G2、README.md:13-22「超时即作废」一致。
- 「the model receives a configurable notice」：`message` 配置整体替换默认话术「用户没有回答这个问题。」，经 `timeoutResult` 返回。
- 「Wraps the tools/execute waterfall」：`lib/index.js` 仅 `ctx.on('tools/execute')`（L145），无工具注册。
- 「no preset copy and no tool-schema copy」：`cordis.patch.yml` 只有一条根级 `insert`；`lib/index.js` 无 `ctx.tools.register`/`defineTool`、无 schema 复制。

`package.json` 其余字段（`name`、`version`、`exports`、`engines.dsh`、`dsh.bundle.patch`、`scripts`、`files`、`license`）与上一轮一致，无 `dependencies`；三份未改文件哈希与上一轮完全一致，未引入新改动。约束（零第三方依赖、无 `@deepseek-ai/*` import、未复制/修改 shipped preset）未被违反。

## Findings

无阻塞 findings。

## 已核实、不构成问题

- 上一轮 MAJOR（旧描述宣称 shadowing + timed schema + 「问题保持可回答」）已被替换；新描述不再包含任何与实现或 G2 相反的陈述。
- 上一轮已闭环的取消/到期竞态修复（`lib/index.js:50-79` 的 `cause` 先到判定）与 README 的对应陈述未变化；本轮无需重新取证。
- `cordis.patch.yml` 与 `lib/index.js` 哈希与上一轮一致，配置/实现无新改动。
