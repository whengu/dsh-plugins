/**
 * dsh-auto-continue — 轮次被 max-tokens 截断时，在同一轮内自动续写。
 *
 * ## 问题
 *
 * 提供方返回 `finish.kind === 'max-tokens'` 时，核心循环在该步直接返回并丢弃
 * 该步全部工具调用
 * （`dsh-agent-loop/src/agent.ts`：`if (finish.kind === 'max-tokens') return { kind: 'max-tokens' }`），
 * 轮次以 `max-tokens` 收尾；Web UI 渲染一条「已达到输出 token 上限」提示，
 * 并等人工发送「继续」。
 *
 * 子会话更糟：`dsh-subagent` 把 `max-tokens` 当成「没做完」上报父会话
 * （`dsh-subagent/src/continuation-messages.ts`：
 * `case 'max-tokens': return `${subject} ran out of room before it finished.``），
 * 父会话拿到的是一份未完成的交付。
 *
 * ## 机制（全部核对自本机安装的 dsh 0.2.2-rc.5 源码）
 *
 * 1. `agent/assistant-stream` 逐 chunk 转发模型输出，`finish` chunk 携带
 *    `reason.kind`（`dsh-agent-loop/src/assistant-stream.ts` 的 `push()`；
 *    字面量见 `dsh-llm/src/types.ts` 的 `FinishReasonMap`）。
 * 2. 轮次即将关闭前派发 `agent/turn-stopping`
 *    （`dsh-agent-loop/src/agent.ts`：`await this.dispatch.serial('agent/turn-stopping', ...)`
 *    位于 `if (turnEnds && this.inbox.nextStep.length === 0) break` **之前**）。
 * 3. 在该钩子内调用 `agent.steer()` 投递一条消息后，`inbox.nextStep` 非空，
 *    循环再走一步，轮次不关闭（`dsh-agent/src/runtime-types.ts` 原文：
 *    "a listener that objects steers (`agent.steer(...)`) and the machine
 *    re-reads its inbox: fresh steering runs another step, none closes the turn"）。
 *
 * ## 两条路径，按会话类型分开
 *
 * `turnEnds` 对 `max-tokens` 是**粘性**的
 * （`agent.ts`：`if (turnEnds === null || turnEnds.kind !== 'max-tokens') turnEnds = stepEnd`）：
 * 本轮只要截断过，之后即使续写正常完成，`turn/end` 的 reason 仍然是 `max-tokens`。
 * 这决定了两种会话要用不同做法。
 *
 * ### 主会话：同轮续写（`steer`）
 *
 * 在 `agent/turn-stopping` 里 `agent.steer()` 一条续写消息，`inbox.nextStep` 非空，
 * 循环再走一步，轮次不关闭。内容在同一轮内补全。`turn/end` 仍标 `max-tokens`，
 * 但主会话没有父会话等待结算，这个标记不影响任何下游判定。
 *
 * ### 子会话：开新轮（`followup`）
 *
 * 子会话的结算原因取自它**最后一个消费了工作的 `turn/end`**
 * （`dsh-subagent/src/lifecycle.ts` `epochStopReason`：
 * `case 'max-tokens': return 'max-tokens'`），而那个值被粘性固定为 `max-tokens`。
 * **同轮续写再完整也改不了它**——父会话仍会收到「ran out of room before it
 * finished」并接手。唯一的修复是让子会话的下一个 turn 正常收尾：
 * 在停轮钩子里 `followup` 一条消息，它进入 `next-turn`，本轮关闭后立刻开新轮，
 * 新轮以 `completed` 结束，父会话据此收到正常完成。
 *
 * `followup` 必须放在 `agent/turn-stopping`：`turn/end` 是在 append 发布边界内
 * 派发的，从它的监听器里投递会因 `session append cannot reenter while another
 * append is being published` 被丢弃（只剩一条 warning）。
 *
 * ### 为什么依赖「开新轮」而不是「改收尾原因」
 *
 * 插件没有权限改 `turn/end`，也不应该伪造收尾。能改变的只有「之后还跑不跑一个
 * 干净的轮次」。所以子会话必然多一次轮次边界——这是让父会话不接手的代价。
 *
 * ## 作用域
 *
 * 监听器绑定在根 context，主会话与子会话都会处理：子会话走 `followup`，
 * 主会话走 `steer`。
 *
 * ## 已知限制
 *
 * 主会话续写后 `turn/end` 仍是 `max-tokens`，Web UI 仍可能显示「已达到输出
 * token 上限」提示条。**内容已经续全**，提示条只反映「本轮曾发生过截断」。
 * 本插件不改会话日志，也不伪造 `turn/end`。
 *
 * @module dsh-auto-continue
 */

