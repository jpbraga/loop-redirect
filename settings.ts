// Settings of loop-redirect: the options, their values, and the file they are saved in.
// Only values that differ from the defaults are written.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export type Style = "gentle" | "standard" | "firm";

export interface Option {
  key: string;
  label: string;
  description: string;
  values: string[];
  default: string;
}

/** The options on the first screen. */
export const MAIN: Option[] = [
  { key: "enabled", label: "Loop redirect", values: ["enabled", "disabled"], default: "enabled",
    description: "Turns the whole extension on or off." },
  { key: "sensitivity", label: "Sensitivity", values: ["low", "normal", "high"], default: "normal",
    description: "High reacts sooner and may interrupt work that was fine. Low waits until a loop is obvious. Choosing a level clears the fine-tuning." },
  { key: "calls", label: "Repeated tool calls", values: ["note+message", "note", "off"], default: "note+message",
    description: "Same tool, same arguments. The call always runs; the model gets a note on the result and, if it goes on, a message." },
  { key: "failures", label: "Failing tools", values: ["on", "off"], default: "on",
    description: "Adds a note when one tool keeps failing in a row." },
  { key: "stream", label: "Cut looping responses", values: ["reasoning+answer", "reasoning", "off"], default: "reasoning+answer",
    description: "Cuts a response that repeats itself and resumes the run. Choose which part is watched." },
  { key: "answers", label: "Near-identical answers", values: ["on", "off"], default: "on",
    description: "Sends a message when the last answers are almost the same." },
  { key: "style", label: "Redirect style", values: ["gentle", "standard", "firm"], default: "standard",
    description: "Tone of the messages. Gentle suggests, standard asks for the next concrete step, firm demands it." },
  { key: "limits", label: "Extra limits from cut", values: ["never", "1", "2", "3", "5"], default: "3",
    description: "From this cut of a prompt on, the resumed request gets a thinking budget and a presence penalty. Use never with APIs that reject unknown fields." },
];

export const INSTRUCTION_MAX = 500;

/** Thresholds: [key, label, description, low, normal, high, choices]. */
const THRESHOLDS: [string, string, string, number, number, number, number[]][] = [
  ["noteAt", "Same call: note at", "Identical calls among the recent ones before the result gets a note.", 5, 3, 2, [2, 3, 4, 5, 6, 8, 10]],
  ["messageAt", "Same call: message at", "Identical calls among the recent ones before the model gets a message.", 8, 5, 3, [3, 4, 5, 6, 8, 10, 15]],
  ["window", "Recent calls compared", "How many of the latest tool calls are searched for repeats.", 16, 12, 16, [8, 12, 16, 20, 30]],
  ["failuresAt", "Failures in a row: note at", "Failures of one tool in a row before its results get a note.", 5, 3, 2, [2, 3, 4, 5, 8]],
  ["sentenceRepeats", "Same sentence: cut at", "Times one sentence must appear in a response to cut it.", 7, 4, 3, [3, 4, 5, 6, 7, 10]],
  ["blockRepeats", "Same block: cut at", "Times a block of 200 characters must appear in a response to cut it.", 5, 3, 3, [2, 3, 4, 5, 8]],
  ["minLength", "Shortest response checked", "Characters a response needs before it is checked.", 3000, 1500, 800, [500, 800, 1000, 1500, 2000, 3000, 5000]],
  ["varietyPercent", "Word variety: cut below %", "Share of distinct words in the latest text. Below it, the text is only cycling a few words.", 4, 6, 8, [2, 4, 6, 8, 10]],
  ["answersAt", "Similar answers in a row", "Answers in a row that must be alike before the model gets a message.", 5, 3, 2, [2, 3, 4, 5, 8]],
  ["answerPercent", "Answers count as similar at %", "Share of common words for two answers to count as the same.", 92, 85, 80, [70, 75, 80, 85, 92, 95]],
  ["keepLength", "Text kept after a cut", "Characters kept from the start of a trimmed response.", 1200, 1200, 1200, [400, 800, 1200, 2000, 4000]],
  ["thinkingBudget", "Extra limits: thinking tokens", "Thinking budget of a limited request.", 16384, 16384, 16384, [2048, 4096, 8192, 16384, 32768]],
  ["presencePenalty", "Extra limits: presence penalty", "Lowest presence penalty of a limited request.", 1, 1, 1, [0, 0.5, 1, 1.5, 2]],
];

