// loop-redirect: detects repeated tool calls, repeated reasoning and repeated
// answers, and redirects the agent instead of stopping it.
//
// - Repeated tool call: the call still runs; its result gets a note telling
//   the model it already has this result and must change approach. If it keeps
//   going, a steering message is queued (delivered before the next LLM call).
// - Repeated failures of one tool: same, a note on the result.
// - Reasoning or text that repeats inside one streamed response: the stream is
//   cut, the repeated part is trimmed, and the run resumes at once with a
//   redirect message. Control never goes back to the user. From the third cut
//   of a prompt on, the resumed request gets a thinking budget and a presence
//   penalty (that request only).
// - Near-identical answers across turns: a steering message.
//
// Nothing is ever blocked and the run is never left stopped.
// Command: /loopredirect (status) | /loopredirect off | /loopredirect on

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const CFG = {
  toolRepeatNote: 3, // same (tool, args) N times in the window -> note on the result
  toolRepeatSteer: 5, // ... N times -> steering message too
  toolWindow: 12, // recent calls inspected
  failStreak: 3, // same tool failing N times in a row -> note
  sentenceMin: 30, // ignore short sentences (chars, normalized)
  sentenceRepeats: 4, // same sentence N times inside one response -> loop
  chunkSize: 200, // trailing block compared against the earlier stream
  chunkRepeats: 3, // trailing block seen N times -> loop
  checkEvery: 400, // chars of new stream between checks
  minStream: 1500, // don't check streams shorter than this
  escalateAfterCuts: 2, // from the next cut on, the resumed request is damped
  dampedThinkingTokens: 16384, // thinking budget of a damped resumed request
  dampedPresencePenalty: 1.0, // Qwen suggests 0..2 against endless repetition
  diversityWindow: 4000, // chars of the stream tail checked for low variety
  diversityMinWords: 400, // words needed in that tail before judging it
  diversityRatio: 0.06, // distinct words / words below this -> loop
  answerSimilarity: 0.85, // Jaccard between consecutive answers
  answerRepeats: 3, // N near-identical answers in a row -> steer
  keepOnCut: 1200, // chars of the looping reasoning kept in context
};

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
function findStreamLoop(text: string): string | null {
  const t = norm(text);
  if (t.length < CFG.minStream) return null;
  const counts = new Map<string, number>();
  for (const raw of t.split(/[.!?\n;:]+/)) {
    const s = raw.trim();
    if (s.length < CFG.sentenceMin) continue;
    const c = (counts.get(s) ?? 0) + 1;
    counts.set(s, c);
    if (c >= CFG.sentenceRepeats) return s.slice(0, 160);
  }
  // Low variety: the tail keeps cycling through a handful of short phrases
  // ("ok. writing. outputting. ok. ..."), which the sentence check skips.
  const words = t.slice(-CFG.diversityWindow).split(" ").filter(Boolean);
  if (words.length >= CFG.diversityMinWords && new Set(words).size / words.length < CFG.diversityRatio)
    return words.slice(-24).join(" ");
  const tail = t.slice(-CFG.chunkSize);
  if (tail.length === CFG.chunkSize && countOccurrences(t, tail) >= CFG.chunkRepeats) return tail.slice(0, 160);
  return null;
}

