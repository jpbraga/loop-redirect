# Tuning

Change everything with `/loop-redirect` in Pi. You can also type an option directly, using the names in this document:

```text
/loop-redirect sensitivity high
/loop-redirect noteAt 6
```

Changes apply at once and are saved. Only values that differ from the defaults are stored.

## Main options

| Name | Values | Default |
|---|---|---|
| `enabled` | `enabled`, `disabled` | `enabled` |
| `sensitivity` | `low`, `normal`, `high` | `normal` |
| `calls` | `note+message`, `note`, `off` | `note+message` |
| `failures` | `on`, `off` | `on` |
| `stream` | `reasoning+answer`, `reasoning`, `off` | `reasoning+answer` |
| `answers` | `on`, `off` | `on` |
| `style` | `gentle`, `standard`, `firm` | `standard` |
| `limits` | `never`, `1`, `2`, `3`, `5` | `3` |
| `instruction` | your text, up to 500 characters | none |

`limits` is the number of the cut, within one prompt, from which the resumed request gets a thinking budget and a
presence penalty.

## Redirect style

After a cut, the model gets the reason and a sample of the loop. The style decides what it is asked to do:

| Style | Request |
|---|---|
| `gentle` | Pick up from what it already concluded and carry on |
| `standard` | Sum up its conclusions in a sentence or two, then take the next concrete step |
| `firm` | Stop analyzing and decide: the next output must be a tool call, an edit or the final answer |

The style also applies to the messages about repeated calls and similar answers. The short notes on tool results are the
same in every style.

`instruction` is added at the end of all these messages. Use it for rules of your own, such as the language to answer
in, or when to stop and ask you.

## Sensitivity

A level sets all thresholds at once. You can then change single ones under **Fine-tune sensitivity**; the level shows
as `(fine-tuned)`. Choosing a level again clears those changes.

| Name | Meaning | low | normal | high |
|---|---|---:|---:|---:|
| `noteAt` | Identical calls before the result gets a note | 5 | 3 | 2 |
| `messageAt` | Identical calls before a message | 8 | 5 | 3 |
| `window` | Recent calls that are compared | 16 | 12 | 16 |
| `failuresAt` | Failures of one tool in a row before a note | 5 | 3 | 2 |
| `sentenceRepeats` | Times a sentence must appear to cut the response | 7 | 4 | 3 |
| `blockRepeats` | Times a block of 200 characters must appear | 5 | 3 | 3 |
| `minLength` | Characters before a response is checked | 3000 | 1500 | 800 |
| `varietyPercent` | Cut when fewer than this % of recent words are distinct | 4 | 6 | 8 |
| `answersAt` | Similar answers in a row before a message | 5 | 3 | 2 |
| `answerPercent` | Common words, in %, for answers to count as similar | 92 | 85 | 80 |

These do not depend on the level:

| Name | Meaning | Default |
|---|---|---:|
| `keepLength` | Characters kept from the start of a trimmed response | 1200 |
| `thinkingBudget` | Thinking tokens of a limited request | 16384 |
| `presencePenalty` | Lowest presence penalty of a limited request | 1 |

Each threshold accepts a fixed set of values. `/loop-redirect noteAt` lists them. If `window` is smaller than `noteAt`
or `messageAt`, the larger number is used, so both can always be reached.

## Recipes

| Problem | Change |
|---|---|
| It cuts responses that were fine | `sensitivity low` |
| It reacts too late | `sensitivity high`. Expect some cuts of text that was not a loop |
| The agent polls on purpose | `calls off`, or `noteAt 10` and `messageAt 15` |
| Answers with intended repetition are cut, such as test data | `stream reasoning` |
| The model keeps analyzing after every redirect | `style firm` |
| The model loops again after every redirect | `limits 1`, then `thinkingBudget 8192`. The server must support these fields |
| The provider rejects the extra fields, so the run fails at the third cut | `limits never`. Responses are still cut and resumed |

## The settings file

You do not need to touch it. It is `loop-redirect.json` in Pi's agent folder: `~/.pi/agent`, or the folder in
`PI_CODING_AGENT_DIR`. Unknown names and values are ignored, and a damaged file counts as empty.
