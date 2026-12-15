import test from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { LruCache } from "../lib/cache.js";
import { readImageFile } from "../lib/image.js";
import { registerHostModules } from "./host-packages.mjs";

// `lib/index.js` imports `@deepseek-ai/schemastery` and `@deepseek-ai/dsh-tools`,
// which dsh supplies at runtime and this package does not depend on. A clean
// checkout has no node_modules, so alias those two specifiers to the installed
// dsh first (see test/host-packages.mjs) and only then load the plugin.
registerHostModules();
const {
  apply,
  Config,
  createReader,
  DEFAULTS,
  LIVE_FIELDS,
  MAX_QUESTION_CHARS,
  normalizeConfig,
  registerReadImg,
  TOOL_NAME,
} = await import("../lib/index.js");

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

/** Escape a literal string for use inside a RegExp (native paths contain `\`). */
function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Fake cordis context that records registered tools and their options. */
function fakeCtx() {
  const registered = [];
  const registeredOptions = [];
  const ctx = {
    tools: {
      register: (definition, options) => {
        registered.push(definition);
        registeredOptions.push(options);
      },
    },
    inject(deps, callback) {
      if (deps.includes("tools")) callback(ctx);
    },
  };
  return { ctx, registered, registeredOptions };
}

/** Config normalized once, so the reader sees the same shape as in production. */
function config(overrides = {}) {
  return normalizeConfig({ ...DEFAULTS, apiKey: "k-123", ...overrides });
}

function stubFetch(reply = { choices: [{ message: { content: "a red square" } }] }) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(reply), { status: 200 });
  };
  return { impl, calls };
}

test("normalizeConfig: fills defaults and keeps explicit values", () => {
  const normalized = normalizeConfig(undefined);
  assert.equal(normalized.baseURL, DEFAULTS.baseURL);
  assert.equal(normalized.model, DEFAULTS.model);
  assert.equal(normalized.enabled, true);
  assert.equal(normalized.maxTokens, 20_000);
  assert.equal(normalized.thinking, false);
  assert.equal("hideTools" in normalized, false, "the hide-list config is gone (scope rule 2026-12-15)");

  const custom = normalizeConfig({ model: "x/vision", maxTokens: 99, enabled: false, thinking: true });
  assert.equal(custom.model, "x/vision");
  assert.equal(custom.maxTokens, 99);
  assert.equal(custom.enabled, false);
  assert.equal(custom.thinking, true);
});

test("normalizeConfig: rejects unusable numbers and blank required strings", () => {
  assert.throws(() => normalizeConfig({ maxTokens: 0 }), /maxTokens 必须是 1–1000000 之间的整数/);
  assert.throws(() => normalizeConfig({ timeoutMs: -1 }), /timeoutMs 必须是 1–1800000 之间的整数/);
  assert.throws(() => normalizeConfig({ maxImageBytes: Number.NaN }), /maxImageBytes 必须是 1–100000000 之间的整数/);
  assert.throws(() => normalizeConfig({ model: "  " }), /model 不能为空/);
  assert.throws(() => normalizeConfig({ baseURL: "" }), /baseURL 不能为空/);
});

test("normalizeConfig: null means unset, fractions and absurd sizes are refused", () => {
  const normalized = normalizeConfig({ model: null, maxTokens: null, baseURL: null });
  assert.equal(normalized.model, DEFAULTS.model, "null must fall back to the default, not become the literal string \"null\"");
  assert.equal(normalized.maxTokens, DEFAULTS.maxTokens);
  assert.equal(normalized.baseURL, DEFAULTS.baseURL);
  assert.throws(() => normalizeConfig({ maxTokens: 20.5 }), /maxTokens 必须是/);
  assert.throws(() => normalizeConfig({ timeoutMs: 1e12 }), /timeoutMs 必须是/);
  assert.throws(() => normalizeConfig({ maxImageBytes: 1e10 }), /maxImageBytes 必须是/);
});

test("apply: registers exactly one tool with the declared name and schema", () => {
  const { ctx, registered } = fakeCtx();
  apply(ctx, config());
  assert.equal(registered.length, 1);
  const tool = registered[0];
  assert.equal(tool.name, TOOL_NAME);
  assert.equal(tool.parameters.required.includes("path"), true);
  assert.equal(tool.parameters.properties.question.type, "string");
  assert.deepEqual(tool.output.schema, { type: "string" });
});

test("apply: registers nothing when disabled", () => {
  const { ctx, registered } = fakeCtx();
  apply(ctx, config({ enabled: false }));
  assert.equal(registered.length, 0);
});

