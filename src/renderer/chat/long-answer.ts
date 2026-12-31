export const ANSWER_PREVIEW_CHARACTERS=50000;
export function answerPreview(content:string):string {
  let end=Math.min(content.length,ANSWER_PREVIEW_CHARACTERS);
  if(end<content.length&&/[\uD800-\uDBFF]/.test(content[end-1]!))end--;
  return content.slice(0,end);
}
export function completeAnswer(content:string,preview:HTMLElement):HTMLElement {
  const box=document.createElement('div');box.className='long-answer';box.setAttribute('data-complete-answer','');
  const notice=document.createElement('p');notice.className='long-answer-notice';notice.textContent='Long answer preview. Expand, copy or save the complete text.';
  const controls=document.createElement('div');controls.className='long-answer-controls';
  const full=document.createElement('pre');full.className='long-answer-text';full.hidden=true;
  const status=document.createElement('small');status.setAttribute('role','status');
  const expand=document.createElement('button');expand.className='text-button';expand.textContent='Show complete text';expand.dataset.answer='expand';expand.setAttribute('aria-expanded','false');
  expand.onclick=()=>{
    const show=full.hidden;
    if(show&&!full.textContent)full.textContent=content;
    full.hidden=!show;preview.hidden=show;expand.textContent=show?'Show preview':'Show complete text';expand.setAttribute('aria-expanded',String(show));
  };
  const action=(label:string,name:string)=>{
    const button=document.createElement('button');button.className='text-button';button.textContent=label;button.dataset.answer=name;
    button.onclick=async()=>{
      button.disabled=true;status.textContent='';
      try{const saved=await window.pikins.action(`chat:${name}-answer`,{text:content});if(saved)status.textContent=name==='copy'?'Complete text copied.':'Complete text saved.';}
      catch(error){status.textContent=error instanceof Error?error.message:String(error);}
      finally{button.disabled=false;}
    };
    return button;
  };
  controls.append(expand,action('Copy complete text','copy'),action('Save complete text','export'));
  box.append(notice,controls,preview,full,status);return box;
}
