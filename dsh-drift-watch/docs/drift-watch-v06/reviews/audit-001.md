# 独立审查 audit-001 — dsh-drift-watch 0.6.0

- 审查对象：`D:\Users\guwh\Documents\deepseek-harness\default-workspace\dsh-plugins\dsh-drift-watch` 的 `lib/`、`test/`、`locale/`、`package.json`、`cordis.patch.yml`、设计/需求/评审/验证/交接文档。
- 宿主事实源：`D:\Program\nvm\v24.18.1\node_modules\@deepseek-ai\dsh`（版本 `0.2.2-rc.5`；下文以 `H` 代表其下的 `node_modules\@deepseek-ai`）。
- 审查方式：只读源码、宿主源码与文档；运行 `pnpm run check`；未安装插件、未改 profile、未修改任何现有文件。本文件是唯一写入。
- 门禁结果：`pnpm run check` 退出码 `0`，`tests 75 / pass 75 / fail 0 / skipped 0`（在插件目录执行，2026-12-06）。

## 1. 总体判断

**还不能用。** 核心投递在真实宿主里需要判定 HTTP 在“触发步的紧接下一步 pre-step”之前返回；判定是异步旁路，宿主不会等它，晚到的结论会被 `stale-step` 直接丢弃。与此同时，插件默认是 `active` 且带一个明文 HTTP 的固定私网端点，安装后无需用户确认就会把整段会话（以及已存的 key）发往该端点。

## 2. Findings（按影响排序）

### BLOCKER-1：真实宿主里判定通常晚于下一步，提醒被 `stale-step` 丢弃；测试用“先等判定、再手动 pre-step”的方式绕过了这个竞态

**问题**

`pending` 只在 `callReviewer()` 返回 `drifting` 之后才写入；而投递只允许发生在触发检查那条 `assistant/message` 的“紧接下一步” `agent/pre-step`。判定是异步 HTTP，宿主不会等待它；判定返回晚于该 pre-step 时，`pending` 虽然被写入，但下一个 pre-step 已经是 `pending.step + 2`，代码在第 3 条规则直接丢弃。

**证据**

- 插件侧时序：`lib/index.js` 的 `scheduleCheck` 在 `assistant/message` 事件的监听器里 `queueMicrotask`（`lib/index.js:306-323`）；`runCheck` 先 `await callReviewer(...)`，之后才写 `state.pending`（`lib/index.js:244-263`、`:285`）；`agent/pre-step` 的第 3 条规则是 `payload.step > pending.step + 1` 就丢弃（`lib/index.js:382-385`）。这不是“延迟到下一步投递”，而是“过了就丢”。
- 宿主侧时序：`H/dsh-agent-loop/src/agent.ts` 的 `step()` 提交 `assistant/message`（`:580-589`）；没有 tool-call 时立即 `return {kind:'completed'}`（`:592-593`）；有 tool-call 时才 `await tools.execute(...)`（`:596-599`），若工具批 `concluded` 也返回 completed（`:603`）。`turn()` 只有在 `turnEnds` 为空且工具批未结束时才继续到下一个 `preStep()`（`:353`、`:400-407`）；`turnEnds` 非空且没有 inbox next-step 时在 `:401-405` 直接结束轮次。因此：
  - 触发消息没有 tool-call：正常无 inbox next-step 时没有 step+1 的 pre-step；
  - 工具批以结论结束或 max-tokens 结束：正常无 inbox next-step 时没有 step+1 的 pre-step；
  - 只有“有 tool-call 且工具批未结束”的步骤才有 step+1 的 pre-step，而它发生在 `await tools.execute` 之后。
- 判定请求是在 `queueMicrotask` 里发出的，早于 `tools.execute` 的完成；但判定结果必须比工具批更早返回，才有资格在 step+1 的 pre-step 前写入 `pending`。结构性结论是：只要判定结果晚于该 pre-step，就必然被 `stale-step` 丢弃；是否晚到取决于判定延迟与工具批时长。默认判定是完整推理模型调用（`timeoutMs=180000`、`maxTokens=60000`，`lib/settings.js:50-52`、`:37-39`），普通的 `read`/`grep`/短命令工具批通常更短，因此默认参数下晚到很常见（这一频率是时序推断，不是实测；结构性结论不依赖它）。
- 设计自己已经承认“判定在会话继续跑的同时进行，结论可能落后”（`docs/drift-watch-v06/design.md` §3(d)，`:346`），但 `pending.turn + pending.step` 双闸门（`design.md` §2.5 规则 2/3，`:222-223`）只负责丢弃，不负责等待。设计没有给出“判定必须早于下一步”的概率或保证，也没有在 U3 里测试“判定晚到”的场景。
- 测试证据：`test/host.test.mjs` 的 `seedPending()` 先 emit 30 条文本-only 的 `assistant/message`，`await flush()` 等判定完成后，才手动调用 `runPreStep()`（`test/host.test.mjs:172-179`、`:301-307`）。这不是宿主 `turn()`/`step()` 的时序，而是“判定先完成、pre-step 后发生”的固定顺序，正好绕开了竞态。更严重的是，正常投递用例里的 30 条 assistant 全是 `text`（`emitAssistant` 默认内容见 `:123-134`），真实宿主中第一条无 tool-call 的 assistant 在正常无 inbox next-step 时就会结束轮次，根本不会产生 step 31；该用例在真实宿主里不可达。
- `test/host.test.mjs:143-162` 的 `runPreStep()` 只是手动调用监听器，没有运行 `turn()`；`test/host.test.mjs:606-667` 的“真实 SessionStore”用例只验证计数，不验证投递。换句话说，75 个测试没有一条让“判定 HTTP 尚未返回”和“下一个 pre-step 已到达”同时发生。

