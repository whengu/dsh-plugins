/**
 * Local self-test for dsh-auto-continue.
 *
 * Runs entirely offline against a fake context and fake Agents; it never
 * touches a profile, a session log, or a model. It pins the decision logic the
 * plugin exists for: which settlement continues a turn, how many times, and
 * when it must stop.
 *
 * The fake shapes follow the documented contracts exercised by the plugin:
 * `agent/assistant-stream` frames carry `start{attemptId,turn,step}`,
 * `chunk{attemptId,chunk}` and `end{attemptId}`, and `agent/turn-stopping`
 * carries `{agent,turn}`.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { apply, name, resolveConfig } from '../lib/index.js'

/** A minimal cordis-like context that records listeners and replays events. */
function makeContext() {
  const handlers = new Map()
  const logs = []
  const agents = new Map()
  return {
    handlers,
    logs,
    agents,
    ctx: {
      on(event, listener) {
        const list = handlers.get(event) ?? []
        list.push(listener)
        handlers.set(event, list)
        return () => {}
      },
      agents: {
        get(sessionId) {
          return agents.get(sessionId)
        },
      },
      logger: { info: (line) => logs.push(line) },
    },
    emit(event, ...args) {
      for (const listener of handlers.get(event) ?? []) listener(...args)
    },
  }
}

/** A fake Agent that records what it was steered with. */
function makeAgent(options = {}) {
  const sessionId = options.sessionId ?? 'session-1'
  const steered = []
  const followed = []
  return {
    id: options.id ?? 'agent-1',
    sessionId,
    session: {
      id: sessionId,
      header: options.origin === undefined ? {} : { origin: options.origin },
    },
    steered,
    followed,
    inbox: { nextTurn: [], nextStep: [] },
    steer(message) {
      if (options.throwOnSteer === true) throw new Error('steer exploded')
      steered.push(message)
      return options.steerResult
    },
    followup(message) {
      if (options.throwOnFollowup === true) throw new Error('followup exploded')
      followed.push(message)
      // Model the inbox effect: the caller's next turn is really opened by
      // `inbox.hasPending`, so a fake that only records the call cannot prove
      // a turn starts.
      if (options.followupResult !== false) this.inbox.nextTurn.push(message)
      return options.followupResult
    },
  }
}

/**
 * Publish one complete model attempt.
 *
 * @param emit - the fake context's event replayer.
 * @param agent - the Agent the attempt belongs to.
 * @param spec.turn - turn number carried by the `start` frame.
 * @param spec.step - step number carried by the `start` frame.
 * @param spec.kind - finish reason kind (`max-tokens`, `stop`, `tool-calls`, ...).
 * @param spec.text - text produced before the finish, or null for none.
 * @returns the attempt id, so a caller can assert on it.
 */
function streamAttempt(emit, agent, { turn, step, kind, text = 'partial output' }) {
  const attemptId = `attempt-${turn}-${step}-${Math.random().toString(16).slice(2)}`
  emit('agent/assistant-stream', {
    agent,
    frame: { type: 'start', attemptId, revision: 1, turn, step },
  })
  if (text !== null) {
    emit('agent/assistant-stream', {
      agent,
      frame: {
        type: 'chunk', attemptId, revision: 2, index: 0, time: 0,
        chunk: { type: 'text-delta', index: 0, text },
      },
    })
  }
  emit('agent/assistant-stream', {
    agent,
    frame: {
      type: 'chunk', attemptId, revision: 3, index: 1, time: 0,
      chunk: { type: 'finish', reason: { kind } },
    },
  })
  emit('agent/assistant-stream', {
    agent,
    frame: {
      type: 'end', attemptId, revision: 4, index: 2,
      outcome: { kind: 'committed', eventType: 'assistant/message', seq: 1 },
    },
  })
  return attemptId
}

/** Close a turn the way the loop does: dispatch the serial stop boundary. */
function stopTurn(emit, agent, turn) {
  emit('agent/turn-stopping', { agent, turn })
}

