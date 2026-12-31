# Workspace tools and subagents

Every ordinary bot always sees Explore and Work through `subagent`, plus a `configure_subagents` tool. They are fresh-context helpers, not permanent teammates or `@handles`. A selected coding workspace is required to run them, not to discover or configure them.

A bot can call:

```json
{"agent":"explore","task":"Find the authentication flow and report relevant files and line numbers."}
```

```json
{"agent":"work","task":"Implement the specified authentication change, preserve unrelated work, and run the relevant tests."}
```

These are arguments to the `subagent` tool. Each invocation creates a fresh, in-memory Pi SDK session with that agent's explicitly confirmed model and thinking level, using the app's model runtime. There is no parent-model/thinking fallback. There is no permanent child bot or saved child session. Only the supplied task and a fixed profile prompt enter its initial context: parent history, private memory, skills, project instruction files and extensions are not automatically loaded. Include necessary constraints and findings in the task.

## Inline configuration

A run without a workspace opens an inline **Choose Workspace** card, then advances to one combined **Explore / Work** configuration card. Its description explains that subagents divide a complex goal into smaller components. Both model/thinking rows initially suggest the current bot's effective settings; these are editable suggestions, not a runtime inheritance rule. **Save & run** validates both rows, commits them atomically for that bot and resumes only the waiting invocation(s). Duplicate requests share one form. No child is created and no working animation appears while setup is pending.

`configure_subagents` opens the same card on user request, including without a workspace. Later openings show saved choices. **Save** changes settings without starting a child. Choices survive sleep, restart, workspace changes and backup/restore; parent-model changes and **Reset Permissions** do not change them. Active children retain their configuration snapshots. There is no global catalogue or new Customize panel.

Only the human can commit selections. Thinking options must be supported by the chosen model. If a saved connection becomes unavailable, the child fails explicitly rather than inheriting another model. Configuration/provider failures return a one-shot `retryId`; `configure_subagents` accepts it as `retry_id` and offers **Save & retry** for that exact task and workspace, with a partial-changes warning for Work when applicable. A failed retry cannot generate another retry ticket. Workspace, permission, task and timeout failures do not trigger model setup.

Cancel saves nothing and does not authorize parent/teammate fallback work. Stop cancels owned waiting requests. Quitting the app interrupts unfinished forms; unsaved drafts are not resumed after restart. Closing the window only hides to the tray and preserves pending forms/drafts. Forms retain drafts across ordinary updates, paging and bot switching. Bounded display-only setup records remain in chat history, not model context. A workspace change during run setup invalidates the old invocation; configuration-only forms remain workspace-independent.

## Tool profiles

| Capability | Bot / work | Explore |
| --- | --- | --- |
| Workspace info, list, paged text/image read, content/glob search | Yes | Yes |
| Write, exact-match edit, single-file delete | Yes | No |
| Bash / package scripts / Git status and diff | Yes | No |
| Recursive subagents | Bot only | No |

`src/main/workspace/workspace.ts` supplies the same file tools to bots and children. `src/main/workspace/workspace-access.ts` supplies their common path authorization. The other capabilities of a permanent bot (browser, teammates, attachments, notebooks and plugins) are not exposed to either child profile.

The existing tool names remain: `workspace_info`, `list_files`, `read_file`, `search_files`; `find_files` adds filename-glob discovery. `read_file` returns at most **2,000 lines or 50 KiB** with one-based `offset`/`limit`, exact total/remaining counts and a continuation offset. Large text files are no longer rejected at 200 KB. The descriptor-checked reader scans in fixed 32 KiB chunks to obtain exact counts, retaining only a bounded page/line prefix: it scans the whole snapshot, not a whole-file memory allocation. A single oversized line produces an explicit notice, not an unbounded buffer or a false claim that the line was read in full. Cancellation and file/destination-change checks remain active. PNG/JPEG/GIF/WebP/BMP reads reuse Pi's inline conversion/resizing and model-awareness, with the app's 10 MB / 40-megapixel input guards.

`list_files` sorts entries, includes dotfiles and directory `/` suffixes, and defaults to 500 entries / 50 KiB. `search_files` accepts native-style `pattern`, `glob`, `ignoreCase`, `literal`, `context`, `limit` and `path`. Existing `query` arguments stay literal unless `literal=false`; specify `pattern` for default regex behavior. Content search defaults to 100 matching lines / 50 KiB, truncates long match lines to 500 characters with a notice, and searches large files. `find_files` defaults to 1,000 regular-file paths / 50 KiB. Local `.gitignore`/`.ignore` rules apply, without silently loading global/out-of-root search configuration; native ripgrep content-glob overrides retain ripgrep semantics. Filename globs are filtered after ignore-aware discovery so they do not re-include ignored files. Search does not follow links; explicit approved reads still may access a canonical linked target. A pinned app-owned ripgrep binary ships in Windows x64 packages and works offline without Git or runtime downloads. Its processes share supervised Stop/timeout/Quit ownership with project tasks. Results are re-read from checked descriptors before child-supplied content can be published.

