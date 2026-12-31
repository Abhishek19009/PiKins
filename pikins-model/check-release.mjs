import { BASE_URL } from './identity.mjs';
const url = new URL(BASE_URL);
if (url.protocol !== 'https:' || url.hostname.endsWith('.invalid') || url.hostname === 'localhost' || url.username || url.password || url.search || url.hash) {
  console.error('Release blocked: deploy pikins-model and replace BASE_URL in pikins-model/identity.mjs with its public HTTPS /v1 endpoint. PIKINS_MODEL_URL is a development override, not a shipped default.');
  process.exitCode = 1;
}
