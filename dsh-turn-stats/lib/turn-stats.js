/**
 * `turnStats` — the last few settled model calls, aggregated.
 *
 * Why this unit exists: the host ships two statistics projections
 * (`sessionStats`, `tokenUsage`) and both publish whole-session sums only —
 * their `wire.view` returns scalars accumulated since the first event, which is
 * why the composer pills stop moving in a long session. The durable log already
 * carries every input this fold needs at *call* granularity, so the fix is a
 * narrower aggregation, not a client-side guess: the Host keeps computing and
 * the browser keeps reading a projection value (`practices.md:38` — the Client
 * must not fold session events itself).
 *
 * v3 widened the window from one call to a window of them. v2 had published a
 * single call and let each new one overwrite it, which fixed "the pills don't
 * move for hours" but replaced a number that was too smooth with one that was as
 * noisy as its smallest step (REQUIREMENTS §6.2 accepted that cost; §7 took half
 * of it back). v3 chose five because five calls is about one Turn's worth of
 * steps (measured median 9 steps per Turn, README §「作用」) — enough to damp a
 * single short step without smearing a slow call over a long stretch of fast
 * ones.
 *
 * v4 keeps that as the DEFAULT and hands the choice to the reader: the fold now
 * retains `RECENT_WINDOW` calls and publishes an aggregate per `WINDOW_PRESETS`
 * entry, and the browser picks a key. The displayed default is still five, so a
 * reader who never touches the control sees the figures 0.3.0 showed. The fold
 * still owns every sum — widening the retained window is what lets a pick be
 * instant, not what moves the maths to the Client.
 *
 * Measurement rules are copied field for field from the host's own fold
 * (`dsh-session-stats/lib/types/projection.js`) so the two views of the same
 * session cannot disagree:
 *
 * - a decode span runs from the settled attempt's own first token to
 *   `assistant/message`, and only a call whose usage reported `outputTokens` is
 *   timed at all — an untimed call joins no window at all, which is what keeps
 *   the quotient honest;
 * - the first token time comes from `assistantStreamFirstTokenTime`, imported
 *   from `@deepseek-ai/dsh-llm` rather than re-implemented, so the token
 *   predicate (`isTokenDelta`) and the compact-record walk stay the host's;
 * - the cache denominator is the three disjoint prompt buckets
 *   (`inputTokens + cacheReadTokens + cacheWriteTokens`); they are disjoint by
 *   contract — `inputTokens` is uncached input only — so their sum is the billed
 *   input;
 * - **aggregation is a ratio of sums, not an average of ratios.** Weighting by
 *   tokens is what the host does across steps (`cacheHitPercent`,
 *   `dsh-client-ui-chat/lib/client.js:9525`); averaging percentages would let a
 *   200-token step outvote an 8,000-token one. With a one-call window the two
 *   coincide, which is why v2 never had to state the difference;
 * - time to first token needs the request's own opening boundary, which the
 *   settled event does NOT carry: `step/start` is a separate durable event. This
 *   fold therefore tracks it exactly like the host does (`projection.js:86-99`)
 *   and also takes a first token seen on an abandoned `assistant/attempt`, so a
 *   retried step's TTFT is measured from when the request opened, not from when
 *   its successful attempt happened to start speaking.
 *
 * That last rule is the one thing v3 adds a prerequisite for, and the honesty
 * rule that goes with it: a settled call whose `step/start` this fold never saw
 * (a window boundary, a replay that began mid-step) joins the speed and cache
 * window and reports `ttftMs: null`. It is counted out of the TTFT mean rather
 * than given a fabricated zero, so `ttftSteps` can legitimately be smaller than
 * `count` — the wire publishes both so a reader can see the sample sizes.
 *
 * Publishing rule: a call's figures join the window when that call settles
 * (`assistant/message`). A call that cannot be timed honestly — no reported
 * `outputTokens`, or no first token recoverable from its stream — joins
 * nothing: the previous window stays on screen rather than a fabricated zero or
 * an empty pill.
 *
 * `turnStatsView` returns `state.published`, a value the fold built, and that is
 * a constraint rather than a style choice. The registry gates its feed in two
 * steps: it recomputes the view only when the *state* reference changed
 * (`!Object.is(next, previousState)`) and pushes only when the *view* reference
 * then changed (`!Object.is(views[0], views[1])`) —
 * `dsh-session-projection/lib/index.js:557-567`. v3's `step/start`,
 * `assistant/attempt` and `step/end` all change the state (the open boundary),
 * so a view built on the spot would hand the registry a fresh object every one
 * of those events and ship a full frame plus a client repaint per step, with the
 * numbers unchanged. Materialising the aggregates in the state makes those events
 * carry the same reference through, and the feed stays silent. Since v4 that
 * published object carries one aggregate per preset, so the per-frame cost is
 * the presets, not the retained window: the raw `recent` entries never cross the
 * wire.
 *
 * What this unit deliberately does not do: render a rate while a call is still
 * streaming. No committed event carries usage before settlement (`usage` arrives
 * with `assistant/message`), so anything shown earlier would be the frontend
 * guessing that requirement 2.4 forbids. The official live source
 * (`agent/assistant-stream`) is rejected for the same reason plus one more: the
 * cache buckets are unavailable before settlement either, so one pill would move
 * live while its neighbour stayed step-wise — see DESIGN §7.
 *
 * @module turn-stats
 */

