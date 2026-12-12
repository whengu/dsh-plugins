/**
 * The plugin's configuration contract: defaults, live (volatile) reads, and
 * validation.
 *
 * `index.js` imports `@deepseek-ai/schemastery` for the Loader/plugins-page
 * schema, and that bare specifier only resolves inside a dsh installation.
 * Everything here is plain JavaScript over the config object, so tests and the
 * browser half can reason about the same rules without a host.
 *
 * There are exactly fourteen fields. A live field is declared `.volatile()`, so
 * at runtime it arrives as a reference whose `get()` answers the current value;
 * reading it once at activation would make a saved form value invisible.
 *
 * Invalid configuration is not thrown at the host: the caller pauses checks and
 * delivery, logs one warning, and resumes automatically once the values are
 * valid again. `intervalModelCalls < 30` is invalid by design (the schema also
 * refuses it), and no character-budget or window key exists.
 *
 * @module dsh-drift-watch/settings
 */

import { DEFAULT_REVIEW_PROMPT, DEFAULT_REVIEW_REMINDER, placeholdersOf } from './digest.js';

/** `AbortSignal.timeout` accepts at most this many milliseconds. */
export const TIMEOUT_MAX = 2_147_483_647;

/**
 * Every supported value. `Config` (the schema in `index.js`) declares the same
 * defaults so a partially written profile row and a schema-validated row agree.
 */
export const DEFAULTS = Object.freeze({
  enabled: true,
  /** Live kill switch: false stops scheduling and delivery without a reload. */
  active: true,
  // Correction-judge endpoint. The judge is a dedicated model, not whatever the
  // session happens to be running.
  baseURL: 'http://192.168.155.44:8000/llm-router-buss/v1',
  apiKey: '',
  model: 'sen/deepseek-flash',
  /**
   * Follow the model the session's own request header names instead of the
   * configured dedicated judge. Off by default; the endpoint and key stay
   * configured either way.
   */
  followSessionModel: false,
  /**
   * Output budget for the judge. It is a reasoning model: thinking and the
   * verdict share this budget, so a small number truncates the answer away.
   */
  maxTokens: 60_000,
  /** How long one judge call may take. */
  timeoutMs: 180_000,
  /** Check once per this many persisted `assistant/message` events; minimum 30. */
  intervalModelCalls: 30,
  /** The configurable criteria half; the JSON contract is appended by code. */
  reviewPrompt: DEFAULT_REVIEW_PROMPT,
  /** Fixed reminder text; placeholders are refused. */
  reviewReminder: DEFAULT_REVIEW_REMINDER,
  /**
   * The only content-erasure switch. Tool-role messages are erased whole by
   * default; everything else is always sent verbatim.
   */
  includeToolResults: false,
  /** How many times this plugin may speak per session; checks continue after it is spent. */
  maxPerSession: 8,
  /** Whether to also watch sessions whose header origin is `subagent`. */
  includeSubagents: false,
});

/** Fields the plugins page may edit, i.e. exactly the fields declared volatile. */
export const LIVE_FIELDS = Object.freeze([
  'active',
  'baseURL',
  'apiKey',
  'model',
  'followSessionModel',
  'maxTokens',
  'timeoutMs',
  'intervalModelCalls',
  'reviewPrompt',
  'reviewReminder',
  'includeToolResults',
  'maxPerSession',
  'includeSubagents',
]);

/** Throw with the plugin's prefix so a bad config is obvious in the startup log. */
function fail(message) {
  throw new Error(`drift-watch: ${message}`);
}

/**
 * Resolve the current value of every live field.
 *
 * A `volatile()` field arrives as a reference whose `get()` answers the live
 * value; a plain field and a hand-built object in tests arrive as values. Both
 * shapes are accepted here rather than `.get()` being called blindly.
 *
 * @param {Record<string, any> | undefined} config
 * @returns {Record<string, unknown>}
 */
