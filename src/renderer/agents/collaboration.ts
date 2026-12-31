import type { BotIdentity, Handoff } from "../../shared/contracts/ipc.js";
import { isDocfoo } from '../../shared/docfoo/docfoo.js';
import { markdown } from "../chat/markdown.js";
import { SmoothReply } from '../chat/smooth-reply.js';
import { botChip, renderMentions } from "../chat/mentions.js";

function element(tag: string, cls: string, text = ""): HTMLElement { const node = document.createElement(tag); node.className = cls; node.textContent = text; return node; }
const preview = (value: string) => value.replace(/\s+/g, " ").replace(/^[#*>\s]+/, "").trim().slice(0, 170);
function status(exchange: Handoff): string {
  if (exchange.waitingFor === "approval") return "Needs approval";
  if (exchange.waitingFor === "answers") return "Needs answers";
  if (exchange.waitingFor === 'setup') return 'Needs subagent setup';
  return ({ pending: "Queued", running: "Working", done: "Replied", failed: "Couldn't finish", cancelled: "Stopped", interrupted: "Interrupted" })[exchange.status];
}

export class CollaborationCard {
  readonly element = element("section", "collaboration-thread");
  private readonly header = element("div", "collaboration-heading");
  private readonly request = element("p", "collaboration-preview collaboration-request");
  private readonly response = element("p", "collaboration-preview collaboration-response");
  private readonly details = document.createElement("details");
  private readonly summary = document.createElement("summary");
  private readonly body = element("div", "collaboration-exchanges");
  private signature = "";
  private identitySignature='';
  private rows=new Map<string,{request:HTMLElement;reply:HTMLElement;answer:HTMLElement;flow:SmoothReply}>();
  dispose():void {for(const row of this.rows.values())row.flow.dispose();this.rows.clear();}
  constructor(private activate: (id: string) => void, private docfooAnswer?: (id: string) => HTMLElement | undefined) {
    this.element.setAttribute("role", "group"); this.details.className = "collaboration-details";
    this.details.append(this.summary, this.body); this.element.append(this.header, this.request, this.response, this.details);
  }
  update(exchanges: Handoff[], botId: string, bots: readonly BotIdentity[], availableIds = new Set(bots.map(bot => bot.id))): void {
    const signature = JSON.stringify([exchanges, bots, [...availableIds]]); if (signature === this.signature) return; this.signature = signature;
    const identitySignature=JSON.stringify([bots,[...availableIds]]),identityChanged=identitySignature!==this.identitySignature;this.identitySignature=identitySignature;
    const latest = exchanges.at(-1)!; if (!latest) return;
    this.element.dataset.threadId = latest.threadId ?? latest.id; this.element.dataset.exchangeId = latest.id; this.element.dataset.status = latest.status;
    const resolve = (snapshot: BotIdentity | undefined, id: string) => bots.find(bot => bot.id === id) ?? snapshot ?? { id, name: "Former teammate", color: "#bfb7a6" };
    const available = (id: string) => availableIds.has(id);
    const participants = new Map<string, BotIdentity>();
    for (const exchange of exchanges) for (const [id, snapshot] of [[exchange.fromId, exchange.from], [exchange.toId, exchange.to]] as const) if (id !== botId) participants.set(id, resolve(snapshot, id));
    this.header.replaceChildren(element("span", "collaboration-label", "Messages with"));
    for (const bot of participants.values()) this.header.append(botChip(bot, this.activate, available(bot.id)));
    this.header.append(element("span", "collaboration-status", status(latest)));
    this.element.setAttribute("aria-label", `Conversation with ${[...participants.values()].map(bot => bot.name).join(" and ")}`);
    this.request.replaceChildren(botChip(resolve(latest.from, latest.fromId), this.activate, available(latest.fromId)), document.createTextNode(` ${preview(latest.question)}`));
    this.response.replaceChildren(); this.response.hidden = !latest.answer && latest.status !== "running" && latest.status !== "pending";
    this.response.append(botChip(resolve(latest.to, latest.toId), this.activate, available(latest.toId)), document.createTextNode(` ${latest.status === "done" ? preview(latest.answer) : latest.status === "pending" ? "Will reply when available." : latest.status === "running" ? latest.waitingFor === "approval" ? "Waiting for your approval in Chief or this bot’s chat." : latest.waitingFor === "answers" ? "Waiting for your answers in Chief or this bot’s chat." : latest.waitingFor === 'setup' ? 'Waiting for subagent configuration in Chief or this bot’s chat.' : "Working on the request…" : latest.status === "interrupted" ? "Ask again to retry; nothing was rerun automatically." : latest.status === "cancelled" ? "This request was stopped." : isDocfoo(latest.toId)&&latest.answer ? preview(latest.answer) : "Could not complete this request."}`));
    this.summary.textContent = `View exchange${exchanges.length > 1 ? ` · ${exchanges.length} requests` : ""}`;
    const scroll = this.body.scrollTop,wanted=new Set(exchanges.map(exchange=>exchange.id));
    for (const [index,exchange] of exchanges.entries()) {
      let row=this.rows.get(exchange.id);
      if(!row){
        const request=element('div','collaboration-message'),reply=element('div','collaboration-message'),answer=element('div','collaboration-answer');
        request.append(botChip(resolve(exchange.from,exchange.fromId),this.activate,available(exchange.fromId)),element('p','',exchange.question));
        reply.append(botChip(resolve(exchange.to,exchange.toId),this.activate,available(exchange.toId)),answer);
        row={request,reply,answer,flow:new SmoothReply(answer)};this.rows.set(exchange.id,row);
      }
      const live=exchange.liveReply,partial=exchange.partialAnswer;
      const text=live?.text??(exchange.status==='done'?exchange.answer:partial??(isDocfoo(exchange.toId)&&exchange.answer?exchange.answer:status(exchange)));
      const state=live?.responseState??(partial?(exchange.status==='cancelled'?'stopped':'failed'):undefined);
      if(identityChanged){
        row.request.replaceChildren(botChip(resolve(exchange.from,exchange.fromId),this.activate,available(exchange.fromId)),element('p','',exchange.question));
        row.reply.replaceChildren(botChip(resolve(exchange.to,exchange.toId),this.activate,available(exchange.toId)),row.answer);row.flow.invalidate();
      }
      row.flow.update(text,state,visible=>{
        const answer=visible===text&&exchange.status==='done'&&exchange.docfooQueryId?this.docfooAnswer?.(exchange.docfooQueryId)??markdown(visible):markdown(visible);
        renderMentions(answer,bots,this.activate,availableIds);return answer;
      });
      for(const [offset,node] of [row.request,row.reply].entries())if(this.body.children[index*2+offset]!==node)this.body.insertBefore(node,this.body.children[index*2+offset]??null);
    }
    for(const [id,row] of this.rows)if(!wanted.has(id)){row.flow.dispose();row.request.remove();row.reply.remove();this.rows.delete(id);}
    this.body.scrollTop = scroll;
    renderMentions(this.request, bots, this.activate, availableIds); renderMentions(this.response, bots, this.activate, availableIds);
  }
}
