import test from "node:test";
import assert from "node:assert/strict";

// `lib/turn-stats.js` imports the host's first-token reader and zod; the plugin
// itself depends on neither at install time (dsh supplies both), so a clean
// checkout has no node_modules. Alias them to the installed dsh — the real
// modules, not stubs (see test/host-packages.mjs for the search order).
import { registerHostModules } from "./host-packages.mjs";

registerHostModules();
const {
  initialTurnStatsState,
  applyTurnStatsEvent,
  turnStatsView,
  turnStatsProjectionDefinition,
  TURN_STATS_KEY,
  TURN_STATS_STATE_VERSION,
  RECENT_WINDOW,
} = await import("../lib/turn-stats.js");

/** A compact stream record whose first token is at `time`. */
const streamAt = (time) => [{ type: "chunk", time, chunk: { type: "text-delta", text: "hi" } }];

/**
 * One settled model call. Deliberately the bare `assistant/message` and nothing
 * else: a window must still fill when a replay starts mid-step, so every case
 * below can be built from this one event alone.
 */
function call(state, { turn = 1, step = 1, first = 1000, message = 3000, usage } = {}) {
  return applyTurnStatsEvent(state, {
    type: "assistant/message",
    time: message,
    data: { turn, step, stream: streamAt(first), usage },
  });
}

/** The step's opening boundary — the origin of that step's time to first token. */
function stepStart(state, { turn = 1, step = 1, time = 1000 } = {}) {
  return applyTurnStatsEvent(state, { type: "step/start", time, data: { turn, step } });
}

/** One provider attempt of an open step (a retry, in other words). */
function attempt(state, { turn = 1, step = 1, time = 1000, first = time } = {}) {
  return applyTurnStatsEvent(state, {
    type: "assistant/attempt",
    time,
    data: { turn, step, stream: streamAt(first) },
  });
}

/** A settled call that reported real usage, so it is guaranteed to join the window. */
function timedCall(state, { turn = 1, step = 1, first, message, outputTokens = 100, inputTokens = 0, cacheReadTokens = 0 }) {
  return call(state, {
    turn,
    step,
    first,
    message,
    usage: { inputTokens, cacheReadTokens, outputTokens },
  });
}

test("nothing is published before the first call settles", () => {
  // A call in flight has produced committed events, just not the one carrying
  // its usage — the honest empty state is "show nothing", not "show 0".
  const opened = stepStart(initialTurnStatsState());
  assert.equal(turnStatsView(opened), null, "a running call has no committed usage to show");
  assert.equal(turnStatsView(initialTurnStatsState()), null);
});

test("a settled call contributes its decode window, its buckets and no latency", () => {
  const view = turnStatsView(call(initialTurnStatsState(), { usage: { inputTokens: 100, outputTokens: 500 } }));
  assert.deepEqual(view, {
    count: 1,
    // first token 1000 → assistant/message 3000, exactly the host fold's rule.
    decodeMs: 2000,
    decodeTokens: 500,
    cacheReadTokens: 0,
    // The three prompt buckets are disjoint, so their sum is the billed input.
    billedInputTokens: 100,
    ttftMs: 0,
    // No `step/start` was ever seen, so this call is measured for throughput but
    // stays out of the latency average rather than contributing a fabricated 0.
    ttftSteps: 0,
  });
});

test("an isolated call joins the window with no preceding step or attempt (window-safe)", () => {
  // Paging, a reconnect baseline and a compaction boundary can all start a fold
  // mid-step; the window must keep filling regardless.
  const folded = applyTurnStatsEvent(initialTurnStatsState(), {
    type: "assistant/message",
    time: 77_000,
    data: { turn: 9, step: 4, stream: streamAt(75_000), usage: { inputTokens: 3, outputTokens: 400 } },
  });
  const view = turnStatsView(folded);
  assert.equal(view.count, 1);
  assert.equal(view.decodeMs, 2000);
  assert.equal(view.decodeTokens, 400);
  assert.equal(view.billedInputTokens, 3);
  assert.equal(view.ttftSteps, 0);
});

test("a settled call without a step number still joins the window", () => {
  // 0.2.0 required only a Turn, and v3 must not become stricter about the events
  // it publishes on: a missing step costs the latency sample, never the figures.
  const folded = applyTurnStatsEvent(initialTurnStatsState(), {
    type: "assistant/message",
    time: 3000,
    data: { turn: 2, stream: streamAt(1000), usage: { inputTokens: 5, outputTokens: 10 } },
  });
  const view = turnStatsView(folded);
  assert.equal(view.count, 1);
  assert.equal(view.decodeMs, 2000);
  assert.equal(view.ttftSteps, 0);
});

