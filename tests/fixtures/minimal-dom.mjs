export class Element {
  constructor(tag){this.tagName=tag.toUpperCase();this.children=[];this.attributes=new Map();this.dataset={};this.hidden=false;this.isConnected=true;this.value='';this.ownText='';}
  append(...nodes){this.children.push(...nodes);}
  replaceChildren(...nodes){this.children=nodes;}
  set textContent(value){this.ownText=String(value);this.children=[];}
  get textContent(){return this.ownText+this.children.map(child=>typeof child==='string'?child:child.textContent).join('');}
  setAttribute(name,value){this.attributes.set(name,String(value));}
  getAttribute(name){return this.attributes.get(name)??null;}
  click(){return this.onclick?.({preventDefault(){}});}
  focus(){document.activeElement=this;}
}
export const find=(root,predicate)=>[root,...root.children.flatMap(child=>typeof child==='string'?[]:find(child,()=>true))].filter(predicate);
export async function withDom(work){
  const keys=['document','window'],saved=keys.map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]);
  try{globalThis.document={createElement:tag=>new Element(tag)};globalThis.window={};return await work();}
  finally{for(const [key,descriptor] of saved)if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key];}
}
