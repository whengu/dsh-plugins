/**
 * dsh-read-img — one tool that reads a local image file with an external
 * OpenAI-compatible vision model.
 *
 * The deployed chat models are text-only. When the agent takes a screenshot or
 * is handed an image path, this tool is how it learns what the picture
 * contains. No prompt rewriting, no message rewriting, no bridge, no UI.
 *
 * The single opt-out exception is the tool hider (`hideTools`): it drops names
 * this deployment cannot use from the request's tool declarations and refuses
 * them if called. It fails open and is disabled by an empty list.
 */

import { createHash } from "node:crypto";
import z from "@deepseek-ai/schemastery";
import { defineTool } from "@deepseek-ai/dsh-tools";
import { LruCache } from "./cache.js";
import { readImageFile, toTarget } from "./image.js";
import { callVision } from "./vision.js";
import { installToolHider } from "./hide-tools.js";

export const name = "dsh-read-img";

/** Tool name exposed to the model. */
export const TOOL_NAME = "read_img";

/** Defaults; `Config` and `normalizeConfig` both derive from this object. */
export const DEFAULTS = Object.freeze({
  enabled: true,
  baseURL: "http://frps:18080/llm-router-buss/v1",
  apiKey: "",
  model: "group/vision",
  maxTokens: 20_000,
  timeoutMs: 120_000,
  maxImageBytes: 10 * 1024 * 1024,
  thinking: false,
  hideTools: Object.freeze(["read_image"]),
  prompt: "详细描述这张图片的内容；如果图中有文字，逐字转录。",
});

/** Longest accepted question, in characters. Bounds both prompt and cache key. */
export const MAX_QUESTION_CHARS = 1_000;

/** Entries kept in the answer cache. */
export const CACHE_LIMIT = 64;

/**
 * Fields the plugins-page form may edit live, and the only ones declared
 * `volatile` below.
 *
 * Volatile is what puts a field in the settings form at all — the projection
 * keeps nothing else, and a write to a non-volatile path is refused by the
 * settings service — and it is also what hands `apply` a reference instead of a
 * value. Everything outside this list stays activation-time configuration:
 * `enabled` decides whether the tool is registered at all, and `timeoutMs` is
 * fixed into `defineTool` when the tool is defined, so exposing either would be
 * a switch that only looks live.
 */
export const LIVE_FIELDS = Object.freeze(["baseURL", "apiKey", "model", "maxTokens"]);

/** Runtime schema for the read-img row. */
export const Config = z.object({
  /** Master switch; false registers no tool at all. */
  enabled: z.boolean().default(DEFAULTS.enabled),
  /** OpenAI-compatible base URL. The plugin appends `/chat/completions`. */
  baseURL: z.string().default(DEFAULTS.baseURL).volatile(),
  /** API key sent as `Authorization: Bearer`; empty sends no auth header. */
  apiKey: z.string().default(DEFAULTS.apiKey).role("secret").volatile(),
  /** Vision model id served by that endpoint. */
  model: z.string().default(DEFAULTS.model).volatile(),
  /** Max output tokens for one answer. Bounded in the schema, so a bad form value is refused at save time rather than at the next call. */
  maxTokens: z.number().step(1).min(1).default(DEFAULTS.maxTokens).volatile(),
  /** Per-request deadline in milliseconds. */
  timeoutMs: z.number().default(DEFAULTS.timeoutMs),
  /** Largest local image accepted, in bytes. */
  maxImageBytes: z.number().default(DEFAULTS.maxImageBytes),
  /**
   * Whether the vision model may think before answering. Off by default: the
   * description task does not need reasoning, and thinking eats the output
   * budget (and can return empty content when maxTokens runs out).
   */
  thinking: z.boolean().default(DEFAULTS.thinking),
  /** Tool names kept out of the model's declarations and refused if called. */
  hideTools: z.array(z.string()).default(DEFAULTS.hideTools),
  /** Instruction used when the caller supplies no question. */
  prompt: z.string().default(DEFAULTS.prompt),
});

