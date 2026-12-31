import { validTheme } from '../../shared/app/appearance.js';
const parameters=new URLSearchParams(location.search),theme=parameters.get('theme');
document.documentElement.dataset.theme=validTheme(theme)?theme:'dark';
document.getElementById('startup-message')!.textContent=parameters.get('message')||'An unexpected error occurred. Your saved app data has not been deleted.';
const closeButton=document.getElementById('startup-close') as HTMLButtonElement;closeButton.onclick=()=>window.close();closeButton.focus();
document.addEventListener('keydown',event=>{if(event.key==='Escape')window.close();});
