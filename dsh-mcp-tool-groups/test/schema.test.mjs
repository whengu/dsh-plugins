import test from 'node:test'
import assert from 'node:assert/strict'

import { registerHostModules } from './host-packages.mjs'

// lib/schema.js imports @deepseek-ai/schemastery from the installed dsh.
registerHostModules()
const { Config } = await import('../lib/schema.js')
const { default: z } = await import('@deepseek-ai/schemastery')

const validGroup = {
  name: 'custom',
  loader: 'load_custom',
  description: '自定义分组',
  tools: [],
  patterns: ['mcp__custom__*'],
}

/** Resolve raw config through the standard-schema path Cordis uses. */
function resolve(raw) {
  return Config['~standard'].validate(raw)
}

test('Config defaults to the browser and remote SiYuan note groups', () => {
  for (const raw of [undefined, {}]) {
    const result = resolve(raw)
    assert.equal(result.issues, undefined)
    const groups = result.value.groups.get()
    assert.equal(groups.length, 2)
    assert.equal(groups[0].loader, 'load_browser_tools')
    assert.equal(groups[0].patterns[0], 'mcp__local__chrome_*')
    assert.equal(groups[1].loader, 'load_note_tools')
    assert.match(groups[1].description, /远程思源笔记/)
    assert.match(groups[1].description, /不用于本地笔记/)
    assert.equal(groups[1].patterns[0], 'mcp__local__siyuan_*')
  }
})

test('Config exposes groups as a volatile reference so the settings form can edit it live', () => {
  const result = resolve({ groups: [validGroup] })
  assert.equal(result.issues, undefined)
  assert.equal(typeof result.value.groups.get, 'function')
  assert.deepEqual(result.value.groups.get(), [validGroup])
})

test('Config allows any number of user-defined groups, including zero', () => {
  const groups = [
    { ...validGroup, name: 'g1', loader: 'load_g1', patterns: ['mcp__one__*'] },
    { ...validGroup, name: 'g2', loader: 'load_g2', tools: ['mcp__two__tool'] },
    { ...validGroup, name: 'g3', loader: 'load_g3', patterns: ['mcp__three__prefix*'] },
  ]
  const result = resolve({ groups })
  assert.equal(result.issues, undefined)
  assert.deepEqual(result.value.groups.get(), groups.map((group) => ({
    ...group,
    tools: group.tools ?? [],
    patterns: group.patterns ?? [],
  })))

  const empty = resolve({ groups: [] })
  assert.equal(empty.issues, undefined)
  assert.deepEqual(empty.value.groups.get(), [])
})

test('Config normalizes omitted tools/patterns and trims text fields', () => {
  const result = resolve({
    groups: [{
      name: '  trimmed  ',
      loader: '  load_trimmed  ',
      description: '  desc  ',
      patterns: ['mcp__trim__*'],
    }],
  })
  assert.equal(result.issues, undefined)
  assert.deepEqual(result.value.groups.get(), [{
    name: 'trimmed',
    loader: 'load_trimmed',
    description: 'desc',
    tools: [],
    patterns: ['mcp__trim__*'],
  }])
})

test('Config rejects malformed groups, overlaps, and loader/rule collisions before persistence', () => {
  const invalidCases = [
    { groups: [{ ...validGroup, name: '' }] },
    { groups: [{ ...validGroup, loader: 'bad name' }] },
    { groups: [{ ...validGroup, unknown: true }] },
    { groups: [{ ...validGroup, tools: [], patterns: [] }] },
    { groups: [validGroup, validGroup] },
    {
      groups: [
        { ...validGroup, name: 'one', loader: 'load_one', patterns: ['mcp__same__*'] },
        { ...validGroup, name: 'two', loader: 'load_two', patterns: ['mcp__same__tool'] },
      ],
    },
    { groups: [{ ...validGroup, patterns: ['load_custom'] }] },
  ]
  for (const raw of invalidCases) {
    const result = resolve(raw)
    assert.ok(result.issues?.length > 0, `expected rejection for ${JSON.stringify(raw)}`)
    assert.match(result.issues[0].message, /dsh-mcp-tool-groups/)
  }
  assert.ok(resolve({ groups: 'not-an-array' }).issues?.length > 0)
  assert.ok(resolve({ groups: null }).issues?.length > 0)
  for (const raw of [
    { version: 2, groups: [validGroup] },
    { groups: [validGroup], typo: true },
    { version: 1, groups: [validGroup] },
  ]) {
    const result = resolve(raw)
    assert.ok(result.issues?.length > 0, `expected top-level rejection for ${JSON.stringify(raw)}`)
    assert.match(result.issues[0].message, /未知配置项/)
  }
})

test('Config serializes to a callback-free schema the client can rehydrate for form decoding', () => {
  const serialized = JSON.parse(JSON.stringify(Config.toJSON()))
  const rehydrated = new z(serialized)
  const groups = resolve({}).value.groups.get()
  assert.doesNotThrow(() => rehydrated({ groups }))
  assert.equal(JSON.stringify(serialized).includes('callback'), false)
})