**后果**

长会话里检查仍会被调度（U1 的计数和送审或许成立），但纠偏提醒只有在“有未结束的工具批且判定比工具批更快”时才可能出现；正常无工具或工具快速结束的步骤不会得到提醒。插件最核心的“判为 drifting 时插一句”在真实会话里不可靠，U4 不可能成立；U3 的负向断言（没有被拉起）则会因为根本不发而表面通过，不能当作正面证明。

### BLOCKER-2：默认配置安装即外发——`active=true`、非空硬编码 HTTP 私网端点、完整会话正文；没有首次确认

**问题**

插件默认 `enabled=true`、`active=true`，`baseURL` 是硬编码的 `http://192.168.155.44:8000/llm-router-buss/v1`，`model` 非空（`sen/deepseek-flash`）。`reviewReady()` 因此为真。安装后一旦会话累计到 30 条持久 `assistant/message`，`runCheck()` 就会把 `Session.deriveMessages()` 的完整渲染文本 POST 到该地址，并在非空 `apiKey` 时带上 `Authorization: Bearer`。默认配置下整个链路使用明文 HTTP。没有首启确认、没有“必须先确认端点”的代码门。

**证据**

- 默认值：`lib/settings.js:31-40`（`active:true`、`baseURL:'http://192.168.155.44:8000/llm-router-buss/v1'`、`model:'sen/deepseek-flash'`）；`lib/index.js:49-65` 的 `Config` 默认值逐项相同。
- 可发送性：`lib/settings.js:174-177` 的 `reviewReady()` 只检查 `baseURL`/`model` 非空；`lib/index.js:240-247` 在 `reviewReady` 后立即 `deriveMessages()` 并渲染；`lib/review.js:164-189` 把完整 `userContent` 放进请求体，`apiKey` 非空时加 `authorization`（`:166-169`）。
- 默认配置本身就是“已配置”：`test/settings.test.mjs:43-59` 断言默认 `baseURL` 是该私网地址且 `reviewReady(config) === true`，所以这不是测试环境的偶然值，而是发布默认值。
- 安装契约：`cordis.patch.yml:11-13` 插入的 row 默认加载；`README.md:142` 也明确承认“当前投影里有什么就送什么……用户全部发言、助手正文与思考、工具调用参数”。`requirement.md` §8（`:50-54`）要求部署时确认该端点可以接收这些内容，但默认值在用户确认之前就已经生效。
- 传输风险：默认 `http://` 明文，`apiKey` 和完整会话内容都会明文过网；`README.md` 没有在默认值旁提示“默认是 HTTP 私网地址”。

**后果**

如果把包安装到任何没有先改配置的 profile，30 条 assistant 消息后就会把会话内容发到 `192.168.155.44`（当前 profile 的旧配置还会带已存 key，见 HIGH-1）。如果这是当前私有部署的唯一预期端点，那么这是有意设计，仍需用户明确接受“默认即发送 + 明文 HTTP”；如果这不是预期端点，就是直接的内容外发事故。无论哪种，当前发布形态不满足需求 §8 的“部署时确认”前置条件。

### HIGH-1：当前 profile 里的旧 `drift-watch` 配置会在安装后被整体套用，旧 `apiKey` 和旧键进入新行

**问题**

当前 profile 的 `cordis.patch.yml` 末尾仍有 v0.5 的 `- id: drift-watch` 配置块；按 DSH 的组合顺序，bundle layer 先应用，profile 自己的 patch 后应用；带 `id` 且无 `insert` 的 patch 会匹配已存在的行，且 `config` 是整块替换。安装 0.6.0 后 bundle 插入 id 为 `drift-watch` 的行，随后这段 profile patch 会命中它，把 v0.5 的 `apiKey`、`reviewPrompt`、`windowActions`、`reviewTurns`、`intervalTurns` 整体写进新行。`apiKey` 会被新插件的同名 secret 字段读取；旧键未知，被 schemastery 的 object 合并保留但 `resolveConfig()` 不读。

