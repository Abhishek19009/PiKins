import { researchSettings } from '../../shared/app/research.js';
import { speechSettings, type SpeechStatus } from '../../shared/speech/speech.js';
import type { AppData } from '../../shared/contracts/ipc.js';
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = '') => { const node = document.createElement(tag); node.className = className; node.textContent = text; return node; };
const field = (label: string, control: HTMLElement) => { const node = el('label', 'field'); node.append(el('span', '', label), control); return node; };
export function researchSpeechSettings(host: HTMLElement, data: AppData, send: (name: string, payload?: unknown) => Promise<unknown>, changed: () => Promise<void>, providers: () => void): void {
  const search = researchSettings(data.research), research = el('section', 'integration-settings'); research.id = 'research-settings';
  const searchEnabled = el('input'), searchLabel = el('label', 'integration-toggle'), provider = el('select', 'input');
  searchEnabled.type = 'checkbox'; searchEnabled.checked = search.enabled; searchEnabled.id = 'research-enabled'; searchLabel.append(searchEnabled, el('span', '', 'Enable API web research for all ordinary bots'));
  provider.id = 'research-provider'; provider.add(new Option('Parallel first → Exa fallback', 'parallel')); provider.add(new Option('Exa first → Parallel fallback', 'exa')); provider.value = search.provider;
  const researchSave = el('button', 'primary', 'Save research settings'), researchStatus = el('p', 'form-hint'); researchSave.id = 'research-save'; researchStatus.setAttribute('role', 'status');
  research.append(el('h3', '', 'Web research'), searchLabel, field('Preferred keyless provider', provider), el('p', 'form-hint', 'Fast search and public-page reading without opening a browser. Queries/URLs go to the selected provider; the alternate is tried once on a transient failure. Free tiers have rate limits. Both failing requires your go-ahead before browser search.'), researchSave, researchStatus); host.append(research);
  researchSave.onclick = async () => { researchSave.disabled = true; try { await send('settings:research', { enabled: searchEnabled.checked, provider: provider.value }); await changed(); researchStatus.textContent = 'Saved for existing and future bots.'; } catch (error) { researchStatus.textContent = String(error instanceof Error ? error.message : error); } finally { researchSave.disabled = false; } };

  const settings = speechSettings(data.speech), speech = el('section', 'integration-settings'); speech.id = 'speech-settings';
  const enabled = el('input'), enableLabel = el('label', 'integration-toggle'); enabled.type = 'checkbox'; enabled.id = 'speech-enabled'; enabled.checked = settings.enabled; enableLabel.append(enabled, el('span', '', 'Enable speech to text'));
  const model = el('select', 'input'); model.id = 'speech-model';
  const refresh = el('button', 'secondary model-refresh', 'Refresh transcription models'); refresh.id = 'speech-refresh';
  const modelRow = el('div', 'integration-model-row'); modelRow.append(model, refresh);
  const connect = el('button', 'text-button', 'Configure OpenRouter'), auth = el('p', 'form-hint'); connect.id = 'speech-configure-openrouter'; connect.onclick = providers; auth.id = 'speech-connection-status'; auth.hidden = true;
  const save = el('button', 'primary', 'Save speech settings'), status = el('p', 'form-hint'); save.id = 'speech-save'; status.id = 'speech-settings-status'; status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
  const models = (value: SpeechStatus) => {
    const selected = model.value || settings.model; model.replaceChildren();
    for (const entry of value.models) model.add(new Option(entry.name, entry.id));
    if (![...model.options].some(option => option.value === selected)) model.add(new Option(`${selected} · selected, not in cached catalogue`, selected));
    model.value = selected;
    auth.textContent = value.configured ? '' : 'OpenRouter is not configured.';
    auth.hidden = value.configured;
  };
  model.add(new Option(settings.model, settings.model)); model.value = settings.model;
  const actions = el('div', 'button-row'); actions.append(save, connect);
  speech.append(el('h3', '', 'Speech to text'), enableLabel, field('Transcription model · OpenRouter only', modelRow), el('p', 'form-hint', 'Manage the hold-to-talk shortcut in the Shortcuts tab.'), auth, el('p', 'form-hint', 'Transcripts go to your draft. Audio is sent to OpenRouter and discarded locally.'), actions, status); host.append(speech);
  save.onclick = async () => { save.disabled = true; try { await send('settings:speech', { enabled: enabled.checked, model: model.value }); await changed(); status.textContent = 'Speech settings saved.'; } catch (error) { status.textContent = error instanceof Error ? error.message : String(error); } finally { save.disabled = false; } };
  refresh.onclick = async () => { refresh.disabled = true; status.textContent = 'Refreshing OpenRouter Transcription catalogue…'; try { const value = await send('speech:models-refresh') as SpeechStatus; if (!speech.isConnected) return; models(value); status.textContent = `Loaded ${value.models.length} transcription models. Selection preserved.`; } catch (error) { status.textContent = `Refresh failed; cached models and selection preserved. ${error instanceof Error ? error.message : String(error)}`; } finally { refresh.disabled = false; } };
  void send('speech:status').then(value => { if (speech.isConnected) models(value as SpeechStatus); }).catch(error => { if (speech.isConnected) status.textContent = error instanceof Error ? error.message : String(error); });
}
