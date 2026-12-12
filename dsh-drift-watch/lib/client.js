/**
 * dsh-drift-watch — browser half: the row configuration page.
 *
 * The plugins page renders a **配置** control on the `drift-watch` row and hands
 * the contributed component that row's form (`form.state` / `form.mutate`), so
 * the judge endpoint, its criteria, the fixed reminder and the correction
 * cadence can all be changed without editing the profile by hand.
 *
 * Three contracts this file depends on, rather than guessing:
 *
 *   - the slot is keyed by `<package>#<row id>` — `dsh-drift-watch#drift-watch`,
 *     the row `cordis.patch.yml` declares.
 *   - `form.state.value` carries only the fields the Host marks `volatile()`, so
 *     what this page can edit is exactly `lib/settings.js`'s `LIVE_FIELDS`. A
 *     write to any other path is refused by the settings service.
 *   - the secret never rides a response. `form.state.value.apiKey` is always
 *     absent, so an empty key input means "keep the stored one".
 *
 * v0.6 keeps exactly fourteen config fields; one (`enabled`) is an activation
 * gate and is not live, the other thirteen are on this page. The page imposes
 * the same integer floors and ceilings as the Host schema in `lib/index.js`
 * (`intervalModelCalls >= 30`, `maxPerSession >= 0`, `timeoutMs <= 2147483647`,
 * `maxTokens >= 1` with no ceiling). `reviewReminder` carries fixed text: there
 * is no placeholder vocabulary and therefore no placeholder validation.
 *
 * Layout of this module, in dependency order:
 *
 *   1. vocabulary — slot/locale ids;
 *   2. the field table — every editable field with its type and bounds, plus
 *      the single `TYPE_TO_CONTROL` map that decides how each type is drawn.
 *      Keeping that mapping as data is what makes "a field rendered as the
 *      wrong control" impossible to reintroduce: a new type has to be added to
 *      the map, and `test/client.test.mjs` asserts every descriptor type is
 *      covered.
 *   3. the form model — `draftOf` / `editsOf`, pure and exported for tests;
 *   4. the renderer — a small switch over control types, nothing else;
 *   5. the page — submission, notices, and the disabled states;
 *   6. locale dictionaries and the client plugin entry.
 *
 * Lazy-CJS bundle form: executing this script only registers the factory; every
 * module-body side effect lives inside it.
 */
