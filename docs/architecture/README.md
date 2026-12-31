# PiKins architecture

Feature-organized monolith with process isolation and asynchronous orchestration

[SVG](pikins-architecture.svg) · [PNG](pikins-architecture.png) · Code snapshot: `6d5a94d`

Both images are 4600 × 5660 pixels. The SVG contains selectable text and no external resources. Open it in a browser and zoom.

## Layout

- **Center:** Electron main, Engine, Store, permissions and IPC.
- **Inner ring:** execution context for each area.
- **Outer ring:** source folders, responsibilities and dependencies.
- **Footer:** worker modules, lifecycle, storage and permissions.
- **Solid lines:** calls/control. **Dashed lines:** asynchronous tasks/I/O.
- **Numbered links:** dependencies between feature groups.
- **C:** operations involving data integrity, permissions or required cleanup.

The image groups related modules. It does not show every import or method call.

## Startup

1. `main/bootstrap.ts` opens the startup window before importing `main/main.ts`.
2. Main recovers profile/restore state, constructs services and initializes Engine.
3. Engine recovers chat archives, initializes skills/DocFoo state, creates the shared ModelRuntime and loads cached models.
4. Main loads the renderer, acknowledges any update handoff and completes readiness.
5. The scheduler and sweeper start. Online catalogue refresh, Marimo checks and Composio discovery run in the background.

Ordinary work is blocked before readiness. Window controls and limited setup/repair actions remain available.

**Sources:** `src/main/bootstrap.ts`; `src/main/main.ts:169–174,715–800,1318–1323`; `src/main/agents/engine.ts:245–280`.

## IPC

```text
UI action → window.pikins.action → preload → app:action → main dispatcher → service
Service change → Engine notification → ViewUpdates → app:view/app:update → renderer
```

The app renderer has no Node integration. Preload exposes named actions and events through `contextBridge`; main validates the sender. Renderer feature code uses shared contracts from `src/shared/`.

Browser tabs have a separate annotation preload. Marimo's editor has no app preload. Neither receives the app's `window.pikins` API.

**Sources:** `src/preload/preload.cts`; `src/main/main.ts:98–115,728–746`; `src/main/ipc/view-updates.ts`; `src/main/browser/browser.ts:120–166`; `src/preload/browser/`; `src/main/integrations/marimo/marimo-viewer.ts:27–30`.

## Agent execution

- Engine shares one Pi ModelRuntime across ordinary bots.
- Each ordinary bot has its own persistent Pi session. Turns serialize per bot; different bots can run concurrently.
- Ordinary teammate requests await the recipient's result. Chief dispatch returns a task ID; `chief-inbox.ts` schedules a later result follow-up.
- Routines enter the same Engine execution path after scheduler admission.
- Subagents are fresh in-memory Pi sessions, running in-process with separately configured models. Explore has read-only tools; Work has approved workspace tools.
- Approvals and Q&A suspend the owning task. Mirrored decisions in Chief do not change the grant's owner.
- Idle hosts can retire and reopen from saved history. Reading history does not require an active Pi host.
- DocFoo uses its CLI retrieval path rather than a Pi bot session.

**Sources:** `src/main/agents/engine.ts:514–668,860–962,1078–1138`; `src/main/agents/collaboration.ts:118–220`; `src/main/agents/chief-inbox.ts`; `src/main/agents/scheduler.ts`; `src/main/agents/subagents.ts`; `src/main/security/approvals.ts`; `src/main/agents/qna.ts`.

## Chat history and compaction

| Operation | Execution |
| --- | --- |
| Display history | Lazy, read-only history worker; bounded JSONL pages/indexes |
| Context compaction | Async model call using an isolated in-memory Pi session |
| Archive/checkpoint staging | Short-lived compaction worker; journal and profile commit coordinate installation |
| Memory extraction | Tool-free background model calls; one job per bot, at most two active extractions globally |
| Summary queries | Profile database via the profile writer |

Active model context, display archives and learned memory are stored separately.

**Sources:** `src/main/chat/compaction/background-compaction.ts`; `src/main/chat/compaction/compaction-archive.ts`; `src/main/chat/compaction/compaction-memory.ts:162–246`; `src/main/chat/memory/`; `src/main/agents/engine.ts:674–767`.

## Worker threads

Paths below are relative to `src/main/`. Worker requests and replies use `postMessage`/`parentPort`.

