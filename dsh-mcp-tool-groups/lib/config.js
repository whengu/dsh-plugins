/**
 * Configuration parsing, wildcard matching, and static validation for
 * dsh-mcp-tool-groups.
 *
 * Kept free of host imports so the rules can be tested without a dsh
 * installation. The runtime entry (lib/index.js) owns the registry and agent
 * lifecycle; this module only answers "is this configuration valid?" and
 * "does this group claim this tool name?".
 *
 * @module dsh-mcp-tool-groups/config
 */

/** Prefix for every operator-facing configuration error. */
const PREFIX = 'dsh-mcp-tool-groups'

/** DeepSeek function-name contract: at most 64 characters of `[A-Za-z0-9_-]`. */
export const MAX_TOOL_NAME_LENGTH = 64
const TOOL_NAME_RE = /^[A-Za-z0-9_-]{1,64}$/

/** Wildcard pattern: the same tool-name characters plus `*` (any run of characters). */
const PATTERN_RE = /^[A-Za-z0-9_*-]{1,64}$/

/** Reserved PTC program entry: `ctx.tools.restrict()` rejects this name in a mask. */
export const RESERVED_TOOL_NAME = 'run_code'

/** Version of the plugin's own configuration file format. */
export const CONFIG_VERSION = 1

const GROUP_KEYS = new Set(['name', 'loader', 'description', 'tools', 'patterns'])
const TOP_LEVEL_KEYS = new Set(['version', 'groups'])

/**
 * Default configuration used by the DSH Config schema when `groups` is omitted.
 * The two groups are the user-chosen defaults: browser tools from the 1mcp
 * aggregate (`mcp__local__chrome_*`) and remote SiYuan note tools exposed by
 * the `local` MCP server (`mcp__local__siyuan_*`, not local note files).
 *
 * @returns {{ version: number, groups: Array<{ name: string, loader: string, description: string, tools: string[], patterns: string[] }> }}
 */
export function defaultConfig() {
  return {
    version: CONFIG_VERSION,
    groups: [
      {
        name: 'browser',
        loader: 'load_browser_tools',
        description: '加载浏览器操作工具：需要操作浏览器时调用，把浏览器相关的 MCP 工具加入当前会话的工具列表。',
        tools: [],
        patterns: ['mcp__local__chrome_*'],
      },
      {
        name: 'note',
        loader: 'load_note_tools',
        description: '加载远程思源笔记（SiYuan）操作工具：用于操作远程思源笔记服务中的笔记，不用于本地笔记或本地文件。需要操作远程思源笔记时调用，把相关 MCP 工具加入当前会话的工具列表。',
        tools: [],
        patterns: ['mcp__local__siyuan_*'],
      },
    ],
  }
}

/** @param {string} message */
function configError(message) {
  return new Error(`${PREFIX}: ${message}`)
}

/** @param {unknown} value @returns {value is Record<string, any>} */
function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Require a non-empty string after trimming; returns the trimmed value.
 * @param {unknown} value @param {string} where
 * @returns {string}
 */
function requireText(value, where) {
  if (typeof value !== 'string') throw configError(`${where} 必须是字符串`)
  const trimmed = value.trim()
  if (trimmed.length === 0) throw configError(`${where} 不能为空`)
  return trimmed
}

/**
 * Validate one tool name used as a loader.
 * @param {unknown} value @param {string} where
 * @returns {string}
 */
function requireToolName(value, where) {
  const name = requireText(value, where)
  if (!TOOL_NAME_RE.test(name)) {
    throw configError(`${where} "${name}" 不是合法的工具名（只允许 [A-Za-z0-9_-]，最长 ${MAX_TOOL_NAME_LENGTH} 个字符）`)
  }
  if (name === RESERVED_TOOL_NAME) {
    throw configError(`${where} 不能使用保留工具名 "${RESERVED_TOOL_NAME}"`)
  }
  return name
}

/**
 * Read an optional array of strings.
 * @param {unknown} value @param {string} where
 * @returns {string[]}
 */
function readStringArray(value, where) {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) throw configError(`${where} 必须是字符串数组`)
  return value.map((item, index) => {
    if (typeof item !== 'string') throw configError(`${where}[${index}] 必须是字符串`)
    return item
  })
}

/** Escape a literal for a regular expression. @param {string} value */
function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Compile one validated wildcard pattern (`*` matches any run of characters).
 * @param {string} pattern
 * @returns {RegExp}
 */
export function patternToRegExp(pattern) {
  const body = pattern
    .split('*')
    .map((part) => escapeRegExp(part))
    .join('.*')
  return new RegExp(`^${body}$`)
}

/**
 * Test one tool name against one pattern.
 * @param {string} pattern @param {string} name
 * @returns {boolean}
 */
