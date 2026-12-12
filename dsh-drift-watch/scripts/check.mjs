/**
 * Static checks — the first half of the `pnpm check` gate.
 *
 * Deliberately dependency-free and runnable on a clean checkout. The pure Host
 * modules import only Node built-ins and relative files, so importing them here
 * is both the syntax check and the proof that the module graph resolves — a
 * stronger statement than `node --check`, which only parses.
 *
 * Two files cannot be imported on a clean checkout and are parsed instead:
 * `lib/index.js` imports `@deepseek-ai/schemastery` (supplied by dsh at runtime,
 * absent here), and `lib/client.js` expects `window.__ModuleLoader__` and
 * `require("react")`. `node --check` with inherited stdio parses them without
 * resolving anything, and the child's own syntax error prints in place.
 *
 * Why not piped stdio: a sandboxed harness refuses pipes to child processes
 * (`spawnSync … EPERM`), while inherited stdio works.
 *
 * What it covers:
 *   1. every Host `lib/*.js` loads, or at least parses when a host package is
 *      involved;
 *   2. `package.json` declares the bundle + client contract, and `files`
 *      whitelists every runtime file and display resource;
 *   3. `cordis.patch.yml` inserts exactly one entry with the expected id/name;
 *   4. no runtime dependencies: every bare import is a declared optional peer;
 *   5. the browser bundle registers under the package name and exports its form;
 *   6. both locale files carry `meta.title` and `meta.description`, and the
 *      icon is a plausible SVG within the size limit.
 */

import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const problems = [];
const check = (condition, message) => {
  if (!condition) problems.push(message);
};

const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

// --- 1. syntax and module graph -------------------------------------------
const libFiles = readdirSync(join(root, 'lib')).filter((name) => name.endsWith('.js'));
check(libFiles.length > 0, 'lib/ 下没有任何 .js 文件');
check(libFiles.includes('client.js'), 'lib/client.js 缺失（浏览器半边定义了配置页）');

/** Files that may not be imported here: one needs a host package, one needs a browser. */
const PARSE_ONLY = new Set(['index.js', 'client.js']);

for (const file of libFiles) {
  const path = join(root, 'lib', file);
  if (PARSE_ONLY.has(file) === false) {
    try {
      await import(pathToFileURL(path).href);
    } catch (error) {
      const detail = String(error?.stack ?? error?.message ?? error).split('\n')[0];
      problems.push(`lib/${file} 加载失败：${detail}`);
    }
    continue;
  }
  try {
    // Inherited stdio: a syntax error prints in place, and no pipe is opened.
    execFileSync(process.execPath, ['--check', path], { stdio: ['ignore', 'inherit', 'inherit'] });
  } catch {
    problems.push(`lib/${file} 解析失败（详情见上面的 node 输出）`);
  }
}

