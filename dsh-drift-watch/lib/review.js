/**
 * The one HTTP call this plugin makes: an OpenAI-compatible
 * `POST {baseURL}/chat/completions`, answered with a strict JSON verdict.
 *
 * The endpoint is independent on purpose — the judge is a dedicated model,
 * reached with the plugin's own base URL and key, never through the host's
 * provider routes. `fetch` is injectable so the protocol is testable offline.
 *
 * The parser reads exactly one field, `verdict`. `reason` and `suggested_next`
 * are deliberately not collected: they are the judge's retelling of session
 * content, and neither the plugin's memory nor its log may hold that.
 *
 * Every failure is a {@link ReviewFailure} carrying one stable class. Error
 * bodies are inspected only for the "context too large" feature match and are
 * never included in the thrown message: a gateway error body can echo the
 * request, which is the whole session.
 *
 * @module dsh-drift-watch/review
 */

/** Refuse response bodies above this many UTF-8 bytes. */
export const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

/** Legitimate verdicts; anything else is a malformed judge. */
const VERDICTS = new Set(['aligned', 'drifting', 'unclear']);

/** Error bodies that indicate the request itself was too large. */
const TOO_LARGE_FEATURE = /context length|maximum context|too many tokens|request too large/i;

/**
 * `max_tokens` is a normal key in every request, so its mere presence — e.g. a
 * gateway echoing the request body in its 400 — is not a limit error. Require
 * the surrounding language that says the value was rejected.
 */
const MAX_TOKENS_LIMIT = /max_tokens[^.!?\n]{0,80}(exceed|too (large|long|many)|limit|maximum|invalid|out of range|greater than|less than|must be)/i;

/** Whether a body describes a request that exceeded a model limit. */
function tooLargeBody(body) {
  return TOO_LARGE_FEATURE.test(body) || MAX_TOKENS_LIMIT.test(body);
}

/** A failure carrying one of the design's stable classes. */
export class ReviewFailure extends Error {
  /**
   * @param {string} failureClass one of the documented classes
   * @param {string} message a body-free description safe to log
   * @param {{cause?: unknown, status?: number}} [options]
   */
  constructor(failureClass, message, options = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'ReviewFailure';
    this.failureClass = failureClass;
    if (options.status !== undefined) this.status = options.status;
  }
}

/** One-line message of any thrown value. */
export function errorMessage(error) {
  if (error instanceof Error) return error.message;
  return String(error);
}

/** Whether an abort was this request's own deadline rather than a caller cancellation. */
function timedOut(error, signal) {
  if (signal !== undefined && signal.aborted === true && signal.reason?.name === 'TimeoutError') return true;
  return error?.name === 'TimeoutError';
}

/**
 * Parse the judge's answer into its verdict.
 *
 * Tolerant about wrapping (code fences, a sentence before the object) because
 * reasoning models often explain first; strict about the contract, because a
 * judge that cannot follow the protocol must not be able to authorize an
 * interruption.
 *
 * @param {string} content raw assistant text
 * @returns {'aligned' | 'drifting' | 'unclear'}
 * @throws {ReviewFailure} class `bad-verdict` when no valid verdict is present
 */
export function parseVerdict(content) {
  if (typeof content !== 'string') {
    throw new ReviewFailure('bad-verdict', 'judge returned no text');
  }
  const start = content.indexOf('{');
  const end = content.lastIndexOf('}');
  if (start < 0 || end <= start) {
    throw new ReviewFailure('bad-verdict', 'judge answer contained no JSON object');
  }
  let parsed;
  try {
    parsed = JSON.parse(content.slice(start, end + 1));
  } catch {
    // No cause: a JSON parse error message can quote the answer text, and the
    // answer may quote the session. The class is all the log needs.
    throw new ReviewFailure('bad-verdict', 'judge answer was not valid JSON');
  }
  if (parsed === null || typeof parsed !== 'object') {
    throw new ReviewFailure('bad-verdict', 'judge answer was not a JSON object');
  }
  const verdict = typeof parsed.verdict === 'string' ? parsed.verdict.trim().toLowerCase() : '';
  if (VERDICTS.has(verdict) === false) {
    throw new ReviewFailure('bad-verdict', 'judge verdict was not one of aligned/drifting/unclear');
  }
  return verdict;
}

/**
 * Join a chat-completions `message.content` that a provider returned as parts.
 * @param {unknown} content
 * @returns {string}
 */
