/**
 * Browser-half contract test: registration wiring, the thirteen live fields and
 * the form model.
 *
 * `lib/client.js` cannot be rendered here (no DOM, no React), so this pins what
 * fails silently in production: a wrong slot/key/locale, a form that offers
 * fields the Host does not accept (or refuses values it accepts), leftover v0.5
 * placeholder/window vocabulary, and a locale pair whose keys drift apart.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { LIVE_FIELDS, TIMEOUT_MAX, resolveConfig } from '../lib/settings.js';

const source = readFileSync(fileURLToPath(new URL('../lib/client.js', import.meta.url)), 'utf8');
const pkg = JSON.parse(readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8'));
const patch = readFileSync(fileURLToPath(new URL('../cordis.patch.yml', import.meta.url)), 'utf8');
const localeOf = (name) => JSON.parse(readFileSync(fileURLToPath(new URL(`../locale/${name}.json`, import.meta.url)), 'utf8'));

/** Cross-realm values: the bundle runs in a vm context, so assert on plain JSON. */
const plain = (value) => JSON.parse(JSON.stringify(value));

/** A fully populated accepted section: the live half of the fourteen-field config. */
const SECTION = {
  active: true,
  baseURL: 'http://192.168.155.44:8000/llm-router-buss/v1',
  // The Host never echoes the stored secret.
  apiKey: undefined,
  model: 'sen/deepseek-flash',
  followSessionModel: false,
  maxTokens: 60_000,
  timeoutMs: 180_000,
  intervalModelCalls: 30,
  reviewPrompt: '判断主模型是否在同一类动作上反复、没有实质推进。',
  reviewReminder: '<system-reminder>\n【系统提示】已偏离目标：回到目标上继续。\n</system-reminder>',
  includeToolResults: false,
  maxPerSession: 8,
  includeSubagents: false,
};

function loadBundle() {
  let bundle = null;
  const window = { __ModuleLoader__: { load(definition) { bundle = definition; } } };
  vm.runInNewContext(source, { window });
  const localeCalls = [];
  const slotCalls = [];
  const injected = [];
  const ctx = {
    effect(register) { return register(); },
    locale: { register(ns, dictionaries) { localeCalls.push({ ns, dictionaries }); return () => {}; } },
    slots: {
      inject(name, contribute) { injected.push(name); contribute(); },
      register(options, component) { slotCalls.push({ options, component }); return () => {}; },
    },
  };
  const exports = bundle.factory((specifier) => {
    assert.equal(specifier, 'react', 'the browser half must require nothing else');
    return { createElement: () => null, Fragment: 'Fragment' };
  });
  return { bundle, exports, ctx, localeCalls, slotCalls, injected };
}

/** One edit against `SECTION`, returned as plain ops or an `invalid` marker. */
function edit(exports, path, value) {
  const draft = exports.form.draftOf(SECTION);
  draft[path] = value;
  return plain(exports.form.editsOf(draft, SECTION));
}

test('bundle and slot wiring match the package row', () => {
  const { bundle, exports, ctx, localeCalls, slotCalls, injected } = loadBundle();
  assert.equal(bundle.id, pkg.name);
  assert.deepEqual([...exports.inject], ['slots', 'locale']);
  exports.apply(ctx);
  assert.deepEqual(injected, ['plugins.row.config']);
  assert.equal(localeCalls.length, 1);
  assert.equal(slotCalls.length, 1);
  const rowId = [...patch.matchAll(/^\s*- id:\s*(\S+)\s*$/gm)].map((match) => match[1])[0];
  assert.equal(slotCalls[0].options.key, `${pkg.name}#${rowId}`);
  assert.equal(slotCalls[0].options.name, 'plugins.row.config');
  assert.equal(slotCalls[0].options.locale, localeCalls[0].ns);
});

test('the page offers exactly the live fields of the fourteen-field config', () => {
  const { exports } = loadBundle();
  const paths = [...exports.form.GROUPS.flatMap((group) => group.fields.map((field) => field.path))].sort();
  assert.deepEqual(paths, [...LIVE_FIELDS].sort());
  assert.equal(paths.length, 13, 'enabled is the non-live activation gate and is not on the page');
  assert.equal(paths.includes('enabled'), false);
});

