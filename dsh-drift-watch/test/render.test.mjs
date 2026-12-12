/**
 * Renderer cases: the judge's input must be a verbatim projection.
 *
 * Every case compares whole output, not substrings, so an accidental clip,
 * reordering, regrouping, or dropped block fails loudly. The fixture covers all
 * five message roles and all seven core content block types, plus the two
 * fallbacks (empty content, unknown block) the merge-extensible host requires.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ERASED_TOOL_RESULT,
  renderMessage,
  renderMessages,
  renderReviewInput,
  REVIEW_PREAMBLE,
  sourceLabel,
} from '../lib/render.js';

const text = (value) => ({ type: 'text', text: value });

const fixture = [
  {
    role: 'system',
    content: [text('系统提示\n第二行')],
    source: { kind: 'system-prompt' },
  },
  {
    role: 'developer',
    content: [
      { type: 'tool-addition', toolName: 'bash' },
      { type: 'tool-removal', toolName: 'old-tool' },
    ],
    source: { kind: 'tool-registry' },
  },
  {
    role: 'user',
    content: [text('第一段用户话'), text('第二段用户话')],
    source: { kind: 'user' },
  },
  {
    role: 'assistant',
    content: [
      { type: 'reasoning', text: '先想一下' },
      text('正文'),
      { type: 'tool-call', id: 'call-1', name: 'bash', arguments: '{"command":"npm test","x":1}' },
    ],
    source: { kind: 'model', provider: 'p', model: 'm', replayState: { secret: 'adapter-private' } },
  },
  {
    role: 'tool',
    toolCallId: 'call-1',
    isError: true,
    content: [text('ALL GREEN')],
    source: { kind: 'tool', callId: 'call-1' },
  },
  {
    role: 'user',
    content: [
      {
        type: 'image',
        attachment: { attachmentId: 'img-1', mediaType: 'image/png', bytes: 1234, width: 10, height: 20, name: 'shot.png' },
      },
      {
        type: 'image',
        attachment: { attachmentId: 'img-2', mediaType: 'image/jpeg', bytes: 5678, width: 30, height: 40 },
        offloaded: true,
      },
      {
        type: 'file',
        attachment: { attachmentId: 'file-1', name: 'log.txt', bytes: 99 },
      },
    ],
    source: { kind: 'user' },
  },
  {
    role: 'user',
    content: [],
    source: { kind: 'user' },
  },
  {
    role: 'user',
    content: [{ type: 'mystery-block', foo: 'bar', n: 1 }],
    source: { kind: 'user' },
  },
];

const expectedParts = [
  '[#1 system]\n\n〔text〕\n系统提示\n第二行',
  '[#2 developer〔tool-registry〕]\n\n〔tool-addition name=bash〕\n\n〔tool-removal name=old-tool〕',
  '[#3 user〔用户〕]\n\n〔text〕\n第一段用户话\n\n〔text〕\n第二段用户话',
  '[#4 assistant]\n\n〔reasoning〕\n先想一下\n\n〔text〕\n正文\n\n〔tool-call id=call-1 name=bash〕\n{"command":"npm test","x":1}',
  '[#5 tool〔callId=call-1 isError=true〕]\n\n〔工具输出已擦除〕',
  '[#6 user〔用户〕]\n\n〔image name=shot.png mediaType=image/png bytes=1234 width=10 height=20〕\n\n'
    + '〔image mediaType=image/jpeg bytes=5678 width=30 height=40 offloaded=true〕\n\n'
    + '〔file name=log.txt bytes=99〕',
  '[#7 user〔用户〕]\n\n〔空内容〕',
  '[#8 user〔用户〕]\n\n〔unknown-block type=mystery-block〕\n{"type":"mystery-block","foo":"bar","n":1}',
];

test('all five roles and all seven block types render verbatim, in order', () => {
  const rendered = renderMessages(fixture);
  assert.equal(rendered, expectedParts.join('\n\n'));
  assert.equal(rendered.includes('adapter-private'), false, 'assistant replayState is never serialised');
});

test('tool output is erased whole by default, header included', () => {
  const tool = fixture[4];
  assert.equal(
    renderMessage(tool, 5),
    `[#5 tool〔callId=call-1 isError=true〕]\n\n${ERASED_TOOL_RESULT}`,
  );
  assert.equal(renderMessage(tool, 5).includes('ALL GREEN'), false);
});

test('includeToolResults=true sends the tool output verbatim, with no truncation', () => {
  const long = `行首\n${'甲'.repeat(20_000)}\n行尾`;
  const message = {
    role: 'tool',
    toolCallId: 'call-long',
    isError: false,
    content: [text(long), { type: 'image', attachment: { mediaType: 'image/png', bytes: 1, width: 1, height: 1 } }],
    source: { kind: 'tool', callId: 'call-long' },
  };
  const rendered = renderMessage(message, 1, { includeToolResults: true });
  assert.match(rendered, /^\[#1 tool〔callId=call-long isError=false〕\]\n\n〔text〕\n/);
  assert.equal(rendered.includes(long), true, 'the full tool text is present');
  assert.equal(rendered.includes('〔image mediaType=image/png bytes=1 width=1 height=1〕'), true);
  assert.equal(rendered.includes(ERASED_TOOL_RESULT), false);
  assert.equal(rendered.includes('…'), false, 'the renderer adds no truncation marker');
});

test('an empty content array renders the empty-content marker', () => {
  assert.equal(
    renderMessage({ role: 'user', content: [], source: { kind: 'user' } }, 1),
    '[#1 user〔用户〕]\n\n〔空内容〕',
  );
});

test('an unknown block type is rendered as its JSON instead of being dropped', () => {
  const message = {
    role: 'user',
    source: { kind: 'user' },
    content: [{ type: 'future-block', nested: { a: 1 }, list: [true, null] }],
  };
  assert.equal(
    renderMessage(message, 1),
    '[#1 user〔用户〕]\n\n〔unknown-block type=future-block〕\n'
      + '{"type":"future-block","nested":{"a":1},"list":[true,null]}',
  );
});

test('the source.kind label table matches the design', () => {
  const cases = [
    [{ kind: 'user' }, '用户'],
    [{ kind: 'retry' }, '用户重试（空消息）'],
    [{ kind: 'agent-instructions', baseline: true, changes: [{ path: 'AGENTS.md' }, { path: 'src/x.md' }] }, 'AGENTS.md 基线 paths=AGENTS.md,src/x.md'],
    [{ kind: 'agent-instructions' }, 'AGENTS.md 增量'],
    [{ kind: 'skill-catalog' }, '技能目录'],
    [{ kind: 'skill-catalog', update: true }, '技能目录（替换）'],
    [{ kind: 'skill-invocation', name: 'office' }, '技能正文 name=office'],
    [{ kind: 'runtime-context' }, '运行时上下文'],
    [{ kind: 'runtime-context', form: 'snapshot', sections: [{ name: 'time', text: '' }, { name: 'workspace', text: '' }] }, '运行时上下文 sections=time,workspace'],
    [{ kind: 'time-context' }, '时间上下文'],
    [{ kind: 'compact-checkpoint' }, '压缩检查点（摘要，不是用户发言）'],
    [{ kind: 'goal', round: 3 }, '目标轮次 round=3'],
    [{ kind: 'session-reference' }, '跨会话引用 recall'],
    [{ kind: 'agent-message' }, '子代理消息 relay'],
    [{ kind: 'subagent-settled' }, '子代理结束通知'],
    [{ kind: 'repeat-tool-reminder' }, '宿主重复调用提醒'],
    [{ kind: 'drift-watch', form: 'notice', summary: '疑似原地打转' }, 'drift-watch 纠偏提醒'],
    [{ kind: 'schedule' }, '上下文 kind=schedule'],
  ];
  for (const [source, label] of cases) {
    const message = { role: 'user', source, content: [text('x')] };
    assert.equal(sourceLabel(message), label);
    assert.equal(renderMessage(message, 1), `[#1 user〔${label}〕]\n\n〔text〕\nx`);
  }
  assert.equal(sourceLabel({ role: 'system', source: { kind: 'system-prompt' } }), undefined);
  assert.equal(sourceLabel({ role: 'assistant', source: { kind: 'model' } }), undefined);
});

test('the judge input starts with the fixed preamble and then the whole projection', () => {
  assert.equal(
    REVIEW_PREAMBLE,
    '以下是从会话头到当前的全部模型可见消息，按原顺序逐条渲染。\n'
      + '每个 `[#序号 角色〔来源〕]` 之后是该条消息的内容块，块以 `〔块类型〕` 开头。\n'
      + '未做任何截断或摘要；工具输出按配置可能被整条擦除（标记为「工具输出已擦除」）。',
  );
  assert.equal(renderReviewInput([]), REVIEW_PREAMBLE);
  const rendered = renderReviewInput(fixture);
  assert.equal(rendered, `${REVIEW_PREAMBLE}\n\n${expectedParts.join('\n\n')}`);
});

test('a long text block is sent whole: no clip, no placeholder, no length change', () => {
  const long = '乙'.repeat(50_000);
  const rendered = renderMessage({ role: 'user', content: [text(long)], source: { kind: 'user' } }, 1);
  assert.equal(rendered.includes(long), true);
  assert.ok(rendered.length >= long.length);
  assert.equal(rendered.includes('…'), false);
  assert.equal(/共\s*\d+\s*字/.test(rendered), false);
});
