import test from 'node:test'
import assert from 'node:assert/strict'

import {
  CONFIG_VERSION,
  defaultConfig,
  groupMatches,
  parseConfig,
  patternMatches,
  patternsOverlap,
  toPlainConfig,
} from '../lib/config.js'

const validConfig = () => ({
  groups: [
    {
      name: 'browser',
      loader: 'load_browser_tools',
      description: '加载浏览器操作工具',
      tools: ['mcp__local__chrome_navigate'],
      patterns: ['mcp__local__chrome_*'],
    },
    {
      name: 'note',
      loader: 'load_note_tools',
      description: '加载笔记操作工具',
      tools: ['mcp__local__siyuan_ping'],
      patterns: ['mcp__local__siyuan_*'],
    },
  ],
})

test('missing or empty groups disables the plugin without error', () => {
  assert.deepEqual(parseConfig(undefined).groups, [])
  assert.deepEqual(parseConfig({}).groups, [])
  assert.deepEqual(parseConfig({ groups: [] }).groups, [])
})

test('groups: null is rejected because it is not an array', () => {
  assert.throws(() => parseConfig({ groups: null }), /groups 必须是数组/)
})

test('default config contains the browser and note groups with loader tools', () => {
  const config = defaultConfig()
  assert.equal(config.version, CONFIG_VERSION)
  assert.deepEqual(config.groups.map((group) => group.name), ['browser', 'note'])
  assert.deepEqual(config.groups.map((group) => group.loader), ['load_browser_tools', 'load_note_tools'])

  const { groups } = parseConfig(config)
  assert.equal(groups.length, 2)
  assert.equal(groups[0].description.includes('浏览器'), true)
  assert.equal(groups[1].description.includes('笔记'), true)
  assert.match(groups[1].description, /远程思源笔记/)
  assert.match(groups[1].description, /不用于本地笔记/)
  assert.equal(groupMatches(groups[0], 'mcp__local__chrome_navigate'), true)
  assert.equal(groupMatches(groups[0], 'mcp__local__siyuan_search'), false)
  assert.equal(groupMatches(groups[1], 'mcp__local__siyuan_search'), true)
  assert.equal(groupMatches(groups[1], 'mcp__local__chrome_navigate'), false)
  assert.deepEqual(groups[1].patterns, ['mcp__local__siyuan_*'])
})

test('version defaults to 1, accepts 1, and rejects other versions', () => {
  assert.equal(parseConfig({ groups: [] }).version, 1)
  assert.equal(parseConfig({ version: 1, groups: [] }).version, 1)
  assert.throws(() => parseConfig({ version: 2, groups: [] }), /不支持的配置版本/)
  assert.throws(() => parseConfig({ version: '1', groups: [] }), /不支持的配置版本/)
})

test('plain config keeps only the persisted JSON shape', () => {
  const parsed = parseConfig(validConfig())
  const plain = toPlainConfig(parsed)
  assert.deepEqual(plain, {
    version: 1,
    groups: [
      {
        name: 'browser',
        loader: 'load_browser_tools',
        description: '加载浏览器操作工具',
        tools: ['mcp__local__chrome_navigate'],
        patterns: ['mcp__local__chrome_*'],
      },
      {
        name: 'note',
        loader: 'load_note_tools',
        description: '加载笔记操作工具',
        tools: ['mcp__local__siyuan_ping'],
        patterns: ['mcp__local__siyuan_*'],
      },
    ],
  })
  assert.deepEqual(parseConfig(plain).groups.length, 2, 'plain config re-parses')
})

test('accepts a valid multi-group config and compiles matchers', () => {
  const { groups } = parseConfig(validConfig())
  assert.equal(groups.length, 2)
  assert.equal(groups[0].loader, 'load_browser_tools')
  assert.equal(groups[0].description, '加载浏览器操作工具')
  assert.equal(groupMatches(groups[0], 'mcp__local__chrome_navigate'), true)
  assert.equal(groupMatches(groups[0], 'mcp__local__chrome_new_tool'), true)
  assert.equal(groupMatches(groups[0], 'mcp__local__siyuan_ping'), false)
})

