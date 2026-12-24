# design — dsh-ask-user-timed（v3，最小代价）

状态：定稿
对应需求：[requirement.md](./requirement.md)
目标环境：DeepSeek Harness 0.2.2-rc.5
历史：v1 评审 FAIL（[design-001](./reviews/design-001.md)）；v2 因代价过大作废

## 0. 方案演进

| 版本 | 方案 | 结果 |
|---|---|---|
| v1 | 挂 `tools/execute`，想返回 Success | FAIL：成功结果会被 `output.schema` 重校验并由 `output.render` 重算 content，wrapper 自写内容全丢 |
| v2 | 注册自定义工具定义，输出 `{noAnswer}` 分支 | 作废：要复制 schema、依赖 `agent.ctx` 运行时字段、赌遮蔽语义，代价与收益不相称 |
| v3 | 挂 `tools/execute`，到期返回自定义 **Failure** | 采用：只用一个文档化事件，不改 schema、不碰运行时私有字段 |

v1 的失败不等于 wrapper 不可用：失败通道会原样保留 wrapper 的 `content` 与 `meta`（`normalizeDispatchResult` 的失败分支），只有成功通道会被重算。所以把超时表达成失败即可。

## 1. 事实基础（安装版本源码核实）

| # | 事实 |
|---|---|
| F1 | preset 的 `tool-ask-user` 行无配置，默认阻塞；`mode: timed` 只能在 preset 内部设置 |
| F2 | profile patch 只能改顶层条目，`config` 整体替换；`insert` 只能进 group |
| F3 | `tools/execute` wrapper 可改 `exec.signal`，registry 会与调用方信号重新融合 |
| F4 | waterfall 返回后无条件归一化：**失败结果保留 wrapper 的 content 与 meta**；成功结果被重校验、重渲染 |
| F5 | `next()` 从不抛出，工具体错误被归一化成 Failure |
| F6 | 空 `answers` 在 DSH 里表示「用户跳过」 |
| F7 | `ask_user_question` 内部等待监听 signal，中止时 reject 并撤销问题 |

## 2. 设计

### 2.1 挂载

宿主级插件，`inject: ['tools']`，注册一个 `tools/execute` 监听器。不注册工具、不改 preset、不碰 `agent.ctx`。

### 2.2 期限

- 配置 `timeout`：正整数秒，默认 300（5 分钟），上限 2147483；挂载时校验，非法即拒绝加载。
- 每次调用独立 deadline：`AbortController` + `setTimeout`；上游中止时转发；记录「是否由本插件到期」。

### 2.3 执行

1. 工具名不是 `ask_user_question` → 直接 `next()`，不碰 `exec.signal`。
2. 是 → 替换 `exec.signal` 为 deadline 信号，`await next()`。
3. 到期 → 返回自定义 Failure（见 2.4）。
4. 未到期 → 原样返回结果（可能是回答，也可能是调用方取消）。
5. `finally` 恢复 `exec.signal`、清理定时器。

说明：`next()` 不抛错，所以不需要 catch；到期判定读 deadline 的布尔量，而不是异常类型。

### 2.4 超时结果（Failure）

```
{
  isError: true,
  content: [{ type: 'text', text: <话术> }],
  error: { message: <话术>, info: { name: 'UserQuestionTimeout', code: 'ASK_TIMEOUT' } },
  meta: { code: 'ASK_TIMEOUT' }
}
```

- 正文默认以英文 `[System notice]` 开头，写明用户没有在超时时间内回答，并要求模型判断这件事是否必须由用户决策、能否直接采用最佳做法；可由 `message` 整体替换，原样使用、不做替换。
- `error.info.code` 与 `meta.code` 供按 code 路由的插件使用。
- 用 Failure 表达，是因为管道只允许失败结果保自定义内容（F4）。这是复杂度权衡的结果，不是语义偏好。

### 2.5 作废

到期触发中止 → 内部等待 reject → 问题撤销、卡片撤掉；插件不保留待答状态。

## 3. 失败模式

| # | 风险 | 应对 |
|---|---|---|
| R1 | `tools/execute` 契约变化 | 失效表现为退回阻塞，可见 |
| R2 | 未恢复 `exec.signal` | `finally` 无条件恢复 |
| R3 | 调用方取消被误判为超时 | 到期布尔量与上游 abort 分开判定 |
| R4 | 配置非法 | 挂载时校验抛错 |

## 4. 与需求映射

G1 → 2.2/2.3；G2 → 2.5；G3 → 2.4（以 Failure 表达，代价受控）；G4/G5 → 2.4 话术；G6 → 2.2；G7 → 2.1；G8 → 无 `@deepseek-ai/*` import；G9 → 不复制 schema、不用运行时私有字段。

## 5. 未验证项

- 运行时实测：未安装，行为级判据只有单测覆盖。