test("Config: exactly the form-editable fields are volatile", () => {
  // Volatility is what puts a field in the plugins-page form and what hands
  // `apply` a reference; a field that drifts out of this set is silently no
  // longer editable, or silently an activation-time value again.
  const volatile = Object.entries(Config.dict)
    .filter(([, field]) => field.meta?.volatile === true)
    .map(([key]) => key);
  assert.deepEqual(volatile.sort(), [...LIVE_FIELDS].sort());
  assert.equal(Config.dict.apiKey.meta.role, "secret", "the key must stay redacted in form responses");
  assert.equal(Config.dict.enabled.meta?.volatile, undefined, "enabled decides registration, so it cannot be live");
  assert.equal(Config.dict.timeoutMs.meta?.volatile, undefined, "timeoutMs is fixed when the tool is defined");
});

test("Config: a bad maxTokens is refused at save time, not at call time", () => {
  assert.throws(() => Config({ maxTokens: 0 }), /expected number >= 1/);
  assert.throws(() => Config({ maxTokens: 1.5 }), /multiple of 1|expected number/);
  assert.doesNotThrow(() => Config({ maxTokens: 1 }));
});

test("apply: volatile fields are read per request, so a saved form value reaches the next call", async () => {
  // The row arrives with references, the way the Loader hands over `volatile()`
  // fields — not the plain object the other tests pass.
  const { ctx, registered } = fakeCtx();
  const live = {
    baseURL: "http://one.example/v1",
    model: "m/one",
    apiKey: "k-one",
    maxTokens: 1_000,
  };
  apply(
    ctx,
    Object.fromEntries(Object.entries(live).map(([key, value]) => [key, { get: () => live[key] }])),
  );
  const tool = registered[0];

  const { impl, calls } = stubFetch();
  const original = globalThis.fetch;
  globalThis.fetch = impl;
  try {
    await tool.execute({ path: "https://example.com/a.png" }, {});

    // Stands in for a write accepted on the plugins page: the references now
    // answer the new values, and nothing re-activates the row.
    Object.assign(live, {
      baseURL: "http://two.example/v1",
      model: "m/two",
      apiKey: "k-two",
      maxTokens: 2_000,
    });
    await tool.execute({ path: "https://example.com/b.png" }, {});
  } finally {
    globalThis.fetch = original;
  }

  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, "http://one.example/v1/chat/completions");
  assert.equal(calls[1].url, "http://two.example/v1/chat/completions");
  const body = JSON.parse(calls[1].init.body);
  assert.equal(body.model, "m/two");
  assert.equal(body.max_tokens, 2_000);
  assert.equal(calls[1].init.headers.Authorization, "Bearer k-two");
});

test("reader: a changed model is not served from the previous answer cache", async () => {
  const { impl, calls } = stubFetch();
  let model = "m/one";
  const read = createReader({
    getConfig: () => normalizeConfig({ ...DEFAULTS, apiKey: "k-1", model }),
    cache: new LruCache(4),
    fetchImpl: impl,
    readFileImpl: async () => ({ bytes: PNG, mime: "image/png" }),
  });

  await read({ path: "/a.png" }, {});
  // Stands in for a model saved on the plugins page: same image, same question.
  model = "m/two";
  await read({ path: "/a.png" }, {});

  assert.equal(calls.length, 2, "a different model must not answer from the previous model's entry");
  assert.equal(JSON.parse(calls[1].init.body).model, "m/two");
});

test("reader: reads a file, appends the resolved path, and caches by content", async () => {
  const { impl, calls } = stubFetch();
  const read = createReader({
    getConfig: () => config(),
    cache: new LruCache(4),
    fetchImpl: impl,
    readFileImpl: async () => ({ bytes: PNG, mime: "image/png" }),
  });

  // Native absolute path, so the expectation holds on Windows and POSIX alike.
  const cwd = resolve(tmpdir(), "read-img-plugin-cwd");
  const resolved = resolve(cwd, "shots", "a.png");
  const exec = { agent: { session: { header: { cwd } } } };

  const first = await read({ path: "shots/a.png" }, exec);
  assert.match(first, /a red square/);
  assert.match(first, new RegExp(`\\(image: ${escapeRegExp(resolved)}\\)`));
  assert.equal(calls.length, 1);

  const second = await read({ path: "shots/a.png" }, exec);
  assert.equal(second, first);
  assert.equal(calls.length, 1, "second read must be served from cache");
});

