import { marked } from 'marked';
import createDOMPurify from 'dompurify';
import { notebookIdFromLink } from '../../shared/integrations/marimo/marimo.js';
import { decorateNotebookLinks } from '../integrations/marimo/marimo-links.js';
import { answerPreview, completeAnswer } from './long-answer.js';

const purifier=createDOMPurify(window);
purifier.addHook('uponSanitizeAttribute',(_node,data)=>{if(data.attrName==='href'&&notebookIdFromLink(data.attrValue))data.forceKeepAttr=true;});
marked.setOptions({gfm:true,breaks:true});
const tags=['p','br','strong','b','em','i','s','del','h1','h2','h3','h4','ul','ol','li','blockquote','pre','code','a','table','thead','tbody','tr','td','th','hr'];
const cache=new Map<string,string>();

export function markdown(content:string):HTMLElement {
  const box=document.createElement('div');box.className='markdown';
  const source=answerPreview(content);
  let safe=cache.get(source);
  if(safe===undefined){
    const html=marked.parse(source,{async:false}) as string;
    safe=purifier.sanitize(html,{ALLOWED_TAGS:tags,ALLOWED_ATTR:['href','title'],ALLOW_DATA_ATTR:false});
    if(cache.size>=40)cache.delete(cache.keys().next().value!);
    cache.set(source,safe);
  }
  box.innerHTML=safe;
  for(const link of box.querySelectorAll<HTMLAnchorElement>('a')){
    const url=link.getAttribute('href');
    if(url&&notebookIdFromLink(url))continue;
    if(!url||!/^https?:\/\//i.test(url)){link.replaceWith(document.createTextNode(link.textContent??''));continue;}
    link.rel='noopener noreferrer';link.title=url;
    link.addEventListener('click',event=>{event.preventDefault();void window.pikins.action('link:open',{url}).catch(()=>{});});
  }
  decorateNotebookLinks(box);return source.length<content.length?completeAnswer(content,box):box;
}
