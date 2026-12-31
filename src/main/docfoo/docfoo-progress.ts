import type { DocfooProgress } from '../../shared/docfoo/docfoo.js';

export function docfooProgress(line:string, previous?:DocfooProgress):DocfooProgress|undefined {
  const text=line.trim(),prefix=/^\[(?!\d+\/\d+\])(.+?)\]\s+/.exec(text),document=prefix?.[1];
  const result=parseProgress(prefix?text.slice(prefix[0].length).trim():text,document===previous?.document?previous:undefined);
  return result?{...result,...(document?{document}:{})}:undefined;
}
function parseProgress(text:string,previous?:DocfooProgress):DocfooProgress|undefined {
  let match:RegExpExecArray|null;
  if((match=/^scan:\s+(\d+) page\(s\),\s+(\d+) cached/.exec(text)))return {kind:'scan',stage:'Starting scan',total:Number(match[1]),cached:Number(match[2])};
  if((match=/^rendered (\d+)\/(\d+)/.exec(text)))return {kind:'scan',stage:'Rendering',current:Number(match[1]),total:Number(match[2])};
  if((match=/^layout p(\d+):\s+(\d+) regions,\s+(\d+) figures/.exec(text)))return {...scan(previous),kind:'scan',stage:'Detecting text and figures',current:Number(match[1]),regions:Number(match[2]),figures:Number(match[3])};
  if((match=/^OCR batch pages (\d+)-(\d+)/.exec(text)))return {...scan(previous),kind:'scan',stage:'Reading text',current:Number(match[1]),through:Number(match[2])};
  if((match=/^p(\d+) OCR ok \((\d+) chars\)/.exec(text)))return {...scan(previous),kind:'scan',stage:'Text extracted',current:Number(match[1]),through:undefined,characters:Number(match[2])};
  if((match=/^analyzing p(\d+):\s+(\d+) asset\(s\)/.exec(text)))return {...scan(previous),kind:'scan',stage:'Analyzing figures and tables',current:Number(match[1]),through:undefined,figures:Number(match[2])};
  if(text==='assembling…'||text==='assembling...')return {...scan(previous),kind:'scan',stage:'Saving scanned document',current:undefined,through:undefined};
  if((match=/^indexing (\d+) document\(s\),\s+(\d+) section\(s\)/.exec(text)))return {kind:'index',stage:'Indexing knowledge graph',documents:Number(match[1]),total:Number(match[2]),current:0};
  if((match=/^sync:\s+\+(\d+) ~(\d+) -(\d+) =(\d+)/.exec(text)))return {...index(previous),kind:'index',stage:'Syncing documents',added:Number(match[1]),changed:Number(match[2]),removed:Number(match[3]),unchanged:Number(match[4])};
  if((match=/^\[(\d+)\/(\d+)\] (.+?) \u2014 (\d+) entities, (\d+) relations/.exec(text)))return {...index(previous),kind:'index',stage:'Indexing sections',current:Number(match[1]),total:Number(match[2]),title:match[3],entities:Number(match[4]),relations:Number(match[5])};
  if(previous?.kind==='index'&&/^(?:indexing|everything|grouping|measuring|building|resolving|merging|saving|writing|finalizing|extracting|community|communities|summarizing|clustering|computing|done)\b/i.test(text))return {...previous,stage:text};
  return;
}
function scan(previous?:DocfooProgress):Partial<DocfooProgress>{return previous?.kind==='scan'?previous:{};}
function index(previous?:DocfooProgress):Partial<DocfooProgress>{return previous?.kind==='index'?previous:{};}
export function docfooProgressText(value:DocfooProgress):string {
  const unit=value.kind==='scan'?'page':'section',range=value.current===undefined?'':`${unit} ${value.current}${value.through&&value.through!==value.current?`–${value.through}`:''}${value.total===undefined?'':` of ${value.total}`}`;
  const details=value.kind==='scan'?[
    value.regions===undefined?'':`${value.regions} regions`,value.figures===undefined?'':`${value.figures} figures / tables`,value.characters===undefined?'':`${value.characters.toLocaleString()} characters`,
  ]:[value.title??'',value.entities===undefined?'':`${value.entities} entities`,value.relations===undefined?'':`${value.relations} relations`];
  return [value.document??'',value.stage,range,...details].filter(Boolean).join(' · ');
}
