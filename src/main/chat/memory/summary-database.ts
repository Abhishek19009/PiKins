import { createHash } from 'node:crypto';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { validMemorySummary, SUMMARY_NOTICE, currentTimeContext, type MemorySummary, type SummaryQuery } from '../../../shared/chat/memory/summary-memory.js';

export function createSummarySchema(db: DatabaseSync): void {
  db.exec(`CREATE TABLE memory_summaries (
    id TEXT PRIMARY KEY, bot_id TEXT NOT NULL, session_id TEXT NOT NULL, compaction_id TEXT NOT NULL,
    created_at INTEGER NOT NULL CHECK(created_at>=0), covered_from INTEGER, covered_through INTEGER,
    markdown TEXT NOT NULL, UNIQUE(bot_id,session_id,compaction_id)
  ) STRICT;
  CREATE INDEX memory_summaries_dates ON memory_summaries(bot_id,created_at,id);
  CREATE VIRTUAL TABLE memory_summaries_fts USING fts5(markdown,content='memory_summaries',content_rowid='rowid',tokenize='unicode61');
  CREATE TRIGGER memory_summaries_insert AFTER INSERT ON memory_summaries BEGIN
    INSERT INTO memory_summaries_fts(rowid,markdown) VALUES(new.rowid,new.markdown);
  END;
  CREATE TRIGGER memory_summaries_delete AFTER DELETE ON memory_summaries BEGIN
    INSERT INTO memory_summaries_fts(memory_summaries_fts,rowid,markdown) VALUES('delete',old.rowid,old.markdown);
  END;`);
}
function record(row: Record<string, unknown>): MemorySummary {
  const summary = { id: row.id, botId: row.bot_id, sessionId: row.session_id, compactionId: row.compaction_id,
    createdAt: row.created_at, coveredFrom: row.covered_from, coveredThrough: row.covered_through, markdown: row.markdown };
  if (!validMemorySummary(summary)) throw new Error('Invalid saved compaction snapshot. Restore a valid profile.');
  return summary;
}
export function allMemorySummaries(db: DatabaseSync, maxBytes: number): MemorySummary[] {
  const bytes=Number(db.prepare('SELECT coalesce(sum(length(CAST(markdown AS BLOB))+600),0) AS bytes FROM memory_summaries').get()!.bytes);
  if(bytes>maxBytes)throw new Error('Snapshot exceeds the backup size limit. Summary memory was not loaded.');
  return db.prepare('SELECT * FROM memory_summaries ORDER BY bot_id,created_at,id').all().map(record);
}
export function insertMemorySummaries(db: DatabaseSync, summaries: readonly MemorySummary[]): void {
  const insert = db.prepare('INSERT INTO memory_summaries(id,bot_id,session_id,compaction_id,created_at,covered_from,covered_through,markdown) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING');
  for (const summary of summaries) {
    if (!validMemorySummary(summary) || createHash('sha256').update(`${summary.botId}\0${summary.sessionId}\0${summary.compactionId}`).digest('hex') !== summary.id) throw new Error('Invalid compaction snapshot. Original history was preserved.');
    if (!db.prepare('SELECT id FROM bots WHERE id=?').get(summary.botId)) throw new Error('The snapshot bot no longer exists.');
    const previousId=(summary as MemorySummary & {previousSummaryId?:string}).previousSummaryId;
    const previous=previousId?db.prepare('SELECT covered_from,covered_through FROM memory_summaries WHERE bot_id=? AND id=?').get(summary.botId,previousId):undefined;
    const from=previous?previous.covered_from as number|null:summary.coveredFrom;
    const through=[summary.coveredThrough,previous?.covered_through].filter((value):value is number=>typeof value==='number');
    insert.run(summary.id,summary.botId,summary.sessionId,summary.compactionId,summary.createdAt,from,through.length?Math.max(...through):null,summary.markdown);
  }
}
function date(value: string | undefined): number | undefined {
  if (value === undefined) return;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2}))?$/.test(value)) throw new Error('Use YYYY-MM-DD (UTC) or an ISO timestamp with a timezone offset.');
  const normalized = value.length === 10 ? `${value}T00:00:00Z` : value, result = Date.parse(normalized);
  if (!Number.isFinite(result) || result < 0 || new Date(Date.parse(`${value.slice(0,10)}T00:00:00Z`)).toISOString().slice(0,10) !== value.slice(0,10)) throw new Error('Invalid summary date.');
  return result;
}
export function queryMemorySummaries(db: DatabaseSync, botId: string, query: SummaryQuery): unknown {
  if (!query || !['list','search','read'].includes(query.action)) throw new Error('Choose list, search or read.');
  const offset=query.offset??0,limit=query.limit??(query.action==='read'?12000:10);
  if (!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(limit)||limit<1||limit>(query.action==='read'?12000:20)) throw new Error('Invalid memory pagination.');
  const context={currentTime:currentTimeContext(),notice:SUMMARY_NOTICE};
  if (query.action==='read') {
    if (typeof query.id!=='string'||!/^[a-f0-9]{64}$/.test(query.id)) throw new Error('Use a summary ID returned by list/search.');
    const row=db.prepare('SELECT * FROM memory_summaries WHERE bot_id=? AND id=?').get(botId,query.id);
    if (!row) throw new Error('Summary not found in this bot’s memory.');
    const {markdown,...metadata}=record(row),next=offset+limit,sections=[...markdown.matchAll(/^#{1,6}\s+(.+)$/gm)].map((match,index)=>({section:index+1,heading:match[1],offset:match.index}));
    const pageSections=sections.filter(section=>section.offset>=offset&&section.offset<next);
    return {...context,summary:metadata,heading:`## Compaction snapshot — ${new Date(metadata.createdAt).toISOString()}`,sections:pageSections.slice(0,64),totalSections:sections.length,sectionIndexTruncated:pageSections.length>64,
      markdown:markdown.slice(offset,next),offset,totalCharacters:markdown.length,nextOffset:next<markdown.length?next:null};
  }
  if (query.dateBasis!==undefined&&!['snapshot','conversation'].includes(query.dateBasis)||query.order!==undefined&&!['oldest','newest'].includes(query.order)) throw new Error('Invalid summary date basis or ordering.');
  const from=date(query.from),to=date(query.to);
  if (from!==undefined&&to!==undefined&&from>=to) throw new Error('The end date must be after the start date (exclusive).');
  const where=['s.bot_id=?'],args:SQLInputValue[]=[botId];
  if (query.dateBasis==='conversation') {
    if(from!==undefined){where.push('(s.covered_through IS NULL OR s.covered_through>=?)');args.push(from);}
    if(to!==undefined){where.push('(s.covered_from IS NULL OR s.covered_from<?)');args.push(to);}
  } else {
    if(from!==undefined){where.push('s.created_at>=?');args.push(from);}
    if(to!==undefined){where.push('s.created_at<?');args.push(to);}
  }
  let join='',excerpt='substr(s.markdown,1,600)';
  if(query.action==='search') {
    if(typeof query.query!=='string'||!query.query.trim()||query.query.length>500)throw new Error('Provide search words (up to 500 characters).');
    const terms=query.query.match(/[\p{L}\p{N}_]+/gu)??[];
    if(!terms.length||terms.length>20)throw new Error('Use 1–20 search words. All words must match; punctuation is ignored.');
    join=' JOIN memory_summaries_fts ON memory_summaries_fts.rowid=s.rowid';where.push('memory_summaries_fts MATCH ?');args.push(terms.map(term=>`"${term}"`).join(' AND '));
    excerpt="snippet(memory_summaries_fts,0,'[',']',' … ',64)";
  }
  const order=query.order==='oldest'?'ASC':'DESC';
  const rows=db.prepare(`SELECT s.id,s.created_at,s.covered_from,s.covered_through,${excerpt} AS excerpt FROM memory_summaries s${join} WHERE ${where.join(' AND ')} ORDER BY s.created_at ${order},s.id ${order} LIMIT ? OFFSET ?`).all(...args,limit+1,offset);
  return {...context,dateBasis:query.dateBasis??'snapshot',from:query.from,to:query.to,offset,
    summaries:rows.slice(0,limit).map(row=>({id:row.id,createdAt:new Date(Number(row.created_at)).toISOString(),coveredFrom:row.covered_from===null?null:new Date(Number(row.covered_from)).toISOString(),coveredThrough:row.covered_through===null?null:new Date(Number(row.covered_through)).toISOString(),excerpt:String(row.excerpt).slice(0,1000)})),nextOffset:rows.length>limit?offset+limit:null};
}
