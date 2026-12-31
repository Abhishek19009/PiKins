export const DOCFOO_QUERY_PROGRESS_CAPABILITY='kg.query.progress.v1';
export const DOCFOO_QUERY_PROGRESS_SCHEMA='docfoo.kg.query-progress/1';
export const DOCFOO_QUERY_PROGRESS_PREFIX='DOCFOO_QUERY_PROGRESS ';
const labels={
  starting:'Starting document query…',
  searching:'Searching indexed documents…',
  routing:'Resolving query concepts…',
  selecting:'Selecting relevant evidence…',
  traversing:'Following graph connections…',
  preparing:'Preparing evidence for the model…',
  waiting:"Waiting for writer LLM's response…",
  writing:'Writing the answer…',
  finalizing:'Finalizing the answer…',
} as const;
export type DocfooQueryPhase=keyof typeof labels;
export interface DocfooQueryProgress {phase:DocfooQueryPhase;seq:number;}

export function parseDocfooQueryProgress(line:string):DocfooQueryProgress|undefined {
  if(line.length>512||!line.startsWith(DOCFOO_QUERY_PROGRESS_PREFIX))return;
  try{
    const frame:unknown=JSON.parse(line.slice(DOCFOO_QUERY_PROGRESS_PREFIX.length));
    if(!frame||typeof frame!=='object'||Array.isArray(frame))return;
    const value=frame as Record<string,unknown>;
    if(Object.keys(value).length!==3||value.schema!==DOCFOO_QUERY_PROGRESS_SCHEMA||typeof value.phase!=='string'||!Object.hasOwn(labels,value.phase)||!Number.isSafeInteger(value.seq)||Number(value.seq)<1||Number(value.seq)>1000)return;
    return {phase:value.phase as DocfooQueryPhase,seq:Number(value.seq)};
  }catch{return;}
}
export function docfooQueryProgressText(phase:DocfooQueryPhase):string {return labels[phase];}
