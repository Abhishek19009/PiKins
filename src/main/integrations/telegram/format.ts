import { Marked, type Token, type Tokens } from 'marked';
import type { DocfooFigure } from '../../../shared/docfoo/docfoo.js';

export interface TelegramEntity {
  type:'bold'|'italic'|'strikethrough'|'blockquote'|'code'|'pre'|'text_link';
  offset:number; length:number; url?:string; language?:string;
}
export type TelegramFigure = Pick<DocfooFigure,'path'|'url'|'markdown'>;
export type TelegramAnswerPart = {kind:'text';text:string;entities:TelegramEntity[]} | {kind:'figure';path:string;caption:string};
type Style = Omit<TelegramEntity,'offset'|'length'>;
const decorative=new Set(['bold','italic','strikethrough']);
const decode=(text:string)=>text.replace(/&(?:amp|lt|gt|quot|apos|nbsp|#\d+|#x[\da-f]+);/gi,entity=>{
  const named:Record<string,string>={'&amp;':'&','&lt;':'<','&gt;':'>','&quot;':'"','&apos;':"'",'&nbsp;':'\u00a0'};
  const key=entity.toLowerCase();if(named[key])return named[key];
  const point=key.startsWith('&#x')?parseInt(key.slice(3,-1),16):Number(key.slice(2,-1));
  return point>0&&point<=0x10ffff&&!(point>=0xd800&&point<=0xdfff)?String.fromCodePoint(point):entity;
});
const link=(href:string):string|undefined=>{try{const url=new URL(href);if(['https:','http:'].includes(url.protocol)&&!url.username&&!url.password)return url.href;}catch{}};
const caption=(text:string)=>{let end=Math.min(text.length,1000);if(end<text.length&&/[\uD800-\uDBFF]/.test(text[end-1]!))end--;return text.slice(0,end);};