/** Append the durable `turn/end` the loop writes after the boundary. */
function endTurn(emit, agent, turn, kind = 'max-tokens') {
  emit('session/event', { id: agent.sessionId }, { type: 'turn/end', data: { turn, reason: { kind } } })
}

test('exports the Loader id', () => {
  assert.equal(name, 'dsh-auto-continue')
})

test('the injected continuation message is exactly the configured text', () => {
  // The requirement is a bare「继续」: a model writing off the rails recovers
  // from a plain continue, and any extra instruction only adds noise.
  const env = makeContext()
  apply(env.ctx, {})
  const agent = makeAgent()

  streamAttempt(env.emit, agent, { turn: 1, step: 1, kind: 'max-tokens' })
  stopTurn(env.emit, agent, 1)

  assert.equal(agent.steered[0].content[0].text, '继续')
})

test('a max-tokens settlement continues the same turn exactly once', () => {
  const { ctx, emit } = makeContext()
  apply(ctx, {})
  const agent = makeAgent()

  streamAttempt(emit, agent, { turn: 1, step: 1, kind: 'max-tokens' })
  stopTurn(emit, agent, 1)

  assert.equal(agent.steered.length, 1, 'one continuation was injected')
  assert.equal(agent.steered[0].role, 'user')
  assert.equal(agent.steered[0].source.kind, 'auto-continue')
  assert.equal(agent.steered[0].source.form, 'notice')
  assert.equal(agent.steered[0].source.turn, 1)
  assert.match(agent.steered[0].source.summary, /自动续写/)
  assert.equal(agent.steered[0].content.length, 1)
  assert.equal(agent.steered[0].content[0].type, 'text')
  assert.ok(agent.steered[0].content[0].text.length > 0)
  assert.match(agent.steered[0].id, /^[0-9a-f-]{36}$/, 'id is a uuid string')
})

test('the injected message is deeply frozen', () => {
  const { ctx, emit } = makeContext()
  apply(ctx, {})
  const agent = makeAgent()
  streamAttempt(emit, agent, { turn: 1, step: 1, kind: 'max-tokens' })
  stopTurn(emit, agent, 1)

  const message = agent.steered[0]
  assert.ok(Object.isFrozen(message))
  assert.ok(Object.isFrozen(message.content))
  assert.ok(Object.isFrozen(message.content[0]))
  assert.ok(Object.isFrozen(message.source))
})

test('a completed settlement never continues', () => {
  const { ctx, emit } = makeContext()
  apply(ctx, {})
  const agent = makeAgent()

  streamAttempt(emit, agent, { turn: 1, step: 1, kind: 'stop' })
  stopTurn(emit, agent, 1)

  assert.equal(agent.steered.length, 0)
})

test('a tool-calls settlement never continues', () => {
  const { ctx, emit } = makeContext()
  apply(ctx, {})
  const agent = makeAgent()

  streamAttempt(emit, agent, { turn: 1, step: 1, kind: 'tool-calls' })
  stopTurn(emit, agent, 1)

  assert.equal(agent.steered.length, 0)
})

test('the per-turn budget stops at maxInTurn and yields to the human', () => {
  const { ctx, emit } = makeContext()
  apply(ctx, { maxInTurn: 2 })
  const agent = makeAgent()

  // Three consecutive truncations in one turn: two continuations, then stop.
  for (const step of [1, 2, 3]) {
    streamAttempt(emit, agent, { turn: 1, step, kind: 'max-tokens' })
    stopTurn(emit, agent, 1)
  }

  assert.equal(agent.steered.length, 2)
})

