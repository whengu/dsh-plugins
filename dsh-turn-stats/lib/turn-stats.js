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
 * v3 widens the window from one call to the last `RECENT_WINDOW` of them. v2
 * published a single call and each new one overwrote it, which fixed "the pills
 * don't move for hours" but replaced a number that was too smooth with one that
 * was as noisy as its smallest step (REQUIREMENTS §6.2 accepted that cost; §7
 * takes half of it back). The window is small on purpose: five calls is about
 * one Turn's worth of steps (measured median 9 steps per Turn, README §「作用」),
 * enough to damp a single short step without smearing a slow call over a long
 * stretch of fast ones.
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
 * `turnStatsView` returns `state.totals`, a value the fold built, and that is a
 * constraint rather than a style choice. The registry gates its feed in two
 * steps: it recomputes the view only when the *state* reference changed
 * (`!Object.is(next, previousState)`) and pushes only when the *view* reference
 * then changed (`!Object.is(views[0], views[1])`) —
 * `dsh-session-projection/lib/index.js:557-567`. v3's `step/start`,
 * `assistant/attempt` and `step/end` all change the state (the open boundary),
 * so a view built on the spot would hand the registry a fresh object every one
 * of those events and ship a full frame plus a client repaint per step, with the
 * numbers unchanged. Materialising the aggregate in the state makes those events
 * carry the same reference through, and the feed stays silent.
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
 * How many settled calls the window keeps. The pills average over "the last N
 * calls, or fewer if the session has not produced N yet" — REQUIREMENTS §7.
 * Changing this changes the published figures, so it counts as a fold-rule
 * change and must come with a `TURN_STATS_STATE_VERSION` bump.
 */
export const RECENT_WINDOW = 5;

/**
 * 3 — v3 replaced the single last call with a window of them, added the
 * time-to-first-token boundary the host fold keeps, and moved the published
 * figures from a derived object into `state.totals` so the change feed stays
 * reference-stable. Bump whenever a state field or a fold rule changes: the
 * registry pulls a version-mismatched row's read floor back to seq 0
 * (`restoreFloor`, `dsh-session-projection/lib/index.js:346-354`), so the first
 * cold read of each session refolds its log rather than serving stale figures.
 */
export const TURN_STATS_STATE_VERSION = 3;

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

/** The projection's client-facing shape: the window's sums, with its sample sizes. */
export const turnStatsSchema = z
  .object({
    /** Calls in the window (1..`RECENT_WINDOW`); the pills do not show it. */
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
  })
  .strict();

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

/** Fold state: the window, the aggregate built from it, and the open boundary. */
export const turnStatsStateSchema = z
  .object({
    /** Most recent first? No — oldest first, newest appended last, capped. */
    recent: z.array(turnStatCallSchema).max(RECENT_WINDOW),
    /** Built from `recent` by the fold; null only while the window is empty. */
    totals: turnStatsSchema.nullable(),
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

/** @returns {number} 0 for an absent or unusable bucket — it adds nothing to a sum. */
function counted(value) {
  return count(value) ?? 0;
}

/**
 * The same boundary the host fold uses, read from one settled call's own
 * compact stream.
 * @param {unknown} stream
 * @returns {number | null} `null` when no token time can be recovered.
 */
function firstTokenOf(stream) {
  if (!Array.isArray(stream)) return null;
  const time = assistantStreamFirstTokenTime(stream);
  return typeof time === "number" && Number.isFinite(time) && time >= 0 ? time : null;
}

/**
 * The window's sums. Rebuilt whole from at most `RECENT_WINDOW` entries on every
 * append instead of being adjusted incrementally: the arithmetic is trivial, the
 * result cannot drift from the entries it summarises, and a restore that refolds
 * a log from seq 0 lands on the same figures as one that resumed from a row.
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

/** @returns {import('./turn-stats.js').z.infer<typeof turnStatsStateSchema>} */
export function initialTurnStatsState() {
  return { recent: [], totals: null, openStep: null };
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
      const turn = count(event.data?.turn);
      const step = count(event.data?.step);
      const time = count(event.time);
      // Without the whole identity there is nothing to match a settlement
      // against, and without a time the TTFT would be a guess.
      if (turn === void 0 || step === void 0 || time === void 0) return state;
      return { ...state, openStep: { turn, step, startTime: time, firstTokenTime: null } };
    }

    case "assistant/attempt": {
      const open = state.openStep;
      if (open === null || open.turn !== count(event.data?.turn) || open.step !== count(event.data?.step)) return state;
      // The earliest token wins: a retried step opened its request once, and the
      // host fold reads TTFT from that opening (projection.js:91-99).
      if (open.firstTokenTime !== null) return state;
      const first = firstTokenOf(event.data?.stream);
      if (first === null) return state;
      return { ...state, openStep: { ...open, firstTokenTime: first } };
    }

    case "assistant/message": {
      const turn = count(event.data?.turn);
      const time = count(event.time);
      // Without a Turn this call cannot be attributed, and without an event time
      // the decode window would be a guess.
      if (turn === void 0 || time === void 0) return state;

      const usage = event.data?.usage;
      const outputTokens = count(usage?.outputTokens);
      if (outputTokens === void 0) return state;

      const open = state.openStep;
      // A step the fold never opened (window boundary, replay starting mid-step)
      // still has an honest decode window and honest buckets; only its TTFT has
      // no origin, and that one field goes null rather than being invented.
      const matched = open !== null && open.turn === turn && open.step === count(event.data?.step);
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
      // An untimed call has no honest rate, so it joins no window at all.
      if (ownFirstToken === null) return state;
      const stepFirstToken = matched ? (open.firstTokenTime ?? ownFirstToken) : null;

      const call = {
        turn,
        step: count(event.data?.step) ?? null,
        decodeMs: Math.max(0, time - ownFirstToken),
        decodeTokens: outputTokens,
        cacheReadTokens: counted(usage?.cacheReadTokens),
        billedInputTokens: counted(usage?.inputTokens) + counted(usage?.cacheReadTokens) + counted(usage?.cacheWriteTokens),
        ttftMs: stepFirstToken === null ? null : Math.max(0, stepFirstToken - open.startTime),
      };
      // One entry per settled call: a duplicate settlement for the same
      // (turn, step) replaces its earlier copy instead of being counted twice,
      // matching the host's "a defensive duplicate cannot accrue twice"
      // (projection.js:105-107). A call whose step is unknown cannot be
      // recognised as a duplicate and is simply appended.
      const kept =
        call.step === null
          ? state.recent
          : state.recent.filter((entry) => !(entry.turn === call.turn && entry.step === call.step));
      const recent = [...kept, call].slice(-RECENT_WINDOW);
      return { recent, totals: sumWindow(recent), openStep: null };
    }

    case "step/end": {
      // The step has left the loop, completed or cancelled; a boundary kept past
      // it could be matched by a later settlement of the same numbers.
      if (state.openStep === null) return state;
      return { ...state, openStep: null };
    }

    default:
      return state;
  }
}

/**
 * The wire view: the window's sums, or `null` before the first settled call.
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
 * @returns {import('./turn-stats.js').z.infer<typeof turnStatsSchema> | null}
 */
export function turnStatsView(state) {
  return state.totals;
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
    viewSchema: turnStatsSchema.nullable(),
    view: turnStatsView,
    // Same as the host's `sessionStats`: these figures belong to one open
    // session, not to a list row, so they stay out of summary payloads.
    summary: false,
  },
};
