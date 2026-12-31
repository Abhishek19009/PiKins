export type OmniboxIntent = { kind: "url"; url: string } | { kind: "text"; text: string };

export function classifyOmnibox(input: string): OmniboxIntent {
  const text = input.trim();
  if (!text) return { kind: "text", text: "" };

  if (/^https?:\/\/\S+$/i.test(text)) {
    return { kind: "url", url: text };
  }

  if (/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/\S*)?$/i.test(text)) {
    return { kind: "url", url: `http://${text}` };
  }

  if (/\s/.test(text)) return { kind: "text", text };

  if (/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+(?::\d+)?(?:[/?#]\S*)?$/i.test(text)) {
    const hostPart = text.split(/[/:?#]/)[0]!;
    const allNumeric = hostPart.split(".").every((label) => /^\d+$/.test(label));
    if (!allNumeric) return { kind: "url", url: `https://${text}` };
  }

  return { kind: "text", text };
}
