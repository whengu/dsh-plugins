import childProcess from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fsPromises from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

/** Services required before this Host plugin may activate. */
export const inject = ['sessions']

const MAX_TIMER_MS = 2_147_483_647
const SWEEPER_KILL_GRACE_MS = 1000
const RENAME_RETRY_LIMIT = 50
const RENAME_RETRY_DELAY_MS = 5
const RETRYABLE_RENAME_CODES = new Set(['EPERM', 'EACCES', 'EBUSY'])
const CONFIG_KEYS = ['baseDir', 'sweeperPath', 'sweepIntervalMs', 'sweepTimeoutMs']

function configError(field, expectation) {
  return new TypeError(`browser-tab-lifecycle config: ${field} ${expectation}`)
}

function pathConfig(value, field, fallback) {
  if (value === undefined) return fallback
  if (typeof value !== 'string' || value.trim() === '') {
    throw configError(field, 'must be a non-empty string')
  }
  return value
}

function positiveIntegerConfig(value, field, fallback) {
  if (value === undefined) return fallback
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_TIMER_MS) {
    throw configError(field, `must be an integer from 1 to ${MAX_TIMER_MS}`)
  }
  return value
}

/**
 * Validate and normalize the patch config without adding a schema dependency.
 * Unknown keys are rejected so a misspelled safety setting fails activation.
 */
export function validateConfig(config) {
  if (config === undefined) config = {}
  if (config === null || typeof config !== 'object' || Array.isArray(config)) {
    throw configError('', 'must be an object')
  }
  const prototype = Object.getPrototypeOf(config)
  if (prototype !== Object.prototype && prototype !== null) {
    throw configError('', 'must be a plain object')
  }
  for (const key of Object.keys(config)) {
    if (!CONFIG_KEYS.includes(key)) throw configError(key, 'is not supported')
  }

  return {
    baseDir: pathConfig(config.baseDir, 'baseDir', path.join(os.homedir(), '.agent-browser')),
    sweeperPath: pathConfig(config.sweeperPath, 'sweeperPath', '/data/bin/agent-browser-tab-sweeper'),
    sweepIntervalMs: positiveIntegerConfig(config.sweepIntervalMs, 'sweepIntervalMs', 300_000),
    sweepTimeoutMs: positiveIntegerConfig(config.sweepTimeoutMs, 'sweepTimeoutMs', 120_000),
  }
}

/** Publish a complete snapshot by renaming a private file from the same directory. */
async function writeSnapshotAtomically(liveFile, snapshot, isCurrent) {
  const directory = path.dirname(liveFile)
  await fsPromises.mkdir(directory, { recursive: true, mode: 0o700 })
  if (!isCurrent()) return false
  const temporary = path.join(
    directory,
    `.${path.basename(liveFile)}.${process.pid}.${randomUUID()}.tmp`,
  )

  let handle
  try {
    handle = await fsPromises.open(temporary, 'wx', 0o600)
    await handle.chmod(0o600)
    await handle.writeFile(`${JSON.stringify(snapshot)}\n`, 'utf8')
    await handle.sync()
    await handle.close()
    handle = undefined
    // Do not publish a snapshot from an instance that was disposed while the
    // temporary file was being written. An already-issued rename is drained by
    // the owning disposer before Cordis completes unload.
    for (let attempt = 0; ; attempt += 1) {
      if (!isCurrent()) {
        await fsPromises.unlink(temporary).catch(() => {})
        return false
      }
      try {
        await fsPromises.rename(temporary, liveFile)
        return true
      } catch (error) {
        // On Windows a concurrent reader can block ReplaceFile for a short
        // time (EPERM/EACCES/EBUSY). Retry the same atomic rename for a bounded
        // window; never fall back to writing the live file in place.
        const code = error?.code
        if (!RETRYABLE_RENAME_CODES.has(code) || attempt >= RENAME_RETRY_LIMIT) throw error
        await new Promise((resolve) => setTimeout(resolve, RENAME_RETRY_DELAY_MS))
      }
    }
  } catch (error) {
    if (handle) await handle.close().catch(() => {})
    await fsPromises.unlink(temporary).catch(() => {})
    throw error
  }
}

function shortErrorCode(error) {
  try {
    const code = error !== null && typeof error === 'object' ? error.code : undefined
    return typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,31}$/.test(code)
      ? code
      : 'UNKNOWN'
  } catch {
    return 'UNKNOWN'
  }
}

