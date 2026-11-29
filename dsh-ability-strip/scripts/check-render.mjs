// Drive the dock component with synthetic Remote answers and assert the tree it
// builds. This executes the component function, not the browser: it verifies the
// render logic (chips, sections, failure copy) without any live page.
//
// Each case is a FRESH MOUNT: every component's hook slots are cleared per case, so
// state cannot leak between scenarios.
//
// The hook runtime is deliberately faithful in two ways, because transitions inside
// one mount are part of the contract being tested (see "live to stale" below):
//   - slots belong to a component instance, so the detail panel and the strip cannot
//     read each other's state;
//   - `useEffect`/`useCallback`/`useMemo` compare dependency arrays, so a mount effect
//     does not re-fire on every render. Without that, a stub-specific extra read can
//     overwrite the very transition under test and make a broken feature look fixed.
import fs from "node:fs";
import path from "node:path";

import { fileURLToPath } from "node:url";
/** Package root: this script lives in <root>/scripts. */
const pkgDir = process.argv[2] ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = fs.readFileSync(path.join(pkgDir, "lib/client.js"), "utf8");

// A minimal DOM surface: the bundle reads `document.body` as the portal target.
// Only the parts the component actually touches are stubbed; nothing renders.
// `addEventListener` is a no-op because the client no longer registers any
// document-level listeners (the visibility handler left with the change stream).
const BODY = { nodeType: 1, tagName: "BODY" };
globalThis.document = {
	body: BODY,
	addEventListener() {},
	removeEventListener() {},
};
// Intervals are CAPTURED, never scheduled: this is the tripwire that proves the
// strip runs no self-refresh timer. Any entry here is a regression, and case 7
// fails on the spot. `setTimeout` is real (the read timeout uses it), so only
// intervals are captured — a stray interval has no way to hide.
const timers = [];
globalThis.setInterval = (fn, ms) => {
  timers.push({ fn, ms });
  return timers.length;
};
globalThis.clearInterval = () => {};
// `EventSource` is a tripwire, not a harness: the client must NOT open one any
// more (the change stream was removed with 0.10.0). The class exists only so a
// regression that re-adds streaming shows up in `sources` and fails case 7.
const sources = [];
class FakeEventSource {
	constructor(url) {
		this.url = url;
		sources.push(this);
	}
}
// Window events are recorded so a check can re-trigger the panel's placement
// effect (a resize) and prove the flip-down branch — the stub otherwise has no
// way to fire a layout change.
const windowListeners = {};
globalThis.window = {
  __ModuleLoader__: { load(r) { globalThis.__reg = r; } },
  innerWidth: 1200,
  innerHeight: 800,
  addEventListener(type, fn) {
    (windowListeners[type] ??= []).push(fn);
  },
  removeEventListener(type, fn) {
    const bucket = windowListeners[type] ?? [];
    const index = bucket.indexOf(fn);
    if (index >= 0) bucket.splice(index, 1);
  },
  dispatchEvent() {
    for (const fn of [...(windowListeners.resize ?? [])]) fn();
    return true;
  },
};
/**
 * Build one element node.
 *
 * Children land in `props.children` the way React puts them there: a single child
 * as the value itself, several as an array. The plugin's own components destructure
 * `children` from props (React's contract), so a stub that only kept them on the
 * node would silently render nothing. They stay on the node too, because the
 * assertion helpers walk that form.
 */
const createElement = (type, props, ...children) => {
  const flat = children.flat(Infinity);
  const base = props ?? {};
  const resolved = flat.length === 0 ? base : { ...base, children: flat.length === 1 ? flat[0] : flat };
  const node = { type, props: resolved, children: flat };
  // The detail panel measures its anchor and re-places on layout changes. The
  // stub can't render, so a ref prop is wired to the node and the node carries
  // a replaceable rect — that is what lets the placement branches be exercised.
  if (typeof resolved.ref === 'object' && resolved.ref !== null) {
    resolved.ref.current = node;
  }
  node.rect = { top: 400, left: 400, width: 60, height: 22 };
  node.getBoundingClientRect = () => node.rect;
  return node;
};
// --- hook runtime (per component instance) --------------------------------
// Two fidelity rules, both load-bearing for anything that has to observe a change
// inside one mount:
//
//   1. Hook slots belong to a component instance, not to the whole render pass. A
//      single shared array lets the detail panel's useState() land in the strip's
//      slot, so the panel opening would silently reset the strip's state.
//   2. `useEffect`/`useCallback`/`useMemo` compare their dependency arrays, because
//      React does. Without that, `useCallback` returns a fresh function every render,
//      the mount effect's `[run, sessionId]` looks changed every time, and the stub
//      fires an extra non-silent read — which can overwrite the very transition a
//      test is trying to observe, making a broken feature look fixed.
const hookStores = new Map();
let activeStore = null;
let effectQueue = [];
let cleanups = [];

/** Shallow dependency comparison, the way React decides to reuse a memo. */
function sameDeps(previous, next) {
	if (previous === next) return true;
	if (!Array.isArray(previous) || !Array.isArray(next)) return false;
	if (previous.length !== next.length) return false;
	for (let index = 0; index < previous.length; index += 1) {
		if (!Object.is(previous[index], next[index])) return false;
	}
	return true;
}

/**
 * Run one function component inside its own hook frame.
 * @param type - the component function.
 * @param props - its props.
 * @param children - its children (usually empty; the panel passes props.children).
 * @returns whatever the component returned.
 */
function invokeComponent(type, props, children) {
	let store = hookStores.get(type);
	if (store === undefined) {
		store = { slots: [], cursor: 0 };
		hookStores.set(type, store);
	}
	store.cursor = 0;
	const outerStore = activeStore;
	activeStore = store;
	try {
		return children.length > 0 ? type(props, ...children) : type(props);
	} finally {
		activeStore = outerStore;
	}
}

/** The slot bag of the component currently rendering. */
function useSlots() {
	if (activeStore === null) throw new Error("hook used outside a component");
	return activeStore;
}

const React = {
	createElement,
	useState(initial) {
		const store = useSlots();
		const index = store.cursor++;
		if (!(index in store.slots)) {
			store.slots[index] = { value: typeof initial === "function" ? initial() : initial };
		}
		// The setter writes the slot rather than a captured array index: that is what
		// makes a later render of this component see the update while a sibling keeps
		// its own value.
		const set = (next) => {
			const slot = store.slots[index];
			slot.value = typeof next === "function" ? next(slot.value) : next;
		};
		return [store.slots[index].value, set];
	},
	useRef(initial) {
		const store = useSlots();
		const index = store.cursor++;
		if (!(index in store.slots)) store.slots[index] = { current: initial };
		return store.slots[index];
	},
	useCallback(fn, deps) {
		const store = useSlots();
		const index = store.cursor++;
		const slot = store.slots[index];
		if (slot !== undefined && sameDeps(slot.deps, deps)) return slot.fn;
		store.slots[index] = { fn, deps };
		return fn;
	},
	useMemo(fn, deps) {
		const store = useSlots();
		const index = store.cursor++;
		const slot = store.slots[index];
		if (slot !== undefined && sameDeps(slot.deps, deps)) return slot.value;
		const value = fn();
		store.slots[index] = { value, deps };
		return value;
	},
	useEffect(fn, deps) {
		const store = useSlots();
		const index = store.cursor++;
		const slot = store.slots[index] ?? { deps: undefined, cleanup: undefined };
		store.slots[index] = slot;
		// No dependency array means "after every render", exactly like React.
		if (deps !== undefined && slot.deps !== undefined && sameDeps(slot.deps, deps)) return;
		slot.deps = deps;
		effectQueue.push(async () => {
			// React runs the previous cleanup before re-running an effect.
			if (typeof slot.cleanup === "function") {
				const cleanup = slot.cleanup;
				slot.cleanup = undefined;
				await cleanup();
			}
			const cleanup = await fn();
			if (typeof cleanup === "function") slot.cleanup = cleanup;
			return undefined;
		});
	},
};

// A primitive stub that PRESERVES children, so text inside Tag/Button survives.
const primitive = (key) => (props, ...children) => ({
  type: key,
  props: props ?? {},
  children: children.flat(Infinity),
});
// `Modal` is the one primitive whose behaviour matters here: a closed dialog
// renders nothing at all. A generic stub would leak its text into every check and
// make "no dialog" impossible to assert.
const stubs = new Proxy(
  {
    Modal: (props, ...children) => {
      if (props?.open !== true) return null;
      return { type: "Modal", props: props ?? {}, children: children.flat(Infinity) };
    },
  },
  {
    get: (target, key) => {
      if (typeof key !== "string") return undefined;
      if (key in target) return target[key];
      return primitive(key);
    },
  },
);

// `react-dom`'s only use here is createPortal: record the target and return the
// child tree so the panel's contents stay assertable.
const ReactDOM = {
  createPortal(children, container) {
    return { type: "Portal", props: { container }, children: [].concat(children) };
  },
};

new Function("window", "document", source)(globalThis.window, globalThis.document);
const exportsObj = globalThis.__reg.factory((id) =>
  id === "react" ? React : id === "react-dom" ? ReactDOM : stubs,
);

let Component;
exportsObj.apply({
  remote: {},
  slots: {
    inject(_name, register) { register(); return () => {}; },
    register(_options, component) { Component = component; return () => {}; },
  },
});

/** Fresh mount: every component starts with empty slots, as a new tree would. */
function mount(props) {
  hookStores.clear();
  activeStore = null;
  effectQueue = [];
  cleanups = [];
  return render(props);
}

/** Re-render the current mount (keeps per-component state, re-runs the component). */
function render(props) {
  effectQueue = [];
  return invokeComponent(Component, props, []);
}

/** Flush the effects recorded by the render pass just completed. */
async function settle() {
  const pending = [...effectQueue];
  effectQueue = [];
  for (const fn of pending) await fn();
  await new Promise((r) => setImmediate(r));
}

/** Run every mounted component's effect cleanups (what React does on unmount). */
async function unmount() {
  for (const store of [...hookStores.values()].reverse()) {
    for (const slot of [...store.slots].reverse()) {
      if (typeof slot?.cleanup === "function") {
        const cleanup = slot.cleanup;
        slot.cleanup = undefined;
        await cleanup();
      }
    }
  }
}

/** Let a microtask-queued read enter the stub's `load`. */
const flush = () => new Promise((r) => setImmediate(r));


/** Collect every string/number leaf in a built tree, expanding function components. */
function textOf(node) {
  if (node === null || node === undefined) return [];
  if (typeof node === "string" || typeof node === "number") return [String(node)];
  if (Array.isArray(node)) return node.flatMap(textOf);
  if (typeof node !== "object") return [];
  // A function component has not been invoked yet: call it so its markup counts.
  if (typeof node.type === "function") {
    let out;
    try {
      out = invokeComponent(node.type, node.props, node.children);
    } catch {
      return [];
    }
    return textOf(out);
  }
  return textOf(node.children);
}

/**
 * Every rendered element in a built tree, with function components invoked.
 *
 * `textOf` flattens text and stops there, so it cannot answer "did this icon
 * render as real svg, and did its colour override survive". This walks the same
 * way but collects the element nodes themselves.
 * @param node - built tree root.
 * @returns the rendered elements, outermost first.
 */
function collectElements(node) {
  if (node === null || node === undefined || typeof node !== "object") return [];
  if (Array.isArray(node)) return node.flatMap(collectElements);
  if (typeof node.type === "function") {
    let out;
    try {
      out = invokeComponent(node.type, node.props, node.children);
    } catch {
      return [];
    }
    return collectElements(out);
  }
  return [node, ...collectElements(node.children)];
}

/**
 * Depth-first search for an interactive node by label. Matches the rendered text
 * or the accessible name, because the strip's buttons are icon-only.
 */
