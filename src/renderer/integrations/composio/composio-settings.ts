import type { ComposioStatus } from '../../../shared/contracts/ipc.js';

export function composioSettings(host:HTMLElement,status:ComposioStatus|undefined,send:(action:string,payload?:unknown)=>Promise<unknown>,refresh:()=>Promise<void>):void {
  const hint=document.createElement('p');hint.className='hint';hint.textContent='Use your Composio project API key to load the online app catalog and connect accounts. Saved keys use this computer’s OS encryption and are not included in backups. Changing project keys revokes existing bot grants.';
  const label=document.createElement('label');label.className='docfoo-field';label.textContent='Composio project API key';
  const input=document.createElement('input');input.id='composio-api-key';input.className='input';input.type='password';input.autocomplete='off';input.spellcheck=false;input.maxLength=10000;input.placeholder=status?.configured?'Enter a new key to replace this connection':'Paste your Composio project API key';label.append(input);
  const result=document.createElement('p');result.id='composio-connection-status';result.className='hint';result.setAttribute('role','status');result.setAttribute('aria-live','polite');result.textContent=status?.error??(status?.configured?`Composio connected${status.source==='environment'?' through COMPOSIO_API_KEY':''}.`:'Composio is not configured on this computer.');
  const save=document.createElement('button');save.id='composio-save-key';save.className='secondary';save.textContent='Connect Composio';save.disabled=true;
  input.oninput=()=>{save.disabled=!input.value.trim();};
  save.onclick=async()=>{
    const key=input.value.trim();if(!key||save.disabled)return;
    input.value='';input.disabled=save.disabled=true;save.textContent='Connecting…';
    result.textContent='Checking project access and saving securely…';
    try{await send('composio:configure',{key});await refresh();result.textContent='Composio connected. Open Explore apps to browse the catalog.';}
    catch(error){result.textContent=error instanceof Error?error.message:String(error);}
    finally{input.disabled=false;save.textContent='Connect Composio';save.disabled=!input.value.trim();}
  };
  host.append(hint,label,save,result);
}
