/**
 * Static checks for dsh-auto-continue.
 *
 * Runs without spawning a child process and without touching a profile, so it
 * works inside a sandboxed Harness session. It verifies the two things that
 * silently break a profile bundle: a manifest that does not describe what was
 * shipped, and a host module that imports something the Loader cannot resolve.
 *
 * @module dsh-auto-continue/scripts/check
 */

import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const failures = []

/**
 * Record one check outcome.
 * @param {boolean} ok - whether the check passed.
 * @param {string} label - what was checked.
 * @param {string} [detail] - failure detail.
 */
function check(ok, label, detail) {
  if (ok) console.log(`PASS  ${label}`)
  else {
    console.log(`FAIL  ${label}${detail === undefined ? '' : `: ${detail}`}`)
    failures.push(label)
  }
}

const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))

// --- manifest -------------------------------------------------------------

check(manifest.name === 'dsh-auto-continue', 'package name', manifest.name)
check(typeof manifest.version === 'string' && /^\d+\.\d+\.\d+/.test(manifest.version), 'semver version', manifest.version)
check(manifest.type === 'module', 'ESM package', String(manifest.type))
check(manifest.main === 'lib/index.js', 'main entry', String(manifest.main))
check(manifest.dsh?.bundle?.patch === './cordis.patch.yml', 'dsh.bundle.patch declared')
check(manifest.dsh?.manifestVersion === 1, 'dsh.manifestVersion is 1')
check(typeof manifest.engines?.dsh === 'string', 'engines.dsh declared', String(manifest.engines?.dsh))

// The white list is what `pnpm pack` ships; a missing entry installs a broken
// bundle that still resolves locally.
for (const required of ['lib/index.js', 'cordis.patch.yml', 'README.md']) {
  check(manifest.files.includes(required), `files includes ${required}`)
}

check(
  manifest.exports?.['.'] === './lib/index.js',
  'exports["."] points at the host entry',
)

// --- patch ----------------------------------------------------------------

const patch = await readFile(join(root, 'cordis.patch.yml'), 'utf8')
const rowName = patch.match(/name:\s*'([^']+)'/)?.[1]
const rowId = patch.match(/id:\s*([^\s]+)/)?.[1]
check(rowName === manifest.name, 'patch row name matches package name', rowName)
check(typeof rowId === 'string' && rowId.length > 0, 'patch row id present', String(rowId))

// --- host module ----------------------------------------------------------

const entryUrl = pathToFileURL(join(root, 'lib/index.js')).href
const source = await readFile(join(root, 'lib/index.js'), 'utf8')

// Zero runtime dependencies is the contract this plugin ships under: the
// Loader resolves a profile plugin from the profile's node_modules, and only
// Node built-ins are guaranteed there.
const specifiers = [...source.matchAll(/^import\s[^\n]*?from\s+'([^']+)'/gm)].map((match) => match[1])
const external = specifiers.filter((specifier) => !specifier.startsWith('node:'))
check(external.length === 0, 'host module imports only node: built-ins', external.join(', '))

let module
try {
  module = await import(entryUrl)
  check(true, 'host module loads')
} catch (error) {
  check(false, 'host module loads', error instanceof Error ? error.message : String(error))
}

if (module !== undefined) {
  check(module.name === manifest.name, 'exported name matches package name', String(module.name))
  check(typeof module.apply === 'function', 'exports apply(ctx, config)')
  check(typeof module.resolveConfig === 'function', 'exports resolveConfig for tests')

  // A malformed config must fail at activation, not halfway through a turn.
  const wrong = [
    ['enabled', { enabled: 1 }],
    ['maxInTurn', { maxInTurn: -1 }],
    ['emptyGiveUp', { emptyGiveUp: 1.5 }],
    ['text', { text: '' }],
    ['summary', { summary: null }],
  ]
  for (const [field, config] of wrong) {
    let threw = false
    try {
      module.resolveConfig(config)
    } catch {
      threw = true
    }
    check(threw, `resolveConfig rejects bad ${field}`)
  }
}

// --- result ---------------------------------------------------------------

if (failures.length > 0) {
  console.log(`\nRESULT: FAIL (${failures.length} check(s))`)
  process.exitCode = 1
} else {
  console.log('\nRESULT: PASS')
}
assert.ok(true)
