import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { Store, createBot } from '../dist/main/storage/store.js';

const root=mkdtempSync(path.join(os.tmpdir(),'pikins-persistence-benchmark-'));
const store=new Store(root);
try {
  await store.transaction(()=>{
    store.data.bots.push(...Array.from({length:99},(_,i)=>createBot(`Benchmark ${i}`)));
    store.data.handoffs.push(...Array.from({length:2500},(_,i)=>({id:`history-${i}`,fromId:store.data.activeBotId,toId:'archived',question:'Previous task',answer:'x'.repeat(4000),status:'done',createdAt:i})));
  });
  const bots=store.data.bots.filter(bot=>bot.id!=='builtin-docfoo'),profileBytes=Buffer.byteLength(JSON.stringify(store.data));
  await store.updateBot(bots[0].id,bot=>{bot.summary='Warm writer';});
  const commit=store.writer.commit.bind(store.writer),latencies=[];let rows=0,bytes=0;
  store.writer.commit=async(changes,revision)=>{rows+=changes.put.length;bytes+=Buffer.byteLength(JSON.stringify(changes));return commit(changes,revision);};
  const start=performance.now();
  for(let round=0;round<3;round++)await Promise.all(bots.map((bot,i)=>{
    const submitted=performance.now();return store.updateBot(bot.id,bot=>{bot.summary=`Completion ${round}/${i}`;}).then(()=>latencies.push(performance.now()-submitted));
  }));
  const elapsed=performance.now()-start;latencies.sort((a,b)=>a-b);
  console.log(JSON.stringify({configuredBots:store.data.bots.length,activeProducers:bots.length,historyRecords:2500,profileBytes,transactions:latencies.length,rowsWritten:rows,averageRequestBytes:Math.round(bytes/latencies.length),elapsedMs:Math.round(elapsed),transactionsPerSecond:Math.round(latencies.length*1000/elapsed),queueInclusiveMedianMs:Math.round(latencies[Math.floor(latencies.length*.5)]),queueInclusiveP95Ms:Math.round(latencies[Math.floor(latencies.length*.95)]),durability:'WAL/FULL',scope:'Synthetic persistence only; not whole-app bot capacity'},null,2));
} finally {await store.close();rmSync(root,{recursive:true,force:true});}
