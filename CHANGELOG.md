# Changelog

## [0.0.2] - 2026-12-19

- `/loop-redirect` opens a settings screen in Pi: on/off, sensitivity, each detector, redirect style, your own
  instruction for the model, extra limits, and every threshold. Nothing needs to be edited outside Pi.
- The same options work as typed arguments, with completion, for example `/loop-redirect sensitivity high`.
- Settings are saved in `loop-redirect.json` in Pi's agent folder and survive restarts. Before, turning the extension
  off lasted only until `/reload`.
- `/loopredirect` is gone. Use `/loop-redirect`.
- Packaged for npm as `pi-loop-redirect`.
- Default behaviour is unchanged.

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
