# Finding and opening Marimo in PiKins

Adapted from marimo-team/marimo-pair.

Use marimo_list to discover shared notebooks. If none exists, use marimo_write to create a valid .py notebook after file-write consent. Return its exact stable link; the user clicks it to open the in-app editor. The popup opens WITHOUT running cells. All ordinary bots refer to the same file by notebook ID; a coding workspace is unnecessary.

When the popup is loaded, marimo_execute can target its live kernel with consent, optionally remembered by the human for this bot and running notebook only. Do not discover external servers, use the terminal registry, launch marimo yourself, disable auth or expose a port on 0.0.0.0. Host-controlled loopback authentication is automatic.

PiKins owns a single universal Python venv with marimo[recommended]==0.25.1. Never use uv/uvx/--sandbox or create a notebook-local environment. PEP 723 requirements are advisory, not automatically installed. Request dependencies using marimo_install_packages and respect shared-package conflicts. Repair/install is a user action under Plugins; no global Python/agent configuration is changed.

Minimize returns to the app without stopping Python or bot work; Restore reuses the same editor/kernel and execution grant, so do not repeat help(cm) just because the editor was restored. Terminate or app exit stops the kernel and clears grants. Starting a new runtime requires fresh consent and help(cm). One notebook runtime runs at a time; switching requires the user's termination confirmation. Use marimo_read/write for closed notebook files; use code-mode for live edits. Imported requirements incompatible with the shared Python are reported rather than silently creating another venv.
