import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import fsPromises from 'node:fs/promises'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { apply, inject, validateConfig } from '../index.js'

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
// 夹具落在插件目录内而不是 os.tmpdir()：全局规则不允许写系统临时目录，而仓库外的
// 工作区目录不受本仓库 .gitignore 保护，残留既看不见也清不掉。dot 目录已被忽略，
// 与 scripts/verify-live.mjs 把自测夹具建在仓库内的做法一致。
const fixtureTmp = path.join(pluginRoot, '.tmp')
const nextTurn = () => new Promise((resolve) => setImmediate(resolve))

async function makeTempDir(t) {
  await mkdir(fixtureTmp, { recursive: true })
  const directory = await mkdtemp(path.join(fixtureTmp, 'browser-tab-lifecycle-'))
  assert.equal(path.dirname(path.resolve(directory)), fixtureTmp)
  t.after(async () => {
    assert.equal(path.dirname(path.resolve(directory)), fixtureTmp)
    await rm(directory, { recursive: true, force: true })
  })
  return directory
}

function liveFile(baseDir) {
  return path.join(baseDir, '.shim', 'tab-ledger', 'live-sessions.json')
}

async function readSnapshot(baseDir) {
  return JSON.parse(await readFile(liveFile(baseDir), 'utf8'))
}

async function seedManagedLedger(baseDir) {
  const directory = path.join(baseDir, '.shim', 'tab-ledger', 'session-a')
  await mkdir(directory, { recursive: true })
  await writeFile(path.join(directory, 'target.json'), '{}\n', 'utf8')
}

function mockContext(initialIds = ['session-a', 'session-b'], {
  directInterval = false,
  injectError = null,
} = {}) {
  let sessions = initialIds.map((id) => ({ id }))
  let listCalls = 0
  const intervals = []
  const listeners = new Map()
  const effects = []
  const warnings = []
  const injectCalls = []
  const timerFibers = []

  const createInterval = (callback, delay) => {
    const entry = { callback, delay, active: true }
    intervals.push(entry)
    return () => {
      entry.active = false
      return true
    }
  }

  const ctx = {
    sessions: {
      list() {
        listCalls += 1
        return sessions
      },
    },
    logger: {
      warn(message) {
        warnings.push(message)
      },
      error(message) {
        warnings.push(message)
      },
    },
    on(name, callback) {
      const callbacks = listeners.get(name) ?? new Set()
      callbacks.add(callback)
      listeners.set(name, callbacks)
      return () => callbacks.delete(callback)
    },
    effect(execute, label) {
      const cleanup = execute()
      assert.equal(typeof cleanup, 'function', `effect ${label} must return a cleanup`)
      const entry = { label, active: true, cleanup }
      effects.push(entry)
      return () => {
        if (!entry.active) return
        entry.active = false
        return Promise.resolve(cleanup())
      }
    },
    inject(services, callback) {
      injectCalls.push([...services])
      assert.deepEqual(services, ['timer'])
      const timerCtx = {
        effect: ctx.effect,
        interval(...args) {
          if (injectError) throw injectError
          return createInterval(...args)
        },
      }
      let cleanup
      let activationError
      try {
        cleanup = callback(timerCtx)
      } catch (error) {
        activationError = error
      }
      const fiber = {
        active: !activationError,
        async await() {
          if (activationError) throw activationError
          return fiber
        },
        dispose() {
          if (!fiber.active) return
          fiber.active = false
          return Promise.resolve(cleanup?.())
        },
      }
      timerFibers.push(fiber)
      return fiber
    },
  }
  if (directInterval) {
    delete ctx.inject
    ctx.interval = createInterval
  }

  return {
    ctx,
    intervals,
    listeners,
    effects,
    warnings,
    injectCalls,
    timerFibers,
    get listCalls() {
      return listCalls
    },
    setSessions(ids) {
      sessions = ids.map((id) => ({ id }))
    },
    emit(name, ...args) {
      for (const callback of [...(listeners.get(name) ?? [])]) callback(...args)
    },
    async dispose() {
      for (const entry of [...effects].reverse()) {
        if (entry.active) await entry.cleanup()
      }
    },
  }
}

