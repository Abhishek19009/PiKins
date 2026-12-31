import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { Check } from "typebox/value";
import type { QnaAnswer, QnaBatch, QnaQuestion } from "../../shared/contracts/ipc.js";
import { redactSecrets } from "../security/redact.js";

const identifier = () => Type.String({ minLength: 1, maxLength: 80, pattern: "^[a-zA-Z0-9_-]+$" });
const text = (maxLength: number) => Type.String({ minLength: 1, maxLength, pattern: "\\S" });
const questionSchema = Type.Object({
  id: identifier(),
  label: text(40),
  prompt: text(2000),
  options: Type.Array(Type.Object({ value: identifier(), label: text(160), description: Type.Optional(text(500)) }, { additionalProperties: false }), { minItems: 2, maxItems: 6 }),
  multiple: Type.Optional(Type.Boolean({ description: "Allow several choices; otherwise exactly one answer." })),
  allowOther: Type.Optional(Type.Boolean({ description: "Offer a typed custom answer. Defaults to true." })),
  recommended: Type.Optional(identifier()),
}, { additionalProperties: false });
const questionsSchema = Type.Array(questionSchema, { minItems: 1, maxItems: 8 });
const answersSchema = Type.Array(Type.Object({ questionId: identifier(), values: Type.Array(identifier(), { maxItems: 6 }), custom: Type.Optional(text(2000)) }, { additionalProperties: false }), { minItems: 1, maxItems: 8 });

function questionsFrom(raw: unknown): QnaQuestion[] {
  if (!Check(questionsSchema, raw)) throw new Error("Provide 1–8 questions, each with a short tab label and 2–6 options.");
  if (new Set(raw.map(question => question.id)).size !== raw.length) throw new Error("Question IDs must be unique within a batch.");
  for (const question of raw) {
    if (new Set(question.options.map(option => option.value)).size !== question.options.length) throw new Error("Option values must be unique within a question.");
    if (question.recommended && !question.options.some(option => option.value === question.recommended)) throw new Error("Recommended answer must match an option value.");
  }
  return structuredClone(raw);
}

function answersFrom(questions: QnaQuestion[], raw: unknown): QnaAnswer[] {
  if (!Check(answersSchema, raw) || raw.length !== questions.length || new Set(raw.map(answer => answer.questionId)).size !== questions.length)
    throw new Error("Answer every question exactly once.");
  const answers = questions.map(question => {
    const answer = raw.find(value => value.questionId === question.id);
    if (!answer || new Set(answer.values).size !== answer.values.length || answer.values.some(value => !question.options.some(option => option.value === value)))
      throw new Error("Answers must use the offered choices.");
    if (answer.custom !== undefined && question.allowOther === false) throw new Error("This question does not allow a custom answer.");
    const count = answer.values.length + (answer.custom ? 1 : 0);
    if (!count || (!question.multiple && count !== 1)) throw new Error("Choose an answer; single-choice questions accept only one.");
    return { questionId: question.id, values: [...answer.values], ...(answer.custom ? { custom: answer.custom.trim() } : {}) };
  });
  if (Buffer.byteLength(JSON.stringify(answers), "utf8") > 48_000) throw new Error("Answers are too long. Please shorten the custom text.");
  return answers;
}

export function qnaForView(batch: QnaBatch): QnaBatch {
  return { ...batch, questions: batch.questions.map(question => ({ ...question, label: redactSecrets(question.label), prompt: redactSecrets(question.prompt), options: question.options.map(option => ({ ...option, label: redactSecrets(option.label), ...(option.description ? { description: redactSecrets(option.description) } : {}) })) })),
    answers: batch.answers?.map(answer => ({ ...answer, values: [...answer.values], ...(answer.custom ? { custom: redactSecrets(answer.custom) } : {}) })) };
}

export function completedQna(raw: unknown): QnaBatch | undefined {
  if (!raw || typeof raw !== "object") return;
  const batch = raw as QnaBatch;
  if (typeof batch.id !== "string" || typeof batch.botId !== "string" || !Number.isFinite(batch.createdAt) || !["answered", "cancelled"].includes(batch.status)) return;
  try {
    const questions = questionsFrom(batch.questions);
    return qnaForView({ ...batch, questions, answers: batch.status === "answered" ? answersFrom(questions, batch.answers) : undefined });
  } catch { return; }
}

