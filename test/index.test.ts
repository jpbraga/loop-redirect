import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, it } from "node:test";
import extension from "../index.ts";
import { completions, menuItems } from "../menu.ts";
import { ADVANCED, MAIN, Settings, settingsPath } from "../settings.ts";

let on: Record<string, (event: any, ctx?: any) => Promise<any>>;
let sent: { content: string; options: any }[];
let command: (args: string) => Promise<string>;
let aborts: number;
let nextId = 0;

beforeEach(() => {
  process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), "loop-redirect-"));
  load();
});

function load() {
  on = {};
  sent = [];
  aborts = 0;
  const pi: any = {
    on: (name: string, handler: any) => (on[name] = handler),
    sendMessage: (m: any, options: any) => sent.push({ content: m.content, options }),
    registerCommand: (name: string, c: any) => {
      assert.equal(name, "loop-redirect");
      command = async (args) => {
        let out = "";
        await c.handler(args, { ui: { notify: (t: string) => (out = t) } });
        return out;
      };
    },
  };
  extension(pi);
}

const file = () => JSON.parse(readFileSync(settingsPath(), "utf8"));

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

describe("/loop-redirect", () => {
  const calls = async (n: number) => {
    let last;
    for (let i = 0; i < n; i++) last = await call("read", {});
    return last;
  };

  it("shows the status outside the terminal UI", async () => {
    const status = await command("");
    assert.match(status, /enabled: enabled/);
    assert.match(status, /sensitivity: normal/);
    assert.match(status, /This session: 0 notes, 0 messages, 0 cuts/);
  });

  it("disable stops every detector, enable brings them back, and both are remembered", async () => {
    await command("disable");
    assert.deepEqual(file(), { enabled: "disabled" });
    load();
    assert.equal(await calls(6), undefined);
    await stream("thinking", LOOP);
    assert.equal(aborts + sent.length, 0);
    await command("enable");
    assert.deepEqual(file(), {});
    await stream("thinking", LOOP);
    assert.equal(aborts, 1);
  });

  it("changes how soon it reacts", async () => {
    await command("sensitivity high");
    assert.ok(await calls(2), "high notes the 2nd call");
    await on.input({ source: "interactive" });
    await command("sensitivity low");
    assert.equal(await calls(4), undefined);
    assert.ok(await calls(1), "low notes the 5th call");
  });

  it("switches each detector off on its own", async () => {
    await command("calls note");
    assert.ok(await calls(6));
    assert.equal(sent.length, 0, "notes only, no message");
    await command("calls off");
    assert.equal(await calls(6), undefined);
    await command("failures off");
    for (let i = 0; i < 4; i++) assert.equal(await call("edit", { i }, { isError: true }), undefined);
    await command("answers off");
    const content = [{ type: "text", text: "The build still fails because the linker cannot find the library." }];
    for (let i = 0; i < 4; i++) await on.turn_end({ message: { role: "assistant", content } });
    assert.equal(sent.length, 0);
    await command("stream reasoning");
    await stream("text", LOOP);
    assert.equal(aborts, 0);
    await stream("thinking", LOOP);
    assert.equal(aborts, 1);
    await command("stream off");
    await stream("thinking", LOOP);
    assert.equal(aborts, 1);
  });

  it("changes the style and adds the user's instruction", async () => {
    await command("style firm");
    await command("instruction Ask me  if you are stuck.");
    await stream("thinking", LOOP);
    assert.match(sent[0].content, /Do not analyze this again.*Ask me if you are stuck\.$/s);
    await command("style gentle");
    await command("instruction none");
    await stream("thinking", LOOP);
    assert.match(sent[1].content, /Pick up from what you already concluded.*edits\.$/s);
  });

  it("changes when and how the extra limits apply", async () => {
    const payload = { messages: [] };
    await command("limits 1");
    await command("thinkingBudget 4096");
    await stream("thinking", LOOP);
    assert.equal((await on.before_provider_request({ payload })).thinking_budget, 4096);
    await command("limits never");
    for (let i = 0; i < 6; i++) {
      await stream("thinking", LOOP);
      assert.equal(await on.before_provider_request({ payload }), undefined);
    }
  });

  it("refuses unknown options and values, and changes nothing", async () => {
    assert.match(await command("sensitivity extreme"), /accepts: low, normal, high/);
    assert.match(await command("nonsense"), /^Usage/);
    assert.match(await command("style"), /standard \(accepts: gentle, standard, firm\)/);
    assert.throws(file, "nothing was written");
  });

  it("every option accepts each of its values and survives a restart", async () => {
    for (const o of [...MAIN, ...ADVANCED])
      for (const v of o.values) {
        await command(`${o.key} ${v}`);
        assert.equal(new Settings().get(o.key), v, `${o.key} ${v}`);
      }
    await command("reset");
    assert.deepEqual(file(), {});
  });

  it("a sensitivity level clears the fine-tuning", async () => {
    await command("noteAt 10");
    const row = () => menuItems(new Settings(), false).find((i) => i.id === "sensitivity")!.currentValue;
    assert.equal(row(), "normal (fine-tuned)");
    assert.equal(new Settings().limits.window, 12);
    await command("messageAt 15");
    assert.equal(new Settings().limits.window, 15, "the window always reaches the thresholds");
    await command("sensitivity high");
    assert.equal(row(), "high");
    assert.deepEqual(file(), { sensitivity: "high" });
  });

  it("uses a change made in another session from the next message on", async () => {
    writeFileSync(settingsPath(), '{"calls":"off","style":"nonsense","other":1}');
    await on.input({ source: "interactive" });
    assert.equal(await calls(6), undefined);
    assert.match(await command("status"), /style: standard/);
  });

  it("falls back to the defaults when the file is damaged", () => {
    for (const text of ["{oops", "null", "[]", '"x"']) {
      writeFileSync(settingsPath(), text);
      assert.equal(new Settings().get("sensitivity"), "normal");
    }
  });

  it("keeps a change in memory when it cannot be saved", async () => {
    process.env.PI_CODING_AGENT_DIR = "/dev/null/nope";
    assert.match(await command("calls off"), /this session only/);
    await on.input({ source: "interactive" });
    assert.equal(await calls(6), undefined);
  });

  it("completes options and values", () => {
    assert.deepEqual(completions("sens")?.map((c) => c.value), ["sensitivity"]);
    assert.deepEqual(completions("sensitivity h")?.map((c) => c.value), ["sensitivity high"]);
    assert.equal(completions("xyz"), null);
  });
});
