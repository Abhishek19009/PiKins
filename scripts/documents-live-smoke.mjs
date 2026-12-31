import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { Store } from '../dist/main/storage/store.js';
import { ChatFiles } from '../dist/main/media/chat-files.js';
import { PythonRuntime } from '../dist/main/runtime/python-runtime.js';
import { Documents } from '../dist/main/documents/documents.js';
import { imageFormat } from '../dist/main/media/media-format.js';
import { DOCUMENT_PACKAGES } from '../dist/shared/documents/documents.js';

const root=mkdtempSync(path.join(os.tmpdir(),'pikins-documents-live-')),controller=new AbortController(),timer=setTimeout(()=>controller.abort(),5*60000);
const python=new PythonRuntime(root),files=new ChatFiles(root),store=new Store(root),bot=store.bot(store.data.activeBotId),images=new Map();
const media={put:async(bytes,name)=>{const ref={id:createHash('sha256').update(bytes).digest('hex'),name,bytes:bytes.length,...imageFormat(bytes)};images.set(ref.id,bytes);return ref;},trackDraft:()=>{},releaseDraft:()=>{},retain:()=>{}};
const documents=new Documents(python,files,media,root);let refs=[],approvals=[];
const gate={request:async(_bot,tool,description)=>{approvals.push(tool);return true;}};
const tools=documents.tools(bot,gate,()=>refs),execute=tools.find(t=>t.name==='document_execute'),read=tools.find(t=>t.name==='read_attachment'),render=tools.find(t=>t.name==='render_pdf_pages');
const call=async(tool,params)=>{const result=await tool.execute('live',params,controller.signal);assert.ok(!result.isError,result.content?.map(v=>v.text??'').join('\n'));return result;};
try {
  console.log('Fresh shared Python setup:',root,DOCUMENT_PACKAGES.join(', '));
  await python.installDocuments(controller.signal,text=>{const line=text.trim();if(line)console.log(line.slice(-400));});assert.equal(await python.hasDocuments(),true);assert.equal(await python.hasMarimo(),false);
  assert.match(readFileSync(path.join(root,'python','constraints.txt'),'utf8'),/^marimo==/);
  const created=await call(execute,{outputs:['sample.pdf','sample.docx','sample.pptx','sample.xlsx','scan.pdf'],code:`
from reportlab.pdfgen import canvas
from docx import Document
from pptx import Presentation
from openpyxl import Workbook, load_workbook
from PIL import Image, ImageDraw

pdf = canvas.Canvas(str(OUTPUT_DIR / "sample.pdf"))
pdf.drawString(72, 720, "PDF_LIVE_CONTENT")
pdf.showPage()
pdf.drawString(72, 720, "SECOND_PAGE_CONTENT")
pdf.save()
word = Document()
word.add_heading("DOCX_LIVE_CONTENT", level=1)
word.add_paragraph("Original paragraph")
word.add_table(rows=1, cols=2).cell(0, 0).text = "DOCX_TABLE_CONTENT"
word.save(OUTPUT_DIR / "sample.docx")
slides = Presentation()
slide = slides.slides.add_slide(slides.slide_layouts[1])
slide.shapes.title.text = "PPTX_LIVE_CONTENT"
slide.placeholders[1].text = "Slide evidence"
slide.notes_slide.notes_text_frame.text = "PPTX_NOTES_CONTENT"
slides.save(OUTPUT_DIR / "sample.pptx")
book = Workbook()
sheet = book.active
sheet.title = "Evidence"
sheet.append(["XLSX_LIVE_CONTENT", 42])
sheet.append(["Formula", "=B1*2"])
book.save(OUTPUT_DIR / "sample.xlsx")
scan = Image.new("RGB", (600, 800), "white")
ImageDraw.Draw(scan).text((40, 40), "SCANNED_CONTENT", fill="black")
scan.save(OUTPUT_DIR / "scan.pdf", "PDF")
`});
  refs=created.details.chatFiles;assert.equal(refs.length,5);assert.ok(approvals.includes('document_execute'));
  const markers={pdf:'PDF_LIVE_CONTENT',docx:'DOCX_LIVE_CONTENT',pptx:'PPTX_LIVE_CONTENT',xlsx:'XLSX_LIVE_CONTENT'};
  for(const [kind,marker] of Object.entries(markers)) {
    const ref=refs.find(v=>v.name===`sample.${kind}`),result=await call(read,{id:ref.id});const content=JSON.parse(result.content[0].text);assert.ok(content.text.includes(marker),kind);assert.ok(content.file.id===ref.id);
    if(kind==='xlsx'){assert.match(content.text,/B2==B1\*2/);assert.match(content.text,/cached: unavailable/);}
    if(kind==='pptx')assert.match(content.text,/PPTX_NOTES_CONTENT/);
    const paginated=JSON.parse((await call(read,{id:ref.id,limit:10})).content[0].text);assert.equal(paginated.text.length,10);assert.equal(paginated.nextOffset,10);
    console.log('Read/validated',ref.name,ref.bytes,'bytes');
  }
  const pdf=refs.find(v=>v.name==='sample.pdf'),pages=await call(render,{id:pdf.id,pages:[1,2]});assert.equal(pages.details.chatImages.length,2);assert.equal(pages.content.filter(v=>v.type==='image').length,2);assert.equal(images.size,2);
  const scanned=refs.find(v=>v.name==='scan.pdf'),scanRead=JSON.parse((await call(read,{id:scanned.id})).content[0].text);assert.ok(scanRead.warnings.some(v=>v.includes('No extractable native PDF text')));await call(render,{id:scanned.id,pages:[1]});
  const word=refs.find(v=>v.kind==='docx'),original=files.read(bot.id,word),edited=await call(execute,{inputs:[word.id],outputs:['edited.docx'],code:`from docx import Document\ndoc = Document(INPUTS[${JSON.stringify(word.id)}])\ndoc.add_paragraph("EDITED_CONTENT")\ndoc.save(OUTPUT_DIR / "edited.docx")\n`});refs.push(...edited.details.chatFiles);assert.deepEqual(files.read(bot.id,word),original);assert.ok(JSON.parse((await call(read,{id:edited.details.chatFiles[0].id})).content[0].text).text.includes('EDITED_CONTENT'));
  const malformed=files.put(bot.id,'broken.docx',Buffer.from([0x50,0x4b,0x03,0x04,1,2,3]),true);refs.push(malformed);const failed=await read.execute('invalid',{id:malformed.id},controller.signal);assert.equal(failed.isError,true);
  console.log('PIKINS_DOCUMENTS_READY',JSON.stringify({sharedPython:true,marimoRequired:false,readAllFormats:true,pdfPageImages:true,scannedPdfImages:true,creation:true,editing:true,originalPreserved:true,pagination:true,malformedRejected:true}));
} finally {clearTimeout(timer);await documents.shutdown();await python.dispose();await store.close();rmSync(root,{recursive:true,force:true});}
