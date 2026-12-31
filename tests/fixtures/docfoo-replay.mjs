export function replayFixture(scope = 'paper') {
  const names = ['Attention','Query','Key','Value','Projection','Tokens','Context','Scores','Softmax'];
  const nodes = names.map((name,i) => ({ id:`entity-${i}`,name,type:'CONCEPT',degree:i===0?8:2 }));
  const edges = nodes.slice(1).map(n => ({source:nodes[0].id,target:n.id,rel:'CONNECTS'}));
  const stages = [
    ['depth',{depth:'deep'}], ['bm25',{entityHits:[{id:'entity-0',score:1}],poolSize:9,sectionHits:1}],
    ['gate',{fired:false}], ['seeds',{ids:['entity-0'],anchors:['entity-0'],leadIds:[]}],
    ['votes',{guides:['Attention'],votes:[]}], ['descent',{pickedOrder:['entity-1']}],
    ['hop',{hop:1,added:['entity-1','entity-2','entity-3'],visitedSoFar:4}],
    ['hop',{hop:2,added:['entity-4','entity-5'],visitedSoFar:6}],
    ['traversal',{visitedCount:6,hopDepth:2}], ['scored',{order:[],direct:['Evidence']}],
    ['delivered',{tierOrder:['Evidence'],tierTotal:1}],
    ['reorder',{finalOrder:[{section:'Evidence',chars:200}],finalTotal:1,dropped:[],droppedTotal:0,reordered:false}],
    ['evidenceSummary',{sections:1,triples:8,chars:200,dropped:0}], ['synthesis',{phase:'start'}], ['synthesis',{phase:'end',chars:120}], ['done',{totalSecs:.03}]
  ];
  return { schema:'docfoo.kg.replay/1',scope,buildUid:'fixture-original-build',totalNodes:nodes.length,totalEdges:edges.length,omittedNodes:0,omittedEdges:0,nodes,edges,sections:[{title:'Evidence',ids:['entity-0','entity-1','entity-2','entity-3']}],frames:stages.map(([step,data],i) => ({type:'stage',pass:1,seq:i+1,step,data})),traceTruncated:false,eventListCap:64 };
}