**证据**

- `C:\Users\guwh\.dsh\profiles\web\cordis.patch.yml:548-555`：存在 `- id: drift-watch`、`name: dsh-drift-watch`、`config:`，其中 `apiKey` 有值（本审查不复述明文），另有 `windowActions: 14`、`reviewTurns: 10`、`intervalTurns: 5`。本审查只读取，未修改。
- 组合顺序：`H/dsh-app-boot/src/profile.ts:6-14` 明确写着 bundle patches 先应用，profile 自己的 patch 最后应用；`H/dsh-agent-preset/skills/dsh-doc/references/composition-reference.md:10-11` 明确“带 id 且无 insert 的 patch 目标已存在的行；config 是整体替换，不深度合并”。
- 新行 id：`cordis.patch.yml:11-13` 插入 `id: drift-watch` / `name: dsh-drift-watch`；因此安装后 profile patch 的目标存在。
- 旧键处理：`lib/index.js:49-65` 的 `Config` schema 只声明 14 个字段；`lib/settings.js:186-211` 的 `resolveConfig()` 只读取这些字段。`@deepseek-ai/schemastery` 的 object 解析会合并未知原始键（`H/schemastery/src/index.ts:812-822` 的 object 分支在非 strict 下 `merge(result, data)`），所以旧键不会导致 schema 失败，但也不会被新代码使用；`apiKey` 同名，会被读取。
- `open-items.md:13` 已记录这段“旧 profile 死配置”并说删除需要用户同意；但它被归为清理项，没有列为安装前置。按上述组合规则，它不是一个与安装无关的死块，而是安装后会被套用的覆盖层。

**后果**

安装并重启/热载后，新插件会拿旧 key 去访问默认（或用户新填）端点；旧的 `reviewPrompt: ""` 会回落到新默认；旧 `windowActions`/`reviewTurns`/`intervalTurns` 被静默忽略。用户可能以为新 0.6.0 的默认配置生效，实际配置来源是 v0.5 的残留。若旧 key 仍有效，会立即把整段会话发出去；若无效，会持续出现 `unauthorized`。这不是代码逻辑错误，但它是安装契约/数据去向的硬风险；在删除或明确接受这段配置之前，不应安装。

### MEDIUM-1：4 MiB 响应上限不是实际上限，`response.text()` 先把整个响应读进内存

**问题**

`MAX_RESPONSE_BYTES = 4 * 1024 * 1024` 的检查发生在 `await response.text()` 之后；`response.text()` 不限制读取大小，`new TextEncoder().encode(text)` 还会再复制一份。非 2xx 的错误正文路径同样先 `await response.text()` 再分类。端点或网关返回超大正文时，限制只能“读完后报 oversize”，不能防止内存压力。

**证据**

- `lib/review.js:22` 定义上限；`:123-133` 的 `readBody()` 直接 `await response.text()`；`:212-215` 在拿到完整文本后才检查 `TextEncoder().encode(text).byteLength`；非 2xx 路径 `:197-209` 同样 `await response.text()`。
- 测试 `test/review.test.mjs:164-168` 用一个已经完整构造的 `MAX_RESPONSE_BYTES + 1` 字符串证明“会被分类为 oversize”，没有也不能证明读取阶段有上限。
- `README.md:66` 把 `oversize` 描述为“响应正文超过 4 MiB”，`open-items.md:9` 只提到非 2xx 错误正文，实际上成功正文也先全量读入。
- `response.text()` 的行为是标准 Fetch 语义；宿主没有额外的 body 大小限制可以替插件兜底。

**后果**

配置端点或坏网关返回超大正文时，宿主进程可能因内存分配/复制而抖动或 OOM；这不是 fail-open 能兜住的失败模式（进程可能先死）。对于“旁路看门狗”这种低优先级组件，带着一个无上限的外部响应读取进宿主，风险不低。

### MEDIUM-2：文档说“配置非法不抛到宿主、暂停后自动恢复”，但初始 schema 非法在 `apply()` 之前就被 Cordis 拒绝

**问题**

插件自己的 `currentConfig()` 能捕获 `resolveConfig()` 的异常并暂停；但真实 Cordis 在调用插件 `apply()` 之前会用 `Config` schema 校验配置。`intervalModelCalls < 30`、类型错误这类 schema 非法值不会进入 `apply()`，而是由宿主抛 `ValidationError`，因此“插件捕获、记一次警告、暂停、修好后自动恢复”的路径不成立。运行期 live 更新也由 Loader 先校验，非法候选不会写入 refs；插件看到的是旧值，不会收到“配置无效”的插件日志。只有 schema 接受、但插件自定义校验拒绝的值（典型是 `reviewReminder` 的 `{{name}}`）才会走 `currentConfig()` 的暂停路径。

**证据**

