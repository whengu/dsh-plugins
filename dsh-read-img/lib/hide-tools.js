/**
 * Execution-time capability gate for tools this deployment cannot use
 * everywhere (`read_image` — the host's native image reader).
 *
 * Why: `read_image` ships with the host (`dsh-tool-fs`), always registers,
 * and the chat model may call it on any route. On a text-only route its
 * result can never be seen by the model, so the call is wasted. The host's
 * own tool already refuses there (`assertImageCapableRoute`); this guard
 * refuses earlier — before any filesystem or attachment work — and turns
 * the refusal into a redirect to this plugin's `read_img` tool instead of
 * a dead-end "switch models" error.
 *
 * Capability-scoped by design (INCIDENT-2026-12-12): the deny applies only
 * when the current route is *known* to lack image input. A route whose
 * model accepts images keeps `read_image` fully available, because there
 * the tool works natively and denying it only loses a turn to `read_img`.
 * Capability means the llm service's `resolveModelInfo` reports an
 * `inputModalities` list: containing `"image"` allows, a defined list
 * without it denies as text-only, and anything else (no provider/model at
 * hand, no modality list, lookup failure, timeout) denies as *unknown* —
 * fail-closed, but with a distinct reason and a warn log so the two states
 * stay distinguishable in the field.
 *
 * No declaration filtering, deliberately: on the dialogue path the request
 * options are deep-frozen before the `llm/stream` waterfall sees them, the
 * system-prompt assembly restores provider-owned declarations after its
 * waterfall, and `toolUpdate` routes rebuild declarations from history.
 * Every declaration-layer seam is closed (see
 * docs/read-img/DESIGN-2026-12-13-capability-hide.md v3 §2/§3.4); the
 * execution guard is the one reliable decision point.
 *
 * No cross-call caching, deliberately: profile modality changes take
 * effect in-process without any invalidation event reaching this plugin
 * (`llm/adapters-updated` covers registration changes only). A cached
 * "text-only" would then deny a since-enabled route forever, which is the
 * original incident's second failure mode. Each guarded call queries
 * afresh; concurrent same-route calls share one in-flight lookup.
 *
 * Failure policy: fail open on unexpected shapes, closed on capability.
 * Every path is wrapped; unexpected errors return `next()` (once — the
 * waterfall's `next` is single-use, so a failure after `next()` ran is
 * rethrown rather than calling it twice) — a guard that cannot understand
 * the execution must never break the step, but an unresolvable route must
 * not silently pass a tool whose result the model cannot see.
 */

/** Name list → Set, for callers that prune repeatedly. */
export function hiddenSet(names) {
  return new Set((names ?? []).filter((name) => typeof name === "string" && name.length > 0));
}

/** Default budget for one capability lookup before deciding "unknown". */
export const DEFAULT_CAPABILITY_TIMEOUT_MS = 10_000;

/** @param {() => unknown} fn */
function safe(fn) {
  try {
    return fn();
  } catch {
    return undefined;
  }
}

/**
 * Resolve the host `llm` service from a cordis context WITHOUT requiring an
 * `inject(["llm"])` relationship: `ctx.get("llm")` reads the service store
 * and returns undefined when absent, while direct `ctx.llm` access on a
 * context that never injected `llm` goes through the cordis proxy trap
 * and THROWS (`cannot get property "llm" without inject`). So `get` is
 * tried first and each attempt is independently defended — a throwing
 * direct access must never mask a working `get` (design review3 N1/C1).
 * @param {any} ctx
 * @returns {any}
 */
export function resolveLlmService(ctx) {
  if (ctx === null || (typeof ctx !== "object" && typeof ctx !== "function")) return undefined;
  return safe(() => ctx.get?.("llm")) ?? safe(() => ctx.llm);
}

/**
 * Create a capability query: pending-deduplicated, race-bounded, never
 * rejects. One instance is shared between the execution guard and the
 * `read_img` visibility condition so concurrent same-route decisions pay
 * a single lookup. Nothing is cached across calls (module header).
 * @param {() => any} getLlm - resolves the llm service at call time.
 * @param {number} [timeoutMs]
 * @returns {(provider: string, model: string, signal?: AbortSignal) => Promise<"capable" | "text-only" | "unknown">}
 */
