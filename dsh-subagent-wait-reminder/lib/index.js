/**
 * Static profile plugin for dsh (not a cordis dynamic package's host half).
 *
 * It imports `node:crypto`, so it must be installed as a normal profile
 * dependency and activated by an entry in the profile's `cordis.patch.yml`;
 * dynamic packages run where Node built-ins are unavailable.
 *
 * Problem: after a `subagent` dispatch the parent's tool result is the bare
 * text `started subagent <id>` — a dead end. The completion notice is
 * reliable, but nothing at the decision point tells the model to wait for it,
 * so it reaches for `list_agents` to feel like it is making progress.
 *
 * Fix: on the step boundary after either watched action — creating a subagent
 * (`subagent` / `subagent_fork`), checking status (`list_agents`), or waiting on
 * the caller's inbox (`wait_agent`) — deliver one reminder telling the model to
 * wait for the completion notice instead of polling or parking the turn.
 *
 * The third action was added after dsh exposed `wait_agent` to the model: a
 * timed-out wait followed by another wait has the same shape as the polling
 * this plugin was written to stop. The tool stays available (it has legitimate
 * `run_code` uses); the reminder is the intervention, as before.
 *
 * Mechanism — cited by lookup rather than by line number, because line numbers
 * drift across releases. Check like this: `dsh --version`, then grep. An anchor
 * that no longer hits means upstream changed shape and the claim beside it needs
 * re-checking — do not trust this comment as evidence.
 *
 *   - `tools/post-execute` is a waterfall over every completed call. It fires
 *     once per actual execution, so no per-call de-duplication state is needed.
 *     Signature: grep `'tools/post-execute'` in dsh-tool-cordis
 *     `lib/types/api-catalog.js` (one hit, read its `signature`).
 *   - A `PostToolDecision` may carry `additionalContexts: UserMessage[]`
 *     (grep `PostToolDecision`, same file). The registry merges them onto the
 *     result (grep `decisionContexts` in dsh-tools `lib/pipeline.js`); the loop
 *     accepts each at the step boundary (grep `inbox.splice("next-step"` in
 *     dsh-agent-loop `lib/index.js`), so the reminder is present in the model's
 *     next request.
 *   - `agent/pre-step` is NOT usable for detection: its payload is
 *     `messages: UserMessage[]` taken from `inbox.claim()` — inbound user
 *     traffic (grep `'agent/pre-step'` in api-catalog; grep `inbox.claim(` in
 *     dsh-agent-loop). `tool-call` blocks live in AssistantMessage and results
 *     in `role: 'tool'`, so neither can appear there. The canonical reminder
 *     plugin detects in post-execute and uses the pre-step batch only to spot
 *     real user input (grep `ctx.on("tools/post-execute"` in
 *     dsh-repeat-tool-reminder `lib/index.js`).
 * * Detection is by tool name, with one fallback: the dispatch tool's fixed
 * result render survives a reconfigured `toolName`. `list_agents` has no such
 * fallback — a renamed status tool is not detected (known limitation).
 *
 * Scope: listeners bind to the root context, so a subagent that dispatches or
 * polls its own children gets the same reminder. That is intentional: the
 * anti-polling rule applies to any agent orchestrating children.
 *
 * Second responsibility (v0.2.0): register the `interrupt_agent` tool.
 *
 * dsh v0.2.2-rc.1 turned model-side interruption off in its own compositions —
 * `dsh-base` and the shipped `standard` / `ptc` / `cordis` presets set
 * `config.interrupt: false` on `tool-subagent-control`, and the plugin's own
 * default of `true` no longer applies to a web profile. The only path the
 * upgrade guide offers is overriding the whole preset declaration, whose
 * `config` is replaced wholesale: that trades one tool for a copy of the
 * builtin plugin list which "does not automatically merge future changes"
 * (`@deepseek-ai/dsh-agent-preset-registry` README, limitations). This plugin
 * instead registers the tool itself and never touches a preset declaration.
 *
 * Contract, read off the runtime this targets (dsh 0.2.2-rc.5):
 *
 *   - The builtin tool is ~30 lines over two `subagents` calls: resolve the
 *     name, then interrupt as an ancestor (`dsh-tool-subagent-control`, the
 *     `interrupt_agent` registration). Name resolution grants nothing — the
 *     service authorizes the resolved Session id (`dsh-subagent` README).
 *   - `tools.register()` fails on a duplicate within one layer; across layers
 *     the nearer definition shadows (`dsh-tools` register(), `dsh-scope`
 *     README). So if a future dsh re-enables the builtin tool inside a preset,
 *     that definition wins and this one is shadowed — a quiet, correct
 *     retirement. A same-layer clash instead throws, which is the loud failure
 *     this plugin wants.
 *   - Registration is a fiber effect, so patch reloads re-run `apply()`
 *     without stacking a second definition.
 *   - Only the model-side tool is added. The builtin prompt section
 *     `subagent:identity` is deliberately NOT re-registered: the official
 *     plugin registers it before the interrupt gate, so a web profile already
 *     has it and a duplicate would be noise.
 *   - Registration lands in the layer this plugin's context lives in — the
 *     global layer, because a profile patch row is mounted in the root
 *     composition. `dsh-tools`' `view()` starts from
 *     `layers.global.tools.entries()` for every scope, so a preset-bound Agent
 *     inherits this tool; that is why it also reaches presets that mount no
 *     delegation group. Nothing in a preset filters the inherited global layer
 *     — the only `tools.restrict()` call site in the whole installation is
 *     `dsh-subagent`'s child-agent `toolFilter`. Nearest layer wins on a name
 *     clash (agent > preset > global), decided at read time in `view()`.
 *   - The dispatch reminder above already tells the model to reach for
 *     `interrupt_agent` only when aborting is the point; before v0.2.0 that
 *     sentence named a tool the model did not have.
 *
 * Runtime dependencies: `node:crypto`, plus `defineTool` from
 * `@deepseek-ai/dsh-tools` — supplied by the host at runtime, listed as an
 * optional peer, with `engines.dsh` as the real gate. Using the host's
 * `defineTool` rather than hand-building a definition keeps argument validation
 * and schema projection on the host's own code path (this is also how
 * `dsh-read-img` registers its tool). Tests reach the same module through
 * `test/host-packages.mjs`, which aliases the specifier to the installed dsh and
 * fails with the search path when it cannot — no stub, no silent skip.
 *
 * @module dsh-subagent-wait-reminder
 */