// --- 2. package contract ---------------------------------------------------
check(pkg.name === 'dsh-drift-watch', `包名应为 dsh-drift-watch，实际 ${pkg.name}`);
check(typeof pkg.version === 'string' && /^\d+\.\d+\.\d+/.test(pkg.version), 'version 必须形如 x.y.z');
check(pkg.type === 'module', 'type 必须是 "module"');
check(pkg.main === 'lib/index.js', 'main 必须是 lib/index.js');
check(pkg.dsh?.bundle?.patch === './cordis.patch.yml', 'dsh.bundle.patch 缺失或指向错误（缺了只装不加载）');
check(pkg.dsh?.client?.platform === 'web', 'dsh.client.platform 必须是 "web"（插件页的配置控件来自它）');
const dshRange = typeof pkg.engines?.dsh === 'string' ? pkg.engines.dsh.trim() : '';
check(dshRange.length > 0, 'engines.dsh 必须声明');
// A single lower bound only: an upper bound (or ^ / ~) makes the install gate
// refuse every future dsh major outright.
check(
  /^>=\s*[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$/.test(dshRange),
  `engines.dsh 必须是单一下限（形如 >=0.2.2-rc.5），实际 "${dshRange}"`,
);

const exportsContract = {
  '.': './lib/index.js',
  './client': './lib/client.js',
  './cordis.patch.yml': './cordis.patch.yml',
  './locale/*.json': './locale/*.json',
  './icon': './icon.svg',
};
for (const [key, expected] of Object.entries(exportsContract)) {
  check(pkg.exports?.[key] === expected, `exports["${key}"] 必须是 "${expected}"（实际 ${pkg.exports?.[key]}）`);
}

const required = [
  ...libFiles.map((name) => `lib/${name}`),
  'cordis.patch.yml',
  'locale/en.json',
  'locale/zh.json',
  'icon.svg',
  'README.md',
];
for (const file of required) {
  check(Array.isArray(pkg.files) && pkg.files.includes(file), `files 白名单缺少 ${file}（打包会缺文件）`);
}

// --- 3. bundle patch contract ---------------------------------------------
const patch = readFileSync(join(root, 'cordis.patch.yml'), 'utf8');
const ids = [...patch.matchAll(/^\s*- id:\s*(\S+)\s*$/gm)].map((match) => match[1]);
const names = [...patch.matchAll(/^\s*name:\s*['"]?([^'"\s]+)['"]?\s*$/gm)].map((match) => match[1]);
check(ids.length === 1, `cordis.patch.yml 应只有 1 个 entry，实际 ${ids.length}`);
check(ids[0] === 'drift-watch', `entry id 应为 drift-watch，实际 ${ids[0]}`);
check(names[0] === pkg.name, `entry name 应为 ${pkg.name}，实际 ${names[0]}`);

// --- 4. no runtime dependencies -------------------------------------------
check(
  pkg.dependencies === undefined || Object.keys(pkg.dependencies).length === 0,
  '不允许声明 dependencies：审查端点走 fetch，宿主模块只作为 optional peer',
);
const optionalPeers = new Set(
  Object.entries(pkg.peerDependenciesMeta ?? {})
    .filter(([, meta]) => meta?.optional === true)
    .map(([name]) => name),
);
for (const name of Object.keys(pkg.peerDependencies ?? {})) {
  check(optionalPeers.has(name), `peer "${name}" 必须标为 optional（运行时由 dsh 提供，缺失时不应阻断安装）`);
}

const specifiers = new Set();
for (const file of libFiles) {
  const source = readFileSync(join(root, 'lib', file), 'utf8');
  for (const match of source.matchAll(/^\s*import\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/gm)) specifiers.add(match[1]);
  for (const match of source.matchAll(/import\(\s*['"]([^'"]+)['"]\s*\)/g)) specifiers.add(match[1]);
  // The browser half is lazy-CJS: `require("react")` must be scanned too, or a
  // non-peer runtime import there would pass unnoticed.
  for (const match of source.matchAll(/require\(\s*['"]([^'"]+)['"]\s*\)/g)) specifiers.add(match[1]);
}
/**
 * Modules the browser module table supplies to every client bundle, so they are
 * neither a package dependency nor a peer (see the dsh-doc UI reference).
 */
const BROWSER_BASELINE = new Set(['react', 'react-dom']);
for (const specifier of specifiers) {
  if (specifier.startsWith('node:') || specifier.startsWith('./') || specifier.startsWith('../')) continue;
  if (BROWSER_BASELINE.has(specifier)) continue;
  check(optionalPeers.has(specifier), `lib/ 里出现非内置、非相对、也未声明为 optional peer 的导入 "${specifier}"`);
}

// --- 5. browser bundle contract -------------------------------------------
const clientSource = readFileSync(join(root, 'lib', 'client.js'), 'utf8');
check(clientSource.includes('window.__ModuleLoader__.load'), 'lib/client.js 必须是 window.__ModuleLoader__.load 形式');
const bundleId = /id:\s*["']([^"']+)["']/.exec(clientSource);
check(bundleId !== null && bundleId[1] === pkg.name, `浏览器半边的 bundle id 必须等于包名 ${pkg.name}`);
for (const surface of ['exports.apply', 'exports.inject', 'exports.form']) {
  check(clientSource.includes(surface), `lib/client.js 必须导出 ${surface.replace('exports.', '')}`);
}

// --- 6. display resources --------------------------------------------------
for (const locale of ['zh', 'en']) {
  const file = join(root, 'locale', `${locale}.json`);
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    problems.push(`locale/${locale}.json 不是合法 JSON：${String(error.message).split('\n')[0]}`);
    continue;
  }
  check(typeof parsed?.meta?.title === 'string' && parsed.meta.title.trim().length > 0, `locale/${locale}.json 缺 meta.title`);
  check(
    typeof parsed?.meta?.description === 'string' && parsed.meta.description.trim().length > 40,
    `locale/${locale}.json 的 meta.description 缺失或过于简略`,
  );
}
const iconPath = join(root, 'icon.svg');
check(statSync(iconPath).size <= 256 * 1024, 'icon.svg 超过 256 KiB');
check(readFileSync(iconPath, 'utf8').trimStart().startsWith('<svg'), 'icon.svg 不是 SVG');

// --- report ----------------------------------------------------------------
if (problems.length > 0) {
  console.error(`check 失败（${problems.length} 项）：`);
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}
console.log(
  `check 通过：${libFiles.length} 个 lib 文件（宿主半边可加载、浏览器半边结构合法），包契约与 patch 契约一致`
  + `（${ids[0]} / ${pkg.name}），导入仅 ${specifiers.size} 个内置/相对/optional-peer specifier，`
  + '双语 locale 与 icon 就位。',
);
