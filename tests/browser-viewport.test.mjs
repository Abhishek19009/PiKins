import test from 'node:test';
import assert from 'node:assert/strict';
import { previewViewport } from '../dist/main/browser/browser-viewport.js';
const rect={x:100,y:80,width:360,height:190};
test('desktop preview scales the rendered surface while retaining native DPR and page zoom',()=>{
 const params=previewViewport(rect,true);assert.equal(params.scale,360/1280);assert.deepEqual(params.viewSize,{width:1280,height:676});assert.equal(params.deviceScaleFactor,0);assert.equal(params.screenPosition,'desktop');assert.equal('zoom' in params,false);
});
test('moving the preview does not change page viewport; expanded/empty views disable emulation',()=>{
 assert.deepEqual(previewViewport({...rect,x:900,y:150},true),previewViewport(rect,true));assert.equal(previewViewport(rect,false),null);assert.equal(previewViewport({...rect,width:0},true),null);assert.equal(previewViewport({...rect,height:0},true),null);
});
test('desktop display scaling remains bounded and fits different preview dimensions',()=>{
 for(const width of [200,260,315,360,400,1400]){const params=previewViewport({...rect,width},true);assert.ok(params.scale>=.2&&params.scale<=1);assert.ok(Math.abs(params.viewSize.width*params.scale-width)<1);assert.ok(Math.abs(params.viewSize.height*params.scale-rect.height)<1);assert.equal(params.deviceScaleFactor,0);}
});
