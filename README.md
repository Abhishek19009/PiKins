<div align="center">

<h3>
  <img src="assets/pikins-wordmark.svg#gh-light-mode-only" alt="PiKins" width="230" />
  <img src="assets/pikins-wordmark-dark.svg#gh-dark-mode-only" alt="PiKins" width="230" />
  <br />
  Desktop workspace for persistent AI teammates, coordinated tasks, and grounded document knowledge
</h3>

<p>
  <a href="https://github.com/Abhishek19009/PiKins/releases"><img src="https://img.shields.io/badge/Electron-41%20%7C%20TypeScript-3178c6?style=flat-square&logo=typescript&logoColor=white" alt="Electron & TypeScript" /></a>
  <a href="#how-it-works"><img src="https://img.shields.io/badge/Storage-Local%20SQLite-0ea5e9?style=flat-square&logo=sqlite&logoColor=white" alt="Local SQLite" /></a>
  <a href="https://github.com/Abhishek19009/docfoo-cli"><img src="https://img.shields.io/badge/Retrieval-DocFoo%20KG-10b981?style=flat-square" alt="DocFoo Knowledge Graph" /></a>
  <a href="#quick-start"><img src="https://img.shields.io/badge/OS-Windows%20x64-475569?style=flat-square" alt="Windows x64" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-22c55e?style=flat-square" alt="MIT License" /></a>
</p>

<p>
  <a href="#why-pikins">Why PiKins?</a> &nbsp;·&nbsp;
  <a href="#real-team-execution">Real Team Execution</a> &nbsp;·&nbsp;
  <a href="#how-it-works">How It Works</a> &nbsp;·&nbsp;
  <a href="#key-capabilities">Capabilities</a> &nbsp;·&nbsp;
  <a href="#quick-start">Quick Start</a> &nbsp;·&nbsp;
  <a href="#development">Development</a>
</p>

<br />

<img src="assets/examples/team-light.png#gh-light-mode-only" alt="PiKins desktop workspace showing Chief delegating tasks to DocFoo, Ada, and Lin with pinned browser preview and team routines" width="920" />
<img src="assets/examples/team-dark.png#gh-dark-mode-only" alt="PiKins desktop workspace showing Chief delegating tasks to DocFoo, Ada, and Lin with pinned browser preview and team routines" width="920" />

</div>

---

## Why PiKins?

Most desktop AI apps give you a pile of disposable chat tabs. Every new task starts from scratch, files and browser sessions are scattered, and delegating multi-step work means copy-pasting between windows while babysitting every tool call.

**PiKins gives you a persistent, local-first team:**

