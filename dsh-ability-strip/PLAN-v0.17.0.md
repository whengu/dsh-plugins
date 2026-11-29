# PLAN v0.17.0 — 状态栏只留 MCP，明细面板改为状态条 + 汇总行

## 1. 需求原文（用户输入，按时间序）

1. 「然后开始处理另外一个插件。就是mcp和技能那个状态的，这个要优化一下，状态栏上面只展示一个mc p的状态。其他的内容不要放到状态栏上面了。改成改到详细面板里面去。现在状态栏的空间不够用。」
2. 「详情面板里面的内容展示也优化一下。」
3. 「你先做几个原型，我选一下。」
4. 「原型做好之后用交付工具交付给我，我这边看」
5. 「B 的汇总加 C 的状态条 执行」

既有流程约束：「执行 先改代码 然后review 通过后再打包插件安装, 先保证代码质量」。

## 2. 选定方案

用户在三个原型中选定 **B（四行汇总，点击就地展开）+ C（面板顶部状态条）**。三个变体的原型是一次性产物，不进入生产包；最终实现直接落在 `lib/client.js`。

状态栏与面板的职责：

- **状态栏**：只保留一个 MCP 标记，显示 MCP 工具数或状态图标；技能数、工具数、插件包数不再占 dock 宽度。
- **面板顶部**：`StateBar` 用完整句子说明 MCP 当前状态；故障时带“查看原因”按钮。
- **搜索**：一个搜索框放在面板顶部，同时过滤 MCP 与工具两组。
- **四行汇总**：MCP / 技能 / 工具 / 插件包，每行直接给出计数；默认只展开 MCP 行，其他行点击后就地展开。
- **判据与限制**：收进可折叠小节，不占正文高度。
- 搜索有内容时，MCP 与工具两行自动展开，避免命中项藏在收起行里。

## 3. 改动边界

- `lib/client.js`：浏览器半边。
- `scripts/check-render.mjs`：同步新的单标记、汇总行、状态条、搜索展开契约。
- `scripts/check-equivalence.mjs`：collapsed 契约从 git revision pin 改为仓库内冻结 JSON；这是有意的契约变更，不是绕过门禁。
- `scripts/collapsed-baseline.json`：0.17.0 的单标记 collapsed 树基线。
- `package.json`：版本 0.17.0，检查命令与发布文件清单同步。
- `README.md` / `HANDOFF.md`：需求、信息架构、验证与已知限制。
- `lib/index.js` / `cordis.patch.yml` / 宿主读取协议：**一字未动**。

## 4. 数据诚实性不因搬家而降级

- 部署级注册表不冒充本会话视图：工具行不显示数字，只写“部署级注册表”，tooltip 说明原因。
- 上次活跃时的读数仍可显示，但行上带“（上次活跃时）”，tooltip 写明 agent 已释放。
- 读取失败不显示 0；技能、MCP、工具、插件包各自独立失败。
- MCP 故障只在当前 agent 视图、已启用且生命周期已终结、零工具注册时成立。
- 状态条与故障弹窗是不同元素；状态条有独立标记，门禁不会把弹窗标题误当成状态条文案。

## 5. 验证记录（2026-11-25）

工作目录：`dsh-plugins/dsh-ability-strip`，仓库级命令在 `dsh-plugins`。

| 项 | 命令 | 结果 |
| --- | --- | --- |
| 语法 | `node --check lib/client.js` | rc=0 |
| 宿主契约 | `node scripts/check-host.mjs` | RESULT: PASS |
| bundle 契约 | `node scripts/check-bundle-contract.mjs` | RESULT: PASS |
| 渲染与交互逻辑 | `node scripts/check-render.mjs` | RESULT: PASS |
| collapsed 基线 | `node scripts/check-equivalence.mjs .` | 6 个 payload 全部匹配；每个 dock 恰好一个 MCP 标记；展开态非空 |
| 仓库级 | `node scripts/check-all.mjs` | RESULT: PASS（四个插件检查、README 索引、verify-live 自检全绿） |
| 打包 | `pnpm pack --pack-destination dist` | 生成 `dist/dsh-ability-strip-0.17.0.tgz` |
| 包内容 | `node scripts/verify-pack.mjs dist/dsh-ability-strip-0.17.0.tgz` | RESULT: PASS，11 个载荷文件全部核对 |

变异验证（每条注入后对应门禁转红，还原后 `lib/client.js` 逐字节一致）：

- M1：往 dock 加回第二个标记 → `check-render` 与 `check-equivalence` 同时转红。
- M2：默认展开全部四行 → `check-render` 转红。
- M3：把“连接故障”写成“连接正常” → `check-render` 转红。
- M4：搜索不再自动展开被过滤的行 → `check-render` 转红。

## 6. 已知非阻塞风险 / 未验证项

1. **DOM 行为没有自动化入口**：本仓库用 hook 桩验证渲染树，不运行真实浏览器。点击标记是否真的弹出面板、点击汇总行是否真的展开、Escape 是否只关面板、面板在窄视口是否被裁，均需用户真机点一次。
2. **480 px 面板宽度没有实测**：长服务器名、长技能名会省略；tooltip 保留完整限定词，但视觉密度需真机确认。
3. **条件化 hook 回归没有专门门禁**：当前 hooks 顺序正确，且 `check-render` 的多场景挂载能抓住大部分顺序漂移，但语法检查无法证明 React hook 契约。
4. **collapsed 基线是仓库内 JSON**：更新它需要显式 `--write-baseline`；这是一次有意的契约变更，后续改动必须走评审，不能顺手重基线。

## 7. 提交声明

**零已知阻塞问题。** 需求 1 / 2 / 5 已落地；原型交付与用户选择已记录；宿主半边未改；四个门禁、仓库级插件检查、四条变异与打包校验均已执行。剩余 DOM 验收是已知非阻塞风险，不伪装成已完成。

## 8. 冻结哈希（评审所见字节）

```
3506CE259EF55C7D  dsh-ability-strip/lib/client.js
DBB5992FDBF5CDEB  dsh-ability-strip/lib/index.js
468A00B48E295630  dsh-ability-strip/scripts/check-host.mjs
2E4C1EACA5734898  dsh-ability-strip/scripts/check-bundle-contract.mjs
F0978957494A79ED  dsh-ability-strip/scripts/check-render.mjs
C943A96FE5FB69C9  dsh-ability-strip/scripts/check-equivalence.mjs
5EDF33B05205CE4F  dsh-ability-strip/scripts/collapsed-baseline.json
CFEAC2BEB3695B0C  dsh-ability-strip/scripts/verify-pack.mjs
63D592010BA22AE9  dsh-ability-strip/package.json
DD3F63816B4AB406  dsh-ability-strip/README.md
B2A515A8CDFDB473  dsh-ability-strip/cordis.patch.yml
E009BD43DA54520C  dsh-ability-strip/dist/dsh-ability-strip-0.17.0.tgz
```

SHA256 前 16 位，Windows `Get-FileHash -Algorithm SHA256`。
