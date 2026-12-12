# PLAN — dsh-drift-watch v0.2.0（插件页配置）

> 需求（用户原话）：独立审查模型要能配置、给审查模型的提示词要能配置、介入时插的那句话要能配置、审查范围要能配置，**配置指 GUI 页面配置**；可以做得更好，不可以做得更差；插件开发完，不安装。
> v0.1.0 的规划见 [PLAN-v0.1.0.md](PLAN-v0.1.0.md)。
> **本文是 v0.2.0 时点的记录**（76 例测试、当时的行为）；后续版本的行为与用例数以 [PLAN-v0.3.0.md](PLAN-v0.3.0.md) 与作业输出为准。

## 1. 结论：需要给插件加浏览器半边

插件页的每一行配置来自 **settings 文档 + 行 schema**，控件由插件自己贡献到 `plugins.row.config` slot：

- 只有 schema 里 `.volatile()` 的字段会进 `form.state.value`，写非 volatile 路径会被 settings 服务拒绝。
- volatile 字段在插件里以「引用」形式到达，必须每次用 `get()` 读；在激活时读一次，会让页面保存的值对运行中的插件不可见。

因此宿主侧必须从"激活时读一次配置"改成"每次用前读 live 配置"，并从手写校验换成 `@deepseek-ai/schemastery` 的 `Config`。

## 2. 五项需求的落法

| 需求 | 落法 | 为什么不是更简单的做法 |
| --- | --- | --- |
| 审查模型可配 | `baseURL` / `model` / `apiKey` / `maxTokens` / `timeoutMs` 都 volatile；`model` 留空 = 不送审 | 留空必须可工作：装完还没填端点的这段时间，模式触发照常；否则 `apply` 抛错会让整行变成坏行，而配置页恰恰要靠这一行打开 |
| 审查提示词可配 | `reviewPrompt`（判定准则）可配，**输出 JSON 契约由代码追加** | 契约可配 = 提示词与解析器可以不一致，表现是永远 `review unavailable`，无日志、无报错。可配置的是判定准则，不是线格式 |
| 介入文案可配 | `patternReminder` / `reviewReminder` + 占位符表；空值恢复默认 | 纯文本替换做不到"带上证据"；占位符让用户能保留计数，未知占位符在保存时就被拒（否则花括号会原样发给模型） |
| 审查范围可配 | 六个分类列表 + 五个阈值 + `includeSubagents` | 列表清空必须解释为"恢复默认"，不能解释为"不跟踪"——否则一次误清空会让检测静默失效 |
| GUI 配置 | `lib/client.js` 一组五段表单；`locale/zh.json`+`locale/en.json`+`icon.svg` | 面板类 UI 不做：需求只要"能配"，不是"能看报表" |

## 3. 结构变化

```
lib/
├── classify.js   不变（纯分类）
├── window.js     不变（纯窗口）
├── review.js     不变（纯 HTTP 协议）
├── digest.js     重构：提示词/文案默认值 + 占位符 + 渲染器 + digest
├── settings.js   新增：DEFAULTS / LIVE_FIELDS / liveConfig / resolveConfig（无宿主依赖）
├── index.js      重构：schemastery Config（volatile）+ 每次读 live 配置 + rules 缓存
└── client.js     新增：浏览器半边（配置页 + 表单模型，表单模型导出供测试）
locale/{zh,en}.json   新增：插件页的标题与描述
icon.svg              新增
```

`settings.js` 不 import 任何宿主包，所以配置与模板的全部规则都能在干净 checkout 上跑测试；只有 `index.js` 需要 `@deepseek-ai/schemastery`（optional peer），`test/host.test.mjs` 通过 `test/host-packages.mjs` 把它解析到本机已安装的 dsh。

## 4. 关键决定

1. **`enabled` 保持 activation 语义，新增 live 的 `active`。** 一个字段不能同时是"决定注册什么"和"页面可热改"。
2. **端点缺失从"抛错"改成"警告一次 + 跳过审查层"。** v0.1.0 抛错，装完没填 model 会得到一条失败的行；0.2.0 先让行和页面活起来。模式触发不依赖端点，所以这不是降级。
3. **审查冷却与干预冷却继续分开计数。** `aligned` 之后的退避只压送审频率，不压已经决定要插的那句话。
4. **表单只发变化的路径**，数字与密钥留空表示"不改"。settings 服务对未变化项也会写，但一次最小 diff 更容易在后端审查与回滚时看懂。
5. **测试跨 realm 用 JSON 归一。** 浏览器半边在 `vm` 里跑，`deepStrictEqual` 会因原型不同误报；断言前归一，而不是放宽成 loose deepEqual。

## 5. 验收判据

- `pnpm check` 全绿：静态检查（7 个 lib 文件、包+client+patch 契约、零运行时依赖、双语 locale、icon）+ 76 例行为测试。
- 离线可证的"页面与宿主不脱节"：表单字段集合 === `LIVE_FIELDS`；schema 键 === `DEFAULTS` 键；schema 默认值 === `DEFAULTS` 值；占位符集合与宿主一致。
- 不可离线证的两条（必须装上看）：插件页真的渲染控件、保存真的写进 profile 并对运行中的插件生效。判据见 [HANDOFF](HANDOFF.md) U2。

## 6. 风险

- **settings 表单的面貌未实测**：字段都是 volatile、类型只有 string/number/boolean/array，写法对齐已在线上运行的 `dsh-read-img`；但本任务不安装，控件长什么样只能等装上看。
- **数组字段在表单里的表现未实测**：`z.array(z.string()).volatile()` 的投影是否与实现一致，没有实机反例可对照。
- **浏览器半边首装需刷新页面**：client bundle 是页面加载时装配的，装完第一次要刷新。
