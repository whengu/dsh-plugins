/**
 * Behaviour tests for dsh-subagent-wait-reminder.
 *
 * The plugin exposes one seam: `apply(ctx)`. It registers the `interrupt_agent`
 * tool first, then a `tools/post-execute` waterfall and an `agent/pre-step` hook;
 * classification, the per-step latch and the reminder text stay internal. Every
 * test therefore drives the registered
 * listeners the way the registry does — stub context, synthetic executions,
 * results and agents, a `next()` whose answer the test owns — and asserts on the
 * decision the listener returns.
 *
 * What this proves: the plugin's own logic (wiring, classification, the isError
 * skip, "dispatch is not watched", the per-step latch, and the shape of what it
 * injects). What it does NOT prove: that the live runtime delivers these events
 * with these payloads, or that the session log accepts this message shape. That
 * contract is documented in README「机制」 and was checked in a real session; it
 * is not covered here.
 *
 * Node built-ins only (node:test + node:assert), no third-party framework.
 */
import test from "node:test";
import assert from "node:assert/strict";

import { registerHostModules } from "./host-packages.mjs";

// `lib/index.js` imports `defineTool` from `@deepseek-ai/dsh-tools`, which the
// host supplies at runtime; alias it to the installed dsh before loading the
// plugin (fails loudly with the search path when dsh is not installed).
registerHostModules();
const { apply, SWITCHES } = await import("../lib/index.js");

/** The only two events this plugin may use (both waterfalls; payloads in README). */
const POST_EXECUTE = "tools/post-execute";
const PRE_STEP = "agent/pre-step";

/** Accept-variant post-tool decision: what `next()` resolves to for an ordinary call. */
function accept(extra = {}) {
  return { kind: "accept", ...extra };
}

/**
 * A cordis-shaped plugin context.
 *
 * `on` records listeners and returns a disposer, like the real context does.
 * `effect` exists on every real context but this plugin never calls it; it is
 * recorded so that "no disposables are registered" is observed, not assumed.
 */
function createContext() {
  const listeners = new Map();
  const effects = [];
  return {
    effects,
    on(event, listener) {
      assert.equal(typeof listener, "function", `监听器必须是函数：${event}`);
      const bucket = listeners.get(event);
      if (bucket === undefined) listeners.set(event, [listener]);
      else bucket.push(listener);
      return () => {
        const registered = listeners.get(event) ?? [];
        const at = registered.indexOf(listener);
        if (at >= 0) registered.splice(at, 1);
      };
    },
    effect(fn) {
      effects.push(fn);
      return () => {};
    },
    /**
     * The two services `apply()` injects. v0.2.0 registers `interrupt_agent`
     * before wiring any listener, so these must exist for the reminder path to
     * be reachable at all — which is itself the assertion this file keeps: the
     * reminder behaviour is unchanged once the services are there. The tool's
     * own behaviour lives in interrupt.test.mjs.
     */
    tools: {
      registered: [],
      register(definition) {
        this.registered.push(definition);
        return () => {};
      },
    },
    subagents: {
      async resolveName() {
        return 'unused-in-reminder-tests';
      },
      interrupt() {},
    },
    /** Registered event names, in registration order. */
    events() {
      return [...listeners.keys()];
    },
    /** The single listener for `event`: more than one would double every reminder. */
    listenerOf(event) {
      const bucket = listeners.get(event);
      assert.ok(bucket !== undefined && bucket.length > 0, `未注册监听器：${event}`);
      assert.equal(bucket.length, 1, `${event} 应只注册一个监听器，实际 ${bucket.length}`);
      return bucket[0];
    },
  };
}

/** Two distinct agents: the latch is keyed by agent identity, not by name. */
const AGENT_A = { id: "agent-a" };
const AGENT_B = { id: "agent-b" };

let callSeq = 0;

/** One completed tool call (`ToolExecution`): name plus the optional caller agent. */
function exec(name, agent = AGENT_A, extra = {}) {
  callSeq += 1;
  return {
    callId: `call-${callSeq}`,
    name,
    arguments: {},
    agent,
    signal: new AbortController().signal,
    ...extra,
  };
}

/** `agent` is optional on the real type, so a call may omit the property entirely. */
function execWithoutAgent(name) {
  const call = exec(name);
  delete call.agent;
  return call;
}

