export function mountLaunchIntro(early=false):{finish:(animations?:boolean)=>void} {
  const host=document.getElementById('launch-intro');if(!host)return {finish:()=>{}};
  let started=Date.now();
  try{const previous=Number(sessionStorage.getItem('pikins-launch-start'));if(!early&&previous&&Date.now()-previous<120000)started=previous;else sessionStorage.setItem('pikins-launch-start',String(started));}catch{}
  host.style.setProperty('--launch-elapsed',`${Math.max(0,Date.now()-started)}ms`);
  host.innerHTML=`<header class="launch-chrome"><nav aria-label="Window controls"><button data-launch-action="window:min" aria-label="Minimize">−</button><button data-launch-action="window:max" aria-label="Maximize or restore">□</button><button data-launch-action="window:close" aria-label="Close">×</button></nav></header>
    <main class="launch-scene"><h1 class="launch-wordmark pikins-wordmark">Pi<span class="pikins-k">K</span>ins</h1><div class="launch-loading-track" role="progressbar" aria-label="Loading PiKins"></div><p class="launch-error" role="alert" hidden></p></main>`;
  const app=document.querySelector<HTMLElement>('.app');if(app)app.inert=true;
  for(const button of host.querySelectorAll<HTMLButtonElement>('[data-launch-action]'))button.onclick=()=>{void window.pikins.action(button.dataset.launchAction!).catch(error=>{const status=host.querySelector<HTMLElement>('.launch-error');if(status){status.hidden=false;status.textContent=error instanceof Error?error.message:'Could not perform that action.';}});};
  let finished=false;
  return {finish(animations=true){
    if(finished)return;finished=true;if(app)app.inert=false;
    try{sessionStorage.removeItem('pikins-launch-start');}catch{}
    if(!animations||document.hidden||matchMedia('(prefers-reduced-motion: reduce)').matches){host.remove();return;}
    const timeout=setTimeout(()=>host.remove(),250);
    const remove=()=>{clearTimeout(timeout);host.remove();};
    requestAnimationFrame(()=>requestAnimationFrame(()=>{if(!host.isConnected)return;host.classList.add('is-leaving');host.setAttribute('aria-hidden','true');host.inert=true;host.addEventListener('transitionend',remove,{once:true});}));
  }};
}
