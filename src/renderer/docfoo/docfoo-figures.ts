export function sizeDocfooFigure(image:HTMLImageElement,percent:number):void {
  const frame=image.closest<HTMLElement>('.docfoo-figure-open');if(!frame)return;
  if(image.dataset.docfooMimeType==='image/svg+xml'){
    frame.style.width=`${percent}%`;image.style.width='100%';
  }else if(image.naturalWidth){
    frame.style.width='';image.style.width=`${image.naturalWidth*percent/100}px`;
  }
}

export function sizeDocfooLargeFigure(image:HTMLImageElement,mimeType:string):void {
  if(mimeType==='image/svg+xml')image.style.width='100%';
}
