/**
 * Host-level cases: drive `apply()` with a stub context and a fake Agent, feed
 * real `session/event` shapes, and assert the two halves of the design —
 * counting at the 30/60/90 assistant messages, and the pre-step delivery
 * gate.
 *
 * The fake Session deliberately has no `append`: the plugin must never write a
 * session event. A pre-step listener is driven with the same waterfall shape
 * the host uses (`next()` yields the default decision first).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHostModules } from './host-packages.mjs';
import { DEFAULT_REVIEW_REMINDER } from '../lib/digest.js';
import { DEFAULTS, LIVE_FIELDS } from '../lib/settings.js';

registerHostModules();
const { apply, Config } = await import('../lib/index.js');
const { Context } = await import('@deepseek-ai/cordis');
const { SessionStore } = await import('@deepseek-ai/dsh-session-store');
const { PersistedSessionDataService } = await import('@deepseek-ai/dsh-session-data-persisted');

const flush = () => new Promise((resolve) => setImmediate(resolve));
const text = (value) => ({ type: 'text', text: value });

let nextMessageId = 0;

function makeHarness(options = {}) {
  const listeners = new Map();
  const agents = new Map();
  const info = [];
  const warn = [];
  const requests = [];
  const appends = [];
  const settings = {
    enabled: true,
    active: true,
    baseURL: 'http://reviewer.test/v1',
    apiKey: 'key',
    model: 'judge-model',
    followSessionModel: false,
    maxTokens: 512,
    timeoutMs: 5_000,
    intervalModelCalls: 30,
    reviewPrompt: '判定准则',
    reviewReminder: DEFAULT_REVIEW_REMINDER,
    includeToolResults: false,
    maxPerSession: 8,
    includeSubagents: false,
    ...(options.settings ?? {}),
  };

  let releaseGate;
  const gate = options.defer === true ? new Promise((resolve) => { releaseGate = resolve; }) : undefined;
  const fetchImpl = async (url, init) => {
    requests.push({ url, init, body: JSON.parse(init.body) });
    if (gate !== undefined) await gate;
    if (options.fetchError !== undefined) throw options.fetchError;
    const content = JSON.stringify({ verdict: options.verdict ?? 'aligned' });
    return new Response(JSON.stringify({
      choices: [{ message: { content }, finish_reason: 'stop' }],
    }), { status: 200 });
  };

  const ctx = {
    logger: {
      info: (line) => info.push(line),
      warn: (line) => warn.push(line),
    },
    on(name, listener) {
      const list = listeners.get(name);
      if (list === undefined) listeners.set(name, [listener]);
      else list.push(listener);
      return () => {};
    },
    agents: { get: (id) => agents.get(id) },
    effect(register) { register(); },
  };

  apply(ctx, settings, { fetch: fetchImpl });

  const session = {
    id: options.id ?? 'session-1',
    header: options.header ?? {},
    messages: [...(options.messages ?? [])],
    deriveMessages() { return [...this.messages]; },
    requestHeader() { return options.requestHeader; },
    // Any call here is a design violation: this plugin never writes the log.
    append(type, data) { appends.push({ type, data }); },
  };
  const agent = { id: session.id, session, status: 'running', sessionId: session.id };
  agents.set(session.id, agent);

  let seq = -1;
  let turn = 0;
  const event = (type, data) => {
    seq += 1;
    const record = { type, seq, time: 0, data };
    for (const listener of listeners.get('session/event') ?? []) listener(session, record);
    return record;
  };

  const harness = {
    settings,
    session,
    agent,
    agents,
    listeners,
    info,
    warn,
    requests,
    appends,
    release() { releaseGate?.(); },
    emit: event,
    emitOn(name, payload) {
      for (const listener of listeners.get(name) ?? []) listener(payload);
    },
    emitTurnStart(value = (turn += 1)) {
      turn = value;
      event('turn/start', { turn: value });
      return value;
    },
    emitAssistant(step, content = [text(`work ${step}`)], value = turn || 1) {
      turn = value;
      const message = {
        id: `m${nextMessageId += 1}`,
        role: 'assistant',
        source: { kind: 'model', provider: 'p', model: 'm' },
        content,
      };
      session.messages.push(message);
      event('assistant/message', { turn: value, step, message, stream: [] });
      return message;
    },
  };
  return harness;
}

/**
 * Drive the pre-step waterfall exactly as the host does: every listener calls
 * `next()` and may replace the default decision.
 */
