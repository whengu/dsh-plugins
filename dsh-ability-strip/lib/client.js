/**
 * dsh-ability-strip — browser half.
 *
 * A thin strip docked under the composer, inside the input bar's own dock. The
 * dock itself carries ONE mark — MCP — because the reader said the shared status
 * row has no room for the other counts. The detail panel answers the rest:
 *
 *   - **MCP**    the current tool-registry reading, plus the Loader configuration
 *                state when it can be read (via this package's own host half)
 *   - **skills** how many human-invocable skills this session sees (`skills/list`)
 *   - **tools**  how many tools the model is offered in total, MCP included. The
 *                host reads `tools.schemas(agent)` for this session, so the count
 *                and the listed names carry the same restrictions a model step sees.
 *   - **bundles** which profile bundles are enabled.
 *
 * The panel is a status bar plus four expandable summary rows. It never treats an
 * empty agent view as proof of a connection failure: `tools.restrict()` can remove
 * MCP tools legally. The only automatic fault is a Loader row that actually reached
 * `failed`; inventory read failure stays "unknown", never "not configured".
 *
 * Read-only by construction: it calls three read-only Remotes and reads its own
 * host half (the single POST route serving the tool registry summary). It registers
 * no tool, writes no setting, and changes no content. No polling timer runs and no
 * connection is held open: the strip reads when it mounts, when the session changes,
 * when the panel opens, and when the reader presses refresh. (The one-shot
 * `setTimeout` for focus restoration and the read's abort timer are not polling.)
 *
 * Lazy-CJS bundle form: executing this script only registers the factory;
 * every module-body side effect lives inside it.
 */