export function patternMatches(pattern, name) {
  return patternToRegExp(pattern).test(name)
}

/**
 * Whether two `*` wildcard patterns can match at least one common string.
 *
 * A small reachability search over positions in both patterns: each `*` may
 * either be skipped or consume one character of the other pattern's literal.
 * This is what lets configuration reject two groups whose wildcards would
 * eventually claim the same MCP tool even before that tool is registered.
 *
 * @param {string} left @param {string} right
 * @param {number} [maxLength] - longest string that can be a valid tool name.
 * @returns {boolean}
 */
export function patternsOverlap(left, right, maxLength = MAX_TOOL_NAME_LENGTH) {
  const a = [...left]
  const b = [...right]
  const seen = new Set()
  const stack = [[0, 0, 0]]
  while (stack.length > 0) {
    const [i, j, length] = stack.pop()
    const key = `${i},${j},${length}`
    if (seen.has(key)) continue
    seen.add(key)
    if (i === a.length && j === b.length) return true
    const ca = a[i]
    const cb = b[j]
    // A star can match the empty string.
    if (ca === '*') stack.push([i + 1, j, length])
    if (cb === '*') stack.push([i, j + 1, length])
    if (i >= a.length || j >= b.length) continue
    const nextLength = length + 1
    if (nextLength > maxLength) continue
    if (ca === '*' && cb !== '*') stack.push([i, j + 1, nextLength])
    else if (ca !== '*' && cb === '*') stack.push([i + 1, j, nextLength])
    else if (ca !== '*' && cb !== '*' && ca === cb) stack.push([i + 1, j + 1, nextLength])
  }
  return false
}

/**
 * Validate and compile a group's configuration.
 * @param {unknown} raw @param {number} index
 * @returns {{ name: string, loader: string, description: string, tools: string[], patterns: string[], toolSet: Set<string>, patternList: RegExp[] }}
 */
function parseGroup(raw, index) {
  const where = `groups[${index}]`
  if (!isObject(raw)) throw configError(`${where} 必须是对象`)
  for (const key of Object.keys(raw)) {
    if (!GROUP_KEYS.has(key)) throw configError(`${where} 含未知配置项 "${key}"（支持：${[...GROUP_KEYS].join(', ')}）`)
  }

  const name = requireText(raw.name, `${where}.name`)
  const loader = requireToolName(raw.loader, `${where}.loader`)
  const description = requireText(raw.description, `${where}.description`)

  const tools = readStringArray(raw.tools, `${where}.tools`)
  for (const [toolIndex, tool] of tools.entries()) {
    if (!TOOL_NAME_RE.test(tool)) {
      throw configError(`${where}.tools[${toolIndex}] "${tool}" 不是合法的工具名（只允许 [A-Za-z0-9_-]，最长 ${MAX_TOOL_NAME_LENGTH} 个字符）`)
    }
    if (tool === RESERVED_TOOL_NAME) {
      throw configError(`${where}.tools[${toolIndex}] 不能是保留工具名 "${RESERVED_TOOL_NAME}"`)
    }
  }

  const patterns = readStringArray(raw.patterns, `${where}.patterns`)
  for (const [patternIndex, pattern] of patterns.entries()) {
    if (!PATTERN_RE.test(pattern)) {
      throw configError(`${where}.patterns[${patternIndex}] "${pattern}" 不是合法的通配模式（只允许 [A-Za-z0-9_-] 和 *，最长 ${MAX_TOOL_NAME_LENGTH} 个字符）`)
    }
    if (pattern.replaceAll('*', '').length === 0) {
      throw configError(`${where}.patterns[${patternIndex}] "${pattern}" 是纯通配模式，会匹配包括 loader 在内的所有工具，请给出至少一个固定字符`)
    }
    if (patternMatches(pattern, RESERVED_TOOL_NAME)) {
      throw configError(`${where}.patterns[${patternIndex}] "${pattern}" 会匹配保留工具名 "${RESERVED_TOOL_NAME}"`)
    }
  }

  if (tools.length === 0 && patterns.length === 0) {
    throw configError(`${where}（组 "${name}"）是空组：tools 和 patterns 至少配置一个`)
  }

  return {
    name,
    loader,
    description,
    tools,
    patterns,
    toolSet: new Set(tools),
    patternList: patterns.map((pattern) => patternToRegExp(pattern)),
  }
}

/**
 * Parse and validate the plugin config.
 *
 * Omitted/empty `groups` means "do nothing" (requirement A9); `groups: null`
 * is invalid because it is not an array. Any present group must be complete
 * and non-empty; cross-group overlaps and loader collisions are rejected here
 * so the plugin fails loudly at load.
 *
 * @param {unknown} config
 * @returns {{ version: number, groups: Array<{ name: string, loader: string, description: string, tools: string[], patterns: string[], toolSet: Set<string>, patternList: RegExp[] }> }}
 */
