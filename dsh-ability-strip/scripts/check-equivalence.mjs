// Equivalence harness: render one payload matrix through the working build and
// compare the produced trees node by node against a FROZEN baseline.
//
// Why this is not a duplicate of check-render: the suite asserts specific facts, so a
// refactor that keeps those facts true while changing a tooltip, a count, or which
// chip state wins passes the suite and is still a regression. This compares the whole
// collapsed tree instead. It is how the section/chip hoisting in 0.12.0 was shown to
// be a pure refactor rather than a rewrite.
//
// The baseline is `scripts/collapsed-baseline.json`, frozen in the repo. It used to
// be git revision `764108d` (0.10.4), which was right while the dock row never
// changed; 0.17.0 deliberately reduces that row to a single mark, and no revision
// containing the new tree can exist before the commit that creates it. A committed
// JSON file keeps the change reviewable as a diff, and re-accepting it stays a
// deliberate act (`--write-baseline`) rather than something a refactor can drift
// into. The dock's shape is additionally asserted, so a careless re-baseline cannot
// bring the removed marks back.
//
// The expanded panel is NOT compared against the baseline: later versions
// legitimately add controls (the search box, the summary rows), so a diff there is a
// feature, not a regression. It is instead checked for being non-empty.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const pkgDir = process.argv[2] ?? ".";
// Kept at its historical position so existing callers keep working; the baseline is
// no longer a git revision, so no value is read from argv[3].
const referencePath = process.argv[4] ?? "lib/client.js";

/**
 * Payload matrix. Each entry drives one branch of the strip: a healthy session, a
 * remembered answer, a deployment-wide answer, a total failure, and an empty
 * session. Between them they reach every chip state and every section body.
 */
const mcpRow = { entryId: "include:local", moduleName: "@deepseek-ai/dsh-mcp-client", enabled: true, fiberPhase: "active" };
const failedMcpRow = { entryId: "include:broken", moduleName: "@deepseek-ai/dsh-mcp-client", enabled: true, fiberPhase: "failed" };
const resourceRow = { entryId: "include:mcp-resources", moduleName: "@deepseek-ai/dsh-mcp-resources", enabled: true, fiberPhase: "active" };
const payloadCases = {
	ready: {
		skills: { entries: [{ name: "a", description: "d", modelInvocable: true }] },
		tools: {
			scope: "agent",
			totalTools: 5,
			local: [{ name: "bash", description: "Run", schemaChars: 62, schema: '{"type":"object"}' }],
			servers: [{ server: "srv", tools: [{ name: "t1", description: "T" }] }],
		},
		inventory: { snapshot: { entries: [mcpRow, resourceRow] } },
		bundles: { bundles: [{ name: "b", enabled: true, version: "1.0.0", rows: [1] }] },
	},
	stale: {
		skills: { entries: [] },
		tools: { scope: "agent", stale: true, recordedAt: new Date(0).toISOString(), totalTools: 3, local: [], servers: [{ server: "srv", tools: [{ name: "t1", description: "T" }] }] },
		inventory: { snapshot: { entries: [mcpRow, resourceRow] } },
		bundles: { bundles: [] },
	},
	global: {
		skills: { entries: [] },
		tools: { scope: "global", totalTools: 40, local: [{ name: "x", description: "" }], servers: [{ server: "srv", tools: [{ name: "t1", description: "T" }] }] },
		inventory: { snapshot: { entries: [mcpRow, resourceRow] } },
		bundles: { bundles: [] },
	},
	fault: {
		skills: { entries: [{ name: "a", description: "d", modelInvocable: true }] },
		tools: { scope: "agent", totalTools: 0, local: [], servers: [] },
		inventory: { snapshot: { entries: [failedMcpRow, resourceRow] } },
		bundles: { bundles: [] },
	},
	"mixed-connected-failed": {
		skills: { entries: [] },
		tools: { scope: "agent", totalTools: 2, local: [], servers: [{ server: "srv", tools: [{ name: "t1", description: "T" }] }] },
		inventory: { snapshot: { entries: [mcpRow, failedMcpRow, resourceRow] } },
		bundles: { bundles: [] },
	},
	restricted: {
		skills: { entries: [] },
		tools: { scope: "agent", totalTools: 1, local: [{ name: "bash", description: "Run" }], servers: [] },
		inventory: { snapshot: { entries: [mcpRow, resourceRow] } },
		bundles: { bundles: [] },
	},
	"inventory-failed": {
		skills: { entries: [] },
		tools: { scope: "agent", totalTools: 1, local: [], servers: [{ server: "srv", tools: [{ name: "t1", description: "T" }] }] },
		inventory: { error: "boom" },
		bundles: { bundles: [] },
	},
	"preset-only": {
		presetId: "preset-a",
		skills: { entries: [] },
		tools: { scope: "agent", totalTools: 0, local: [], servers: [] },
		inventory: { snapshot: { entries: [], agentPresets: [{ id: "preset-a", isDefault: false, rows: [failedMcpRow, { ...resourceRow, fiberPhase: "loading" }] }] } },
		bundles: { bundles: [] },
	},
	"preset-unready": {
		skills: { entries: [] },
		tools: { scope: "agent", totalTools: 0, local: [], servers: [] },
		inventory: { snapshot: { entries: [], agentPresets: [{ id: "default-a", isDefault: true, rows: [failedMcpRow] }] } },
		bundles: { bundles: [] },
	},
	"preset-default": {
		presetId: null,
		skills: { entries: [] },
		tools: { scope: "agent", totalTools: 0, local: [], servers: [] },
		inventory: { snapshot: { entries: [], agentPresets: [{ id: "default-a", isDefault: true, rows: [failedMcpRow] }] } },
		bundles: { bundles: [] },
	},
	"preset-broken-mounted": {
		presetId: "preset-broken",
		skills: { entries: [] },
		tools: { scope: "agent", totalTools: 0, local: [], servers: [] },
		inventory: { snapshot: { entries: [], agentPresets: [{ id: "preset-broken", isDefault: false, broken: "waiting for host service", rows: [failedMcpRow] }] } },
		bundles: { bundles: [] },
	},
	disabled: {
		skills: { entries: [] },
		tools: { scope: "agent", totalTools: 0, local: [], servers: [] },
		inventory: { snapshot: { entries: [{ ...mcpRow, enabled: false }] } },
		bundles: { bundles: [] },
	},
	failed: {
		skills: { error: "boom" },
		tools: { error: "boom" },
		inventory: { error: "boom" },
		bundles: { error: "boom" },
	},
	empty: {
		skills: { entries: [] },
		tools: { scope: "agent", totalTools: 0, local: [], servers: [] },
		inventory: { snapshot: { entries: [] } },
		bundles: { bundles: [] },
	},
};

