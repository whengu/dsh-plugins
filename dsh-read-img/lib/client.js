/**
 * dsh-read-img — browser half: the row configuration page.
 *
 * The plugins page renders a **配置** control on the `read-img` row and hands the
 * contributed component that row's form (`form.state` / `form.mutate`), so the
 * vision endpoint can be changed without editing the profile by hand. Only the
 * `page` view is contributed: a row's `summary` view is used by the detail page
 * solely as a fallback when the package has no description, and this one has one.
 *
 * Three contracts this file depends on, rather than guessing:
 *
 *   - the slot is keyed by `<package>#<row id>` — `dsh-read-img#read-img`, the row
 *     `cordis.patch.yml` declares. `plugins.item` is the official-plugin reserve
 *     and must not be used here.
 *   - `form.state.value` carries only the fields the Host marks `volatile()`, so
 *     what this page can edit is exactly `lib/index.js`'s `LIVE_FIELDS`. A write
 *     to any other path is refused by the settings service.
 *   - the secret never rides a response. `form.state.value.apiKey` is always
 *     absent, so an empty key input means "keep the stored one" — it contributes
 *     no operation at all, which is also why this page must never `replace` the
 *     section: that would drop the key it cannot restate.
 *
 * Lazy-CJS bundle form: executing this script only registers the factory; every
 * module-body side effect lives inside it.
 */