test('a later turn gets a fresh budget', () => {
  const { ctx, emit } = makeContext()
  apply(ctx, { maxInTurn: 1 })
  const agent = makeAgent()

  streamAttempt(emit, agent, { turn: 1, step: 1, kind: 'max-tokens' })
  stopTurn(emit, agent, 1)
  streamAttempt(emit, agent, { turn: 1, step: 2, kind: 'max-tokens' })
  stopTurn(emit, agent, 1)
  assert.equal(agent.steered.length, 1, 'turn 1 spent its only continuation')

  streamAttempt(emit, agent, { turn: 2, step: 1, kind: 'max-tokens' })
  stopTurn(emit, agent, 2)
  assert.equal(agent.steered.length, 2, 'turn 2 starts with a full budget')
})

test('a settlement from a different turn does not continue this one', () => {
  const { ctx, emit } = makeContext()
  apply(ctx, {})
  const agent = makeAgent()

  streamAttempt(emit, agent, { turn: 1, step: 1, kind: 'max-tokens' })
  stopTurn(emit, agent, 2)

  assert.equal(agent.steered.length, 0)
})

test('repeated empty truncations give up instead of burning tokens', () => {
  const { ctx, emit, logs } = makeContext()
  apply(ctx, { maxInTurn: 10, emptyGiveUp: 2 })
  const agent = makeAgent()

  // No text produced before the finish: the model cannot write.
  streamAttempt(emit, agent, { turn: 1, step: 1, kind: 'max-tokens', text: null })
  stopTurn(emit, agent, 1)
  assert.equal(agent.steered.length, 1, 'the first empty truncation still gets one try')

  streamAttempt(emit, agent, { turn: 1, step: 2, kind: 'max-tokens', text: null })
  stopTurn(emit, agent, 1)
  assert.equal(agent.steered.length, 1, 'the second empty truncation gives up')
  assert.ok(logs.some((line) => line.includes('停止续写')))
})

test('an empty truncation after real output still continues', () => {
  const { ctx, emit } = makeContext()
  apply(ctx, { maxInTurn: 2, emptyGiveUp: 1 })
  const agent = makeAgent()

  streamAttempt(emit, agent, { turn: 1, step: 1, kind: 'max-tokens', text: 'real text' })
  stopTurn(emit, agent, 1)
  assert.equal(agent.steered.length, 1)
})

test('a truncation inside tool arguments is not treated as idle', () => {
  const env = makeContext()
  apply(env.ctx, { emptyGiveUp: 1 })
  const agent = makeAgent()

  // The model was writing a tool call when the cap hit: no text, but real
  // output. `emptyGiveUp` must not abandon this one.
  const attemptId = 'tool-args-truncation'
  env.emit('agent/assistant-stream', {
    agent,
    frame: { type: 'start', attemptId, revision: 1, turn: 1, step: 1 },
  })
  env.emit('agent/assistant-stream', {
    agent,
    frame: {
      type: 'chunk', attemptId, revision: 2, index: 0, time: 0,
      chunk: { type: 'tool-call-delta', index: 0, id: 'call-1', name: 'write', argumentsDelta: '{"path":' },
    },
  })
  env.emit('agent/assistant-stream', {
    agent,
    frame: {
      type: 'chunk', attemptId, revision: 3, index: 1, time: 0,
      chunk: { type: 'finish', reason: { kind: 'max-tokens' } },
    },
  })
  stopTurn(env.emit, agent, 1)

  assert.equal(agent.steered.length, 1, 'tool arguments count as output')
})

test('reasoning-only output counts as output, not as an idle truncation', () => {
  const { ctx, emit } = makeContext()
  apply(ctx, { maxInTurn: 2, emptyGiveUp: 1 })
  const agent = makeAgent()

  // A thinking model cut off mid-thought: no text block, only reasoning.
  const attemptId = 'reasoning-only'
  emit('agent/assistant-stream', {
    agent,
    frame: { type: 'start', attemptId, revision: 1, turn: 1, step: 1 },
  })
  emit('agent/assistant-stream', {
    agent,
    frame: {
      type: 'chunk', attemptId, revision: 2, index: 0, time: 0,
      chunk: { type: 'reasoning-delta', index: 0, text: 'thinking hard' },
    },
  })
  emit('agent/assistant-stream', {
    agent,
    frame: {
      type: 'chunk', attemptId, revision: 3, index: 1, time: 0,
      chunk: { type: 'finish', reason: { kind: 'max-tokens' } },
    },
  })
  stopTurn(emit, agent, 1)

  assert.equal(agent.steered.length, 1, 'reasoning output keeps emptyGiveUp from firing')
})

