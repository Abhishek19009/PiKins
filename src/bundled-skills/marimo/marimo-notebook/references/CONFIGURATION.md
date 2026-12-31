# Configuration in PiKins

Adapted from marimo-team/skills.

Marimo app config lives in the notebook .py header: width, title, custom CSS/HTML. The editor exposes display, hotkeys, autosave, formatting, runtime and AI settings. PiKins uses its OWN user config, not the home/terminal Marimo config, and never forwards PiKins provider credentials. The user can explicitly configure Marimo's built-in AI separately.

The version-pinned launcher enforces pip in the one app-owned venv and disables startup auto-instantiation, overriding imported/project/user values for these settings. Initial cells require manual Run; normal reactive behavior after running is retained. Automatic dotenv discovery is disabled to avoid forwarding unrelated secrets. The venv is not a filesystem/network sandbox.

PEP 723 dependencies document portability but aren't automatically installed. Explicit named package installs require approval and affect the shared venv. No uvx, --sandbox or notebook-local envs. Other notebook settings may be edited normally. Do not claim startup autorun or a different package manager has been enabled inside PiKins.
