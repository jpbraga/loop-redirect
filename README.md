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
- **Adjustable in Pi.** `/loop-redirect` opens a screen with every option. There is no file to edit.
- **No setup.** It works after the install, has no dependencies and makes no network requests.

Tested with Pi 1.10.0.

## Install

```bash
pi install npm:pi-loop-redirect
```

Or from GitHub: `pi install git:github.com/jpbraga/loop-redirect@v0.0.2`. Start Pi again, or run `/reload`, and type `/loop-redirect` to see
its settings.

To work on the code, clone the repository and link it into Pi's extensions folder instead. Use only one of these
methods, or the extension loads twice.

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

## Settings

Type `/loop-redirect`:

```text
Loop redirect
Changes apply and are saved right away. This session: 2 notes, 1 messages, 1 cuts.

→ Loop redirect           enabled
  Sensitivity             normal
  Repeated tool calls     note+message
  Failing tools           on
  Cut looping responses   reasoning+answer
  Near-identical answers  on
  Redirect style          standard
  Extra limits from cut   3
  Extra instruction       none
  Fine-tune sensitivity   open
  Reset to defaults
```

Move with the arrow keys, change a value with Enter or Space, and close with Esc.

| Option | Values | Effect |
|---|---|---|
| Loop redirect | **enabled**, disabled | The whole extension |
| Sensitivity | low, **normal**, high | How soon everything reacts |
| Repeated tool calls | **note+message**, note, off | How the model is told about repeated calls |
| Failing tools | **on**, off | Notes when one tool keeps failing |
| Cut looping responses | **reasoning+answer**, reasoning, off | Which part of a response is watched and cut |
| Near-identical answers | **on**, off | Message when answers repeat across turns |
| Redirect style | gentle, **standard**, firm | Tone of the messages the model gets |
| Extra limits from cut | never, 1, 2, **3**, 5 | When resumed requests get a thinking budget and a presence penalty |
| Extra instruction | your text | Added to every message, for example "Ask me if you are stuck" |
| Fine-tune sensitivity | 13 thresholds | Each limit on its own |

The defaults are in bold. [Tuning](docs/tuning.md) explains what each level and threshold does, with recipes.

Settings are saved in `~/.pi/agent/loop-redirect.json` and apply to every project. Other Pi sessions that are already
open pick them up with your next message there.

### Without the menu

The same options work as arguments, with completion. This is also the way to change them where Pi has no terminal
screen.

| Command | Effect |
|---|---|
| `/loop-redirect enable`, `/loop-redirect disable` | Turn it on or off |
| `/loop-redirect status` | Show the options and this session's counters |
| `/loop-redirect sensitivity high` | Set an option. `/loop-redirect sensitivity` shows its value and choices |
| `/loop-redirect instruction Ask me if you are stuck.` | Set the extra instruction. `none` removes it |
| `/loop-redirect reset` | Put everything back to the defaults |

The names to type are in [Tuning](docs/tuning.md).

## Before you use it

- **A stuck model can keep spending tokens.** The extension never gives up, by design. With a paid API and an
  unattended run, watch the cost or set a limit somewhere else.
- **The third cut adds provider-specific fields.** `thinking_token_budget`, `thinking_budget` and `presence_penalty`
  suit OpenAI-compatible local servers such as oMLX, where this extension is used. An API that rejects unknown fields
  may refuse that one request. To avoid it, set **Extra limits from cut** to `never`.
- **Intended repetition can look like a loop.** Polling the same command gets notes, which the model is told it may
  ignore. An answer that really contains the same long sentence 4 times, such as generated test data, is cut.

[Known limits](docs/how-it-works.md#known-limits) lists what it does not detect.

## Privacy

The extension runs inside Pi. It sends nothing anywhere and writes one file, its
settings. Its messages are part of the
conversation, so Pi saves them in the session and sends them to your model like any other message. A redirect message
quotes up to 160 characters of the repeated text.

## Uninstall

```bash
pi remove npm:pi-loop-redirect
```

If you installed it from GitHub, use `pi remove git:github.com/jpbraga/loop-redirect`.

If you linked a clone, delete the link: `rm ~/.pi/agent/extensions/loop-redirect`. Your settings stay in
`~/.pi/agent/loop-redirect.json`; delete that file too if you do not want them.

## Development

```bash
npm test
```

The tests use Node's built-in test runner on the TypeScript source and need Node 22.18 or later. They do not need Pi or
a model. After an edit, run `/reload` in Pi to load it.

| Path | Content |
|---|---|
| `index.ts` | The detectors and their reactions |
| `settings.ts` | Options, sensitivity levels and the settings file |
| `menu.ts` | The `/loop-redirect` command and screen |
| `messages.ts` | The texts the model gets, in three styles |
| `test/index.test.ts` | Tests, with a stand-in for Pi's extension API |
| `docs/how-it-works.md` | Detectors, event order, messages and limits |
| `docs/tuning.md` | Every option, with recipes |

## License

[MIT](LICENSE)
