import type { BotIdentity, QueryEditDraft } from "../../shared/contracts/ipc.js";
import { SkillAutocomplete } from '../skills/skill-autocomplete.js';
import type { SkillInfo } from '../../shared/contracts/ipc.js';
import { MentionAutocomplete } from "./mentions.js";

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag); node.className = className; node.textContent = text; return node;
}

export class QueryEditor {
  readonly element = element("form", "query-editor");
  private readonly input = element("textarea", "input query-edit-input");
  private readonly cancel = element("button", "secondary query-edit-cancel", "Cancel");
  private readonly save = element("button", "primary query-edit-save", "Save & send");
  private readonly status = element("p", "query-edit-status");
  private readonly attachments = element("p", "query-edit-attachments");
  private loaded = false;
  private loading = true;
  private saving = false;
  private busy = false;
  private original = "";
  private hasAttachments = false;
  private mentions?: MentionAutocomplete;
  private skills?:SkillAutocomplete;

  constructor(readonly entryId: string, private readonly actions: {
    load: () => Promise<QueryEditDraft>;
    save: (text: string) => Promise<boolean>;
    cancel: () => void;
    bots?: () => readonly BotIdentity[];
    botId?: string;
    skills?:()=>readonly SkillInfo[];
  }) {
    const label = element("label", "query-edit-label", "Edit query"), hint = element("p", "query-edit-hint", "Resending replaces the replies and later messages. Existing files, memory and routines stay unchanged.");
    this.element.dataset.entryId = entryId;
    this.input.id = `query-edit-${entryId}`; label.htmlFor = this.input.id;
    this.input.maxLength = 12000; this.input.rows = 3; this.input.placeholder = "Loading query…";
    this.input.setAttribute("aria-label", "Edit your query");
    hint.id = `${this.input.id}-hint`; this.input.setAttribute("aria-describedby", hint.id);
    this.status.setAttribute("role", "alert");
    this.cancel.type = "button"; this.save.type = "submit";
    this.cancel.onclick = () => { if (!this.saving) this.actions.cancel(); };
    this.input.oninput = () => { this.status.textContent = ""; this.reveal(); this.refresh(); };
    this.input.onkeydown = event => {
      if (event.isComposing) return;
      if (event.key === "Escape" && !this.saving) { event.preventDefault(); event.stopPropagation(); this.actions.cancel(); }
      else if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) { event.preventDefault(); if (!this.save.disabled) this.element.requestSubmit(); }
    };
    this.element.onsubmit = event => { event.preventDefault(); void this.submit(); };
    const buttons = element("div", "query-edit-actions"); buttons.append(this.cancel, this.save);
    this.element.append(label, this.input, this.attachments, hint, this.status, buttons);
    if (actions.bots) this.mentions = new MentionAutocomplete(this.input, actions.bots, () => actions.botId);
    if(actions.skills)this.skills=new SkillAutocomplete(this.input,actions.skills);
    this.refresh(); void this.load();
  }

  setBusy(busy: boolean): void { this.busy = busy; this.refresh(); }
  closeSuggestions(): void { this.mentions?.close();this.skills?.close(); }
  dispose(): void { this.mentions?.dispose();this.skills?.dispose(); }

  private async load(): Promise<void> {
    try {
      const draft = await this.actions.load();
      this.original = this.input.value = draft.text; this.hasAttachments = !!draft.attachmentNames.length;
      this.attachments.textContent = this.hasAttachments ? `Attachments kept: ${draft.attachmentNames.join(", ")}` : "";
      this.loaded = true; this.input.placeholder = "Edit your query"; this.refresh();
      if (this.element.isConnected) { this.reveal(); this.input.focus({ preventScroll: true }); this.input.setSelectionRange(this.input.value.length, this.input.value.length); }
    } catch (error) { this.status.textContent = error instanceof Error ? error.message : "Could not load this query."; }
    finally { this.loading = false; this.refresh(); }
  }

  reveal(): void { this.resize(); this.element.scrollIntoView({ block: "nearest" }); }

  private refresh(): void {
    this.input.disabled = !this.loaded || this.saving;
    this.cancel.disabled = this.saving;
    this.save.disabled = !this.loaded || this.saving || this.busy || this.input.value === this.original || this.input.value.length > 12000 || (!this.input.value.trim() && !this.hasAttachments);
    this.save.textContent = this.saving ? "Saving…" : "Save & send";
    this.save.title = this.busy ? "Wait until this bot finishes, or press Stop first." : "Save the edit and ask the bot again. Ctrl+Enter to send.";
    this.element.setAttribute("aria-busy", String(this.loading || this.saving));
  }

  private resize(): void {
    this.input.style.height = "auto";
    const available = this.element.closest<HTMLElement>(".transcript")?.clientHeight ?? 500;
    const limit = Math.min(280, Math.max(96, available - 190));
    this.input.style.height = `${Math.min(limit, Math.max(96, this.input.scrollHeight))}px`;
  }

  private async submit(): Promise<void> {
    if (this.save.disabled) return;
    this.saving = true; this.status.textContent = ""; this.refresh();
    try {
      if (!await this.actions.save(this.input.value)) this.status.textContent = "Could not save this edit. Your draft is still here.";
    } catch (error) { this.status.textContent = error instanceof Error ? error.message : "Could not save this edit."; }
    finally { this.saving = false; this.refresh(); }
  }
}
