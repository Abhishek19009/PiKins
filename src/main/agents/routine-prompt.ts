import type { Routine } from "../../shared/contracts/ipc.js";

export function scheduledPrompt(routine: Pick<Routine,"name"|"prompt">): string {
  const name=routine.name.replace(/[\r\n]+/g," ").trim();
  return `[Scheduled routine: ${name}]\n${routine.prompt}`;
}

export function scheduledRoutineName(text: string): string | null {
  const match=/^\[Scheduled routine: ([^\r\n]{1,101})\]\r?\n[\s\S]+$/.exec(text);
  return match?.[1]?.trim() || null;
}
