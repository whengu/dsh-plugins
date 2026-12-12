# 验证记录 001 — dsh-drift-watch 0.6.0（未安装）

> 设计冻结：`design.md` SHA256 `D0B7AF1777EE0EB3B33383405CABB3EC5402091A014A9408F2ABF539EED69169`
> 执行者：主 agent（阶段 7 VERIFY）。全部命令在 `dsh-plugins/dsh-drift-watch` 下真实执行。

## 1. 离线门禁

| 命令 | 退出码 | 关键输出 |
| --- | --- | --- |
| `pnpm run check` | **0** | `check 通过：6 个 lib 文件…双语 locale 与 icon 就位。`；`tests 75 / pass 75 / fail 0 / cancelled 0 / skipped 0` |

`pnpm run check` = `scripts/check.mjs` + `node --test` 全部 5 个测试文件（render / settings / review / client / host）。执行时间 2026-12-06（本机）。

## 2. 静态核对（禁止项）

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| 不写会话日志、不 steer/inject、不碰 inbox | `Select-String lib\*.js -Pattern '\.append\(\|\.steer\(\|\.inject\(\|inbox\.'` | 仅命中 `lib/client.js` 的 `ctx.slots.inject`（浏览器 slot 注册，不是 agent.inject）；宿主半边零命中 |
| 无字符裁剪/窗口键 | `Select-String lib\*.js -Pattern 'slice\(0\|substring\(\|truncate\|maxDigestChars\|windowSteps\|assistantChars\|userChars\|toolArgChars'` | 仅 `index.js` 内部错误信息折叠（设计允许的 200 字）与 `review.js` 的 `truncated` 失败类名；无内容裁剪 |
| 包契约 | 读 `package.json` | `version 0.6.0`；`files` 含 `lib/render.js`，无 `history.js` |
| 未安装 | `Test-Path $env:USERPROFILE\.dsh\profiles\web\node_modules\dsh-drift-watch` | `False`；其他 profile 也未找到 |

## 3. U1–U3 的离线落地（对应用例）

| 判据 | 用例 | 证据 |
| --- | --- | --- |
| U1 计数与间隔 | `test/host.test.mjs`：真实 `SessionStore` 灌 90 条 `assistant/message`，断言第 30/60/90 条各触发一次；29 条零触发；在飞不重排 | 测试通过（75/75 中的 host 组） |
| U2 逐字输入 | `test/render.test.mjs`：5 角色 × 7 块、块序、多段 text、空内容、未知块、来源标签、工具擦除开关两侧、整段输出等值比较 | 测试通过 |
| U3 投递闸门 | `test/host.test.mjs`：pending 为空、跨 turn、跨 step、空批次且无 tool-call 不投递、`active=false`、`signal.aborted`、正常投递后清空；另加 `session/disposed` 中止在飞请求 | 测试通过 |

## 4. 未执行（必须如实报告）

- **U1 实机长轮次、U2 实机 `/export` 比对、U3 实机 Stop 观察、U4 纠偏效果**：全部未执行。原因是**未安装**（需求 3.7 / 用户指令）。
- 判定网关是否接受 `max_tokens=60000`：未验证；只有一次真实判定请求能回答。
- 真实上下文超限路径（`too-large`）只有结构化用例，没有真实网关样本。

## 5. 结论

离线门禁与静态禁止项全部通过；0.6.0 源码可交付**核验**。实机 U1–U4 未执行，不得把本记录当作实机通过。
