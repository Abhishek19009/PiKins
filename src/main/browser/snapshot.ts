import { redactSecrets } from "../security/redact.js";

export interface SnapshotElement {
  ref: string;
  tag: string;
  role: string;
  name: string;
  type?: string;
  href?: string;
  filled?: boolean;
  sensitive?: boolean;
  disabled?: boolean;
  checked?: boolean;
}

export interface SnapshotData {
  url: string;
  title: string;
  elements: SnapshotElement[];
  text: string;
  elementsTruncated: boolean;
  textTruncated: boolean;
}

export const SNAPSHOT_LIMITS = {
  full: { elements: 200, text: 6000 },
  text: { elements: 0, text: 6000 },
} as const;

export type SnapshotMode = keyof typeof SNAPSHOT_LIMITS;

export const SNAPSHOT_SCRIPT = String.raw`(() => {
  const MAX_ELEMENTS = 200;
  const MAX_TEXT = 20000;
  const SCAN_LIMIT = 800;

  const SELECTOR = [
    "a[href]", "button", "input", "textarea", "select",
    "[role='button']", "[role='link']", "[role='textbox']", "[role='checkbox']", "[role='combobox']", "[role='tab']",
    "[contenteditable='']", "[contenteditable='true']", "[tabindex]", "[onclick]"
  ].join(",");

  const SENSITIVE_AUTOCOMPLETE = ["current-password", "new-password", "one-time-code", "cc-number", "cc-exp", "cc-csc", "cc-name"];
  const SENSITIVE_HINT = /pass|pwd|otp|one-?time|card|cvv|cvc|ssn|secret|token|pin\b|security.?code/i;

  const visible = (el) => {
    if (typeof el.checkVisibility === "function") {
      try {
        if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
      } catch (error) { /* older signature */ }
    }
    const rect = el.getBoundingClientRect();
    return rect.width >= 1 && rect.height >= 1;
  };

  const label = (el) => {
    const named = [el.getAttribute("aria-label"), el.getAttribute("placeholder"), el.getAttribute("title"), el.getAttribute("alt")];
    for (const candidate of named) {
      if (candidate && candidate.trim()) return candidate.trim().slice(0, 80);
    }
    const text = (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
    return text.slice(0, 80);
  };

  const roleOf = (el) => {
    const explicit = el.getAttribute("role");
    if (explicit) return explicit;
    const tag = el.tagName.toLowerCase();
    if (tag === "a") return "link";
    if (tag === "button") return "button";
    if (tag === "select") return "combobox";
    if (tag === "textarea") return "textbox";
    if (tag === "input") {
      const type = el.type || "text";
      if (type === "submit" || type === "button" || type === "reset") return "button";
      if (type === "checkbox") return "checkbox";
      if (type === "radio") return "radio";
      return "textbox";
    }
    return tag;
  };

  const isSensitive = (el) => {
    const type = (el.type || "text").toLowerCase();
    if (type === "password") return true;
    const autocomplete = (el.getAttribute("autocomplete") || "").toLowerCase();
    if (SENSITIVE_AUTOCOMPLETE.indexOf(autocomplete) >= 0) return true;
    const haystack = [(el.getAttribute("name") || ""), el.id || "", el.getAttribute("placeholder") || ""].join(" ").toLowerCase();
    return SENSITIVE_HINT.test(haystack);
  };

  const refs = new Map();
  const descs = new Map();
  const elements = [];
  let scanned = 0;
  let index = 0;
  let truncated = false;

  for (const el of document.querySelectorAll(SELECTOR)) {
    if (elements.length >= MAX_ELEMENTS || scanned >= SCAN_LIMIT) { truncated = true; break; }
    scanned++;
    if (!visible(el)) continue;
    const ref = "e" + (++index);
    refs.set(ref, el);
    const isField = el.tagName === "INPUT" || el.tagName === "TEXTAREA";
    const sensitive = isField && isSensitive(el);
    const item = { ref, tag: el.tagName.toLowerCase(), role: roleOf(el), name: label(el) };
    if (el.href) item.href = String(el.href);
    if (isField) {
      item.type = el.type || "text";
      item.filled = Boolean(el.value);
    }
    if (sensitive) item.sensitive = true;
    if (el.disabled) item.disabled = true;
    if (el.checked) item.checked = true;
    elements.push(item);
    const kind = (el.type || "").toLowerCase() === "password" ? "password field" : sensitive ? "sensitive field" : item.role;
    descs.set(ref, kind + " " + JSON.stringify(item.name));
  }

  window.__pibrowse = { refs, descs, gen: ((window.__pibrowse && window.__pibrowse.gen) || 0) + 1 };

  const rawText = (document.body && document.body.innerText ? document.body.innerText : "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return {
    url: location.href,
    title: document.title || "",
    elements,
    text: rawText.slice(0, MAX_TEXT),
    elementsTruncated: truncated,
    textTruncated: rawText.length > MAX_TEXT
  };
})()`;

export function formatSnapshot(data: SnapshotData, mode: SnapshotMode = "full"): string {
  const limits = SNAPSHOT_LIMITS[mode];
  const lines: string[] = [`URL: ${data.url}`, `Title: ${data.title}`];

  const elements = data.elements.slice(0, limits.elements);
  for (const el of elements) {
    const parts = [`[${el.ref}] ${el.role}`, JSON.stringify(el.name)];
    if (el.href) parts.push(`href=${el.href}`);
    if (el.type && el.type !== el.role) parts.push(`type=${el.type}`);
    if (el.sensitive) parts.push("SENSITIVE");
    if (typeof el.filled === "boolean" && el.type !== "checkbox") parts.push(el.filled ? "filled" : "empty");
    if (el.disabled) parts.push("disabled");
    if (el.checked) parts.push("checked");
    lines.push(parts.join(" "));
  }
  if (data.elementsTruncated && elements.length >= limits.elements) lines.push("… more elements not shown");

  const text = data.text.slice(0, limits.text);
  if (text) {
    const truncated = data.textTruncated || data.text.length > limits.text;
    lines.push(`--- VISIBLE TEXT${truncated ? " (truncated)" : ""} ---`, text);
  }
  return redactSecrets(lines.join("\n"));
}
