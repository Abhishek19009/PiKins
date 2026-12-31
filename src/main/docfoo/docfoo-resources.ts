import { readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { Marked } from 'marked';
import { docfooScope, type DocfooDocument, type DocfooFigure } from '../../shared/docfoo/docfoo.js';
import { imageFormat } from '../media/media-format.js';

export function docfooResource(library:string,relative:string):string {
  const rel=docfooScope(relative);
  if(!rel)throw new Error('Resource file required.');
  const root=realpathSync(path.join(library,'resources')),absolute=realpathSync(path.join(root,...rel.split('/'))),inside=path.relative(root,absolute);
  if(!inside||inside.startsWith(`..${path.sep}`)||inside==='..'||path.isAbsolute(inside)||!statSync(absolute).isFile())throw new Error('DocFoo resource is outside the selected library.');
  return absolute;
}

export function docfooMarkdownReferences(markdown:string):Array<{kind:'image'|'link';href:string;raw:string}> {
  const parser=new Marked({gfm:true}),references:Array<{kind:'image'|'link';href:string;raw:string}>=[];
  parser.walkTokens(parser.lexer(markdown),token=>{
    if(token.type==='image'||token.type==='link')references.push({kind:token.type,href:token.href,raw:token.raw});
  });
  return references;
}

export function resolveDocfooReference(library:string,file:string,href:string):{path:string;fragment?:string} {
  if(!href||href.length>2000)throw new Error('Invalid DocFoo document link.');
  const hash=href.indexOf('#'),fragment=hash<0?undefined:decodeURIComponent(href.slice(hash+1));
  const relative=decodeURIComponent(hash<0?href:href.slice(0,hash));
  if(/[:\\\x00-\x1f\x7f?]/.test(relative)||relative.startsWith('/'))throw new Error('Use a relative link within this DocFoo library.');
  const candidate=relative?path.posix.normalize(path.posix.join(path.posix.dirname(file),relative)):file;
  for(const target of [...new Set([candidate,relative])]){
    try{docfooResource(library,target);return {path:target,fragment};}catch{}
  }
  throw new Error('Linked file is missing or outside this DocFoo library.');
}

export function readDocfooDocument(library:string,rel:string):DocfooDocument {
  if(!/\.(md|markdown)$/i.test(rel))throw new Error('Choose a scanned Markdown document.');
  const file=docfooResource(library,rel);if(statSync(file).size>2*1024*1024)throw new Error('Source Markdown exceeds the 2 MB viewer limit.');
  const markdown=readFileSync(file,'utf8'),figures:DocfooFigure[]=[];
  for(const ref of docfooMarkdownReferences(markdown)){
    if(ref.kind!=='image')continue;
    try{const target=resolveDocfooReference(library,rel,ref.href);figures.push({path:target.path,href:ref.href,markdown:ref.raw});}catch{}
  }
  return {file:rel,markdown,figures};
}

export function readDocfooImage(library:string,rel:string):{data:string;mimeType:string} {
  const file=docfooResource(library,rel);if(statSync(file).size>10*1024*1024)throw new Error('Figure exceeds 10 MB.');
  const bytes=readFileSync(file);
  if(/\.svg$/i.test(rel)){
    const text=bytes.toString('utf8');
    const root=/^\uFEFF?\s*(?:<\?xml\s[^?]*\?>\s*)?(?:<!--[\s\S]*?-->\s*)*<svg\b([^>]*?)(?:\/?>)/.exec(text);
    if(!root||/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(text)||!(/\bxmlns\s*=\s*(["'])http:\/\/www\.w3\.org\/2000\/svg\1/.test(root[1]!)))throw new Error('Choose a valid SVG image without DTD or entity declarations.');
    return {data:bytes.toString('base64'),mimeType:'image/svg+xml'};
  }
  return {data:bytes.toString('base64'),mimeType:imageFormat(bytes).mimeType};
}