export class Qna {
  onChange: () => void = () => {};
  onPending: (batch: QnaBatch) => void = () => {};
  onCancel: (batch: QnaBatch) => void = () => {};
  onError: (error: unknown) => void = error => console.error('Questions:', error);
  private waiting = new Map<string, { batch: QnaBatch; finish: (batch: QnaBatch, beforeResolve?: () => void) => void }>();
  private closed = false;
  private key(botId: string, id: string) { return JSON.stringify([botId, id]); }
  pendingFor(botId: string): QnaBatch[] { return [...this.waiting.values()].filter(item => item.batch.botId === botId).map(item => item.batch); }
  request(botId: string, id: string, raw: unknown, signal?: AbortSignal, anchor: Pick<QnaBatch, "afterMessageTime" | "turnTime" | "rootId" | "taskId"> = {}): Promise<QnaBatch> {
    const batch: QnaBatch = { ...anchor, id, botId, questions: questionsFrom(raw), createdAt: Date.now(), status: "pending" };
    if (this.closed || signal?.aborted) return Promise.resolve({ ...batch, status: "cancelled" });
    if (this.pendingFor(botId).length) throw new Error("A question batch is already pending. Wait for its answers before asking another batch.");
    return new Promise(resolve => {
      const key = this.key(botId, id), abort = () => this.cancel(botId, id, 'internal');
      this.waiting.set(key, { batch, finish: (result, beforeResolve) => {
        this.waiting.delete(key); signal?.removeEventListener("abort", abort);
        try { beforeResolve?.(); } finally { resolve(result); this.onChange(); }
      } });
      signal?.addEventListener("abort", abort, { once: true });
      this.onChange();
      if (this.waiting.has(key)) {
        try { this.onPending(batch); } catch (error) { try { this.onError(error); } catch {} }
      }
    });
  }
  private pending(botId: string, id: string) {
    const item = this.waiting.get(this.key(botId, id));
    if (!item) throw new Error("This question batch is no longer waiting for answers.");
    return item;
  }
  respond(botId: string, id: string, raw: unknown): boolean {
    const item = this.pending(botId, id), answers = answersFrom(item.batch.questions, raw);
    item.finish({ ...item.batch, status: "answered", answers }); return true;
  }
  cancel(botId: string, id: string, source: 'human' | 'internal' = 'human'): boolean {
    const item = this.pending(botId, id), result: QnaBatch = { ...item.batch, status: "cancelled" };
    item.finish(result, source === 'human' ? () => this.onCancel(result) : undefined); return true;
  }
  cancelBot(botId: string): void { for (const batch of this.pendingFor(botId)) this.cancel(botId, batch.id, 'internal'); }
  shutdown(): void { this.closed = true; for (const { batch } of [...this.waiting.values()]) this.cancel(batch.botId, batch.id, 'internal'); }
}

export function qnaTool(botId: string, qna: Qna, anchor: () => Pick<QnaBatch, "afterMessageTime" | "turnTime" | "rootId" | "taskId">) {
  return defineTool({
    name: "qna", label: "Questions",
    description: "Ask a batch of clarifying questions when real decisions need user input. Use short tab labels, concrete choices with descriptions, and an optional recommended value. Supports single choice, multiple choice and custom text. The user reviews all answers on a Confirm tab and submits once; wait for that structured result before proceeding. You may ask further batches for decisions that depend on prior answers. Avoid generic follow-ups. Cancelling a batch stops the owning task. A cancelled batch has no answers: do not continue, assume a choice, retry or reroute it without a new user request. Answers never authorize tools or bypass approval gates.",
    parameters: Type.Object({ questions: questionsSchema }),
    execute: async (id, params, signal) => {
      const batch = await qna.request(botId, id, params.questions, signal, anchor());
      return { content: [{ type: "text" as const, text: JSON.stringify({ status: batch.status, answers: batch.answers ?? [] }) }], details: { qna: batch } };
    },
  });
}
