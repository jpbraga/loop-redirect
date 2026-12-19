// The /loop-redirect command: a settings screen inside Pi, and the same options as typed arguments.

import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { ADVANCED, find, MAIN, type Option, type Settings } from "./settings.ts";

const ACTIONS = ["instruction", "advanced", "reset", "back"] as const;
type Action = (typeof ACTIONS)[number];
type Item = { id: string; label: string; description: string; currentValue: string; values: string[] };

const toItem = (settings: Settings, o: Option): Item => ({
  id: o.key, label: o.label, description: o.description, values: o.values, currentValue: shown(settings, o.key),
});

function shown(settings: Settings, key: string): string {
  if (key === "sensitivity" && settings.adjusted) return `${settings.get(key)} (fine-tuned)`;
  if (key === "instruction") {
    const text = settings.get(key);
    return text ? (text.length > 40 ? `${text.slice(0, 39)}…` : text) : "none";
  }
  return settings.get(key);
}

const action = (id: Action, label: string, currentValue: string, description: string): Item =>
  ({ id, label, description, currentValue, values: [currentValue] });

/** The rows of a screen. */
export function menuItems(settings: Settings, advanced: boolean): Item[] {
  if (advanced)
    return [...ADVANCED.map((o) => toItem(settings, o)), action("back", "Back", "", "Return to the main options.")];
  return [
    ...MAIN.map((o) => toItem(settings, o)),
    action("instruction", "Extra instruction", shown(settings, "instruction"),
      "Your own text, added to every message the model gets. For example: ask me if you are stuck."),
    action("advanced", "Fine-tune sensitivity", "open", "Every threshold, one by one."),
    action("reset", "Reset to defaults", "", "Puts every option back to its default."),
  ];
}

async function openMenu(ctx: ExtensionCommandContext, settings: Settings, counters: () => string): Promise<void> {
  // Loaded here so the rest of the extension, and its tests, do not need Pi's UI.
  const { SettingsList, truncateToWidth } = await import("@earendil-works/pi-tui");
  const { getSettingsListTheme } = await import("@earendil-works/pi-coding-agent");
  let advanced = false;
  let selected: string | undefined;
  for (;;) {
    const picked = await ctx.ui.custom<Action | undefined>((tui, theme, _keys, done) => {
      const items = menuItems(settings, advanced);
      const list = new SettingsList(items, 15, getSettingsListTheme(), (id, value) => {
        if ((ACTIONS as readonly string[]).includes(id)) return done(id as Action);
        const error = settings.set(id, value);
        if (error) ctx.ui.notify(error, "warning");
        for (const item of menuItems(settings, advanced)) list.updateValue(item.id, item.currentValue);
      }, () => done(advanced ? "back" : undefined));
      if (selected) list.selectItem(selected);
      return {
        capturesViewportInput: list.capturesViewportInput,
        render: (width: number) => [
          truncateToWidth(theme.fg("accent", theme.bold(advanced ? "Loop redirect: fine-tune sensitivity" : "Loop redirect")), width),
          truncateToWidth(theme.fg("dim", `Changes apply and are saved right away. ${counters()}`), width),
          "",
          ...list.render(width),
        ],
        invalidate: () => list.invalidate(),
        handleInput: (data: string) => {
          list.handleInput(data);
          tui.requestRender();
        },
      };
    });
    selected = picked;
    let error: string | undefined;
    if (picked === undefined) return;
    if (picked === "advanced") advanced = true;
    if (picked === "back") {
      advanced = false;
      selected = "advanced";
    }
    if (picked === "instruction") {
      const text = await ctx.ui.editor("Extra instruction for the model (leave empty to remove it)", settings.get("instruction"));
      if (text !== undefined) error = settings.set("instruction", text);
    }
    if (picked === "reset" && (await ctx.ui.confirm("Reset loop-redirect?", "Every option goes back to its default."))) {
      error = settings.reset();
    }
    if (error) ctx.ui.notify(error, "warning");
  }
}

export function statusText(settings: Settings, counters: string): string {
  const lines = MAIN.map((o) => `${o.key}: ${shown(settings, o.key)}`);
  for (const key of settings.adjustments) lines.push(`${key}: ${settings.get(key)}`);
  return ["loop-redirect", ...lines, `instruction: ${settings.get("instruction") || "none"}`, counters].join("\n");
}

const USAGE = "Usage: /loop-redirect [enable | disable | status | reset | <option> <value> | instruction <text>]";

export async function runCommand(args: string, ctx: ExtensionCommandContext, settings: Settings, counters: () => string) {
  settings.load();
  const text = args.trim();
  if (!text && ctx.mode === "tui") return openMenu(ctx, settings, counters);
  const [word = "", ...rest] = text.split(/\s+/);
  const value = rest.join(" ");
  const report = (error: string | undefined, ok: string) => ctx.ui.notify(error ?? ok, error ? "warning" : "info");

  if (!word || word === "status") return ctx.ui.notify(statusText(settings, counters()), "info");
  if (word === "enable" || word === "on") return report(settings.set("enabled", "enabled"), "loop-redirect enabled");
  if (word === "disable" || word === "off") return report(settings.set("enabled", "disabled"), "loop-redirect disabled");
  if (word === "reset") return report(settings.reset(), "loop-redirect: every option is back to its default");
  if (word === "instruction" && value) {
    const none = value === "none";
    return report(settings.set(word, none ? "" : value), `loop-redirect: instruction ${none ? "removed" : "saved"}`);
  }
  const option = find(word);
  if (option && value) return report(settings.set(word, value), `loop-redirect: ${word} = ${value}`);
  if (option) return ctx.ui.notify(`${word}: ${shown(settings, word)} (accepts: ${option.values.join(", ")})`, "info");
  ctx.ui.notify(USAGE, "warning");
}

/** Completions for the text typed after the command. */
export function completions(prefix: string): { value: string; label: string; description?: string }[] | null {
  const [word = "", second] = prefix.trimStart().split(/\s+/);
  const list = second === undefined
    ? [
        { value: "enable", label: "enable" }, { value: "disable", label: "disable" },
        { value: "status", label: "status" }, { value: "reset", label: "reset" },
        { value: "instruction", label: "instruction", description: "Your own text for the model" },
        ...[...MAIN.slice(1), ...ADVANCED].map((o) => ({ value: o.key, label: o.key, description: o.label })),
      ].filter((c) => c.value.startsWith(word))
    : (find(word)?.values ?? []).filter((v) => v.startsWith(second)).map((v) => ({ value: `${word} ${v}`, label: v }));
  return list.length ? list : null;
}