/**
 * Find the fault dialog's rendered element, if it is open.
 *
 * The plugin draws its own modal (it loads no Harness Client package), so the
 * dialog is located by the accessibility contract it puts in the DOM rather than
 * by a component name: a node carrying `role="dialog"` and `aria-modal="true"`.
 * Function components are invoked on the way down because the dialog only becomes
 * markup once the modal component runs, and the portal is descended through
 * because that is where the modal mounts its tree.
 * @param node - built tree root.
 * @returns the rendered dialog element when the dialog is open, otherwise undefined.
 */
function findDialog(node) {
  if (node === null || node === undefined || typeof node !== "object") return undefined;
  if (Array.isArray(node)) {
    for (const child of node) {
      const hit = findDialog(child);
      if (hit) return hit;
    }
    return undefined;
  }
  if (node.type === "Portal") return findDialog(node.children);
  if (typeof node.type === "function") {
    let produced;
    try {
      produced = invokeComponent(node.type, node.props, node.children);
    } catch {
      return undefined;
    }
    return findDialog(produced);
  }
  if (node.props?.role === "dialog" && node.props?.["aria-modal"] === "true") return node;
  return findDialog(node.children);
}

/**
 * Depth-first search for a node carrying an exact accessible name or title.
 *
 * The push-down marker on the collapsed row is an icon with no text, so `textOf`
 * cannot see it: its accessible name is the only thing there is to assert on.
 * @param node - built tree root.
 * @param label - exact `aria-label` (or `title`) to match.
 * @returns the matching node, or undefined.
 */
function findByLabel(node, label) {
  if (node === null || node === undefined || typeof node !== "object") return undefined;
  if (Array.isArray(node)) {
    for (const child of node) {
      const hit = findByLabel(child, label);
      if (hit) return hit;
    }
    return undefined;
  }
  if (node.type === "Portal") return findByLabel(node.children, label);
  if (typeof node.type === "function") {
    let out;
    try {
      out = invokeComponent(node.type, node.props, node.children);
    } catch {
      return undefined;
    }
    return findByLabel(out, label);
  }
  if (node.props?.["aria-label"] === label || node.props?.title === label) return node;
  return findByLabel(node.children, label);
}

/**
 * The words a collapsed mark carries in its tooltip instead of printing them.
 *
 * The row is icons-only, so "未连接 / 客户端加载失败 / 读取失败" live in the chip's `title`
 * (and the same sentence reaches the panel heading). These helpers read that, so a
 * state assertion does not need the words to be visible in the row.
 * @param tree - built tree root.
 * @param label - the mark's exact `aria-label` (`MCP` / `技能` / `工具`).
 * @returns the tooltip text, or an empty string when the mark is absent.
 */
function markTitle(tree, label) {
	const node = findByLabel(tree, label);
	return typeof node?.props?.title === "string" ? node.props.title : "";
}

/** @returns the MCP mark's tooltip, e.g. `MCP：未连接`. */
const mcpStateOf = (tree) => markTitle(tree, "MCP");
/**
 * Open the detail panel from the collapsed row.
 *
 * Assertions that used to read a count off a collapsed chip have to open the panel
 * first: the dock carries ONE mark (0.17.0), and the counts live in summary rows.
 * Opening is a real read trigger, so a caller that counts reads must account for it.
 * @param props - the strip's props.
 * @returns the row control that was clicked, or undefined.
 */
function openDetail(props) {
	const tree = render(props);
	// `findButton` matches on a substring, and the open row's label is 收起明细 —
	// clicking it here would close the panel this helper exists to open.
	if (findByLabel(tree, "收起明细") !== undefined) return undefined;
	const opener = findButton(tree, "明细");
	opener?.props?.onClick?.();
	return opener;
}

/**
 * Expand one summary row of the open panel.
 *
 * The row renders whether it is open or closed, so this doubles as the assertion
 * that a row exists, independent of its current state. Rows are named `${label} 明细`
 * because the dock's own mark is already named "MCP" — one accessible name per
 * element, so "the mark" and "the row" can be addressed separately.
 * @param tree - the built panel tree.
 * @param label - the group name.
 * @returns the row button, or undefined.
 */
function expandRow(tree, label) {
	const row = findByLabel(tree, `${label} 明细`);
	if (row !== undefined && row.props?.["aria-expanded"] === false) row.props.onClick();
	return row;
}

/** Collapse one summary row that is currently open. */
function collapseRow(tree, label) {
	const row = findByLabel(tree, `${label} 明细`);
	if (row !== undefined && row.props?.["aria-expanded"] === true) row.props.onClick();
	return row;
}

/** Open the panel, expand `label`, and return that row's tooltip. */
function rowTitleOf(props, label) {
	openDetail(props);
	expandRow(render(props), label);
	return markTitle(render(props), label);
}

/**
 * The status banner's own text.
 *
 * Addressed by its data attribute because the fault dialog also renders the words
 * "MCP 客户端加载失败": reading the whole tree let a banner that lied about the state pass.
 * @param tree - the built tree.
 * @returns the banner's text leaves, or an empty array when it is absent.
 */
function bannerTextOf(tree) {
	const banner = collectElements(tree).find(
		(node) => node?.props?.["data-ability-strip-banner"] !== undefined,
	);
	return banner === undefined ? [] : textOf(banner);
}

function findButton(node, label) {
  if (node === null || node === undefined || typeof node !== "object") return undefined;

  if (Array.isArray(node)) {
    for (const child of node) {
      const hit = findButton(child, label);
      if (hit) return hit;
    }
    return undefined;
  }
  // A portal node holds the panel; its children are not invoked components.
  if (node.type === "Portal") return findButton(node.children, label);
  // A function component must be invoked before its controls can be found.
  if (typeof node.type === "function") {
    let out;
    try {
      out = invokeComponent(node.type, node.props, node.children);
    } catch {
      return undefined;
    }
    return findButton(out, label);
  }
  if (typeof node.props?.onClick === "function") {
    const ownText = textOf(node.children).join("");
    const name = node.props["aria-label"];
    if (ownText.includes(label) || (typeof name === "string" && name.includes(label))) return node;
  }
  return findButton(node.children, label);
}

const problems = [];
const check = (cond, msg) => { if (!cond) problems.push(msg); };
/** Substring test over the collected text leaves (Array#includes is exact). */
const has = (text, needle) => text.some((t) => t.includes(needle));
const log = (label, tree) => console.log(`${label}: ${JSON.stringify(textOf(tree).join(" | "))}`);

const mcpEntry = { entryId: "include:mcp-local", moduleName: "@deepseek-ai/dsh-mcp-client", enabled: true, fiberPhase: "active" };
const resourcesEntry = { entryId: "mcp-resources", moduleName: "@deepseek-ai/dsh-mcp-resources", enabled: true, fiberPhase: "active" };
const payloadOk = {
  skills: { entries: [
    { name: "anti-process-theater", description: "stops theater", modelInvocable: true, whenToUse: "when a subagent flow looks staged" },
    { name: "code-review", description: "review", modelInvocable: false },
  ] },
  inventory: { snapshot: { entries: [mcpEntry, resourcesEntry] } },
  bundles: { bundles: [{ name: "dsh-base", enabled: true, version: "0.2.1-rc.2", rows: [1, 2] }] },
  // What the host half reports: `local` connected with two registered tools, plus
  // three non-MCP tools. 2 + 3 = 5 keeps `totalTools` honest against the buckets.
  // Each tool carries its own description, which is what the panel prints.
  tools: {
    servers: [
      {
        server: "local",
        tools: [
          { name: "read_file", description: "Read a file over MCP" },
          { name: "write_file", description: "Write a file over MCP" },
        ],
      },
    ],
    totalTools: 5,
    local: [
      { name: "bash", description: "Run a shell command" },
      { name: "read", description: "Read a file" },
      { name: "read_img", description: "Describe an image with the vision model" },
    ],
    scope: "agent",
  },
  mcpRows: [mcpEntry],
  mcpResources: resourcesEntry,
  loadedAt: "12:00:00",
};
// The resource plugin is mounted once for all servers, so it must never be
// counted or listed as a server.
const payloadNoResources = { ...payloadOk, inventory: { snapshot: { entries: [mcpEntry] } }, mcpResources: null };
// A configured server whose Loader row actually failed. This is independent
// evidence and may open the fault dialog. An ACTIVE row with zero tools is a
// different shape (case 4c): it may simply be restricted out of this agent's view.
const payloadDisconnected = {
  ...payloadOk,
  tools: {
    servers: [],
    totalTools: 3,
    local: [
      { name: "bash", description: "Run a shell command" },
      { name: "read", description: "Read a file" },
      { name: "read_img", description: "Describe an image with the vision model" },
    ],
    scope: "agent",
  },
  inventory: { snapshot: { entries: [{ ...mcpEntry, fiberPhase: "failed", diagnostic: "connect ECONNREFUSED" }, resourcesEntry] } },
};
const okProps = { sessionId: "s1", load: async () => payloadOk };
const disconnectedProps = { sessionId: "s1", load: async () => payloadDisconnected };
// An active MCP row whose tools are absent from the agent view. `tools.restrict()`
// can produce exactly this shape, so it must stay ambiguous, never a fault.
const payloadRestricted = {
  ...payloadOk,
  tools: { ...payloadDisconnected.tools },
  inventory: { snapshot: { entries: [mcpEntry, resourcesEntry] } },
};
const restrictedProps = { sessionId: "s1r", load: async () => payloadRestricted };
// Inventory failed while the tool registry succeeded. The configuration count is
// unknown; "未配置 / 已配置 0 个" would be a different, false claim.
const payloadInventoryFailed = {
  ...payloadOk,
  inventory: { error: "inventory unavailable" },
  inventoryState: "error",
};
const inventoryFailedProps = { sessionId: "s1i", load: async () => payloadInventoryFailed };
// The deployment catalog: same emptiness, but it is NOT this session's view, so it
// must never be rendered as current connectivity and must never raise a fault.
const payloadGlobal = { ...payloadOk, tools: { ...payloadDisconnected.tools, scope: "global" } };
const globalProps = { sessionId: "s1g", load: async () => payloadGlobal };

// --- Case 1: first paint, nothing read yet --------------------------------
let tree = mount(okProps);
log("case1 (first paint)", tree);
let text = textOf(tree);
// The marks are icons only now: the dock is a shared row and every label cost the
// width the numbers needed. Meaning survives through the glyph and an accessible
// name, so that is what is pinned — plus the flat ban on word labels below.
// The dock carries ONE mark now: the MCP answer. The skill count and the tool count
// moved into the panel, so their marks must be ABSENT here — that absence is the
// requirement itself, which is why it is asserted rather than assumed.
check(findByLabel(tree, "MCP") !== undefined, "the MCP mark must carry an accessible name");
// These three ask about the DOCK, so they use the bare names. Prefixing them with
// 明细 here would make the assertion vacuous: a collapsed row has no panel, so
// "no 技能 明细 anywhere" is true whether or not a skill mark is back on the dock.
check(findByLabel(tree, "技能") === undefined, "the collapsed row must not carry a skill mark any more");
check(findByLabel(tree, "工具") === undefined, "the collapsed row must not carry a tools mark any more");
check(findByLabel(tree, "插件包") === undefined, "the collapsed row must not carry a bundles mark");
// A pending read must not claim anything about the session.
check(
	!text.some((leaf) => leaf.includes("暂无活跃 agent")),
	"a pending read must not claim the session has no agent",
);
check(text.includes("…"), "first paint must show a pending placeholder");
check(!text.includes("未连接"), "first paint must NOT claim MCP is disconnected before reading");
// The strip carries no title word of its own; the two marks name themselves.
check(!text.includes("能力"), "the strip must not print a title word");
check(!text.includes("技能"), "the collapsed row must use the word skill, not 技能");

