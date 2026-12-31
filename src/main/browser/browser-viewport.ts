import type { Parameters as DeviceEmulation } from 'electron';
import type { LayoutRect } from '../../shared/contracts/ipc.js';

export const PREVIEW_DESKTOP_WIDTH=1280;
export function previewViewport(bounds:LayoutRect,preview:boolean):DeviceEmulation|null {
  if(!preview||bounds.width<=0||bounds.height<=0)return null;
  const scale=Math.max(.2,Math.min(1,bounds.width/PREVIEW_DESKTOP_WIDTH));
  return {screenPosition:'desktop',screenSize:{width:0,height:0},viewPosition:{x:0,y:0},deviceScaleFactor:0,
    viewSize:{width:Math.max(1,Math.round(bounds.width/scale)),height:Math.max(1,Math.round(bounds.height/scale))},scale};
}
