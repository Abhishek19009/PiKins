import { shell } from 'electron';

export async function docfooLinksUiSmoke(hooks:{
  js:<T>(code:string)=>Promise<T>;
  check:(name:string,code:string)=>Promise<void>;
  wait:(name:string,code:string)=>Promise<void>;
  shot:(name:string)=>Promise<void>;
}):Promise<void> {
  const {js,check,wait}=hooks,originalExternal=shell.openExternal,originalPath=shell.openPath;
  let external='',opened='';
  shell.openExternal=async url=>{external=url;};shell.openPath=async file=>{opened=file;return '';};
  try{
    const previousScale=await js<number>("Number(document.getElementById('docfoo-source-figures').value)");
    await js("(()=>{const size=document.getElementById('docfoo-source-figures');size.value='100';size.dispatchEvent(new Event('input'));document.querySelectorAll('.docfoo-source-dialog [data-docfoo-pending] .docfoo-figure-open').forEach(button=>button.click());return true;})()");
    await wait('viewBox-only SVG reference image renders',"[...document.querySelectorAll('.docfoo-source-dialog .docfoo-figure img')].some(image=>image.src.startsWith('data:image/svg+xml;base64,')&&image.naturalWidth>0)");
    const svg="document.querySelector('.docfoo-source-dialog img[data-docfoo-mime-type=\"image/svg+xml\"]')";
    const fillsReader=`(()=>{const image=${svg},figure=image.closest('figure'),reader=image.closest('.docfoo-source-reader'),r=image.getBoundingClientRect(),f=figure.getBoundingClientRect();return Math.abs(r.width-f.width)<2&&Math.abs(r.width/r.height-image.naturalWidth/image.naturalHeight)<.02&&Math.abs((r.left+r.right-f.left-f.right)/2)<1&&reader.scrollWidth<=reader.clientWidth+1;})()`;
    await check('100% fills the reader rather than the SVG intrinsic-size fallback',fillsReader+`&&${svg}.getBoundingClientRect().width>${svg}.naturalWidth*2`);
    await check('bitmap figures still stop at their original pixel size',"(()=>{const image=document.querySelector('.docfoo-source-dialog img[data-docfoo-mime-type=\"image/png\"]');return image.getBoundingClientRect().width<=image.naturalWidth&&image.style.width===image.naturalWidth+'px';})()");
    await js("(()=>{const size=document.getElementById('docfoo-source-figures');size.value='20';size.dispatchEvent(new Event('input'));return true;})()");
    await check('SVG slider controls a percentage of document width',`(()=>{const image=${svg};return Math.abs(image.getBoundingClientRect().width-image.closest('figure').getBoundingClientRect().width*.2)<2;})()`);
    await js("(()=>{const size=document.getElementById('docfoo-source-figures');size.value='100';size.dispatchEvent(new Event('input'));document.getElementById('docfoo-outline-toggle').click();return true;})()");
    await check('SVG automatically refits when opening the outline',fillsReader);
    await js("document.getElementById('docfoo-outline-toggle').click();window.__docfooSvgNormalWidth="+svg+".getBoundingClientRect().width;document.getElementById('docfoo-source-expand').click();true");
    await check('expanded reader grows the SVG without an intrinsic-size ceiling',fillsReader+`&&${svg}.getBoundingClientRect().width>window.__docfooSvgNormalWidth`);
    await hooks.shot('docfoo-scalable-svg');
    await js("document.getElementById('docfoo-source-expand').click();true");
    await js(svg+".closest('button').click();true");
    await wait('enlarging SVG fits the available viewer width',"(()=>{const image=document.querySelector('.docfoo-large-figure');return image?.naturalWidth>0&&image.getBoundingClientRect().width>image.naturalWidth*2;})()");
    await js("document.querySelector('.docfoo-source-dialog .dialog-body button').click();true");
    await wait('return from enlarged SVG restores the reader',"document.querySelector('.docfoo-source-dialog #dialog-title')?.textContent==='Library/book/content.md'&&!!document.getElementById('docfoo-source-figures')");
    await js(`(()=>{const size=document.getElementById('docfoo-source-figures');size.value=${JSON.stringify(String(previousScale))};size.dispatchEvent(new Event('input'));return true;})()`);
    await check('SVG is an inert image, not inline document content',"!window.__docfooSvgUnsafe&&!document.querySelector('.docfoo-markdown svg,.docfoo-markdown script,.docfoo-markdown object,.docfoo-markdown iframe')");
    await check('local, reference and section links stay rendered',"['../course-map.md#course-map','source ledger.markdown','#details'].every(href=>[...document.querySelectorAll('.docfoo-source-dialog a')].some(link=>link.getAttribute('href')===href))");
    await js("document.querySelector('.docfoo-source-dialog a[href=\"#details\"]').click();true");
    await check('section link focuses its heading without leaving the reader',"document.activeElement.id==='details'&&document.querySelector('.docfoo-source-dialog #dialog-title').textContent==='Library/book/content.md'");
    await js("const link=document.querySelector('.docfoo-source-dialog a[href=\"../course-map.md#course-map\"]');link.scrollIntoView({block:'center'});window.__docfooLinkScroll=document.querySelector('.docfoo-source-reader').scrollTop;link.click();true");
    await wait('relative Markdown opens in the viewer at the linked section',"document.querySelector('.docfoo-source-dialog #dialog-title')?.textContent==='Library/course-map.md'&&document.activeElement.id==='course-map'&&!!document.querySelector('.docfoo-document-back')");
    await js("document.querySelector('.docfoo-document-back').click();true");
    await wait('Back restores the original document and scroll position',"document.querySelector('.docfoo-source-dialog #dialog-title')?.textContent==='Library/book/content.md'&&Math.abs(document.querySelector('.docfoo-source-reader').scrollTop-window.__docfooLinkScroll)<1");
    await js("document.querySelector('.docfoo-source-dialog a[href=\"source ledger.markdown\"]').click();true");
    await wait('reference link opens a Markdown filename containing spaces',"document.querySelector('.docfoo-source-dialog #dialog-title')?.textContent==='Library/book/source ledger.markdown'&&document.querySelector('.docfoo-markdown').textContent.includes('Source ledger evidence')");
    await js("document.querySelector('.docfoo-source-dialog .dialog-header button[aria-label=\"Close dialog\"]').click();true");
    await wait('closing a linked file returns to its originating document',"document.querySelector('.docfoo-source-dialog #dialog-title')?.textContent==='Library/book/content.md'");
    await js("document.querySelector('.docfoo-source-dialog a[href=\"assets/notes.pdf\"]').click();true");
    for(let i=0;i<60&&!opened;i++)await new Promise(resolve=>setTimeout(resolve,50));
    if(!opened.replace(/\\/g,'/').endsWith('/resources/Library/book/assets/notes.pdf'))throw new Error('Linked PDF did not open its validated resource path.');
    await js("document.querySelector('.docfoo-source-dialog a[href=\"https://example.com/guide\"]').click();true");
    for(let i=0;i<60&&!external;i++)await new Promise(resolve=>setTimeout(resolve,50));
    if(external!=='https://example.com/guide')throw new Error('External Markdown link was not opened.');
    await js("document.querySelector('.docfoo-source-dialog a[href=\"assets/cpu-data-path.svg\"]').click();true");
    await wait('linked SVG opens as a scalable static image',"(()=>{const image=document.querySelector('.docfoo-large-figure');return image?.naturalWidth>0&&image.src.startsWith('data:image/svg+xml;base64,')&&image.getBoundingClientRect().width>image.naturalWidth*2;})()");
    await js("document.querySelector('.docfoo-source-dialog .dialog-body button').click();true");
    await wait('return from linked SVG keeps document navigation',"document.querySelector('.docfoo-source-dialog #dialog-title')?.textContent==='Library/book/content.md'&&!!document.querySelector('.docfoo-source-reader')");
  }finally{shell.openExternal=originalExternal;shell.openPath=originalPath;}
}