- `lib/settings.js:186-211` 的 `resolveConfig()` 抛错；`lib/index.js:111-125` 的 `currentConfig()` 捕获并暂停。
- 宿主 `H/cordis/src/fiber.ts:43-61` 的 `resolveConfig()` 在插件启动前调用 `runtime.Config['~standard'].validate(config)`，有 issue 就抛 `ValidationError`；`:251-266` 的 runner 先 `resolveConfig(this.config)`，成功后才调用插件 callback。即初始非法配置在 `apply()` 前失败。
- 运行期 volatile 更新：`H/cordis-plugin-loader/src/config/entry.ts:167-200` 的 `_commitVolatile()` 先 `fiber.resolveConfig(raw)`，失败时只记录 `volatile config update failed` 并保留旧 refs；插件不会看到非法值，也不会打印“配置无效”。
- 文档断言：`design.md` §2.7（`:280`）、`README.md:73`、`HANDOFF.md:46` 都声称配置非法时插件暂停并自动恢复；`README.md:99` 还写“不在宿主里抛错”。

**后果**

用户手改 YAML 把 `intervalModelCalls` 写成 29 或把 `maxTokens` 写成非整数，插件的表现可能是“行加载失败/报错”而不是“暂停并在修正后恢复”。插件页保存路径会先被 settings schema 拦住，所以日常 UI 下不容易遇到；但文档把边界说反了，排障时会误导。

### LOW-1：`state.turn` 是死状态；文档把“当前轮号”列为状态，但投递只用 `pending.turn`

**证据**

`lib/index.js:141` 初始化 `turn: 0`，`:339` 在 `turn/start` 时写入 `state.turn`；全文没有读取 `state.turn`（`:285` 用的是 `trigger.turn`，pre-step 用的是 `payload.turn` 与 `pending.turn`）。`design.md` §2.6 的状态表把 `turn` 列为当前轮号（`:251`）。

**后果**

当前行为没有错误；但这是无效状态，容易让后续维护者误以为跨轮检查依赖它。若未来把 `turn/start` 监听删掉，也不会影响现有投递；文档与实现的“状态清单”并不完全对应。

### LOW-2：测试/验证文档的用例数不一致（74 vs 75）

**证据**

本轮实际 `pnpm run check` 输出 `tests 75 / pass 75`；`HANDOFF.md:72` 写 74，`docs/drift-watch-v06/reviews/code-001.md:9` 写 74，`docs/drift-watch-v06/verify-001.md:10` 写 75，`progress.md:10/13` 一处 74 一处 75。

**后果**

不是功能缺陷；但交接页与评审记录的门禁数字不一致，读者无法判断被评版本到底是哪一次测试结果。对“已通过”的追溯不利。

### LOW-3：`client.js` 注释声称测试断言了 `TYPE_TO_CONTROL` 覆盖，实际没有；未覆盖类型会静默退回 text

**证据**

`lib/client.js:32-37` 注释写“`test/client.test.mjs` 断言每个 descriptor type 都被覆盖”；`lib/client.js:134-137` 的 `controlTypeOf()` 在表缺失时返回 `"text"`。`test/client.test.mjs` 没有遍历 `FIELDS` 断言 `TYPE_TO_CONTROL[field.type]` 存在；`open-items.md:10` 也承认“客户端未逐项断言 TYPE_TO_CONTROL 覆盖全部 type”。当前 5 种 type 都在表内，所以不是现状缺陷。

**后果**

未来给 `GROUPS` 加一个字段并把类型写错（例如 `textarea` 写成 `textArea`），页面会静默渲染成普通文本框而不是在测试或构建时失败；注释的保证不成立。

## 3. 已核对且未发现问题的部分

以下逐项对照代码、需求/设计、宿主源码核对，未发现与设计不符或会导致错误行为的问题：

