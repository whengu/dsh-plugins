/**
 * Static profile plugin for dsh (not a cordis dynamic package's host half).
 *
 * It imports `node:crypto`, so it must be installed as a normal profile
 * dependency and activated by an entry in the profile's `cordis.patch.yml`;
 * dynamic packages run where Node built-ins are unavailable.
 *
 * Problem: a status check (`list_agents`) and a timed-out inbox wait
 * (`wait_agent`) both end with the model holding no new result, so it asks the
 * same question again one step later. The repeat costs a step and buys nothing:
 * the completion notice is delivered by the runtime whether or not anyone
 * asks.
 *
 * Fix: on the step boundary after either watched action, deliver one short
 * reminder — the notice comes by itself, so keep working or stop the turn.
 *
 * Dispatching (`subagent` / `subagent_fork`) is deliberately not watched. Start
 * of a child is not polling, and a reminder on every delegation was noise the
 * model had to read past. The detection fallback that matched the dispatch
 * tool's fixed render text went with it: it existed only for that action.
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
 * Detection is by tool name only; there is no render-text fallback. A renamed
 * status or wait tool is therefore not detected (known limitation).
 *
 * Scope: listeners bind to the root context, so a subagent that polls its own
 * children gets the same reminder. That is intentional: the anti-polling rule
 * applies to any agent orchestrating children.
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
import z from '@deepseek-ai/schemastery'

/** Stable plugin id for the Loader row. */
export const name = 'subagent-wait-reminder'

/**
 * The two reminder switches' shipped defaults.
 *
 * `poll` is off: the status check fires often and its reminder was the noisy one
 * (user decision 2026-12-10). `wait` stays on: repeated waits that park the turn
 * are the failure that action exists for.
 *
 * Since 2026-12-15 (user decision, reversing the earlier code-only rule) both
 * switches are also editable on the plugins page: the `Config` fields below are
 * `volatile()` (exactly the fields the settings form projects), and
 * `lib/client.js` contributes the row configuration page. A page save touches
 * the profile's settings overlay through the settings service — nobody edits
 * `cordis.patch.yml` by hand for this, and the shipped defaults here remain
 * the fallback whenever no saved value exists. Values are read fresh on
 * every watched call (`readSwitches`), never cached at activation, so a
 * save takes effect on the next reminder decision.
 */
export const SWITCHES = Object.freeze({ poll: false, wait: true })

/** Row configuration schema: the two switches as page-editable volatile fields. */
export const Config = z.object({
  remindOnPoll: z.boolean().default(SWITCHES.poll).volatile(),
  remindOnWait: z.boolean().default(SWITCHES.wait).volatile(),
})

/**
 * Read one possibly-volatile config value: a `volatile()` field arrives as
 * a reference whose `get()` answers the current saved value; a plain value
 * (tests, hand-built configs) is taken as-is.
 * @param value - the raw config entry.
 * @param fallback - shipped default when the entry resolves to undefined.
 * @returns the entry as a strict boolean.
 */
function readVolatileBoolean(value, fallback) {
  const resolved = value !== null && typeof value === 'object' && typeof value.get === 'function' ? value.get() : value
  return resolved === undefined ? fallback === true : resolved === true
}

/**
 * Resolve the effective switches from whatever `apply` was handed:
 * a cordis `Config` object (volatile fields `remindOnPoll`/`remindOnWait`),
 * a plain test-seam object (`poll`/`wait`), or nothing (shipped defaults).
 * @param source - config object, plain switches, or undefined.
 * @returns {{ poll: boolean, wait: boolean }}
 */
function readSwitches(source) {
  if (source === null || typeof source !== 'object') return { ...SWITCHES }
  if ('remindOnPoll' in source || 'remindOnWait' in source) {
    return {
      poll: readVolatileBoolean(source.remindOnPoll, SWITCHES.poll),
      wait: readVolatileBoolean(source.remindOnWait, SWITCHES.wait),
    }
  }
  return {
    poll: (source.poll ?? SWITCHES.poll) === true,
    wait: (source.wait ?? SWITCHES.wait) === true,
  }
}

/**
 * Required services: the tool registry for the interrupt tool, and the subagent
 * service it delegates to. Cordis activates the plugin only once both exist, so
 * on a profile without a subagent service this plugin does not activate at all —
 * see README「已知限制」.
 */
