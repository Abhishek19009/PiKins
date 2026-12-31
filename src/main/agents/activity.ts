import type { Bot, ComposioGrant } from '../../shared/contracts/ipc.js';

function host(value:unknown):string|null {
  if(typeof value!=='string')return null;
  try{const url=new URL(value);return /^https?:$/.test(url.protocol)?url.hostname.replace(/^www\./,'').slice(0,65):null;}catch{return null;}
}
function appName(slug:string){const known:Record<string,string>={gmail:'Gmail',github:'GitHub',googledocs:'Google Docs',googlesheets:'Google Sheets',googlecalendar:'Google Calendar',youtube:'YouTube',linkedin:'LinkedIn'};return known[slug]??slug.replace(/_/g,' ').replace(/\b\w/g,c=>c.toUpperCase());}

export function activityForTool(name:string,raw:unknown,context:{pageUrl?:string;bots?:Bot[];grants?:ComposioGrant[]}={}):string {
  const args=raw&&typeof raw==='object'&&!Array.isArray(raw)?raw as Record<string,unknown>:{};
  const site=host(args.url)??host(context.pageUrl);
  const location=site?` on ${site}`:'';
  switch(name){
    case 'memory_summaries':return 'Looking up past session summaries…';
    case 'web_search':return 'Searching the web through an API…';
    case 'web_fetch':return 'Reading public web sources…';
    case 'navigate':return `Opening ${site??'a website'}…`;
    case 'read_page':return `Reading the page${location}…`;
    case 'get_state':return 'Checking open browser tabs…';
    case 'wait_for':return 'Waiting for the page to load…';
    case 'scroll':return 'Exploring the page…';
    case 'click':return 'Using the page…';
    case 'type':return 'Entering text in the browser…';
    case 'key_press':return 'Using the browser keyboard…';
    case 'screenshot':return args.share===true?'Capturing a screenshot for chat…':'Looking at the page…';
    case 'list_page_images':return `Finding images on the page${location}…`;
    case 'share_images':return 'Preparing images for chat…';
    case 'read':return 'Loading an installed skill…';
    case 'list_attachments':return 'Checking files in this chat…';
    case 'read_attachment':return 'Reading an attached document…';
    case 'ocr_pdf_pages':return 'Transcribing PDF pages…';
    case 'render_pdf_pages':return 'Reading PDF page images…';
    case 'document_execute':return 'Creating or editing documents with approved Python…';
    case 'document_install_packages':return 'Installing approved document packages…';
    case 'export_chat_file':return 'Exporting a chat file to the approved workspace…';
    case 'marimo_list':return 'Checking shared notebooks…';
    case 'marimo_read':return 'Reading a Marimo notebook…';
    case 'marimo_write':return 'Updating a shared notebook…';
    case 'marimo_check':return 'Checking notebook code without running cells…';
    case 'marimo_execute':return 'Pairing with the open notebook…';
    case 'marimo_install_packages':return 'Installing approved notebook packages…';
    case 'hover':return 'Inspecting a page element…';
    case 'back':case 'forward':case 'reload':return 'Moving through browser pages…';
    case 'bot_status':return 'Checking on your team…';
    case 'ask_bot':case 'delegate_to_bot':{
      const reference=typeof args.recipient==='string'?args.recipient.replace(/^@/,'').toLowerCase():args.botId;
      const target=context.bots?.find(b=>b.id===reference||b.handle===reference);
      return target?`Asking ${target.name} for help…`:'Asking a teammate for help…';
    }
    case 'ask_chief':return 'Checking with Chief…';
    case 'composio_catalog_search':return 'Looking for an app…';
    case 'composio_find_tools':return 'Finding tools in your connected apps…';
    case 'composio_request_connection':return 'Preparing an app connection…';
    case 'composio_execute_tool':{
      const grant=context.grants?.find(g=>g.id===args.grantId);
      return grant?`Working in ${appName(grant.toolkit)}…`:'Working with a connected app…';
    }
    case 'list_routines':return 'I am checking my routines…';
    case 'pause_routine':return 'I am pausing the routine…';
    case 'propose_routine':return 'Preparing a routine for your review…';
    case 'propose_memory':return 'Preparing a memory update for your review…';
    case 'qna':return 'I am waiting for your answers…';
    case 'workspace_info':return 'Checking my selected workspace…';
    case 'read_file':case 'list_files':return 'Reading the approved workspace…';
    case 'write_file':return 'Updating a file in the approved workspace…';
    case 'delete_file':return 'Removing a file from the approved workspace…';
    case 'run_project_task':return 'Running an approved project task…';
    default:return 'Working on your request…';
  }
}