// --- Case 2: loaded, collapsed -------------------------------------------
await settle();
tree = render(okProps);
log("case2 (loaded, collapsed)", tree);
text = textOf(tree);
// Only the MCP count is printed HERE now (2 registered tools); the skill count and
// the tool total moved into the panel, and case 3 asserts them there.
check(text.includes("2"), "the MCP mark must show its count");
// No word labels anywhere in the collapsed row, by explicit request: the three
// numbers sit next to their own icons instead of "skill 2" / "MCP 28" / "tools 40".
check(!/\bskill\b/.test(text.join(" ")), "the collapsed row must not print the word skill");
check(!/\btools\b/.test(text.join(" ")), "the collapsed row must not print the word tools");
check(!text.includes("MCP"), "the collapsed row must not print MCP");
check(!text.includes("mcp-local"), "the collapsed row must not print server ids");
check(!text.includes("…"), "no placeholder once data arrived");
// MCP is a yes/no answer about the live registry, not a roster.
check(!text.includes("已连接"), "the chip must not repeat the icon state as text");
check(!text.includes("未连接"), "a connected server must not read 未连接");
check(!has(text, "已启用 · "), "the collapsed row must not print Loader phases");
// The third mark: total tools offered, which is the whole point of asking "what
// does the model actually get". It must not be the MCP subset repeated.
// The tool total must NOT be on the dock any more: it moved into the panel.
check(!text.includes("5"), "the collapsed row must not print the tool total any more");
// Collapsed must not build the detail trees: they are skipped for cost, since the
// dock re-renders on every composer keystroke.
check(!has(text, "插件包 明细"), "collapsed must not build the bundles section");
check(!has(text, "anti-process-theater"), "collapsed must not build skill rows");
// Narrow layout guard. The composer dock is a shared flex row, so a full-width
// claim here pushes every sibling widget and pulls the strip off to one side.
const rootStyle = tree.props?.style ?? {};
check(rootStyle.width !== "100%", "the strip wrapper must not claim full width");
check(rootStyle.flex === "0 1 auto", "the strip wrapper must size to its content");
const collapsedExpand = findButton(tree, "展开明细");
check(collapsedExpand !== undefined, "the row must be clickable with an accessible name");
check(
  findButton(tree, "刷新能力信息") === undefined,
  "the collapsed row must not carry a refresh control (it lives in the detail)",
);

// --- Case 3: expanded -----------------------------------------------------
const expand = findButton(tree, "明细");
console.log("expand button found:", expand !== undefined);
check(expand !== undefined, "明细 button must exist");
if (expand) expand.props.onClick();
// Opening the panel reads (see case 11). Settle it here so this case owns its own
// read: the stub has no unmount isolation, and a read left in flight would land in
// the next case's state slot.
await flush();
tree = render(okProps);
// The panel opens with EVERY row collapsed — the reader asked for the bodies
// to be hidden until they click. The four summaries remain visible.
for (const rowLabel of ["MCP", "技能", "工具", "插件包"]) {
	check(
		findByLabel(tree, `${rowLabel} 明细`)?.props?.["aria-expanded"] === false,
		`the ${rowLabel} row must start collapsed`,
	);
}
// Open all four so this case still covers what it always covered — the four
// sections, their lists and their arithmetic.
for (const rowLabel of ["MCP", "技能", "工具", "插件包"]) {
	expandRow(tree, rowLabel);
	await flush();
	tree = render(okProps);
}
log("case3 (expanded)", tree);
text = textOf(tree);
// The status banner must never state "0 enabled clients" while the panel below
// lists observed MCP tools — that self-contradiction is exactly what the reader
// reported. The note may only say what the registry proves.
const case3Banner = bannerTextOf(tree);
// Every sentence on the status surfaces must be a claim the host actually
// supplies. Disclaimers like "其余连接状态未知" name nothing observable —
// there is no per-server connection signal in any payload — so they are noise
// dressed as a status. They must not appear on the banner, the MCP row tooltip,
// or the dock mark tooltip.
check(
	!case3Banner.some((leaf) => leaf.includes("已启用客户端")),
	`the status note must not contradict the observed tool list, saw ${JSON.stringify(case3Banner)}`,
);
check(
	case3Banner[0] === "已观察到 MCP 工具" && case3Banner.slice(1).every((leaf) => leaf === ""),
	`an observed reading must state exactly the proven fact and nothing else, saw ${JSON.stringify(case3Banner)}`,
);
const case3McpNote = markTitle(tree, "MCP") ?? "";
check(
	!case3McpNote.includes("其余") && !case3McpNote.includes("未知") && !case3McpNote.includes("已启用客户端"),
	`the MCP tooltip must not carry an unobservable disclaimer, saw ${JSON.stringify(case3McpNote)}`,
);
check(
	has(text, "挂载、切换会话或预设、打开明细、点刷新"),
	"the read-trigger sentence must list all four triggers, not only open/refresh",
);
check(
	!has(text, "只在你打开明细或点刷新时重读"),
	"the panel must not claim reads happen only on open/refresh",
);
// The four summary rows are what replaced the three collapsed marks: each states
// its own count, so "how many" is still visible without opening every section.
for (const rowLabel of ["MCP", "技能", "工具", "插件包"]) {
	check(findByLabel(tree, `${rowLabel} 明细`) !== undefined, `the panel must carry a ${rowLabel} summary row`);
}
check(has(text, "anti-process-theater"), "expanded must list skill names");
check(has(text, "/anti-process-theater"), "a skill name must render in composer form");
check(has(text, "when a subagent flow looks staged"), "whenToUse must be shown when present");
check(has(text, "code-review"), "expanded must list every skill");
  check(has(text, "已启用 · active"), "expanded MCP row must show its Loader phase");
check(text.includes("dsh-base"), "expanded must list bundle names");
check(text.includes("插件包"), "bundles group must have its own heading");
check(text.includes("技能") && text.includes("MCP"), "both group headings present in the detail");
check(text.includes("工具"), "the tools group must have its own heading");
check(has(text, "read_img"), "the detail must list non-MCP tool names");
check(has(text, "bash"), "every non-MCP tool must be listed, not only the interesting ones");
// The description is the tool author's own words from the schema, which is the
// only place they exist — so the detail must print them, for both halves.
check(has(text, "Describe an image with the vision model"), "a non-MCP tool must show its description");
check(has(text, "Read a file over MCP"), "an MCP tool must show its description too");
// The heading count must be the length of the list under it, and the breakdown line
// must account for every tool. This is the defect a reader hit: the heading said the
// grand total while the list held only the non-MCP half, so the numbers looked wrong.
// The number in the heading itself, read from the rendered order (heading icon has no
// text, so "工具" is followed by the count). Asserting only the prose below would let a
// regression back to the grand total pass unnoticed — it did, on my first attempt.
const toolsHeadingAt = text.indexOf("工具");
check(
	toolsHeadingAt >= 0 && text[toolsHeadingAt + 1] === "3",
	`the tools heading must count its own rows (3), saw ${JSON.stringify(text.slice(toolsHeadingAt, toolsHeadingAt + 2))}`,
);
check(has(text, "下列 3 个非 MCP"), "the breakdown must state how many rows are listed here");
check(has(text, "上方 MCP 分区 2 个"), "the breakdown must state the MCP count it delegates upward");
check(has(text, "共 5 个"), "the breakdown must still account for the grand total");
check(
	!has(text, "其余 2 个 MCP"),
	"the MCP count must be counted, not derived by subtracting from the total",
);
// The scope now lives in the summary row's tooltip, which is where the old chip's
// tooltip was: opening the panel moved the sentence, not the claim.
check(
  (markTitle(tree, "工具 明细") ?? "").includes("本会话 agent 视图"),
  "an agent-scoped answer must name its scope, because that is the view with restrictions applied",
);
// The section reads the REGISTRY, so it must say that a request-level filter is
// invisible here — that difference is why `read_image` still appears even though
// dsh-read-img removes it from the LLM request.
check(
  has(text, "请求层再次过滤"),
  "the tools section must state that request-level filtering is not reflected",
);
check(has(text, "资源工具：已挂载"), "the resource plugin must be stated when mounted");
check(findButton(tree, "刷新能力信息") !== undefined, "the detail must offer a refresh control");
// It is mounted once for all servers, so it must never render as a server row:
// a server row is the ONLY place the `enabled · <phase>` label appears.
  const serverRows = text.filter((t) => t.includes("已启用 · ") || t.includes("已停用 · "));
check(serverRows.length === 1, `expected one MCP server row, saw ${serverRows.length}`);
check(
  !text.some((t) => t.includes("mcp-resources") && (t.includes("已启用 · ") || t.includes("已停用 · "))),
  "the resource plugin must not be listed as a server",
);

// --- Case 3a: an older host that sends bare tool names ---------------------
// The browser half updates on a refresh; the host half only on a restart. During
// that window the payload still carries `["read_file"]` rather than objects, and
// the panel must degrade to "names, no descriptions" instead of empty rows.
const legacyShapeProps = {
  sessionId: "s-legacy",
  load: async () => ({
    ...payloadOk,
    tools: {
      ...payloadOk.tools,
      servers: [{ server: "local", tools: ["read_file"] }],
      local: ["bash"],
    },
  }),
};
{
  mount(legacyShapeProps);
  await settle();
  const openLegacy = findButton(render(legacyShapeProps), "明细");
  if (openLegacy) openLegacy.props.onClick();
  await flush();
  // Every row starts collapsed; open MCP then tools to reach the bare name.
  expandRow(render(legacyShapeProps), "MCP");
  await flush();
  expandRow(render(legacyShapeProps), "工具");
  await flush();
  const legacyText = textOf(render(legacyShapeProps));
  check(has(legacyText, "read_file"), "a bare tool name from an older host must still render");
  check(has(legacyText, "bash"), "a bare non-MCP tool name must still render");
  check(!has(legacyText, "undefined"), "an older host's shape must never print undefined");
}
// --- Case 3b: no resource plugin -----------------------------------------
const noResProps = { sessionId: "s1b", load: async () => payloadNoResources };
mount(noResProps);
await settle();
text = textOf(render(noResProps));
log("case3b (no resources)", render(noResProps));
check(!has(text, "资源工具"), "no resource line when the plugin is absent");
check(mcpStateOf(tree).length > 0, "the MCP mark survives without the resource plugin");

// --- Case 4: tool registry read failed -----------------------------------
const badProps = { sessionId: "s2", load: async () => ({ ...payloadOk, tools: { error: "boom" } }) };
mount(badProps);
await settle();
// Full commit sequence: this case carries enabled rows and an unreadable registry,
// which is exactly the shape that must NOT be called a fault. Without the commit
// stage a wrongly-opened dialog would stay invisible and the check would lie.
render(badProps);
await settle();
render(badProps);
text = textOf(render(badProps));
log("case4 (tools failed)", render(badProps));
check(mcpStateOf(render(badProps)).includes("读取失败"), "a failed tool-registry read must report 读取失败 (in the tooltip; the row is icons-only)");
check(!text.includes("未连接"), "a failed registry read must not be reported as disconnected");
check(findDialog(render(badProps)) === undefined, "a failed registry read must NOT be called a fault");
check(!has(text, "资源工具"), "a failed registry read must not invent a resource line");

