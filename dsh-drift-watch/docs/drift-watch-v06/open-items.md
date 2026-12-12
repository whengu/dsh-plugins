# 未决与搁置项

## 已关闭

- **代码评审 MINOR-1**：会话/agent 销毁时在飞判定请求未被中止。已修：每会话一个 `AbortController`，dispose 时 abort；补用例。
- **全面审查 BLOCKER-1**：投递只接受 `pending.step + 1`，而判定是异步旁路，真实宿主里提醒基本不会出现。已修：去掉步数窗口，同一轮内判定回来后的第一个 `pre-step` 就投；`pending` 改为 `{turn, text}`；新增"判定迟到 5 步仍投递"用例。
- **审查 LOW-1/LOW-2/LOW-3**：`state.turn` 死状态已删；HANDOFF 的测试数改为以命令输出为准；补 `TYPE_TO_CONTROL` 覆盖用例。
- **审查 MEDIUM-2**：文档"配置非法暂停并自动恢复"与宿主行为不符，已改：schema 非法由宿主在 `apply()` 前拒绝；只有插件自身校验拒绝的值走暂停路径。
- **审查 MEDIUM-1（复审）**：design/README/HANDOFF 仍残留步号闸门文案。已同步：`pending {turn, text}`、无 `stale-step`、投递=同轮第一个 pre-step；`pending.step|stale-step|turn, step|state.turn` 全仓扫描零命中。

## 用户明确判定"不是重点"（未改，风险保留）

1. **默认配置装上即外发**：`active=true`、预填 `baseURL` 与 `model`、明文 HTTP；安装后每 ≥30 次调用把整段会话 POST 到该端点，无首启确认。用户表示这不是重点，维持现状。

## 已清理（用户授权）

- **profile 旧 `drift-watch` 配置块**：`%USERPROFILE%\.dsh\profiles\web\cordis.patch.yml` 末尾的 v0.5 配置（含旧 `apiKey` 与旧键）已删除。验证：四个 profile 的 `cordis.patch.yml` 中 `drift-watch` 零命中；`node_modules/dsh-drift-watch` 在四个 profile 中均不存在；文件 YAML 解析通过（547 行）。旧密钥随该块一并删除。

## 未决（不阻断交付）

1. **错误响应正文的 4 MiB 上限语义**：`review.js` 在非 2xx 路径先 `await response.text()` 再分类，`oversize` 只覆盖成功响应；恶意/异常网关可造成内存压力。行为仍 fail-open。
2. **测试覆盖弱点**：`timeout` 用例未断言 signal 交给 fetch；长文本未断言精确总长度；真实 `SessionStore` 用例未覆盖 compaction/中断/空消息的投递；客户端未渲染真实 `ConfigPage`（只测 form model）。
3. **实机 U1–U4**：未执行，因为未安装。U4 只能人工观察、单独报告。
4. **网关 `max_tokens=60000` / `temperature=0` 接受性**：未验证，需要一次真实判定请求。
5. **旧 `dist/` 包**：最新历史 tgz 是 0.4.4；重新打包前不要按"最新 tgz"安装。
6. **投递滞后**：同一轮内判定晚到时，提醒可能在若干步之后才出现；用户明确表示投递时机不重要，接受该滞后。若轮次在判定返回前结束，提醒不投递（不跨轮、不唤醒）。