Writes may create parent directories; edits retain their small-file limit, require one exact match and detect changes during approval. Edit/package-manifest reads are capped before allocation, including growth/replacement races. File deletion always needs individual approval and permits only a regular file, never a folder or symlink.

## Permissions

Relative paths resolve from the selected workspace. Absolute paths and `../` paths are accepted as requests. General file tools resolve actual destinations, including existing symlinked ancestors, before deciding whether external access requires approval. Destinations and the workspace are rechecked after approval. These application-level checks are **not an OS sandbox** or an atomic hostile-filesystem boundary.

Inside-workspace read/list/search operations do not ask. Writes and edits use existing file-write consent. External reads, listings and writes use distinct approval action types; an existing workspace-write grant does not silently approve external writes. Editing an external file needs read and write consent. Strict attachment/image/export path checks remain unchanged.

The desktop approval popup offers **Allow once**, **Allow action type**, **Allow all except high-risk**, and **Deny** for eligible actions. External action-type grants apply to future destinations, not just the first approved directory. Broad consent includes external file access, shell/project commands, file writes, memory and routine creation; deletes, package installation and external plugin writes still have their existing individual gates.

Consent belongs to the parent bot and is shared with its ephemeral children, not other bots. Grants are in-memory, revocable, and invalidated when the selected workspace changes or the app exits. Automatically authorized calls still enter approval history.

## Shell execution

`run_shell` accepts a Bash command and an optional `timeout_seconds` (1–600, default 120). Windows uses native Git Bash; the legacy WSL Bash launcher is not supported by this supervised runner. Unix uses Pi's Bash/shell resolution. Install Git Bash if Windows shell resolution fails; there is no silent switch to WSL or another model/tool backend.

Shell/project commands have account-level filesystem/network access. Their approval popup explicitly warns that they can access files outside the workspace. Once their action type or a broad grant is approved, commands run without repeated prompts; there is **no per-path outside-access interception inside commands**. Environment credential variables are removed, but that does not prevent access to credentials or other resources on disk.

Commands retain the existing bounded-output runner and process cleanup: Windows Job Object supervision and POSIX process groups. Stop, command timeout and app shutdown terminate owned descendants. This controls process lifetime, not filesystem/network capabilities. Completed changes are not undone by cancellation.

## Lifecycle and accounting

Subagent reports return to the parent as a tool result, not a copy of the child's entire conversation. Reports are limited to 20,000 characters in model-facing text; the complete report remains in tool details. Child assistant/tool usage is included in the parent SDK session totals. Each invocation appears as a slim, collapsed-by-default disclosure with a short task title, current activity, state and elapsed time. Expanded history groups consecutive repeated actions and shows short filenames, not full prompts, commands, absolute paths or raw output. Utility typography stays compact regardless of chat font size, and there are no nested scrolling panels. Explore uses a subtle orbiting-node animation; work uses assembling tiles. Animations stop on completion/failure/cancellation and respect reduced-motion preferences. Successful steps use checkmarks. Manual expansion and working glyphs remain stable across live updates. Exact commands remain available in permission reviews. Progress is display-only; the parent's model receives only the final report/error, alongside its original delegation arguments. The generic parent working row is suppressed during active delegation, but approval/question waiting states remain visible.

Progress travels from child lifecycle events through the parent tool update callback, engine snapshot and status-only IPC. Completed cards are saved as bounded display-only session records and survive paging, compaction archives and restart without becoming model context. The latest 64 actions are retained per call, with an omitted-action count for longer histories. Stable invocation/action identities prevent provider ID reuse from merging cards or steps.

Running children have a 10-minute deadline and a 32-turn limit; the child clock starts after setup confirmation. Stop/denial cancels the owning call, pending approvals and commands; failures are explicit and must not be automatically retried. Child sessions are aborted/disposed on every exit path. PDF OCR still uses its existing small, tool-free `completeSimple` calls.

Tests: `tests/subagent-setup.test.mjs` covers guided setup, persistence, deduplication, cancellation/commit races and scoped retry tickets. `tests/subagent-tool-visibility.test.mjs` captures actual OpenAI/Codex provider payloads offline, including legacy history and workspace changes; declarations may be top-level tools or native mid-conversation additions. `tests/workspace-file-tools.test.mjs` compares actual installed Pi reader output and tests fixed input buffers, giant lines, Unicode boundaries, cancellation, growth/replacement, image bounds, large-file/native search, ignore/glob rules and verified cleanup. `tests/workspace-access.test.mjs`, `tests/shell.test.mjs`, `tests/subagents.test.mjs`, existing permission/cancellation/engine tests. Feature smoke additionally exercises the actual packaged image worker and bundled native search binary. The new session tests use offline Pi model streams; no model API call is needed. `tests/subagent-progress.test.mjs` covers IPC, persistence, indexing and archive safety. Run `npm run subagent-ui-smoke` for actual Electron DOM checks and screenshots of progress states and the combined configuration flow in the real app renderer, including independent selections, stable drafts, workspace guidance, reopening, cancellation, light-theme and responsive layout.