/**
 * Build a self-contained driver for one build.
 *
 * It mirrors the hook runtime in check-render (per-component slots, dependency-aware
 * effects) because both builds must be driven identically: a driver that behaves
 * differently from the real renderer would compare the wrong thing.
 * @param source - the client source to drive.
 * @returns a script whose stdout is a JSON array of flattened trees.
 */
const driver = (source) => `
const source = ${JSON.stringify(source)};
const payloads = ${JSON.stringify(payloadCases)};

const stores = new Map();
let active = null;
let queue = [];
const sameDeps = (a, b) => {
	if (a === b) return true;
	if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
	for (let i = 0; i < a.length; i += 1) if (!Object.is(a[i], b[i])) return false;
	return true;
};
const invoke = (type, props, children) => {
	let store = stores.get(type);
	if (store === void 0) { store = { slots: [], cursor: 0 }; stores.set(type, store); }
	store.cursor = 0;
	const outer = active; active = store;
	try { return children.length ? type(props, ...children) : type(props); }
	finally { active = outer; }
};
const slots = () => { if (active === null) throw new Error("hook outside component"); return active; };
const createElement = (type, props, ...children) => ({
	type,
	props: { ...(props ?? {}), children: children.length <= 1 ? children[0] : children },
});
const React = {
	createElement,
	useState(initial) {
		const s = slots(); const i = s.cursor++;
		if (!(i in s.slots)) s.slots[i] = { value: typeof initial === "function" ? initial() : initial };
		const set = (n) => { const slot = s.slots[i]; slot.value = typeof n === "function" ? n(slot.value) : n; };
		return [s.slots[i].value, set];
	},
	useRef(initial) { const s = slots(); const i = s.cursor++; if (!(i in s.slots)) s.slots[i] = { current: initial }; return s.slots[i]; },
	useCallback(fn, deps) { const s = slots(); const i = s.cursor++; const slot = s.slots[i]; if (slot && sameDeps(slot.deps, deps)) return slot.fn; s.slots[i] = { fn, deps }; return fn; },
	useMemo(fn, deps) { const s = slots(); const i = s.cursor++; const slot = s.slots[i]; if (slot && sameDeps(slot.deps, deps)) return slot.value; const v = fn(); s.slots[i] = { value: v, deps }; return v; },
	useEffect(fn, deps) {
		const s = slots(); const i = s.cursor++;
		const slot = s.slots[i] ?? { deps: void 0, cleanup: void 0 };
		s.slots[i] = slot;
		if (deps !== void 0 && slot.deps !== void 0 && sameDeps(slot.deps, deps)) return;
		slot.deps = deps;
		queue.push(async () => {
			if (typeof slot.cleanup === "function") { const c = slot.cleanup; slot.cleanup = void 0; await c(); }
			const c = await fn(); if (typeof c === "function") slot.cleanup = c;
		});
	},
};
const ReactDOM = {
	createPortal(children, container) {
		return { type: "Portal", props: { container, children: [].concat(children) } };
	},
};
const stubs = new Proxy({}, { get: () => () => null });
const fakeWindow = {
	addEventListener() {}, removeEventListener() {},
	matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
	getComputedStyle: () => ({ getPropertyValue: () => "" }),
};
globalThis.window = fakeWindow;
globalThis.document = {
	createElement: () => ({ style: {}, setAttribute() {}, appendChild() {} }),
	body: { appendChild() {}, removeChild() {} },
	head: { appendChild() {} },
	addEventListener() {}, removeEventListener() {},
	querySelector: () => null,
	querySelectorAll: () => [],
	activeElement: null,
};
globalThis.window.__ModuleLoader__ = { load(reg) { globalThis.__reg = reg; } };
new Function("window", "document", source)(globalThis.window, globalThis.document);
const exportsObj = globalThis.__reg.factory((id) => (id === "react" ? React : id === "react-dom" ? ReactDOM : stubs));

let Component;
exportsObj.apply({
	remote: {},
	connection: void 0,
	slots: {
		inject(_name, register) { register(); return () => {}; },
		register(_options, component) { Component = component; return () => {}; },
	},
});
if (Component === void 0) { console.log(JSON.stringify({ error: "no component registered" })); process.exit(0); }

/**
 * Flatten a tree to comparable primitives, expanding function components.
 *
 * Expanding matters: React renders through a function component, so comparing "the
 * tree React would produce" means entering it. Without this, hoisting an inline
 * element into a component would look like a difference when it is not one.
 *
 * Handlers are collected, not ignored. A comparison that only reads the rendered
 * output cannot see a handler that throws, and a handler is part of the behaviour
 * this harness claims to protect.
 */
function flatten(node, out, handlers) {
	if (node === null || node === void 0 || node === false || node === true) return out;
	if (typeof node === "string" || typeof node === "number") { out.push(String(node)); return out; }
	if (Array.isArray(node)) { for (const child of node) flatten(child, out, handlers); return out; }
	const props = node.props ?? {};
	if (typeof node.type !== "string") { flatten(invoke(node.type, props, []), out, handlers); return out; }
	const marks = [];
	if (props["aria-label"] !== void 0) marks.push("aria=" + props["aria-label"]);
	if (typeof props.title === "string") marks.push("title=" + props.title);
	out.push("<" + node.type + (marks.length ? " " + marks.join(" | ") : "") + ">");
	// Record every click handler with a name built from the element that carries
	// it, so a failure names the control instead of a node index.
	if (typeof props.onClick === "function") {
		handlers.push({
			label: node.type + (props["aria-label"] !== void 0 ? "[aria=" + props["aria-label"] + "]" : ""),
			run: props.onClick,
		});
	}
	flatten(props.children, out, handlers);
	out.push("</" + node.type + ">");
	return out;
}

const results = [];
for (const [name, payload] of Object.entries(payloads)) {
	stores.clear(); queue = [];
	const props = { sessionId: "s-eq", useProjection: () => Object.hasOwn(payload, "presetId") ? payload.presetId : undefined, load: async () => payload };
	invoke(Component, props, []);
	for (const step of [...queue]) await step();
	await new Promise((r) => setImmediate(r));
	const handlers = [];
	const collapsed = flatten(invoke(Component, props, []), [], handlers);

	// The sections, the search box, and every ToolRow live only in the OPEN panel.
	// Comparing just the collapsed tree would leave the whole refactor unverified —
	// that was exactly the blind spot that let a component-splitting regression go
	// unnoticed. Open the row, then flatten again: both trees are compared.
	let expanded = [];
	const opener = handlers.find((entry) => entry.label.includes("aria=展开明细"));
	if (opener !== void 0) {
		stores.clear(); queue = [];
		const opened = { sessionId: "s-eq", useProjection: () => Object.hasOwn(payload, "presetId") ? payload.presetId : undefined, load: async () => payload };
		invoke(Component, opened, []);
		for (const step of [...queue]) await step();
		await new Promise((r) => setImmediate(r));
		const fresh = [];
		flatten(invoke(Component, opened, []), [], fresh);
		const same = fresh.find((entry) => entry.label === opener.label);
		if (same !== void 0) {
			same.run({ stopPropagation() {}, preventDefault() {} });
			await new Promise((r) => setImmediate(r));
			expanded = flatten(invoke(Component, opened, []), [], []);
		}
	}

	// Run each handler in isolation. A handler that throws is reported as a defect,
	// not as a difference: the two are not the same failure and should not be
	// reported the same way. Clicking is not idempotent, so each handler gets a
	// fresh mount rather than mutating the tree we just flattened.
	const thrown = [];
	for (const handler of handlers) {
		stores.clear(); queue = [];
		const local = { sessionId: "s-eq", useProjection: () => Object.hasOwn(payload, "presetId") ? payload.presetId : undefined, load: async () => payload };
		invoke(Component, local, []);
		for (const step of [...queue]) await step();
		await new Promise((r) => setImmediate(r));
		const fresh = [];
		flatten(invoke(Component, local, []), [], fresh);
		const same = fresh.find((entry) => entry.label === handler.label);
		if (same === void 0) continue;
		try {
			same.run({ stopPropagation() {}, preventDefault() {} });
		} catch (error) {
			thrown.push(handler.label + ": " + String(error && error.message ? error.message : error));
		}
	}
	results.push({ name, collapsed, expanded, thrown });
}
console.log(JSON.stringify(results));
`;

