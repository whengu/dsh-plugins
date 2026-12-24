# browser-tab-lifecycle

面向 DSH `>=0.2.2-rc.5` 的 Host-only bundle：把权威活会话列表发布给 agent-browser 台账，并调用已有的 tab sweeper。本 bundle 不打开或关闭浏览器标签，不连接 CDP，也不修改 profile、`/data/bin` 或浏览器状态。

## 行为边界

- 启动时写 `<baseDir>/.shim/tab-ledger/live-sessions.json`。
- 默认每 5 分钟先重写 live 文件，再执行 sweeper；降低周期可减少 Python 进程启动、CDP 连接和浏览器侧查询。
- `session/created` 只重写 live 文件，不启动 sweep；`session/disposed` 重写后立即请求一次 sweep。
- 页面选择、TTL、绑定保护、flock、关闭确认与 fail-closed 策略全部属于外部 sweeper。
- 只保存会话 ID；不记录 token、CDP URL、页面 URL、标题或 sweeper stderr。

## 配置

在 bundle 插入行的 `config` 中配置。所有字段在 `apply` 激活边界校验；未知字段、空路径、非正整数或超出 timer 安全范围的整数会阻止激活。

| 字段 | 默认值 | 约束 |
| --- | --- | --- |
| `baseDir` | `path.join(os.homedir(), '.agent-browser')` | 非空字符串 |
| `sweeperPath` | `/data/bin/agent-browser-tab-sweeper` | 非空字符串 |
| `sweepIntervalMs` | `300000` | `1..2147483647` 的整数 |
| `sweepTimeoutMs` | `120000` | `1..2147483647` 的整数 |

示例：

```yaml
- insert:
    - id: browser-tab-lifecycle
      name: browser-tab-lifecycle
      config:
        baseDir: /home/user/.agent-browser
        sweeperPath: /data/bin/agent-browser-tab-sweeper
        sweepIntervalMs: 300000
        sweepTimeoutMs: 120000
```

## Live 文件

```json
{"version":1,"updatedAt":1793220000000,"sessions":["session-a","session-b"]}
```

写队列对多个 interval/disposed 请求串行化。每次发布都在同一目录创建唯一临时文件，设为 `0600`、写入并 `fsync`，最后用 `rename` 原子替换 live 文件。目录新建时使用 `0700`。实例带 generation 标记：dispose 后尚未发布的临时文件不会改名；已经发起的 rename 会被 disposer 等待到完成，避免旧实例在卸载后覆盖新实例。DSH 的 `SessionStore.detachEntered()` 先删除 store 条目再分发 `session/disposed`，所以事件回调读到的 `ctx.sessions.list()` 已排除被销毁会话。

## 并发、失败与清理

- `running` 检查与置位在同一个同步段内完成，之后才做台账检查和启动 sweeper；防止周期和 disposed 回调重入，同时重叠请求仍先刷新 live 文件。
- 重叠请求仍会先刷新 live 文件；如果已有 sweep 在运行，则本次不启动第二个进程，由后续周期继续兜底。
- sweeper 以 `execFile` 调用，不经过 shell，参数为 `--base-dir <baseDir> --live-file <liveFile>`，超时使用 `sweepTimeoutMs`，输出上限为 1 MiB。
- Windows 并发读者可能让原子 rename 返回 `EPERM` / `EACCES` / `EBUSY`；以 5ms 间隔最多重试 50 次，重试期间检查 generation，不原地写 live 文件。
- 后台失败只记录固定短语和安全错误码，不把 `error.message`、stdout 或 stderr 写入日志。
- listener 注册在父 context；`inject` 仍只声明 `sessions`。timer 通过父 effect 持有的 `ctx.inject(['timer'], …)` 子 fiber 获取，并在子 context 调用 `ctx.interval`，符合 Cordis 的 service-gated mixin 规则。
- disposer 先禁止新工作，再移除 listener/timer 子 fiber，然后等待在途 live 写入与 sweeper 全部结束；重复调用不会重复清理。
- 正常卸载不强杀 sweeper，以免干扰其 flock 与关闭确认协议。`execFile` 超时发送 SIGTERM 后另有 1 秒宽限；仍不退出的进程会被 SIGKILL，保证 drain 不会无限等待。

## 测试

无需安装依赖：

```sh
node --check index.js
npm test
```

测试使用 `node:test`、mock context 和 mock `child_process.execFile`，临时目录是本插件目录下的 `.tmp/`（不写系统临时目录，且被仓库 `.gitignore` 忽略），用例结束时清理。覆盖原子替换与并发读取、权限、周期参数、timer 子注入、disposed 触发、防重入、失败脱敏、在途写入/进程 drain、disposer 和配置校验。

## 设计取舍

1. **Host 与 sweeper 分离**：DSH 插件只提供权威活会话集合和触发时机；标签关闭策略保持单一实现，避免在插件里复制 CDP 或 TTL 逻辑。
2. **零运行时依赖**：配置在 `apply` 入口校验，不引入 Schemastery 或 Zod；因此未提供原生 Config schema 投影，配置通过 patch 管理。
3. **原子发布而非原地截断**：sweeper 任何时刻只会读到完整旧快照或完整新快照，不会读到半段 JSON。
4. **失败容纳**：live 文件写入失败时不会调用 sweeper；sweeper 失败不会破坏 DSH，也不会记录可能含敏感信息的 stderr。激活失败同样改写为固定短语与安全错误码，不附带原始 cause。
5. **卸载一致性**：等待 sweeper 有界结束并 drain 在途发布；超时宽限后只对异常不退出的进程强杀，避免旧 generation 覆盖新权威状态或卸载永久挂起。

## 安装

跨插件铁律（只从 tarball 安装、禁 `link:`、发版流程与回滚）见仓库根 [INSTALL.md](../INSTALL.md)。本插件命令：

```sh
cd dsh-plugins/browser-tab-lifecycle
node --test                                    # 26 条自测必须全过
pnpm pack --pack-destination dist
# plugin_manager: action=install_bundle, target=<本机绝对路径>/dist/browser-tab-lifecycle-<版本>.tgz
```

功能验证：bundle 活着 = `~/.agent-browser/.shim/tab-ledger/live-sessions.json` 的 mtime 随周期（默认 5 分钟）前进；sweep 动作见同目录 `audit.jsonl`。

## 验证状态

2026-12-05 实测：`web` profile **1.0.2** 以 tarball 拷贝装入——`node_modules/browser-tab-lifecycle` 为普通目录（非链接）、`pnpm-lock.yaml` 记 `file:…tgz`、隔离校验 `dsh-dump.sh` 无 skipping 告警且组合树含本 entry、`node --test` 24/24。

**历史教训（2026-11-29 首装走错，2026-12-05 修正）**：首装用 `link:` 直指本源码目录，违反 INSTALL.md §0——源码即线上、无版本可回滚，且隔离校验副本解析不到该 bundle（`dsh: skipping profile bundle … cannot resolve`）。修正方式：打包 dist tgz → `remove_bundle` + `install_bundle` 重装，锁文件与 node_modules 物化为 tarball 拷贝。
