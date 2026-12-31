# Profile persistence

## Live storage and migration

PiKins keeps app metadata in **`<Electron userData>/pikins.sqlite`**, using Node's built-in `node:sqlite` in the bundled Electron runtime. There is no native SQLite npm addon or database server to install. Development/tests require Node.js 24, as before.

The first launch of a migrated profile:

1. Reads the existing `pikins.json` only if the database has not been initialized.
2. Applies the existing profile defaults and interrupted-work normalization.
3. Commits all imported records in one SQLite transaction and reads the committed profile back.
4. Renames the original JSON to `pikins.pre-sqlite.json`. If that name exists, a UUID-suffixed recovery filename is used without overwriting it.

The original is not updated afterward and is not included in portable backups. A durable import marker lets startup finish archival after a crash between commit and rename. Failed imports leave the source JSON untouched and can be retried after repair. Corrupt databases and unsupported schema versions are refused, not replaced by stale JSON or a new profile.

Startup now writes a durable `.pikins-profile-format.json` declaration before opening/migrating Store or recovering restored data. Unknown/corrupt declarations are refused without changing the profile. The portable updater compares the outgoing declaration with the post-startup declaration and blocks incompatible binary rollback; it never restores a stale profile snapshot over newer work. The previous `sqlite-v1-transcript-v1` and `sqlite-v1-transcript-v2-composio-key-v1` contracts upgrade atomically to `sqlite-v2-summary-v1-transcript-v2-composio-key-v1` before larger answer records or encrypted key revisions can be written. Future incompatible metadata/transcript changes must update the declaration/migration protocol. See [application update recovery](APP-UPDATES.md).

**Do not run older JSON-only builds against a migrated profile.** They cannot read the database. The recovery JSON contains pre-migration state, not subsequent edits. Keep it until satisfied with the migration; delete it manually if no longer needed. Merely replacing `pikins.json` does not overwrite a valid database.

The live database and original recovery JSON are **not encrypted**. Restrictive filesystem permissions are requested; effective Windows protection depends on directory ACLs. Provider/Telegram/Composio/Koofr credentials remain in their existing machine-local OS-encrypted files. Portable snapshot encryption is unchanged.

## Records and concurrency

Database schema version 2 (`PRAGMA user_version`) adds worker-backed [searchable compaction snapshots](SUMMARY-MEMORY.md) and an FTS5 text index; existing version-1 databases migrate transactionally. Summary text is not materialized into app views. The existing profile tables cover bots, routines, approvals, handoffs, skills, DocFoo queries/study documents, Composio grants/audit, historical bot identities/handles, and individual settings. Each entity has its own JSON record and ordering position; the whole profile is not stored as one JSON blob. Flexible/optional fields remain compatible with the existing `AppData` and portable snapshot schema.

One dedicated worker owns the live write connection. Configuration:

- `journal_mode=WAL`: read connections can see consistent snapshots while the worker writes.
- `synchronous=FULL`: commit acknowledgements prioritize power-loss durability.
- `busy_timeout=5000`: bounded waiting for another connection's lock, on the worker rather than the UI thread.
- Revision checks: independent stale writers fail rather than silently overwriting newer state.

SQLite still has one active write transaction at a time. Application producers submit concurrently and take turns through the queue. Keep the database on a **local filesystem**, not an SMB/network share or a cloud-synchronized live database file.

Sessions, attachments, skill documents, notebooks and credentials retain their separate storage. SQLite transactions do not make those external files or network/model actions atomic. Composio key replacement specifically stages a flushed OS-encrypted `composio-key.dpapi.pending`, then commits its random revision alongside project identity/grant changes, then promotes the candidate. Startup uses the durable profile revision to finish promotion or discard an uncommitted candidate. A lost commit acknowledgment retains both encrypted versions until restart resolves the outcome; failed activation disables Composio rather than mixing an old key with new project metadata. Legacy encrypted raw keys remain readable. Keys and the machine-local revision do not enter portable snapshots. Existing file compensation and service lifecycle guards still apply; skill catalogue mutations serialize and managed-plugin assets roll back if their metadata commit fails.