test("time to first token is measured from the step's opening", () => {
  let state = stepStart(initialTurnStatsState(), { time: 1000 });
  state = call(state, { first: 1500, message: 3000, usage: { outputTokens: 300 } });
  const view = turnStatsView(state);
  assert.deepEqual(view, {
    count: 1,
    decodeMs: 1500,
    decodeTokens: 300,
    cacheReadTokens: 0,
    billedInputTokens: 0,
    ttftMs: 500,
    ttftSteps: 1,
  });
});

test("a retried step keeps its own decode window and the step's original latency", () => {
  // The abandoned first attempt tokened at 700; the settled message tokened at
  // 2000 and finished at 2700. Throughput is credited to the attempt that
  // produced the tokens; latency to when the step first spoke.
  let state = stepStart(initialTurnStatsState(), { time: 100 });
  state = attempt(state, { time: 900, first: 700 });
  state = applyTurnStatsEvent(state, {
    type: "assistant/message",
    time: 2700,
    data: { turn: 1, step: 1, stream: streamAt(2000), usage: { outputTokens: 200 } },
  });
  const view = turnStatsView(state);
  assert.equal(view.decodeMs, 700, "700ms of its own attempt, not the abandoned attempt's 2000ms");
  assert.equal(view.ttftMs, 600, "600ms of waiting from the opening, retry backoff included");
});

test("the window averages as a ratio of sums, never as an average of rates", async (t) => {
  // A big fast call and a small slow one. Averaging the two percentages (or the
  // two speeds) would let the small call outvote the big one; the host weights
  // by tokens, and so must this fold (DESIGN §2).
  let state = timedCall(initialTurnStatsState(), { step: 1, first: 0, message: 1000, outputTokens: 1000 });
  state = timedCall(state, { step: 2, first: 1000, message: 7000, outputTokens: 12 });
  const view = turnStatsView(state);

  await t.test("on the speed side", () => {
    assert.equal(view.decodeTokens, 1012);
    assert.equal(view.decodeMs, 7000, "1s of the big call plus 6s of the small one");
    const weighted = (view.decodeTokens / view.decodeMs) * 1000;
    const meanOfRates = (1000 / 1 + 12 / 6) / 2;
    assert.ok(Math.abs(weighted - 1012 / 7) < 1e-9, `weighted speed reads ${weighted}`);
    assert.ok(Math.abs(weighted - meanOfRates) > 300, "an average of per-call speeds would be a different number entirely");
  });

  await t.test("on the cache side", () => {
    let cached = timedCall(initialTurnStatsState(), { step: 1, first: 0, message: 1000, inputTokens: 100, cacheReadTokens: 900 });
    cached = timedCall(cached, { step: 2, first: 1000, message: 2000, inputTokens: 9999, cacheReadTokens: 1 });
    const totals = turnStatsView(cached);
    assert.equal(totals.cacheReadTokens, 901);
    assert.equal(totals.billedInputTokens, 11_000, "the denominators are added, not the percentages averaged");
    assert.ok(Math.abs(totals.cacheReadTokens / totals.billedInputTokens - 0.0819) < 1e-4);
  });
});

test(`the window keeps the last ${RECENT_WINDOW} calls and drops the oldest`, () => {
  // The first call is deliberately enormous: if it survived eviction it would
  // dominate every figure and the test would notice.
  let state = timedCall(initialTurnStatsState(), { step: 1, first: 0, message: 1000, outputTokens: 100_000 });
  for (let step = 2; step <= RECENT_WINDOW + 1; step += 1) {
    state = timedCall(state, { step, first: step * 1000, message: step * 1000 + 1000, outputTokens: 100 });
  }
  const view = turnStatsView(state);
  assert.equal(view.count, RECENT_WINDOW);
  assert.equal(view.decodeTokens, 100 * RECENT_WINDOW, "the evicted call's 100,000 tokens are gone");
  assert.equal(state.recent[0].step, 2, "the oldest surviving call is the second one");
  assert.equal(state.recent.at(-1).step, RECENT_WINDOW + 1);
});

test("fewer calls than the window size averages over what actually happened", () => {
  let state = timedCall(initialTurnStatsState(), { step: 1, first: 0, message: 1000, outputTokens: 100 });
  state = timedCall(state, { step: 2, first: 1000, message: 3000, outputTokens: 200 });
  const view = turnStatsView(state);
  assert.equal(view.count, 2, "the pill says nothing about 5; the sample is 2");
  assert.equal(view.decodeTokens, 300);
  assert.equal(view.decodeMs, 3000);
});