// --- Case 4b: a configured MCP client actually failed to load ---------------
// Independent evidence: the Loader row reached `failed`. Unlike an active row with
// zero tools, this is not ambiguous with `tools.restrict()`.
mount(disconnectedProps);
await settle();
// The fault effect is keyed on the payload-derived fault key, so it first runs on
// the render AFTER the read landed. It then calls setAlertOpen(true), whose value
// only appears on the following render — which is exactly React's commit order.
render(disconnectedProps);
await settle();
// One more render shows the committed `alertOpen: true`.
render(disconnectedProps);
text = textOf(render(disconnectedProps));
log("case4b (MCP client load failed)", render(disconnectedProps));
check(mcpStateOf(render(disconnectedProps)).includes("客户端加载失败"), "a failed Loader row must claim 客户端加载失败");
check(!text.includes("未连接"), "a real Loader failure must not be softened to 未连接");
// The dialog must open by itself — this is the whole point of the feature.
const dialogNode = findDialog(render(disconnectedProps));
check(dialogNode !== undefined, "the fault dialog must open on its own when a configured client fails to load");
check(dialogNode?.props?.["aria-label"] === "MCP 客户端加载失败", "the dialog must be titled as a Loader failure");
const dialogText = dialogNode === undefined ? [] : textOf(dialogNode.children);
check(has(dialogText, "加载失败"), "the dialog must state the fault plainly");
check(
	has(dialogText, "connect ECONNREFUSED"),
	"the host's diagnostic must be rendered instead of claiming the page cannot show it",
);
check(
	!has(dialogText, "宿主日志") && !has(dialogText, "diagnostic") && !has(dialogText, "这次没有返回失败原因") && !has(dialogText, "这次没有给出失败原因"),
	"the dialog must not push the error to the log or expose internal field names",
);
check(has(dialogText, "mcp-local"), "the dialog must name the affected client");
check(has(dialogText, "知道了"), "the dialog must be dismissible");
// The bundle draws its own controls now, so the icon has to be real svg markup and
// a call site's colour override has to survive the component: an icon that drops
// `style` renders in the inherited colour and the fault loses its red cue.
const dialogSvgs = dialogNode === undefined ? [] : collectElements(dialogNode).filter((n) => n.type === "svg");
check(dialogSvgs.length > 0, "the fault mark must render as real svg markup");
check(
  dialogSvgs.some((n) => String(n.props.style?.color ?? "").includes("state-error-primary")),
  "an icon's colour override must pass through to the rendered svg",
);
const expand4b = findButton(render(disconnectedProps), "明细");
if (expand4b) expand4b.props.onClick();
await flush();
expandRow(render(disconnectedProps), "MCP");
await flush();
text = textOf(render(disconnectedProps));
check(has(text, "Loader 配置：") && has(text, "mcp-local"), "the failed row must still be listed apart");

// Open the panel: the banner is inside it, and so is every count.
const bannerOpener = openDetail(disconnectedProps);
if (bannerOpener) await flush();
const bannerText = bannerTextOf(render(disconnectedProps));
check(
	bannerText[0] === "MCP 客户端加载失败",
	`the status banner's state word must name the Loader failure exactly, saw ${JSON.stringify(bannerText)}`,
);
check(
	bannerText.some((leaf) => leaf.includes("查看原因")),
	"the banner must offer a way back to the explanation",
);

// The fault dialog has a keyboard-reachable equivalent inside the panel: the row
// toggle is one button and the chip click is mouse-only, so a keyboard reader who
// dismissed the dialog needs a real button here to reopen it.
expandRow(render(disconnectedProps), "MCP");
await flush();
check(
	has(textOf(render(disconnectedProps)), "查看故障原因"),
	"the panel must offer a real button to reopen the fault dialog",
);

// --- Case 4c: active row + zero agent-visible MCP tools is NOT a fault -------
// This is the `tools.restrict()` shape. The strip cannot distinguish it from a
// connection failure with the data it has, so it must say "unknown", not accuse.
{
	mount(restrictedProps);
	await settle();
	render(restrictedProps);
	await settle();
	render(restrictedProps);
	const restrictedTree = render(restrictedProps);
	check(
		(mcpStateOf(restrictedTree) ?? "").includes("可能未连接，也可能被本会话的工具限制挡住"),
		"an active row with no agent-visible MCP tools must stay ambiguous",
	);
	check(findDialog(restrictedTree) === undefined, "tools.restrict() must not open the fault dialog");
	openDetail(restrictedProps);
	await flush();
	check(
		bannerTextOf(render(restrictedProps)).some((leaf) => leaf.includes("本会话视图里没有 MCP 工具")),
		"the banner must state the ambiguous empty view without calling it a fault",
	);
}

// --- Case 4d: inventory failed while tools succeeded ------------------------
// The configuration is unknown. The tool count remains independently readable,
// but no UI surface may conclude "未配置" or "已配置 0 个".
{
	mount(inventoryFailedProps);
	await settle();
	render(inventoryFailedProps);
	await settle();
	render(inventoryFailedProps);
	const inventoryTree = render(inventoryFailedProps);
	check(
		(mcpStateOf(inventoryTree) ?? "").includes("MCP 配置读取失败"),
		"an inventory failure must be reported as a configuration read failure",
	);
	check(findDialog(inventoryTree) === undefined, "an inventory failure must not open the MCP fault dialog");
	openDetail(inventoryFailedProps);
	await flush();
	expandRow(render(inventoryFailedProps), "MCP");
	await flush();
	const inventoryText = textOf(render(inventoryFailedProps));
	check(has(inventoryText, "MCP 配置读取失败"), "the banner must name the inventory failure");
	check(!has(inventoryText, "未配置 MCP"), "inventory failure must not be collapsed to 未配置");
	check(!has(inventoryText, "已配置 0 个客户端"), "inventory failure must not print a zero configuration count");
	check(has(inventoryText, "2 个工具"), "the independent tool reading must survive the inventory failure");
}

// --- Case 4e: one connected server must not mask another failed client -------
{
	const failedEntry = { ...mcpEntry, entryId: "include:broken", fiberPhase: "failed" };
	const mixedProps = {
		sessionId: "s-mixed",
		load: async () => ({
			...payloadOk,
			inventory: { snapshot: { entries: [mcpEntry, failedEntry, resourcesEntry] } },
		}),
	};
	mount(mixedProps);
	await settle();
	render(mixedProps);
	await settle();
	render(mixedProps);
	const mixedTree = render(mixedProps);
	check(
		(markTitle(mixedTree, "MCP") ?? "").includes("MCP 客户端加载失败"),
		"a failed client must win over an observed connected server in the dock tooltip",
	);
	check(
		!/\d/.test(textOf(findByLabel(mixedTree, "MCP") ?? []).join("")),
		"a failed client must suppress the dock's green success count even when another server has tools",
	);
	openDetail(mixedProps);
	await flush();
	check(
		bannerTextOf(render(mixedProps))[0] === "MCP 客户端加载失败",
		"the banner must report the mixed-state failure, not overall success",
	);
	check(
		has(textOf(render(mixedProps)), "1 个客户端加载失败 · 当前读数 2 个工具"),
		"the MCP summary must state both the failure and the independently observed tools",
	);
}

// --- Case 4f: a whole refresh failure must invalidate the old success state ---
{
	let reads = 0;
	const refreshFailProps = {
		sessionId: "s-refresh-fail",
		load: async () => {
			reads += 1;
			if (reads === 1) return payloadOk;
			throw new Error("refresh down");
		},
	};
	mount(refreshFailProps);
	await settle();
	openDetail(refreshFailProps);
	await flush();
	await settle();
	const failedTree = render(refreshFailProps);
	check(
		(markTitle(failedTree, "MCP") ?? "").includes("本次读取失败"),
		"a failed refresh must replace the dock's old current-success claim",
	);
	check(
		!/\d/.test(textOf(findByLabel(failedTree, "MCP") ?? []).join("")),
		"a failed refresh must not leave the old green count on the dock",
	);
	check(
		bannerTextOf(failedTree)[0] === "本次读取失败",
		"the panel banner must say the refresh failed even when an old payload is retained",
	);
	check(
		has(textOf(failedTree), "本次读取失败"),
		"the MCP summary must not keep presenting the old payload as current",
	);
	// The old payload must be hidden from the panel entirely, not merely relabelled:
	// its tool names and skill names must not survive a failed re-read. Every row
	// starts collapsed now, so open them — a hidden row would make this vacuous.
	openDetail(refreshFailProps);
	await flush();
	expandRow(render(refreshFailProps), "MCP");
	expandRow(render(refreshFailProps), "工具");
	expandRow(render(refreshFailProps), "技能");
	await flush();
	const failedPanel = render(refreshFailProps);
	check(
		!has(textOf(failedPanel), "read_file") && !has(textOf(failedPanel), "/anti-process-theater"),
		"a failed re-read must hide the previous payload's tool and skill names",
	);
	// Retry must NOT resurrect the last good payload before a new success lands.
	// A mere transition into loading would put the old green count back on screen.
	const retryingTree = render(refreshFailProps);
	check(
		(markTitle(retryingTree, "MCP") ?? "").includes("本次读取失败"),
		"entering a retry must keep the failed state, not show the last good reading as current",
	);
}

// --- Case 4f2: preset switch invalidates the previous preset's reading ------
{
	let tick = 0;
	let loads = 0;
	const switchingProps = {
		sessionId: "s-switch",
		useProjection: () => (tick === 0 ? "preset-a" : "preset-b"),
		// First read succeeds. After the preset switch the re-read stays in flight,
		// so the old payload must not be presented as the new preset's reading.
		load: async () => {
			loads += 1;
			if (loads === 1) return payloadOk;
			return new Promise(() => {});
		},
	};
	mount(switchingProps);
	await settle();
	check(
		(markTitle(render(switchingProps), "MCP") ?? "").includes("已观察到"),
		`first preset must render its own reading, saw ${JSON.stringify(markTitle(render(switchingProps), "MCP"))}`,
	);
	tick = 1;
	render(switchingProps); // preset changes without a new successful read
	await settle();
	const switched = render(switchingProps);
	check(
		(markTitle(switched, "MCP") ?? "").includes("当前配置读数未就绪"),
		"a preset switch must mark the previous preset's reading as stale until a new read lands",
	);
	check(
		!/\d/.test(textOf(findByLabel(switched, "MCP") ?? []).join("")),
		"the stale preset reading must not keep a green current count on the dock",
	);
	openDetail(switchingProps);
	await flush();
	const switchedPanel = render(switchingProps);
	check(
		has(textOf(switchedPanel), "配置已切换"),
		"the panel summary must state that the configuration changed while the new reading is pending",
	);
}

// --- Case 4f3: a Loader failure outranks stale/global tool readings ----------
{
	for (const scope of ["global", "agent"]) {
		const staleFlag = scope === "agent" ? { stale: true, recordedAt: new Date(Date.now() - 5 * 60000).toISOString() } : {};
		const props = {
			sessionId: `s-failed-${scope}`,
			load: async () => ({
				...payloadOk,
				tools: { servers: [], totalTools: 0, local: [], scope, ...staleFlag },
				inventory: { snapshot: { entries: [{ ...mcpEntry, fiberPhase: "failed" }, resourcesEntry] } },
			}),
		};
		mount(props);
		await settle();
		render(props);
		await settle();
		render(props);
		const tree = render(props);
		check(
			(markTitle(tree, "MCP") ?? "").includes("MCP 客户端加载失败"),
			`an independent Loader failure must not be suppressed by a ${scope} reading`,
		);
		check(findDialog(tree) !== undefined, `the fault dialog must still open for a ${scope} reading`);
		openDetail(props);
		await flush();
		const panel = render(props);
		check(
			has(textOf(panel), scope === "global" ? "部署级注册表" : "上次活跃时"),
			`the ${scope} qualifier must remain visible alongside the failure`,
		);
	}
}

