import type { BotIdentity } from "../../shared/contracts/ipc.js";
import { botMentions, mentionQuery, mentionSuggestions } from "../../shared/agents/bot-mentions.js";
import { mascot } from "../avatars/mascot.js";
import { avatarKey } from '../../shared/avatars/avatar.js';

export function botChip(bot: BotIdentity, activate: (id: string) => void, available = true): HTMLElement {
  const chip = document.createElement(available ? "button" : "span");
  chip.className = "bot-mention"; chip.dataset.botId = bot.id;
  chip.style.setProperty("--bot-color", /^#[a-f0-9]{6}$/i.test(bot.color) ? bot.color : "#bfb7a6");
  chip.title = `${bot.handle ? `@${bot.handle}` : bot.name}${available ? " · Open chat" : " · Removed bot"}`;
  if (chip instanceof HTMLButtonElement) { chip.type = "button"; chip.onclick = () => activate(bot.id); }
  const name = document.createElement("span"); name.textContent = bot.name;
  chip.append(mascot(bot), name); return chip;
}

export function renderMentions(root: HTMLElement, bots: readonly BotIdentity[], activate: (id: string) => void, availableIds = new Set(bots.map(bot => bot.id))): void {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT), nodes: Text[] = [];
  while (walker.nextNode()) { const node = walker.currentNode as Text; if (!node.parentElement?.closest("pre,code,a,math,.bot-mention,.docfoo-citation,.docfoo-figure")) nodes.push(node); }
  for (const node of nodes) {
    const text = node.data, mentions = botMentions(text, bots); if (!mentions.length) continue;
    const fragment = document.createDocumentFragment(); let at = 0;
    for (const mention of mentions) { fragment.append(document.createTextNode(text.slice(at, mention.start)), botChip(bots.find(bot => bot.id === mention.botId)!, activate, availableIds.has(mention.botId))); at = mention.end; }
    fragment.append(document.createTextNode(text.slice(at))); node.replaceWith(fragment);
  }
}

