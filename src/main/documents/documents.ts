import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mainRuntimeUrl } from '../runtime-paths.js';
import { Type } from 'typebox';
import { defineTool, type ToolDefinition } from '@earendil-works/pi-coding-agent';
import type { Bot } from '../../shared/contracts/ipc.js';
import type { ChatFile } from '../../shared/media/chat-files.js';
import { attachmentName, ATTACHMENT_MAX_COUNT, ATTACHMENT_TOTAL_MAX_BYTES, attachmentMaxBytes, imageAttachment } from '../../shared/media/attachments.js';
import { DOCUMENT_PACKAGES, type DocumentText } from '../../shared/documents/documents.js';
import type { Approvals } from '../security/approvals.js';
import type { ChatFiles } from '../media/chat-files.js';
import { textFile } from '../media/chat-files.js';
import type { Media } from '../media/media.js';
import { PythonRuntime, pythonAssetPath } from '../runtime/python-runtime.js';
import { scopedPath } from '../workspace/workspace.js';
import { packageSpecifications } from '../integrations/marimo/marimo.js';
import { redactSecrets } from '../security/redact.js';
import type { ChatImage } from '../../shared/media/media.js';
import { PdfOcr, PDF_OCR_MAX_PAGES, emptyOcrUsage, type PdfOcrConnection, type PdfOcrPage } from './pdf-ocr.js';
import { canonicalDataRoot, dataDirectory, assertDataDirectory, type DataRoot } from '../app/app-data-path.js';

const helper = pythonAssetPath(fileURLToPath(new URL('./python/documents.py',mainRuntimeUrl)));
const reply = (value: unknown) => ({content:[{type:'text' as const,text:typeof value === 'string' ? value : JSON.stringify(value,null,2)}],details:{}});
const safeName = (name: string) => { if (!name || attachmentName(name) !== name || name.includes('/') || name.includes('\\')) throw new Error('Use a plain output filename, without paths.'); return name; };

