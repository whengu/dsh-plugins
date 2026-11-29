# Glossary — dsh-ability-strip

- **MCP client row**：inventory 中声明一个 MCP client 实例的配置行；它说明“配置了什么”，不单独证明“连接成功”。
- **Loader phase**：宿主 Loader 报告的插件生命周期阶段，如 `active`、`failed`、`loading`；`active` 只表示插件加载成功。
- **Agent-visible MCP tools**：当前会话 agent 的工具视图里能看到的 MCP 工具；它可能被 `tools.restrict()` 等策略收窄。
- **Current reading**：来自当前存活 agent 的工具视图，可代表此刻的会话可见能力。
- **Remembered reading**：该会话上次活跃时保存的工具视图；带读取时间，不代表此刻。
- **Deployment catalog**：宿主在无当前 agent 时返回的全局工具视图；不是某个会话的当前能力。
- **Client load failure**：MCP client row 的 Loader phase 明确为 `failed`；这是独立的失败证据。
- **Unknown empty view**：agent 当前看不到 MCP 工具，但现有数据无法区分“未连接”与“被策略限制”。
- **Configuration state**：inventory 的 `pending / ok / error / unknown`；读取失败不等于没有配置。
- **Preset definition**：当前 roster 中某个 preset 的最新 composition 行集；session projection 只提供 preset id，不提供代际标识。
- **Inferred default**：session 明确记录“未选 preset”（`null`）时，按 roster 唯一 default 推断的组合；不证明历史精确代际。