/** A successful result whose content is one text block. */
function okText(text, extra = {}) {
  return { isError: false, value: null, content: [{ type: "text", text }], ...extra };
}

/** The dispatch tool's fixed render: `started subagent <id>`. */
function startedSubagent(id = "sub-1") {
  return okText(`started subagent ${id}`);
}

/** A failed call (`ToolExecutionFailure`): content channel unchanged, isError true. */
function failed(text, extra = {}) {
  return {
    isError: true,
    error: { message: "tool call failed" },
    content: [{ type: "text", text }],
    ...extra,
  };
}

/**
 * Apply the plugin to a fresh stub context and expose both waterfalls.
 *
 * Each test mounts its own instance: the latch is created per `apply` call, so
 * no state can leak between tests.
 */
/**
 * Fixture default: both actions switched on. Most cases are about the reminder
 * behaviour itself, so they opt in explicitly instead of depending on the
 * shipped values; the shipped values are asserted on their own further down.
 */
const BOTH_ON = { poll: true, wait: true };

/** Sentinel for "call `apply(ctx)` with no second argument" — the shipped switches. */
const SHIPPED = Symbol("shipped-switches");

function mount(switches = BOTH_ON) {
  const ctx = createContext();
  if (switches === SHIPPED) apply(ctx);
  else apply(ctx, switches);
  const postExecute = ctx.listenerOf(POST_EXECUTE);
  const preStep = ctx.listenerOf(PRE_STEP);
  let step = 0;

  return {
    ctx,
    /**
     * Drive one completed call through the waterfall.
     * @returns the decision produced and how often the listener called `next`.
     */
    async run(call, result, downstream = accept()) {
      let nextCalls = 0;
      const decision = await postExecute(call, result, () => {
        nextCalls += 1;
        return Promise.resolve(downstream);
      });
      return { decision, nextCalls, downstream };
    },
    /**
     * Drive one step boundary for `agent` (payload shape from the event signature).
     * @returns the pre-step decision and the answer `next()` handed back.
     */
    async beginStep(agent) {
      step += 1;
      const entered = { kind: "enter", messages: [] };
      let nextCalls = 0;
      const decision = await preStep(
        {
          agent,
          messages: [],
          turn: 1,
          step,
          signal: new AbortController().signal,
          modelSelection: {},
        },
        () => {
          nextCalls += 1;
          return Promise.resolve(entered);
        },
      );
      return { decision, nextCalls, entered };
    },
  };
}

/** The contexts the listener injected; an untouched downstream carries none. */
function injected(decision) {
  const contexts = decision?.additionalContexts;
  if (contexts === undefined) return [];
  assert.ok(Array.isArray(contexts), "additionalContexts 必须是数组");
  return contexts;
}

/** The reminder text carried by one injected user message. */
function reminderText(message) {
  assert.equal(message.role, "user", "提醒必须是 user 角色消息");
  assert.ok(Array.isArray(message.content), "消息 content 必须是数组");
  const blocks = message.content.filter((block) => block?.type === "text");
  assert.ok(blocks.length > 0, "提醒必须含至少一个 text 块");
  return blocks.map((block) => block.text).join("\n");
}

/**
 * Wording constraints from the requirement, asserted rather than assumed.
 *
 * The reminders are read by the model, so the ceiling is part of the
 * requirement: a paragraph of the same advice costs attention on every call.
 * 120 characters still leaves room for one fact plus one instruction and stays
 * well under the old three-sentence versions (~150–175).
 */
const MAX_REMINDER_LENGTH = 120;

function assertShortReminder(text, label) {
  assert.ok(
    text.length <= MAX_REMINDER_LENGTH,
    `${label}必须简短（≤${MAX_REMINDER_LENGTH} 字符，实际 ${text.length}）：这是给模型看的提示，不是说明书\n${text}`,
  );
}

function assertPollReminder(message) {
  const text = reminderText(message);
  assert.ok(text.startsWith("<system-reminder>"), `提醒必须以 <system-reminder> 开头：${text}`);
  for (const marker of ["不要反复查询", "完成通知会自动送达", "interrupt_agent"]) {
    assert.ok(text.includes(marker), `轮询提醒必须包含「${marker}」，实际：${text}`);
  }
  assert.equal(text.includes("禁止"), false, "提醒不得用「禁止」类硬词");
  assertShortReminder(text, "轮询提醒");
  assert.equal(message.source.kind, "subagent-wait-reminder");
  assert.equal(message.source.form, "notice");
  assert.match(message.source.summary, /poll/);
}

