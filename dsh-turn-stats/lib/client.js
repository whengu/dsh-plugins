/**
 * dsh-turn-stats — browser half.
 *
 * Replaces the two composer statistics pills in place, so the same two slots
 * keep their exact position and show the last few settled calls' averages
 * instead of the whole session's: time to first token and decode speed in one
 * pill, cache hit in the other. The replacement is the framework's own
 * shadowing mechanism, not a DOM patch: `conversation.composer.dock` is a list
 * slot whose cell key is `options.id`, and an entry that reuses a shipped id joins THAT
 * cell. The renderer lays a list slot out with `[...rows].sort((a, b) => a.order - b.order)`
 * (`dsh-client-ui-renderer/lib/client.js`) — `priority` is NOT in that comparator,
 * it only decides which entry wins one cell — so two things follow, both read from
 * the runtime rather than assumed:
 *
 *   1. same id + same priority throws at registration
 *      (`list slot "…" already has an entry with id "…"`), and an installed
 *      Client module is NOT auto-assigned a negative priority — only
 *      dynamically registered definitions are. The host's two pills sit at
 *      priority 0, so `priority: -1` is load-bearing: without it this plugin
 *      fails to activate, and with it the winner is ours while `order` 0 and 1
 *      keep the pills in the same order and the same place.
 *   2. returning `null` is not an abdication. Abdication happens when a
 *      component throws, and only then does a cell fall back to the entry it
 *      shadowed. A silent fallback would look like "installed but nothing
 *      changed", so the pills stay honest: no figures, no pill.
 *
 * The dialog that changes the averaging window hangs off the speed pill rather
 * than off a mark of its own: the reader asked for the window to be switchable on
 * the page, then said the status bar has no room for another element, so no cell
 * was added. `Pill` renders its inner element as a `<button type="button">` with
 * `aria-haspopup` / `aria-expanded` when handed a trigger — the shipped stats pill
 * does exactly this in its detailed mode (`StatsPills` module: anchor span → button
 * with the same `.pill` class), so the markup is the host's own, not an invention.
 * The window's own value is therefore only visible inside the dialog; what the
 * figure's sample size is stays stated where the figure is, because a figure whose
 * sample size is invisible is a claim the reader cannot check.
 * The choice lives in memory only: no config file, no projection write, nothing
 * persisted, so a reload is back to the default.
 *
 * No Harness Client package is required (practices.md:35): the pill markup, the
 * pill CSS, the dialog's dismissal behaviour and both formatters are copied from
 * the host and re-owned here, the glyph comes from the sprite the shell already
 * ships, and the only non-React module is `react-dom`'s `createPortal` — which is
 * how the shipped stat dialog itself leaves the dock's clipping context. Copying
 * is the sanctioned route; importing the primitives is not, and a component that
 * throws blanks the whole slot entry.
 *
 * Colour comes only from `--dsw-alias-*` tokens. The CSS keeps three shipped
 * tokens that are not colours, because they are what makes the copied pill carry
 * the shipped pill's metrics: `--dsw-radius-sm`, and the two
 * `--dsh-content-font-*-secondary` sizing tokens, which — as in the shipped file
 * they came from — each carry a literal fallback (13px / 0px). Dropping them
 * would satisfy the letter of practices.md:34 and change how the pill looks.
 *
 * Horizontal spacing is intentionally tighter than the shipped pill: 4px side
 * padding and 4px icon/text separation, as requested for this status bar. The
 * vertical padding and glyph size stay unchanged, so the row keeps its height.
 *
 * Lazy-CJS bundle form: executing this script only registers the factory; every
 * module-body side effect lives inside it.
 */
