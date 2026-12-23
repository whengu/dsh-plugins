/**
 * Static checks — the `pnpm check` gate.
 *
 * Deliberately dependency-free: the plugin's host imports resolve only inside
 * a dsh installation, so this script checks syntax with `node --check` instead
 * of importing `lib/index.js` or `lib/schema.js`.
 *
 * Covers:
 *   1. every `lib/*.js` parses (including the browser bundle);
 *   2. `package.json` declares the bundle + client contract and whitelists
 *      every runtime file, locale resource, and the icon;
 *   3. `cordis.patch.yml` inserts exactly one entry whose name is the package
 *      name and whose id is `mcp-tool-groups`;
 *   4. locale metadata and the icon are present and valid.
 */

import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const problems = []
const check = (condition, message) => {
  if (!condition) problems.push(message)
}

// --- 1. syntax -------------------------------------------------------------
const libFiles = readdirSync(join(root, 'lib')).filter((fileName) => fileName.endsWith('.js'))
check(libFiles.length > 0, 'lib/ 下没有任何 .js 文件')
for (const file of libFiles) {
  try {
    execFileSync(process.execPath, ['--check', join(root, 'lib', file)], { stdio: 'pipe' })
  } catch (error) {
    problems.push(`lib/${file} 解析失败：${String(error.stderr ?? error.message).trim().split('\n')[0]}`)
  }
}

// --- 2. package contract ---------------------------------------------------
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
check(pkg.name === 'dsh-mcp-tool-groups', `包名应为 dsh-mcp-tool-groups，实际 ${pkg.name}`)
check(typeof pkg.version === 'string' && /^\d+\.\d+\.\d+/.test(pkg.version), 'version 必须形如 x.y.z')
check(pkg.type === 'module', 'type 必须是 "module"')
check(pkg.main === 'lib/index.js', 'main 必须是 lib/index.js')
check(pkg.dsh?.bundle?.patch === './cordis.patch.yml', 'dsh.bundle.patch 缺失或指向错误（缺了只装不加载）')
check(pkg.dsh?.client?.platform === 'web', 'dsh.client.platform 必须是 web（GUI 配置页在浏览器半边）')
check(
  Array.isArray(pkg.dsh?.client?.inject)
    && pkg.dsh.client.inject.includes('@deepseek-ai/dsh-client-locale')
    && pkg.dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-plugin-manager'),
  'dsh.client.inject 必须列出 locale 与 plugin-manager 客户端包',
)
const dshRange = typeof pkg.engines?.dsh === 'string' ? pkg.engines.dsh.trim() : ''
check(dshRange.length > 0, 'engines.dsh 必须声明')
// A lower bound only: an upper bound or `^` rejects future dsh releases at install time.
check(
  /^>=\s*[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$/.test(dshRange),
  `engines.dsh 必须是单一下限（形如 >=0.3.0-rc.4），实际 "${dshRange}"`,
)
check(pkg.exports?.['.'] === './lib/index.js', 'exports["."] 必须指向 ./lib/index.js')
check(pkg.exports?.['./client'] === './lib/client.js', 'exports["./client"] 缺失或指向错误')
check(pkg.exports?.['./locale/*.json'] === './locale/*.json', 'exports["./locale/*.json"] 缺失')
check(pkg.exports?.['./icon'] === './icon.svg', 'exports["./icon"] 缺失')
check(pkg.exports?.['./cordis.patch.yml'] === './cordis.patch.yml', 'exports["./cordis.patch.yml"] 缺失')

const required = [
  'lib/index.js',
  ...libFiles.filter((fileName) => fileName !== 'index.js').map((fileName) => `lib/${fileName}`),
  'cordis.patch.yml',
  'locale/en.json',
  'locale/zh.json',
  'icon.svg',
  'README.md',
]
for (const file of required) {
  const listed = Array.isArray(pkg.files) && pkg.files.some((entry) => {
    if (typeof entry !== 'string') return false
    if (entry === file) return true
    const pattern = entry
      .replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replaceAll('*', '[^/]*')
    return new RegExp(`^${pattern}$`).test(file)
  })
  check(listed, `files 白名单缺少 ${file}（打包会缺文件）`)
}

// --- 3. bundle patch contract ---------------------------------------------
const patch = readFileSync(join(root, 'cordis.patch.yml'), 'utf8')
const ids = [...patch.matchAll(/^\s*- id:\s*(\S+)\s*$/gm)].map((match) => match[1])
const names = [...patch.matchAll(/^\s*name:\s*['"]?([^'"\s]+)['"]?\s*$/gm)].map((match) => match[1])
check(ids.length === 1, `cordis.patch.yml 应只有 1 个 entry，实际 ${ids.length}`)
check(ids[0] === 'mcp-tool-groups', `entry id 应为 mcp-tool-groups，实际 ${ids[0]}`)
check(names[0] === pkg.name, `entry name 应为 ${pkg.name}，实际 ${names[0]}`)

// --- 4. display metadata and icon -----------------------------------------
for (const language of ['en', 'zh']) {
  let meta
  try {
    meta = JSON.parse(readFileSync(join(root, 'locale', `${language}.json`), 'utf8')).meta
  } catch (error) {
    problems.push(`locale/${language}.json 无法解析：${String(error.message).split('\n')[0]}`)
    continue
  }
  check(typeof meta?.title === 'string' && meta.title.trim().length > 0, `locale/${language}.json meta.title 不能为空`)
  check(typeof meta?.description === 'string' && meta.description.trim().length > 0, `locale/${language}.json meta.description 不能为空`)
}
try {
  const icon = readFileSync(join(root, 'icon.svg'))
  check(icon.length > 0 && icon.length <= 256 * 1024, 'icon.svg 必须非空且不超过 256 KiB')
} catch {
  problems.push('icon.svg 不存在')
}

// --- 5. no legacy standalone-file/API remnants in runtime files -------------
for (const file of ['cordis.patch.yml', 'package.json', ...libFiles.map((fileName) => `lib/${fileName}`)]) {
  const content = readFileSync(join(root, file), 'utf8')
  check(
    !/dsh-mcp-tool-groups\/config\.json|\/api\/mcp-tool-groups\/config|独立配置文件|独立 JSON|store\.js|api\.js/.test(content),
    `${file} 仍包含旧独立配置/API 方案的残留说明或引用`,
  )
}

// --- report ----------------------------------------------------------------
if (problems.length > 0) {
  console.error(`check 失败（${problems.length} 项）：`)
  for (const problem of problems) console.error(`  - ${problem}`)
  process.exit(1)
}
console.log(`check 通过：${libFiles.length} 个 lib 文件语法正常，包契约与 patch 契约一致（${ids[0]} / ${pkg.name}）。`)
