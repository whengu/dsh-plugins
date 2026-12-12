/**
 * dsh-drift-watch — the host half of a course-correction watchdog.
 *
 * The plugin stores no session content. Per session it keeps only counters,
 * booleans, and at most one pending reminder. Every `intervalModelCalls`
 * persisted `assistant/message` events it takes the current
 * `Session.deriveMessages()` projection, renders it verbatim, and asks a
 * dedicated judge whether the main model is repeating the same class of action
 * without making progress. A `drifting` verdict becomes one fixed reminder,
 * offered at the next `agent/pre-step` of the same turn — whenever the verdict
 * happens to arrive — and only when that step was going to run anyway.
 *
 * The check is scheduled on a microtask, never inline: `session/event` is
 * dispatched while the host is publishing an append, and the check must read
 * the projection after publication has finished. Every internal failure is
 * contained and logged as `class=internal`; nothing here may reject into the
 * host or turn a failed judge call into an interruption.
 *
 * @module dsh-drift-watch
 */

import { randomUUID } from 'node:crypto';
import z from '@deepseek-ai/schemastery';
import { reviewSystem } from './digest.js';
import { renderReviewInput } from './render.js';
import { callReviewer, errorMessage, ReviewFailure } from './review.js';
import { DEFAULTS, liveConfig, resolveConfig, reviewReady, TIMEOUT_MAX } from './settings.js';

/** Stable plugin id for the Loader row. */
export const name = 'drift-watch';

/** The agent registry is how a Session id becomes the live Agent. */
export const inject = ['agents'];

/** Source tag on the one reminder this plugin can inject. */
export const SOURCE_KIND = 'drift-watch';

/** Summary shown by the UI for that reminder; fixed, with no counts or evidence. */
const REMINDER_SUMMARY = '疑似原地打转';

/** Folded internal-error message limit from the design. */
const INTERNAL_MESSAGE_LIMIT = 200;

/**
 * Loader/plugins-page schema. Exactly fourteen fields; every field except the
 * non-live `enabled` gate is `.volatile()`, so the plugins page can change it
 * in place without a reload.
 */
export const Config = z.object({
  enabled: z.boolean().default(DEFAULTS.enabled),

  active: z.boolean().default(DEFAULTS.active).volatile(),
  baseURL: z.string().default(DEFAULTS.baseURL).volatile(),
  apiKey: z.string().default(DEFAULTS.apiKey).role('secret').volatile(),
  model: z.string().default(DEFAULTS.model).volatile(),
  followSessionModel: z.boolean().default(DEFAULTS.followSessionModel).volatile(),
  maxTokens: z.number().step(1).min(1).default(DEFAULTS.maxTokens).volatile(),
  timeoutMs: z.number().step(1).min(1).max(TIMEOUT_MAX).default(DEFAULTS.timeoutMs).volatile(),
  intervalModelCalls: z.number().step(1).min(30).default(DEFAULTS.intervalModelCalls).volatile(),
  reviewPrompt: z.string().default(DEFAULTS.reviewPrompt).volatile(),
  reviewReminder: z.string().default(DEFAULTS.reviewReminder).volatile(),
  includeToolResults: z.boolean().default(DEFAULTS.includeToolResults).volatile(),
  maxPerSession: z.number().step(1).min(0).default(DEFAULTS.maxPerSession).volatile(),
  includeSubagents: z.boolean().default(DEFAULTS.includeSubagents).volatile(),
});

/** One message's content blocks, tolerating a malformed event without throwing. */
function hasToolCall(message) {
  const content = message?.content;
  return Array.isArray(content) && content.some((block) => block !== null && block?.type === 'tool-call');
}

/**
 * Install the watcher.
 *
 * @param {object} ctx plugin context (a Cordis Context): `logger`, `on`,
 *   `agents`, `effect`; every listener and effect is disposed with it
 * @param {Record<string, any> | undefined} rawConfig the Loader's `config:` block
 * @param {{fetch?: typeof fetch}} [deps] test seam: the HTTP implementation
 */
