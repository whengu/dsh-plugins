import test from 'node:test'
import assert from 'node:assert/strict'

import { apply, name as pluginName } from '../lib/index.js'

/**
 * Build a host context that exposes only the execution waterfall.
 * @param {{ timeout?: number, message?: string }} [config]
 */
function harness(config = { timeout: 5 }) {
  const handlers = new Map()
  const ctx = {
    on: (event, handler) => { handlers.set(event, handler) },
    logger: () => ({ warn() {} }),
  }
  apply(ctx, config)
  return {
    run: (exec, next) => handlers.get('tools/execute')(exec, next),
  }
}

/** One ask_user_question execution with an untouched caller signal. */
function askExec() {
  return { name: 'ask_user_question', signal: new AbortController().signal }
}

/** A `next()` that rejects exactly when the fused signal aborts, like the real tool. */
function waitForAbort(exec) {
  return () => new Promise((_resolve, reject) => {
    if (exec.signal.aborted) {
      reject(exec.signal.reason ?? new Error('ASK_ABORTED'))
      return
    }
    exec.signal.addEventListener('abort', () => reject(exec.signal.reason ?? new Error('ASK_ABORTED')), { once: true })
  })
}

test('plugin exports its loader row name', () => {
  assert.equal(pluginName, 'ask-user-timed')
})

test('leaves other tools completely alone', async () => {
  const h = harness()
  const exec = { name: 'bash', signal: new AbortController().signal }
  const original = exec.signal
  const result = await h.run(exec, async () => ({ content: [{ type: 'text', text: 'ok' }] }))
  assert.equal(result.content[0].text, 'ok')
  assert.equal(exec.signal, original)
})

test('passes an answer through untouched', async () => {
  const h = harness()
  const exec = askExec()
  const answer = { content: [{ type: 'text', text: '{"answers":[]}' }] }
  const result = await h.run(exec, async () => answer)
  assert.equal(result, answer)
  assert.equal(result.isError, undefined)
})

test('expires into a withdrawn-question result', async () => {
  const h = harness({ timeout: 1 })
  const exec = askExec()
  const startedAt = Date.now()

  const result = await h.run(exec, waitForAbort(exec))

  assert.equal(result.isError, true)
  assert.equal(result.error.info.code, 'ASK_TIMEOUT')
  assert.equal(
    result.content[0].text,
    '[系统提示] ask_user_question 已超时：用户没有在超时时间内回答这个问题，'
    + '这次提问已作废，没有收到用户答复。'
    + '这条提示由系统自动生成，不是用户的发言，也不代表用户对你的批评、否定或不满；'
    + '请不要因此道歉，也不要把这条提示当成用户的回答。'
    + '请重新审视这个问题：从工程角度看，它应该如何解决？这个问题应该问吗？'
    + '在不涉及需求变更和业务取舍的情况下，它是否有唯一的最佳答案？'
    + '如果是，你应该执行最佳做法继续推进，而不是进行走过场式的提问。',
  )
  assert.equal(result.error.message, result.content[0].text)
  assert.ok(Date.now() - startedAt >= 900, 'must wait out the deadline')
})

test('the default wording carries no interpolated number', async () => {
  const h = harness({ timeout: 1 })
  const exec = askExec()
  const result = await h.run(exec, waitForAbort(exec))
  assert.doesNotMatch(result.content[0].text, /\d+\s*(s|秒)/)
  assert.doesNotMatch(result.error.message, /\d+/)
})

test('a custom wording is used verbatim, with nothing substituted', async () => {
  const wording = '老板没回话。问题作废，别重问，把选项和取舍写进最终答复。'
  const h = harness({ timeout: 1, message: wording })
  const exec = askExec()
  const result = await h.run(exec, waitForAbort(exec))
  assert.equal(result.content[0].text, wording)
  // 结构化字段保持稳定，便于重试/策略插件按 code 路由。
  assert.equal(result.isError, true)
  assert.equal(result.error.info.code, 'ASK_TIMEOUT')
})

test('propagates a caller cancellation instead of masking it as a timeout', async () => {
  const h = harness()
  const upstream = new AbortController()
  const exec = { name: 'ask_user_question', signal: upstream.signal }
  const pending = h.run(exec, waitForAbort(exec))

  upstream.abort()
  await assert.rejects(pending, (error) => error?.name === 'AbortError')
})

test('a caller cancellation after the deadline does not change the outcome', async () => {
  const h = harness({ timeout: 1 })
  const upstream = new AbortController()
  const exec = { name: 'ask_user_question', signal: upstream.signal }

  const result = await h.run(exec, waitForAbort(exec))
  // 到期已经结算；此后调用方再取消，不得把结果改写成「调用方取消」。
  upstream.abort()

  assert.equal(result.isError, true)
  assert.match(result.content[0].text, /用户没有在超时时间内回答这个问题/)
})

test('a non-abort failure after the deadline propagates as itself, not as a timeout', async () => {
  const h = harness({ timeout: 1 })
  const exec = askExec()
  const pending = h.run(exec, () => new Promise((_resolve, reject) => {
    exec.signal.addEventListener('abort', () => reject(new Error('wrapper exploded during cleanup')), { once: true })
  }))
  await assert.rejects(pending, /wrapper exploded during cleanup/)
})

test('a frozen exec rejects without reaching downstream and without hanging', async () => {
  const h = harness()
  const exec = Object.freeze(askExec())
  let nextCalls = 0
  await assert.rejects(
    h.run(exec, async () => { nextCalls += 1; return {} }),
    (error) => error instanceof TypeError,
  )
  assert.equal(nextCalls, 0, '信号替换失败就该停在门外，不许带着未替换的信号继续调下游')
})

test('rejects a nonsense timeout at mount time', () => {
  const ctx = { on: () => {} }
  assert.throws(() => apply(ctx, { timeout: 0 }), /positive integer/)
  assert.throws(() => apply(ctx, { timeout: 2.5 }), /positive integer/)
  assert.throws(() => apply(ctx, { timeout: 2_147_484 }), /positive integer/)
})

test('rejects an empty or non-string message at mount time', () => {
  const ctx = { on: () => {} }
  assert.throws(() => apply(ctx, { message: '' }), /non-empty string/)
  assert.throws(() => apply(ctx, { message: '   ' }), /non-empty string/)
  assert.throws(() => apply(ctx, { message: 42 }), /non-empty string/)
})
