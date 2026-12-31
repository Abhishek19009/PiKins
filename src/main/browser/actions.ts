export interface KeyInfo {
  key: string;
  code: string;
  vk: number;
  text?: string;
}

const NAMED_KEYS: Record<string, KeyInfo> = {
  Enter: { key: "Enter", code: "Enter", vk: 13, text: "\r" },
  Tab: { key: "Tab", code: "Tab", vk: 9, text: "\t" },
  Escape: { key: "Escape", code: "Escape", vk: 27 },
  Backspace: { key: "Backspace", code: "Backspace", vk: 8 },
  Delete: { key: "Delete", code: "Delete", vk: 46 },
  ArrowUp: { key: "ArrowUp", code: "ArrowUp", vk: 38 },
  ArrowDown: { key: "ArrowDown", code: "ArrowDown", vk: 40 },
  ArrowLeft: { key: "ArrowLeft", code: "ArrowLeft", vk: 37 },
  ArrowRight: { key: "ArrowRight", code: "ArrowRight", vk: 39 },
  Home: { key: "Home", code: "Home", vk: 36 },
  End: { key: "End", code: "End", vk: 35 },
  PageUp: { key: "PageUp", code: "PageUp", vk: 33 },
  PageDown: { key: "PageDown", code: "PageDown", vk: 34 },
  Space: { key: " ", code: "Space", vk: 32, text: " " },
};

export function resolveKey(raw: string): KeyInfo {
  const named = NAMED_KEYS[raw];
  if (named) return named;
  if (raw.length === 1) {
    const upper = raw.toUpperCase();
    const vk = upper.charCodeAt(0);
    if (/[a-z]/i.test(raw)) return { key: raw, code: `Key${upper}`, vk, text: raw };
    if (/[0-9]/.test(raw)) return { key: raw, code: `Digit${raw}`, vk, text: raw };
    return { key: raw, code: "", vk, text: raw };
  }
  return { key: raw, code: "", vk: 0, text: raw };
}

export function modifiersMask(modifiers: readonly string[]): number {
  let mask = 0;
  for (const modifier of modifiers) {
    const value = modifier.toLowerCase();
    if (value === "alt") mask |= 1;
    else if (value === "ctrl" || value === "control") mask |= 2;
    else if (value === "meta" || value === "cmd" || value === "command") mask |= 4;
    else if (value === "shift") mask |= 8;
  }
  return mask;
}

export function scriptPrepareAction(ref: string): string {
  return `(() => {
    const store = window.__pibrowse;
    if (!store) return { ok: false, message: "No page snapshot yet. Call read_page first." };
    const ref = ${JSON.stringify(ref)};
    const el = store.refs.get(ref);
    if (!el) return { ok: false, message: "Stale or unknown ref " + ref + ". Call read_page again." };
    const description = store.descs.get(ref) || ref;
    el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
    const rect = el.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return { ok: false, message: description + " is not visible." };
    const x = Math.min(Math.max(rect.left + rect.width / 2, 1), innerWidth - 2);
    const y = Math.min(Math.max(rect.top + rect.height / 2, 1), innerHeight - 2);
    const hitEl = document.elementFromPoint(x, y);
    const hit = Boolean(hitEl) && (hitEl === el || el.contains(hitEl) || hitEl.contains(el));
    let hitDescription = "nothing";
    if (hitEl && hitEl !== el) {
      const tag = hitEl.tagName.toLowerCase();
      const name = (hitEl.getAttribute("aria-label") || hitEl.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 40);
      hitDescription = tag + (name ? " " + JSON.stringify(name) : "");
    }
    const editable = el.isContentEditable || el.tagName === "TEXTAREA" ||
      (el.tagName === "INPUT" && ["text","search","email","url","tel","password","number","date","datetime-local","month","week","time"].indexOf(el.type || "text") >= 0);
    const autocomplete = (el.getAttribute("autocomplete") || "").toLowerCase();
    const hintSource = [(el.getAttribute("name") || ""), el.id || "", el.getAttribute("placeholder") || ""].join(" ").toLowerCase();
    const sensitive = (el.type || "").toLowerCase() === "password" ||
      ["current-password","new-password","one-time-code","cc-number","cc-exp","cc-csc","cc-name"].indexOf(autocomplete) >= 0 ||
      /pass|pwd|otp|one-?time|card|cvv|cvc|ssn|secret|token|pin\b|security.?code/i.test(hintSource);

    let host = document.getElementById("__pibrowse-overlay");
    if (!host || !host.shadowRoot || !window.__pibrowseOverlay) {
      host = document.createElement("div");
      host.id = "__pibrowse-overlay";
      host.style.cssText = "all: initial; position: fixed; inset: 0; pointer-events: none; z-index: 2147483647;";
      const root = host.attachShadow({ mode: "open" });
      const highlight = document.createElement("div");
      highlight.style.cssText = "position: fixed; pointer-events: none; border: 2px solid rgba(122,162,247,0.95); background: rgba(122,162,247,0.16); border-radius: 5px; opacity: 0; transition: opacity 120ms ease, left 120ms ease, top 120ms ease, width 120ms ease, height 120ms ease;";
      const cursor = document.createElement("div");
      cursor.style.cssText = "position: fixed; left: -40px; top: -40px; width: 16px; height: 16px; margin: -8px 0 0 -8px; border-radius: 50%; background: rgba(122,162,247,0.95); box-shadow: 0 0 0 5px rgba(122,162,247,0.22), 0 2px 6px rgba(0,0,0,0.35); pointer-events: none; opacity: 0; transition: left 260ms cubic-bezier(.2,.8,.2,1), top 260ms cubic-bezier(.2,.8,.2,1), transform 80ms ease, opacity 120ms ease;";
      root.append(highlight, cursor);
      (document.body || document.documentElement).append(host);
      window.__pibrowseOverlay = { highlight, cursor };
    }
    const overlay = window.__pibrowseOverlay;
    overlay.highlight.style.left = rect.left + "px";
    overlay.highlight.style.top = rect.top + "px";
    overlay.highlight.style.width = rect.width + "px";
    overlay.highlight.style.height = rect.height + "px";
    overlay.highlight.style.opacity = "1";
    overlay.cursor.style.left = x + "px";
    overlay.cursor.style.top = y + "px";
    overlay.cursor.style.opacity = "1";

    return { ok: true, x, y, description, hit, hitDescription, editable, sensitive };
  })()`;
}