function assertWaitReminder(message) {
  const text = reminderText(message);
  assert.ok(text.startsWith("<system-reminder>"), `提醒必须以 <system-reminder> 开头：${text}`);
  for (const marker of ["不要反复调用 wait_agent", "完成通知会自动送达"]) {
    assert.ok(text.includes(marker), `等待提醒必须包含「${marker}」，实际：${text}`);
  }
  assert.equal(text.includes("禁止"), false, "提醒不得用「禁止」类硬词");
  assertShortReminder(text, "等待提醒");
  assert.equal(message.source.kind, "subagent-wait-reminder");
  assert.equal(message.source.form, "notice");
  assert.match(message.source.summary, /wait/);
}

// --- wiring --------------------------------------------------------------

test("wiring: registers the two waterfall hooks and nothing that intercepts calls", () => {
  const ctx = createContext();
  apply(ctx);
  assert.deepEqual(
    ctx.events().sort(),
    [PRE_STEP, POST_EXECUTE].sort(),
    "只允许这两个事件：任何 tools/pre-execute / tools/guard 都会拦截调用，与需求冲突",
  );
  ctx.listenerOf(POST_EXECUTE);
  ctx.listenerOf(PRE_STEP);
  assert.deepEqual(ctx.effects, [], "插件不持有需要释放的资源，不应注册 effect");
});

test("waterfall: next() is reached exactly once for every call, watched or not", async () => {
  const p = mount();
  const cases = [
    ["watched poll", exec("list_agents"), okText("sub-1: running")],
    ["watched wait", exec("wait_agent"), okText('{"timedOut":true}')],
    ["unwatched tool", exec("read_file"), okText("file body")],
    ["dispatch (not watched)", exec("subagent"), startedSubagent()],
    ["failed watched call", exec("list_agents"), failed("denied")],
    ["call without an agent", execWithoutAgent("list_agents"), okText("sub-1: running")],
  ];
  for (const [label, call, result] of cases) {
    const { nextCalls } = await p.run(call, result);
    assert.equal(nextCalls, 1, `${label}: 必须恰好调用一次 next()，否则整条瀑布被吞掉`);
  }
});

// --- dispatch is deliberately not watched --------------------------------

test("dispatch: starting a subagent injects nothing", async () => {
  const p = mount();
  for (const toolName of ["subagent", "subagent_fork"]) {
    const { decision, nextCalls } = await p.run(exec(toolName), startedSubagent("sub-1"));
    assert.equal(nextCalls, 1, "不注入也必须走完瀑布");
    assert.deepEqual(injected(decision), [], `派发不是轮询：${toolName} 不应注入提醒`);
    assert.equal(decision.kind, "accept");
  }
});

test("dispatch: the fixed render text is no longer a trigger", async () => {
  const p = mount();
  const { decision } = await p.run(exec("delegate_task"), startedSubagent("sub-renamed"));
  assert.deepEqual(injected(decision), [], "文本兜底随派发提醒一起移除");
});

test("failed calls: isError skips the reminder for both watched actions", async (t) => {
  const cases = [
    { label: "list_agents", name: "list_agents" },
    { label: "wait_agent", name: "wait_agent" },
  ];
  for (const c of cases) {
    await t.test(c.label, async () => {
      const p = mount();
      const { decision, nextCalls } = await p.run(exec(c.name), failed("denied"));
      assert.equal(nextCalls, 1);
      assert.deepEqual(injected(decision), [], "失败/被拒的调用没有子智能体在跑，不得注入提醒");
      assert.equal(decision.kind, "accept");
    });
  }
});

test("a call with no caller agent injects nothing and does not throw", async () => {
  const p = mount();
  const { decision, nextCalls } = await p.run(execWithoutAgent("list_agents"), okText("sub-1: running"));
  assert.equal(nextCalls, 1);
  assert.deepEqual(injected(decision), [], "没有 agent 就没有可提醒的对象");
  assert.equal(decision.kind, "accept");
});

// --- poll detection ------------------------------------------------------

