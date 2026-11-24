/**
 * Package contract check (no dependencies, runs in a clean checkout).
 *
 * Every rule here is something that fails *silently* or *at activation* in the
 * app, i.e. exactly the class of mistake a reviewer skims past:
 *
 * - `package.json` unparseable → Node refuses the whole package directory with
 *   `Invalid package config`, and the message names the file, not the mistake.
 * - a missing `priority` on the shadowing registrations → the slot registry
 *   throws at registration and the plugin never activates.
 * - an unbalanced locale dictionary → the typed `locale.register` rejects it.
 * - a client `require` of a Harness package → sanctioned only as a copy; an
 *   import throws at render and blanks the slot entry.
 */

import { readFileSync, existsSync, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const problems = [];

/** @param {boolean} ok @param {string} claim */
function assert(ok, claim) {
  if (!ok) problems.push(claim);
}

/** @param {string} relative @returns {string} */
const text = (relative) => readFileSync(join(root, relative), "utf8");

// 1. Syntax of everything that ships.
const LIB_FILES = ["lib/index.js", "lib/turn-stats.js", "lib/client.js"];
for (const file of LIB_FILES) {
  assert(existsSync(join(root, file)), `缺少 ${file}`);
  try {
    execFileSync(process.execPath, ["--check", join(root, file)], { stdio: "pipe" });
  } catch (error) {
    problems.push(`${file} 语法错误：${String(error.stderr ?? error).split("\n")[0]}`);
  }
}

// 2. package.json parses and its declared surface matches the files on disk.
let manifest;
try {
  manifest = JSON.parse(text("package.json"));
} catch (error) {
  problems.push(`package.json 不是合法 JSON：${error.message}`);
}
if (manifest !== undefined) {
  assert(manifest.name === "dsh-turn-stats", `package.json name 应为 dsh-turn-stats，实为 ${manifest.name}`);
  assert(/^\d+\.\d+\.\d+$/.test(String(manifest.version)), `version 应为三段数字，实为 ${manifest.version}`);
  for (const file of manifest.files ?? []) {
    if (file.includes("*")) {
      // npm ships a glob as a glob; a literal `existsSync` on it would always
      // fail. What matters is that the pattern matches at least one real file,
      // because an empty glob ships nothing and the absence only shows up after
      // installation (here: the plugin inventory silently falls back to the
      // English `package.json` description).
      const dir = dirname(file);
      const pattern = new RegExp(`^${file.split("/").pop().replace(/[.+]/g, "\\$&").replace(/\*/g, ".*")}$`);
      const matched = existsSync(join(root, dir)) ? readdirSync(join(root, dir)).filter((name) => pattern.test(name)) : [];
      assert(matched.length > 0, `files 白名单里的 ${file} 匹配不到任何文件，打包后该目录是空的`);
      continue;
    }
    assert(existsSync(join(root, file)), `files 白名单里的 ${file} 不存在`);
  }
  assert(manifest.exports?.["./locale/*.json"] === "./locale/*.json", 'exports["./locale/*.json"] 缺失：插件管理页读不到本地化标题/描述，会回落 package.json 的英文名');
  for (const file of LIB_FILES) {
    assert((manifest.files ?? []).includes(file), `${file} 未列入 files 白名单，打包后会缺文件`);
  }
  assert(manifest.dsh?.bundle?.patch === "./cordis.patch.yml", "dsh.bundle.patch 应指向 ./cordis.patch.yml");
  assert(manifest.dsh?.client?.platform === "web", "dsh.client.platform 应为 web");
  assert(manifest.exports?.["./client"] === "./lib/client.js", 'exports["./client"] 应指向 ./lib/client.js');
}

// 3. The bundle patch inserts this plugin under the id the client half expects.
const patch = text("cordis.patch.yml");
assert(/- insert:/.test(patch), "cordis.patch.yml 必须走 insert，不要整段覆盖宿主配置");
const patchName = /name:\s*'([^']+)'/.exec(patch)?.[1];
assert(patchName === manifest?.name, `patch 的 name (${patchName}) 与包名 (${manifest?.name}) 不一致`);
assert(/id:\s*turn-stats/.test(patch), "patch 的 id 应为 turn-stats");

