import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')

/** Evaluate the browser bundle and return its lazy factory. */
function loadClientFactory() {
  let definition
  const window = {
    __ModuleLoader__: {
      load(value) {
        definition = value
      },
    },
  }
  vm.runInNewContext(source, { window })
  assert.ok(definition, 'client bundle must call window.__ModuleLoader__.load')
  return definition
}

test('client bundle registers under the package name and exposes slots+locale injection', () => {
  const definition = loadClientFactory()
  assert.equal(definition.id, 'dsh-mcp-tool-groups')
  const react = { createElement: () => null }
  const plugin = definition.factory((name) => {
    assert.equal(name, 'react')
    return react
  })
  assert.deepEqual([...plugin.inject], ['slots', 'locale'])
  assert.equal(typeof plugin.apply, 'function')
})

test('client apply registers zh/en dictionaries and the row configuration slot', () => {
  const definition = loadClientFactory()
  const plugin = definition.factory(() => ({ createElement: () => null }))
  const locales = []
  const slots = []
  const effects = []
  const ctx = {
    effect(callback, label) {
      const dispose = callback()
      effects.push({ label, dispose })
      return dispose
    },
    locale: {
      register(namespace, dictionaries) {
        locales.push({ namespace, dictionaries })
        return () => {}
      },
    },
    slots: {
      inject(owner, callback) {
        slots.push({ owner })
        return callback()
      },
      register(options, component) {
        slots.push({ register: options, component })
        return () => {}
      },
    },
  }
  plugin.apply(ctx)

  assert.equal(locales.length, 1)
  assert.equal(locales[0].namespace, 'mcpToolGroups')
  const { zh, en } = locales[0].dictionaries
  assert.ok(zh && en, 'both baseline locales are registered')
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort())
  for (const [key, value] of Object.entries(zh)) {
    assert.equal(typeof value, 'string')
    assert.ok(value.length > 0, `zh.${key} must not be empty`)
  }
  for (const [key, value] of Object.entries(en)) {
    assert.equal(typeof value, 'string')
    assert.ok(value.length > 0, `en.${key} must not be empty`)
  }

  assert.equal(slots[0].owner, 'plugins.row.config')
  assert.deepEqual(
    {
      name: slots[1].register.name,
      key: slots[1].register.key,
      locale: slots[1].register.locale,
    },
    {
      name: 'plugins.row.config',
      key: 'dsh-mcp-tool-groups#mcp-tool-groups',
      locale: 'mcpToolGroups',
    },
  )
  assert.equal(typeof slots[1].component, 'function')

  const summary = slots[1].component({ view: 'summary', t: (key) => key })
  assert.equal(summary, 'summary')
})

test('the config page uses the official row form instead of a private HTTP route', () => {
  assert.equal(source.includes('/api/mcp-tool-groups/config'), false)
  assert.equal(/\bfetch\s*\(/.test(source), false)
  assert.match(source, /form\.state/)
  assert.match(source, /form\.mutate\(/)
  assert.match(source, /path:\s*\['groups'\]/)
})