import { randomUUID } from 'node:crypto'

import { defineTool } from '@deepseek-ai/dsh-tools'

/** Stable plugin id for the Loader row. */
export const name = 'subagent-wait-reminder'

/**
 * Required services: the tool registry for the interrupt tool, and the subagent
 * service it delegates to. Cordis activates the plugin only once both exist, so
 * on a profile without a subagent service this plugin does not activate at all —
 * see README「已知限制」.
 */
export const inject = ['tools', 'subagents']

/** Source tag for injected messages; `form: 'notice'` is the runtime vocabulary. */
const REMINDER_SOURCE = { kind: 'subagent-wait-reminder' }

/** Tools whose completion injects the dispatch reminder (`subagent` is the delegation default). */
const DISPATCH_TOOLS = new Set(['subagent', 'subagent_fork'])

/** The status-query tool whose call injects the poll reminder. */
const POLL_TOOLS = new Set(['list_agents'])

/** The inbox-wait tool whose call injects the wait reminder. */
const WAIT_TOOLS = new Set(['wait_agent'])

/** Model-facing name of the interruption tool, deliberately the builtin's name. */
const INTERRUPT_TOOL = 'interrupt_agent'

/** What the model is told the tool does; the constraints are the point. */
const INTERRUPT_DESCRIPTION = [
  'Ask a subagent in your tree to stop its current work.',
  'Returns as soon as the request is accepted, not when the target is quiet.',
  'A local child stops only its current turn and stays available for follow-ups through send_message;',
  'an external execution stops permanently and cannot receive follow-ups.',
  'Agents the target created keep running.',
  'Interrupting an agent that already finished is an accepted no-op.',
].join(' ')

/** Argument doc for the target. */
const INTERRUPT_TARGET_DOC = 'The name of an agent created under you, as reported by list_agents: a direct child such as "reviewer", or a deeper descendant such as "reviewer/checker".'

/** Fixed render of a successful dispatch (`started subagent <id>`), the rename fallback. */
const DISPATCH_RENDER_PREFIX = 'started subagent '

const DISPATCH_REMINDER = [
  '<system-reminder>',
  '你刚派发了子智能体。子智能体完成时，系统会主动把完成通知送进本会话——通知与是否查询无关，不需要任何查询来触发。',
  '等待期间继续做独立工作；没有独立工作就结束本轮，收到通知后再继续。',
  '只有需要中止时才用 interrupt_agent。',
  '</system-reminder>',
].join('\n')

const POLL_REMINDER = [
  '<system-reminder>',
  '你刚查询了子智能体状态。查询到的运行中状态不改变你要做的事：等系统送达的完成通知。',
  '完成通知由系统在子智能体结束时主动送达，与是否查询无关；重复查询不会加速它结束。',
  '避免再次查询——继续做独立工作，没有独立工作就结束本轮。',
  '</system-reminder>',
].join('\n')

const WAIT_REMINDER = [
  '<system-reminder>',
  '你刚调用了等待工具。等待本身不会带来子智能体的结果：完成通知由系统在子智能体结束时主动送达，与是否等待、等待多久无关。',
  '避免反复调用 wait_agent 或用等待把本轮挂起；超时后再等一次不会加速通知结束。',
  '继续做独立工作；没有独立工作就结束本轮，收到完成通知后再继续。',
  '</system-reminder>',
].join('\n')