/**
 * Fill defaults on every read, so the tool never sees a half-populated config.
 * @param {Record<string, unknown> | undefined} config
 * @returns {typeof DEFAULTS}
 */
export function normalizeConfig(config) {
  const raw = config ?? {};
  const pick = (key) => (raw[key] === undefined ? DEFAULTS[key] : raw[key]);
  const normalized = {
    enabled: pick("enabled") !== false,
    baseURL: String(pick("baseURL")),
    apiKey: String(pick("apiKey")),
    model: String(pick("model")),
    maxTokens: Number(pick("maxTokens")),
    timeoutMs: Number(pick("timeoutMs")),
    maxImageBytes: Number(pick("maxImageBytes")),
    thinking: pick("thinking") === true,
    // Always a fresh array: callers may sort or splice it, and the module-level
    // default must not be aliased into a live config.
    hideTools: Array.isArray(raw.hideTools)
      ? raw.hideTools.filter((n) => typeof n === "string" && n.length > 0)
      : [...DEFAULTS.hideTools],
    prompt: String(pick("prompt")),
  };
  assertPositive(normalized.maxTokens, "maxTokens");
  assertPositive(normalized.timeoutMs, "timeoutMs");
  assertPositive(normalized.maxImageBytes, "maxImageBytes");
  if (normalized.model.trim().length === 0) throw new Error("read-img: model 不能为空");
  if (normalized.baseURL.trim().length === 0) throw new Error("read-img: baseURL 不能为空");
  return normalized;
}

/** @param {number} value @param {string} field */
function assertPositive(value, field) {
  if (!Number.isFinite(value) || value <= 0) throw new Error(`read-img: ${field} 必须是正数`);
}

/**
 * Read the section as it stands right now.
 *
 * A `volatile()` field arrives as a reference whose `get()` answers the current
 * value, so it must be read per use — resolving it once at activation is what
 * makes a saved form value invisible to the running plugin. Non-volatile fields
 * arrive as plain values, and so does a hand-built object in tests, which is why
 * both shapes are accepted here rather than `.get()` being called blindly.
 * @param {Record<string, any> | undefined} config
 * @returns {Record<string, unknown>}
 */
export function liveConfig(config) {
  const raw = config ?? {};
  const resolved = { ...raw };
  for (const key of LIVE_FIELDS) {
    const field = raw[key];
    if (field !== null && typeof field === "object" && typeof field.get === "function") {
      resolved[key] = field.get();
    }
  }
  return resolved;
}

