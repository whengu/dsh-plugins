/**
 * The one HTTP call this plugin makes: OpenAI-compatible
 * `/chat/completions` with a text part and an `image_url` part.
 */

/** Refuse absurd response bodies before reading them into memory. */
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

/**
 * Retries after the first attempt when the endpoint call fails for any
 * reason — any HTTP status, network error, our own deadline, an unreadable
 * or oversized body. Retries are immediate (no delay). The caller's own
 * cancellation is the one exception: it is never retried.
 */
const MAX_RETRIES = 5;

/** Error whose message is safe to show to the model verbatim. */
export class VisionError extends Error {
  /**
   * @param {string} message
   * @param {{ cause?: unknown }} [options]
   */
  constructor(message, options) {
    super(message, options);
    this.name = "VisionError";
  }
}

/**
 * Pull the assistant text out of a chat-completions body.
 * @param {unknown} body
 * @returns {string}
 * @throws {VisionError} when the response carries no usable text.
 */
export function answerText(body) {
  const choice = body?.choices?.[0];
  const content = choice?.message?.content;
  if (typeof content === "string" && content.trim().length > 0) return content.trim();
  if (Array.isArray(content)) {
    const joined = content
      .map((part) => (typeof part?.text === "string" ? part.text : ""))
      .join("")
      .trim();
    if (joined.length > 0) return joined;
  }
  const finish = choice?.finish_reason;
  throw new VisionError(
    `read_img: 视觉模型返回了空内容${finish ? `（finish_reason=${finish}）` : ""}；` +
      "检查模型 id、maxTokens 是否足够，或该端点是否支持图片输入。",
  );
}

/**
 * Combine caller cancellation with the per-request deadline.
 *
 * Hand-rolled instead of `AbortSignal.timeout` + `AbortSignal.any` so the
 * timer can be cleared the moment the response body is consumed (`dispose`);
 * the platform combinators leave their timers running to expiry, which piles
 * signal objects up under concurrency. The timeout reason keeps the
 * `TimeoutError` name callers (and the classification in `callVision`) rely on.
 * @param {AbortSignal | undefined} signal
 * @param {number} timeoutMs
 * @returns {{ signal: AbortSignal, dispose: () => void }}
 */
export function requestSignal(signal, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new DOMException(`request timed out after ${timeoutMs}ms`, "TimeoutError"));
  }, timeoutMs);
  timer.unref?.();
  const dispose = () => clearTimeout(timer);
  if (signal !== undefined) {
    if (signal.aborted) {
      dispose();
      controller.abort(signal.reason);
    } else {
      signal.addEventListener(
        "abort",
        () => {
          dispose();
          controller.abort(signal.reason);
        },
        { once: true },
      );
    }
  }
  return { signal: controller.signal, dispose };
}

/**
 * Endpoint with any userinfo blanked, for error messages: a `baseURL` carrying
 * credentials must not leak them into a model-visible tool result.
 * @param {string} endpoint
 * @returns {string}
 */
function safeEndpoint(endpoint) {
  try {
    const url = new URL(endpoint);
    url.username = "";
    url.password = "";
    return url.toString();
  } catch {
    return endpoint;
  }
}

/**
 * Read a response body under a hard byte cap.
 *
 * The `content-length` pre-check in `callVision` only sees honest headers; a
 * chunked (or lying) response must be cut off here, as the bytes arrive,
 * instead of being buffered whole and measured afterwards.
 * @param {Response} response
 * @returns {Promise<string>}
 */
async function readBodyCapped(response) {
  const body = response.body;
  if (body === null || body === undefined || typeof body.getReader !== "function") {
    // Test doubles and exotic fetch impls may not hand out a stream; the cap
    // still applies to whatever text they produce.
    let text;
    try {
      text = await response.text();
    } catch (error) {
      throw new VisionError(`read_img: 读取视觉端点响应失败：${error?.message ?? String(error)}`, { cause: error });
    }
    if (Buffer.byteLength(text, "utf8") > MAX_RESPONSE_BYTES) {
      throw new VisionError(`read_img: 视觉端点响应超过上限 ${MAX_RESPONSE_BYTES} 字节；拒绝读取。`);
    }
    return text;
  }
  const reader = body.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_RESPONSE_BYTES) {
        await reader.cancel().catch(() => {});
        throw new VisionError(`read_img: 视觉端点响应超过上限 ${MAX_RESPONSE_BYTES} 字节；拒绝读取。`);
      }
      chunks.push(Buffer.from(value));
    }
  } catch (error) {
    if (error instanceof VisionError) throw error;
    throw new VisionError(`read_img: 读取视觉端点响应失败：${error?.message ?? String(error)}`, { cause: error });
  } finally {
    reader.releaseLock?.();
  }
  return Buffer.concat(chunks, total).toString("utf8");
}