import { assistantStreamFirstTokenTime } from "@deepseek-ai/dsh-llm";
import { z } from "zod";

/** Projection key this plugin owns. Read on the client with `useProjection`. */
export const TURN_STATS_KEY = "turnStats";

/**
 * How many settled calls the fold RETAINS. This is the ceiling of what the
 * reader can ask for, not a displayed figure: the pills average over the
 * `DEFAULT_WINDOW` or whichever `WINDOW_PRESETS` entry the reader picked, and
 * picking is a browser-side action, so the fold has to keep the widest window
 * anyone can pick. Widening it changes what a persisted row can hold, so it is a
 * fold-rule change and comes with a `TURN_STATS_STATE_VERSION` bump.
 */
export const RECENT_WINDOW = 20;

/**
 * The window the pills show before the reader touches anything, and the window
 * the wire's TOP-LEVEL fields describe (see `turnStatsPublishedSchema` for why
 * those fields stay). Changing it moves the figures the pills show on a fresh
 * page, so it is likewise a fold-rule change.
 */
export const DEFAULT_WINDOW = 5;

/**
 * The windows the reader can switch between on the page. Every entry must fit
 * inside `RECENT_WINDOW` (a test pins it) because a preset the fold cannot
 * fill would silently mean "the whole retained window" and read as a lie about
 * its own sample size. The list is also the key set of the wire's `windows`
 * map, so it is the contract the browser half is pinned against.
 */
export const WINDOW_PRESETS = [1, 3, 5, 10, 20];

/**
 * 4 — v4 widened the retained window to `RECENT_WINDOW`, published one aggregate
 * per preset (`windows`), and replaced the v3 `totals` field with `published`,
 * the object the wire actually carries. 3 — v3 replaced the single last call with
 * a window of them, added the time-to-first-token boundary the host fold keeps,
 * and moved the published figures into the state so the change feed stays
 * reference-stable. Bump whenever a state field or a fold rule changes: the
 * registry pulls a version-mismatched row's read floor back to seq 0
 * (`restoreFloor`, `dsh-session-projection/lib/index.js:346-354`), so the first
 * cold read of each session refolds its log rather than serving stale figures.
 * That bump is not a formality: `restore()` parses a version-matching row with
 * `stateSchema` and NO guard (`index.js:422-424`), so changing state fields
 * without bumping does not read stale data, it throws inside the session's open
 * path.
 */
export const TURN_STATS_STATE_VERSION = 4;