function contentText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (part !== null && typeof part === 'object' && typeof part.text === 'string' ? part.text : ''))
      .join('');
  }
  return '';
}

/** Read the response body as text; a read failure while the deadline fired is a timeout. */
async function readBody(response, signal) {
  try {
    return await response.text();
  } catch (error) {
    if (timedOut(error, signal)) {
      throw new ReviewFailure('timeout', 'judge request timed out while reading the body', { cause: error });
    }
    throw new ReviewFailure('network', 'judge response body could not be read', { cause: error });
  }
}

/** Classify a non-2xx response from status and body features only. */
function classifyHttpFailure(status, body) {
  if (status === 413) {
    return new ReviewFailure('too-large', 'judge rejected the request as too large', { status });
  }
  if (status === 401 || status === 403) {
    return new ReviewFailure('unauthorized', 'judge endpoint rejected the credentials', { status });
  }
  if (status === 400 && tooLargeBody(body)) {
    return new ReviewFailure('too-large', 'judge rejected the request as too large', { status });
  }
  return new ReviewFailure('http', 'judge endpoint answered with a non-success status', { status });
}

/**
 * Ask the judge one question and return its verdict.
 *
 * @param {object} input
 * @param {string} input.baseURL OpenAI-compatible base URL; `/chat/completions` is appended
 * @param {string} input.apiKey sent as `Authorization: Bearer` when non-empty
 * @param {string} input.model judge model id
 * @param {number} input.maxTokens output cap
 * @param {string} input.system complete judge system prompt (criteria + contract)
 * @param {string} input.userContent the rendered session projection
 * @param {AbortSignal} [input.signal] combined lifetime and deadline signal
 * @param {typeof fetch} input.fetchImpl injectable HTTP implementation
 * @returns {Promise<{verdict: 'aligned' | 'drifting' | 'unclear'}>}
 * @throws {ReviewFailure} every transport, HTTP, and protocol failure
 */
export async function callReviewer(input) {
  const base = String(input.baseURL ?? '').replace(/\/+$/, '');
  const headers = { 'content-type': 'application/json' };
  if (typeof input.apiKey === 'string' && input.apiKey.length > 0) {
    headers.authorization = `Bearer ${input.apiKey}`;
  }
  const body = {
    model: input.model,
    messages: [
      { role: 'system', content: input.system },
      { role: 'user', content: input.userContent },
    ],
    // Deterministic classification; the answer is one short line by contract.
    temperature: 0,
    max_tokens: input.maxTokens,
    stream: false,
  };

  let response;
  try {
    response = await input.fetchImpl(`${base}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    });
  } catch (error) {
    if (timedOut(error, input.signal)) {
      throw new ReviewFailure('timeout', 'judge request timed out', { cause: error });
    }
    throw new ReviewFailure('network', 'judge request failed', { cause: error });
  }

  if (response.ok !== true) {
    // Read only to match the too-large vocabulary. The body never reaches the
    // thrown message, the log, or any state.
    let detail = '';
    try {
      detail = await response.text();
    } catch (error) {
      if (timedOut(error, input.signal)) {
        throw new ReviewFailure('timeout', 'judge request timed out while reading the error body', { cause: error });
      }
      detail = '';
    }
    throw classifyHttpFailure(response.status, detail);
  }

  const text = await readBody(response, input.signal);
  if (new TextEncoder().encode(text).byteLength > MAX_RESPONSE_BYTES) {
    throw new ReviewFailure('oversize', 'judge response exceeded the 4 MiB limit');
  }

  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    // No cause for the same reason as parseVerdict: a V8 parse message can
    // quote the HTTP body, which may echo the session.
    throw new ReviewFailure('bad-json', 'judge response was not JSON');
  }

  const choice = parsed?.choices?.[0];
  if (choice?.finish_reason === 'length') {
    throw new ReviewFailure('truncated', 'judge output was cut off at max_tokens');
  }
  const content = contentText(choice?.message?.content);
  if (content.trim().length === 0) {
    const reasoning = choice?.message?.reasoning_content;
    if (typeof reasoning === 'string' && reasoning.trim().length > 0) {
      throw new ReviewFailure('no-verdict', 'judge spent its output budget on reasoning and returned no verdict');
    }
    throw new ReviewFailure('no-verdict', 'judge response carried no verdict text');
  }
  return { verdict: parseVerdict(content) };
}
