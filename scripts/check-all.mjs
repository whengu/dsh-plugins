/**
 * Run every plugin's own checks from the repository root, plus the two repo-level
 * tables no plugin owns.
 *
 * Each plugin owns its verification: `scripts/check*.mjs`, `test/*.test.mjs`, and
 * a `check` entry in its `package.json`. This script only discovers the plugins and
 * delegates, so a plugin that adds a check gets it run here without a second list
 * to keep in sync.
 *
 * It then checks the README plugin index's **source versions** against each
 * plugin's `package.json` (see `checkPluginIndex`), because per-plugin checks
 * cannot see a table in the root README. Installed state (which profile, which
 * version, active or not) is deliberately not recorded in docs and not checked
 * here: it changes per machine and per install, so it would expire.
 *
 * Usage: node scripts/check-all.mjs [--quiet]
 *
 * Exit code is 0 only when every plugin passes. The summary at the end names each
 * plugin and its outcome, because a wall of passing output hides the one failure.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const quiet = process.argv.includes("--quiet");

/** Directories that hold a package but are not plugins. */
const NOT_A_PLUGIN = new Set(["node_modules", "dist", "profile-backups", ".git", "scripts"]);

/** Plugin package directories: a child directory with its own package.json. */
function findPlugins() {
  return fs
    .readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !NOT_A_PLUGIN.has(entry.name))
    .map((entry) => path.join(root, entry.name))
    .filter((dir) => fs.existsSync(path.join(dir, "package.json")))
    .sort();
}

/**
 * The README plugin index's source-version column must match each plugin's
 * `package.json`, and every plugin must have a row (and every row a directory).
 *
 * This gate used to print RESULT: PASS while the index said `0.5.0` for a plugin
 * that was really at `0.16.2`, and while a whole plugin row was missing — a table
 * in the root README is invisible to every plugin's own checks. Only 「版本（源码）」
 * is checkable: it must equal that plugin's `package.json` on any machine.
 * Installed versions/state are not in the index at all (they expire per machine).
 *
 * @param {string[]} plugins plugin directories discovered by `findPlugins`
 */
function checkPluginIndex(plugins) {
  const problems = [];
  const readmePath = path.join(root, "README.md");
  if (fs.existsSync(readmePath) === false) {
    return { problems: ["README.md 不存在，插件索引无从核对"] };
  }

  // Rows whose first cell is `[name](dir/)` — the trailing slash is what separates
  // an index row from the documentation-map table above it.
  const rows = fs
    .readFileSync(readmePath, "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => /^\|\s*\[[^\]]+\]\([^)/]+\/\)\s*\|/.test(line))
    .map((line) => line.replace(/^\|/, "").replace(/\|$/, "").split("|").map((cell) => cell.trim()));
  const rowByDir = new Map();
  for (const cells of rows) {
    const link = /^\[([^\]]+)\]\(([^)/]+)\/\)/.exec(cells[0]);
    if (link !== null) rowByDir.set(link[2], cells);
  }
  if (rowByDir.size === 0) return { problems: ["README 里解析不出任何插件索引行，核对需随表结构更新"] };

  for (const dir of plugins) {
    const name = path.basename(dir);
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
    const cells = rowByDir.get(name);
    if (cells === undefined) {
      problems.push(`${name}: README 插件索引缺这一行`);
      continue;
    }
    const sourceCell = cells[2] ?? "";
    if (sourceCell !== manifest.version) {
      problems.push(`${name}: 索引「版本（源码）」= ${sourceCell || "(空)"}，实际 package.json = ${manifest.version}`);
    }
  }

  for (const dir of rowByDir.keys()) {
    if (fs.existsSync(path.join(root, dir)) === false) problems.push(`索引指向不存在的目录 ${dir}/`);
  }
  return { problems };
}

/**
 * Run one command, streaming its output straight through.
 *
 * `stdio: "inherit"` rather than a pipe: a pipe round-trip through the runtime can
 * be refused outright, and the point of this script is to show the real output.
 * `shell` is required on Windows, where npm is a `.cmd` shim.
 */
function run(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, stdio: "inherit", shell: true });
  return { ok: result.status === 0, status: result.status };
}

const plugins = findPlugins();
if (plugins.length === 0) {
  console.error("no plugin package found");
  process.exit(1);
}

const outcomes = [];
for (const dir of plugins) {
  const name = path.basename(dir);
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
  const scripts = manifest.scripts ?? {};
  const declared = scripts.check;

  if (quiet !== true) console.log(`\n=== ${name} ===`);
  if (declared === undefined) {
    outcomes.push({ name, ok: false, note: "package.json has no `check` script" });
    continue;
  }
  // `npm run` rather than re-deriving the command: the package's own script is the
  // single source of truth for how that plugin is verified.
  let failedStep;
  if (run("npm", ["run", "check", "--silent"], dir).ok !== true) {
    failedStep = "check";
  } else if (scripts.test !== undefined && !scripts.check.includes("test")) {
    // A plugin may keep syntax/contract checks and behaviour tests in separate
    // scripts; a gate that runs only `check` would miss a red suite. `test` is run
    // when it means something other than what `check` already covered — `check`
    // containing the word "test" is how a plugin says "mine already does".
    // `test:live`-style opt-in scripts are deliberately not run.
    if (run("npm", ["test", "--silent"], dir).ok !== true) failedStep = "test";
  }
  outcomes.push({
    name,
    ok: failedStep === undefined,
    note: failedStep === undefined ? "check passed" : `${failedStep} failed`,
  });
}

// Repo-level table check: the index is documentation, so no plugin can police it.
const index = checkPluginIndex(plugins);
if (index.problems.length > 0) {
  console.log("\n=== README 插件索引 ===");
  for (const problem of index.problems) console.log(`  ✗ ${problem}`);
}
outcomes.push({
  name: "README 插件索引",
  ok: index.problems.length === 0,
  note: index.problems.length === 0 ? "源码版本列与各插件 package.json 一致" : `${index.problems.length} 处与 package.json 不符`,
});

// Repo-level gate for the runtime verifier itself. `verify-live.mjs` is the thing that
// answers "did the installed code actually take effect" — if IT is broken, every such
// judgement in this repo is empty, and the breakage is invisible unless someone runs it.
// Its `--self-test` drives all decision branches through fixtures (no profile, no
// browser, no $DSH_HOME writes), so it belongs in the offline gate next to the plugins.
const liveVerifier = run("node", ["scripts/verify-live.mjs", "--self-test"], root);
outcomes.push({
  name: "scripts/verify-live.mjs",
  ok: liveVerifier.ok === true,
  note: liveVerifier.ok === true ? "11 条判定分支自检通过" : "自测失败（运行态判据工具本身坏了）",
});

const failed = outcomes.filter((outcome) => outcome.ok !== true);
console.log("\n=== summary ===");
for (const outcome of outcomes) {
  console.log(`${outcome.ok ? "PASS" : "FAIL"}  ${outcome.name}  (${outcome.note})`);
}
console.log(failed.length === 0 ? "\nRESULT: PASS" : `\nRESULT: FAIL (${failed.length} plugin(s))`);
process.exit(failed.length === 0 ? 0 : 1);
