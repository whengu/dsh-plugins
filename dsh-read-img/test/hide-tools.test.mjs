import test from "node:test";
import assert from "node:assert/strict";
import { hiddenSet, installToolHider, resolveLlmService } from "../lib/hide-tools.js";

// Design: docs/read-img/DESIGN-2026-12-13-capability-hide.md v3.
// The guard is the ONLY decision layer (declaration filtering is provably
// unreachable on the dialogue path). These tests pin: capability scopes
// the deny, unknown != text-only (distinct reason + warn), no cross-call
// caching, race-enforced timeout, next() called-once.

/**
 * Fake cordis context. `modalitiesOf(provider, model)` decides what the
 * fake llm reports; `hangResolve` makes resolveModelInfo ignore its
 * signal and never settle (the C2 adversarial adapter).
 */
function fakeCtx({
  hideTools = ["read_image"],
  modalitiesOf = () => ["text"],
  resolveError,
  hangResolve = false,
  capabilityTimeoutMs,
} = {}) {
  const listeners = new Map();
  const resolveCalls = [];
  const warns = [];
  const ctx = {
    on(event, handler) {
      listeners.set(event, handler);
    },
    logger: {
      warn(message) {
        warns.push(String(message));
      },
    },
    llm: {
      async resolveModelInfo(provider, model, _signal) {
        resolveCalls.push({ provider, model });
        if (hangResolve) return new Promise(() => {}); // never settles, ignores signal
        if (resolveError !== undefined) throw resolveError;
        return { inputModalities: modalitiesOf(provider, model) };
      },
    },
  };
  installToolHider(ctx, () => ({ hideTools }), capabilityTimeoutMs === undefined ? {} : { capabilityTimeoutMs });
  const guard = listeners.get("tools/pre-execute");
  return { ctx, listeners, guard, resolveCalls, warns };
}

/** Agent whose route comes from requestHeader (host gate's first key). */
function agentViaHeader(provider, model) {
  return { session: { requestHeader: () => ({ config: { provider, model } }) } };
}

/** Agent whose route comes from model.current() (header misses). */
function agentViaCurrent(provider, model) {
  return {
    session: { requestHeader: () => undefined },
    model: { current: () => ({ provider, model }) },
  };
}

/** Agent whose route comes only from options (header and current miss). */
function agentViaOptions(provider, model) {
  return {
    session: { requestHeader: () => undefined },
    model: { current: () => undefined },
    options: { provider, model },
  };
}

const allowNext = () => "next";

test("resolveLlmService: ctx.get wins and a throwing direct getter does not mask it (C1/N1)", () => {
  const viaGet = { marker: "get" };
  const viaDirect = { marker: "direct" };
  const proxyLike = {
    get llm() {
      throw new Error('cannot get property "llm" without inject');
    },
    get: (name) => (name === "llm" ? viaGet : undefined),
  };
  assert.equal(resolveLlmService(proxyLike), viaGet);

  // Direct-only contexts (plain fakes, inject-llm ctxs) still resolve.
  assert.equal(resolveLlmService({ llm: viaDirect }), viaDirect);
  // get() throwing falls through to a working direct property.
  assert.equal(
    resolveLlmService({
      get() {
        throw new Error("store exploded");
      },
      llm: viaDirect,
    }),
    viaDirect,
  );
  // Nothing anywhere: undefined, not a throw.
  assert.equal(resolveLlmService({}), undefined);
  assert.equal(resolveLlmService(null), undefined);
  assert.equal(resolveLlmService(undefined), undefined);
});

test("hiddenSet: drops empty and non-string names", () => {
  assert.deepEqual([...hiddenSet(["a", "", null, 42, "b"])], ["a", "b"]);
  assert.equal(hiddenSet(undefined).size, 0);
});

test("no llm/stream listener is registered (declaration layer removed by design)", () => {
  const { listeners, guard } = fakeCtx();
  assert.equal(listeners.has("llm/stream"), false);
  assert.equal(typeof guard, "function");
});