async function runPreStep(harness, { turn, step, messages, aborted = false }) {
  const controller = new AbortController();
  if (aborted) controller.abort();
  const payload = {
    agent: harness.agent,
    messages,
    turn,
    step,
    signal: controller.signal,
    modelSelection: { provider: 'p', model: 'm' },
  };
  const listeners = harness.listeners.get('agent/pre-step') ?? [];
  let next = async () => ({ kind: 'enter', messages });
  for (let index = listeners.length - 1; index >= 0; index -= 1) {
    const downstream = next;
    const listener = listeners[index];
    next = () => listener(payload, downstream);
  }
  return next();
}

const userInput = (value = '继续') => ({
  id: `u${nextMessageId += 1}`,
  role: 'user',
  source: { kind: 'user' },
  content: [text(value)],
});

/** Make a drifting verdict queue a reminder at `step` (default 30). */
async function seedPending(harness, { turn = 1, startStep = 1, count = 30 } = {}) {
  harness.emitTurnStart(turn);
  for (let index = 0; index < count; index += 1) {
    harness.emitAssistant(startStep + index, [text(`step ${startStep + index}`)], turn);
  }
  await flush();
  return startStep + count - 1;
}

test('the schema matches the 14-field defaults field for field', () => {
  const parsed = Config({});
  assert.deepEqual(Object.keys(parsed).sort(), Object.keys(DEFAULTS).sort());
  assert.equal(parsed.enabled, true);
  for (const key of LIVE_FIELDS) {
    assert.equal(parsed[key].get(), DEFAULTS[key], `${key} default differs`);
  }
  assert.throws(() => Config({ intervalModelCalls: 29 }), /intervalModelCalls/);
});

test('29 assistant messages trigger nothing; the 30th, 60th and 90th each trigger once', async () => {
  const harness = makeHarness();
  harness.emitTurnStart(1);
  for (let step = 1; step <= 29; step += 1) harness.emitAssistant(step);
  await flush();
  assert.equal(harness.requests.length, 0, '29 is below the interval');

  for (let step = 30; step <= 90; step += 1) {
    harness.emitAssistant(step);
    if (step === 30 || step === 60 || step === 90) {
      await flush();
      assert.equal(harness.requests.length, step / 30, `after ${step} messages`);
    }
  }
  assert.equal(harness.requests.length, 3);

  const requested = harness.info.filter((line) => line.includes('review requested'));
  assert.equal(requested.length, 3);
  assert.match(requested[0], /modelCalls=30 seq=30/);
  assert.match(requested[1], /modelCalls=60 seq=60/);
  assert.match(requested[2], /modelCalls=90 seq=90/);
  assert.equal(harness.appends.length, 0, 'the plugin never wrote a session event');
});

test('an empty assistant/message still counts as a model call', async () => {
  const harness = makeHarness({ verdict: 'aligned' });
  harness.emitTurnStart(1);
  // Failed attempts are a different event type and must not count.
  for (let attempt = 1; attempt <= 10; attempt += 1) {
    harness.emit('assistant/attempt', { turn: 1, step: 1, stream: [] });
  }
  await flush();
  assert.equal(harness.requests.length, 0);

  for (let step = 1; step <= 30; step += 1) harness.emitAssistant(step, []);
  await flush();
  assert.equal(harness.requests.length, 1, 'the empty max-tokens step is one model call');
  assert.match(harness.requests[0].body.messages[1].content, /〔空内容〕/);
});

test('a check in flight blocks another check; the next window resumes after it settles', async () => {
  const harness = makeHarness({ defer: true, verdict: 'aligned' });
  harness.emitTurnStart(1);
  for (let step = 1; step <= 30; step += 1) harness.emitAssistant(step);
  await flush();
  assert.equal(harness.requests.length, 1);

  // 30 more calls while the first judge call is pending: no re-schedule.
  for (let step = 31; step <= 60; step += 1) harness.emitAssistant(step);
  await flush();
  assert.equal(harness.requests.length, 1, 'reviewing=true blocks a second request');
  assert.equal(harness.info.filter((line) => line.includes('review requested')).length, 1);

  harness.release();
  await flush();
  assert.equal(harness.requests.length, 1);

  harness.emitAssistant(61);
  await flush();
  assert.equal(harness.requests.length, 2, 'the backlog triggers once the judge settles');
});