const parser=new Marked({gfm:true,breaks:false});
parser.use({extensions:[
  {name:'telegramBlockMath',level:'block',start:text=>text.search(/(?:^|\n)[ \t]*(?:\$\$|\\\[)/),tokenizer(text){
    const match=/^(?:\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\])(?:\n|$)/.exec(text);
    if(!match||/^[\d,\s–\u2014-]+$/.test(match[2]??''))return;
    return {type:'telegramBlockMath',raw:match[0],text:match[1]??match[2]};
  }},
  {name:'telegramInlineMath',level:'inline',start:text=>text.search(/\$|\\\(/),tokenizer(text){
    const match=/^(?:\$([^$\n]+?)\$(?!\$)|\\\(([^\n]+?)\\\))/.exec(text);
    return match?{type:'telegramInlineMath',raw:match[0],text:match[1]??match[2]}:undefined;
  }},
]});

export function formattedChunks(text:string,entities:readonly TelegramEntity[],max=3800):Array<{text:string;entities:TelegramEntity[]}> {
  if(!Number.isSafeInteger(max)||max<2||max>4096)throw new Error('Invalid Telegram message size.');
  const result:Array<{text:string;entities:TelegramEntity[]}>=[];
  for(let start=0;start<text.length;){
    let end=Math.min(start+max,text.length);
    if(end<text.length&&/[\uD800-\uDBFF]/.test(text[end-1]!))end--;
    if(end<text.length){const line=text.lastIndexOf('\n',end-1),space=text.lastIndexOf(' ',end-1),boundary=line>=start+max*.6?line:space;if(boundary>=start+max*.6)end=boundary+1;}
    const clipped=entities.flatMap(entity=>{const from=Math.max(start,entity.offset),to=Math.min(end,entity.offset+entity.length);return to>from?[{...entity,offset:from-start,length:to-from}]:[];});
    result.push({text:text.slice(start,end),entities:clipped});start=end;
  }
  return result;
}

class Answer {
  readonly parts:TelegramAnswerPart[]=[];
  private text='';
  private entities:TelegramEntity[]=[];
  private styles:Style[]=[];
  private last=new Map<Style,TelegramEntity>();
  private figures=new Map<string,TelegramFigure>();
  private sent=new Map<string,number>();
  constructor(private evidence?:readonly TelegramFigure[]){
    for(const figure of evidence??[]){
      this.figures.set(figure.path,figure);if(figure.url)this.figures.set(figure.url,figure);
      const href=/!\[[^\]]*\]\(\s*(?:<([^>]+)>|([^\s)]+))/.exec(figure.markdown??'')?.slice(1).find(Boolean);
      if(href)this.figures.set(href,figure);
    }
  }
  private append(text:string):void {
    if(!text)return;const offset=this.text.length;this.text+=text;
    for(const style of this.styles){
      const previous=this.last.get(style);
      if(previous&&previous.offset+previous.length===offset)previous.length+=text.length;
      else{const entity={...style,offset,length:text.length};this.entities.push(entity);this.last.set(style,entity);}
    }
  }
  private styled(style:Style,work:()=>void):void {
    const previous=this.styles;
    this.styles=style.type==='code'||style.type==='pre'?[style]:previous.some(item=>item.type==='code'||item.type==='pre')?previous:
      decorative.has(style.type)?previous.some(item=>item.type===style.type)?previous:[...previous,style]:[...previous.filter(item=>decorative.has(item.type)),style];
    try{work();}finally{this.styles=previous;}
  }
  flush():void {
    const start=this.text.length-this.text.trimStart().length,end=this.text.trimEnd().length;
    if(end>start){
      const entities=this.entities.flatMap(entity=>{const from=Math.max(start,entity.offset),to=Math.min(end,entity.offset+entity.length);return to>from?[{...entity,offset:from-start,length:to-from}]:[];});
      this.parts.push(...formattedChunks(this.text.slice(start,end),entities).map(part=>({kind:'text' as const,...part})));
    }
    this.text='';this.entities=[];this.last.clear();
  }
  private image(token:Tokens.Image):void {
    let figure=this.figures.get(token.href);
    if(!figure)try{figure=this.figures.get(decodeURIComponent(token.href));}catch{}
    const label=decode(token.text).trim()||figure?.path.split('/').at(-1)||'Image';
    if(!figure){
      const url=this.evidence===undefined?link(token.href):undefined;
      if(url)this.styled({type:'text_link',url},()=>this.append(`[Image: ${label}]`));else this.append(`[${this.evidence===undefined?'Image':'Figure unavailable'}: ${label}]`);
      return;
    }
    const previous=this.sent.get(figure.path);
    if(previous){this.append(`[Figure ${previous}]`);return;}
    const index=this.sent.size+1;this.sent.set(figure.path,index);this.flush();
    this.parts.push({kind:'figure',path:figure.path,caption:caption(`Figure ${index} · ${label}`)});
  }
  private inline(tokens:readonly Token[],depth=0):void {
    if(depth>64){this.append(tokens.map(token=>token.raw).join(''));return;}
    for(const token of tokens)switch(token.type){
      case 'strong':case 'em':case 'del':this.styled({type:token.type==='strong'?'bold':token.type==='em'?'italic':'strikethrough'},()=>this.inline(token.tokens??[],depth+1));break;
      case 'codespan':this.styled({type:'code'},()=>this.append(String(token.text)));break;
      case 'telegramInlineMath':this.styled({type:'code'},()=>this.append(String(token.text)));break;
      case 'link':{const url=link(String(token.href));if(url)this.styled({type:'text_link',url},()=>this.inline(token.tokens??[],depth+1));else this.inline(token.tokens??[],depth+1);break;}
      case 'image':this.image(token as Tokens.Image);break;
      case 'br':this.append('\n');break;
      case 'checkbox':this.append(token.checked?'[x] ':'[ ] ');break;
      case 'text':if(token.tokens)this.inline(token.tokens,depth+1);else this.append(decode(String(token.text)));break;
      case 'escape':this.append(String(token.text));break;
      default:this.append(decode(String('text' in token?token.text:token.raw)));
    }
  }
  private plain(tokens:readonly Token[],depth=0):string {
    if(depth>64)return tokens.map(token=>token.raw).join('');
    return tokens.map(token=>token.type==='br'?' ':'tokens' in token&&token.tokens?this.plain(token.tokens,depth+1):decode(String('text' in token?token.text:token.raw))).join('');
  }
  blocks(tokens:readonly Token[],level=0,compact=false,depth=0):void {
    if(depth>64){this.append(tokens.map(token=>token.raw).join(''));return;}
    for(const token of tokens)switch(token.type){
      case 'space':if(!this.text.endsWith('\n'))this.append('\n');break;
      case 'def':break;
      case 'heading':this.styled({type:'bold'},()=>this.inline(token.tokens??[]));this.append('\n\n');break;
      case 'paragraph':case 'text':this.inline(token.tokens??[token]);this.append(compact?'\n':'\n\n');break;
      case 'hr':this.append('\n---\n\n');break;
      case 'blockquote':this.styled({type:'blockquote'},()=>this.blocks(token.tokens??[],level,compact,depth+1));break;
      case 'code':{const language=String(token.lang??'').split(/\s/)[0]!,valid=/^[\w+#.-]{1,40}$/.test(language);this.styled({type:'pre',...(valid?{language}:{})},()=>this.append(String(token.text)));this.append('\n\n');break;}
      case 'telegramBlockMath':this.styled({type:'pre'},()=>this.append(String(token.text).trim()));this.append('\n\n');break;
      case 'list':{
        const list=token as Tokens.List;
        list.items.forEach((item,index)=>{this.append('  '.repeat(Math.min(level,20))+(list.ordered?`${Number(list.start)+index}. `:'• '));this.blocks(item.tokens,level+1,true,depth+1);if(!this.text.endsWith('\n'))this.append('\n');});
        if(!compact)this.append('\n');break;
      }
      case 'table':{
        const table=token as Tokens.Table,rows=[table.header,...table.rows].map(row=>row.map(cell=>this.plain(cell.tokens))),widths=table.header.map((_,index)=>Math.min(80,rows.reduce((width,row)=>Math.max(width,row[index]?.length??0),0)));
        const lines=rows.map(row=>row.map((cell,index)=>cell.padEnd(widths[index]??0)).join(' | '));lines.splice(1,0,widths.map(width=>'─'.repeat(width)).join('─┼─'));
        this.styled({type:'pre'},()=>this.append(lines.join('\n')));this.append('\n\n');break;
      }
      case 'html':this.append(String(token.text));this.append('\n\n');break;
      default:this.inline([token]);
    }
  }
}

export function telegramAnswer(markdown:string,figures?:readonly TelegramFigure[]):TelegramAnswerPart[] {
  const answer=new Answer(figures);
  try{answer.blocks(parser.lexer(markdown));answer.flush();}
  catch{return formattedChunks(markdown||'No response.',[]).map(part=>({kind:'text',...part}));}
  return answer.parts.length?answer.parts:[{kind:'text',text:'No response.',entities:[]}];
}
