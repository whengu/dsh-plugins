/**
 * Host packages for the tests (test-only; nothing here ships with the plugin).
 *
 * `lib/index.js` imports `@deepseek-ai/dsh-tools` (`defineTool`), supplied by
 * the installed dsh at runtime. A clean checkout has no `node_modules`, so the
 * integration test aliases that host specifier (and the host packages the test
 * drives directly) to the installed dsh before dynamically importing them.
 *
 * Search order: `DSH_HOST_DIR`, then the node installation's global module
 * roots, then the same roots below every PATH entry (covers nvm/pnpm launchers).
 */

import { existsSync, readFileSync } from 'node:fs'
import { createRequire, register } from 'node:module'
import { delimiter, dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const HOST_PACKAGE = '@deepseek-ai/dsh'

/** Bare specifiers aliased for the test process. */
export const HOST_MODULES = [
  '@deepseek-ai/cordis',
  '@deepseek-ai/dsh-tools',
  '@deepseek-ai/dsh-tool-registry-native',
  '@deepseek-ai/dsh-scope',
  '@deepseek-ai/schemastery',
]

function globalModuleRoots() {
  const roots = []
  const nodeDir = dirname(process.execPath)
  roots.push(join(nodeDir, 'node_modules'))
  roots.push(join(nodeDir, '..', 'lib', 'node_modules'))
  for (const entry of (process.env.PATH ?? '').split(delimiter)) {
    if (entry.length === 0) continue
    roots.push(join(entry, 'node_modules'))
    roots.push(join(entry, '..', 'lib', 'node_modules'))
    roots.push(join(entry, '..', 'node_modules'))
  }
  return roots
}

function findHostPackageDir() {
  const tried = []
  const override = process.env.DSH_HOST_DIR
  if (override !== undefined && override.length > 0) {
    const dir = resolve(override)
    if (existsSync(join(dir, 'package.json'))) return dir
    tried.push(`${override}（来自 DSH_HOST_DIR）`)
  }
  for (const root of globalModuleRoots()) {
    const dir = join(root, HOST_PACKAGE)
    if (existsSync(join(dir, 'package.json'))) return dir
    tried.push(root)
  }
  throw new Error(
    'test: 找不到 dsh 安装目录；测试从 dsh 安装里取 @deepseek-ai/dsh-tools 等宿主包。\n' +
      `已查找：\n${tried.map((entry) => `  - ${entry}`).join('\n')}\n` +
      '把 DSH_HOST_DIR 指向已安装的 @deepseek-ai/dsh 包目录后重试。',
  )
}

function hostModuleDir(hostPackageDir, name) {
  const anchor = createRequire(join(hostPackageDir, 'package.json'))
  for (const nodeModules of anchor.resolve.paths(name) ?? []) {
    const dir = join(nodeModules, ...name.split('/'))
    if (existsSync(join(dir, 'package.json'))) return dir
  }
  return undefined
}

function entryFile(packageDir) {
  const manifest = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'))
  const exported = manifest.exports?.['.']
  const target =
    typeof exported === 'string'
      ? exported
      : (exported?.import ?? exported?.default ?? exported?.require ?? manifest.module ?? manifest.main)
  if (typeof target !== 'string') throw new Error(`test: ${packageDir} 没有可用的入口文件声明`)
  return join(packageDir, target)
}

export function hostEntryPoints() {
  const hostPackageDir = findHostPackageDir()
  const entries = {}
  for (const name of HOST_MODULES) {
    const dir = hostModuleDir(hostPackageDir, name)
    if (dir === undefined) {
      throw new Error(`test: dsh 安装在 ${hostPackageDir}，但其中找不到 ${name}。`)
    }
    entries[name] = pathToFileURL(entryFile(dir)).href
  }
  return entries
}

/**
 * Install host aliases. Call before dynamically importing `lib/index.js` or
 * any aliased host package.
 */
export function registerHostModules() {
  const entries = hostEntryPoints()
  register(new URL('./host-loader.mjs', import.meta.url).href, { data: { entries } })
  return entries
}
