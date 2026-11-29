# PLAN v0.18.0 — 修正 0.17.2 复审的 3 条阻塞

## 1. 上一轮评审（0.17.2）

独立评审 FAIL，3 条阻塞：

1. **B1**：payload 未绑定 preset/read 代次；预设切换与失败后重试会把旧读数重新显示为当前值。
2. **B2**：`stale` / `global` 分支先于独立的 Loader `failed` 判定，当前配置失败被非当前工具读数压制。
3. **B3**：MCP 公共工具名按最后一个 `__` 反解，把合法含 `__` 的原始工具名误归属到错误服务器。

## 2. 修复

### B1：读数 provenance

- `readKeyOf(sessionId, presetId)`：`undefined` / `null` / 字符串 preset 生成互不相撞的 key。
- state 增加 `payloadKey` / `payloadPresetId` / `failedKey` / `refreshing`。
- 成功 read 记录 readKey；失败 read 记录 failedKey；重试期间 phase 保持 failed，不复活旧 payload。
- `deriveMcpView` 增加 `currentReadKey / payloadKey / failedKey`：
  - `failedKey === currentReadKey` → 本次读取失败；
  - `payloadKey !== currentReadKey` → 当前配置读数未就绪（旧快照隐藏）。
- `snapshotFresh` 为 false 时，`sectionPayload` 为 undefined，面板不渲染旧明细；四个摘要行显示统一不可用文案。

### B2：失败优先级

- `failedRows.length > 0` 分支移到 stale/global 之前；
- 独立失败仍给出 Mcp 客户端加载失败与弹窗，同时 `dataQualifier` 保留“部署级注册表 / 上次活跃时（…）”限定，绿色计数让位。

### B3：取消公共名反解

宿主 `lib/index.js`：

- 删除 `splitMcpToolName()`（按最后 `__` 切分并声称 server=… 是错的）；
- 新增 `isMcpToolName()` 只做前缀判定；
- `summarizeMcpTools()` 返回一个标注「MCP 工具（服务器归属不可确定）」的组，显示**完整公共工具名**；
- `summarizeTools()` 用前缀判定 MCP 桶。

宿主命名契约（`dsh-mcp-client/lib/index.js` 原文：“the public name is never parsed to recover it”）是依据。

## 3. 回归与变异

`check-render.mjs` 新增：

- 4e：连通 + failed 混合，故障优先；
- 4f：整次重读失败 → 旧成功 payload 的所有工具/技能名从面板消失；失败后重试不复活旧值；
- 4f2：preset 切换且新 read 仍在途 → 旧读数标为“当前配置读数未就绪”，dock 无绿色计数；
- 4f3：stale/global 且 Loader failed → 故障仍优先，且非当前限定词仍可见；
- 4h/4i：preset projection undefined、broken audit + mounted rows。

`check-host.mjs` 改为钉住前缀分类与未归属组，不再断言按服务器拆分。

变异矩阵 16 条（M1–M15、M17，M16 为无效变异已移除）全部被对应门禁抓住，还原后 `lib/client.js` 逐字节一致。

## 4. 验证记录（2026-11-26）

| 项 | 命令 | 结果 |
| --- | --- | --- |
| 语法 | `node --check lib/client.js` / `lib/index.js` | rc=0 |
| 宿主契约 | `node scripts/check-host.mjs` | RESULT: PASS |
| bundle 契约 | `node scripts/check-bundle-contract.mjs` | RESULT: PASS |
| 渲染与状态回归 | `node scripts/check-render.mjs` | RESULT: PASS |
| collapsed 基线 | `node scripts/check-equivalence.mjs .` | 14 payload 全匹配；每个 dock 恰好一个 MCP 标记 |
| 变异 | `.mut/rework-0.17-mutations.mjs` | 16 条全部被抓，还原一致 |
| 仓库级 | `node scripts/check-all.mjs` | RESULT: PASS |
| 打包 | `pnpm pack --pack-destination dist` | 生成 0.18.0 tarball |
| 包内容 | `node scripts/verify-pack.mjs dist/dsh-ability-strip-0.18.0.tgz` | RESULT: PASS |

## 5. 已知非阻塞风险

1. 真实浏览器 DOM、布局、焦点、屏幕阅读器未验证（禁止操作浏览器；仓库无 DOM 测试入口）。
2. inventory 无 generation token；hot reload 时只能标注“运行代次可能不同”。
3. `active` / “已挂载”不等于 MCP server 当前已连接；宿主不提供连接态。
4. **宿主半边本版有改动**（工具名分组），安装后需重启 Host 才能让新代际生效；这是与 0.17.x 不同的操作要求。

## 6. 提交声明

**零已知阻塞问题。** 0.17.2 的 3 条阻塞均由专门回归与变异覆盖；四个门禁、仓库级校验、16 条变异与打包校验均已执行。DOM 验收是已知非阻塞风险，不伪装成已完成。

## 7. 冻结哈希（评审所见字节）

```
DB8FA37288E1E39C  dsh-ability-strip/lib/client.js
E1636E36F87087D8  dsh-ability-strip/lib/index.js
22C017A7CF822598  dsh-ability-strip/scripts/check-host.mjs
2E4C1EACA5734898  dsh-ability-strip/scripts/check-bundle-contract.mjs
94904FD73839BA5B  dsh-ability-strip/scripts/check-render.mjs
C897712ED1967998  dsh-ability-strip/scripts/check-equivalence.mjs
78A35B574477E87C  dsh-ability-strip/scripts/collapsed-baseline.json
CFEAC2BEB3695B0C  dsh-ability-strip/scripts/verify-pack.mjs
4F7172016718A6C6  dsh-ability-strip/package.json
29FD434EB74ABD6D  dsh-ability-strip/README.md
B2A515A8CDFDB473  dsh-ability-strip/cordis.patch.yml
388CDE9ED24F4457  dsh-ability-strip/dist/dsh-ability-strip-0.18.0.tgz
```

SHA256 前 16 位，Windows `Get-FileHash -Algorithm SHA256`。

## 8. 评审与安装（2026-11-26）

**独立评审：PASS，0 条阻塞。** 报告：`.mut/review-ability-strip-0.18.0.md`。评审逐项核对 12/12 冻结哈希、tarball 载荷、五条需求、状态模型、provenance、失败优先级、React hook 顺序、可访问性与宿主契约（含 MCP 命名契约），无阻塞发现。五条非阻塞建议：README 一处过时描述、补偿读代次标签、故障标记二次打开的键盘入口、失败态 dock 附加文字行、宿主改动需重启提醒——均不影响本次安装。

**已装入 web profile**：`dsh plugin --profile web add ./dist/dsh-ability-strip-0.18.0.tgz`（替换 0.16.3）。安装副本与源码：10 个运行文件逐字节一致；`package.json` 仅 `files` / `scripts` 两块位置互换、字段值相同（pnpm 安装重排，非缺陷）。

**仍需用户完成**：

1. **重启 Host**：本版改了宿主半边 `lib/index.js`（MCP 工具名分组），需重启才能让新代际生效；仅刷新页面会跑在旧宿主代码上。
2. **真机 DOM 验收**：重启+刷新后确认状态栏恰好一个地球标记、面板顶部状态条 + 四行汇总、默认只展开 MCP 行、Escape 只关面板、MCP 工具以完整公共名显示在「服务器归属不可确定」组里。仓库无 DOM 测试入口，本轮按规则未动浏览器。
