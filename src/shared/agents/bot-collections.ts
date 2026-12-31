export interface BotCollection { id:string; name:string; botIds:string[]; collapsed:boolean; }
export interface SidebarOrganization { pinned:string[]; collections:BotCollection[]; }
export const BOT_COLLECTION_LIMIT=100;

export function normalizeSidebar(value:unknown,bots:readonly {id:string}[]):SidebarOrganization {
  const raw=value&&typeof value==='object'?value as Record<string,unknown>:{},known=new Set(bots.map(bot=>bot.id));
  const ids=(input:unknown,seen=new Set<string>())=>(Array.isArray(input)?input:[]).filter((id):id is string=>{
    if(typeof id!=='string'||!known.has(id)||seen.has(id))return false;seen.add(id);return true;
  });
  const assigned=new Set<string>(),collections:BotCollection[]=[],collectionIds=new Set<string>();
  for(const item of (Array.isArray(raw.collections)?raw.collections:[]).slice(0,BOT_COLLECTION_LIMIT)){
    if(!item||typeof item!=='object')continue;
    const collection=item as Record<string,unknown>;
    if(typeof collection.id!=='string'||!/^[a-f0-9-]{36}$/i.test(collection.id)||collectionIds.has(collection.id))continue;
    collectionIds.add(collection.id);
    const name=typeof collection.name==='string'?collection.name.trim():'';
    collections.push({id:collection.id,name:name&&name.length<=70&&!/[\x00-\x1f]/.test(name)?name:'New collection',botIds:ids(collection.botIds,assigned),collapsed:collection.collapsed===true});
  }
  return {pinned:ids(raw.pinned),collections};
}
