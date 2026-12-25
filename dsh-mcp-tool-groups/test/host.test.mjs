import test from 'node:test'
import assert from 'node:assert/strict'

import { registerHostModules } from './host-packages.mjs'

// lib/index.js imports host packages supplied by the installed dsh.
registerHostModules()

const { Context } = await import('@deepseek-ai/cordis')
const { ToolsService } = await import('@deepseek-ai/dsh-tools')
const nativeRegistry = await import('@deepseek-ai/dsh-tool-registry-native')
const { createScope } = await import('@deepseek-ai/dsh-scope')
const plugin = await import('../lib/index.js')
const { parseConfig } = await import('../lib/config.js')
const { createGroupManager } = await import('../lib/runtime.js')

/** Minimal valid tool definition for a fake MCP tool. */
function makeTool(name, description = `fake tool ${name}`) {
  return {
    name,
    description,
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    async execute() {
      return 'ok'
    },
  }
}

const browserConfig = {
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
      patterns: ['mcp__local__siyuan_*'],
    },
  ],
}

/**
 * Build a real Cordis host with dsh-tools and the native root registry, a
 * minimal fake agents service, and scope-backed fake agents. Plugin config is
 * passed through Cordis's own Config validation, like the real Loader does.
 */
async function setupApp({ tools = [], config } = {}) {
  const root = new Context()
  root.provide('systemPrompt', {
    tools() {
      return () => {}
    },
    section() {
      return () => {}
    },
    getSectionOrder(name) {
      return name
    },
  })
  await root.plugin(ToolsService)
  await root.plugin(nativeRegistry)

  const agentList = []
  const agentScopes = new Map()
  root.provide('agents', { list: () => [...agentList] })
  const settingsPolicies = []
  root.provide('settings', {
    configure(presentation, owner) {
      const record = { presentation, owner, disposed: false }
      settingsPolicies.push(record)
      return () => {
        record.disposed = true
      }
    },
  })

  let hostCtx
  await root.plugin({
    name: 'test-host',
    inject: ['tools', 'agents'],
    apply(ctx) {
      hostCtx = ctx
    },
  })

  const disposers = []
  const registerTool = (name, description) => {
    const dispose = hostCtx.tools.register(makeTool(name, description))
    disposers.push(dispose)
    return dispose
  }
  for (const name of tools) registerTool(name)

  const createAgent = (id, options = {}) => {
    const agent = { id, session: { id } }
    const scope = createScope(hostCtx, agent, options.parent === undefined ? undefined : { parent: options.parent })
    agent.ctx = scope.ctx
    agentScopes.set(agent, scope)
    agentList.push(agent)
    root.emit('agent/created', { agent })
    return agent
  }
  const disposeAgent = async (agent) => {
    // Real Agent teardown unwinds the Agent scope before detachAgent emits
    // agent/disposed (dsh-agent-loop teardown).
    await agentScopes.get(agent)?.dispose()
    agentScopes.delete(agent)
    const index = agentList.indexOf(agent)
    if (index >= 0) agentList.splice(index, 1)
    root.emit('agent/disposed', { agent })
  }

  const namesFor = (agent) => root.tools.getAll(agent).map((tool) => tool.name).sort()
  const loaderFor = (name, agent) => root.tools.get(name, agent)

  let pluginFiber = null
  const app = {
    root,
    hostCtx,
    settingsPolicies,
    registerTool,
    createAgent,
    disposeAgent,
    namesFor,
    loaderFor,
    async applyPlugin(configOverride = config) {
      pluginFiber = await root.plugin(plugin, configOverride)
      return pluginFiber
    },
    async dispose() {
      for (const dispose of disposers.splice(0).reverse()) dispose()
      await root.fiber.dispose()
    },
  }
  return app
}

async function invokeLoader(loader, agent) {
  assert.ok(loader, 'loader tool must be visible')
  return await loader.execute({}, { agent, signal: new AbortController().signal })
}