/** Never pass child stderr, command lines, URLs, or credentials to the logger. */
function safeFailure(action, error) {
  // Cordis logs activation failures. Never attach the original error as a cause:
  // filesystem and service errors may contain configured paths or secrets.
  return new Error(`browser-tab-lifecycle: ${action} failed (${shortErrorCode(error)})`)
}

function warn(ctx, action, error) {
  try {
    ctx.logger?.warn(`browser-tab-lifecycle: ${action} failed (${shortErrorCode(error)})`)
  } catch {
    // Logging must not turn a contained background failure into a DSH failure.
  }
}

function disposeQuietly(disposer) {
  try {
    return Promise.resolve(disposer?.()).catch(() => {})
  } catch {
    // Continue disposing the other owned resources.
    return Promise.resolve()
  }
}

function runSweeper(sweeperPath, baseDir, liveFile, timeoutMs) {
  return new Promise((resolve, reject) => {
    let child
    let watchdog
    let settled = false
    const finish = (error) => {
      if (settled) return
      settled = true
      if (watchdog) clearTimeout(watchdog)
      if (error) reject(error)
      else resolve()
    }

    try {
      child = childProcess.execFile(
        sweeperPath,
        ['--base-dir', baseDir, '--live-file', liveFile],
        { timeout: timeoutMs, maxBuffer: 1024 * 1024 },
        finish,
      )
      if (settled) return
      // Node's execFile timeout sends SIGTERM but waits for process exit. Add a
      // hard, owned watchdog so a SIGTERM-ignoring sweeper cannot hang unload.
      watchdog = setTimeout(() => {
        const error = new Error('sweeper exceeded its hard timeout')
        error.code = 'ETIMEDOUT'
        try {
          child?.kill('SIGKILL')
        } catch {
          // The callback may still settle the promise; the watchdog is final.
        }
        finish(error)
      }, Math.min(timeoutMs + SWEEPER_KILL_GRACE_MS, MAX_TIMER_MS))
    } catch (error) {
      finish(error)
    }
  })
}

async function hasManagedLedger(baseDir) {
  const root = path.join(baseDir, '.shim', 'tab-ledger')
  let sessions
  try {
    sessions = await fsPromises.readdir(root, { withFileTypes: true })
  } catch (error) {
    if (error?.code === 'ENOENT') return false
    throw error
  }
  for (const session of sessions) {
    if (!session.isDirectory() || session.name.startsWith('.')) continue
    let targets
    try {
      targets = await fsPromises.readdir(path.join(root, session.name), { withFileTypes: true })
    } catch (error) {
      if (error?.code === 'ENOENT') continue
      throw error
    }
    if (targets.some((target) => target.isFile() && target.name.endsWith('.json') && !target.name.startsWith('.'))) {
      return true
    }
  }
  return false
}

/**
 * Publish the authoritative live-session ledger and ask the external sweeper to
 * reconcile managed tabs. The sweeper owns tab selection, flock, and fail-closed
 * behavior; this plugin never opens or closes a browser target itself.
 */