test("a call without reported output tokens joins no window and leaves the previous figures", () => {
  let state = call(initialTurnStatsState(), { usage: { inputTokens: 100, outputTokens: 500 } });
  const before = turnStatsView(state);
  // An untimed call has no honest rate: publishing it would dilute the speed
  // with a denominator taken from a call whose output was never counted.
  state = call(state, { step: 2, first: 9000, message: 9500, usage: { inputTokens: 10 } });
  assert.deepEqual(turnStatsView(state), before, "the unmeasurable call left the window alone");
});

test("a call whose stream carries no first token joins no window", () => {
  let state = call(initialTurnStatsState(), { usage: { inputTokens: 100, outputTokens: 500 } });
  const before = turnStatsView(state);
  state = applyTurnStatsEvent(state, {
    type: "assistant/message",
    time: 9000,
    data: { turn: 1, step: 2, stream: [], usage: { inputTokens: 1, outputTokens: 200 } },
  });
  assert.deepEqual(turnStatsView(state), before);
});

test("time running backwards cannot subtract from the window", () => {
  let state = stepStart(initialTurnStatsState(), { time: 6000 });
  state = call(state, { first: 5000, message: 4000, usage: { outputTokens: 10 } });
  const view = turnStatsView(state);
  assert.equal(view.decodeMs, 0);
  assert.equal(view.ttftMs, 0, "a negative latency is clamped, not folded in as a credit");
});

test("a duplicate settlement for the same step replaces instead of double-counting", () => {
  const usage = { inputTokens: 10, outputTokens: 100 };
  let state = call(initialTurnStatsState(), { step: 3, first: 1000, message: 2000, usage });
  state = call(state, { step: 3, first: 1000, message: 2000, usage });
  const view = turnStatsView(state);
  assert.equal(view.count, 1, "the host appends one message per step; a defensive duplicate must not accrue twice");
  assert.equal(view.decodeTokens, 100);
});

test("step/end closes the boundary so a later settlement cannot borrow it", () => {
  let state = stepStart(initialTurnStatsState(), { turn: 1, step: 1, time: 1000 });
  state = applyTurnStatsEvent(state, { type: "step/end", time: 1200, data: { turn: 1, step: 1 } });
  assert.equal(state.openStep, null);
  // A cancelled step assembles no message; if one shows up later it is a
  // different call and must not be charged against the closed boundary.
  state = call(state, { turn: 1, step: 1, first: 50_000, message: 51_000, usage: { outputTokens: 10 } });
  const view = turnStatsView(state);
  assert.equal(view.decodeMs, 1000, "its own decode window still counts");
  assert.equal(view.ttftSteps, 0, "but it has no opening to measure latency from");
});

test("events the fold does not consume return the identical reference", () => {
  const state = call(initialTurnStatsState(), { usage: { inputTokens: 100, outputTokens: 500 } });
  for (const event of [
    { type: "user/message", time: 4, data: { message: {} } },
    { type: "tool/call", time: 5, data: { callId: "call_1" } },
    { type: "tool/result", time: 6, data: { message: { source: { callId: "call_1" } } } },
    { type: "llm/retry-started", time: 7, data: { turn: 1, step: 2 } },
    // v1 committed here. v2 and v3 must not: a Turn ending changes no call's figures.
    { type: "turn/end", time: 8, data: { turn: 1, reason: "success" } },
    // A settled call with nothing provable must not even allocate a new state.
    { type: "assistant/message", time: 9, data: { turn: 2, step: 1, stream: [], usage: {} } },
    // An attempt or an end with no open boundary has nothing to act on.
    { type: "assistant/attempt", time: 10, data: { turn: 2, step: 1, stream: streamAt(9) } },
    { type: "step/end", time: 11, data: { turn: 2, step: 1 } },
  ]) {
    assert.equal(applyTurnStatsEvent(state, event), state, `${event.type} must not produce a new state object`);
  }

  // An attempt belonging to a DIFFERENT step than the open one is ignored too:
  // crediting it would hand step 4's first token to step 3's latency.
  const opened = stepStart(state, { turn: 3, step: 1, time: 20 });
  assert.equal(
    applyTurnStatsEvent(opened, { type: "assistant/attempt", time: 21, data: { turn: 4, step: 1, stream: streamAt(21) } }),
    opened,
  );
  assert.equal(
    applyTurnStatsEvent(opened, { type: "assistant/attempt", time: 21, data: { turn: 3, step: 2, stream: streamAt(21) } }),
    opened,
  );
});

