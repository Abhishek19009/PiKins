import type { BrowserWindow } from 'electron';
import type { AppearanceTheme } from '../../shared/app/appearance.js';

export async function dialogSearchUiSmoke(win: BrowserWindow, theme: AppearanceTheme, shot: (name: string) => Promise<void>): Promise<void> {
  const sketch = theme.startsWith('excalidraw-'), font = sketch ? 18 : 16, detail = sketch ? 16 : 14;
  const js = async <T>(code: string): Promise<T> => {
    try { return await win.webContents.executeJavaScript(code); }
    catch(error) { console.error('PIKINS_DIALOG_EVAL_FAILED',theme,code); throw error; }
  };
  const check = async (name: string, code: string) => { if (!await js<boolean>(code)) throw new Error(`Dialog UI check failed (${theme}): ${name}`); };
  const wait = async (name: string, code: string) => { for (let i = 0; i < 60; i++) { if (await js<boolean>(code)) return; await new Promise(resolve => setTimeout(resolve, 100)); } throw new Error(`Dialog UI wait failed (${theme}): ${name}`); };
  const filter = (id: string, query: string) => js(`(()=>{const input=document.getElementById(${JSON.stringify(id)});input.value=${JSON.stringify(query)};input.dispatchEvent(new Event('input'));return true})()`);
  const close = () => js("document.querySelector('#modal .dialog-header button').click();true");
  const fits = "(()=>{const dialog=document.querySelector('#modal .dialog'),body=dialog.querySelector('.dialog-body'),r=dialog.getBoundingClientRect();return body.scrollWidth<=body.clientWidth&&r.left>=0&&r.right<=innerWidth&&r.bottom<=innerHeight})()";
  await close(); await js("document.getElementById('settings').click();true");
  await check('all General sections are native disclosures collapsed by default', "(()=>{const cards=[...document.querySelectorAll('.settings-pane>section')];return cards.length>=11&&cards.every(card=>card.children.length===1&&card.firstElementChild.matches('details.settings-disclosure')&&!card.firstElementChild.open&&card.querySelector('summary>h3')&&!card.querySelector('summary input,summary button'))})()");
  await shot(`dialog-${theme}-general-collapsed`);
  win.focus();win.webContents.focus();
  await js("document.querySelector('.settings-disclosure>summary').focus();true");
  win.webContents.sendInputEvent({type:'keyDown',keyCode:'Return'});win.webContents.sendInputEvent({type:'char',keyCode:'\r'});win.webContents.sendInputEvent({type:'keyUp',keyCode:'Return'});
  await wait('keyboard opens Appearance', "document.getElementById('appearance-theme').closest('.settings-disclosure').open");
  await js("document.getElementById('append-prompt').closest('.settings-disclosure').querySelector('summary').click();true");
  await check('General tab label', "document.getElementById('settings-tab').textContent==='General'&&document.getElementById('settings-tab-panel').getAttribute('aria-labelledby')==='settings-tab'");
  await check('readable settings typography', `['#settings-tab','#appearance-theme','#append-prompt','.animation-setting-copy strong','.append-prompt-actions .primary'].every(s=>getComputedStyle(document.querySelector(s)).fontSize==='${font}px')&&getComputedStyle(document.querySelector('.settings-pane h3')).fontSize==='${sketch ? 20 : 18}px'&&getComputedStyle(document.querySelector('.settings-pane .form-hint')).fontSize==='${detail}px'`);
  await js("window.__panelSearchEditor=document.getElementById('append-prompt');window.__panelSearchOriginal=window.__panelSearchEditor.value;window.__panelSearchEditor.value+='\\nPRIVATE_PANEL_SEARCH_DRAFT_842';window.__panelSearchEditor.dispatchEvent(new Event('input'));true");
  try {
    await filter('settings-search', '  BROWSER   inactivity  ');
    await check('case/whitespace and whole-card filtering', "(()=>{const cards=[...document.querySelectorAll('.settings-pane>section')],visible=cards.filter(n=>!n.classList.contains('panel-search-hidden'));return visible.length===1&&visible[0].querySelector('h3').textContent==='Resource use'&&visible[0].querySelector('.settings-disclosure').open&&document.getElementById('settings-search-results').textContent.startsWith('1 of ')})()");
    await js("document.getElementById('providers-tab').click();true");
    await filter('providers-search', '  INFERX  ');
    await wait('provider list loads', "document.querySelectorAll('.provider-row').length>=10");
    await check('OpenAI has Add key only', "(()=>{const row=document.querySelector('.provider-row[data-provider-id=openai]'),buttons=[...row.querySelectorAll('button')].map(b=>b.textContent);return buttons.includes('Add key')&&!buttons.some(text=>/sign in/i.test(text))})()");
    await wait('missing provider logos load offline', "['meta','radius','typesafe','xiaomi','xiaomi-token-plan-ams','xiaomi-token-plan-cn','xiaomi-token-plan-sgp'].every(id=>{const row=document.querySelector('.provider-row[data-provider-id=\"'+id+'\"]'),img=row?.querySelector('.provider-logo img');return !!img&&img.complete&&img.naturalWidth>0&&!row.querySelector('.provider-logo-fallback')})");
    await check('new provider marks respect the app theme', `['meta','radius','typesafe','xiaomi'].every(id=>{const img=document.querySelector('.provider-row[data-provider-id="'+id+'"] .provider-logo img');return img.getAttribute('src')==='./assets/providers/'+id+'.svg'&&getComputedStyle(img).filter.includes('invert(1)')===(id!=='meta'&&${theme.endsWith('dark')})})`);
    await check('provider names, buttons, IDs and async search', `(()=>{const rows=[...document.querySelectorAll('.provider-row')],visible=rows.filter(n=>!n.classList.contains('panel-search-hidden'));return visible.length===1&&visible[0].dataset.providerId==='inferx'&&getComputedStyle(visible[0].querySelector('.provider-name')).fontSize==='${font}px'&&getComputedStyle(visible[0].querySelector('button')).fontSize==='${font}px'&&document.getElementById('providers-search').closest('.settings-section').querySelector('h3').textContent==='Model providers'})()`);
    for(const id of ['meta','radius','typesafe','xiaomi']){
      await filter('providers-search',id);await shot(`dialog-${theme}-provider-${id}`);
    }
    await filter('providers-search', 'connected');
    await check('connected filter excludes providers needing setup', "[...document.querySelectorAll('.provider-row')].every(row=>row.classList.contains('panel-search-hidden')===!row.querySelector('.provider-connected'))");
    await filter('providers-search', 'llamacpp');
    await js("window.__panelSearchOldLocal=document.querySelector('.provider-row[data-provider-id=llamacpp]');window.__panelSearchOldLocal.querySelector('button').click();true");
    await wait('provider refresh preserves the query', "(()=>{const row=document.querySelector('.provider-row[data-provider-id=llamacpp]');return row&&row!==window.__panelSearchOldLocal&&!row.classList.contains('panel-search-hidden')&&document.getElementById('providers-search').value==='llamacpp'&&[...document.querySelectorAll('.provider-row')].filter(n=>!n.classList.contains('panel-search-hidden')).length===1})()");
    await filter('providers-search', 'no-such-provider-842');
    await check('provider empty state', "[...document.querySelectorAll('.provider-row')].every(n=>n.classList.contains('panel-search-hidden'))&&document.getElementById('providers-search-results').textContent.startsWith('No matching providers')");
    await js("document.getElementById('providers-search').closest('.panel-search').querySelector('button').click();true");
    await check('clear restores every provider', "![...document.querySelectorAll('.provider-row')].some(n=>n.classList.contains('panel-search-hidden'))&&document.activeElement===document.getElementById('providers-search')");
    await shot(`dialog-${theme}-providers`);
    await js("document.getElementById('settings-tab').click();true");
    await check('independent filters and editor survive tab switches', "document.getElementById('settings-search').value==='  BROWSER   inactivity  '&&window.__panelSearchEditor===document.getElementById('append-prompt')&&window.__panelSearchEditor.value.endsWith('PRIVATE_PANEL_SEARCH_DRAFT_842')&&!document.querySelector('.append-prompt-actions .primary').disabled");
    await filter('settings-search', 'PRIVATE_PANEL_SEARCH_DRAFT_842');
    await check('draft text is not indexed and empty state is announced', "[...document.querySelectorAll('.settings-pane>section')].every(n=>n.classList.contains('panel-search-hidden'))&&document.getElementById('settings-search-results').getAttribute('role')==='status'&&document.getElementById('settings-search-results').textContent.startsWith('No matching settings')");
    await js("document.getElementById('settings-search').closest('.panel-search').querySelector('button').click();true");
    await check('clear restores cards without discarding drafts', "![...document.querySelectorAll('.settings-pane>section')].some(n=>n.classList.contains('panel-search-hidden'))&&window.__panelSearchEditor.value.endsWith('PRIVATE_PANEL_SEARCH_DRAFT_842')&&document.activeElement===document.getElementById('settings-search')&&document.getElementById('appearance-theme').closest('.settings-disclosure').open&&document.getElementById('append-prompt').closest('.settings-disclosure').open&&!document.querySelector('.telegram-settings>.settings-disclosure').open");
  } finally {
    await js("window.__panelSearchEditor.value=window.__panelSearchOriginal;window.__panelSearchEditor.dispatchEvent(new Event('input'));delete window.__panelSearchEditor;delete window.__panelSearchOriginal;delete window.__panelSearchOldLocal;true");
  }
  await check('desktop settings fit', fits);
  await close(); await js("document.getElementById('plugins').click();document.querySelectorAll('.plugin-tabs button')[1].click();true");
  await wait('local app catalogue card', "!!document.querySelector('.plugin-card[data-plugin=marimo]')");
  await check('readable Apps catalogue', `['.catalogue-tabs .settings-tab','.plugin-tabs button','.plugin-card-labels strong','.plugin-card .button-row button'].every(s=>getComputedStyle(document.querySelector(s)).fontSize==='${font}px')&&['.plugin-helper','.plugin-card p','.plugin-card-labels small'].every(s=>getComputedStyle(document.querySelector(s)).fontSize==='${detail}px')`);
  await check('desktop Apps fit', fits);
  const catalogueRoom="(()=>{const body=document.querySelector('.catalogue-dialog .dialog-body'),grid=document.querySelector('.plugin-browser>.plugin-grid'),dialog=document.querySelector('.catalogue-dialog').getBoundingClientRect();return grid.clientHeight>dialog.height*.45&&body.scrollHeight<=body.clientHeight+1&&body.scrollWidth<=body.clientWidth&&!document.querySelector('.catalogue-help').open&&document.getElementById('plugin-category').tagName==='SELECT'})()";
  await check('compact toolbar leaves most space for apps',catalogueRoom);
  await js("(()=>{const grid=document.querySelector('.plugin-browser>.plugin-grid'),card=grid.querySelector('.plugin-card');window.__catalogueFixtures=[];for(let i=0;i<18;i++){const copy=card.cloneNode(true);window.__catalogueFixtures.push(copy);grid.append(copy)}return true})()");
  await check('only results scroll while navigation and search stay fixed',"(()=>{const grid=document.querySelector('.plugin-browser>.plugin-grid'),search=document.querySelector('.plugin-search'),top=search.getBoundingClientRect().top;grid.scrollTop=grid.scrollHeight;return grid.scrollHeight>grid.clientHeight&&grid.scrollTop>0&&search.getBoundingClientRect().top===top})()");
  await js("for(const card of window.__catalogueFixtures)card.remove();delete window.__catalogueFixtures;document.querySelector('.plugin-browser>.plugin-grid').scrollTop=0;true");
  await shot(`dialog-${theme}-apps`);
  await js("document.querySelectorAll('.catalogue-tabs button')[1].click();true");
  await check('readable Skills controls', `getComputedStyle(document.querySelector('.skill-search')).fontSize==='${font}px'&&getComputedStyle(document.querySelector('.skill-catalogue-controls .primary')).fontSize==='${font}px'`);
  await check('desktop Skills fit', fits); await shot(`dialog-${theme}-skills`);
  const [width, height] = win.getSize();
  try {
    win.setSize(900, 590); await new Promise(resolve => setTimeout(resolve, 150));
    await check('narrow Skills fit', fits);
    await js("document.querySelectorAll('.catalogue-tabs button')[0].click();document.querySelectorAll('.plugin-tabs button')[1].click();true");
    await wait('narrow catalogue card loads', "!!document.querySelector('.plugin-card[data-plugin=marimo]')");
    await check('narrow Apps fit', fits);await check('short window keeps a useful results viewport',catalogueRoom);await shot(`dialog-${theme}-narrow-apps`);
    await js("document.querySelectorAll('.catalogue-tabs button')[1].click();true");
    await js("document.querySelector('.skill-catalogue-controls .primary').click();true");
    await check('readable skill editor', `getComputedStyle(document.querySelector('.skill-body')).fontSize==='${font}px'`);
    await check('narrow skill editor fits', fits);
    await close(); await js("document.getElementById('settings').click();true"); await check('narrow Settings fit', fits);
    await js("document.getElementById('providers-tab').click();true"); await wait('narrow providers load', "document.querySelectorAll('.provider-row').length>=10"); await check('narrow Providers fit', fits);
    await shot(`dialog-${theme}-narrow-providers`);
  } finally { win.setSize(width, height); await new Promise(resolve => setTimeout(resolve, 150)); }
  await close(); await js("document.getElementById('settings').click();true");
}
