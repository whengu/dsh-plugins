/**
 * Browser-half contract test.
 *
 * `lib/client.js` cannot be rendered here — there is no DOM and no React — so
 * this pins the part that fails silently in production instead: the registration
 * wiring. A wrong slot name, a locale namespace without its dictionary pair, or a
 * `key` that stops matching the row id all install cleanly and then show no
 * configuration control at all, with nothing in the log.
 *
 * The key is checked against the facts it duplicates — `package.json`'s name and
 * the row id in `cordis.patch.yml` — because that duplication is exactly what a
 * rename breaks (the plugins page keys a row by `<package>#<row id>`).
 */

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const source = readFileSync(fileURLToPath(new URL("../lib/client.js", import.meta.url)), "utf8");
const pkg = JSON.parse(readFileSync(fileURLToPath(new URL("../package.json", import.meta.url)), "utf8"));
const patch = readFileSync(fileURLToPath(new URL("../cordis.patch.yml", import.meta.url)), "utf8");

/**
 * Execute the bundle and hand back its factory result plus everything it
 * registered on a fake client context.
 */
function loadBundle() {
  let bundle = null;
  const window = {
    __ModuleLoader__: {
      load(definition) {
        bundle = definition;
      },
    },
  };
  vm.runInNewContext(source, { window });

  const localeCalls = [];
  const slotCalls = [];
  const injected = [];
  const ctx = {
    effect(register) {
      return register();
    },
    locale: {
      register(ns, dictionaries) {
        localeCalls.push({ ns, dictionaries });
        return () => {};
      },
    },
    slots: {
      inject(name, contribute) {
        injected.push(name);
        contribute();
      },
      register(options, component) {
        slotCalls.push({ options, component });
        return () => {};
      },
    },
  };

  // React is only touched while rendering a page, so a stub without hooks is
  // enough to exercise registration.
  const exports = bundle.factory((specifier) => {
    assert.equal(specifier, "react", "the browser half must require nothing else");
    return { createElement: () => null };
  });
  return { bundle, exports, ctx, localeCalls, slotCalls, injected };
}

test("bundle: registers under the package name", () => {
  const { bundle } = loadBundle();
  assert.equal(bundle.id, pkg.name, "a browser half must load under its package name");
});

test("apply: declares only the slot and locale services", () => {
  const { exports } = loadBundle();
  assert.deepEqual([...exports.inject], ["slots", "locale"]);
});

test("apply: contributes one page to the row configuration slot", () => {
  const { exports, ctx, slotCalls, injected } = loadBundle();
  exports.apply(ctx);

  assert.deepEqual(injected, ["plugins.row.config"]);
  assert.equal(slotCalls.length, 1);
  assert.equal(slotCalls[0].options.name, "plugins.row.config");
  assert.equal(typeof slotCalls[0].component, "function");
});

test("apply: the slot key matches the row the bundle patch declares", () => {
  const { exports, ctx, slotCalls } = loadBundle();
  exports.apply(ctx);

  const rowId = [...patch.matchAll(/^\s*- id:\s*(\S+)\s*$/gm)].map((match) => match[1])[0];
  assert.equal(rowId, "read-img", "the patch must still declare the row this page configures");
  assert.equal(slotCalls[0].options.key, `${pkg.name}#${rowId}`);
});

test("apply: supplies both baseline locales, with the same keys", () => {
  const { exports, ctx, localeCalls } = loadBundle();
  exports.apply(ctx);

  assert.equal(localeCalls.length, 1);
  const { ns, dictionaries } = localeCalls[0];
  assert.equal(ns, "readImg");
  assert.deepEqual(Object.keys(dictionaries).sort(), ["en", "zh"]);
  assert.deepEqual(Object.keys(dictionaries.zh).sort(), Object.keys(dictionaries.en).sort());
});
