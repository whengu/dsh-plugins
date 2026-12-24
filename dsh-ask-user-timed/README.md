# dsh-ask-user-timed

给 `ask_user_question` 一个有界期限：到点没人答，问题作废，turn 不会无限挂住。

## 它解决什么

随附 preset 暴露的是阻塞式 `ask_user_question`：没人回答就一直等，turn 永远停在「进行中」，只能手动停止，停止后报的还是误导性的 `ASK_ABORTED`。

官方也提供了 timed 版（`mode: timed`），但它只能配在 `preset-standard` 内部那一个插件行上；profile 的 patch 层够不到嵌套条目，想改就得把整份 preset 声明复述一遍，之后每次 dsh 升级都要重新 diff。

本插件换一个挂载点：挂 `tools/execute` 这个文档化的执行 waterfall，把这次调用的信号换成带期限的融合信号。**preset 一个字不动，也不复制任何工具 schema。**

## 语义：超时即作废

到期仍无人作答，就中止这次等待，问题从待答集合撤掉，卡片不再挂着。模型收到的结果带 `isError: true` 和 `code: ASK_TIMEOUT`，正文以英文 `[System notice]` 标注为系统通知，并说明用户没有在超时时间内回答。默认正文是：

> [System notice] ask_user_question 已超时：用户没有在超时时间内回答该问题，这次提问已作废。请重新审视：从工程角度看，这件事应该如何解决？是否必须由用户决策？如果它不涉及需求变更和业务取舍，且有唯一的最佳答案，就直接采用最佳做法继续推进，不要再做走过场式的提问。

不做「挂起等迟到回答」：用户回来时面对一个已经过期的待答问题，答下去会把答案插进一个可能已经跑偏的会话，比丢掉这个答案更糟。

- 期限**不等于批准**：结果是 `isError: true`、`code: ASK_TIMEOUT`，不会被当成跳过或同意。
- 调用方自己取消（手动停止、turn 被取消）**原样传播**，不会被伪装成超时。
- 其他工具完全不受影响：只有 `ask_user_question` 会被套期限。

## 安装

```powershell
# plugin_manager: action=install_bundle, target=<本机绝对路径>/dist/dsh-ask-user-timed-<版本>.tgz（不要传源码目录）
```

装完对**新的工具调用**立即生效：web profile 启用了 HMR，profile 配置变更热加载、插件重新 `apply`；只有安装结果报 `restart-required` 时才需要重启 dsh web。

已经卡在提问上的调用不会自动解除——它已经越过了执行入口，重新 `apply` 不会再进入它。

## 验证

让 agent 提一个问题，然后不回答：

1. 等待 `timeout` 秒后，turn 应当结束或继续，而不是一直转圈；
2. 问题卡片应当消失（作废）；
3. 模型收到的话术应为上面那段原文，结果里带 `ASK_TIMEOUT`。

## 配置

```yaml
- insert:
    - id: ask-user-timed
      name: 'dsh-ask-user-timed'
      config:
        timeout: 300          # 期限（秒），默认 5 分钟
        message: |-           # 可选：整段替换内置话术，原样使用
          [System notice] ask_user_question 已超时：用户没有在超时时间内回答该问题，这次提问已作废。请重新审视：从工程角度看，这件事应该如何解决？是否必须由用户决策？如果它不涉及需求变更和业务取舍，且有唯一的最佳答案，就直接采用最佳做法继续推进，不要再做走过场式的提问。
```

| 字段 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `timeout` | 正整数（秒） | `300`（5 分钟） | 期限。到期仍无人作答就中止等待、作废问题。范围 1–2147483 |
| `message` | 字符串 | 内置默认 | 到期后模型看到的正文，整体替换默认文案；**原样使用，不做占位符替换** |

话术里不传任何参数：模型拿到秒数也做不了什么，反而多一个会被复述错的细节。`message` 只影响模型读到的正文；`isError: true`、`error.info.code: 'ASK_TIMEOUT'` 这些结构化字段保持不变，重试或策略插件可以照常按 code 路由。自定义 `message` 时也应保留英文系统通知标记和「用户没有在超时时间内回答」这两层含义，否则模型仍可能误解。

改完配置不需要重启 dsh：profile 配置变更由 HMR 热加载，插件会用新配置重新 `apply`；已挂起的调用仍按原参数执行完。

## 限制与风险

- **依赖 `tools/execute` 的公开契约**：事件文档承诺 wrapper 只改 `exec.signal`、registry 会在工具体执行前与调用方信号重新融合。上游若改动这条契约，插件会在 waterfall 处失效——表现是又回到阻塞，不会静默改坏会话数据。
- **包装层不改工具 schema**：模型看不到额外参数，提问的形态与原来一致。好处是上游改 schema 时本插件不用跟；代价是模型没有「这次别等」的按次开关（要按次控制只能改配置）。
- **一个 profile 一个期限**：期限是插件级配置，不区分会话或工作区。

## 回滚

```powershell
# plugin_manager: action=remove_bundle, target=dsh-ask-user-timed
```

然后移除即可，同样由 HMR 热加载生效。preset 从未被改动，回滚不会留下任何残留。

## 开发

```powershell
npm test
```

单测覆盖：非目标工具不受影响、回答原样透传、超时作废、默认话术不带数字、自定义话术原样使用、调用方取消不被伪装成超时、到期后取消不改变结果、非法配置在挂载时报错。