test('a rejected steer is not counted as a continuation', () => {
  const { ctx, emit } = makeContext()
  apply(ctx, { maxInTurn: 2 })
  const agent = makeAgent({ steerResult: false })

  streamAttempt(emit, agent, { turn: 1, step: 1, kind: 'max-tokens' })
  stopTurn(emit, agent, 1)

  // The fake records the call, but the budget must not advance on rejection.
  assert.equal(agent.steered.length, 1)
  streamAttempt(emit, agent, { turn: 1, step: 2, kind: 'max-tokens' })
  stopTurn(emit, agent, 1)
  assert.equal(agent.steered.length, 2, 'both attempts were still allowed to try')
})

test('a throwing steer cannot escape the stop boundary', () => {
  const { ctx, emit, logs } = makeContext()
  apply(ctx, {})
  const agent = makeAgent({ throwOnSteer: true })

  streamAttempt(emit, agent, { turn: 1, step: 1, kind: 'max-tokens' })
  assert.doesNotThrow(() => stopTurn(emit, agent, 1))
  assert.ok(logs.some((line) => line.includes('投递续写失败')))
})

test('state is isolated per Agent', () => {
  const { ctx, emit } = makeContext()
  apply(ctx, { maxInTurn: 1 })
  const first = makeAgent({ id: 'a' })
  const second = makeAgent({ id: 'b' })

  streamAttempt(emit, first, { turn: 1, step: 1, kind: 'max-tokens' })
  stopTurn(emit, first, 1)
  streamAttempt(emit, second, { turn: 1, step: 1, kind: 'max-tokens' })
  stopTurn(emit, second, 1)

  assert.equal(first.steered.length, 1)
  assert.equal(second.steered.length, 1)
})

test('a session without an origin header is treated as a main session', () => {
  const env = makeContext()
  apply(env.ctx, {})
  const agent = makeAgent()
  env.agents.set(agent.sessionId, agent)

  streamAttempt(env.emit, agent, { turn: 1, step: 1, kind: 'max-tokens' })
  stopTurn(env.emit, agent, 1)

  assert.equal(agent.steered.length, 1)
  assert.equal(agent.followed.length, 0)
})

test('enabled: false registers nothing', () => {
  const { ctx, handlers } = makeContext()
  apply(ctx, { enabled: false })
  assert.equal(handlers.size, 0)
})

test('an unknown trailing frame is ignored', () => {
  const { ctx, emit } = makeContext()
  apply(ctx, {})
  const agent = makeAgent()

  emit('agent/assistant-stream', { agent, frame: { type: 'chunk', attemptId: 'ghost', revision: 1, index: 0, time: 0, chunk: { type: 'finish', reason: { kind: 'max-tokens' } } } })
  stopTurn(emit, agent, 1)

  assert.equal(agent.steered.length, 0, 'a finish without a start has no turn to attribute')
})

test('config validation fails loud', () => {
  assert.throws(() => resolveConfig('nope'), /必须是一个对象/)
  assert.throws(() => resolveConfig({ enabled: 'yes' }), /enabled 必须是布尔值/)
  assert.throws(() => resolveConfig({ maxInTurn: -1 }), /maxInTurn/)
  assert.throws(() => resolveConfig({ maxInTurn: 1.5 }), /maxInTurn/)
  assert.throws(() => resolveConfig({ emptyGiveUp: -2 }), /emptyGiveUp/)
  assert.throws(() => resolveConfig({ text: '   ' }), /text 必须是非空字符串/)
  assert.throws(() => resolveConfig({ summary: 5 }), /summary 必须是字符串/)
})