- **配置字段与 schema**：`lib/index.js:49-65` 的 `Config` 与 `lib/settings.js:31-68` 的 `DEFAULTS` 都是 14 个字段；13 个 live 字段除 `enabled` 外都有 `.volatile()`；`test/host.test.mjs:181-189` 用真实 schemastery 验证了默认值、字段集合和 `intervalModelCalls=29` 被拒；实际 `pnpm run check` 通过。
- **配置读取**：`liveConfig()` 对 `.volatile()` ref 调 `.get()`，对普通值直接读（`lib/settings.js:102-116`）；`resolveConfig()` 对空值、类型、整数下限、`timeoutMs` 上限、占位符做二次校验（`:186-211`）。`test/settings.test.mjs:61-73` 覆盖了每调用一次 `.get()`。
- **计数口径**：`lib/index.js:328-354` 只对 `assistant/message` 增加 `modelCalls`；空内容 assistant 也计；`assistant/attempt` 不计；`lib/index.js:68-71` 的 `hasToolCall()` 只识别 `tool-call` 块。`test/host.test.mjs:191-229` 覆盖 29 不触发、30/60/90 各触发、空消息计入；`:606-667` 用真实 `SessionStore` 覆盖 90 条事件和 `seq`。
- **触发与调度**：`scheduleCheck()` 要求 watched、`active`、配置有效、`reviewReady`、`scheduled/reviewing` 未占用、计数达到间隔（`lib/index.js:306-323`）；`lastCheckedCalls` 在调度点推进；`maxPerSession` 不参与触发（`:396-401` 只在投递时用）。`test/host.test.mjs:231-251` 覆盖在飞阻断和下一窗口恢复；`:414-428` 覆盖预算为 0 仍检查。
- **输入读取**：`runCheck()` 只调用一次 `agent.session.deriveMessages()`，没有切片、筛选、去重或重排（`lib/index.js:244-247`）；`renderReviewInput()` 以固定前言 + 全部渲染结果组成 user content（`lib/render.js:196-199`）。`test/host.test.mjs:253-271` 验证了请求带前言和整段投影。
- **渲染**：`lib/render.js:123-153` 覆盖 5 种角色、7 种核心块、空内容、未知块；文本/思考/tool-call arguments 不转义、不裁剪；`sourceLabel()` 的 user/tool/developer 标签与设计表一致（`:40-100`）；assistant 的 `replayState` 不被序列化（`:42` 返回 undefined）。`test/render.test.mjs:102-194` 用整段等值覆盖了固定样例。
- **工具输出擦除**：`lib/render.js:163-175` 只在 `role === 'tool'` 且 `includeToolResults !== true` 时整条擦除，保留 `callId` 与 `isError`；`includeToolResults=true` 时逐字渲染。`test/render.test.mjs:108-132`、`test/host.test.mjs:273-299` 覆盖两侧。
- **判定请求**：`lib/review.js:164-189` 使用 `POST {baseURL 去掉尾斜杠}/chat/completions`、`content-type: application/json`、非空 key 才加 Bearer、`temperature: 0`、`max_tokens`、`stream: false`；`messages` 为 system 准则 + 一条 user 整段记录。`test/review.test.mjs:43-78` 覆盖 URL、方法、头、body 和空 key 无 Authorization。
- **判定解析与失败分类**：`parseVerdict()` 只返回三值之一，容忍代码块/解释（`lib/review.js:81-106`）；`contentText()` 处理 content part 数组；`network/timeout/http/unauthorized/too-large/oversize/bad-json/truncated/no-verdict/bad-verdict` 都有对应分支（`:123-238`）；HTTP 错误正文只做特征匹配，不进入异常 message 或日志（`:197-209`）。`test/review.test.mjs:80-197` 覆盖主要分支，包括错误正文标记不出现在 `message`/`stack`。
- **投递闸门（除时序/窗口问题外）**：`lib/index.js:359-421` 的顺序为 `await next()` → `decision.kind === 'enter'` → pending → turn → step → active/watched → budget → signal → “不制造步骤” → 追加；只有全部通过才清空 pending、`deliveries += 1`。`test/host.test.mjs:301-440` 覆盖局部监听器的正常投递、跨轮丢弃、跨步丢弃、空批次不强制、Stop 保留、预算耗尽、已有 pending 不覆盖（这些用例的真实宿主可达性见 §5）。宿主 `H/dsh-agent/src/runtime-types.ts:340-351` 的 `agent/pre-step` 是 waterfall，payload 含 `turn/step/signal`；`H/dsh-agent-loop/src/agent.ts:289-323` 的 `preStep()` 先 claim 后派发；`:359`、`:401-405` 的 `turnEnds && decision.messages.length === 0` 与不制造步骤的闸门一致。
- **不写会话/不碰 inbox**：宿主半边没有 `session.append`、`inbox`、`steer`、`inject` 调用；`reminderMessage()` 只在 pre-step 决策里返回（`lib/index.js:175-182`、`:420`）。`test/host.test.mjs:212`、`:320` 断言 `append` 次数为 0。`test/host.test.mjs:89-90` 的 fake session 只有测试用 `append` 记录，但生产代码没有调用。
- **提醒形态**：`lib/index.js:175-182` 的 `role: 'user'`、`content: [{type:'text',text}]`、`source:{kind:'drift-watch',form:'notice',summary:'疑似原地打转'}` 与 `H/dsh-llm/src/message.ts:55-101` 的 `ContextForm`/`ContextFormed` 以及 `:162-178` 的 `UserMessage` 形状一致；`source.summary` 是 6 个字符，低于 `CONTEXT_SUMMARY_MAX_CHARS`（`:122-133`）。宿主 `H/dsh-client-ui-chat/src/client/chat/ContextBody.tsx:533-574` 的 `notice` 会显示 summary；`H/dsh-client-ui-chat/src/client/conversation-nodes/event-projection.ts:60-75` 对未知 kind 回退为 kind 标签，不会丢行。
- **生命周期**：`lib/index.js:88-89` 的 `lifetime` 在插件卸载时 abort；`:130-149` 每会话一个 `AbortController`；`:423-432` 的 `session/disposed`/`agent/disposed` 先 abort 再删状态；`:261` 的 signal 合并 lifetime、会话 abort 和 `AbortSignal.timeout`。宿主 `H/dsh-session/src/index.ts:65`、`:79`、`:1398-1407` 与 `H/dsh-agent/src/index.ts:528-536` 的事件形状与 payload 与代码一致；`H/dsh-session/src/index.ts:66-79` 说明 `session/event` 是 post-commit 同步发布，`:1061-1100` 的 `deriveMessages()` 是 surface 投影。`test/host.test.mjs:563-604` 覆盖会话/agent disposal 中止和状态清理。
- **子会话**：`watched()` 只用 `session.header.origin !== 'subagent'`（`lib/index.js:151-154`）；宿主 `H/dsh-session/src/types.ts:95-122` 的 `SessionHeader.origin` 与 `H/dsh-subagent/src/child-agent.ts:136-150` 的 `origin:'subagent'` 一致；`test/host.test.mjs:533-544` 覆盖默认忽略/开关打开。
- **跟随会话模型**：`reviewModelFor()` 读 `agent.session.requestHeader()?.config.model`，取不到回落配置值（`lib/index.js:163-172`）；`test/host.test.mjs:546-561` 覆盖固定模型和跟随模型。
- **安全字段/回显**：`Config` 的 `apiKey` 是 `.role('secret')`（`lib/index.js:54`）；宿主 `H/dsh-settings/src/schema.ts:19-31` 的 `plainSchema` 删除 secret 默认值，`H/dsh-settings/src/index.ts:302-341` 的 `redactSecrets` 在远程 describe 时移除 secret；`H/dsh-api-settings-controller/src/index.ts:103` 的远程读取固定 `redactSecrets: true`。`lib/client.js:166-178` 的 `draftOf()` 对 password 始终给空串，不回显已存 key；`test/client.test.mjs:73-85` 覆盖 slot 键和 bundle id。
- **插件页契约**：`plugins.row.config` 由 `H/dsh-client-ui-plugin-manager/src/client/index.ts:144` 声明；`config-ledger.ts:30-38` 的 key 是 `<package>#<rowId>`；`PluginManagerPage.tsx:677-715` 用 `rowConfigKey(pkg.name, row.rowId)` 和 `formFor(row.rowId)`；`slot-contract.ts:160-167` 与 `:189-195` 的 `ConfigPageForm` 形状与 `lib/client.js:334-411` 的使用方式一致。`cordis.patch.yml` 的 row id `drift-watch` 与 `client.js:61` 的 `dsh-drift-watch#drift-watch` 一致；`test/client.test.mjs:73-85` 从 patch 推导 row id 并断言。
- **配置页字段**：`lib/client.js:90-124` 的 13 个 live 字段与 `LIVE_FIELDS` 一致；`:199-239` 的 `editsOf()` 只写改动、空数字/空 secret 保持、`{{name}}` 在 reminder 上拒绝；`test/client.test.mjs:87-93`、`:152-257` 覆盖。`test/client.test.mjs:95-104` 覆盖 zh/en 字典键一致和 locale meta。
- **包/安装静态契约**：`package.json` 的 `main`、`exports`、`dsh.bundle.patch`、`dsh.client.platform`、`files`、`engines.dsh`、optional peer 与 `scripts/check.mjs` 的检查一致；`pnpm run check` 的静态部分通过。`engines.dsh` 是 `>=0.2.2-rc.5`，当前宿主正好 `0.2.2-rc.5`；Node 要求 `>=22`，当前 Node 24.18.1 满足。
- **实际门禁**：`pnpm run check` 退出码 0；75 个测试全部通过；`Test-Path $env:USERPROFILE\.dsh\profiles\web\node_modules\dsh-drift-watch` 为 `False`，插件确实未安装；本审查没有安装、没有改 profile。