export async function apply(ctx, config) {
  const settings = validateConfig(config)
  if (!ctx || typeof ctx.effect !== 'function' || typeof ctx.on !== 'function'
    || typeof ctx.sessions?.list !== 'function') {
    throw new TypeError('browser-tab-lifecycle requires sessions, timer, and event context APIs')
  }
  // Cordis mixins are service-gated: reading ctx.interval on a sessions-only
  // fiber would try to read ctx.timer without injection. Prefer an owned child
  // fiber that injects timer; the direct branch also supports lightweight Host
  // contexts that already expose an authorized interval method.
  if (typeof ctx.inject !== 'function' && typeof ctx.interval !== 'function') {
    throw new TypeError('browser-tab-lifecycle requires a timer context or ctx.inject')
  }

  const liveFile = path.join(settings.baseDir, '.shim', 'tab-ledger', 'live-sessions.json')
  const generation = { active: true }
  let disposed = false
  let running = false
  let pendingWrite = Promise.resolve()
  let disposePromise
  let timerReady
  const sweeps = new Set()

  // Serialize publication so overlapping interval/disposal requests cannot race
  // two renames or leave an older snapshot on top of a newer one.
  const refreshLiveSnapshot = () => {
    const task = pendingWrite.then(async () => {
      if (!generation.active || disposed) return
      const sessions = ctx.sessions.list()
      if (!Array.isArray(sessions)) throw new TypeError('sessions.list() must return an array')
      await writeSnapshotAtomically(liveFile, {
        version: 1,
        updatedAt: Date.now(),
        sessions: sessions.map((session) => session.id),
      }, () => generation.active && !disposed)
    })
    pendingWrite = task.catch(() => {})
    return task
  }

  const requestAuthorityRefresh = () => {
    if (disposed) return
    const task = refreshLiveSnapshot()
    void task.catch((error) => {
      if (!disposed) warn(ctx, 'live-session snapshot', error)
    })
  }

  const sweep = async () => {
    if (disposed) return
    try {
      // Every invocation refreshes authority first, including a request that is
      // coalesced because another sweep is already running.
      await refreshLiveSnapshot()
    } catch (error) {
      if (!disposed) warn(ctx, 'live-session snapshot', error)
      return
    }
    if (disposed || running) return
    // Keep the check and the flag update in the same synchronous turn; a
    // ledger read between them lets two simultaneous requests both pass.
    running = true
    try {
      try {
        if (!await hasManagedLedger(settings.baseDir)) return
      } catch (error) {
        if (!disposed) warn(ctx, 'tab ledger inspection', error)
        return
      }
      if (disposed) return
      await runSweeper(
        settings.sweeperPath,
        settings.baseDir,
        liveFile,
        settings.sweepTimeoutMs,
      )
    } catch (error) {
      if (!disposed) warn(ctx, 'tab sweep', error)
    } finally {
      running = false
    }
  }

  const requestSweep = () => {
    if (disposed) return
    try {
      const task = sweep()
      sweeps.add(task)
      void task.catch((error) => {
        if (!disposed) warn(ctx, 'tab sweep', error)
      }).finally(() => sweeps.delete(task))
    } catch (error) {
      warn(ctx, 'tab sweep', error)
    }
  }

  const registerInterval = () => {
    if (typeof ctx.inject === 'function') {
      const timerFiber = ctx.inject(['timer'], (timerCtx) => {
        try {
          return timerCtx.effect(
            () => timerCtx.interval(requestSweep, settings.sweepIntervalMs),
            'browser-tab-lifecycle owned interval',
          )
        } catch (error) {
          // Child activation is asynchronous; sanitize before Cordis logs it.
          throw safeFailure('timer registration', error)
        }
      })
      timerReady = timerFiber.await()
      void timerReady.catch(() => {})
      return () => timerFiber.dispose()
    }
    return ctx.interval(requestSweep, settings.sweepIntervalMs)
  }

  let disposeEffect
  try {
    disposeEffect = ctx.effect(() => {
      let disposeListener
      let disposeCreatedListener
      let disposeInterval
      try {
        disposeListener = ctx.on('session/disposed', requestSweep)
        disposeCreatedListener = ctx.on('session/created', requestAuthorityRefresh)
        disposeInterval = registerInterval()
      } catch (error) {
        void disposeQuietly(disposeListener)
        void disposeQuietly(disposeCreatedListener)
        void disposeQuietly(disposeInterval)
        throw safeFailure('resource registration', error)
      }

      return () => {
        if (disposePromise) return disposePromise
        disposed = true
        generation.active = false
        const listenerCleanup = disposeQuietly(disposeListener)
        const createdListenerCleanup = disposeQuietly(disposeCreatedListener)
        const intervalCleanup = disposeQuietly(disposeInterval)
        // Drain both publication and already-started sweepers. The execFile
        // timeout bounds the wait, and no old instance can publish after unload.
        disposePromise = Promise.allSettled([
          pendingWrite,
          listenerCleanup,
          createdListenerCleanup,
          intervalCleanup,
          ...sweeps,
        ]).then(() => undefined)
        return disposePromise
      }
    }, 'browser-tab-lifecycle live ledger and sweeper')
  } catch (error) {
    throw safeFailure('resource registration', error)
  }

  try {
    await refreshLiveSnapshot()
  } catch (error) {
    await disposeQuietly(disposeEffect)
    throw safeFailure('startup live-session snapshot', error)
  }

  if (timerReady) {
    try {
      await timerReady
    } catch (error) {
      await disposeQuietly(disposeEffect)
      throw safeFailure('timer registration', error)
    }
  }

  return disposeEffect
}
