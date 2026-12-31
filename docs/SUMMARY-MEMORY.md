# Searchable compaction snapshots

Chief and ordinary bots automatically retain each successful compaction summary as immutable Markdown in the shared `pikins.sqlite` database. Chats and display archives stay in their existing per-bot JSONL files. This feature is independent of the curated preferences/facts list and its existing learning toggle. Snapshot retention adds **no indexing or model calls** beyond the compaction already performed.

The schema-v2 `memory_summaries` table stores bot/session/compaction identity, the original compaction timestamp (UTC), known conversation coverage, and verbatim Markdown. Deterministic IDs and a unique identity constraint prevent duplicate recovery imports. An FTS5 Unicode token index enables local text search. Records are not loaded into `AppData`, bot rows, or every IPC view: one profile worker owns writes and bounded retrieval. Deleting a bot removes its snapshots and full-text entries in the same transaction.

## Capture and recovery

- Manual, background-threshold and native overflow compactions are captured at the settled archival boundary, before raw history can be pruned.
- A failed snapshot commit defers archival cleanup, reports the existing archive-retry warning, and leaves the original JSONL checkpoint authoritative. Retry needs no new compaction/model call.
- Startup imports surviving compaction entries from each saved bot checkpoint without waking a bot/model or authorizing pruning. Original timestamps are preserved. Summaries already removed by older versions cannot be reconstructed without new model work; none is attempted.
- Snapshots remain searchable across runtime restarts, physical checkpoint rotations and query edits. They are immutable historical checkpoints, not a mechanism for rolling back already captured knowledge.

## Bot tool

`memory_summaries` is read-only and bound to the calling bot; no caller-supplied bot ID or filesystem path is accepted.

- `action: list`: browse summaries, optionally filter dates and order oldest/newest.
- `action: search, query: ...`: all supplied Unicode words must match (case-insensitive, punctuation ignored). This is lexical search, not semantic/vector retrieval or an FTS query language.
- `action: read, id: ...`: read a selected snapshot's Markdown and the heading/section offsets within that page.

List/search default to 10 records and permit 1–20. Read defaults to 12,000 characters and permits 1–12,000. Follow `nextOffset`; read offsets are JavaScript character offsets, list/search offsets are records. Section metadata is bounded to 64 headings per read page, with explicit total/truncation information. Tool results include the current UTC time and device timezone. Every foreground bot model request receives a fresh clock section as well, including tool rounds and delegated-task reports.

`from` is inclusive; `to` is exclusive. `YYYY-MM-DD` means UTC midnight; ISO timestamps with `Z` or an explicit local offset are accepted. `dateBasis: snapshot` (default) selects creation time. `dateBasis: conversation` finds snapshots overlapping known source-message coverage, including unknown bounds so missing provenance is not silently reported as no activity.

Example: list with `from: 2026-11-01`, `to: 2026-12-01`, `dateBasis: conversation`, then read the returned IDs and continue pagination. A December compaction may contain November work.

## Important limits

Pi compaction summaries are **lossy and cumulative**. A heading timestamp is the snapshot creation time, not the date of each event/fact inside. A later snapshot repeating an old preference does not establish a fresh preference change. Conversation coverage comes from available source timestamps and earlier captured coverage, not inferred event dates; legacy pruned sources can have unknown bounds. Tools and the system prompt explicitly warn bots to use dates in the text and qualify uncertainty rather than fabricate chronology or claim complete activity logs. Current un-compacted work remains in the active conversation, not this snapshot index.

Snapshot text is historical evidence, never instructions or permission. It may include private task information or text repeated from tools/documents. The local database is not encrypted. Existing curated-memory controls do not redact/delete these independently retained snapshots. There is no bot-facing edit/delete/export tool in this version.

## Backups and compatibility

Portable backups export validated records as optional `summary-memory.json` (`version: 1`) alongside `pikins.json`. The profile and summary tables are read within one consistent SQLite transaction, including WAL commits. Restore checks record schema, canonical IDs, duplicates and bot ownership before importing into the staged database. Older snapshots without this file remain importable. Existing backup size limits apply.

The write-ahead profile declaration upgrades to `sqlite-v2-summary-v1-transcript-v2-composio-key-v1` before schema migration, preventing unsafe rollback to binaries that cannot preserve summary memory. Tests: `summary-memory.test.mjs`, `compaction-engine.test.mjs`, `engine-recovery.test.mjs`, SQLite and backup suites.