/** Render the matrix through one build. @param source - client source. */
const render = (source) => {
	// Inside the package, not the system temp dir: a scratch file that escapes the
	// workspace is a rule this repo enforces for every tool, so the harness obeys it
	// too. Removed before returning, so a crash cannot leave a driver behind.
	const dir = mkdtempSync(join(pkgDir, ".eq-tmp-"));
	const file = join(dir, "driver.mjs");
	try {
		writeFileSync(file, driver(source));
		const raw = execFileSync(process.execPath, [file], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
		return JSON.parse(raw.trim().split("\n").pop());
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
};

/**
 * The frozen collapsed tree.
 *
 * The baseline used to be a git revision (`764108d`), which worked while the
 * collapsed row never changed. 0.17.0 changes it on purpose — the dock keeps one
 * mark — and no revision containing the new tree can exist before the commit that
 * creates it, so a revision pin cannot express this decision.
 *
 * It therefore lives in the repo as JSON: the change is a reviewable diff instead
 * of a magic hash, and `--write-baseline` is the one deliberate act that accepts it.
 * The contract checks below still refuse an arbitrarily-shaped dock row, so a
 * careless re-baseline cannot launder a regression back in.
 */
const BASELINE_PATH = join(pkgDir, "scripts", "collapsed-baseline.json");
const workingSource = readFileSync(join(pkgDir, referencePath), "utf8");
const writeBaseline = process.argv.includes("--write-baseline");

let after;
try {
	after = render(workingSource);
} catch (error) {
	console.log(`- could not render the working build: ${String(error.stderr ?? error.message).slice(0, 400)}`);
	console.log("RESULT: FAIL");
	process.exit(1);
}
if (after?.error) {
	console.log(`- working build registered nothing: ${after.error}`);
	console.log("RESULT: FAIL");
	process.exit(1);
}

/**
 * Volatile formatted timestamps.
 *
 * The client renders `recordedAt` with a bare `toLocaleString()`, so the text
 * follows the reader's locale and timezone by design. A frozen baseline
 * captured on one machine (`1970/1/1 08:00:00`, zh-CN) therefore differs from
 * the same tree rendered elsewhere (`1/1/1970, 8:00:00 AM`, en-US) without any
 * code change. This harness protects tree SHAPE, not locale formatting, so a
 * full date+time substring is normalized to a placeholder on BOTH sides (and
 * in a written baseline). A missing date still differs — the placeholder is
 * part of the compared string — so the check keeps its teeth.
 */
const DATETIME_RE =
	/\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?|\d{4}\/\d{1,2}\/\d{1,2}\s+\d{1,2}:\d{2}:\d{2}|\d{4}年\d{1,2}月\d{1,2}日\s*\d{1,2}:\d{2}:\d{2}|\d{1,2}\/\d{1,2}\/\d{4},?\s+\d{1,2}:\d{2}:\d{2}\s?(?:AM|PM)?/g;
const normalizeVolatile = (tree) =>
	(tree ?? []).map((node) => (typeof node === "string" ? node.replace(DATETIME_RE, "<datetime>") : node));

if (writeBaseline) {
	const trees = Object.fromEntries(after.map((entry) => [entry.name, normalizeVolatile(entry.collapsed ?? [])]));
	writeFileSync(
		BASELINE_PATH,
		`${JSON.stringify(
			{
				note: "Frozen collapsed tree of the dock row. Update only for a reviewed change, with: node scripts/check-equivalence.mjs . --write-baseline",
				trees,
			},
			null,
			2,
		)}\n`,
	);
	console.log(`baseline written: ${BASELINE_PATH} (${after.length} payloads)`);
	process.exit(0);
}

let baseline;
try {
	baseline = JSON.parse(readFileSync(BASELINE_PATH, "utf8"));
} catch (error) {
	console.log(`- cannot read the collapsed baseline (${BASELINE_PATH}): ${error.message}`);
	console.log("RESULT: FAIL");
	process.exit(1);
}

const problems = [];
// A handler that throws in the WORKING build is a defect whatever the dock looks
// like: this harness is about not shipping a broken control.
for (const entry of after) {
	for (const message of entry.thrown ?? []) problems.push(`${entry.name}: a click handler threw — ${message}`);
}
// The baseline must cover exactly the payload matrix. A half-updated file would
// silently shrink what this check protects, and the shrink would be invisible.
const expectedNames = after.map((entry) => entry.name).sort();
const baselineNames = Object.keys(baseline.trees ?? {}).sort();
if (JSON.stringify(expectedNames) !== JSON.stringify(baselineNames)) {
	problems.push(`the baseline covers ${JSON.stringify(baselineNames)}, the matrix has ${JSON.stringify(expectedNames)}`);
}
for (const entry of after) {
	const before = baseline.trees?.[entry.name] ?? [];
	const now = entry.collapsed ?? [];
	const beforeN = normalizeVolatile(before);
	const nowN = normalizeVolatile(now);
	if (JSON.stringify(beforeN) !== JSON.stringify(nowN)) {
		let at = 0;
		while (at < Math.min(beforeN.length, nowN.length) && beforeN[at] === nowN[at]) at += 1;
		problems.push(`${entry.name}: collapsed tree differs from the baseline at node ${at}`);
		console.log(`    baseline: ${JSON.stringify(before.slice(Math.max(0, at - 2), at + 4))}`);
		console.log(`    working : ${JSON.stringify(now.slice(Math.max(0, at - 2), at + 4))}`);
	}
	// The dock contract this version is meant to have: exactly one MCP mark, and no
	// skill / tool / bundle mark. Asserting it here means a careless re-baseline
	// cannot reintroduce the row this version exists to remove.
	const marks = now.filter((node) => typeof node === "string" && node.startsWith("<") && node.includes("aria="));
	const mcpMarks = marks.filter((mark) => mark.includes("aria=MCP"));
	const stray = marks.filter((mark) => /aria=(技能|工具|插件包)/.test(mark));
	if (mcpMarks.length !== 1) {
		problems.push(`${entry.name}: the dock row must carry exactly one MCP mark, saw ${mcpMarks.length}`);
	}
	if (stray.length > 0) {
		problems.push(`${entry.name}: the dock row must not carry ${JSON.stringify(stray)}`);
	}
	// The expanded tree is NOT compared against the baseline — later versions
	// legitimately add controls — but it must still be real: a panel that rendered
	// nothing is a regression whatever the dock looks like.
	if ((entry.expanded ?? []).length === 0) {
		problems.push(`${entry.name}: expanded tree is empty; the panel never opened`);
	}
}

if (problems.length > 0) {
	for (const problem of problems) console.log(`- ${problem}`);
	console.log("RESULT: FAIL");
	process.exit(1);
}
const collapsedNodes = after.reduce((sum, entry) => sum + (entry.collapsed ?? []).length, 0);
const expandedNodes = after.reduce((sum, entry) => sum + (entry.expanded ?? []).length, 0);
console.log(
	`collapsed tree matches the frozen baseline for all ${after.length} payloads (${collapsedNodes} nodes); ` +
		`exactly one MCP mark each; expanded panel rendered (${expandedNodes} nodes)`,
);
console.log("RESULT: PASS");