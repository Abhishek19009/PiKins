export const PANEL_SERVICE = 'pikins-model-switch-ui';
export const PANEL_PROTOCOL = 2;

export function listenLoopback(server, port) {
  return new Promise((resolve, reject) => {
    const failed = error => { server.removeListener('listening', listening); reject(error); };
    const listening = () => { server.removeListener('error', failed); resolve(); };
    server.once('error', failed); server.once('listening', listening);
    server.listen(port, '127.0.0.1');
  });
}

export async function inspectPanel(url, revision, { request = fetch } = {}) {
  try {
    const response = await request(`${url}/ping`, { headers: { Connection: 'close' }, signal: AbortSignal.timeout(2000), redirect: 'error' });
    if (!response.ok) return null;
    const data = await response.json();
    if (data.service !== PANEL_SERVICE || ![1, PANEL_PROTOCOL].includes(data.protocol)) return null;
    return data.protocol === PANEL_PROTOCOL && data.revision === revision ? 'current' : 'stale';
  } catch { return null; }
}

export async function stopStalePanel(url, { request = fetch } = {}) {
  const response = await request(url, { headers: { Connection: 'close' }, signal: AbortSignal.timeout(5000), redirect: 'error' });
  if (!response.ok) throw new Error('Could not open the outdated panel for a safe restart. Close its console manually, then relaunch.');
  const html = await response.text();
  const token = html.match(/<meta\s+name="operator-token"\s+content="([a-f0-9]{64})"\s*\/?>/i)?.[1];
  if (!token) throw new Error('Could not authenticate the outdated panel for a safe restart. Close its console manually, then relaunch.');
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Connection: 'close' };
  const stateResponse = await request(`${url}/api/state`, { headers, signal: AbortSignal.timeout(5000), redirect: 'error' });
  if (!stateResponse.ok) throw new Error('Could not confirm whether the outdated panel is busy. It has not been stopped.');
  const state = await stateResponse.json();
  if (state.busy !== false) throw new Error('The outdated panel is running a model update. Wait for it to finish, then relaunch. It has not been interrupted.');
  const shutdown = await request(`${url}/api/shutdown`, { method: 'POST', headers, body: '{}', signal: AbortSignal.timeout(5000), redirect: 'error' });
  if (shutdown.status === 409) throw new Error('The outdated panel started a model update. Wait for it to finish, then relaunch. It has not been interrupted.');
  if (!shutdown.ok || (await shutdown.json()).ok !== true) throw new Error('The outdated panel could not be shut down safely. Close its console when idle, then relaunch.');
}