test('default config provides browser and remote SiYuan note groups', async () => {
  const app = await setupApp({
    tools: [
      'mcp__local__chrome_navigate',
      'mcp__local__chrome_click',
      'mcp__local__siyuan_search',
      'mcp__other__ping',
    ],
  })
  try {
    await app.applyPlugin()
    const agent = app.createAgent('a')
    const initial = ['load_browser_tools', 'load_note_tools', 'mcp__other__ping']
    assert.deepEqual(app.namesFor(agent), initial)
    assert.match(app.loaderFor('load_browser_tools', agent).description, /浏览器/)
    assert.match(app.loaderFor('load_note_tools', agent).description, /远程思源笔记/)
    assert.match(app.loaderFor('load_note_tools', agent).description, /不用于本地笔记/)

    assert.equal(
      await invokeLoader(app.loaderFor('load_browser_tools', agent), agent),
      '已加载「browser」组（2 个工具）。这些工具已加入你的工具列表，可直接调用：\n'
        + '- mcp__local__chrome_click: fake tool mcp__local__chrome_click\n'
        + '- mcp__local__chrome_navigate: fake tool mcp__local__chrome_navigate',
    )
    assert.deepEqual(app.namesFor(agent), [
      ...initial,
      'mcp__local__chrome_click',
      'mcp__local__chrome_navigate',
    ].sort())
    assert.equal(app.namesFor(agent).includes('mcp__local__siyuan_search'), false)

    assert.equal(
      await invokeLoader(app.loaderFor('load_note_tools', agent), agent),
      '已加载「note」组（1 个工具）。这些工具已加入你的工具列表，可直接调用：\n'
        + '- mcp__local__siyuan_search: fake tool mcp__local__siyuan_search',
    )
    assert.deepEqual(app.namesFor(agent), [
      ...initial,
      'mcp__local__chrome_click',
      'mcp__local__chrome_navigate',
      'mcp__local__siyuan_search',
    ].sort())
  } finally {
    await app.dispose()
  }
})

test('loader lists tool descriptions with the documented UTF-16 summary boundaries', async () => {
  const app = await setupApp({
    config: {
      groups: [
        {
          name: 'desc',
          loader: 'load_desc_tools',
          description: '加载描述测试工具',
          patterns: ['mcp__desc__*'],
        },
      ],
    },
  })
  try {
    app.registerTool('mcp__desc__blank', '\n\n  First   line\nsecond line')
    app.registerTool('mcp__desc__whitespace', '  Multi\tword   summary \nmore')
    app.registerTool('mcp__desc__exact', 'x'.repeat(160))
    app.registerTool('mcp__desc__long', 'a'.repeat(161))
    app.registerTool('mcp__desc__split', `${'z'.repeat(156)}😀more`)
    app.registerTool('mcp__desc__empty', ' \n ')
    await app.applyPlugin()
    const agent = app.createAgent('a')
    const reply = await invokeLoader(app.loaderFor('load_desc_tools', agent), agent)
    assert.equal(
      reply,
      [
        '已加载「desc」组（6 个工具）。这些工具已加入你的工具列表，可直接调用：',
        '- mcp__desc__blank: First line',
        '- mcp__desc__empty: （无描述）',
        '- mcp__desc__exact: ' + 'x'.repeat(160),
        '- mcp__desc__long: ' + 'a'.repeat(157) + '...',
        '- mcp__desc__split: ' + 'z'.repeat(156) + '...',
        '- mcp__desc__whitespace: Multi word summary',
      ].join('\n'),
    )
  } finally {
    await app.dispose()
  }
})

