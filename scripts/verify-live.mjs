/**
 * 运行态核对：把「装上去的到底是哪个版本」「新代码到底跑了没」变成一条命令的输出。
 *
 * 为什么要有这个脚本（2026-11-24，一次真实误判换来的）：装完 `dsh-turn-stats` 0.3.0 后，
 * 我照 INSTALL.md §15.1 引用的官方明文 + 一段 ESM 缓存的读码推断，断言"必须重启 Host 才生效"。
 * 实测是**未重启就已经生效**，而判定所需的全部证据（profile 里的实装版本、投影 checkpoint 的
 * `ver` 与 `val` 形状）都躺在磁盘上，读一次只要几十毫秒。**判据写在文档里、执行靠人自觉，
 * 于是文档失效、我照旧胡说。** 判据必须是一个会跑的东西，不是段落。
 *
 * 三条硬约定：
 *  1. **只测，不推断。** 每个数都来自磁盘上的文件；结论区只写这些数撑得起的部分。
 *  2. **无从证明要出声**（退出码 2），既不写成"通过"也不写成"没生效"。库里没被重写过的项目
 *     仍是旧 `ver` 的惰性旧行，那是"还没写"，不是"旧代码还在跑"（INSTALL.md §15.1 实测三）。
 *  3. **零 spawn。** 只用 `node:fs`，受限沙箱（拦子进程）里照跑——判据工具不该挑环境。
 *     也正因如此，`--self-test` 在**本进程内**跑夹具，不派子进程。
 *
 * 用法：
 *   node scripts/verify-live.mjs <插件目录名> [--session <会话 id>] [--profile <名>]
 *   node scripts/verify-live.mjs --self-test     # 用夹具验每条判定分支（check-all 会跑它）
 *   Env: DSH_HOME（默认 ~/.dsh）、DSH_PROFILE（默认 web）
 *
 * 退出码：0 = 已证明一致；1 = 实测与源码期望不符；2 = 无从证明 / 用法或 IO 错误。
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** 文件树里最新的 mtime，作为"它什么时候落在这台机器上"的代理值（可靠性见判定处的说明）。 */
function newestMtime(dir) {
  if (fs.existsSync(dir) === false) return null;
  let newest = fs.statSync(dir).mtimeMs;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const child = path.join(dir, entry.name);
    newest = Math.max(newest, entry.isDirectory() ? (newestMtime(child) ?? 0) : fs.statSync(child).mtimeMs);
  }
  return newest;
}

const stamp = (ms) => (ms === null ? "(无)" : new Date(ms).toLocaleString("sv").replace("T", " "));

/**
 * 读插件源码，取出"这份代码声称自己是什么"：版本、是否注册投影、投影 key / stateVersion / 状态字段。
 *
 * 解析不出来必须抛错（调用方转成退出码 2），**不许"解析不到就算通过"**——同一天我那个
 * 缓存命中率门禁就是因为兜底写法而假绿过两次。
 */
function readSourceClaims(pluginDir) {
  const manifest = JSON.parse(fs.readFileSync(path.join(pluginDir, "package.json"), "utf8"));
  const libDir = path.join(pluginDir, "lib");
  const sources = fs.existsSync(libDir)
    ? fs
        .readdirSync(libDir)
        .filter((name) => name.endsWith(".js"))
        .map((name) => fs.readFileSync(path.join(libDir, name), "utf8"))
        .join("\n")
    : "";
  const claims = { version: manifest.version, hasProjection: /sessionProjections/.test(sources) };
  if (claims.hasProjection === false) return claims;

  const keyConst = /export const (\w*KEY\w*)\s*=\s*"([^"]+)"/.exec(sources);
  const keyInline = /key:\s*"([^"]+)"/.exec(sources);
  claims.key = keyConst?.[2] ?? keyInline?.[1];
  // `stateVersion` 可以写字面量，也可以引用导出的常量（本仓库的插件是后者）。两种都解。
  claims.stateVersion = Number(/stateVersion:\s*(\d+)/.exec(sources)?.[1]);
  if (Number.isInteger(claims.stateVersion) === false) {
    const ref = /stateVersion:\s*([A-Za-z_$][\w$]*)/.exec(sources);
    if (ref !== null) {
      claims.stateVersion = Number(new RegExp(`export const ${ref[1]}\\s*=\\s*(\\d+)`).exec(sources)?.[1]);
    }
  }
  const initial = /export function initial\w*\s*\([^)]*\)\s*\{[\s\S]{0,400}?return\s*\{([\s\S]*?)\}\s*;?\s*\}/.exec(sources);
  claims.stateFields = [];
  // exec 失败返回 null 而不是 undefined——写成 !== undefined 会让"注册了投影但没有
  // initial*State()"的插件在这里直接抛 TypeError（自检抓到的真崩溃）。
  if (initial !== null) {
    let depth = 0;
    let token = "";
    const take = (chunk) => {
      const key = /^\s*([A-Za-z_$][\w$]*)\s*:/.exec(chunk)?.[1];
      if (key !== undefined) claims.stateFields.push(key);
    };
    for (const ch of initial[1]) {
      if ("([{".includes(ch)) depth += 1;
      else if (")]}".includes(ch)) depth -= 1;
      if (depth === 0 && (ch === "," || ch === "\n")) {
        take(token);
        token = "";
      } else token += ch;
    }
    take(token);
  }
  if (claims.key === undefined || Number.isInteger(claims.stateVersion) === false || claims.stateFields.length === 0) {
    throw new Error(`解析不出投影的 key / stateVersion / 初始状态字段（${pluginDir}）：脚本需随插件结构更新，不接受「解析不到=通过」。`);
  }
  return claims;
}