/** One settled model call's own contribution to the window. */
export const turnStatCallSchema = z
  .object({
    /** The Turn this call belongs to; informational, for debugging and tests. */
    turn: z.number().int().nonnegative(),
    /** The step this call settled in, when the event carried one. */
    step: z.number().int().nonnegative().nullable(),
    /** Decode wall time (first token → `assistant/message`) in ms. */
    decodeMs: z.number().nonnegative(),
    /** Provider output tokens for this call, timed on the same window. */
    decodeTokens: z.number().nonnegative(),
    /** Cache-read input tokens reported by this call. */
    cacheReadTokens: z.number().nonnegative(),
    /** This call's billed input: the three disjoint prompt buckets added. */
    billedInputTokens: z.number().nonnegative(),
    /** First token minus `step/start`, or null when that boundary was never seen. */
    ttftMs: z.number().nonnegative().nullable(),
  })
  .strict();

/**
 * The sums of one window of settled calls. Plain sums so a reader can divide
 * them itself and get exactly what the fold computed — no percentage is ever
 * published, because a percentage cannot be re-windowed.
 */
const callAggregateShape = {
  /** Calls in this window (1..`RECENT_WINDOW`); the pills show it in the dialog. */
  count: z.number().int().nonnegative(),
  /** Sum of the window's decode wall time in ms. */
  decodeMs: z.number().nonnegative(),
  /** Sum of the window's output tokens, timed on those same windows. */
  decodeTokens: z.number().nonnegative(),
  /** Sum of the window's cache-read input tokens. */
  cacheReadTokens: z.number().nonnegative(),
  /** Sum of the window's billed input: the three disjoint prompt buckets. */
  billedInputTokens: z.number().nonnegative(),
  /** Sum of the measurable calls' time to first token in ms. */
  ttftMs: z.number().nonnegative(),
  /** How many calls in the window have a `ttftMs` — may be below `count`. */
  ttftSteps: z.number().int().nonnegative(),
};

/** One window's sums; also one entry of the wire's `windows` map. */
export const turnStatsSchema = z.object(callAggregateShape).strict();

/**
 * One aggregate per switchable window, keyed by the preset as a string (JSON
 * object keys are strings, and the browser looks its current preset up in this
 * map by `String(n)` — the only arithmetic the Client performs).
 */
export const turnStatsWindowsSchema = z
  .object(Object.fromEntries(WINDOW_PRESETS.map((size) => [String(size), turnStatsSchema])))
  .strict();

/**
 * The projection's client-facing shape.
 *
 * The seven top-level fields are `windows[String(DEFAULT_WINDOW)]` spelled out
 * in place, and they are here for one reason: the Host half and the browser half
 * can be running different code generations for a short, normal stretch — the
 * package is replaced while the page still holds the previous bundle, or the
 * page is refreshed against a Host that has not reloaded its module yet. With the
 * default window's sums still at the top level, both directions of that mismatch
 * degrade to what 0.3.0 showed. With only a `windows` map, an old Client reading
 * a new Host would find `decodeMs` absent and BOTH pills would vanish.
 */
export const turnStatsPublishedSchema = z.object({ ...callAggregateShape, windows: turnStatsWindowsSchema }).strict();

/** The request boundary a call has not settled into yet, per the host's fold. */
export const openStepSchema = z
  .object({
    turn: z.number().int().nonnegative(),
    step: z.number().int().nonnegative(),
    /** The `step/start` event's time: the origin of this step's TTFT. */
    startTime: z.number().nonnegative(),
    /** Earliest first-token time seen for this step, from an attempt or the message. */
    firstTokenTime: z.number().nonnegative().nullable(),
  })
  .strict();

/** Fold state: the window, what it publishes, and the open boundary. */
export const turnStatsStateSchema = z
  .object({
    /** Most recent first? No — oldest first, newest appended last, capped. */
    recent: z.array(turnStatCallSchema).max(RECENT_WINDOW),
    /**
     * Built from `recent` by the fold at append time; null only while the window
     * is empty. It is persisted rather than derived in `view()` for the reason at
     * the top of this module: the view has to hand back the SAME reference for
     * events that changed no figure.
     */
    published: turnStatsPublishedSchema.nullable(),
    openStep: openStepSchema.nullable(),
  })
  .strict();

/**
 * A non-negative finite number, the way the host fold guards provider counts.
 * @param {unknown} value
 * @returns {number | undefined} `undefined` when the bucket is absent or unusable.
 */
