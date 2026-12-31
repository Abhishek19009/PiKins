import { Marked, type Tokens, type TokensList } from 'marked';
import createDOMPurify from 'dompurify';
import katex from 'katex';
import { docfooThinking, docfooThinkingLevels, type DocfooCitation, type DocfooData, type DocfooFigure, type DocfooQuery, type DocfooResult, type DocfooSource, type DocfooDocument, type DocfooDocumentNavigation, type DocfooLibrary, type DocfooResourceNode, type DocfooView } from '../../shared/docfoo/docfoo.js';
import { docfooMath, texText, sourceRanges, docfooHeadingIds } from './docfoo-markdown.js';
import { sizeDocfooFigure, sizeDocfooLargeFigure } from './docfoo-figures.js';
import { CHAT_FONT_MIN, CHAT_FONT_MAX } from '../../shared/app/appearance.js';
import { DocfooCommentsUI } from './docfoo-comments.js';
import { docfooTimingDisplay } from '../../shared/docfoo/docfoo-timing.js';
import { ModelSelect } from '../providers/model-select.js';
import { parseDocfooReplay, validReplayRef } from '../../shared/docfoo/docfoo-replay.js';
import { mountDocfooReplay } from './docfoo-replay.js';
import { docfooAnimation, docfooLogo } from './docfoo-art.js';
import { notebookIdFromLink } from '../../shared/integrations/marimo/marimo.js';
import { decorateNotebookLinks } from '../integrations/marimo/marimo-links.js';
import { docfooErrorSummary, docfooWorkSummary } from '../../shared/docfoo/docfoo-ux.js';

const purifier = createDOMPurify(window);
purifier.addHook('uponSanitizeAttribute',(_node,data)=>{if(data.attrName==='href'&&notebookIdFromLink(data.attrValue))data.forceKeepAttr=true;});
const tags = ['p','br','strong','b','em','i','u','s','del','sup','sub','h1','h2','h3','h4','h5','h6','ul','ol','li','blockquote','pre','code','a','table','thead','tbody','tr','td','th','hr','span','input'];
const node = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = '') => { const item = document.createElement(tag); item.className = cls; item.textContent = text; return item; };
const escape = (text:string) => text.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
type Send = (action: string, payload?: unknown) => Promise<unknown>;
type Open = (title: string, create: (body: HTMLElement) => void | (() => void), cls?: string, dismiss?: () => void) => void;
interface Evidence { queryId:string; result:DocfooResult; }
interface RenderContext extends Evidence { citationIndex?:number; evidence?:Evidence[]; highlight?:DocfooCitation; figureScale?:()=>number; resourceFile?:string; documentId?:string; returnTo?:()=>()=>void; back?:()=>void; sourceBlocks?:boolean; }