window.__ModuleLoader__.load({
	id: "dsh-drift-watch",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;

		const React = require("react");
		const h = React.createElement;

		// ---- 1. vocabulary ---------------------------------------------------

		/** Locale namespace this plugin owns. */
		const NS = "driftWatch";

		/** Keyed slot the plugins page declares for one row's configuration. */
		const SLOT = "plugins.row.config";

		/** `<package>#<row id>`, matching the row in `cordis.patch.yml`. */
		const KEY = "dsh-drift-watch#drift-watch";

		/**
		 * The largest `timeoutMs` the Host accepts (`AbortSignal.timeout`'s own
		 * ceiling, mirrored from `lib/settings.js`'s `TIMEOUT_MAX`). Duplicated
		 * because a browser bundle cannot import the Host half;
		 * `test/client.test.mjs` compares the two.
		 */
		const TIMEOUT_MAX = 2_147_483_647;

		// ---- 2. the field table ----------------------------------------------

		/**
		 * How each field type is drawn. One row per type; `controlTypeOf` only
		 * looks here, so a type without a control is a visible omission in this
		 * table rather than a silent fall-through inside a renderer.
		 */
		const TYPE_TO_CONTROL = Object.freeze({
			text: "text",
			number: "number",
			password: "password",
			textarea: "textarea",
			boolean: "checkbox",
		});

		/**
		 * The editable surface, grouped in reading order. `label`/`hint` are locale
		 * keys; `min`/`max` mirror the Host schema's integer bounds exactly.
		 */
		const GROUPS = [
			{
				key: "group.judge",
				fields: [
					{ path: "baseURL", type: "text", label: "field.baseURL", hint: "hint.baseURL" },
					{ path: "model", type: "text", label: "field.model", hint: "hint.model" },
					{ path: "followSessionModel", type: "boolean", label: "field.followSessionModel", hint: "hint.followSessionModel" },
					{ path: "apiKey", type: "password", label: "field.apiKey", hint: "hint.apiKey" },
					{ path: "maxTokens", type: "number", min: 1, label: "field.maxTokens", hint: "hint.maxTokens" },
					{ path: "timeoutMs", type: "number", min: 1, max: TIMEOUT_MAX, label: "field.timeoutMs", hint: "hint.timeoutMs" },
				],
			},
			{
				key: "group.cadence",
				fields: [
					{ path: "intervalModelCalls", type: "number", min: 30, label: "field.intervalModelCalls", hint: "hint.intervalModelCalls" },
					{ path: "reviewPrompt", type: "textarea", rows: 10, label: "field.reviewPrompt", hint: "hint.reviewPrompt" },
					{ path: "reviewReminder", type: "textarea", rows: 6, label: "field.reviewReminder", hint: "hint.reviewReminder" },
				],
			},
			{
				key: "group.erasure",
				fields: [
					{ path: "includeToolResults", type: "boolean", label: "field.includeToolResults", hint: "hint.includeToolResults" },
				],
			},
			{
				key: "group.budget",
				fields: [
					{ path: "maxPerSession", type: "number", min: 0, label: "field.maxPerSession", hint: "hint.maxPerSession" },
					{ path: "includeSubagents", type: "boolean", label: "field.includeSubagents", hint: "hint.includeSubagents" },
					{ path: "active", type: "boolean", label: "field.active", hint: "hint.active" },
				],
			},
		];

		const FIELDS = GROUPS.flatMap((group) => group.fields);

		/**
		 * The control one field descriptor needs.
		 *
		 * @param {{ type: string }} field
		 * @returns {string}
		 */
		function controlTypeOf(field) {
			// A type added to GROUPS without a mapping here would render as a plain
			// text box; the test suite asserts the table covers every used type.
			return TYPE_TO_CONTROL[field.type] ?? "text";
		}

		/**
		 * Names used by a `{{name}}` template. The pattern deliberately matches the
		 * Host runtime's `readReminder`, so the page and the live config agree on
		 * what counts as a placeholder.
		 *
		 * Not exported: the page rejects placeholders, it does not advertise a
		 * substitution vocabulary.
		 *
		 * @param {string} template
		 * @returns {string[]}
		 */
		function placeholdersOf(template) {
			const seen = new Set();
			for (const match of String(template ?? "").matchAll(/\{\{([A-Za-z][A-Za-z0-9_]*)\}\}/g)) seen.add(match[1]);
			return [...seen];
		}

		// ---- 3. the form model (pure, exported for tests) ---------------------

		/**
		 * Draft values as the inputs hold them: strings everywhere, booleans as
		 * booleans, and the secret deliberately blank because the Host never sends
		 * the stored one back.
		 *
		 * @param {Record<string, unknown> | undefined} value - accepted section.
		 */
		function draftOf(value) {
			const section = value ?? {};
			const draft = { clearApiKey: false };
			for (const field of FIELDS) {
				const current = section[field.path];
				const control = controlTypeOf(field);
				if (control === "checkbox") draft[field.path] = current === true;
				// The Host never echoes a secret, and this page must not either: an
				// empty box is the only honest representation of "one is stored".
				else if (control === "password") draft[field.path] = "";
				else draft[field.path] = current === undefined || current === null ? "" : String(current);
			}
			return draft;
		}

		/**
		 * Turn one draft into path operations, or name what blocks it.
		 *
		 * A blank number or secret means "leave it alone": the Host never echoes
		 * the stored secret, and an empty number input must not become a write of
		 * something that is not a number. Blank text restores the plugin default
		 * where the Host maps an empty string back to its shipped value (the
		 * criteria and the reminder).
		 *
		 * `reviewReminder` is fixed text: any `{{name}}` is refused here, with the
		 * same pattern the Host runtime uses. Letting one through would save a
		 * value that `resolveConfig` rejects, pausing every correction check until
		 * the user edits it again.
		 *
		 * @param {Record<string, any>} draft
		 * @param {Record<string, unknown> | undefined} value - accepted section.
		 * @returns {{ ops: Array<{ op: string, path: string[], value: unknown }>, invalid?: string, params?: Record<string, string> }}
		 */
		function editsOf(draft, value) {
			const section = value ?? {};
			const ops = [];
			const set = (path, next) => ops.push({ op: "set", path: [path], value: next });

			// A blank endpoint or model means "do not review" in the Host, so the
			// page must accept it: refusing here would make a profile value the Host
			// considers valid block every other field from being saved.

			for (const field of FIELDS) {
				const control = controlTypeOf(field);
				if (control === "number") {
					const raw = String(draft[field.path] ?? "").trim();
					// Blank keeps the accepted value, exactly like a blank secret.
					if (raw.length === 0) continue;
					const next = Number(raw);
					if (Number.isSafeInteger(next) === false || next < (field.min ?? 1) || (field.max !== undefined && next > field.max)) {
						return { ops: [], invalid: "invalid.number", params: { field: field.path } };
					}
					if (next !== section[field.path]) set(field.path, next);
				} else if (control === "checkbox") {
					const next = draft[field.path] === true;
					if (next !== (section[field.path] === true)) set(field.path, next);
				} else if (control === "password") {
					const secret = String(draft[field.path] ?? "").trim();
					if (draft.clearApiKey === true && secret.length === 0) set(field.path, "");
					else if (secret.length > 0) set(field.path, secret);
				} else {
					const next = String(draft[field.path] ?? "").trim();
					if (field.path === "reviewReminder") {
						const names = placeholdersOf(next);
						if (names.length > 0) {
							return { ops: [], invalid: "invalid.placeholder", params: { names: names.join("、") } };
						}
					}
					if (next !== String(section[field.path] ?? "")) set(field.path, next);
				}
			}

			return { ops };
		}

		// ---- 4. the renderer -------------------------------------------------

		const BORDER = "1px solid var(--dsw-alias-separator-secondary, rgba(127,127,127,0.35))";
		const TEXT = "var(--dsw-alias-text-primary, inherit)";
		const MUTED = "var(--dsw-alias-text-secondary, rgba(127,127,127,0.9))";
		const SURFACE = "var(--dsw-alias-bg-secondary, transparent)";

		const INPUT_STYLE = { padding: "6px 8px", borderRadius: "6px", border: BORDER, background: SURFACE, color: TEXT, font: "inherit" };
		const BUTTON_STYLE = { padding: "6px 14px", borderRadius: "6px", border: BORDER, background: "transparent", color: TEXT, font: "inherit", cursor: "pointer" };
		const LABEL_STYLE = { display: "flex", flexDirection: "column", gap: "4px" };
		const CAPTION_STYLE = { fontSize: "12px", color: MUTED };
		const HINT_STYLE = { fontSize: "11px", color: MUTED };
		const CLEAR_ROW_STYLE = { display: "flex", alignItems: "center", gap: "6px", fontSize: "12px", color: MUTED };

		/** The editor for one control type. Each branch owns exactly one control. */
		function renderControl(control, field, draft, setDraft, locked) {
			const value = draft[field.path];
			const onChange = (read) => (event) => setDraft((current) => ({ ...current, [field.path]: read(event) }));

			if (control === "checkbox") {
				return h("input", {
					type: "checkbox",
					checked: value === true,
					disabled: locked,
					onChange: onChange((event) => event.target.checked),
				});
			}
			if (control === "textarea") {
				return h("textarea", {
					value,
					rows: field.rows ?? 4,
					disabled: locked,
					spellCheck: false,
					onChange: onChange((event) => event.target.value),
					style: { ...INPUT_STYLE, fontFamily: "inherit", resize: "vertical" },
				});
			}
			return h("input", {
				type: control,
				value,
				disabled: locked,
				autoComplete: "off",
				spellCheck: false,
				onChange: onChange((event) => event.target.value),
				style: INPUT_STYLE,
			});
		}

		/** One labelled field, plus its hint and the secret's clear switch. */
		function renderField(field, draft, setDraft, locked, t) {
			const control = controlTypeOf(field);
			const hint = field.hint === undefined ? null : h("span", { style: HINT_STYLE }, t(field.hint));
			const caption = h("span", { style: CAPTION_STYLE }, t(field.label));

			if (control === "checkbox") {
				return h(
					"div",
					{ key: field.path, style: { display: "flex", flexDirection: "column", gap: "2px" } },
					h("label", { style: { display: "flex", alignItems: "center", gap: "8px" } }, renderControl(control, field, draft, setDraft, locked), caption),
					hint,
				);
			}

			const clear = control === "password"
				? h(
					"label",
					{ style: CLEAR_ROW_STYLE },
					h("input", {
						type: "checkbox",
						checked: draft.clearApiKey === true,
						disabled: locked,
						onChange: (event) => setDraft((current) => ({ ...current, clearApiKey: event.target.checked })),
					}),
					t("clearApiKey"),
				)
				: null;

			return h(
				"div",
				{ key: field.path, style: LABEL_STYLE },
				caption,
				renderControl(control, field, draft, setDraft, locked),
				hint,
				clear,
			);
		}

		// ---- 5. the page -----------------------------------------------------

		/**
		 * The row's configuration page.
		 * @param {{ t: Function, view: string, form?: { state: any, mutate: Function } }} props
		 */
		function ConfigPage({ t, view, form }) {
			const snapshot = form === undefined ? undefined : form.state;
			const revision = snapshot === undefined ? undefined : snapshot.revision;

			// The latest accepted section, read inside handlers without re-binding
			// them on every refresh.
			const valueRef = React.useRef(undefined);
			valueRef.current = snapshot === undefined ? undefined : snapshot.value;

			const [draft, setDraft] = React.useState(() => draftOf(undefined));
			const [busy, setBusy] = React.useState(false);
			const [notice, setNotice] = React.useState(null);

			// Re-seed when the Host accepts a new section (first load included). Keyed
			// on the revision rather than the value so a describe refresh from another
			// window cannot discard a half-typed form.
			React.useEffect(() => {
				setDraft(draftOf(valueRef.current));
				setNotice(null);
			}, [revision]);

			async function save() {
				if (form === undefined) return;
				const { ops, invalid, params } = editsOf(draft, valueRef.current);
				if (invalid !== undefined) {
					setNotice(t(invalid, params));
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
				return h("p", { style: CAPTION_STYLE }, t("unavailable"));
			}
			if (snapshot.status === "unavailable") {
				return h("p", { style: CAPTION_STYLE }, t("forbidden"));
			}

			const locked = snapshot.status === "loading" || busy || snapshot.writable === false;

			return h(
				"div",
				{ style: { display: "flex", flexDirection: "column", gap: "18px", maxWidth: "640px" } },
				...GROUPS.map((group) =>
					h(
						"section",
						{ key: group.key, style: { display: "flex", flexDirection: "column", gap: "10px" } },
						h("h4", { style: { margin: 0, fontSize: "13px", color: TEXT } }, t(group.key)),
						...group.fields.map((field) => renderField(field, draft, setDraft, locked, t)),
					),
				),
				h(
					"div",
					{ style: { display: "flex", alignItems: "center", gap: "10px" } },
					h("button", { type: "button", disabled: locked, onClick: save, style: BUTTON_STYLE }, busy ? t("saving") : t("save")),
					notice === null ? null : h("span", { style: { fontSize: "12px", color: MUTED } }, notice),
				),
				snapshot.writable === false ? h("p", { style: HINT_STYLE }, t("readonly")) : null,
			);
		}

		// ---- 6. locale and the plugin entry ----------------------------------

		/**
		 * Page copy. Both baseline locales, because `locale.register` takes the pair
		 * in one call.
		 */
		const DICTIONARIES = {
			zh: {
				"group.judge": "判定模型",
				"group.cadence": "纠偏节奏",
				"group.erasure": "剔除规则",
				"group.budget": "预算",
				"field.baseURL": "判定端点地址（baseURL）",
				"hint.baseURL": "OpenAI 兼容根地址，插件自己拼 /chat/completions。留空 = 不送审（计数照常）",
				"field.model": "专用判定模型 id",
				"hint.model": "默认用它做判定；开启跟随会话模型时以会话请求头里的模型为准，取不到回落到这里。留空 = 不送审。",
				"field.followSessionModel": "跟随会话模型",
				"hint.followSessionModel": "开：判定用当前会话请求头里的模型；关（默认）：固定用上面的专用判定模型。端点与密钥仍来自本页。",
				"field.apiKey": "API Key",
				"hint.apiKey": "留空保持已存的密钥；密钥不会回显",
				clearApiKey: "清除已存密钥",
				"field.maxTokens": "判定输出上限（tokens）",
				"hint.maxTokens": "判定模型先思考再回答，思考与结论共用这份预算。给足，默认 60000；schema 不设上限。",
				"field.timeoutMs": "判定超时（毫秒）",
				"hint.timeoutMs": "单次判定从发出到读完的最长耗时，默认 180000；超时按失败处理：不插话。",
				"field.intervalModelCalls": "每多少次模型调用检查一次",
				"hint.intervalModelCalls": "按产出了持久 assistant/message 的模型调用计，下限 30；到点读整段当前会话。",
				"field.reviewPrompt": "判定准则",
				"hint.reviewPrompt": "只配置判定准则；输出契约（只认 verdict 的 JSON）由插件追加，改不了。",
				"field.reviewReminder": "纠偏提醒文案",
				"hint.reviewReminder": "固定文案，判定为 drifting 时原样投递；没有占位符，留空回内置文案。",
				"field.includeToolResults": "把工具输出也送审",
				"hint.includeToolResults": "关（默认）：工具输出整条擦除，只留 callId 与 isError；开：逐字全送，不截断。工具输出是唯一可整条擦除的内容。",
				"field.maxPerSession": "每会话最多插话次数",
				"hint.maxPerSession": "用尽后仍按间隔送审，只是不再插话；0 = 只检查、永不插话。",
				"field.includeSubagents": "也盯子会话",
				"hint.includeSubagents": "默认只盯主会话（origin 不是 subagent）；打开后子会话独立计数、独立投递预算。",
				"field.active": "启用纠偏检查",
				"hint.active": "运行期总开关：关闭后停止调度与投递，计数保留；改回即恢复，不需要重载。",
				save: "保存",
				saving: "保存中…",
				saved: "已保存，立即生效",
				unchanged: "没有需要保存的修改",
				refused: "Host 没有接受这次写入",
				failed: "保存失败：{reason}",
				unavailable: "Host 没有为这一行提供可编辑的表单。",
				forbidden: "当前客户端看不到这个插件的配置。",
				readonly: "配置文件不接受写入（可能被更高层覆盖或是只读 profile）。",
				"invalid.number": "{field} 必须是整数，且在允许的范围内",
				"invalid.placeholder": "不允许占位符：{names}",
			},
			en: {
				"group.judge": "Judge model",
				"group.cadence": "Correction cadence",
				"group.erasure": "Erasure rules",
				"group.budget": "Budget",
				"field.baseURL": "Judge endpoint (baseURL)",
				"hint.baseURL": "OpenAI-compatible root; the plugin appends /chat/completions. Blank = no review (counting continues).",
				"field.model": "Dedicated judge model id",
				"hint.model": "The default judge. With \"follow the session model\" on, the session request header wins and this is the fallback. Blank = no review.",
				"field.followSessionModel": "Follow the session model",
				"hint.followSessionModel": "On: judge with the model in the session's own request header; off (default): always the dedicated model above. Endpoint and key still come from this page.",
				"field.apiKey": "API key",
				"hint.apiKey": "Blank keeps the stored key; it is never sent back.",
				clearApiKey: "Clear the stored key",
				"field.maxTokens": "Judge output budget (tokens)",
				"hint.maxTokens": "The judge thinks before it answers; thinking and verdict share this budget. Be generous — 60000 by default, and the schema sets no upper bound.",
				"field.timeoutMs": "Judge timeout (ms)",
				"hint.timeoutMs": "Longest one judge call may take, 180000 by default; a timeout is a failure: no reminder.",
				"field.intervalModelCalls": "Model calls between checks",
				"hint.intervalModelCalls": "Counts persisted assistant/message events, minimum 30; each check reads the whole current session.",
				"field.reviewPrompt": "Judge criteria",
				"hint.reviewPrompt": "Only the criteria are editable; the output contract (JSON with a verdict only) is appended by the plugin.",
				"field.reviewReminder": "Correction reminder text",
				"hint.reviewReminder": "Fixed text delivered verbatim on a drifting verdict; no placeholders. Blank restores the built-in wording.",
				"field.includeToolResults": "Send tool output to the judge too",
				"hint.includeToolResults": "Off (default): each tool result is erased whole, keeping callId and isError; on: sent verbatim, never truncated. Tool output is the only content that may be erased.",
				"field.maxPerSession": "Reminders per session",
				"hint.maxPerSession": "After the budget is spent, checks continue on schedule; only speaking stops. 0 = check but never speak.",
				"field.includeSubagents": "Watch subagent sessions too",
				"hint.includeSubagents": "Only main sessions are watched by default (origin is not subagent); when on, each subagent session counts and budgets separately.",
				"field.active": "Correction checks enabled",
				"hint.active": "Live kill switch: off stops scheduling and delivery but keeps the counters; turning it back on resumes without a reload.",
				save: "Save",
				saving: "Saving…",
				saved: "Saved; applies immediately",
				unchanged: "Nothing to save",
				refused: "The Host did not accept this write",
				failed: "Save failed: {reason}",
				unavailable: "The Host offered no editable form for this row.",
				forbidden: "This client cannot see the plugin's configuration.",
				readonly: "The document refuses writes (it may be overridden by a higher layer or read-only).",
				"invalid.number": "{field} must be a whole number within the allowed range",
				"invalid.placeholder": "Placeholders are not allowed: {names}",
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
		/** The form model, exported for tests and future surfaces. */
		exports.form = Object.freeze({
			GROUPS,
			FIELDS,
			TYPE_TO_CONTROL,
			DICTIONARIES,
			draftOf,
			editsOf,
			controlTypeOf,
		});
		return module.exports;
	},
});
