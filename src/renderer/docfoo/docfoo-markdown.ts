import type { MarkedExtension } from 'marked';

export function docfooHeadingIds(labels:readonly string[]):string[] {
  const used=new Set<string>();
  return labels.map(label=>{
    const base=label.trim().toLowerCase().replace(/[^\p{L}\p{N}\p{M}_\-\s]/gu,'').replace(/\s/g,'-')||'section';
    let id=base,index=0;while(used.has(id))id=`${base}-${++index}`;
    used.add(id);return id;
  });
}

function mathBody(value:string,escaped:boolean,display:boolean):string {
  const escapedBody=/\\[{}_<>]|\\\\[A-Za-z]/.test(value),nativeCommand=/(?<!\\)\\[A-Za-z]/.test(value);
  if(escaped&&escapedBody&&!nativeCommand)value=value.replace(/\\([\\`*_{}\[\]<>#!|])/g,'$1');
  if(display){
    const nested=/^\s*\\\(([\s\S]+?)\\\)(\s*(?:\\tag\*?\{[^{}]*\}\s*)?)$/.exec(value);
    if(nested&&!/\\[()]/.test(nested[1]!))value=(nested[1]!+nested[2]!).trim();
  }
  return value;
}

export function docfooMath(render:(value:string,display:boolean)=>string):MarkedExtension {
  return {extensions:[
    {name:'docfooBlockMath',level:'block',start:text=>text.search(/(?:^|\n)[ \t]*(?:\$\$|\\{1,2}\[(?![\d,\s–\u2014-]+\\{1,2}\]))/),tokenizer(text){
      const match=/^(?:\$\$([\s\S]+?)\$\$|(\\{1,2})\[([\s\S]+?)\2\])[ \t]*(?:\n|$)/.exec(text);
      if(!match||/^[\d,\s–\u2014-]+$/.test(match[3]??''))return;
      return {type:'docfooBlockMath',raw:match[0],math:mathBody((match[1]??match[3])!,match[2]?.length===2,true)};
    },renderer:token=>render(String(token.math),true)+'\n'},
    {name:'docfooInlineMath',level:'inline',start:text=>text.search(/\$|\\{1,2}\(/),tokenizer(text){
      const match=/^(?:\$([^$\n]+?)\$(?!\$)|(\\{1,2})\(((?:[^\n]|\n(?![ \t]*\n))+?)\2\))/.exec(text);
      return match?{type:'docfooInlineMath',raw:match[0],math:mathBody((match[1]??match[3])!,match[2]?.length===2,false)}:undefined;
    },renderer:token=>render(String(token.math),false)}
  ]};
}

export function texText(source:string):{raw:string;body:string;tag:'strong'|'em'|'u'|'code'|'span'}|undefined {
  const head=/^\\{1,2}(textbf|textit|emph|underline|texttt|textrm|textnormal|text)(?:\\)?\{/.exec(source);
  if(!head)return;let depth=1,cursor=head[0].length,body='';
  for(;cursor<source.length&&cursor<50000;cursor++){
    const escaped=source[cursor]==='\\'&&/^[{}]$/.test(source[cursor+1]??''),char=escaped?source[++cursor]!:source[cursor]!;
    if(char==='{')depth++;if(char==='}')depth--;
    if(depth===0){const command=head[1];return {raw:source.slice(0,cursor+1),body,tag:command==='textbf'?'strong':command==='textit'||command==='emph'?'em':command==='underline'?'u':command==='texttt'?'code':'span'};}
    body+=char;
  }
}

export function sourceRanges(content:string,tokens:readonly {raw:string}[]):Array<{start:number;end:number}> {
  let cursor=0,line=1;
  return tokens.map(token=>{
    const offset=content.indexOf(token.raw,cursor),startOffset=offset<0?cursor:offset;
    line+=(content.slice(cursor,startOffset).match(/\n/g)??[]).length;
    const start=line,end=start+(token.raw.replace(/\n+$/,'').match(/\n/g)??[]).length;
    line+=(token.raw.match(/\n/g)??[]).length;cursor=startOffset+token.raw.length;
    return {start,end};
  });
}
