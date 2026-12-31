---
name: marimo-pair
description: "Pair with a running PiKins Marimo notebook: inspect variables, test scratchpad Python, create/edit/run cells and update widgets in the user's live kernel."
license: Apache-2.0
compatibility: PiKins marimo_execute and pinned marimo 0.25.1; the notebook popup must be open.
---
# Pair with a live Marimo notebook

Adapted from marimo-team/marimo-pair (bundled provenance/license). Use `marimo_list` and `marimo_read` to identify the shared notebook ID. Ask the user to click its durable notebook link and wait until its popup loads. Do NOT start/discover other servers or ask for private auth tokens. PiKins resolves the intended UI session and authenticates internally. There is no Bash, MCP transport or external-server pairing in this integration.

For EACH newly opened/restarted kernel, the REQUIRED first code-mode call is:
`marimo_execute {id,code:"import marimo._code_mode as cm; help(cm)"}`.
Wait for successful help output before using cm APIs in a LATER call, including read-only inspections. `_code_mode` is PRIVATE/UNSTABLE: inspect the actual installed API, never import it in notebook cells or reusable library code. For pinned 0.25.1 also follow the caveats below: the generated help mislabels some constructor parameters as readable attributes and omits important snapshot semantics.

Every marimo_execute call executes arbitrary Python in the user's live kernel and requires consent. The human can choose Allow once or Allow this action; the latter trusts only this bot in this running notebook until Terminate, app exit or Revoke. It is not an app-wide grant and does not include package installs. Relevant approvals and Revoke controls appear in the editor and main app. Minimize keeps Python, notebook state and trusted bot work running in the background; Restore reuses the same kernel. Terminate cancels pending live work, stops the kernel and clears execution grants. Never retry cancelled or uncertain executions automatically: inspect current state first and seek new direction. No bot inherits another bot's permission grants.

## Live runtime is the source of truth

Never replace or directly edit an active notebook's .py artifact. The UI can overwrite external edits; use cm for durable changes. A scratchpad starts with a SHALLOW COPY of notebook globals: new names/rebindings disappear after each call, but in-place mutations to notebook-owned objects can persist. Ordinary scratchpad Python is useful for variable/data inspection, testing transformations, imports and widget state.

```python
import marimo._code_mode as cm
async with cm.get_context() as ctx:
    for cell in ctx.cells:
        print(cell.id, cell.code, cell.status, cell.errors)
```

Persistent changes belong in cm:
```python
import marimo._code_mode as cm
async with cm.get_context() as ctx:
    cid = ctx.create_cell("result = data.head()", hide_code=False)
    ctx.run_cell(cid)
```

Use top-level async directly, NOT asyncio.run. Mutation calls are synchronous, NOT awaited. They queue changes until normal context exit; raising discards queued changes. Structural validation does not guarantee execution success. create_cell/edit_cell change structure only; run_cell executes it and may rerun dependents. In the same scratchpad call use ctx.globals for newly computed notebook values, because scratchpad names were copied before execution.

## Reliable inspection and verification (Marimo 0.25.1)

Readable `NotebookCell` properties are `id`, `name`, `code`, `config`, `status`, `errors`, `output`, and `console_outputs`. `cell.errors` covers graph and runtime errors (`kind`, `msg`, `exception`). Do NOT use `cell.graph_errors` or `cell.outputs`: generated `help(cm)` lists these constructor parameters as attributes, but they are not readable instance properties. For detailed method help use e.g. `help(cm.AsyncCodeModeContext.set_ui_value)`; a compact class summary is not a full contract.

Rich `cell.output` and `cell.console_outputs` are FROZEN at the start of each `marimo_execute` request. Running/editing cells or opening another cm context in the SAME request does not refresh them. A new approved request is needed. Status/errors can update while output is still old, so `status=exception` with `errors=[]` or an unchanged output timestamp is not enough to conclude a new execution failed or never happened.

Use a two-request verification pattern, after the required bootstrap:

1. In one approved request, read current cell code, perform a deliberate edit/run or set a UI value, then exit the context. Do not repeatedly trigger it because same-request output looks stale.
2. In a NEW approved request, inspect the affected cells' current status/errors and output metadata. Use MIME type, timestamp and data length/content markers; do not dump a large HTML/GIF/base64 payload into chat. Read actual errors before another mutation. If outcome remains uncertain, seek direction rather than re-running.

```python
# Request 1: trigger a known run button once
import marimo._code_mode as cm
async with cm.get_context() as ctx:
    ctx.set_ui_value(ctx.globals["run_btn"], True)
```

```python
# Request 2: inspect fresh state without mutating it
import marimo._code_mode as cm
ctx = cm.get_context()
cell = ctx.cells["TARGET_CELL_ID"]  # use the ID obtained from inspection
out = cell.output
print("status:", cell.status)
print("errors:", [(err.kind, err.msg) for err in cell.errors])
print("output:", None if out is None else {
    "mimetype": out.mimetype, "timestamp": out.timestamp,
    "length": len(out.data) if isinstance(out.data, str) else None,
})
```

A run button normally resets to False after automatic dependent execution. False afterward does not mean the trigger failed. Structural edits/queued runs are applied BEFORE queued UI updates, regardless of call order in the block; do not combine `run_cell` with a button update as a supposed ordered force-run. An intentional `mo.stop` waiting branch is not a successful simulation run. Scratchpad/command success alone is not proof that every affected notebook cell succeeded.

## Read before writing

- ctx.cells exposes ordered cells by ID/name/index with code/config/state/errors; IDs are opaque.
- ctx.graph exposes definitions/references plus ancestors/descendants.
- Read the CURRENT cell body immediately before edit_cell and supply the FULL replacement body, not @app.cell wrappers. The human may have edited it.
- Reuse existing imports/names. Each public name has exactly one owner; names with an underscore prefix are cell-local. No cycles or wildcard imports.
- Delete deliberately: deleting a cell removes defined globals and affects descendants. Reuse empty cells when appropriate.
- Keep expensive stages upstream of presentation. Use native mo.ui controls for standard interaction, anywidget for bespoke representation.

## Packages and widgets

All app-managed Python activity uses the universal PiKins venv, never uvx/--sandbox/a new environment. Use `marimo_install_packages {id,packages:["anywidget"]}` for dependency changes; every install asks separately. Do not hide package installs in scratchpad/cell edits or use shell/ctx.packages to bypass that review. Imported PEP 723 requirements are not auto-installed; versions may conflict with other notebooks. Restart the kernel when newly installed optional dependencies remain cached.

For mo.ui widgets use `ctx.set_ui_value(element,value)` inside cm.get_context. For anywidget synced traitlets, inspect and assign the Python trait directly. Avoid transient paths in persisted cells. Changes shared via ask_bot refer to the same notebook ID; serialize work, read current cells and don't assume exclusive ownership.

## References (load with skill-scoped read)

- [execution-context.md](reference/execution-context.md): targeting, auth isolation, failures/cancellation.
- [finding-marimo.md](reference/finding-marimo.md): opening the managed runtime and environment.
- [gotchas.md](reference/gotchas.md): cell scoping, duplicate imports, cached optional modules.
- [rich-representations.md](reference/rich-representations.md): anywidget, static HTML, reactive widgets, Arrow, cleanup.
- [notebook-improvements.md](reference/notebook-improvements.md): setup/import cells, reusable functions, caching.