test('config defaults are the documented ones', () => {
  const resolved = resolveConfig(undefined)
  assert.deepEqual(resolved, {
    enabled: true,
    maxInTurn: 2,
    emptyGiveUp: 2,
    maxRounds: 2,
    text: resolved.text,
    summary: '自动续写',
  })
  assert.ok(resolved.text.length > 0)
})

test('maxInTurn: 0 disables continuation without disabling the plugin', () => {
  const { ctx, handlers, emit } = makeContext()
  apply(ctx, { maxInTurn: 0 })
  assert.ok(handlers.size > 0, 'listeners are still registered')
  const agent = makeAgent()

  streamAttempt(emit, agent, { turn: 1, step: 1, kind: 'max-tokens' })
  stopTurn(emit, agent, 1)

  assert.equal(agent.steered.length, 0)
})

// --- subagent: fresh turn -------------------------------------------------

test('a subagent truncation opens a new turn instead of steering', () => {
  const env = makeContext()
  apply(env.ctx, {})
  const agent = makeAgent({ origin: 'subagent' })
  env.agents.set(agent.sessionId, agent)

  streamAttempt(env.emit, agent, { turn: 1, step: 1, kind: 'max-tokens' })
  stopTurn(env.emit, agent, 1)

  // Steering would keep the sticky `max-tokens` ending, so the parent would
  // still be told the child「ran out of room」. Only a fresh turn settles clean.
  assert.equal(agent.steered.length, 0, 'a subagent must not continue inside the sticky turn')
  assert.equal(agent.followed.length, 1, 'a fresh turn gives a clean settlement')
  assert.equal(agent.inbox.nextTurn.length, 1, 'the fresh turn is actually queued in the inbox')
  assert.equal(agent.inbox.nextStep.length, 0, 'nothing steers into this turn')
  assert.equal(agent.followed[0].role, 'user')
  assert.equal(agent.followed[0].source.kind, 'auto-continue')
  assert.equal(agent.followed[0].source.form, 'notice')
  assert.equal(agent.followed[0].source.turn, 1)
})

test('a main session continues inside the same turn and never reopens', () => {
  const env = makeContext()
  apply(env.ctx, {})
  const agent = makeAgent()
  env.agents.set(agent.sessionId, agent)

  streamAttempt(env.emit, agent, { turn: 1, step: 1, kind: 'max-tokens' })
  stopTurn(env.emit, agent, 1)

  assert.equal(agent.steered.length, 1)
  assert.equal(agent.followed.length, 0, 'no parent is waiting on a main session')
})

test('the subagent resumption chain stops at maxRounds', () => {
  const env = makeContext()
  apply(env.ctx, { maxRounds: 2 })
  const agent = makeAgent({ origin: 'subagent' })
  env.agents.set(agent.sessionId, agent)

  for (const turn of [1, 2, 3, 4]) {
    streamAttempt(env.emit, agent, { turn, step: 1, kind: 'max-tokens' })
    stopTurn(env.emit, agent, turn)
    endTurn(env.emit, agent, turn, 'max-tokens')
  }

  assert.equal(agent.followed.length, 2, 'two resumptions, then the parent takes over')
})

test('a clean turn resets the subagent resumption chain', () => {
  const env = makeContext()
  apply(env.ctx, { maxRounds: 1 })
  const agent = makeAgent({ origin: 'subagent' })
  env.agents.set(agent.sessionId, agent)

  streamAttempt(env.emit, agent, { turn: 1, step: 1, kind: 'max-tokens' })
  stopTurn(env.emit, agent, 1)
  endTurn(env.emit, agent, 1, 'max-tokens')
  assert.equal(agent.followed.length, 1)

  // A clean turn clears the counter...
  endTurn(env.emit, agent, 2, 'completed')

  // ...so turn 3 may resume again.
  streamAttempt(env.emit, agent, { turn: 3, step: 1, kind: 'max-tokens' })
  stopTurn(env.emit, agent, 3)
  assert.equal(agent.followed.length, 2)
})