test("guard: other tools and missing names pass through untouched", async () => {
  const { guard, resolveCalls } = fakeCtx();
  assert.equal(await guard({ name: "bash" }, allowNext), "next");
  assert.equal(await guard({}, allowNext), "next");
  assert.equal(await guard({ name: 42 }, allowNext), "next");
  assert.equal(resolveCalls.length, 0);
});

test("guard: an empty hide list disables the gate", async () => {
  const { guard, resolveCalls } = fakeCtx({ hideTools: [] });
  assert.equal(await guard({ name: "read_image", agent: agentViaHeader("p", "m-text") }, allowNext), "next");
  assert.equal(resolveCalls.length, 0);
});

test("capable route (via requestHeader): execution allowed", async () => {
  const { guard, resolveCalls, warns } = fakeCtx({ modalitiesOf: () => ["text", "image"] });
  const decision = await guard({ name: "read_image", agent: agentViaHeader("p", "m-vision") }, allowNext);
  assert.equal(decision, "next");
  assert.deepEqual(resolveCalls, [{ provider: "p", model: "m-vision" }]);
  assert.equal(warns.length, 0);
});

test("text-only route (via model.current): denied with the capability reason, no warn", async () => {
  const { guard, warns } = fakeCtx();
  const decision = await guard({ name: "read_image", agent: agentViaCurrent("p", "m-text") }, allowNext);
  assert.equal(decision.kind, "deny");
  assert.match(decision.reason, /cannot accept image input/);
  assert.match(decision.reason, /read_img/);
  assert.doesNotMatch(decision.reason, /could not be determined/);
  assert.equal(warns.length, 0, "deterministic text-only deny is not an unknown-state event");
});

test("text-only route (via options fallback): denied", async () => {
  const { guard } = fakeCtx();
  const decision = await guard({ name: "read_image", agent: agentViaOptions("p", "m-text") }, allowNext);
  assert.equal(decision.kind, "deny");
  assert.match(decision.reason, /cannot accept image input/);
});

test("extraction order: requestHeader wins over current() and options", async () => {
  // Only the header's model is image-capable; current()/options point at
  // text-only models. Allow proves the header key was used.
  const { guard, resolveCalls } = fakeCtx({
    modalitiesOf: (_provider, model) => (model === "m-header" ? ["text", "image"] : ["text"]),
  });
  const agent = {
    session: { requestHeader: () => ({ config: { provider: "p", model: "m-header" } }) },
    model: { current: () => ({ provider: "p", model: "m-current" }) },
    options: { provider: "p", model: "m-options" },
  };
  assert.equal(await guard({ name: "read_image", agent }, allowNext), "next");
  assert.deepEqual(resolveCalls, [{ provider: "p", model: "m-header" }]);
});

test("extraction order: current() wins over options when the header misses", async () => {
  const { guard, resolveCalls } = fakeCtx({
    modalitiesOf: (_provider, model) => (model === "m-current" ? ["text", "image"] : ["text"]),
  });
  const agent = {
    session: { requestHeader: () => undefined },
    model: { current: () => ({ provider: "p", model: "m-current" }) },
    options: { provider: "p", model: "m-options" },
  };
  assert.equal(await guard({ name: "read_image", agent }, allowNext), "next");
  assert.deepEqual(resolveCalls, [{ provider: "p", model: "m-current" }]);
});

test("unknown route (no surface resolves): denied as unknown, warn logged, no lookup", async () => {
  const { guard, resolveCalls, warns } = fakeCtx({ modalitiesOf: () => ["text", "image"] });
  const decision = await guard({ name: "read_image", agent: {} }, allowNext);
  assert.equal(decision.kind, "deny");
  assert.match(decision.reason, /could not be determined/);
  assert.match(decision.reason, /read_img/);
  assert.equal(resolveCalls.length, 0);
  assert.equal(warns.length, 1);
  assert.match(warns[0], /could not be determined/);
});

test("lookup failure: denied as unknown with warn (not the text-only reason)", async () => {
  const { guard, warns } = fakeCtx({ resolveError: new Error("catalog down") });
  const decision = await guard({ name: "read_image", agent: agentViaHeader("p", "m-x") }, allowNext);
  assert.equal(decision.kind, "deny");
  assert.match(decision.reason, /could not be determined/);
  assert.doesNotMatch(decision.reason, /cannot accept image input/);
  assert.equal(warns.length, 1);
});

