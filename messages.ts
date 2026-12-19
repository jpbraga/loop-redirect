// The texts the model receives, in three styles.

import type { Style } from "./settings.ts";

const withInstruction = (text: string, instruction: string) => (instruction ? `${text} ${instruction}` : text);

export function repeatedCall(style: Style, instruction: string, tool: string, n: number): string {
  const fact = `you have called \`${tool}\` with the same arguments ${n} times.`;
  return withInstruction({
    gentle: `Possible loop: ${fact} If this is not on purpose, the result you already have may be enough, or another approach may help.`,
    standard:
      `Loop detected: ${fact} Unless the task explicitly needs this repetition, stop repeating it. Use the result you ` +
      "already have, try a different tool or approach, or move on to the next step. If you are stuck, say what is missing.",
    firm:
      `Loop detected: ${fact} Do not make this call again unless the task explicitly requires it. Your next step must be ` +
      "different: another tool, other arguments, or a final answer that says what is blocking you.",
  }[style], instruction);
}

export function similarAnswers(style: Style, instruction: string): string {
  return withInstruction({
    gentle: "Your last answers are very similar. Consider another approach, or say what is blocking you.",
    standard:
      "Your last answers are nearly identical. You are going in circles: change the approach, " +
      "use a different tool, or state clearly what is blocking you.",
    firm:
      "Your last answers are nearly identical. Stop repeating them. Either take a different concrete action now, " +
      "or state in one sentence what is blocking you and end.",
  }[style], instruction);
}

export function cutResponse(style: Style, instruction: string, kind: string, sample: string, limited: boolean): string {
  const fact =
    `Your ${kind === "thinking" ? "reasoning" : "answer"} started repeating itself ` +
    `(for example: "${sample}"). It was cut so you can continue. `;
  const large =
    "If you are about to produce a very large output (a whole file, a long document), do not try " +
    "to emit it in one call: write a small first version, then add the rest in parts with edits.";
  return withInstruction(fact + {
    gentle: "Pick up from what you already concluded and carry on with the next step. ",
    standard:
      "Do not go over the same point again. Summarize what you already concluded in one or two " +
      "sentences, then take the next concrete step (a tool call, an edit or the answer). " +
      "Try a different approach if the previous one is not working. ",
    firm:
      "Do not analyze this again. Decide with what you already know, even if you are not certain. " +
      "Your next output must be a tool call, an edit or the final answer. ",
  }[style] + large + (limited ? " This is a repeated loop, so your reasoning budget for this step is limited: act now." : ""),
  instruction);
}
