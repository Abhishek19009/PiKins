# DocFoo KG replay

## Scope

A clean, dependency-free, theme-aware Canvas viewer, only in DocFoo's own chat.
Click **Replay graph** after a successful query to open an in-app modal.
No Blender work, Pi upgrades, changes to DocFoo desktop or its mirrored KG/OCR
crates, native popup windows, live stage streaming or publishing are involved.

## Producer: `../DocFoo_CLI`

`kg --status --json` advertises `kg.query.snapshot.v1` in `data.capabilities`.
Only then does PiKins request `kg --query=... --snapshot --json`.
Legacy CLIs never receive the unknown flag, and ordinary CLI query output is
unchanged. The flag requires a query and JSON format.

`data.replay` has schema `docfoo.kg.replay/1`:

- `scope`, `buildUid`: recorded identity; no absolute paths.
- `nodes`: `{id,name,type,degree}` using original entity keys.
- `edges`: `{source,target,rel}` using those same keys.
- `sections`: bounded evidence/guide section membership `{title,ids}`.
- `frames`: actual typed stage events `{type:'stage',pass,seq,step,data}`.
- `totalNodes`, `totalEdges`, `omittedNodes`, `omittedEdges`.
- `traceTruncated`, `eventListCap:64`.

The query and export share a SQLite read transaction. Snapshotting never
hydrates the entire graph. Small graphs fit in full; larger graphs retain
recorded seeds/anchors/leads/hop entities first, then evidence, one-hop context
and background hubs/entities. SQL ordering and selection are deterministic.
Hard limits are 1,000 nodes, 4,000 relations, 500 stage frames plus an overflow
marker, and 4 MB. Entity/section keys and stage text are bounded to 12,000
UTF-16 code units without altering their identity; the producer reserves space
for the consumer's artifact envelope. Stage lists are already capped upstream (64; scored previews
40); a replay cannot claim to show every internal traversal visit. Unknown
stages are retained and advance the player. An export failure adds
`data.replayError` rather than failing the answer.

The CLI does not save these files or start an HTTP visualizer. PiKins owns
history, retention and backup. Existing CLI `--save` behavior is unchanged.

## Consumer: PiKins

`src/shared/docfoo/docfoo-replay.ts` is the portable contract and validator.
`src/shared/docfoo/docfoo-replay-scene.ts` contains the deterministic community/ring
layout and pure seekable stage reducer. No original Pulse UI modules are
copied. Node coordinates remain fixed during replay; only genuine recorded
highlights change. Pacing compresses model waits into readable beats, scaled
by the speed control.

`src/main/docfoo/docfoo-replays.ts` writes an atomic, hash-checked, app-owned artifact:

```
<userData>/docfoo-replays/<queryUUID>.json
{format:'pikins-docfoo-replay',version:1,queryId,replay}
```

Only counts, bytes and SHA-256 are stored in `DocfooQuery.replay`. Graphs never
enter normal AppView/status IPC or every `pikins.json` rewrite. The read-only
`docfoo:replay` action resolves a query from history before reading its artifact;
UUID paths, links, byte limits, checksum, graph references and scope are checked.
No new bot tool or general filesystem access is exposed. A valid replay can be
opened after restore without installing/reconnecting DocFoo.

Artifacts follow the existing visible/hidden caller-linked query retention.
Clear saves the remaining references before sweeping removed snapshots;
startup removes only orphaned app-owned replay files. Handoffs, bot deletion,
external libraries and installed plugins are not changed. Invalid optional
replays never invalidate a completed answer.

## Player and themes

`src/renderer/docfoo/docfoo-replay.ts` owns Play/Pause, Restart, seek, speed, Fit,
pan/zoom, labels and node inspection. Colors use the active app palette. CSS
lives in `src/renderer/docfoo/docfoo.css`. DPR is capped at 2; animation redraws are
limited to active stage transitions. Theme changes repaint an already-open
canvas. Reduced motion shows the final static state, disables Play, and retains
manual stage seeking. The player includes an inline stage explanation, an expandable
reading guide, and separate counts for named visits versus the trace-reported
traversal total. **Seeds** are starting matches; **Recorded visits** are IDs named
in anchor/descent/hop previews; **Evidence context** is entity membership in
selected evidence sections, not final answer citations. Membership may exceed
named visits because section context is broader and recorded previews are capped.
Counts overlap and must not be added together. Green evidence rings preserve
blue seed/amber visit centers instead of hiding those roles. Node inspection
lists current roles and selected section names without inferring unrecorded
visits. Reordering removes dropped context; each retrieval pass has its own
visitation/evidence counts. Labels use collision-aware placement rather than
printing all evidence members. Original Light/Dark and both Excalidraw variants
are supported, including live changes in an open player.

The modal disposer releases timers, animation frames,
resize/theme/motion observers, pointer handlers and its keyboard focus trap.
Closing restores focus to the original control.

Only successful answers with recorded snapshots get a Play button. Caller
replies and expanded collaboration answers explicitly suppress it. Old CLI
installations receive a capability/upgrade notice, not a fabricated citation
map or retroactively generated historical traversal.

## Backups

Referenced artifacts join the existing snapshot allowlist, manifest and byte
budget. Missing/corrupt optional replay files are excluded with an explanatory
history notice rather than preventing an otherwise valid backup. Restore is
strict: referenced files must match metadata/checksums and graph bounds;
orphaned replay entries are rejected. The `docfoo-replays` directory participates
in the same-volume rollback transaction. Old backups without replay files and
legacy six-target restore journals remain supported.

Full SQLite graph databases and documents remain excluded. Replay artifacts
contain original entity names and retrieval metadata and are private chat data:
local files are not encrypted; Koofr snapshots encrypt them like other chat
content. No cloud calls are added by replay.

## Local checks

- `npm test`: parser, lazy artifact lifecycle, genuine/legacy capability paths,
  deterministic layout/reducer, original history and backup/restore safety.
- `npm run docfoo-ui-smoke`: real Electron UI/IPC, fake OCR/model/downloader;
  all four themes, explanatory counts/roles, controls, keyboard inspection, reduced motion, cleanup and
  DocFoo-only placement. Fixture snapshots are synthetic test data only.
- In `../DocFoo_CLI`: `cargo test -p docfoo-cli --offline`, including real
  retrieval with the fake sidecar, scope preservation, caps, capture overflow
  and consistent read snapshots during concurrent WAL writes.

These checks use isolated data and no paid model queries. Snapshot support was
introduced in DocFoo CLI v0.1.2. Install/update it through DocFoo's space using
the released Windows ZIP and SHA-256 sidecar. PiKins checks the advertised
capability instead of inferring support from the version number; replay is
available for new queries, not retroactively for answers without recorded traces.