function count(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : void 0;
}

/**
 * A turn/step identity number. Stricter than `count` on purpose: these values
 * land in persisted state whose schema demands integers, so a fractional
 * identity accepted here would make the next restore throw while opening the
 * session. A non-integer identity is treated as absent instead.
 * @param {unknown} value
 * @returns {number | undefined}
 */
function stepNo(value) {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : void 0;
}

/**
 * One usage bucket, strictly: absent is a legitimate zero, a usable count is
 * itself, and anything present-but-invalid rejects the whole call — the same
 * treatment `outputTokens` already gets. Silently zeroing a corrupt bucket
 * would distort the cache-hit figure while looking like data.
 * @param {unknown} value
 * @returns {number | null} `null` when the bucket is present but unusable.
 */
function bucket(value) {
  if (value === undefined) return 0;
  const n = count(value);
  return n === void 0 ? null : n;
}

/**
 * The same boundary the host fold uses, read from one settled call's own
 * compact stream.
 * @param {unknown} stream
 * @returns {number | null} `null` when no token time can be recovered.
 */
function firstTokenOf(stream) {
  if (!Array.isArray(stream)) return null;
  let time;
  try {
    time = assistantStreamFirstTokenTime(stream);
  } catch {
    // A stream shape the helper cannot walk must not take the fold (and with
    // it the session's projection restore) down with it: no first token is
    // recoverable from it, which is the same answer a clean miss gives.
    return null;
  }
  return typeof time === "number" && Number.isFinite(time) && time >= 0 ? time : null;
}

/**
 * The sums of one window. Rebuilt whole from at most `RECENT_WINDOW` entries on
 * every append instead of being adjusted incrementally: the arithmetic is trivial,
 * the result cannot drift from the entries it summarises, and a restore that
 * refolds a log from seq 0 lands on the same figures as one that resumed from a
 * row.
 * @param {Array<import('./turn-stats.js').z.infer<typeof turnStatCallSchema>>} calls
 * @returns {import('./turn-stats.js').z.infer<typeof turnStatsSchema> | null}
 */
function sumWindow(calls) {
  if (calls.length === 0) return null;
  const totals = {
    count: calls.length,
    decodeMs: 0,
    decodeTokens: 0,
    cacheReadTokens: 0,
    billedInputTokens: 0,
    ttftMs: 0,
    ttftSteps: 0,
  };
  for (const call of calls) {
    totals.decodeMs += call.decodeMs;
    totals.decodeTokens += call.decodeTokens;
    totals.cacheReadTokens += call.cacheReadTokens;
    totals.billedInputTokens += call.billedInputTokens;
    if (call.ttftMs !== null) {
      totals.ttftMs += call.ttftMs;
      totals.ttftSteps += 1;
    }
  }
  return totals;
}

/**
 * Everything the reader can currently be shown, for every preset at once.
 *
 * Publishing all of them is what keeps the arithmetic on the Host: the browser
 * picks a key instead of summing (`practices.md:38` — the value reaches the
 * Client already computed), and a preset switch costs no round trip and no
 * refold. Each preset sums its own `slice(-size)`, so a session that has settled
 * fewer calls than the preset simply reports the calls it has — the "不足 N 次按
 * 实际次数" rule is `count` being smaller, which the dialog shows.
 *
 * @param {Array<import('./turn-stats.js').z.infer<typeof turnStatCallSchema>>} calls
 * @returns {import('./turn-stats.js').z.infer<typeof turnStatsPublishedSchema> | null}
 */
function publishWindow(calls) {
  const windows = {};
  for (const size of WINDOW_PRESETS) {
    const sums = sumWindow(calls.slice(-size));
    // `calls` is non-empty in every caller below, so a preset always has a
    // sample; the guard keeps a future caller from publishing `null` into a
    // field the wire schema declares non-null.
    if (sums === null) return null;
    windows[String(size)] = sums;
  }
  const displayed = windows[String(DEFAULT_WINDOW)];
  return { ...displayed, windows };
}

/** @returns {import('./turn-stats.js').z.infer<typeof turnStatsStateSchema>} */
export function initialTurnStatsState() {
  return { recent: [], published: null, openStep: null };
}