export function liveConfig(config) {
  const raw = config ?? {};
  // A non-object cannot be a config section; return it untouched so
  // `resolveConfig` reports the type error instead of a spread turning an
  // array or string into a plausible-looking empty object.
  if (typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const resolved = { ...raw };
  for (const key of LIVE_FIELDS) {
    const field = raw[key];
    if (field !== null && typeof field === 'object' && typeof field.get === 'function') {
      resolved[key] = field.get();
    }
  }
  return resolved;
}

/**
 * The raw value for one key, or the shipped default when it is absent or null.
 *
 * The schema's `.default()` treats a null entry as missing, so a YAML line
 * written as `model:` resolves to the default rather than failing. An empty
 * string is a real value: for `baseURL`/`model` it means "do not review".
 */
function rawOr(source, key) {
  const value = source[key];
  return value === undefined || value === null ? DEFAULTS[key] : value;
}

function readBoolean(source, key) {
  const value = rawOr(source, key);
  if (typeof value !== 'boolean') fail(`\`${key}\` 必须是布尔值`);
  return value;
}

function readString(source, key) {
  const value = rawOr(source, key);
  if (typeof value !== 'string') fail(`\`${key}\` 必须是字符串`);
  return value;
}

function readInteger(source, key, minimum) {
  const value = rawOr(source, key);
  if (typeof value !== 'number' || Number.isSafeInteger(value) === false || value < minimum) {
    fail(`\`${key}\` 必须是 ≥${minimum} 的整数`);
  }
  return value;
}

/**
 * The reminder is fixed text: blank restores the shipped wording, and any
 * `{{name}}` placeholder is invalid because the runtime no longer fills one.
 */
function readReminder(source) {
  const value = readString(source, 'reviewReminder');
  if (value.trim().length === 0) return DEFAULTS.reviewReminder;
  const placeholders = placeholdersOf(value);
  if (placeholders.length > 0) {
    fail(`\`reviewReminder\` 不接受占位符（发现 ${placeholders.map((name) => `{{${name}}}`).join('、')}）`);
  }
  return value;
}

/**
 * Whether the judge endpoint is usable.
 *
 * Deliberately not fatal: a bundle installed without a model still loads, and
 * the plugins page is where the endpoint gets filled in. A blank `baseURL` or
 * `model` means "do not review", even while following the session model.
 *
 * @param {Record<string, any>} config resolved config
 * @returns {boolean}
 */
export function reviewReady(config) {
  return typeof config.baseURL === 'string' && config.baseURL.trim().length > 0
    && typeof config.model === 'string' && config.model.trim().length > 0;
}

/**
 * Validate and freeze the config.
 *
 * @param {Record<string, unknown> | undefined} raw a config object, live or plain
 * @returns {Readonly<Record<string, any>>}
 * @throws {Error} on any invalid value
 */
export function resolveConfig(raw) {
  const source = raw ?? {};
  if (source === null || typeof source !== 'object' || Array.isArray(source)) fail('config 必须是对象');

  const config = {
    enabled: readBoolean(source, 'enabled'),
    active: readBoolean(source, 'active'),
    baseURL: readString(source, 'baseURL'),
    apiKey: readString(source, 'apiKey'),
    model: readString(source, 'model'),
    followSessionModel: readBoolean(source, 'followSessionModel'),
    maxTokens: readInteger(source, 'maxTokens', 1),
    timeoutMs: readInteger(source, 'timeoutMs', 1),
    intervalModelCalls: readInteger(source, 'intervalModelCalls', 30),
    reviewPrompt: readString(source, 'reviewPrompt'),
    reviewReminder: readReminder(source),
    includeToolResults: readBoolean(source, 'includeToolResults'),
    maxPerSession: readInteger(source, 'maxPerSession', 0),
    includeSubagents: readBoolean(source, 'includeSubagents'),
  };

  if (config.reviewPrompt.trim().length === 0) config.reviewPrompt = DEFAULTS.reviewPrompt;
  // Node's AbortSignal.timeout refuses larger delays; pausing here is clearer
  // than letting every review die as an internal error.
  if (config.timeoutMs > TIMEOUT_MAX) fail(`\`timeoutMs\` 不能大于 ${TIMEOUT_MAX}`);
  return Object.freeze(config);
}
