# PLAN v0.17.1 — 修正 0.17.0 评审的两条状态语义阻塞

## 1. 上一轮评审结论

0.17.0 独立评审：**FAIL，2 条阻塞**。报告：`.mut/review-ability-strip-0.17.0.md`。

- **B1**：`active` 的 MCP Loader row + agent 视图零 MCP 工具，会被误判为“连接故障”并自动弹窗；但 `tools.restrict()` 可以合法造成同一形状。
- **B2**：`pluginInventory/list` 单独失败时，inventory 被折叠成空数组，界面可显示“未配置 MCP”或“已配置 0 个客户端”。

0.17.0 未安装；tarball 保留为失败候选，不覆盖、不删除。

## 2. 根因与修复

### B1：把“加载成功”误当成“连接健康”

宿主事实：

- `ToolsService.restrict()` 会按 agent scope 过滤全局工具；`schemas(agent)` 返回的就是受限视图。
- MCP client 默认 `failOnStartupError: false`；连接失败也可能让 Loader row 保持 `active`。
- 宿主没有对外提供可独立查询的 MCP 连接健康服务。

修复：

- 自动故障只保留**独立失败证据**：Loader row 真正到达 `fiberPhase: "failed"`。
- `active` + agent 视图零 MCP 工具改为“本会话视图里没有 MCP 工具（可能未连接，也可能被工具限制挡住）”，不弹窗。
- 弹窗标题与状态条改为准确的“MCP 客户端加载失败”，不再声称已证明网络连接失败。

### B2：inventory 二元化

修复：

- `loadAll()` 返回 `inventoryState: "pending" | "ok" | "error"`。
- 只有 `ok` 才使用 `mcpRows` / `mcpResources`。
- `error` 时 MCP 标记、状态条、汇总行统一显示“MCP 配置读取失败”；badge 不显示 0。
- tools 的成功读数仍独立保留，但不能替 inventory 作配置结论。

## 3. 回归与门禁

新增/更新：

- `active` row + 零 agent-visible MCP 工具：不得弹窗，状态必须保持未知。
- inventory 单独失败 + tools 成功：不得显示“未配置 / 已配置 0 个”，工具读数仍保留。
- Loader row `failed`：仍自动弹窗，状态条精确显示“MCP 客户端加载失败”。
- equivalence payload 矩阵新增 `restricted` 与 `inventory-failed`，共 8 个 payload。
- collapsed 基线显式重新冻结为 8 个 payload / 113 个节点。

变异验证（全部转红且还原逐字节一致）：

- M1：dock 加回第二个标记。
- M2：默认展开全部四行。
- M3：把“MCP 客户端加载失败”写成“连接正常”。
- M4：搜索不再自动展开被过滤行。
- M5：恢复 0.17.0 的错误故障条件（active + 零工具即故障）。
- M6：把 inventory 失败折叠成已知空配置。

## 4. 验证记录（2026-11-26）

工作目录 `dsh-plugins/dsh-ability-strip`，仓库级命令在 `dsh-plugins`。

| 项 | 命令 | 结果 |
| --- | --- | --- |
| 语法 | `node --check lib/client.js` | rc=0 |
| 宿主契约 | `node scripts/check-host.mjs` | RESULT: PASS |
| bundle 契约 | `node scripts/check-bundle-contract.mjs` | RESULT: PASS |
| 渲染与状态回归 | `node scripts/check-render.mjs` | RESULT: PASS |
| collapsed 基线 | `node scripts/check-equivalence.mjs .` | 8 payload 全匹配；每个 dock 恰好一个 MCP 标记 |
| 变异 | `.mut/rework-0.17-mutations.mjs` | M1–M6 全部被抓，还原一致 |
| 仓库级 | `node scripts/check-all.mjs` | RESULT: PASS |
| 打包 | `pnpm pack --pack-destination dist` | 生成 0.17.1 tarball |
| 包内容 | `node scripts/verify-pack.mjs dist/dsh-ability-strip-0.17.1.tgz` | RESULT: PASS |

## 5. 已知非阻塞风险

1. 真实浏览器 DOM、像素宽度、遮挡、滚动与屏幕阅读器行为仍未验证；仓库没有 DOM 测试入口。
2. 搜索框/面板 `outline: none` 没有本地 `:focus-visible` 替代；宿主全局 CSS 是否补足未验证。
3. `DetailPanel` 的聚焦 effect 依赖整个 `pos`，resize 重新 placement 时可能再次抢焦点。
4. 整个 `load` 抛错并保留旧 payload 时，旧读数是否应标“上次读数”尚未改；正常单块失败已有三态处理。

## 6. 提交声明

**零已知阻塞问题。** 0.17.0 评审的两条 HIGH 阻塞均已修复，并有专门回归用例与变异证明；宿主半边未改；四个门禁、仓库级校验、六条变异与打包校验均已执行。剩余 DOM 验收是已知非阻塞风险，不伪装成已完成。

## 7. 冻结哈希（评审所见字节）

```
F3A5488D53DFDA12  dsh-ability-strip/lib/client.js
DBB5992FDBF5CDEB  dsh-ability-strip/lib/index.js
468A00B48E295630  dsh-ability-strip/scripts/check-host.mjs
2E4C1EACA5734898  dsh-ability-strip/scripts/check-bundle-contract.mjs
11E205C6836AE270  dsh-ability-strip/scripts/check-render.mjs
4305D5EC808F9268  dsh-ability-strip/scripts/check-equivalence.mjs
E7D4DE285C0BE9AF  dsh-ability-strip/scripts/collapsed-baseline.json
CFEAC2BEB3695B0C  dsh-ability-strip/scripts/verify-pack.mjs
E8EF4CC4DAD29C52  dsh-ability-strip/package.json
35A1118DB330BAFC  dsh-ability-strip/README.md
B2A515A8CDFDB473  dsh-ability-strip/cordis.patch.yml
E2E3B655523B8EBB  dsh-ability-strip/dist/dsh-ability-strip-0.17.1.tgz
```

SHA256 前 16 位，Windows `Get-FileHash -Algorithm SHA256`。