test('A1/A2/A6/A4: only the caller sees a loaded group, loaders and others stay visible', async () => {
  const app = await setupApp({
    tools: [
      'mcp__local__chrome_navigate',
      'mcp__local__chrome_click',
      'mcp__local__siyuan_search',
      'mcp__other__ping',
    ],
    config: browserConfig,
  })
  try {
    await app.applyPlugin()
    const agentA = app.createAgent('agent-a')
    const agentB = app.createAgent('agent-b')
    const initial = ['load_browser_tools', 'load_note_tools', 'mcp__other__ping']

    assert.deepEqual(app.namesFor(agentA), initial)
    assert.deepEqual(app.namesFor(agentB), initial)

    const browserLoader = app.loaderFor('load_browser_tools', agentA)
    assert.equal(browserLoader.description, '加载浏览器操作工具')
    const reply = await invokeLoader(browserLoader, agentA)
    assert.equal(
      reply,
      '已加载「browser」组（2 个工具）。这些工具已加入你的工具列表，可直接调用：\n'
        + '- mcp__local__chrome_click: fake tool mcp__local__chrome_click\n'
        + '- mcp__local__chrome_navigate: fake tool mcp__local__chrome_navigate',
    )

    const withBrowser = [
      ...initial,
      'mcp__local__chrome_click',
      'mcp__local__chrome_navigate',
    ].sort()
    assert.deepEqual(app.namesFor(agentA), withBrowser)
    assert.deepEqual(app.namesFor(agentB), initial, 'other Agents keep the default mask')

    const again = await invokeLoader(browserLoader, agentA)
    assert.equal(
      again,
      '「browser」组已经加载，无需再次调用。当前可用工具（2 个）：\n'
        + '- mcp__local__chrome_click: fake tool mcp__local__chrome_click\n'
        + '- mcp__local__chrome_navigate: fake tool mcp__local__chrome_navigate',
    )
    assert.deepEqual(app.namesFor(agentA), withBrowser, 'repeat call is idempotent')

    // The note loader still exists for B; loading it must not reveal browser
    // tools on B or alter A.
    await invokeLoader(app.loaderFor('load_note_tools', agentB), agentB)
    assert.deepEqual(app.namesFor(agentB), [...initial, 'mcp__local__siyuan_search'].sort())
    assert.deepEqual(app.namesFor(agentA), withBrowser)
    assert.deepEqual(
      app.root.tools.getAll().map((tool) => tool.name).sort(),
      [
        'load_browser_tools',
        'load_note_tools',
        'mcp__local__chrome_click',
        'mcp__local__chrome_navigate',
        'mcp__local__siyuan_search',
        'mcp__other__ping',
      ].sort(),
      'restrictions do not change the registered tool inventory',
    )
  } finally {
    await app.dispose()
  }
})

