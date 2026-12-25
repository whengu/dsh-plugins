/**
 * Runtime tool-visibility manager for dsh-mcp-tool-groups.
 *
 * One manager belongs to one configuration generation. It owns the loader
 * tool definitions, per-Agent loaded/hidden state, and the scoped restrictions
 * applied through `agent.ctx.tools.restrict({ deny })`. The plugin entry
 * (`lib/index.js`) registers the loader tools and swaps managers when DSH
 * commits a new volatile `groups` configuration.
 *
 * @module dsh-mcp-tool-groups/runtime
 */

import { defineTool } from '@deepseek-ai/dsh-tools'
import {
  groupMatches,
  RESERVED_TOOL_NAME,
} from './config.js'

const PREFIX = 'dsh-mcp-tool-groups'
/** Maximum length (UTF-16 code units) of a description summary in a loader result. */
const SUMMARY_LIMIT = 160
/** Shown when a tool definition carries no description. */
const NO_DESCRIPTION = '（无描述）'

/**
 * Summarize one tool description the same way DSH's MCP on-demand catalog
 * does: trim the whole description, take its first line, collapse whitespace,
 * and cap at SUMMARY_LIMIT UTF-16 code units without splitting a surrogate
 * pair. An empty description is an intentional placeholder in this plugin so
 * every listed tool still pairs a name with a description field.
 * @param {unknown} description
 * @returns {string}
 */
function summarizeDescription(description) {
  const text = typeof description === 'string' ? description : ''
  const [first = ''] = text.trim().split('\n', 1)
  const line = first.replace(/\s+/g, ' ').trim()
  if (line.length === 0) return NO_DESCRIPTION
  if (line.length <= SUMMARY_LIMIT) return line
  let cut = line.slice(0, SUMMARY_LIMIT - 3)
  if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1)
  return `${cut}...`
}

/** @param {readonly { name: string, description?: unknown }[]} tools @returns {string} */
function formatToolLines(tools) {
  return tools.map((tool) => `- ${tool.name}: ${summarizeDescription(tool.description)}`).join('\n')
}

/** @param {any} ctx @param {string} message */
export function warn(ctx, message) {
  try {
    ctx.logger?.warn?.(`${PREFIX}: ${message}`)
  } catch {
    // Logging must never break a tool registration or Agent lifecycle event.
  }
}

/**
 * Snapshot every globally registered tool name.
 *
 * The unscoped view lists every global/maintained registration, including
 * tools offered by included per-Agent registries. Before a root registry is
 * selected the lookup throws `TOOL_REGISTRY_UNAVAILABLE`; that is a normal
 * startup state, and the later `tools/change` event re-runs the refresh.
 *
 * @param {any} ctx
 * @returns {string[]}
 */
export function unscopedToolNames(ctx) {
  try {
    return ctx.tools.getAll().map((tool) => tool.name)
  } catch {
    return []
  }
}

/**
 * Names visible to one Agent right now (inherited global and preset-scoped
 * registrations, minus existing restrictions). Reading through the Agent's
 * own scope is what lets wildcard groups see MCP tools mounted inside its
 * preset, not only globally mounted servers.
 *
 * @param {any} ctx
 * @param {any} agent
 * @returns {string[]}
 */
export function agentToolNames(ctx, agent) {
  try {
    return ctx.tools.getAll(agent).map((tool) => tool.name)
  } catch {
    return []
  }
}

/** @param {Set<string>} left @param {Set<string>} right */
function sameSet(left, right) {
  if (left.size !== right.size) return false
  for (const value of left) if (!right.has(value)) return false
  return true
}

/**
 * Build the runtime manager for one parsed configuration generation.
 *
 * @param {any} ctx
 * @param {Array<any>} groups - compiled groups from `parseConfig`.
 */
