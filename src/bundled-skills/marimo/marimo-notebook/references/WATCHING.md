# External editing and live source of truth

Adapted from marimo-team/skills.

Marimo holds the notebook in memory while the editor is open. Its autosave can overwrite outside .py changes. In PiKins, marimo_write refuses live file replacement: use marimo-pair/code-mode through approved marimo_execute instead. Read the current cell body before changing it. Do not run an external --watch server or bypass the managed file boundary.

Once the popup closes, its kernel stops and marimo_read/write can safely work on saved source with revision checks. Reopening reads those changes but doesn't initially execute cells. Normal reactive editing and the editor's manual Run controls remain available.

Marimo also supports imported-module autoreloading (autorun or lazy stale marking), and mo.watch utilities for external data changes. Enable these through the editor when appropriate. Missing optional packages such as watchdog require explicit marimo_install_packages approval in the shared venv. No independent environment or terminal runner is needed.