test('A3/A8: absent group tools load cleanly and appear later for the loaded Agent only', async () => {
  const config = {
    groups: [
      {
        name: 'late',
        loader: 'load_late_tools',
        description: '加载稍后出现的工具',
        patterns: ['mcp__late__*'],
      },
    ],
  }
  const app = await setupApp({ tools: ['mcp__other__ping'], config })
  try {
    await app.applyPlugin()
    const loadedAgent = app.createAgent('loaded')
    const otherAgent = app.createAgent('other')
    const initial = ['load_late_tools', 'mcp__other__ping']
    assert.deepEqual(app.namesFor(loadedAgent), initial)
    assert.deepEqual(app.namesFor(otherAgent), initial)

    const loader = app.loaderFor('load_late_tools', loadedAgent)
    const reply = await invokeLoader(loader, loadedAgent)
    assert.equal(
      reply,
      '「late」组已标记为加载，但当前没有可用的组内工具；工具出现后会自动加入你的工具列表，无需再次调用。',
    )
    assert.deepEqual(app.namesFor(loadedAgent), initial, 'no tools to reveal yet, loader call succeeds')
    assert.equal(
      await invokeLoader(loader, loadedAgent),
      '「late」组已经加载，但当前没有可用的组内工具；工具出现后会自动加入你的工具列表，无需再次调用。',
    )
    assert.deepEqual(app.namesFor(loadedAgent), initial, 'repeat call while still empty stays idempotent')

    // MCP tool appears later (initial sync completed after the plugin loaded).
    const disposeLate = app.registerTool('mcp__late__one')
    assert.deepEqual(app.namesFor(loadedAgent), [...initial, 'mcp__late__one'].sort())
    assert.deepEqual(app.namesFor(otherAgent), initial, 'unloaded group stays hidden on other Agents')
    assert.equal(
      await invokeLoader(loader, loadedAgent),
      '「late」组已经加载，无需再次调用。当前可用工具（1 个）：\n'
        + '- mcp__late__one: fake tool mcp__late__one',
    )

    const newAgent = app.createAgent('new-after-tool')
    assert.deepEqual(app.namesFor(newAgent), initial, 'new Agents start with the group hidden')

    // MCP reconnect: tool removed, then re-registered (possibly with a new name).
    disposeLate()
    assert.deepEqual(app.namesFor(otherAgent), initial)
    assert.equal(
      await invokeLoader(loader, loadedAgent),
      '「late」组已经加载，但当前没有可用的组内工具；工具出现后会自动加入你的工具列表，无需再次调用。',
    )
    const disposeTwo = app.registerTool('mcp__late__two')
    assert.deepEqual(app.namesFor(otherAgent), initial, 'tools/change refreshes the mask')
    assert.deepEqual(app.namesFor(loadedAgent), [...initial, 'mcp__late__two'].sort())
    assert.equal(
      await invokeLoader(loader, loadedAgent),
      '「late」组已经加载，无需再次调用。当前可用工具（1 个）：\n'
        + '- mcp__late__two: fake tool mcp__late__two',
    )
    disposeTwo()
  } finally {
    await app.dispose()
  }
})

test('A8: exact names stay hidden before they register and are revealed when loaded', async () => {
  const config = {
    groups: [
      {
        name: 'exact',
        loader: 'load_exact_tools',
        description: '加载精确名单工具',
        tools: ['mcp__exact__fixed'],
      },
    ],
  }
  const app = await setupApp({ config })
  try {
    await app.applyPlugin()
    const waiting = app.createAgent('waiting')
    const loaded = app.createAgent('loaded')
    await invokeLoader(app.loaderFor('load_exact_tools', loaded), loaded)

    app.registerTool('mcp__exact__fixed')
    assert.deepEqual(app.namesFor(waiting), ['load_exact_tools'])
    assert.deepEqual(app.namesFor(loaded), ['load_exact_tools', 'mcp__exact__fixed'])
  } finally {
    await app.dispose()
  }
})

test('A7: disposing the plugin fiber removes loaders and restrictions', async () => {
  const tools = ['mcp__local__chrome_navigate', 'mcp__local__siyuan_search', 'mcp__other__ping']
  const app = await setupApp({ tools, config: browserConfig })
  try {
    const fiber = await app.applyPlugin()
    const agent = app.createAgent('a')
    await invokeLoader(app.loaderFor('load_browser_tools', agent), agent)
    assert.ok(app.namesFor(agent).includes('mcp__local__chrome_navigate'))
    assert.deepEqual(app.namesFor(agent).filter((name) => name.startsWith('mcp__local__siyuan_')), [])

    await fiber.dispose()
    assert.deepEqual(app.namesFor(agent), [...tools].sort())
    assert.equal(app.loaderFor('load_browser_tools', agent), undefined)
  } finally {
    await app.dispose()
  }
})

test('A7/A12: existing Agents are masked when the plugin loads; disposal cleans them up', async () => {
  const tools = ['mcp__local__chrome_navigate', 'mcp__local__siyuan_search']
  const app = await setupApp({ tools, config: browserConfig })
  try {
    const existing = app.createAgent('existing')
    assert.deepEqual(app.namesFor(existing), [...tools].sort(), 'before plugin load everything is visible')
    await app.applyPlugin()
    assert.deepEqual(app.namesFor(existing), ['load_browser_tools', 'load_note_tools'])

    await app.disposeAgent(existing)
    // Disposing an Agent must not throw or leave a state that breaks later refreshes.
    app.registerTool('mcp__local__chrome_late')
  } finally {
    await app.dispose()
  }
})