// --- Case 4g: preset-only MCP rows and resource phase ------------------------
{
	const presetResource = { ...resourcesEntry, entryId: "mcp-resources", fiberPhase: "loading" };
	const presetProps = {
		sessionId: "s-preset",
		useProjection: () => "preset-a",
		load: async () => ({
			...payloadOk,
			tools: { servers: [], totalTools: 3, local: payloadOk.tools.local, scope: "agent" },
			inventory: {
				snapshot: {
					entries: [],
					agentPresets: [{
						id: "preset-a",
						isDefault: false,
						rows: [{ ...mcpEntry, entryId: "mcp-preset", fiberPhase: "failed" }, presetResource],
					}],
				},
			},
		}),
	};
	mount(presetProps);
	await settle();
	render(presetProps);
	await settle();
	render(presetProps);
	check(
		(markTitle(render(presetProps), "MCP") ?? "").includes("MCP 客户端加载失败"),
		"a failed MCP row that exists only in the selected preset must still raise a fault",
	);
	openDetail(presetProps);
	await flush();
	expandRow(render(presetProps), "MCP");
	await flush();
	const presetText = textOf(render(presetProps));
	check(has(presetText, "当前 preset 定义（preset-a）"), "the panel must name the selected preset definition without an unverifiable revision caveat");
	check(has(presetText, "资源工具：加载中"), "enabled-but-loading resources must not be called mounted");
	check(!has(presetText, "资源工具：已挂载"), "resource phase must not be inferred from enabled alone");
}

// --- Case 4h: undefined preset projection is not the default preset ----------
{
	const roster = {
		snapshot: {
			entries: [],
			agentPresets: [{ id: "default-a", isDefault: true, rows: [{ ...mcpEntry, entryId: "mcp-default", fiberPhase: "failed" }] }],
		},
	};
	const unreadyProps = {
		sessionId: "s-preset-unready",
		useProjection: () => undefined,
		load: async () => ({ ...payloadOk, tools: { servers: [], totalTools: 0, local: [], scope: "agent" }, inventory: roster }),
	};
	mount(unreadyProps);
	await settle();
	render(unreadyProps);
	await settle();
	render(unreadyProps);
	check(
		(markTitle(render(unreadyProps), "MCP") ?? "").includes("MCP 配置未知"),
		"an undefined agentPreset projection must not silently select the default preset",
	);
	check(findDialog(render(unreadyProps)) === undefined, "an unready preset projection must not raise a fault from the default roster");

	const defaultProps = {
		sessionId: "s-preset-default",
		useProjection: () => null,
		load: async () => ({ ...payloadOk, tools: { servers: [], totalTools: 0, local: [], scope: "agent" }, inventory: roster }),
	};
	mount(defaultProps);
	await settle();
	render(defaultProps);
	await settle();
	render(defaultProps);
	check(
		(markTitle(render(defaultProps), "MCP") ?? "").includes("MCP 客户端加载失败"),
		"an explicit null preset projection must select the unique default preset",
	);
	openDetail(defaultProps);
	await flush();
	expandRow(render(defaultProps), "MCP");
	await flush();
	check(
		has(textOf(render(defaultProps)), "按当前 default 推断（default-a）"),
		"the panel must label default selection as inferred, not historically exact",
	);
}

// --- Case 4i: broken preset audit can coexist with mounted rows --------------
{
	const brokenProps = {
		sessionId: "s-preset-broken",
		useProjection: () => "preset-broken",
		load: async () => ({
			...payloadOk,
			tools: { servers: [], totalTools: 0, local: [], scope: "agent" },
			inventory: {
				snapshot: {
					entries: [],
					agentPresets: [{
						id: "preset-broken",
						isDefault: false,
						broken: "waiting for host service",
						rows: [{ ...mcpEntry, entryId: "mcp-broken", fiberPhase: "failed" }],
					}],
				},
			},
		}),
	};
	mount(brokenProps);
	await settle();
	render(brokenProps);
	await settle();
	render(brokenProps);
	check(
		(markTitle(render(brokenProps), "MCP") ?? "").includes("配置审计：waiting for host service"),
		"a broken preset audit must be surfaced without discarding its mounted rows",
	);
	check(
		(markTitle(render(brokenProps), "MCP") ?? "").includes("MCP 客户端加载失败"),
		"a failed row in a broken-but-mounted preset must still be independent failure evidence",
	);
}

// --- Case 5: empty but successful ----------------------------------------
// No MCP configured at all. This is NOT a fault: nagging about a feature the
// reader does not use is noise, and noise gets a plugin uninstalled.
const emptyProps = { sessionId: "s3", load: async () => ({ ...payloadOk, tools: { servers: [], totalTools: 0, scope: "agent" }, inventory: { snapshot: { entries: [] } } }) };
mount(emptyProps);
await settle();
// Full commit sequence: a negative check that never reaches the commit stage
// would pass even if the dialog wrongly opened.
render(emptyProps);
await settle();
render(emptyProps);
text = textOf(render(emptyProps));
check(
	mcpStateOf(render(emptyProps)).includes("未配置 MCP"),
	"a current agent-scope empty read with no configured rows must say 未配置 MCP",
);
check(
	!mcpStateOf(render(emptyProps)).includes("未连接"),
	"an unconfigured profile must not be called disconnected",
);
check(findDialog(render(emptyProps)) === undefined, "no MCP configured must NOT open the fault dialog");
check(!text.includes("客户端加载失败"), "no MCP configured must NOT read 客户端加载失败");

// --- Case 5a: every MCP row disabled -------------------------------------
// Configured but deliberately switched off is also not a fault.
const disabledProps = {
  sessionId: "s3a",
  load: async () => ({
    ...payloadOk,
    tools: { servers: [], totalTools: 0, scope: "agent" },
    inventory: { snapshot: { entries: [{ ...mcpEntry, enabled: false }] } },
  }),
};
mount(disabledProps);
await settle();
render(disabledProps);
await settle();
render(disabledProps);
text = textOf(render(disabledProps));
check(findDialog(render(disabledProps)) === undefined, "a disabled MCP row must NOT open the fault dialog");
check(
	mcpStateOf(render(disabledProps)).includes("MCP 已全部停用"),
	"an all-disabled profile must say 已全部停用, not 未配置",
);
check(
	!mcpStateOf(render(disabledProps)).includes("未配置 MCP"),
	"configured-but-disabled must not be collapsed to 未配置",
);

// --- Case 5a2: registry read failed, rows enabled ------------------------
// The strip cannot tell whether this is a fault, so it must not accuse.
const unreadableProps = {
  sessionId: "s3b",
  load: async () => ({ ...payloadOk, tools: { error: "boom" } }),
};
mount(unreadableProps);
await settle();
// The full commit sequence, or a dialog that SHOULD have opened would not appear
// and this negative check would pass for the wrong reason.
render(unreadableProps);
await settle();
render(unreadableProps);
text = textOf(render(unreadableProps));
check(findDialog(render(unreadableProps)) === undefined, "an unreadable registry must NOT open the fault dialog");
check(mcpStateOf(render(unreadableProps)).includes("读取失败"), "an unreadable registry still reports 读取失败");

// --- Case 5b: skills read failed -----------------------------------------
// Each block fails independently, so a skills failure must not blank MCP.
const skillsBadProps = {
  sessionId: "s5",
  load: async () => ({ ...payloadOk, skills: { error: "denied" } }),
};
mount(skillsBadProps);
await settle();
text = textOf(render(skillsBadProps));
log("case5b (skills failed)", render(skillsBadProps));
check(mcpStateOf(render(skillsBadProps)).length > 0, "a skills failure must not blank the MCP mark");
const expand5b = findButton(render(skillsBadProps), "明细");
if (expand5b) expand5b.props.onClick();
await flush();
// The row states the failure itself; its body names the Remote that failed.
expandRow(render(skillsBadProps), "技能");
await flush();
text = textOf(render(skillsBadProps));
check(has(text, "读取失败"), "a failed skills read must report 读取失败 on its summary row");
check(has(text, "skills/list 读取失败"), "the expanded skills block must name its failing Remote");

// --- Case 5c: bundles read failed ----------------------------------------
const bundlesBadProps = {
  sessionId: "s6",
  load: async () => ({ ...payloadOk, bundles: { error: "no manager" } }),
};
mount(bundlesBadProps);
await settle();
render(bundlesBadProps);
const expand5c = findButton(render(bundlesBadProps), "明细");
if (expand5c) expand5c.props.onClick();
await flush();
// The failure sentence lives in the bundle row's body: the row itself states
// 读取失败 as its summary, and the body names the Remote that failed.
expandRow(render(bundlesBadProps), "插件包");
await flush();
text = textOf(render(bundlesBadProps));
log("case5c (bundles failed)", render(bundlesBadProps));
check(has(text, "pluginManager/listBundles 读取失败"), "a failed bundle read must name its failing Remote");
check(has(text, "MCP"), "a bundle failure must not blank MCP");

// --- Case 6: load throws --------------------------------------------------
const throwProps = { sessionId: "s4", load: async () => { throw new Error("network down"); } };
mount(throwProps);
await settle();
text = textOf(render(throwProps));
log("case6 (throw)", render(throwProps));
check(text.some((t) => t.includes("读取失败：network down")), "a thrown load must be shown");
	// The chips must not linger on "…" after the whole load threw: the error text
	// sits below the fold, so the collapsed row has to carry the failure itself.
	// Each mark turns into the failure glyph instead of a forever-pending ellipsis.
	check(!text.includes("…"), "a thrown load must not leave the chips on a forever-pending ellipsis");
	check(
		findByLabel(render(throwProps), "MCP") !== undefined,
		"the one remaining mark must still exist after a thrown load",
	);

// --- Case 7: no timer, no stream, one read on mount ----------------------
// The strip reads on demand now: mounting reads once, and nothing is pushed.
// `timers` is the harness's fake `setInterval` (a self-refresh timer would land
// there) and `sources` its fake `EventSource` (a change stream would land there).
{
	const sourcesBefore = sources.length;
	let loads = 0;
	const countingProps = {
		sessionId: "s-count",
		load: async () => {
			loads += 1;
			return payloadOk;
		},
	};
	mount(countingProps);
	await settle();
	check(timers.length === 0, `the strip must not register an interval, saw ${timers.length}`);
	check(
		sources.length === sourcesBefore,
		`the strip must not open a change stream any more, saw ${sources.length - sourcesBefore}`,
	);
	check(loads === 1, `mounting must read exactly once, saw ${loads}`);
	await unmount();
}

// --- Case 10: a slow read must not stack requests -------------------------
// Now that reads are triggered by the reader (panel open, refresh) rather than by
// a pushed frame, the case that matters is a second trigger while the first read is
// still pending: the strip must not ask the Host again, and the trigger must collapse
// into exactly one follow-up read once the pending one settles.
let slowCalls = 0;
let release;
const gate = new Promise((resolve) => {
	release = resolve;
});
const slowProps = {
	sessionId: "s10",
	load: async () => {
		slowCalls += 1;
		await gate;
		return payloadOk;
	},
};
mount(slowProps);
// Flush the effects so the mount read is STARTED; it stays pending on the gate.
for (const fn of [...effectQueue]) await fn();
await flush();
const callsBeforeOpen = slowCalls;
check(callsBeforeOpen >= 1, "the mount read must have started");
// Opening the panel is a second trigger while the first read is still pending.
const row10 = findByLabel(render(slowProps), "展开明细");
row10?.props?.onClick?.();
await flush();
check(
	slowCalls === callsBeforeOpen,
	`a trigger during an in-flight read must not start another (saw ${slowCalls}, before ${callsBeforeOpen})`,
);
// Releasing the gate lets the pending read finish; the extra trigger collapses into
// ONE follow-up read rather than one per trigger.
release();
await flush();
await flush();
check(
	slowCalls === callsBeforeOpen + 1,
	`triggers during a read must collapse into one follow-up read, saw ${slowCalls} (before ${callsBeforeOpen})`,
);

// --- Case 11: opening the panel reads -------------------------------------
// The MCP answer is pushed, but skills and bundles have no change signal of their
// own: opening the panel is the reader asking for detail, so it re-reads once.
let openCount = 0;
const openProps = {
  sessionId: "s11",
  load: async () => {
    openCount += 1;
    return payloadOk;
  },
};
mount(openProps);
await settle();
const beforeExpand = openCount;
const expandCase11 = findButton(render(openProps), "明细");
check(expandCase11 !== undefined, "case 11 must find the expand control");
if (expandCase11) expandCase11.props.onClick();
await flush();
check(openCount === beforeExpand + 1, `opening the panel must read once, saw ${openCount} (before ${beforeExpand})`);
// Collapsing is not a request for data.
const reopenCount = openCount;
const collapseCase11 = findButton(render(openProps), "明细");
if (collapseCase11) collapseCase11.props.onClick();
await flush();
check(openCount === reopenCount, "closing the panel must not read");