test("reader: truncates an over-long question and says so in the sent text", async () => {
  const { impl, calls } = stubFetch();
  const read = createReader({
    getConfig: () => config(),
    cache: new LruCache(4),
    fetchImpl: impl,
    readFileImpl: async () => ({ bytes: PNG, mime: "image/png" }),
  });
  await read({ path: "/a.png", question: "q".repeat(MAX_QUESTION_CHARS + 50) }, {});
  const sent = JSON.parse(calls[0].init.body).messages[0].content[0].text;
  assert.ok(sent.startsWith("q".repeat(MAX_QUESTION_CHARS)), "the head survives intact");
  assert.match(sent, /已截断/, "the dropped tail must be announced, not silent");
});

test("reader: concurrent identical calls share one endpoint request", async () => {
  const { impl, calls } = stubFetch();
  const read = createReader({
    getConfig: () => config(),
    cache: new LruCache(4),
    fetchImpl: impl,
    readFileImpl: async () => ({ bytes: PNG, mime: "image/png" }),
  });
  const [a, b] = await Promise.all([
    read({ path: "/a.png", question: "what?" }, {}),
    read({ path: "/a.png", question: "what?" }, {}),
  ]);
  assert.equal(a, b);
  assert.equal(calls.length, 1, "the second identical call must join the in-flight request, not pay for another");
});

test("reader: http(s) targets are passed through without reading a file", async () => {
  const { impl, calls } = stubFetch();
  const read = createReader({
    getConfig: () => config(),
    cache: new LruCache(4),
    fetchImpl: impl,
    readFileImpl: async () => {
      throw new Error("must not read a local file");
    },
  });
  const answer = await read({ path: "https://example.com/a.png", question: "what?" }, {});
  assert.equal(answer, "a red square");
  assert.equal(JSON.parse(calls[0].init.body).messages[0].content[1].image_url.url, "https://example.com/a.png");
});

test("reader: missing files fail before any request is made", async () => {
  const { impl, calls } = stubFetch();
  const read = createReader({
    getConfig: () => config(),
    cache: new LruCache(4),
    fetchImpl: impl,
  });
  await assert.rejects(read({ path: "/definitely/not/here.png" }, {}), /文件不存在或不可读/);
  assert.equal(calls.length, 0);
});

test("reader: real fixture round-trips through readImageFile", async () => {
  const read = createReader({
    getConfig: () => config(),
    cache: new LruCache(4),
    fetchImpl: stubFetch().impl,
  });
  const fixture = fileURLToPath(new URL("./fixtures/red-square.png", import.meta.url));
  const answer = await read({ path: fixture }, {});
  assert.match(answer, /a red square/);
  assert.match(answer, new RegExp(`\\(image: ${escapeRegExp(fixture)}\\)`));

  // The fixture must really be a PNG, so this also covers mime sniffing.
  const direct = await readImageFile(fixture, 1024 * 1024);
  assert.equal(direct.mime, "image/png");
});

test("reader: a cache hit still reports the path the caller asked for", async () => {
  const { impl, calls } = stubFetch();
  const read = createReader({
    getConfig: () => config(),
    cache: new LruCache(4),
    fetchImpl: impl,
    readFileImpl: async () => ({ bytes: PNG, mime: "image/png" }),
  });

  const first = await read({ path: "/one/a.png" }, {});
  const second = await read({ path: "/two/b.png" }, {});

  assert.match(first, /\(image: \/one\/a\.png\)/);
  assert.match(second, /\(image: \/two\/b\.png\)/);
  assert.equal(calls.length, 1, "same bytes must share one vision call");
});

test("apply: a disabled plugin registers neither the tool nor the hider", () => {
  const registered = [];
  const events = [];
  const ctx = {
    tools: { register: (definition) => registered.push(definition) },
    llm: { stream: () => "stream" },
    on: (event) => events.push(event),
    inject(_deps, callback) {
      callback(ctx);
    },
  };

  apply(ctx, { enabled: false });
  assert.equal(registered.length, 0);
  assert.deepEqual(events, []);

  apply(ctx, { enabled: true });
  assert.equal(registered.length, 1);
  assert.deepEqual(events, [], "the plugin registers NO listeners — it only adds its own tool");
});

// --- Scope rule (2026-12-15): only add our own tool, touch nothing host-side ---

test("registration is unconditional: no when condition, no capability query", () => {
  const { ctx, registered, registeredOptions } = fakeCtx();
  registerReadImg(ctx, () => config());
  assert.equal(registered.length, 1);
  assert.equal(registered[0].name, TOOL_NAME);
  assert.equal(registeredOptions[0]?.when, undefined, "no step-time condition on our own registration");
  assert.doesNotMatch(registered[0].description, /chat model itself cannot view images/);
});
