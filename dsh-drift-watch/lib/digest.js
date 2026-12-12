/**
 * Model-facing text: the correction judge's criteria, the fixed output
 * contract, and the one fixed reminder text.
 *
 * Two rules are load-bearing:
 *
 *   - The judge's **output contract** is appended by code, never configured.
 *     A user may rewrite the criteria, but cannot change the JSON shape the
 *     parser enforces; that keeps prompt and parser from drifting apart.
 *   - The reminder is fixed text with no placeholders. A reminder that carried
 *     the judge's evidence would copy session content into the conversation
 *     (and into the plugin's own state), which the design forbids.
 *
 * @module dsh-drift-watch/digest
 */

/**
 * Default criteria handed to the judge as `messages[0]`.
 *
 * It describes the whole current projection — not a recent window — and draws
 * the one boundary that matters: legitimate polishing is progress, repetition
 * without advancement is drift. The output contract is appended separately by
 * {@link reviewSystem}.
 */
export const DEFAULT_REVIEW_PROMPT = [
  '你是一名纠偏审查员。下面给你的是这条会话从会话头到当前的全部模型可见消息，按原顺序逐条渲染；不是“最近一段过程”，也不要求只看最近的步骤。',
  '工具输出可能已被整条擦除（标记为「工具输出已擦除」），其余内容未做任何截断、摘要或改写。',
  '你的任务是判断主模型是否在同一类动作上反复、没有实质推进。',
  'aligned：仍在向目标推进。包括正当的打磨——为同一个目标多轮修改同一文件、逐步收紧实现、先写再改，只要每轮有实质进展就算 aligned。',
  'drifting：同一类动作来回做且没有实质推进，例如重复读同一文件、重复同样的失败尝试、在同一个错误上反复、改来改去回到同一处、只换措辞不改结论。',
  'unclear：信息不足，无法判断。',
].join('\n');

/** Fixed output contract appended to every judge prompt by {@link reviewSystem}. */
export const REVIEW_CONTRACT = [
  '输出契约：',
  '只输出一行 JSON，不要代码块、不要解释、不要任何其它字段：',
  '{"verdict":"aligned|drifting|unclear"}',
  'verdict 只能是 aligned / drifting / unclear 三者之一。',
  '不得输出 reason、suggested_next、解释文字或其它字段；不得索要更多上下文或更多输入。',
].join('\n');

/**
 * Fixed reminder inserted as a user message when the judge says `drifting`.
 *
 * No evidence, no counts, no placeholders: the model is told what to do, not
 * what the judge thought. Every character is part of the product wording.
 */
export const DEFAULT_REVIEW_REMINDER = [
  '<system-reminder>',
  '【系统提示】已偏离目标：你在同一个问题上来回打转，没有实质推进。回到目标上继续。',
  '</system-reminder>',
].join('\n');

/** `{{name}}` placeholder syntax, retained only to reject it in configured text. */
const PLACEHOLDER_PATTERN = /\{\{([A-Za-z][A-Za-z0-9_]*)\}\}/g;

/**
 * Placeholder names used in one template, in first-appearance order, deduplicated.
 *
 * @param {string} template
 * @returns {string[]}
 */
export function placeholdersOf(template) {
  const seen = new Set();
  for (const match of String(template ?? '').matchAll(PLACEHOLDER_PATTERN)) seen.add(match[1]);
  return [...seen];
}

/**
 * The judge's complete system prompt: the configured criteria plus the fixed
 * output contract.
 *
 * @param {string} criteria the configurable half
 * @returns {string}
 */
export function reviewSystem(criteria) {
  const head = String(criteria ?? '').replace(/\r\n/g, '\n').trim();
  return head.length === 0 ? REVIEW_CONTRACT : `${head}\n\n${REVIEW_CONTRACT}`;
}