/**
 * 核对一个插件在某个 profile / 会话上的运行态。纯函数式：只返回结论，不打印、不退出，
 * 这样 `--self-test` 能在同一进程里断言每一条分支。
 *
 * @returns {{code: 0|1|2, facts: string[], unknowns: string[], problems: string[]}}
 */
function verify({ pluginDir, dshHome, profile, sessionId, pluginName }) {
  const facts = [];
  const unknowns = [];
  const problems = [];
  const installedDir = path.join(dshHome, "profiles", profile, "node_modules", pluginName);

  let claims;
  try {
    claims = readSourceClaims(pluginDir);
  } catch (error) {
    return { code: 2, facts, unknowns: [...unknowns, error.message], problems };
  }
  facts.push(`源码版本 ${claims.version}（${path.relative(root, path.join(pluginDir, "package.json"))}）`);
  if (claims.hasProjection) {
    facts.push(`源码注册的投影 ${claims.key}：stateVersion=${claims.stateVersion}，状态字段 {${claims.stateFields.join(", ")}}`);
  }

  // ── 实装了哪个版本 ────────────────────────────────────────────────────────
  const installedManifest = path.join(installedDir, "package.json");
  let installed = null;
  if (fs.existsSync(installedManifest)) {
    installed = { version: JSON.parse(fs.readFileSync(installedManifest, "utf8")).version, mtime: newestMtime(installedDir) };
    facts.push(`profile ${profile} 实装 ${pluginName}@${installed.version}（${installedDir}，落盘 ${stamp(installed.mtime)}）`);
    if (installed.version !== claims.version) {
      problems.push(`实装版本 ${installed.version} ≠ 源码版本 ${claims.version} → 源码没打包装上去，或装完又改了源码`);
    }
  } else {
    unknowns.push(`profile ${profile} 里没装 ${pluginName}（${installedDir} 不存在）→ 版本与生效性都无从核对`);
  }

  // ── 新代码跑起来了没 ──────────────────────────────────────────────────────
  if (claims.hasProjection === false) {
    facts.push("该插件未注册会话投影 → 无需核对 ver");
    return { code: problems.length > 0 ? 1 : unknowns.length > 0 ? 2 : 0, facts, unknowns, problems };
  }
  if (installed === null) return { code: 2, facts, unknowns, problems };
  if (sessionId === undefined) {
    unknowns.push(`未给 --session <会话 id> → 只能核对版本，无法核对「新代码在跑」。用正在看的那个会话的 id，别用 ls -t 猜（并行会话会串台）`);
    return { code: 2, facts, unknowns, problems };
  }

  const cacheDir = path.join(dshHome, "storages", "session_projcache", "sessions");
  const candidates = [sessionId, `session-${sessionId}`, sessionId.replace(/^session-/, "")]
    .map((id) => path.join(cacheDir, `${id}.json`))
    .filter((candidate, index, all) => all.indexOf(candidate) === index);
  const file = candidates.find((candidate) => fs.existsSync(candidate));
  if (file === undefined) {
    unknowns.push(`找不到会话 ${sessionId} 的投影文档（试过：${candidates.map((p) => path.basename(p)).join(", ")}）→ 生效性未证明`);
    return { code: 2, facts, unknowns, problems };
  }

  const row = JSON.parse(fs.readFileSync(file, "utf8")).record?.rows?.[claims.key];
  const rowMtime = fs.statSync(file).mtimeMs;
  if (row === undefined || row === null) {
    unknowns.push(
      `会话 ${sessionId} 的投影里还没有 ${claims.key} 这一行 → 生效性未证明。` +
        "该行要等这个插件第一次改到状态才会写，所以缺它只能判「未证明」，不能判「没生效」。",
    );
    return { code: 2, facts, unknowns, problems };
  }

  const valFields = Object.keys(row.val ?? {});
  facts.push(
    `会话 ${sessionId} 的 checkpoint：${claims.key} = {ver: ${row.ver}, seq: ${row.seq}, val: {${valFields.join(", ")}}}（文档 mtime ${stamp(rowMtime)}）`,
  );
  if (row.ver !== claims.stateVersion) {
    // 两种解释（旧模块代还在写 / 这行是装之前的旧行），脚本分不开，交回给人，并把两个时间戳就地给出来。
    problems.push(
      `行里的 ver=${row.ver}，实装包声明的 stateVersion=${claims.stateVersion} → 要么写这行的进程还在跑旧模块代（此时才需要重启 Host），` +
        `要么这行是安装前留下的旧行。时间辅助：行 mtime ${stamp(rowMtime)}，安装落盘 ${stamp(installed.mtime)}` +
        "（后者只是代理值，解包可能沿用包内 mtime，别单靠它下结论）",
    );
  } else if (installed.mtime !== null && rowMtime < installed.mtime) {
    unknowns.push("行的 mtime 早于实装包落盘时间 → 这行可能是装之前写的，证明不了新代码在跑（等下一次结算再看）");
  } else {
    // 主判据是内容派生的：ver 取自宿主注册表里的 def.stateVersion，旧代码声明不出新 ver。
    facts.push(`结论：这行由**已装的这一份**写出——ver=${row.ver} 只有这份代码声明得出（旧代码写不出新 ver）`);
  }
  return { code: problems.length > 0 ? 1 : unknowns.length > 0 ? 2 : 0, facts, unknowns, problems };
}