/**
 * Build one frozen reminder message.
 *
 * The shape mirrors what the runtime's own factory produces (`role: 'user'`,
 * text content blocks, a producer-named source). Frozen here because context
 * messages are published to the session log.
 *
 * @param action - which watched action triggered this reminder.
 * @returns a user-role message carrying the reminder text.
 */
function reminderMessage(action) {
  const text = action === 'dispatch' ? DISPATCH_REMINDER : action === 'poll' ? POLL_REMINDER : WAIT_REMINDER
  const summary = action === 'dispatch'
    ? 'subagent dispatch: wait for the completion notice'
    : action === 'poll'
      ? 'subagent status poll: avoid repeating it'
      : 'inbox wait: avoid repeating it'
  return Object.freeze({
    id: randomUUID(),
    role: 'user',
    content: Object.freeze([
      Object.freeze({ type: 'text', text }),
    ]),
    source: Object.freeze({
      ...REMINDER_SOURCE,
      form: 'notice',
      summary,
    }),
  })
}

/**
 * Classify one completed call, or return null when it is not a watched action.
 *
 * Failed or denied calls carry no live child to wait for, so they get no
 * reminder; denied calls still flow through this waterfall.
 *
 * @param exec - the tool execution (carries `name`, `agent`).
 * @param result - the tool result (carries `content`, `isError`).
 * @returns 'dispatch' | 'poll' | 'wait' | null.
 */
function classify(exec, result) {
  if (result.isError === true) return null
  if (DISPATCH_TOOLS.has(exec.name)) return 'dispatch'
  if (POLL_TOOLS.has(exec.name)) return 'poll'
  if (WAIT_TOOLS.has(exec.name)) return 'wait'
  // Rename fallback: only the dispatch tool renders this fixed text.
  const text = (result.content ?? []).filter((block) => block?.type === 'text').map((block) => block.text).join('\n')
  return text.startsWith(DISPATCH_RENDER_PREFIX) ? 'dispatch' : null
}

/**
 * Register `interrupt_agent` in the layer this plugin is activated in (the
 * global layer for a profile patch row) and hand the work to the subagent
 * service, which owns residency and the ancestor-only authority check.
 *
 * Nothing here decides whether the target stops: `interrupt()` is accepted or
 * rejected by the service, and errors (unknown name, unauthorized caller,
 * unavailable root) surface as a failed tool call rather than a swallowed one.
 *
 * Argument validation comes from `defineTool` wrapping `execute`, and that is
 * load-bearing: the service treats any name it cannot resolve in the tree as a
 * literal Session id, so a missing `agent` must not reach `resolveName()`.
 *
 * @param ctx - the plugin context, carrying `tools` and `subagents`.
 * @returns the registered definition, for assertions and availability checks.
 */
function registerInterruptTool(ctx) {
  const definition = defineTool({
    name: INTERRUPT_TOOL,
    description: INTERRUPT_DESCRIPTION,
    parameters: {
      agent: {
        type: 'string',
        required: true,
        description: INTERRUPT_TARGET_DOC,
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          accepted: { type: 'boolean', required: true },
        },
      },
      render: (args) => [{ type: 'text', text: `interrupt requested for agent ${args.agent}` }],
    },
    async execute(args, exec) {
      const caller = exec?.agent
      if (caller === undefined) {
        throw new Error(`${INTERRUPT_TOOL} requires a calling agent (exec.agent was undefined)`)
      }
      const targetId = await ctx.subagents.resolveName(caller, args.agent, exec.signal)
      ctx.subagents.interrupt(targetId, { kind: 'ancestor', agent: caller })
      return { accepted: true }
    },
  })
  ctx.tools.register(definition)
  return definition
}

/**
 * Register the listeners.
 *
 * De-duplication is per step and per action kind: a step that fans out five
 * children gets one reminder, not five identical ones. `tools/post-execute`
 * fires once per execution and carries no step identity, so the latch is
 * cleared at `agent/pre-step`. Pre-step is used here only to reset state —
 * never to detect calls, whose records cannot appear in its payload (see the
 * header note).
 *
 * @param ctx - the plugin context.
 */
export function apply(ctx) {
  // The tool comes first: a failed registration must surface before any
  // listener is wired, so a half-activated plugin is never mistaken for work.
  registerInterruptTool(ctx)

  /** Action kinds already announced for an agent within its current step. */
  const latched = new WeakMap()

  ctx.on('tools/post-execute', async (exec, result, next) => {
    const action = exec.agent === void 0 ? null : classify(exec, result)
    const downstream = await next()
    if (action === null) return downstream
    const agent = exec.agent
    let held = latched.get(agent)
    if (held === void 0) {
      held = new Set()
      latched.set(agent, held)
    }
    if (held.has(action)) return downstream
    held.add(action)
    return {
      ...downstream,
      additionalContexts: [reminderMessage(action), ...downstream.additionalContexts ?? []],
    }
  })

  // Each step boundary begins a fresh step: allow one reminder per action again.
  ctx.on('agent/pre-step', ({ agent }, next) => {
    latched.delete(agent)
    return next()
  })
}
