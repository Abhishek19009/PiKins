import test from 'node:test';
import assert from 'node:assert/strict';
import {sizeDocfooFigure,sizeDocfooLargeFigure} from '../dist/renderer/docfoo/docfoo-figures.js';

function fixture(mimeType,naturalWidth=300){
  const frame={style:{width:''}},image={dataset:{docfooMimeType:mimeType},naturalWidth,style:{width:''},closest:()=>frame};
  return {image,frame};
}

for(const percent of [20,60,100])test(`SVGs use ${percent}% of document width rather than their intrinsic pixel size`,()=>{
  for(const naturalWidth of [0,300,900]){
    const {image,frame}=fixture('image/svg+xml',naturalWidth);sizeDocfooFigure(image,percent);
    assert.equal(frame.style.width,`${percent}%`);assert.equal(image.style.width,'100%');
  }
});

test('bitmap crops keep original-pixel sizing and never fill a wider reader',()=>{
  for(const mimeType of ['image/png','image/jpeg','image/webp'])for(const percent of [20,60,100]){
    const {image,frame}=fixture(mimeType,400);sizeDocfooFigure(image,percent);
    assert.equal(frame.style.width,'');assert.equal(image.style.width,`${400*percent/100}px`);
  }
});

test('lazy figures use the latest slider value when their MIME type and dimensions arrive',()=>{
  for(const mimeType of ['image/svg+xml','image/png']){
    const {image,frame}=fixture(undefined,0);sizeDocfooFigure(image,20);sizeDocfooFigure(image,100);
    assert.equal(image.style.width,'');image.dataset.docfooMimeType=mimeType;image.naturalWidth=300;
    sizeDocfooFigure(image,100);
    assert.equal(image.style.width,mimeType==='image/svg+xml'?'100%':'300px');
    assert.equal(frame.style.width,mimeType==='image/svg+xml'?'100%':'');
  }
});

test('enlarged and directly linked SVGs fill the viewer while bitmap sizing stays unchanged',()=>{
  for(const mimeType of ['image/svg+xml','image/png']){
    const {image}=fixture(mimeType);sizeDocfooLargeFigure(image,mimeType);
    assert.equal(image.style.width,mimeType==='image/svg+xml'?'100%':'');
  }
});