test('A9: empty groups is a true no-op', async () => {
  const app = await setupApp({ tools: ['mcp__a__x', 'mcp__b__y'], config: { groups: [] } })
  try {
    await app.applyPlugin()
    const agent = app.createAgent('a')
    assert.deepEqual(app.namesFor(agent), ['mcp__a__x', 'mcp__b__y'])
  } finally {
    await app.dispose()
  }
})

test('A9: loader name colliding with an existing tool fails activation', async () => {
  const app = await setupApp({ tools: ['load_browser_tools'], config: browserConfig })
  try {
    await assert.rejects(app.applyPlugin(), /loader 工具名 "load_browser_tools" 与已注册工具冲突/)
  } finally {
    await app.dispose()
  }
})

test('A9: invalid config is rejected by the Config schema before activation', async () => {
  for (const [config, expected] of [
    [
      { groups: [{ name: 'x', loader: 'load_x', description: 'x', tools: [], patterns: [] }] },
      /空组/,
    ],
    [
      {
        groups: [
          { name: 'a', loader: 'load_a', description: 'a', patterns: ['mcp__shared__*'] },
          { name: 'b', loader: 'load_b', description: 'b', patterns: ['mcp__shared__x*'] },
        ],
      },
      /工具规则重叠/,
    ],
  ]) {
    const app = await setupApp()
    try {
      await assert.rejects(app.applyPlugin(config), expected)
    } finally {
      await app.dispose()
    }
  }
})

test('A9: malformed config values fail activation through the Config schema', async () => {
  const app = await setupApp()
  try {
    await assert.rejects(app.applyPlugin({ groups: 'not-an-array' }), /expected array/)
  } finally {
    await app.dispose()
  }
})

test('loader requires a caller Agent', async () => {
  const app = await setupApp({ tools: ['mcp__local__chrome_navigate'], config: browserConfig })
  try {
    await app.applyPlugin()
    const loader = app.loaderFor('load_browser_tools')
    await assert.rejects(() => loader.execute({}, {}), /必须在 agent 会话中调用/)
  } finally {
    await app.dispose()
  }
})

test('A1/A2/A8: wildcard groups see MCP tools mounted in an Agent preset scope', async () => {
  const app = await setupApp({
    tools: ['mcp__other__ping'],
    config: {
      groups: [
        { name: 'preset', loader: 'load_preset_tools', description: '加载 preset 工具', patterns: ['mcp__preset__*'] },
      ],
    },
  })
  let presetScope
  try {
    await app.applyPlugin()
    const presetKey = { preset: 'test-preset' }
    presetScope = createScope(app.hostCtx, presetKey)
    presetScope.ctx.tools.register(makeTool('mcp__preset__one'))
    const agentA = app.createAgent('a', { parent: presetKey })
    const agentB = app.createAgent('b', { parent: presetKey })
    const initial = ['load_preset_tools', 'mcp__other__ping']
    assert.deepEqual(app.namesFor(agentA), initial)
    assert.deepEqual(app.namesFor(agentB), initial)

    const reply = await invokeLoader(app.loaderFor('load_preset_tools', agentA), agentA)
    assert.equal(
      reply,
      '已加载「preset」组（1 个工具）。这些工具已加入你的工具列表，可直接调用：\n'
        + '- mcp__preset__one: fake tool mcp__preset__one',
    )
    assert.deepEqual(app.namesFor(agentA), [...initial, 'mcp__preset__one'].sort())
    assert.deepEqual(app.namesFor(agentB), initial)

    const latePresetKey = { preset: 'late-preset' }
    const latePresetScope = createScope(app.hostCtx, latePresetKey)
    latePresetScope.ctx.tools.register(makeTool('mcp__preset__late'))
    const agentC = app.createAgent('c', { parent: latePresetKey })
    assert.deepEqual(app.namesFor(agentC), initial)
    await latePresetScope.dispose()
  } finally {
    await presetScope?.dispose()
    await app.dispose()
  }
})

