/**
 * Integration check against the REAL projection registry.
 *
 * The unit tests exercise the fold; this one exercises the seam the fold ships
 * through, because that seam has two behaviours no local test can see:
 *
 *   - `register()` rejects a `stateVersion` that is not a non-negative safe
 *     integer, and calls `init(header, inheritedEventCount)`;
 *   - every client-facing read runs `wire.viewSchema.parse(view(state))` with no
 *     guard, inside a snapshot that computes ALL of a session's units at once.
 *
 * So this test builds a real cordis context, installs the host's
 * `SessionProjectionRegistry`, activates `lib/index.js` against it, replays
 * events through the same `session/event` the Session Controller publishes, and
 * reads the result through `registry.snapshot(session, keys)` — the call the
 * browser's projection store rides. A wrong injection name, a schema the
 * registry cannot use, or an out-of-schema view fails HERE instead of on the
 * user's open session.
 *
 * Nothing is stubbed except the Session itself: the registry only ever touches
 * `header`, `inheritedEventCount`, `seq`, `snapshotEvents` and `eventAt` (plus
 * `readonlyView()` from 0.3.0 on, whose `getState/getStates` forward to the
 * real `ctx.sessionData`), and the seq/offset types are branded numbers at
 * runtime.
 */

import test from "node:test";
import assert from "node:assert/strict";

import { registerHostModules } from "./host-packages.mjs";

const entries = registerHostModules();
const { Context } = await import(/* @vite-ignore */ entries["@deepseek-ai/cordis"]);
const { SessionDataService } = await import(/* @vite-ignore */ entries["@deepseek-ai/dsh-session-data"]);
const { SessionProjectionRegistry } = await import(/* @vite-ignore */ entries["@deepseek-ai/dsh-session-projection"]);
const { apply } = await import("../lib/index.js");
const { TURN_STATS_KEY, turnStatsView, initialTurnStatsState, turnStatsProjectionDefinition } = await import("../lib/turn-stats.js");

/** A committed-log stand-in carrying exactly what the registry reads. */
function fakeSession(ctx) {
  const log = [];
  let view;
  const session = {
    header: { id: "ses_integration", cwd: process.cwd() },
    inheritedEventCount: 0,
    get seq() {
      return log.length;
    },
    snapshotEvents: (from = 0, to = log.length) => log.slice(Number(from), Number(to)),
    eventAt: (seq) => log[Number(seq)],
    /** Committed order is the only invariant the registry checks per seq. */
    append: (event) => {
      const row = { ...event, seq: log.length };
      log.push(row);
      return row;
    },
    // 0.3.0 起投影注册表按 `session.readonlyView()` 的视图对象读取 sessionData 状态：
    // 单元格以这个对象为键，所以同一会话必须每次返回同一个视图。
    readonlyView() {
      if (view !== undefined) return view;
      view = {
        header: session.header,
        inheritedEventCount: 0,
        get seq() {
          return log.length;
        },
        snapshotEvents: (from = 0, to = log.length) => log.slice(Number(from), Number(to)),
        eventAt: (seq) => log[Number(seq)],
        getState: (key) => ctx.sessionData.getState(view, key),
        getStates: (keys) => ctx.sessionData.getStates(view, keys),
      };
      return view;
    },
  };
  return session;
}

/** Assemble a context with the host registry installed and our plugin applied. */
async function assemble() {
  const ctx = new Context();
  // 0.3.0 起投影注册表自带 `sessionData` 注入：没有 provider 时它不激活，
  // register() 会读 `this.ctx.sessionData.register` 而抛错。测试里挂真服务。
  new SessionDataService(ctx);
  const registry = new SessionProjectionRegistry(ctx);
  await apply(ctx);
  return { ctx, registry };
}

const stream = (time) => [{ type: "chunk", time, chunk: { type: "text-delta", text: "hi" } }];

test("the host half registers its unit on a real context without throwing", async () => {
  const { ctx, registry } = await assemble();
  // Activation is the failure mode being guarded: a bad `inject` list or a
  // definition the registry refuses would have thrown above. `ctx.sessionProjections`
  // is cordis' traceable proxy around the service, not the instance, so identity
  // is not the assertion — the surface and the registered key are.
  assert.equal(typeof ctx.sessionProjections.snapshot, "function", "宿主半边没拿到 sessionProjections 服务面");
  const snapshot = registry.snapshot(fakeSession(ctx), [TURN_STATS_KEY]);
  assert.deepEqual(Object.keys(snapshot.values), [TURN_STATS_KEY], "注册成功但快照里没有这个 key，客户端永远读不到");
  assert.equal(snapshot.values[TURN_STATS_KEY], null, "空会话的线格式必须是 null，不是缺席、不是抛错");
});