/** The options on the fine-tuning screen. Their defaults follow the sensitivity. */
export const ADVANCED: Option[] = THRESHOLDS.map(([key, label, description, , normal, , choices]) => ({
  key, label, description, values: choices.map(String), default: String(normal),
}));

export interface Limits {
  noteAt: number; messageAt: number; window: number; failuresAt: number; sentenceRepeats: number;
  blockRepeats: number; minLength: number; varietyPercent: number; answersAt: number; answerPercent: number;
  keepLength: number; thinkingBudget: number; presencePenalty: number;
}

export function settingsPath(): string {
  const dir = process.env.PI_CODING_AGENT_DIR?.replace(/^~(?=$|[\\/])/, homedir());
  return join(dir || join(homedir(), ".pi", "agent"), "loop-redirect.json");
}

export class Settings {
  private saved: Record<string, string> = {};
  private unsaved = false; // a save failed: keep what is in memory
  limits!: Limits;

  constructor() {
    this.load();
  }

  /** Reads the file again, so a change made in another Pi session applies here too. */
  load(): void {
    if (this.unsaved) return;
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(settingsPath(), "utf8"));
    } catch {
      raw = {}; // no file yet, or not readable as JSON: defaults
    }
    this.saved = {};
    for (const [key, value] of Object.entries(raw && typeof raw === "object" ? raw : {})) {
      if (key === "instruction" && typeof value === "string") this.saved[key] = clean(value);
      else if (find(key)?.values.includes(String(value))) this.saved[key] = String(value);
    }
    this.update();
  }

  get(key: string): string {
    if (key in this.saved) return this.saved[key];
    if (key === "instruction") return "";
    const t = THRESHOLDS.find((x) => x[0] === key);
    if (!t) return find(key)?.default ?? "";
    return String(t[{ low: 3, normal: 4, high: 5 }[this.get("sensitivity")] as 3 | 4 | 5]);
  }

  /** Changes one option and saves. Returns an error text, or undefined. */
  set(key: string, value: string): string | undefined {
    if (key === "instruction") this.saved[key] = clean(value);
    else {
      const option = find(key);
      if (!option) return `Unknown option: ${key}`;
      if (!option.values.includes(value)) return `${key} accepts: ${option.values.join(", ")}`;
      if (key === "sensitivity") for (const a of ADVANCED) delete this.saved[a.key];
      this.saved[key] = value;
    }
    return this.save();
  }

  reset(): string | undefined {
    this.saved = {};
    return this.save();
  }

  /** True when a threshold differs from the chosen sensitivity. */
  get adjusted(): boolean {
    return this.adjustments.length > 0;
  }

  get adjustments(): string[] {
    return ADVANCED.map((a) => a.key).filter((key) => key in this.saved);
  }

  private update(): void {
    // Drop what equals the default, so later default changes reach the user.
    for (const key of Object.keys(this.saved)) {
      const value = this.saved[key];
      delete this.saved[key];
      if (this.get(key) !== value) this.saved[key] = value;
    }
    const limits = Object.fromEntries(ADVANCED.map((a) => [a.key, Number(this.get(a.key))])) as unknown as Limits;
    limits.window = Math.max(limits.window, limits.noteAt, limits.messageAt); // else a threshold is out of reach
    this.limits = limits;
  }

  private save(): string | undefined {
    this.update();
    const path = settingsPath();
    try {
      mkdirSync(dirname(path), { recursive: true });
      const tmp = `${path}.${process.pid}.tmp`;
      writeFileSync(tmp, `${JSON.stringify(this.saved, null, 2)}\n`);
      renameSync(tmp, path);
      this.unsaved = false;
    } catch (e) {
      this.unsaved = true;
      return `The change applies to this session only. Could not write ${path}: ${(e as Error).message}`;
    }
  }
}

export const find = (key: string) => [...MAIN, ...ADVANCED].find((o) => o.key === key);
const clean = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, INSTRUCTION_MAX);