export class DocfooUI {
  private panel?:HTMLElement;
  private signature='';
  private actionError='';
  private savingModels=false;
  private pendingModels?:{answer:string;reader:string;answerThinking:string;readerThinking:string};
  private modelDisclosureTouched=false;
  private modelsRequired=false;
  private importing?:'resource'|'kg';
  private readonly noticeTexts=new WeakMap<HTMLElement,string>();
  private scanScope:string|null=null;
  private pendingCollection=false;
  private sourceFont=0;
  private sourceFigurePercent=60;
  private sourceOutlineOpen=false;
  private workPhase='';
  private expandedCollections=new Set<string>();
  private collectionsView?:{library:DocfooLibrary;scrollTop:number;focus?:string};
  private modelPickers=new Map<string,ModelSelect>();
  private lastPanel?:{host:HTMLElement;data:DocfooData;view?:DocfooView};
  private study?:DocfooCommentsUI;
  refreshStudy(data:DocfooData,view?:DocfooView):void { this.study?.refresh(data,view?.studyConcurrency??1,view?.collections); }
  private readonly imageLoads=new WeakMap<HTMLElement,()=>void>();
  private readonly imageObserver=new IntersectionObserver(entries=>{
    for(const entry of entries)if(entry.isIntersecting)this.loadFigure(entry.target as HTMLElement);
  },{rootMargin:'150px'});
  constructor(private send:Send,private open:Open,private warning:(message:string)=>void,private providers:()=>void=()=>{}) {
    new MutationObserver(records=>{for(const record of records)for(const removed of record.removedNodes){
      if(!(removed instanceof HTMLElement))continue;
      const figures=[...(removed.matches('[data-docfoo-pending]')?[removed]:[]),...removed.querySelectorAll<HTMLElement>('[data-docfoo-pending]')];
      for(const figure of figures)if(!figure.isConnected){this.imageObserver.unobserve(figure);this.imageLoads.delete(figure);}
    }}).observe(document.body,{childList:true,subtree:true});
  }
  private loadFigure(target:HTMLElement):void {
    const load=this.imageLoads.get(target);this.imageObserver.unobserve(target);this.imageLoads.delete(target);delete target.dataset.docfooPending;load?.();
  }
  private async action(name:string,payload?:unknown):Promise<boolean> {
    this.actionError='';
    try{await this.send(name,payload);return true;}catch(error){
      this.actionError=error instanceof Error?error.message:String(error);this.warning(docfooErrorSummary(this.actionError));
      if(this.lastPanel)this.renderPanel(this.lastPanel.host,this.lastPanel.data,this.lastPanel.view);
      return false;
    }
  }
  answer(queryId:string,result:DocfooResult,scope?:string,replayQuery?:DocfooQuery):HTMLElement {
    const box=node('div','docfoo-answer'),provenance=node('div','docfoo-provenance');
    const timing=docfooTimingDisplay(result),label=node('span','',`KG: ${scope||'whole library'}${timing.summary?` · ${timing.summary}`:''}`);label.title=timing.detail;provenance.append(label);
    if(result.timings?.length){const details=node('details','docfoo-timings');details.append(node('summary','','Timing breakdown'),node('p','',timing.detail));provenance.append(details);}
    if(replayQuery?.status==='done'&&validReplayRef(replayQuery.replay)){
      const play=node('button','docfoo-replay-open','Replay graph');play.type='button';play.setAttribute('aria-label','Replay this query on its knowledge graph');play.onclick=()=>this.openReplay(replayQuery);provenance.append(play);
    }else if(replayQuery?.replayError){const notice=node('span','docfoo-replay-unavailable','Graph replay unavailable');notice.title=replayQuery.replayError;provenance.append(notice);}
    box.append(provenance);
    box.append(this.markdown(result.answer,{queryId,result}));
    if(result.citations.length){
      const refs=node('div','docfoo-sources');refs.append(node('span','','Sources '));const seen=new Set<string>();
      result.citations.forEach((cite,index)=>{const key=`${cite.file}:${cite.line_start}-${cite.line_end}`;if(!seen.has(key)){seen.add(key);refs.append(this.citation(queryId,result,index));}});box.append(refs);
    }
    return box;
  }
  private openReplay(query:DocfooQuery):void {
    this.open('Knowledge graph replay',body=>{
      const loading=node('p','kg-loading','Loading the original graph snapshot…');loading.setAttribute('role','status');body.append(loading);
      let disposed=false,disposePlayer:(()=>void)|undefined;
      void this.send('docfoo:replay',{queryId:query.id}).then(raw=>{
        if(disposed||!body.isConnected)return;
        const graph=parseDocfooReplay(raw,query.scope);body.replaceChildren();disposePlayer=mountDocfooReplay(body,graph,query.query);
      }).catch(error=>{if(!disposed){body.replaceChildren(node('p','docfoo-error',error instanceof Error?error.message:String(error)));}});
      return ()=>{disposed=true;disposePlayer?.();};
    },'docfoo-replay-dialog');
  }
  reply(content:string,records:readonly DocfooQuery[]):HTMLElement|undefined {
    const evidence=records.flatMap(record=>record.result?[{queryId:record.id,result:record.result}]:[]);
    if(!evidence.some(({result})=>result.citations.some(cite=>content.includes(cite.file)||!!cite.url&&content.includes(cite.url))||result.figures.some(figure=>content.includes(figure.path)||!!figure.url&&content.includes(figure.url))))return;
    return this.markdown(content,{...evidence[0]!,evidence});
  }
  private citation(queryId:string,result:DocfooResult,index:number):HTMLButtonElement {
    const cite=result.citations[index]!,parts=cite.file.split('/'),base=parts.at(-1)!;
    const label=/^(?:content|ocr)\.md$/i.test(base)?parts.at(-2)||base:base,range=`${cite.line_start}${cite.line_end>cite.line_start?`–${cite.line_end}`:''}`;
    const button=node('button','docfoo-citation',`${label}:${range}`);button.type='button';button.title=`${cite.file} · lines ${range}`;
    button.setAttribute('aria-label',`Open source ${button.title}`);button.onclick=()=>this.source(queryId,result,index);return button;
  }
  private figure(figure:DocfooFigure,context:RenderContext):HTMLElement {
    const box=node('figure','docfoo-figure'),image=node('img'),caption=node('figcaption','',figure.path.split('/').at(-1));
    image.alt=caption.textContent||'DocFoo figure';image.loading='lazy';image.decoding='async';
    if(context.figureScale)image.onload=()=>sizeDocfooFigure(image,context.figureScale!());
    const enlarge=node('button','docfoo-figure-open');enlarge.type='button';enlarge.title='Load / enlarge figure';enlarge.onclick=()=>this.loadFigure(box);enlarge.append(image);box.append(enlarge,caption);
    this.imageLoads.set(box,()=>{void (context.resourceFile?this.send('docfoo:document-image',{file:context.resourceFile,path:figure.path,documentId:context.documentId}):this.send('docfoo:image',{queryId:context.queryId,path:figure.path,citationIndex:context.citationIndex})).then(value=>{
      if(!box.isConnected)return;
      const data=value as {data:string;mimeType:string};image.dataset.docfooMimeType=data.mimeType;image.src=`data:${data.mimeType};base64,${data.data}`;
      enlarge.onclick=()=>{
        const returnTo=context.returnTo?.()??(context.resourceFile?()=>this.openDocument(context.resourceFile!):undefined);
        this.open(caption.textContent||'Figure',body=>{if(returnTo){const back=node('button','text-button','← Document');back.onclick=returnTo;body.append(back);}const large=node('img','docfoo-large-figure');large.src=image.src;large.alt=image.alt;sizeDocfooLargeFigure(large,data.mimeType);body.append(large);},'docfoo-source-dialog',returnTo);
      };
    }).catch(error=>{caption.textContent=`Figure unavailable: ${figure.path}\n${error instanceof Error?error.message:String(error)}`;caption.classList.add('docfoo-error');enlarge.disabled=true;});});
    box.dataset.docfooPending='true';this.imageObserver.observe(box);return box;
  }
  markdown(content:string,context:RenderContext):HTMLElement {
    const replacements:Array<()=>Node>=[],prefix=`DF${crypto.randomUUID().replace(/-/g,'')}X`,evidence=context.evidence??[context];
    const placeholder=(make:()=>Node)=>{replacements.push(make);return `${prefix}${replacements.length-1}END`;};
    const findCitation=(file:string,start:number,end:number)=>{
      const normalized=file.replace(/\\([_*.[\]\\])/g,'$1').replace(/\\/g,'/');
      for(const ref of evidence){const index=ref.result.citations.findIndex(cite=>cite.file===normalized&&cite.line_start===start&&cite.line_end===end);if(index>=0)return {ref,index};}
    };
    const math=(value:string,display:boolean)=>placeholder(()=>{
      const box=node(display?'div':'span',display?'docfoo-math-block':'docfoo-math');box.dataset.docfooEquation=value;
      box.innerHTML=purifier.sanitize(katex.renderToString(value,{output:'mathml',displayMode:display,trust:false,throwOnError:false,maxExpand:1000,maxSize:20}),{USE_PROFILES:{html:true,mathMl:true}});return box;
    });
    const parser=new Marked({gfm:true,breaks:false});
    parser.use(docfooMath(math));
    parser.use({extensions:[
      {name:'docfooTexText',level:'inline',start:text=>text.search(/\\{1,2}(?:textbf|textit|emph|underline|texttt|textrm|textnormal|text)(?:\\)?\{/),tokenizer(text){
        const value=texText(text);return value?{type:'docfooTexText',...value,tokens:this.lexer.inlineTokens(value.body)}:undefined;
      },renderer(token){return `<${token.tag}>${token.tag==='code'?escape(String(token.body)):this.parser.parseInline(token.tokens as Tokens.Text[])}</${token.tag}>`;}}
    ],renderer:{
      html:()=>'',
      image:(token:Tokens.Image)=>{
        for(const ref of evidence){const figure=ref.result.figures.find(item=>item.path===token.href||item.href===token.href||item.url===token.href||imageHref(item.markdown??'')===token.href);
          if(figure)return placeholder(()=>this.figure(figure,{...context,...ref}));}
        return '[Figure unavailable]';
      },
      link:(token:Tokens.Link)=>{
        const label=/^\[([^\]]+):(\d+)(?:[–\u2014‑-](\d+))?\]/.exec(token.raw);
        let found=label?findCitation(label[1]!,Number(label[2]),Number(label[3]??label[2])):undefined;
        if(!found)for(const ref of evidence){const index=ref.result.citations.findIndex(cite=>!!cite.url&&cite.url===token.href);if(index>=0){found={ref,index};break;}}
        if(found)return placeholder(()=>this.citation(found.ref.queryId,found.ref.result,found.index));
        if(context.documentId&&!/^(?:[a-z][a-z\d+.-]*:|\/|\\)/i.test(token.href))return `<a href="${escape(token.href)}"${token.title?` title="${escape(token.title)}"`:''}>${parser.Parser.parseInline(token.tokens,parser.defaults)}</a>`;
        return false;
      }
    }});
    const box=node('div','markdown docfoo-markdown');
    const safe=(html:string)=>purifier.sanitize(html,{ALLOWED_TAGS:tags,ALLOWED_ATTR:['href','title','align','type','checked','disabled'],ALLOW_DATA_ATTR:false});
    if(context.highlight||context.sourceBlocks){
      const tokens=parser.lexer(content),ranges=sourceRanges(content,tokens);
      for(const [index,token] of tokens.entries()){
        if(token.type==='space')continue;
        const block=node('section','docfoo-source-block'),range=ranges[index]!;
        block.dataset.lineStart=String(range.start);block.dataset.lineEnd=String(range.end);
        block.classList.toggle('docfoo-source-highlight',!!context.highlight&&range.start<=context.highlight.line_end&&range.end>=context.highlight.line_start);
        block.innerHTML=safe(parser.parser(Object.assign([token],{links:tokens.links}) as TokensList));box.append(block);
      }
    }else box.innerHTML=safe(parser.parse(content,{async:false}) as string);
    const walker=document.createTreeWalker(box,NodeFilter.SHOW_TEXT),texts:Text[]=[];
    while(walker.nextNode())if(!walker.currentNode.parentElement?.closest('pre,code'))texts.push(walker.currentNode as Text);
    const pattern=new RegExp(`${prefix}(\\d+)END|\\[([^\\[\\]\\n]+?):([\\d,\\s–\\u2014‑-]+)\\]`,'g');
    for(const text of texts){
      const fragment=document.createDocumentFragment();let cursor=0,found=false;
      for(const match of text.data.matchAll(pattern)){
        const make=match[1]===undefined?undefined:replacements[Number(match[1])];
        const citations=match[2]===undefined?[]:match[3]!.split(',').flatMap(range=>{const nums=range.trim().split(/[–\u2014‑-]/).map(Number),cite=findCitation(match[2]!,nums[0]!,nums[1]??nums[0]!);return cite?[cite]:[];});
        if(!make&&!citations.length)continue;
        fragment.append(document.createTextNode(text.data.slice(cursor,match.index)));if(make)fragment.append(make());else for(const {ref,index} of citations)fragment.append(this.citation(ref.queryId,ref.result,index));
        cursor=match.index!+match[0].length;found=true;
      }
      if(found){fragment.append(document.createTextNode(text.data.slice(cursor)));text.replaceWith(fragment);}
    }
    if(context.evidence)for(const code of box.querySelectorAll('code')){
      if(code.parentElement?.tagName==='PRE')continue;
      for(const ref of evidence){const figure=ref.result.figures.find(item=>item.path===code.textContent||!!item.url&&item.url===code.textContent);if(figure){code.replaceWith(this.figure(figure,{...context,...ref}));break;}}
    }
    for(const p of box.querySelectorAll('p')){
      if(![...p.children].some(child=>child.matches('figure,.docfoo-math-block')))continue;
      const fragment=document.createDocumentFragment();let paragraph=node('p');
      const flush=()=>{if(paragraph.textContent?.trim()||paragraph.children.length)fragment.append(paragraph);paragraph=node('p');};
      for(const child of [...p.childNodes]){if(child instanceof Element&&child.matches('figure,.docfoo-math-block')){flush();fragment.append(child);}else paragraph.append(child);}flush();p.replaceWith(fragment);
    }
    const headings=[...box.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6')],ids=docfooHeadingIds(headings.map(heading=>heading.textContent??''));
    headings.forEach((heading,index)=>{heading.id=ids[index]!;heading.tabIndex=-1;});
    for(const link of box.querySelectorAll<HTMLAnchorElement>('a')){
      const href=link.getAttribute('href');if(href&&notebookIdFromLink(href))continue;
      if(href?.startsWith('#')){
        link.onclick=event=>{event.preventDefault();try{this.jumpToFragment(box,decodeURIComponent(href.slice(1)));}catch{this.warning('Invalid document section link.');}};continue;
      }
      if(href&&context.documentId&&!/^(?:[a-z][a-z\d+.-]*:|\/|\\)/i.test(href)){
        link.onclick=event=>{event.preventDefault();void this.followDocumentLink(context.documentId!,href,context.returnTo!(),box);};continue;
      }
      if(!href||!/^https?:\/\//i.test(href)){link.replaceWith(...link.childNodes);continue;}
      link.rel='noopener noreferrer';link.onclick=event=>{event.preventDefault();void this.action('link:open',{url:href});};
    }
    decorateNotebookLinks(box);return box;
  }
  private jumpToFragment(rendered:HTMLElement,fragment:string):void {
    const line=/^L(\d+)(?:-L?\d+)?$/i.exec(fragment);
    const target=line?[...rendered.querySelectorAll<HTMLElement>('[data-line-start]')].find(block=>Number(block.dataset.lineStart)<=Number(line[1])&&Number(block.dataset.lineEnd)>=Number(line[1])):[...rendered.querySelectorAll<HTMLElement>('[id]')].find(element=>element.id===fragment);
    if(!fragment){rendered.closest('.docfoo-source-reader')?.scrollTo({top:0});return;}
    if(!target){this.warning(`Document section not found: ${fragment}`);return;}
    target.scrollIntoView({block:'start'});target.tabIndex=-1;target.focus({preventScroll:true});
  }
  private async followDocumentLink(documentId:string,href:string,back:()=>void,origin:HTMLElement):Promise<void> {
    try{
      const target=await this.send('docfoo:document-link',{documentId,href}) as DocfooDocumentNavigation;
      if(!origin.isConnected)return;
      if(target.kind==='document')this.showDocument(target.document,{queryId:'',resourceFile:target.document.file,back},0,target.fragment);
      else if(target.kind==='image')this.open(target.file,body=>{
        const previous=node('button','text-button','← Document');previous.onclick=back;
        const image=node('img','docfoo-large-figure');image.alt=target.file;image.src=`data:${target.mimeType};base64,${target.data}`;sizeDocfooLargeFigure(image,target.mimeType);body.append(previous,image);
      },'docfoo-source-dialog',back);
    }catch(error){if(origin.isConnected)this.warning(error instanceof Error?error.message:String(error));}
  }
  private showDocument(source:DocfooDocument,context:Omit<RenderContext,'result'>,scrollTop=0,fragment?:string):void {
    this.open(source.file,body=>{
      const dispose=this.renderDocument(body,source,context),reader=body.querySelector<HTMLElement>('.docfoo-source-reader')!;
      queueMicrotask(()=>{if(!body.isConnected)return;if(fragment!==undefined)this.jumpToFragment(reader,fragment);else reader.scrollTop=scrollTop;});
      return dispose;
    },'docfoo-source-dialog',context.back??(context.resourceFile?()=>this.openCollections(true):undefined));
  }
  private source(queryId:string,original:DocfooResult,index:number):void {
    this.open(original.citations[index]!.file,body=>{
      body.append(node('p','','Loading source…'));let disposed=false,disposeViewer:(()=>void)|undefined;
      void this.send('docfoo:source',{queryId,index}).then(raw=>{
        if(disposed||!body.isConnected)return;
        const source=raw as DocfooSource;disposeViewer=this.renderDocument(body,source,{queryId,citationIndex:index,highlight:source.citation});
      }).catch(error=>{if(!disposed&&body.isConnected)body.replaceChildren(node('p','docfoo-error',error instanceof Error?error.message:String(error)));});
      return ()=>{disposed=true;disposeViewer?.();};
    },'docfoo-source-dialog');
  }
  openCollections(restore=false):void {
    this.open('Collections',body=>{
      const previous=restore?this.collectionsView:undefined;this.collectionsView=undefined;
      let listing=previous?.library,disposed=false;
      const toolbar=node('div','docfoo-library-toolbar'),explorer=node('button','secondary','Open in File Explorer'),refresh=node('button','secondary','Refresh');
      explorer.id='docfoo-library-explorer';explorer.onclick=async()=>{explorer.disabled=true;try{await this.send('docfoo:reveal',{scope:''});}catch(error){if(!disposed)errorBox.textContent=error instanceof Error?error.message:String(error);}finally{explorer.disabled=false;}};
      refresh.id='docfoo-library-refresh';toolbar.append(explorer,refresh);
      const status=node('p','hint'),errorBox=node('p','docfoo-error'),tree=node('ul','docfoo-library-tree');tree.id='docfoo-library-tree';tree.setAttribute('aria-label','Scanned document hierarchy');status.setAttribute('role','status');errorBox.setAttribute('role','alert');
      body.append(toolbar,node('p','hint','Expand a collection to browse its scanned documents. Opening a file does not change the graph in use.'),status,errorBox,tree);
      const rememberFolders=()=>{this.expandedCollections=new Set([...tree.querySelectorAll<HTMLDetailsElement>('.docfoo-library-folder[open]')].map(folder=>folder.dataset.path!));};
      const draw=(library:DocfooLibrary,scrollTop=0,focus?:string)=>{
        const folders=new Set<string>(),walk=(items:DocfooResourceNode[])=>{for(const item of items)if(item.kind==='folder'){folders.add(item.path);walk(item.children??[]);}};walk(library.tree);
        for(const path of this.expandedCollections)if(!folders.has(path))this.expandedCollections.delete(path);
        tree.replaceChildren();for(const item of library.tree)tree.append(this.libraryNode(item));
        status.textContent=library.updating?'Files may still be updating. Refresh for the latest scanned documents.':library.tree.length?'':'No collections yet. Add documents from DocFoo’s space.';
        queueMicrotask(()=>{if(disposed||!body.isConnected)return;tree.scrollTop=scrollTop;if(focus)[...tree.querySelectorAll<HTMLButtonElement>('.docfoo-library-document')].find(button=>button.dataset.path===focus)?.focus({preventScroll:true});});
      };
      const load=async()=>{
        refresh.disabled=true;errorBox.textContent='';status.textContent=listing?'Refreshing local document folders…':'Reading local document folders…';
        const scrollTop=tree.scrollTop;if(listing)rememberFolders();
        try{const library=await this.send('docfoo:library') as DocfooLibrary;if(disposed||!body.isConnected)return;listing=library;draw(library,scrollTop);}
        catch(error){if(!disposed&&body.isConnected){status.textContent='';errorBox.textContent=error instanceof Error?error.message:String(error);}}
        finally{refresh.disabled=false;}
      };refresh.onclick=()=>void load();if(previous)draw(previous.library,previous.scrollTop,previous.focus);else void load();
      return ()=>{disposed=true;if(listing){rememberFolders();const active=document.activeElement;this.collectionsView={library:listing,scrollTop:tree.scrollTop,focus:active instanceof HTMLElement&&tree.contains(active)?active.closest<HTMLButtonElement>('.docfoo-library-document')?.dataset.path:undefined};}};
    },'docfoo-collections-dialog');
  }
  private libraryNode(item:DocfooResourceNode):HTMLElement {
    const entry=node('li');
    if(item.kind==='folder'){
      const folder=node('details','docfoo-library-folder'),summary=node('summary'),children=node('ul');folder.dataset.path=item.path;folder.open=this.expandedCollections.has(item.path);summary.title=item.path;
      const icon=node('span','docfoo-file-icon');icon.innerHTML=folderGlyph;summary.append(icon,node('span','docfoo-file-name',item.name));
      for(const child of item.children??[])children.append(this.libraryNode(child));
      if(!children.childElementCount){const empty=node('li','docfoo-folder-empty','No scanned documents yet');children.append(empty);}
      folder.ontoggle=()=>{if(!folder.isConnected)return;if(folder.open)this.expandedCollections.add(item.path);else this.expandedCollections.delete(item.path);};folder.append(summary,children);entry.append(folder);
    }else{
      const file=node('button','docfoo-library-document');file.type='button';file.dataset.path=item.path;file.title=item.path;file.setAttribute('aria-label',`Open scanned document ${item.path}`);
      const icon=node('span','docfoo-file-icon');icon.innerHTML=documentGlyph;file.append(icon,node('span','docfoo-file-name',item.name));file.onclick=()=>{file.focus({preventScroll:true});this.openDocument(item.path);};entry.append(file);
    }
    return entry;
  }
  private collectionsBack():HTMLButtonElement {const back=node('button','text-button docfoo-collections-back','← Collections');back.onclick=()=>this.openCollections(true);return back;}
  private openDocument(file:string):void {
    this.open(file,body=>{
      body.append(this.collectionsBack(),node('p','','Loading document…'));let disposed=false,disposeViewer:(()=>void)|undefined;
      void this.send('docfoo:document',{path:file}).then(raw=>{if(!disposed&&body.isConnected)disposeViewer=this.renderDocument(body,raw as DocfooDocument,{queryId:'',resourceFile:file});})
        .catch(error=>{if(!disposed&&body.isConnected)body.replaceChildren(this.collectionsBack(),node('p','docfoo-error',error instanceof Error?error.message:String(error)));});
      return ()=>{disposed=true;disposeViewer?.();};
    },'docfoo-source-dialog',()=>this.openCollections(true));
  }
  private renderDocument(body:HTMLElement,source:DocfooDocument,context:Omit<RenderContext,'result'>):()=>void {
    let study:DocfooCommentsUI|undefined;
    const toolbar=node('div','docfoo-source-toolbar');
    if(!this.sourceFont)this.sourceFont=Math.min(CHAT_FONT_MAX,Math.max(CHAT_FONT_MIN,parseInt(getComputedStyle(document.documentElement).getPropertyValue('--chat-font-size'))||16));
    const font=this.slider('docfoo-source-font','Source text size (Ctrl + mouse wheel)',CHAT_FONT_MIN,CHAT_FONT_MAX,this.sourceFont,'A','A',value=>{this.sourceFont=value;body.style.setProperty('--docfoo-source-font',`${value}px`);study?.setFontSize(value);});
    const figures=this.slider('docfoo-source-figures','Figure size (SVG: % of document width; bitmap: % of original)',20,100,this.sourceFigurePercent,'▧','▣',value=>{
      this.sourceFigurePercent=value;for(const image of body.querySelectorAll<HTMLImageElement>('.docfoo-figure img'))sizeDocfooFigure(image,value);
    },'%');body.style.setProperty('--docfoo-source-font',`${this.sourceFont}px`);
    const result:DocfooResult={answer:source.markdown,citations:[],figures:source.figures,model:''};
    const layout=node('div','docfoo-source-layout'),reader=node('div','docfoo-source-reader'),outline=node('nav','docfoo-outline hidden'),toggle=node('button','head-icon docfoo-outline-toggle');
    const rendered=this.markdown(source.markdown,{...context,result,documentId:source.studyId,resourceFile:source.file,returnTo:()=>{const scrollTop=reader.scrollTop;return ()=>this.showDocument(source,context,scrollTop);},sourceBlocks:true,figureScale:()=>this.sourceFigurePercent});
    reader.tabIndex=0;reader.setAttribute('aria-label','Document content');reader.append(rendered);
    outline.id='docfoo-source-outline';outline.setAttribute('aria-label','Document outline');outline.append(node('h3','','Outline'));
    toggle.id='docfoo-outline-toggle';toggle.type='button';toggle.title='Show document outline';toggle.setAttribute('aria-label',toggle.title);toggle.setAttribute('aria-controls',outline.id);toggle.setAttribute('aria-keyshortcuts','o');toggle.innerHTML=outlineGlyph;
    const headings=[...rendered.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6')],list=node('ul','docfoo-outline-list'),buttons:HTMLButtonElement[]=[];
    const minLevel=headings.reduce((level,heading)=>Math.min(level,Number(heading.tagName[1])),6);
    const showOutline=()=>{const open=this.sourceOutlineOpen&&headings.length>0;outline.classList.toggle('hidden',!open);toggle.classList.toggle('active',open);toggle.setAttribute('aria-expanded',String(open));const label=open?'Hide document outline':headings.length?'Show document outline':'No section headings in this document';toggle.title=headings.length?`${label} (O)`:label;toggle.setAttribute('aria-label',label);};
    for(const heading of headings){
      const entry=node('li'),label=heading.textContent?.trim()||'Untitled section',jump=node('button','docfoo-outline-link',label);jump.type='button';jump.title=label;jump.setAttribute('aria-controls',heading.id);jump.style.setProperty('--outline-level',String(Number(heading.tagName[1])-minLevel));
      jump.onclick=()=>{for(const button of buttons)button.removeAttribute('aria-current');jump.setAttribute('aria-current','location');
        const reduced=document.documentElement.dataset.animations==='off'||matchMedia('(prefers-reduced-motion: reduce)').matches;
        reader.scrollTo({top:reader.scrollTop+heading.getBoundingClientRect().top-reader.getBoundingClientRect().top-12,behavior:reduced?'auto':'smooth'});heading.focus({preventScroll:true});
        if(window.innerWidth<=650){this.sourceOutlineOpen=false;showOutline();}
      };buttons.push(jump);entry.append(jump);list.append(entry);
    }
    outline.append(list);toggle.disabled=!headings.length;toggle.onclick=()=>{const returnFocus=outline.contains(document.activeElement);this.sourceOutlineOpen=!this.sourceOutlineOpen;showOutline();if(!this.sourceOutlineOpen&&returnFocus)toggle.focus({preventScroll:true});};showOutline();
    const expand=node('button','head-icon docfoo-source-expand');expand.id='docfoo-source-expand';expand.type='button';expand.setAttribute('aria-keyshortcuts','f');expand.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M8 3H3v5M16 3h5v5M3 16v5h5M21 16v5h-5"/></svg>';
    const dialog=body.closest<HTMLElement>('.docfoo-source-dialog'),backdrop=dialog?.closest<HTMLElement>('.modal-backdrop');
    const expansionLabel=()=>{const expanded=dialog?.classList.contains('docfoo-source-expanded')===true;const label=expanded?'Restore document size':'Expand document to fill app window';expand.title=`${label} (F)`;expand.setAttribute('aria-label',label);expand.setAttribute('aria-pressed',String(expanded));expand.classList.toggle('active',expanded);};
    expand.onclick=()=>{
      const viewport=reader.getBoundingClientRect(),caret=document.caretRangeFromPoint(viewport.left+12,viewport.top+12);
      const bookmark=caret&&rendered.contains(caret.startContainer)?caret.cloneRange():undefined,top=bookmark?.getBoundingClientRect().top;
      const expanded=dialog?.classList.toggle('docfoo-source-expanded');backdrop?.classList.toggle('docfoo-source-window',expanded);expansionLabel();
      requestAnimationFrame(()=>{if(bookmark&&top!==undefined&&reader.isConnected)reader.scrollTop+=bookmark.getBoundingClientRect().top-top-reader.getBoundingClientRect().top+viewport.top;});
    };expansionLabel();
    const header=dialog?.querySelector('.dialog-header');header?.classList.add('docfoo-source-header');
    const title=header?.querySelector('h2');if(title)title.title=title.textContent??'';
    if(context.back){const back=node('button','text-button docfoo-document-back','← Back');back.onclick=context.back;header?.prepend(back);}
    else if(context.resourceFile)header?.prepend(this.collectionsBack());
    const displayControls=node('div','docfoo-source-display-controls');displayControls.setAttribute('role','group');displayControls.setAttribute('aria-label','Document display');displayControls.append(toggle,font,figures);
    header?.insertBefore(displayControls,header.querySelector('button[aria-label="Close dialog"]'));header?.insertBefore(expand,header.querySelector('button[aria-label="Close dialog"]'));
    layout.append(outline,reader);body.replaceChildren(toolbar,layout);
    if(source.studyId&&source.revision){study=new DocfooCommentsUI({toolbar,rendered,reader,source,send:this.send,answer:(queryId,result,scope)=>this.answer(queryId,result,scope)});study.setFontSize(this.sourceFont);this.study=study;}
    if(context.highlight){if(!rendered.querySelector('.docfoo-source-highlight'))reader.append(node('p','hint','The cited passage is no longer in this source file.'));requestAnimationFrame(()=>{if(body.isConnected)rendered.querySelector<HTMLElement>('.docfoo-source-highlight')?.scrollIntoView({block:'center'});});}
    return ()=>{study?.dispose();backdrop?.classList.remove('docfoo-source-window');if(this.study===study)this.study=undefined;};
  }
  private slider(id:string,title:string,min:number,max:number,value:number,small:string,large:string,change:(value:number)=>void,suffix=''):HTMLElement {
    const label=node('label','font-control');label.title=title;const input=node('input'),output=node('output');input.id=id;input.type='range';input.min=String(min);input.max=String(max);input.step='1';input.value=String(value);input.setAttribute('aria-label',title);output.htmlFor=id;
    const update=()=>{const current=Number(input.value);output.value=`${current}${suffix}`;input.setAttribute('aria-valuetext',`${current}${suffix||' pixels'}`);change(current);};
    input.oninput=update;input.setAttribute('aria-valuetext',`${value}${suffix||' pixels'}`);output.value=`${value}${suffix}`;label.append(node('span','font-small',small),input,node('span','font-large',large),output);return label;
  }
  private newCollection():void {
    this.open('Name your collection',body=>{
      body.append(node('p','form-hint','Keep related documents together, for example Recipes, School notes, or My research. Scans are saved inside that collection’s folder.'));
      const input=node('input','input');input.placeholder='e.g. My research';input.maxLength=80;input.setAttribute('aria-label','Collection name');const create=node('button','primary','Create collection');
      create.onclick=async()=>{if(!input.value.trim())return;create.disabled=true;
        try{const scope=await this.send('docfoo:collection',{name:input.value.trim()});if(typeof scope==='string'){this.scanScope=scope;this.pendingCollection=true;}this.closeModal();}
        catch(error){this.warning(error instanceof Error?error.message:String(error));}finally{create.disabled=false;}};
      input.onkeydown=event=>{if(event.key==='Enter')create.click();};body.append(input,create);setTimeout(()=>input.focus(),0);
    },'docfoo-collection-dialog');
  }
  private closeModal():void {document.querySelector<HTMLButtonElement>('#modal .dialog-header button[aria-label="Close dialog"]')?.click();this.signature='';if(this.lastPanel)this.renderPanel(this.lastPanel.host,this.lastPanel.data,this.lastPanel.view);}
  private showDetails(title:string,text:string):void {
    this.open(title,body=>{body.append(node('pre','docfoo-detail-text',text));},'docfoo-details-dialog');
  }
  private help(title:string,text:string):HTMLButtonElement {
    const button=node('button','docfoo-help-button','?');button.type='button';button.title=title;button.setAttribute('aria-label',title);button.onclick=()=>this.showDetails(title,text);return button;
  }
  private inlineNotice(target:HTMLElement,text:string,label=docfooErrorSummary(text)):void {
    target.hidden=!text;
    if(this.noticeTexts.get(target)===`${label}\n${text}`&&target.childElementCount)return;
    this.noticeTexts.set(target,`${label}\n${text}`);target.replaceChildren();
    if(!text)return;
    const summary=node('span','docfoo-single-line',label),details=node('button','text-button docfoo-detail-button','Details');details.type='button';details.setAttribute('aria-label',`Details: ${label}`);details.onclick=()=>this.showDetails('DocFoo details',text);target.append(summary,details);
  }
  private modelConnection():HTMLElement {
    const connection=node('details','docfoo-models');connection.id='docfoo-model-connection';
    const heading=node('summary','','Models'),state=node('span','docfoo-model-state');state.id='docfoo-model-state';heading.append(state);heading.addEventListener('click',()=>{this.modelDisclosureTouched=true;});
    const body=node('div','docfoo-model-body');body.append(node('p','docfoo-small docfoo-single-line','Uses your saved provider connections.'));connection.append(heading,body);
    for(const [slot,label] of [['answer','Answers and indexing'],['reader','Reading documents']] as const){
      const row=node('div','docfoo-model-row'),wrapper=node('div','docfoo-field'),select=node('select','input');select.id=`docfoo-${slot}-model`;
      const picker=new ModelSelect(select,label);this.modelPickers.set(select.id,picker);wrapper.append(node('span','',label),picker.element,select);
      const thinkingField=node('label','docfoo-field docfoo-thinking-field'),thinking=node('select','input');thinking.id=`docfoo-${slot}-thinking`;thinking.setAttribute('aria-label',`${label} thinking`);thinking.add(new Option('Off','off'));thinkingField.append(node('span','','Thinking'),thinking);
      const changed=()=>{if(this.lastPanel)this.renderThinking(slot,this.lastPanel.data,this.lastPanel.view);void this.saveModels();};
      select.addEventListener('change',changed);thinking.addEventListener('change',changed);
      const warning=node('div','docfoo-inline-message docfoo-thinking-warning');warning.id=`docfoo-${slot}-thinking-warning`;warning.hidden=true;
      row.append(wrapper,thinkingField);body.append(row,warning);
    }
    const notice=node('p','docfoo-small docfoo-single-line');notice.id='docfoo-thinking-notice';notice.textContent='Update DocFoo for reader thinking.';body.append(notice);
    const status=node('div','docfoo-inline-message docfoo-save-status');status.id='docfoo-model-save-status';status.setAttribute('role','status');status.setAttribute('aria-live','polite');status.hidden=true;
    const providers=node('button','text-button','Providers');providers.onclick=this.providers;
    const actions=node('div','docfoo-model-actions');actions.append(providers,this.help('About DocFoo models','Scanning, indexing, and answers use your selected models and provider billing. ZIP imports make no model calls.\n\nYour saved API-key connections and ChatGPT/OpenAI Codex sign-in are shared; no second login is needed. Choose an image-capable model for reading documents.'));body.append(actions,status);return connection;
  }
  private modelSummary():void {
    const state=this.panel?.querySelector<HTMLElement>('#docfoo-model-state');if(!state)return;
    const save=this.panel?.querySelector<HTMLElement>('#docfoo-model-save-status')?.dataset.state,connected=!!this.lastPanel?.view?.answerReady&&!!this.lastPanel.view.readerReady;
    state.textContent=save==='saving'?'Saving…':save==='error'?'Not saved':connected?'Connected':'Setup needed';state.dataset.ready=String(connected&&!['error','saving'].includes(save??''));
  }
  private async saveModels():Promise<void> {
    this.modelDisclosureTouched=true;
    this.pendingModels={answer:this.panel!.querySelector<HTMLSelectElement>('#docfoo-answer-model')!.value,reader:this.panel!.querySelector<HTMLSelectElement>('#docfoo-reader-model')!.value,answerThinking:this.panel!.querySelector<HTMLSelectElement>('#docfoo-answer-thinking')!.value,readerThinking:this.panel!.querySelector<HTMLSelectElement>('#docfoo-reader-thinking')!.value};
    const status=this.panel!.querySelector<HTMLElement>('#docfoo-model-save-status')!;
    status.dataset.state='saving';status.hidden=false;status.setAttribute('aria-busy','true');this.noticeTexts.delete(status);status.replaceChildren(node('span','docfoo-single-line','Saving…'));this.modelSummary();
    if(this.savingModels)return;
    this.savingModels=true;
    try{
      while(this.pendingModels){
        const submitted=this.pendingModels;this.pendingModels=undefined;let failure='';
        try{await this.send('docfoo:models',submitted);}catch(error){failure=(error instanceof Error?error.message:String(error))||'Could not save model settings.';}
        if(this.pendingModels)continue;
        status.dataset.state=failure?'error':'saved';
        if(failure){this.inlineNotice(status,failure,'Not saved.');this.warning(docfooErrorSummary(failure));}
        else status.replaceChildren(node('span','docfoo-single-line','Saved.'));
      }
    }finally{this.savingModels=false;status.removeAttribute('aria-busy');this.modelSummary();}
  }
  private renderThinking(slot:'answer'|'reader',data:DocfooData,view?:DocfooView):void {
    const model=this.panel!.querySelector<HTMLSelectElement>(`#docfoo-${slot}-model`)!,select=this.panel!.querySelector<HTMLSelectElement>(`#docfoo-${slot}-thinking`)!,option=view?.modelOptions?.find(item=>item.key===model.value);
    const supported=slot==='answer'||!!view?.readerThinkingSupported,levels=supported?docfooThinkingLevels(option):['off'],current=docfooThinking(slot==='answer'?data.answerThinking:data.readerThinking);
    const key=JSON.stringify([current,model.value,levels,view?.installed,supported]);
    if(select.dataset.options!==key){const draft=this.savingModels||select.dataset.saved===current?select.value:current;select.replaceChildren(...levels.map(level=>new Option(level==='off'?'Off':level[0]!.toUpperCase()+level.slice(1),level)));select.value=levels.includes(draft)?draft:'off';select.dataset.saved=current;select.dataset.options=key;}
    select.disabled=!view?.installed||!option||levels.length===1;
    const warning=this.panel!.querySelector<HTMLElement>(`#docfoo-${slot}-thinking-warning`)!,offWarning=select.value==='off'?option?.offWarning:undefined;
    this.inlineNotice(warning,offWarning??'',`${slot==='answer'?'Answers':'Reading'}: Off is not supported.`);
    select.title=offWarning??(!supported?'Update DocFoo to a release supporting document-reading thinking (scan.reasoning/1).':levels.length===1?'This model does not support adjustable thinking.':'Thinking level for this model');
  }
  private async importArchive(kind:'resource'|'kg'):Promise<void> {
    if(this.importing)return;
    this.importing=kind;this.actionError='';
    const render=()=>{if(this.lastPanel)this.renderPanel(this.lastPanel.host,this.lastPanel.data,this.lastPanel.view);};render();
    try{
      const result=await this.send('docfoo:import',{kind}) as {scope:string}|false;
      if(result!==false&&typeof result.scope==='string'){
        if(kind==='resource'){this.scanScope=result.scope;this.pendingCollection=true;await this.action('docfoo:graph',{scope:result.scope});}
      }
    }catch(error){this.actionError=error instanceof Error?error.message:String(error);this.warning(docfooErrorSummary(this.actionError));}
    finally{this.importing=undefined;render();}
  }
  private focusModels():void {this.modelDisclosureTouched=true;const connection=this.panel?.querySelector<HTMLDetailsElement>('#docfoo-model-connection');if(connection){connection.open=true;connection.scrollIntoView({block:'center',behavior:'smooth'});}}
  renderPanel(host:HTMLElement,data:DocfooData,view?:DocfooView):void {
    this.lastPanel={host,data,view};
    if(!this.panel){
      const panel=this.panel=node('div','docfoo-panel');host.append(panel);
      const intro=node('div','docfoo-intro'),introHeading=node('div','docfoo-heading');introHeading.append(docfooLogo(),node('h2','','Index once. Ask fast.'));
      intro.append(introHeading,node('p','docfoo-description',"DocFoo is a fast, reliable, and accurate retrieval engine. Its vectorless, non-agentic architecture keeps things exceptionally fast. Extract complex information, facts, and relationships from your books and documents with ease. Every answer preserves relevant figures, tables, code snippets, and precise source references. Pair it with a fast LLM provider for near-instant answers."));
      const install=node('div','docfoo-install-prompt');install.id='docfoo-install-prompt';const status=node('div','docfoo-install-status docfoo-single-line');status.id='docfoo-install-status';status.setAttribute('role','status');status.setAttribute('aria-live','polite');
      const bar=node('progress');bar.id='docfoo-install-progress';bar.max=100;const error=node('div','docfoo-inline-message docfoo-error');error.id='docfoo-install-error';error.setAttribute('role','status');
      const actions=node('div','docfoo-install-actions'),installButton=node('button','primary','Install DocFoo'),cancel=node('button','text-button','Cancel');installButton.id='docfoo-install';installButton.onclick=()=>void this.action('docfoo:install');cancel.id='docfoo-install-cancel';cancel.onclick=()=>void this.action('docfoo:cancel');const checkUpdate=node('button','text-button','Check updates');checkUpdate.id='docfoo-check-update';checkUpdate.onclick=()=>void this.action('docfoo:check-update');actions.append(installButton,cancel,checkUpdate);
      const installHead=node('div','docfoo-install-head');installHead.append(status,actions);
      const replayNotice=node('div','docfoo-inline-message docfoo-compatibility-notice');replayNotice.id='docfoo-replay-notice';const queryNotice=node('div','docfoo-inline-message docfoo-compatibility-notice');queryNotice.id='docfoo-query-progress-notice';const decisionNotice=node('div','docfoo-inline-message docfoo-compatibility-notice');decisionNotice.id='docfoo-decision-notice';install.append(installHead,bar,error,decisionNotice,replayNotice,queryNotice,this.modelConnection());panel.append(intro,install);
      const scan=node('section','docfoo-section'),scanHeading=node('div','docfoo-heading');scanHeading.append(docfooAnimation('scan'),node('h2','','Scan & Index'),this.help('About scanning and imports','Scan PDFs or images to extract text, figures, and tables, then index the collection automatically. Scanning and indexing use your selected models.\n\nImport a scanned collection ZIP without model calls. Book subfolders stay together; index the collection when ready. The enclosing folder or ZIP filename supplies its name.'));
      scan.id='docfoo-scan-section';scan.append(scanHeading,node('p','docfoo-description','Scan PDFs or images into a collection (one time only). Or import a ZIP of scanned books and index it when ready.'));
      const destination=node('select','input');destination.id='docfoo-scan-collection';destination.setAttribute('aria-label','Save documents in collection');destination.onchange=()=>{this.scanScope=destination.value;};
      const label=node('label','docfoo-field');label.append(node('span','','Save to'),destination);
      const collection=node('button','secondary docfoo-new-collection','+');collection.id='docfoo-new-collection';collection.title='New collection';collection.setAttribute('aria-label','New collection');collection.onclick=()=>this.newCollection();
      const destinationRow=node('div','docfoo-destination-row');destinationRow.append(label,collection);
      const add=node('button','primary docfoo-primary','Add documents…');add.id='docfoo-scan';add.onclick=()=>{if(this.scanScope!==null)void this.action('docfoo:scan',{scope:this.scanScope});};
      const connection=node('button','text-button docfoo-connection-link','Choose models');connection.id='docfoo-scan-connection';connection.onclick=()=>this.focusModels();
      add.title='Scan PDFs or images, then index using your selected models.';
      const feedback=node('div','docfoo-feedback');feedback.id='docfoo-scan-feedback';feedback.setAttribute('role','status');feedback.setAttribute('aria-live','polite');const stop=node('button','secondary','Stop');stop.id='docfoo-stop-work';stop.onclick=()=>void this.action('docfoo:cancel');
      const mode=node('div','docfoo-scan-mode');mode.setAttribute('role','group');mode.setAttribute('aria-label','Document scanning mode');
      for(const [parallel,text] of [[false,'Sequential'],[true,'Parallel']] as const){const button=node('button','',text);button.id=parallel?'docfoo-scan-parallel':'docfoo-scan-sequential';button.type='button';button.onclick=()=>void this.action('docfoo:scan-mode',{parallel});mode.append(button);}
      const modeHint=node('p','docfoo-small docfoo-single-line');modeHint.id='docfoo-scan-mode-hint';
      const options=node('details','docfoo-options');options.id='docfoo-scan-options';const optionsHeading=node('summary','','Scan options'),modeLabel=node('span','docfoo-option-value');modeLabel.id='docfoo-scan-mode-value';optionsHeading.append(modeLabel);const optionsBody=node('div','docfoo-options-body');optionsBody.append(mode,modeHint);options.append(optionsHeading,optionsBody);
      const importCollection=node('button','secondary docfoo-import-button');importCollection.innerHTML=downloadGlyph;importCollection.append(node('span','docfoo-import-label','Import collection…'));importCollection.id='docfoo-import-collection';importCollection.title='Import a collection ZIP without model calls.';importCollection.onclick=()=>void this.importArchive('resource');
      const scanActions=node('div','docfoo-actions');scanActions.append(add,importCollection);const scanWork=node('div','docfoo-work-row');scanWork.append(feedback,stop);
      scan.append(destinationRow,scanActions,connection,options,scanWork);
      const graphSection=node('section','docfoo-section');graphSection.id='docfoo-graph-section';const graphHeading=node('div','docfoo-heading');graphHeading.append(docfooAnimation('docfoo'),node('h2','','Choose a graph'),this.help('About collections and graphs','Use a collection to focus DocFoo’s answers. This selection is shared by @docfoo requests from other bots.\n\nImport one prepared graph ZIP for the whole collection to skip indexing. Source previews and figures need the matching collection and book-folder names.'));graphSection.append(graphHeading,node('p','docfoo-description','Choose which graph DocFoo answers from. Import a ready-made graph (ZIP format) to skip scanning and indexing.'));
      const current=node('span','docfoo-current docfoo-single-line');current.id='docfoo-current';const graph=node('select','input');graph.id='docfoo-graph';graph.setAttribute('aria-label','Knowledge graph to use');graph.onchange=()=>{void this.action('docfoo:graph',{scope:graph.value});};
      const prepare=node('button','primary docfoo-primary','Index collection');prepare.id='docfoo-prepare';prepare.title='Prepare one graph for this whole collection using your answering model.';prepare.onclick=()=>{const scope=this.lastPanel?.data.scope;if(scope!=null)void this.action('docfoo:prepare',{scope});};
      const importGraph=node('button','secondary docfoo-import-button');importGraph.innerHTML=downloadGlyph;importGraph.append(node('span','docfoo-import-label','Import graph…'));importGraph.id='docfoo-import-graph';importGraph.onclick=()=>void this.importArchive('kg');
      const importFeedback=node('div','docfoo-feedback');importFeedback.id='docfoo-graph-feedback';importFeedback.setAttribute('role','status');importFeedback.setAttribute('aria-live','polite');
      const stopImport=node('button','secondary','Stop import');stopImport.id='docfoo-stop-import';stopImport.onclick=()=>void this.action('docfoo:cancel');
      importGraph.title='Import one prepared graph for the whole collection.';
      const helper=node('p','docfoo-small docfoo-single-line');helper.id='docfoo-graph-help';const models=node('button','text-button docfoo-connection-link','Choose an answering model');models.id='docfoo-answer-connection';models.onclick=()=>this.focusModels();const libraryError=node('div','docfoo-inline-message docfoo-error');libraryError.id='docfoo-library-error';libraryError.setAttribute('role','status');
      const graphStatus=node('div','docfoo-collection-status');graphStatus.append(helper,current);const graphActions=node('div','docfoo-actions docfoo-graph-actions');graphActions.append(prepare,importGraph);const graphWork=node('div','docfoo-work-row');graphWork.append(importFeedback,stopImport);graphSection.append(graph,graphStatus,graphActions,models,graphWork,libraryError);panel.append(scan,graphSection);
    }
    const signature=JSON.stringify([data.scope,data.install,data.answerModelKey,data.readerModelKey,data.answerThinking,data.readerThinking,view,this.scanScope,this.actionError,this.importing]);if(signature===this.signature)return;this.signature=signature;
    const panel=this.panel,collections=view?.collections??[],installed=!!view?.installed,busy=!!this.importing||view?.jobs.some(job=>job.status==='running'||job.status==='queued'),install=view?.install,installing=install?.status==='installing';
    const installStatus=panel.querySelector<HTMLElement>('#docfoo-install-status')!;installStatus.textContent=installing?`${install.message}${install.percent===undefined?'':` ${install.percent}%`}`:installed?`Installed${install?.version?` · v${install.version}`:''}`:install?.status==='interrupted'?'Installation interrupted.':install?.status==='cancelled'?'Installation cancelled.':'Not installed';installStatus.title=installStatus.textContent;
    const bar=panel.querySelector<HTMLProgressElement>('#docfoo-install-progress')!;bar.hidden=!installing;if(install?.percent===undefined)bar.removeAttribute('value');else bar.value=install.percent;
    this.inlineNotice(panel.querySelector<HTMLElement>('#docfoo-install-error')!,install?.error||view?.updateError||'');
    let noticeShown:boolean=false;
    for(const [id,missing,label,detail] of [
      ['docfoo-decision-notice',view?.decisionRoutingSupported===false,'Update DocFoo to enable questions.','This version does not support decision-model settings (kg.decision-model/1). Update DocFoo before asking questions. Scanning and indexing remain available. The routing model is in Settings & providers → General → DocFoo decision model.'],
      ['docfoo-replay-notice',view?.replaySupported===false,'Update DocFoo for graph replay.','Install a snapshot-capable DocFoo release for graph replay. Existing answers and saved replays remain available.'],
      ['docfoo-query-progress-notice',view?.queryProgressSupported===false,'Update DocFoo for study progress.','Update DocFoo to a release supporting live study-query stages (kg.query.progress.v1). Chat answer streaming still works.'],
    ] as const){const target=panel.querySelector<HTMLElement>(`#${id}`)!,show:boolean=installed&&missing&&!noticeShown;this.inlineNotice(target,show?detail:'',label);noticeShown ||= show;}
    const update=installed&&(view?.updateAvailable??(!!view?.latestVersion&&!!install?.version&&newerVersion(view.latestVersion,install.version)));
    const button=panel.querySelector<HTMLButtonElement>('#docfoo-install')!;button.hidden=installing||installed&&!!view?.ready&&!update;button.disabled=!!busy;button.textContent=update?`Update to v${view!.latestVersion}`:installed?'Repair document reader':install?.status==='failed'||install?.status==='interrupted'||install?.status==='cancelled'?'Retry installation':'Install DocFoo';panel.querySelector<HTMLElement>('#docfoo-install-cancel')!.hidden=!installing;
    const checkUpdate=panel.querySelector<HTMLButtonElement>('#docfoo-check-update')!;checkUpdate.hidden=!installed||installing||update||!view?.ready;checkUpdate.disabled=!!busy||!!view?.checkingUpdate;checkUpdate.textContent=view?.checkingUpdate?'Checking…':view?.latestVersion&&!noticeShown?'Up to date':'Check updates';checkUpdate.title=view?.latestVersion?`Installed v${install?.version}; latest v${view.latestVersion}`:'Check for DocFoo updates';
    const connection=panel.querySelector<HTMLDetailsElement>('#docfoo-model-connection')!,modelsRequired=installed&&(!view?.answerReady||!view.readerReady);connection.hidden=!installed;
    if(!this.modelDisclosureTouched){if(modelsRequired)connection.open=true;else if(this.modelsRequired)connection.open=false;}this.modelsRequired=modelsRequired;
    this.modelSummary();
    for(const [id,current,vision] of [['docfoo-answer-model',data.answerModelKey,false],['docfoo-reader-model',data.readerModelKey,true]] as const){
      const select=panel.querySelector<HTMLSelectElement>(`#${id}`)!,options=(view?.modelOptions??[]).filter(item=>!vision||item.vision),key=JSON.stringify([current,options]);
      const picker=this.modelPickers.get(id)!;select.disabled=!installed||!options.length;
      if(select.dataset.options!==key){const draft=this.savingModels||select.dataset.saved===(current??'')?select.value:current;picker.setModels(options,options.length?'Choose a connected model…':'Connect a provider in Settings first');picker.setValue(draft&&options.some(item=>item.key===draft)?draft:current??'');select.dataset.saved=current??'';select.dataset.options=key;}else picker.sync();
    }
    this.renderThinking('answer',data,view);this.renderThinking('reader',data,view);
    panel.querySelector<HTMLElement>('#docfoo-thinking-notice')!.hidden=!!view?.readerThinkingSupported;
    for(const id of ['docfoo-scan-section','docfoo-graph-section'])panel.querySelector<HTMLElement>(`#${id}`)!.hidden=!installed;
    if(this.pendingCollection&&collections.some(item=>item.scope===this.scanScope))this.pendingCollection=false;
    if(this.scanScope===null||!this.pendingCollection&&!collections.some(item=>item.scope===this.scanScope))this.scanScope=collections.find(item=>item.scope==='Library')?.scope??collections.find(item=>item.scope)?.scope??collections[0]?.scope??null;
    const destination=panel.querySelector<HTMLSelectElement>('#docfoo-scan-collection')!,graph=panel.querySelector<HTMLSelectElement>('#docfoo-graph')!;
    destination.replaceChildren(new Option('Create a collection to start','\u0000'));destination.options[0]!.disabled=true;graph.replaceChildren(new Option('Choose a graph…','\u0000'));graph.options[0]!.disabled=true;
    for(const item of collections){destination.add(new Option(item.name,item.scope));graph.add(new Option(item.name,item.scope));}
    destination.value=this.scanScope??'\u0000';graph.value=data.scope!==null&&collections.some(item=>item.scope===data.scope)?data.scope:'\u0000';destination.disabled=!installed;graph.disabled=!installed||!collections.length;
    panel.querySelector<HTMLButtonElement>('#docfoo-new-collection')!.disabled=!installed||!!busy;
    for(const [id,kind,label] of [['docfoo-import-collection','resource','Import collection…'],['docfoo-import-graph','kg','Import graph…']] as const){
      const button=panel.querySelector<HTMLButtonElement>(`#${id}`)!;button.disabled=!installed||!!busy;button.querySelector<HTMLElement>('.docfoo-import-label')!.textContent=this.importing===kind?'Importing…':label;button.setAttribute('aria-busy',String(this.importing===kind));
    }
    for(const [id,parallel] of [['docfoo-scan-sequential',false],['docfoo-scan-parallel',true]] as const){const button=panel.querySelector<HTMLButtonElement>(`#${id}`)!;button.setAttribute('aria-pressed',String(!!view?.scanParallel===parallel));button.classList.toggle('active',!!view?.scanParallel===parallel);button.disabled=!!busy||parallel&&!view?.parallelSupported;}
    panel.querySelector<HTMLElement>('#docfoo-scan-mode-value')!.textContent=view?.scanParallel?'Parallel':'Sequential';
    panel.querySelector<HTMLElement>('#docfoo-scan-mode-hint')!.textContent=!view?.parallelSupported?'Update DocFoo to enable Parallel.':view.scanParallel?'Up to two files at once.':'One file at a time.';
    panel.querySelector<HTMLButtonElement>('#docfoo-scan')!.disabled=!installed||!view?.ready||!view.readerReady||!view.answerReady||this.scanScope===null||!!busy;
    panel.querySelector<HTMLElement>('#docfoo-scan-connection')!.hidden=!installed||!!view?.readerReady&&!!view.answerReady;
    const chosen=collections.find(item=>item.scope===data.scope),active=!!chosen?.searchable&&!chosen.needsPreparation,needsIndex=!!chosen?.documents&&(!chosen.searchable||chosen.needsPreparation);
    const currentStatus=panel.querySelector<HTMLElement>('#docfoo-current')!;currentStatus.textContent=active?'In use':'Selected';currentStatus.dataset.active=String(active);currentStatus.hidden=data.scope===null;currentStatus.title=data.scope===null?'No collection is active':`Currently selected: ${chosen?.name||data.scope}`;
    const prepare=panel.querySelector<HTMLButtonElement>('#docfoo-prepare')!;prepare.hidden=!installed||!needsIndex;prepare.disabled=!!busy||!view?.answerReady;
    panel.querySelector<HTMLElement>('#docfoo-graph-help')!.textContent=!collections.length?'No collections yet.':!chosen?`${collections.length} collection${collections.length===1?'':'s'} available`:chosen.searchable&&!chosen.needsPreparation&&!chosen.documents?'Graph ready · No source files':`${chosen.documents} document${chosen.documents===1?'':'s'} · ${chosen.searchable&&!chosen.needsPreparation?'Ready':chosen.documents?'Needs indexing':'Empty'}`;
    panel.querySelector<HTMLElement>('#docfoo-answer-connection')!.hidden=!installed||!!view?.answerReady;
    const failedWork=view?.work&&(view.work.status==='failed'||view.work.status==='cancelled')?view.work.message:'';
    this.inlineNotice(panel.querySelector<HTMLElement>('#docfoo-library-error')!,view?.error||(!failedWork?this.actionError:'')||'');
    const work=view?.work,feedback=panel.querySelector<HTMLElement>(work?.importKind==='kg'?'#docfoo-graph-feedback':'#docfoo-scan-feedback')!;
    for(const id of ['docfoo-scan-feedback','docfoo-graph-feedback']){const box=panel.querySelector<HTMLElement>(`#${id}`)!;box.hidden=box!==feedback||!work;box.parentElement!.hidden=box.hidden;box.replaceChildren();}
    feedback.dataset.status=work?.status??'';
    if(work){
      const summary=docfooWorkSummary(work),row=node('div','docfoo-feedback-line');
      if(['failed','cancelled','interrupted'].includes(work.status))this.inlineNotice(row,work.message,summary);
      else row.append(node('span','docfoo-single-line',summary));
      row.title=summary;feedback.append(row);
      if(work.status==='running'||work.status==='queued'){const progress=node('progress'),event=work.progress;
        if(event?.kind==='index'&&event.stage==='Indexing sections'&&event.total){progress.max=event.total;progress.value=event.current??0;}else progress.removeAttribute('value');
        progress.setAttribute('aria-label',work.detail||work.message);feedback.append(progress);}
    }
    const stopWork=panel.querySelector<HTMLElement>('#docfoo-stop-work')!;stopWork.hidden=!work||work.importKind==='kg'||!['running','queued'].includes(work.status);stopWork.textContent=work?.importKind?'Stop import':'Stop';
    panel.querySelector<HTMLElement>('#docfoo-stop-import')!.hidden=work?.importKind!=='kg'||!['running','queued'].includes(work.status);
    const phase=work?`${work.status}:${work.phase}`:'';
    if(phase!==this.workPhase&&work&&work.status!=='done')requestAnimationFrame(()=>{if(feedback.offsetParent)feedback.scrollIntoView({block:'nearest',behavior:'smooth'});});
    this.workPhase=phase;
  }
}
function newerVersion(latest:string,current:string):boolean {const a=latest.split('.').map(Number),b=current.split('.').map(Number);for(let i=0;i<3;i++)if(a[i]!==b[i])return a[i]!>b[i]!;return false;}
const downloadGlyph='<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false"><path d="M10 3h4v7h4l-6 7-6-7h4V3Z"/><path d="M4 14h3v5h10v-5h3v8H4v-8Z"/></svg>';
const folderGlyph='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 9V7a2 2 0 0 0-2-2h-7L9 3H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14l4-10H8L4 21"/></svg>';
const outlineGlyph='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16M12 8h6M12 12h6M12 16h4"/></svg>';
const documentGlyph='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3H5v18h14V8ZM14 3v5h5M8 12h8M8 16h6"/></svg>';
function imageHref(markdown:string):string{return /!\[[^\]]*\]\(\s*(?:<([^>]+)>|([^\s)]+))/.exec(markdown)?.slice(1).find(Boolean)||'';}
