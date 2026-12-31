import type { QnaAnswer, QnaBatch, QnaQuestion } from "../../shared/contracts/ipc.js";

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag); node.className = cls; node.textContent = text; return node;
}
export function answerSummary(question: QnaQuestion, answer?: QnaAnswer): string {
  if (!answer) return "Not answered yet";
  return [...answer.values.map(value => question.options.find(option => option.value === value)?.label ?? value), ...(answer.custom ? [answer.custom] : [])].join(" · ") || "Not answered yet";
}
interface Draft { values: string[]; other: boolean; custom: string; }
type Action = (name: string, payload: unknown) => Promise<unknown>;

export class QnaCard {
  readonly element = el("section", "qna-card");
  private batch: QnaBatch;
  private drafts: Draft[];
  private tabs: HTMLButtonElement[] = [];
  private panels: HTMLElement[] = [];
  private reviews: HTMLElement[] = [];
  private selected = 0;
  private saving = false;
  private status = el("p", "qna-status");
  private back = el("button", "secondary", "Back");
  private next = el("button", "primary", "Next");
  private cancel = el("button", "text-button", "Cancel questions");
  constructor(batch: QnaBatch, private action: Action, private originLabel = '') {
    this.batch = batch; this.drafts = batch.questions.map(() => ({ values: [], other: false, custom: "" }));
    this.cancel.title = 'Cancel these questions and stop the waiting task. Completed actions are not undone.';
    this.element.dataset.qnaId = batch.id; this.element.dataset.status = batch.status; this.element.dataset.botId = batch.botId;
    if (batch.status === "pending") this.build(); else this.finished();
  }
  update(batch: QnaBatch): void {
    if (batch.status === this.batch.status || batch.status === "pending") return;
    this.batch = batch; this.finished();
  }
  private answer(index: number): QnaAnswer {
    const draft = this.drafts[index]!;
    return { questionId: this.batch.questions[index]!.id, values: [...draft.values], ...(draft.other ? { custom: draft.custom.trim() } : {}) };
  }
  private complete(index: number): boolean {
    const draft = this.drafts[index]!;
    return (!draft.other || !!draft.custom.trim()) && (!!draft.values.length || draft.other);
  }
  private build(): void {
    const prefix = `qna-${crypto.randomUUID()}`, heading = el("div", "qna-heading", this.originLabel || "A few decisions"), tabs = el("div", "qna-tabs"), content = el("div", "qna-content"), footer = el("div", "qna-footer"), navigation = el("div", "qna-navigation");
    heading.id = `${prefix}-title`; this.element.setAttribute("aria-labelledby", heading.id);
    tabs.setAttribute("role", "tablist"); tabs.setAttribute("aria-label", "Questions and confirmation");
    this.status.setAttribute("role", "status");
    for (let index = 0; index <= this.batch.questions.length; index++) {
      const question = this.batch.questions[index], tab = el("button", "qna-tab", question?.label ?? "Confirm"), panel = el("div", "qna-pane");
      tab.id = `${prefix}-tab-${index}`; panel.id = `${prefix}-panel-${index}`;
      tab.setAttribute("role", "tab"); tab.setAttribute("aria-controls", panel.id);
      panel.setAttribute("role", "tabpanel"); panel.setAttribute("aria-labelledby", tab.id);
      tab.onclick = () => this.go(index);
      tab.onkeydown = event => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
        event.preventDefault();
        this.go(event.key === "Home" ? 0 : event.key === "End" ? this.tabs.length - 1 : (index + (event.key === "ArrowRight" ? 1 : this.tabs.length - 1)) % this.tabs.length);
      };
      if (question) this.questionPanel(panel, question, index, prefix);
      else {
        panel.append(el("h3", "qna-prompt", "Review your answers"), el("p", "qna-hint", "Submit this batch once. Your bot will continue with these choices."));
        for (const [i, item] of this.batch.questions.entries()) {
          const row = el("div", "qna-review-row"), edit = el("button", "qna-edit", item.label), value = el("p", "qna-review-answer");
          edit.setAttribute("aria-label", `Edit answer: ${item.label}`); edit.onclick = () => this.go(i);
          row.append(edit, value); panel.append(row); this.reviews.push(value);
        }
      }
      this.tabs.push(tab); this.panels.push(panel); tabs.append(tab); content.append(panel);
    }
    this.back.onclick = () => this.go(this.selected - 1);
    this.next.onclick = () => { if (this.selected === this.batch.questions.length) void this.submit(); else this.go(this.selected + 1); };
    this.cancel.onclick = () => void this.submit(true);
    navigation.append(this.back, this.next); footer.append(this.cancel, navigation);
    this.element.append(heading, tabs, content, this.status, footer); this.go(0, false);
  }
  private questionPanel(panel: HTMLElement, question: QnaQuestion, index: number, prefix: string): void {
    const field = el("fieldset", "qna-options"), prompt = el("legend", "qna-prompt", question.prompt), draft = this.drafts[index]!;
    field.append(prompt, el("p", "qna-hint", question.multiple ? "Choose one or more answers." : "Choose one answer."));
    const choice = (label: string, number: number, value?: string, description?: string) => {
      const row = el("label", "qna-option"), input = el("input"), copy = el("span", "qna-option-copy"), title = el("span", "qna-option-title", label);
      input.type = question.multiple ? "checkbox" : "radio"; input.name = `${prefix}-answer-${index}`;
      if (value !== undefined) input.dataset.value = value; else input.dataset.custom = "true";
      if (question.recommended === value && value !== undefined) title.append(el("small", "qna-recommended", "Recommended"));
      copy.append(title); if (description) copy.append(el("span", "qna-option-description", description));
      row.append(input, el("span", "qna-option-number", `${number}.`), copy);
      input.onchange = () => {
        if (this.saving) return;
        if (!question.multiple) { draft.values = []; draft.other = false; }
        if (value === undefined) draft.other = input.checked;
        else if (input.checked) draft.values.push(value); else draft.values = draft.values.filter(item => item !== value);
        this.refresh();
        if (value === undefined && draft.other) panel.querySelector<HTMLTextAreaElement>("textarea")!.focus();
      };
      field.append(row);
    };
    for (const [i, option] of question.options.entries()) choice(option.label, i + 1, option.value, option.description);
    if (question.allowOther !== false) {
      choice("Type your own answer", question.options.length + 1);
      const custom = el("textarea", "input qna-custom"); custom.rows = 2; custom.maxLength = 2000;
      custom.setAttribute("aria-label", `Your answer: ${question.label}`); custom.placeholder = "Your answer…";
      custom.oninput = () => { draft.custom = custom.value; this.refresh(); }; field.append(custom);
    }
    panel.append(field);
  }
  private go(index: number, focus = true): void {
    if (this.saving || index < 0 || index >= this.tabs.length) return;
    this.selected = index;
    for (const [i, tab] of this.tabs.entries()) {
      const active = i === index; tab.setAttribute("aria-selected", String(active)); tab.tabIndex = active ? 0 : -1;
      tab.classList.toggle("active", active); this.panels[i]!.classList.toggle("hidden", !active);
    }
    this.refresh();
    if (focus) { this.tabs[index]!.focus({ preventScroll: true }); this.tabs[index]!.scrollIntoView({ block: "nearest", inline: "nearest" }); }
  }
  private refresh(): void {
    let count = 0;
    for (const [index, question] of this.batch.questions.entries()) {
      const draft = this.drafts[index]!, complete = this.complete(index); if (complete) count++;
      this.tabs[index]!.classList.toggle("answered", complete);
      for (const input of this.panels[index]!.querySelectorAll<HTMLInputElement>("input")) {
        input.checked = input.dataset.custom ? draft.other : draft.values.includes(input.dataset.value!);
        input.disabled = this.saving; input.closest("label")!.classList.toggle("selected", input.checked);
      }
      const custom = this.panels[index]!.querySelector<HTMLTextAreaElement>("textarea");
      if (custom) { custom.classList.toggle("hidden", !draft.other); custom.disabled = this.saving || !draft.other; }
      this.reviews[index]!.textContent = complete ? answerSummary(question, this.answer(index)) : "Not answered yet";
    }
    for (const tab of this.tabs) tab.disabled = this.saving;
    this.cancel.disabled = this.saving; this.back.disabled = this.saving || this.selected === 0;
    const confirming = this.selected === this.batch.questions.length;
    this.next.textContent = this.saving ? "Sending…" : confirming ? "Submit answers" : this.selected === this.batch.questions.length - 1 ? "Review answers" : "Next";
    this.next.disabled = this.saving || (confirming && count !== this.batch.questions.length);
    const message = `${count} of ${this.batch.questions.length} answered`;
    if (this.status.textContent !== message) this.status.textContent = message;
  }
  private async submit(cancelled = false): Promise<void> {
    if (this.saving || this.batch.status !== "pending" || (!cancelled && !this.batch.questions.every((_q, i) => this.complete(i)))) return;
    const answers = this.batch.questions.map((_q, i) => this.answer(i));
    this.saving = true; this.refresh();
    try {
      const ok = await this.action(cancelled ? "qna:cancel" : "qna:respond", { botId: this.batch.botId, id: this.batch.id, ...(cancelled ? {} : { answers }) });
      if (ok !== true) throw new Error("Could not send answers. Please try again.");
      this.update({ ...this.batch, status: cancelled ? "cancelled" : "answered", answers: cancelled ? undefined : answers });
    } catch (error) {
      this.saving = false;
      if (this.batch.status === "pending") { this.refresh(); this.status.textContent = error instanceof Error ? error.message : String(error); }
    }
  }
  private finished(): void {
    const hadFocus = this.element.contains(document.activeElement), details = el("details", "qna-history"), summary = el("summary", "qna-heading", this.batch.status === "answered" ? `Answers sent · ${this.batch.questions.length} question${this.batch.questions.length === 1 ? "" : "s"}` : "Questions cancelled");
    this.element.dataset.status = this.batch.status;
    this.element.removeAttribute("aria-labelledby"); this.element.setAttribute("aria-label", "Question answers");
    details.append(summary);
    if (this.batch.status === "answered") for (const question of this.batch.questions) {
      const row = el("div", "qna-review-row"); row.append(el("strong", "", question.label), el("p", "qna-review-answer", answerSummary(question, this.batch.answers?.find(answer => answer.questionId === question.id)))); details.append(row);
    }
    this.element.replaceChildren(details); if (hadFocus) summary.focus({ preventScroll: true });
  }
}