import { randomUUID } from 'node:crypto'

/** Stable plugin id for the Loader row. */
export const name = 'dsh-auto-continue'

/** The agent registry, needed to map a durable `turn/end` back to its Agent. */
export const inject = ['agents']

/** Source kind for injected continuation messages; `form: 'notice'` is the runtime vocabulary. */
const SOURCE_KIND = 'auto-continue'

/** `boundContextSummary` bound in `dsh-llm/src/message.ts`. */
const SUMMARY_MAX_CHARS = 120

/** Defaults for every tunable in `Config`. */
const DEFAULTS = Object.freeze({
  enabled: true,
  maxInTurn: 2,
  emptyGiveUp: 2,
  maxRounds: 2,
  text: '继续',
  summary: '自动续写',
})

/**
 * Validate and normalize the Loader row's `config`.
 *
 * Illegal values fail loud rather than silently falling back: a typo that
 * disables the guard, or sets it to zero continuations, must not look like it
 * works.
 *
 * @param raw - `config` from the plugin's `cordis.patch.yml` entry.
 * @returns the resolved configuration.
 */
export function resolveConfig(raw) {
  const cfg = raw === undefined || raw === null ? {} : raw
  if (typeof cfg !== 'object' || Array.isArray(cfg)) {
    throw new TypeError(`${name}: config 必须是一个对象`)
  }

  const enabled = cfg.enabled === undefined ? DEFAULTS.enabled : cfg.enabled
  if (typeof enabled !== 'boolean') {
    throw new TypeError(`${name}: enabled 必须是布尔值`)
  }

  const maxInTurn = cfg.maxInTurn === undefined ? DEFAULTS.maxInTurn : cfg.maxInTurn
  if (!Number.isSafeInteger(maxInTurn) || maxInTurn < 0) {
    throw new TypeError(`${name}: maxInTurn 必须是不小于 0 的整数`)
  }

  const emptyGiveUp = cfg.emptyGiveUp === undefined ? DEFAULTS.emptyGiveUp : cfg.emptyGiveUp
  if (!Number.isSafeInteger(emptyGiveUp) || emptyGiveUp < 0) {
    throw new TypeError(`${name}: emptyGiveUp 必须是不小于 0 的整数`)
  }

  const maxRounds = cfg.maxRounds === undefined ? DEFAULTS.maxRounds : cfg.maxRounds
  if (!Number.isSafeInteger(maxRounds) || maxRounds < 0) {
    throw new TypeError(`${name}: maxRounds 必须是不小于 0 的整数`)
  }

  const text = cfg.text === undefined ? DEFAULTS.text : cfg.text
  if (typeof text !== 'string' || text.trim() === '') {
    throw new TypeError(`${name}: text 必须是非空字符串`)
  }

  const summary = cfg.summary === undefined ? DEFAULTS.summary : cfg.summary
  if (typeof summary !== 'string') {
    throw new TypeError(`${name}: summary 必须是字符串`)
  }

  return { enabled, maxInTurn, emptyGiveUp, maxRounds, text, summary }
}

/**
 * Bound one summary exactly as the runtime's `boundContextSummary` does.
 *
 * @param summary - the producer's one-line account.
 * @returns the account, ellipsized at the runtime bound.
 */
function boundSummary(summary) {
  return summary.length <= SUMMARY_MAX_CHARS
    ? summary
    : `${summary.slice(0, SUMMARY_MAX_CHARS - 1)}…`
}

/**
 * Build one frozen continuation message.
 *
 * The shape mirrors what `createUserMessage` produces (`role: 'user'`, text
 * blocks, a producer-named source) and is frozen here for the same reason:
 * context messages are published to the session log. This plugin keeps zero
 * runtime dependencies, so it does not import the harness factory.
 *
 * @param text - model-facing continuation instruction.
 * @param summary - one-line account shown in the collapsed notice row.
 * @param turn - turn that produced the truncation, recorded for attribution.
 * @returns an immutable user-role message.
 */
function continuationMessage(text, summary, turn) {
  return Object.freeze({
    id: randomUUID(),
    role: 'user',
    content: Object.freeze([
      Object.freeze({ type: 'text', text }),
    ]),
    source: Object.freeze({
      kind: SOURCE_KIND,
      form: 'notice',
      summary: boundSummary(summary),
      turn,
    }),
  })
}

/**
 * Whether a human already queued input that a continuation would pre-empt.
 *
 * The stop boundary only dispatches when `nextStep` is empty, so a steering
 * message from the user already prevents it. A message parked in `nextTurn`,
 * however, does not: without this check the plugin would inject「继续」ahead of
 * a user who was trying to stop or redirect the turn.
 *
 * @param agent - the Agent whose inbox is read.
 * @returns whether human input is waiting.
 */