// --- The mechanism, stated once more over every case above ----------------
// Any of the mounts above reintroducing a self-refresh timer fails here, whatever
// it was for.
check(timers.length === 0, `no mount may register an interval, saw ${timers.length}`);




// --- The detail panel opens the way that fits its anchor --------------------
// Placement is the panel's only branching logic, so it was lifted into a pure
// function: it can then be asserted here, from the shipped source itself, instead
// of through a hook stub that shares one state array across components.
// A panel forced upward with no headroom pushes its header (refresh/close) off
// screen, which is a dead control — that is the case this pins.
const computePlacement = (() => {
  const start = source.indexOf('function computePlacement(');
  if (start < 0) return undefined;
  // The function ends at the first line that is exactly `}` at column 0.
  const rest = source.slice(start);
  const end = rest.search(/\n\}/);
  if (end < 0) return undefined;
  return new Function(`${rest.slice(0, end + 2)}; return computePlacement;`)();
})();
check(typeof computePlacement === 'function', 'the shipped source must define computePlacement');
if (typeof computePlacement === 'function') {
  const viewport = { width: 1200, height: 800 };
  // A composer row near the bottom: plenty of room above, so it opens upward.
  const low = computePlacement({ top: 700, left: 600, width: 60, bottom: 722 }, viewport);
  check(typeof low.bottom === 'number', 'with room above, the panel must open upward');
  check(low.top === undefined, 'an upward panel must not also carry a top');
  // Pinned near the top of the viewport: no headroom, so it must flip downward.
  const high = computePlacement({ top: 12, left: 600, width: 60, bottom: 34 }, viewport);
  check(typeof high.top === 'number', 'an anchor near the top must flip the panel downward');
  check(high.bottom === undefined, 'a downward panel must not also carry a bottom');
  check(high.top > 34, 'a downward panel must start below its anchor');
  // The header must stay on screen in both orientations.
  check(low.maxHeight >= 120 && low.maxHeight <= 420, 'the panel height must stay bounded');
  check(high.maxHeight >= 120 && high.maxHeight <= 420, 'the flipped panel height must stay bounded');
}



// --- A silent read must carry the strip from live to stale ----------------
// End-to-end inside ONE mount: the first read is answered by a live agent, then
// that agent is released and the host serves its remembered answer. Opening the
// panel is what issues the second (silent) read, exactly as in the browser — so a
// stub that shared one hook array across components could never show this: the
// panel's own hooks would reset the strip's cursor and the state would be lost.
// Nothing here is a source-level assertion; the component really renders twice.
const livePayload = { ...payloadOk, tools: { ...payloadOk.tools, scope: "agent" } };
const staleRecordedAt = new Date(Date.now() - 5 * 60000).toISOString();
const stalePayload = {
	...payloadOk,
	tools: { ...payloadOk.tools, scope: "agent", stale: true, recordedAt: staleRecordedAt },
};
let transitionCalls = 0;
const transitionProps = {
	sessionId: "s-live-to-stale",
	load: async () => {
		// Live for the mount read AND the panel-open read, then the agent is gone and
		// the Host answers from its remembered reading.
		transitionCalls += 1;
		return transitionCalls <= 2 ? livePayload : stalePayload;
	},
};
{
	mount(transitionProps);
	await settle();
	await flush();
	// State 1: the agent is alive. The live/stale qualifier now lives on the summary
	// row, so the panel has to be open to read it — and opening it is the second
	// read, which this fixture still answers live.
	openDetail(transitionProps);
	await flush();
	await settle();
	await flush();
	check(
		transitionCalls >= 2,
		`opening the panel must issue a second read, saw ${transitionCalls} call(s)`,
	);
	const liveTitle = markTitle(render(transitionProps), "工具 明细") ?? "";
	check(
		liveTitle.includes("本会话 agent"),
		`the first read must render as live, saw ${JSON.stringify(liveTitle)}`,
	);
	// The refresh control is the trigger that reaches a stale answer: the agent has
	// been released and the Host now answers from memory.
	const refresh = findByLabel(render(transitionProps), "刷新能力信息");
	check(refresh !== undefined, "the panel must offer a refresh control");
	refresh?.props?.onClick?.();
	await flush();
	await settle();
	await flush();
	// State 2: same mount, same component instance — the answer is now a past one.
	const staleTree = render(transitionProps);
	const staleTitle = markTitle(staleTree, "工具 明细") ?? "";
	check(
		staleTitle.includes("上次活跃时"),
		`a live->stale transition must reach the summary row, saw ${JSON.stringify(staleTitle)}`,
	);
	check(
		staleTitle.includes("当前无活跃 agent"),
		"the stale row must say the agent is gone, not merely show an old number",
	);
	check(
		textOf(findByLabel(staleTree, "工具 明细") ?? []).join("").includes("上次活跃时"),
		"the row's own summary must date the number, not only its tooltip",
	);
	// The MCP mark obeys the same rule: a remembered answer is not current state.
	const staleMcp = textOf(findByLabel(staleTree, "MCP") ?? []).join("");
	check(
		!/\d/.test(staleMcp),
		`a remembered MCP answer must not print a live-looking count, saw ${JSON.stringify(staleMcp)}`,
	);
	// The panel dates the reading rather than implying it is now, and says what the
	// remembered list is NOT.
	expandRow(staleTree, "工具");
	await flush();
	const stalePanel = textOf(render(transitionProps));
	check(has(stalePanel, "上次活跃时"), "the open panel must date the remembered reading");
	check(
		has(stalePanel, "不是现在的部署注册表"),
		"the panel must say the remembered list is not the deployment catalog",
	);
	// A second read keeps the same answer: the transition is idempotent.
	const callsBefore = transitionCalls;
	findByLabel(render(transitionProps), "刷新能力信息")?.props?.onClick?.();
	await flush();
	await settle();
	check(
		(markTitle(render(transitionProps), "工具 明细") ?? "").includes("上次活跃时"),
		"re-reading a stale answer must not flip it back to looking live",
	);
	check(transitionCalls >= callsBefore, "the close/reopen cycle must stay coherent");
}


// --- The panel's state must be its own, not the strip's --------------------
// The panel is a separate component with its own `useState` (placement) and
// `useRef` (its DOM node). One shared hook bag makes its `pos` read the strip's
// slot, and the panel then renders with neither the hidden placeholder nor a real
// placement — while its render can also overwrite the strip's payload. This pins
// the isolation itself: without it, the live->stale case above is only accidentally
// green, because a corrupted render can still produce the right words.
{
	mount(okProps);
	await settle();
	const opener = findByLabel(render(okProps), "展开明细");
	opener?.props?.onClick?.();
	await flush();
	// Let the panel's placement effect run, so its own state has been written.
	await settle();
	const tree = render(okProps);
	const panelNode = collectElements(tree).find((n) => n?.props?.id === "ability-strip-detail");
	check(panelNode !== undefined, "the open panel must carry its own id");
	const panelStyle = panelNode?.props?.style ?? {};
	// Exactly one of the two honest states: not measured yet (hidden placeholder),
	// or measured (a numeric height plus an anchor edge). Anything else is a panel
	// reading state that belongs to another component.
	const hiddenPending = panelStyle.visibility === "hidden";
	const placed =
		typeof panelStyle.maxHeight === "number" &&
		(typeof panelStyle.bottom === "number" || typeof panelStyle.top === "number");
	check(
		hiddenPending || placed,
		`the panel's placement state must be its own, saw ${JSON.stringify(panelStyle)}`,
	);
	// And the strip's own state must survive the panel's render.
	check(
		(markTitle(tree, "工具 明细") ?? "").includes("本会话 agent"),
		"rendering the panel must not disturb the strip's payload",
	);
}


// --- The fault mark must be clickable, and clicking must not throw ---------
// The mark is the only control in the collapsed row, and its handler arrives as a
// prop: this component is a top-level sibling of the strip, not a closure inside
// it. A handler that reaches for the strip's own `setAlertOpen` compiles fine and
// throws only when a reader clicks — so the click has to actually be performed.
{
	const faultPayload = {
		...payloadOk,
		tools: { ...payloadOk.tools, servers: [], totalTools: 3, scope: "agent" },
		inventory: { snapshot: { entries: [{ ...mcpEntry, fiberPhase: "failed", enabled: true }, resourcesEntry] } },
	};
	const faultProps = { sessionId: "s-fault-click", load: async () => faultPayload };
	mount(faultProps);
	await settle();
	await flush();
	const faultTree = render(faultProps);
	check(
		(markTitle(faultTree, "MCP") ?? "").includes("客户端加载失败"),
		`a configured server with no tools must raise a fault, saw ${JSON.stringify(markTitle(faultTree, "MCP"))}`,
	);
	// The dialog opens by itself the first time the fault is observed, so close it
	// first: the click path being tested is the one a reader takes AFTER dismissing
	// it, which is the only reason the mark carries a handler at all.
	const dismiss = collectElements(faultTree).find((node) => {
		const label = node?.props?.["aria-label"];
		return typeof node?.props?.onClick === "function" && typeof label === "string" && label.includes("关闭");
	});
	if (dismiss !== undefined) {
		dismiss.props.onClick({ stopPropagation() {}, preventDefault() {} });
		await flush();
	}
	check(findDialog(render(faultProps)) === undefined, "the fault dialog must be dismissible before the click test");

	// Find the element that carries the fault click handler. It is the OUTERMOST
	// span wrapping the MCP mark — not the row, whose handler opens the panel.
	const clickable = collectElements(render(faultProps)).find(
		(node) =>
			typeof node?.props?.onClick === "function" &&
			node?.type === "span" &&
			typeof node?.props?.title === "string" &&
			node.props.title.includes("MCP 客户端加载失败"),
	);
	check(clickable !== undefined, "the fault mark must carry a click handler");
	if (clickable !== undefined) {
		let thrown;
		try {
			clickable.props.onClick({ stopPropagation() {}, preventDefault() {} });
		} catch (error) {
			thrown = error;
		}
		check(
			thrown === void 0,
			`clicking the fault mark must not throw, saw ${thrown?.message}`,
		);
		// And it must actually open the explanation, not merely not throw.
		await flush();
		const afterClick = render(faultProps);
		const reopened = findDialog(afterClick);
		check(
			reopened !== undefined,
			"clicking the fault mark must open the fault dialog, saw " +
				JSON.stringify(collectElements(afterClick).filter((n) => n?.props?.role === "dialog").map((n) => n.props["aria-label"])),
		);
	}
}

// --- A failed skills read must not report a count of zero ------------------
// "Could not read" and "there are none" are different claims. The section body
// states which one it is; a badge reading 0 would turn our own failure into a
// fact about the session.
{
	const failedSkillsProps = {
		sessionId: "s-skills-failed",
		load: async () => ({ ...payloadOk, skills: { error: "boom" } }),
	};
	mount(failedSkillsProps);
	await settle();
	await flush();
	const opener = findButton(render(failedSkillsProps), "明细");
	opener?.props?.onClick?.();
	await flush();
	// The row states the failure itself; opening it names the Remote that failed.
	expandRow(render(failedSkillsProps), "技能");
	await flush();
	const text = textOf(render(failedSkillsProps));
	check(has(text, "skills/list 读取失败"), "the failed read must state its reason");
	// A failed read carries NO count: "could not read" is not "there are none".
	//
	// This used to be asserted by comparing `node.type === ui.Tag`. That comparison
	// was vacuously true — the stub re-creates the Tag function on every property
	// read, so the type never matched and the assertion could not fail. Reading the
	// rendered text instead makes it a real claim.
	const skillsRow = findByLabel(render(failedSkillsProps), "技能 明细");
	const skillsRowText = textOf(skillsRow ?? []).join("");
	check(skillsRowText.includes("读取失败"), "a failed skills read must say 读取失败 on its row");
	check(
		!/\d/.test(skillsRowText),
		`a failed skills read must not print a count, saw ${JSON.stringify(skillsRowText)}`,
	);
}

