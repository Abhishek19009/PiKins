export function smokeTimeout({ ui, history, features, marimo, marimoLive, live, composio, docfoo } = {}) {
  if (marimoLive) return 300_000;
  if (ui) return 180_000;
  if (marimo || live || history || features) return 120_000;
  if (composio || docfoo) return 90_000;
  return 60_000;
}