export class MentionAutocomplete {
  private readonly menu = document.createElement("div");
  private choices: BotIdentity[] = [];
  private index = 0;
  private range: ReturnType<typeof mentionQuery> = null;
  private dismissed = "";
  private composing = false;
  private readonly compositionStart = () => { this.composing = true; this.close(); };
  private readonly compositionEnd = () => { this.composing = false; this.update(); };
  private readonly updateInput = () => this.update();
  private readonly updateCaret = (event: KeyboardEvent) => { if (!["Escape", "Enter", "Tab", "ArrowUp", "ArrowDown"].includes(event.key)) this.update(); };
  private readonly key = (event: KeyboardEvent) => {
    if (event.isComposing || this.menu.hidden || event.ctrlKey || event.metaKey) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); event.stopImmediatePropagation(); this.index = (this.index + (event.key === "ArrowDown" ? 1 : -1) + this.choices.length) % this.choices.length; this.highlight(); }
    else if (event.key === "Enter" || event.key === "Tab") { event.preventDefault(); event.stopImmediatePropagation(); this.choose(this.index); }
    else if (event.key === "Escape") { event.preventDefault(); event.stopImmediatePropagation(); this.dismissed = `${this.input.value}:${this.input.selectionStart}`; this.close(); }
  };
  private readonly outside = (event: PointerEvent) => { if (event.target instanceof Node && event.target !== this.input && !this.menu.contains(event.target)) this.close(); };
  private readonly blur = () => this.close();
  private readonly position = () => {
    if (this.menu.hidden) return;
    const rect = this.input.getBoundingClientRect(), width = Math.min(360, window.innerWidth - 24, Math.max(260, rect.width));
    this.menu.style.width = `${width}px`; this.menu.style.left = `${Math.min(window.innerWidth - width - 12, Math.max(12, rect.left))}px`;
    const height = this.menu.offsetHeight;
    this.menu.style.top = `${rect.top >= height + 12 ? rect.top - height - 8 : Math.min(window.innerHeight - height - 12, rect.bottom + 8)}px`;
  };
  constructor(private input: HTMLTextAreaElement, private catalog: () => readonly BotIdentity[], private excludedId: () => string | undefined) {
    this.menu.className = "mention-menu"; this.menu.hidden = true; this.menu.id = `mentions-${crypto.randomUUID()}`; this.menu.setAttribute("role", "listbox"); this.menu.setAttribute("aria-label", "Mention a teammate");
    input.setAttribute("aria-autocomplete", "list"); input.setAttribute("aria-controls", this.menu.id); input.setAttribute("aria-expanded", "false");
    input.addEventListener("input", this.updateInput); input.addEventListener("click", this.updateInput); input.addEventListener("keyup", this.updateCaret); input.addEventListener("focus", this.updateInput);
    input.addEventListener("keydown", this.key, true); input.addEventListener("blur", this.blur);
    input.addEventListener("compositionstart", this.compositionStart); input.addEventListener("compositionend", this.compositionEnd);
  }
  update(): void {
    if (this.composing || document.activeElement !== this.input || this.input.disabled || !this.input.isConnected) { this.close(); return; }
    const draft = `${this.input.value}:${this.input.selectionStart}`;
    if (this.dismissed === draft) { this.close(); return; } this.dismissed = "";
    const range = mentionQuery(this.input.value, this.input.selectionStart);
    const choices = range ? mentionSuggestions(this.catalog(), range.query, this.excludedId()) : [];
    if (!range || !choices.length) { this.close(); return; }
    const signature = `${range.start}:${range.query}:${choices.map(bot => `${avatarKey(bot)}:${bot.handle}`).join("|")}`;
    if (signature !== this.menu.dataset.signature) {
      this.index = 0; this.menu.replaceChildren(); this.menu.dataset.signature = signature;
      choices.forEach((bot, index) => {
        const option = document.createElement("button"); option.type = "button"; option.className = "mention-option"; option.setAttribute("role", "option"); option.id = `${this.menu.id}-${index}`; option.dataset.botId = bot.id;
        const copy = document.createElement("span"), name = document.createElement("strong"), handle = document.createElement("small"); name.textContent = bot.name; handle.textContent = `@${bot.handle}`; copy.append(name, handle); option.append(mascot(bot), copy);
        option.onpointerdown = event => event.preventDefault(); option.onclick = () => this.choose(index); this.menu.append(option);
      });
    }
    this.range = range; this.choices = choices;
    if (this.menu.hidden) { document.body.append(this.menu); this.menu.hidden = false; document.addEventListener("pointerdown", this.outside); window.addEventListener("resize", this.position); document.addEventListener("scroll", this.position, true); }
    this.input.setAttribute("aria-expanded", "true"); this.highlight(); this.position();
  }
  private highlight(): void {
    [...this.menu.children].forEach((node, index) => { node.classList.toggle("selected", index === this.index); node.setAttribute("aria-selected", String(index === this.index)); });
    this.input.setAttribute("aria-activedescendant", `${this.menu.id}-${this.index}`);
  }
  private choose(index: number): void {
    const bot = this.choices[index], range = this.range; if (!bot || !range) return;
    const token = `@${bot.handle}${/^\s/.test(this.input.value.slice(range.end)) ? "" : " "}`;
    if (this.input.maxLength > 0 && this.input.value.length - (range.end - range.start) + token.length > this.input.maxLength) return;
    this.input.setRangeText(token, range.start, range.end, "end"); this.close(); this.input.focus({ preventScroll: true }); this.input.dispatchEvent(new Event("input", { bubbles: true }));
  }
  close(): void {
    this.menu.hidden = true; this.menu.remove(); const active=this.input.getAttribute('aria-activedescendant');if(!active||active.startsWith(this.menu.id)){this.input.setAttribute('aria-expanded','false');this.input.removeAttribute('aria-activedescendant');}
    document.removeEventListener("pointerdown", this.outside); window.removeEventListener("resize", this.position); document.removeEventListener("scroll", this.position, true);
  }
  dispose(): void {
    this.close(); for (const type of ["input", "click", "focus"]) this.input.removeEventListener(type, this.updateInput);
    this.input.removeEventListener("keyup", this.updateCaret); this.input.removeEventListener("keydown", this.key, true); this.input.removeEventListener("blur", this.blur);
    this.input.removeEventListener("compositionstart", this.compositionStart); this.input.removeEventListener("compositionend", this.compositionEnd);
  }
}