test("figures published through the wire equal the fold's own view", async () => {
  const { ctx, registry } = await assemble();
  const session = fakeSession(ctx);
  const publish = (event) => ctx.emit("session/event", session, session.append(event));

  publish({ type: "turn/start", time: 900, data: { turn: 1 } });
  publish({ type: "step/start", time: 1000, data: { turn: 1, step: 1 } });
  const settled = {
    type: "assistant/message",
    time: 3000,
    data: { turn: 1, step: 1, stream: stream(1200), usage: { inputTokens: 400, cacheReadTokens: 100, outputTokens: 900 } },
  };
  publish(settled);

  // The call has settled, so the wire already carries it — the Turn is still
  // running, and that has not delayed anything since 0.2.0.
  const midTurn = registry.snapshot(session, [TURN_STATS_KEY]).values[TURN_STATS_KEY];
  // Top level = the default window's sums, i.e. the shape 0.3.0 published; v4
  // adds the per-preset table next to it rather than in place of it.
  const { windows, ...displayed } = midTurn;
  assert.deepEqual(displayed, {
    count: 1,
    decodeMs: 1800,
    decodeTokens: 900,
    cacheReadTokens: 100,
    billedInputTokens: 500,
    ttftMs: 200,
    ttftSteps: 1,
  });
  // One settled call is in the session, so every window says the same thing and
  // says it is a sample of one — the reader can pick 20 and still be told 1.
  assert.deepEqual(
    Object.fromEntries(Object.entries(windows).map(([size, sums]) => [size, sums.count])),
    Object.fromEntries(Object.entries(windows).map(([size]) => [size, 1])),
    "每个档位都要在，且都如实报告自己只有一条样本",
  );

  publish({ type: "step/end", time: 3100, data: { turn: 1, step: 1 } });
  publish({ type: "turn/end", time: 3200, data: { turn: 1, reason: "success" } });
  const value = registry.snapshot(session, [TURN_STATS_KEY]).values[TURN_STATS_KEY];
  assert.deepEqual(value, midTurn, "轮末不再改写数值：结算那一刻就是最终值");
  // The registry value equals what the pure fold says, folded over the same
  // events — the wire is not recomputing or reordering anything on the way out.
  const folded = [
    { type: "step/start", time: 1000, data: { turn: 1, step: 1 } },
    settled,
    { type: "step/end", time: 3100, data: { turn: 1, step: 1 } },
    { type: "turn/end", time: 3200, data: { turn: 1, reason: "success" } },
  ].reduce((state, event) => turnStatsProjectionDefinition.apply(state, { ...event, seq: 0 }), initialTurnStatsState());
  assert.deepEqual(turnStatsView(folded), value);

  // The rate the pill will print, at the pill's own precision rule.
  assert.equal(Math.round(value.decodeTokens / (value.decodeMs / 1e3)), 500);
  // …and the latency beside it, averaged over the calls that have a boundary.
  assert.equal(value.ttftMs / value.ttftSteps, 200);
});

test("the change feed fires on each settled call and not on events that change nothing", async () => {
  const { ctx, registry } = await assemble();
  const session = fakeSession(ctx);
  const seen = [];
  // Signature is (session, key, value, seq) — one call per changed unit.
  registry.onChanged((_session, key, value) => {
    if (key === TURN_STATS_KEY) seen.push(value);
  });
  const publish = (event) => ctx.emit("session/event", session, session.append(event));

  publish({ type: "user/message", time: 100, data: { message: {} } });
  publish({ type: "step/start", time: 1000, data: { turn: 1, step: 1 } });
  publish({ type: "assistant/attempt", time: 1100, data: { turn: 1, step: 1, stream: stream(1050) } });
  // Exactly one frame, and it carries the EMPTY value, not figures. The cell's
  // view cache starts at `void 0` (index.js:562-567), so the first event that
  // changes the state publishes the current view whatever it is — here `null`.
  // v2 happened to avoid this because its first state-changing event was always
  // the settled call; v3 records a boundary first, so this frame is back. It is
  // one frame per session, and the retry below proves nothing else follows.
  assert.deepEqual(seen, [null], "开步之后只该有一帧空值，重试不得再发");

  publish({
    type: "assistant/message",
    time: 2000,
    data: { turn: 1, step: 1, stream: stream(1500), usage: { inputTokens: 10, outputTokens: 10 } },
  });
  assert.equal(seen.length, 2, "第一次调用结算就该出数");
  assert.equal(seen[1]?.decodeMs, 500);
  assert.equal(seen[1]?.count, 1);

  publish({ type: "step/end", time: 2050, data: { turn: 1, step: 1 } });
  assert.equal(seen.length, 2, "关边界同样只改状态：视图引用不变");

  // A second call inside the same Turn refreshes the pill again — v1 waited for
  // `turn/end`, which is exactly the delay v2 removed. v3 adds it to a window.
  publish({ type: "step/start", time: 2100, data: { turn: 1, step: 2 } });
  publish({
    type: "assistant/message",
    time: 3000,
    data: { turn: 1, step: 2, stream: stream(2600), usage: { inputTokens: 20, outputTokens: 40 } },
  });
  assert.equal(seen.length, 3, "同轮第二次调用结算应再刷新一次");
  assert.equal(seen[2].count, 2, "窗口现在是两次调用");
  assert.equal(seen[2].decodeTokens, 50);
  assert.equal(seen[2].decodeMs, 900);
  assert.equal(seen[2].ttftSteps, 2);

  publish({ type: "turn/end", time: 3100, data: { turn: 1, reason: "success" } });
  assert.equal(seen.length, 3, "轮末不再惊动任何东西：它不再改变状态");
});