export function createGroupManager(ctx, groups) {
  const loaderNames = new Set(groups.map((group) => group.loader))
  /** Definitions built by `loaderTool`, used to verify the loader a given Agent resolves is ours. */
  const loaderDefinitions = new Map()
  /** @type {Map<any, { loaded: Set<string>, hidden: Set<string>, warned: Set<string>, dispose: (() => void) | undefined }>} */
  const states = new Map()
  let updating = false
  let disposed = false

  /**
   * Whether this Agent resolves our loader definition for a group.
   *
   * A preset-scoped tool with the same name shadows the global loader, and
   * another restriction can hide it. Hiding a group whose loader is not
   * reachable would strand its tools with no way to reveal them, so the group
   * stays visible instead. Before `loaderTool` is called (unit tests driving
   * the manager alone) the definition is unknown and the check is skipped.
   */
  function loaderAvailable(group, agent) {
    const definition = loaderDefinitions.get(group.name)
    if (definition === undefined || typeof ctx.tools.get !== 'function') return true
    try {
      return ctx.tools.get(group.loader, agent) === definition
    } catch {
      return false
    }
  }

  /**
   * Compute the deny set for one Agent from its loaded groups, the current
   * tool registry, and names it already had hidden. Keeping previously hidden
   * names while their group stays unloaded closes the gap when an MCP server
   * briefly unregisters a tool before re-registering it during reconnect.
   */
  function computeHidden(state, agent, allNames) {
    const hidden = new Set()
    for (const group of groups) {
      if (state.loaded.has(group.name)) continue
      if (!loaderAvailable(group, agent)) {
        if (!state.warned.has(group.name)) {
          state.warned.add(group.name)
          warn(ctx, `loader "${group.loader}" is unavailable for agent "${agent?.id ?? 'unknown'}"; leaving group "${group.name}" visible`)
        }
        continue
      }
      state.warned.delete(group.name)
      // Exact names are denied even before they register, so a tool that
      // appears later starts hidden without waiting for a refresh.
      for (const tool of group.tools) hidden.add(tool)
      for (const toolName of allNames) {
        if (groupMatches(group, toolName)) hidden.add(toolName)
      }
      for (const previous of state.hidden) {
        if (groupMatches(group, previous)) hidden.add(previous)
      }
    }
    // Safety net: a loader or the reserved program entry must never be hidden.
    for (const loader of loaderNames) hidden.delete(loader)
    hidden.delete(RESERVED_TOOL_NAME)
    return hidden
  }

  /**
   * Bring one Agent's restriction in line with its loaded set.
   * @param {any} agent
   * @param {{ loaded: Set<string>, hidden: Set<string>, warned: Set<string>, dispose: (() => void) | undefined }} state
   */
  function syncAgent(agent, state) {
    if (disposed) return
    const allNames = agentToolNames(ctx, agent)
    const hidden = computeHidden(state, agent, allNames)
    const applied = state.dispose !== undefined
    if (sameSet(hidden, state.hidden) && applied === (hidden.size > 0)) return

    updating = true
    try {
      const previous = state.dispose
      state.dispose = undefined
      if (previous !== undefined) previous()
      if (hidden.size > 0) {
        // Public per-agent visibility mechanism. `agent.ctx` is scoped to this
        // Agent, so the restriction never leaks to other Agents.
        state.dispose = agent.ctx.tools.restrict({ deny: [...hidden] })
      }
    } catch (error) {
      // If applying the new mask failed, the old one was already removed.
      state.hidden = new Set()
      throw error
    } finally {
      updating = false
    }
    state.hidden = hidden
  }

  /** Refresh every live Agent after a registry change. */
  function refreshAll() {
    if (disposed || updating) return
    for (const [agent, state] of states) {
      try {
        syncAgent(agent, state)
      } catch (error) {
        warn(ctx, `could not refresh tool visibility for agent "${agent?.id ?? 'unknown'}": ${String(error)}`)
      }
    }
  }

  /**
   * Register or return the state for one Agent and apply the default mask.
   * @param {any} agent
   */
  function ensureAgent(agent) {
    if (disposed) {
      throw new Error(`${PREFIX}: 配置已更新，请重新调用当前 loader`)
    }
    let state = states.get(agent)
    if (state === undefined) {
      state = { loaded: new Set(), hidden: new Set(), warned: new Set(), dispose: undefined }
      states.set(agent, state)
    }
    syncAgent(agent, state)
    return state
  }

  /**
   * Visible tools of this group for the given Agent right now. A registry
   * read failure is reported separately from a successful empty result.
   * @param {any} group
   * @param {any} agent
   * @returns {{ tools: any[], failed: boolean }}
   */
  function currentGroupTools(group, agent) {
    try {
      const tools = ctx.tools.getAll(agent)
        .filter((tool) => groupMatches(group, tool.name))
        .sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0))
      return { tools, failed: false }
    } catch {
      return { tools: [], failed: true }
    }
  }

  /**
   * Execute one group loader for the calling Agent.
   * @param {any} group
   * @param {any} agent
   * @returns {string}
   */
  function load(group, agent) {
    if (disposed) {
      throw new Error(`${group.loader}: 配置已更新，请重新调用当前 loader`)
    }
    if (agent === undefined || agent === null) {
      throw new Error(`${group.loader}: 必须在 agent 会话中调用（当前调用没有调用者 agent）`)
    }
    let state
    try {
      state = ensureAgent(agent)
    } catch (error) {
      throw new Error(`${group.loader}: 无法为当前 agent 应用工具可见性控制：${error instanceof Error ? error.message : String(error)}`)
    }

    if (state.loaded.has(group.name)) {
      const { tools, failed } = currentGroupTools(group, agent)
      if (failed) {
        return `「${group.name}」组已经加载，但暂时无法读取当前工具列表，无法确认组内可用工具；工具就绪后会自动加入你的工具列表，无需再次调用。`
      }
      if (tools.length === 0) {
        return `「${group.name}」组已经加载，但当前没有可用的组内工具；工具出现后会自动加入你的工具列表，无需再次调用。`
      }
      return `「${group.name}」组已经加载，无需再次调用。当前可用工具（${tools.length} 个）：\n${formatToolLines(tools)}`
    }

    state.loaded.add(group.name)
    try {
      syncAgent(agent, state)
    } catch (error) {
      // Roll the loaded mark back so the group is not reported loaded while
      // its tools remain hidden by a failed restriction update.
      state.loaded.delete(group.name)
      try {
        syncAgent(agent, state)
      } catch {
        // Keep the original failure as the reported one.
      }
      throw new Error(`${group.loader}: 无法切换到该组的工具列表：${error instanceof Error ? error.message : String(error)}`)
    }

    const { tools, failed } = currentGroupTools(group, agent)
    if (failed) {
      return `已加载「${group.name}」组，但暂时无法读取当前工具列表，无法确认组内可用工具；工具就绪后会自动加入你的工具列表，无需再次调用。`
    }
    if (tools.length === 0) {
      return `「${group.name}」组已标记为加载，但当前没有可用的组内工具；工具出现后会自动加入你的工具列表，无需再次调用。`
    }
    return `已加载「${group.name}」组（${tools.length} 个工具）。这些工具已加入你的工具列表，可直接调用：\n${formatToolLines(tools)}`
  }

  /**
   * Build the global loader tool definition for one group.
   * @param {any} group
   */
  function loaderTool(group) {
    const definition = defineTool({
      name: group.loader,
      description: group.description,
      parameters: {},
      output: {
        schema: { type: 'string' },
        render: (_args, value) => [{ type: 'text', text: value }],
      },
      async execute(_args, exec) {
        return load(group, exec.agent)
      },
    })
    loaderDefinitions.set(group.name, definition)
    return definition
  }

  /** Remove one Agent's state and release its restriction. */
  function releaseAgent(agent) {
    const state = states.get(agent)
    if (state === undefined) return
    states.delete(agent)
    const dispose = state.dispose
    state.dispose = undefined
    if (dispose === undefined) return
    updating = true
    try {
      dispose()
    } catch (error) {
      warn(ctx, `could not release the restriction for agent "${agent?.id ?? 'unknown'}": ${String(error)}`)
    } finally {
      updating = false
    }
  }

  /** Release every restriction owned by this manager instance. */
  function shutdown() {
    if (disposed) return
    disposed = true
    updating = true
    try {
      for (const state of states.values()) {
        const dispose = state.dispose
        state.dispose = undefined
        if (dispose === undefined) continue
        try {
          dispose()
        } catch {
          // Teardown continues for the remaining Agents.
        }
      }
      states.clear()
    } finally {
      updating = false
    }
  }

  return {
    releaseAgent,
    refreshAll,
    shutdown,
    ensureAgent,
    onCreated(agent) {
      if (disposed || agent === undefined || agent === null) return
      ensureAgent(agent)
    },
    loaderTool,
    load,
    get size() {
      return states.size
    },
  }
}