test('rejects malformed top-level configuration', () => {
  assert.throws(() => parseConfig('x'), /config 必须是对象/)
  assert.throws(() => parseConfig([]), /config 必须是对象/)
  assert.throws(() => parseConfig({ groups: {} }), /groups 必须是数组/)
  assert.throws(() => parseConfig({ groups: [], extra: true }), /未知配置项 "extra"/)
})

test('rejects malformed groups and empty groups', () => {
  const one = (overrides) => ({ ...validConfig().groups[0], ...overrides })
  assert.throws(() => parseConfig({ groups: ['x'] }), /groups\[0\] 必须是对象/)
  assert.throws(() => parseConfig({ groups: [one({ typo: true })] }), /未知配置项 "typo"/)
  assert.throws(() => parseConfig({ groups: [one({ name: '' })] }), /name 不能为空/)
  assert.throws(() => parseConfig({ groups: [one({ name: '   ' })] }), /name 不能为空/)
  assert.throws(() => parseConfig({ groups: [one({ description: '' })] }), /description 不能为空/)
  assert.throws(() => parseConfig({ groups: [one({ description: undefined })] }), /description 必须是字符串/)
  assert.throws(() => parseConfig({ groups: [one({ tools: [], patterns: [] })] }), /空组/)
  assert.throws(() => parseConfig({ groups: [one({ tools: undefined, patterns: undefined })] }), /空组/)
  assert.throws(() => parseConfig({ groups: [one({ tools: 'x' })] }), /tools 必须是字符串数组/)
  assert.throws(() => parseConfig({ groups: [one({ patterns: [1] })] }), /patterns\[0\] 必须是字符串/)
})

test('rejects invalid tool names and loader names', () => {
  const one = (overrides) => ({ ...validConfig().groups[0], ...overrides })
  assert.throws(() => parseConfig({ groups: [one({ loader: '' })] }), /loader 不能为空/)
  assert.throws(() => parseConfig({ groups: [one({ loader: '加载浏览器' })] }), /不是合法的工具名/)
  assert.throws(() => parseConfig({ groups: [one({ loader: 'bad name' })] }), /不是合法的工具名/)
  assert.throws(() => parseConfig({ groups: [one({ loader: 'a'.repeat(65) })] }), /不是合法的工具名/)
  assert.throws(() => parseConfig({ groups: [one({ loader: 'run_code' })] }), /保留工具名/)
  assert.throws(() => parseConfig({ groups: [one({ tools: ['bad name'] })] }), /不是合法的工具名/)
  assert.throws(() => parseConfig({ groups: [one({ tools: [''] })] }), /不是合法的工具名/)
  assert.throws(() => parseConfig({ groups: [one({ tools: ['run_code'] })] }), /保留工具名/)
})

test('rejects invalid wildcard patterns', () => {
  const one = (overrides) => ({ ...validConfig().groups[0], ...overrides })
  assert.throws(() => parseConfig({ groups: [one({ patterns: ['bad pattern*'] })] }), /不是合法的通配模式/)
  assert.throws(() => parseConfig({ groups: [one({ patterns: ['a?'] })] }), /不是合法的通配模式/)
  assert.throws(() => parseConfig({ groups: [one({ patterns: ['*'] })] }), /纯通配模式/)
  assert.throws(() => parseConfig({ groups: [one({ patterns: ['***'] })] }), /纯通配模式/)
  assert.throws(() => parseConfig({ groups: [one({ patterns: ['run_*'] })] }), /保留工具名/)
})