/**
 * Fold one durable event.
 *
 * Four event types are consumed — `step/start`, `assistant/attempt`,
 * `assistant/message`, `step/end`; every other one returns the identical
 * reference. That identity is load-bearing twice over: the registry skips the
 * view entirely for an unchanged state (`index.js:558-562`), and the view keeps
 * the same `totals` reference across the boundary-only events, so the change
 * feed moves once per settled call and not once per step.
 *
 * @param {import('./turn-stats.js').z.infer<typeof turnStatsStateSchema>} state
 * @param {any} event - one durable Session event.
 * @returns the same state, or the folded successor.
 */
export function applyTurnStatsEvent(state, event) {
  switch (event?.type) {
    case "step/start": {
      const turn = stepNo(event.data?.turn);
      const step = stepNo(event.data?.step);
      const time = count(event.time);
      // Without the whole identity there is nothing to match a settlement
      // against, and without a time the TTFT would be a guess.
      if (turn === void 0 || step === void 0 || time === void 0) return state;
      // A repeated start for the step already open is not a new origin: keeping
      // the first boundary (and any first token already seen under it) is what
      // the latency question asks for. A start for a different step replaces.
      const open = state.openStep;
      if (open !== null && open.turn === turn && open.step === step) return state;
      return { ...state, openStep: { turn, step, startTime: time, firstTokenTime: null } };
    }

    case "assistant/attempt": {
      const open = state.openStep;
      if (open === null || open.turn !== stepNo(event.data?.turn) || open.step !== stepNo(event.data?.step)) return state;
      const first = firstTokenOf(event.data?.stream);
      if (first === null) return state;
      // The earliest token wins: a retried step opened its request once, and the
      // host fold reads TTFT from that opening (projection.js:91-99). Arrival
      // order is not time order under replay, so keep the smaller time rather
      // than the first one to arrive.
      if (open.firstTokenTime !== null && open.firstTokenTime <= first) return state;
      return { ...state, openStep: { ...open, firstTokenTime: first } };
    }

    case "assistant/message": {
      const turn = stepNo(event.data?.turn);
      const step = stepNo(event.data?.step);
      const time = count(event.time);
      // Without a Turn this call cannot be attributed, and without an event time
      // the decode window would be a guess.
      if (turn === void 0 || time === void 0) return state;

      const usage = event.data?.usage;
      const outputTokens = count(usage?.outputTokens);
      if (outputTokens === void 0) return state;
      const cacheReadTokens = bucket(usage?.cacheReadTokens);
      const inputTokens = bucket(usage?.inputTokens);
      const cacheWriteTokens = bucket(usage?.cacheWriteTokens);
      if (cacheReadTokens === null || inputTokens === null || cacheWriteTokens === null) return state;

      const open = state.openStep;
      // A step the fold never opened (window boundary, replay starting mid-step)
      // still has an honest decode window and honest buckets; only its TTFT has
      // no origin, and that one field goes null rather than being invented.
      const matched = open !== null && open.turn === turn && step !== void 0 && open.step === step;
      // Two different questions, so two different first tokens, and this split is
      // deliberate rather than a leftover:
      //   • the DECODE window runs from the settled attempt's own first token, so
      //     tokens and the time they were produced over stay the same attempt's
      //     (0.2.0's rule, pinned by its tests);
      //   • the LATENCY runs from the step's opening to the FIRST token the step
      //     ever produced, abandoned attempt included, which is what the user
      //     waited for and what the host's `ttftMs` measures (projection.js:104).
      // Crediting the earlier attempt to the decode window would fold retry
      // backoff into a throughput figure; crediting the later one to the latency
      // would under-report a wait the reader actually sat through.
      const ownFirstToken = firstTokenOf(event.data?.stream);
      // An untimed call has no honest rate, so it joins no window at all. A
      // settlement timestamped before its own first token is untimed in the
      // same sense (clock skew between the two clocks being compared) — it is
      // excluded rather than clamped to a flattering zero.
      if (ownFirstToken === null || time < ownFirstToken) return state;
      const stepFirstToken = matched ? (open.firstTokenTime ?? ownFirstToken) : null;

      const call = {
        turn,
        step: step ?? null,
        decodeMs: time - ownFirstToken,
        decodeTokens: outputTokens,
        cacheReadTokens,
        billedInputTokens: inputTokens + cacheReadTokens + cacheWriteTokens,
        ttftMs: stepFirstToken === null || stepFirstToken < open.startTime ? null : stepFirstToken - open.startTime,
      };
      // One entry per settled call: a duplicate settlement for the same
      // (turn, step) replaces its earlier copy instead of being counted twice,
      // matching the host's "a defensive duplicate cannot accrue twice"
      // (projection.js:105-107). A call whose step is unknown cannot be
      // recognised as a duplicate and is simply appended. The replacement
      // inherits the earlier copy's TTFT when it has none of its own: the
      // first settlement already consumed the open step, so without this the
      // duplicate would silently downgrade a measured latency to unmeasured.
      const replaced =
        call.step === null
          ? void 0
          : state.recent.find((entry) => entry.turn === call.turn && entry.step === call.step);
      if (replaced !== void 0 && call.ttftMs === null) call.ttftMs = replaced.ttftMs;
      const kept =
        call.step === null
          ? state.recent
          : state.recent.filter((entry) => !(entry.turn === call.turn && entry.step === call.step));
      const recent = [...kept, call].slice(-RECENT_WINDOW);
      // Only the settlement that matched the open step closes it; an
      // unmatched settlement (late duplicate, mid-step replay boundary) must
      // not wipe a step that is still open.
      return { recent, published: publishWindow(recent), openStep: matched ? null : state.openStep };
    }

    case "step/end": {
      // The step has left the loop, completed or cancelled; a boundary kept past
      // it could be matched by a later settlement of the same numbers. When the
      // end event carries an identity, it only closes the step it names.
      const open = state.openStep;
      if (open === null) return state;
      const endTurn = stepNo(event.data?.turn);
      const endStep = stepNo(event.data?.step);
      if ((endTurn !== void 0 && endTurn !== open.turn) || (endStep !== void 0 && endStep !== open.step)) return state;
      return { ...state, openStep: null };
    }

    default:
      return state;
  }
}