window.__ModuleLoader__.load({
	id: "dsh-ability-strip",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

		const React = require("react");
		const ReactDOM = require("react-dom");
		const h = React.createElement;

		/**
		 * Local UI kit — no Harness Client package is loaded.
		 *
		 * DSH's own guidance for plugin authors (`references/practices.md` in the
		 * shipped `cordis-plugin-development` skill) is explicit: a plugin must not
		 * `require("@deepseek-ai/dsh-client-ui-primitives")`. Those packages change
		 * without notice, a plain-JS plugin gets no type check, and a component that
		 * throws blanks the whole slot entry. The guidance says to write the
		 * controls here instead — copy the markup, CSS, and behaviour, and use only
		 * host CSS custom properties (`--dsw-alias-*` for colours, `--dsw-radius-lg`
		 * for the radius) — which is what this section is.
		 *
		 * Those custom properties are the styling contract. Every colour name below was
		 * read from a live page: they resolve on `<body>` and inherit down into the composer
		 * dock, so a theme switch repaints these controls with everything else.
		 * Nothing here depends on a host class name, so a host restyle cannot move
		 * this strip's layout.
		 */
		const TOKEN = {
			warn: "var(--dsw-alias-state-warn-primary)",
			error: "var(--dsw-alias-state-error-primary)",
			success: "var(--dsw-alias-state-success-primary)",
			label: "var(--dsw-alias-label-primary)",
			labelSecondary: "var(--dsw-alias-label-secondary)",
			labelTertiary: "var(--dsw-alias-label-tertiary)",
			surface: "var(--dsw-alias-bg-layer-1)",
			surfaceBase: "var(--dsw-alias-bg-base)",
			mask: "var(--dsw-alias-bg-mask-1)",
			border: "var(--dsw-alias-border-l2)",
			primaryFill: "var(--dsw-alias-button-primary-fill)",
		};

		/**
		 * One 16x16 outline icon: a single stroked path, so it needs no stylesheet
		 * and no font. `currentColor` keeps it on the text colour it sits in, and
		 * `vectorEffect: non-scaling-stroke` keeps the stroke even at the 11-13 px
		 * sizes the strip uses. Purely decorative, hence `aria-hidden`.
		 * @param props.size - rendered edge length in px.
		 * @param props.d - path data in the 16x16 viewBox.
		 * @param props.spin - draws a rotating arc instead (a loading mark).
		 * @param props.style - colour overrides, merged over the defaults.
		 */
		function Icon({ size = 16, d, spin = false, style, ...rest }) {
			return h(
				"svg",
				{
					...rest,
					width: size,
					height: size,
					viewBox: "0 0 16 16",
					fill: "none",
					stroke: "currentColor",
					strokeWidth: 1.4,
					strokeLinecap: "round",
					strokeLinejoin: "round",
					"aria-hidden": true,
					focusable: false,
					style: { flex: "0 0 auto", display: "block", overflow: "visible", ...style },
				},
				h("path", {
					d,
					vectorEffect: "non-scaling-stroke",
				}, spin
					? h("animateTransform", {
							attributeName: "transform",
							type: "rotate",
							from: "0 8 8",
							to: "360 8 8",
							dur: "0.9s",
							repeatCount: "indefinite",
						})
					: null),
			);
		}

		/* 16x16 outline geometry, one path each. */
		const PATH = {
			check: "M8 1.9a6.1 6.1 0 1 0 0 12.2A6.1 6.1 0 0 0 8 1.9M5.2 8.2l2 2 3.6-3.9",
			clock: "M8 1.9a6.1 6.1 0 1 0 0 12.2A6.1 6.1 0 0 0 8 1.9M8 4.6V8l2.5 1.5",
			close: "M4.2 4.2l7.6 7.6M11.8 4.2l-7.6 7.6",
			plugin: "M4.2 5.9h7.6v5.3H4.2zM6.1 5.9V3.4M9.9 5.9V3.4M8 11.2v1.9",
			globe: "M8 1.9a6.1 6.1 0 1 0 0 12.2A6.1 6.1 0 0 0 8 1.9M1.9 8h12.2M8 1.9c1.9 1.9 1.9 10.3 0 12.2M8 1.9c-1.9 1.9-1.9 10.3 0 12.2",
			loading: "M8 1.9a6.1 6.1 0 0 1 6.1 6.1",
			pause: "M6.1 4.2v7.6M9.9 4.2v7.6",
			refresh: "M13.2 8A5.2 5.2 0 1 1 11.5 4M13.2 2.9v3.3h-3.3",
			skill: "M8 2.1l1.6 4.3 4.3 1.6-4.3 1.6L8 13.9 6.4 9.6 2.1 8l4.3-1.6z",
			warn: "M8 2.3l5.5 9.7H2.5zM8 6.1v2.9M8 10.6v.7",
			tools: "M11.3 2.4a3 3 0 0 0-3.7 3.8L2.9 10.9a1.4 1.4 0 1 0 2 2l4.7-4.7a3 3 0 0 0 3.8-3.7l-1.8 1.8-1.7-.4-.4-1.7z",
			// "We could not read this" — deliberately a different shape from `warn`.
			// The two used to share the warning triangle, which made a failed read
			// indistinguishable from a configured-but-broken MCP deployment once the
			// collapsed row stopped printing words.
			unknown: "M8 1.9a6.1 6.1 0 1 0 0 12.2A6.1 6.1 0 0 0 8 1.9M6.4 6.4a1.6 1.6 0 1 1 2.1 1.5c-.5.2-.7.6-.7 1.1v.3M8 11.4v.5",
		};

		/* Named components keep the call sites readable. */
		const IconCheckCircleOutlineRegular = (p) => h(Icon, { ...p, d: PATH.check });
		const IconClockOutlineRegular = (p) => h(Icon, { ...p, d: PATH.clock });
		const IconCloseOutlineRegular = (p) => h(Icon, { ...p, d: PATH.close });
		const IconCordisPluginOutlineRegular = (p) => h(Icon, { ...p, d: PATH.plugin });
		const IconGlobeOutlineRegular = (p) => h(Icon, { ...p, d: PATH.globe });
		const IconLoadingOutlineRegular = (p) => h(Icon, { ...p, d: PATH.loading, spin: true });
		const IconPauseOutlineRegular = (p) => h(Icon, { ...p, d: PATH.pause });
		const IconRefreshOutlineRegular = (p) => h(Icon, { ...p, d: PATH.refresh });
		const IconSkillOutlineRegular = (p) => h(Icon, { ...p, d: PATH.skill });
		const IconWarningOutlineRegular = (p) => h(Icon, { ...p, d: PATH.warn });
		const IconUnknownOutlineRegular = (p) => h(Icon, { ...p, d: PATH.unknown });
		const IconToolOutlineRegular = (p) => h(Icon, { ...p, d: PATH.tools });

		/** Tone palette for {@link Tag}: the host's state colours, nothing else. */
		const TAG_TONE = {
			neutral: { color: TOKEN.labelSecondary, border: TOKEN.border },
			quiet: { color: TOKEN.labelTertiary, border: TOKEN.border },
			success: { color: TOKEN.success, border: TOKEN.success },
			danger: { color: TOKEN.error, border: TOKEN.error },
		};

		/**
		 * A small state pill.
		 * @param props.tone - `neutral` | `quiet` | `success` | `danger`.
		 * @param props.children - the label.
		 */
		function Tag({ tone = "neutral", children }) {
			const palette = TAG_TONE[tone] ?? TAG_TONE.neutral;
			return h("span", {
				style: {
					fontSize: 10.5,
					lineHeight: 1.5,
					padding: "0 6px",
					borderRadius: 999,
					border: `1px solid ${palette.border}`,
					color: palette.color,
					whiteSpace: "nowrap",
					fontVariantNumeric: "tabular-nums",
					flex: "0 0 auto",
				},
			}, children);
		}

		/** Variant palette for {@link Button}. */
		const BUTTON_VARIANT = {
			primary: { background: TOKEN.primaryFill, color: TOKEN.surfaceBase, border: "1px solid transparent" },
			ghost: { background: "transparent", color: TOKEN.labelSecondary, border: "1px solid transparent" },
		};

		/**
		 * A real `<button>`, so keyboard activation, focus rings, and `disabled`
		 * come from the browser rather than from re-implemented semantics. Every
		 * prop other than `variant`/`size`/`style` lands on the DOM node, which is
		 * how `aria-label`, `title`, `onClick`, and `disabled` reach it.
		 * @param props.variant - `primary` | `ghost`.
		 * @param props.size - `sm` | `md`.
		 */
		function Button({ variant = "ghost", size = "md", style, children, ...rest }) {
			const palette = BUTTON_VARIANT[variant] ?? BUTTON_VARIANT.ghost;
			return h("button", {
				type: "button",
				...rest,
				style: {
					...palette,
					display: "inline-flex",
					alignItems: "center",
					justifyContent: "center",
					gap: 4,
					font: "inherit",
					fontSize: size === "sm" ? 11.5 : 12.5,
					padding: size === "sm" ? "2px 6px" : "5px 11px",
					borderRadius: 6,
					cursor: rest.disabled === true ? "default" : "pointer",
					opacity: rest.disabled === true ? 0.5 : 1,
					...style,
				},
			}, children);
		}

		/**
		 * A modal dialog: portalled to `<body>`, `aria-modal`, Escape to close,
		 * backdrop click to close, focus moved in and restored on close, and Tab
		 * kept inside. Written here rather than imported for the reason in the kit
		 * header; the behaviour is deliberately the same as the host's modal so the
		 * plugin feels like part of the application.
		 *
		 * The `[role="dialog"][aria-modal]` marker matters beyond accessibility: the
		 * detail panel's own Escape and outside-click handlers look for it to avoid
		 * reacting to keys and clicks that belong to this dialog.
		 * @param props.open - renders nothing unless exactly `true`.
		 * @param props.onClose - invoked by Escape, the close button, or the backdrop.
		 * @param props.title - dialog heading and accessible name.
		 * @param props.closeLabel - accessible label for the close button.
		 * @param props.footer - optional action row.
		 */
		function Modal({ open, onClose, title, closeLabel = "关闭", footer, children }) {
			const dialogRef = React.useRef(null);
			const returnTo = React.useRef(null);

			React.useEffect(() => {
				if (open !== true) return void 0;
				returnTo.current = document.activeElement;
				const dialog = dialogRef.current;
				dialog?.focus();
				return () => {
					const previous = returnTo.current;
					if (previous !== null && typeof previous?.focus === "function") previous.focus();
				};
			}, [open]);

			React.useEffect(() => {
				if (open !== true) return void 0;
				/**
				 * Capture phase, and the event is consumed: a dialog owns the keyboard
				 * while it is open, so neither the panel behind it nor the page reacts.
				 */
				const onKey = (event) => {
					if (event.key === "Escape") {
						event.preventDefault();
						event.stopPropagation();
						onClose?.();
						return;
					}
					if (event.key !== "Tab") return;
					const dialog = dialogRef.current;
					if (dialog === null) return;
					const focusable = dialog.querySelectorAll(
						'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
					);
					if (focusable.length === 0) return;
					const first = focusable[0];
					const last = focusable[focusable.length - 1];
					const active = document.activeElement;
					if (event.shiftKey && (active === first || active === dialog)) {
						event.preventDefault();
						last.focus();
					} else if (!event.shiftKey && active === last) {
						event.preventDefault();
						first.focus();
					}
				};
				document.addEventListener("keydown", onKey, true);
				return () => document.removeEventListener("keydown", onKey, true);
			}, [open, onClose]);

			if (open !== true) return null;

			return ReactDOM.createPortal(
				h(
					"div",
					{
						"data-ability-strip-modal-mask": "",
						style: {
							position: "fixed",
							inset: 0,
							background: TOKEN.mask,
							display: "flex",
							alignItems: "center",
							justifyContent: "center",
							padding: 16,
							zIndex: 2147483000,
						},
						onMouseDown: (event) => {
							if (event.target === event.currentTarget) onClose?.();
						},
					},
					h(
						"div",
						{
							ref: dialogRef,
							role: "dialog",
							"aria-modal": "true",
							"aria-label": title,
							tabIndex: -1,
							style: {
								background: TOKEN.surface,
								color: TOKEN.label,
								border: `1px solid ${TOKEN.border}`,
								borderRadius: 10,
								boxShadow: "0 12px 32px rgba(0, 0, 0, 0.18)",
								padding: 14,
								width: "100%",
								maxWidth: 460,
								display: "flex",
								flexDirection: "column",
								gap: 10,
								outline: "none",
							},
						},
						h(
							"div",
							{ style: { display: "flex", alignItems: "center", gap: 8 } },
							h("span", { style: { fontSize: 13, fontWeight: 600 } }, title),
							h(
								Button,
								{
									variant: "ghost",
									size: "sm",
									style: { marginLeft: "auto" },
									onClick: onClose,
									"aria-label": closeLabel,
									title: closeLabel,
								},
								h(IconCloseOutlineRegular, { size: 12 }),
							),
						),
						h("div", { style: { fontSize: 12.5, lineHeight: 1.6 } }, children),
						footer === void 0
							? null
							: h(
									"div",
									{ style: { display: "flex", justifyContent: "flex-end", gap: 8 } },
									footer,
								),
					),
				),
				document.body,
			);
		}

		/* The kit's public surface, assembled where the host import used to be. */
		const ui = {
			Button,
			Tag,
			Modal,
			IconCheckCircleOutlineRegular,
			IconClockOutlineRegular,
			IconCloseOutlineRegular,
			IconCordisPluginOutlineRegular,
			IconGlobeOutlineRegular,
			IconLoadingOutlineRegular,
			IconPauseOutlineRegular,
			IconRefreshOutlineRegular,
			IconSkillOutlineRegular,
			IconWarningOutlineRegular,
			IconUnknownOutlineRegular,
			IconToolOutlineRegular,
		};

		/**
		 * Cordis services this plugin waits for. Cordis gates every service read
		 * behind a declared name, so each Remote namespace the strip reads is
		 * listed here beside the base `remote` service. `sessions` is absent on
		 * purpose: the session id arrives as a built-in standard prop of the
		 * session-scoped dock slot, so the sessions service is never read and
		 * declaring it would only delay activation behind an unused service.
		 */
		const inject = [
			"slots",
			"remote",
			"remote.skills",
			"remote.pluginInventory",
			"remote.pluginManager",
			// The Connection carrier: how this half reaches its own host half to read
			// the tool registry, which no browser Remote exposes.
			"connection",
		];

		/** MCP client module specifier; a Loader row naming it is one MCP server. */
		const MCP_MODULE = "@deepseek-ai/dsh-mcp-client";

		/**
		 * MCP resource plugin. Shipped profiles mount it once for all servers, so it
		 * is NOT a server row: it never joins the server list, but its presence is
		 * still worth stating, because without it a configured server exposes tools
		 * and no readable resources.
		 */
		const MCP_RESOURCES_MODULE = "@deepseek-ai/dsh-mcp-resources";

		/**
		 * Carrier channel both halves use: the shared `/api` route the client
		 * `Connection` mounts. The leading slash is load-bearing, not decorative:
		 * `rpc.call` refuses a channel that fails `^/[A-Za-z0-9._~-]+$` and composes
		 * the URL as `${channel}/${endpoint}` before slicing off the leading
		 * character, so `"api"` is rejected outright instead of silently posting to
		 * `pi/ability-strip`.
		 */
		const API_CHANNEL = "/api";

		/**
		 * Endpoint this package's host half owns inside the shared `/api` channel.
		 * Must stay identical to `ROUTE_ENDPOINT` in `lib/index.js`: the host
		 * registers `path: /api/<endpoint>` and `rpc.call` posts to the same pair.
		 */
		const TOOL_ENDPOINT = "ability-strip";


		/** Muted inline text for a pending or absent answer. */
		/**
 * Render a timestamp for a remembered reading.
 *
 * A remembered answer is only useful if the reader can judge how old it is, so the
 * time is shown next to it rather than hidden. Anything unparseable degrades to
 * "时间未知" instead of "Invalid Date".
 * @param iso - ISO timestamp from the host, or undefined.
 * @returns a short local string.
 */
function formatWhen(iso) {
	const at = typeof iso === "string" ? new Date(iso) : void 0;
	if (at === void 0 || Number.isNaN(at.getTime())) return "时间未知";
	const minutes = Math.floor((Date.now() - at.getTime()) / 60000);
	// A reading stamped in the future is a clock disagreement, not a prediction: the
	// host and this tab can differ by seconds, and "-3 分钟前" reads as a bug. Reporting
	// it as "刚刚" is the honest reading of "no measurable delay".
	if (minutes < 1) return "刚刚";
	if (minutes < 60) return `${minutes} 分钟前`;
	const hours = Math.floor(minutes / 60);
	if (hours < 24) return `${hours} 小时前`;
	return at.toLocaleString();
}

/**
 * The tools heading's state word.
 *
 * Kept as a function rather than a nested ternary in the tree: five states nested
 * four deep is where the wrong branch gets picked, and this one decides whether the
 * reader is looking at now or at the past.
 * @param tools - the payload's tools block, or undefined.
 * @param failed - whether the tools read reported an error.
 * @returns the note text, or an empty string when it must be omitted.
 */
function toolsNote(tools, failed) {
	if (failed) return "读取失败";
	if (tools === void 0) return "";
	if (tools.stale === true) return `上次活跃时 · ${formatWhen(tools.recordedAt)}`;
	if (tools.scope === "agent") return "注册表 · 本会话 agent 视图";
	return "无活跃 agent · 部署注册表";
}

/**
 * The tools summary row's tooltip: the long sentence the collapsed chip used to
 * carry, verbatim in meaning.
 *
 * This is the one place where "whose number is this" is answered. A remembered
 * reading says it is one and names the agent as gone; a deployment catalog says it
 * is not this session's view. Collapsing those into a bare count is the misreport
 * the whole tools-mark state machine exists to prevent.
 * @param tools - the payload's `tools` block.
 * @param failed - whether the read threw outright.
 * @returns the tooltip text.
 */
function toolRowNote(tools, failed) {
	if (failed) return "工具清单读取失败";
	if (tools === void 0) return "工具清单读取中";
	if (tools.stale === true)
		return `上次活跃时（${formatWhen(tools.recordedAt)}）：${tools.totalTools ?? 0} 个工具；当前无活跃 agent`;
	if (tools.scope === "agent")
		return `本会话 agent 视图（工具注册表，含 MCP）：${tools.totalTools ?? 0} 个`;
	return `无活跃 agent：下面是部署级注册表，不是本会话的工具视图（${tools.totalTools ?? 0} 个）`;
}

const MUTED = { fontSize: 11, opacity: 0.55 };

// Host reads must end. A Host that never answers (a wedged route, a hung fetch)
// must not leave the strip refusing every refresh forever: the read is cancelled
// past this ceiling and reported as a timeout instead.
const READ_TIMEOUT_MS = 20000;

/**
 * Where the floating detail panel goes, for one anchor rect and one viewport.
 *
 * Pure on purpose: this is the only part of the panel with branches (above or
 * below, and how tall), and a pure function is the only form of it that can be
 * reasoned about — and asserted — without a layout engine.
 *
 * It opens upward by default, because the anchor is a composer row near the bottom
 * of the screen. When the anchor sits so high that there is no room above, it flips
 * downward: a panel whose header (refresh/close) is pushed off screen is a dead
 * control, and clamping the height while keeping the top negative does exactly that.
 * @param rect - the anchor's viewport rect (`top`, `left`, `width`, `bottom`).
 * @param viewport - `{ width, height }` of the window.
 * @returns a `position: fixed` style fragment: `bottom` when opening upward, `top`
 *   when opening downward, plus `left`, `width`, and `maxHeight`.
 */
function computePlacement(rect, viewport) {
	const width = Math.min(480, viewport.width - 24);
	const left = Math.max(12, Math.min(rect.left + rect.width / 2 - width / 2, viewport.width - width - 12));
	const headSpace = rect.top - 18; // room for the panel header above the anchor
	const floorSpace = viewport.height - rect.bottom - 8; // room below
	const clamp = (space) => Math.max(120, Math.min(viewport.height * 0.6, 420, space));
	if (headSpace >= 120 || headSpace >= floorSpace) {
		return { left, width, maxHeight: clamp(headSpace), bottom: viewport.height - rect.top + 6 };
	}
	return { left, width, maxHeight: clamp(floorSpace), top: rect.bottom + 8 };
}

		/** The skill count: tabular figures so the width does not jitter per value. */
		const COUNT = { fontSize: 11, fontWeight: 600, fontVariantNumeric: "tabular-nums", minWidth: 10 };
		/**
		 * Layout for the one collapsed mark: icon, then a number or a state glyph.
		 *
		 * The row carries no word label on purpose. The dock is a shared flex row
		 * with other widgets, so the label would cost width the number needs; the
		 * globe glyph, `aria-label`, and tooltip carry the meaning without it.
		 */
		const CHIP = { display: "flex", alignItems: "center", gap: 3, minWidth: 0, flex: "0 0 auto" };

		/**
		 * Hairline divider drawn from the inherited text color, so it follows the
		 * theme. The vertical form takes an explicit height instead of stretching:
		 * a stretching divider would be as tall as the tallest sibling line.
		 */
		function Divider({ vertical }) {
			return h("span", {
				"aria-hidden": true,
				style: vertical
					? { flex: "0 0 auto", width: 1, height: 12, background: "currentColor", opacity: 0.16 }
					: { flex: "0 0 auto", height: 1, width: "100%", background: "currentColor", opacity: 0.16 },
			});
		}

		/**
		 * Copy one thrown value into a short line.
		 * @param error - whatever the call threw.
		 * @returns one-line diagnostic.
		 */
		function describeError(error) {
			if (error instanceof Error) return error.message;
			return String(error);
		}

		/**
		 * Whether two string lists are equal element by element.
		 *
		 * A plain `!==` would compare references, and every read builds a fresh array,
		 * so that would report "changed" on every single refresh.
		 * @param previous - the list on screen.
		 * @param next - the list just read.
		 * @returns true when both hold the same strings in the same order.
		 */
		function sameStringList(previous, next) {
			const before = Array.isArray(previous) ? previous : [];
			const after = Array.isArray(next) ? next : [];
			if (before.length !== after.length) return false;
			for (let index = 0; index < before.length; index += 1) {
				if (before[index] !== after[index]) return false;
			}
			return true;
		}

		/**
		 * Compare two payloads by the fields the strip actually renders.
		 *
		 * A silent refresh exists to notice a changed answer. An identical answer must
		 * not reach `setState`: that would rebuild the row and invalidate the memo even
		 * though nothing the reader sees moved. So every rendered field is compared,
		 * and the only tolerated identity is a genuinely unchanged answer.
		 *
		 * `loadedAt` is deliberately excluded — it always differs, and suppressing it
		 * means the panel's "读取于" timestamp reflects when the visible content was
		 * actually obtained, not when the last read happened.
		 * @param previous - payload currently on screen, possibly undefined.
		 * @param next - payload just read.
		 * @returns true when nothing the reader sees has changed.
		 */
		function samePayload(previous, next) {
			if (previous === void 0 || next === void 0) return previous === next;
			// Errors are compared by message: a different failure is news.
			// Optional chaining throughout: `loadAll` guarantees these fields, but a
			// defensive read costs nothing and prevents a throw from a malformed payload.
			if (previous.skills?.error !== next.skills?.error) return false;
			if (previous.inventory?.error !== next.inventory?.error) return false;
			if (previous.bundles?.error !== next.bundles?.error) return false;
			if (previous.tools?.error !== next.tools?.error) return false;
			if ((previous.skills?.entries?.length ?? 0) !== (next.skills?.entries?.length ?? 0)) {
				return false;
			}
			// Skill entry content matters too: a rewritten description or a changed
			// `whenToUse` is news the reader should see.
			const prevSkills = previous.skills?.entries ?? [];
			const nextSkills = next.skills?.entries ?? [];
			for (let index = 0; index < prevSkills.length; index += 1) {
				if (prevSkills[index]?.name !== nextSkills[index]?.name) return false;
				if (prevSkills[index]?.description !== nextSkills[index]?.description) return false;
				if (prevSkills[index]?.whenToUse !== nextSkills[index]?.whenToUse) return false;
				if (prevSkills[index]?.modelInvocable !== nextSkills[index]?.modelInvocable) return false;
			}
			// The tools block carries claims the panel prints verbatim: which view
			// answered, whether it is a past reading, the total, and the non-MCP list.
			// Comparing only the server roster swallowed exactly the transitions this
			// version exists to show (live -> stale, global -> agent) whenever the roster
			// stayed equal — which is always true for a profile with no MCP tools, and
			// true here because the host's remembered answer keeps the same servers.
			if (previous.tools?.scope !== next.tools?.scope) return false;
			if (previous.tools?.stale !== next.tools?.stale) return false;
			if (previous.tools?.recordedAt !== next.tools?.recordedAt) return false;
			if ((previous.tools?.totalTools ?? 0) !== (next.tools?.totalTools ?? 0)) return false;
			const prevLocal = previous.tools?.local ?? [];
			const nextLocal = next.tools?.local ?? [];
			if (prevLocal.length !== nextLocal.length) return false;
			for (let index = 0; index < prevLocal.length; index += 1) {
				if (prevLocal[index]?.name !== nextLocal[index]?.name) return false;
				if (prevLocal[index]?.description !== nextLocal[index]?.description) return false;
				// The schema is rendered too, so a silent re-read that changes it must
				// count as news. Comparing only name and description left a stale schema
				// on screen while claiming the answer was unchanged.
				if (prevLocal[index]?.schemaChars !== nextLocal[index]?.schemaChars) return false;
				if (prevLocal[index]?.schema !== nextLocal[index]?.schema) return false;
				if (prevLocal[index]?.schemaTruncated !== nextLocal[index]?.schemaTruncated) return false;
				// `paramNames` feeds the search index, so a change there changes what a
				// query can find. Left out, a renamed parameter would keep answering the
				// old search term until the next hard refresh.
				if (!sameStringList(prevLocal[index]?.paramNames, nextLocal[index]?.paramNames)) return false;
			}
			// MCP is the field that changes in practice: compare the server list, each
			// server's tool count, and each tool by value (two fetches never share
			// objects, so a reference compare would say "changed" every single time).
			const before = previous.tools?.servers ?? [];
			const after = next.tools?.servers ?? [];
			if (before.length !== after.length) return false;
			for (let index = 0; index < before.length; index += 1) {
				if (before[index].server !== after[index].server) return false;
				const prevTools = before[index].tools ?? [];
				const nextTools = after[index].tools ?? [];
				if (prevTools.length !== nextTools.length) return false;
				for (let t = 0; t < prevTools.length; t += 1) {
					if (prevTools[t]?.name !== nextTools[t]?.name) return false;
					if (prevTools[t]?.description !== nextTools[t]?.description) return false;
					// Same three fields as the non-MCP list: one path must not be more
					// forgiving than the other about what counts as a change.
					if (prevTools[t]?.schemaChars !== nextTools[t]?.schemaChars) return false;
					if (prevTools[t]?.schema !== nextTools[t]?.schema) return false;
					if (prevTools[t]?.schemaTruncated !== nextTools[t]?.schemaTruncated) return false;
					if (!sameStringList(prevTools[t]?.paramNames, nextTools[t]?.paramNames)) return false;
				}
			}
			// Inventory is now kept raw because the selected preset is only known inside
			// RuntimeStrip. Compare the whole projection: entries, preset rows, phase,
			// enablement and diagnostics can all change what the panel says.
			if (JSON.stringify(previous.inventory) !== JSON.stringify(next.inventory)) return false;
			const beforeBundles = previous.bundles?.bundles ?? [];
			const afterBundles = next.bundles?.bundles ?? [];
			if (beforeBundles.length !== afterBundles.length) return false;
			for (let index = 0; index < beforeBundles.length; index += 1) {
				if (beforeBundles[index].name !== afterBundles[index].name) return false;
				if (beforeBundles[index].enabled !== afterBundles[index].enabled) return false;
				if (beforeBundles[index].version !== afterBundles[index].version) return false;
				if ((beforeBundles[index].rows?.length ?? 0) !== (afterBundles[index].rows?.length ?? 0)) {
					return false;
				}
			}
			return true;
		}

		/**
		 * What a cancelled read reports.
		 *
		 * The only thing that cancels a read is the read ceiling (`READ_TIMEOUT_MS`), so
		 * naming the ceiling is the honest wording: a bare "已取消" reads like the reader
		 * pressed something.
		 */
		const READ_ABORTED = "读取超时，已取消";

		/**
		 * Settle `work` when the read is cancelled, even if `work` cannot be cancelled.
		 *
		 * `rpc.call` and `skills.list` take an AbortSignal; `pluginInventory.list` and
		 * `pluginManager.listBundles` do not. Without this race, a Host that never answers
		 * one of those leaves `loadAll` pending forever — and because the refresh path is
		 * guarded by the same in-flight flag, the strip then stays dead until the dock
		 * remounts. A ceiling only means something if every read ends at it.
		 * @param work - the read to settle.
		 * @param signal - the read's cancel handle, or undefined when there is none.
		 * @returns `work`, or a rejection once the signal aborts.
		 */
		function abortable(work, signal) {
			if (signal === void 0) return work;
			if (signal.aborted) return Promise.reject(new Error(READ_ABORTED));
			return new Promise((resolve, reject) => {
				const onAbort = () => reject(new Error(READ_ABORTED));
				signal.addEventListener("abort", onAbort, { once: true });
				// Both branches are handled on purpose: a read that settles after the race
				// was lost must not become an unhandled rejection.
				work.then(
					(value) => {
						signal.removeEventListener("abort", onAbort);
						resolve(value);
					},
					(error) => {
						signal.removeEventListener("abort", onAbort);
						reject(error);
					},
				);
			});
		}

		/**
		 * Name one failed read.
		 * @param error - whatever the read threw.
		 * @param signal - the read's cancel handle.
		 * @returns the message this block prints.
		 */
		function describeRead(error, signal) {
			if (signal?.aborted === true) return READ_ABORTED;
			return describeError(error);
		}

		/**
		 * Read one session-addressed skill catalog.
		 * @param remote - the client remote service.
		 * @param sessionId - session whose composition selects the catalog view.
		 * @param signal - the read's cancel handle.
		 * @returns the catalog, or a diagnostic instead of a throw.
		 */
		async function readSkills(remote, sessionId, signal) {
			const skills = remote?.skills;
			if (skills === void 0) return { error: "skills Remote 未挂载" };
			try {
				const result = await abortable(skills.list({ sessionId }, signal), signal);
				// The signal wins over the answer: a read cancelled while its response was
				// in flight describes a moment the reader has already left.
				if (signal?.aborted === true) return { error: READ_ABORTED };
				if (!result.ok) {
					return { error: `${result.error.code}: ${result.error.message}` };
				}
				// Shape-validate like the tools block: an ok:true envelope with an
				// unrecognizable value is a read failure, not an empty catalog.
				if (!Array.isArray(result.value?.skills)) {
					return { error: "技能目录返回了无法识别的形状" };
				}
				return { entries: result.value.skills };
			} catch (error) {
				return { error: describeRead(error, signal) };
			}
		}

		/**
		 * Read the Loader inventory (every non-group entry plus preset rows).
		 * @param remote - the client remote service.
		 * @param signal - the read's cancel handle.
		 * @returns the snapshot, or a diagnostic instead of a throw.
		 */
		async function readInventory(remote, signal) {
			const inventory = remote?.pluginInventory;
			if (inventory === void 0) return { error: "pluginInventory Remote 未挂载" };
			try {
				// This Remote takes no signal, so the race is the only thing that ends it.
				const result = await abortable(inventory.list(), signal);
				if (signal?.aborted === true) return { error: READ_ABORTED };
				if (!result.ok) {
					return { error: `${result.error.code}: ${result.error.message}` };
				}
				if (!Array.isArray(result.value?.entries)) {
					return { error: "清单返回了无法识别的形状" };
				}
				return { snapshot: result.value };
			} catch (error) {
				return { error: describeRead(error, signal) };
			}
		}

		/**
		 * Read the profile's bundles and the patch rows each one declares.
		 * @param remote - the client remote service.
		 * @param signal - the read's cancel handle.
		 * @returns the bundle list, or a diagnostic instead of a throw.
		 */
		async function readBundles(remote, signal) {
			const manager = remote?.pluginManager;
			if (manager === void 0) return { error: "pluginManager Remote 未挂载" };
			try {
				// This Remote takes no signal either: the race is what ends it.
				const result = await abortable(manager.listBundles(), signal);
				if (signal?.aborted === true) return { error: READ_ABORTED };
				if (!result.ok) {
					return { error: `${result.error.code}: ${result.error.message}` };
				}
				if (!Array.isArray(result.value?.bundles)) {
					return { error: "包清单返回了无法识别的形状" };
				}
				return { bundles: result.value };
			} catch (error) {
				return { error: describeRead(error, signal) };
			}
		}

		/**
		 * Render a Loader entry id the way its patch spells it: the composed tree
		 * prefixes rows with their owning include, which is noise in this list.
		 * @param entryId - composed Loader entry identity.
		 * @returns the row id without a leading `include:` segment.
		 */
		function rowLabel(entryId) {
			const text = String(entryId);
			return text.startsWith("include:") ? text.slice("include:".length) : text;
		}

		/**
		 * Normalize one inventory row without losing the difference between
		 * "disabled" and "conditional expression not evaluated yet".
		 * @param row - a Loader entry or preset composition row.
		 * @param source - `loader` or `preset`.
		 * @param index - position used only to give an id to a row that has none.
		 * @returns a row with stable id and explicit enablement.
		 */
		function normalizeInventoryRow(row, source, index) {
			const enablement =
				row?.enabled === "conditional" ? "conditional" : row?.enabled === false ? "disabled" : "enabled";
			return {
				entryId:
					typeof row?.entryId === "string" && row.entryId !== ""
						? row.entryId
						: `${source}:${String(row?.moduleName ?? "unknown")}:${index}`,
				key: `${source}:${index}`,
				moduleName: String(row?.moduleName ?? ""),
				enablement,
				fiberPhase: row?.fiberPhase ?? null,
				diagnostic: row?.diagnostic,
				source,
			};
		}

		/**
		 * Project the current session's MCP configuration from inventory.
		 *
		 * When a preset roster exists, the model-facing plugins live in the selected
		 * preset's composition rows — NOT in the deployment Loader entries. The
		 * session's `agentPreset` projection names that preset; `null` means the
		 * deployment default. If that selection cannot be resolved, configuration is
		 * unknown, never empty.
		 * @param inventory - raw `pluginInventory/list` result.
		 * @param presetId - current session preset id; null means inferred default,
*   undefined means the projection capability is not ready.
		 * @returns `{ state, source, presetId, rows, resources, error }`.
		 */
		function projectMcpInventory(inventory, presetId) {
			const snapshot = inventory?.snapshot ?? inventory;
			if (snapshot?.error !== void 0) {
				return { state: "error", source: null, presetId: void 0, rows: [], resources: null, error: String(snapshot.error) };
			}
			if (Array.isArray(snapshot?.agentPresets)) {
				const presets = snapshot.agentPresets;
				// `undefined` means the standard projection capability is not ready;
				// only an explicit `null` means "this session names no preset" and may
				// select the deployment default.
				if (presetId === void 0) {
					return {
						state: "unknown",
						source: "preset",
						presetId: void 0,
						rows: [],
						resources: null,
						error: "session 的 agentPreset projection 尚未就绪",
					};
				}
				const selected =
					presetId === null
						? presets.filter((preset) => preset.isDefault)
						: presets.filter((preset) => preset.id === presetId);
				if (selected.length !== 1) {
					return {
						state: "unknown",
						source: "preset",
						presetId: presetId ?? void 0,
						rows: [],
						resources: null,
						error:
							selected.length === 0
								? `当前会话的 preset ${String(presetId ?? "(default)")} 不在 inventory 中`
								: "inventory 返回了多个默认 preset，无法确定当前会话组合",
					};
				}
				const preset = selected[0];
				const rows = (preset.rows ?? []).map((row, index) => normalizeInventoryRow(row, "preset", index));
				for (const row of rows) row.key = `preset:${preset.id}:${row.key}`;
				// `broken` can coexist with mounted rows (for example a live generation
				// waiting on a Host service). Keep the rows; only an empty broken group
				// has no configuration to show.
				if (preset.broken !== void 0 && rows.length === 0) {
					return { state: "error", source: "preset", presetId: preset.id, rows: [], resources: null, error: String(preset.broken) };
				}
				return {
					state: "ok",
					source: "preset",
					presetId: preset.id,
					inferredDefault: presetId === null,
					revisionExact: false,
					warning: preset.broken === void 0 ? void 0 : String(preset.broken),
					rows: rows.filter((row) => row.moduleName === MCP_MODULE),
					resources: rows.find((row) => row.moduleName === MCP_RESOURCES_MODULE) ?? null,
				};
			}
			if (!Array.isArray(snapshot?.entries)) {
				return { state: "pending", source: null, presetId: void 0, rows: [], resources: null };
			}
			const rows = snapshot.entries.map((row, index) => normalizeInventoryRow(row, "loader", index));
			for (const row of rows) row.key = `loader:${row.entryId}:${row.key}`;
			return {
				state: "ok",
				source: "loader",
				presetId: void 0,
				rows: rows.filter((row) => row.moduleName === MCP_MODULE),
				resources: rows.find((row) => row.moduleName === MCP_RESOURCES_MODULE) ?? null,
			};
		}

		/**
		 * Resource-plugin wording. `enabled` is configuration; only `active` is mounted.
		 * @param row - normalized resource-plugin row, or null when absent.
		 * @returns a display phrase, or null when there is no row.
		 */
		function resourcePhaseLabel(row) {
			if (row === null || row === void 0) return null;
			if (row.enablement === "disabled") return "已禁用";
			if (row.enablement === "conditional" && row.fiberPhase === null) return "条件未知";
			if (row.fiberPhase === "active") return "已挂载";
			if (row.fiberPhase === "failed") return "加载失败";
			if (row.fiberPhase === "loading") return "加载中";
			if (row.fiberPhase === "pending") return "等待加载";
			if (row.fiberPhase === "unloading") return "卸载中";
			return "未挂载";
		}

		/**
		 * Identity of one successful read. `undefined` and `null` preset projections
		 * are deliberately different keys: the former means "capability not ready",
		 * the latter means "the session explicitly names no preset".
		 * @param sessionId - current Session id.
		 * @param presetId - current preset projection value.
		 * @returns a collision-free string key for provenance comparisons.
		 */
		function readKeyOf(sessionId, presetId) {
			const preset = presetId === void 0 ? "u" : presetId === null ? "n" : `s:${presetId}`;
			return `${String(sessionId)}\u0000${preset}`;
		}

		/**
		 * The single MCP state model consumed by the dock, banner, summary and section.
		 *
		 * Keeping this pure and centralized is deliberate: the previous scattered
		 * branches disagreed about precedence (connected vs failed), stale/global
		 * presentation, disabled vs unconfigured, and whole-read failure. Every surface
		 * now reads the same answer.
		 * @param input - read phase, payload, projected inventory and tool summary.
		 * @returns one view model for every MCP surface.
		 */
		function deriveMcpView({ phase, error, payload, currentReadKey, payloadKey, failedKey, inventory, connectedServers, totalMcpTools }) {
			const tools = payload?.tools;
			const rows = inventory.rows;
			const failedRows = rows.filter((row) => row.enablement !== "disabled" && row.fiberPhase === "failed");
			const conditionalRows = rows.filter((row) => row.enablement === "conditional" && row.fiberPhase === null);
			const enabledRows = rows.filter((row) => row.enablement !== "disabled");
			const pendingRows = enabledRows.filter(
				(row) => row.fiberPhase === null || row.fiberPhase === "pending" || row.fiberPhase === "loading" || row.fiberPhase === "unloading",
			);
			const connected = connectedServers.length > 0;
			const stale = tools?.stale === true;
			const global = tools?.scope === "global";
			const toolsCurrent = tools !== void 0 && tools.error === void 0 && tools.scope === "agent" && stale !== true;
			const base = {
				kind: "unknown",
				tone: "warn",
				word: "未知",
				note: "",
				summary: "未知",
				mark: "unknown",
				count: null,
				badge: null,
				failedRows,
				showFault: false,
				serverCurrent: false,
				serverQualifier: "",
			};
			const make = (patch) => {
				const warning = inventory.warning === void 0 ? "" : ` · 配置审计：${inventory.warning}`;
				const note = `${patch.note ?? base.note}${warning}`;
				return {
					...base,
					...patch,
					note,
					tooltip: `MCP：${patch.word ?? base.word}${note ? ` · ${note}` : ""}`,
				};
			};

			if (payload === void 0) {
				return failedKey === currentReadKey || phase === "failed"
					? make({ kind: "read-failed", tone: "error", word: "读取失败", note: String(error ?? "未知错误"), summary: "读取失败", mark: "error" })
					: make({ kind: "pending", tone: "warn", word: "读取中", note: "", summary: "读取中", mark: "pending" });
			}
			// A failed read stays failed while the reader retries. Loading must not
			// resurrect the last successful payload before a new success lands.
			if (failedKey === currentReadKey) {
				return make({ kind: "read-failed", tone: "error", word: "本次读取失败", note: String(error ?? "未知错误"), summary: "本次读取失败", mark: "error", serverQualifier: "上次成功读数" });
			}
			// The same Session can change preset without remounting this component.
			// Old payload + new preset rows is a mixed-generation lie, so the old
			// snapshot is non-current until a read for the new key succeeds.
			if (payloadKey !== currentReadKey) {
				return make({ kind: "stale-generation", tone: "warn", word: "当前配置读数未就绪", note: "上次成功读数属于其他 preset，已隐藏", summary: "配置已切换", mark: "unknown", serverQualifier: "上次 preset 读数" });
			}
			if (phase === "failed") {
				return make({ kind: "read-failed", tone: "error", word: "本次读取失败", note: String(error ?? "未知错误"), summary: "本次读取失败", mark: "error", serverQualifier: "上次成功读数" });
			}
			if (tools?.error !== void 0) {
				return make({ kind: "tools-error", tone: "error", word: "工具清单读取失败", note: String(tools.error), summary: "读取失败", mark: "error" });
			}
			const dataQualifier = stale
				? `上次活跃时（${formatWhen(tools.recordedAt)}）`
				: global
					? "部署级注册表"
					: "";
			if (inventory.state === "error") {
				return make({
					kind: "inventory-error",
					tone: "error",
					word: "MCP 配置读取失败",
					note: String(inventory.error ?? "未知错误"),
					summary: connected ? `配置读取失败 · ${dataQualifier || "当前读数"} ${totalMcpTools} 个 MCP 工具` : "配置读取失败",
					mark: "error",
				});
			}
			if (inventory.state === "unknown") {
				return make({ kind: "inventory-unknown", tone: "warn", word: "MCP 配置未知", note: String(inventory.error ?? "无法解析当前会话 preset"), summary: "配置未知", mark: "unknown" });
			}
			if (inventory.state === "pending") {
				return make({ kind: "pending", tone: "warn", word: "读取中", note: "", summary: "读取中", mark: "pending" });
			}
			// Independent Loader failure outranks non-current tool readings. The
			// failure stays visible, but stale/global numbers keep their qualifier
			// and never turn back into a green current count.
			if (failedRows.length > 0) {
				return make({
					kind: "client-failed",
					tone: "error",
					word: "MCP 客户端加载失败",
					note: `${failedRows.length} 个客户端加载失败${connected ? ` · ${dataQualifier || "当前读数"} ${totalMcpTools} 个 MCP 工具` : ""}`,
					summary: `${failedRows.length} 个客户端加载失败${connected ? ` · ${dataQualifier || "当前读数"} ${totalMcpTools} 个工具` : ""}`,
					mark: "warning",
					showFault: true,
					serverCurrent: toolsCurrent,
					serverQualifier: dataQualifier,
				});
			}
			if (stale) {
				return make({
					kind: "non-current-stale",
					tone: "warn",
					word: "上次活跃时的读数",
					note: `${totalMcpTools} 个 MCP 工具 · ${formatWhen(tools.recordedAt)}`,
					summary: `上次活跃时 · ${totalMcpTools} 个 MCP 工具`,
					mark: "unknown",
					serverQualifier: dataQualifier,
				});
			}
			if (global) {
				return make({
					kind: "non-current-global",
					tone: "warn",
					word: "部署级注册表",
					note: `${totalMcpTools} 个 MCP 工具 · 非本会话视图`,
					summary: `部署级注册表 · ${totalMcpTools} 个 MCP 工具`,
					mark: "unknown",
					serverQualifier: dataQualifier,
				});
			}
			if (!toolsCurrent) {
				return make({ kind: "non-current", tone: "warn", word: "非当前值", note: "", summary: "非当前值", mark: "unknown" });
			}
			if (conditionalRows.length > 0) {
				return make({ kind: "conditional-unknown", tone: "warn", word: "MCP 配置条件未知", note: "preset row 的条件表达式尚未由 Loader 求值", summary: "配置条件未知", mark: "unknown" });
			}
			if (connected) {
				// The row count is NOT proof here: tools can be observed while the
				// configuration projection resolves zero client rows (a different
				// preset generation, or no roster). Stating "0 enabled clients" next
				// to "observed N tools" is a contradiction the reader cannot resolve,
				// so the note only says what the registry actually proves.
				return make({
					kind: "observed",
					tone: "ok",
					word: "已观察到 MCP 工具",
					// No follow-up clause. The word above is the complete set of facts
					// the registry proves; the configuration is shown by the MCP row
					// below, and there is no separate per-server connection signal in
					// any host payload to qualify. A "rest is unknown" disclaimer
					// names nothing the reader can point at — it is noise dressed as
					// a status, and it appeared on three surfaces at once.
					note: "",
					summary: `${totalMcpTools} 个 MCP 工具`,
					mark: "count",
					count: totalMcpTools,
					badge: totalMcpTools,
					serverCurrent: true,
				});
			}
			if (enabledRows.length > 0) {
				return make({
					kind: "empty-view",
					tone: "warn",
					word: "本会话视图里没有 MCP 工具",
					note: pendingRows.length > 0 ? "可能仍在加载，也可能被本会话的工具限制挡住" : "可能未连接，也可能被本会话的工具限制挡住",
					summary: "本会话视图里没有工具",
					mark: "unknown",
				});
			}
			if (rows.length > 0) {
				return make({ kind: "disabled", tone: "warn", word: "MCP 已全部停用", note: `${rows.length} 个客户端条目存在，但全部已停用`, summary: "已全部停用", mark: "close" });
			}
			return make({ kind: "unconfigured", tone: "warn", word: "未配置 MCP", note: "没有客户端条目，也没有工具", summary: "未配置", mark: "close" });
		}

		/**
		 * Per-row MCP mark. A phase icon replaces a bare status dot: the dot read as
		 * an unlabeled bullet, while these icons carry the same meaning as the
		 * Loader phase vocabulary. This is a LOADER phase, not connection health —
		 * an active row whose server is down still shows the active icon.
		 * @param row - one inventory entry naming the MCP client module.
		 * @returns the icon element for that row.
		 */
		function mcpPhaseIcon(row) {
			const size = 13;
			if (row.enablement === "disabled") return h(ui.IconPauseOutlineRegular, { size });
			if (row.enablement === "conditional" && row.fiberPhase === null) return h(ui.IconClockOutlineRegular, { size });
			if (row.fiberPhase === "failed") return h(ui.IconWarningOutlineRegular, { size });
			if (row.fiberPhase === "active") return h(ui.IconCheckCircleOutlineRegular, { size });
			if (row.fiberPhase === "loading") return h(ui.IconLoadingOutlineRegular, { size });
			return h(ui.IconClockOutlineRegular, { size });
		}

		/**
		 * Read the live tool registry from this plugin's own host half.
		 *
		 * The session id is what makes the answer *this* session's: the host
		 * resolves that session's agent and reads `tools.schemas(agent)`, which is
		 * the call the real tool executor makes, so `restrict()` masks and scoped
		 * shadowing are applied exactly as they are for a model step. Without it the
		 * host answers from the global view and labels the payload `scope: "global"`.
		 * @param connection - the client Connection service (host tool route).
		 * @param sessionId - session whose agent defines the viewing scope.
		 * @param signal - optional abort for the underlying `rpc.call`.
		 * @returns the catalog, or a diagnostic instead of a throw.
		 */
		async function readTools(connection, sessionId, signal) {
			if (connection === void 0) return { error: "connection 服务未挂载" };
			try {
				// The same channel/endpoint pair `TOOL_ENDPOINT` names.
				// `rpc.call` composes `${channel}/${endpoint}` and slices the leading
				// slash, so `API_CHANNEL` must keep it: "api" alone becomes "pi/..."
				// and misses the route entirely.
				// `rpc.call` honours `signal` itself; the race is belt and braces, so the
				// ceiling holds even for a carrier that ignores the signal.
				const response = await abortable(connection.rpc.call(API_CHANNEL, TOOL_ENDPOINT, {
					sessionId,
				}, signal), signal);
				if (!response.ok) {
					return { error: `${response.error?.code ?? "unknown"}: ${response.error?.message ?? "连接失败"}` };
				}
				const value = response.value;
				// The host half answers `{ ok, ... }` inside the envelope; a failed
				// registry read arrives here rather than as a transport error.
				if (value?.ok === false) {
					return { error: typeof value.error === "string" ? value.error : "宿主读取工具清单失败" };
				}
				// Shape-validate instead of normalizing into a plausible answer. A null/
				// string/partial value would otherwise become "global, 0 tools, nothing
				// connected" — a perfectly coherent lie about the deployment. Anything
				// unrecognizable is a read failure, never a catalog.
				if (
					value === null ||
					typeof value !== "object" ||
					!Array.isArray(value.servers) ||
					!Array.isArray(value.local) ||
					typeof value.totalTools !== "number"
				) {
					return { error: "宿主返回了无法识别的工具清单" };
				}
				if (value.scope !== "agent" && value.scope !== "global") {
					return { error: "宿主返回了未知的工具视图标记" };
				}
				// Tool entries are normalized where they are rendered, not here: the
				// component must not assume which shape its payload arrived in.
				return {
					servers: value.servers,
					totalTools: value.totalTools,
					// Non-MCP tools. The schemas carry no origin field, so this bucket
					// means "not an MCP server's tool", not "ships with the Harness".
					local: value.local,
					// `agent` means restrictions applied; `global` means the host had no
					// agent for this session and answered from the deployment catalog.
					scope: value.scope,
					// The host remembers the last answer a live agent gave for this session.
					// When it answers from that memory instead of a live agent, the numbers
					// are this session's own but no longer current — so they carry the time
					// they were read and must be presented as a past reading, not as now.
					stale: value.stale === true,
					recordedAt: typeof value.recordedAt === "string" ? value.recordedAt : void 0,
				};
			} catch (error) {
				return { error: describeRead(error, signal) };
			}
		}

		/**
		 * Load the strip's whole payload. Blocks fail independently so one missing
		 * Remote never blanks the other group, and every block SETTLES: the two Remotes
		 * that take no signal are raced against this one (see `abortable`), so a Host
		 * that never answers cannot hold the whole read open.
		 * @param remote - the client remote service.
		 * @param sessionId - session to read the skill catalog for.
		 * @param connection - the client Connection service (host tool route).
		 * @param signal - optional abort, honoured by every read.
		 * @returns one settled payload for the strip.
		 */
		async function loadAll(remote, sessionId, connection, signal) {
			const [skills, inventory, bundles, tools] = await Promise.all([
				readSkills(remote, sessionId, signal),
				readInventory(remote, signal),
				readBundles(remote, signal),
				readTools(connection, sessionId, signal),
			]);
			// Keep inventory raw. The current session's preset projection is only available
			// inside RuntimeStrip, so the authoritative MCP-row projection happens there
			// rather than being frozen here without the session's composition identity.
			return {
				skills,
				inventory,
				bundles,
				tools,
				loadedAt: new Date().toLocaleTimeString(),
			};
		}

		/**
		 * One skill row. The name renders as `/name` because that is how the
		 * composer references a human-invocable skill; `whenToUse` is the catalog's
		 * optional extra routing guidance and is shown under the description.
		 */
		function SkillRow({ entry }) {
			const muted = { fontSize: 11.5, opacity: 0.66, lineHeight: 1.5 };
			return h(
				"div",
				{
					style: {
						display: "flex",
						flexDirection: "column",
						gap: 1,
						padding: "5px 0",
						borderBottom: "1px solid currentColor",
						borderBottomColor: "color-mix(in srgb, currentColor 10%, transparent)",
					},
				},
				h(
					"div",
					{ style: { display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" } },
					h("span", { style: { fontSize: 12.5, fontWeight: 600 } }, `/${entry.name}`),
					h(
						ui.Tag,
						{ tone: entry.modelInvocable ? "neutral" : "quiet" },
						entry.modelInvocable ? "model+user" : "user-only",
					),
				),
				entry.description !== "" && entry.description !== void 0
					? h("div", { style: muted }, entry.description)
					: null,
				entry.whenToUse !== "" && entry.whenToUse !== void 0
					? h("div", { style: { ...muted, opacity: 0.55 } }, entry.whenToUse)
					: null,
			);
		}

		/** One configured MCP client row: dot, row id, and its Loader state. */
		function McpRow({ row }) {
			const state =
				row.enablement === "conditional"
					? row.fiberPhase === null ? "条件未知" : "已启用"
					: row.enablement === "disabled"
						? "已停用"
						: "已启用";
			return h(
				"div",
				{
					style: {
						display: "flex",
						alignItems: "center",
						gap: 6,
						padding: "5px 0",
						borderBottom: "1px solid currentColor",
						borderBottomColor: "color-mix(in srgb, currentColor 10%, transparent)",
					},
				},
				h("span", { style: { display: "flex", alignItems: "center" } }, mcpPhaseIcon(row)),
				h("span", { style: { fontSize: 12.5, fontWeight: 600 } }, rowLabel(row.entryId)),
				h("span", { style: { marginLeft: "auto" } }, h(
					ui.Tag,
					{ tone: row.fiberPhase === "failed" ? "danger" : row.fiberPhase === "active" ? "success" : "quiet" },
					`${state} · ${row.fiberPhase ?? "无状态"}`,
				)),
			);
		}

		/**
		 * Normalize one tool entry.
		 *
		 * This version's host sends `{ name, description }`. An older host still
		 * installed sends bare name strings, and the two halves update at different
		 * times — the browser half on a refresh, the host half only on a restart — so
		 * that window is real. Normalizing here means such a payload degrades to
		 * "names, no descriptions" instead of rendering rows of `undefined`.
		 * @param tool - a `{ name, description }` entry or a bare name string.
		 * @returns an entry whose fields are always strings.
		 */
		function asTool(tool) {
			if (typeof tool === "string") return { name: tool, description: "", schemaChars: 0, haystack: tool.toLowerCase() };
			const name = typeof tool?.name === "string" ? tool.name : "";
			const description = typeof tool?.description === "string" ? tool.description : "";
			const paramNames = Array.isArray(tool?.paramNames) ? tool.paramNames : [];
			return {
				name,
				description,
				// The parameter schema and its size. `schemaChars` is measured on the
				// full schema by the host; `schema` may be a capped preview, so the two
				// must not be confused (the size is the number worth acting on).
				schema: typeof tool?.schema === "string" ? tool.schema : void 0,
				schemaChars: typeof tool?.schemaChars === "number" ? tool.schemaChars : 0,
				schemaTruncated: tool?.schemaTruncated === true,
				paramNames,
				// Built once, here, because this is the only place a tool enters the tree:
				// the search box then costs one substring test per tool per keystroke.
				//
				// The parameter names come from the HOST, not from parsing `schema`: the
				// schema the browser receives may be a truncated preview, which is not
				// valid JSON — so parsing it here would silently drop the parameter names
				// of exactly the biggest schemas.
				haystack: [name, description, paramNames.join(" ")].join("\n").toLowerCase(),
			};
		}


		/**
		 * Filter tools by a query, matching name, description, or parameter names.
		 * @param tools - entries already carrying a `haystack`.
		 * @param query - raw text from the search box.
		 * @returns the matching entries, or all of them when the query is blank.
		 */
		function filterTools(tools, query) {
			// A non-string query cannot happen through the input, but this function is
			// also reachable from a caller that forgot to coerce: returning the full
			// list is the safe reading, and a throw here would blank the whole panel.
			const needle = typeof query === "string" ? query.trim().toLowerCase() : "";
			if (needle === "") return tools;
			return tools.filter((tool) => (tool.haystack ?? "").includes(needle));
		}

		/**
		 * Pretty-print a schema for display, memoized by the schema string itself.
		 *
		 * The schema arrives as a JSON string and never changes for a given tool within
		 * a read, so parsing it on every render would be wasted work — and a panel with
		 * dozens of expanded schemas re-renders on every keystroke elsewhere in the
		 * dock. The map is keyed by the string, so it cannot serve a stale answer; it is
		 * bounded because a deployment with many tools would otherwise keep every
		 * schema alive for the life of the tab.
		 */
		const PRETTY_CACHE_LIMIT = 64;
		const prettyCache = new Map();
		function prettySchema(schema) {
			const cached = prettyCache.get(schema);
			if (cached !== void 0) return cached;
			let text;
			try {
				text = JSON.stringify(JSON.parse(schema), null, 2);
			} catch {
				// Not valid JSON (or too large to parse): show it verbatim rather than
				// nothing, because the reader asked to see what the model is sent.
				text = schema;
			}
			if (prettyCache.size >= PRETTY_CACHE_LIMIT) {
				// Drop the oldest insertion: these are display strings, so re-deriving
				// one later costs a parse and nothing else.
				const oldest = prettyCache.keys().next();
				if (oldest.done !== true) prettyCache.delete(oldest.value);
			}
			prettyCache.set(schema, text);
			return text;
		}

		/**
		 * One non-MCP tool: name plus the tool's own description.
		 *
		 * The description is the tool author's own words, taken from the schema that
		 * the model sees — so this answers "what is this for" without inventing
		 * anything. It is clamped to two lines so a long description cannot push the
		 * rest of the list out of view; the tooltip shows the same (already truncated-at-the-host) text, so nothing is lost beyond the host's own cap.
		 */
		function ToolRow({ tool }) {
			// The schema is the part that actually costs context on every request, so it
			// is collapsed by default and its SIZE is shown even when collapsed: the
			// number is what tells the reader whether this tool is worth its price.
			const [showSchema, setShowSchema] = React.useState(false);
			const size = tool.schemaChars ?? 0;
			// Three cases, all reachable: a measurable size, the host's explicit "could
			// not serialize it" (-1), and no declared parameters at all. The gate below
			// must therefore be `size !== 0`, not `size > 0` — otherwise the unknown case
			// silently renders as if this tool cost nothing.
			const sizeLabel =
				size < 0 ? "参数体量未知" : `${size.toLocaleString()} 字符参数`;
			return h(
				"div",
				{
					style: {
						display: "flex",
						flexDirection: "column",
						gap: 1,
						padding: "4px 0",
						borderBottom: "1px solid currentColor",
						borderBottomColor: "color-mix(in srgb, currentColor 10%, transparent)",
					},
				},
				h(
					"div",
					{ style: { display: "flex", alignItems: "baseline", gap: 6 } },
					h(
						"span",
						{
							title: tool.description === "" ? tool.name : `${tool.name}\n${tool.description}`,
							style: {
								fontSize: 12,
								fontWeight: 600,
								overflow: "hidden",
								textOverflow: "ellipsis",
								whiteSpace: "nowrap",
								minWidth: 0,
							},
						},
						tool.name,
					),
					// The size sits on the name row so a long list is scannable without
					// expanding anything: big schemas are the ones to look at. `!== 0`
					// rather than `> 0` so an unmeasurable schema still says so.
					size !== 0
						? h(
								"span",
								{ style: { marginLeft: "auto", fontSize: 10, opacity: 0.5, flexShrink: 0 } },
								sizeLabel,
							)
						: null,
				),
				tool.description === ""
					? null
					: h(
							"span",
							{
								style: {
									fontSize: 11,
									opacity: 0.62,
									lineHeight: 1.45,
									display: "-webkit-box",
									WebkitLineClamp: 2,
									WebkitBoxOrient: "vertical",
									overflow: "hidden",
								},
							},
							tool.description,
						),
				// Only rendered when there is something to show: a tool with no declared
				// parameters has nothing to expand, and an empty toggle is a dead control.
				tool.schema === void 0
					? null
					: h(
							"div",
							{ style: { paddingTop: 1 } },
							h(
								"button",
								{
									type: "button",
									onClick: () => setShowSchema((previous) => !previous),
									"aria-expanded": showSchema,
									style: {
										display: "inline-flex",
										alignItems: "center",
										gap: 3,
										padding: 0,
										border: "none",
										background: "none",
										font: "inherit",
										fontSize: 10.5,
										opacity: 0.55,
										cursor: "pointer",
										color: "inherit",
									},
								},
								showSchema ? "▾ 收起参数" : "▸ 展开参数",
							),
							showSchema
								? h(
										"pre",
										{
											style: {
												margin: "3px 0 0",
												padding: "5px 6px",
												fontSize: 10,
												lineHeight: 1.45,
												opacity: 0.8,
												whiteSpace: "pre-wrap",
												wordBreak: "break-all",
												maxHeight: 220,
												overflowY: "auto",
												background: "color-mix(in srgb, currentColor 6%, transparent)",
												borderRadius: 6,
											},
										},
										// Pretty-printed when it parses: a raw one-line schema is
										// unreadable, and the reader came here to read it.
										prettySchema(tool.schema),
										// No number here on purpose: the cap is a deployment setting
										// (`maxSchemaChars`) and the browser is never told its value, so a
										// literal would start lying the moment an operator changed it. The
										// size on the row is the honest number anyway.
										tool.schemaTruncated ? "\n… （参数过长，仅显示开头部分）" : "",
									)
								: null,
						),
			);
		}

/**
 * The skills group: one row per visible skill, or the reason there are none.
 *
 * A component rather than an IIFE in the strip body: it takes exactly what it
 * renders, so a change to the strip's internals cannot silently change this tree.
 * @param props - the payload's `skills` block.
 */
const MemoToolRow = typeof React.memo === "function" ? React.memo(ToolRow) : ToolRow;

		function SkillsSection({ skills }) {
	const entries = skills.entries ?? [];
	return h(
		"div",
		null,
		// The heading moved to the panel's summary row, which now owns the name, the
		// count and the qualifier. A section renders only its body, so "how many" is
		// stated in one place instead of two that can drift apart.
		skills.error !== void 0
			? h(
					"div",
					{ style: { fontSize: 11.5, opacity: 0.7, padding: "4px 0" } },
					`skills/list 读取失败：${skills.error}`,
				)
			: entries.length === 0
				? h(
						"div",
						{ style: { fontSize: 11.5, opacity: 0.7, padding: "4px 0" } },
						"该会话没有可见技能。",
					)
				: entries.map((entry) => h(SkillRow, { key: `${entry.name}:${entry.path ?? ""}`, entry })),
	);
}

/**
 * The MCP group: which servers actually registered tools, the Loader rows behind
 * them, and the one control this group owns (reopening the fault dialog).
 *
 * Everything it renders is a prop. The values it used to read out of the strip's
 * enclosing scope are now an explicit list, so a change inside the strip
 * cannot silently change this tree.
 * @param props - connected servers, configured rows, the state words, and the
 *   callback that reopens the fault explanation.
 */
function McpSection({ tools, inventory, inventoryProjection, connectedServers, view, onShowFault, query, searchInForce }) {
	const needle = typeof query === "string" ? query.trim().toLowerCase() : "";
	const shownServers = !searchInForce
		? connectedServers
		: connectedServers
				.map((server) => ({
					...server,
					total: server.tools.length,
					filtered: true,
					tools: filterTools(server.tools, needle),
				}))
				.filter((server) => server.tools.length > 0 || String(server.server).toLowerCase().includes(needle));
	const emptyText = searchInForce
		? `没有匹配「${query.trim()}」的 MCP 工具。`
		: view.kind === "read-failed"
			? "本次读取失败；下面若有列表，它是上次成功读数，不是当前状态。"
			: view.kind === "non-current-global" || view.kind === "non-current-stale"
				? "当前没有本会话的 MCP 工具读数。"
				: "本会话视图里没有 MCP 工具；可能是未连接，也可能被本会话的工具限制挡住。";
	return h(
		"div",
		null,
		tools.error !== void 0
			? h("div", { style: { fontSize: 11.5, opacity: 0.7, padding: "4px 0" } }, `工具清单读取失败：${tools.error}`)
			: shownServers.length === 0
				? h("div", { style: { fontSize: 11.5, opacity: 0.7, padding: "4px 0" } }, emptyText)
				: shownServers.map((server) =>
						h(McpServerBlock, {
							key: server.server,
							server,
							current: view.serverCurrent,
							qualifier: view.serverQualifier,
						}),
					),
		inventoryProjection.state === "error"
			? h("div", { style: { fontSize: 11.5, opacity: 0.7, padding: "6px 0 0" } }, `MCP 配置读取失败：${inventoryProjection.error}`)
			: inventoryProjection.state === "unknown"
				? h("div", { style: { fontSize: 11.5, opacity: 0.7, padding: "6px 0 0" } }, `MCP 配置未知：${inventoryProjection.error}`)
				: inventoryProjection.rows.length === 0
					? null
					: h(
							"div",
							null,
							h(
								"div",
								{ style: { fontSize: 11, opacity: 0.6, padding: "8px 0 2px" } },
								inventoryProjection.source === "preset"
									? inventoryProjection.inferredDefault
										? `按当前 default 推断（${inventoryProjection.presetId}）：`
										: `当前 preset 定义（${inventoryProjection.presetId}）：`
									: "Loader 配置：",
							),
							inventoryProjection.rows.map((row) => h(McpRow, { key: row.key, row })),
						),
		inventoryProjection.resources === null
			? null
			: h(
					"div",
					{ style: { fontSize: 11.5, opacity: 0.7, padding: "5px 0 0" } },
					`资源工具：${resourcePhaseLabel(inventoryProjection.resources)}（${rowLabel(inventoryProjection.resources.entryId)}）`,
				),
		view.showFault
			? h(
					"div",
					{ style: { paddingTop: 4 } },
					h(
						ui.Button,
						{
							variant: "ghost",
							size: "sm",
							"aria-label": "查看 MCP 故障原因",
							onClick: onShowFault,
						},
						"查看故障原因",
					),
				)
			: null,
	);
}

/**
 * One MCP server's observed tools. A green check is reserved for a CURRENT agent
 * reading; deployment/remembered/old-on-refresh-failure data gets a neutral mark
 * and an inline qualifier.
 */
function McpServerBlock({ server, current, qualifier }) {
	const filtered = server.filtered === true;
	const shown = server.tools.length;
	return h(
		"div",
		{ style: { padding: "3px 0" } },
		h(
			"div",
			{ style: { display: "flex", alignItems: "center", gap: 6 } },
			current
				? h(ui.IconCheckCircleOutlineRegular, { size: 13, style: { color: "var(--dsw-alias-state-success-primary)" } })
				: h(ui.IconClockOutlineRegular, { size: 13, style: { color: "var(--dsw-alias-state-warn-primary)" } }),
			h("span", { style: { fontSize: 12, fontWeight: 600 } }, server.server),
			qualifier === "" ? null : h("span", { style: { fontSize: 10.5, opacity: 0.6 } }, qualifier),
			h(
				"span",
				{ style: { marginLeft: "auto", fontSize: 11, opacity: 0.65 } },
				filtered && typeof server.total === "number"
					? `匹配 ${shown} / 共 ${server.total} 个工具`
					: `${shown} 个工具`,
			),
		),
		server.tools.length > 0
			? h(
					"div",
					{ style: { paddingLeft: 19, display: "flex", flexDirection: "column" } },
					server.tools.map((tool, index) => h(MemoToolRow, { key: `${index}:${tool.name}`, tool })),
				)
			: null,
	);
}

/**
 * The plugin-bundle group: the profile's enabled bundles.
 * @param props - the payload's `bundles` block.
 */
function BundlesSection({ bundles }) {
	// A failed read states its reason like the other groups; hiding the block would
	// read as "no bundles" and defeat the panel's purpose.
	if (bundles?.error !== void 0) {
		// No heading here: the summary row owns the name, and a failed read is its note.
		// The body still names the Remote, because that is the only actionable part.
		return h(
			"div",
			null,
			h(
				"div",
				{ style: { fontSize: 11.5, opacity: 0.7, padding: "4px 0" } },
				`pluginManager/listBundles 读取失败：${bundles.error}`,
			),
		);
	}
	const enabled = (bundles?.bundles ?? []).filter((bundle) => bundle.enabled);
	return h(
		"div",
		null,
		// The heading moved to the summary row, which counts the ENABLED bundles in the
		// same place it names the group.
		enabled.map((bundle) =>
			h(
				"div",
				{
					key: bundle.name,
					style: { display: "flex", alignItems: "center", gap: 6, padding: "4px 0" },
				},
				h("span", { style: { fontSize: 12 } }, bundle.name),
				h("span", { style: { marginLeft: "auto", fontSize: 11, opacity: 0.6 } }, `${bundle.version ?? "-"} · ${bundle.rows?.length ?? 0} rows`),
			),
		),
	);
}

/**
 * The non-MCP tool group: the deployment's own tools, with the arithmetic that
 * explains why this list is shorter than the collapsed mark's total.
 *
 * The MCP count is passed in rather than derived by subtraction. Subtraction would
 * present an unverified invariant as a fact: a schema whose name is empty or not a
 * string is counted in `totalTools` but skipped by both buckets, so "the rest are
 * MCP" would be wrong by exactly that amount.
 * @param props - the host's `tools` block and the connected MCP servers.
 */
	function ToolsSection({ tools, connectedServers, query, searchInForce }) {
		// Every tool carries its own searchable text (built in asTool), so typing costs
		// one substring test per tool rather than a schema walk per tool.
		// Query state lives in RuntimeStrip so the MCP section can use the same box.
		const all = React.useMemo(() => (tools?.local ?? []).map(asTool), [tools]);
		// `searchInForce` is a prop from RuntimeStrip. Deriving it again here is what
		// let this section and the MCP section disagree about whether a query was on.
		const local = filterTools(all, searchInForce ? query : "");
		const failed = tools?.error !== void 0;
		const mcpCount = connectedServers.reduce((sum, server) => sum + server.tools.length, 0);
		const total = tools?.totalTools ?? 0;
		const unclassified = Math.max(0, total - all.length - mcpCount);
		const metaStyle = { fontSize: 10.5, opacity: 0.55, lineHeight: 1.5 };
	/** Muted explanatory lines, kept out of the children array as data. */
	const meta = failed
		? []
		: [
				// The one case that must never read as "your session's tools": a stale answer
				// is what that agent saw when it was last alive, and a global answer is the
				// deployment catalog because this session has no agent to answer for it.
				...(tools !== void 0 && tools.stale === true
					? [
							`该会话当前没有活跃 agent。下面是它上次活跃时（${formatWhen(tools.recordedAt)}）读到的工具清单，不是现在的部署注册表。在会话里发一条消息后点刷新即可读到当前值。`,
						]
					: []),
				...(tools !== void 0 && tools.stale !== true && tools.scope !== "agent"
					? [
							"该会话当前没有活跃 agent（重启后尚未在本进程运行过，或它已被释放），因此读不到它自己的工具视图。下面是部署级注册表，不是本会话的数字；在会话里发一条消息后点刷新即可读到。",
						]
					: []),
				// Make the arithmetic visible, so "40 shown, eleven listed" cannot be read as
				// a bug: the total is split across two sections.
			(searchInForce
				? `共 ${total} 个：下列 ${all.length} 个非 MCP，其中 ${local.length} 个匹配「${query.trim()}」`
				: `共 ${total} 个：下列 ${all.length} 个非 MCP`) +
					// Under an active query the MCP section is filtered too, so naming the
					// unfiltered total here would read as "the section above shows 28" when
					// it shows one. Only state a denominator when it describes what is on
					// screen; otherwise say the count is of the whole registry.
					(searchInForce
						? `，上方 MCP 分区同样按「${query.trim()}」筛选`
						: `，上方 MCP 分区 ${mcpCount} 个`) +
					(unclassified > 0 ? `，另有 ${unclassified} 个名字不可解析` : "") +
					"。",
				// Without this line the section over-claims: `dsh-read-img` hides
				// `read_image` by filtering `options.tools` inside `llm/stream`, and a guard
				// refuses residual calls — the registry still lists it, so the panel does
				// too. Saying so beats silently looking wrong.
				"这里是工具注册表。插件可以在请求层再次过滤（例如 dsh-read-img 会隐藏 read_image 并拒绝调用），这类过滤在此视图中看不到。",
			];

	// Three distinct states, kept apart on purpose: unreadable, read but empty, and a
	// list. Folding the first into the second would turn our own failure into a claim
	// about the deployment.
	let body;
	if (failed) {
		body = h("div", { style: { fontSize: 11.5, opacity: 0.7, padding: "4px 0" } }, `工具清单读取失败：${tools.error}`);
	} else if (tools === void 0) {
		body = h("div", { style: { fontSize: 11.5, opacity: 0.7, padding: "4px 0" } }, "尚未读到工具清单。");
	} else if (local.length === 0) {
		body = h(
			"div",
			{ style: { fontSize: 11.5, opacity: 0.7, padding: "4px 0" } },
			// A search that matched nothing is OUR result, not a fact about the
			// deployment: claiming the registry is empty there would be a lie.
			// `searchInForce` (not just a non-empty query) so a hidden box cannot leave
			// a stale "no matches for <old query>" line behind.
			searchInForce
				? `没有匹配「${query.trim()}」的工具。`
				: mcpCount > 0
					? "除 MCP 工具外没有注册工具。"
					: "注册表里没有任何工具。",
		);
	} else {
		body = h(
			"div",
			{ style: { display: "flex", flexDirection: "column" } },
			local.map((tool, index) => h(MemoToolRow, { key: `${index}:${tool.name}`, tool })),
		);
	}

	return h(
		"div",
		null,
		// The heading moved to the summary row. Two facts it used to state are now split
		// on purpose: the badge is the length of THIS list (the MCP tools are listed in
		// the MCP row above, so a grand total here made the row count look wrong), and
		// the qualifier (`toolsNote`) is the row's tooltip — the only place the scope
		// and the staleness can be stated without spending panel height.
		meta.map((text, index) => h("div", { key: `meta-${index}`, style: metaStyle }, text)),
		body,
	);
}


/**
 * The dock's single MCP mark. It renders the shared view model and owns no state
 * derivation of its own, so it cannot disagree with the banner or summary row.
 * @param props - the shared MCP view and the fault-dialog opener.
 */
function McpChip({ view, onShowFault }) {
		let body;
		switch (view.mark) {
			case "pending":
				body = h("span", MUTED, "…");
				break;
			case "count":
				body = h(
					"span",
					{ style: { ...COUNT, color: "var(--dsw-alias-state-success-primary)" } },
					String(view.count),
				);
				break;
			case "warning":
				body = h(ui.IconWarningOutlineRegular, {
					size: 12,
					style: { color: "var(--dsw-alias-state-error-primary)" },
				});
				break;
			case "error":
				body = h(ui.IconUnknownOutlineRegular, {
					size: 12,
					style: { color: "var(--dsw-alias-state-error-primary)" },
				});
				break;
			case "close":
				body = h(ui.IconCloseOutlineRegular, {
					size: 12,
					style: { color: "var(--dsw-alias-state-warn-primary)" },
				});
				break;
			default:
				body = h(ui.IconUnknownOutlineRegular, {
					size: 12,
					style: { color: "var(--dsw-alias-state-warn-primary)" },
				});
		}
		const label = h(
			"span",
			// role=img permits an accessible name on this non-interactive span;
			// a bare generic span does not. The parent row remains the one button.
			{ role: "img", style: CHIP, title: view.tooltip, "aria-label": "MCP" },
			h(ui.IconGlobeOutlineRegular, { size: 12 }),
			body,
		);
		if (!view.showFault) return label;
		return h(
			"span",
			{
				onClick: (event) => {
					event.stopPropagation();
					onShowFault();
				},
				title: "MCP 客户端加载失败：点击查看原因",
				style: { ...CHIP, cursor: "pointer" },
			},
			label,
		);
	}

		/**
		 * The one-line status banner at the top of the panel.
		 *
		 * This is the sentence the collapsed row no longer carries: the dock keeps a
		 * single MCP mark, so "connected / fault / not configured" has to be readable
		 * somewhere it can be stated in full. A fault also gets its reopen button here,
		 * because the dialog is the one place the reason (which lives in the Host log)
		 * is named at all.
		 * @param props - the state word, its long note, the tone, and the fault hook.
		 */
		function StateBar({ tone, word, note, fault, onShowFault }) {
			const color = {
				ok: "var(--dsw-alias-state-success-primary)",
				warn: "var(--dsw-alias-state-warn-primary)",
				error: "var(--dsw-alias-state-error-primary)",
			}[tone] ?? "var(--dsw-alias-label-tertiary)";
			return h(
				"div",
				{
					// Addressable on its own: the fault dialog also contains the words
					// "MCP 客户端加载失败", so a check that reads the whole tree cannot tell
					// the banner from the dialog — and would pass while the banner lied.
					"data-ability-strip-banner": "",
					style: {
						display: "flex",
						alignItems: "center",
						gap: 7,
						padding: "6px 8px",
						margin: "2px 2px 6px",
						borderRadius: 6,
						background: "color-mix(in srgb, currentColor 5%, transparent)",
						fontSize: 11.5,
					},
				},
				h("span", {
					"aria-hidden": true,
					style: { width: 7, height: 7, borderRadius: "50%", flex: "none", background: color },
				}),
				h("span", { style: { color, fontWeight: 600, flex: "none" } }, word),
				h(
					"span",
					{
						style: {
							opacity: 0.62,
							minWidth: 0,
							overflow: "hidden",
							textOverflow: "ellipsis",
							whiteSpace: "nowrap",
						},
					},
					note,
				),
				fault
					? h(
							"span",
							{ style: { marginLeft: "auto", flex: "none" } },
							h(
								ui.Button,
								{
									variant: "ghost",
									size: "sm",
									"aria-label": "查看 MCP 故障原因",
									onClick: onShowFault,
								},
								"查看原因",
							),
						)
					: null,
			);
		}

		/**
		 * One summary row: the whole count, and the disclosure that opens its section.
		 *
		 * The panel is four answers, not four essays. Each row states its own count so
		 * the first screen can be read without scrolling; every row starts collapsed
		 * and a group's body appears only when its row is clicked.
		 *
		 * `title` carries the long qualifier the section used to print under its heading
		 * (scope, staleness, why a count is missing). It is the same sentence the old
		 * collapsed chips carried as tooltips, so the honest qualifier did not leave the
		 * product — it moved one click in, next to the number it qualifies.
		 * @param props - label, icon, short count, long note, optional badge, and state.
		 */
		function SummaryRow({ label, icon, summary, note, badge, expanded, onToggle, children }) {
			return h(
				"div",
				{ style: { borderTop: "1px solid color-mix(in srgb, currentColor 8%, transparent)" } },
				h(
					"button",
					{
						type: "button",
						// `${label} 明细`, not the bare group name: the dock's MCP mark is already
						// named "MCP", and two elements with the same accessible name make "the
						// row" and "the mark" indistinguishable to a screen reader — and to the
						// checks that drive this tree. Prefixing keeps the visible label (WCAG
						// 2.5.3: the accessible name contains it).
						"aria-label": `${label} 明细`,
						"aria-expanded": expanded,
						title: note,
						onClick: onToggle,
						style: {
							display: "flex",
							alignItems: "center",
							gap: 6,
							width: "100%",
							padding: "6px 4px",
							background: "transparent",
							border: "none",
							color: "inherit",
							font: "inherit",
							textAlign: "start",
							cursor: "pointer",
						},
					},
					icon,
					h("span", { style: { fontSize: 12, fontWeight: 600, flex: "none" } }, label),
					badge === void 0 ? null : h(ui.Tag, { tone: "neutral" }, String(badge)),
					h(
						"span",
						{
							style: {
								marginLeft: "auto",
								fontSize: 11,
								opacity: 0.65,
								fontVariantNumeric: "tabular-nums",
								minWidth: 0,
								overflow: "hidden",
								textOverflow: "ellipsis",
								whiteSpace: "nowrap",
							},
						},
						summary,
					),
					h(
						"span",
						{ "aria-hidden": true, style: { flex: "none", fontSize: 10, opacity: 0.5 } },
						expanded ? "▾" : "▸",
					),
				),
				expanded ? h("div", { style: { padding: "0 4px 6px" } }, children) : null,
			);
		}

			/**
	 * The panel's one search box.
		 *
		 * It sits at the top, not inside the tools row, because it narrows BOTH the MCP
		 * row and the tools row. Inside the tools row it was reachable only after
		 * expanding that row, while it silently filtered a section above it.
		 * @param props - the shared query and its setter.
		 */
		function SearchBox({ query, setQuery }) {
			return h(
				"div",
				{ style: { display: "flex", alignItems: "center", gap: 4, margin: "2px 2px 6px" } },
				h("input", {
					type: "search",
					value: query,
					placeholder: "搜索工具（名字 / 描述 / 参数名，含 MCP）",
					"aria-label": "搜索工具",
					// Marks THIS input for the panel's Escape handler: that handler runs on the
					// capture phase at `window`, so an Escape pressed here never reaches an
					// input-level handler.
					"data-ability-strip-search": "",
					onChange: (event) => setQuery(event.target.value),
					style: {
						flex: 1,
						minWidth: 0,
						padding: "4px 7px",
						// `font` BEFORE `fontSize`: it is a shorthand that resets the size, and
						// React writes these in insertion order, so the size would be dead.
						font: "inherit",
						fontSize: 11.5,
						color: "inherit",
						background: "color-mix(in srgb, currentColor 6%, transparent)",
						border: "1px solid color-mix(in srgb, currentColor 14%, transparent)",
						borderRadius: 6,
						// Keep the host's focus-visible outline; removing it here cannot be
						// restored by a global rule that only changes outline colour.
					},
				}),
				// Only when there is something to clear: a button that cannot do anything is a
				// dead control. `onMouseDown` is prevented so the click does not blur the input
				// first.
				query === ""
					? null
					: h(
							"button",
							{
								type: "button",
								"aria-label": "清除搜索",
								title: "清除搜索",
								onMouseDown: (event) => event.preventDefault(),
								onClick: () => setQuery(""),
								style: {
									padding: "3px 7px",
									fontSize: 12,
									lineHeight: 1,
									border: "1px solid color-mix(in srgb, currentColor 14%, transparent)",
									borderRadius: 6,
									background: "color-mix(in srgb, currentColor 6%, transparent)",
									color: "inherit",
									cursor: "pointer",
								},
							},
							"×",
						),
			);
		}

		/** The docked strip. */
		function RuntimeStrip(props) {
			const { sessionId, load } = props;
			// Session-scoped slots receive `useProjection` as a standard hook prop.
			// The fallback keeps the component drivable by the render harness; in the
			// real slot this reads the committed preset selection (string | null).
			const useProjection = props.useProjection ?? (() => undefined);
			const presetId = useProjection("agentPreset");
			const currentReadKey = readKeyOf(sessionId, presetId);
			const [open, setOpen] = React.useState(false);
			// One query for the WHOLE tool surface, not just the non-MCP list. Both the
			// tools section and the MCP section filter by it, so a search finds a tool
			// whichever half of the catalogue registered it.
			const [query, setQuery] = React.useState("");
			const [state, setState] = React.useState({
				phase: "idle",
				payload: void 0,
				payloadKey: void 0,
				payloadPresetId: void 0,
				failedKey: void 0,
				error: void 0,
				refreshing: false,
			});
			// The fault dialog opens itself once per fault, and can be re-opened
			// from the MCP mark (mouse) and from the detail panel (a real button).
			// `acknowledged` remembers the fault the reader has already seen, so a
			// recurring fault cannot nag on every re-read.
			const [alertOpen, setAlertOpen] = React.useState(false);
			const acknowledgedFault = React.useRef(void 0);
			// The floating panel is placed from this row's live rect.
			const anchorRef = React.useRef(null);
			// The focusable element: the row carries `role="button"` and `tabIndex`, while
			// the anchor above it is a plain positioning div. Restoring focus must target
			// THIS node — pointing it at the anchor is a silent no-op, because a div
			// without a tab index cannot take focus.
			const rowRef = React.useRef(null);

			// Stable identity for closing the fault dialog. `Modal` keys its keyboard
			// listener on `onClose`, so an inline arrow here would remove and re-add a
			// document-level listener on every render of this strip.
			const closeAlert = React.useCallback(() => setAlertOpen(false), []);

			// The renderer caches an inject face per registration × scope binding, so
			// `load` is identity-stable for one Session. A ref keeps the effect keyed
			// on `sessionId` alone rather than on that closure's identity, which keeps
			// the fetch tied to the Session the reader is actually looking at.
			const loadRef = React.useRef(load);
			React.useEffect(() => {
				loadRef.current = load;
			}, [load]);

			// Monotonic request id: a superseded fetch must not overwrite the newer
			// answer when the reader switches sessions mid-flight.
			const requestId = React.useRef(0);
			// In-flight guard. Despite the name, the smoke in this file: a second call
			// while a read is running is dropped and compensated with the LATEST
			// caller's options (not the first one's), so the request that matters wins.
			const inFlight = React.useRef(false);
			// The caller whose read was dropped by the in-flight guard. `finally` runs
			// THIS instead of `options`: a manual refresh dropped behind a silent open
			// must come back as a refresh, not stay silent.
			const pendingOptions = React.useRef(void 0);
			// The in-flight read's abort handle. Two owners: the timeout (a Host that
			// never answers must not leave the strip refusing every refresh forever)
			// and unmount (a read nobody is waiting for must not keep a Host request
			// alive). One read at a time, so a single slot is enough.
			const activeRead = React.useRef(null);
			// Whether this component is still on screen. The read's `finally` uses it to
			// decide whether a dropped read is worth compensating: after unmount there is no
			// reader to show it to, and the compensating request could not be aborted by the
			// cleanup that already ran.
			const mounted = React.useRef(true);
			// The latest generation's `run`, published by effect below. Compensation
			// must go through this ref, never through the in-flight read's own
			// closure: a session/preset switch recreates `run`, its mount effect
			// is dropped by this same in-flight guard, and the old closure would
			// re-read the stale generation forever (hiding fresh data behind
			// "配置未就绪" until the reader happened to expand the panel).
			const runRef = React.useRef(null);

			const run = React.useCallback(
				async (options) => {
					// The session id arrives as a standard prop of this session-scoped
					// slot, so the inject face never has to carry it. Without one there is
					// no catalog to read: stay pending rather than reporting a failure.
					if (sessionId === void 0) return;
					const readKey = currentReadKey;
					// One read at a time. A slow Host must not be asked again before it
					// answered: this call is dropped (and compensated) instead.
					if (inFlight.current) {
						// Invalidate the in-flight read so its stale result is discarded,
						// and remember the LATEST caller's options for the compensation.
						// A caller with no options is still a caller: storing `undefined`
						// here would make the compensation indistinguishable from "nobody
						// asked", and the pending read would be dropped instead of run.
						// Abort the superseded read as well: its answer is discarded
						// either way, and leaving it running makes the compensation
						// wait for a result nobody will show (up to the 20s ceiling).
						activeRead.current?.abort();
						requestId.current += 1;
						pendingOptions.current = options ?? {};
						return;
					}
					inFlight.current = true;
					const id = requestId.current + 1;
					requestId.current = id;
					// A retry after failure stays in the failed state until a new success lands;
					// merely entering loading must not resurrect the old payload.
					setState((prev) => ({
						...prev,
						refreshing: true,
						phase: prev.failedKey === readKey ? "failed" : options?.silent === true ? prev.phase : "loading",
						error: prev.failedKey === readKey ? prev.error : void 0,
					}));
					// Hard ceiling for one read. `loadAll` forwards this signal to the
					// host route's `rpc.call`, so an abort actually cancels the request
					// instead of only forgetting about it. Unmount aborts the same handle.
					const controller = new AbortController();
					activeRead.current = controller;
					const timer = setTimeout(() => controller.abort(), READ_TIMEOUT_MS);
					try {
						const payload = await loadRef.current(sessionId, controller.signal);
						if (id !== requestId.current) return;
						// A silent re-read that returns exactly what is already on screen
						// must not re-render: the same answer would otherwise rebuild the
						// row, invalidate the memo, and repaint for nothing.
						setState((prev) => {
							// An unchanged payload does not re-render — but a previous failure
							// must still be cleared, or the error line outlives the failure it
							// reported (a silent success would leave "读取失败" on screen).
							if (
								options?.silent === true &&
								prev.phase === "ready" &&
								prev.payloadKey === readKey &&
								prev.failedKey === void 0 &&
								samePayload(prev.payload, payload)
							) {
								return { ...prev, refreshing: false };
							}
							return {
								phase: "ready",
								payload,
								payloadKey: readKey,
								payloadPresetId: presetId,
								failedKey: void 0,
								error: void 0,
								refreshing: false,
							};
						});
					} catch (error) {
						if (id !== requestId.current) return;
						// A thrown load must be visible: the strip exists to remove blind
						// spots, so a silent failure would defeat its only purpose. A failed
						// re-read keeps the last good payload and states the failure.
						//
						// This is the last-resort net, not the timeout path: every block
						// reports its own cancellation as `READ_ABORTED`, so what lands here
						// is a throw from outside the four reads — a broken inject face, say.
						// The abort branch stays for exactly that case.
						setState((prev) => ({
							...prev,
							phase: "failed",
							error: controller.signal.aborted ? READ_ABORTED : describeError(error),
							failedKey: readKey,
							refreshing: false,
						}));
					} finally {
						clearTimeout(timer);
						if (activeRead.current === controller) activeRead.current = null;
						inFlight.current = false;
						// If a call arrived while this read was in flight, run it now —
						// with the LATEST caller's options, not this read's.
						//
						// Unless this component is gone. Unmount aborts the in-flight read,
						// which lands here; compensating would start a NEW request that
						// nobody can abort any more (the unmount cleanup has already run),
						// leaving a Host request alive for up to the read timeout. The
						// reader is not looking, so there is nothing to compensate for.
						const pending = pendingOptions.current;
						pendingOptions.current = void 0;
						if (pending !== void 0 && mounted.current) {
							void runRef.current?.(pending);
						}
					}
				},
				[sessionId, presetId, currentReadKey],
			);

			// Publish the current generation's run for the compensation path above.
			// In an effect, not during render: a ref write while rendering is a
			// side effect React may replay or discard.
			React.useEffect(() => {
				runRef.current = run;
			}, [run]);

			// Unmount: cancel the in-flight read so it does not keep a Host request
			// alive for a reader nobody is looking at. Late `setState` calls from that
			// read are no-ops after unmount, so the abort's only job is the request.
			React.useEffect(() => {
				mounted.current = true;
				return () => {
					mounted.current = false;
					activeRead.current?.abort();
				};
			}, []);

			// No change stream. This row used to hold an SSE connection per tab and
			// re-read on every frame. It does not any more, by decision: the strip is a
			// read-on-demand view now — it reads when it mounts, when the session
			// changes, when the panel opens, and when the reader presses refresh.
			// Nothing is pushed, no timer runs, and no connection is held open per tab.
			//
			// First read once per Session, and again when the committed preset changes:
			// changing composition can change the agent's tool view.
			React.useEffect(() => {
				void run();
			}, [run, sessionId, presetId]);

			const payload = state.payload;
			const snapshotFresh = state.payloadKey === currentReadKey && state.failedKey !== currentReadKey;
			const sectionPayload = snapshotFresh ? payload : void 0;
			const connectedServers = React.useMemo(
				() =>
					(payload?.tools?.servers ?? []).map((server) => ({
						server: server?.server,
						tools: (Array.isArray(server?.tools) ? server.tools : []).map(asTool),
					})),
				[payload],
			);
			const totalMcpTools = connectedServers.reduce((sum, server) => sum + (server.tools?.length ?? 0), 0);
			const inventoryProjection = React.useMemo(
				() => projectMcpInventory(payload?.inventory, state.payloadPresetId),
				[payload, state.payloadPresetId],
			);
			const mcpView = React.useMemo(
				() =>
					deriveMcpView({
						phase: state.phase,
						error: state.error,
						payload,
						currentReadKey,
						payloadKey: state.payloadKey,
						failedKey: state.failedKey,
						inventory: inventoryProjection,
						connectedServers,
						totalMcpTools,
					}),
				[state.phase, state.error, payload, currentReadKey, state.payloadKey, state.failedKey, inventoryProjection, connectedServers, totalMcpTools],
			);
			const mcpFault = mcpView.showFault;
			const failedMcpRows = mcpView.failedRows;

			// Pop the dialog the first time an independent Loader failure is observed,
			// and again only when the set of failed rows changes.
			const faultKey = mcpFault
				? failedMcpRows.map((row) => row.key).sort().join("|")
				: void 0;
			React.useEffect(() => {
				if (faultKey === void 0) return;
				if (acknowledgedFault.current === faultKey) return;
				acknowledgedFault.current = faultKey;
				setAlertOpen(true);
			}, [faultKey]);
			React.useEffect(() => {
				if (!mcpFault) {
					setAlertOpen(false);
					acknowledgedFault.current = void 0;
				}
			}, [mcpFault]);

			// One search predicate, shared by both tool sections. It depends only on
			// whether the tool registry is readable and has anything to search — not on
			// skills, and not only on the non-MCP bucket.
			const localToolCount = Array.isArray(sectionPayload?.tools?.local) ? sectionPayload.tools.local.length : 0;
			const hasSearchableTools =
				sectionPayload?.tools?.error === void 0 && (localToolCount > 0 || connectedServers.length > 0);
			const searchInForce = typeof query === "string" && query.trim() !== "" && hasSearchableTools;
			React.useEffect(() => {
				if (!searchInForce && query !== "") setQuery("");
			}, [searchInForce, query]);

			// The panel opens with every row collapsed: the summary counts are the
			// first screen; a group's body appears only when its row is clicked.
			const [expandedRows, setExpandedRows] = React.useState({});
			const toggleRow = (key) => setExpandedRows((prev) => ({ ...prev, [key]: !prev[key] }));
			React.useEffect(() => {
				if (!searchInForce) return;
				setExpandedRows((prev) => (prev.mcp && prev.tools ? prev : { ...prev, mcp: true, tools: true }));
			}, [searchInForce]);

			const renderMcpChip = () => h(McpChip, { view: mcpView, onShowFault: () => setAlertOpen(true) });

			const unavailableSummary =
				state.failedKey === currentReadKey ? "本次读取失败" : payload !== void 0 ? "配置已切换" : "读取中";
			const skillsSummary =
				!snapshotFresh
					? unavailableSummary
					: sectionPayload?.skills === void 0 || sectionPayload.skills.error !== void 0
						? "读取失败"
						: `${sectionPayload.skills.entries?.length ?? 0} 个`;
			const toolsSummary =
				!snapshotFresh
					? unavailableSummary
					: sectionPayload?.tools?.error !== void 0
						? "读取失败"
						: sectionPayload?.tools === void 0
							? "读取失败"
							: sectionPayload.tools.stale === true
								? `${localToolCount} 个非 MCP · 共 ${sectionPayload.tools.totalTools ?? 0} 个（上次活跃时）`
								: sectionPayload.tools.scope !== "agent"
									? "部署级注册表"
									: `${localToolCount} 个非 MCP · 共 ${sectionPayload.tools.totalTools ?? 0} 个`;
			const bundleCount = (sectionPayload?.bundles?.bundles ?? []).filter((bundle) => bundle.enabled).length;
			const bundlesSummary =
				!snapshotFresh
					? unavailableSummary
					: sectionPayload?.bundles?.error !== void 0
						? "读取失败"
						: `${bundleCount} 个已启用`;

			const mcpSection =
				sectionPayload !== void 0
					? h(McpSection, {
							searchInForce,
							query,
							tools: sectionPayload.tools,
							inventoryProjection,
							connectedServers,
							view: mcpView,
							onShowFault: () => setAlertOpen(true),
						})
					: null;
			const skillsSection = sectionPayload !== void 0 ? h(SkillsSection, { skills: sectionPayload.skills }) : null;
			const toolsSection =
				sectionPayload !== void 0
					? h(ToolsSection, { tools: sectionPayload.tools, connectedServers, query, searchInForce })
					: null;
			const bundlesSection = sectionPayload !== void 0 ? h(BundlesSection, { bundles: sectionPayload.bundles }) : null;

			/**
			 * Open or close the detail panel.
			 *
			 * One function for both input paths, because the row is `role="button"` and
			 * a role="button" that ignores Enter and Space is a keyboard trap in
			 * disguise: it takes a tab stop and then does nothing with it.
			 */
			const toggle = () => {
				// Opening is a request for detail, so it reads — the panel must show
				// what is true now, and opening the panel is the reader asking for it.
				if (!open) void run({ silent: true });
				setOpen((prev) => !prev);
			};

			return h(
				"div",
				{
					// This ref is the anchor the floating detail panel positions itself
					// against. It MUST be on a DOM node: without it `anchorRef.current`
					// stays null, `place()` returns before setting `pos`, and the panel
					// renders permanently `visibility: hidden`.
					ref: anchorRef,
					style: {
						display: "flex",
						flexDirection: "column",
						alignItems: "center",
						gap: 2,
						padding: "2px 0",
						// Content width, never `100%`: the composer dock is a shared flex row
						// and a full-width claim here would push every sibling widget and
						// leave the strip's own content off to the side.
						flex: "0 1 auto",
						minWidth: 0,
					},
				},
				// The whole row is the toggle: clicking anywhere in the strip opens or
				// closes the detail panel. No separate icon button needed.
				h(
					"div",
					{
						ref: rowRef,
						role: "button",
						tabIndex: 0,
						"aria-expanded": open,
						"aria-controls": "ability-strip-detail",
						"aria-label": open ? "收起明细" : "展开明细",
						title: open ? "收起明细" : "明细",
						onClick: toggle,
						onKeyDown: (event) => {
							// Enter and Space are what a button answers to. Space scrolls the
							// page by default, so it has to be prevented explicitly.
							if (event.key !== "Enter" && event.key !== " ") return;
							event.preventDefault();
							toggle();
						},
						// Returning focus to this row when the panel closes is part of the
						// dialog contract (the panel took focus when it opened), so a
						// keyboard user lands back where they started instead of being
						// dropped at the top of the document.
						onMouseDown: (event) => event.stopPropagation(),
						style: {
							display: "inline-flex",
							alignItems: "center",
							justifyContent: "center",
							gap: 5,
							minHeight: 22,
							flexWrap: "nowrap",
							maxWidth: "100%",
							cursor: "pointer",
						},
					},
					renderMcpChip(),
				),
				state.phase === "failed"
					? h(
							"div",
							{ style: { fontSize: 11.5, opacity: 0.75, padding: "2px 0" } },
							`读取失败：${state.error}`,
						)
					: null,
				// The detail floats above the page instead of pushing it: a fixed panel
				// anchored to this row. It is portalled to <body> so no ancestor's
				// overflow or stacking context can clip it. `document.body` is checked
				// because the portal target must exist before React can mount into it.
				open && payload !== void 0 && document.body !== null && document.body !== void 0
					? ReactDOM.createPortal(
							h(DetailPanel, {
								anchorRef,
								onClose: () => {
								setOpen(false);
								// Return focus to the toggle row: the panel took it when it
								// opened, so the reader should land back where they started.
								// A timeout lets the portal unmount before the anchor is
								// refocused; focusing an element on the same tick is fine too,
								// so this is defensive, not load-bearing.
								setTimeout(() => rowRef.current?.focus?.(), 0);
							},
								loadedAt: snapshotFresh ? payload.loadedAt : void 0,
								loading: state.refreshing === true,
								onRefresh: () => void run(),
								// The panel owns the Escape key, so it is also the only place that
								// can clear the search box: the capture-phase handler stops the
								// event before the input would see it.
								onClearSearch: () => setQuery(""),
								children: [
									h("div", { key: "status" }, h(StateBar, {
										tone: mcpView.tone,
										word: mcpView.word,
										note: mcpView.note,
										fault: mcpView.showFault,
										onShowFault: () => setAlertOpen(true),
									})),
									hasSearchableTools
										? h("div", { key: "search" }, h(SearchBox, { query, setQuery }))
										: null,
									h(
										SummaryRow,
										{
											key: "mcp",
											label: "MCP",
											icon: h(ui.IconGlobeOutlineRegular, { size: 13 }),
											summary: mcpView.summary,
											note: mcpView.note,
											badge: mcpView.badge,
											expanded: expandedRows.mcp === true,
											onToggle: () => toggleRow("mcp"),
										},
										mcpSection,
									),
									h(
										SummaryRow,
										{
											key: "skills",
											label: "技能",
											icon: h(ui.IconSkillOutlineRegular, { size: 13 }),
											summary: skillsSummary,
											note: "本会话可见的 skill 数量",
											badge: snapshotFresh && state.phase !== "failed" && payload.skills?.error === void 0 ? (payload.skills?.entries?.length ?? 0) : void 0,
											expanded: expandedRows.skills === true,
											onToggle: () => toggleRow("skills"),
										},
										skillsSection,
									),
									h(
										SummaryRow,
										{
											key: "tools",
											label: "工具",
											icon: h(ui.IconToolOutlineRegular, { size: 13 }),
											summary: toolsSummary,
											note: toolRowNote(payload.tools, payload.tools?.error !== void 0 || payload.tools === void 0),
											// No badge for a deployment catalog: that number is not this session's,
											// and the badge is the most count-looking slot on the row.
											badge:
												snapshotFresh &&
												state.phase !== "failed" &&
												payload.tools?.error === void 0 && payload.tools?.scope === "agent"
													? (payload.tools?.local?.length ?? 0)
													: void 0,
											expanded: expandedRows.tools === true,
											onToggle: () => toggleRow("tools"),
										},
										toolsSection,
									),
									h(
										SummaryRow,
										{
											key: "bundles",
											label: "插件包",
											icon: h(ui.IconCordisPluginOutlineRegular, { size: 13 }),
											summary: bundlesSummary,
											note: "profile 已启用的 bundle",
											badge: snapshotFresh && state.phase !== "failed" && payload.bundles?.error === void 0 ? bundleCount : void 0,
											expanded: expandedRows.bundles === true,
											onToggle: () => toggleRow("bundles"),
										},
										bundlesSection,
									),
									h(
										"details",
										{ key: "crit", style: { marginTop: 6 } },
										h(
											"summary",
											{ style: { fontSize: 10.5, opacity: 0.65, cursor: "pointer", padding: "3px 4px" } },
											"判据与限制（2 条）",
										),
										h(
											"div",
											{ style: { fontSize: 10.5, opacity: 0.7, lineHeight: 1.55, padding: "2px 4px 4px" } },
											"判据是工具注册表里存在 mcp__<server>__* 工具；注册表变化不会自动推送过来。读取发生在挂载、切换会话或预设、打开明细、点刷新这四件事上。",
											h("br"),
											"连不上、或连上但被本会话的工具限制挡住，都会让这个视图里没有它的工具——所以「本会话视图里没有」不等于「服务器没连上」。",
										),
									),
								],
							}),
							document.body,
						)
					: null,
				// The fault dialog is the one interruption this strip is allowed to make, and
				// only for independent failure evidence: a Loader row actually reached
				// `failed`. An active row with no tools in this agent's view is ambiguous
				// (connection failure OR tools.restrict), so it must stay a non-modal
				// "unknown" state.
				mcpFault
					? h(
							ui.Modal,
							{
								open: alertOpen,
								onClose: closeAlert,
								title: "MCP 客户端加载失败",
								closeLabel: "关闭",
								footer: h(
									ui.Button,
									{
										variant: "primary",
										size: "sm",
										onClick: closeAlert,
									},
									"知道了",
								),
							},
							h(
								"div",
								{ style: { display: "flex", flexDirection: "column", gap: 8, fontSize: 12.5 } },
								h(
									"div",
									{ style: { lineHeight: 1.6 } },
									`有 ${failedMcpRows.length} 个已启用的 MCP 客户端加载失败。`,
									"这不是「本会话视图里没有工具」：Loader 已经明确给出失败状态。",
								),
								h(
									"div",
									{ style: { display: "flex", flexDirection: "column", gap: 3 } },
											failedMcpRows.map((row) =>
												h(
													"div",
													{
														key: row.key ?? row.entryId,
														style: { fontSize: 12, padding: "2px 0" },
													},
													h(
														"div",
														{ style: { display: "flex", alignItems: "center", gap: 6 } },
														h(ui.IconWarningOutlineRegular, {
															size: 13,
															style: { color: "var(--dsw-alias-state-error-primary)" },
														}),
														h("span", { style: { fontWeight: 600 } }, rowLabel(row.entryId)),
														h(
															"span",
															{ style: { marginLeft: "auto", opacity: 0.6, fontSize: 11 } },
															row.fiberPhase ?? "无状态",
														),
													),
													// The host returns the real startup error in `diagnostic`; showing it here
													// is required — claiming the page cannot show it is a false statement.
													h(
														"div",
														{
															style: { paddingLeft: 19, opacity: 0.7, fontSize: 11.5, wordBreak: "break-word" },
														},
														row.diagnostic ?? "宿主未提供具体报错",
													),
												),
											),
											),
								h(
									"div",
									{ style: { opacity: 0.7, lineHeight: 1.6, fontSize: 11.5 } },
									// Do not name the host field to the reader, and do not frame a
									// structural absence as a one-off miss: preset composition
									// rows carry no error text by contract. Say what the
									// absence means and list the common causes.
									"若上面没有具体报错，说明这条失败没有可用的报错文本（preset 定义行按契约不带报错字段）；常见原因是服务器进程没起来、地址或鉴权配置错误、连接在启动后掉线。",
								),
							),
						)
					: null,
			);
		}

		/**
		 * The floating detail panel. Positioned above its anchor row and portalled to
		 * <body>, so opening it never changes the composer's height.
		 * @param props - anchor ref, close/refresh callbacks, and the sections.
		 */
		function DetailPanel({ anchorRef, onClose, loadedAt, loading, onRefresh, onClearSearch, children }) {
			const [pos, setPos] = React.useState(null);
			const posRef = React.useRef(null);
			const panelRef = React.useRef(null);
			const hasFocused = React.useRef(false);
			// `onClose` is a new function on every parent render. Holding it in a ref
			// keeps the outside-click effect from tearing down and re-adding its
			// listener on every render (a gap during which a mousedown could slip
			// through unnoticed).
			const onCloseRef = React.useRef(onClose);
			// Same treatment for the search clear: the Escape effect below runs once
			// (`[]`), so a captured callback identity would freeze the first render's.
			const clearSearchRef = React.useRef(onClearSearch);
			// Both are published in an effect rather than written during render: a ref
			// write while rendering is a side effect React may replay or discard.
			React.useEffect(() => {
				onCloseRef.current = onClose;
				clearSearchRef.current = onClearSearch;
			}, [onClose, onClearSearch]);

			// Place the panel from the anchor's live rect on open, and keep it placed
			// while the window resizes. `fixed` keeps it put when the page scrolls.
			// Upward with a floor, downward when the anchor sits too high: an anchor
			// near the top of the viewport has no room above it, and a panel whose
			// head (refresh/close buttons) is pushed off screen is a dead control.
			// The direction is decided once per placement with the anchor's live rect.
			React.useEffect(() => {
				const place = () => {
					const anchor = anchorRef.current;
					if (anchor === null) return;
					const next = computePlacement(anchor.getBoundingClientRect(), {
						width: window.innerWidth,
						height: window.innerHeight,
					});
					// Layout observers fire for changes that do not move the panel
					// (the composer dock resizing around it); re-rendering the whole
					// panel for an identical placement is pure waste, so compare first.
					const prev = posRef.current;
					if (
						prev !== null &&
						prev.left === next.left &&
						prev.width === next.width &&
						prev.maxHeight === next.maxHeight &&
						prev.top === next.top &&
						prev.bottom === next.bottom
					) {
						return;
					}
					posRef.current = next;
					setPos(next);
				};
				place();
				window.addEventListener("resize", place);
				// The composer dock can change height (a textarea growing, a banner), which
				// moves the anchor without a window resize — a fixed panel would then
				// hover at the old spot. Watching the anchor's own box re-places on layout
				// changes it can see; the window resize covers the rest.
				let observer = null;
				const observed = anchorRef.current?.parentElement ?? null;
				if (observed !== null && typeof ResizeObserver !== "undefined") {
					observer = new ResizeObserver(place);
					observer.observe(observed);
				}
				return () => {
					window.removeEventListener("resize", place);
					observer?.disconnect();
				};
			}, [anchorRef]);

			// Escape closes it. Capture phase plus stopPropagation keeps the composer's
			// own Escape handling from also firing while the panel is open. If the
			// fault Modal is also open, defer to it: it portals to <body> and owns
			// Escape as its dismissal key.
			React.useEffect(() => {
				const onKey = (event) => {
					if (event.key !== "Escape") return;
					// While an IME is composing, Escape belongs to the IME: it cancels the
					// composition. Acting on it here would close the panel mid-word, which
					// is the opposite of what the reader asked for. This must be a return
					// BEFORE both branches — guarding only the clear branch would fall
					// through to closing the panel instead.
					if (event.isComposing) return;
					// `aria-modal` distinguishes the fault Modal from this panel (which
					// is also `role="dialog"` but not modal).
					if (document.querySelector('[role="dialog"][aria-modal]')) return;
					// A filled search box is cleared BEFORE the panel closes: Escape
					// should undo the narrowest thing first, and closing the whole
					// panel would throw away the reader's place. This handler is on the
					// capture phase at `window`, so the input never sees the key — the
					// box is recognised by its data attribute instead of by focus.
					const target = event.target;
					if (
						target?.dataset?.abilityStripSearch !== void 0 &&
						typeof target.value === "string" &&
						target.value !== ""
					) {
						event.stopPropagation();
						clearSearchRef.current?.();
						return;
					}
					event.stopPropagation();
					onCloseRef.current();
				};
				window.addEventListener("keydown", onKey, true);
				return () => window.removeEventListener("keydown", onKey, true);
			}, []);

			// Move focus into the panel once it is placed. A dialog that opens and
			// leaves focus on the toggle button makes the reader tab across the whole
			// page to reach the first control; parking focus here is the dialog
			// contract. The anchor restores focus on close (in the parent's onClose).
			React.useEffect(() => {
				if (pos === null || hasFocused.current) return void 0;
				panelRef.current?.focus?.();
				hasFocused.current = true;
				return void 0;
			}, [pos]);

			// A click anywhere outside the panel closes it, like every other popover.
			// `mousedown` rather than `click`: a drag that starts inside and ends
			// outside (text selection) must not be read as an outside click. The
			// toggle button is excluded so pressing it once collapses the panel
			// instead of closing here and immediately reopening on that button's own
			// click.
			React.useEffect(() => {
				const onDown = (event) => {
					const panel = panelRef.current;
					if (panel === null) return;
					const target = event.target;
					if (panel.contains(target)) return;
					const anchor = anchorRef.current;
					if (anchor !== null && anchor.contains(target)) return;
					// Clicks inside the fault Modal must not close this panel: the Modal
					// portals to <body> and its mask/buttons are outside the anchor.
					if (target.closest?.('[role="dialog"][aria-modal], [data-ability-strip-modal-mask]')) return;
					onCloseRef.current();
				};
				window.addEventListener("mousedown", onDown);
				return () => window.removeEventListener("mousedown", onDown);
			}, [anchorRef]);

			return h(
				"div",
				{
					ref: panelRef,
					// Focusable so the panel can take focus when it opens (see the
					// focus effect above); the tab order then starts at its controls.
					tabIndex: -1,
					role: "dialog",
					"aria-label": "能力明细",
					id: "ability-strip-detail",
					style: {
						position: "fixed",
						boxSizing: "border-box",
						// Nothing is painted until the anchor has been measured, so the
						// panel never flashes at the wrong corner.
						...(pos === null ? { visibility: "hidden", top: 0, left: 0 } : pos),
						width: pos === null ? 480 : pos.width,
						maxHeight: pos === null ? 420 : pos.maxHeight,
						display: "flex",
						flexDirection: "column",
						gap: 2,
						padding: "8px 10px",
						zIndex: 60,
						outline: "none",
						background: "var(--dsw-alias-bg-layer-1, #fff)",
						color: "inherit",
						border: "1px solid var(--dsw-alias-border-l3, rgba(0,0,0,0.12))",
						borderRadius: "var(--dsw-radius-lg, 12px)",
						boxShadow: "0 10px 30px rgba(0, 0, 0, 0.14)",
						fontSize: 12,
					},
				},
				h(
					"div",
					{ style: { display: "flex", alignItems: "center", gap: 6 } },
					h(
						"span",
						{ style: { fontSize: 11, opacity: 0.6 } },
						loadedAt !== void 0 ? `读取于 ${loadedAt}` : "尚未记录读取时间",
					),
					h(
						"span",
						{ style: { marginLeft: "auto", display: "flex", alignItems: "center", gap: 2 } },
						h(
							ui.Button,
							{
								variant: "ghost",
								size: "sm",
								onClick: onRefresh,
								disabled: loading,
								"aria-label": "刷新能力信息",
								title: "重新读取",
							},
							h(ui.IconRefreshOutlineRegular, { size: 12 }),
						),
						h(
							ui.Button,
							{
								variant: "ghost",
								size: "sm",
								onClick: onClose,
								"aria-label": "关闭明细",
								title: "关闭",
							},
							h(ui.IconCloseOutlineRegular, { size: 12 }),
						),
					),
				),
				h(Divider, null),
				h("div", { style: { overflowY: "auto", minHeight: 0 } }, children),
			);
		}

		/**
		 * Client plugin body: dock the strip under the composer, in the same bar the
		 * `dsh-persona-dafeiyu` plugin uses.
		 *
		 * `conversation.input.dock` renders INSIDE the composer stack but BEFORE the
		 * input bar, so anything there sits above the box the reader types in.
		 * `conversation.composer.dock` is a child of the input bar's own dock element,
		 * which the bar renders after its input row — under the box.
		 * @param ctx - client root context.
		 */
		function apply(ctx) {
			const remote = ctx.remote;
			// `connection` is provided by the shipped client-connection plugin at
			// runtime (`ctx.provide("connection", handle)`), which is how the strip
			// reaches its own host half. Cordis gates the read behind the declared
			// name in `inject`.
			const connection = ctx.connection;
			ctx.slots.inject("conversation.composer.dock", () =>
				ctx.slots.register(
					{
						name: "conversation.composer.dock",
						id: "ability-strip",
						// The persona bar registers at 60; 65 keeps this strip directly
						// beneath it instead of depending on registration tie-breaking.
						order: 65,
						// `load` takes the session id as an argument rather than closing over
						// the inject face's one: the component already receives the session id
						// as a built-in standard prop, and that is the value it must read.
						inject: () => ({
							// The renderer calls this with `(sessionId, signal)`; the signal
							// reaches the host route read, so a superseded or unmounted read
							// can be cancelled instead of spending a Host request.
							load: (sessionId, signal) => loadAll(remote, sessionId, connection, signal),
						}),
					},
					RuntimeStrip,
				),
			);
		}

		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	},
});
