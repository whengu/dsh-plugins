/**
 * Verbatim rendering of `Session.deriveMessages()` for the correction judge.
 *
 * The renderer is deliberately mechanical: it walks the current projection in
 * order, prints one header per message, and prints every content block exactly
 * as the host stored it. There is no clipping, no summarising, no reordering,
 * no de-duplication, and no character budget anywhere. The only content that
 * may be replaced is an entire tool-role message (`includeToolResults`), and
 * even then its header — call id and error flag — stays, because "a tool call
 * happened and failed" is itself evidence.
 *
 * `ContentBlockMap` is merge-extensible, so unknown block types are rendered as
 * their JSON rather than dropped. Message `source` is never serialised as a
 * whole: assistant sources carry adapter-private `replayState` that has no
 * bearing on the judgement.
 *
 * @module dsh-drift-watch/render
 */

/** Fixed text in front of the rendered transcript in the judge's user message. */
export const REVIEW_PREAMBLE = [
  '以下是从会话头到当前的全部模型可见消息，按原顺序逐条渲染。',
  '每个 `[#序号 角色〔来源〕]` 之后是该条消息的内容块，块以 `〔块类型〕` 开头。',
  '未做任何截断或摘要；工具输出按配置可能被整条擦除（标记为「工具输出已擦除」）。',
].join('\n');

/** The marker that replaces a tool-role message's entire content when erased. */
export const ERASED_TOOL_RESULT = '〔工具输出已擦除〕';

/**
 * Source label of one `user` message, or `undefined` for a role that has no
 * meaningful source label (`system`, `assistant`).
 *
 * `source.kind` is a merge-extensible union, so the default branch renders the
 * bare kind instead of dropping the message.
 *
 * @param {any} message
 * @returns {string | undefined}
 */
export function sourceLabel(message) {
  const role = message?.role;
  if (role === 'system' || role === 'assistant') return undefined;
  const source = message?.source ?? {};

  if (role === 'tool') {
    const callId = message?.toolCallId ?? source.callId;
    return `callId=${callId} isError=${message?.isError === true}`;
  }
  if (role === 'developer') {
    return typeof source.kind === 'string' && source.kind.length > 0 ? source.kind : 'unknown';
  }
  if (role !== 'user') return undefined;

  switch (source.kind) {
    case 'user':
      return '用户';
    case 'retry':
      return '用户重试（空消息）';
    case 'agent-instructions': {
      const base = source.baseline === true ? 'AGENTS.md 基线' : 'AGENTS.md 增量';
      const paths = Array.isArray(source.changes)
        ? source.changes
          .map((change) => (change !== null && typeof change === 'object' ? change.path : undefined))
          .filter((path) => typeof path === 'string' && path.length > 0)
        : [];
      return paths.length > 0 ? `${base} paths=${paths.join(',')}` : base;
    }
    case 'skill-catalog':
      return source.update === true ? '技能目录（替换）' : '技能目录';
    case 'skill-invocation':
      return `技能正文 name=${source.name}`;
    case 'runtime-context': {
      if (source.form === 'snapshot' && Array.isArray(source.sections)) {
        const names = source.sections
          .map((section) => (section !== null && typeof section === 'object' ? section.name : undefined))
          .filter((name) => typeof name === 'string');
        return `运行时上下文 sections=${names.join(',')}`;
      }
      return '运行时上下文';
    }
    case 'time-context':
      return '时间上下文';
    case 'compact-checkpoint':
      return '压缩检查点（摘要，不是用户发言）';
    case 'goal':
      return `目标轮次 round=${source.round}`;
    case 'session-reference':
      return '跨会话引用 recall';
    case 'agent-message':
      return '子代理消息 relay';
    case 'subagent-settled':
      return '子代理结束通知';
    case 'repeat-tool-reminder':
      return '宿主重复调用提醒';
    case 'drift-watch':
      return 'drift-watch 纠偏提醒';
    default:
      return `上下文 kind=${typeof source.kind === 'string' && source.kind.length > 0 ? source.kind : 'unknown'}`;
  }
}

/**
 * Header line of one message: `[#i role]` or `[#i role〔label〕]`.
 *
 * @param {number} index 1-based position in the projection
 * @param {any} message
 * @returns {string}
 */
function messageHeader(index, message) {
  const role = String(message?.role ?? 'unknown');
  const label = sourceLabel(message);
  return label === undefined ? `[#${index} ${role}]` : `[#${index} ${role}〔${label}〕]`;
}

/**
 * One content block, verbatim. The marker line always starts with `〔`, and the
 * payload follows on the next line without escaping, indentation, folding, or
 * any length handling.
 *
 * @param {any} block
 * @returns {string}
 */
function renderBlock(block) {
  switch (block?.type) {
    case 'text':
      return `〔text〕\n${block.text}`;
    case 'reasoning':
      return `〔reasoning〕\n${block.text}`;
    case 'image': {
      const attachment = block.attachment ?? {};
      const parts = ['image'];
      if (typeof attachment.name === 'string') parts.push(`name=${attachment.name}`);
      parts.push(`mediaType=${attachment.mediaType}`);
      parts.push(`bytes=${attachment.bytes}`);
      parts.push(`width=${attachment.width}`);
      parts.push(`height=${attachment.height}`);
      if (block.offloaded === true) parts.push('offloaded=true');
      return `〔${parts.join(' ')}〕`;
    }
    case 'file': {
      const attachment = block.attachment ?? {};
      return `〔file name=${attachment.name} bytes=${attachment.bytes}〕`;
    }
    case 'tool-call':
      return `〔tool-call id=${block.id} name=${block.name}〕\n${block.arguments}`;
    case 'tool-addition':
      return `〔tool-addition name=${block.toolName}〕`;
    case 'tool-removal':
      return `〔tool-removal name=${block.toolName}〕`;
    default:
      return `〔unknown-block type=${String(block?.type)}〕\n${JSON.stringify(block)}`;
  }
}

/**
 * One message: header, then its blocks in content-array order.
 *
 * @param {any} message
 * @param {number} index 1-based position
 * @param {{includeToolResults?: boolean}} [options]
 * @returns {string}
 */
export function renderMessage(message, index, options = {}) {
  const header = messageHeader(index, message);
  // Tool output is the only content that may be erased, and only whole: the
  // header (call id + error flag) is kept so the call/result pairing survives.
  if (message?.role === 'tool' && options.includeToolResults !== true) {
    return `${header}\n\n${ERASED_TOOL_RESULT}`;
  }
  const content = message?.content;
  if (Array.isArray(content) === false || content.length === 0) {
    return `${header}\n\n〔空内容〕`;
  }
  return `${header}\n\n${content.map(renderBlock).join('\n\n')}`;
}

/**
 * Render every message, in order, separated by a blank line.
 *
 * @param {readonly any[]} messages `Session.deriveMessages()` output
 * @param {{includeToolResults?: boolean}} [options]
 * @returns {string}
 */
export function renderMessages(messages, options = {}) {
  if (Array.isArray(messages) === false) return '';
  return messages.map((message, index) => renderMessage(message, index + 1, options)).join('\n\n');
}

/**
 * The judge's user-message content: fixed preamble plus the whole transcript.
 *
 * @param {readonly any[]} messages `Session.deriveMessages()` output
 * @param {{includeToolResults?: boolean}} [options]
 * @returns {string}
 */
export function renderReviewInput(messages, options = {}) {
  const transcript = renderMessages(messages, options);
  return transcript.length === 0 ? REVIEW_PREAMBLE : `${REVIEW_PREAMBLE}\n\n${transcript}`;
}
