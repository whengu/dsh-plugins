/**
 * Behaviour tests for the `interrupt_agent` registration (v0.2.0).
 *
 * Same seam as reminder.test.mjs: the plugin exposes `apply(ctx)` and nothing
 * else, so each test drives the registered tool the way the registry does —
 * against a stub context — and asserts on what the tool declares and does.
 *
 * What this proves: the tool's declared shape, that the host's argument checks
 * actually reject a missing or mistyped `agent` before anything is called, the
 * exact calls it makes into the subagent service, and that a failed registration
 * leaves no half-wired plugin behind.
 *
 * What it does NOT prove: that the live runtime resolves this plugin's host
 * import, or that a real service accepts an ancestor interrupt. Those are P2 and
 * P3 in PLAN-v0.2.0.md, checked against a live profile after install. Visibility
 * itself (P1) is settled by the runtime's own scope rules — see the note in
 * lib/index.js — not by anything here.
 *
 * ## Where the schema assertion went
 *
 * Earlier drafts hand-built the definition and pinned the JSON that the host's
 * `defineTool` emits, so a host change would turn the suite red. Using the host's
 * `defineTool` directly removes that copy, so there is nothing left to drift —
 * but two assertions carry the same protective job and must not be dropped:
 * the model-facing `parameters.required` still lists `agent` (a provider that
 * may omit it would reach a service that reads unknown names as literal Session
 * ids), and `execute` still rejects a missing argument. If the host ever changes
 * either, these cases fail.
 *
 * Node built-ins only (node:test + node:assert), no third-party framework.
 */
import test from "node:test";
import assert from "node:assert/strict";

import { registerHostModules } from "./host-packages.mjs";

registerHostModules();
const { apply, inject, name: pluginName } = await import("../lib/index.js");

/**
 * A cordis-shaped context with the two services this plugin injects.
 *
 * `tools.register` records definitions and returns a disposer, like the real
 * registry; `subagents` records the two calls the tool may make and lets each
 * test decide their outcome.
 */
function createContext(options = {}) {
  const { registerError, resolveName, interrupt } = options;
  const listeners = new Map();
  const effects = [];
  const registered = [];
  const calls = { resolveName: [], interrupt: [] };
  return {
    registered,
    calls,
    effects,
    on(event, listener) {
      const bucket = listeners.get(event) ?? [];
      bucket.push(listener);
      listeners.set(event, bucket);
      return () => {};
    },
    effect(fn) {
      effects.push(fn);
      return () => {};
    },
    events() {
      return [...listeners.keys()];
    },
    tools: {
      register(definition) {
        if (registerError !== undefined) throw registerError;
        registered.push(definition);
        return () => {};
      },
    },
    subagents: {
      async resolveName(caller, name, signal) {
        calls.resolveName.push({ caller, name, signal });
        if (resolveName !== undefined) return resolveName(caller, name);
        return `session-of-${name}`;
      },
      interrupt(targetId, authority) {
        calls.interrupt.push({ targetId, authority });
        if (interrupt !== undefined) return interrupt(targetId, authority);
        return undefined;
      },
    },
    /** The one registered tool, failing the test otherwise. */
    tool() {
      assert.equal(registered.length, 1, `应只注册一个工具，实际 ${registered.length}`);
      return registered[0];
    },
  };
}

test("注入声明与插件 id 不变", () => {
  assert.deepEqual(inject, ["tools", "subagents"], "inject 必须且只能是 tools 与 subagents");
  assert.equal(pluginName, "subagent-wait-reminder", "插件 id 是 Loader 行地址，不能改");
});