Routine admission commits the next occurrence before launching work. On startup, a stale routine `running` flag is cleared without requeueing that interrupted occurrence or changing its `enabled`/`nextRunAt` values: future scheduled runs remain active. Saved conversations are preserved, but this is not checkpointed execution resume or exactly-once delivery of external effects. Ordinary overdue schedules retain their existing missed-run coalescing; portable restores still disable routines until explicitly re-enabled.

## Store API contract

`Store.data` is a committed in-memory projection for existing readers and IPC. Persistence is asynchronous:

```ts
await store.transaction(() => {
  // Synchronous, app-owned mutations only. No awaits or irreversible effects.
  store.data.futureBotAppendPrompt = text;
});

await store.updateBot(botId, bot => {
  bot.summary = summary;
  bot.usage = usage;
});
```

Callbacks stage changes, restore the committed view while the worker runs, and publish changes/revision only after acknowledgement. Failed commits preserve live references and the prior persisted state. `updateBot` snapshots only the selected bot, avoiding scans of growing histories for frequent summary/session/usage updates; identity/sidebar changes require the general transaction.

Always await mutator results before reporting success, launching approved work or consuming returned IDs. `background`/`backgroundBot` are explicit, error-reported paths for event producers. `save()` remains an awaited compatibility boundary for legacy direct edits; use transactions for concurrent read/modify/write or array mutations.

`flush()` waits for already queued operations; individual callers remain responsible for handling commit rejection. `close()` rejects new mutations, drains accepted work and closes the worker before restore swaps any files. Retired stores cannot write a replaced profile. Shutdown during approval admission cannot leave a live waiter or authorize a tool. Terminal external work is not automatically repeated because its audit write failed.

The profile projection is still materialized. Ordinary bot/Chief chat history uses [paged JSONL windows, read-only compaction archives and lean active SDK checkpoints](CHAT-HISTORY.md). Bot rows durably own the transcript's committed byte prefix and archived usage; a per-bot file journal compensates interrupted rotation. Existing chats wait for their next successful compaction before conversion; DocFoo's separate profile-backed history is unchanged. This migration does not promise that hundreds of live SDK sessions, huge profile snapshots or provider throughput are free; those are separate scaling limits.

## Backup and restore

Koofr archive format/version remain unchanged. The backup worker reads all database tables in one SQLite read transaction, then emits the existing portable **`pikins.json`** plus allowlisted assets into the encrypted archive. It includes committed data that is still in the WAL. It never copies just a live `.sqlite` file.

Portable snapshots include committed read-only transcript archives alongside active Pi context, referenced assets, cumulative usage and validated `summary-memory.json` records. Profile/summary tables are read in one SQLite snapshot; older backups without summary records remain importable. Retired raw source files and uncommitted archive tails are excluded. New archives require this version; older builds do not understand their references. Old JSON snapshots remain importable. Restore validates and normalizes JSON into a **closed staged database**, closes the outgoing app writer, and swaps the database plus assets under the existing rename journal. Old WAL/SHM files are displaced with their database and restored together on rollback; they cannot replay into the replacement. JSON-only restore journals from older builds are still recovered before opening the store.

The bounded `koofr-recovery` copy remains a portable logical recovery copy; it is not a raw clone of every live database page or cleared transcript. Archived original `pikins.pre-sqlite*.json` files are untouched by restore and must be managed separately.

## Validation and measurement

- `npm test`: full local suite, with a process-tree watchdog rather than relying only on per-test timeouts.
- `npm run test:batch -- --seconds=30 tests/sqlite-persistence.test.mjs tests/sqlite-lifecycle.test.mjs`: focused, bounded regression batch.
- `npm run benchmark:persistence`: synthetic 100-producer workload with a growing history, temporary profiles only. Reports row payload size, durable throughput and queue-inclusive latency. It does **not** benchmark whole-app bot capacity.
- `npm run smoke` / `npm run feature-ui-smoke`: isolated Electron runtime and actual database/backup worker checks. Release packaging also bundles `profile-worker.ts` as a worker entry point.