/**
 * The wire view: every switchable window's sums, or `null` before the first
 * settled call.
 *
 * It hands back the object the fold built — never a freshly built one — for the
 * reason documented at the top of this module: the registry compares views by
 * `Object.is` and would otherwise push a frame for every step boundary.
 *
 * `null`, not `undefined`, and that part is not a style choice either. The
 * registry reads a cell as `wire.viewSchema.parse(wire.view(state))` with no
 * guard (`dsh-session-projection/lib/index.js:584-589`), and `snapshot()`
 * computes every client-visible unit for one session in a single pass — so a
 * view that returned `undefined` would throw inside the *session's* snapshot,
 * taking the host's own pills down with it. The shipped empty-view precedent is
 * exactly this shape: `viewSchema: worktreeSchema.nullable()` with
 * `view: (state) => … : null` (`dsh-experimental-client-ui-forge/lib/index.js:947-950`).
 *
 * @param {import('./turn-stats.js').z.infer<typeof turnStatsStateSchema>} state
 * @returns {import('./turn-stats.js').z.infer<typeof turnStatsPublishedSchema> | null}
 */
export function turnStatsView(state) {
  return state.published;
}

/** The `turnStats` unit registered on `ctx.sessionProjections`. */
export const turnStatsProjectionDefinition = {
  key: TURN_STATS_KEY,
  stateVersion: TURN_STATS_STATE_VERSION,
  stateSchema: turnStatsStateSchema,
  init: initialTurnStatsState,
  apply: applyTurnStatsEvent,
  wire: {
    // Nullable because the view is null before the first settled call; see
    // `turnStatsView` for why an absent value is not an option here.
    viewSchema: turnStatsPublishedSchema.nullable(),
    view: turnStatsView,
    // Same as the host's `sessionStats`: these figures belong to one open
    // session, not to a list row, so they stay out of summary payloads.
    summary: false,
  },
};