/** Cache key for a local image: content hash, so re-encoded paths share an entry. */
function digestOf(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * Identity of the configuration an answer was produced under.
 *
 * The cache is keyed by image and question, so without this a model or endpoint
 * saved on the plugins page would keep answering from the previous model's
 * entries — a saved value that looks ignored. Hashed so a literal ASCII key never
 * sits in a cache key, and covering every field the request body or auth header
 * is built from. A response that lands after a config change is stored under the
 * signature it was requested with, so it cannot pollute the new configuration.
 * @param {ReturnType<typeof normalizeConfig>} config
 * @returns {string}
 */
function answerSignatureOf(config) {
  return createHash("sha256")
    .update(
      [
        config.baseURL,
        config.model,
        config.apiKey,
        config.maxTokens,
        config.prompt,
        config.thinking ? "1" : "0",
      ].join("\u0000"),
    )
    .digest("hex")
    .slice(0, 16);
}

/**
 * Build the reader. Separated from `apply` so tests can drive it without cordis.
 * @param {object} deps
 * @param {() => ReturnType<typeof normalizeConfig>} deps.getConfig
 * @param {LruCache} deps.cache
 * @param {typeof fetch} [deps.fetchImpl] - injectable for tests.
 * @param {(filePath: string, maxBytes: number) => Promise<{ bytes: Buffer, mime: string }>} [deps.readFileImpl]
 * @returns {(args: { path?: unknown, question?: unknown }, exec?: { signal?: AbortSignal, agent?: any }) => Promise<string>}
 */
export function createReader({ getConfig, cache, fetchImpl, readFileImpl }) {
  const readFile = readFileImpl ?? readImageFile;

  return async function read(args, exec) {
    const config = getConfig();
    const signature = answerSignatureOf(config);
    const cwd = exec?.agent?.session?.header?.cwd ?? process.cwd();
    const target = toTarget(args?.path, cwd);
    const rawQuestion = typeof args?.question === "string" ? args.question.trim() : "";
    const question = rawQuestion.slice(0, MAX_QUESTION_CHARS);

    if (target.kind === "url") {
      const cacheKey = `url\u0000${signature}\u0000${target.url}\u0000${question}`;
      const cached = cache.get(cacheKey);
      if (cached !== undefined) return cached;
      const answer = await callVision(config, target.url, question, exec?.signal, fetchImpl);
      cache.set(cacheKey, answer);
      return answer;
    }

    const { bytes, mime } = await readFile(target.path, config.maxImageBytes);
    const cacheKey = `file\u0000${signature}\u0000${digestOf(bytes)}\u0000${question}`;
    const cached = cache.get(cacheKey);
    if (cached !== undefined) return `${cached}\n\n(image: ${target.path})`;

    const imageUrl = `data:${mime};base64,${bytes.toString("base64")}`;
    const answer = await callVision(config, imageUrl, question, exec?.signal, fetchImpl);
    // Cache the model answer only: the path suffix is per-call, so the same
    // bytes reached through two different paths still report the path asked for.
    cache.set(cacheKey, answer);
    return `${answer}\n\n(image: ${target.path})`;
  };
}

/**
 * Register the single tool.
 * @param {any} ctx - cordis context carrying the `tools` service.
 * @param {() => ReturnType<typeof normalizeConfig>} getConfig
 */
export function registerReadImg(ctx, getConfig) {
  const cache = new LruCache(CACHE_LIMIT);
  const read = createReader({ getConfig, cache });

  ctx.tools.register(
    defineTool({
      name: TOOL_NAME,
      description:
        "Read a local image file (or an http(s) image URL) with an external vision model and return what it shows as text. " +
        "Use it whenever you need to see a screenshot, photo, diagram or scanned page — for example right after a browser or " +
        "desktop tool saved a screenshot to a path. The chat model itself cannot view images; this tool is how it learns the content. " +
        "Accepts absolute paths, paths relative to the session working directory, and file:// or http(s) URLs. " +
        "PNG, JPEG, WebP, GIF and BMP are supported.",
      parameters: {
        path: {
          type: "string",
          required: true,
          description:
            "Image to read: an absolute path, a path relative to the session working directory, or a file:// or http(s) URL.",
        },
        question: {
          type: "string",
          description:
            'What to ask about the image, e.g. "读出这个报错弹窗的全部文字" or "这个按钮在哪个位置". ' +
            "Omit for a full description with any visible text transcribed.",
        },
      },
      output: {
        schema: { type: "string" },
        render: (_args, value) => [{ type: "text", text: value }],
      },
      // Harness-side budget sits above the configured fetch deadline so the
      // inner timeout produces the error message the model can act on.
      timeoutMs: getConfig().timeoutMs + 15_000,
      async execute(args, exec) {
        return read(args, exec);
      },
    }),
  );
}

/**
 * Plugin entry.
 * @param {any} ctx
 * @param {Record<string, unknown> | undefined} config
 */
export function apply(ctx, config) {
  // Re-read on every access, never cached: a value saved on the plugins page has
  // to reach the next tool call without a reload, and the loader does not
  // re-activate the row for a volatile write. Same shape as the shipped
  // providers, whose option closures call `.get()` per use.
  const getConfig = () => normalizeConfig(liveConfig(config));
  ctx.inject(["tools"], (toolCtx) => {
    if (!getConfig().enabled) return;
    registerReadImg(toolCtx, getConfig);
  });
  ctx.inject(["llm"], (llmCtx) => {
    if (!getConfig().enabled) return;
    installToolHider(llmCtx, getConfig);
  });
}
