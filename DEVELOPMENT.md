# PiKins Development Guide

## Prerequisites

- **OS:** Windows x64
- **Runtime:** Node.js 24+ and npm

## Setup & Run

```bash
npm ci
npm start
```

Configure a model provider via environment variable (e.g. `OPENROUTER_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`) or inside **Settings & providers → Providers**.

## Scripts

| Command | Purpose |
| --- | --- |
| `npm run build` | Compile main/renderer TypeScript, bundle renderer, copy assets |
| `npm start` | Build and launch Electron |
| `npm test` | Build and run unit + model gateway tests |
| `npm run smoke` | Offline Electron smoke check |
| `npm run ui-smoke` | UI, themes, Markdown, browser, and peer-loop smoke suite |
| `npm run chief-ui-smoke` | Chief delegation, approvals, routines, and handover smoke |
| `npm run docfoo-ui-smoke` | DocFoo UI, collection/graph import, and replay smoke |
| `npm run telegram-ui-smoke` | Offline Telegram QR, streaming, and `dfq` smoke |
| `npm run pack` | Build unpacked Windows app in `release/win-unpacked` |
| `npm run release:win` | Build release bundle, NSIS installer, portable ZIP, and `SHA256SUMS.txt` |

## Source Layout

Entrypoints:
- `src/main/bootstrap.ts` — early startup window and `src/main/main.ts` loader
- `src/renderer/renderer.ts` + `src/renderer/index.html` — main desktop UI
- `src/preload/preload.cts` — sandboxed IPC bridge

| Directory | Responsibility |
| --- | --- |
| `src/main/app/` | Startup, tray, shortcuts, app-data paths, auto-updates |
| `src/main/agents/` | Pi SDK engine, Chief coordinator, subagents, Q&A, routines |
| `src/main/chat/` | Sessions, messages, streaming, history, compaction, memory |
| `src/main/storage/`, `backup/` | SQLite profile database worker and encrypted backup/restore |
| `src/main/browser/` | Isolated per-bot Chromium lifecycle, snapshots, and interaction tools |
| `src/main/workspace/` | Workspace file tools, ripgrep search, project command supervisor |
| `src/main/documents/`, `media/` | Document extraction, OCR, attachments, image gallery & thumbnails |
| `src/main/providers/`, `security/` | Provider auth, OS-encrypted secrets (`safeStorage`), approvals |
| `src/main/docfoo/` | DocFoo CLI installation, scan/index, retrieval, notes, graph replay |
| `src/main/integrations/` | Composio MCP plugins, Koofr backups, Marimo notebooks, Telegram bot |
| `src/main/speech/`, `skills/` | Hold-to-talk speech transcription and app-owned skills catalog |
| `src/renderer/` | Feature UI modules, themes (`styles/`), components, and settings |
| `src/shared/` | Cross-process IPC contracts and pure domain helpers |
| `pikins-model/` | Cloudflare Worker model gateway and bundled defaults |

## Architecture & Feature Docs

- [Architecture overview](docs/architecture/README.md)
- [SQLite persistence & recovery](docs/PERSISTENCE.md)
- [Continuous chat history](docs/CHAT-HISTORY.md)
- [Compaction memory](docs/COMPACTION-MEMORY.md)
- [Subagents](docs/SUBAGENTS.md)
- [Telegram bridge](docs/telegram.md)
- [System tray lifecycle](docs/TRAY.md)
- [Packaging & publishing](docs/DEPLOYMENT.md)