test("注册 interrupt_agent，声明形状与内置实现同构", () => {
  const ctx = createContext();
  apply(ctx);
  const tool = ctx.tool();

  assert.equal(tool.name, "interrupt_agent", "工具名必须与内置同名，才能被近层定义遮蔽而不是并列出现");
  assert.equal(typeof tool.description, "string");
  assert.ok(tool.description.length > 0, "工具描述不能为空");
  assert.deepEqual(
    Object.keys(tool).sort(),
    ["description", "execute", "name", "output", "parameters"],
    "definition 的键集必须与 defineTool 产物一致",
  );

  // 发给模型的参数 schema：必填项是这条工具的承重结构，见文件头「Where the schema assertion went」。
  assert.equal(tool.parameters.type, "object");
  assert.deepEqual(tool.parameters.required, ["agent"], "agent 必须是必填，否则缺省会漏到服务层");
  assert.equal(tool.parameters.properties.agent.type, "string");
  assert.ok(tool.parameters.properties.agent.description.length > 0);
  // 描述的语义边界也要有用例守着（评审 N5）：参数文档只准说「你树下的 agent」，
  // 不得越到别的会话或邀请传原始 Session id——服务对解析不到的名字是静默 no-op 并
  // 返回 accepted:true，描述一旦写大就会把假成功放大，而这种回归只有用例能挡住。
  assert.match(tool.parameters.properties.agent.description, /created under you/);
  assert.doesNotMatch(tool.parameters.properties.agent.description, /another session|raw Session id|any agent/i);
  // 「已结束的目标是 accepted no-op」这句诚实信息不能默默被删掉。
  assert.match(tool.description, /already finished[\s\S]{0,40}accepted no-op/i);

  assert.deepEqual(
    { ...tool.output.schema, properties: { ...tool.output.schema.properties } },
    { type: "object", additionalProperties: false, properties: { accepted: { type: "boolean" } }, required: ["accepted"] },
    "结果 schema 由 defineTool 把 required 提到顶层，这里钉住这个形状",
  );
  assert.equal(typeof tool.output.render, "function", "registry 强制 output.render 是函数");
  assert.deepEqual(Object.keys(tool.output).sort(), ["render", "schema"], "output 只带 schema 与 render");
});

test("注册落在 tools.register，不直接动 ctx.effect", () => {
  const ctx = createContext();
  apply(ctx);
  assert.equal(ctx.effects.length, 0, "disposer 由 registry 的 fiber effect 持有，插件不该自己挂");
});

test("注册失败即抛出，且不留下任何监听器", () => {
  const boom = new Error('tool "interrupt_agent" is already registered');
  const ctx = createContext({ registerError: boom });
  assert.throws(() => apply(ctx), /already registered/, "重复注册必须原样冒泡，不能静默降级");
  assert.deepEqual(ctx.events(), [], "工具注册失败后不应再挂上提醒监听器（半个插件比没有插件更糟）");
});

test("注册成功后提醒监听器照旧", () => {
  const ctx = createContext();
  apply(ctx);
  assert.deepEqual(ctx.events(), ["tools/post-execute", "agent/pre-step"], "提醒功能不受本版改动影响");
});

test("一次调用：解析名字后以 ancestor 身份中断，返回 accepted", async () => {
  const ctx = createContext();
  apply(ctx);
  const caller = { id: "agent-1" };
  const signal = { aborted: false };

  const value = await ctx.tool().execute({ agent: "reviewer/checker" }, { agent: caller, signal });

  assert.deepEqual(value, { accepted: true });
  assert.equal(ctx.calls.resolveName.length, 1);
  assert.deepEqual(
    { ...ctx.calls.resolveName[0], signal: "passthrough" },
    { caller, name: "reviewer/checker", signal: "passthrough" },
    "resolveName 必须拿到调用方 agent、目标名与 exec.signal",
  );
  assert.equal(ctx.calls.interrupt.length, 1);
  assert.deepEqual(ctx.calls.interrupt[0], {
    targetId: "session-of-reviewer/checker",
    authority: { kind: "ancestor", agent: caller },
  }, "鉴权声明必须是 ancestor + 调用方本身，由服务判定");
});