export default function (pi: ExtensionAPI) {
  let enabled = true;
  let calls: string[] = [];
  const failStreak = new Map<string, number>();
  const repeatOf = new Map<string, number>(); // toolCallId -> repeat count
  const steered = new Set<string>();
  let answers: Set<string>[] = [];
  let cutsThisPrompt = 0;
  let dampNext = false;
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
    if (event.source !== "extension") resetPrompt();
  });

  // --- tool calls ---------------------------------------------------------
  pi.on("tool_call", async (event) => {
    if (!enabled || event.parentToolCallId) return;
    const sig = `${event.toolName}:${stableStringify(event.input)}`;
    calls.push(sig);
    if (calls.length > CFG.toolWindow) calls.shift();
    const n = calls.filter((c) => c === sig).length;
    if (n >= CFG.toolRepeatNote) repeatOf.set(event.toolCallId, n);
    if (n >= CFG.toolRepeatSteer && !steered.has(sig)) {
      steered.add(sig);
      steer(
        `Loop detected: you have called \`${event.toolName}\` with the same arguments ${n} times. ` +
          "Unless the task explicitly needs this repetition, stop repeating it. Use the result you already have, " +
          "try a different tool or approach, or move on to the next step. If you are stuck, say what is missing.",
      );
    }
    // Never block.
  });

  pi.on("tool_result", async (event) => {
    if (!enabled || event.parentToolCallId) return;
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
      if (f >= CFG.failStreak)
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
    if (!enabled || cutPending) return;
    const ev = event.assistantMessageEvent as { type: string; delta?: string; partial?: any };
    if (ev.type !== "thinking_delta" && ev.type !== "text_delta") return;
    streamLen += ev.delta?.length ?? 0;
    if (streamLen - lastCheck < CFG.checkEvery) return;
    lastCheck = streamLen;
    const kind = ev.type === "thinking_delta" ? "thinking" : "text";
    const blocks = (ev.partial?.content ?? []) as any[];
    const text = blocks
      .filter((b) => b.type === kind)
      .map((b) => (kind === "thinking" ? b.thinking : b.text) ?? "")
      .join("\n");
    const sample = findStreamLoop(text);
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
    const m = event.message as any;
    const content = (m.content ?? []).map((b: any) => {
      if (b.type === "thinking" && typeof b.thinking === "string" && b.thinking.length > CFG.keepOnCut)
        return { ...b, thinking: `${b.thinking.slice(0, CFG.keepOnCut)}\n[... repeated reasoning removed by loop-redirect]` };
      if (b.type === "text" && typeof b.text === "string" && b.text.length > CFG.keepOnCut && cutPending?.kind === "text")
        return { ...b, text: `${b.text.slice(0, CFG.keepOnCut)}\n[... repeated text removed by loop-redirect]` };
      return b;
    });
    return { message: { ...m, content } };
  });

  pi.on("agent_settled", async () => {
    if (!cutPending) return;
    const { sample, kind } = cutPending;
    cutPending = null;
    stats.steers++;
    const damped = cutsThisPrompt > CFG.escalateAfterCuts;
    dampNext = damped;
    pi.sendMessage(
      {
        customType: "loop-redirect",
        content:
          `Your ${kind === "thinking" ? "reasoning" : "answer"} started repeating itself ` +
          `(for example: "${sample}"). It was cut so you can continue. ` +
          "Do not go over the same point again. Summarize what you already concluded in one or two " +
          "sentences, then take the next concrete step (a tool call, an edit or the answer). " +
          "Try a different approach if the previous one is not working. " +
          "If you are about to produce a very large output (a whole file, a long document), do not try " +
          "to emit it in one call: write a small first version, then add the rest in parts with edits." +
          (damped ? " This is a repeated loop, so your reasoning budget for this step is limited: act now." : ""),
        display: true,
      },
      { triggerTurn: true, deliverAs: "steer" },
    );
  });

  // A damped resume: only the request right after a repeated cut gets a
  // thinking budget and a presence penalty. Later requests are untouched.
  pi.on("before_provider_request", async (event) => {
    if (!dampNext) return;
    dampNext = false;
    const p = event.payload as Record<string, unknown> | undefined;
    if (!p || typeof p !== "object" || !("messages" in p || "input" in p)) return;
    return {
      ...p,
      thinking_token_budget: CFG.dampedThinkingTokens,
      thinking_budget: CFG.dampedThinkingTokens,
      presence_penalty: Math.max(Number(p.presence_penalty ?? 0), CFG.dampedPresencePenalty),
    };
  });

  // --- repeated answers across turns ---------------------------------------
  pi.on("turn_end", async (event) => {
    if (!enabled) return;
    const m = event.message as any;
    if (!m || m.role !== "assistant") return;
    const text = (m.content ?? []).filter((b: any) => b.type === "text").map((b: any) => b.text).join("\n");
    if (text.trim().length < 40) return;
    const cur = tokens(text);
    const last = answers[answers.length - 1];
    if (last && jaccard(cur, last) >= CFG.answerSimilarity) answers.push(cur);
    else answers = [cur];
    if (answers.length >= CFG.answerRepeats) {
      answers = [];
      steer(
        "Your last answers are nearly identical. You are going in circles: change the approach, " +
          "use a different tool, or state clearly what is blocking you.",
      );
    }
  });

  pi.registerCommand("loopredirect", {
    description: "Loop redirect status | on | off",
    handler: async (args, ctx) => {
      const a = (args ?? "").trim();
      if (a === "off") enabled = false;
      if (a === "on") enabled = true;
      ctx.ui.notify(
        `loop-redirect ${enabled ? "on" : "off"} | notes ${stats.notes}, steers ${stats.steers}, cuts ${stats.cuts} ` +
          `| cuts this prompt ${cutsThisPrompt} (damped after ${CFG.escalateAfterCuts})`,
        "info",
      );
    },
  });
}