test('a subagent whose followup throws does not break the stop boundary', () => {
  const env = makeContext()
  apply(env.ctx, {})
  const agent = makeAgent({ origin: 'subagent', throwOnFollowup: true })
  env.agents.set(agent.sessionId, agent)

  streamAttempt(env.emit, agent, { turn: 1, step: 1, kind: 'max-tokens' })
  assert.doesNotThrow(() => stopTurn(env.emit, agent, 1))
  assert.ok(env.logs.some((line) => line.includes('续轮投递失败')))
})

test('a rejected subagent followup spends no budget', () => {
  const env = makeContext()
  apply(env.ctx, { maxRounds: 1 })
  const agent = makeAgent({ origin: 'subagent', followupResult: false })
  env.agents.set(agent.sessionId, agent)

  streamAttempt(env.emit, agent, { turn: 1, step: 1, kind: 'max-tokens' })
  stopTurn(env.emit, agent, 1)
  assert.equal(agent.followed.length, 1)

  streamAttempt(env.emit, agent, { turn: 2, step: 1, kind: 'max-tokens' })
  stopTurn(env.emit, agent, 2)
  assert.equal(agent.followed.length, 2, 'a rejected followup is retried instead of spending the budget')
})

test('turn/end never injects input', () => {
  const env = makeContext()
  apply(env.ctx, {})
  const agent = makeAgent({ origin: 'subagent' })
  env.agents.set(agent.sessionId, agent)

  // `turn/end` is published inside an open append boundary. Injecting from
  // its listener rejects with "session append cannot reenter while another
  // append is being published", so all injection happens at turn-stopping.
  endTurn(env.emit, agent, 1, 'max-tokens')
  assert.equal(agent.followed.length, 0)
  assert.equal(agent.steered.length, 0)
})

test('an empty subagent truncation stops after emptyGiveUp across turns', () => {
  const env = makeContext()
  apply(env.ctx, { emptyGiveUp: 2, maxRounds: 10 })
  const agent = makeAgent({ origin: 'subagent' })
  env.agents.set(agent.sessionId, agent)

  streamAttempt(env.emit, agent, { turn: 1, step: 1, kind: 'max-tokens', text: null })
  stopTurn(env.emit, agent, 1)
  assert.equal(agent.followed.length, 1, 'the first empty truncation still gets one try')

  // A fresh turn resets the per-turn budget, but the idle streak must not.
  streamAttempt(env.emit, agent, { turn: 2, step: 1, kind: 'max-tokens', text: null })
  stopTurn(env.emit, agent, 2)

  assert.equal(agent.followed.length, 1, 'the streak spans turns, so it gives up here')
  assert.ok(env.logs.some((line) => line.includes('停止续写')))
})

test('a main session rescues an unread tool result with a fresh turn', () => {
  const env = makeContext()
  apply(env.ctx, {})
  const agent = makeAgent()
  env.agents.set(agent.sessionId, agent)

  // Turn 1 truncates on text, so the stop boundary continues it in-turn.
  streamAttempt(env.emit, agent, { turn: 1, step: 1, kind: 'max-tokens' })
  stopTurn(env.emit, agent, 1)
  assert.equal(agent.steered.length, 1)

  // The continued step calls a tool. The sticky ending would close the turn
  // with the result unread, so a fresh turn is opened instead.
  streamAttempt(env.emit, agent, { turn: 1, step: 2, kind: 'tool-calls' })
  stopTurn(env.emit, agent, 1)

  assert.equal(agent.followed.length, 1, 'the tool result is read in a fresh turn')
  assert.equal(agent.steered.length, 1, 'steering again would not help a closing turn')
})

