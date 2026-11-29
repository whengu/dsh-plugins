# PLAN v0.17.2 — 统一 MCP 状态模型与当前 preset inventory 投影

## 1. 前两轮评审结论

- 0.17.0：FAIL，2 条阻塞（`tools.restrict()` 误报连接故障；inventory 失败塌成未配置/0）。
- 0.17.1：FAIL，5 条阻塞：
  1. 连通服务器掩盖另一个失败客户端；
  2. global/stale 数据在汇总、徽标、服务器块中冒充当前值；
  3. 整次重读失败后旧 payload 继续显示成功；
  4. inventory 忽略 preset composition rows，资源插件把 `enabled` 当 `active`；
  5. 全部禁用被误报为未配置。

两轮问题同源：MCP 状态由多个分散分支分别推导，优先级与数据语义不一致。0.17.2 换打法，不再逐条打补丁。

## 2. 统一模型

### 2.1 配置投影：`projectMcpInventory(inventory, presetId)`

- inventory 保留 raw snapshot；当前 session 的 preset 只在 RuntimeStrip 内可知。
- 有 `agentPresets` roster：
  - `presetId === undefined`：projection 能力未就绪 → 配置未知；
  - `presetId === null`：仅在唯一 default 时推断，标记 `inferredDefault`；
  - `presetId` 为字符串：只消费唯一匹配的 preset rows；
  - 零/多个 default、id 不存在、broken 且无 rows → 未知/错误；
  - broken 但仍有 mounted rows → 保留 rows，并显示配置审计警告；
  - preset 行保留 composition 顺序，不按 `moduleName` 去重；key 含 preset scope 与索引。
- 无 roster：退回 Loader `entries`。
- 限制：projection 没有 generation token，hot reload 时不能保证 rows 与旧 Agent 精确代际一致；UI 明确标注“运行代次可能不同”。

### 2.2 状态视图：`deriveMcpView(...)`

单一纯函数产出所有 MCP 表面共用的视图：

- dock 标记；
- 面板状态条；
- MCP 汇总行与 badge；
- 服务器块 current/neutral 样式；
- 故障弹窗触发与 failed rows。

优先级：

1. 无 payload：pending / read-failed；
2. 整次读取失败：本次读取失败（旧 payload 只作上次成功读数）；
3. tools 读取失败；
4. inventory error / unknown；
5. stale / global：非当前，数字带时间/范围限定，徽标为空；
6. failed row：客户端加载失败，优先于已观察到的连通工具；
7. conditional 未求值：配置未知；
8. 观察到当前 agent MCP 工具：只声称“已观察到 MCP 工具”，不声称总体连接正常；
9. enabled rows 但空视图：未知（可能未连接，也可能被限制）；
10. 有 rows 全禁用：MCP 已全部停用；
11. 无 rows：未配置 MCP。

### 2.3 资源插件与可访问性

- 资源插件只有 `fiberPhase === "active"` 才称“已挂载”；这不等于 MCP 当前已连接。
- MCP 标记使用 `role="img"` + `aria-label="MCP"`，不再依赖 generic span 上的无效命名。
- 搜索框恢复宿主焦点轮廓；搜索只依赖工具数据可读，不依赖 skills 或非 MCP 桶。
- 面板只在首次 placement 完成时抢焦点；resize 不再抢走输入焦点。
- 面板 `box-sizing: border-box`；故障弹窗遮罩点击不会顺带关闭详情面板。

## 3. 回归矩阵

`check-render.mjs` 新增/保留：

- 连通 + failed 混合：dock 不显示绿色计数，状态条/汇总报告失败；
- global-with-servers / stale-with-servers：面板汇总、徽标、服务器块全部标非当前；
- ready → refresh throw：dock 与面板进入本次读取失败；
- preset-only failed row；preset projection undefined；null + 唯一 default；
- broken preset + mounted rows：保留 rows 并显示审计警告；
- resource enabled + loading：不称已挂载；
- inventory error / all-disabled / unconfigured 三态区分；
- `tools.restrict()` 空视图不弹故障。

`check-equivalence.mjs` 矩阵扩展到 14 种 payload；collapsed 基线显式重新冻结为 205 个节点。

## 4. 验证记录（2026-11-26）

工作目录 `dsh-plugins/dsh-ability-strip`，仓库级命令在 `dsh-plugins`。

| 项 | 命令 | 结果 |
| --- | --- | --- |
| 语法 | `node --check lib/client.js` | rc=0 |
| 宿主契约 | `node scripts/check-host.mjs` | RESULT: PASS |
| bundle 契约 | `node scripts/check-bundle-contract.mjs` | RESULT: PASS |
| 渲染与状态回归 | `node scripts/check-render.mjs` | RESULT: PASS |
| collapsed 基线 | `node scripts/check-equivalence.mjs .` | 14 payload 全匹配；每个 dock 恰好一个 MCP 标记 |
| 变异 | `.mut/rework-0.17-mutations.mjs` | M1–M14 全部被抓，还原一致 |
| 仓库级 | `node scripts/check-all.mjs` | RESULT: PASS |
| 打包 | `pnpm pack --pack-destination dist` | 生成 0.17.2 tarball |
| 包内容 | `node scripts/verify-pack.mjs dist/dsh-ability-strip-0.17.2.tgz` | RESULT: PASS |

## 5. 已知非阻塞风险

1. 真实浏览器 DOM、像素宽度、遮挡、滚动与屏幕阅读器行为仍未验证。
2. preset projection 无 generation token；hot reload 时只能标注代次可能不同，不能证明精确行集。
3. inventory 没有 MCP 连接态；`active` / “已挂载”不能证明 server 当前连通。
4. MCP 工具名按最后一个 `__` 拆分，raw name 含 `__` 时服务器名是推断值。
5. 整个 load 抛错时保留旧 payload，但所有当前成功样式已失效；旧列表仅明确标为上次成功读数。

## 6. 提交声明

**零已知阻塞问题。** 0.17.1 复审的 5 条阻塞均由统一模型覆盖，并有专门回归与变异证明；preset/inventory 边界按宿主严格 schema 与 projection 类型处理；宿主半边未改；四个门禁、仓库级校验、14 条变异与打包校验均已执行。剩余 DOM 验收是已知非阻塞风险，不伪装成已完成。

## 7. 冻结哈希（评审所见字节）

```
B3EAF792A501E1AA  dsh-ability-strip/lib/client.js
DBB5992FDBF5CDEB  dsh-ability-strip/lib/index.js
468A00B48E295630  dsh-ability-strip/scripts/check-host.mjs
2E4C1EACA5734898  dsh-ability-strip/scripts/check-bundle-contract.mjs
4A894AE7E145ED51  dsh-ability-strip/scripts/check-render.mjs
C897712ED1967998  dsh-ability-strip/scripts/check-equivalence.mjs
C60EB6AA0BD2253F  dsh-ability-strip/scripts/collapsed-baseline.json
CFEAC2BEB3695B0C  dsh-ability-strip/scripts/verify-pack.mjs
9B9CBDBDBD7C66C4  dsh-ability-strip/package.json
74AF4F329EABF146  dsh-ability-strip/README.md
B2A515A8CDFDB473  dsh-ability-strip/cordis.patch.yml
53ADC94D15CCA99C  dsh-ability-strip/dist/dsh-ability-strip-0.17.2.tgz
```

SHA256 前 16 位，Windows `Get-FileHash -Algorithm SHA256`。