export class Documents {
  private ready = false;
  private lifetime = new AbortController();
  private setup?: Promise<void>;
  private operations = new Set<Promise<unknown>>();
  private readonly ocr = new PdfOcr();
  readonly scratch: string;
  private readonly dataRoot: string;
  constructor(readonly python: PythonRuntime, private files: ChatFiles, private media: Media, dataRoot: DataRoot) {
    this.dataRoot = canonicalDataRoot(dataRoot);
    this.scratch = dataDirectory(this.dataRoot,'python','document-jobs');
    for (const item of readdirSync(this.scratch)) if (/^job-[a-zA-Z0-9]+$/.test(item)) rmSync(path.join(this.scratch,item),{recursive:true,force:true});
  }
  get busy(): boolean { return !!this.setup || this.operations.size > 0; }
  async ensureReady(confirm: (signal?: AbortSignal) => Promise<boolean>, signal?: AbortSignal): Promise<void> {
    this.lifetime.signal.throwIfAborted(); signal?.throwIfAborted();
    if (this.ready && existsSync(this.python.executable)) return;
    if (!this.setup) {
      const combined = signal ? AbortSignal.any([signal,this.lifetime.signal]) : this.lifetime.signal;
      const pending = (async () => {
        if (await this.python.hasDocuments(combined)) { combined.throwIfAborted(); this.ready = true; return; }
        if (!await confirm(combined)) throw new Error('Document Python setup was declined. Retry by reading or processing a document.');
        combined.throwIfAborted(); await this.python.installDocuments(combined,() => {}); combined.throwIfAborted(); this.ready = true;
      })();
      this.setup = pending; void pending.finally(() => { if (this.setup === pending) this.setup = undefined; }).catch(() => {});
    }
    const pending = this.setup;
    if (signal) await new Promise<void>((resolve,reject)=>{
      const abort=()=>{signal.removeEventListener('abort',abort);reject(new Error('Document setup cancelled.'));};
      signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();
      void pending.then(()=>{signal.removeEventListener('abort',abort);resolve();},error=>{signal.removeEventListener('abort',abort);reject(error);});
    }); else await pending;
    signal?.throwIfAborted(); this.lifetime.signal.throwIfAborted();
  }
  private consent(bot: Bot, approvals: Approvals, signal?: AbortSignal): (setupSignal?: AbortSignal) => Promise<boolean> {
    return setupSignal => approvals.request(bot.id,'document_install_packages',`Set up PDF, PowerPoint, Word and Excel processing in the universal PiKins Python environment. Downloads ${DOCUMENT_PACKAGES.join(', ')} from PyPI. Uses the same venv as Marimo, without enabling Marimo or changing its pinned version.`,setupSignal ? signal ? AbortSignal.any([signal,setupSignal]) : setupSignal : signal);
  }
  private async job<T>(operation: (directory: string, signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
    const combined = signal ? AbortSignal.any([signal,this.lifetime.signal]) : this.lifetime.signal; combined.throwIfAborted();
    assertDataDirectory(this.dataRoot, this.scratch);
    const directory = mkdtempSync(path.join(this.scratch,'job-'));
    const pending = operation(directory,combined); this.operations.add(pending);
    try { return await pending; } finally { this.operations.delete(pending); rmSync(directory,{recursive:true,force:true}); }
  }
  async extract(botId: string, ref: ChatFile, offset = 0, limit = 20000, signal?: AbortSignal): Promise<DocumentText> {
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > 2_000_000 || !Number.isSafeInteger(limit) || limit < 1 || limit > 50000) throw new Error('Choose offset 0–2,000,000 and limit 1–50,000 characters.');
    const bytes = this.files.read(botId,ref);
    if (ref.kind === 'text') { const full = Array.from(textFile(bytes)), text = full.slice(offset,offset+limit).join(''),end=offset+Array.from(text).length; return {text,totalCharacters:full.length,nextOffset:end<full.length?end:null,warnings:[]}; }
    return this.job(async (directory,combined) => {
      const input = path.join(directory,ref.name), resultFile = path.join(directory,'result.json'); writeFileSync(input,bytes,{mode:0o600,flag:'wx'});
      const result = await this.python.run(['-I',helper,'read',input,ref.kind,resultFile,String(offset),String(limit)],{signal:combined,timeoutMs:120000});
      if (result.code !== 0) throw new Error(`Document reading failed: ${result.output.slice(-3000)}`);
      if (!existsSync(resultFile) || lstatSync(resultFile).size > 500000) throw new Error('Invalid document extraction result.');
      const value = JSON.parse(readFileSync(resultFile,'utf8')) as DocumentText;
      if (typeof value.text !== 'string' || Array.from(value.text).length > limit || !Number.isSafeInteger(value.totalCharacters) || !Array.isArray(value.warnings) || value.warnings.some(v=>typeof v!=='string') || value.nextOffset !== null && (!Number.isSafeInteger(value.nextOffset) || value.nextOffset <= offset)) throw new Error('Invalid document extraction result.');
      return value;
    },signal);
  }
  private validatePages(pages: number[], max: number): number[] {
    if (!Array.isArray(pages) || !pages.length || pages.length > max || pages.some(p=>!Number.isSafeInteger(p)||p<1) || new Set(pages).size !== pages.length) throw new Error(`Choose 1–${max} unique one-based PDF pages.`);
    return [...pages];
  }
  private async renderPages(directory: string, input: string, pages: number[], signal: AbortSignal): Promise<{files:string[];totalPages:number}> {
    this.validatePages(pages,8);signal.throwIfAborted();
    const resultFile=path.join(directory,'result.json');
    const result=await this.python.run(['-I',helper,'render',input,'pdf',resultFile,JSON.stringify(pages)],{signal,timeoutMs:120000});
    signal.throwIfAborted();if(result.code!==0)throw new Error(result.output.slice(-3000));
    if(!existsSync(resultFile)||lstatSync(resultFile).isSymbolicLink()||lstatSync(resultFile).size>16000)throw new Error('Invalid PDF rendering result.');
    const value=JSON.parse(readFileSync(resultFile,'utf8')) as {files:string[];totalPages:number};
    if(!Array.isArray(value.files)||value.files.length!==pages.length||value.files.some((name,index)=>name!==`page-${pages[index]}.png`)||!Number.isSafeInteger(value.totalPages)||value.totalPages<Math.max(...pages))throw new Error('Invalid PDF page images.');
    return value;
  }
  private pageBytes(directory: string, name: string): Buffer {
    const file=path.join(directory,name),stat=lstatSync(file);
    if(stat.isSymbolicLink()||!stat.isFile()||stat.size>10_000_000)throw new Error('PDF image exceeds limits or is not a regular file.');
    return readFileSync(file);
  }
  tools(bot: Bot, approvals: Approvals, available: () => readonly ChatFile[], ocrConnection?: () => PdfOcrConnection): ToolDefinition[] {
    const get = (id: string) => this.files.get(bot.id,id,available());
    const guarded = (execute: (...args: any[]) => Promise<any>) => async (...args: any[]) => { try { return await execute(...args); } catch (error) { return {...reply(redactSecrets(error instanceof Error ? error.message : String(error))),isError:true}; } };
    return [
      defineTool({name:'list_attachments',label:'Files in this chat',description:'List original attachments and generated files in your own current conversation. References are bot-scoped, not arbitrary filesystem access. Use read_attachment to inspect them when needed for the user’s task.',parameters:Type.Object({}),execute:guarded(async()=>reply(available()))}),
      defineTool({name:'read_attachment',label:'Read attached file',description:'Read a file ID from this bot’s current chat. Text files are decoded directly; PDF/PPTX/DOCX/XLSX are extracted on demand using the universal Python environment (first setup asks for consent). Results are paginated by character offset; follow nextOffset. Does not execute code, macros, formulas or links. Use this first for native PDF text unless the user explicitly requests OCR. If native text is sufficient, do not OCR it unnecessarily. For scanned text, prefer ocr_pdf_pages over render_pdf_pages; render pages only when the task needs direct visual inspection of charts, diagrams or layout.',parameters:Type.Object({id:Type.String(),offset:Type.Optional(Type.Integer({minimum:0,maximum:2_000_000})),limit:Type.Optional(Type.Integer({minimum:1,maximum:50000}))}),execute:guarded(async(_id,p,signal)=>{const ref=get(p.id);if(ref.kind!=='text')await this.ensureReady(this.consent(bot,approvals,signal),signal);get(p.id);return reply({file:ref,...await this.extract(bot.id,ref,p.offset,p.limit,signal)});})}),
      defineTool({name:'ocr_pdf_pages',label:'Transcribe PDF pages',description:'OCR 1–32 unique one-based PDF pages using isolated, tool-free calls to YOUR current model, at most four in parallel app-wide. Use when native PDF text is missing/incomplete or the user explicitly requests OCR. Prefer this over render_pdf_pages for text transcription; do not OCR PDFs unnecessarily when read_attachment already extracts sufficient text. Each call sees one page image and returns only transcription; your chat receives page-labelled text, never page images. Transcription is returned to your context only; the user cannot see it unless you present it or create a downloadable file. Requires your model to support image input; never switches models/providers. Uses the lowest thinking level supported by Pi model metadata (Off when supported), independently of your main chat’s thinking setting. Additional model calls incur usage/cost. No workspace, Python execution grant, temporary bots or sessions. Results report per-page failures/truncation; do not claim those pages were fully read. OCR is not chart/diagram interpretation. For larger PDFs, process remaining pages in subsequent batches.',parameters:Type.Object({id:Type.String(),pages:Type.Array(Type.Integer({minimum:1}),{minItems:1,maxItems:PDF_OCR_MAX_PAGES,uniqueItems:true})}),execute:async(_id,p,signal)=>{
        const usage=emptyOcrUsage();
        try {
          const pages=this.validatePages(p.pages,PDF_OCR_MAX_PAGES).sort((a,b)=>a-b),ref=get(p.id);
          if(ref.kind!=='pdf')throw new Error('Choose a PDF file.');
          if(!ocrConnection)throw new Error('The current model is not available for PDF OCR.');
          const connection=ocrConnection();
          if(!connection.model.input.includes('image'))throw new Error('Your current model does not support image input. Select a vision-capable model to OCR this PDF; no fallback model was used.');
          const deadline=AbortSignal.any([...(signal?[signal]:[]),this.lifetime.signal,AbortSignal.timeout(600000)]);
          await this.ensureReady(this.consent(bot,approvals,deadline),deadline);get(p.id);
          return await this.job(async(directory,combined)=>{
            const input=path.join(directory,'input.pdf');writeFileSync(input,this.files.read(bot.id,ref),{mode:0o600});
            const results:PdfOcrPage[]=[];let totalPages=0;
            for(let offset=0;offset<pages.length;offset+=8){
              get(p.id);const batch=pages.slice(offset,offset+8),rendered=await this.renderPages(directory,input,batch,combined);totalPages=rendered.totalPages;
              const settled=await Promise.allSettled(batch.map((page,index)=>this.ocr.transcribe(connection,page,()=>{get(p.id);return this.pageBytes(directory,rendered.files[index]!).toString('base64');},combined,usage)));
              combined.throwIfAborted();get(p.id);
              results.push(...settled.map((result,index)=>result.status==='fulfilled'?result.value:{page:batch[index]!,text:'',status:'error' as const,error:redactSecrets(String(result.reason)).slice(0,2000)}));
              for(const name of rendered.files)rmSync(path.join(directory,name),{force:true});
            }
            return {...reply({file:ref,totalPages,pages:results,warnings:['Vision-based OCR can misread text; [illegible] marks uncertainty. This is transcription, not visual analysis.']}),details:{ocrModel:`${connection.model.provider}/${connection.model.id}`,completedPages:results.filter(r=>r.status==='ok').map(r=>r.page)},usage,...(results.every(r=>r.status==='error')?{isError:true}:{})};
          },deadline);
        } catch(error) {return {...reply(redactSecrets(error instanceof Error?error.message:String(error))),usage,isError:true};}
      }}),
      defineTool({name:'render_pdf_pages',label:'Read PDF page images',description:'Render 1–8 unique one-based pages of an attached/generated PDF for visual inspection of charts, diagrams or layout by a vision-capable model, and share page images in this chat. Images enter your context. For scanned text transcription, prefer ocr_pdf_pages to keep page images out of your context. Do not render every page just to read text; use this tool only when the task requires visual inspection. Uses the universal Python environment; no dedicated OCR engine. Never claim scanned text was read if your model cannot view images.',parameters:Type.Object({id:Type.String(),pages:Type.Array(Type.Integer({minimum:1}),{minItems:1,maxItems:8,uniqueItems:true})}),execute:guarded(async(_id,p,signal)=>{
        this.validatePages(p.pages,8);const ref=get(p.id);if(ref.kind!=='pdf')throw new Error('Choose a PDF file.');await this.ensureReady(this.consent(bot,approvals,signal),signal);get(p.id);
        return this.job(async(directory,combined)=>{
          const input=path.join(directory,'input.pdf');writeFileSync(input,this.files.read(bot.id,ref),{mode:0o600});
          const value=await this.renderPages(directory,input,p.pages,combined);
          const images:ChatImage[]=[],content:Array<{type:'image';data:string;mimeType:string}>=[];
          try{for(const name of value.files){combined.throwIfAborted();const bytes=this.pageBytes(directory,name),image=await this.media.put(bytes,`${ref.name} · ${name}`,{},false,combined);this.media.trackDraft([image]);images.push(image);content.push({type:'image',data:bytes.toString('base64'),mimeType:image.mimeType});}combined.throwIfAborted();for(const image of images)this.media.retain(image);return {content:[...reply({file:ref,pages:p.pages,totalPages:value.totalPages}).content,...content],details:{chatImages:images}};}catch(error){this.media.releaseDraft(images);throw error;}
        },signal);
      })}),
      defineTool({name:'document_execute',label:'Create or edit documents with Python',description:'Run bot-written Python in the ONE universal PiKins venv, with explicit Allow once or revocable consent for THIS bot until app exit. Arbitrary filesystem/network access: NOT a sandbox. No shell tool; do not conceal package installs or other unrelated actions in code. INPUTS maps supplied file IDs to disposable input copies; OUTPUT_DIR is a temporary output folder. Declare plain output filenames and write them in OUTPUT_DIR; validated PDFs/PPTX/DOCX/XLSX/text/images are published as downloadable chat cards. Attached originals are not overwritten. Full code is shown for consent. No workspace required. Use pypdf/reportlab for PDF, python-docx for DOCX, python-pptx for PPTX, and openpyxl for XLSX; no skill installation is required. Reopen outputs to validate content; Python checks do not guarantee Office visual fidelity or formula recalculation. Never auto-retry execution with an uncertain outcome.',parameters:Type.Object({code:Type.String({maxLength:100000}),inputs:Type.Optional(Type.Array(Type.String(),{maxItems:16})),outputs:Type.Array(Type.String({maxLength:150}),{maxItems:16})}),execute:guarded(async(_id,p,signal)=>{
        if(Buffer.byteLength(p.code)>100000||p.code.includes('\0'))throw new Error('Document Python code must be at most 100 KB, without NUL.');
        const ids=[...new Set<string>(p.inputs??[])];for(const id of ids)get(id);const names=p.outputs.map(safeName);if(new Set(names).size!==names.length||names.length>ATTACHMENT_MAX_COUNT)throw new Error('Declare up to 16 unique output filenames.');
        await this.ensureReady(this.consent(bot,approvals,signal),signal);
        const allowed=await approvals.request(bot.id,'document_execute',`Run Python for document work using the universal environment. This code can access your account’s filesystem and network; it is NOT sandboxed. Outputs: ${names.join(', ')||'(none)'}. Attached originals are preserved.`,signal,undefined,undefined,p.code);if(!allowed)throw new Error('Document execution declined or cancelled.');
        return this.job(async(directory,combined)=>{
          const inputDir=path.join(directory,'inputs'),outputDir=path.join(directory,'outputs');mkdirSync(inputDir);mkdirSync(outputDir);const inputs:Record<string,string>={};
          for(const id of ids){const ref=get(id),file=path.join(inputDir,`${id}-${ref.name}`);writeFileSync(file,this.files.read(bot.id,ref),{mode:0o600,flag:'wx'});inputs[id]=file;}
          const script=path.join(directory,'execute.py');writeFileSync(script,`import json\nfrom pathlib import Path\nINPUTS = {k: Path(v) for k, v in json.loads(${JSON.stringify(JSON.stringify(inputs))}).items()}\nOUTPUT_DIR = Path(${JSON.stringify(outputDir)})\n\n${p.code}\n`,{mode:0o600,flag:'wx'});
          const result=await this.python.run(['-I',script],{cwd:directory,signal:combined,timeoutMs:120000});if(result.code!==0)throw new Error(`Python execution failed (do not blindly retry): ${result.output.slice(-12000)}`);
          const files:ChatFile[]=[],images:ChatImage[]=[];let total=0;
          try{for(const name of names){combined.throwIfAborted();const file=path.join(outputDir,name);if(!existsSync(file)||!lstatSync(file).isFile()||lstatSync(file).isSymbolicLink()||realpathSync(file)!==path.resolve(file)||lstatSync(file).size>attachmentMaxBytes(name))throw new Error(`Output ${name} is missing, linked or exceeds its size limit.`);const bytes=readFileSync(file);total+=bytes.length;if(total>ATTACHMENT_TOTAL_MAX_BYTES)throw new Error('Outputs exceed 64 MB.');if(imageAttachment(name)){if(images.length>=8)throw new Error('At most 8 output images.');const image=await this.media.put(bytes,name,{},false,combined);this.media.trackDraft([image]);images.push(image);}else files.push(this.files.put(bot.id,name,bytes));}combined.throwIfAborted();this.files.retain(bot.id,files);for(const image of images)this.media.retain(image);return {content:reply({executed:true,output:result.output.slice(-12000),files,images:images.map(i=>({name:i.name,id:i.id}))}).content,details:{chatFiles:files,chatImages:images}};}catch(error){this.files.release(bot.id,files);this.media.releaseDraft(images);throw error;}
        },signal);
      })}),
      defineTool({name:'document_install_packages',label:'Install approved document packages',description:'Install explicit named PyPI package specs in the universal venv. Separate individual approval always required; Python execution grants do not approve packages. No URLs, paths, flags or Marimo version changes. Affects other notebooks/documents.',parameters:Type.Object({packages:Type.Array(Type.String(),{minItems:1,maxItems:20})}),execute:guarded(async(_id,p,signal)=>{const packages=packageSpecifications(p.packages);const allowed=await approvals.request(bot.id,'document_install_packages',`Install ${packages.join(', ')} into the shared PiKins Python environment. This affects all notebooks and document work.`,signal);if(!allowed)throw new Error('Package installation declined.');await this.python.installPackages(packages,signal??this.lifetime.signal);this.ready=false;return reply('Packages installed in the universal environment.');})}),
      defineTool({name:'export_chat_file',label:'Export chat file to workspace',description:'Copy an attached/generated file from this chat into the selected workspace. Requires file-write consent and a workspace-relative destination; never overwrites the retained original. No access to another bot’s files.',parameters:Type.Object({id:Type.String(),path:Type.String()}),execute:guarded(async(_id,p,signal)=>{if(!bot.workspace)throw new Error('Select a workspace in Customize before exporting.');const root=bot.workspace,realRoot=realpathSync(root),ref=get(p.id);scopedPath(root,p.path,true);if(!await approvals.request(bot.id,'write_file',`Export ${ref.name} to ${p.path} in ${root}. Existing destination files will be replaced.`,signal))throw new Error('File export declined.');if(bot.workspace!==root||realpathSync(root)!==realRoot)throw new Error('Workspace changed during approval.');const bytes=this.files.read(bot.id,get(p.id));writeFileSync(scopedPath(root,p.path,true),bytes);return reply({exported:true,path:p.path,bytes:bytes.length});})}),
    ];
  }
  async shutdown(): Promise<void> { this.lifetime.abort(); await Promise.allSettled([...(this.setup?[this.setup]:[]),...this.operations]); }
}
