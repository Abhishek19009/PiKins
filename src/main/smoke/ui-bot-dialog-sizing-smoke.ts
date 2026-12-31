import type { BrowserWindow } from 'electron';
import type { Appearance } from '../../shared/app/appearance.js';

export async function botDialogSizingUiSmoke(win: BrowserWindow, appearance: Appearance, hooks: {
  action: (name: string, payload?: unknown) => Promise<unknown>;
  publish: () => Promise<void>;
  shot: (name: string) => Promise<void>;
}) {
  const js = <T>(code: string) => win.webContents.executeJavaScript(code) as Promise<T>;
  const delay = () => new Promise(resolve => setTimeout(resolve, 80));
  const check = async (label: string, code: string) => {
    if (!await js<boolean>(code)) throw new Error(`Bot dialog sizing UI failed: ${label}`);
  };
  const close = () => js("document.querySelector('#modal:not(.hidden) .dialog-header button')?.click();true");
  const scale = () => js<Record<string, string>>("(()=>{const box=document.querySelector('#modal .dialog'),style=getComputedStyle(box);return {font:style.fontSize,detail:style.getPropertyValue('--dialog-detail-size').trim(),heading:style.getPropertyValue('--dialog-heading-size').trim(),title:getComputedStyle(box.querySelector('h2')).fontSize};})()");
  const checkBot = async (label: string) => {
    await check(`${label} typography and controls`, `(()=>{
      const box=document.querySelector('.bot-dialog'),style=getComputedStyle(box),font=style.fontSize,detail=style.getPropertyValue('--dialog-detail-size').trim(),heading=style.getPropertyValue('--dialog-heading-size').trim();
      const all=(selector,test)=>[...box.querySelectorAll(selector)].every(test),size=(node,value)=>getComputedStyle(node).fontSize===value;
      return all('.field,.field input,.field textarea,select.input,.field-label,.memory-learning,.workspace-info strong,.permission-grant,.create-model-connection strong',node=>size(node,font))
        &&all('.form-hint,.accessories-hint,.workspace-description,.workspace-path,.connection-summary',node=>size(node,detail))
        &&all('.dialog-body h3',node=>size(node,heading))
        &&all('.primary,.secondary,.danger,.text-button',node=>size(node,font)&&(!node.getClientRects().length||node.getBoundingClientRect().height>=42))
        &&all('.field input,select.input',node=>node.classList.contains('hidden')||node.getBoundingClientRect().height>=44)
        &&box.querySelector('.color-swatch').getBoundingClientRect().width===30
        &&box.querySelector('.memory-learning input').getBoundingClientRect().width===20;
    })()`);
    await check(`${label} scrolling and footer remain usable`, `(()=>{
      const box=document.querySelector('.bot-dialog'),body=box.querySelector('.dialog-body'),footer=box.querySelector('.dialog-actions'),rect=box.getBoundingClientRect(),actions=footer.getBoundingClientRect();
      return rect.width<=innerWidth-32&&rect.bottom<=innerHeight&&actions.bottom<=innerHeight&&body.clientHeight>0
        &&body.scrollWidth<=body.clientWidth&&footer.scrollWidth<=footer.clientWidth
        &&[...footer.querySelectorAll('button')].every(button=>{const r=button.getBoundingClientRect();return r.left>=rect.left&&r.right<=rect.right;});
    })()`);
  };
  const bounds = win.getBounds(), minimum = win.getMinimumSize(), maximized = win.isMaximized();
  const chatFont = await js<string>("getComputedStyle(document.getElementById('message')).fontSize");
  if (maximized) win.unmaximize();
  win.setMinimumSize(0, 0);
  try {
    for (const compact of [false, true]) {
      win.setSize(compact ? 560 : Math.max(900, bounds.width), compact ? 720 : bounds.height);
      await delay();
      for (const theme of ['dark', 'light', 'excalidraw-dark', 'excalidraw-light'] as const) {
        console.log('PIKINS_BOT_DIALOG_SIZING_STAGE', theme, compact ? 'narrow' : 'desktop');
        await hooks.action('settings:appearance', { ...appearance, theme }); await hooks.publish();
        await js('document.fonts.ready.then(()=>true)');
        await js("document.getElementById('settings').click();true");
        const settings = await scale(); await close();
        await js("document.getElementById('plugins').click();true");
        const apps = await scale(); await close();
        if (JSON.stringify(settings) !== JSON.stringify(apps)) throw new Error('Reference popup scales do not match.');

        await js("document.getElementById('edit-bot').click();true");
        if (JSON.stringify(await scale()) !== JSON.stringify(settings)) throw new Error(`Customize does not match reference popup scale: ${theme}.`);
        await checkBot('Customize');
        await check('memory learning is last, after Permissions', "(()=>{const body=document.querySelector('.bot-dialog .dialog-body'),permissions=body.querySelector('.bot-permissions'),learning=body.querySelector('.memory-learning');return learning.previousElementSibling===permissions&&body.lastElementChild===learning.nextElementSibling&&permissions.querySelector('h3').textContent==='Permissions · this app session'})()");
        await check('correct responsive padding', `getComputedStyle(document.querySelector('.bot-dialog .dialog-body')).paddingTop==='${compact ? 16 : 24}px'`);
        if (!compact || theme === 'light') await hooks.shot(`customize-sized-${theme}${compact ? '-narrow' : ''}`);
        await close();

        await js("document.getElementById('create').click();document.getElementById('create-model-connection').open=true;true");
        if (JSON.stringify(await scale()) !== JSON.stringify(settings)) throw new Error(`Create does not share the Customize scale: ${theme}.`);
        await checkBot('Create'); await close();
        await check('chat text size is unchanged', `getComputedStyle(document.getElementById('message')).fontSize===${JSON.stringify(chatFont)}`);
      }
    }
    return { botDialogSizing: true, botDialogResponsive: true };
  } finally {
    await close();
    win.setBounds(bounds); win.setMinimumSize(minimum[0]!, minimum[1]!); if (maximized) win.maximize();
    await hooks.action('settings:appearance', appearance); await hooks.publish();
  }
}