test('both dictionaries carry the same keys, and the locale files agree', () => {
  const { exports } = loadBundle();
  const { zh, en } = exports.form.DICTIONARIES;
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort());
  assert.deepEqual(Object.keys(localeOf('zh')).sort(), Object.keys(localeOf('en')).sort());
  for (const locale of ['zh', 'en']) {
    const parsed = localeOf(locale);
    assert.deepEqual(Object.keys(parsed.meta).sort(), ['description', 'title']);
  }
});

test('every group, label and hint exists in both dictionaries', () => {
  const { exports } = loadBundle();
  const { zh, en } = exports.form.DICTIONARIES;
  const keys = new Set();
  for (const group of exports.form.GROUPS) {
    keys.add(group.key);
    for (const field of group.fields) {
      keys.add(field.label);
      if (field.hint !== undefined) keys.add(field.hint);
    }
  }
  for (const key of keys) {
    assert.equal(typeof zh[key], 'string', `zh misses ${key}`);
    assert.equal(typeof en[key], 'string', `en misses ${key}`);
  }
});

test('the page copy carries v0.6 semantics, not v0.5 windows or placeholders', () => {
  const { exports } = loadBundle();
  const { zh, en } = exports.form.DICTIONARIES;
  for (const [key, value] of Object.entries(zh)) {
    assert.equal(value.includes('可用占位符'), false, `zh ${key} still advertises placeholders`);
    assert.equal(value.includes('窗口'), false, `zh ${key} still talks about a window`);
    assert.equal(value.includes('回看'), false, `zh ${key} still talks about looking back`);
    assert.equal(value.includes('步骤'), false, `zh ${key} still counts steps`);
    assert.equal(value.includes('复盘'), false, `zh ${key} still says 复盘`);
  }
  for (const [key, value] of Object.entries(en)) {
    assert.equal(value.includes('Placeholders:'), false, `en ${key} still advertises placeholders`);
    assert.equal(value.toLowerCase().includes('window'), false, `en ${key} still talks about a window`);
    assert.equal(/\bsteps?\b/.test(value), false, `en ${key} still counts steps`);
    assert.equal(value.toLowerCase().includes('retrospective'), false, `en ${key} still says retrospective`);
  }
});

test('the meta description states the v0.6 contract in both locales', () => {
  const zh = localeOf('zh').meta.description;
  const en = localeOf('en').meta.description;
  for (const phrase of ['不保存任何会话内容', 'Session.deriveMessages()', '≥30', '整条擦除', '不截断', '固定文案']) {
    assert.equal(zh.includes(phrase), true, `zh meta.description misses ${phrase}`);
  }
  for (const phrase of ['stores no session content', 'Session.deriveMessages()', '≥30', 'erased whole', 'no truncation', 'fixed reminder']) {
    assert.equal(en.includes(phrase), true, `en meta.description misses ${phrase}`);
  }
});

test('a draft round-trips a fully populated section without edits', () => {
  const { exports } = loadBundle();
  assert.deepEqual(plain(exports.form.editsOf(exports.form.draftOf(SECTION), SECTION).ops), []);
});

test('only changed paths are written, and blanks keep the stored value', () => {
  const { exports } = loadBundle();
  const section = {
    baseURL: 'http://a/v1',
    model: 'judge',
    intervalModelCalls: 30,
    reviewReminder: 'fixed',
    maxPerSession: 8,
    active: true,
    apiKey: undefined,
  };
  const draft = exports.form.draftOf(section);
  draft.intervalModelCalls = '90';
  draft.maxPerSession = '0';
  draft.reviewReminder = 'new';
  draft.apiKey = 'fresh';
  draft.timeoutMs = ''; // blank keeps the accepted (absent) value
  // Field order is the page's reading order: judge, cadence, erasure, budget.
  assert.deepEqual(plain(exports.form.editsOf(draft, section).ops), [
    { op: 'set', path: ['apiKey'], value: 'fresh' },
    { op: 'set', path: ['intervalModelCalls'], value: 90 },
    { op: 'set', path: ['reviewReminder'], value: 'new' },
    { op: 'set', path: ['maxPerSession'], value: 0 },
  ]);
});

test('intervalModelCalls follows the schema floor of 30', () => {
  const { exports } = loadBundle();
  for (const value of ['29', '0', '-1', '30.5', 'abc']) {
    assert.equal(edit(exports, 'intervalModelCalls', value).invalid, 'invalid.number', `accepted ${value}`);
  }
  assert.deepEqual(edit(exports, 'intervalModelCalls', '30').ops, [], '30 is the shipped default');
  assert.deepEqual(edit(exports, 'intervalModelCalls', '90').ops, [
    { op: 'set', path: ['intervalModelCalls'], value: 90 },
  ]);
  const field = exports.form.FIELDS.find((entry) => entry.path === 'intervalModelCalls');
  assert.equal(field.min, 30);
  assert.equal(field.max, undefined);
});