| Worker | Caller | Lifetime / work |
| --- | --- | --- |
| `storage/profile-worker.ts` | `storage/profile-writer.ts` | One write connection per live Store; commits and summary queries |
| `chat/history/history-worker.ts` | `chat/history/history-reader.ts` | Lazy and reused; history reads/indexes |
| `chat/compaction/compaction-worker.ts` | `chat/compaction/compaction-archive.ts` | Per job; archive/checkpoint staging |
| `media/media-worker.ts` | `media/media.ts` | Per job behind a serialized codec queue; image conversion/WASM |
| `backup/backup-worker.ts` | `backup/backup-jobs.ts` | Per snapshot job; create, decrypt, prepare and recovery |

Profile loading/migration and some validated database reads also occur in main. Model/network calls are async I/O in main, not worker-thread jobs.

## Integrations and subprocesses

| Area | Execution and connections |
| --- | --- |
| **DocFoo** | Main orchestrates CLI/model-sidecar process trees. Workspace operations share a FIFO; compatible managed study batches allow up to three read-only queries inside a reservation. |
| **Composio** | Main-process SDK/MCP over HTTPS, with per-bot account/tool grants and per-call approvals. |
| **Telegram** | HTTPS polling, streaming edits and uploads. Gateway routes requests to Chief or direct DocFoo `dfq`; observes Engine task events. |
| **Koofr** | Manual encrypted snapshots over WebDAV. Archive work uses the backup worker. |
| **Marimo** | One active notebook runtime, shared Python venv and local HTTP; editor in an isolated view. Live pairing requires its own grant. |
| **Documents** | Owned Python helper subprocesses using the same venv as Marimo. PDF OCR uses tool-free model calls with at most four active page readers. |
| **Project commands** | OS process groups; Windows uses the bundled PowerShell supervisor/Job Object. |
| **Research / providers** | Async API calls from main. Providers may be remote or an independently running local server. |
| **Speech** | OpenRouter transcription; inserts text into the selected chat draft. |

**Sources:** `src/main/docfoo/docfoo.ts:93–98,161–167,250–276,475–508`; `src/main/docfoo/docfoo-process.ts`; `src/main/integrations/`; `src/main/runtime/python-runtime.ts`; `src/main/runtime/owned-process.ts`; `src/main/workspace/project-tasks.ts`; `src/main/documents/pdf-ocr.ts`; `src/main/runtime/web-search.ts`; `src/main/speech/`.

## Storage

| Location | Contents |
| --- | --- |
| `<userData>/pikins.sqlite` | Profile metadata and summaries; WAL/FULL durability |
| Bot session directories | Active Pi JSONL checkpoints and display archives |
| App-owned asset directories | Chat images/files, user skills and DocFoo replays |
| Selected workspaces | External project files |
| Home `.docfoo` | Document library, graph databases and native Notes |
| Marimo catalogue/notebooks and Python directory | Shared local notebooks and venv |
| OS-encrypted credential files | Machine-local provider/integration secrets |

The live profile and transcripts are not encrypted. Koofr snapshots are separately encrypted and include an allowlisted profile/current-chat/assets/skills scope. Workspaces, credentials, cookies, notebook libraries, venvs and the external DocFoo library are excluded. DocFoo study comments/Notes remain local; retained replay records can migrate.

## Critical operations

- Profile writes require durable commit acknowledgments.
- New work is blocked during startup, closing and exclusive backup/restore operations.
- Permissions are scoped to the executing bot. Approved shell/Python commands still have access to user OS resources.
- Shutdown cancels/drains work, verifies required process termination and closes Store. Cleanup failure blocks exit and permits retry.
- Update/restore require idle-state admission and a profile flush. Update preserves notebook/plugin data; restore has different teardown and reconciliation behavior.
- Stop cancels pending work; completed external effects remain.

**Sources:** `src/main/storage/profile-database.ts`; `src/main/main.ts:802–845`; `src/main/agents/engine.ts:1140–1190`; `src/main/backup/backup-restore.ts`; `src/main/app/updates/`.

## Source and build layout

Main and renderer modules are grouped by feature. `shared/` contains contracts and pure helpers; `preload/browser/` contains annotation helpers. UI infrastructure lives in renderer `components/`, `avatars/`, `styles/`, `types/` and `assets/`.

`main/smoke/` and `tests/` contain validation code. `scripts/` contains build/package utilities. Reviewed skills remain in `src/bundled-skills/`.

Normal TypeScript output mirrors source folders. Runtime assets and bundled release entrypoints retain their established paths. `main/runtime-paths.ts` anchors resource lookup; renderer/asset/release output is defined by `scripts/bundle-renderer.mjs`, `scripts/copy-assets.mjs` and `scripts/optimize-release.mjs`.

[Source-folder guide](../../DEVELOPMENT.md#source-organization) · [Persistence](../PERSISTENCE.md) · [History](../CHAT-HISTORY.md) · [Updates](../APP-UPDATES.md)
