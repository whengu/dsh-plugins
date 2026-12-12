# 进度

| 日期 | 阶段 | 状态 | 说明 |
| --- | --- | --- | --- |
| 2026-12-05 | 需求 | 完成 | `requirement.md`：不存任何会话内容、整段会话、除工具输出外不截断、≥30 次调用、专用模型、不唤醒、未核验不装 |
| 2026-12-05 | 阶段 2 设计 | 完成 | 一次打回、一次复审 PASS（`reviews/design-002.md`）；设计 hash 见当轮记录 |
| 2026-12-05 | 阶段 4 实现 | 完成 | 宿主核心 + 插件页 + locale + README/HANDOFF；`pnpm run check` 全绿 |
| 2026-12-05 | 阶段 5 代码评审 | PASS（1 MINOR） | `reviews/code-001.md`：会话销毁不中止在飞请求 |
| 2026-12-05 | 阶段 6 修复 | 完成 | 每会话 AbortController，dispose 时 abort；补用例 |
| 2026-12-05 | 阶段 7 验证 | 完成（离线） | `verify-001.md`：门禁、禁止项静态核对、U1–U3 离线用例；U1–U4 实机未执行 |
| 2026-12-06 | 全面独立审查 | 打回（还不能用） | `reviews/audit-001.md`：BLOCKER-1 投递竞态（提醒基本不出现）、BLOCKER-2 默认外发、HIGH-1 旧 profile 配置会被套用 |
| 2026-12-06 | 修复 BLOCKER-1 | 完成（待复审） | 投递不再设步数窗口：同一轮内判定回来后的第一个 pre-step 就投；`pending {turn,text}`；设计同步；新增"迟到 5 步仍投递"用例 |
| 2026-12-06 | 其它修正 | 完成 | 删除死状态 `state.turn`；文档纠正"schema 非法在 apply 前被宿主拒绝"；补 `TYPE_TO_CONTROL` 覆盖用例；HANDOFF 测试数改为以命令输出为准 |
| 2026-12-06 | BLOCKER-2 / HIGH-1 | 用户判定不是重点 | 默认 `active=true` + 预填端点、profile 旧配置块：不改；风险记录在 `open-items.md` |
| 2026-12-06 | 复审 | 运行时 PASS | `reviews/audit-002.md`：BLOCKER-1 闭环（不跨轮、不唤醒、pending 生命周期正确）；唯一问题是 design/README/HANDOFF 仍有旧步号闸门文案 |
| 2026-12-06 | 文档同步 | 完成 | design/README/HANDOFF 全部改为「同轮内判定回来后的第一个 pre-step 就投，无步数窗口、无 stale-step」；`pending.step|stale-step|turn, step|state.turn` 全仓扫描零命中 |
| 2026-12-06 | 清理旧 profile 配置 | 完成（用户授权） | 删除 `web/cordis.patch.yml` 末尾 v0.5 `drift-watch` 配置块（含旧 apiKey）；四 profile 零命中、包不存在、YAML 解析通过 |
| — | 阶段 8 交付 | 完成（未安装） | 未安装、已入仓（未开发完、未经验证，禁止安装）；等用户核验 |

## 当前冻结值

- `design.md` SHA256：`631A91C15092632E323678334C43F079B28746783D81BEC1D9FBD41564FF602B`
- 代码评审面（`lib/` + `test/` + `package.json`，14 文件）组合指纹：`406884907d4a866b09f4fd323301b034de752d57556ad94dfe039fbcd0f6d8d4`
- 离线门禁：`pnpm run check` 退出码 0，75/75；重装前以命令输出为准。

## 备注

- 工作区不是 git 仓库，评审者"多写文件"的 `git status` 核对无法执行；评审者仍按只读约束派发。
- 旧版 0.4.4 已卸载；`cordis.patch.yml` 末尾仍有一段死配置（含 apiKey），删除需用户点头。
