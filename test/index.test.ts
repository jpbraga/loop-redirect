import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import extension from "../index.ts";

let on: Record<string, (event: any, ctx?: any) => Promise<any>>;
let sent: { content: string; options: any }[];
let command: (args: string) => Promise<string>;
let aborts: number;
let nextId = 0;

beforeEach(() => {
  on = {};
  sent = [];
  aborts = 0;
  const pi: any = {
    on: (name: string, handler: any) => (on[name] = handler),
    sendMessage: (m: any, options: any) => sent.push({ content: m.content, options }),
    registerCommand: (name: string, c: any) => {
      assert.equal(name, "loopredirect");
      command = async (args) => {
        let out = "";
        await c.handler(args, { ui: { notify: (t: string) => (out = t) } });
        return out;
      };
    },
  };
  extension(pi);
});

async function call(toolName: string, input: unknown, extra: any = {}) {
  const toolCallId = `c${nextId++}`;
  const { isError = false, ...rest } = extra;
  const blocked = await on.tool_call({ toolName, input, toolCallId, ...rest });
  assert.equal(blocked, undefined, "a call is never blocked");
  const r = await on.tool_result({ toolName, toolCallId, isError, content: [{ type: "text", text: "out" }], ...rest });
  return r?.content as { text: string }[] | undefined;
}

async function stream(kind: "thinking" | "text", text: string) {
  const block = kind === "thinking" ? { type: kind, thinking: text } : { type: kind, text };
  await on.message_start({ message: { role: "assistant" } });
  await on.message_update(
    { assistantMessageEvent: { type: `${kind}_delta`, delta: text, partial: { content: [block] } } },
    { abort: () => aborts++ },
  );
  const end = await on.message_end({ message: { role: "assistant", content: [block] } });
  await on.agent_settled({});
  return end?.message;
}

const varied = (n: number) => Array.from({ length: n }, (_, i) => `Step ${i} looks at item${i * 7} and value${i * 13}.`).join(" ");
const LOOP = `${varied(40)} ${"Let me check the configuration file again to be sure. ".repeat(5)}`;

describe("tool calls", () => {
  it("notes the 3rd identical call and steers once from the 5th", async () => {
    assert.equal(await call("read", { a: 1, b: 2 }), undefined);
    assert.equal(await call("read", { b: 2, a: 1 }), undefined);
    const third = await call("read", { a: 1, b: 2 });
    assert.equal(third?.[0].text, "out", "the original result is kept");
    assert.match(third![1].text, /\[loop-redirect\].*3 times/s);
    await call("read", { a: 1, b: 2 });
    assert.equal(sent.length, 0);
    await call("read", { a: 1, b: 2 });
    await call("read", { a: 1, b: 2 });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].options.deliverAs, "steer");
  });

  it("ignores different arguments and calls made inside another tool", async () => {
    for (let i = 0; i < 6; i++) assert.equal(await call("read", { i }), undefined);
    for (let i = 0; i < 6; i++) assert.equal(await call("read", {}, { parentToolCallId: "p" }), undefined);
  });

  it("forgets calls that left the window", async () => {
    await call("read", { x: 1 });
    await call("read", { x: 1 });
    for (let i = 0; i < 12; i++) await call("bash", { i });
    assert.equal(await call("read", { x: 1 }), undefined);
  });

  it("notes the 3rd failure in a row, and a success clears the streak", async () => {
    for (const i of [1, 2]) assert.equal(await call("edit", { i }, { isError: true }), undefined);
    assert.match((await call("edit", { i: 3 }, { isError: true }))![1].text, /failed 3 times in a row/);
    await call("edit", { i: 4 });
    assert.equal(await call("edit", { i: 5 }, { isError: true }), undefined);
  });

  it("starts over on a user message, not on its own", async () => {
    await call("read", {});
    await call("read", {});
    await on.input({ source: "extension" });
    assert.ok(await call("read", {}));
    await on.input({ source: "interactive" });
    assert.equal(await call("read", {}), undefined);
  });
});

describe("loops inside a response", () => {
  it("leaves varied and short text alone", async () => {
    await stream("thinking", varied(200));
    await stream("text", "Let me check the configuration file again. ".repeat(10));
    assert.equal(aborts, 0);
    assert.equal(sent.length, 0);
  });

  it("cuts repeated reasoning, trims it and resumes", async () => {
    const message = await stream("thinking", LOOP);
    assert.equal(aborts, 1);
    assert.match(message.content[0].thinking, /repeated reasoning removed by loop-redirect\]$/);
    assert.ok(message.content[0].thinking.startsWith(LOOP.slice(0, 1200)));
    assert.ok(message.content[0].thinking.length < 1300);
    assert.equal(sent.length, 1);
    assert.match(sent[0].content, /reasoning started repeating itself.*configuration file again/s);
    assert.equal(sent[0].options.triggerTurn, true);
  });

  it("cuts a repeated answer", async () => {
    const message = await stream("text", LOOP);
    assert.match(message.content[0].text, /repeated text removed/);
    assert.match(sent[0].content, /answer started repeating itself/);
  });

  it("cuts short phrases that cycle", async () => {
    await stream("thinking", "Ok. Writing. Outputting. ".repeat(300));
    assert.equal(aborts, 1);
  });

  it("cuts a long block without sentence breaks that repeats", async () => {
    const block = Array.from({ length: 80 }, (_, i) => `word${i}`).join(" ");
    await stream("thinking", `${block} ${block} ${block} ${block}`);
    assert.equal(aborts, 1);
  });

  it("damps only the request after the 3rd cut", async () => {
    const payload = { messages: [], presence_penalty: 0.2 };
    for (const n of [1, 2]) {
      await stream("thinking", LOOP);
      assert.equal(await on.before_provider_request({ payload }), undefined, `cut ${n}`);
    }
    await stream("thinking", LOOP);
    const damped = await on.before_provider_request({ payload });
    assert.equal(damped.thinking_token_budget, 16384);
    assert.equal(damped.thinking_budget, 16384);
    assert.equal(damped.presence_penalty, 1);
    assert.equal(await on.before_provider_request({ payload }), undefined);
    assert.equal(aborts, 3);
  });
});

describe("answers across turns", () => {
  const turn = (text: string) => on.turn_end({ message: { role: "assistant", content: [{ type: "text", text }] } });

  it("steers after 3 near-identical answers", async () => {
    const answer = "The build still fails because the linker cannot find the missing library on this machine.";
    await turn(answer);
    await turn(answer);
    assert.equal(sent.length, 0);
    await turn(answer);
    assert.match(sent[0].content, /nearly identical/);
  });

  it("ignores short answers", async () => {
    for (let i = 0; i < 5; i++) await turn("Done, next step.");
    assert.equal(sent.length, 0);
  });
});

describe("/loopredirect", () => {
  it("shows the status and turns detection off and on", async () => {
    assert.equal(await command(""),
      "loop-redirect on | notes 0, steers 0, cuts 0 | cuts this prompt 0 (damped after 2)");
    assert.match(await command("off"), /^loop-redirect off/);
    await stream("thinking", LOOP);
    for (let i = 0; i < 5; i++) assert.equal(await call("read", {}), undefined);
    assert.equal(aborts, 0);
    await command("on");
    await stream("thinking", LOOP);
    assert.match(await command(""), /^loop-redirect on \| notes 0, steers 1, cuts 1 /);
  });
});
