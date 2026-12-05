/**
 * Resolver hook installed by `host-packages.mjs` (tests only; nothing here ships).
 *
 * The host package this plugin imports is aliased to the file inside the
 * installed dsh; every other specifier — relative imports and that package's own
 * dependencies — falls through to Node's resolver unchanged.
 *
 * Same mechanism as `dsh-plugins/dsh-read-img/test/host-loader.mjs`; keep the two
 * in step if one ever needs a fix.
 */

/** @type {Map<string, string>} */
let aliases = new Map();

/**
 * @param {{ entries?: Record<string, string> } | undefined} data
 */
export async function initialize(data) {
  aliases = new Map(Object.entries(data?.entries ?? {}));
}

/**
 * @param {string} specifier
 * @param {object} context
 * @param {(specifier: string, context: object) => Promise<{ url: string }>} nextResolve
 */
export async function resolve(specifier, context, nextResolve) {
  const url = aliases.get(specifier);
  if (url !== undefined) return { url, shortCircuit: true };
  return nextResolve(specifier, context);
}