test("poll: a successful list_agents call injects one poll reminder", async () => {
  const p = mount();
  const { decision } = await p.run(exec("list_agents"), okText("sub-1: running"));
  const contexts = injected(decision);
  assert.equal(contexts.length, 1);
  assertPollReminder(contexts[0]);
});

test("wait: a successful wait_agent call injects one wait reminder", async () => {
  const p = mount();
  const { decision, nextCalls } = await p.run(exec("wait_agent"), okText('{"timedOut":true}'));
  assert.equal(nextCalls, 1);
  const contexts = injected(decision);
  assert.equal(contexts.length, 1, "一次等待只注入一条提醒");
  assertWaitReminder(contexts[0]);
});

test("wait: both timed-out and satisfied results are reminded", async () => {
  const p = mount();
  for (const text of ['{"timedOut":true}', '{"timedOut":false}']) {
    await p.beginStep(AGENT_A);
    const { decision } = await p.run(exec("wait_agent"), okText(text));
    assert.equal(injected(decision).length, 1, `结果 ${text} 也应提醒：反复等待与结果无关`);
  }
});

test("unrelated tools: the downstream decision is returned untouched", async () => {
  const p = mount();
  const downstream = accept({ content: [{ type: "text", text: "file body" }] });
  const { decision } = await p.run(exec("read_file"), okText("file body"), downstream);
  assert.equal(decision, downstream, "无关工具必须原样返回下游决策（同一引用，不克隆）");
});

// --- the per-step latch --------------------------------------------------

test("step latch: agent/pre-step re-arms the reminder for the next step", async () => {
  const p = mount();
  const stepOne = await p.run(exec("list_agents"), okText("sub-a: running"));
  assert.equal(injected(stepOne.decision).length, 1);

  const boundary = await p.beginStep(AGENT_A);
  assert.equal(boundary.nextCalls, 1, "pre-step 也必须走完瀑布");

  const stepTwo = await p.run(exec("list_agents"), okText("sub-b: running"));
  assert.equal(injected(stepTwo.decision).length, 1, "新 step 必须重新提醒");

  await p.beginStep(AGENT_A);
  const stepThree = await p.run(exec("list_agents"), okText("sub-c: running"));
  assert.equal(injected(stepThree.decision).length, 1, "连续跨步，每一步都重新提醒");
});

test("step latch: the latch is per agent, not global", async () => {
  const p = mount();
  const a = await p.run(exec("list_agents", AGENT_A), okText("sub-a: running"));
  const b = await p.run(exec("list_agents", AGENT_B), okText("sub-b: running"));
  const aAgain = await p.run(exec("list_agents", AGENT_A), okText("sub-a: running"));

  assert.equal(injected(a.decision).length, 1);
  assert.equal(injected(b.decision).length, 1, "另一个 agent 的同类动作有自己的闩");
  assert.equal(injected(aAgain.decision).length, 0, "回到第一个 agent，闩仍然有效");
});

test("step latch: another agent's step boundary does not re-arm this agent", async () => {
  const p = mount();
  await p.run(exec("list_agents", AGENT_A), okText("sub-a: running"));
  await p.beginStep(AGENT_B);
  const again = await p.run(exec("list_agents", AGENT_A), okText("sub-a: running"));
  assert.equal(injected(again.decision).length, 0, "pre-step 只能清它自己那个 agent 的闩");
});

test("step latch: repeated polls in one step are reminded once", async () => {
  const p = mount();
  const first = await p.run(exec("list_agents"), okText("sub-1: running"));
  const second = await p.run(exec("list_agents"), okText("sub-1: still running"));
  assert.equal(injected(first.decision).length, 1);
  assert.equal(injected(second.decision).length, 0);
  assert.equal(second.nextCalls, 1, "去重不得跳过下游瀑布");
});

test("step latch: repeated wait_agent calls in one step are reminded once", async () => {
  const p = mount();
  const first = await p.run(exec("wait_agent"), okText('{"timedOut":true}'));
  const second = await p.run(exec("wait_agent"), okText('{"timedOut":true}'));
  const third = await p.run(exec("wait_agent"), okText('{"timedOut":false}'));
  assert.equal(injected(first.decision).length, 1, "本步第一次等待必须提醒");
  assert.equal(injected(second.decision).length, 0, "同一步内重复等待不得重复提醒");
  assert.equal(injected(third.decision).length, 0, "同一步内不同结果的等待也共用闩");
  assert.equal(second.nextCalls, 1, "去重不得跳过下游瀑布");
});

