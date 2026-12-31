import { randomUUID } from "node:crypto";
import type { Routine } from "../../shared/contracts/ipc.js";
import { Store } from "../storage/store.js";
import { assertOrdinaryBot } from '../../shared/docfoo/docfoo.js';

export function nextOccurrence(schedule: Routine["schedule"], after = Date.now()): number {
  if (schedule.kind === "interval") {
    if (!Number.isInteger(schedule.minutes) || schedule.minutes < 1 || schedule.minutes > 10080) throw new Error("Interval must be 1–10080 minutes.");
    return after + schedule.minutes * 60_000;
  }
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(schedule.time)) throw new Error("Time must be HH:MM.");
  let format: Intl.DateTimeFormat;
  try { format = new Intl.DateTimeFormat("en-GB", { timeZone: schedule.timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }); format.format(new Date()); }
  catch { throw new Error("Invalid IANA timezone."); }
  const minute = (Math.floor(after / 60_000) + 1) * 60_000;
  for (let at = minute; at < minute + 49 * 60 * 60_000; at += 60_000) {
    if (format.format(new Date(at)) === schedule.time) return at;
  }
  throw new Error("Cannot find next local occurrence.");
}

export class Scheduler {
  private timer?: ReturnType<typeof setInterval>;
  private readonly active = new Map<string,AbortController>();
  onError: (error: unknown) => void = error => console.error('Scheduler:', error);
  constructor(private store: Store, private run: (routine: Routine, signal: AbortSignal) => Promise<string>, private changed: () => void) {}
  start(): void {
    if (this.timer) return;
    const tick = () => { void this.tick().catch(error => this.report(error)); };
    tick(); this.timer = setInterval(tick, 15_000);
  }
  private report(error: unknown): void { try { this.onError(error); } catch {  } }
  stop(): void { if (this.timer) clearInterval(this.timer); this.timer = undefined; }
  async add(input: {botId: string; name: string; prompt: string; schedule: Routine["schedule"]}): Promise<Routine> {
    assertOrdinaryBot(input.botId); this.store.availableBot(input.botId);
    if (!input.name.trim() || !input.prompt.trim()) throw new Error("Name and task are required.");
    const routine: Routine = { id: randomUUID(), botId: input.botId, name: input.name.trim().slice(0,100), prompt: input.prompt.trim().slice(0,12000), schedule: input.schedule, enabled: true, nextRunAt: nextOccurrence(input.schedule), lastRunAt: null, lastResult: "", running: false };
    await this.store.transaction(() => { this.store.availableBot(input.botId); this.store.data.routines.push(routine); }); this.changed(); return routine;
  }
  async update(id: string, patch: Partial<Pick<Routine,"name"|"prompt"|"schedule"|"enabled">>): Promise<void> {
    const routine = this.store.routine(id); assertOrdinaryBot(routine.botId); this.store.availableBot(routine.botId);
    if(patch.name!==undefined&&!patch.name.trim())throw new Error("Name required");
    if(patch.prompt!==undefined&&!patch.prompt.trim())throw new Error("Prompt required");
    const next=patch.schedule?nextOccurrence(patch.schedule):undefined;
    await this.store.transaction(() => {
      this.store.availableBot(routine.botId);this.store.routine(id);
      if (patch.name !== undefined) routine.name = patch.name.trim().slice(0,100);
      if (patch.prompt !== undefined) routine.prompt = patch.prompt.trim().slice(0,12000);
      if (patch.schedule && next!==undefined) { routine.nextRunAt = next; routine.schedule = patch.schedule; }
      if (typeof patch.enabled === "boolean") { routine.enabled = patch.enabled; if (patch.enabled && routine.nextRunAt < Date.now()) routine.nextRunAt = nextOccurrence(routine.schedule); }
    });
    if(patch.enabled===false)this.active.get(id)?.abort();
    this.changed();
  }
  async remove(id: string): Promise<void> {
    this.store.availableBot(this.store.routine(id).botId);
    await this.store.transaction(() => { this.store.availableBot(this.store.routine(id).botId);this.store.data.routines = this.store.data.routines.filter(r => r.id !== id); });
    this.active.get(id)?.abort(); this.changed();
  }
  async tick(now = Date.now()): Promise<void> {
    for (const routine of [...this.store.data.routines]) {
      if (!routine.enabled || routine.nextRunAt > now || this.active.has(routine.id) || this.store.isDeleting(routine.botId)) continue;
      const controller=new AbortController();this.active.set(routine.id,controller);
      try {
        this.store.availableBot(routine.botId);
        await this.store.transaction(() => {
          routine.running = true; routine.lastRunAt = now;
          routine.nextRunAt = nextOccurrence(routine.schedule, now);
        });
      } catch (error) { this.active.delete(routine.id); throw error; }
      void this.execute(routine, controller).catch(error => this.report(error));
      this.changed();
    }
  }
  private async execute(routine: Routine, controller: AbortController): Promise<void> {
    try {
      try { const result = await this.run(routine, controller.signal); if (!controller.signal.aborted) routine.lastResult = result.slice(0, 1000); }
      catch (error) { if (!controller.signal.aborted) routine.lastResult = String(error).slice(0, 1000); }
    } finally {
      routine.running = false; this.active.delete(routine.id);
      try {
        if (routine.nextRunAt <= Date.now()) routine.nextRunAt = nextOccurrence(routine.schedule);
        const terminal={running:false,lastResult:routine.lastResult,nextRunAt:routine.nextRunAt};
        try{await this.store.save();}
        catch(error){Object.assign(routine,terminal);throw error;}
      } finally { this.changed(); }
    }
  }
}