test("undefined modalities: denied as unknown (only adapters without a list)", async () => {
  const { guard, warns } = fakeCtx({ modalitiesOf: () => undefined });
  const decision = await guard({ name: "read_image", agent: agentViaHeader("p", "m-x") }, allowNext);
  assert.equal(decision.kind, "deny");
  assert.match(decision.reason, /could not be determined/);
  assert.equal(warns.length, 1);
});

test("no cross-call caching: same route is re-queried, and a flipped declaration flips the decision", async () => {
  // C1 case: no invalidation event exists for profile modality changes,
  // so the guard must not cache. Flip the fake's declaration between
  // calls (as an in-process profile edit would) and expect the new answer.
  let modalities = ["text"];
  const { guard, resolveCalls } = fakeCtx({ modalitiesOf: () => modalities });
  const agent = agentViaHeader("p", "m-flip");

  const first = await guard({ name: "read_image", agent }, allowNext);
  assert.equal(first.kind, "deny");

  modalities = ["text", "image"];
  assert.equal(await guard({ name: "read_image", agent }, allowNext), "next");
  assert.equal(resolveCalls.length, 2, "every guarded call queries afresh");
});

test("concurrent same-route calls share one in-flight lookup", async () => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const listeners = new Map();
  const resolveCalls = [];
  installToolHider(
    {
      on: (event, handler) => listeners.set(event, handler),
      logger: { warn() {} },
      llm: {
        async resolveModelInfo(provider, model) {
          resolveCalls.push({ provider, model });
          await gate;
          return { inputModalities: ["text", "image"] };
        },
      },
    },
    () => ({ hideTools: ["read_image"] }),
  );
  const guard = listeners.get("tools/pre-execute");
  const agent = agentViaHeader("p", "m-vision");

  const a = guard({ name: "read_image", agent }, allowNext);
  const b = guard({ name: "read_image", agent }, allowNext);
  release();
  assert.equal(await a, "next");
  assert.equal(await b, "next");
  assert.equal(resolveCalls.length, 1, "two concurrent calls, one lookup");

  // After settle the entry is gone: a later call queries again.
  assert.equal(await guard({ name: "read_image", agent }, allowNext), "next");
  assert.equal(resolveCalls.length, 2);
});

test("timeout: a hanging, signal-ignoring lookup is abandoned by race and denies as unknown", async () => {
  // C2 case: the fake ignores AbortSignal entirely and never settles.
  // Only the race bound (injected short timeout) can free the guard.
  const { guard, warns } = fakeCtx({ hangResolve: true, capabilityTimeoutMs: 50 });
  const started = Date.now();
  const decision = await guard({ name: "read_image", agent: agentViaHeader("p", "m-hang") }, allowNext);
  const elapsed = Date.now() - started;
  assert.equal(decision.kind, "deny");
  assert.match(decision.reason, /could not be determined/);
  assert.ok(elapsed < 2_000, `guard returned after the bound, not the hang (${elapsed}ms)`);
  assert.equal(warns.length, 1);
});

test("timeout abandonment clears the pending entry: the next call can succeed", async () => {
  let hang = true;
  const listeners = new Map();
  installToolHider(
    {
      on: (event, handler) => listeners.set(event, handler),
      logger: { warn() {} },
      llm: {
        async resolveModelInfo() {
          if (hang) return new Promise(() => {});
          return { inputModalities: ["text", "image"] };
        },
      },
    },
    () => ({ hideTools: ["read_image"] }),
    { capabilityTimeoutMs: 50 },
  );
  const guard = listeners.get("tools/pre-execute");
  const agent = agentViaHeader("p", "m-flaky");

  assert.equal((await guard({ name: "read_image", agent }, allowNext)).kind, "deny");
  hang = false;
  assert.equal(await guard({ name: "read_image", agent }, allowNext), "next", "pending entry was dropped after timeout");
});