export const inject = ['tools', 'subagents']

/** Source tag for injected messages; `form: 'notice'` is the runtime vocabulary. */
const REMINDER_SOURCE = { kind: 'subagent-wait-reminder' }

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

/**
 * The reminder texts are read by the model, not by a human reading release
 * notes: one sentence, and only the thing the model must stop doing. Length is
 * asserted in the tests so a later edit cannot quietly turn them back into
 * paragraphs.
 */
const POLL_REMINDER = [
  '<system-reminder>',
  '不要反复查询子智能体状态，完成通知会自动送达；要中止就用 interrupt_agent。',
  '</system-reminder>',
].join('\n')

const WAIT_REMINDER = [
  '<system-reminder>',
  '不要反复调用 wait_agent，完成通知会自动送达。',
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
  const text = action === 'poll' ? POLL_REMINDER : WAIT_REMINDER
  const summary = action === 'poll' ? 'subagent status poll: avoid repeating it' : 'inbox wait: avoid repeating it'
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
 * @returns 'poll' | 'wait' | null.
 */
function classify(exec, result) {
  if (result?.isError === true) return null
  if (POLL_TOOLS.has(exec?.name)) return 'poll'
  if (WAIT_TOOLS.has(exec?.name)) return 'wait'
  return null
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
      // The caller may have been stopped while resolving; sending the interrupt
      // anyway would act on a turn that is already gone.
      if (exec.signal?.aborted) throw exec.signal.reason ?? new Error(`${INTERRUPT_TOOL} aborted before dispatch`)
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
 * De-duplication is per step and per action kind: a step that checks status
 * three times gets one reminder, not three identical ones. `tools/post-execute`
 * fires once per execution and carries no step identity, so the latch is
 * cleared at `agent/pre-step`. Pre-step is used here only to reset state —
 * never to detect calls, whose records cannot appear in its payload (see the
 * header note).
 *
 * @param ctx - the plugin context.
 */
export function apply(ctx, config) {
  // The tool comes first: a failed registration must surface before any
  // listener is wired, so a half-activated plugin is never mistaken for work.
  registerInterruptTool(ctx)

  /**
   * Which watched actions inject, resolved fresh on every watched call:
   * in production `config` is the cordis-resolved `Config` whose volatile
   * fields answer the plugins-page values; tests pass a plain switches
   * object through the same seam. Reading per call (instead of caching
   * at activation) is what makes a page save effective without reload.
   */

  /**
   * Action kinds already announced for an agent within its current step, each
   * with a timestamp. The pre-step clear below is the normal expiry; the
   * timestamp is only a fallback ceiling. If a future host stops handing the
   * same agent object to both sides, the clear would silently never match and
   * reminders would stop forever — the ceiling turns that into "remind again
   * after a while" instead. Ten minutes is far longer than any single step, so
   * in practice only the pre-step path ever fires.
   * @type {WeakMap<object, Map<string, number>>}
   */
  const latched = new WeakMap()
  const LATCH_TTL_MS = 10 * 60 * 1000

  ctx.on('tools/post-execute', async (exec, result, next) => {
    const action = exec?.agent === void 0 ? null : classify(exec, result)
    const downstream = await next()
    // Switched off means no reminder at all — not a reminder deferred to the
    // next step, and not a latched entry that would suppress a later one.
    if (action === null || !readSwitches(config)[action]) return downstream
    // A downstream block rejects this call after the fact; reminding about a
    // call that will not stand both confuses and spends the latch.
    if (downstream?.kind === 'block') return downstream
    const agent = exec.agent
    if (agent === null || (typeof agent !== 'object' && typeof agent !== 'function')) return downstream
    let held = latched.get(agent)
    if (held === void 0) {
      held = new Map()
      latched.set(agent, held)
    }
    const now = Date.now()
    const announcedAt = held.get(action)
    if (announcedAt !== undefined && now - announcedAt < LATCH_TTL_MS) return downstream
    held.set(action, now)
    return {
      ...downstream,
      additionalContexts: [reminderMessage(action), ...downstream.additionalContexts ?? []],
    }
  })

  // Each step boundary begins a fresh step: allow one reminder per action again.
  ctx.on('agent/pre-step', (payload, next) => {
    latched.delete(payload?.agent)
    return next()
  })
}