// 4. The load-bearing registration facts.
const client = text("lib/client.js");
const registrations = [...client.matchAll(/ctx\.slots\.register\(\s*\{[\s\S]*?\},\s*([A-Za-z]+)\s*,?\s*\)/g)];
assert(registrations.length === 2, `应有 2 处 slots.register（两颗药丸，档位窗挂在速率那颗上），实为 ${registrations.length}`);
for (const match of registrations) {
  const options = match[0];
  assert(/priority:\s*SHADOW_PRIORITY/.test(options), `${match[1]} 的注册缺 priority：同 id 同 priority 会在注册时抛错，插件不激活`);
  assert(/order:\s*-?\d/.test(options), `${match[1]} 的注册缺 order：位置由 order 决定`);
  assert(/locale:\s*NS/.test(options), `${match[1]} 的注册缺 locale，组件收不到 t`);
}
// The cell ids are the whole shadowing contract: reuse a shipped id and the entry
// wins that cell, invent one and the entry sits in the dock beside the host's own
// pills instead of replacing them. Both are pinned because a rename on either
// side is silent at runtime.
const registeredIds = [...client.matchAll(/id:\s*([A-Z_]+|"[^"]+"),/g)].map((match) => match[1]);
for (const [constant, expected] of [
  ["ACTIVITY_ID", '"activity"'],
  ["USAGE_ID", '"usage"'],
]) {
  const value = new RegExp(`const ${constant} = ("[^"]+")`).exec(client)?.[1];
  assert(value === expected, `${constant} 应为 ${expected}，实为 ${String(value)}：cell id 认错，药丸不会替换宿主的那颗`);
  assert(registeredIds.includes(constant) || registeredIds.includes(expected), `${constant} 没有被任何一处 slots.register 使用`);
}
// Since 0.4.1 the window picker has no cell of its own (the reader said the dock
// has no room): it hangs off the speed pill. Nothing in this repo can click it, so
// the only defence against "the control silently vanished" is this pin — the pill
// must still be handed a trigger, and the dialog must still be rendered.
assert(/stat:\s*ACTIVITY_ID[\s\S]{0,400}?onTrigger:\s*dialog\.toggle/.test(client), "档位弹窗不再挂在速率药丸上：状态栏里没有任何入口可以切换窗口");
assert(/dialog\.open[\s\S]{0,80}WindowPanel/.test(client), "WindowPanel 没有在药丸组件里渲染：弹窗打不开");
assert(!/WINDOW_ID|WindowPill\b/.test(client), "还留着 0.4.0 的第三格残留（WINDOW_ID / WindowPill）");
assert(!/require\(["']@deepseek-ai\//.test(client), "client.js 不得 require 任何 Harness 包（practices.md:35）");
assert(!/require\(["'](?!react|react-dom)/.test(client.replace(/require\("react-dom"\)/g, "")), "client.js 的 require 面只能是 react / react-dom");
assert(client.includes("window.__ModuleLoader__.load"), "client.js 必须是 lazy-CJS bundle 形态");

// 4b. The reader explicitly asked for a denser status bar and a bare cache
//     percentage. These are visible contracts, so pin the actual CSS declarations
//     and both locale templates rather than trusting a screenshot or a comment.
const pillRule = /\.dshTurnStats-pill\{([^}]*)\}/.exec(client)?.[1] ?? "";
const sepRule = /\.dshTurnStats-sep\{([^}]*)\}/.exec(client)?.[1] ?? "";
assert(/(?:^|;)gap:4px(?:;|$)/.test(pillRule), "药丸图标间距应保持 4px：状态栏密度是用户明确要求");
assert(/(?:^|;)padding:1px 4px(?:;|$)/.test(pillRule), "药丸左右内边距应保持 4px：状态栏密度是用户明确要求");
assert(/(?:^|;)margin:0 4px(?:;|$)/.test(sepRule), "双读数分隔符两侧应保持 4px：状态栏密度是用户明确要求");
const cacheHitTemplates = [...client.matchAll(/cacheHit:\s*"([^"]*)"/g)].map((match) => match[1]);
assert(
  cacheHitTemplates.length === 2 && cacheHitTemplates.every((value) => value === "{percent}%"),
  `缓存药丸只应显示百分数：zh/en cacheHit 都必须是 "{percent}%"，实为 [${cacheHitTemplates}]`,
);

// 5. Locale dictionaries must be balanced: the typed register requires both
//    baseline locales and rejects a dictionary missing a key the other has.
function dictionaryKeys(source, locale) {
  const start = source.indexOf(`${locale}: {`);
  if (start < 0) return [];
  let depth = 0;
  let end = start;
  for (let index = source.indexOf("{", start); index < source.length; index += 1) {
    if (source[index] === "{") depth += 1;
    else if (source[index] === "}") {
      depth -= 1;
      if (depth === 0) {
        end = index;
        break;
      }
    }
  }
  // Keys sit at the block's shallowest indentation; hard-coding a tab count
  // would make this check break on a reformat instead of on a real mismatch.
  // Dotted keys (`duration.compactSeconds`) have to be quoted, so both spellings
  // are read — a quoted-only key that the parser missed would silently escape the
  // zh/en balance check below.
  const KEY = /^(\t+)(?:"([\w.]+)"|(\w+)):/gm;
  const body = source.slice(start, end);
  const indents = [...body.matchAll(/^(\t+)(?:"[\w.]+"|\w+):/gm)].map((match) => match[1].length);
  const shallowest = indents.length > 0 ? Math.min(...indents) : 0;
  const atShallowest = new RegExp(`^\\t{${shallowest}}(?:"([\\w.]+)"|(\\w+)):`, "gm");
  return [...body.matchAll(atShallowest)].map((match) => match[1] ?? match[2]).filter((key) => key !== "zh" && key !== "en");
}
const zh = dictionaryKeys(client, "zh");
const en = dictionaryKeys(client, "en");
assert(zh.length >= 2 && en.length >= 2, `DICTIONARIES 解析不出文案键（zh=${zh.length}, en=${en.length}），check 需随结构更新`);
assert(JSON.stringify(zh.slice().sort()) === JSON.stringify(en.slice().sort()), `zh/en 文案键集合不一致：zh=[${zh}] en=[${en}]`);
// 6b. Every key the components actually ask for must exist in BOTH dictionaries.
//     Balancing zh against en proves nothing about the call sites: a key that
//     exists in neither still balances, and a typo at a call site prints the raw
//     key on the page instead of failing here. The v4 `window.*` keys were exactly
//     this hole — a hand-maintained list of "keys we remember adding" cannot cover
//     keys added later, so the set is derived from the `t("…")` call sites and the
//     floor assertion below catches the gate itself being hollowed out.
const usedKeys = [...new Set([...client.matchAll(/\bt\(\s*"([\w.]+)"/g)].map((match) => match[1]))];
assert(usedKeys.length >= 6, `只解析出 ${usedKeys.length} 个 t("…") 调用点，检查需随结构更新（不得静默放过）`);
for (const key of usedKeys) {
  assert(zh.includes(key), `组件里调用了 t("${key}")，zh 字典里没有这个键：页面上会直接印出键名`);
  assert(en.includes(key), `组件里调用了 t("${key}")，en 字典里没有这个键：切英文会印出键名`);
}
for (const key of ["speed", "cacheHit", "duration.compactSeconds", "duration.compactMinutes"]) {
  assert(zh.includes(key), `缺少 ${key} 文案`);
}

// 7. The window constants live in the Host fold but are spelled out for humans in
//    `locale/<lang>.json` and re-declared in the browser half, and none of the
//    three files can import another. A drift here is invisible at runtime: the
//    inventory would advertise one window while the pills averaged another, or
//    the dialog would offer a preset the wire does not carry.
//
//    `locale/*.json` is ALSO the only place the plugin's inventory title and
//    description come from — `readPluginMeta` reads `meta.title` / `meta.description`
//    and rejects an empty or whitespace-only value with a diagnostic, falling back
//    to `package.json` name/description when the file is absent. Checked here in
//    the shape the host reads, not the shape we would like.
const hostFold = text("lib/turn-stats.js");
/** @returns {string | undefined} the literal of one numeric host constant. */
const hostNumber = (name) => new RegExp(`export const ${name} = (\\d+)`).exec(hostFold)?.[1];
const hostDefault = hostNumber("DEFAULT_WINDOW");
const hostCap = hostNumber("RECENT_WINDOW");
assert(hostDefault !== undefined, "lib/turn-stats.js 里找不到 DEFAULT_WINDOW 常量，check 需随结构更新");
assert(hostCap !== undefined, "lib/turn-stats.js 里找不到 RECENT_WINDOW 常量，check 需随结构更新");

/** @returns {number[]} the entries of a `NAME = [1, 2]` constant in `source`. */
function presetsOf(source, sourceLabel) {
  const literal = /WINDOW_PRESETS = \[([\d,\s]+)\]/.exec(source)?.[1];
  assert(literal !== undefined, `${sourceLabel} 里解析不到 WINDOW_PRESETS，check 需随结构更新`);
  return literal
    .split(",")
    .map((part) => Number(part.trim()))
    .filter((part) => Number.isInteger(part));
}
const foldPresets = presetsOf(hostFold, "lib/turn-stats.js");
assert(foldPresets.length > 0, "lib/turn-stats.js 的 WINDOW_PRESETS 是空的，页面上会没有一个可点的档位");
assert(
  JSON.stringify(presetsOf(client, "lib/client.js")) === JSON.stringify(foldPresets),
  `两侧档位表不一致：宿主=[${foldPresets}] 客户端=[${presetsOf(client, "lib/client.js")}] → 页面上点了某个档位会读到 wire 里没有的键，两颗药丸直接消失`,
);
const clientDefault = /const DEFAULT_WINDOW = (\d+)/.exec(client)?.[1];
assert(clientDefault === hostDefault, `默认窗口两侧不一致：宿主=${hostDefault} 客户端=${clientDefault}`);
for (const size of foldPresets) {
  assert(size <= Number(hostCap), `档位 ${size} 超过保留窗口 ${hostCap}：这一档的样本量是假的（用例里也有同一条，这里在打包前就拦住）`);
}
assert(foldPresets.includes(Number(hostDefault)), `默认窗口 ${hostDefault} 不在档位表 [${foldPresets}] 里，改回去就没有入口`);

for (const locale of ["zh", "en"]) {
  const file = `locale/${locale}.json`;
  let meta;
  try {
    meta = JSON.parse(text(file))?.meta;
  } catch (error) {
    problems.push(`${file} 不是合法 JSON 或缺少 meta：${error.message}`);
    continue;
  }
  for (const field of ["title", "description"]) {
    const value = meta?.[field];
    assert(typeof value === "string" && value.trim() !== "", `${file}: meta.${field} 必须是非空字符串（宿主 textOf 会拒绝空值并回落英文名）`);
  }
  const title = meta?.title ?? "";
  const description = meta?.description ?? "";
  // Match the window PHRASE, not the bare digit. Substringing the digit was
  // tested and failed twice: a stale「最近 3 次调用」still passed because the
  // description elsewhere says「不足 5 次」, and a longer text can mention the
  // number for reasons that have nothing to do with the window size.
  const phrase = new RegExp(`最近\\s*${hostDefault}\\s*次|last\\s+${hostDefault}\\s+(?:model\\s+)?calls`, "i");
  for (const [field, value] of [["title", title], ["description", description]]) {
    assert(phrase.test(value), `${file} 的 meta.${field} 没写「最近 ${hostDefault} 次 / last ${hostDefault} calls」，与宿主 DEFAULT_WINDOW 已漂移：${value}`);
  }
  // The ceiling is the other half of the promise: the inventory says the window
  // is switchable, so it has to say how far, or a reader asks for 100 and finds
  // the control refuses without ever having been told there is a limit.
  const ceiling = new RegExp(`最多\\s*${hostCap}\\s*次|up to ${hostCap}`, "i");
  assert(ceiling.test(description), `${file} 的 meta.description 没写「最多 ${hostCap} 次 / up to ${hostCap}」，与宿主 RECENT_WINDOW 已漂移：${description}`);
}
assert(
  !/(^|\n)\s*(?:"?title"?|"description")\s*:/.test(client.slice(client.indexOf("const DICTIONARIES"), client.indexOf("const DICTIONARIES") + 1200)),
  "lib/client.js 的 DICTIONARIES 里不该再有 title/description：客户端没有任何读取点，口径文案只在 locale/*.json",
);

// 6. The projection key is duplicated on purpose — the host half is ESM and the
//    client half is a lazy-CJS bundle that cannot import each other. If the two
//    literals drift, `useProjection` simply finds nothing and BOTH pills vanish
//    with no error anywhere, which is the worst failure mode this plugin has.
const hostKey = /export const TURN_STATS_KEY = "([^"]+)"/.exec(text("lib/turn-stats.js"))?.[1];
const clientKey = /const PROJECTION_KEY = "([^"]+)"/.exec(client)?.[1];
assert(hostKey !== undefined && clientKey !== undefined, `投影 key 常量解析不到（host=${hostKey}, client=${clientKey}），check 需随结构更新`);
assert(hostKey === clientKey, `投影 key 两侧不一致：host="${hostKey}" client="${clientKey}" → 两颗药丸会静默消失`);

if (problems.length > 0) {
  console.error("check 失败：");
  for (const problem of problems) console.error(`  ✗ ${problem}`);
  process.exit(1);
}
console.log(`check 通过：${LIB_FILES.length} 个 lib 文件语法正常；包契约、patch 契约、两处注册参数与 cell id、档位入口挂在速率药丸上、双语平衡、两侧投影 key 与档位常量、locale 窗口口径均一致。`);