test("step latch: wait is latched separately from poll", async () => {
  const p = mount();
  const poll = await p.run(exec("list_agents"), okText("sub-1: running"));
  const wait = await p.run(exec("wait_agent"), okText('{"timedOut":true}'));
  const waitAgain = await p.run(exec("wait_agent"), okText('{"timedOut":true}'));

  assert.equal(injected(poll.decision).length, 1, "轮询闩不受等待影响");
  assert.equal(injected(wait.decision).length, 1, "等待闩独立于轮询闩");
  assert.equal(injected(waitAgain.decision).length, 0, "等待闩只压同一步内的重复等待");
});

test("step latch: agent/pre-step re-arms the wait reminder for the next step", async () => {
  const p = mount();
  const stepOne = await p.run(exec("wait_agent"), okText('{"timedOut":true}'));
  assert.equal(injected(stepOne.decision).length, 1);

  await p.beginStep(AGENT_A);
  const stepTwo = await p.run(exec("wait_agent"), okText('{"timedOut":true}'));
  assert.equal(injected(stepTwo.decision).length, 1, "新 step 必须重新提醒");
});

test("step latch: wait latch is per agent", async () => {
  const p = mount();
  const a = await p.run(exec("wait_agent", AGENT_A), okText('{"timedOut":true}'));
  const b = await p.run(exec("wait_agent", AGENT_B), okText('{"timedOut":true}'));
  const aAgain = await p.run(exec("wait_agent", AGENT_A), okText('{"timedOut":true}'));

  assert.equal(injected(a.decision).length, 1);
  assert.equal(injected(b.decision).length, 1, "另一个 agent 的等待有自己的闩");
  assert.equal(injected(aAgain.decision).length, 0, "回到第一个 agent，闩仍然有效");
});

// --- decision shape ------------------------------------------------------

test("decision shape: the injected message is a user notice with a stable source", async () => {
  const p = mount();
  const poll = await p.run(exec("list_agents"), okText("sub-1: running"));
  const wait = await p.run(exec("wait_agent"), okText('{"timedOut":true}'));
  const [pollMessage, waitMessage] = injected(poll.decision).concat(injected(wait.decision));

  for (const message of [pollMessage, waitMessage]) {
    assert.equal(message.role, "user");
    assert.equal(typeof message.id, "string", "消息必须带 id");
    assert.ok(message.id.length > 0, "消息 id 不能为空");
    assert.equal(message.source.kind, "subagent-wait-reminder");
    assert.equal(message.source.form, "notice", "form 必须是运行时词汇 notice");
    assert.equal(typeof message.source.summary, "string");
  }

  assert.notEqual(waitMessage.id, pollMessage.id, "两条消息必须是不同消息");
  assert.notEqual(waitMessage.source.summary, pollMessage.source.summary, "summary 应指明是哪类动作");
});

test("decision shape: existing downstream contexts are kept after the reminder", async () => {
  const p = mount();
  const existing = {
    id: "downstream-context-1",
    role: "user",
    content: [{ type: "text", text: "context added downstream" }],
    source: { kind: "some-other-plugin" },
  };
  const downstreamContent = [{ type: "text", text: "sub-1: running" }];
  const downstream = accept({ content: downstreamContent, additionalContexts: [existing] });

  const { decision } = await p.run(exec("list_agents"), okText("sub-1: running"), downstream);
  const contexts = injected(decision);

  assert.equal(decision.kind, "accept");
  assert.deepEqual(decision.content, downstreamContent, "下游 content 必须保留");
  assert.equal(contexts.length, 2, "提醒 + 下游已有 context");
  assert.equal(contexts[0].source.kind, "subagent-wait-reminder", "提醒排在下游 context 之前");
  assert.equal(contexts[1], existing, "下游 context 原样保留（同一引用）");
  assert.deepEqual(
    downstream.additionalContexts,
    [existing],
    "下游决策本身不得被修改：注册表可能还在别处持有它",
  );
});

