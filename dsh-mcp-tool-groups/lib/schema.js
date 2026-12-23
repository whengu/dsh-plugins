/**
 * Official DSH Config schema for dsh-mcp-tool-groups.
 *
 * `groups` is the single volatile field so the Plugins-page row form can edit
 * it through the official settings service. The serialized schema stays a
 * plain rehydratable Schemastery array schema (no callbacks), which the Client
 * settings form validates against. On the Host, `~standard.validate` first
 * rejects unknown top-level fields and invalid types, resolves the schema and
 * runs the plugin's full `parseConfig` rules (including cross-group duplicate
 * names, loader conflicts, and wildcard overlap), then asks the active plugin
 * whether a candidate loader name collides with currently registered tools
 * before any config write is persisted. The installed Schemastery version has
 * no cross-field `.check()`, so the Standard Schema hook is the extension
 * point that keeps validation Host-side without breaking Client schema
 * rehydration.
 *
 * @module dsh-mcp-tool-groups/schema
 */

import z from '@deepseek-ai/schemastery'
import {
  CONFIG_VERSION,
  defaultConfig,
  parseConfig,
  toPlainConfig,
} from './config.js'

const PREFIX = 'dsh-mcp-tool-groups'

let hostGroupChecker = null

/**
 * Install a Host-only check for group loaders after structural validation.
 * Used by `apply` to reject loader names that collide with currently
 * registered tools before the settings service writes the patch.
 * @param {((groups: Array<{ loader: string }>) => string | undefined) | null} checker
 * @returns {() => void} disposer restoring the previous checker
 */
export function setHostGroupChecker(checker) {
  const previous = hostGroupChecker
  hostGroupChecker = checker
  return () => {
    if (hostGroupChecker === checker) hostGroupChecker = previous
  }
}

function issue(message, path) {
  return { issues: [{ message, ...(path === undefined ? {} : { path }) }] }
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const configSchema = z.object({
  groups: z.array(z.any()).default(defaultConfig().groups).volatile(),
})

const baseValidate = configSchema['~standard'].validate.bind(configSchema)

/**
 * Validate one Config candidate: schema shape/defaults first, then the full
 * group rules on the resolved value. Returns a normalized resolved Config
 * whose volatile `groups` reference holds the trimmed, default-filled array.
 * @param {unknown} value
 */
function validateConfig(value) {
  if (isRecord(value)) {
    for (const key of Object.keys(value)) {
      if (key !== 'groups') {
        return issue(`${PREFIX}: 配置含未知配置项 "${key}"（仅支持 groups）`, [key])
      }
    }
    if (Object.hasOwn(value, 'groups') && value.groups === null) {
      return issue(`${PREFIX}: groups 必须是数组`, ['groups'])
    }
  }
  const resolved = baseValidate(value)
  if (resolved.issues !== undefined) return resolved
  let groups
  try {
    groups = toPlainConfig(parseConfig({
      version: CONFIG_VERSION,
      groups: resolved.value.groups.get(),
    })).groups
  } catch (error) {
    return issue(error instanceof Error ? error.message : String(error), ['groups'])
  }
  if (hostGroupChecker !== null) {
    let conflict
    try {
      conflict = hostGroupChecker(groups)
    } catch (error) {
      return issue(`${PREFIX}: 无法校验 loader 工具名是否冲突：${error instanceof Error ? error.message : String(error)}`, ['groups'])
    }
    if (conflict !== undefined) {
      return issue(`${PREFIX}: loader 工具名 "${conflict}" 与已注册工具冲突`, ['groups'])
    }
  }
  return baseValidate({ groups })
}

// Override only the Host-side Standard Schema hook. `toJSON()` and all
// Schemastery field metadata stay exactly those of `configSchema`.
Object.defineProperty(configSchema, '~standard', {
  configurable: true,
  value: {
    version: 1,
    vendor: 'schemastery',
    validate: validateConfig,
  },
})

/** Row configuration schema exposed to the DSH settings form. */
export const Config = configSchema