/** 打印结果并给出退出码。 */
function report(result) {
  console.log("\n实测：");
  for (const line of result.facts) console.log(`  · ${line}`);
  if (result.unknowns.length > 0) {
    console.log("\n无从证明（不算通过，也不算失败）：");
    for (const line of result.unknowns) console.log(`  ? ${line}`);
  }
  if (result.problems.length > 0) {
    console.log("\n不符：");
    for (const line of result.problems) console.log(`  ✗ ${line}`);
  }
  // 这台工具证不到的东西，写在纸上比留在我嘴里好：它只看到磁盘。
  console.log(
    "\n本工具证明不了：浏览器半边（客户端 bundle 由浏览器自己的缓存决定，要界面硬刷新后看 DOM）；" +
      "以及「有没有重启」这个事实本身（要问运行 Host 的人，或看进程创建时间）。",
  );
  const label = result.code === 0 ? "PASS" : result.code === 1 ? "FAIL" : "INCONCLUSIVE";
  console.log(`\nRESULT: ${label}`);
  return result.code;
}

// ── --self-test：夹具跑遍每条判定分支 ────────────────────────────────────────
// 为什么需要它：一个只被手工跑过一遍的判据工具，和一条只写在文档里的判据没有本质区别。
// 夹具全建在工作区内（全局规则：不写系统临时目录），跑完删掉。
function selfTest() {
  const fixtureRoot = path.join(root, ".verify-live-selftest");
  fs.rmSync(fixtureRoot, { recursive: true, force: true });
  const dshHome = path.join(fixtureRoot, "dsh");
  const profile = "selftest";
  const pkg = "fake-plugin";

  /** 造一个源码目录 + profile 实装目录 + 投影文档。 */
  const build = ({ sourceVersion, stateVersion, installedVersion, row, sessionId }) => {
    const pluginDir = path.join(fixtureRoot, "src", pkg);
    fs.mkdirSync(path.join(pluginDir, "lib"), { recursive: true });
    fs.writeFileSync(path.join(pluginDir, "package.json"), JSON.stringify({ name: pkg, version: sourceVersion }), "utf8");
    fs.writeFileSync(
      path.join(pluginDir, "lib", "index.js"),
      `export const FAKE_KEY = "fake";\nexport const FAKE_STATE_VERSION = ${stateVersion};\nexport function initialFakeState() { return { a: [], b: null }; }\nsessionProjections.register({ key: FAKE_KEY, stateVersion: FAKE_STATE_VERSION });\n`,
      "utf8",
    );
    if (installedVersion !== undefined) {
      const installedDir = path.join(dshHome, "profiles", profile, "node_modules", pkg);
      fs.mkdirSync(installedDir, { recursive: true });
      fs.writeFileSync(path.join(installedDir, "package.json"), JSON.stringify({ name: pkg, version: installedVersion }), "utf8");
    }
    if (row !== undefined) {
      const sessions = path.join(dshHome, "storages", "session_projcache", "sessions");
      fs.mkdirSync(sessions, { recursive: true });
      const file = path.join(sessions, `${sessionId}.json`);
      // row === null 表示「文档在，但还没有这个投影的行」——和「文档不存在」是两种状态。
      const body = row === null ? { version: 1, record: { rows: {} } } : { version: 1, record: { rows: { fake: (({ __mtimeMs, ...rest }) => rest)(row) } } };
      fs.writeFileSync(file, JSON.stringify(body), "utf8");
      const when = row === null ? now : row.__mtimeMs;
      if (typeof when === "number") fs.utimesSync(file, new Date(when), new Date(when));
    }
    return pluginDir;
  };
  const now = Date.now();
  const base = { dshHome, profile, pluginName: pkg };
  const cases = [
    {
      name: "ver 与实装声明一致且晚于安装 → PASS(0)",
      run: () => {
        const pluginDir = build({
          sourceVersion: "1.2.3",
          stateVersion: 7,
          installedVersion: "1.2.3",
          sessionId: "s-pass",
          row: { ver: 7, seq: 9, val: { a: [], b: null }, __mtimeMs: now + 60000 },
        });
        fs.utimesSync(path.join(dshHome, "profiles", profile, "node_modules", pkg), new Date(now), new Date(now));
        return verify({ ...base, pluginDir, sessionId: "s-pass" });
      },
      expect: 0,
    },
    {
      name: "实装版本 ≠ 源码版本 → FAIL(1)",
      run: () =>
        verify({
          ...base,
          pluginDir: build({ sourceVersion: "2.0.0", stateVersion: 7, installedVersion: "1.2.3", sessionId: "s-ver", row: { ver: 7, seq: 1, val: {}, __mtimeMs: now + 60000 } }),
          sessionId: "s-ver",
        }),
      expect: 1,
    },
    {
      name: "行里的 ver 落后于实装声明 → FAIL(1)",
      run: () =>
        verify({
          ...base,
          pluginDir: build({ sourceVersion: "1.2.3", stateVersion: 7, installedVersion: "1.2.3", sessionId: "s-old", row: { ver: 2, seq: 1, val: { last: 1 }, __mtimeMs: now + 60000 } }),
          sessionId: "s-old",
        }),
      expect: 1,
    },
    {
      name: "行早于安装落盘 → INCONCLUSIVE(2)",
      run: () =>
        verify({
          ...base,
          pluginDir: build({ sourceVersion: "1.2.3", stateVersion: 7, installedVersion: "1.2.3", sessionId: "s-early", row: { ver: 7, seq: 1, val: {}, __mtimeMs: now - 60000 } }),
          sessionId: "s-early",
        }),
      expect: 2,
    },
    { name: "没有会话文档 → INCONCLUSIVE(2)", run: () => verify({ ...base, pluginDir: build({ sourceVersion: "1.2.3", stateVersion: 7, installedVersion: "1.2.3" }), sessionId: "s-missing" }), expect: 2 },
    {
      name: "文档存在但还没有这一行 → INCONCLUSIVE(2)",
      run: () =>
        verify({
          ...base,
          pluginDir: build({ sourceVersion: "1.2.3", stateVersion: 7, installedVersion: "1.2.3", sessionId: "s-norow", row: null }),
          sessionId: "s-norow",
        }),
      expect: 2,
    },
    {
      name: "未装到 profile → INCONCLUSIVE(2)",
      run: () => verify({ ...base, pluginDir: build({ sourceVersion: "1.2.3", stateVersion: 7, sessionId: "s-notinstalled" }), sessionId: "s-notinstalled" }),
      expect: 2,
    },
    {
      name: "未给 --session → INCONCLUSIVE(2)",
      run: () => verify({ ...base, pluginDir: build({ sourceVersion: "1.2.3", stateVersion: 7, installedVersion: "1.2.3" }), sessionId: undefined }),
      expect: 2,
    },
    {
      name: "stateVersion 引用常量也要能解出（解析回归）",
      run: () =>
        verify({
          ...base,
          pluginDir: build({ sourceVersion: "1.2.3", stateVersion: 7, installedVersion: "1.2.3", sessionId: "s-parse", row: { ver: 7, seq: 1, val: {}, __mtimeMs: now + 60000 } }),
          sessionId: "s-parse",
        }),
      expect: 0,
      extra: (result) => (result.facts.some((l) => l.includes("stateVersion=7") && l.includes("{a, b}")) ? [] : ["没解析出 stateVersion 或状态字段（解析器与插件结构脱节）"]),
    },
    {
      name: "解析不出投影 → 退出码 2 并说明原因",
      run: () => {
        const pluginDir = path.join(fixtureRoot, "src", "broken-plugin");
        fs.mkdirSync(path.join(pluginDir, "lib"), { recursive: true });
        fs.writeFileSync(path.join(pluginDir, "package.json"), JSON.stringify({ name: "broken-plugin", version: "1.0.0" }), "utf8");
        fs.writeFileSync(path.join(pluginDir, "lib", "index.js"), "sessionProjections.register({ key: makeKey() });\n", "utf8");
        return verify({ ...base, pluginDir, pluginName: "broken-plugin", sessionId: "s-x" });
      },
      expect: 2,
      extra: (result) =>
        result.unknowns.some((l) => l.includes("解析不出")) ? [] : [`unknowns=${JSON.stringify(result.unknowns)} facts=${JSON.stringify(result.facts)}`],
    },
    {
      name: "无投影的插件不该要求 ver → PASS(0)",
      run: () => {
        const pluginDir = path.join(fixtureRoot, "src", "plain-plugin");
        fs.mkdirSync(path.join(pluginDir, "lib"), { recursive: true });
        fs.writeFileSync(path.join(pluginDir, "package.json"), JSON.stringify({ name: "plain-plugin", version: "1.0.0" }), "utf8");
        fs.writeFileSync(path.join(pluginDir, "lib", "index.js"), "export const x = 1;\n", "utf8");
        const installedDir = path.join(dshHome, "profiles", profile, "node_modules", "plain-plugin");
        fs.mkdirSync(installedDir, { recursive: true });
        fs.writeFileSync(path.join(installedDir, "package.json"), JSON.stringify({ name: "plain-plugin", version: "1.0.0" }), "utf8");
        return verify({ ...base, pluginDir, pluginName: "plain-plugin", sessionId: undefined });
      },
      expect: 0,
    },
  ];

  const failures = [];
  for (const test of cases) {
    let result;
    try {
      result = test.run();
    } catch (error) {
      failures.push(`${test.name}：抛错 ${error.message}`);
      console.log(`FAIL  ${test.name}  (抛错 ${error.message})`);
      continue;
    }
    const detail = [...(test.extra?.(result) ?? []), ...(result.code === test.expect ? [] : [`退出码 ${result.code}，期望 ${test.expect}`])];
    if (detail.length > 0) failures.push(`${test.name}：${detail.join("；")}`);
    console.log(`${detail.length === 0 ? "PASS" : "FAIL"}  ${test.name}${detail.length === 0 ? "" : `  (${detail.join("；")})`}`);
  }
  fs.rmSync(fixtureRoot, { recursive: true, force: true });
  console.log(failures.length === 0 ? `\nRESULT: PASS (${cases.length} 条判定分支)` : `\nRESULT: FAIL (${failures.length}/${cases.length})`);
  return failures.length === 0 ? 0 : 1;
}