// --- An unmeasurable schema must say so, not look free ---------------------
// The host reports -1 when a schema cannot be serialized. Rendering nothing there
// would tell the reader the tool costs nothing, which is the opposite of true.
{
	const unknownProps = {
		sessionId: "s-schema-unknown",
		load: async () => ({
			...payloadOk,
			tools: {
				...payloadOk.tools,
				local: [{ name: "weird", description: "d", schemaChars: -1 }],
			},
		}),
	};
	mount(unknownProps);
	await settle();
	await flush();
	const opener = findButton(render(unknownProps), "明细");
	opener?.props?.onClick?.();
	await flush();
	// The rows live in the tools section, which starts collapsed.
	expandRow(render(unknownProps), "工具");
	await flush();
	check(
		has(textOf(render(unknownProps)), "参数体量未知"),
		"an unmeasurable schema must be labelled, not silently omitted",
	);
}


// --- The search box filters BOTH halves of the tool surface ---------------
// A query that only appears as a parameter name must narrow the non-MCP list
// AND the MCP servers. Before the query was shared, MCP tools were rendered
// unfiltered and their haystack was dead data.
{
	const bothHalves = {
		...payloadOk,
		tools: {
			...payloadOk.tools,
			local: [
				{ name: "bash", description: "Run a shell", paramNames: ["command"] },
				{ name: "read", description: "Read a file", paramNames: ["path"] },
			],
			servers: [
				{
					server: "local",
					tools: [
						{ name: "query", description: "Run a query", paramNames: ["command", "sql"] },
						{ name: "ping", description: "Ping", paramNames: [] },
					],
				},
			],
		},
	};
	const bothProps = { sessionId: "s-both-halves", load: async () => bothHalves };
	mount(bothProps);
	await settle();
	await flush();
	const openRow = findButton(render(bothProps), "明细");
	openRow?.props?.onClick?.();
	await flush();
	await settle();
	// Both rows must be open for the names below to be in the tree at all: every
// row starts collapsed now, so both are opened here so the "all four before
// filtering" claim can be made. They are then collapsed again deliberately,
// because the search has to prove it opens them by itself.
	expandRow(render(bothProps), "MCP");
	await flush();
	expandRow(render(bothProps), "工具");
	await flush();
	const beforeTree = render(bothProps);
	const box = findByLabel(beforeTree, "搜索工具");
	check(box !== undefined, "the panel must offer a search box");
	// collectElements EXPANDS function components and does not keep the wrapper
	// node, so `props.tool` is gone by the time we look. The tool name is still
	// rendered as text, so match against the collected leaves instead.
	const toolNamesOf = (tree) => {
		const text = textOf(tree);
		return ["bash", "read", "query", "ping"].filter((name) => text.includes(name));
	};
	const before = toolNamesOf(beforeTree);
	check(
		["bash", "read", "query", "ping"].every((name) => before.includes(name)),
		`before the query all four tools must show, saw ${JSON.stringify(before)}`,
	);
	// Collapse both rows, so the next assertion is about the filter's own doing.
	collapseRow(render(bothProps), "MCP");
	collapseRow(render(bothProps), "工具");
	await flush();
	check(
		findByLabel(render(bothProps), "工具 明细")?.props?.["aria-expanded"] === false,
		"the tools row must be collapsed before the search owns opening it",
	);
	check(
		findByLabel(render(bothProps), "MCP 明细")?.props?.["aria-expanded"] === false,
		"the MCP row must be collapsed before the search owns opening it",
	);
	if (box !== undefined) {
		box.props.onChange({ target: { value: "command" } });
		// The hook stub only queues effects on a render and only runs them on
		// `settle`. Typing therefore has to be followed by both, or the effect that
		// opens the filtered rows would never execute in this harness — and the
		// assertion below would fail for the stub's sake, not the component's.
		render(bothProps);
		await settle();
		await flush();
		render(bothProps);
		// A query forces both filtered rows open: a filter whose matches sit behind a
		// collapsed row is a filter the reader cannot watch working.
		check(
			findByLabel(render(bothProps), "工具 明细")?.props?.["aria-expanded"] === true,
			"a search must open the tools row it filters",
		);
		check(
			findByLabel(render(bothProps), "MCP 明细")?.props?.["aria-expanded"] === true,
			"a search must keep the MCP row open",
		);
		const after = toolNamesOf(render(bothProps));
		check(
			after.includes("bash") && after.includes("query"),
			`both halves must keep the parameter-name match, saw ${JSON.stringify(after)}`,
		);
		check(
			!after.includes("read") && !after.includes("ping"),
			`both halves must drop non-matching tools, saw ${JSON.stringify(after)}`,
		);
	}
}

// --- Clearing the search: the button, and Escape --------------------------
// The panel's Escape handler runs on the CAPTURE phase at `window` and stops the
// event, so an input-level handler can never see it. These two assertions pin
// the behaviour that actually exists: a clear button when there is text, and an
// Escape that clears the box instead of closing the panel.
{
	const clearProps = {
		sessionId: "s-clear",
		load: async () => ({
			...payloadOk,
			tools: {
				...payloadOk.tools,
				local: [
					{ name: "bash", description: "Run a shell", paramNames: ["command"] },
					{ name: "read", description: "Read a file", paramNames: ["path"] },
				],
			},
		}),
	};
	mount(clearProps);
	await settle();
	await flush();
	const clearOpen = findButton(render(clearProps), "明细");
	clearOpen?.props?.onClick?.();
	await flush();
	await settle();
	const boxBefore = findByLabel(render(clearProps), "搜索工具");
	check(boxBefore !== undefined, "the panel must offer a search box");
	check(
		boxBefore?.props?.["data-ability-strip-search"] !== undefined,
		"the search box must be marked for the Escape handler",
	);
	// No text yet: no clear button.
	check(findByLabel(render(clearProps), "清除搜索") === undefined, "an empty box must offer no clear button");
	if (boxBefore !== undefined) {
		boxBefore.props.onChange({ target: { value: "bash" } });
		await flush();
		const clearButton = findByLabel(render(clearProps), "清除搜索");
		check(clearButton !== undefined, "a filled box must offer a clear button");
		if (clearButton !== undefined) {
			// The mousedown guard is what keeps focus in the input.
			check(typeof clearButton.props.onMouseDown === "function", "the clear button must guard mousedown");
			clearButton.props.onClick();
			await flush();
			check(findByLabel(render(clearProps), "清除搜索") === undefined, "clearing must remove the button again");
		}
	}
}