test('A12: a group stays visible when its loader is shadowed for an Agent', async () => {
  const app = await setupApp({
    tools: ['mcp__shadow__one'],
    config: {
      groups: [
        { name: 'shadow', loader: 'load_shadow_tools', description: '加载 shadow 工具', patterns: ['mcp__shadow__*'] },
      ],
    },
  })
  const presetScopes = []
  try {
    await app.applyPlugin()
    const presetKey = { preset: 'shadow-preset' }
    const presetScope = createScope(app.hostCtx, presetKey)
    presetScopes.push([presetKey, presetScope])
    presetScope.ctx.tools.register(makeTool('load_shadow_tools'))

    const shadowed = app.createAgent('shadowed', { parent: presetKey })
    const normal = app.createAgent('normal')
    assert.deepEqual(app.namesFor(shadowed), ['load_shadow_tools', 'mcp__shadow__one'])
    assert.deepEqual(app.namesFor(normal), ['load_shadow_tools'])
  } finally {
    for (const [, scope] of presetScopes) await scope.dispose()
    await app.dispose()
  }
})

test('A9: an existing Agent whose preset shadows a loader fails activation', async () => {
  const app = await setupApp({
    config: {
      groups: [
        { name: 'shadow', loader: 'load_shadow_tools', description: '加载 shadow 工具', patterns: ['mcp__shadow__*'] },
      ],
    },
  })
  const presetKey = { preset: 'shadow-preset' }
  const presetScope = createScope(app.hostCtx, presetKey)
  try {
    presetScope.ctx.tools.register(makeTool('load_shadow_tools'))
    app.createAgent('existing', { parent: presetKey })
    await assert.rejects(app.applyPlugin(), /loader 工具名 "load_shadow_tools" 与已注册工具冲突/)
  } finally {
    await presetScope.dispose()
    await app.dispose()
  }
})

test('volatile config updates swap live groups and reset loaded state', async () => {
  const app = await setupApp({
    tools: ['mcp__local__chrome_navigate', 'mcp__local__siyuan_search', 'mcp__extra__one'],
  })
  try {
    let groups = [
      { name: 'browser', loader: 'load_browser_tools', description: '浏览器', tools: [], patterns: ['mcp__local__chrome_*'] },
      { name: 'note', loader: 'load_note_tools', description: '远程思源笔记', tools: [], patterns: ['mcp__local__siyuan_*'] },
    ]
    const fakeConfig = { groups: { get: () => groups } }
    await app.root.plugin({
      name: 'test-volatile-wrapper',
      inject: ['tools', 'agents'],
      apply(ctx) {
        plugin.apply(ctx, fakeConfig)
      },
    })
    const agent = app.createAgent('a')
    assert.deepEqual(app.namesFor(agent), ['load_browser_tools', 'load_note_tools', 'mcp__extra__one'])
    await invokeLoader(app.loaderFor('load_browser_tools', agent), agent)
    assert.ok(app.namesFor(agent).includes('mcp__local__chrome_navigate'))

    groups = [
      { name: 'extra', loader: 'load_extra_tools', description: 'extra', tools: [], patterns: ['mcp__extra__*'] },
    ]
    app.root.emit('loader/volatile-update', [['groups']])
    assert.equal(app.loaderFor('load_browser_tools', agent), undefined)
    assert.equal(app.loaderFor('load_note_tools', agent), undefined)
    assert.ok(app.loaderFor('load_extra_tools', agent))
    assert.deepEqual(app.namesFor(agent), [
      'load_extra_tools',
      'mcp__local__chrome_navigate',
      'mcp__local__siyuan_search',
    ], 'the new generation resets loaded groups; removed groups stop hiding')
    assert.equal(
      await invokeLoader(app.loaderFor('load_extra_tools', agent), agent),
      '已加载「extra」组（1 个工具）。这些工具已加入你的工具列表，可直接调用：\n'
        + '- mcp__extra__one: fake tool mcp__extra__one',
    )
    assert.ok(app.namesFor(agent).includes('mcp__extra__one'))

    groups = []
    app.root.emit('loader/volatile-update', [['groups']])
    assert.equal(app.loaderFor('load_extra_tools', agent), undefined)
    assert.deepEqual(app.namesFor(agent), [
      'mcp__extra__one',
      'mcp__local__chrome_navigate',
      'mcp__local__siyuan_search',
    ])
  } finally {
    await app.dispose()
  }
})