## 4. 未决与需要用户拍板的点

1. **默认端点是否就是唯一部署端点；默认值是否应改成空/关闭以强制首次确认。** 当前默认 `active=true` + 明文 HTTP 私网地址 + 非空 model；若保留，必须由用户明确接受“安装即外发 + 明文传输”；若改为空白默认，则第一次检查不会发生，需在插件页显式配置。这个取舍直接影响安全与可用性，不能由实现自行决定。
2. **投递窗口如何定义。** 当前“只投给紧接下一步”在真实宿主里与异步判定冲突（BLOCKER-1）。可选方向：允许在判定返回后的第一个同轮 pre-step 投递（加一个最大步数/时间窗），或让检查在宿主可等待的边界同步完成（会阻塞），或只在工具批足够长的场景启用。需要用户决定“宁可多说一句”还是“宁可丢弃”。
3. **旧 profile 配置的处理。** `C:\Users\guwh\.dsh\profiles\web\cordis.patch.yml:548-555` 的 v0.5 块（含明文 `apiKey`）在当前安装流程下会被套用。删除它需要用户明确同意；不删除就安装，等于接受旧 key/旧键进入 0.6.0。建议在安装前单独处理，而不是安装后再说。
4. **“不删除任何内容”是否包括图片/附件字节和 assistant `source.replayState`。** 当前渲染只送 image/file 的引用元数据，不送字节；不送 `replayState` 和 `message.source` 整体。设计 §2.3.2/§2.3.1 明确承认这是 `deriveMessages()` 的边界，但 requirement §3.3 的字面 wording 是“除工具输出外不删除任何内容”。如果用户把“内容”理解为包括图片/附件正文，当前实现不满足；如果只以 `deriveMessages()` 投影为准，则不构成缺陷。需要口径确认。
5. **`maxPerSession` 用尽后仍无限送审的成本/数据策略。** 代码在 8 次提醒后仍每 30 次调用把完整会话发往端点（`lib/index.js:396-401` 只限制投递；`README.md:97`、`design.md` §4.11 明示）。这符合 v0.6 “持续看”的设计，但用户需要知道它不是数据外发预算；如果端点按 token 计费或数据敏感，应调大 interval 或关闭 active。
6. **`logInternal` 的 200 字符 error message。** `lib/index.js:192-199` 把任意内部异常 message 折叠后写日志；设计 §2.4 有意保留。当前没有证据表明某条实际错误会包含会话正文，因此本条是未决而不是 finding；如果用户要求日志绝对不含任何会话内容，应改成只记 `error.name`，或证明所有内部错误 message 都不含内容。
7. **实机 U1–U4、真实网关的 `max_tokens=60000`/`temperature=0` 接受性。** 文档已承认未执行；需要用户授权安装到临时 profile、用本地 mock 端点或真实网关验证。U4 只能人工观察，不能伪装成通过。
8. **`dist/` 里没有 0.6.0 tgz，最新历史包是 0.4.4。** `README.md:159-166` 说先 `pnpm pack` 再安装，但 `dist/` 里已有 0.4.4；如果人不看版本直接取“最新 tgz”，会装回失败版。需要用户确认安装时以 `package.json` 的 0.6.0 重新打包后的文件为准，或先清理/标记 `dist/`（清理也需要用户同意）。
9. **评审结论的效力。** `code-001` 的 PASS 基于 75（文档写 74）个离线测试和静态核对；`design-002` 的 PASS 没有覆盖“判定异步返回 vs pre-step”的竞态。在 BLOCKER-1 关闭前，这两个 PASS 不应被当作可安装/可交付的最终结论；至少需要一次针对真实 `ReactLoopAgent` 时序的复审。

