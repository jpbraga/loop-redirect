# loop-redirect

[![test](https://github.com/jpbraga/loop-redirect/actions/workflows/test.yml/badge.svg)](https://github.com/jpbraga/loop-redirect/actions/workflows/test.yml)
[![license](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

A [Pi](https://pi.dev) extension that notices when the agent is going in circles and **redirects it, instead of
stopping it**.

Models sometimes loop, local reasoning models in particular: they repeat the same tool call, go over the same thought
until the output limit, or give the same answer again. Aborting the run stops the loop, but leaves you to come back
and type "continue". loop-redirect breaks the loop, tells the model what happened, and lets the run carry on.

- **No blocked calls.** A repeated tool call still runs. The model gets a note with the result.
- **No stopped runs.** When a looping response has to be cut, the run resumes by itself.
- **Clean context.** The repeated part of a cut response is trimmed, so the model does not read its own loop again.
- **No setup.** One TypeScript file with no dependencies. It makes no network requests and writes no files.

Tested with Pi 1.10.0.

## Install

```bash
pi install git:github.com/jpbraga/loop-redirect@v0.0.1
```

Leave out `@v0.0.1` to follow the main branch. Start Pi again, or run `/reload`, and type `/loopredirect` to check that
it is on.

To work on the code, clone the repository and link it into Pi's extensions folder instead. Use one method or the other,
not both, or the extension loads twice.

```bash
git clone https://github.com/jpbraga/loop-redirect.git
ln -s "$PWD/loop-redirect" ~/.pi/agent/extensions/loop-redirect
```

## What it does

| Loop | Detected when | What happens |
|---|---|---|
| Same tool call | The same tool runs with the same arguments 3 times within the last 12 calls | The call runs, and its result carries a note. From the 5th time, the model also gets one steering message |
| Failing tool | One tool fails 3 times in a row | The error result carries a note asking for a different approach |
| Repeated reasoning or answer | Sentences, a block of text or a handful of words keep repeating inside one response | The response is cut and trimmed, and the run resumes with a redirect message |
| Same answer again | 3 answers in a row are at least 85% alike | The model gets a steering message |

[How it works](docs/how-it-works.md) explains each detector, the exact order of events and the messages the model
receives.

### What you see

Steering and redirect messages appear in the conversation. After a cut, the model receives a message like this:

> Your reasoning started repeating itself (for example: "let me check the config file again to be sure"). It was cut so
> you can continue. Do not go over the same point again. Summarize what you already concluded in one or two sentences,
> then take the next concrete step (a tool call, an edit or the answer). [...]

Notes on tool results start with `[loop-redirect]`.

### When the model keeps looping

There is no limit on the number of cuts. From the third cut of the same prompt on, the request that resumes the run
also gets a thinking budget of 16,384 tokens and a presence penalty of at least 1.0. Only that one request is changed.
The counters start over with your next message.

## Command

| Command | Effect |
|---|---|
| `/loopredirect` | Shows whether it is on, and the counters |
| `/loopredirect off` | Turns detection off |
| `/loopredirect on` | Turns it back on |

The status line reads:

```text
loop-redirect on | notes 2, steers 1, cuts 1 | cuts this prompt 1 (damped after 2)
```

- **notes**: tool results that got a note.
- **steers**: messages sent to the model, including the one after each cut.
- **cuts**: responses that were cut.
- **cuts this prompt**: cuts since your last message.

The on/off state and the counters live in memory. `/reload` or a new Pi process turns the extension on again and resets
them.

## Before you use it

- **A stuck model can keep spending tokens.** The extension never gives up, by design. With a paid API and an
  unattended run, watch the cost or set a limit somewhere else.
- **The third cut adds provider-specific fields.** `thinking_token_budget`, `thinking_budget` and `presence_penalty`
  suit OpenAI-compatible local servers such as oMLX, where this extension is used. An API that rejects unknown fields
  may refuse that one request. To avoid it, set `escalateAfterCuts` to `Infinity`
  ([Tuning](docs/tuning.md#cloud-providers)).
- **Intended repetition can look like a loop.** Polling the same command gets notes, which the model is told it may
  ignore. An answer that really contains the same long sentence 4 times, such as generated test data, is cut.

[Known limits](docs/how-it-works.md#known-limits) lists what it does not detect.

## Tuning

All thresholds are in the `CFG` object at the top of [`index.ts`](index.ts). [Tuning](docs/tuning.md) describes every
value and has recipes for common cases.

## Privacy

The extension runs inside Pi. It sends nothing anywhere and stores nothing itself. Its messages are part of the
conversation, so Pi saves them in the session and sends them to your model like any other message. A redirect message
quotes up to 160 characters of the repeated text.

## Uninstall

```bash
pi remove git:github.com/jpbraga/loop-redirect
```

If you linked a clone, delete the link: `rm ~/.pi/agent/extensions/loop-redirect`.

## Development

```bash
npm test
```

The tests use Node's built-in test runner on the TypeScript source and need Node 22.18 or later. They do not need Pi or
a model. After an edit, run `/reload` in Pi to load it.

| Path | Content |
|---|---|
| `index.ts` | The extension |
| `test/index.test.ts` | Tests, with a stand-in for Pi's extension API |
| `docs/how-it-works.md` | Detectors, event order, messages and limits |
| `docs/tuning.md` | Every threshold, with recipes |

## License

[MIT](LICENSE)
