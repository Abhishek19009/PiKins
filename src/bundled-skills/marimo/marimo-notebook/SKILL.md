---
name: marimo-notebook
description: Create and edit reproducible reactive Marimo Python notebooks in PiKins, including SQL, plots, interactive inputs, layouts and tests.
license: Apache-2.0
compatibility: PiKins Marimo plugin, pinned marimo 0.25.1 and its universal Python venv.
---
# Marimo notebooks in PiKins

Adapted from marimo-team/skills (see bundled SOURCES.json and license). Use the app-owned tools, not terminal scripts.

1. `marimo_list` discovers shared notebook IDs, names, links and whether a popup is live.
2. `marimo_read {id}` reads saved .py source and its revision. Read before editing.
3. `marimo_write {name,content}` creates a notebook. For an existing CLOSED notebook use `{id,content,revision}` with the exact latest revision. File-write consent is required. The result contains `saved`, revision/link and structured `validation`; source is not echoed.
4. A successful write ALREADY runs static AST/lint validation. Use its returned diagnostics; do not call `marimo_check` again for the unchanged revision. `marimo_check {id}` is for external/live edits or an explicit check request; unchanged source/config reuses cached validation. Neither tool executes cells.
5. Return `[Notebook name](pikins-marimo://notebook/ID)` using the tool-confirmed link. Share that same link/ID in `ask_bot`; all ordinary bots use the SAME notebook, not copies.

No coding workspace is needed. Never claim creation until the tool confirms it. Do not use write_file on app-data files or replace a live notebook's .py artifact. When live, load #marimo-pair and use approved `marimo_execute` code-mode edits instead.

## Validation without cosmetic rewrite loops

`validation.passed` means static validation passed, NOT that the notebook works at runtime. `executed` is always false. Breaking/syntax errors block a save; formatting warnings such as MF007 `markdown-indentation` do not. Deliver a statically valid notebook without repeatedly rewriting it to silence cosmetic warnings, unless the user specifically asks for formatting. Review runtime/compatibility warnings separately.

Preserve normal readable Python and LaTeX strings; do not turn Markdown into concatenations or `"\\n".join(...)` just to placate a formatting rule. If formatting is requested, read the actual rule or use its documented canonical example rather than guessing. Do not claim runtime verification until approved live execution and a fresh state inspection confirm it.

## One shared Python environment

PiKins launches, checks, executes and installs packages through its universal venv. Do NOT use uv, uvx, --sandbox, create another environment, launch a server yourself, or request localhost tokens. To add named PyPI dependencies use `marimo_install_packages {id,packages:["numpy"]}`; EACH install requires approval and can affect other notebooks. PEP 723 declarations document dependencies but are NOT automatically installed. Match requires-python to the actual shared interpreter; don't blindly copy a newer version. Marimo remains pinned to 0.25.1. Missing/incompatible packages must be reported, not hidden. No general Python/shell runner is available.

## Pure Python format

```python
import marimo

__generated_with = "0.25.1"
app = marimo.App(width="medium")

@app.cell
def _():
    import marimo as mo
    return (mo,)

@app.cell
def _(mo):
    slider = mo.ui.slider(1, 10, value=3, label="Number")
    slider
    return (slider,)

@app.cell
def _(mo, slider):
    mo.md(f"The number is **{slider.value}**")
    return

if __name__ == "__main__":
    app.run()
```

## UI/API contracts (read before authoring interactive cells)

- Never read a UI element's `.value` in the cell that creates it. Define/return the control in one cell and read it in a dependent cell, as the slider example above shows. This is a framework rule, not Python syntax; static validation does not prove it is satisfied.
- For `mo.ui.dropdown(options={"Coral": {"f": 0.0545}})`, `.value` is the mapped value (`{"f": 0.0545}`), not the label. Use `options=list(presets)` if you intend `presets[preset.value]`, or use the dict dropdown's `selected_key` in a dependent cell.
- Static HTML is `mo.Html(...)`, NOT `mo.HTML(...)`. API spelling is case-sensitive; do not invent names.
- A `mo.ui.run_button` resets to False after its dependent cells run in automatic mode. False afterward is not evidence that nothing executed. Trigger once, then inspect fresh output in a later approved call (see #marimo-pair).

Marimo statically determines cell inputs/outputs from code; the DAG, not cell order, controls execution. Define each public name/import once, avoid cycles and wildcard imports. Underscore-prefixed variables are private to their cell, unavailable downstream; don't prefix whole notebooks just to bypass name conflicts. Reuse imports and give transformed data meaningful new names.

Only a cell's final top-level expression renders. Use `result = mo.md(...) if condition else ...; result`, not an indented display expression. Don't guard cells unnecessarily: dependencies already gate them. Don't use try/except to hide normal errors. Keep expensive computation upstream of cheap presentation. Show UI controls consistently; script-mode data defaults may differ (`mo.app_meta().mode == "script"`). Use mo.state only for callback accumulation or deliberate two-way widget sync. Mutating an object across cells doesn't trigger reactivity; produce new objects.

The popup initially opens WITHOUT running cells; the human chooses Run. Then normal reactive behavior is available. Running notebook code has ordinary user-account filesystem/network access: a venv is NOT a sandbox. Bot live execution asks unless the human explicitly allows this bot for the current running notebook. Minimize hides the editor but preserves Python, bot work, notebook memory and that grant; Restore uses the same session. Terminate or app exit stops the server/kernel and clears grants; a new runtime starts fresh. Only one notebook runtime runs at a time; switching requires the user's termination confirmation. Package installs still ask individually. User notebook files persist after uninstall, bot deletion and chat clear, but aren't in Koofr snapshots.

## Supporting references

Resolve these from this SKILL.md's directory and load with the skill-scoped `read` tool:
- [UI.md](references/UI.md): inputs, forms, composed interfaces.
- [REACTIVITY.md](references/REACTIVITY.md): DAG, uniqueness, mutations, lazy execution.
- [STATE.md](references/STATE.md): callback state and widget synchronization.
- [SQL.md](references/SQL.md): dataframe SQL, DuckDB and external engines.
- [ANYWIDGET.md](references/ANYWIDGET.md): bespoke JS/CSS widgets; also #anywidget-generator.
- [COLUMNS.md](references/COLUMNS.md): multi-column notebook layout.
- [TOP-LEVEL-IMPORTS.md](references/TOP-LEVEL-IMPORTS.md): reusable functions/classes and setup.
- [PYTEST.md](references/PYTEST.md): test-only cells and pytest fixtures.
- [EXPENSIVE.md](references/EXPENSIVE.md): run buttons, mo.stop, lazy/cache patterns.
- [CONFIGURATION.md](references/CONFIGURATION.md): app-owned configuration and runtime policy.
- [WATCHING.md](references/WATCHING.md): live source-of-truth and external editing.
- [EXPORTS.md](references/EXPORTS.md): .py export and Marimo's user-driven exports.
- [DEPLOYMENT.md](references/DEPLOYMENT.md): export portability and external hosting.

For API help on a LIVE notebook, use `marimo_execute {id,code:"import marimo as mo; help(mo.ui.form)"}` with approval. Don't invent unavailable tools or promise deployed/cloud links.