window.__ModuleLoader__.load({
	id: "dsh-read-img",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

		const React = require("react");
		const h = React.createElement;

		/** Locale namespace this plugin owns. */
		const NS = "readImg";

		/** Keyed slot the plugins page declares for one row's configuration. */
		const SLOT = "plugins.row.config";

		/** `<package>#<row id>`, matching the row in `cordis.patch.yml`. */
		const KEY = "dsh-read-img#read-img";

		/** The fields this page edits, in display order. Labels are locale keys. */
		const FIELDS = [
			{ path: "baseURL", type: "text", label: "field.baseURL", hint: "hint.baseURL" },
			{ path: "model", type: "text", label: "field.model", hint: "hint.model" },
			{ path: "maxTokens", type: "number", label: "field.maxTokens", hint: "hint.maxTokens" },
			{ path: "apiKey", type: "password", label: "field.apiKey", hint: "hint.apiKey" },
		];

		const INPUT_STYLE = {
			padding: "6px 8px",
			borderRadius: "6px",
			border: "1px solid rgba(127,127,127,0.35)",
			background: "transparent",
			color: "inherit",
			font: "inherit",
		};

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
		 * Draft values as the inputs hold them: strings everywhere, and the secret
		 * deliberately blank because the Host never sends the stored one back.
		 * @param {Record<string, unknown> | undefined} value - accepted section.
		 */
		function draftOf(value) {
			const section = value ?? {};
			const text = (field) => (typeof section[field] === "string" ? section[field] : "");
			const maxTokens = section.maxTokens;
			return {
				baseURL: text("baseURL"),
				model: text("model"),
				maxTokens: maxTokens === undefined || maxTokens === null ? "" : String(maxTokens),
				apiKey: "",
				clearApiKey: false,
			};
		}

		/**
		 * Turn one draft into path operations, or name the field that blocks it.
		 * @param {ReturnType<typeof draftOf>} draft
		 * @param {Record<string, unknown> | undefined} value - accepted section.
		 * @returns {{ ops: Array<{ op: string, path: string[], value: unknown }>, invalid?: string }}
		 */
		function editsOf(draft, value) {
			const section = value ?? {};
			const baseURL = draft.baseURL.trim();
			const model = draft.model.trim();
			if (baseURL.length === 0) return { ops: [], invalid: "invalid.baseURL" };
			if (model.length === 0) return { ops: [], invalid: "invalid.model" };
			const maxTokens = Number(draft.maxTokens);
			if (!Number.isInteger(maxTokens) || maxTokens <= 0) return { ops: [], invalid: "invalid.maxTokens" };

			const ops = [];
			if (baseURL !== section.baseURL) ops.push({ op: "set", path: ["baseURL"], value: baseURL });
			if (model !== section.model) ops.push({ op: "set", path: ["model"], value: model });
			if (maxTokens !== section.maxTokens) ops.push({ op: "set", path: ["maxTokens"], value: maxTokens });
			// Blank input keeps the stored secret: it never travels back, so there is
			// nothing to compare against and nothing safe to restate. Clearing is
			// the explicit opt-in below, and it wins over anything typed.
			const apiKey = draft.apiKey.trim();
			if (draft.clearApiKey === true) ops.push({ op: "set", path: ["apiKey"], value: "" });
			else if (apiKey.length > 0) ops.push({ op: "set", path: ["apiKey"], value: apiKey });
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
			// page's owner or another window — from discarding a half-typed row.
			React.useEffect(() => {
				setDraft(draftOf(valueRef.current));
				setNotice(null);
			}, [revision]);

			async function save() {
				if (form === undefined) return;
				const { ops, invalid } = editsOf(draft, valueRef.current);
				if (invalid !== undefined) {
					setNotice(t(invalid));
					return;
				}
				if (ops.length === 0) {
					setNotice(t("unchanged"));
					return;
				}
				setBusy(true);
				try {
					const accepted = await form.mutate(ops, revision);
					if (accepted === true) {
						setNotice(t("saved"));
						setDraft((current) => ({ ...current, apiKey: "", clearApiKey: false }));
					} else {
						setNotice(t("refused"));
					}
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
				{ style: { display: "flex", flexDirection: "column", gap: "12px", maxWidth: "520px" } },
				...FIELDS.map((field) =>
					h(
						"label",
						{ key: field.path, style: { display: "flex", flexDirection: "column", gap: "4px" } },
						h("span", { style: { fontSize: "12px", opacity: 0.75 } }, t(field.label)),
						h("input", {
							type: field.type,
							value: draft[field.path],
							disabled: locked,
							autoComplete: "off",
							spellCheck: false,
							onChange: (event) =>
								setDraft((current) => ({ ...current, [field.path]: event.target.value })),
							style: INPUT_STYLE,
						}),
						h("span", { style: { fontSize: "11px", opacity: 0.6 } }, t(field.hint)),
					),
				),
				h(
					"label",
					{ style: { display: "flex", alignItems: "center", gap: "8px", fontSize: "12px" } },
					h("input", {
						type: "checkbox",
						checked: draft.clearApiKey === true,
						disabled: locked,
						onChange: (event) =>
							setDraft((current) => ({ ...current, clearApiKey: event.target.checked })),
					}),
					t("clearApiKey"),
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

		/**
		 * Page copy. Both baseline locales, because `locale.register` takes the pair
		 * in one call.
		 */
		const DICTIONARIES = {
			zh: {
				"field.baseURL": "接口地址（baseURL）",
				"hint.baseURL": "OpenAI 兼容端点，插件会自动追加 /chat/completions",
				"field.model": "模型 id",
				"hint.model": "该端点提供的视觉模型",
				"field.maxTokens": "最大输出 tokens",
				"hint.maxTokens": "正整数；开启思考时与推理共用这份预算",
				"field.apiKey": "API Key",
				"hint.apiKey": "留空保持不变（已存的密钥不会回显）；勾选下方可清除",
				clearApiKey: "清除已保存的 API Key（勾选后保存即清空，忽略上方输入）",
				save: "保存",
				saving: "保存中…",
				saved: "已保存，下一次 read_img 生效",
				unchanged: "没有需要保存的修改",
				refused: "Host 没有接受这次写入",
				failed: "保存失败：{reason}",
				unavailable: "Host 没有为这一行提供可编辑的表单。",
				forbidden: "当前客户端看不到这个插件的配置。",
				readonly: "配置文件不接受写入（可能被更高层覆盖或是只读 profile）。",
				"invalid.baseURL": "接口地址不能为空",
				"invalid.model": "模型 id 不能为空",
				"invalid.maxTokens": "最大输出 tokens 必须是正整数",
			},
			en: {
				"field.baseURL": "Endpoint (baseURL)",
				"hint.baseURL": "OpenAI-compatible endpoint; /chat/completions is appended",
				"field.model": "Model id",
				"hint.model": "The vision model that endpoint serves",
				"field.maxTokens": "Max output tokens",
				"hint.maxTokens": "Positive integer; thinking shares this budget when enabled",
				"field.apiKey": "API key",
				"hint.apiKey": "Leave blank to keep the stored key — it is never sent back; tick below to clear it",
				clearApiKey: "Clear the stored API key (saving clears it; the box above is ignored)",
				save: "Save",
				saving: "Saving…",
				saved: "Saved; applies to the next read_img call",
				unchanged: "Nothing to save",
				refused: "The Host did not accept this write",
				failed: "Save failed: {reason}",
				unavailable: "The Host offered no editable form for this row.",
				forbidden: "This client cannot see the plugin's configuration.",
				readonly: "The document refuses writes (it may be overridden by a higher layer or read-only).",
				"invalid.baseURL": "The endpoint cannot be blank",
				"invalid.model": "The model id cannot be blank",
				"invalid.maxTokens": "Max output tokens must be a positive integer",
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