test('maxPerSession=0 is legal, matching the schema minimum', () => {
  const { exports } = loadBundle();
  const section = { ...SECTION, maxPerSession: 8 };
  const draft = exports.form.draftOf(section);
  draft.maxPerSession = '0';
  assert.deepEqual(plain(exports.form.editsOf(draft, section)), {
    ops: [{ op: 'set', path: ['maxPerSession'], value: 0 }],
  });
  // A section already at 0 round-trips without a write.
  assert.deepEqual(plain(exports.form.editsOf(exports.form.draftOf({ ...SECTION, maxPerSession: 0 }), { ...SECTION, maxPerSession: 0 }).ops), []);
  assert.equal(edit(exports, 'maxPerSession', '-1').invalid, 'invalid.number');
  const field = exports.form.FIELDS.find((entry) => entry.path === 'maxPerSession');
  assert.equal(field.min, 0);
});

test('maxTokens is unbounded and timeoutMs stops at the Host ceiling', () => {
  const { exports } = loadBundle();
  assert.equal(edit(exports, 'maxTokens', '0').invalid, 'invalid.number');
  assert.deepEqual(edit(exports, 'maxTokens', '1').ops, [
    { op: 'set', path: ['maxTokens'], value: 1 },
  ]);
  // The schema declares no upper bound for maxTokens; the page must not invent one.
  assert.deepEqual(edit(exports, 'maxTokens', '999999999').ops, [
    { op: 'set', path: ['maxTokens'], value: 999_999_999 },
  ]);
  assert.equal(edit(exports, 'timeoutMs', '0').invalid, 'invalid.number');
  assert.equal(edit(exports, 'timeoutMs', String(TIMEOUT_MAX + 1)).invalid, 'invalid.number');
  assert.deepEqual(edit(exports, 'timeoutMs', String(TIMEOUT_MAX)).ops, [
    { op: 'set', path: ['timeoutMs'], value: TIMEOUT_MAX },
  ]);
  const maxTokens = exports.form.FIELDS.find((entry) => entry.path === 'maxTokens');
  const timeoutMs = exports.form.FIELDS.find((entry) => entry.path === 'timeoutMs');
  assert.equal(maxTokens.min, 1);
  assert.equal(maxTokens.max, undefined);
  assert.equal(timeoutMs.min, 1);
  assert.equal(timeoutMs.max, TIMEOUT_MAX);
});

test('every field type used by the page has a control mapping', () => {
  const { exports } = loadBundle();
  for (const field of exports.form.FIELDS) {
    assert.equal(
      typeof exports.form.TYPE_TO_CONTROL[field.type],
      'string',
      `field ${field.path} uses type ${field.type} with no control mapping`,
    );
  }
  // The renderer falls back to a text box; the fallback is documented here so a
  // new type without a mapping is caught by the loop above, not by a silent UI.
  assert.equal(exports.form.controlTypeOf({ type: 'not-a-type' }), 'text');
});

test('the reminder is fixed text: the page refuses {{name}} before saving', () => {
  const { exports } = loadBundle();
  for (const field of exports.form.FIELDS) {
    assert.equal(field.placeholders, undefined, `${field.path} still declares placeholder names`);
  }
  assert.equal('REVIEW_PLACEHOLDERS' in exports.form, false);
  assert.equal('placeholdersOf' in exports.form, false);

  for (const [template, name] of [['请 {{reason}} 回到目标', 'reason'], ['请 {{who}} 回到目标', 'who']]) {
    const refused = edit(exports, 'reviewReminder', template);
    assert.deepEqual(refused.ops, [], `${template} must not be written`);
    assert.equal(refused.invalid, 'invalid.placeholder');
    assert.equal(refused.params.names.includes(name), true);
    // The Host runtime refuses the same text; the page must not persist a value
    // that would make resolveConfig pause every correction check after a save.
    assert.throws(() => resolveConfig({ reviewReminder: template }), /不接受占位符/);
  }

  // A fixed reminder with no template is still accepted.
  assert.deepEqual(edit(exports, 'reviewReminder', '固定文案，没有模板').ops, [
    { op: 'set', path: ['reviewReminder'], value: '固定文案，没有模板' },
  ]);
});