test('the request carries the preamble and the whole derived projection', async () => {
  const harness = makeHarness({ verdict: 'aligned' });
  harness.session.messages.push({
    id: 'u-initial',
    role: 'user',
    source: { kind: 'user' },
    content: [text('实现登录')],
  });
  harness.emitTurnStart(1);
  for (let step = 1; step <= 30; step += 1) harness.emitAssistant(step, [text(`第 ${step} 步`)]);
  await flush();

  assert.equal(harness.requests.length, 1);
  const content = harness.requests[0].body.messages[1].content;
  assert.match(content, /^以下是从会话头到当前的全部模型可见消息/);
  assert.match(content, /\[#1 user〔用户〕\]\n\n〔text〕\n实现登录/);
  assert.match(content, /\[#31 assistant\]\n\n〔text〕\n第 30 步/);
  assert.equal(content.includes('…'), false, 'no truncation marker');
});

test('tool results are erased by default and included verbatim on request', async () => {
  const secret = 'TOOL-OUTPUT-MARKER';
  const addTool = (harness) => {
    harness.session.messages.push({
      id: 't1',
      role: 'tool',
      toolCallId: 'c1',
      isError: false,
      content: [text(secret)],
      source: { kind: 'tool', callId: 'c1' },
    });
  };

  const quiet = makeHarness({ verdict: 'aligned' });
  addTool(quiet);
  await seedPending(quiet, { count: 30 });
  assert.equal(quiet.requests.length, 1);
  assert.equal(quiet.requests[0].body.messages[1].content.includes(secret), false);
  assert.match(quiet.requests[0].body.messages[1].content, /〔工具输出已擦除〕/);

  const loud = makeHarness({ verdict: 'aligned', settings: { includeToolResults: true } });
  addTool(loud);
  await seedPending(loud, { count: 30 });
  assert.equal(loud.requests.length, 1);
  assert.match(loud.requests[0].body.messages[1].content, new RegExp(secret));
  assert.equal(loud.requests[0].body.messages[1].content.includes('〔工具输出已擦除〕'), false);
});

test('a late drifting verdict still delivers at the next pre-step of the same turn, once', async () => {
  const harness = makeHarness({ verdict: 'drifting' });
  const pendingStep = await seedPending(harness);
  assert.equal(harness.requests.length, 1);

  const input = [userInput('继续')];
  // The judge took several steps to answer: the reminder must still be offered.
  const decision = await runPreStep(harness, { turn: 1, step: pendingStep + 5, messages: input });
  assert.equal(decision.kind, 'enter');
  assert.equal(decision.messages.length, 2);
  const reminder = decision.messages[1];
  assert.equal(reminder.role, 'user');
  assert.equal(reminder.source.kind, 'drift-watch');
  assert.equal(reminder.source.form, 'notice');
  assert.equal(reminder.source.summary, '疑似原地打转');
  assert.equal(reminder.content.length, 1);
  assert.equal(reminder.content[0].type, 'text');
  assert.equal(reminder.content[0].text, DEFAULT_REVIEW_REMINDER);
  assert.equal(/\d/.test(reminder.content[0].text), false);
  assert.equal(harness.info.some((line) => line.includes('reminder delivered session=session-1 turn=1')), true);
  assert.equal(harness.appends.length, 0);

  const again = await runPreStep(harness, { turn: 1, step: pendingStep + 6, messages: input });
  assert.deepEqual(again.messages, input, 'pending is cleared after delivery');
});

test('a different turn drops the reminder', async () => {
  const harness = makeHarness({ verdict: 'drifting' });
  const pendingStep = await seedPending(harness, { turn: 1 });
  const input = [userInput()];

  const decision = await runPreStep(harness, { turn: 2, step: 1, messages: input });
  assert.deepEqual(decision.messages, input);
  assert.equal(harness.info.some((line) => line.includes('reason=stale-turn')), true);

  const later = await runPreStep(harness, { turn: 1, step: pendingStep + 1, messages: input });
  assert.deepEqual(later.messages, input, 'the dropped reminder cannot resurface');
});

test('an empty step whose assistant had no tool calls is not forced to run', async () => {
  const harness = makeHarness({ verdict: 'drifting' });
  const pendingStep = await seedPending(harness); // last message is plain text
  const input = [];

  const gated = await runPreStep(harness, { turn: 1, step: pendingStep + 1, messages: input });
  assert.deepEqual(gated.messages, []);

  // The reminder is not dropped: it waits for a step that runs anyway, in the
  // same turn, without manufacturing one.
  const later = await runPreStep(harness, { turn: 1, step: pendingStep + 2, messages: input });
  assert.deepEqual(later.messages, []);
  assert.equal(harness.info.some((line) => line.includes('reminder delivered')), false);
  assert.equal(harness.info.some((line) => line.includes('reason=stale-step')), false);
});

test('a tool continuation with an empty message batch still receives the reminder', async () => {
  const harness = makeHarness({ verdict: 'drifting' });
  harness.emitTurnStart(1);
  for (let step = 1; step <= 29; step += 1) harness.emitAssistant(step);
  harness.emitAssistant(30, [{ type: 'tool-call', id: 'c1', name: 'bash', arguments: '{}' }]);
  await flush();
  assert.equal(harness.requests.length, 1);

  const decision = await runPreStep(harness, { turn: 1, step: 31, messages: [] });
  assert.equal(decision.messages.length, 1);
  assert.equal(decision.messages[0].source.kind, 'drift-watch');
});

test('active=false drops the queued reminder and keeps it from resurfacing', async () => {
  const harness = makeHarness({ verdict: 'drifting' });
  const pendingStep = await seedPending(harness);
  const input = [userInput()];
  harness.settings.active = false;

  const decision = await runPreStep(harness, { turn: 1, step: pendingStep + 1, messages: input });
  assert.deepEqual(decision.messages, input);
  assert.equal(harness.info.some((line) => line.includes('reason=inactive')), true);

  harness.settings.active = true;
  const later = await runPreStep(harness, { turn: 1, step: pendingStep + 1, messages: input });
  assert.deepEqual(later.messages, input);
});

test('signal.aborted neither drops nor delivers; a later pre-step still can', async () => {
  const harness = makeHarness({ verdict: 'drifting' });
  const pendingStep = await seedPending(harness);
  const input = [userInput()];

  const aborted = await runPreStep(harness, {
    turn: 1,
    step: pendingStep + 1,
    messages: input,
    aborted: true,
  });
  assert.deepEqual(aborted.messages, input);
  assert.equal(harness.info.some((line) => line.includes('reminder delivered')), false);

  const delivered = await runPreStep(harness, { turn: 1, step: pendingStep + 3, messages: input });
  assert.equal(delivered.messages.length, 2, 'the slot survived the aborted pre-step and a few later steps');
});

test('the speaking budget drops a reminder but does not stop later checks', async () => {
  const harness = makeHarness({ verdict: 'drifting', settings: { maxPerSession: 0 } });
  harness.emitTurnStart(1);
  for (let step = 1; step <= 30; step += 1) harness.emitAssistant(step);
  await flush();
  assert.equal(harness.requests.length, 1, 'a zero speaking budget still watches');

  const first = await runPreStep(harness, { turn: 1, step: 31, messages: [userInput()] });
  assert.equal(first.messages.length, 1, 'budget-exhausted drops the reminder');
  assert.equal(harness.info.some((line) => line.includes('reason=budget-exhausted')), true);

  for (let step = 31; step <= 60; step += 1) harness.emitAssistant(step);
  await flush();
  assert.equal(harness.requests.length, 2, 'checks continue after the budget is spent');
});

test('a newer drifting verdict does not overwrite an existing pending reminder', async () => {
  const harness = makeHarness({ verdict: 'drifting' });
  const pendingStep = await seedPending(harness);
  for (let step = pendingStep + 1; step <= pendingStep + 30; step += 1) harness.emitAssistant(step);
  await flush();
  assert.equal(harness.requests.length, 2);
  assert.equal(harness.info.some((line) => line.includes('reason=already-pending')), true);

  const decision = await runPreStep(harness, { turn: 1, step: pendingStep + 1, messages: [userInput()] });
  assert.equal(decision.messages.length, 2, 'the earlier reminder is the one delivered');
});

test('an in-flight verdict is discarded when active is turned off before it lands', async () => {
  const harness = makeHarness({ defer: true, verdict: 'drifting' });
  harness.emitTurnStart(1);
  for (let step = 1; step <= 30; step += 1) harness.emitAssistant(step);
  await flush();
  assert.equal(harness.requests.length, 1);

  harness.settings.active = false;
  harness.release();
  await flush();

  const decision = await runPreStep(harness, { turn: 1, step: 31, messages: [userInput()] });
  assert.equal(decision.messages.length, 1, 'no reminder is queued');
});

test('a session that disappears before the microtask is skipped, not reviewed', async () => {
  const harness = makeHarness({ verdict: 'drifting' });
  harness.emitTurnStart(1);
  for (let step = 1; step <= 30; step += 1) harness.emitAssistant(step);
  harness.agents.delete(harness.session.id);
  await flush();

  assert.equal(harness.requests.length, 0);
  assert.equal(harness.info.some((line) => line.includes('reason=session-gone')), true);
});

test('a session disposed before the microtask is skipped, not reviewed', async () => {
  const harness = makeHarness({ verdict: 'drifting' });
  harness.emitTurnStart(1);
  for (let step = 1; step <= 30; step += 1) harness.emitAssistant(step);
  harness.emitOn('session/disposed', harness.session);
  await flush();

  assert.equal(harness.requests.length, 0);
  assert.equal(harness.info.some((line) => line.includes('reason=session-gone')), true);
});

test('a reviewer transport failure is logged by class, not by its message', async () => {
  const marker = 'ECONNREFUSED-SECRET';
  const harness = makeHarness({ verdict: 'aligned', fetchError: new Error(marker) });
  harness.emitTurnStart(1);
  for (let step = 1; step <= 30; step += 1) harness.emitAssistant(step);
  await flush();

  assert.equal(harness.requests.length, 1);
  const failure = harness.warn.find((line) => line.includes('class=network'));
  assert.ok(failure !== undefined);
  assert.equal(failure.includes(marker), false, 'the transport message is not logged');
});

test('deriveMessages throwing is contained as class=internal', async () => {
  const harness = makeHarness({ verdict: 'drifting' });
  harness.session.deriveMessages = () => { throw new Error('projection definition missing'); };
  harness.emitTurnStart(1);
  for (let step = 1; step <= 30; step += 1) harness.emitAssistant(step);
  await flush();

  assert.equal(harness.requests.length, 0);
  const internal = harness.warn.find((line) => line.includes('class=internal'));
  assert.ok(internal !== undefined, 'the failure is logged');
  assert.match(internal, /error=Error message=projection definition missing/);
});

test('an invalid live config pauses checks and resumes after the fix', async () => {
  const harness = makeHarness({ verdict: 'aligned', settings: { intervalModelCalls: 29 } });
  harness.emitTurnStart(1);
  for (let step = 1; step <= 30; step += 1) harness.emitAssistant(step);
  await flush();
  assert.equal(harness.requests.length, 0);
  assert.equal(harness.warn.filter((line) => line.includes('配置无效')).length, 1);

  harness.settings.intervalModelCalls = 30;
  harness.emitAssistant(31);
  await flush();
  assert.equal(harness.requests.length, 1, 'the next event re-checks the recovered interval');
});

test('a blank endpoint warns once and sends nothing until it is filled in', async () => {
  const harness = makeHarness({ verdict: 'aligned', settings: { baseURL: '' } });
  harness.emitTurnStart(1);
  for (let step = 1; step <= 30; step += 1) harness.emitAssistant(step);
  await flush();
  assert.equal(harness.requests.length, 0);
  assert.equal(harness.warn.filter((line) => line.includes('判定端点尚未配置')).length, 1);

  harness.settings.baseURL = 'http://reviewer.test/v1';
  harness.emitAssistant(31);
  await flush();
  assert.equal(harness.requests.length, 1);
});

test('subagent sessions are ignored by default and watched when switched on', async () => {
  const harness = makeHarness({ verdict: 'aligned', header: { origin: 'subagent' } });
  harness.emitTurnStart(1);
  for (let step = 1; step <= 30; step += 1) harness.emitAssistant(step);
  await flush();
  assert.equal(harness.requests.length, 0);

  harness.settings.includeSubagents = true;
  for (let step = 31; step <= 60; step += 1) harness.emitAssistant(step);
  await flush();
  assert.equal(harness.requests.length, 1);
});

test('followSessionModel switches the request model without changing the endpoint', async () => {
  const fixed = makeHarness({
    verdict: 'aligned',
    requestHeader: { config: { provider: 'p', model: 'session/model' } },
  });
  await seedPending(fixed, { count: 30 });
  assert.equal(fixed.requests[0].body.model, 'judge-model');

  const following = makeHarness({
    verdict: 'aligned',
    settings: { followSessionModel: true },
    requestHeader: { config: { provider: 'p', model: 'session/model' } },
  });
  await seedPending(following, { count: 30 });
  assert.equal(following.requests[0].body.model, 'session/model');
});

test('a session disposal aborts the in-flight judge request', async () => {
  const harness = makeHarness({ defer: true, verdict: 'drifting' });
  await seedPending(harness, { count: 30 });
  assert.equal(harness.requests.length, 1);
  assert.equal(harness.requests[0].init.signal.aborted, false);

  harness.emitOn('session/disposed', harness.session);
  assert.equal(harness.requests[0].init.signal.aborted, true, 'the in-flight request is aborted with the session');

  harness.release();
  await flush();
  const decision = await runPreStep(harness, { turn: 1, step: 31, messages: [] });
  assert.equal(decision.messages.length, 0, 'no reminder survives the disposed session');
});

test('disposed sessions drop their state', async () => {
  const harness = makeHarness({ verdict: 'aligned' });
  await seedPending(harness, { count: 30 });
  assert.equal(harness.requests.length, 1);

  harness.emitOn('session/disposed', harness.session);
  harness.emitAssistant(31, [text('new work')]);
  await flush();
  assert.equal(harness.requests.length, 1, 'the old count is gone');
  for (let step = 32; step <= 60; step += 1) harness.emitAssistant(step);
  await flush();
  assert.equal(harness.requests.length, 2, 'a fresh state starts counting from zero');
});

test('agent disposal drops the session state too', async () => {
  const harness = makeHarness({ verdict: 'aligned' });
  await seedPending(harness, { count: 30 });
  assert.equal(harness.requests.length, 1);

  harness.emitOn('agent/disposed', { agent: harness.agent });
  harness.emitAssistant(31, [text('new work')]);
  await flush();
  assert.equal(harness.requests.length, 1);
  for (let step = 32; step <= 60; step += 1) harness.emitAssistant(step);
  await flush();
  assert.equal(harness.requests.length, 2);
});

test('real SessionStore: 90 persisted assistant/message events trigger at 30/60/90', async () => {
  const root = new Context();
  new PersistedSessionDataService(root);
  await root.plugin(SessionStore);

  const info = [];
  const warn = [];
  const agents = new Map();
  const requests = [];
  const facade = {
    logger: { info: (line) => info.push(line), warn: (line) => warn.push(line) },
    on: (name, listener) => root.on(name, listener),
    effect: (register) => root.effect(register),
    agents: { get: (id) => agents.get(id) },
  };
  const fetchImpl = async (url, init) => {
    requests.push(JSON.parse(init.body));
    return new Response(JSON.stringify({
      choices: [{ message: { content: '{"verdict":"aligned"}' }, finish_reason: 'stop' }],
    }), { status: 200 });
  };
  apply(facade, {
    enabled: true,
    active: true,
    baseURL: 'http://reviewer.test/v1',
    apiKey: 'key',
    model: 'judge-model',
    intervalModelCalls: 30,
  }, { fetch: fetchImpl });

  // 0.3.0 起 SessionStore 的 create()/prepare(id) 已移除：先由 ctx.sessionData
  // 建数据，再 prepare → flush → enter → announce 发布到 Store。
  const data = await root.sessionData.create('real-session');
  const session = root.sessions.prepare(data, { mode: 'create' });
  await data.flush();
  root.sessions.enter(session);
  root.sessions.announce(session);
  agents.set(session.id, { id: session.id, session, status: 'running' });

  for (let step = 1; step <= 90; step += 1) {
    session.append('assistant/message', {
      turn: 1,
      step,
      message: {
        id: `real-m${step}`,
        role: 'assistant',
        source: { kind: 'model', provider: 'p', model: 'm' },
        content: [text(`真实消息 ${step}`)],
      },
      stream: [],
    }, { surfaceOp: 'append' });
    if (step % 30 === 0) await flush();
  }

  assert.equal(requests.length, 3);
  assert.equal(session.deriveMessages().length, 90);
  const requested = info.filter((line) => line.includes('review requested'));
  assert.equal(requested.length, 3);
  assert.match(requested[0], /modelCalls=30 seq=29/);
  assert.match(requested[1], /modelCalls=60 seq=59/);
  assert.match(requested[2], /modelCalls=90 seq=89/);
  // The last request really is the whole current projection.
  const last = requests[2].messages[1].content;
  assert.match(last, /\[#1 assistant\]\n\n〔text〕\n真实消息 1/);
  assert.match(last, /\[#90 assistant\]\n\n〔text〕\n真实消息 90/);
  assert.equal(warn.some((line) => line.includes('class=internal')), false);

  await root.fiber.dispose();
});
