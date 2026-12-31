# PiKins connection troubleshooting

Adapted from marimo-team/marimo-pair.

Use marimo_execute with the notebook ID returned by marimo_list/marimo_read. The host resolves the exact current session on each call; do not guess session IDs or target a different notebook. The popup must be fully loaded. No active session means ask the user to open its durable link. Multiple matching sessions are an error, not permission to choose arbitrarily.

Auth tokens and localhost addresses stay in the main process. Do not request, print, copy, or invent a token/URL; the app supplies authenticated requests internally. No Bash/curl/jq/WSL configuration is necessary.

Code is a literal Python string in the tool call. For each kernel, first execute `import marimo._code_mode as cm; help(cm)` and wait for success. Only later use cm APIs. Scratchpad supports top-level async.

## Pinned inspection caveats

In 0.25.1 the generated `help(cm)` summary incorrectly lists `NotebookCell` constructor parameters such as `graph_errors` and `outputs` as readable attributes. Use the real properties: `id`, `name`, `code`, `config`, `status`, `errors`, `output`, `console_outputs`. Errors already include graph and runtime errors. For method details, inspect the method itself, not just a generated class summary.

Output and console buffers are snapshots captured BEFORE the scratchpad request executes. After a mutation, a second `cm.get_context()` in the same request still sees the old rich output; inspect in a NEW approved marimo_execute request. Do not repeat execution solely because that old timestamp did not change. Check fresh errors/status plus output MIME/timestamp/content metadata. Run buttons reset to False after automatic dependent execution; queued runs are applied before UI value updates, not in source-line order.

- Connection/server failure: reopen the popup; use Repair if the installed version is wrong.
- Missing/stale session: wait for the loaded UI or ask the user to reopen. Inspect state after reconnect.
- Cancelled/timeout/stream without completion: outcome may be unknown. NEVER automatically retry mutation/execution; inspect and seek fresh direction.
- SyntaxError: correct submitted Python.
- ImportError: report missing dependencies; request named packages through marimo_install_packages, with per-call approval.

All app-managed execution/install uses the shared venv; this is not an OS sandbox. Minimize only hides the editor; its runtime, state and explicitly granted bot execution consent continue. Terminate or app exit kills its server/kernel and clears that consent. Restore uses the same kernel; package installs still need individual approval. Source files persist; transient scratchpad names do not.
