import type { DocfooResult, DocfooTiming } from './docfoo.js';

const labels:Record<DocfooTiming['step'],string>={bm25:'Lexical search',routing:'Routing (decision model / fallback)',ancestor_voting:'Topic voting',guided_descent:'Guided descent',traversal:'Graph traversal',evidence:'Evidence preparation',synthesis:'Writer / provider request'};
const seconds=(value:unknown):value is number=>typeof value==='number'&&Number.isFinite(value)&&value>=0;

export function docfooTimings(raw:unknown,total?:number):DocfooTiming[]|undefined {
  if(!Array.isArray(raw))return;
  const found=new Set<string>(),timings:DocfooTiming[]=[];
  for(const item of raw.slice(0,32)){
    if(!item||typeof item!=='object'||typeof item.step!=='string'||!Object.hasOwn(labels,item.step)||found.has(item.step)||!seconds(item.secs)||seconds(total)&&item.secs>total)continue;
    found.add(item.step);timings.push({step:item.step,seconds:item.secs});
  }
  return timings.length?timings:undefined;
}

export function docfooTimingDisplay(result:Pick<DocfooResult,'seconds'|'timings'>):{summary:string;detail:string} {
  const total=seconds(result.seconds)?result.seconds:undefined;
  const writer=result.timings?.find(t=>t.step==='synthesis'&&seconds(t.seconds))?.seconds;
  const summary=total===undefined?'':writer!==undefined&&writer<=total?`retrieval ${(total-writer).toFixed(2)}s · writer ${writer.toFixed(2)}s · ${total.toFixed(2)}s total`:`${total.toFixed(2)}s total`;
  const stages=(result.timings??[]).filter(t=>Object.hasOwn(labels,t.step)&&seconds(t.seconds)).map(t=>`${labels[t.step]}: ${t.seconds.toFixed(3)}s`);
  const explanation='CLI query pipeline: retrieval (including routing) + writer/provider request. Excludes PiKins queueing, CLI startup and replay export. Writer time includes provider waiting, prompt processing and generation; it is not a graph-lookup timer.';
  return {summary,detail:[...stages,stages.length?'':'Stage timings were not retained for this older answer.',explanation].filter(Boolean).join('\n')};
}
