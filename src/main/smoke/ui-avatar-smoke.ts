import { readProfileDatabase } from '../storage/profile-database.js';
import type { BrowserWindow } from 'electron';
import type { AppView } from '../../shared/contracts/ipc.js';
import { avatarVariantForSpecies } from '../../shared/avatars/avatar.js';
import { accessoriesKey, type AvatarAccessories } from '../../shared/avatars/avatar-accessories.js';
import type { Engine } from '../agents/engine.js';
import type { Store } from '../storage/store.js';

export async function avatarUiSmoke(engine: Engine, store: Store, win: BrowserWindow, hooks: {
  action: (name: string, payload: unknown) => Promise<unknown>;
  publish: (view: AppView) => void; shot: (name: string) => Promise<void>;
}) {
  const active = store.data.activeBotId, selection = store.data.lastBotSelection, appearance = { ...store.data.appearance };
  const original = store.bot(active), model = original.modelKey ?? original.defaultModelKey ?? engine.snapshot().models[0]?.key ?? 'smoke/avatar';
  const bot = await store.addBot('Pixel companion', '#59c3b0', '', { modelKey: model, thinking: 'off' }, 2);
  const delay = () => new Promise(resolve => setTimeout(resolve, 100));
  const js = <T>(code: string) => win.webContents.executeJavaScript(code) as Promise<T>;
  const check = async (label: string, code: string) => { if (!await js<boolean>(code)) throw new Error(`Avatar UI check failed: ${label}`); };
  const wait = async (label: string, code: string) => {
    for (let i = 0; i < 60; i++) { if (await js<boolean>(code)) return; await delay(); }
    throw new Error(`Avatar UI wait failed: ${label}`);
  };
  const publish = async (view = engine.snapshot()) => { hooks.publish(view); await delay(); };
  const close = () => js("document.querySelector('#modal:not(.hidden) .dialog-header button')?.click();true");
  const same = (variant: number, selectors: string[]) => `(${JSON.stringify(selectors)}).every(s=>document.querySelector(s)?.dataset.shape==='${variant}')`;
  const surfaces = ['.bot-row.selected .avatar', '#bot-icon', '.empty-chat .avatar', '#side-screen-art .avatar'];
  const gear:AvatarAccessories={hat:'wizard',glasses:'black-goggles',outfit:'lab-coat'};
  const equip=(value:AvatarAccessories)=>js(`(()=>{for(const [slot,style] of Object.entries(${JSON.stringify(value)})){const control=document.getElementById('avatar-'+slot);control.value=style;control.dispatchEvent(new Event('change'))}return true})()`);
  const sameGear=(value:AvatarAccessories,selectors:string[])=>`(${JSON.stringify(selectors)}).every(s=>document.querySelector(s)?.dataset.accessories===${JSON.stringify(accessoriesKey(value))})`;
  try {
    await close(); await hooks.action('settings:appearance', { ...appearance, theme: 'dark', animations: true });
    const host = await engine.getHost(bot.id); await publish();
    await check('same initial identity everywhere', same(2, surfaces));
    await js("document.getElementById('edit-bot').click()");
    await check('Accessories row below persona/color defaults to None',"document.querySelector('.avatar-controls').nextElementSibling.classList.contains('accessories-field')&&['hat','glasses','outfit'].every(slot=>document.getElementById('avatar-'+slot).value==='none')");
    await equip({hat:'cap',glasses:'round',outfit:'lab-coat'});
    await check('all three accessories preview together',"document.querySelectorAll('.bot-avatar-preview [data-part^=accessory-]').length===3&&document.querySelector('.bot-avatar-preview .avatar').dataset.shape==='2'");
    await check('accessible Persona replaces refresh', "(()=>{const control=document.getElementById('avatar-persona');return control?.tagName==='SELECT'&&control.closest('label').querySelector('span').textContent==='Persona'&&control.options.length===12&&control.value==='fox'&&!document.querySelector('.avatar-refresh')&&document.querySelector('.bot-avatar-preview .avatar').querySelectorAll('.mascot-eye').length===2})()");
    for (const species of ['cat', 'owl', 'axolotl']) {
      await check('Persona selects the exact animal but keeps tint/accessories', `(()=>{const before=document.querySelector('.bot-avatar-preview .avatar'),color=before.dataset.color,gear=before.dataset.accessories,control=document.getElementById('avatar-persona');control.value='${species}';control.dispatchEvent(new Event('change'));const after=document.querySelector('.bot-avatar-preview .avatar');return after.dataset.species==='${species}'&&color===after.dataset.color&&gear===after.dataset.accessories&&document.querySelector('.custom-color').value===color&&after.querySelectorAll('.mascot-eye').length===2&&document.querySelector('.avatar-status').textContent.includes('persona selected')})()`);
      if (bot.avatarVariant !== 2 || bot.color !== '#59c3b0' || accessoriesKey(bot.accessories)!=='none:none:none') throw new Error('Selecting a draft persona changed the stored bot.');
    }
    await check('color change keeps generated anatomy', "(()=>{const before=document.querySelector('.bot-avatar-preview .avatar'),shape=before.dataset.shape,paths=[...before.querySelectorAll('path')].map(p=>p.getAttribute('d')).join('|');document.querySelector('.color-swatch[data-color=\"#eb81a9\"]').click();const after=document.querySelector('.bot-avatar-preview .avatar');return after.dataset.shape===shape&&after.dataset.color==='#eb81a9'&&paths===[...after.querySelectorAll('path')].map(p=>p.getAttribute('d')).join('|')})()");
    await js("document.querySelector('.dialog-actions-primary .secondary').click()"); await publish();
    await check('Cancel discards draft and color', same(2, surfaces));
    await check('Cancel discards accessories',sameGear({hat:'none',glasses:'none',outfit:'none'},surfaces));
    if (bot.color !== '#59c3b0') throw new Error('Cancel changed the saved tint.');
    await js("document.getElementById('edit-bot').click()");await equip(gear);
    await js("const persona=document.getElementById('avatar-persona');persona.value='panda';persona.dispatchEvent(new Event('change'));window.__avatarSavedArt=document.querySelector('.bot-avatar-preview .avatar svg').outerHTML;true");
    const chosen = await js<number>("Number(document.querySelector('.bot-avatar-preview .avatar').dataset.shape)");
    await hooks.shot('pixel-avatar-customize');
    await js("document.querySelector('.dialog-actions-primary .primary').click()");
    await wait('Save commits avatar everywhere', `document.getElementById('modal').classList.contains('hidden')&&${same(chosen, surfaces)}`);
    await check('saved artwork exactly matches preview', "document.querySelector('#bot-icon svg').outerHTML===window.__avatarSavedArt");
    await check('Save commits accessories everywhere',sameGear(gear,surfaces));
    if (bot.avatarVariant !== chosen || await engine.getHost(bot.id) !== host) throw new Error('Saving artwork reset the Pi session or lost the chosen seed.');
    const saved = readProfileDatabase(store.file);
    if (saved.bots.find((item: { id: string }) => item.id === bot.id)?.avatarVariant !== chosen || saved.botIdentities![bot.id]!.avatarVariant !== chosen || accessoriesKey(saved.botIdentities![bot.id]!.accessories)!==accessoriesKey(gear) || accessoriesKey(bot.accessories)!==accessoriesKey(gear)) throw new Error('Avatar profile/mention identity did not persist.');
    for(const invalid of [null,{}, {...gear,hat:'upload'}, {...gear,glasses:'shades'}]){
      let rejected=false;try{await hooks.action('bot:update',{botId:bot.id,name:'Do not commit',accessories:invalid});}catch{rejected=true;}
      if(!rejected||bot.name!=='Pixel companion'||accessoriesKey(bot.accessories)!==accessoriesKey(gear))throw new Error('Invalid accessories partially changed the bot.');
    }
    for (const invalid of [null, -1, .5, '3', Number.MAX_SAFE_INTEGER + 1]) {
      let rejected = false;
      try { await hooks.action('bot:update', { botId: bot.id, name: 'Do not commit', avatarVariant: invalid }); } catch { rejected = true; }
      if (!rejected || bot.name !== 'Pixel companion' || bot.avatarVariant !== chosen) throw new Error('Invalid avatar update partially changed the bot.');
    }
    await js("document.getElementById('edit-bot').click()");await check('saved persona is selected on reopening',"document.getElementById('avatar-persona').value==='panda'");await close();
    const demo = (activity = 'Checking pixel companions…') => {
      const view = engine.snapshot(), selected = view.views.find(item => item.bot.id === bot.id)!;
      selected.messages = [{ id: 'avatar-mention', role: 'assistant', text: `Hello from @${bot.handle}.`, time: Date.now() }];
      selected.busy = true; selected.activity = activity; selected.activitySince = Date.now() - 6000; return view;
    };
    await publish(demo());
    const next = avatarVariantForSpecies(chosen, 'owl');
    await hooks.action('bot:update', { botId: bot.id, avatarVariant: next }); await publish(demo());
    const liveSurfaces=['.bot-row.selected .avatar', '#bot-icon', '.working .avatar', '.bot-mention .avatar', '#side-screen-art .avatar'];
    await check('variant-only changes reach working avatars and mentions', same(next,liveSurfaces));
    await check('variant-only changes retain accessories',sameGear(gear,liveSurfaces));
    const changedGear:AvatarAccessories={hat:'cap',glasses:'round',outfit:'lab-coat'};
    await hooks.action('bot:update',{botId:bot.id,accessories:changedGear});await publish(demo());
    await check('accessory-only changes update all cached avatars',same(next,liveSurfaces)+'&&'+sameGear(changedGear,liveSurfaces));
    await check('crisp working avatar, blink and quiet status dots', "getComputedStyle(document.querySelector('#bot-icon .mascot-character')).animationName.startsWith('pixel-')&&getComputedStyle(document.querySelector('#bot-icon .mascot-eye')).animationName==='blink'&&getComputedStyle(document.querySelector('.working-state>.avatar')).animationName==='activity-drift'&&getComputedStyle(document.querySelector('.working-state>.avatar')).animationTimingFunction.startsWith('steps')&&getComputedStyle(document.querySelector('.working-state .mascot-character')).animationName==='none'&&getComputedStyle(document.querySelector('.working-state .mascot-eye')).animationName==='blink'&&getComputedStyle(document.querySelector('.status-dots i')).animationName==='typing-dot'&&document.querySelector('.working-label').textContent==='Checking pixel companions'&&document.querySelector('.bot-row.selected .bot-preview').textContent==='Checking pixel companions'&&getComputedStyle(document.querySelector('.bot-row.selected .avatar')).animationName==='activity-drift'");
    await js("window.__activityCue=document.querySelector('.working-state');window.__activityAvatar=window.__activityCue.querySelector('.avatar');window.__activityDots=document.querySelector('.working .status-dots');window.__activityAnimation=window.__activityAvatar.getAnimations().find(a=>a.animationName==='activity-drift');window.__activityBounds=[window.__activityCue.getBoundingClientRect().width,window.__activityCue.getBoundingClientRect().height,document.querySelector('.working').getBoundingClientRect().height];true");
    await publish(demo('I am thinking…'));
    await check('status changes retain the same cue and animation instance', "window.__activityCue===document.querySelector('.working-state')&&window.__activityAvatar===document.querySelector('.working-state>.avatar')&&window.__activityAnimation===window.__activityAvatar.getAnimations().find(a=>a.animationName==='activity-drift')&&window.__activityCue.title.includes('Thinking')&&window.__activityCue.getAttribute('aria-label').includes('Thinking')&&document.querySelector('.working-label').textContent==='Thinking'");
    await hooks.shot('activity-avatar-working');
    await publish(demo('I am writing a reply…'));await delay();
    await check('writing keeps the companion and fading dots in stable slots', "document.querySelector('.working').dataset.phase==='writing'&&window.__activityCue===document.querySelector('.working-state')&&window.__activityDots===document.querySelector('.working .status-dots')&&getComputedStyle(window.__activityAvatar).opacity==='1'&&window.__activityDots.children.length===3&&[...window.__activityDots.children].every(i=>getComputedStyle(i).animationName==='typing-dot'&&getComputedStyle(i).transform==='none')&&document.querySelector('.bot-row.selected').dataset.phase==='writing'&&getComputedStyle(document.querySelector('.bot-row.selected .bot-signal i')).animationName==='typing-dot'&&document.querySelector('.working-label').textContent==='Writing a reply'&&document.querySelector('.bot-row.selected .bot-preview').textContent==='Writing a reply'&&JSON.stringify(window.__activityBounds)===JSON.stringify([window.__activityCue.getBoundingClientRect().width,window.__activityCue.getBoundingClientRect().height,document.querySelector('.working').getBoundingClientRect().height])");
    await hooks.shot('activity-reply-dots');
    await publish(demo('Opening example.com…'));await delay();
    await check('tool work preserves the original companion and safe status', "document.querySelector('.working').dataset.phase==='working'&&window.__activityAvatar===document.querySelector('.working-state>.avatar')&&getComputedStyle(window.__activityAvatar).opacity==='1'&&window.__activityCue.title.includes('Opening example.com')");
    if (await engine.getHost(bot.id) !== host) throw new Error('Variant-only update reset the Pi session.');
    await js("document.getElementById('settings').click()");
    await check('reduction is labeled correctly and defaults off', "!document.getElementById('appearance-animations').checked&&document.querySelector('.animation-setting strong').textContent==='Reduce animations'");
    await js("document.getElementById('appearance-animations').click()");
    await wait('reduction is persisted', "window.pikins.action('view').then(v=>v.data.appearance.animations===false&&document.documentElement.dataset.animations==='off')");
    await publish(demo());
    await check('reduction stops all avatar parts and state effects', "['#bot-icon .mascot-character','#bot-icon .mascot-eye','.working-state>.avatar','.bot-row.selected .avatar','.status-dots i'].every(s=>getComputedStyle(document.querySelector(s)).animationName==='none')");
    await publish(demo('I am writing a reply…'));
    await check('reduction also stops writing dots', "getComputedStyle(document.querySelector('.status-dots i')).animationName==='none'&&getComputedStyle(document.querySelector('.bot-row.selected .bot-signal i')).animationName==='none'");
    await close();
    await hooks.action('settings:appearance', { ...appearance, animations: true });await publish(demo());
    const attached=win.webContents.debugger.isAttached();if(!attached)win.webContents.debugger.attach('1.3');
    try {
      await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});await delay();
      await check('system reduced-motion preference stops working avatars',"getComputedStyle(document.querySelector('.working-state>.avatar')).animationName==='none'&&getComputedStyle(document.querySelector('.bot-row.selected .avatar')).animationName==='none'");
      await publish(demo('I am writing a reply…'));
      await check('system reduced-motion preference stops writing dots',"getComputedStyle(document.querySelector('.status-dots i')).animationName==='none'");
    } finally { await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[]});if(!attached)win.webContents.debugger.detach(); }
    await js(`(async()=>{const {mascot}=await import('./avatars/mascot.js');const gallery=document.createElement('section');gallery.id='avatar-smoke-gallery';gallery.style.cssText='position:fixed;inset:30px;z-index:200;background:var(--canvas);padding:24px;overflow:auto;display:grid;grid-template-columns:repeat(7,1fr);gap:16px';const colors=['#f4a238','#59c3b0','#7f87f8','#ad73ed','#ed7557','#419af0','#d7b950','#eb81a9','#8ac76c'],hats=['cap','wizard'],glasses=['round','black-goggles'],outfits=['lab-coat','none'];for(let i=0;i<13;i++){const card=document.createElement('div');card.style.cssText='display:flex;align-items:center;justify-content:center;flex-direction:column;gap:12px;background:var(--panel);border-radius:14px;padding:18px 8px';const identity={id:i===12?'builtin-docfoo':undefined,name:i===12?'DocFoo':'Pixel companion',color:colors[i%colors.length],avatarVariant:i,accessories:{hat:hats[i%2],glasses:glasses[Math.floor(i/2)%2],outfit:outfits[Math.floor(i/3)%2]}},large=mascot(identity,'large'),small=mascot(identity);const label=document.createElement('span');label.textContent=i===12?'DocFoo':large.dataset.species;card.append(large,small,label);gallery.append(card)}document.body.append(gallery);return true})()`);
    for (const theme of ['dark', 'light'] as const) {
      await hooks.action('settings:appearance', { ...appearance, theme, animations: true }); await publish();
      await check('regular companions retain their eye layers', "document.querySelectorAll('#avatar-smoke-gallery .mascot-eye').length===48");
      await check('DocFoo has a pixel Genie screen and no animal eyes',"document.querySelectorAll('#avatar-smoke-gallery .docfoo-avatar [data-logo=genie]').length===2&&!document.querySelector('#avatar-smoke-gallery .docfoo-avatar .mascot-eye,#avatar-smoke-gallery .docfoo-avatar [data-logo=globe]')");
      await hooks.shot(`pixel-accessories-${theme}`);
    }
    return { pixelAvatars: true, avatarPersona: true, avatarPersistence: true, avatarAccessories:true, docfooAvatar:true, avatarActivity:true, replyDots:true };
  } finally {
    await close(); await js("document.getElementById('avatar-smoke-gallery')?.remove();delete window.__avatarSavedArt;delete window.__activityCue;delete window.__activityAvatar;delete window.__activityDots;delete window.__activityAnimation;delete window.__activityBounds;true");
    await engine.prepareBotDeletion(bot.id);engine.forgetBot(bot.id); store.data.bots = store.data.bots.filter(item => item.id !== bot.id);
    store.data.activeBotId = active; store.data.lastBotSelection = selection; await store.save();
    await hooks.action('settings:appearance', appearance); await publish();
  }
}