- **Named teammates with continuous memory.** Each bot keeps its own instructions, workspace folder, continuous compacted conversation, and learned memory—plus an idle sleep lifecycle so inactive sessions stay light.
- **Chief coordination without blocking.** Ask **Chief** to coordinate across specialists (research, design, implementation). Chief dispatches independent work, tracks every task and routine, and reports back as each teammate finishes.
- **Grounded document answers via DocFoo.** Built-in integration with [DocFoo](https://github.com/Abhishek19009/docfoo-cli) brings whole-section retrieval, inline cropped figures, study notes, and interactive knowledge-graph replay right into your workspace.
- **Isolated per-bot Chromium & explicit approvals.** Every teammate gets its own persistent browser preview with manual takeover and sign-in shielding. Clicks, typing, screenshots, file writes, deletes, and shell commands pass through clear, revocable approval gates.
- **Local-first storage & OS-encrypted secrets.** Profiles, messages, and schedules live in a dedicated local SQLite database (`pikins.sqlite`), provider keys are protected with Windows DPAPI (`safeStorage`), and optional encrypted backups sync to Koofr.

---

## Real Team Execution

Instead of paraphrased walls of text, PiKins teammates share grounded evidence, run code in scoped workspaces, and surface real artifacts inline.

<table>
  <tr>
    <th width="34%">Typical Chat Wrapper</th>
    <th width="66%">PiKins Workspace (Real Output)</th>
  </tr>
  <tr>
    <td valign="top">
      <p><i>Single stateless thread where you manually paste paper excerpts, copy code into an editor, and re-explain context every session.</i></p>
      <p>
        ❌ No persistent teammate roles<br/>
        ❌ No inline figures or verified line citations<br/>
        ❌ No isolated browser or approval history<br/>
        ❌ No scheduled routines or Telegram sync
      </p>
    </td>
    <td valign="top">
      <p>Teammates query your indexed <strong>DocFoo</strong> library directly, return exact <code>[file:start-end]</code> citations alongside real cropped figures, and reuse that verified evidence when designing or implementing in your workspace.</p>
      <p align="center">
        <img src="assets/examples/evidence-dark.png" alt="PiKins teammate returning grounded DocFoo answer with inline FlashAttention diagram and exact citations" width="96%" />
      </p>
      <p><sub>Actual PiKins conversation with attributed DocFoo retrieval, inline figure preview, and downloadable attachments.</sub></p>
    </td>
  </tr>
</table>

---

## How It Works

1. **Assemble your team:** Create named teammates with custom roles, model/thinking settings, optional coding workspaces, and procedural pixel-animal avatars.
2. **Coordinate through Chief:** Send a multi-part goal to Chief (from desktop or Telegram) or message any teammate directly with `@mentions` and `#skills`.
3. **Ground & execute safely:** Teammates retrieve cited evidence through DocFoo, browse in isolated Chromium tabs, run scoped subagents (`explore` / `work`), or pair on live Marimo notebooks—all gated by explicit action approvals and inline Q&A cards.
4. **Stay continuous:** Background compaction archives older history cleanly while preserving crucial user preferences, routines run in the system tray, and everything persists locally in SQLite.

---

## Key Capabilities

| Area | What's Included |
| --- | --- |
| **Team & Chief** | Named persistent bots, Chief coordinator, non-blocking task dispatch, team activity log, routines with timezone schedules, bot collections & pins |
| **Document Knowledge** | Native [DocFoo](https://github.com/Abhishek19009/docfoo-cli) scan/index/query, ZIP collection & graph import, inline figures, study notes, and graph replay |
| **Browser & Web Research** | Isolated per-bot persistent Chromium preview, sign-in shielding, manual takeover, plus keyless API-first `web_search` and `web_fetch` |
| **Workspaces & Subagents** | Per-bot folder access, ripgrep search, project command supervisor, and ephemeral `explore` / `work` subagents |
| **Integrations** | Telegram owner-paired bridge (including direct `dfq` DocFoo queries), live Marimo Python notebooks, Composio MCP plugins, and encrypted Koofr backups |
| **Voice & Interface** | Hold-to-talk speech-to-text (`Alt + Backquote`), Dark / Soft Stone Light / Excalidraw sketch themes, scalable reading controls, and system-tray background operation |

---

## Quick Start

### Option 1: Download Windows Release

Download the latest Windows x64 installer (`PiKins-*-win-x64-setup.exe`) or portable ZIP (`PiKins-*-win-x64-portable.zip`) from [**Releases**](https://github.com/Abhishek19009/PiKins/releases).

### Option 2: Run From Source

Requires **Windows x64**, **Node.js 24+**, and **npm**.

```bash
git clone https://github.com/Abhishek19009/PiKins.git
cd PiKins
npm ci
npm start
```

Connect a provider in **Settings & providers → Providers** (or export an API key such as `OPENROUTER_API_KEY`, `OPENAI_API_KEY`, or `ANTHROPIC_API_KEY`).

---

## Development

| Command | Description |
| --- | --- |
| `npm start` | Build TypeScript/renderer bundles and launch Electron |
| `npm test` | Run unit tests and model gateway tests |
| `npm run smoke` | Run offline Electron startup & IPC smoke check |
| `npm run ui-smoke` | Run UI, theme, browser, and peer-loop smoke suite |
| `npm run release:win` | Build Windows x64 NSIS installer, portable ZIP, and `SHA256SUMS.txt` |

See [DEVELOPMENT.md](DEVELOPMENT.md) for source organization, [docs/architecture/README.md](docs/architecture/README.md) for architecture diagrams, [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) for packaging, and [pikins-model/README.md](pikins-model/README.md) for the Cloudflare Worker model gateway.

---

## License

Released under the [MIT License](LICENSE). Bundled third-party software retains its own licenses (see [THIRD_PARTY_NOTICES.txt](THIRD_PARTY_NOTICES.txt)).