function mockExecFile(t, handler) {
  const calls = []
  t.mock.method(childProcess, 'execFile', (file, args, options, callback) => {
    const call = { file, args, options }
    calls.push(call)
    if (handler) return handler(call, callback)
    queueMicrotask(() => callback(null, '', ''))
    return undefined
  })
  return calls
}

async function waitFor(predicate, label = 'condition') {
  const deadline = Date.now() + 3000
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`)
    await nextTurn()
  }
}

async function waitForAsync(predicate, label = 'condition') {
  const deadline = Date.now() + 3000
  while (!(await predicate())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`)
    await nextTurn()
  }
}

function deferred() {
  let resolve
  let reject
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

async function waitForDeferred(signal, label) {
  let timer
  try {
    await Promise.race([
      signal.promise,
      new Promise((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`timed out waiting for ${label}`)), 3000)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

test('exports the Host plugin shape and required defaults', async (t) => {
  assert.deepEqual(inject, ['sessions'])
  t.mock.method(os, 'homedir', () => '/home/mock-user')
  assert.deepEqual(validateConfig(undefined), {
    baseDir: path.join('/home/mock-user', '.agent-browser'),
    sweeperPath: '/data/bin/agent-browser-tab-sweeper',
    sweepIntervalMs: 300_000,
    sweepTimeoutMs: 120_000,
  })
  assert.deepEqual(validateConfig({
    baseDir: '/custom/browser',
    sweeperPath: '/custom/sweeper',
    sweepIntervalMs: 1234,
    sweepTimeoutMs: 5678,
  }), {
    baseDir: '/custom/browser',
    sweeperPath: '/custom/sweeper',
    sweepIntervalMs: 1234,
    sweepTimeoutMs: 5678,
  })
})

test('rejects invalid config before registering any resource', async (t) => {
  const invalid = [
    [null, /must be an object/],
    [[], /must be an object/],
    [{ unknown: true }, /unknown is not supported/],
    [{ baseDir: '' }, /baseDir/],
    [{ baseDir: '   ' }, /baseDir/],
    [{ baseDir: 42 }, /baseDir/],
    [{ sweeperPath: '' }, /sweeperPath/],
    [{ sweepIntervalMs: 0 }, /sweepIntervalMs/],
    [{ sweepIntervalMs: -1 }, /sweepIntervalMs/],
    [{ sweepIntervalMs: 1.5 }, /sweepIntervalMs/],
    [{ sweepIntervalMs: Number.NaN }, /sweepIntervalMs/],
    [{ sweepIntervalMs: Number.POSITIVE_INFINITY }, /sweepIntervalMs/],
    [{ sweepIntervalMs: 2_147_483_648 }, /sweepIntervalMs/],
    [{ sweepTimeoutMs: '120000' }, /sweepTimeoutMs/],
    [{ sweepTimeoutMs: 0 }, /sweepTimeoutMs/],
  ]
  for (const [config, pattern] of invalid) {
    assert.throws(() => validateConfig(config), pattern)
  }

  const harness = mockContext()
  await assert.rejects(apply(harness.ctx, { sweepIntervalMs: 0 }), /sweepIntervalMs/)
  assert.equal(harness.intervals.length, 0)
  assert.equal(harness.listeners.size, 0)
  assert.equal(harness.effects.length, 0)
})

test('atomically publishes the startup snapshot with mode 0600', async (t) => {
  const baseDir = await makeTempDir(t)
  const calls = mockExecFile(t)
  const harness = mockContext(['alpha', 'beta'])
  const before = Date.now()
  const dispose = await apply(harness.ctx, {
    baseDir,
    sweeperPath: '/mock/sweeper',
  })
  t.after(dispose)

  const snapshot = await readSnapshot(baseDir)
  assert.deepEqual(Object.keys(snapshot), ['version', 'updatedAt', 'sessions'])
  assert.equal(snapshot.version, 1)
  assert.equal(typeof snapshot.updatedAt, 'number')
  assert.ok(snapshot.updatedAt >= before && snapshot.updatedAt <= Date.now())
  assert.deepEqual(snapshot.sessions, ['alpha', 'beta'])
  if (process.platform !== 'win32') {
    assert.equal((await stat(liveFile(baseDir))).mode & 0o777, 0o600)
  }
  assert.deepEqual(await readdir(path.dirname(liveFile(baseDir))), ['live-sessions.json'])
  assert.equal(calls.length, 0, 'startup only publishes authority; it does not sweep')
})

test('empty managed ledger skips sweeper process', async (t) => {
  const baseDir = await makeTempDir(t)
  const calls = mockExecFile(t)
  const harness = mockContext(['only-session'])
  const dispose = await apply(harness.ctx, { baseDir, sweeperPath: '/mock/sweeper' })
  t.after(dispose)

  harness.intervals[0].callback()
  await waitFor(() => harness.listCalls >= 2, 'authority refresh')
  await nextTurn()
  assert.equal(calls.length, 0)
})

test('periodic sweep atomically replaces the snapshot and uses exact execFile arguments', async (t) => {
  const baseDir = await makeTempDir(t)
  let observedBySweeper
  const calls = mockExecFile(t, async (call, callback) => {
    observedBySweeper = JSON.parse(await readFile(call.args[3], 'utf8'))
    callback(null, '', '')
  })
  const harness = mockContext(['old-session'])
  const dispose = await apply(harness.ctx, {
    baseDir,
    sweeperPath: '/mock/sweeper',
    sweepIntervalMs: 3210,
    sweepTimeoutMs: 6540,
  })
  t.after(dispose)
  await seedManagedLedger(baseDir)
  assert.equal(harness.intervals[0].delay, 3210)

  const firstInode = (await stat(liveFile(baseDir))).ino
  harness.setSessions(['new-session'])
  harness.intervals[0].callback()
  await waitFor(() => calls.length === 1 && observedBySweeper !== undefined, 'periodic sweep')

  assert.deepEqual(observedBySweeper.sessions, ['new-session'])
  assert.equal(calls[0].file, '/mock/sweeper')
  assert.deepEqual(calls[0].args, [
    '--base-dir', baseDir, '--live-file', liveFile(baseDir),
  ])
  assert.deepEqual(calls[0].options, { timeout: 6540, maxBuffer: 1024 * 1024 })
  const secondInode = (await stat(liveFile(baseDir))).ino
  if (process.platform !== 'win32') assert.notEqual(secondInode, firstInode)
  assert.deepEqual((await readdir(path.dirname(liveFile(baseDir)))).sort(), ['live-sessions.json', 'session-a'])
})

test('uses the default home-derived baseDir and 5 minute interval', async (t) => {
  const home = await makeTempDir(t)
  t.mock.method(os, 'homedir', () => home)
  const calls = mockExecFile(t)
  const harness = mockContext(['only-session'])
  const dispose = await apply(harness.ctx, {})
  t.after(dispose)

  const baseDir = path.join(home, '.agent-browser')
  assert.deepEqual((await readSnapshot(baseDir)).sessions, ['only-session'])
  assert.equal(harness.intervals[0].delay, 300_000)
  assert.deepEqual(harness.injectCalls, [['timer']])
  assert.equal(harness.timerFibers[0].active, true)
  assert.equal(harness.listeners.get('session/disposed').size, 1)
  assert.equal(calls.length, 0)
})

test('session/created refreshes authority without starting a sweep', async (t) => {
  const baseDir = await makeTempDir(t)
  const calls = mockExecFile(t)
  const harness = mockContext(['existing'])
  const dispose = await apply(harness.ctx, { baseDir, sweeperPath: '/mock/sweeper' })
  t.after(dispose)

  harness.setSessions(['existing', 'created'])
  assert.doesNotThrow(() => harness.emit('session/created', { id: 'created' }))
  await waitForAsync(async () => (await readSnapshot(baseDir)).sessions.includes('created'), 'created authority refresh')
  assert.equal(calls.length, 0)
})

test('session/disposed refreshes authority and immediately requests a sweep', async (t) => {
  const baseDir = await makeTempDir(t)
  const calls = mockExecFile(t)
  const harness = mockContext(['live', 'disposed'])
  const dispose = await apply(harness.ctx, { baseDir, sweeperPath: '/mock/sweeper' })
  t.after(dispose)
  await seedManagedLedger(baseDir)

  harness.setSessions(['live'])
  let returned
  assert.doesNotThrow(() => {
    returned = harness.emit('session/disposed', { id: 'disposed' })
  })
  assert.equal(returned, undefined)
  await waitFor(() => calls.length === 1, 'disposal sweep')
  assert.deepEqual((await readSnapshot(baseDir)).sessions, ['live'])
})

test('contains disposed-listener failures and never logs secret-bearing errors', async (t) => {
  const baseDir = await makeTempDir(t)
  const calls = mockExecFile(t)
  const harness = mockContext()
  const dispose = await apply(harness.ctx, { baseDir, sweeperPath: '/mock/sweeper' })
  t.after(dispose)
  const secret = 'token=super-secret cdp=https://user:password@example.invalid/devtools/browser/abc'
  harness.ctx.sessions.list = () => {
    throw Object.assign(new Error(secret), { code: 'EFAIL' })
  }

  assert.doesNotThrow(() => harness.emit('session/disposed', { id: 'session-a' }))
  await waitFor(() => harness.warnings.length === 1, 'contained warning')
  const warning = harness.warnings[0]
  assert.match(warning, /^browser-tab-lifecycle: live-session snapshot failed \(EFAIL\)$/)
  assert.ok(warning.length < 120)
  assert.doesNotMatch(warning, /super-secret|cdp:|password|example\.invalid/)
  assert.equal(calls.length, 0, 'snapshot failure must fail closed before sweeper invocation')
})

test('running flag prevents overlapping sweeps but overlapping requests still refresh live authority', async (t) => {
  const baseDir = await makeTempDir(t)
  const firstRun = deferred()
  let invocation = 0
  const calls = mockExecFile(t, (_call, callback) => {
    invocation += 1
    if (invocation === 1) {
      firstRun.promise.then(() => callback(null, '', ''))
      return
    }
    queueMicrotask(() => callback(null, '', ''))
  })
  const harness = mockContext(['a', 'b'])
  const dispose = await apply(harness.ctx, { baseDir, sweeperPath: '/mock/sweeper' })
  t.after(dispose)
  await seedManagedLedger(baseDir)

  harness.intervals[0].callback()
  await waitFor(() => calls.length === 1, 'first sweep')
  harness.setSessions([])
  harness.emit('session/disposed', { id: 'b' })
  harness.intervals[0].callback()
  await waitForAsync(async () => (await readSnapshot(baseDir)).sessions.length === 0, 'live refresh')
  assert.equal(calls.length, 1, 'overlapping requests must not start another sweeper')

  firstRun.resolve()
  await nextTurn()
  await nextTurn()
  assert.equal(calls.length, 1, 'coalesced requests do not start a trailing duplicate')

  harness.intervals[0].callback()
  await waitFor(() => calls.length === 2, 'sweep after running flag resets')
})

test('simultaneous requests cannot both pass the running check', async (t) => {
  const baseDir = await makeTempDir(t)
  const calls = mockExecFile(t)
  const harness = mockContext(['session-a', 'session-b'])
  const dispose = await apply(harness.ctx, { baseDir, sweeperPath: '/mock/sweeper' })
  t.after(dispose)
  await seedManagedLedger(baseDir)

  const originalReaddir = fsPromises.readdir.bind(fsPromises)
  let releaseFirst
  let firstBlocked = false
  t.mock.method(fsPromises, 'readdir', async (...args) => {
    if (!firstBlocked) {
      firstBlocked = true
      await new Promise((resolve) => { releaseFirst = resolve })
    }
    return originalReaddir(...args)
  })

  harness.intervals[0].callback()
  await waitFor(() => firstBlocked, 'first ledger inspection')
  harness.setSessions(['session-a'])
  harness.emit('session/disposed', { id: 'session-b' })
  await waitForAsync(async () => (await readSnapshot(baseDir)).sessions.length === 1, 'second authority refresh')
  assert.equal(calls.length, 0, 'second request must not start another sweeper')

  releaseFirst()
  await waitFor(() => calls.length === 1, 'first sweep')
  await nextTurn()
  assert.equal(calls.length, 1, 'only one sweeper may run')
})

test('sweeper rejection is contained and redacted, and does not wedge the running flag', async (t) => {
  const baseDir = await makeTempDir(t)
  let invocation = 0
  const calls = mockExecFile(t, (_call, callback) => {
    invocation += 1
    if (invocation === 1) {
      const secret = 'token=super-secret cdp=https://example.invalid/devtools/browser/abc'
      callback(Object.assign(new Error(`Command failed: ${secret}`), {
        code: 'ETIMEDOUT',
        stderr: secret,
      }), '', secret)
      return
    }
    queueMicrotask(() => callback(null, '', ''))
  })
  const harness = mockContext()
  const dispose = await apply(harness.ctx, { baseDir, sweeperPath: '/mock/sweeper' })
  t.after(dispose)
  await seedManagedLedger(baseDir)

  harness.intervals[0].callback()
  await waitFor(() => harness.warnings.length === 1, 'redacted sweeper warning')
  assert.equal(harness.warnings[0], 'browser-tab-lifecycle: tab sweep failed (ETIMEDOUT)')
  assert.doesNotMatch(harness.warnings[0], /token|cdp|super-secret|example\.invalid|Command failed/)

  harness.intervals[0].callback()
  await waitFor(() => calls.length === 2, 'next sweep after failure')
  assert.equal(harness.warnings.length, 1)
})

test('disposer clears interval/listener and retained callbacks cannot start work', async (t) => {
  const baseDir = await makeTempDir(t)
  const calls = mockExecFile(t)
  const harness = mockContext(['still-live'])
  const dispose = await apply(harness.ctx, { baseDir, sweeperPath: '/mock/sweeper' })
  const retainedInterval = harness.intervals[0].callback
  const retainedListener = [...harness.listeners.get('session/disposed')][0]
  const retainedCreatedListener = [...harness.listeners.get('session/created')][0]
  assert.equal(harness.intervals[0].active, true)
  assert.equal(harness.listeners.get('session/disposed').size, 1)
  assert.equal(harness.listeners.get('session/created').size, 1)

  const firstDispose = dispose()
  const secondDispose = dispose()
  await firstDispose
  await Promise.resolve(secondDispose)
  assert.equal(harness.intervals[0].active, false)
  assert.equal(harness.listeners.get('session/disposed').size, 0)
  assert.equal(harness.listeners.get('session/created').size, 0)
  assert.equal(harness.effects[0].active, false)

  harness.setSessions([])
  assert.doesNotThrow(() => {
    retainedInterval()
    retainedListener({ id: 'still-live' })
    retainedCreatedListener({ id: 'still-live' })
  })
  await nextTurn()
  await nextTurn()
  assert.equal(calls.length, 0)
  assert.deepEqual((await readSnapshot(baseDir)).sessions, ['still-live'])
})

test('startup snapshot failure rolls back interval and listener registrations', async (t) => {
  const directory = await makeTempDir(t)
  const baseDir = path.join(directory, 'not-a-directory')
  await writeFile(baseDir, 'file blocks ledger directory creation', 'utf8')
  const calls = mockExecFile(t)
  const harness = mockContext()

  await assert.rejects(apply(harness.ctx, { baseDir, sweeperPath: '/mock/sweeper' }), (error) => {
    assert.match(error.message, /^browser-tab-lifecycle: startup live-session snapshot failed \([A-Z_]+\)$/)
    assert.doesNotMatch(error.message, /not-a-directory|browser-tab-lifecycle-/)
    assert.equal(error.cause, undefined)
    return true
  })
  assert.equal(harness.intervals.length, 1)
  assert.equal(harness.intervals[0].active, false)
  assert.equal(harness.listeners.get('session/disposed').size, 0)
  assert.equal(harness.listeners.get('session/created').size, 0)
  assert.equal(harness.effects[0].active, false)
  assert.equal(calls.length, 0)
})

test('sessions-only fiber obtains timer through an owned child injection', async (t) => {
  const baseDir = await makeTempDir(t)
  mockExecFile(t)
  const harness = mockContext()
  assert.equal(harness.ctx.interval, undefined, 'parent mock must model Cordis service gating')
  const dispose = await apply(harness.ctx, { baseDir, sweeperPath: '/mock/sweeper' })

  assert.deepEqual(harness.injectCalls, [['timer']])
  assert.equal(harness.timerFibers.length, 1)
  assert.equal(harness.timerFibers[0].active, true)
  assert.equal(harness.intervals.length, 1)
  await dispose()
  assert.equal(harness.timerFibers[0].active, false)
  assert.equal(harness.intervals[0].active, false)
})

test('supports a lightweight context that already exposes an authorized interval', async (t) => {
  const baseDir = await makeTempDir(t)
  mockExecFile(t)
  const harness = mockContext([], { directInterval: true })
  assert.equal(harness.ctx.inject, undefined)
  const dispose = await apply(harness.ctx, { baseDir, sweeperPath: '/mock/sweeper' })
  assert.deepEqual(harness.injectCalls, [])
  assert.equal(harness.intervals.length, 1)
  await dispose()
  assert.equal(harness.intervals[0].active, false)
})

test('concurrent readers only observe complete atomically published snapshots', async (t) => {
  const baseDir = await makeTempDir(t)
  const calls = mockExecFile(t)
  const harness = mockContext(['initial'])
  const dispose = await apply(harness.ctx, { baseDir, sweeperPath: '/mock/sweeper' })
  t.after(dispose)
  await seedManagedLedger(baseDir)

  let reading = true
  let reads = 0
  let readerError
  const reader = (async () => {
    while (reading) {
      try {
        const snapshot = await readSnapshot(baseDir)
        assert.equal(snapshot.version, 1)
        assert.equal(typeof snapshot.updatedAt, 'number')
        assert.ok(Array.isArray(snapshot.sessions))
        reads += 1
      } catch (error) {
        readerError = error
        break
      }
      await nextTurn()
    }
  })()

  for (let index = 0; index < 30; index += 1) {
    harness.setSessions([`session-${index}`])
    harness.intervals[0].callback()
    await waitFor(() => calls.length === index + 1, `atomic publication ${index}`)
  }
  reading = false
  await reader
  if (readerError) throw readerError
  assert.ok(reads > 0)
  assert.deepEqual((await readSnapshot(baseDir)).sessions, ['session-29'])
})

test('disposer cancels a snapshot before rename and drains its temporary file', async (t) => {
  const baseDir = await makeTempDir(t)
  mockExecFile(t)
  const harness = mockContext(['original'])
  const dispose = await apply(harness.ctx, { baseDir, sweeperPath: '/mock/sweeper' })
  const originalOpen = fsPromises.open.bind(fsPromises)
  const originalRename = fsPromises.rename.bind(fsPromises)
  const openStarted = deferred()
  const releaseOpen = deferred()
  const renameCalls = []
  let blockOpen = true

  t.mock.method(fsPromises, 'open', async (...args) => {
    if (blockOpen) {
      blockOpen = false
      openStarted.resolve()
      await releaseOpen.promise
    }
    return originalOpen(...args)
  })
  t.mock.method(fsPromises, 'rename', async (...args) => {
    renameCalls.push(args)
    return originalRename(...args)
  })
  t.after(() => releaseOpen.resolve())

  harness.setSessions(['stale'])
  harness.intervals[0].callback()
  await waitForDeferred(openStarted, 'temporary file open')
  const disposing = dispose()
  releaseOpen.resolve()
  await disposing

  assert.equal(renameCalls.length, 0, 'disposed generation must not publish')
  assert.deepEqual((await readSnapshot(baseDir)).sessions, ['original'])
  assert.deepEqual(await readdir(path.dirname(liveFile(baseDir))), ['live-sessions.json'])
})

test('disposer drains an already-issued rename before a replacement starts', async (t) => {
  const baseDir = await makeTempDir(t)
  mockExecFile(t)
  const oldHarness = mockContext(['old'])
  const disposeOld = await apply(oldHarness.ctx, { baseDir, sweeperPath: '/mock/sweeper' })
  const originalRename = fsPromises.rename.bind(fsPromises)
  const renameStarted = deferred()
  const releaseRename = deferred()
  let blockRename = true

  t.mock.method(fsPromises, 'rename', async (...args) => {
    if (blockRename) {
      blockRename = false
      renameStarted.resolve()
      await releaseRename.promise
    }
    return originalRename(...args)
  })
  t.after(() => releaseRename.resolve())

  oldHarness.setSessions(['stale-later'])
  oldHarness.intervals[0].callback()
  await waitForDeferred(renameStarted, 'atomic rename')
  let settled = false
  const disposingOld = disposeOld()
  void disposingOld.then(() => { settled = true })
  await nextTurn()
  assert.equal(settled, false, 'unload must wait for in-flight publication')

  releaseRename.resolve()
  await disposingOld
  await waitFor(() => settled, 'old publication drain')

  const freshHarness = mockContext(['fresh'])
  const disposeFresh = await apply(freshHarness.ctx, { baseDir, sweeperPath: '/mock/sweeper' })
  t.after(disposeFresh)
  assert.deepEqual((await readSnapshot(baseDir)).sessions, ['fresh'])
})

test('disposer drains an already-running sweeper before completing', async (t) => {
  const baseDir = await makeTempDir(t)
  const firstRun = deferred()
  const calls = mockExecFile(t, (_call, callback) => {
    firstRun.promise.then(() => callback(null, '', ''))
  })
  const harness = mockContext()
  const dispose = await apply(harness.ctx, { baseDir, sweeperPath: '/mock/sweeper' })
  await seedManagedLedger(baseDir)
  harness.intervals[0].callback()
  await waitFor(() => calls.length === 1, 'running sweeper')

  let settled = false
  const disposing = dispose()
  void disposing.then(() => { settled = true })
  await nextTurn()
  assert.equal(settled, false, 'unload must wait for the bounded child process')
  firstRun.resolve()
  await disposing
  await waitFor(() => settled, 'sweeper drain')
  assert.equal(harness.intervals[0].active, false)
  assert.equal(harness.listeners.get('session/disposed').size, 0)
  assert.equal(calls.length, 1)
})

test('startup service failures are sanitized and roll back owned resources', async (t) => {
  const baseDir = await makeTempDir(t)
  const calls = mockExecFile(t)
  const harness = mockContext()
  const secret = 'token=super-secret cdp=https://user:password@example.invalid/devtools/browser/abc'
  harness.ctx.sessions.list = () => {
    throw Object.assign(new Error(secret), { code: 'EFAIL' })
  }

  await assert.rejects(apply(harness.ctx, { baseDir, sweeperPath: '/mock/sweeper' }), (error) => {
    assert.equal(error.message, 'browser-tab-lifecycle: startup live-session snapshot failed (EFAIL)')
    assert.equal(error.cause, undefined)
    assert.doesNotMatch(error.message, /super-secret|cdp:|password|example\.invalid/)
    return true
  })
  assert.equal(harness.intervals[0].active, false)
  assert.equal(harness.timerFibers[0].active, false)
  assert.equal(harness.listeners.get('session/disposed').size, 0)
  assert.equal(calls.length, 0)
})

test('timer child activation failures are sanitized and fail the parent activation', async (t) => {
  const baseDir = await makeTempDir(t)
  const calls = mockExecFile(t)
  const secret = 'token=super-secret cdp=https://user:password@example.invalid/devtools/browser/abc'
  const harness = mockContext([], {
    injectError: Object.assign(new Error(secret), { code: 'ETIMER' }),
  })

  await assert.rejects(apply(harness.ctx, { baseDir, sweeperPath: '/mock/sweeper' }), (error) => {
    assert.match(error.message, /^browser-tab-lifecycle: timer registration failed \([A-Z_]+\)$/)
    assert.equal(error.cause, undefined)
    assert.doesNotMatch(error.message, /super-secret|cdp:|password|example\.invalid/)
    return true
  })
  assert.equal(harness.intervals.length, 0)
  assert.equal(harness.timerFibers[0].active, false)
  assert.equal(harness.listeners.get('session/disposed').size, 0)
  assert.equal(calls.length, 0)
})

test('hard watchdog kills a non-exiting sweeper and bounds disposer drain', async (t) => {
  const baseDir = await makeTempDir(t)
  const kill = t.mock.fn()
  const calls = mockExecFile(t, () => ({ kill }))
  const harness = mockContext()
  const dispose = await apply(harness.ctx, {
    baseDir,
    sweeperPath: '/mock/sweeper',
    sweepTimeoutMs: 10,
  })
  t.after(dispose)
  await seedManagedLedger(baseDir)

  harness.intervals[0].callback()
  await waitFor(() => harness.warnings.length === 1, 'hard sweeper watchdog')
  assert.equal(calls.length, 1)
  assert.equal(kill.mock.calls.length, 1)
  assert.equal(kill.mock.calls[0].arguments[0], 'SIGKILL')
  assert.equal(harness.warnings[0], 'browser-tab-lifecycle: tab sweep failed (ETIMEDOUT)')
  await dispose()
})

test('startup redaction survives an error whose code getter throws', async (t) => {
  const baseDir = await makeTempDir(t)
  mockExecFile(t)
  const harness = mockContext()
  const secret = 'token=super-secret cdp=https://user:password@example.invalid/devtools/browser/abc'
  const failure = new Error(secret)
  Object.defineProperty(failure, 'code', {
    get() {
      throw new Error(secret)
    },
  })
  harness.ctx.sessions.list = () => { throw failure }

  await assert.rejects(apply(harness.ctx, { baseDir, sweeperPath: '/mock/sweeper' }), (error) => {
    assert.equal(error.message, 'browser-tab-lifecycle: startup live-session snapshot failed (UNKNOWN)')
    assert.equal(error.cause, undefined)
    assert.doesNotMatch(error.message, /super-secret|cdp:|password|example\.invalid/)
    return true
  })
  assert.equal(harness.intervals[0].active, false)
  assert.equal(harness.listeners.get('session/disposed').size, 0)
})

test('retries a transient rename failure without losing the snapshot', async (t) => {
  const baseDir = await makeTempDir(t)
  mockExecFile(t)
  const harness = mockContext(['session-a'])
  const originalRename = fsPromises.rename.bind(fsPromises)
  let attempts = 0
  t.mock.method(fsPromises, 'rename', async (...args) => {
    attempts += 1
    if (attempts <= 2) {
      throw Object.assign(new Error('reader holds live file'), { code: 'EPERM' })
    }
    return originalRename(...args)
  })

  const dispose = await apply(harness.ctx, { baseDir, sweeperPath: '/mock/sweeper' })
  t.after(dispose)
  assert.equal(attempts, 3)
  assert.deepEqual((await readSnapshot(baseDir)).sessions, ['session-a'])
})

test('manifest, locales, detail documents, and original SVG resources are complete', async () => {
  const manifest = JSON.parse(await readFile(path.join(pluginRoot, 'package.json'), 'utf8'))
  assert.equal(manifest.type, 'module')
  assert.equal(manifest.exports['.'], './index.js')
  assert.equal(manifest.exports['./icon'], './icon.svg')
  assert.equal(manifest.exports['./locale/*.json'], './locale/*.json')
  assert.equal(manifest.dsh.bundle.patch, './cordis.patch.yml')
  assert.equal(manifest.engines.dsh, '>=0.2.2-rc.5')
  assert.equal(manifest.engines.node, '>=24.9.0')
  assert.equal(manifest.dependencies, undefined)
  for (const required of [
    'index.js', 'cordis.patch.yml', 'locale/*.json', 'icon.svg', 'docs', 'README.md', 'test/*.test.js',
  ]) {
    assert.ok(manifest.files.includes(required), `files must include ${required}`)
  }

  const patch = await readFile(path.join(pluginRoot, 'cordis.patch.yml'), 'utf8')
  assert.match(patch, /id: browser-tab-lifecycle/)
  assert.match(patch, /name: browser-tab-lifecycle/)

  for (const locale of ['en', 'zh']) {
    const metadata = JSON.parse(await readFile(path.join(pluginRoot, `locale/${locale}.json`), 'utf8'))
    assert.ok(metadata.meta.title)
    assert.ok(metadata.meta.description)
    const detail = await readFile(path.join(pluginRoot, metadata.meta.detail), 'utf8')
    assert.match(detail, /^!\[[^\]]+\]\(preview\.svg\)\n$/)
  }

  const icon = await readFile(path.join(pluginRoot, 'icon.svg'), 'utf8')
  assert.match(icon, /^<svg width="36" height="36" viewBox="0 0 36 36"/)
  assert.doesNotMatch(icon, /<script|<text|foreignObject|<image/)
  assert.ok(Buffer.byteLength(icon) <= 256 * 1024)
  assert.ok((await stat(path.join(pluginRoot, 'docs/preview.svg'))).isFile())
})