test("boundary-only events change the state but never the published view", () => {
  // The registry recomputes a view only for a changed state and then pushes only
  // for a changed view reference (`dsh-session-projection/lib/index.js:557-567`),
  // so `turnStatsView` handing back a fresh object here would ship a full frame
  // plus a client repaint for every step opened, retried and closed.
  const settled = call(initialTurnStatsState(), { usage: { inputTokens: 100, outputTokens: 500 } });
  const published = turnStatsView(settled);
  const opened = stepStart(settled, { turn: 2, step: 1, time: 9000 });
  assert.notEqual(opened, settled, "the boundary IS recorded — the state has to change");
  assert.equal(turnStatsView(opened), published, "and must not be published");
  const retried = attempt(opened, { turn: 2, step: 1, time: 9100, first: 9050 });
  assert.equal(turnStatsView(retried), published, "a retry's first token is not a figure either");
  const closed = applyTurnStatsEvent(retried, { type: "step/end", time: 9200, data: { turn: 2, step: 1 } });
  assert.equal(turnStatsView(closed), published);
  // The mirror of the registry's own gate, so a regression here fails here.
  for (const state of [opened, retried, closed]) {
    assert.equal(Object.is(turnStatsView(state), published), true);
  }
});

test("malformed log rows are ignored rather than folded into NaN", () => {
  const junk = [
    { type: "step/start", time: 1, data: {} },
    { type: "step/start", time: "now", data: { turn: 1, step: 1 } },
    { type: "assistant/message", time: 1, data: { turn: 1, step: 1, stream: null, usage: undefined } },
    { type: "assistant/message", time: "soon", data: { turn: 1, step: 1, stream: streamAt(0), usage: { outputTokens: 1 } } },
    // No Turn means the figures cannot be attributed at all.
    { type: "assistant/message", time: 500, data: { step: 1, stream: streamAt(0), usage: { outputTokens: 1 } } },
    // A non-finite output count means there is no honest numerator.
    { type: "assistant/message", time: 5000, data: { turn: 1, step: 1, stream: streamAt(1000), usage: { outputTokens: Number.NaN } } },
    null,
    {},
  ];
  let folded = initialTurnStatsState();
  for (const event of junk) folded = applyTurnStatsEvent(folded, event);
  assert.equal(turnStatsView(folded), null);

  // A negative or non-finite *prompt* count behaves as absent on the cache side,
  // while the call itself stays publishable: the numerator is still honest.
  const sloppy = call(initialTurnStatsState(), {
    first: 1000,
    message: 2000,
    usage: { inputTokens: -5, outputTokens: 42, cacheReadTokens: Number.POSITIVE_INFINITY },
  });
  assert.deepEqual(turnStatsView(sloppy), {
    count: 1,
    decodeMs: 1000,
    decodeTokens: 42,
    cacheReadTokens: 0,
    billedInputTokens: 0,
    ttftMs: 0,
    ttftSteps: 0,
  });
});

test("folding a log twice yields the same figures (a restore re-fold, not a delta)", () => {
  const events = [];
  for (let turn = 1; turn <= 3; turn += 1) {
    events.push({ type: "step/start", time: turn * 10_000, data: { turn, step: 1 } });
    events.push({
      type: "assistant/message",
      time: turn * 10_000 + 1500,
      data: { turn, step: 1, stream: streamAt(turn * 10_000 + 500), usage: { inputTokens: turn * 10, outputTokens: turn * 100, cacheReadTokens: turn } },
    });
    events.push({ type: "step/end", time: turn * 10_000 + 1600, data: { turn, step: 1 } });
    events.push({ type: "turn/end", time: turn * 10_000 + 1700, data: { turn, reason: "success" } });
  }
  const fold = () => events.reduce(applyTurnStatsEvent, initialTurnStatsState());
  assert.deepEqual(turnStatsView(fold()), turnStatsView(fold()));
  const view = turnStatsView(fold());
  assert.equal(view.count, 3, "all three settled calls are in the window");
  assert.equal(view.ttftSteps, 3, "and all three were opened, so all three count for latency");
  assert.equal(fold().recent.at(-1).turn, 3, "the last call of the log is newest, in both folds");
});