export const SCRIPT_PULSE_CURSOR = (pressed: boolean) => `(() => {
  const overlay = window.__pibrowseOverlay;
  if (!overlay) return false;
  overlay.cursor.style.transform = ${pressed ? '"scale(0.65)"' : '"scale(1)"'};
  return true;
})()`;

export const SCRIPT_CLEAR_HIGHLIGHT = `(() => {
  const overlay = window.__pibrowseOverlay;
  if (!overlay) return false;
  overlay.highlight.style.opacity = "0";
  return true;
})()`;

export const scriptDomClick = (ref: string) => `(() => {
  const store = window.__pibrowse;
  const el = store && store.refs.get(${JSON.stringify(ref)});
  if (!el) return false;
  el.click();
  return true;
})()`;

export const scriptFocus = (ref: string) => `(() => {
  const store = window.__pibrowse;
  const el = store && store.refs.get(${JSON.stringify(ref)});
  if (!el || typeof el.focus !== "function") return false;
  el.focus();
  return true;
})()`;

export const scriptSelectAll = (ref: string) => `(() => {
  const store = window.__pibrowse;
  const el = store && store.refs.get(${JSON.stringify(ref)});
  if (!el) return false;
  if (el.isContentEditable) { el.focus(); document.execCommand("selectAll", false); return true; }
  if (typeof el.select === "function") { el.focus(); el.select(); return true; }
  if (typeof el.setSelectionRange === "function" && typeof el.value === "string") {
    el.focus();
    el.setSelectionRange(0, el.value.length);
    return true;
  }
  return false;
})()`;

export const scriptCaretEnd = (ref: string) => `(() => {
  const store = window.__pibrowse;
  const el = store && store.refs.get(${JSON.stringify(ref)});
  if (!el) return false;
  if (typeof el.setSelectionRange === "function" && typeof el.value === "string") {
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
    return true;
  }
  return false;
})()`;

export const scriptReadField = (ref: string) => `(() => {
  const store = window.__pibrowse;
  const el = store && store.refs.get(${JSON.stringify(ref)});
  if (!el) return null;
  if (el.isContentEditable) return el.textContent || "";
  return typeof el.value === "string" ? el.value : null;
})()`;

export const scriptDomType = (ref: string, text: string) => `(() => {
  const store = window.__pibrowse;
  const el = store && store.refs.get(${JSON.stringify(ref)});
  if (!el) return false;
  if (el.isContentEditable) {
    el.textContent = ${JSON.stringify(text)};
    el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: ${JSON.stringify(text)} }));
    return true;
  }
  const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(proto, "value");
  if (!descriptor || !descriptor.set) return false;
  descriptor.set.call(el, ${JSON.stringify(text)});
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
  return true;
})()`;
