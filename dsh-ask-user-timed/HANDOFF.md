# HANDOFF — dsh-ask-user-timed

状态：0.1.1 已装入 `web` profile（tarball 拷贝安装，`fiberPhase: active`），运行时实测通过。
日期：2026-12-06

## 现在是什么状态

- 插件把 `ask_user_question` 的前台等待变成有界：到期仍无人作答就中止等待、作废问题，模型收到一句指定的话术。
- 默认期限 300 秒（5 分钟，用户指定），`config.timeout` 可覆盖；话术由 `config.message` 整体替换，内置为一段逐字指定的文本。
- 不碰 preset、不复制工具 schema、不注册工具定义，只挂 `tools/execute` 水位并替换本次调用的 `exec.signal`。
- 超时结果走**失败通道**（`isError: true`）——这是刻意的：管道只对失败结果保留 wrapper 自写的正文，成功结果会被 `output.schema` 重校验、`output.render` 重算。

## 资产哈希（sha256）

| 文件 | 哈希 |
|---|---|
| `dist/dsh-ask-user-timed-0.1.1.tgz` | `720B6C4E7BDA10A99DEE65C5577DD8CF6786A9C1765127853B45B7084AFE817C` |
| `lib/index.js` | `3D99D880E155881CEA10B84FEB1C63C5D3E45B04E527FFB4530C5096E88167EE` |
| `cordis.patch.yml` | `C5E83E5A68A39EB3B9433F51627B2AE1F07F49D93AFED629F588E923F4727561` |

## 决策记录

1. **不用 `mode: timed`**：官方开关只能配在 preset 内部的插件行上，profile patch 够不到嵌套条目；想改就得复述整份 preset，升级后必然漂移。
2. **作废而非保活**：用户裁定到期即作废。挂起等迟到回答会让用户回来后把答案插进一个可能已跑偏的会话。
3. **放弃非错误返回**：评审证明 wrapper 的成功结果会被工具自己的 schema 与 render 覆盖；要做到 `isError: false` 必须复制工具定义，代价与收益不成比例，用户裁定接受报错。
4. **GUI 配置搁置**：需 Host volatile 改造 + 300–400 行 Client 设置页，用户裁定代价过大；配置走 `cordis.patch.yml`。

设计与评审档案在仓库 `docs/ask-user-timed/`。

## 验收清单（全部实测）

- [x] 300 秒到期自动返回指定话术，turn 未挂死
- [x] 插件在 Loader 中 `enabled: true`、`fiberPhase: active`
- [x] 安装副本为 tarball 拷贝（`LinkType` 空），非链接源码
- [x] profile 的 `dependencies` 与 `dsh.profile.bundles` 均已登记
- [x] 单测 10/10：非目标工具零影响、回答透传、到期作废、话术无数字、自定义话术原样、取消不被伪装、到期后取消不改变结果、非法配置报错
- [ ] 客户端卡片撤下动画（需浏览器侧观察，未验证）

## 维护手册

```powershell
cd dsh-plugins/dsh-ask-user-timed
npm test                                   # 离线检查 + 行为测试
pnpm pack --pack-destination dist          # 递增版本号后打包，产物不可覆盖
dsh plugin --profile web add ./dist/<包名>-<新版本>.tgz
```

改配置不必重新打包：在 profile 的 `cordis.patch.yml` 用 `- id: ask-user-timed` 覆盖 `config`（注意是整体替换，`message` 要一起写）。

## 教训（都是本会话真实踩过的）

1. **装完必须确认 `fiberPhase: active` 再验证**。曾用 `set_plugin enabled:false` 想重载代码，禁用记录被写进 profile 的 patch 层，卸载重装都没清掉，随后的验证实际跑在无插件的原生阻塞上，让用户空等十分钟。
2. **改宿主 JS 后 `application: applied` 不等于新代码在跑**。判据是探测只有新代码才有的行为，探不到才考虑重启。
3. **Agent 的 `apply` 里读配置**：本插件用配置值建 deadline，重载即生效；换代码还需 Loader 重新求值模块。
