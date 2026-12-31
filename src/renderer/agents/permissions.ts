import type { SessionPermissions } from '../../shared/security/permissions.js';
const node = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = '') => { const el = document.createElement(tag); el.className = cls; el.textContent = text; return el; };
export function botPermissions(host: HTMLElement, botId: string, send: (name: string, payload?: unknown) => Promise<unknown>): void {
  const section = node('section', 'bot-permissions'); section.id = 'bot-permissions';
  const list = node('div', 'permission-grants'), status = node('p', 'form-hint', 'Loading session permissions…'), reset = node('button', 'secondary', 'Reset permissions'); reset.id = 'permissions-reset'; reset.disabled = true;
  status.setAttribute('role', 'status');
  section.append(node('h3', '', 'Permissions · this app session'), node('p', 'form-hint', 'Remembered consent belongs only to this bot and ends when PiKins exits. File deletion, project scripts and external plugin writes always ask. Revoking affects future actions; it cannot undo a completed action.'), list, reset, status); host.append(section);
  const draw = (value: SessionPermissions) => {
    list.replaceChildren(); reset.disabled = !value.all && !value.tools.length;
    const row = (label: string, tool: string) => {
      const item = node('div', 'permission-grant'), revoke = node('button', 'text-button', 'Revoke'); revoke.dataset.permissionTool = tool;
      revoke.onclick = async () => { revoke.disabled = true; try { draw(await send('permissions:revoke', { botId, tool }) as SessionPermissions); } catch (error) { status.textContent = error instanceof Error ? error.message : String(error); revoke.disabled = false; } };
      item.append(node('span', '', label), revoke); list.append(item);
    };
    if (value.all) row('All supported actions except high-risk', '*');
    for (const tool of value.tools) row(tool==='document_execute' ? 'Document Python execution · filesystem/network access' : `${tool.replace(/_/g, ' ')}${value.all ? ' · also covered by broad grant' : ''}`, tool);
    status.textContent = value.all || value.tools.length ? 'Saved only in memory for this app session. Workspace/privacy/account restrictions still apply.' : 'No remembered permissions. Each gated action asks for approval.';
  };
  reset.onclick = async () => { reset.disabled = true; try { draw(await send('permissions:revoke', { botId }) as SessionPermissions); } catch (error) { status.textContent = error instanceof Error ? error.message : String(error); reset.disabled = false; } };
  void send('permissions:get', { botId }).then(value => { if (section.isConnected) draw(value as SessionPermissions); }).catch(error => { if (section.isConnected) status.textContent = error instanceof Error ? error.message : String(error); });
}
