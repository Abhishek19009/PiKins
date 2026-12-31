import type { BrowserWindow } from 'electron';

export async function popupSelectionUiSmoke(win: BrowserWindow) {
  const js = <T>(code: string) => win.webContents.executeJavaScript(code) as Promise<T>;
  const delay = () => new Promise(resolve => setTimeout(resolve, 40));
  const check = async (label: string, code: string) => {
    if (!await js<boolean>(code)) throw new Error(`Popup selection UI failed: ${label}`);
  };
  const wait = async (label: string, code: string) => {
    for (let i = 0; i < 120; i++) { if (await js<boolean>(code)) return; await delay(); }
    throw new Error(`Popup selection UI timeout: ${label}`);
  };
  type Point = { x: number; y: number };
  const mouse = async (type: 'mouseMove' | 'mouseDown' | 'mouseUp', point: Point, held = false) => {
    win.webContents.sendInputEvent({ type, ...point, button: 'left', clickCount: 1, modifiers: held ? ['leftbuttondown'] : [] });
    await delay();
  };
  const dragOutside = async (selector: string, root = '#modal') => {
    await js(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({block:'center'});true`);
    await delay();
    const { start, end } = await js<{ start: Point; end: Point }>(`(()=>{
      const target=document.querySelector(${JSON.stringify(selector)}),backdrop=document.querySelector(${JSON.stringify(root)}),box=backdrop.querySelector('.dialog');
      const rect=target.getBoundingClientRect(),style=getComputedStyle(target),dialog=box.getBoundingClientRect();
      const start={x:Math.round(rect.left+parseFloat(style.paddingLeft)+2),y:Math.round(rect.top+parseFloat(style.paddingTop)+parseFloat(style.fontSize)/2+2)};
      const end={x:Math.min(innerWidth-3,Math.round(dialog.right+24)),y:start.y};
      if(document.elementFromPoint(end.x,end.y)!==backdrop)throw new Error('Selection fixture must release on the backdrop.');
      window.__popupBackdropClicks=0;window.__popupRecordClick=event=>{if(event.target===backdrop)window.__popupBackdropClicks++;};
      backdrop.addEventListener('click',window.__popupRecordClick,true);
      return {start,end};
    })()`);
    try {
      await mouse('mouseMove', start); await mouse('mouseDown', start);
      await mouse('mouseMove', { x: Math.round((start.x + end.x) / 2), y: start.y }, true);
      await mouse('mouseMove', end, true); await mouse('mouseUp', end);
      await check('drag generated the common-ancestor backdrop click', 'window.__popupBackdropClicks===1');
    } finally {
      await js(`document.querySelector(${JSON.stringify(root)})?.removeEventListener('click',window.__popupRecordClick,true);delete window.__popupRecordClick;delete window.__popupBackdropClicks;true`);
    }
  };
  const clickOutside = async (root = '#modal') => {
    const point = await js<Point>(`(()=>{const backdrop=document.querySelector(${JSON.stringify(root)}),rect=backdrop.querySelector('.dialog').getBoundingClientRect(),point={x:Math.min(innerWidth-3,Math.round(rect.right+24)),y:Math.round(rect.top+20)};if(document.elementFromPoint(point.x,point.y)!==backdrop)throw new Error('Click fixture must hit the backdrop.');return point;})()`);
    await mouse('mouseMove', point); await mouse('mouseDown', point); await mouse('mouseUp', point);
  };
  const draft = 'Keep this unsaved role while selecting text.';
  win.webContents.focus();
  try {
    console.log('PIKINS_POPUP_SELECTION_STAGE', 'Customize fields');
    await js(`document.getElementById('edit-bot').click();document.querySelector('.bot-dialog textarea').value=${JSON.stringify(draft)};document.querySelector('.bot-identity input').value='Unsaved selection name';true`);
    await check('snapshot helper removed without removing memory learning', "!document.querySelector('.bot-dialog').textContent.includes('Compaction snapshots are automatically saved')&&!!document.getElementById('bot-memory-learning')");
    await dragOutside('.bot-dialog textarea');
    await check('role selection keeps the dialog and draft', `(()=>{const input=document.querySelector('.bot-dialog textarea');return !document.getElementById('modal').classList.contains('hidden')&&input?.value===${JSON.stringify(draft)}&&input.selectionEnd>input.selectionStart;})()`);
    await dragOutside('.bot-identity input');
    await check('name selection keeps the dialog and draft', "(()=>{const input=document.querySelector('.bot-identity input');return input?.value==='Unsaved selection name'&&input.selectionEnd>input.selectionStart;})()");

    console.log('PIKINS_POPUP_SELECTION_STAGE', 'Confirmation over unsaved editor');
    await js("document.querySelector('.dialog-actions-secondary .danger').click();true");
    await wait('delete confirmation', "!!document.getElementById('app-confirmation')");
    await js('window.getSelection().removeAllRanges();true');
    await dragOutside('.confirmation-message', '#app-confirmation');
    await check('confirmation text selection preserves both layers and draft', `!!document.getElementById('app-confirmation')&&document.getElementById('modal').inert&&window.getSelection().toString().length>0&&document.querySelector('.bot-dialog textarea').value===${JSON.stringify(draft)}`);
    await clickOutside('#app-confirmation');
    await check('genuine outside click cancels only the confirmation', `!document.getElementById('app-confirmation')&&!document.getElementById('modal').inert&&!document.getElementById('modal').classList.contains('hidden')&&document.querySelector('.bot-dialog textarea').value===${JSON.stringify(draft)}`);
    await js("document.querySelector('#modal .dialog-actions-primary .secondary').click();true");
    await check('Cancel still closes the editor', "document.getElementById('modal').classList.contains('hidden')");

    console.log('PIKINS_POPUP_SELECTION_STAGE', 'Settings text');
    await js("document.getElementById('settings').click();true");
    await wait('settings textarea', "!!document.querySelector('.settings-pane textarea')");
    await js(`document.querySelector('.settings-pane textarea').closest('.settings-disclosure').querySelector('summary').click();document.querySelector('.settings-pane textarea').value=${JSON.stringify(draft)};true`);
    await dragOutside('.settings-pane textarea');
    await check('settings selection preserves the popup and draft', `(()=>{const input=document.querySelector('.settings-pane textarea');return !document.getElementById('modal').classList.contains('hidden')&&input?.value===${JSON.stringify(draft)}&&input.selectionEnd>input.selectionStart;})()`);
    await clickOutside();
    await check('genuine outside click still closes settings', "document.getElementById('modal').classList.contains('hidden')");

    await js("document.getElementById('create').click();true");
    await check('Create also omits the snapshot helper and keeps learning', "!document.querySelector('.bot-dialog').textContent.includes('Compaction snapshots are automatically saved')&&!!document.getElementById('bot-memory-learning')");
    await js("document.querySelector('#modal .dialog-header button').click();true");
    return { popupTextSelection: true, popupOutsideClick: true, botSnapshotHintRemoved: true };
  } finally {
    await js("document.querySelector('#app-confirmation [data-confirmation=cancel]')?.click();document.querySelector('#modal:not(.hidden) .dialog-header button')?.click();window.getSelection().removeAllRanges();delete window.__popupRecordClick;delete window.__popupBackdropClicks;true");
  }
}
