# Sharing and external deployment

Adapted from marimo-team/skills.

Inside PiKins, share the tool-confirmed pikins-marimo notebook link/ID through ask_bot. All ordinary bots refer to ONE shared .py file. This is local shared-file access, not cloud hosting or simultaneous multi-user collaboration. Approval grants and kernel access do not transfer between bots.

To share outside this profile, export .py using the library/popup. Include or document external datasets, assets and package requirements; a localhost link or app ID isn't a portable hosted app. The shared library and Python environment are NOT in Koofr snapshots; manually export/back up important notebooks.

Marimo can separately deploy notebooks as code-hidden apps, HTML-WASM, cloud molab notebooks, or a folder gallery. Gallery metadata can use a PEP 723 tool.marimo.opengraph block with title/description, and thumbnails can be supplied externally. Those hosting/CLI workflows are outside PiKins' bot tools. Don't invent a deployment URL, use uvx/--sandbox inside the app, or expose its authenticated local editor publicly.
