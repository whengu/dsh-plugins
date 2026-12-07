# open-items — dsh-ask-user-timed

未决项与搁置项。不进需求/设计正文。

| # | 事项 | 状态 | 说明 |
|---|---|---|---|
| O1 | 运行时实测 | 已完成 | 0.1.1：`fiberPhase: active`，发起提问且不回答，300 秒后返回用户指定的整段话术，turn 未挂死 |
| O7 | 客户端卡片撤下的即时可见性 | 未验证 | abort 后客户端应撤卡；需浏览器侧观察确认，单测覆盖不到 |
| O2 | `value.noAnswer` 的下游消费 | 待查 | PTC（`run_code`）路径如何消费工具 `value`，尚未核实 |
| O3 | 期限内用户恰好作答的竞态 | 接受 | 到期优先，答案丢弃；属于边界，不单独处理 |
| O4 | GUI 配置界面 | 搁置 | 2026-12-06 用户裁定：需 Host volatile 改造 + 300–400 行 Client 设置页，代价与收益不成比例。配置继续走 `cordis.patch.yml` |
| O5 | 配置修改后的生效方式 | 已澄清 | web profile 启用 HMR（`dsh-base` 的 `hmr` 条目在 `profileContext` 存在时启用），profile 配置变更热加载、插件重新 `apply`；不需要重启 dsh。只有安装结果报 `restart-required` 时才需重启 |
| O6 | 已挂起的提问不受新配置影响 | 接受 | 已经越过执行入口的调用不会因插件重新 `apply` 而解除，需等其自身期限或手动停止 |