// ── CLI ─────────────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
if (argv.includes("--self-test")) process.exit(selfTest());

const positional = argv.filter((arg) => !arg.startsWith("--"));
const flag = (name) => {
  const index = argv.indexOf(`--${name}`);
  return index >= 0 ? argv[index + 1] : undefined;
};
const pluginName = positional[0];
if (pluginName === undefined) {
  console.error("用法：node scripts/verify-live.mjs <插件目录名> [--session <会话 id>] [--profile <名>]");
  console.error("      node scripts/verify-live.mjs --self-test");
  process.exit(2);
}
const pluginDir = path.join(root, pluginName);
if (fs.existsSync(path.join(pluginDir, "package.json")) === false) {
  console.error(`找不到插件：${pluginDir}`);
  process.exit(2);
}
console.log(`\n目标：${pluginName} @ profile ${flag("profile") ?? process.env.DSH_PROFILE ?? "web"}（DSH_HOME=${process.env.DSH_HOME ?? path.join(os.homedir(), ".dsh")}）`);
process.exit(
  report(
    verify({
      pluginDir,
      pluginName,
      dshHome: process.env.DSH_HOME ?? path.join(os.homedir(), ".dsh"),
      profile: flag("profile") ?? process.env.DSH_PROFILE ?? "web",
      sessionId: flag("session"),
    }),
  ),
);