test("decision shape: a blocked downstream decision passes through untouched and spends no latch", async () => {
  const p = mount();
  const feedback = [{ type: "text", text: "blocked by policy" }];
  const downstream = { kind: "block", feedback };

  const { decision } = await p.run(exec("list_agents"), okText("sub-1: running"), downstream);
  assert.equal(decision, downstream, "block 决策必须原样返回（同一引用，不注入、不改写）");
  assert.deepEqual(decision.feedback, feedback, "block 变体的 feedback 必须保留");
  assert.deepEqual(injected(decision), [], "被下游拦掉的调用不值得一条提醒");

  const retry = await p.run(exec("list_agents"), okText("sub-1: running"));
  assert.equal(injected(retry.decision).length, 1, "被 block 的那次不得占用本步的闩，紧接着的正常调用仍须提醒");
});

test("pre-step: the runtime decision is passed through unchanged", async () => {
  const p = mount();
  const { decision, nextCalls, entered } = await p.beginStep(AGENT_A);
  assert.equal(nextCalls, 1, "pre-step 必须调用一次 next()");
  assert.equal(decision, entered, "必须原样返回运行时决策，否则整个 agent loop 的入口被改写");
});

// --- host-shape drift hardening (0.2.7) -----------------------------------

test("drift: a null exec reaches next() instead of throwing before it", async () => {
  const p = mount();
  const { decision, nextCalls } = await p.run(null, okText("irrelevant"));
  assert.equal(nextCalls, 1, "契约外形状不得在 next() 之前抛错，否则整条瀑布被吞");
  assert.equal(decision.kind, "accept");
});

test("drift: a null result on a watched call does not throw", async () => {
  const p = mount();
  const { decision, nextCalls } = await p.run(exec("wait_agent"), null);
  assert.equal(nextCalls, 1);
  assert.equal(decision.kind, "accept");
});

test("drift: a null pre-step payload still reaches next()", async () => {
  const ctx = createContext();
  apply(ctx, BOTH_ON);
  const preStep = ctx.listenerOf(PRE_STEP);
  let nextCalls = 0;
  const entered = { kind: "enter", messages: [] };
  const decision = await preStep(null, () => {
    nextCalls += 1;
    return Promise.resolve(entered);
  });
  assert.equal(nextCalls, 1, "payload 为空时解构不得抛错在 next() 之前");
  assert.equal(decision, entered);
});

test("latch expiry: without a pre-step clear, the timestamp ceiling re-arms after 10 minutes", async () => {
  const p = mount();
  const first = await p.run(exec("list_agents"), okText("sub-1: running"));
  assert.equal(injected(first.decision).length, 1);

  const realNow = Date.now;
  try {
    Date.now = () => realNow() + 11 * 60 * 1000;
    const later = await p.run(exec("list_agents"), okText("sub-1: running"));
    assert.equal(
      injected(later.decision).length,
      1,
      "宿主若不再给两侧同一 agent 身份，闩靠时间兜底在上限后重新提醒，而不是终身静默",
    );
  } finally {
    Date.now = realNow;
  }
});

// --- per-action switches -------------------------------------------------

test("switch: poll off silences only the status-check reminder", async () => {
  const p = mount({ poll: false, wait: true });
  const poll = await p.run(exec("list_agents"), okText("sub-1: running"));
  assert.equal(poll.nextCalls, 1, "关掉的只是注入，瀑布照走");
  assert.deepEqual(injected(poll.decision), [], "poll 关闭后 list_agents 之后不得注入");

  const wait = await p.run(exec("wait_agent"), okText('{"timedOut":true}'));
  assert.equal(injected(wait.decision).length, 1, "关掉一类不得连带另一类");
  assertWaitReminder(injected(wait.decision)[0]);
});

test("switch: wait off silences only the wait reminder", async () => {
  const p = mount({ poll: true, wait: false });
  const wait = await p.run(exec("wait_agent"), okText('{"timedOut":true}'));
  assert.deepEqual(injected(wait.decision), [], "wait 关闭后不得注入");

  const poll = await p.run(exec("list_agents"), okText("sub-1: running"));
  assert.equal(injected(poll.decision).length, 1, "poll 仍然开着");
  assertPollReminder(injected(poll.decision)[0]);
});

