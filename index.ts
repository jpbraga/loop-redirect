// loop-redirect: detects repeated tool calls, repeated reasoning and repeated
// answers, and redirects the agent instead of stopping it.
//
// - Repeated tool call: the call still runs; its result gets a note telling
//   the model it already has this result and must change approach. If it keeps
//   going, a steering message is queued (delivered before the next LLM call).
// - Repeated failures of one tool: same, a note on the result.
// - Reasoning or text that repeats inside one streamed response: the stream is
//   cut, the repeated part is trimmed, and the run resumes at once with a
//   redirect message. Control never goes back to the user. After several cuts
//   of one prompt, the resumed request gets a thinking budget and a presence
//   penalty (that request only).
// - Near-identical answers across turns: a steering message.
//
// Nothing is ever blocked and the run is never left stopped.
// Command: /loop-redirect opens the settings (settings.ts, menu.ts).

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { completions, runCommand } from "./menu.ts";
import { cutResponse, repeatedCall, similarAnswers } from "./messages.ts";
import { type Limits, Settings, type Style } from "./settings.ts";

// Details of the stream check that are not worth an option.
const SENTENCE_MIN = 30; // ignore short sentences (chars, normalized)
const BLOCK_SIZE = 200; // trailing block compared against the earlier stream
const CHECK_EVERY = 400; // chars of new stream between checks
const VARIETY_WINDOW = 4000; // chars of the stream tail checked for low variety
const VARIETY_MIN_WORDS = 400; // words needed in that tail before judging it

