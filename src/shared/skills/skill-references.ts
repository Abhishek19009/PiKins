import { splitBrowserCommentContext } from '../browser/browser-comment-context.js';

export interface SkillReference {name:string;start:number;end:number;}
function codeRanges(text:string):Array<[number,number]> {
  const result:Array<[number,number]>=[];
  const comments=splitBrowserCommentContext(text);
  if(comments.context&&comments.text.startsWith('Comments on ')){
    const start=text.startsWith('<pikins-page-comments>')?text.length-comments.text.length:0;
    const end=comments.text.indexOf('\n');
    result.push([start,start+(end<0?comments.text.length:end)]);
  }
  const regex=/(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\n\1[^\n]*(?:\n|$)|$)|(`+)[^\n]*?(?:\2|$)/g;
  for(const pattern of [regex,/^([ \t]{4,}|\t)[^\n]+/gm,/!?(?:\[[^\]\n]*\])\([^\n]*?\)/g,/<([a-z][a-z0-9_-]*)\b[^>]*>[\s\S]*?<\/\1\s*>|<!--[\s\S]*?-->|<[^>\n]+>/gi])for(const match of text.matchAll(pattern))result.push([match.index!,match.index!+match[0].length]);return result;
}
export function skillReferences(text:string):SkillReference[] {
  const blocked=codeRanges(text),result:SkillReference[]=[];
  for(const match of text.matchAll(/(^|[\s([{,;:])#([a-z0-9]+(?:-[a-z0-9]+)*)(?![\w-])/g)){
    const start=match.index!+match[1]!.length,end=start+match[2]!.length+1;
    if(blocked.some(([a,b])=>start>=a&&start<b))continue;
    result.push({name:match[2]!,start,end});
  }return result;
}
export function skillQuery(text:string,caret:number):{start:number;end:number;query:string}|null {
  if(codeRanges(text).some(([a,b])=>caret>a&&caret<=b))return null;
  const prefix=text.slice(0,caret),match=/(^|[\s([{,;:])#([a-z0-9-]*)$/.exec(prefix);if(!match)return null;
  const start=prefix.length-match[2]!.length-1;return {start,end:caret,query:match[2]!};
}
const START='<pikins-skills>\n',END='\n</pikins-skills>\n\n';
export function withSkillContext(text:string,skills:readonly {name:string;body:string}[]):string {
  if(!skills.length)return text;
  return START+skills.map(skill=>`<skill name="${skill.name}">\n${skill.body.replace(/<\/pikins-skills>/g,'&lt;/pikins-skills&gt;')}\n</skill>`).join('\n')+END+text;
}
export function originalSkillQuery(text:string):string {const at=text.startsWith(START)?text.indexOf(END): -1;return at<0?text:text.slice(at+END.length);}