test("switch: both off injects nothing and still runs the waterfall", async () => {
  const p = mount({ poll: false, wait: false });
  for (const [call, result] of [
    [exec("list_agents"), okText("sub-1: running")],
    [exec("wait_agent"), okText('{"timedOut":true}')],
  ]) {
    const run = await p.run(call, result);
    assert.equal(run.nextCalls, 1, `${call.name}: 关掉注入也必须走完瀑布`);
    assert.deepEqual(injected(run.decision), [], `${call.name}: 两个开关都关就没有提醒`);
    assert.equal(run.decision.kind, "accept", "下游决策原样返回");
  }
});

test("switch: an absent key falls back to the shipped value", async () => {
  // `wait` written, `poll` absent → poll gets the shipped value (off).
  const p = mount({ wait: true });
  const poll = await p.run(exec("list_agents"), okText("sub-1: running"));
  assert.deepEqual(injected(poll.decision), [], "没写的 key 取出厂值：poll 的出厂值是关");
  const wait = await p.run(exec("wait_agent"), okText('{"timedOut":true}'));
  assert.equal(injected(wait.decision).length, 1, "写了的 key 按写的算");
});

test("shipped switches: apply() without a second argument silences the poll reminder only", async () => {
  const p = mount(SHIPPED);
  const poll = await p.run(exec("list_agents"), okText("sub-1: running"));
  assert.deepEqual(injected(poll.decision), [], "出厂 poll: false —— list_agents 之后不注入");
  const wait = await p.run(exec("wait_agent"), okText('{"timedOut":true}'));
  assert.equal(injected(wait.decision).length, 1, "出厂 wait: true —— 等待仍注入");
});

// --- GUI switches: volatile Config fields are read fresh on every call ---

test("volatile config: flipping the saved value flips the next decision without re-apply", async () => {
  // Mirrors the plugins-page save path: the Config field is a reference
  // whose get() answers the current saved value. The plugin must not
  // cache it at activation — a page save applies to the next call.
  let savedPoll = false;
  let savedWait = true;
  const volatileRef = (read) => ({ get: read });
  const p = mount({
    remindOnPoll: volatileRef(() => savedPoll),
    remindOnWait: volatileRef(() => savedWait),
  });
  const agent = {};

  const pollOff = await p.run(exec("list_agents", agent), okText("sub-1: running"));
  assert.deepEqual(injected(pollOff.decision), [], "poll saved off: no reminder");
  const waitOn = await p.run(exec("wait_agent", agent), okText('{"timedOut":true}'));
  assert.equal(injected(waitOn.decision).length, 1, "wait saved on: reminder injected");

  // Same mounted plugin, no re-apply: a page save flips both.
  savedPoll = true;
  savedWait = false;
  await p.beginStep(agent);
  const pollOn = await p.run(exec("list_agents", agent), okText("sub-1: running"));
  assert.equal(injected(pollOn.decision).length, 1, "poll saved on after the flip: reminder injected");
  const waitOff = await p.run(exec("wait_agent", agent), okText('{"timedOut":true}'));
  assert.deepEqual(injected(waitOff.decision), [], "wait saved off after the flip: no reminder");
});

test("volatile config: plain booleans work and undefined fields fall back to shipped defaults", async () => {
  const p = mount({ remindOnWait: false });
  const agent = {};
  const poll = await p.run(exec("list_agents", agent), okText("sub-1: running"));
  assert.deepEqual(injected(poll.decision), [], "remindOnPoll absent: shipped false");
  const wait = await p.run(exec("wait_agent", agent), okText('{"timedOut":true}'));
  assert.deepEqual(injected(wait.decision), [], "remindOnWait plain false: silenced");
});

// Pins the one deliberate duplication (independent review D-1): the browser
// half cannot import the host module, so lib/client.js restates the shipped
// defaults for its untouched-row draft. If either side changes alone, this
// goes red instead of the page silently showing the wrong default.
test("client defaults mirror the shipped SWITCHES", async () => {
  const { readFileSync } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  const clientSource = readFileSync(fileURLToPath(new URL("../lib/client.js", import.meta.url)), "utf8");
  const match = clientSource.match(/const DEFAULTS = \{ remindOnPoll: (true|false), remindOnWait: (true|false) \}/);
  assert.ok(match, "client DEFAULTS literal must stay greppable in this exact shape");
  assert.equal(match[1] === "true", SWITCHES.poll, "client remindOnPoll default drifted from SWITCHES.poll");
  assert.equal(match[2] === "true", SWITCHES.wait, "client remindOnWait default drifted from SWITCHES.wait");
});