test("called-once: a synchronous downstream failure is rethrown, next() not called twice", async () => {
  const { guard } = fakeCtx();
  let nextCalls = 0;
  const boom = new Error("downstream exploded");
  await assert.rejects(
    guard({ name: "bash" }, () => {
      nextCalls += 1;
      throw boom;
    }),
    (error) => error === boom,
  );
  assert.equal(nextCalls, 1);
});

test("fail open: a config read failure passes the call through", async () => {
  const listeners = new Map();
  installToolHider(
    {
      on: (event, handler) => listeners.set(event, handler),
      logger: { warn() {} },
      llm: {
        async resolveModelInfo() {
          return { inputModalities: ["text"] };
        },
      },
    },
    () => {
      throw new Error("config exploded");
    },
  );
  const guard = listeners.get("tools/pre-execute");
  assert.equal(await guard({ name: "read_image", agent: agentViaHeader("p", "m-text") }, allowNext), "next");
});

test("subagent shapes: parent-capable / child-text routes are judged by their own agent", async () => {
  const { guard } = fakeCtx({
    modalitiesOf: (_provider, model) => (model === "m-parent" ? ["text", "image"] : ["text"]),
  });
  const parent = agentViaHeader("p", "m-parent");
  const child = agentViaHeader("p", "m-child");
  assert.equal(await guard({ name: "read_image", agent: parent }, allowNext), "next");
  assert.equal((await guard({ name: "read_image", agent: child }, allowNext)).kind, "deny");
});

test("undefined modalities are re-queried next call: a flipped declaration flips the decision", async () => {
  // D2-1 (design §5): "unknown" from an undefined modality list must not
  // stick — the very next guarded call on the same route queries again.
  let modalities = undefined;
  const { guard, resolveCalls } = fakeCtx({ modalitiesOf: () => modalities });
  const agent = agentViaHeader("p", "m-nodef");

  const first = await guard({ name: "read_image", agent }, allowNext);
  assert.equal(first.kind, "deny");
  assert.match(first.reason, /could not be determined/);

  modalities = ["text", "image"];
  assert.equal(await guard({ name: "read_image", agent }, allowNext), "next");
  assert.equal(resolveCalls.length, 2, "undefined-modality outcome was not cached");
});

test("late settle after timeout does not change the returned conclusion, and the next call re-queries", async () => {
  // D2-2 (design §5): the lookup times out (deny unknown), then settles
  // late as capable. The already-returned decision stands; the pending
  // entry is gone, so the next call starts a fresh lookup.
  let releaseLookup;
  let callCount = 0;
  const listeners = new Map();
  installToolHider(
    {
      on: (event, handler) => listeners.set(event, handler),
      logger: { warn() {} },
      llm: {
        resolveModelInfo() {
          callCount += 1;
          if (callCount === 1) {
            return new Promise((resolve) => {
              releaseLookup = () => resolve({ inputModalities: ["text", "image"] });
            });
          }
          return Promise.resolve({ inputModalities: ["text", "image"] });
        },
      },
    },
    () => ({ hideTools: ["read_image"] }),
    { capabilityTimeoutMs: 50 },
  );
  const guard = listeners.get("tools/pre-execute");
  const agent = agentViaHeader("p", "m-late");

  const decision = await guard({ name: "read_image", agent }, allowNext);
  assert.equal(decision.kind, "deny");
  assert.match(decision.reason, /could not be determined/);

  releaseLookup();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(decision.kind, "deny", "late capable settle does not rewrite the returned unknown deny");

  assert.equal(await guard({ name: "read_image", agent }, allowNext), "next");
  assert.equal(callCount, 2, "post-timeout call started a fresh lookup");
});

test("different routes are judged independently", async () => {
  const { guard, resolveCalls } = fakeCtx({
    modalitiesOf: (_provider, model) => (model === "m-vision" ? ["text", "image"] : ["text"]),
  });
  assert.equal(await guard({ name: "read_image", agent: agentViaHeader("p", "m-vision") }, allowNext), "next");
  assert.equal((await guard({ name: "read_image", agent: agentViaHeader("p", "m-text") }, allowNext)).kind, "deny");
  assert.equal(resolveCalls.length, 2);
});
