/**
 * dsh-subagent-wait-reminder — browser half: the row configuration page.
 *
 * Two checkboxes for the two reminder switches (`remindOnPoll`,
 * `remindOnWait`), saved through the plugins page's row form. Same three
 * contracts as dsh-read-img's page (see that file for the long form):
 *
 *   - the slot is keyed by `<package>#<row id>` —
 *     `dsh-subagent-wait-reminder#subagent-wait-reminder`, the row
 *     `cordis.patch.yml` declares. `plugins.item` is the official-plugin
 *     reserve and must not be used here.
 *   - `form.state.value` carries only the fields the Host marks
 *     `volatile()` — exactly `Config`'s two fields in `lib/index.js`. A
 *     write to any other path is refused by the settings service.
 *   - this page must never `replace` the section: it contributes only
 *     per-field `set` operations for values that actually changed, so a
 *     field this page does not know survives a save.
 *
 * Lazy-CJS bundle form: executing this script only registers the factory;
 * every module-body side effect lives inside it.
 */
window.__ModuleLoader__.load({
	id: "dsh-subagent-wait-reminder",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

		const React = require("react");
		const h = React.createElement;

		/** Locale namespace this plugin owns. */
		const NS = "subagentWaitReminder";

		/** Keyed slot the plugins page declares for one row's configuration. */
		const SLOT = "plugins.row.config";

		/** `<package>#<row id>`, matching the row in `cordis.patch.yml`. */
		const KEY = "dsh-subagent-wait-reminder#subagent-wait-reminder";

		/** The switches this page edits, in display order. Labels are locale keys. */
		const FIELDS = [
			{ path: "remindOnWait", label: "field.remindOnWait", hint: "hint.remindOnWait" },
			{ path: "remindOnPoll", label: "field.remindOnPoll", hint: "hint.remindOnPoll" },
		];

		/** Shipped defaults, mirroring `Config` in lib/index.js (`SWITCHES`). */
		const DEFAULTS = { remindOnPoll: false, remindOnWait: true };

		/** Effective value of one field: the saved value, else the shipped default. */
		function effectiveOf(section, path) {
			const saved = section?.[path];
			return saved === undefined ? DEFAULTS[path] === true : saved === true;
		}

		/**
		 * Draft values as the checkboxes hold them: saved value when present,
		 * shipped default otherwise — so an untouched row shows poll off /
		 * wait on, matching what the plugin actually runs.
		 * @param {Record<string, unknown> | undefined} value - accepted section.
		 */
		function draftOf(value) {
			const section = value ?? {};
			return {
				remindOnPoll: effectiveOf(section, "remindOnPoll"),
				remindOnWait: effectiveOf(section, "remindOnWait"),
			};
		}

		/**
		 * Turn one draft into path operations (changed booleans only).
		 * @param {ReturnType<typeof draftOf>} draft
		 * @param {Record<string, unknown> | undefined} value - accepted section.
		 * @returns {{ ops: Array<{ op: string, path: string[], value: unknown }> }}
		 */
		function editsOf(draft, value) {
			const section = value ?? {};
			const ops = [];
			for (const field of FIELDS) {
				if (draft[field.path] !== effectiveOf(section, field.path)) {
					ops.push({ op: "set", path: [field.path], value: draft[field.path] === true });
				}
			}
			return { ops };
		}

		/**
		 * The row's configuration page.
		 * @param {{ t: Function, view: string, form?: { state: any, mutate: Function } }} props
		 */
		function ConfigPage({ t, view, form }) {
			const snapshot = form === undefined ? undefined : form.state;
			const revision = snapshot === undefined ? undefined : snapshot.revision;

			// The latest accepted section, read inside handlers without re-binding them
			// on every refresh.
			const valueRef = React.useRef(undefined);
			valueRef.current = snapshot === undefined ? undefined : snapshot.value;

			const [draft, setDraft] = React.useState(() => draftOf(undefined));
			const [busy, setBusy] = React.useState(false);
			const [notice, setNotice] = React.useState(null);

			// Re-seed when the Host accepts a new section (first load included). Keying
			// on the revision rather than on the value keeps a describe refresh — this
			// page's owner or another window — from discarding a half-toggled box.
			React.useEffect(() => {
				setDraft(draftOf(valueRef.current));
				setNotice(null);
			}, [revision]);

			async function save() {
				if (form === undefined) return;
				const { ops } = editsOf(draft, valueRef.current);
				if (ops.length === 0) {
					setNotice(t("unchanged"));
					return;
				}
				setBusy(true);
				try {
					const accepted = await form.mutate(ops, revision);
					setNotice(accepted === true ? t("saved") : t("refused"));
				} catch (cause) {
					setNotice(t("failed", { reason: String(cause?.message ?? cause) }));
				} finally {
					setBusy(false);
				}
			}

			if (view !== "page") return null;
			if (form === undefined || snapshot === undefined) {
				return h("p", { style: { fontSize: "12px", opacity: 0.7 } }, t("unavailable"));
			}
			if (snapshot.status === "unavailable") {
				return h("p", { style: { fontSize: "12px", opacity: 0.7 } }, t("forbidden"));
			}

			const loading = snapshot.status === "loading";
			const locked = loading || busy || snapshot.writable === false;

			return h(
				"div",
				{ style: { display: "flex", flexDirection: "column", gap: "14px", maxWidth: "520px" } },
				...FIELDS.map((field) =>
					h(
						"label",
						{ key: field.path, style: { display: "flex", flexDirection: "column", gap: "4px" } },
						h(
							"span",
							{ style: { display: "flex", alignItems: "center", gap: "8px", fontSize: "12px" } },
							h("input", {
								type: "checkbox",
								checked: draft[field.path] === true,
								disabled: locked,
								onChange: (event) =>
									setDraft((current) => ({ ...current, [field.path]: event.target.checked })),
							}),
							t(field.label),
						),
						h("span", { style: { fontSize: "11px", opacity: 0.6 } }, t(field.hint)),
					),
				),
				h(
					"div",
					{ style: { display: "flex", alignItems: "center", gap: "10px" } },
					h(
						"button",
						{ type: "button", disabled: locked, onClick: save, style: BUTTON_STYLE },
						busy ? t("saving") : t("save"),
					),
					notice === null ? null : h("span", { style: { fontSize: "12px", opacity: 0.8 } }, notice),
				),
				snapshot.writable === false
					? h("p", { style: { fontSize: "11px", opacity: 0.6 } }, t("readonly"))
					: null,
			);
		}

		const BUTTON_STYLE = {
			padding: "6px 14px",
			borderRadius: "6px",
			border: "1px solid rgba(127,127,127,0.45)",
			background: "transparent",
			color: "inherit",
			font: "inherit",
			cursor: "pointer",
		};

		/**
		 * Page copy. Both baseline locales, because `locale.register` takes the pair
		 * in one call.
		 */
		const DICTIONARIES = {
			zh: {
				"field.remindOnPoll": "状态查询提醒（list_agents 后）",
				"hint.remindOnPoll": "关闭是出厂值：状态查询很频繁，该提醒最吵。完成通知会自动送达",
				"field.remindOnWait": "等待提醒（wait_agent 后）",
				"hint.remindOnWait": "开启是出厂值：反复等待是本插件要治的问题。完成通知会自动送达",
				save: "保存",
				saving: "保存中…",
				saved: "已保存，下一次提醒判定生效",
				unchanged: "没有需要保存的修改",
				refused: "Host 没有接受这次写入",
				failed: "保存失败：{reason}",
				unavailable: "Host 没有为这一行提供可编辑的表单。",
				forbidden: "当前客户端看不到这个插件的配置。",
				readonly: "配置文件不接受写入（可能被更高层覆盖或是只读 profile）。",
			},
			en: {
				"field.remindOnPoll": "Status-check reminder (after list_agents)",
				"hint.remindOnPoll": "Off by default: status checks are frequent and this was the noisy one. Completion notices arrive by themselves",
				"field.remindOnWait": "Wait reminder (after wait_agent)",
				"hint.remindOnWait": "On by default: repeated waits are the failure this plugin exists for. Completion notices arrive by themselves",
				save: "Save",
				saving: "Saving…",
				saved: "Saved; applies to the next reminder decision",
				unchanged: "Nothing to save",
				refused: "The Host did not accept this write",
				failed: "Save failed: {reason}",
				unavailable: "The Host offered no editable form for this row.",
				forbidden: "This client cannot see the plugin's configuration.",
				readonly: "The document refuses writes (it may be overridden by a higher layer or read-only).",
			},
		};

		/** Declared services: the slot surface and the locale surface that supplies `t`. */
		const inject = ["slots", "locale"];

		/** @param {any} ctx - client root context. */
		function apply(ctx) {
			ctx.effect(() => ctx.locale.register(NS, DICTIONARIES));
			// `slots.inject` waits for the plugins page to declare the child slot, so
			// this registration survives the page loading after us.
			ctx.slots.inject(SLOT, () =>
				ctx.slots.register({ name: SLOT, key: KEY, locale: NS }, ConfigPage),
			);
		}

		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	},
});
