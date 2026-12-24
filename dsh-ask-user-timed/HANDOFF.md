# HANDOFF — dsh-ask-user-timed

状态：源码版本以 `package.json` 为准；装没装、装的是哪版、生效没有一律现查：`dsh plugin --profile web why dsh-ask-user-timed`（安装形态必须是 tarball 拷贝、`fiberPhase: active`）。运行时行为见下。
日期：2026-12-06（0.1.5 修订 2026-12-24）

## 现在是什么状态

- 插件把 `ask_user_question` 的前台等待变成有界：到期仍无人作答就中止等待、作废问题，模型收到一句指定的话术。
- 默认期限 300 秒（5 分钟，用户指定），`config.timeout` 可覆盖；话术由 `config.message` 整体替换，未配置时使用内置默认文案。
- 不碰 preset、不复制工具 schema、不注册工具定义，只挂 `tools/execute` 水位并替换本次调用的 `exec.signal`。
- 超时结果走**失败通道**（`isError: true`）——这是刻意的：管道只对失败结果保留 wrapper 自写的正文，成功结果会被 `output.schema` 重校验、`output.render` 重算。

## 资产哈希（sha256）

| 文件 | 哈希 |
|---|---|
| `dist/dsh-ask-user-timed-0.1.5.tgz` | `0D22830DB1071B019F96AD057B4F7203CF43FF9488A774A5D33867B25EFC9991` |
| `lib/index.js` | `0247A975EBEFC541385401B618A1A6F5509370B01C0C01FABF6B1EA00E1AE3DC` |
| `cordis.patch.yml` | `DDC0C0F06F863A536D2BBB15CADF0BBCBD7BB17E274E8902E272B1D69E52D36B` |

## 决策记录

1. **不用 `mode: timed`**：官方开关只能配在 preset 内部的插件行上，profile patch 够不到嵌套条目；想改就得复述整份 preset，升级后必然漂移。
2. **作废而非保活**：用户裁定到期即作废。挂起等迟到回答会让用户回来后把答案插进一个可能已跑偏的会话。
3. **放弃非错误返回**：评审证明 wrapper 的成功结果会被工具自己的 schema 与 render 覆盖；要做到 `isError: false` 必须复制工具定义，代价与收益不成比例，用户裁定接受报错。
4. **GUI 配置搁置**：需 Host volatile 改造 + 300–400 行 Client 设置页，用户裁定代价过大；配置走 `cordis.patch.yml`。

设计与评审档案在仓库 `docs/ask-user-timed/`。

## 修订记录

- **0.1.2（2026-12-12，质量审查跟进）**：超时后的 catch 收窄——只有期限自己的中止（错误对象本身、`AbortError` 名、或 `cause` 链命中）才换成超时话术，期限后冒出的其他失败原样上抛；信号替换与定时器创建移入 try，`exec` 异常时在门外拒绝且不泄漏定时器；上游取消时顺带清掉期限定时器不再等 finally。单测 12/12；未做真实提问探针（会向用户弹卡），靠单测覆盖。
- **0.1.3（2026-12-24，提示词修订）**：默认超时话术改为以 `[系统提示]` 开头，明确说明用户没有在超时时间内回答、问题已作废且没有收到用户答复，并声明这不是用户的发言、不代表用户的批评、否定或不满，请不要因此道歉；后续工程判断指引保留。单测 12/12；已用官方 `plugin_manager` 更换 tarball 安装，`application: applied`、`warnings: []`；未做真实提问探针。
- **0.1.4（2026-12-24，提示词精简）**：按用户要求删去“不是用户的发言……请不要因此道歉”这句冗余说明；系统通知标记改为英文 `[System notice]`，保留用户未在超时时间内回答、提问作废、未收到答复的说明与工程判断指引。单测 12/12；已用官方 `plugin_manager` 更换 tarball 安装，`application: applied`、`warnings: []`；未做真实提问探针。
- **0.1.5（2026-12-24，提示词语言优化）**：把“这个问题应该问吗”改为“是否必须由用户决策”，压缩冗余表述；默认文案改为以英文 `[System notice]` 开头，说明用户未在超时时间内回答、提问作废，并直接要求模型判断是否必须由用户决策、能否采用最佳做法继续推进。单测 12/12；已用官方 `plugin_manager` 更换 tarball 安装，`application: applied`、`warnings: []`；未做真实提问探针。

## 验收清单（全部实测）

- [x] 300 秒到期自动返回指定话术，turn 未挂死
- [x] 超时话术以英文 `[System notice]` 开头，并说明用户未在超时时间内回答
- [x] 插件在 Loader 中 `enabled: true`、`fiberPhase: active`
- [x] 安装副本为 tarball 拷贝（`LinkType` 空），非链接源码
- [x] profile 的 `dependencies` 与 `dsh.profile.bundles` 均已登记
- [x] 单测 12/12：非目标工具零影响、回答透传、到期作废、话术无数字、自定义话术原样、取消不被伪装、到期后取消不改变结果、非法配置报错；0.1.2 起新增：期限后的非中止错误原样冒泡、exec 冻结时拒绝且不进下游
- [ ] 客户端卡片撤下动画（需浏览器侧观察，未验证）

## 维护手册

```powershell
cd dsh-plugins/dsh-ask-user-timed
npm test                                   # 离线检查 + 行为测试
pnpm pack --pack-destination dist          # 递增版本号后打包，产物不可覆盖
# plugin_manager: remove_bundle → install_bundle（target 传绝对 tarball 路径）
```

改配置不必重新打包：在 profile 的 `cordis.patch.yml` 用 `- id: ask-user-timed` 覆盖 `config`（注意是整体替换，`message` 要一起写）。

## 教训（都是本会话真实踩过的）

1. **装完必须确认 `fiberPhase: active` 再验证**。曾用 `set_plugin enabled:false` 想重载代码，禁用记录被写进 profile 的 patch 层，卸载重装都没清掉，随后的验证实际跑在无插件的原生阻塞上，让用户空等十分钟。
2. **改宿主 JS 后 `application: applied` 不等于新代码在跑**。判据是探测只有新代码才有的行为，探不到才考虑重启。
3. **Agent 的 `apply` 里读配置**：本插件用配置值建 deadline，重载即生效；换代码还需 Loader 重新求值模块。