## 5. 现有测试/评审的“自证”与覆盖不到的地方

1. **宿主测试不是宿主循环。** `test/host.test.mjs` 的 `makeHarness()` 只构造 `listeners`/`agents`/fake session（`:28-137`），`emitAssistant()` 直接 push 消息并调用 `session/event` 监听器（`:123-134`），`runPreStep()` 手动按逆序调用 `agent/pre-step` 监听器（`:143-162`）。它没有 `ReactLoopAgent.turn()`/`step()`，没有 `tools.execute`，没有 `turnEnds` 分支，也没有判定 HTTP 与任意 pre-step 的并发。它能证明监听器函数的局部行为，不能证明插件在真实 agent loop 里会投递。
2. **核心投递用例的真实性不足。** `seedPending()` 用 30 条纯文本 `assistant/message`（`:172-179`、`:123-134`）来制造“触发步”；真实宿主中无 tool-call 的 assistant 在正常无 inbox next-step 时会让 `step()` 返回 completed，`turn()` 随即结束，不会出现下一步 pre-step。`a normal drifting verdict delivers...`（`:301-324`）和 `an empty step whose assistant had no tool calls...`（`:352-366`）都建立在真实宿主不可达的“30 条纯文本 assistant 后还有 pre-step”之上；`a tool continuation...`（`:368-379`）虽然最后一条是 tool-call，但前面的 29 条纯文本在真实宿主会先结束轮次。它们证明的是 fake harness 的状态机，不是宿主的状态机。
3. **真实 `SessionStore` 用例只覆盖计数。** `test/host.test.mjs:606-667` 用真实 `SessionStore` 灌 90 条 `assistant/message`，验证 30/60/90 触发和 `seq`；但没有真实 `ReactLoopAgent`、没有工具批、没有 `turn()`/`pre-step`、没有判定并发。`verify-001.md:27-29` 把这类用例列为 U1/U3 的离线落地，U3 的“投递闸门”其实只测了手动调用监听器。
4. **U2 的“逐字”证据是合成 fixture。** `test/render.test.mjs` 的 5 角色/7 块是手工对象（`:23-87`），不是从真实 `SessionStore`/compaction/pruner 之后取出的投影；`a long text block...` 只用 `includes` + `length >=`（`:196-203`），没有断言“原文总量 + 框架行”的精确长度；没有长 `tool-call.arguments`、长 reasoning、空 tool content、真实 image/file 的端到端用例。`open-items.md:10` 承认了其中一部分。
5. **`review` 测试没有证明 signal 真的交给 fetch，也没有证明 `AbortSignal.timeout` 真的触发。** `test/review.test.mjs:106-111` 让 fetch 自己抛 `TimeoutError`，只测分类；没有断言 `init.signal` 是合并后的 signal，也没有用真实 timer。`oversize` 用例（`:164-168`）证明的是“完整读完后分类”，不是读取上限（见 MEDIUM-1）。
6. **客户端只测了 form model/注册，不测 React 页面。** `test/client.test.mjs` 用 `vm` 加载 bundle（`:44-64`），但不渲染 `ConfigPage`；没有覆盖 `form.state` 的 loading/ready/unavailable、`writable=false`、save 成功/失败、notice 生命周期、`clearApiKey` 的实际写入、`ConfigPage` 的 `t`/props 契约。`TYPE_TO_CONTROL` 也没有逐项断言（LOW-3）。
7. **插件卸载路径没有测试。** `test/host.test.mjs:77` 的 `effect(register){ register(); }` 不保留/调用 disposer，`ctx.on` 的返回 disposer 也被忽略；没有“卸载插件时 lifetime abort、监听器释放、在飞请求中止”的用例。生产代码写法与宿主常规写法一致，但测试没有证明。
8. **U1–U4 实机未执行。** `verify-001.md:31-35` 和 `HANDOFF.md:79-82` 已如实说明；不能把离线 75/75 当作真实宿主通过。U4 的“提醒让模型回到推进”在 BLOCKER-1 下没有发生条件。
9. **`code-001` 的“测试真实性”结论过宽。** `code-001.md:38` 声称“未发现恒真断言、自证断言或测试生成器与实现共用同一段代码的断言”；本审查认为 fake harness 的顺序恰好自证了“判定先于 pre-step”的路径，且 `code-001` 没有检查宿主 `turn()` 的并发。`design-002` 的 PASS（`design-002.md:5`、`:21`）也只检查了 step 编号的结构性，没有检查判定返回时刻与 pre-step 的相对顺序。
10. **文档/评审本身有 stale 副本。** `progress.md:18-22` 在“完成”记录之后仍保留“设计评审/实现/代码评审/验证/交付 未开始”的旧行；`HANDOFF.md:72` 与 `code-001.md:9` 的 74 与 `verify-001.md:10` 的 75 不一致。它们不影响运行，但会影响后续接手者对“当前状态”的判断。

