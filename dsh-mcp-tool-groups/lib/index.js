/**
 * dsh-mcp-tool-groups — hide configured MCP tool groups by default and expose
 * each group only after its loader tool is called by the agent.
 *
 * Configuration uses DSH's official plugin Config mechanism: `groups` is a
 * volatile field in `Config`, edited by the Plugins-page row form through the
 * settings service, persisted in the profile/home Cordis patch, and committed
 * live by the Loader. The default is two groups (browser and remote SiYuan
 * note); users may add, edit, or delete any number of groups with exact tool
 * names and wildcard/prefix patterns. `loader/volatile-update` swaps the live
 * tool generation so new groups and loader tools take effect without
 * restarting the Host.
 *
 * Visibility mechanism (DSH 0.3.0-rc.4 public APIs only):
 *   - Every group registers one global loader tool. Loaders are never hidden.
 *   - Each live Agent gets one scoped restriction through `agent.ctx.tools
 *     .restrict({ deny })` holding the names of every unloaded group's tools.
 *     Because a restriction is scoped to its Agent, loading a group affects
 *     only the caller: other sessions, subagents, and forks keep their own set.
 *   - A loader call adds the group to that Agent's loaded set and recomputes
 *     the restriction. The next model step captures the new tool list.
 *   - `tools/change` refreshes every Agent's deny set when MCP reconnects or
 *     registers tools later, so wildcard groups stay current. Agent-scoped
 *     discovery also covers MCP tools mounted in an Agent preset scope.
 *   - Restriction disposers are released on Agent disposal, on configuration
 *     swaps, and on plugin unload, restoring the original tool visibility.
 *
 * This plugin only changes visibility for context economy. It adds no
 * approval, policy, or execution interception.
 *
 * @module dsh-mcp-tool-groups
 */

import {
  defaultConfig,
  parseConfig,
  toPlainConfig,
} from './config.js'
import { Config, setHostGroupChecker } from './schema.js'
import {
  agentToolNames,
  createGroupManager,
  unscopedToolNames,
  warn,
} from './runtime.js'

/** Cordis plugin name used by Loader diagnostics. */
export const name = 'dsh-mcp-tool-groups'

export { Config }

/** Both core services must exist before the plugin activates. */
export const inject = ['tools', 'agents']

const PREFIX = 'dsh-mcp-tool-groups'

/**
 * Read the current groups from the resolved Config value. The running Host
 * hands `config.groups` as a volatile reference; tests may pass a plain array.
 * @param {any} config
 */
function readGroups(config) {
  const raw = config !== null && typeof config === 'object' ? config.groups : undefined
  const resolved = raw !== null && typeof raw === 'object' && typeof raw.get === 'function'
    ? raw.get()
    : raw
  const groups = resolved === undefined ? defaultConfig().groups : resolved
  return parseConfig({ version: 1, groups })
}

/** Canonical plain JSON of parsed groups, for change detection. */
function groupsSignature(parsed) {
  return JSON.stringify(toPlainConfig(parsed).groups)
}

/**
 * Plugin entry.
 *
 * @param {any} ctx - Cordis host context carrying `tools` and `agents`.
 * @param {{ groups?: any }} [config] - Resolved Config; `groups` is volatile
 *   in the running Host.
 */