export function createCapabilityQuery(getLlm, timeoutMs = DEFAULT_CAPABILITY_TIMEOUT_MS) {
  const budget =
    Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_CAPABILITY_TIMEOUT_MS;
  /**
   * In-flight lookups by route. An entry lives only until its lookup
   * settles (or times out); nothing is cached across calls.
   * @type {Map<string, Promise<"capable" | "text-only" | "unknown">>}
   */
  const pending = new Map();

  return function queryCapability(provider, model, execSignal) {
    const key = `${provider}\u0000${model}`;
    const inFlight = pending.get(key);
    if (inFlight !== undefined) return inFlight;

    const underlying = (async () => {
      try {
        const llm = safe(() => getLlm());
        const timeoutSignal =
          typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
            ? AbortSignal.timeout(budget)
            : undefined;
        const signal =
          execSignal !== undefined && timeoutSignal !== undefined && typeof AbortSignal.any === "function"
            ? AbortSignal.any([execSignal, timeoutSignal])
            : (execSignal ?? timeoutSignal);
        const info = await llm?.resolveModelInfo?.(provider, model, signal);
        if (!Array.isArray(info?.inputModalities)) return "unknown";
        return info.inputModalities.includes("image") ? "capable" : "text-only";
      } catch {
        return "unknown";
      }
    })();
    // The race below abandons this promise on timeout; a late rejection
    // must not surface as unhandled. (The async body already converts
    // failures to "unknown", this is belt-and-braces for exotic doubles.)
    underlying.catch(() => {});

    let timer;
    const timeoutOutcome = new Promise((resolve) => {
      timer = setTimeout(() => resolve("unknown"), budget);
    });
    const raced = Promise.race([underlying, timeoutOutcome]).then((outcome) => {
      clearTimeout(timer);
      if (pending.get(key) === raced) pending.delete(key);
      return outcome;
    });
    pending.set(key, raced);
    return raced;
  };
}

/**
 * Install the execution guard.
 * @param {any} ctx - cordis context carrying `llm` (and optionally `logger`).
 * @param {() => { hideTools: string[] }} getConfig
 * @param {{ capabilityTimeoutMs?: number, capabilityQuery?: ReturnType<typeof createCapabilityQuery> }} [opts]
 *   - `capabilityTimeoutMs` is the test seam for the lookup budget;
 *   - `capabilityQuery` lets `apply()` share one query instance with the
 *     `read_img` visibility condition.
 */
export function installToolHider(ctx, getConfig, opts = {}) {
  const timeoutMs =
    Number.isFinite(opts?.capabilityTimeoutMs) && opts.capabilityTimeoutMs > 0
      ? opts.capabilityTimeoutMs
      : DEFAULT_CAPABILITY_TIMEOUT_MS;
  const queryCapability =
    typeof opts?.capabilityQuery === "function"
      ? opts.capabilityQuery
      : createCapabilityQuery(() => resolveLlmService(ctx), timeoutMs);

  /**
   * The provider/model an execution belongs to, tried in order until one
   * yields non-empty strings on both fields:
   *   1. `agent.session.requestHeader().config` — the route of the request
   *      that issued this call; the same first key the host's own
   *      `read_image` gate uses, so both agree whenever it resolves.
   *   2. `agent.model.current()` — pending ?? lastUsed; the route the
   *      tool result will be consumed by. Only consulted when (1) misses.
   *   3. `agent.options` — pre-first-request fallback.
   * All shapes are host-internal, so every read is defended and an
   * unrecognized shape yields "unknown" (deny), never a throw.
   * @param {any} agent
   * @returns {{ provider?: unknown, model?: unknown }}
   */
  function modelOfAgent(agent) {
    if (agent === null || typeof agent !== "object") return {};
    const candidates = [
      () => safe(() => agent.session?.requestHeader?.()?.config),
      () => safe(() => agent.model?.current?.()),
      () => safe(() => agent.options),
    ];
    for (const read of candidates) {
      const candidate = read();
      if (
        typeof candidate?.provider === "string" &&
        candidate.provider !== "" &&
        typeof candidate?.model === "string" &&
        candidate.model !== ""
      ) {
        return candidate;
      }
    }
    return {};
  }

  ctx.on("tools/pre-execute", async (exec, next) => {
    let nextCalled = false;
    const callNext = () => {
      nextCalled = true;
      return next();
    };
    try {
      const name = exec?.name;
      if (typeof name !== "string") return callNext();
      if (!hiddenSet(getConfig().hideTools).has(name)) return callNext();

      const warnUnknown = (detail) => {
        safe(() => ctx.logger?.warn(`read-img hide-tools: ${detail}`));
      };

      const { provider, model } = modelOfAgent(exec?.agent);
      if (typeof provider !== "string" || typeof model !== "string") {
        warnUnknown(
          `denying "${name}": current model route could not be determined from the agent surface (capability unknown)`,
        );
        return {
          kind: "deny",
          reason:
            `${name} is hidden in this deployment: the current model's image capability could not be determined, ` +
            "so this tool only returns a placeholder. Use read_img with the image's path instead.",
        };
      }

      const outcome = await queryCapability(provider, model, exec?.signal);
      if (outcome === "capable") return callNext();
      if (outcome === "unknown") {
        warnUnknown(
          `denying "${name}": image capability of ${provider}/${model} could not be determined (lookup failed, timed out, or reported no modalities)`,
        );
        return {
          kind: "deny",
          reason:
            `${name} is hidden in this deployment: the current model's image capability could not be determined, ` +
            "so this tool only returns a placeholder. Use read_img with the image's path instead.",
        };
      }
      // "text-only": the route is known to lack image input.
      return {
        kind: "deny",
        reason:
          `${name} is hidden in this deployment: the chat model cannot accept image input, so this tool only returns a placeholder. ` +
          "Use read_img with the image's path instead.",
      };
    } catch (error) {
      // Fail open on unexpected shapes — but `next` is single-use: if it
      // already ran, a downstream failure is propagating through us and
      // must not trigger a second call.
      if (!nextCalled) return callNext();
      throw error;
    }
  });
}