window.__ModuleLoader__.load({
	id: "dsh-turn-stats",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

		const React = require("react");
		// Only for `createPortal`, the same way the shipped stat dialog leaves the
		// composer dock's clipping context. No Harness package is required.
		const ReactDOM = require("react-dom");
		const h = React.createElement;

		/** Locale namespace this plugin owns. */
		const NS = "turnStats";

		/** The Host projection this half reads; see `lib/turn-stats.js`. */
		const PROJECTION_KEY = "turnStats";

		/**
		 * The windows the reader can switch between, and the one shown before
		 * anything is touched. Verbatim copies of the Host's `WINDOW_PRESETS` /
		 * `DEFAULT_WINDOW`; the two halves cannot import each other, so
		 * `scripts/check.mjs` pins them together — a drifted list would either
		 * look up a key the wire does not carry (the pills then hide, by
		 * `aggregateOf`'s rule) or offer a window the fold never fills.
		 */
		const WINDOW_PRESETS = [1, 3, 5, 10, 20];
		const DEFAULT_WINDOW = 5;

		/** Slot and cell identities taken from the shipped entries being shadowed. */
		const SLOT = "conversation.composer.dock";
		const ACTIVITY_ID = "activity";
		const USAGE_ID = "usage";
		/** Below the shipped entries' implicit 0, so each cell resolves to us. */
		const SHADOW_PRIORITY = -1;

		/**
		 * Copied from `@deepseek-ai/dsh-client-ui-chat`'s `StatsPills.module.css`,
		 * with the hashed class prefix replaced by a stable one of ours. Values are
		 * untouched so the pill keeps its metrics; the shipped file's `button.` rules
		 * are dropped because a pill that opens a dialog needs the shipped
		 * `TurnUsagePanel` trigger's cursor and hover treatment instead, which the
		 * `trigger` rules below carry. The `sep` rule is kept because the speed pill
		 * carries two readings.
		 *
		 * The `panel`/`option`/`hint` rules are this plugin's own window picker. Its
		 * shape comes from the shipped `stat-dialog.module.css` (a fixed-position
		 * panel above the dock) and its colours from the same tokens that file uses;
		 * literal values appear only as fallbacks, so a renamed token degrades the
		 * look and never the behaviour.
		 */
		const CSS = ".dshTurnStats-anchor{min-width:0;font-size:calc(var(--dsh-content-font-size-secondary,13px) - 1px);line-height:calc(20px + var(--dsh-content-font-delta-secondary,0px));display:inline-flex}.dshTurnStats-pill{box-sizing:border-box;border-radius:var(--dsw-radius-sm);max-width:100%;color:var(--dsw-alias-label-tertiary);font:inherit;font-variant-numeric:tabular-nums;line-height:inherit;white-space:nowrap;background:0 0;border:none;align-items:center;gap:4px;padding:1px 4px;display:inline-flex}.dshTurnStats-pill svg{flex:none;width:14px;height:14px}.dshTurnStats-label{text-overflow:ellipsis;min-width:0;overflow:hidden}.dshTurnStats-sep{color:var(--dsw-alias-separator-primary);margin:0 4px}.dshTurnStats-trigger{cursor:pointer}.dshTurnStats-trigger[aria-expanded=true]{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-tertiary)}@media (hover:hover){.dshTurnStats-trigger:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-tertiary)}}.dshTurnStats-panel{box-sizing:border-box;z-index:1100;border-radius:var(--dsw-radius-lg,12px);background:var(--dsw-alias-bg-layer-1,#fff);border:1px solid var(--dsw-alias-border-l3,rgba(0,0,0,.12));box-shadow:var(--dsw-elevation-prominent);color:var(--dsw-alias-label-secondary);cursor:default;outline:none;flex-direction:column;gap:2px;padding:8px;font-size:12px;line-height:18px;display:flex;position:fixed;overflow:hidden auto}.dshTurnStats-title{color:var(--dsw-alias-label-primary);padding:2px 8px 4px;font-weight:500}.dshTurnStats-option{border-radius:var(--dsw-radius-sm);color:inherit;text-align:start;font:inherit;font-variant-numeric:tabular-nums;white-space:nowrap;background:0 0;border:none;cursor:pointer;justify-content:space-between;gap:14px;padding:4px 8px;display:flex}.dshTurnStats-option[aria-current=true]{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}@media (hover:hover){.dshTurnStats-option:hover{background:var(--dsw-alias-interactive-bg-hover)}}.dshTurnStats-option[disabled]{opacity:.45;cursor:default}.dshTurnStats-hint{color:var(--dsw-alias-label-tertiary);white-space:normal;padding:4px 8px 2px}";
		const CSS_TAG = "dsh-turn-stats/StatsPills.css";
		const css = {
			anchor: "dshTurnStats-anchor",
			pill: "dshTurnStats-pill",
			label: "dshTurnStats-label",
			sep: "dshTurnStats-sep",
			trigger: "dshTurnStats-trigger",
			panel: "dshTurnStats-panel",
			title: "dshTurnStats-title",
			option: "dshTurnStats-option",
			hint: "dshTurnStats-hint",
		};

		/** Injected once per document; the shipped packages tag their own style the same way. */
		function ensureCss() {
			if (typeof document === "undefined") return;
			if (document.querySelector(`style[data-plugin-css=${JSON.stringify(CSS_TAG)}]`) !== null) return;
			const tag = document.createElement("style");
			tag.dataset.plugin = "dsh-turn-stats";
			tag.dataset.pluginCss = CSS_TAG;
			tag.textContent = CSS;
			document.head.appendChild(tag);
		}

		/**
		 * The shell ships its glyphs as one sprite of `<symbol>` elements whose ids
		 * are `dsw-icon-<name>-<size>`, and every icon component is an `<svg><use>`
		 * into it. Referencing the same symbol is what keeps the glyph identical
		 * without importing the icon package; if a future shell renames or drops a
		 * symbol, the pill renders its text alone rather than a broken box.
		 * @param {string} name - icon name without the `dsw-icon-` prefix.
		 * @returns {string | undefined} a symbol id present in this document.
		 */
		/** Resolved symbol ids, so a settled shape is not re-queried from the DOM on every render. Misses are not cached: the sprite may arrive late. */
		const symbolIdCache = new Map();

		function symbolIdOf(name) {
			if (typeof document === "undefined") return void 0;
			const cached = symbolIdCache.get(name);
			if (cached !== void 0) return cached;
			const preferred = `dsw-icon-${name}-regular`;
			const found = document.getElementById(preferred) !== null ? preferred : document.querySelector(`symbol[id^="dsw-icon-${name}-"]`)?.id;
			if (found !== void 0) symbolIdCache.set(name, found);
			return found;
		}

		/**
		 * Decode-throughput figure: whole tokens from ten up, one decimal below.
		 * Copied from the shipped chat package so the same speed reads the same way
		 * here and in the host's own pills.
		 * @param {number} tps - Tokens per second.
		 * @returns {string} display number without unit.
		 */
		function formatTokensPerSecond(tps) {
			const clamped = Math.max(0, tps);
			return clamped >= 10 ? String(Math.round(clamped)) : String(Math.round(clamped * 10) / 10);
		}

		/**
		 * Compact duration: 45.2s under a minute, 2m42s from there on.
		 * Copied from the shipped chat package, both the arithmetic and the two
		 * locale keys behind it, so a latency reads the same here as in the host's
		 * own statistics dialog instead of getting a second dialect.
		 * @param {number} ms - duration in milliseconds.
		 * @returns {string} display duration.
		 */
		function formatDuration(ms, t) {
			const s = ms / 1e3;
			if (s < 60) return t("duration.compactSeconds", { seconds: Math.round(s * 10) / 10 });
			const whole = Math.round(s);
			return t("duration.compactMinutes", { minutes: Math.floor(whole / 60), seconds: whole % 60 });
		}

		/** Round a cache-read ratio to exact percentage units, with positive ties rounded up. */
		function roundedPercentUnits(cacheReadTokens, denominator, decimalPlaces) {
			const scale = (decimalPlaces === 0 ? 1 : 10) * 100;
			const doubledScale = scale * 2;
			const denominatorQuotient = Math.floor(denominator / doubledScale);
			const denominatorRemainder = denominator % doubledScale;
			let lower = 0;
			let upper = scale;
			while (lower < upper) {
				const candidate = Math.floor((lower + upper + 1) / 2);
				const factor = candidate * 2 - 1;
				if (cacheReadTokens >= factor * denominatorQuotient + Math.ceil((factor * denominatorRemainder) / doubledScale)) lower = candidate;
				else upper = candidate - 1;
			}
			return lower;
		}

		function displayPercentUnits(units, decimalPlaces) {
			if (decimalPlaces === 0) return String(units);
			const whole = Math.floor(units / 10);
			const tenths = units % 10;
			return tenths === 0 ? String(whole) : `${whole}.${tenths}`;
		}

		/**
		 * Display-ready cache-hit share without rounding a partial hit to 100%.
		 * Copied verbatim from the shipped chat package: the honesty rules there
		 * (a 99.97% hit must not read as 100) are arithmetic, not taste, and a
		 * re-implementation would be a second opinion on the same digits.
		 * @param {number} cacheReadTokens - exact prompt tokens served from cache.
		 * @param {number} promptTokens - exact aggregate prompt tokens.
		 * @param {number} [decimalPlaces] - ordinary-ratio precision.
		 * @returns {string | null} percentage text, or null when there was no prompt input.
		 */
		function formatCacheHitPercent(cacheReadTokens, promptTokens, decimalPlaces = 0) {
			// A cache figure larger than the prompt it supposedly came from (or
			// any non-finite input) has no honest percentage; the scaling loop
			// below would never terminate on a negative gap, so refuse first.
			if (!Number.isFinite(cacheReadTokens) || !Number.isFinite(promptTokens) || cacheReadTokens > promptTokens) return null;
			if (promptTokens === 0) return null;
			const missedInputTokens = promptTokens - cacheReadTokens;
			if (missedInputTokens === 0) return "100";
			const roundedUnits = roundedPercentUnits(cacheReadTokens, promptTokens, decimalPlaces);
			if (roundedUnits < (decimalPlaces === 0 ? 100 : 1e3)) return displayPercentUnits(roundedUnits, decimalPlaces);
			let distinguishingPlaces = 1;
			let scaledDoubleGap = missedInputTokens * 200;
			const denominatorTens = Math.floor(promptTokens / 10);
			while (scaledDoubleGap <= denominatorTens) {
				scaledDoubleGap *= 10;
				distinguishingPlaces += 1;
			}
			const denominatorOnes = promptTokens % 10;
			let roundedLoss = 5;
			for (let loss = 1; loss < 5; loss += 1) {
				const factor = loss * 2 + 1;
				const threshold = factor * denominatorTens + Math.floor((factor * denominatorOnes) / 10);
				if (scaledDoubleGap <= threshold) {
					roundedLoss = loss;
					break;
				}
			}
			return `99.${"9".repeat(distinguishingPlaces - 1)}${10 - roundedLoss}`;
		}

		/**
		 * One or two readings joined by the shipped separator glyph. Mirrors the
		 * shipped chat package's `reading()`: the pill shows the parts with the
		 * shipped `·` between them, and `text` is the plain full reading a clipped
		 * pill has to offer in its tooltip.
		 *
		 * Deliberately two strings rather than a node list: the label span takes
		 * them as separate children, which needs neither a Fragment nor keyed array
		 * children, and keeps this half's `require` surface at `react` alone.
		 * @param {string} first
		 * @param {string | null} second
		 */
		function reading(first, second) {
			return { first, second, text: second === null ? first : `${first} · ${second}` };
		}

		/**
		 * One pill: the shipped `PlainPill` shape (anchor span → pill span → glyph +
		 * label) with the shipped `data-composer-stat` marker, so anything that finds
		 * these pills by that attribute keeps finding them.
		 *
		 * The shipped pill wraps itself in the primitives `Tooltip` with
		 * `onlyWhenClipped`, which cannot be imported here. The observable contract
		 * — a full reading offered only when the label is actually cut — is kept by
		 * measuring on hover and setting the native title then; the browser's own
		 * delay and the shipped 200 ms one are close enough to be indistinguishable
		 * in use, and nothing appears when the text fits.
		 *
		 * With `onTrigger` the inner element becomes a real `<button>` and the
		 * clip-measuring tooltip is not dropped but merged into it: while the label is
		 * actually cut, the full reading is prepended, because a reader whose dock is
		 * too narrow to show the figures should still be able to read them. Without
		 * `onTrigger` the behaviour is byte-for-byte the 0.4.0 pill, so the pill that
		 * is not a control is untouched.
		 * @param {{ stat: string, symbol?: string, first: string, second: string | null, text: string, onTrigger?: () => void, triggerRef?: any, expanded?: boolean, hintTitle?: string }} props
		 */
		function Pill({ stat, symbol, first, second, text, onTrigger, triggerRef, expanded, hintTitle }) {
			const anchorRef = React.useRef(null);
			const lastHover = React.useRef(null);
			const glyph = symbol === void 0 ? null : h("svg", { "data-icon": symbol, "aria-hidden": "true" }, h("use", { href: `#${symbol}` }));
			const label = h("span", { className: css.label }, first, second === null ? null : h("span", { className: css.sep, "aria-hidden": "true" }, "·"), second);
			// Both variants measure on hover: the full reading is offered only when the
			// label is actually cut. For the trigger variant the action copy stays
			// underneath it (`text｜hint`) so nothing is lost when nothing is clipped,
			// and a permanent `title` is also set on the button itself — hover is not
			// the only way to reach a control.
			const onHover = (event) => {
				const pill = event.currentTarget.querySelector(`.${css.label}`);
				if (pill === null) return;
				// mouseover bubbles up from every child; without this guard each
				// bubble re-measures layout for a reading that has not changed.
				const last = lastHover.current;
				if (last !== null && last.pill === pill && last.text === text) return;
				lastHover.current = { pill, text };
				if (pill.scrollWidth > pill.clientWidth) {
					pill.setAttribute("title", onTrigger === void 0 ? text : `${text}｜${hintTitle}`);
				} else if (onTrigger !== void 0) {
					pill.setAttribute("title", hintTitle);
				} else {
					pill.removeAttribute("title");
				}
			};
			// A new reading invalidates the title measured for the previous one:
			// a stale full reading must not survive on the label it no longer describes.
			React.useEffect(() => {
				anchorRef.current?.querySelector(`.${css.label}`)?.removeAttribute("title");
				lastHover.current = null;
			}, [text]);
			return h(
				"span",
				{
					ref: anchorRef,
					className: css.anchor,
					"data-composer-stat": stat,
					onMouseOver: onHover,
				},
				onTrigger === void 0
					? h("span", { className: css.pill }, glyph, label)
					: h(
							"button",
							{
								type: "button",
								ref: triggerRef,
								className: `${css.pill} ${css.trigger}`,
								"aria-haspopup": "dialog",
								"aria-expanded": expanded,
								title: hintTitle,
								onClick: onTrigger,
							},
							glyph,
							label,
						),
			);
		}

		/**
		 * The reader's chosen window, shared by all three marks.
		 *
		 * It lives on `globalThis` under this plugin's own key rather than in a
		 * module-scope variable because nothing here has verified that the bundle
		 * factory runs exactly once per page. Three `useState`s in three cells that
		 * disagree about which window the numbers describe is the one failure these
		 * pills must not have: every figure would still render, just under a claim
		 * about its own sample size that was not true. Not persisted, by requirement —
		 * a reload is back to `DEFAULT_WINDOW`.
		 */
		const STORE_KEY = "__dshTurnStatsWindow";

		/** The one store per page: `get`, `set`, and `subscribe` for re-renders. */
		function windowStore() {
			const existing = globalThis[STORE_KEY];
			if (existing !== undefined) return existing;
			const listeners = new Set();
			let size = DEFAULT_WINDOW;
			const store = {
				get: () => size,
				set(next) {
					// Only presets are selectable through the dialog, and an out-of-list
					// value would show a label with no numbers behind it.
					if (!Number.isInteger(next) || !WINDOW_PRESETS.includes(next) || next === size) return;
					size = next;
					for (const listener of listeners) listener(size);
				},
				subscribe(listener) {
					listeners.add(listener);
					return () => {
						listeners.delete(listener);
					};
				},
			};
			globalThis[STORE_KEY] = store;
			return store;
		}

		/** The current window as React state; a change re-renders every mark. */
		function useWindowSize() {
			const [size, setSize] = React.useState(() => windowStore().get());
			React.useEffect(() => {
				const store = windowStore();
				// Re-read on mount: a cell unmounted while the reader was picking (a
				// session switch, a dock collapse) missed the notification, and keeping
				// its own copy would put one mark on another window's figures.
				setSize(store.get());
				return store.subscribe(setSize);
			}, []);
			return size;
		}

		/**
		 * The sums of one window out of the published bundle. Zero arithmetic here:
		 * the Host computed every window and the Client picks a key
		 * (`practices.md:38` — the value arrives already computed).
		 *
		 * @param {any} stats - the projection value; `null` before the first settled call.
		 * @param {number} size - the reader's window.
		 * @returns {any} that window's sums, or `null` when this value cannot honestly
		 *   be presented as that window.
		 */
		function aggregateOf(stats, size) {
			if (stats == null) return null;
			const windows = stats.windows;
			if (windows === undefined || windows === null) {
				// A Host still on 0.3.0 publishes one window's seven scalars and no map.
				// Those scalars ARE that build's default window, so they can honestly be
				// shown under the default label — and only under it. Handing them back for
				// a preset the Host never summed would print five-call figures under a
				// 「近 20 次」 label: the pills would keep moving, which is what the pad is
				// for, but the label would be a lie, which is the one thing this mark must
				// never do.
				return size === DEFAULT_WINDOW ? stats : null;
			}
			// A map without this key means the two halves disagree about the preset
			// list. Falling back to the top-level scalars would print the default
			// window's figures under a different window's label, so nothing is shown.
			const picked = windows[String(size)];
			return picked === undefined ? null : picked;
		}

		/**
		 * The window the published value can honestly be labelled as: the reader's
		 * pick, except on a Host that publishes no per-window sums (a package replaced
		 * under a browser tab that has not reloaded yet), where the default window is
		 * the only figure in the payload. Label and figures then belong to the same
		 * generation. The pick itself stays in the store, so the reader's choice takes
		 * effect as soon as a Host that can compute it appears.
		 * @param {any} stats - the projection value.
		 * @param {number} size - the reader's pick.
		 * @returns {number}
		 */
		function shownWindow(stats, size) {
			if (stats != null && (stats.windows === undefined || stats.windows === null)) return DEFAULT_WINDOW;
			return size;
		}

		/** Panel geometry: one width is enough for a list of five short rows. */
		const PANEL_WIDTH = 216;
		const PANEL_GAP = 6;
		const PANEL_MARGIN = 12;
		/** Unplaced panel: laid out but not painted, so it never flashes at a corner. */
		const MEASURE_STYLE = { visibility: "hidden", top: 0, left: 0 };

		/**
		 * Place the panel against its trigger: above it, flipping below only when the
		 * room above is smaller than the panel AND smaller than the room below. The
		 * trigger sits in the composer dock at the bottom of the viewport, so above is
		 * the normal case — and a panel whose first row is off screen is a control
		 * that cannot be used, which is worse than one that is merely short.
		 * @param {DOMRect} rect - the trigger's viewport rect.
		 * @param {number} height - the panel's measured height at its final width.
		 * @param {{width: number, height: number}} viewport - the window's size.
		 * @returns {Record<string, number>} a `position: fixed` style fragment.
		 */
		function placePanel(rect, height, viewport) {
			const width = Math.min(PANEL_WIDTH, viewport.width - PANEL_MARGIN * 2);
			const left = Math.max(PANEL_MARGIN, Math.min(rect.left + rect.width / 2 - width / 2, viewport.width - width - PANEL_MARGIN));
			const above = rect.top - PANEL_MARGIN;
			const below = viewport.height - rect.bottom - PANEL_MARGIN;
			const room = (space) => Math.max(120, Math.min(viewport.height * 0.5, space));
			if (above >= height + PANEL_GAP || above >= below) {
				return { left, width, maxHeight: room(above), bottom: viewport.height - rect.top + PANEL_GAP };
			}
			return { left, width, maxHeight: room(below), top: rect.bottom + PANEL_GAP };
		}

		/**
		 * The anchored-dialog plumbing of the window picker, owned by whichever pill
		 * carries the control (since 0.4.1 that is the speed pill — the reader told us
		 * the dock has no room for a mark of its own).
		 *
		 * Why a dialog rather than cycling on click: the reader is choosing between
		 * five different claims about the same two numbers, and a cycle shows one of
		 * them at a time. In the dialog 「最近 20 次 · 样本 7」 says what picking it
		 * would mean before it is picked. The mechanism is the shipped `DialogPill`'s
		 * — portal into `<body>`, `role="dialog"`, Escape and outside-pointer
		 * dismissal — because that is this dock's own interaction grammar; its
		 * placement is re-implemented here because the shipped one lives in the
		 * primitives package this half may not require.
		 *
		 * @param {boolean} visible - whether the owning pill is actually on screen.
		 * @returns {{ open: boolean, pos: Record<string, number> | null, triggerRef: any, panelRef: any, toggle: () => void, close: () => void }}
		 */
		function useWindowDialog(visible) {
			const [open, setOpen] = React.useState(false);
			const [pos, setPos] = React.useState(null);
			const triggerRef = React.useRef(null);
			const panelRef = React.useRef(null);
			const wasOpen = React.useRef(false);
			const focusedForOpen = React.useRef(false);

			React.useLayoutEffect(() => {
				if (!open || !visible) {
					setPos(null);
					return void 0;
				}
				let rafId = 0;
				let lastPos = null;
				const place = () => {
					const anchor = triggerRef.current;
					const panel = panelRef.current;
					if (anchor === null || panel === null) return;
					// Measure at the width the panel will actually be placed at:
					// on a narrow viewport that is narrower than the default, and
					// the height is taller — measuring at the default width would
					// understate it and flip the placement the wrong way.
					const width = Math.min(PANEL_WIDTH, window.innerWidth - PANEL_MARGIN * 2);
					panel.style.width = `${width}px`;
					const height = Math.ceil(panel.getBoundingClientRect().height);
					const next = placePanel(anchor.getBoundingClientRect(), height, { width: window.innerWidth, height: window.innerHeight });
					if (
						lastPos !== null &&
						lastPos.left === next.left &&
						lastPos.width === next.width &&
						lastPos.maxHeight === next.maxHeight &&
						lastPos.top === next.top &&
						lastPos.bottom === next.bottom
					) {
						return;
					}
					lastPos = next;
					setPos(next);
				};
				// Resize and scroll both move the anchor; coalesce bursts of either
				// into one measurement per frame instead of one per event.
				const schedulePlace = () => {
					if (rafId !== 0) return;
					rafId = requestAnimationFrame(() => {
						rafId = 0;
						place();
					});
				};
				place();
				window.addEventListener("resize", schedulePlace);
				window.addEventListener("scroll", schedulePlace, { passive: true });
				return () => {
					cancelAnimationFrame(rafId);
					window.removeEventListener("resize", schedulePlace);
					window.removeEventListener("scroll", schedulePlace);
				};
			}, [open, visible]);

			React.useEffect(() => {
				if (!open) return void 0;
				const onKey = (event) => {
					if (event.key !== "Escape" || event.isComposing) return;
					// Mid-composition, Escape belongs to the input method; with a real
					// modal up, Escape belongs to that modal. Acting on either here would
					// close a panel nobody asked to close.
					if (document.querySelector('[role="dialog"][aria-modal]') !== null) return;
					// The composer binds Escape as well. While this dialog is open the key
					// means "close the dialog", so it stops here instead of also reaching
					// whatever the shell does with it.
					event.stopPropagation();
					setOpen(false);
				};
				const onDown = (event) => {
					const target = event.target;
					if (target instanceof Node) {
						if (panelRef.current?.contains(target) === true) return;
						// The trigger toggles; dismissing here first would make the second
						// half of that click reopen the panel.
						if (triggerRef.current?.contains(target) === true) return;
					}
					setOpen(false);
				};
				window.addEventListener("keydown", onKey, true);
				// `mousedown` and not `click`: a text-selection drag that starts inside
				// the panel and ends outside is not a dismissal.
				window.addEventListener("mousedown", onDown);
				return () => {
					window.removeEventListener("keydown", onKey, true);
					window.removeEventListener("mousedown", onDown);
				};
			}, [open]);

			React.useEffect(() => {
				// A dialog that opens and leaves focus where it was makes the reader tab
				// across the whole page to reach its first row; parking focus on the panel
				// is the contract, and the trigger takes it back on close. The `wasOpen`
				// guard keeps a first mount (open === false) from stealing focus, and
				// `focusedForOpen` keeps later repositions from stealing it back from
				// wherever the reader has since tabbed to.
				if (open && pos !== null && !focusedForOpen.current) {
					panelRef.current?.focus?.();
					focusedForOpen.current = true;
				} else if (!open && wasOpen.current) {
					triggerRef.current?.focus?.();
					focusedForOpen.current = false;
				}
				wasOpen.current = open;
			}, [open, pos]);

			React.useEffect(() => {
				// The owning pill can disappear underneath an open dialog — the reader
				// switched to a session with no settled call, and every mark in this
				// plugin goes with it. `open` has to come down with it: leaving it
				// true would report `aria-expanded="true"` on a dialog that is no
				// longer in the document, and the panel would pop back on its own (at
				// stale coordinates) as soon as the next call settled.
				if (!visible) setOpen(false);
			}, [visible]);

			return {
				open,
				pos,
				triggerRef,
				panelRef,
				toggle: () => {
					setOpen(!open);
				},
				close: () => {
					setOpen(false);
				},
			};
		}

		/**
		 * The dialog body: every switchable window, each next to the sample it
		 * actually covers, so 「最近 20 次 · 样本 7」 says what picking it would mean.
		 *
		 * A window the Host publishes no sums for cannot be picked — choosing it would
		 * only relabel the same figures — so it is disabled, shows no sample count,
		 * and says why. That state is not hypothetical: it is what a page running a
		 * newer bundle than the Host's fold looks like, and a row that greys out
		 * without explanation reads as a broken control (the reader reported exactly
		 * that on 2026-11-24).
		 *
		 * @param {{ stats: any, shown: number, t: (key: string, options?: any) => string, pos: Record<string, number> | null, panelRef: any, onPick: (n: number) => void }} props
		 */
		function WindowPanel({ stats, shown, t, pos, panelRef, onPick }) {
			// The absence of the per-window table is the signature of a Host that has
			// not published one (older half, or a Host still running the previous
			// generation of this plugin). Nothing here can invent those sums.
			const stale = stats == null || stats.windows === undefined || stats.windows === null;
			return ReactDOM.createPortal(
				h(
					"div",
					{
						ref: panelRef,
						tabIndex: -1,
						role: "dialog",
						"aria-label": t("window.title"),
						className: css.panel,
						// Width and maxHeight are pinned from the first hidden paint on,
						// so the height measured for placement is the real one.
						style: { ...(pos ?? MEASURE_STYLE), width: pos?.width ?? PANEL_WIDTH, maxHeight: pos?.maxHeight ?? 420 },
					},
					h("div", { className: css.title }, t("window.title")),
					...WINDOW_PRESETS.map((n) => {
						const sample = aggregateOf(stats, n);
						return h(
							"button",
							{
								key: n,
								type: "button",
								className: css.option,
								// The current window is the dialog's answer, so a reader
								// who tabs in can see what they are about to change.
								"aria-current": n === shown ? "true" : void 0,
								disabled: sample === null,
								title: sample === null ? t("window.stale", { n: DEFAULT_WINDOW }) : void 0,
								onClick: () => {
									onPick(n);
								},
							},
							h("span", null, t("window.label", { n })),
							h("span", null, sample === null ? "—" : t("window.sample", { n: sample.count })),
						);
					}),
					h("div", { className: css.hint }, stale ? t("window.stale", { n: DEFAULT_WINDOW }) : t("window.hint", { n: DEFAULT_WINDOW })),
				),
				document.body,
			);
		}

		/**
		 * Time to first token and decode speed, averaged over the window the reader
		 * picked (`WINDOW_PRESETS`, `DEFAULT_WINDOW` before anything is touched, and
		 * fewer calls than that when the session has not made more). Both readings are
		 * ratios of sums computed on the Host; this half formats them.
		 *
		 * Since 0.4.1 this pill also owns the window picker: the reader asked for the
		 * window to be switchable on the page and then told us the dock has no room for
		 * another mark, so the control lives on a pill that is already there instead of
		 * in a cell of its own.
		 * @param {{ useProjection: (key: string) => any, t: (key: string, options?: any) => string }} props
		 */
		function ActivityPill({ useProjection, t }) {
			const stats = useProjection(PROJECTION_KEY);
			const size = useWindowSize();
			// The window the figures on screen really come from. On a Host that
			// publishes no per-window sums that is the default, not the reader's pick;
			// see `shownWindow`.
			const shown = shownWindow(stats, size);
			// `null` is the wire's empty value (no settled call yet); a null aggregate
			// of a non-empty value is the preset-mismatch case in `aggregateOf`.
			const agg = aggregateOf(stats, shown);
			// The same gate the shipped pill uses: a window with no decode time has
			// no speed at all, so show nothing. A window whose calls reported zero
			// output tokens (or a rate that rounds to zero) DOES show `0 tok/s` —
			// that is a measured claim, not a placeholder; see REQUIREMENTS §6.5.
			const speed = agg !== null && agg.decodeMs > 0 ? t("speed", { tps: formatTokensPerSecond(agg.decodeTokens / (agg.decodeMs / 1e3)) }) : null;
			// Averaged over the calls that HAVE a boundary, which can be fewer than
			// the window: a settlement the fold never saw open has no honest TTFT and
			// is left out rather than counted as zero (REQUIREMENTS §7).
			const latency = agg !== null && agg.ttftSteps > 0 ? formatDuration(agg.ttftMs / agg.ttftSteps, t) : null;
			// Both readings above are computed before this hook on purpose: the hook has
			// to know whether its pill is on screen at all, and every hook must run on
			// every render. A hook behind the return below would change the hook list
			// between the empty session and the first settled call, which is the one
			// React guarantee a plugin component cannot break.
			const dialog = useWindowDialog(speed !== null || latency !== null);
			if (speed === null && latency === null) return null;
			return h(
				React.Fragment,
				null,
				h(Pill, {
					stat: ACTIVITY_ID,
					symbol: symbolIdOf("gauge-outline"),
					...reading(latency ?? speed, speed === null || latency === null ? null : speed),
					onTrigger: dialog.toggle,
					triggerRef: dialog.triggerRef,
					expanded: dialog.open,
					// Offered always, not only when the text is clipped like the plain
					// pill's tooltip: this mark advertises an action, and an action nobody
					// finds is not there. The clip-tooltip is the price of honouring
					// 「空间不够」 without adding a dock cell (PLAN-v0.4.1 §3).
					hintTitle: t("window.trigger", { n: shown }),
				}),
				dialog.open
					? h(WindowPanel, {
							stats,
							shown,
							t,
							pos: dialog.pos,
							panelRef: dialog.panelRef,
							onPick: (n) => {
								windowStore().set(n);
								dialog.close();
							},
						})
					: null,
			);
		}

		/**
		 * Cache-hit share for the same window the reader picked.
		 * @param {{ useProjection: (key: string) => any, t: (key: string, options?: any) => string }} props
		 */
		function UsagePill({ useProjection, t }) {
			const stats = useProjection(PROJECTION_KEY);
			const size = useWindowSize();
			const agg = aggregateOf(stats, shownWindow(stats, size));
			if (agg === null) return null;
			const percent = formatCacheHitPercent(agg.cacheReadTokens, agg.billedInputTokens);
			if (percent === null) return null;
			return h(Pill, {
				stat: USAGE_ID,
				symbol: symbolIdOf("database-outline"),
				...reading(t("cacheHit", { percent }), null),
			});
		}

		/**
		 * Copy taken from the shipped strings, in this plugin's own namespace, so a
		 * host rename of `message.tokensPerSecond` cannot blank these pills. The two
		 * duration keys are the shipped wording verbatim, for the same reason
		 * `formatDuration` is.
		 *
		 * The `window.*` keys are the control's own copy, and they take `{n}` rather
		 * than `{count}` on purpose: a host locale layer that treats `count` as a
		 * plural selector would look for `window.label_one` / `_other` and find
		 * neither, which is a blank label with nothing wrong in this file.
		 *
		 * What the pills MEAN (the window size, the averaging rule) is deliberately
		 * NOT here: nothing in this half renders such a string, and the plugin
		 * inventory does not read this dictionary — it reads `locale/*.json`
		 * (`dsh-app-boot`'s `readPluginMeta` → `dictionariesOf`, which falls back to
		 * `package.json` name/description). `scripts/check.mjs` pins the default
		 * window in those files to the Host's `DEFAULT_WINDOW`.
		 */
		const DICTIONARIES = {
			zh: {
				speed: "{tps} tok/s",
				cacheHit: "{percent}%",
				"duration.compactSeconds": "{seconds}秒",
				"duration.compactMinutes": "{minutes}分{seconds}秒",
				"window.label": "近{n}次",
				"window.title": "统计窗口",
				"window.trigger": "统计窗口：最近 {n} 次调用，点击修改",
				"window.sample": "样本 {n}",
				"window.hint": "超过实际调用数时按实际次数计算；刷新页面回到 {n} 次",
				"window.stale": "灰掉的档位宿主当前算不出来：宿主仍是上一代，只会算最近 {n} 次。重启宿主后全部可选。",
			},
			en: {
				speed: "{tps} tok/s",
				cacheHit: "{percent}%",
				"duration.compactSeconds": "{seconds}s",
				"duration.compactMinutes": "{minutes}m{seconds}s",
				"window.label": "last {n}",
				"window.title": "Stats window",
				"window.trigger": "Stats window: last {n} calls — click to change",
				"window.sample": "{n} sampled",
				"window.hint": "A window bigger than the session averages over what happened; reloading resets to {n}",
				"window.stale": "Greyed-out windows are ones the Host cannot compute: it is still the previous generation and only sums the last {n}. Restart the Host and they all become selectable.",
			},
		};

		/**
		 * Declared services: the slot surface to shadow the pills on, and the locale
		 * surface that turns our dictionary into the `t` seat.
		 */
		const inject = ["slots", "locale"];

		/**
		 * @param {any} ctx - client root context.
		 */
		function apply(ctx) {
			ensureCss();
			// `register` returns the disposer and requires both baseline locales, which
			// is why one call carries the whole dictionary pair.
			ctx.effect(() => ctx.locale.register(NS, DICTIONARIES));
			// A generator so both registrations get their own effect scope: yielding
			// each registration is how the shipped packages register several entries.
			ctx.slots.inject(SLOT, function* () {
				yield ctx.slots.register(
					{
						name: SLOT,
						id: ACTIVITY_ID,
						order: 0,
						priority: SHADOW_PRIORITY,
						locale: NS,
					},
					ActivityPill,
				);
				yield ctx.slots.register(
					{
						name: SLOT,
						id: USAGE_ID,
						order: 1,
						priority: SHADOW_PRIORITY,
						locale: NS,
					},
					UsagePill,
				);
			});
		}

		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	},
});