const norm = (s: string) =>
  s.toLowerCase().replace(/[`"'*_#>\-]+/g, " ").replace(/\s+/g, " ").trim();

const stableStringify = (v: unknown): string => {
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${stableStringify(o[k])}`).join(",")}}`;
};

const tokens = (s: string) => new Set(norm(s).split(" ").filter((w) => w.length > 2));
const jaccard = (a: Set<string>, b: Set<string>) => {
  if (!a.size || !b.size) return 0;
  let i = 0;
  for (const w of a) if (b.has(w)) i++;
  return i / (a.size + b.size - i);
};

function countOccurrences(hay: string, needle: string): number {
  let n = 0;
  let i = hay.indexOf(needle);
  while (i !== -1) {
    n++;
    i = hay.indexOf(needle, i + needle.length);
  }
  return n;
}

// Returns a short sample of the repeated part, or null.
function findStreamLoop(text: string, limits: Limits): string | null {
  const t = norm(text);
  if (t.length < limits.minLength) return null;
  const counts = new Map<string, number>();
  for (const raw of t.split(/[.!?\n;:]+/)) {
    const s = raw.trim();
    if (s.length < SENTENCE_MIN) continue;
    const c = (counts.get(s) ?? 0) + 1;
    counts.set(s, c);
    if (c >= limits.sentenceRepeats) return s.slice(0, 160);
  }
  // Low variety: the tail keeps cycling through a handful of short phrases
  // ("ok. writing. outputting. ok. ..."), which the sentence check skips.
  const words = t.slice(-VARIETY_WINDOW).split(" ").filter(Boolean);
  if (words.length >= VARIETY_MIN_WORDS && (100 * new Set(words).size) / words.length < limits.varietyPercent)
    return words.slice(-24).join(" ");
  const tail = t.slice(-BLOCK_SIZE);
  if (tail.length === BLOCK_SIZE && countOccurrences(t, tail) >= limits.blockRepeats) return tail.slice(0, 160);
  return null;
}

export default function (pi: ExtensionAPI) {
  const settings = new Settings();
  const is = (key: string, value: string) => settings.get(key) === value;
  const enabled = () => is("enabled", "enabled");
  const style = () => settings.get("style") as Style;
  let calls: string[] = [];
  const failStreak = new Map<string, number>();
  const repeatOf = new Map<string, number>(); // toolCallId -> repeat count
  const steered = new Set<string>();
  let answers: Set<string>[] = [];
  let cutsThisPrompt = 0;
  let limitNext = false;
  let streamLen = 0;
  let lastCheck = 0;
  let cutPending: { sample: string; kind: string } | null = null;
  let cutMessageId: string | null = null;
  const stats = { notes: 0, steers: 0, cuts: 0 };

  const resetPrompt = () => {
    calls = [];
    failStreak.clear();
    repeatOf.clear();
    steered.clear();
    answers = [];
    cutsThisPrompt = 0;
  };

  const steer = (text: string) => {
    stats.steers++;
    pi.sendMessage(
      { customType: "loop-redirect", content: text, display: true },
      { deliverAs: "steer" },
    );
  };

  pi.on("input", async (event) => {
    if (event.source === "extension") return;
    settings.load();
    resetPrompt();
  });

  // --- tool calls ---------------------------------------------------------
  pi.on("tool_call", async (event) => {
    if (!enabled() || is("calls", "off") || event.parentToolCallId) return;
    const sig = `${event.toolName}:${stableStringify(event.input)}`;
    calls.push(sig);
    while (calls.length > settings.limits.window) calls.shift();
    const n = calls.filter((c) => c === sig).length;
    if (n >= settings.limits.noteAt) repeatOf.set(event.toolCallId, n);
    if (is("calls", "note+message") && n >= settings.limits.messageAt && !steered.has(sig)) {
      steered.add(sig);
      steer(repeatedCall(style(), settings.get("instruction"), event.toolName, n));
    }
    // Never block.
  });

  pi.on("tool_result", async (event) => {
    if (!enabled() || event.parentToolCallId) return;
    const notes: string[] = [];
    const n = repeatOf.get(event.toolCallId);
    if (n) {
      repeatOf.delete(event.toolCallId);
      notes.push(
        `This exact call has now run ${n} times with the same arguments (it ran; nothing was blocked). ` +
          "If you are not deliberately polling or repeating on purpose, it will not give new information: " +
          "use what you have and change approach.",
      );
    }
    if (event.isError) {
      const f = (failStreak.get(event.toolName) ?? 0) + 1;
      failStreak.set(event.toolName, f);
      if (is("failures", "on") && f >= settings.limits.failuresAt)
        notes.push(
          `\`${event.toolName}\` has failed ${f} times in a row. Do not retry blindly: ` +
            "read the error, fix the cause, or use another way.",
        );
    } else failStreak.delete(event.toolName);
    if (!notes.length) return;
    stats.notes++;
    const content = Array.isArray(event.content) ? event.content : [];
    return {
      content: [...content, { type: "text", text: `\n[loop-redirect] ${notes.join(" ")}` }],
      ...(event.structuredContent !== undefined ? { structuredContent: event.structuredContent } : {}),
    };
  });

  // --- streaming reasoning / text ------------------------------------------
  pi.on("message_start", async (event) => {
    if (event.message.role === "assistant") {
      streamLen = 0;
      lastCheck = 0;
    }
  });

  pi.on("message_update", async (event, ctx) => {
    if (!enabled() || is("stream", "off") || cutPending) return;
    const ev = event.assistantMessageEvent as { type: string; delta?: string; partial?: any };
    if (ev.type !== "thinking_delta" && ev.type !== "text_delta") return;
    if (ev.type === "text_delta" && is("stream", "reasoning")) return;
    streamLen += ev.delta?.length ?? 0;
    if (streamLen - lastCheck < CHECK_EVERY) return;
    lastCheck = streamLen;
    const kind = ev.type === "thinking_delta" ? "thinking" : "text";
    const blocks = (ev.partial?.content ?? []) as any[];
    const text = blocks
      .filter((b) => b.type === kind)
      .map((b) => (kind === "thinking" ? b.thinking : b.text) ?? "")
      .join("\n");
    const sample = findStreamLoop(text, settings.limits);
    if (!sample) return;
    cutsThisPrompt++;
    stats.cuts++;
    cutPending = { sample, kind };
    cutMessageId = ev.partial?.responseId ?? "current";
    ctx.abort();
  });

  // Trim the looping part so it does not stay in context.
  pi.on("message_end", async (event) => {
    if (!cutPending || cutMessageId === null || event.message.role !== "assistant") return;
    cutMessageId = null;
    const keep = settings.limits.keepLength;
    const m = event.message as any;
    const content = (m.content ?? []).map((b: any) => {
      if (b.type === "thinking" && typeof b.thinking === "string" && b.thinking.length > keep)
        return { ...b, thinking: `${b.thinking.slice(0, keep)}\n[... repeated reasoning removed by loop-redirect]` };
      if (b.type === "text" && typeof b.text === "string" && b.text.length > keep && cutPending?.kind === "text")
        return { ...b, text: `${b.text.slice(0, keep)}\n[... repeated text removed by loop-redirect]` };
      return b;
    });
    return { message: { ...m, content } };
  });

  pi.on("agent_settled", async () => {
    if (!cutPending) return;
    const { sample, kind } = cutPending;
    cutPending = null;
    stats.steers++;
    const from = Number(settings.get("limits")); // NaN for "never"
    limitNext = cutsThisPrompt >= from;
    pi.sendMessage(
      {
        customType: "loop-redirect",
        content: cutResponse(style(), settings.get("instruction"), kind, sample, limitNext),
        display: true,
      },
      { triggerTurn: true, deliverAs: "steer" },
    );
  });

  // A limited resume: only the request right after a repeated cut gets a
  // thinking budget and a presence penalty. Later requests are untouched.
  pi.on("before_provider_request", async (event) => {
    if (!limitNext) return;
    limitNext = false;
    const p = event.payload as Record<string, unknown> | undefined;
    if (!p || typeof p !== "object" || !("messages" in p || "input" in p)) return;
    return {
      ...p,
      thinking_token_budget: settings.limits.thinkingBudget,
      thinking_budget: settings.limits.thinkingBudget,
      presence_penalty: Math.max(Number(p.presence_penalty ?? 0), settings.limits.presencePenalty),
    };
  });

  // --- repeated answers across turns ---------------------------------------
  pi.on("turn_end", async (event) => {
    if (!enabled() || is("answers", "off")) return;
    const m = event.message as any;
    if (!m || m.role !== "assistant") return;
    const text = (m.content ?? []).filter((b: any) => b.type === "text").map((b: any) => b.text).join("\n");
    if (text.trim().length < 40) return;
    const cur = tokens(text);
    const last = answers[answers.length - 1];
    if (last && 100 * jaccard(cur, last) >= settings.limits.answerPercent) answers.push(cur);
    else answers = [cur];
    if (answers.length >= settings.limits.answersAt) {
      answers = [];
      steer(similarAnswers(style(), settings.get("instruction")));
    }
  });

  pi.registerCommand("loop-redirect", {
    description: "Loop redirect settings: on/off, sensitivity, redirect style",
    getArgumentCompletions: completions,
    handler: (args, ctx) =>
      runCommand(args ?? "", ctx, settings, () =>
        `This session: ${stats.notes} notes, ${stats.steers} messages, ${stats.cuts} cuts.`),
  });
}