test('users can define arbitrary groups with prefixes and exact tool names', async () => {
  const config = {
    groups: [
      { name: 'alpha', loader: 'load_alpha_tools', description: 'alpha', patterns: ['mcp__alpha__*'] },
      { name: 'beta', loader: 'load_beta_tools', description: 'beta', tools: ['mcp__beta__exact'] },
      { name: 'gamma', loader: 'load_gamma_tools', description: 'gamma', patterns: ['mcp__gamma__pre*'] },
    ],
  }
  const app = await setupApp({
    tools: ['mcp__alpha__one', 'mcp__beta__exact', 'mcp__gamma__prefix', 'mcp__other__ping'],
    config,
  })
  try {
    await app.applyPlugin()
    const agent = app.createAgent('a')
    const initial = [
      'load_alpha_tools',
      'load_beta_tools',
      'load_gamma_tools',
      'mcp__other__ping',
    ]
    assert.deepEqual(app.namesFor(agent), initial)

    await invokeLoader(app.loaderFor('load_beta_tools', agent), agent)
    assert.deepEqual(app.namesFor(agent), [...initial, 'mcp__beta__exact'].sort())
    await invokeLoader(app.loaderFor('load_gamma_tools', agent), agent)
    assert.deepEqual(app.namesFor(agent), [
      ...initial,
      'mcp__beta__exact',
      'mcp__gamma__prefix',
    ].sort())
    assert.equal(app.namesFor(agent).includes('mcp__alpha__one'), false)
    await invokeLoader(app.loaderFor('load_alpha_tools', agent), agent)
    assert.deepEqual(app.namesFor(agent), [
      ...initial,
      'mcp__alpha__one',
      'mcp__beta__exact',
      'mcp__gamma__prefix',
    ].sort())
  } finally {
    await app.dispose()
  }
})

test('Host Config validation rejects a loader colliding with a registered tool before save', async () => {
  const app = await setupApp({ tools: ['mcp__other__ping'] })
  try {
    const fiber = await app.applyPlugin()
    const conflict = plugin.Config['~standard'].validate({
      groups: [{
        name: 'bad',
        loader: 'mcp__other__ping',
        description: '冲突 loader',
        tools: [],
        patterns: ['mcp__bad__*'],
      }],
    })
    assert.ok(conflict.issues?.length > 0)
    assert.match(conflict.issues[0].message, /loader 工具名 "mcp__other__ping" 与已注册工具冲突/)

    const reuseOwnLoader = plugin.Config['~standard'].validate({
      groups: [{
        name: 'renamed',
        loader: 'load_browser_tools',
        description: '替代当前 loader',
        tools: [],
        patterns: ['mcp__renamed__*'],
      }],
    })
    assert.equal(reuseOwnLoader.issues, undefined, 'the current generation loader names are being replaced')

    await fiber.dispose()
    const afterDispose = plugin.Config['~standard'].validate({
      groups: [{
        name: 'after',
        loader: 'mcp__other__ping',
        description: 'dispose 后无注册表检查',
        tools: [],
        patterns: ['mcp__after__*'],
      }],
    })
    assert.equal(afterDispose.issues, undefined, 'the registry-aware checker is released on unload')
  } finally {
    await app.dispose()
  }
})