test("调用方在 resolve 期间被中止：不再发出 interrupt，原样抛出中止原因", async () => {
  const signal = { aborted: false, reason: undefined };
  const stopped = new Error("caller stopped");
  const ctx = createContext({
    resolveName: () => {
      signal.aborted = true;
      signal.reason = stopped;
      return "session-of-reviewer";
    },
  });
  apply(ctx);
  await assert.rejects(
    ctx.tool().execute({ agent: "reviewer" }, { agent: { id: "a" }, signal }),
    (error) => error === stopped,
    "resolve 之后、interrupt 之前复检 signal：已中止就不发出迟到的中断",
  );
  assert.equal(ctx.calls.interrupt.length, 0, "调用方已停，本轮不该再把 interrupt 发出去");
});

test("render 文案带出目标名", () => {
  const ctx = createContext();
  apply(ctx);
  assert.deepEqual(ctx.tool().output.render({ agent: "reviewer" }, { accepted: true }), [
    { type: "text", text: "interrupt requested for agent reviewer" },
  ]);
});

test("缺 agent 参数：宿主校验拒绝，且不触碰服务", async () => {
  const ctx = createContext();
  apply(ctx);
  const tool = ctx.tool();
  await assert.rejects(
    tool.execute({}, { agent: { id: "a" } }),
    /missing required property "agent"/,
    "缺必填参数的报错来自 defineTool 的校验",
  );
  assert.equal(ctx.calls.resolveName.length, 0, "参数不合法就不该走到名字解析");
  assert.equal(ctx.calls.interrupt.length, 0);
});

test("agent 非字符串：拒绝", async () => {
  const ctx = createContext();
  apply(ctx);
  await assert.rejects(
    ctx.tool().execute({ agent: 7 }, { agent: { id: "a" } }),
    /"agent" must be a string/,
  );
  assert.equal(ctx.calls.interrupt.length, 0);
});

test("参数整体不是对象：拒绝且不触碰服务", async () => {
  const ctx = createContext();
  apply(ctx);
  const tool = ctx.tool();
  for (const args of [undefined, null, "reviewer", []]) {
    await assert.rejects(tool.execute(args, { agent: { id: "a" } }), /invalid arguments/,
      `非法参数应被拒绝：${JSON.stringify(args) ?? String(args)}`);
  }
  assert.equal(ctx.calls.resolveName.length, 0);
});

test("没有调用方 agent：报错且不触碰服务", async () => {
  const ctx = createContext();
  apply(ctx);
  await assert.rejects(ctx.tool().execute({ agent: "reviewer" }, {}), /requires a calling agent/);
  await assert.rejects(ctx.tool().execute({ agent: "reviewer" }, undefined), /requires a calling agent/);
  assert.equal(ctx.calls.resolveName.length, 0);
});

test("服务侧失败原样冒泡，不伪装成成功", async () => {
  const unknown = new Error("AGENT_NAME_NOT_FOUND");
  const rejected = createContext({ resolveName: () => Promise.reject(unknown) });
  apply(rejected);
  await assert.rejects(rejected.tool().execute({ agent: "ghost" }, { agent: { id: "a" } }), /AGENT_NAME_NOT_FOUND/);

  const denied = createContext({ interrupt: () => { throw new Error("UNAUTHORIZED"); } });
  apply(denied);
  await assert.rejects(denied.tool().execute({ agent: "sibling" }, { agent: { id: "a" } }), /UNAUTHORIZED/);
});

test("空串目标名按原样透传（与内置行为一致，不是本插件的策略）", async () => {
  const ctx = createContext();
  apply(ctx);
  await ctx.tool().execute({ agent: "" }, { agent: { id: "a" } });
  assert.deepEqual(ctx.calls.resolveName[0].name, "",
    "JSON Schema 不设 minLength，内置实现同样把无法解析的文本当 Session id；这里不加私规");
});
