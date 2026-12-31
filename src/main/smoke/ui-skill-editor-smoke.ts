import type { BrowserWindow } from 'electron';

export async function skillEditorUiSmoke(win: BrowserWindow, count: () => number): Promise<void> {
  const js = <T>(code: string) => win.webContents.executeJavaScript(code) as Promise<T>;
  const check = async (label: string, code: string) => { if (!await js<boolean>(code)) throw new Error(`Skill editor UI failed: ${label}`); };
  const wait = async (code: string) => { for (let i = 0; i < 60; i++) { if (await js<boolean>(code)) return; await new Promise(resolve => setTimeout(resolve, 30)); } throw new Error(`Skill editor UI timeout: ${code}`); };
  const tab = async (raw: boolean) => {
    await js(`document.querySelectorAll('.skill-editor-tabs button')[${raw ? 1 : 0}].click();true`);
    await wait(`document.querySelector('.skill-editor-tabs .active')?.textContent===${JSON.stringify(raw ? 'Raw Markdown' : 'Fields')}&&!document.querySelector('.skill-editor-tabs button').disabled`);
    await check('tab switch has no validation error', "document.querySelector('.skill-editor-status').textContent===''");
  };
  const before = count();
  await check('only Fields and Raw Markdown tabs remain', "[...document.querySelectorAll('.skill-editor-tabs button')].map(button=>button.textContent).join('|')==='Fields|Raw Markdown'&&!document.querySelector('.skill-preview')");
  await js("window.__newSkillBody=document.querySelector('.skill-body').value;true");
  await tab(true); await tab(false);
  await check('new empty fields and starter instructions survive', "document.querySelector('.skill-name').value===''&&document.querySelector('.skill-description-input').value===''&&document.querySelector('.skill-body').value===window.__newSkillBody");
  for (const [name, description, body] of [['Work In Progress', '', 'Draft instructions'], ['partial-skill', 'Description', ''], ['', '', '']]) {
    await js(`document.querySelector('.skill-name').value=${JSON.stringify(name)};document.querySelector('.skill-description-input').value=${JSON.stringify(description)};document.querySelector('.skill-body').value=${JSON.stringify(body)};true`);
    await tab(true); await tab(false);
    await check('partial fields are not validated or lost on navigation', `document.querySelector('.skill-name').value===${JSON.stringify(name)}&&document.querySelector('.skill-description-input').value===${JSON.stringify(description)}&&document.querySelector('.skill-body').value===${JSON.stringify(body)}`);
  }
  await tab(true); await js("document.querySelector('.skill-raw').value='';true"); await tab(false);
  await check('empty raw Markdown is a valid editing state', "document.querySelector('.skill-name').value===''&&document.querySelector('.skill-description-input').value===''&&document.querySelector('.skill-body').value===''");
  await tab(true); await check('untouched empty raw draft round-trips exactly', "document.querySelector('.skill-raw').value===''");
  const partial = '---\nname: ""\nmetadata:\n  owner: user\n---\nPartial raw instructions';
  await js(`document.querySelector('.skill-raw').value=${JSON.stringify(partial)};true`); await tab(false); await tab(true);
  await check('partial raw draft and unknown frontmatter round-trip exactly', `document.querySelector('.skill-raw').value===${JSON.stringify(partial)}`);
  await js("document.querySelector('.skill-raw').value='';true"); await tab(false);
  await js("document.querySelector('.skill-editor .button-row .primary').click();true");
  await wait("document.querySelector('.skill-editor-status').textContent.includes('frontmatter')&&!document.querySelector('.skill-editor .button-row .primary').disabled");
  if (count() !== before) throw new Error('Saving an invalid skill changed the catalogue.');
  await check('failed Save leaves the draft open and editable', "document.querySelector('.skill-editor')&&!document.querySelector('.skill-name').disabled&&document.querySelector('.skill-name').value===''");
  await tab(true); await tab(false);
  await js('delete window.__newSkillBody;true');
}