export function apply(ctx, rawConfig, deps = {}) {
  // `enabled` is an activation gate, not a live field: false means nothing is
  // registered at all and a reload is required to turn it back on.
  const initial = liveConfig(rawConfig);
  if (initial.enabled === false) return;

  const fetchImpl = deps.fetch ?? globalThis.fetch;
  const lifetime = new AbortController();
  ctx.effect(() => () => lifetime.abort());

  /** The last invalid-config message warned about, so one bad edit warns once. */
  let reportedConfigError = '';
  let endpointWarningShown = false;

  function noteEndpoint(config) {
    if (endpointWarningShown || config === undefined || reviewReady(config)) return;
    endpointWarningShown = true;
    ctx.logger.warn(
      'drift-watch: 判定端点尚未配置（baseURL/model 为空）：不送审、不插话。在插件页填写后立即生效。',
    );
  }

  /**
   * The current config, or undefined while it is invalid.
   *
   * An invalid live edit pauses checks and delivery instead of throwing into
   * the host; the next valid read clears the warning state and resumes.
   *
   * @returns {Readonly<Record<string, any>> | undefined}
   */
  function currentConfig() {
    try {
      const config = resolveConfig(liveConfig(rawConfig));
      reportedConfigError = '';
      noteEndpoint(config);
      return config;
    } catch (error) {
      const message = errorMessage(error);
      if (message !== reportedConfigError) {
        reportedConfigError = message;
        ctx.logger.warn(`drift-watch: 配置无效，暂停纠偏检查直到修正：${message}`);
      }
      return undefined;
    }
  }

  /** Per-session state: counters, booleans, and the single pending reminder. */
  const states = new Map();

  function stateFor(sessionId) {
    let state = states.get(sessionId);
    if (state === undefined) {
      state = {
        modelCalls: 0,
        lastCheckedCalls: 0,
        lastHadToolCalls: false,
        reviewing: false,
        scheduled: false,
        pending: null,
        deliveries: 0,
        // Aborted when this session or its agent is disposed, so an in-flight
        // judge request does not outlive the conversation it is judging.
        abort: new AbortController(),
      };
      states.set(sessionId, state);
    }
    return state;
  }

  /** Whether this session is watched, using only `SessionHeader.origin`. */
  function watched(session, config) {
    return session?.header?.origin !== 'subagent' || config?.includeSubagents === true;
  }

  /**
   * The model a correction check runs on.
   *
   * The configured dedicated judge is the default. `followSessionModel` opts
   * into the session's own request-header model, falling back to the configured
   * value when the header has none yet.
   */
  function reviewModelFor(agent, config) {
    if (config.followSessionModel !== true) return config.model;
    try {
      const model = agent?.session?.requestHeader?.()?.config?.model;
      if (typeof model === 'string' && model.trim().length > 0) return model;
    } catch {
      // No request logged yet; fall back to the configured model.
    }
    return config.model;
  }

  /** The fixed reminder, with its source label and no session content. */
  function reminderMessage(text) {
    return Object.freeze({
      id: randomUUID(),
      role: 'user',
      content: Object.freeze([Object.freeze({ type: 'text', text })]),
      source: Object.freeze({ kind: SOURCE_KIND, form: 'notice', summary: REMINDER_SUMMARY }),
    });
  }

  function logSkipped(sessionId, reason) {
    ctx.logger.info(`drift-watch: review skipped reason=${reason} session=${sessionId}`);
  }

  function logDropped(sessionId, reason) {
    ctx.logger.info(`drift-watch: reminder dropped reason=${reason} session=${sessionId}`);
  }

  /** Fold an internal error to the design's one-line digest; never log session content. */
  function logInternal(sessionId, error) {
    const errorName = error instanceof Error && error.name.length > 0 ? error.name : typeof error;
    const folded = errorMessage(error).replace(/\s+/g, ' ').trim().slice(0, INTERNAL_MESSAGE_LIMIT);
    ctx.logger.warn(
      `drift-watch: review failed class=internal error=${errorName} message=${folded} session=${sessionId}`,
    );
  }

  function logFailure(sessionId, trigger, failure) {
    const status = failure.status === undefined ? '' : ` status=${failure.status}`;
    ctx.logger.warn(
      `drift-watch: review failed class=${failure.failureClass}${status} session=${sessionId} seq=${trigger.seq}`,
    );
  }

  /**
   * Run one queued check.
   *
   * `scheduled` was set at the trigger point; `lastCheckedCalls` was already
   * advanced there, so a skipped window is not retried immediately. The whole
   * body is contained: a microtask exception would otherwise escape into the
   * process-level unhandled-rejection machinery.
   *
   * @param {string} sessionId
   * @param {{seq: number, turn: number, step: number, modelCalls: number}} trigger
   */
  async function runCheck(sessionId, trigger) {
    const state = states.get(sessionId);
    if (state === undefined) {
      logSkipped(sessionId, 'session-gone');
      return;
    }
    state.scheduled = false;

    const config = currentConfig();
    if (config === undefined || config.active !== true) return;

    const agent = ctx.agents.get(sessionId);
    if (agent === undefined) {
      logSkipped(sessionId, 'session-gone');
      return;
    }
    if (watched(agent.session, config) === false) return;
    if (state.reviewing === true) {
      logSkipped(sessionId, 'in-flight');
      return;
    }
    if (reviewReady(config) === false) return;

    state.reviewing = true;
    try {
      const messages = agent.session.deriveMessages();
      const userContent = renderReviewInput(messages, {
        includeToolResults: config.includeToolResults,
      });
      const model = reviewModelFor(agent, config);
      if (typeof model !== 'string' || model.trim().length === 0) return;

      ctx.logger.info(
        `drift-watch: review requested session=${sessionId} modelCalls=${trigger.modelCalls} seq=${trigger.seq}`,
      );
      const result = await callReviewer({
        baseURL: config.baseURL,
        apiKey: config.apiKey,
        model,
        maxTokens: config.maxTokens,
        system: reviewSystem(config.reviewPrompt),
        userContent,
        signal: AbortSignal.any([lifetime.signal, state.abort.signal, AbortSignal.timeout(config.timeoutMs)]),
        fetchImpl,
      });
      ctx.logger.info(`drift-watch: review verdict=${result.verdict} session=${sessionId} seq=${trigger.seq}`);
      if (result.verdict !== 'drifting') return;

      // The verdict is stale if the kill switch, the watch scope, the session,
      // or this state disappeared while the request was in flight.
      const fresh = currentConfig();
      if (fresh === undefined || fresh.active !== true) return;
      if (watched(agent.session, fresh) === false) return;
      if (states.get(sessionId) !== state) {
        logSkipped(sessionId, 'session-gone');
        return;
      }
      if (ctx.agents.get(sessionId) !== agent) {
        logSkipped(sessionId, 'session-gone');
        return;
      }
      if (state.pending !== null) {
        logDropped(sessionId, 'already-pending');
        return;
      }

      state.pending = { turn: trigger.turn, text: fresh.reviewReminder };
      ctx.logger.info(
        `drift-watch: reminder queued session=${sessionId} turn=${trigger.turn} step=${trigger.step}`,
      );
    } catch (error) {
      if (error instanceof ReviewFailure) logFailure(sessionId, trigger, error);
      else logInternal(sessionId, error);
    } finally {
      state.reviewing = false;
    }
  }

  /**
   * Schedule a check when the call count is due.
   *
   * The trigger conditions are exactly the design's: watched session, live
   * `active`, valid config, configured endpoint, no in-flight or queued check,
   * and at least `intervalModelCalls` new persisted assistant messages. The
   * per-session speaking budget is deliberately absent: it limits talking, not
   * watching.
   */
  function scheduleCheck(session, config, trigger) {
    if (config === undefined || config.active !== true || reviewReady(config) === false) return;
    if (watched(session, config) === false) return;
    const state = states.get(session.id);
    if (state === undefined || state.scheduled === true || state.reviewing === true) return;
    if (state.modelCalls - state.lastCheckedCalls < config.intervalModelCalls) return;

    // Advance at the scheduling point, not on completion: the same batch of
    // already-counted calls must never trigger a second check.
    state.lastCheckedCalls = state.modelCalls;
    state.scheduled = true;
    queueMicrotask(() => {
      void runCheck(session.id, trigger).catch((error) => {
        // runCheck contains its own errors; this is the last-resort boundary.
        logInternal(session.id, error);
      });
    });
  }

  // The observer only counts and queues. It never appends: the host is still
  // publishing the append this event belongs to, and a reentrant append is
  // rejected by Session.publicationEntry().
  ctx.on('session/event', (session, event) => {
    if (session === null || typeof session !== 'object') return;
    const config = currentConfig();
    if (config !== undefined && watched(session, config) === false) return;
    // While a live edit is invalid, keep counting the main session so the
    // recovered configuration is judged against the real call count. The
    // default watch scope still excludes subagents.
    if (config === undefined && session.header?.origin === 'subagent') return;

    const state = stateFor(session.id);
    if (event?.type !== 'assistant/message') return;

    state.modelCalls += 1;
    state.lastHadToolCalls = hasToolCall(event.data?.message);
    if (config !== undefined) {
      scheduleCheck(session, config, {
        seq: event.seq,
        turn: event.data?.turn,
        step: event.data?.step,
        modelCalls: state.modelCalls,
      });
    }
  });

  // The only delivery point: a step that was going to run anyway. The reminder
  // is appended to the waterfall's decision, never written to the inbox, so it
  // can neither wake a session nor manufacture a step.
  ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next();
    if (decision.kind !== 'enter') return decision;

    const agent = payload?.agent;
    const session = agent?.session;
    const sessionId = agent?.id ?? session?.id;
    const state = states.get(sessionId);
    if (state === undefined) return decision;

    // 1. Nothing queued.
    const pending = state.pending;
    if (pending === null) return decision;

    // 2. A reminder never crosses a turn.
    if (payload.turn !== pending.turn) {
      state.pending = null;
      logDropped(sessionId, 'stale-turn');
      return decision;
    }

    // 3. Live kill switch (and watch scope) re-read at the delivery point.
    const config = currentConfig();
    if (config === undefined || config.active !== true || watched(session, config) === false) {
      state.pending = null;
      logDropped(sessionId, 'inactive');
      return decision;
    }

    // 4. The speaking budget; checks continue independently of it.
    if (state.deliveries >= config.maxPerSession) {
      state.pending = null;
      logDropped(sessionId, 'budget-exhausted');
      return decision;
    }

    // 5. A Stop is already cancelling this step: keep the slot, add nothing.
    if (payload.signal?.aborted === true) return decision;

    // 6. Never manufacture a step. Append only when the step already has a
    //    message entering (it will run regardless) or the previous assistant
    //    turn left live tool calls (the loop continues by itself).
    if ((decision.messages?.length ?? 0) === 0 && state.lastHadToolCalls !== true) {
      return decision;
    }

    // 7. Deliver exactly once.
    const reminder = reminderMessage(pending.text);
    state.pending = null;
    state.deliveries += 1;
    ctx.logger.info(
      `drift-watch: reminder delivered session=${sessionId} turn=${payload.turn} step=${payload.step}`,
    );
    return { ...decision, messages: [...decision.messages, reminder] };
  });

  ctx.on('agent/disposed', ({ agent }) => {
    if (agent?.id === undefined) return;
    states.get(agent.id)?.abort.abort();
    states.delete(agent.id);
  });
  ctx.on('session/disposed', (session) => {
    if (session?.id === undefined) return;
    states.get(session.id)?.abort.abort();
    states.delete(session.id);
  });

  // Surface a missing endpoint or an invalid startup config once, at load.
  currentConfig();
}