/**
 * Call the vision endpoint, retrying any failure immediately.
 *
 * One initial attempt plus up to {@link MAX_RETRIES} retries (6 attempts
 * total). Every failure kind retries — HTTP errors of any status （包括
 * 401/403/404), network errors, our own deadline, oversized or unreadable
 * bodies, non-JSON and empty answers — with no delay between attempts. The
 * single exception is the caller's own cancellation, which stops at once:
 * retrying would spend the endpoint for a caller who is already gone. When
 * every attempt fails, the LAST attempt's error is thrown.
 * @param {object} config - normalized plugin config.
 * @param {string} imageUrl - data URL or http(s) URL.
 * @param {string} question - caller question, empty for the default prompt.
 * @param {AbortSignal | undefined} signal
 * @param {typeof fetch} [fetchImpl] - injectable for tests.
 * @returns {Promise<string>}
 */
export async function callVision(config, imageUrl, question, signal, fetchImpl = globalThis.fetch) {
  const base = config.baseURL.replace(/\/+$/, "");
  const endpoint = `${base}/chat/completions`;
  const shownEndpoint = safeEndpoint(endpoint);
  const body = {
    model: config.model,
    max_tokens: config.maxTokens,
    // Thinking is switched by the vLLM-style template flag. Measured on
    // group/vision: baseline reasons 539 chars; `reasoning_effort: "none"` only
    // shortens that to 265; `chat_template_kwargs.enable_thinking: false` stops
    // it outright (6 completion tokens, empty reasoning_content, ~0.4s).
    // So only the flag that actually works is sent — no decorative parameters.
    ...(config.thinking ? {} : { chat_template_kwargs: { enable_thinking: false } }),
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: question.length > 0 ? question : config.prompt },
          { type: "image_url", image_url: { url: imageUrl } },
        ],
      },
    ],
  };

  // Serialized once, before the retry loop: on a 10MB image this string is
  // ~13MB, and re-stringifying it on every attempt would triple the cost of
  // exactly the requests that are already failing.
  const payload = JSON.stringify(body);

  let lastError;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {
    try {
      return await callVisionOnce(config, endpoint, shownEndpoint, payload, signal, fetchImpl);
    } catch (error) {
      lastError = error;
      if (signal?.aborted === true) throw error;
    }
  }
  throw lastError;
}

/**
 * One attempt at the endpoint call. Every failure leaves as a `VisionError`
 * so the retry loop above (and ultimately the model) sees one shape.
 * @param {object} config
 * @param {string} endpoint
 * @param {string} shownEndpoint - credential-sanitized endpoint for messages.
 * @param {string} payload - serialized request body, shared across retries.
 * @param {AbortSignal | undefined} signal
 * @param {typeof fetch} fetchImpl
 * @returns {Promise<string>}
 */
async function callVisionOnce(config, endpoint, shownEndpoint, payload, signal, fetchImpl) {
  const { signal: requestFxSignal, dispose } = requestSignal(signal, config.timeoutMs);
  let response;
  try {
    response = await fetchImpl(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(config.apiKey.length > 0 ? { Authorization: `Bearer ${config.apiKey}` } : {}),
      },
      body: payload,
      signal: requestFxSignal,
    });
  } catch (error) {
    dispose();
    // Caller cancellation and our own deadline both surface as a rejected
    // fetch; only the caller's signal can tell them apart, and reporting a
    // cancel as a timeout makes the model retry a request the user killed.
    const cancelled = signal?.aborted === true || error?.name === "AbortError";
    const reason = cancelled
      ? "已取消"
      : error?.name === "TimeoutError"
        ? `超时（上限 ${config.timeoutMs}ms）`
        : (error?.message ?? String(error));
    throw new VisionError(`read_img: 无法完成对 ${shownEndpoint} 的请求：${reason}`, { cause: error });
  }

  try {
    const declared = Number(response.headers?.get?.("content-length"));
    if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) {
      await response.body?.cancel?.().catch(() => {});
      throw new VisionError(
        `read_img: 视觉端点响应 ${declared} 字节，超过上限 ${MAX_RESPONSE_BYTES}；拒绝读取。`,
      );
    }
    const raw = await readBodyCapped(response);
    if (!response.ok) {
      throw new VisionError(`read_img: 视觉端点返回 HTTP ${response.status}：${raw.slice(0, 300)}`);
    }

    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new VisionError(`read_img: 视觉端点返回的不是 JSON：${raw.slice(0, 200)}`);
    }
    return answerText(parsed);
  } finally {
    dispose();
  }
}