test("the projection unit keeps its key, version and empty-state view contract", () => {
  assert.equal(turnStatsProjectionDefinition.key, TURN_STATS_KEY);
  // Pinned, not `typeof === "number"`: v3 changed the persisted state and the
  // fold rule, so a checkpoint written by 0.2.x must be recognised as stale and
  // discarded rather than read as if it were current.
  assert.equal(TURN_STATS_STATE_VERSION, 3);
  assert.equal(turnStatsProjectionDefinition.stateVersion, 3);
  assert.deepEqual(turnStatsProjectionDefinition.init(), { recent: [], totals: null, openStep: null });
  assert.equal(turnStatsProjectionDefinition.wire.view(turnStatsProjectionDefinition.init()), null);
  assert.equal(turnStatsProjectionDefinition.wire.summary, false);
  assert.equal(turnStatsProjectionDefinition.apply, applyTurnStatsEvent);
});

test("the wire view always satisfies its own viewSchema, including while empty", () => {
  // The registry reads a cell as `viewSchema.parse(view(state))` with no guard
  // (dsh-session-projection/lib/index.js:584-589) and computes every
  // client-visible unit of a session in one pass, so an out-of-schema view is
  // not this plugin failing quietly — it is the session snapshot throwing, with
  // the host's own statistics pills in the blast radius. Every state the fold
  // can reach must therefore parse, not just the happy one.
  const { viewSchema, view } = turnStatsProjectionDefinition.wire;
  let full = initialTurnStatsState();
  for (let step = 1; step <= RECENT_WINDOW + 1; step += 1) {
    full = timedCall(full, { step, first: step * 1000, message: step * 1000 + 500, outputTokens: 50 });
  }
  const states = [
    turnStatsProjectionDefinition.init(),
    call(initialTurnStatsState(), { usage: { inputTokens: 1, outputTokens: 1 } }),
    // Zero-width decode window: the degenerate denominator case the pills guard.
    call(initialTurnStatsState(), { first: 1000, message: 1000, usage: { outputTokens: 0 } }),
    // A window with an open boundary and a retried attempt in front of it.
    attempt(stepStart(call(initialTurnStatsState(), { usage: { outputTokens: 1 } }), { turn: 2, step: 1 }), {
      turn: 2,
      step: 1,
      first: 5000,
    }),
    // A window that has been through eviction.
    full,
  ];
  for (const [index, state] of states.entries()) {
    const parsed = viewSchema.safeParse(view(state));
    assert.equal(parsed.success, true, `state #${index} 的 view 过不了自己的 viewSchema：${JSON.stringify(parsed.error?.issues)}`);
  }
});

test("both schemas are the boundaries they claim to be", () => {
  const { stateSchema, wire } = turnStatsProjectionDefinition;
  const folded = call(initialTurnStatsState(), { usage: { inputTokens: 100, outputTokens: 500 } });
  // The state schema guards persisted rows…
  assert.equal(stateSchema.safeParse(folded).success, true);
  assert.equal(stateSchema.safeParse(turnStatsView(folded)).success, false, "a bare aggregate is not a state");
  assert.equal(stateSchema.safeParse({ ...folded, extra: 1 }).success, false, "a field a newer build wrote is rejected, not read silently");
  // …and specifically must NOT accept the shapes earlier generations persisted.
  // Reading a 0.2.x row as v3 state would publish a single call's figures from a
  // field the v3 fold no longer maintains.
  assert.equal(stateSchema.safeParse({ last: turnStatsView(folded) }).success, false, "a 0.2.x checkpoint must not parse as v3 state");
  assert.equal(
    stateSchema.safeParse({ recent: [], totals: null, openStep: null, last: null }).success,
    false,
    "a hybrid row is not a v3 state either",
  );
  // A row claiming a longer window than the fold can produce is corrupt, not big.
  const entry = folded.recent[0];
  assert.equal(
    stateSchema.safeParse({
      recent: Array.from({ length: RECENT_WINDOW + 1 }, () => ({ ...entry })),
      totals: turnStatsView(folded),
      openStep: null,
    }).success,
    false,
    "recent is capped at the window size on the way in as well as on the way out",
  );
  // The view schema guards the wire: exactly the published figures, nothing else.
  assert.equal(wire.viewSchema.safeParse(turnStatsView(folded)).success, true);
  assert.equal(wire.viewSchema.safeParse({ ...turnStatsView(folded), turn: 1 }).success, false, "a per-call field must not leak onto the wire");
  assert.equal(wire.viewSchema.safeParse(null).success, true, "the empty window is a published value, not an absent one");
});
