# DocFoo query timing and Off behavior

## What the time measures

DocFoo CLI v0.1.3 already returns `totalSecs` and a bounded `timings` array for
lexical search, routing, topic voting, descent, traversal, evidence preparation,
and synthesis. `totalSecs` is the retrieval **plus writer/provider request**
pipeline—not graph lookup alone. CLI startup and replay export are outside this
timer; PiKins queue time is also outside it.

PiKins now retains these stage timings with the answer and shows retrieval,
writer and total durations, plus an expandable timing breakdown. Writer time
includes provider waiting, prompt processing, generation and any internal
thinking. It does not identify time-to-first-token or server-internal stages.
Old answers retain their real total; missing stage timings are never fabricated.

## Investigation of the reported 19.13-second MiMo query

Read-only examination of its recorded result/replay showed:

- CLI total: **19.128284 seconds**; app wall-clock record: **19.282 seconds**.
- Jev concept routing: **1.7227586 seconds**, with five concept picks.
- Delivered evidence: **16 sections / 56,790 characters**.
- A release-mode offline profile of a temporary SQLite backup, using those same
  recorded routing picks and a stub writer, reproduced the section/character
  counts. Three local pipeline runs took **0.028–0.030 seconds**. Lexical search
  took about 0.002 seconds; traversal 0.001–0.002; evidence assembly 0.012–0.013.
  The prepared writer messages contained **58,267 Unicode characters**. There
  was one writer call and no legacy LLM bridge fallback.

This points to the writer/provider path, rather than graph lookup, as the main
slowdown (roughly 17.4 seconds after recorded routing and measured local work).
That subtraction is an attribution estimate, **not** a captured historical
synthesis timer. The old app discarded the CLI stage timings, so the precise
historical synthesis duration cannot be recovered. No paid/provider call was
made to profile the graph; the original corpus was not modified.

The workspace's evidence budget was unlimited. Reducing it might shorten prompt
processing, but can also discard relevant evidence; this investigation does not
silently change retrieval quality or promise a 4–8-second provider response.

## Why Off can be misleading

Pi clamps unavailable thinking levels to supported levels. The OpenCode Go
DeepSeek V4.1 Flash metadata has `thinkingLevelMap.off = null`; an Off request
therefore becomes Low. A loopback regression using the real v0.1.3 sidecar
confirms `thinking: {type: "enabled"}` and `reasoning_effort: "low"` on the wire.
PiKins keeps Off as the default/requested policy, but prominently warns about
this effective behavior rather than blocking the model (the chosen UX).

The observed OpenCode Go MiMo V2.6 Flash metadata has neither a thinking format
nor an explicit off mapping. The real sidecar's loopback request sends neither a
thinking-disable parameter nor `reasoning_effort` for Off. That establishes the
absence of a disable instruction, **not** whether the real provider thinks by
default. The UI warns that provider-side Off is not guaranteed. No model
capabilities or provider request protocols are overridden based on a guess.

## Live query status

CLI v0.1.4 adds opt-in, immediately flushed `--progress` frames on stderr,
advertised by `kg.query.progress.v1`. PiKins consumes only the versioned,
bounded `docfoo.kg.query-progress/1` protocol and maps known phases to fixed
friendly labels only in the lower typing indicator beside DocFoo’s icon.
Queued/running queries do not add duplicate assistant status bubbles; user
questions, completed answers and terminal failure/Stop/interruption diagnostics
remain in the transcript.

Search, routing, evidence preparation, model waiting and finalization come from
real query events. Writing starts only after the first actual synthesis text
delta. Provider waiting and possible internal thinking remain labelled waiting;
there is no invented percentage, guessed token status or streamed answer text.
Raw diagnostics and payload contents never become live status. Duplicate or
out-of-order events are ignored, progress is kept in memory rather than saved
on every event, and late events after Stop/completion cannot replace results.
Old CLIs receive no unsupported flag and show upgrade guidance.

## Model-save feedback

Save model choices now shows Saving, then an inline success confirmation only
after the IPC save resolves. Failures explicitly say Not saved and do not show
success. Editing selections clears a previous success and marks them unsaved.
Concurrent edits during a save remain marked unsaved; duplicate clicks are
blocked while the save is pending.

## Verification

- `npm test`: bounded timing parsing, persistence, old-history compatibility,
  capability warnings, and the existing DocFoo suites.
- `npm run docfoo-ui-smoke`: saving/success/failure/recovery and timing display.
- `PIKINS_DOCFOO_TEST_AGENT=<v0.1.3 docfoo-agent.exe> node --test tests/docfoo-reasoning-wire.test.mjs`:
  real Pi request encoding against a loopback fixture, never a paid provider.