## 6. 实际执行/读取的证据记录

- 门禁：在 `D:\Users\guwh\Documents\deepseek-harness\default-workspace\dsh-plugins\dsh-drift-watch` 执行 `pnpm run check`，退出码 `0`；输出 `tests 75`、`pass 75`、`fail 0`、`cancelled 0`、`skipped 0`。
- 安装状态：`Test-Path (Join-Path $env:USERPROFILE '.dsh\profiles\web\node_modules\dsh-drift-watch')` 返回 `False`；本审查没有安装。
- profile 残留：只读 `C:\Users\guwh\.dsh\profiles\web\cordis.patch.yml`，确认 `:548-555` 的 `- id: drift-watch` 块；其中 `apiKey` 值在本文件中以 `***` 处理，不复述。未修改该文件。
- 宿主版本：`D:\Program\nvm\v24.18.1\node_modules\@deepseek-ai\dsh\package.json` 的 `version` 为 `0.2.2-rc.5`。
- 本审查未运行任何安装、profile 写入、插件启用/禁用或真实网络判定请求；未修改任何现有文件，只写入本 `audit-001.md`。

## 7. 结论摘要

- **能否使用**：不能直接安装使用；核心提醒在真实宿主的异步判定/pre-step 竞态下通常被丢弃，默认配置又会在安装后把整段会话发往明文 HTTP 私网端点。
- **必须先处理**：BLOCKER-1（投递窗口/时序）与 BLOCKER-2（默认端点/首次确认）；HIGH-1（旧 profile 配置）在安装前处理。
- **可保留的部分**：14 字段配置契约、计数口径、整段 `deriveMessages()` 渲染、工具输出整条擦除、pre-step 不制造步骤的局部闸门、失败分类、密钥不回显、slot key、包静态契约；这些在“真实时序”之外未发现与设计/宿主冲突。
- **不能当作已通过的部分**：实机 U1–U4、真实网关 `max_tokens=60000`、真实 UI 页面渲染、插件卸载清理，以及任何依赖“判定在下一步之前完成”的结论。