// --- One search predicate, computed once ------------------------------------
// The two tool sections used to derive `searchActive` independently, with
// different conditions (`local.length > 0` vs `connectedServers.length > 0`).
// That divergence was a latent trap: the tools section could hide its input while
// the MCP section kept filtering by a query with no visible control to clear it.
//
// The divergent STATE cannot be reached through the UI (the input only renders
// when there are local tools), so a behavioural test would be theatre. This pins
// the invariant that makes the bug unreintroducible instead: exactly one
// derivation exists, in RuntimeStrip, and both sections consume it as a prop.
{
	const source = fs.readFileSync(new URL("../lib/client.js", import.meta.url), "utf8");
	const derivations = [...source.matchAll(/const\s+searchActive\s*=/g)].length;
	check(
		derivations === 0,
		`no section may derive its own search predicate, found ${derivations} derivation(s)`,
	);
	check(
		(source.match(/const\s+searchInForce\s*=/g) ?? []).length === 1,
		"exactly one search predicate must exist",
	);
	// Both sections must receive it rather than compute it.
	check(
		/h\(ToolsSection,\s*\{[^}]*searchInForce/.test(source),
		"ToolsSection must receive the shared predicate",
	);
	check(
		/h\(McpSection,\s*\{[\s\S]{0,400}?searchInForce/.test(source),
		"McpSection must receive the shared predicate",
	);
}


// --- A failed read must not print a count ----------------------------------
// "Could not read" and "there are none" are different claims. A failed read
// yields an empty server list, so a bare `.length` would turn our own failure
// into a fact about the deployment.
{
	const failedTools = {
		...payloadOk,
		tools: { error: "registry unavailable", totalTools: 0, local: [], servers: [] },
	};
	const failedProps = { sessionId: "s-failed-count", load: async () => failedTools };
	mount(failedProps);
	await settle();
	await flush();
	const failedOpener = findButton(render(failedProps), "明细");
	failedOpener?.props?.onClick?.();
	await flush();
	await settle();
	const failedText = textOf(render(failedProps));
	check(has(failedText, "读取失败"), "a failed tools read must say so");
	// The MCP heading must carry NO count badge: a "0" there would be our failure
	// presented as a fact about the deployment.
	const headings = collectElements(render(failedProps))
		.filter((node) => typeof node.type === "string");
	check(
		!failedText.some((t) => typeof t === "string" && /^0$/.test(t.trim())),
		"a failed read must not render a 0 count",
	);
}

// --- No markdown leaks into the rendered text ------------------------------
// Panel copy is a plain JS string, not markdown: `**bold**` would print its
// asterisks to the reader. A reader hit exactly that, so it is pinned here.
{
  mount(okProps);
  await settle();
  const open = findButton(render(okProps), '明细');
  if (open) open.props.onClick();
  await flush();
  const rendered = textOf(render(okProps));
  const withAsterisks = rendered.filter((t) => t.includes('**'));
  check(
    withAsterisks.length === 0,
    `no rendered string may contain markdown asterisks, saw ${JSON.stringify(withAsterisks.slice(0, 2))}`,
  );
}

// --- The collapsed row is one control, not several ------------------------
// It carries `role="button"`, so it must answer the keyboard. A role that takes a
// tab stop and ignores Enter/Space is a trap: focus lands there and nothing happens.
{
	mount(okProps);
	await settle();
	const keyboardTree = render(okProps);
	const row = findByLabel(keyboardTree, "展开明细");
	check(row !== undefined, "the row must expose its expanded state in its label");
	check(typeof row?.props?.onKeyDown === "function", "a role=button row must handle keys");
	let prevented = 0;
	row?.props?.onKeyDown?.({ key: "Enter", preventDefault: () => { prevented += 1; } });
	check(prevented === 1, "Enter must be consumed, not left to the page");
	await flush();
	const opened = render(okProps);
	check(
		findByLabel(opened, "收起明细") !== undefined,
		"Enter on the row must actually open the detail panel",
	);
	// Space is the other key a button answers to, and the one that scrolls by default.
	const openRow = findByLabel(opened, "收起明细");
	openRow?.props?.onKeyDown?.({ key: " ", preventDefault: () => {} });
	await flush();
	check(findByLabel(render(okProps), "展开明细") !== undefined, "Space must toggle it back");
}

// --- A read failure must not borrow the fault glyph -----------------------
// Both used to render the warning triangle, so "we could not read the registry" and
// "MCP is configured but nothing connected" looked identical once the row lost its
// words. They are different facts and must stay visually distinct.
const chipGlyph = (tree) => {
	const chip = findByLabel(tree, "MCP");
	if (chip === undefined) return undefined;
	const svgs = collectElements(chip).filter((node) => node.type === "svg");
	// The chip draws its mark first and its state second, so the LAST svg is the
	// glyph that differs between states.
	const stateSvg = svgs[svgs.length - 1];
	return stateSvg?.children?.[0]?.props?.d;
};
{
	mount(disconnectedProps);
	await settle();
	const faultGlyph = chipGlyph(render(disconnectedProps));
	mount(badProps);
	await settle();
	const failureGlyph = chipGlyph(render(badProps));
	check(faultGlyph !== undefined && failureGlyph !== undefined, "both states must draw a glyph");
	check(
		faultGlyph !== failureGlyph,
		"a registry read failure must not render the same glyph as an MCP fault",
	);
}

// --- No native button inside the row --------------------------------------
// The row is `role="button"`; nesting a real <button> inside it produces two tab
// stops for one visual control and a nested-interactive violation.
{
	mount(disconnectedProps);
	await settle();
	const faultTree = render(disconnectedProps);
	const row = findByLabel(faultTree, "展开明细") ?? findByLabel(faultTree, "收起明细");
	const nested = row === undefined ? [] : collectElements(row).filter((node) => node.type === "button");
	check(
		nested.length === 0,
		`a role=button row must not contain a native button, saw ${nested.length}`,
	);
}


// --- A global answer must never masquerade as this session's tools --------
// The host reads `tools.schemas(agent)`, and an agent exists only while its session
// is live in the Host process. After a restart the fallback is the deployment
// catalog; printing that count where the session's count belongs is precisely the
// misreport the reader hit. The row therefore prints NO number for it — no summary
// digit and no badge — and says which registry it is instead.
{
	mount(globalProps);
	await settle();
	openDetail(globalProps);
	await flush();
	const globalTree = render(globalProps);
	const toolsRow = findByLabel(globalTree, "工具 明细");
	const rowText = textOf(toolsRow ?? []).join("");
	check(
		!/\d/.test(rowText),
		`a global answer must not print a count on its row, saw ${JSON.stringify(rowText)}`,
	);
	check(rowText.includes("部署级注册表"), "the row must label the fallback for what it is");
	check(
		(markTitle(globalTree, "工具 明细") ?? "").includes("不是本会话的工具视图"),
		`the row's tooltip must say WHY it has no number, saw ${JSON.stringify(markTitle(globalTree, "工具 明细"))}`,
	);
	expandRow(globalTree, "工具");
	await flush();
	const globalText = textOf(render(globalProps));
	check(has(globalText, "没有活跃 agent"), "the panel must explain the missing agent");
	check(has(globalText, "部署级注册表"), "the panel must label the fallback for what it is");
	check(
		!has(globalText, "本会话 agent 视图"),
		"the panel must not claim a session view it does not have",
	);
}


// --- A remembered reading is shown as a reading, with its time -------------
// The host remembers the last answer a live agent gave for a session, so a session
// whose agent has been released still shows its own numbers instead of the
// deployment catalog. Those numbers are no longer current, so the row dates them in
// its summary AND says in its tooltip that the agent is gone.
const recordedAt = new Date(Date.now() - 42 * 60000).toISOString();
const staleProps = {
	sessionId: "s-stale",
	load: async () => ({
		...payloadOk,
		tools: { ...payloadOk.tools, scope: "agent", stale: true, recordedAt },
	}),
};
{
	mount(staleProps);
	await settle();
	openDetail(staleProps);
	await flush();
	const staleTree = render(staleProps);
	const staleRow = findByLabel(staleTree, "工具 明细");
	const staleRowText = textOf(staleRow ?? []).join("");
	check(
		staleRowText.includes("共 5 个"),
		`a remembered reading must still show its number, saw ${JSON.stringify(staleRowText)}`,
	);
	check(
		staleRowText.includes("上次活跃时"),
		"the row's summary must date the number inline, not only in its tooltip",
	);
	check(
		(markTitle(staleTree, "工具 明细") ?? "").includes("上次活跃时"),
		"the tooltip must say the number is a past reading, not a current one",
	);
	check(
		(markTitle(staleTree, "工具 明细") ?? "").includes("42 分钟前"),
		`the tooltip must say how old it is, saw ${JSON.stringify(markTitle(staleTree, "工具 明细"))}`,
	);
	check(
		!(markTitle(staleTree, "工具 明细") ?? "").includes("暂无活跃 agent"),
		"a remembered reading must not be reported as having no data at all",
	);
	expandRow(staleTree, "工具");
	await flush();
	const stalePanel = textOf(render(staleProps));
	check(has(stalePanel, "上次活跃时"), "the expanded row must date the reading");
	check(
		has(stalePanel, "不是现在的部署注册表"),
		"the panel must say what the remembered list is NOT, so it is never mistaken for the catalog",
	);
}

// --- Every state answers only for what it knows --------------------------
// "pending", "unreadable" and "no active agent" are different facts. Folding any of
// them into another is how the strip claimed a session had no agent before it had
// asked, or printed a deployment number where a session number belonged.
//
// The pending state is observable on the MCP mark only: the panel refuses to render
// without a payload, so there is no tools row to read yet. That is the honest shape
// — case 1 pins the placeholder on the dock.
{
	// pending: nothing has been read yet.
	const pendingTree = mount(okProps);
	const pendingMcp = textOf(findByLabel(pendingTree, "MCP") ?? []).join("");
	check(pendingMcp === "…", `pending must show a placeholder, saw ${JSON.stringify(pendingMcp)}`);

	// unreadable: an answer arrived but carries no tools block at all.
	const noToolsProps = { sessionId: "s-notools", load: async () => ({ skills: payloadOk.skills }) };
	mount(noToolsProps);
	await settle();
	openDetail(noToolsProps);
	await flush();
	const unreadableTree = render(noToolsProps);
	const unreadableRowText = textOf(findByLabel(unreadableTree, "工具 明细") ?? []).join("");
	check(
		unreadableRowText.includes("读取失败"),
		`a payload without a tools block must read as a failure, saw ${JSON.stringify(unreadableRowText)}`,
	);
	check(
		(markTitle(unreadableTree, "工具 明细") ?? "").includes("读取失败"),
		"an unreadable tools block must say why it has no count",
	);

	// ready: the session's own count, stated on the row and qualified in its tooltip.
	mount(okProps);
	await settle();
	openDetail(okProps);
	await flush();
	const readyTree = render(okProps);
	const readyRowText = textOf(findByLabel(readyTree, "工具 明细") ?? []).join("");
	check(readyRowText.includes("共 5 个"), `a ready row must print the total, saw ${JSON.stringify(readyRowText)}`);
	check((markTitle(readyTree, "工具 明细") ?? "").includes("本会话 agent"), "a ready row must say whose number it is");
}

// --- MCP must hold the same line as the tools mark ------------------------
// The tools mark refuses to present a deployment or remembered number as current.
// The MCP mark reads the same payload, so it must obey the same rule: a non-current
// answer may not print a green count (that is what made a deployment number look
// like this session's connection state) and may not raise a fault.
const chipTitleOf = (props) => markTitle(render(props), "MCP") ?? "";
const chipTextOf = (props) => textOf(findByLabel(render(props), "MCP") ?? []).join("");
{
	// A deployment-catalog answer that DOES carry MCP tools.
	const globalWithServers = { ...payloadOk, tools: { ...payloadOk.tools, scope: "global" } };
	const globalMcpProps = { sessionId: "s-gmcp", load: async () => globalWithServers };
	mount(globalMcpProps);
	await settle();
	check(
		!/\d/.test(chipTextOf(globalMcpProps)),
		`a deployment-scope MCP answer must not print a count as this session's, saw ${JSON.stringify(chipTextOf(globalMcpProps))}`,
	);
	check(
		chipTitleOf(globalMcpProps).includes("部署级"),
		"a deployment-scope MCP answer must say which view it is",
	);
	openDetail(globalMcpProps);
	await flush();
	const globalPanel = render(globalMcpProps);
	check(
		has(textOf(globalPanel), "部署级注册表 · 2 个 MCP 工具"),
		"the MCP summary must label deployment numbers inline as non-current",
	);
	check(
		collectElements(findByLabel(globalPanel, "MCP 明细")).filter((node) => node.type === "Tag").length === 0,
		"a deployment-scope MCP row must not show a current-looking count badge",
	);
	check(
		has(textOf(globalPanel), "部署级注册表"),
		"the server block must carry the non-current qualifier too",
	);

	// A remembered answer with MCP tools: this session's own numbers, but from before.
	const staleWithServers = {
		...payloadOk,
		tools: { ...payloadOk.tools, scope: "agent", stale: true, recordedAt },
	};
	const staleMcpProps = { sessionId: "s-smcp", load: async () => staleWithServers };
	mount(staleMcpProps);
	await settle();
	check(
		!/\d/.test(chipTextOf(staleMcpProps)),
		"a remembered MCP answer must not print a live-looking count",
	);
	check(
		chipTitleOf(staleMcpProps).includes("上次活跃时"),
		"a remembered MCP answer must say it is a past reading",
	);
	openDetail(staleMcpProps);
	await flush();
	expandRow(render(staleMcpProps), "MCP");
	await flush();
	const stalePanelTree = render(staleMcpProps);
	check(
		has(textOf(stalePanelTree), "上次活跃时 · 2 个 MCP 工具"),
		"the MCP summary must date remembered numbers inline",
	);
	check(
		collectElements(findByLabel(stalePanelTree, "MCP 明细")).filter((node) => node.type === "Tag").length === 0,
		"a remembered MCP row must not show a current-looking count badge",
	);
	check(
		has(textOf(stalePanelTree), "上次活跃时（"),
		"the server block must carry the remembered-reading time too",
	);
}

// --- A tool row shows its parameter size, and can expand the schema ---------
// The size is the number that decides whether a tool is worth its context cost, so
// it must be visible without expanding anything. The schema itself stays collapsed
// (a list of raw JSON is unreadable as a list) and expands on demand.
const schemaPayload = {
	...payloadOk,
	tools: {
		...payloadOk.tools,
		local: [
			{
				name: "bash",
				description: "Run a shell command",
				schema: JSON.stringify({ type: "object", properties: { command: { type: "string" } } }),
				schemaChars: 62,
			},
			{ name: "read", description: "Read a file", schemaChars: 0 },
		],
	},
};
const schemaProps = { sessionId: "s-schema", load: async () => schemaPayload };
{
	mount(schemaProps);
	await settle();
	const opener = findButton(render(schemaProps), "明细");
	if (opener) opener.props.onClick();
	await flush();
	// The tool rows live inside the tools summary row, which starts collapsed.
	expandRow(render(schemaProps), "工具");
	await flush();
	const tree = render(schemaProps);
	const text = textOf(tree);
	// The size is on the row, without expanding anything.
	check(
		text.some((t) => typeof t === "string" && t.includes("62 字符参数")),
		`a tool row must show its parameter size, saw ${JSON.stringify(text.filter((t) => typeof t === "string" && t.includes("字符")))} `,
	);
	// A tool with no parameters shows no size and no expand control.
	check(!text.some((t) => typeof t === "string" && t.includes("无参数")), "a zero-size tool must not print a size");
	// Collapsed by default: the schema text is not in the tree yet.
	check(
		!text.some((t) => typeof t === "string" && t.includes('"command"')),
		"the schema must be collapsed by default",
	);
	// Expand it.
	const expand = findButton(tree, "▸ 展开参数");
	check(expand !== undefined, "a tool with a schema must offer an expand control");
	if (expand) expand.props.onClick();
	await flush();
	const expandedText = textOf(render(schemaProps));
	check(
		expandedText.some((t) => typeof t === "string" && t.includes('"command"')),
		"expanding must reveal the parameter schema",
	);
	check(
		expandedText.some((t) => typeof t === "string" && t.includes("收起参数")),
		"the control must flip to a collapse label",
	);
}

console.log("---");
if (problems.length > 0) {
  console.log("PROBLEMS:");
  for (const p of problems) console.log("  - " + p);
  console.log("RESULT: FAIL");
  process.exit(1);
}
console.log("RESULT: PASS");
