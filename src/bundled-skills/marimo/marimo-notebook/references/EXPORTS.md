# Notebook exports

Adapted from marimo-team/skills.

PiKins provides native Export .py in the library and popup. A .py export is the durable notebook source, not kernel memory, execution outputs or installed packages. Durable internal notebook links work only within this PiKins profile; share exported files with other machines and install their documented dependencies there.

The full Marimo editor also exposes its user-driven export/download functionality. Marimo supports HTML, interactive HTML-WASM, ipynb, Markdown, PDF, flat scripts, session snapshots and thumbnails; availability/dependencies differ. Some exports EXECUTE cells and can have side effects. Export downloads require an explicit user confirmation/save destination. Do not claim a rich export succeeded without verifying the actual result.

PDF may require nbformat/nbconvert and an installed browser; WASM has package/network compatibility constraints and isn't the same as the local Python editor. Ask the user to use the editor's export controls for formats not exposed by PiKins tools. No general shell/CLI export runner is available to bots. Never create an extra sandbox/uv environment. Request any needed named packages through marimo_install_packages.
