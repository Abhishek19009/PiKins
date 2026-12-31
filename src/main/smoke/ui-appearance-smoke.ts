import type { BrowserWindow } from 'electron';
import type { AppView } from '../../shared/contracts/ipc.js';
import type { Engine } from '../agents/engine.js';
import type { Store } from '../storage/store.js';
import { dialogSearchUiSmoke } from './ui-dialog-search-smoke.js';
import { readingControlsUiSmoke } from './ui-reading-controls-smoke.js';

export async function appearanceUiSmoke(engine:Engine,store:Store,win:BrowserWindow,hooks:{publish:(view:AppView)=>void;shot:(name:string)=>Promise<void>}) {
  const original={...store.data.appearance},active=store.data.activeBotId;
  const delay=()=>new Promise(resolve=>setTimeout(resolve,100));
  const js=async<T>(code:string):Promise<T>=>{try{return await win.webContents.executeJavaScript(code);}catch(error){console.error('PIKINS_APPEARANCE_EVAL_FAILED',code.slice(0,120),error instanceof Error?error.message:String(error));throw error;}};
  const check=async(name:string,code:string)=>{if(!await js<boolean>(code)){console.error('PIKINS_APPEARANCE_CHECK_FAILED',name);throw new Error(`Appearance UI check failed: ${name}`);}};
  const wait=async(name:string,code:string)=>{for(let i=0;i<60;i++){if(await js<boolean>(code))return;await delay();}throw new Error(`Appearance UI wait failed: ${name}`);};
  const publish=async()=>{hooks.publish(engine.snapshot());await delay();};
  const sprites="(()=>{const a=document.querySelector('.message.assistant>.bubble'),t=document.querySelector('.transcript'),ap=getComputedStyle(a,'::before'),ar=a.getBoundingClientRect(),r=t.getBoundingClientRect(),ax=ar.left+parseFloat(getComputedStyle(a).borderLeftWidth)+parseFloat(ap.left);return ap.maskImage.includes('whiskers.svg')&&ap.backgroundImage==='none'&&ap.pointerEvents==='none'&&ap.animationName==='none'&&ap.userSelect==='none'&&ax>=r.left&&ax+parseFloat(ap.width)<ar.left&&t.scrollWidth<=t.clientWidth&&[...document.querySelectorAll('.message.user>.bubble')].every(n=>getComputedStyle(n,'::before').content==='none')&&['.composer','#send','#stop','.collaboration-thread','.subagent-summary','.qna-card'].every(selector=>{const n=document.querySelector(selector);return !n||getComputedStyle(n,'::before').content==='none'})})()";
  const closeModal=()=>js("document.querySelector('#modal:not(.hidden) .dialog-header button')?.click();true");
  const checkComposer=async(size:number,busy=false)=>{
    const button=Math.max(36,size*2.25),glyph=Math.max(20,size*1.25);
    const geometry=await js(`(()=>{const box=document.querySelector('.composer').getBoundingClientRect(),input=document.getElementById('message').getBoundingClientRect(),buttons=['attach','${busy?'stop':'send'}'].map(id=>document.getElementById(id));return buttons.every(b=>{const r=b.getBoundingClientRect(),g=b.querySelector('svg').getBoundingClientRect(),expected=${glyph};return Math.abs(r.width-${button})<1&&Math.abs(r.height-${button})<1&&Math.abs(g.width-expected)<1&&Math.abs(g.height-expected)<1&&Math.abs(r.y+r.height/2-input.y-input.height/2)<1&&r.left>=box.left&&r.right<=box.right&&r.top>=box.top&&r.bottom<=box.bottom})})()`);
    if(!geometry){console.error('PIKINS_COMPOSER_GEOMETRY',size,busy,JSON.stringify(await js("(()=>{const rect=n=>{const r=n.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,bottom:r.bottom,right:r.right}};return {box:rect(document.querySelector('.composer')),input:rect(document.getElementById('message')),inputStyle:getComputedStyle(document.getElementById('message')).height,value:document.getElementById('message').value,buttons:['attach','send','stop'].map(id=>({id,rect:rect(document.getElementById(id)),svg:rect(document.getElementById(id).querySelector('svg'))}))}})()")));throw new Error('Composer geometry did not scale/align.');}
  };
  const demo=(motion:'idle'|'working'|'writing'|'approval'|'qna'='idle')=>{
    const view=engine.snapshot(),selected=view.views.find(item=>item.bot.id===active)!;
    view.data={...view.data,approvals:[...view.data.approvals]};
    selected.messages=[{id:'appearance-query',role:'user',text:'Check the launch plan and give me a concise update.',time:Date.now()-5000},{id:'appearance-reply',role:'assistant',text:'The launch plan is ready. I checked the milestones and owners.\n\nTwo items need attention: the final review and the release window.',time:Date.now()-3000},{id:'appearance-reply-two',role:'assistant',text:'I’ll keep the update brief and flag anything that changes.',time:Date.now()-2000}];
    selected.historyReady=true;selected.hasHistory=true;
    selected.busy=motion!=='idle';selected.activity=motion==='writing'?'I am writing a reply…':'Reviewing the launch plan…';selected.piState=motion==='idle'?selected.piState:'live';
    if(motion==='approval')view.data.approvals.push({id:'appearance-approval',botId:active,tool:'write_file',args:'{}',description:'Save the reviewed launch plan to the approved workspace.',status:'pending',createdAt:Date.now(),expiresAt:Date.now()+60_000});
    if(motion==='qna')selected.qna=[{id:'appearance-qna',botId:active,status:'pending',createdAt:Date.now(),questions:[{id:'window',label:'Release window',prompt:'Which release window should I use?',options:[{value:'morning',label:'Tomorrow morning',description:'After the final review.'},{value:'afternoon',label:'Tomorrow afternoon',description:'Leave extra time for checks.'}],recommended:'morning',allowOther:false}]}];
    return view;
  };
  try {
    await closeModal();await publish();
    await js("for(let i=0;i<2&&!document.getElementById('sidepanel').classList.contains('hidden');i++)document.getElementById('hide-panel').click();document.getElementById('settings').click()");
    await check('appearance controls and fixed tabs',"!!document.getElementById('appearance-theme')&&!!document.getElementById('appearance-animations')&&document.querySelector('.settings-tabs').children.length===4");
    await js("(()=>{const theme=document.getElementById('appearance-theme');theme.value='dark';theme.dispatchEvent(new Event('change'));document.querySelector('.settings-dialog .dialog-body').scrollTop=0})()");
    await wait('dark saved',"window.pikins.action('view').then(v=>v.data.appearance.theme==='dark')");await closeModal();await publish();
    await js("document.getElementById('message').value='Keep this draft.';window.__appearanceAvatar=document.querySelector('.bot-row.selected .avatar');window.__appearanceArt=window.__appearanceAvatar.querySelector('svg').outerHTML;true");
    hooks.publish(demo());await delay();await hooks.shot('theme-dark-chat');
    await js("document.fonts.load('16px Inter').then(()=>true)");
    await check('local Inter loaded',"[...document.fonts].some(face=>face.family==='Inter'&&face.status==='loaded')");
    await check('dark text is softened',"getComputedStyle(document.querySelector('.message.assistant .bubble')).color==='rgb(201, 201, 201)'&&getComputedStyle(document.querySelector('.message.user .bubble')).color==='rgb(201, 201, 201)'&&getComputedStyle(document.getElementById('message')).color==='rgb(201, 201, 201)'");
    await check('pitch-black and no textures',"['.center','.sidebar','.detail'].every(selector=>{const s=getComputedStyle(document.querySelector(selector));return s.backgroundColor==='rgb(0, 0, 0)'&&s.backgroundImage==='none'})");
    await check('slider sits before Customize',"document.getElementById('font-slider').closest('label').nextElementSibling.id==='edit-bot'&&document.getElementById('font-slider').min==='14'&&document.getElementById('font-slider').max==='40'");
    for(const size of [24,30,40,14,16]){
      await js(`(()=>{const slider=document.getElementById('font-slider');slider.value='${size}';slider.dispatchEvent(new Event('input'));slider.dispatchEvent(new Event('change'))})()`);
      await wait('font persisted',`window.pikins.action('view').then(v=>v.data.appearance.chatFontSize===${size})`);
      hooks.publish(demo());await delay();
      await check('chat and input scale together',`getComputedStyle(document.querySelector('.bubble')).fontSize==='${size}px'&&getComputedStyle(document.getElementById('message')).fontSize==='${size}px'&&document.getElementById('font-value').textContent==='${size}'`);
      await checkComposer(size);
      if(size===30||size===40){
        await hooks.shot(`composer-font-${size}`);
        await js("document.getElementById('message').value='';document.getElementById('message').dispatchEvent(new Event('input'))");await checkComposer(size);
        await js("document.getElementById('message').value='Keep this draft.';document.getElementById('message').dispatchEvent(new Event('input'))");
        hooks.publish(demo('working'));await delay();await checkComposer(size,true);
        hooks.publish(demo());await delay();
        const [width,height]=win.getSize();try{win.setSize(900,590);await delay();await checkComposer(size);await hooks.shot(`composer-font-${size}-narrow`);}finally{win.setSize(width,height);await delay();}
      }
    }
    const readingControls=await readingControlsUiSmoke(win,{demo,publish:hooks.publish,shot:hooks.shot});
    await check('draft and artwork survive restyling',"document.getElementById('message').value==='Keep this draft.'&&window.__appearanceAvatar===document.querySelector('.bot-row.selected .avatar')&&window.__appearanceArt===window.__appearanceAvatar.querySelector('svg').outerHTML");
    for(const motion of ['working','writing','approval','qna'] as const){
      hooks.publish(demo(motion));await delay();const expectedState=motion==='writing'?'working':motion;
      await check('distinct '+motion+' treatment',`document.querySelector('.bot-row.selected').dataset.state==='${expectedState}'&&document.querySelector('.working-state').dataset.state==='${expectedState}'&&document.querySelector('.working-state').dataset.phase==='${motion}'&&window.__appearanceArt===window.__appearanceAvatar.querySelector('svg').outerHTML`);
      const effect=motion==='working'?"getComputedStyle(document.querySelector('.working-state>.avatar')).animationName==='activity-drift'":motion==='writing'?"getComputedStyle(document.querySelector('.working .status-dots i')).animationName==='typing-dot'&&getComputedStyle(document.querySelector('.working-state>.avatar')).opacity==='1'":`getComputedStyle(document.querySelector('.working-state>.activity-action')).animationName==='${motion==='approval'?'permission-breathe':'answers-tap'}'`;
      await check('CSS-driven '+motion+' motion',effect);await hooks.shot('state-'+motion);
    }
    await publish();await js("document.getElementById('settings').click()");
    await js("document.getElementById('appearance-animations').click()");
    await wait('animations disabled',"window.pikins.action('view').then(v=>v.data.appearance.animations===false&&document.documentElement.dataset.animations==='off')");
    hooks.publish(demo('working'));await delay();
    await check('motion toggle disables effects',"getComputedStyle(document.querySelector('.working-state>.avatar')).animationName==='none'&&getComputedStyle(document.querySelector('.mascot-eye')).animationName==='none'");
    hooks.publish(demo('writing'));await delay();await check('motion toggle disables typing dots',"getComputedStyle(document.querySelector('.working .status-dots i')).animationName==='none'");
    await js("document.getElementById('appearance-animations').click()");await wait('animations enabled',"document.documentElement.dataset.animations==='on'");
    await js("document.getElementById('appearance-theme').value='light';document.getElementById('appearance-theme').dispatchEvent(new Event('change'))");
    await wait('light saved',"window.pikins.action('view').then(v=>v.data.appearance.theme==='light')");
    await check('Soft Stone settings are texture-free',"getComputedStyle(document.querySelector('.dialog')).backgroundColor==='rgb(218, 223, 219)'&&getComputedStyle(document.querySelector('.dialog')).backgroundImage==='none'");
    await dialogSearchUiSmoke(win,'light',hooks.shot);
    await hooks.shot('theme-light-settings');await closeModal();hooks.publish(demo());await delay();
    await check('Soft Stone canvas and charcoal text',"getComputedStyle(document.querySelector('.center')).backgroundColor==='rgb(218, 223, 219)'&&getComputedStyle(document.querySelector('.message.assistant .bubble')).backgroundColor==='rgb(204, 211, 205)'&&getComputedStyle(document.querySelector('.bubble')).color==='rgb(48, 56, 51)'");
    await check('Soft Stone chat and controls retain readable contrast',"(()=>{const lum=color=>{const v=color.match(/\\d+/g).slice(0,3).map(Number).map(n=>n/255).map(n=>n<=.04045?n/12.92:((n+.055)/1.055)**2.4);return v[0]*.2126+v[1]*.7152+v[2]*.0722};return ['.message.user .bubble','.message.assistant .bubble','#send'].every(selector=>{const s=getComputedStyle(document.querySelector(selector)),a=lum(s.color),b=lum(s.backgroundColor);return (Math.max(a,b)+.05)/(Math.min(a,b)+.05)>=4.5})})()");
    await check('light surfaces are not pure white',"['.center','.sidebar','.detail','.composer'].every(selector=>{const s=getComputedStyle(document.querySelector(selector));return s.backgroundColor!=='rgb(255, 255, 255)'&&s.backgroundImage==='none'})");
    await hooks.shot('theme-light-chat');await js("document.getElementById('settings').click();document.getElementById('providers-tab').click()");
    await wait('all local provider marks load',"document.querySelectorAll('.provider-logo img').length>=10&&[...document.querySelectorAll('.provider-logo img')].every(img=>img.complete&&img.naturalWidth>0)");
    await check('InferX official logo loads in Light',"(()=>{const logo=document.querySelector('.provider-row[data-provider-id=inferx] .provider-logo'),img=logo?.querySelector('img');return !!img&&img.getAttribute('src')==='./assets/providers/inferx.svg'&&img.complete&&img.naturalWidth>0&&logo.classList.contains('provider-logo-monochrome')&&!getComputedStyle(img).filter.includes('invert(1)')})()");
    await hooks.shot('providers-light');await closeModal();await js("document.getElementById('settings').click();document.getElementById('appearance-theme').value='dark';document.getElementById('appearance-theme').dispatchEvent(new Event('change'))");
    await wait('dark restored',"window.pikins.action('view').then(v=>v.data.appearance.theme==='dark')");
    await check('Dark palette stays unchanged',"getComputedStyle(document.querySelector('.dialog')).backgroundColor==='rgb(0, 0, 0)'&&getComputedStyle(document.querySelector('.dialog')).color==='rgb(201, 201, 201)'");
    await dialogSearchUiSmoke(win,'dark',hooks.shot);await hooks.shot('theme-dark-settings');
    await js("document.getElementById('providers-tab').click()");await wait('dark provider marks load',"document.querySelectorAll('.provider-logo img').length>=10&&[...document.querySelectorAll('.provider-logo img')].every(img=>img.complete&&img.naturalWidth>0)");await check('InferX official logo loads in Dark',"(()=>{const img=document.querySelector('.provider-row[data-provider-id=inferx] .provider-logo img');return !!img&&img.getAttribute('src')==='./assets/providers/inferx.svg'&&img.complete&&img.naturalWidth>0&&getComputedStyle(img).filter.includes('invert(1)')})()");await hooks.shot('providers-dark');await closeModal();
    for(const theme of ['excalidraw-light','excalidraw-dark'] as const){
      await js(`document.getElementById('settings').click();document.getElementById('appearance-theme').value='${theme}';document.getElementById('appearance-theme').dispatchEvent(new Event('change'))`);
      await wait('sketch variant saved',`window.pikins.action('view').then(v=>v.data.appearance.theme==='${theme}')`);
      await check('all four theme choices',"[...document.getElementById('appearance-theme').options].map(option=>option.text).join('|')==='Dark|Light|Excalidraw light|Excalidraw dark'");
      await wait('sketch theme applied',`document.documentElement.dataset.theme==='${theme}'`);
      await js("document.fonts.load('16px PatrickHand').then(()=>true)");await new Promise(resolve=>setTimeout(resolve,250));
      await dialogSearchUiSmoke(win,theme,hooks.shot);
      await hooks.shot(`theme-${theme}-settings`);await closeModal();hooks.publish(demo('working'));await delay();
      await check('upright local hand-print loaded',"[...document.fonts].some(face=>face.family==='PatrickHand'&&face.status==='loaded')&&getComputedStyle(document.body).fontFamily.startsWith('PatrickHand')&&getComputedStyle(document.body).fontVariantLigatures==='none'");
      const light=theme==='excalidraw-light';
      await check('same softened base canvas/text',`getComputedStyle(document.querySelector('.center')).backgroundColor==='${light?'rgb(218, 223, 219)':'rgb(0, 0, 0)'}'&&getComputedStyle(document.querySelector('.bubble')).color==='${light?'rgb(48, 56, 51)':'rgb(201, 201, 201)'}'`);
      await check('real static wiggly outlines and faint paper',"['.app','.bubble','.composer','.sidebar-search','.font-control'].every(selector=>{const n=document.querySelector(selector),s=getComputedStyle(n),pen=getComputedStyle(n,'::after');return pen.getPropertyValue('-webkit-mask-box-image-source').includes('outline-')&&pen.getPropertyValue('-webkit-mask-box-image-slice')==='20'&&pen.pointerEvents==='none'&&pen.animationName==='none'&&s.borderImageSource==='none'&&s.boxShadow==='none'&&s.filter==='none'&&s.transform==='none'})&&getComputedStyle(document.querySelector('.bot-row.selected')).borderImageSource.includes('outline-')&&getComputedStyle(document.querySelector('.center')).backgroundImage!=='none'");
      await check('warm user bubble with single pen contour',`getComputedStyle(document.querySelector('.message.user .bubble')).backgroundColor==='${light?'rgb(215, 202, 187)':'rgb(68, 52, 40)'}'&&getComputedStyle(document.querySelector('.message.user .bubble')).borderImageSource==='none'`);
      await check('status pill and crisp companion gesture',"getComputedStyle(document.querySelector('.working-pill')).borderTopStyle==='solid'&&getComputedStyle(document.querySelector('.status-dots i')).animationName==='typing-dot'&&getComputedStyle(document.querySelector('.working-state>.avatar')).animationTimingFunction==='steps(1)'&&getComputedStyle(document.querySelector('.working-state .mascot-eye')).animationName==='blink'");
      await check('sketch chat/control contrast',"(()=>{const ctx=document.createElement('canvas').getContext('2d'),lum=color=>{ctx.clearRect(0,0,1,1);ctx.fillStyle=color;ctx.fillRect(0,0,1,1);const v=[...ctx.getImageData(0,0,1,1).data].slice(0,3).map(n=>n/255).map(n=>n<=.04045?n/12.92:((n+.055)/1.055)**2.4);return v[0]*.2126+v[1]*.7152+v[2]*.0722};return ['.message.user .bubble','.message.assistant .bubble','#stop'].every(selector=>{const s=getComputedStyle(document.querySelector(selector)),a=lum(s.color),b=lum(s.backgroundColor);return (Math.max(a,b)+.05)/(Math.min(a,b)+.05)>=4.5})})()");
      await check('reply sprites stay outside bubbles and clear of controls',sprites);
      await checkComposer(16,true);await hooks.shot(`theme-${theme}-chat`);
      hooks.publish(demo('qna'));await delay();await check('sketch questions fit',"document.querySelector('.qna-card').scrollWidth<=document.querySelector('.qna-card').clientWidth");await hooks.shot(`theme-${theme}-questions`);
      const [width,height]=win.getSize();try{win.setSize(900,590);await delay();await check('sketch narrow questions fit',"document.querySelector('.qna-card').scrollWidth<=document.querySelector('.qna-card').clientWidth");await check('narrow reply sprite gutters',sprites);await hooks.shot(`theme-${theme}-narrow`);}finally{win.setSize(width,height);await delay();}
      await publish();
    }
    await js("document.getElementById('settings').click();document.getElementById('appearance-theme').value='dark';document.getElementById('appearance-theme').dispatchEvent(new Event('change'))");await wait('original font restored',"window.pikins.action('view').then(v=>v.data.appearance.theme==='dark')");await closeModal();
    await check('sketch styling never leaks to original themes',"getComputedStyle(document.body).fontFamily.startsWith('Inter')&&getComputedStyle(document.querySelector('.center')).backgroundImage==='none'&&getComputedStyle(document.querySelector('.composer')).borderImageSource==='none'&&[...document.querySelectorAll('.message>.bubble')].every(n=>getComputedStyle(n,'::before').content==='none')");
    await check('proper small window icons',"['min','max','close'].every(id=>{const b=document.getElementById(id);return b.querySelector('svg')&&b.getAttribute('aria-label')&&b.getBoundingClientRect().width<=30})");
    return {...readingControls,appearanceThemes:true,fontSlider:true,providerLogos:true,stateAnimations:true};
  } finally {
    await closeModal();await js(`window.pikins.action('settings:appearance',${JSON.stringify(original)})`);
    store.data.activeBotId=active;await publish();await js("delete window.__appearanceAvatar;delete window.__appearanceArt;true");
  }
}
