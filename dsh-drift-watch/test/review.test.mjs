/**
 * Reviewer protocol cases: the request the endpoint receives, the one field
 * the parser accepts, and every failure class the caller has to log.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  callReviewer,
  MAX_RESPONSE_BYTES,
  parseVerdict,
  ReviewFailure,
} from '../lib/review.js';

const base = {
  baseURL: 'http://reviewer.test/v1/',
  apiKey: 'secret-key',
  model: 'reviewer-model',
  maxTokens: 300,
  system: 'judge system',
  userContent: 'whole rendered session',
};

const answer = (content, finishReason = 'stop') => JSON.stringify({
  choices: [{ message: { content }, finish_reason: finishReason }],
});

const bodyAnswer = (content, finishReason = 'stop') => new Response(
  answer(content, finishReason),
  { status: 200 },
);

async function failureOf(fetchImpl) {
  try {
    await callReviewer({ ...base, fetchImpl });
  } catch (error) {
    assert.ok(error instanceof ReviewFailure, `expected ReviewFailure, got ${error?.name}: ${error?.message}`);
    return error;
  }
  assert.fail('expected callReviewer to reject');
}

test('the request targets /chat/completions with a system prompt and one user record', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return bodyAnswer('{"verdict":"aligned"}');
  };
  const result = await callReviewer({ ...base, fetchImpl });
  assert.deepEqual(result, { verdict: 'aligned' });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'http://reviewer.test/v1/chat/completions');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers['content-type'], 'application/json');
  assert.equal(calls[0].init.headers.authorization, 'Bearer secret-key');
  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.model, 'reviewer-model');
  assert.equal(body.temperature, 0);
  assert.equal(body.max_tokens, 300);
  assert.equal(body.stream, false);
  assert.deepEqual(body.messages.map((message) => message.role), ['system', 'user']);
  assert.equal(body.messages[0].content, 'judge system');
  assert.equal(body.messages[1].content, 'whole rendered session');
});

test('an empty API key sends no Authorization header', async () => {
  const calls = [];
  await callReviewer({
    ...base,
    apiKey: '',
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return bodyAnswer('{"verdict":"aligned"}');
    },
  });
  assert.equal(calls[0].init.headers.authorization, undefined);
});

test('parseVerdict tolerates wrapping but only returns the three-value verdict', () => {
  assert.equal(parseVerdict('{"verdict":"drifting","reason":"ignored","suggested_next":"ignored"}'), 'drifting');
  assert.equal(parseVerdict('好的：\n```json\n{"verdict":" ALIGNED "}\n```'), 'aligned');
  assert.equal(parseVerdict('{"verdict":"unclear"} trailing'), 'unclear');
  for (const content of [undefined, 'no json', '{"verdict":"maybe"}', '{"verdict":']) {
    assert.throws(() => parseVerdict(content), (error) => {
      assert.equal(error.failureClass, 'bad-verdict');
      return true;
    });
  }
});

test('a content-part array is joined before parsing', async () => {
  const fetchImpl = async () => new Response(JSON.stringify({
    choices: [{ message: { content: [{ text: '{"verdict":' }, { text: '"unclear"}' }] }, finish_reason: 'stop' }],
  }), { status: 200 });
  assert.deepEqual(await callReviewer({ ...base, fetchImpl }), { verdict: 'unclear' });
});

test('fetch failures classify as network', async () => {
  const failure = await failureOf(async () => {
    throw new Error('ECONNREFUSED');
  });
  assert.equal(failure.failureClass, 'network');
});

test('a deadline abort classifies as timeout', async () => {
  const failure = await failureOf(async () => {
    throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
  });
  assert.equal(failure.failureClass, 'timeout');
});

test('401 and 403 are unauthorized; other non-2xx are http', async () => {
  for (const status of [401, 403]) {
    const failure = await failureOf(async () => new Response('secret body', { status }));
    assert.equal(failure.failureClass, 'unauthorized');
    assert.equal(failure.status, status);
  }
  const server = await failureOf(async () => new Response('secret body', { status: 500 }));
  assert.equal(server.failureClass, 'http');
  assert.equal(server.status, 500);
});

test('413 and a 400 naming the context/token limit are too-large', async () => {
  const tooLarge = await failureOf(async () => new Response('too big', { status: 413 }));
  assert.equal(tooLarge.failureClass, 'too-large');
  assert.equal(tooLarge.status, 413);

  for (const text of [
    'This model\'s maximum context length is 8192 tokens',
    'too many tokens in request',
    'request too large',
    'max_tokens is too large: 60000',
    'max_tokens limit is 8192',
  ]) {
    const failure = await failureOf(async () => new Response(text, { status: 400 }));
    assert.equal(failure.failureClass, 'too-large', text);
    assert.equal(failure.status, 400);
  }

  // A gateway that echoes the request body includes `max_tokens` on every
  // request; that key alone is not a limit error.
  const echoed = await failureOf(async () => new Response(
    JSON.stringify({ model: 'judge-model', max_tokens: 60000, prompt: '...' }),
    { status: 400 },
  ));
  assert.equal(echoed.failureClass, 'http');

  const plain = await failureOf(async () => new Response('bad request', { status: 400 }));
  assert.equal(plain.failureClass, 'http');
});

test('the failure message never carries the response body', async () => {
  const marker = 'SUPER-SECRET-SESSION-TEXT';
  const failure = await failureOf(async () => new Response(
    `${marker} maximum context length exceeded`,
    { status: 400 },
  ));
  assert.equal(failure.failureClass, 'too-large');
  assert.equal(failure.message.includes(marker), false);
  assert.equal(failure.stack.includes(marker), false, 'the cause chain must not retain the body either');
});

test('a response body above 4 MiB is oversize, not parsed', async () => {
  const body = new Response('x'.repeat(MAX_RESPONSE_BYTES + 1), { status: 200 });
  const failure = await failureOf(async () => body);
  assert.equal(failure.failureClass, 'oversize');
});

test('a non-JSON body is bad-json', async () => {
  const failure = await failureOf(async () => new Response('not json', { status: 200 }));
  assert.equal(failure.failureClass, 'bad-json');
});

test('finish_reason=length is truncated before the verdict is read', async () => {
  const failure = await failureOf(async () => bodyAnswer('{"verdict":"drif', 'length'));
  assert.equal(failure.failureClass, 'truncated');
});

test('reasoning-only and empty answers are no-verdict', async () => {
  const reasoning = await failureOf(async () => new Response(JSON.stringify({
    choices: [{ message: { content: '', reasoning_content: '想了很久' }, finish_reason: 'stop' }],
  }), { status: 200 }));
  assert.equal(reasoning.failureClass, 'no-verdict');

  const empty = await failureOf(async () => new Response(JSON.stringify({
    choices: [{ message: {}, finish_reason: 'stop' }],
  }), { status: 200 }));
  assert.equal(empty.failureClass, 'no-verdict');
});

test('a content string without a usable verdict is bad-verdict', async () => {
  for (const content of ['no json here', '{"verdict":"maybe"}', '{"verdict":']) {
    const failure = await failureOf(async () => bodyAnswer(content));
    assert.equal(failure.failureClass, 'bad-verdict', content);
  }
});
