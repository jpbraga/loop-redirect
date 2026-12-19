# How it works

loop-redirect listens to Pi's extension events. It has four independent detectors. Three of them only add information
for the model. One, for loops inside a single response, has to cut the response.

- [Repeated tool calls](#repeated-tool-calls)
- [Failing tools](#failing-tools)
- [Loops inside one response](#loops-inside-one-response)
- [Near-identical answers](#near-identical-answers)
- [When the counters reset](#when-the-counters-reset)
- [Events used](#events-used)
- [Known limits](#known-limits)

The numbers below are for the default settings, sensitivity `normal` and style `standard`. Names such as `noteAt` refer to
the options described in [Tuning](tuning.md), which you change with `/loop-redirect`.

## Repeated tool calls

Each call is reduced to a signature: the tool name plus its arguments. The order of argument keys does not matter. The
last 12 signatures are kept (`window`), so repeats count even with other calls in between.

| Identical calls in the window | Response |
|---|---|
| 1 or 2 | Nothing |
| 3 or more (`noteAt`) | A note is added to the result |
| 5 or more (`messageAt`) | Also a steering message, once per signature and prompt |

The call always runs. The note says so, and leaves room for repetition on purpose:

> [loop-redirect] This exact call has now run 3 times with the same arguments (it ran; nothing was blocked). If you are
> not deliberately polling or repeating on purpose, it will not give new information: use what you have and change
> approach.

Pi delivers a steering message before the next model call, without interrupting what is running.

Calls made from inside another tool are ignored. Only the calls the model makes directly count.

## Failing tools

When the same tool returns an error 3 times in a row (`failuresAt`), each further error result gets a note, whatever the
arguments were:

> [loop-redirect] `edit` has failed 3 times in a row. Do not retry blindly: read the error, fix the cause, or use another
> way.

One success of that tool clears its streak. Other tools do not affect it.

## Loops inside one response

While the model streams, its reasoning and its answer are checked separately, every 400 new characters.
Before comparing, the text is put in lower case, and Markdown symbols, quotes, hyphens and extra spaces are removed.
Nothing is checked until this normalized text reaches 1,500 characters (`minLength`).

Any one of these three checks is enough:

| Check | Finds | Rule |
|---|---|---|
| Repeated sentence | The same thought restated between other text | A sentence of 30+ characters appears 4 times |
| Low variety | Short phrases cycling, such as "ok. writing. outputting. ok." | The last 4,000 characters have 400+ words, and fewer than 6% of them are distinct |
| Repeated block | Longer passages copied over and over | The last 200 characters appear 3 times in the response |

### What happens on a cut

1. The response is aborted.
2. The saved message is trimmed. Reasoning longer than 1,200 characters keeps its first 1,200 (`keepLength`), followed by
   `[... repeated reasoning removed by loop-redirect]`. The answer text is trimmed the same way only if the answer was
   the part that looped.
3. When Pi has settled, the extension sends a redirect message that starts a new turn. You do not need to type
   anything.

The redirect message quotes a sample of the loop, asks the model to sum up what it already concluded and to take the
next concrete step, and suggests writing very large outputs in parts.

### From the third cut on

A model that loops again after two redirects (`limits`) usually needs more than words. The request that
resumes the run after the third and later cuts gets:

| Field | Value |
|---|---|
| `thinking_token_budget` and `thinking_budget` | 16,384 |
| `presence_penalty` | 1.0, or the request's own value if that is higher |

Both budget names are sent because servers differ in the one they read. A server that supports neither ignores them or,
if it is strict, rejects the request. Later requests go out unchanged.

## Near-identical answers

At the end of each turn, the words of the answer are compared with those of the previous answer. Similarity is the
number of shared words divided by the number of different words in both (Jaccard). Words of one or two letters are
ignored, and so are answers under 40 characters.

After 3 answers in a row that are each at least 85% like the one before, the model gets a steering message asking it to
change the approach or to say what is blocking it. The count then starts over.

## When the counters reset

| What | Reset by |
|---|---|
| Tool calls, failures, answers, cuts of this prompt | Your next message |
| Failures of one tool | A success of that tool |
| Totals shown by `/loop-redirect` | `/reload` or a new Pi process |

Messages the extension sends itself do not reset anything. That is how it knows that a resumed run has looped again.

## Events used

| Pi event | Use |
|---|---|
| `input` | Reset the counters and read the settings again on a user message |
| `tool_call` | Count identical calls, send the steering message |
| `tool_result` | Add notes |
| `message_start`, `message_update` | Follow the stream and look for loops |
| `message_end` | Trim the cut message |
| `agent_settled` | Send the redirect message and resume |
| `before_provider_request` | Add the budget and penalty to one request |
| `turn_end` | Compare answers |

## Known limits

- **Tool call arguments are not checked while they stream.** A loop inside a file the model is writing through a tool
  call is not cut.
- **Slightly different calls are different calls.** Reading the same file with another offset, or the same command with
  an extra space, does not count as a repeat.
- **Paraphrased loops pass.** The text checks look for repeated wording, not repeated meaning.
- **Short loops pass.** A response under about 1,500 characters is never cut.
- **Legitimate repetition can be cut.** Examples are test data, lyrics or tables with the same long line 4 times.
- **It cannot make a model solve the task.** It can only break the loop and say so.