function humanQueued(agent) {
  const inbox = agent.inbox
  if (inbox === undefined) return false
  const queued = [...inbox.nextTurn ?? [], ...inbox.nextStep ?? []]
  return queued.some((message) => {
    const kind = message?.source?.kind
    return kind === 'user' || kind === 'retry'
  })
}

/**
 * Whether this Agent belongs to a subagent session.
 *
 * `SessionHeader.origin` is the documented discriminator: presence of
 * `parentSession` alone does not classify a session, historical ordinary forks
 * may retain it (`dsh-session/src/types.ts`).
 *
 * @param agent - the Agent to classify.
 * @returns whether a parent Agent is waiting on this one's settlement.
 */
function isSubagent(agent) {
  return agent.session?.header?.origin === 'subagent'
}

/**
 * Register the listeners.
 *
 * Scope is deliberately the root context. A subagent gets a fresh turn because
 * its settlement reason comes from the sticky truncation, while a main session
 * continues inside the same turn; both are handled here.
 *
 * @param ctx - the plugin context.
 * @param rawConfig - Loader row `config`.
 */
export function apply(ctx, rawConfig) {
  const cfg = resolveConfig(rawConfig)
  if (!cfg.enabled) return

  /** Attempt identity allocator to the turn/step that opened it. */
  const attempts = new WeakMap()
  /** Last settled attempt per Agent: the only fact that decides continuation. */
  const lastFinish = new WeakMap()
  /** Per-turn same-turn steering budget, rebuilt on every new turn. */
  const budget = new WeakMap()
  /** Fresh turns already opened automatically, reset by a clean turn. */
  const chain = new WeakMap()
  /** Consecutive output-less truncations; spans turns so a child cannot loop. */
  const emptyStreak = new WeakMap()
  /** Latest turn that truncated, so a later tool call in it can be rescued. */
  const tainted = new WeakMap()

  const log = (message) => {
    try {
      ctx.logger?.info?.(`${name}: ${message}`)
    } catch {
      // A logging failure must never turn a truncation into a dead turn.
    }
  }

  ctx.on('agent/assistant-stream', ({ agent, frame }) => {
    let open = attempts.get(agent)
    if (open === undefined) {
      open = new Map()
      attempts.set(agent, open)
    }
    if (frame.type === 'start') {
      open.set(frame.attemptId, { turn: frame.turn, step: frame.step, sawOutput: false })
      return
    }
    if (frame.type === 'end') {
      open.delete(frame.attemptId)
      return
    }
    // `chunk` frames carry no turn/step; they inherit it from their `start`.
    const entry = open.get(frame.attemptId)
    if (entry === undefined) return
    // Any non-empty delta counts as output, including `tool-call-delta`: a
    // model cut off mid tool arguments did write something, and counting only
    // text here would let `emptyGiveUp` abandon exactly the truncation it
    // targets.
    if ((frame.chunk.type === 'text-delta' || frame.chunk.type === 'reasoning-delta')
      && frame.chunk.text.length > 0) {
      entry.sawOutput = true
      return
    }
    if (frame.chunk.type === 'tool-call-delta' && frame.chunk.argumentsDelta.length > 0) {
      entry.sawOutput = true
      return
    }
    if (frame.chunk.type === 'finish') {
      lastFinish.set(agent, {
        turn: entry.turn,
        step: entry.step,
        kind: frame.chunk.reason?.kind,
        sawOutput: entry.sawOutput,
      })
    }
  })

  /**
   * Queue one continuation as a fresh turn and spend one resumption.
   *
   * Call only from `agent/turn-stopping`: `turn/end` is published inside an
   * open append boundary, where this would be rejected and dropped.
   *
   * @param agent - the Agent to resume.
   * @param turn - the turn that asked for the resumption.
   * @returns whether a fresh turn was queued.
   */
  function resumeNewTurn(agent, turn) {
    const rounds = chain.get(agent) ?? 0
    if (cfg.maxRounds <= 0 || rounds >= cfg.maxRounds) {
      log(`turn ${turn} 续轮已达上限 ${cfg.maxRounds}，停止自动续写`)
      return false
    }
    try {
      // The runtime returns `void`; `!== false` is future-proofing for a
      // version that reports rejection instead of throwing.
      if (agent.followup(continuationMessage(cfg.text, `${cfg.summary}（第 ${rounds + 1} 次）`, turn)) === false) {
        log(`turn ${turn} 续轮投递被拒绝`)
        return false
      }
    } catch (error) {
      log(`turn ${turn} 续轮投递失败：${error instanceof Error ? error.message : String(error)}`)
      return false
    }
    chain.set(agent, rounds + 1)
    log(`turn ${turn} 开新轮续写 ${rounds + 1}/${cfg.maxRounds}`)
    return true
  }

  ctx.on('agent/turn-stopping', ({ agent, turn }) => {
    const finish = lastFinish.get(agent)
    if (finish === undefined || finish.turn !== turn) return

    // A non-truncating finish with output means the model recovered: the idle
    // streak must reset even though this turn's `turn/end` stays `max-tokens`
    // (sticky) and the `session/event` reset below will therefore skip it.
    if (finish.kind !== 'max-tokens' && finish.sawOutput) emptyStreak.set(agent, 0)

    // A tool call after this turn truncated: the sticky ending closes the turn
    // before the model reads the result. A fresh turn starts from a clean
    // `turnEnds`, so the result is read there. This applies to both session
    // kinds — a main session would otherwise strand the result until the human
    // happens to send something.
    if (finish.kind === 'tool-calls') {
      if (tainted.get(agent) !== turn) return
      lastFinish.delete(agent)
      if (humanQueued(agent)) {
        log(`turn ${turn} 已有用户输入排队，不续轮`)
        return
      }
      if (resumeNewTurn(agent, turn)) tainted.delete(agent)
      return
    }

    if (finish.kind !== 'max-tokens') return

    // The idle streak spans turns: a child that only ever returns an empty
    // truncation must stop after `emptyGiveUp`, not restart the count on every
    // fresh turn.
    const streak = finish.sawOutput ? 0 : (emptyStreak.get(agent) ?? 0) + 1
    emptyStreak.set(agent, streak)
    if (cfg.emptyGiveUp > 0 && streak >= cfg.emptyGiveUp) {
      lastFinish.delete(agent)
      log(`turn ${turn} 连续 ${streak} 次截断且无任何输出，停止续写`)
      return
    }

    // A human who is already typing wins over an automatic continuation.
    if (humanQueued(agent)) {
      lastFinish.delete(agent)
      log(`turn ${turn} 已有用户输入排队，让位不续写`)
      return
    }

    tainted.set(agent, turn)

    // A subagent's settlement reason is the reason of its last consuming
    // `turn/end` (`dsh-subagent/src/lifecycle.ts` `epochStopReason`), and that
    // reason is the sticky `max-tokens`. Continuing inside THIS turn cannot
    // change it, so the parent would still be told the child「ran out of
    // room」and take the work over. A fresh turn ends cleanly and repairs the
    // settlement, so the child keeps the work it was given.
    if (isSubagent(agent)) {
      lastFinish.delete(agent)
      if (resumeNewTurn(agent, turn)) tainted.delete(agent)
      return
    }

    let state = budget.get(agent)
    if (state === undefined || state.turn !== turn) {
      state = { turn, steers: 0 }
      budget.set(agent, state)
    }
    if (state.steers >= cfg.maxInTurn) {
      lastFinish.delete(agent)
      log(`turn ${turn} 已达到续写上限 ${cfg.maxInTurn} 次，交还人工`)
      return
    }

    const next = state.steers + 1
    let accepted = true
    try {
      // `steer` returns void today; a future `false` means the inbox refused it.
      accepted = agent.steer(continuationMessage(cfg.text, `${cfg.summary}（第 ${next} 次）`, turn)) !== false
    } catch (error) {
      log(`turn ${turn} 投递续写失败：${error instanceof Error ? error.message : String(error)}`)
      lastFinish.delete(agent)
      return
    }
    if (!accepted) {
      log(`turn ${turn} 续写投递被拒绝`)
      lastFinish.delete(agent)
      return
    }

    state.steers = next
    // Consume this settlement: the follow-up step publishes its own finish.
    lastFinish.delete(agent)
    log(`turn ${turn} 检测到 max-tokens，同轮自动续写 ${next}/${cfg.maxInTurn}`)
  })

  // The resumption chain is only reset by a turn that ends cleanly. A sticky
  // `max-tokens` ending keeps it advancing, so a child that truncates forever
  // still stops once `maxRounds` is spent.
  //
  // This listener never injects input: `turn/end` is appended inside an open
  // publication boundary, and any nested `session.append` from here rejects
  // with "session append cannot reenter while another append is being
  // published" (the message would be dropped with only a warning). All
  // injection happens in `agent/turn-stopping`, which is not on that boundary.
  ctx.on('session/event', (session, event) => {
    if (event?.type !== 'turn/end') return
    if (event.data?.reason?.kind === 'max-tokens') return
    const agent = ctx.agents?.get(session.id)
    if (agent === undefined) return
    chain.set(agent, 0)
    emptyStreak.set(agent, 0)
    tainted.delete(agent)
  })
}
