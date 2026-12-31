import { COMPACTION_THRESHOLDS, DEFAULT_COMPACTION_TOKENS, compactionSettings, validCompactionThreshold } from '../../shared/app/compaction.js';

export function compactionPreferences(host: HTMLElement, value: unknown, send: (action: string, payload: unknown) => Promise<unknown>): void {
  const section = document.createElement('section'); section.className = 'settings-section'; section.setAttribute('aria-label', 'Compaction');
  const title = document.createElement('h3'); title.textContent = 'Compaction';
  const hint = document.createElement('p'); hint.className = 'form-hint';
  hint.textContent = 'Start background compaction at this many current-context tokens for Chief and all ordinary bots. K means 1,000 tokens. Smaller models still use Pi’s native near-limit/overflow safety compaction. DocFoo is unchanged.';
  const label = document.createElement('label'); label.className = 'docfoo-field'; label.textContent = 'Background compaction threshold';
  const select = document.createElement('select'); select.className = 'input'; select.id = 'compaction-threshold';
  for (const tokens of COMPACTION_THRESHOLDS) select.add(new Option(`${tokens / 1000}K${tokens === DEFAULT_COMPACTION_TOKENS ? ' (default)' : ''}`, String(tokens)));
  let saved = compactionSettings(value).thresholdTokens;
  select.value = String(saved); label.append(select);
  const save = document.createElement('button'); save.className = 'primary'; save.id = 'save-compaction'; save.textContent = 'Save compaction setting'; save.disabled = true;
  const status = document.createElement('p'); status.className = 'form-hint'; status.id = 'compaction-setting-status'; status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
  select.onchange = () => { save.disabled = !validCompactionThreshold(Number(select.value)) || Number(select.value) === saved; status.textContent = ''; };
  save.onclick = async () => {
    const thresholdTokens = Number(select.value); if (save.disabled || !validCompactionThreshold(thresholdTokens)) return;
    select.disabled = save.disabled = true;
    try {
      await send('settings:compaction', { thresholdTokens }); saved = thresholdTokens;
      status.textContent = 'Saved for all bots. Applies after the next successful reply; compaction already in progress continues.';
    } catch (error) { status.textContent = error instanceof Error ? error.message : String(error); }
    finally { select.disabled = false; save.disabled = Number(select.value) === saved; }
  };
  section.append(title, hint, label, save, status); host.append(section);
}
