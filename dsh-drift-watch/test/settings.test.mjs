/**
 * Config cases: the 14-field contract, live reads, and the values that pause
 * the watcher instead of throwing into the host.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULTS,
  LIVE_FIELDS,
  liveConfig,
  resolveConfig,
  reviewReady,
} from '../lib/settings.js';
import {
  DEFAULT_REVIEW_PROMPT,
  DEFAULT_REVIEW_REMINDER,
  REVIEW_CONTRACT,
  placeholdersOf,
  reviewSystem,
} from '../lib/digest.js';

test('the config has exactly the fourteen designed fields', () => {
  assert.deepEqual(Object.keys(DEFAULTS).sort(), [
    'active',
    'apiKey',
    'baseURL',
    'enabled',
    'followSessionModel',
    'includeSubagents',
    'includeToolResults',
    'intervalModelCalls',
    'maxPerSession',
    'maxTokens',
    'model',
    'reviewPrompt',
    'reviewReminder',
    'timeoutMs',
  ]);
  assert.deepEqual([...LIVE_FIELDS].sort(), Object.keys(DEFAULTS).filter((key) => key !== 'enabled').sort());
});

test('defaults resolve into the designed judge and cadence', () => {
  const config = resolveConfig(undefined);
  assert.equal(config.enabled, true);
  assert.equal(config.active, true);
  assert.equal(config.baseURL, 'http://192.168.155.44:8000/llm-router-buss/v1');
  assert.equal(config.model, 'sen/deepseek-flash');
  assert.equal(config.followSessionModel, false);
  assert.equal(config.maxTokens, 60_000);
  assert.equal(config.timeoutMs, 180_000);
  assert.equal(config.intervalModelCalls, 30);
  assert.equal(config.reviewPrompt, DEFAULT_REVIEW_PROMPT);
  assert.equal(config.reviewReminder, DEFAULT_REVIEW_REMINDER);
  assert.equal(config.includeToolResults, false);
  assert.equal(config.maxPerSession, 8);
  assert.equal(config.includeSubagents, false);
  assert.equal(reviewReady(config), true);
});

test('a live field is read through get() on every call', () => {
  const box = { value: 'first' };
  const raw = {
    baseURL: { get: () => box.value },
    model: 'plain-model',
    active: true,
  };
  assert.equal(liveConfig(raw).baseURL, 'first');
  box.value = 'second';
  assert.equal(liveConfig(raw).baseURL, 'second');
  assert.equal(liveConfig(raw).model, 'plain-model');
  assert.equal(liveConfig(raw).active, true);
});

test('the schema declares the same defaults and keeps enabled non-live', async () => {
  const { registerHostModules } = await import('./host-packages.mjs');
  registerHostModules();
  const { Config } = await import('../lib/index.js');
  const parsed = Config({});
  assert.deepEqual(Object.keys(parsed).sort(), Object.keys(DEFAULTS).sort());
  assert.equal(parsed.enabled, true);
  for (const key of LIVE_FIELDS) {
    assert.equal(parsed[key].get(), DEFAULTS[key], `${key} default differs`);
  }
  assert.throws(() => Config({ intervalModelCalls: 29 }), /intervalModelCalls/);
});

test('null means "use the default", matching the schema default behaviour', () => {
  const config = resolveConfig({
    model: null,
    intervalModelCalls: null,
    includeToolResults: null,
    reviewReminder: null,
    reviewPrompt: null,
  });
  assert.equal(config.model, DEFAULTS.model);
  assert.equal(config.intervalModelCalls, DEFAULTS.intervalModelCalls);
  assert.equal(config.includeToolResults, DEFAULTS.includeToolResults);
  assert.equal(config.reviewReminder, DEFAULTS.reviewReminder);
  assert.equal(config.reviewPrompt, DEFAULTS.reviewPrompt);
});

test('a non-object config is invalid, not silently treated as empty', () => {
  assert.throws(() => resolveConfig([]), /config 必须是对象/);
  assert.throws(() => resolveConfig('nope'), /config 必须是对象/);
  assert.equal(Array.isArray(liveConfig([])), true, 'a non-object survives liveConfig for validation');
  assert.equal(liveConfig('nope'), 'nope');
});

test('intervalModelCalls must be an integer of at least 30', () => {
  assert.equal(resolveConfig({ intervalModelCalls: 30 }).intervalModelCalls, 30);
  assert.equal(resolveConfig({ intervalModelCalls: 90 }).intervalModelCalls, 90);
  for (const value of [29, 0, -1, 30.5, '30', NaN]) {
    assert.throws(() => resolveConfig({ intervalModelCalls: value }), /intervalModelCalls/, `accepted ${value}`);
  }
});

test('numeric and boolean fields reject wrong shapes', () => {
  assert.throws(() => resolveConfig({ maxTokens: 0 }), /maxTokens/);
  assert.throws(() => resolveConfig({ maxTokens: 1.5 }), /maxTokens/);
  assert.throws(() => resolveConfig({ timeoutMs: 0 }), /timeoutMs/);
  assert.throws(() => resolveConfig({ timeoutMs: 2_147_483_648 }), /timeoutMs/);
  assert.throws(() => resolveConfig({ maxPerSession: -1 }), /maxPerSession/);
  assert.equal(resolveConfig({ maxPerSession: 0 }).maxPerSession, 0, 'a zero budget still permits checks');
  assert.throws(() => resolveConfig({ active: 'yes' }), /active/);
  assert.throws(() => resolveConfig({ includeSubagents: 1 }), /includeSubagents/);
  assert.throws(() => resolveConfig({ baseURL: 1 }), /baseURL/);
});

test('a blank endpoint is valid and means "do not review"', () => {
  const config = resolveConfig({ baseURL: '' });
  assert.equal(reviewReady(config), false);
  assert.equal(reviewReady(resolveConfig({ model: '' })), false);
});

test('a blank reminder restores the fixed wording; placeholders are refused', () => {
  assert.equal(resolveConfig({ reviewReminder: '   ' }).reviewReminder, DEFAULT_REVIEW_REMINDER);
  assert.throws(() => resolveConfig({ reviewReminder: '{{reason}}' }), /不接受占位符/);
  assert.throws(() => resolveConfig({ reviewReminder: '请看 {{nextStep}}' }), /\{\{nextStep\}\}/);
  assert.deepEqual(placeholdersOf(DEFAULT_REVIEW_REMINDER), []);
});

test('a blank prompt restores the shipped criteria', () => {
  assert.equal(resolveConfig({ reviewPrompt: '  \n ' }).reviewPrompt, DEFAULT_REVIEW_PROMPT);
  assert.equal(resolveConfig({ reviewPrompt: '只看推进' }).reviewPrompt, '只看推进');
});

test('the default reminder is fixed text with no counts or evidence', () => {
  assert.equal(
    DEFAULT_REVIEW_REMINDER,
    '<system-reminder>\n【系统提示】已偏离目标：你在同一个问题上来回打转，没有实质推进。回到目标上继续。\n</system-reminder>',
  );
  assert.equal(/\d/.test(DEFAULT_REVIEW_REMINDER), false);
  assert.equal(DEFAULT_REVIEW_REMINDER.includes('轮'), false);
  assert.ok(DEFAULT_REVIEW_REMINDER.length < 120);
});

test('the criteria cover the six design points and the contract is appended by code', () => {
  for (const phrase of [
    '从会话头到当前',
    '全部模型可见消息',
    '不是“最近一段过程”',
    '同一类动作上反复、没有实质推进',
    'aligned',
    '正当的打磨',
    'drifting',
    '重复读同一文件',
    'unclear',
  ]) {
    assert.equal(DEFAULT_REVIEW_PROMPT.includes(phrase), true, `missing ${phrase}`);
  }
  const system = reviewSystem('自定义准则');
  assert.match(system, /^自定义准则\n\n输出契约：/);
  assert.equal(system.includes(REVIEW_CONTRACT), true);
  assert.match(REVIEW_CONTRACT, /只输出一行 JSON/);
  assert.match(REVIEW_CONTRACT, /aligned\|drifting\|unclear/);
  assert.match(REVIEW_CONTRACT, /不得输出 reason、suggested_next/);
  assert.match(REVIEW_CONTRACT, /不得索要更多上下文或更多输入/);
  assert.equal(reviewSystem(''), REVIEW_CONTRACT);
});