test('a successful continuation clears the idle streak for a main session', () => {
  const env = makeContext()
  apply(env.ctx, { emptyGiveUp: 2, maxRounds: 5 })
  const agent = makeAgent()

  // Turn 1 truncates without output, so the boundary spends one continuation.
  streamAttempt(env.emit, agent, { turn: 1, step: 1, kind: 'max-tokens', text: null })
  stopTurn(env.emit, agent, 1)
  assert.equal(agent.steered.length, 1)

  // The continued step recovers and finishes normally. The turn's own
  // `turn/end` stays `max-tokens` (sticky), so only turn-stopping can clear it.
  streamAttempt(env.emit, agent, { turn: 1, step: 2, kind: 'stop', text: 'recovered output' })
  stopTurn(env.emit, agent, 1)

  // A later empty truncation must get its full quota again.
  streamAttempt(env.emit, agent, { turn: 2, step: 1, kind: 'max-tokens', text: null })
  stopTurn(env.emit, agent, 2)

  assert.equal(agent.steered.length, 2, 'a recovered turn resets the streak')
})

test('a tool call in a turn that never truncated is left alone', () => {
  // Synthetic: the real loop only dispatches turn-stopping when the turn is
  // already ending (`turnEnds` set), so a plain tool call never reaches this
  // listener. The case is kept as a guard against a future dispatch change.
  const env = makeContext()
  apply(env.ctx, {})
  const agent = makeAgent()

  streamAttempt(env.emit, agent, { turn: 1, step: 1, kind: 'tool-calls' })
  stopTurn(env.emit, agent, 1)

  assert.equal(agent.followed.length, 0)
  assert.equal(agent.steered.length, 0)
})

test('an unknown session is ignored at turn/end', () => {
  const env = makeContext()
  apply(env.ctx, {})
  assert.doesNotThrow(() => {
    env.emit('session/event', { id: 'not-an-agent' }, { type: 'turn/end', data: { turn: 1, reason: { kind: 'max-tokens' } } })
  })
})

// --- human input wins -----------------------------------------------------

test('a queued human message wins over a same-turn continuation', () => {
  const env = makeContext()
  apply(env.ctx, {})
  const agent = makeAgent()
  agent.inbox.nextTurn.push({ source: { kind: 'user' }, content: [{ type: 'text', text: 'stop' }] })

  streamAttempt(env.emit, agent, { turn: 1, step: 1, kind: 'max-tokens' })
  stopTurn(env.emit, agent, 1)

  assert.equal(agent.steered.length, 0, 'the human trying to redirect the turn wins')
  assert.ok(env.logs.some((line) => line.includes('让位不续写')))
})

test('a queued retry request wins over a same-turn continuation', () => {
  const env = makeContext()
  apply(env.ctx, {})
  const agent = makeAgent()
  agent.inbox.nextTurn.push({ source: { kind: 'retry' }, content: [] })

  streamAttempt(env.emit, agent, { turn: 1, step: 1, kind: 'max-tokens' })
  stopTurn(env.emit, agent, 1)

  assert.equal(agent.steered.length, 0)
})

test('a queued human message also stops a subagent resumption', () => {
  const env = makeContext()
  apply(env.ctx, {})
  const agent = makeAgent({ origin: 'subagent' })
  env.agents.set(agent.sessionId, agent)
  agent.inbox.nextTurn.push({ source: { kind: 'user' }, content: [{ type: 'text', text: 'never mind' }] })

  streamAttempt(env.emit, agent, { turn: 1, step: 1, kind: 'max-tokens' })
  stopTurn(env.emit, agent, 1)

  assert.equal(agent.followed.length, 0, 'the parent redirected the child; do not resume it')
})

test("the plugin's own continuation does not count as human input", () => {
  const env = makeContext()
  apply(env.ctx, { maxInTurn: 2 })
  const agent = makeAgent()
  // A queued auto-continue notice is the plugin's own traffic, not a human.
  agent.inbox.nextStep.push({ source: { kind: 'auto-continue' }, content: [] })

  streamAttempt(env.emit, agent, { turn: 1, step: 1, kind: 'max-tokens' })
  stopTurn(env.emit, agent, 1)

  assert.equal(agent.steered.length, 1, 'its own notice must not suppress the next continuation')
})
