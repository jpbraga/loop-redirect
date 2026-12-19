# Tuning

The thresholds are constants in the `CFG` object at the top of [`index.ts`](../index.ts). There is no settings file and
no environment variable. To change a value, use a linked clone (see [Install](../README.md#install)), edit the file and
run `/reload` in Pi. Edits to a copy installed with `pi install` can be lost on an update.

The defaults aim to leave normal work alone. Change one value at a time, and watch the counters with `/loopredirect`.

## Tool calls

| Setting | Default | Meaning |
|---|---:|---|
| `toolWindow` | 12 | Recent calls that are compared |
| `toolRepeatNote` | 3 | Identical calls in the window before results get a note |
| `toolRepeatSteer` | 5 | Identical calls in the window before a steering message |
| `failStreak` | 3 | Failures of one tool in a row before results get a note |

## Loops inside one response

| Setting | Default | Meaning |
|---|---:|---|
| `minStream` | 1500 | Shorter text is never checked (characters, normalized) |
| `checkEvery` | 400 | New characters between checks |
| `sentenceMin` | 30 | Shorter sentences are ignored (characters, normalized) |
| `sentenceRepeats` | 4 | Times a sentence must appear to count as a loop |
| `chunkSize` | 200 | Size of the block at the end of the text that is searched for earlier |
| `chunkRepeats` | 3 | Times that block must appear |
| `diversityWindow` | 4000 | Characters at the end of the text checked for low variety |
| `diversityMinWords` | 400 | Words needed in that window before it is judged |
| `diversityRatio` | 0.06 | Distinct words divided by all words; below this it is a loop |
| `keepOnCut` | 1200 | Characters kept from the start of a trimmed block |

## Repeated cuts

| Setting | Default | Meaning |
|---|---:|---|
| `escalateAfterCuts` | 2 | Cuts per prompt without extra limits. The next one adds them |
| `dampedThinkingTokens` | 16384 | Thinking budget of the resumed request |
| `dampedPresencePenalty` | 1.0 | Minimum presence penalty of the resumed request |

## Answers across turns

| Setting | Default | Meaning |
|---|---:|---|
| `answerSimilarity` | 0.85 | Share of common words for two answers to count as the same |
| `answerRepeats` | 3 | Similar answers in a row before a steering message |

## Recipes

### It cuts responses that were fine

Raise `sentenceRepeats` to 6 and `chunkRepeats` to 4. If the cut responses were lists of very short items, lower
`diversityRatio` to 0.04.

For a single task with a lot of intended repetition, use `/loopredirect off` and turn it back on afterwards.

### It reacts too late

Lower `minStream` to 1000 and `sentenceRepeats` to 3. Expect more cuts of text that was not a loop.

### The agent polls on purpose

Raise `toolRepeatNote` and `toolRepeatSteer`, for example to 6 and 10. Keep `toolWindow` at or above the larger of the
two, or that threshold can never be reached.

### The model loops again after every redirect

Set `escalateAfterCuts` to 0, so that every resumed request gets the budget and the penalty. Lower
`dampedThinkingTokens` to 8192 if it still thinks for too long. This needs a server that supports these fields.

### Cloud providers

If your provider rejects the extra fields, the run can fail at the third cut. Set `escalateAfterCuts` to `Infinity`:
responses are still cut and resumed, and requests are never changed.
