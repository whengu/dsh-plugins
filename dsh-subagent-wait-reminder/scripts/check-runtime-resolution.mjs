/**
 * 装载前提检查：插件的 `import '@deepseek-ai/dsh-tools'` 在宿主里能否解析。
 *
 * 为什么不能靠 `require.resolve` 或看 profile 的 node_modules 来判断：dsh 的
 * launcher 在挂载 profile 行之前，把一份 runtime resolution 安装到 Node 的 ESM 与
 * CommonJS resolver 上（见 dsh-app-boot README 的 “Process-local module
 * resolution” 一节）。插件的裸包名由这一层回答，因此普通 Node 进程里解析失败是
 * **预期结果**，不代表宿主里失败；反过来，profile 的 node_modules 里没有这个包也
 * 不代表宿主里解析不到。
 *
 * `createRuntimeResolution` 在 dsh-app-boot 里被明确标注为“Compute the runtime
 * resolution without writing module-resolution files”，所以可以在不启动 dsh、不写
 * 任何文件的前提下把这张表算出来复核。判据：
 *
 *   - `@deepseek-ai/dsh-tools` 出现在 entries 且 `scope === 'installation'`
 *     → 对所有 profile 生效，插件的 import 走拦截层，用安装中的副本；
 *   - 不在表里，或 scope 不是 installation → 本插件的 0.2.0 装载前提不成立，
 *     先别装新版，改回不依赖宿主包的实现或升级 dsh。
 *
 * 用法：
 *   node scripts/check-runtime-resolution.mjs <dsh 安装根>
 *   # dsh 安装根怎么找：(Get-Item (Get-Command dsh).Source).Target 所在包目录，
 *   # 或 npm root -g 下的 @deepseek-ai/dsh。传符号链接路径也可以，会跟着走。
 *
 * 退出码：0 通过；1 前提不成立；2 用法或环境错误。
 */
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const REQUIRED = ['@deepseek-ai/dsh-tools', '@deepseek-ai/cordis'];

const root = process.argv[2];
if (root === undefined || root.startsWith('-')) {
  process.stderr.write('用法：node scripts/check-runtime-resolution.mjs <dsh 安装根>\n');
  process.stderr.write('  例如 npm root -g 拼上 @deepseek-ai/dsh\n');
  process.exit(2);
}
const anchorManifest = join(root, 'package.json');
if (!existsSync(anchorManifest)) {
  process.stderr.write('安装根下没有 package.json：' + anchorManifest + '\n');
  process.exit(2);
}

let boot;
try {
  const entry = createRequire(anchorManifest).resolve('@deepseek-ai/dsh-app-boot');
  boot = await import(pathToFileURL(entry).href);
} catch (error) {
  process.stderr.write('加载 dsh-app-boot 失败：' + String(error && error.message) + '\n');
  process.exit(2);
}
if (typeof boot.createRuntimeResolution !== 'function') {
  process.stderr.write('该 dsh 的 dsh-app-boot 不导出 createRuntimeResolution，本检查不适用。\n');
  process.exit(2);
}

let resolution;
try {
  // 故意不传 profile：loadProfile() 会动 profile 目录（清理 link 投影），本检查只读；
  // 而 scope==='installation' 的条目本就对所有 profile 生效，足以判定前提。
  resolution = await boot.createRuntimeResolution({ installAnchor: anchorManifest });
} catch (error) {
  process.stderr.write('createRuntimeResolution 抛错：' + String(error && error.message) + '\n');
  process.exit(2);
}

const entries = resolution.entries ?? [];
process.stdout.write(
  `runtime resolution 表：entries=${entries.length} profilesDir=${resolution.profilesDir} profileDir=${String(resolution.profileDir)}\n`,
);

let failed = 0;
for (const name of REQUIRED) {
  const hit = entries.find((entry) => entry.name === name);
  if (hit === undefined) {
    process.stdout.write(`  ✗ ${name} 不在表里 → 插件的裸包名 import 无法由拦截层回答\n`);
    failed++;
    continue;
  }
  const ok = hit.scope === 'installation';
  if (!ok) failed++;
  process.stdout.write(
    `  ${ok ? '✓' : '✗'} ${name}  scope=${hit.scope}  version=${String(hit.version)}\n      packageDir=${hit.packageDir}\n`,
  );
}

// 这条不是失败项，是必须让维护者看见的优先级事实：routeScoped 先看 importer 所在
// profile 的本地候选，命中就用本地副本，不走拦截层。真出现时 defineTool 来自 profile
// 副本，版本可能与宿主不一致（defineTool 无状态，功能不受影响，但别再当成同一实例）。
const localDuplicate = entries.find((entry) => entry.name === '@deepseek-ai/dsh-tools' && entry.scope === 'profile');
if (localDuplicate !== undefined) {
  process.stdout.write(`  ! 表里另有 profile 作用域的 @deepseek-ai/dsh-tools：${localDuplicate.packageDir}\n`);
}

process.stdout.write(failed === 0 ? '结论：装载前提成立\n' : '结论：前提不成立，不要安装本插件的 0.2.0\n');
process.exit(failed === 0 ? 0 : 1);