export function apply(ctx, config) {
  function findLoaderConflict(groups, ignored) {
    const occupied = new Set(unscopedToolNames(ctx))
    for (const agent of ctx.agents.list()) {
      for (const name of agentToolNames(ctx, agent)) occupied.add(name)
    }
    for (const name of ignored) occupied.delete(name)
    for (const group of groups) {
      if (occupied.has(group.loader)) return group.loader
    }
    return undefined
  }

  let parsed = readGroups(config)
  const startupConflict = findLoaderConflict(parsed.groups, [])
  if (startupConflict !== undefined) {
    throw new Error(`${PREFIX}: loader 工具名 "${startupConflict}" 与已注册工具冲突`)
  }
  let activeSignature = groupsSignature(parsed)
  let generation = null
  let disposed = false

  /**
   * Register one configuration generation's loader tools and manage them as a
   * unit so a configuration swap can withdraw the old tools and restrictions.
   */
  function createGeneration(groups) {
    const manager = createGroupManager(ctx, groups)
    const disposers = []
    try {
      for (const group of groups) {
        disposers.push(ctx.tools.register(manager.loaderTool(group)))
      }
    } catch (error) {
      for (const dispose of disposers.reverse()) {
        try {
          dispose()
        } catch {
          // Keep the original registration failure.
        }
      }
      try {
        manager.shutdown()
      } catch {
        // Keep the original registration failure.
      }
      throw error
    }
    return {
      manager,
      shutdown() {
        manager.shutdown()
        for (const dispose of disposers.splice(0).reverse()) {
          try {
            dispose()
          } catch {
            // Teardown continues for the remaining loaders.
          }
        }
      },
    }
  }

  function attachAgents(manager) {
    for (const agent of ctx.agents.list()) {
      try {
        manager.onCreated(agent)
      } catch (error) {
        warn(ctx, `could not hide group tools for existing agent "${agent?.id ?? 'unknown'}": ${String(error)}`)
      }
    }
  }

  /**
   * Replace the live runtime with a new parsed configuration. The swap is
   * synchronous: old loader tools and restrictions are withdrawn, new loader
   * tools are registered, and every live Agent is reset to default-hidden
   * groups. If the new generation cannot be built, the previous one is
   * restored before throwing.
   */
  function swapTo(nextParsed) {
    const previous = parsed
    const previousGeneration = generation
    if (previousGeneration !== null) {
      generation = null
      previousGeneration.shutdown()
    }
    let next
    try {
      next = createGeneration(nextParsed.groups)
    } catch (error) {
      if (previousGeneration !== null) {
        try {
          const restored = createGeneration(previous.groups)
          generation = restored
          parsed = previous
          attachAgents(restored.manager)
        } catch (restoreError) {
          generation = null
          warn(ctx, `could not restore previous tool groups after a failed configuration switch: ${String(restoreError)}`)
        }
      }
      throw error
    }
    generation = next
    parsed = nextParsed
    attachAgents(next.manager)
  }

  /**
   * React to a Loader volatile commit: read the new groups, validate loader
   * conflicts against the current tool registry, and swap the generation.
   * Structural validation has already happened in the Config schema before
   * the Host persisted the change.
   */
  function applyLiveGroups() {
    if (disposed) return
    let nextParsed
    try {
      nextParsed = readGroups(config)
    } catch (error) {
      warn(ctx, `could not read updated tool groups: ${String(error)}`)
      return
    }
    const nextSignature = groupsSignature(nextParsed)
    if (nextSignature === activeSignature) return
    const previousLoaderNames = new Set(parsed.groups.map((group) => group.loader))
    const conflict = findLoaderConflict(nextParsed.groups, previousLoaderNames)
    if (conflict !== undefined) {
      warn(ctx, `could not apply updated tool groups: loader 工具名 "${conflict}" 与已注册工具冲突`)
      return
    }
    try {
      swapTo(nextParsed)
      activeSignature = nextSignature
    } catch (error) {
      warn(ctx, `could not apply updated tool groups: ${String(error)}`)
    }
  }

  // Startup generation: loaders register before listeners and existing Agents
  // are masked, so no model step can observe a partially initialized state.
  generation = createGeneration(parsed.groups)

  ctx.on('agent/created', ({ agent }) => {
    try {
      generation?.manager.onCreated(agent)
    } catch (error) {
      warn(ctx, `could not hide group tools for new agent "${agent?.id ?? 'unknown'}": ${String(error)}`)
    }
  })
  ctx.on('agent/disposed', ({ agent }) => {
    try {
      generation?.manager.releaseAgent(agent)
    } catch (error) {
      warn(ctx, `could not release agent tool state "${agent?.id ?? 'unknown'}": ${String(error)}`)
    }
  })
  ctx.on('tools/change', () => {
    generation?.manager.refreshAll()
  })
  ctx.on('loader/volatile-update', applyLiveGroups)
  attachAgents(generation.manager)

  // Let Host-side Config validation reject loader names that collide with
  // currently registered tools before the settings service writes the patch.
  // Current generation loader names are ignored because they are replaced.
  const releaseConfigCheck = setHostGroupChecker((candidateGroups) => {
    const ignored = new Set(parsed.groups.map((group) => group.loader))
    return findLoaderConflict(candidateGroups, ignored)
  })

  // This plugin ships its own row page, so opt out of any schema-generated
  // settings page. Optional: the plugin still works without a settings service.
  ctx.inject(['settings'], (settingsCtx) => {
    settingsCtx.effect(
      () => settingsCtx.settings.configure({ auto: false }, ctx.fiber),
      'mcp-tool-groups: settings page policy',
    )
  })

  // Registered last so Cordis tears it down first on plugin unload: every
  // loader tool and scoped restriction of the active generation disappears.
  ctx.effect(() => () => {
    releaseConfigCheck()
    disposed = true
    if (generation !== null) {
      const current = generation
      generation = null
      current.shutdown()
    }
  })
}