test('registering the row page opts out of schema-generated settings pages', async () => {
  const app = await setupApp()
  try {
    const fiber = await app.applyPlugin()
    const policy = app.settingsPolicies.at(-1)
    assert.ok(policy, 'settings.configure must be called when the service exists')
    assert.deepEqual(policy.presentation, { auto: false })
    assert.equal(policy.owner, fiber)
    await fiber.dispose()
    assert.equal(policy.disposed, true)
  } finally {
    await app.dispose()
  }
})

test('A7: manager releases per-Agent state and restrictions on agent disposal and shutdown', async () => {
  const { groups } = parseConfig({
    groups: [
      { name: 'one', loader: 'load_one', description: 'one', patterns: ['mcp__one__*'] },
      { name: 'two', loader: 'load_two', description: 'two', patterns: ['mcp__two__*'] },
    ],
  })
  const names = ['mcp__one__a', 'mcp__two__b']
  const ctx = { tools: { getAll: () => names.map((name) => ({ name })) } }
  const manager = createGroupManager(ctx, groups)
  const staleLoader = manager.loaderTool(groups[0])

  const makeFakeAgent = (id) => {
    const restrictions = []
    const agent = {
      id,
      ctx: {
        tools: {
          restrict(filter) {
            const record = { filter, disposed: false, dispose: undefined }
            record.dispose = () => {
              record.disposed = true
            }
            restrictions.push(record)
            return record.dispose
          },
        },
      },
    }
    return { agent, restrictions }
  }

  const a = makeFakeAgent('a')
  manager.onCreated(a.agent)
  assert.equal(a.restrictions.length, 1)
  assert.deepEqual(a.restrictions[0].filter.deny.sort(), ['mcp__one__a', 'mcp__two__b'])
  assert.equal(manager.size, 1)

  const loaded = manager.load(groups[0], a.agent)
  assert.equal(
    loaded,
    '已加载「one」组（1 个工具）。这些工具已加入你的工具列表，可直接调用：\n'
      + '- mcp__one__a: （无描述）',
  )
  assert.equal(a.restrictions[0].disposed, true, 'old restriction is replaced')
  assert.equal(a.restrictions.length, 2)
  assert.deepEqual(a.restrictions[1].filter.deny, ['mcp__two__b'])

  manager.releaseAgent(a.agent)
  assert.equal(a.restrictions[1].disposed, true)
  assert.equal(manager.size, 0)

  const b = makeFakeAgent('b')
  manager.onCreated(b.agent)
  assert.equal(manager.size, 1)
  manager.shutdown()
  assert.equal(b.restrictions[0].disposed, true)
  assert.equal(manager.size, 0)
  await assert.rejects(
    () => staleLoader.execute({}, { agent: b.agent, signal: new AbortController().signal }),
    /配置已更新，请重新调用当前 loader/,
  )
})

test('A3/A12: a registry read failure is reported separately from an empty group', () => {
  const { groups } = parseConfig({
    groups: [
      {
        name: 'one',
        loader: 'load_one',
        description: 'one',
        tools: ['mcp__one__missing'],
      },
    ],
  })
  const agent = {
    id: 'a',
    ctx: {
      tools: {
        restrict() {
          return () => {}
        },
      },
    },
  }
  const manager = createGroupManager(
    { tools: { getAll() { throw new Error('registry unavailable') } } },
    groups,
  )
  manager.onCreated(agent)
  const first = manager.load(groups[0], agent)
  const again = manager.load(groups[0], agent)
  assert.equal(
    first,
    '已加载「one」组，但暂时无法读取当前工具列表，无法确认组内可用工具；工具就绪后会自动加入你的工具列表，无需再次调用。',
  )
  assert.equal(
    again,
    '「one」组已经加载，但暂时无法读取当前工具列表，无法确认组内可用工具；工具就绪后会自动加入你的工具列表，无需再次调用。',
  )
  assert.equal(first.includes('mcp__one__missing'), false)
  manager.shutdown()
})