export function parseConfig(config) {
  if (config === undefined || config === null) return { version: CONFIG_VERSION, groups: [] }
  if (!isObject(config)) throw configError('config 必须是对象')
  for (const key of Object.keys(config)) {
    if (!TOP_LEVEL_KEYS.has(key)) throw configError(`配置含未知配置项 "${key}"（支持：version, groups）`)
  }
  const version = config.version === undefined ? CONFIG_VERSION : config.version
  if (version !== CONFIG_VERSION) {
    throw configError(`不支持的配置版本 ${JSON.stringify(version)}（支持 ${CONFIG_VERSION}）`)
  }
  const rawGroups = config.groups
  if (rawGroups === undefined) return { version: CONFIG_VERSION, groups: [] }
  if (!Array.isArray(rawGroups)) throw configError('groups 必须是数组')
  if (rawGroups.length === 0) return { version: CONFIG_VERSION, groups: [] }

  const groups = rawGroups.map((raw, index) => parseGroup(raw, index))

  const names = new Map()
  const loaders = new Map()
  for (const group of groups) {
    if (names.has(group.name)) {
      throw configError(`组名 "${group.name}" 重复（groups 中每个组的 name 必须唯一）`)
    }
    names.set(group.name, group)
    if (loaders.has(group.loader)) {
      throw configError(`loader 工具名 "${group.loader}" 重复：组 "${loaders.get(group.loader)}" 与组 "${group.name}" 不能共用`)
    }
    loaders.set(group.loader, group.name)
  }

  // A loader must stay visible even while every group is unloaded. A group
  // rule that also matches a loader would hide the only way to load it.
  for (const loader of loaders.keys()) {
    for (const group of groups) {
      if (groupMatches(group, loader)) {
        throw configError(`loader 工具名 "${loader}" 会被组 "${group.name}" 的工具规则匹配；loader 必须始终可见，请收窄该组的 tools/patterns`)
      }
    }
  }

  // One tool may belong to one group only (requirement A5).
  for (let i = 0; i < groups.length; i++) {
    for (let j = i + 1; j < groups.length; j++) {
      const left = groups[i]
      const right = groups[j]
      const duplicate = findOverlap(left, right)
      if (duplicate !== undefined) {
        throw configError(`组 "${left.name}" 与组 "${right.name}" 的工具规则重叠（${duplicate}）；同一个工具只能属于一个组`)
      }
    }
  }

  return { version: CONFIG_VERSION, groups }
}

/**
 * Plain JSON form of a parsed config, suitable for saving and for the GUI API.
 * @param {{ groups: Array<{ name: string, loader: string, description: string, tools: string[], patterns: string[] }> }} parsed
 * @returns {{ version: number, groups: Array<{ name: string, loader: string, description: string, tools: string[], patterns: string[] }> }}
 */
export function toPlainConfig(parsed) {
  return {
    version: CONFIG_VERSION,
    groups: parsed.groups.map((group) => ({
      name: group.name,
      loader: group.loader,
      description: group.description,
      tools: [...group.tools],
      patterns: [...group.patterns],
    })),
  }
}

/**
 * Return a human-readable description of the first overlapping rule pair, or
 * undefined when the groups cannot claim the same tool name.
 * @param {{ name: string, tools: string[], patterns: string[], toolSet: Set<string> }} left
 * @param {{ name: string, tools: string[], patterns: string[], toolSet: Set<string> }} right
 * @returns {string | undefined}
 */
function findOverlap(left, right) {
  for (const tool of left.tools) {
    if (right.toolSet.has(tool)) return `工具名 "${tool}" 同时出现在两组`
    for (const pattern of right.patterns) {
      if (patternMatches(pattern, tool)) return `工具 "${tool}" 与模式的匹配关系：${pattern}`
    }
  }
  for (const tool of right.tools) {
    for (const pattern of left.patterns) {
      if (patternMatches(pattern, tool)) return `工具 "${tool}" 与模式的匹配关系：${pattern}`
    }
  }
  for (const leftPattern of left.patterns) {
    for (const rightPattern of right.patterns) {
      if (patternsOverlap(leftPattern, rightPattern)) return `通配模式 "${leftPattern}" 与 "${rightPattern}" 可能匹配同一个工具`
    }
  }
  return undefined
}

/**
 * Whether one compiled group claims a tool name.
 * @param {{ toolSet: Set<string>, patternList: RegExp[] }} group
 * @param {string} name
 * @returns {boolean}
 */
export function groupMatches(group, name) {
  if (group.toolSet.has(name)) return true
  return group.patternList.some((pattern) => pattern.test(name))
}
