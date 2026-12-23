# browser-tab-lifecycle HANDOFF

> 重建自 2026-12-05 现场核对（安装形态审查 + 实测验收）；原始开发会话（2026-11-29）评审档案未存档，此为重建版。

## 状态快照（2026-12-05）

> **附记（2026-12-12 用户确认）**：本插件是**另一台机器**在用的，本机不装、不用；本机四个 profile 无登记、`dist/` 无包都是正常状态，不是下线或误删。下方测试数字是本机原生 Windows 复跑的，不代表其使用机环境，不以此判好坏；本机也不跑它的门禁（仓库 `check-all` 对本包报 FAIL 属预期噪音，本机不追）。

- 版本 **1.0.2**，纯 Host 半边（无 `lib/client.js`，入口根目录 `index.js`）。
- `web` profile 以 **tarball 拷贝**装入（同日把 11-29 的违规 `link:` 安装修正掉）。
- 线上行为：每 5 分钟发布 live 会话并触发 `/data/bin/agent-browser-tab-sweeper`；`session/disposed` 立即触发。sweeper 侧策略（TTL、绑定保护、fail-closed）不归本插件，见 sweeper 仓库与 `notes/ops/browser-lab-143.md`。

## 资产哈希

| 资产 | sha256 |
| --- | --- |
| `dist/browser-tab-lifecycle-1.0.2.tgz` | `a68f352a394773018b539e755f2458111d3425ee91b77bb19935955f134d8ceb` |
| 安装副本 `node_modules/browser-tab-lifecycle` | 普通目录（非链接），内容由上包解包 |

## 验收清单（2026-12-05 全过）

1. `node --test`：24/24 pass。
2. profile `package.json` 依赖 = `file:…dist/browser-tab-lifecycle-1.0.2.tgz`（非 `link:`）。
3. `pnpm-lock.yaml` resolution = `file:…tgz`（非 `link:`）。
4. `node_modules/browser-tab-lifecycle` 非符号链接。
5. `dsh-dump.sh`（隔离副本）无 `skipping profile bundle` 告警，组合树含 `- id: browser-tab-lifecycle`。
6. bundle 在 profile 中 enabled（plugin_manager list_bundles 三态核对）。

## 教训（本次审查发现的半途而废链）

1. **首装违反仓库 INSTALL.md §0**：用 `link:` 装源码目录 → ①源码即线上，无评审无版本无回滚；②隔离校验副本解析不到 bundle，`dsh-dump.sh` 每次都报 `skipping profile bundle`；③源码目录一直没进 git，仓库不自洽。三条都是同一个错误的连锁后果。
2. **plugin_manager `install_bundle` 对已存在的 link 装法不物化**：直接换 tarball spec 后 pnpm 只做了普通 install（`added 0`），node_modules 仍是软链、锁文件仍记 `link:`。必须 **remove_bundle → install_bundle** 走一遍卸装重装，pnpm 才真正 `added 1` 物化为普通目录。
3. 文档交付稿状态（"本次不执行安装"）在安装上线后没有回填，README 与事实脱节两周。

## 维护手册

- 升级：改 `index.js` → 递增 `package.json` version → `node --test` → `pnpm pack --pack-destination dist` → 官方 `plugin_manager` `remove_bundle` + `install_bundle`（target 传绝对 tarball 路径）。Host 宿主代码替换是否热生效别猜：本插件行为探针是 `live-sessions.json` mtime 前进（≤5 分钟）与 audit.jsonl 新 sweep 条目；探不到才重启 Host。
- 回滚：装回 dist 里旧版本 tgz（不删 dist）。
- 排错：`dsh-dump.sh` 出现 `skipping profile bundle "browser-tab-lifecycle"` = 安装形态又坏了（八成是有人用 link/目录重装），照 §0 重走 tarball 流程。
