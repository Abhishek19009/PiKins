import { createHash } from 'node:crypto';
import { defineTool, type SessionEntry, type ToolDefinition } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';
import { SUMMARY_NOTICE, type MemorySummary } from '../../../shared/chat/memory/summary-memory.js';
import { assertOrdinaryBot } from '../../../shared/docfoo/docfoo.js';
import type { Store } from '../../storage/store.js';

export const memorySummaryId = (botId: string, sessionId: string, compactionId: string): string => createHash('sha256').update(`${botId}\0${sessionId}\0${compactionId}`).digest('hex');
export class SummaryMemory {
  constructor(private store: Store) {}
  async capture(botId: string, sessionId: string, branch: readonly SessionEntry[]): Promise<void> {
    assertOrdinaryBot(botId);
    const summaries: Array<MemorySummary & { previousSummaryId?: string }> = [];
    let previous: string | undefined;
    for (const [index,entry] of branch.entries()) {
      if (entry.type !== 'compaction') continue;
      const id=memorySummaryId(botId,sessionId,entry.id),boundary=entry.firstKeptEntryId===entry.id?index:branch.findIndex(item=>item.id===entry.firstKeptEntryId);
      const cut=boundary>=0&&boundary<=index?boundary:0;
      const times=branch.slice(0,cut).flatMap(item=>item.type==='message'&&item.message.role!=='system'?[item.message.timestamp]:item.type==='custom_message'?[Date.parse(item.timestamp)]:[]).filter(time=>Number.isSafeInteger(time)&&time>=0);
      const pruned=branch.slice(0,index).some(item=>item.type==='custom'&&item.customType==='pikins.transcript-boundary');
      summaries.push({id,botId,sessionId,compactionId:entry.id,createdAt:Date.parse(entry.timestamp),
        coveredFrom:previous||pruned||boundary<0||boundary>index?null:times.length?times.reduce((a,b)=>Math.min(a,b)):null,coveredThrough:times.length?times.reduce((a,b)=>Math.max(a,b)):null,
        markdown:entry.summary,...(previous?{previousSummaryId:previous}:{})});
      previous=id;
    }
    await this.store.saveMemorySummaries(botId,summaries);
  }
  tool(botId: string): ToolDefinition {
    return defineTool({name:'memory_summaries',label:'Search past session summaries',
      description:`List, search or read YOUR persistent compaction snapshots across sessions. Use for past work, preferences absent from current context, or date/week/month questions. No other bot's records or workspace access. List/search return excerpts and IDs; read returns Markdown plus section offsets. Follow nextOffset to retrieve more; limit is records for list/search (1–20), characters for read (1–12000). Search uses all supplied words (case-insensitive Unicode tokens, not semantic search or a query language). Dates: from inclusive, to exclusive; YYYY-MM-DD means UTC midnight, ISO timestamps can specify local offsets. dateBasis=conversation includes snapshots overlapping known coverage (and uncertain ranges); snapshot filters creation time. ${SUMMARY_NOTICE}`,
      parameters:Type.Object({action:Type.Union([Type.Literal('list'),Type.Literal('search'),Type.Literal('read')]),query:Type.Optional(Type.String({maxLength:500})),id:Type.Optional(Type.String()),
        from:Type.Optional(Type.String()),to:Type.Optional(Type.String()),dateBasis:Type.Optional(Type.Union([Type.Literal('snapshot'),Type.Literal('conversation')])),order:Type.Optional(Type.Union([Type.Literal('oldest'),Type.Literal('newest')])),offset:Type.Optional(Type.Integer({minimum:0})),limit:Type.Optional(Type.Integer({minimum:1,maximum:12000}))}),
      execute:async(_id,params,signal)=>{signal?.throwIfAborted();const result=await this.store.queryMemorySummaries(botId,params);signal?.throwIfAborted();return {content:[{type:'text',text:JSON.stringify(result)}],details:{}};},
    });
  }
}
