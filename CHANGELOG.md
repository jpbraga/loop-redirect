# Changelog

## [0.0.1] - 2026-12-19

First public release.

- Repeated tool calls: a note on the result from the 3rd identical call in the last 12, and a steering message
  from the 5th. Calls are never blocked.
- Repeated failures of one tool: a note on the result from the 3rd failure in a row.
- Reasoning or answers that repeat inside one response: the stream is cut, the repeated part is trimmed and the
  run resumes by itself with a redirect message.
- Low-variety detection for loops made of very short phrases.
- From the 3rd cut of a prompt on, the resumed request gets a thinking budget and a presence penalty.
- Near-identical answers across turns: a steering message.
- `/loopredirect` shows the status and turns the extension on or off.