test('rejects duplicate group names and duplicate loader names', () => {
  const base = validConfig()
  assert.throws(
    () => parseConfig({ groups: [base.groups[0], { ...base.groups[1], name: 'browser' }] }),
    /组名 "browser" 重复/,
  )
  assert.throws(
    () => parseConfig({ groups: [base.groups[0], { ...base.groups[1], loader: 'load_browser_tools' }] }),
    /loader 工具名 "load_browser_tools" 重复/,
  )
})

test('rejects a loader that any group rule would match', () => {
  const base = validConfig()
  assert.throws(
    () => parseConfig({ groups: [{ ...base.groups[0], patterns: ['load_browser_*'] }] }),
    /loader 工具名 "load_browser_tools" 会被组 "browser"/,
  )
  assert.throws(
    () => parseConfig({
      groups: [
        base.groups[0],
        { ...base.groups[1], patterns: ['load_browser_tools'] },
      ],
    }),
    /loader 工具名 "load_browser_tools" 会被组 "note"/,
  )
})

test('rejects the same tool claimed by two groups (exact, exact-vs-pattern, pattern-vs-pattern)', () => {
  const base = validConfig()
  assert.throws(
    () => parseConfig({
      groups: [
        base.groups[0],
        { ...base.groups[1], tools: ['mcp__local__chrome_navigate'], patterns: [] },
      ],
    }),
    /组 "browser" 与组 "note" 的工具规则重叠/,
  )
  assert.throws(
    () => parseConfig({
      groups: [
        base.groups[0],
        { ...base.groups[1], patterns: ['mcp__local__*'] },
      ],
    }),
    /工具规则重叠/,
  )
  assert.throws(
    () => parseConfig({
      groups: [
        { ...base.groups[0], tools: [], patterns: ['mcp__shared__*'] },
        { ...base.groups[1], tools: [], patterns: ['mcp__shared__foo*'] },
      ],
    }),
    /通配模式/,
  )
})

test('wildcard matching: `*` matches any run, including empty', () => {
  assert.equal(patternMatches('mcp__local__chrome_*', 'mcp__local__chrome_navigate'), true)
  assert.equal(patternMatches('mcp__local__chrome_*', 'mcp__local__chrome_'), true)
  assert.equal(patternMatches('mcp__local__chrome_*', 'mcp__local__note_get'), false)
  assert.equal(patternMatches('*_get*', 'note_get_page_id'), true)
  assert.equal(patternMatches('a*b*c', 'abc'), true)
  assert.equal(patternMatches('a*b*c', 'ab'), false)
  assert.equal(patternMatches('exact_name', 'exact_name_2'), false)
})

test('pattern overlap detection handles stars, empty matches, and prefixes', () => {
  assert.equal(patternsOverlap('mcp__a__*', 'mcp__b__*'), false)
  assert.equal(patternsOverlap('mcp__a__*', 'mcp__a__x*'), true)
  assert.equal(patternsOverlap('a*b', 'a*c'), false)
  assert.equal(patternsOverlap('a*b', 'a*bc'), false)
  assert.equal(patternsOverlap('a*b', 'a*b*'), true)
  assert.equal(patternsOverlap('a*b', '*b'), true)
  assert.equal(patternsOverlap('*a', 'b*'), true)
  assert.equal(patternsOverlap('a*', '*b'), true)
  assert.equal(patternsOverlap('a*b', 'a'), false)
  assert.equal(patternsOverlap('mcp__local__siyuan_*', 'mcp__local__siyuan_ping'), true)
})

test('pattern overlap respects the 64-character tool-name limit', () => {
  const left = `*${'a'.repeat(33)}${'*'.repeat(30)}`
  const right = `*${'b'.repeat(33)}${'*'.repeat(30)}`
  assert.equal(left.length, 64)
  assert.equal(right.length, 64)
  // Any common match needs 33 a's and 33 b's (66 characters), so no legal
  // tool name can match both patterns.
  assert.equal(patternsOverlap(left, right), false)
  assert.equal(patternsOverlap(left, right, 66), true)
})
