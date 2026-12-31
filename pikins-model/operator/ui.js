'use strict';

class ModelPicker {
  constructor(root, { onEditing = () => {} } = {}) {
    this.root = root;
    this.select = root.querySelector('select');
    this.input = root.querySelector('[role=combobox]');
    this.toggle = root.querySelector('button');
    this.list = root.querySelector('[role=listbox]');
    this.status = root.querySelector('[role=status]');
    this.onEditing = onEditing;
    this.rows = []; this.visible = []; this.active = -1;
    this.opened = false; this.pending = false;
    this.input.addEventListener('focus', () => this.open());
    this.input.addEventListener('click', () => this.open());
    this.input.addEventListener('input', () => {
      if (!this.opened) this.open(false);
      this.pending = true;
      this.render(this.input.value);
      this.onEditing();
    });
    this.input.addEventListener('keydown', event => this.keydown(event));
    this.toggle.addEventListener('pointerdown', event => event.preventDefault());
    this.toggle.addEventListener('click', () => {
      if (this.opened) this.close();
      else { this.input.focus(); this.open(); }
    });
    this.list.addEventListener('pointerdown', event => event.preventDefault());
    document.addEventListener('pointerdown', event => { if (!root.contains(event.target)) this.close(); });
    root.addEventListener('focusout', () => queueMicrotask(() => {
      if (!root.contains(document.activeElement)) this.close();
    }));
    this.select.addEventListener('change', () => this.sync());
    this.sync();
  }

  sync() {
    this.rows = Array.from(this.select.options).filter(option => option.value).map(option => ({
      key: option.value, label: option.textContent,
      search: option.dataset.search ?? option.textContent,
      group: option.parentElement.tagName === 'OPTGROUP' ? option.parentElement.label : '',
    }));
    this.close(false);
    this.setDisabled(this.select.disabled);
  }

  setDisabled(disabled) {
    this.select.disabled = disabled;
    this.input.disabled = disabled;
    this.toggle.disabled = disabled;
    if (disabled) this.close(false);
  }

  open(clear = true) {
    if (this.input.disabled || this.opened) return;
    this.opened = true;
    if (clear) this.input.value = '';
    this.list.hidden = false;
    this.input.setAttribute('aria-expanded', 'true');
    this.render(this.input.value);
  }

  close(notify = true) {
    const pending = this.pending;
    this.opened = false; this.pending = false;
    this.list.hidden = true;
    this.input.setAttribute('aria-expanded', 'false');
    this.input.removeAttribute('aria-activedescendant');
    this.input.value = this.rows.find(row => row.key === this.select.value)?.label ?? '';
    this.input.placeholder = this.rows.length ? 'Search provider, model name or ID…' : this.select.options[0]?.textContent ?? 'No configured models';
    if (notify && pending) this.onEditing();
  }

  render(query) {
    const words = query.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
    this.visible = this.rows.filter(row => words.every(word => row.search.toLocaleLowerCase().includes(word)));
    const selected = this.visible.findIndex(row => row.key === this.select.value);
    this.active = selected < 0 ? 0 : selected;
    this.list.replaceChildren();
    let group, groupName;
    for (const [index, row] of this.visible.entries()) {
      if (row.group && groupName !== row.group) {
        groupName = row.group;
        group = document.createElement('div'); group.setAttribute('role', 'group'); group.setAttribute('aria-label', row.group);
        const heading = document.createElement('div'); heading.className = 'model-provider'; heading.textContent = row.group;
        group.append(heading); this.list.append(group);
      }
      const option = document.createElement('div');
      option.id = `model-option-${index}`; option.className = 'model-option'; option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', String(row.key === this.select.value)); option.textContent = row.label;
      option.addEventListener('click', () => this.choose(index));
      (row.group ? group : this.list).append(option);
    }
    if (!this.visible.length) {
      const empty = document.createElement('div'); empty.className = 'model-empty'; empty.textContent = 'No matching configured models';
      this.list.append(empty);
    }
    this.status.textContent = `${this.visible.length} matching model${this.visible.length === 1 ? '' : 's'}`;
    this.highlight();
  }

  highlight() {
    for (const [index, option] of Array.from(this.list.querySelectorAll('[role=option]')).entries()) option.classList.toggle('is-active', index === this.active);
    const active = this.list.querySelector(`#model-option-${this.active}`);
    if (active) {
      this.input.setAttribute('aria-activedescendant', active.id);
      active.scrollIntoView({ block: 'nearest' });
    } else this.input.removeAttribute('aria-activedescendant');
  }

  choose(index) {
    if (this.input.disabled || !this.visible[index]) return;
    this.select.value = this.visible[index].key;
    this.close(false);
    this.select.dispatchEvent(new Event('change', { bubbles: true }));
    this.onEditing();
  }

  keydown(event) {
    if (event.isComposing) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!this.opened) this.open();
      else if (this.visible.length) this.active = (this.active + (event.key === 'ArrowDown' ? 1 : -1) + this.visible.length) % this.visible.length;
      this.highlight();
    } else if (event.key === 'Enter' && this.opened) {
      event.preventDefault(); this.choose(this.active);
    } else if (event.key === 'Escape' && this.opened) {
      event.preventDefault(); event.stopPropagation(); this.close();
    } else if (event.key === 'Tab') this.close();
  }
}

const token = document.querySelector('meta[name=operator-token]').content;
const $ = id => document.getElementById(id);
let catalogue = [], busy = false, loading = false, polling, closed = false;
const picker = new ModelPicker($('model-picker'), { onEditing: controls });

async function api(path, body) {
  const response = await fetch(path, { method: body === undefined ? 'GET' : 'POST', headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || `Request failed (HTTP ${response.status}).`);
  return result;
}
function report(message) { $('progress').hidden = false; $('error').hidden = false; $('error').textContent = message; }
function controls() {
  if (closed) { picker.close(false); for (const control of document.querySelectorAll('button,input,select')) control.disabled = true; return; }
  $('update').disabled = busy || loading || picker.pending || !$('models').value;
  picker.setDisabled(busy || loading || !catalogue.length);
  $('refresh').disabled = busy || loading; $('close').disabled = busy;
  $('price-sort').disabled = busy;
}
const money = value => `$${value.toLocaleString(undefined, { maximumFractionDigits: 6 })}`;
const priceLabel = model => model.pricing ? `${money(model.pricing.input)} / ${money(model.pricing.output)}` : 'pricing unknown';
function details() {
  const model = catalogue.find(model => model.key === $('models').value);
  $('details').textContent = model ? `${model.providerName} · ${model.id}\n${priceLabel(model)} per 1M tokens · context ${model.contextWindow.toLocaleString()} · native output ${model.maxTokens.toLocaleString()}\n${model.reasoning ? 'Reasoning' : 'No reasoning'} · ${model.input.includes('image') ? 'Text + images' : 'Text only'} · Worker limits remain unchanged.` : 'No model selected. Refresh the list or search in the model selector.';
  controls();
}
function render(preferred = $('models').value) {
  const byPrice = $('price-sort').checked;
  const rows = [...catalogue];
  rows.sort((a, b) => byPrice ? (a.pricing ? a.pricing.input + a.pricing.output : Infinity) - (b.pricing ? b.pricing.input + b.pricing.output : Infinity) || a.name.localeCompare(b.name) : a.providerName.localeCompare(b.providerName) || a.name.localeCompare(b.name));
  $('models').replaceChildren();
  let group, provider;
  for (const model of rows) {
    if (!byPrice && provider !== model.provider) { provider = model.provider; group = document.createElement('optgroup'); group.label = model.providerName; $('models').append(group); }
    const option = new Option(`${model.name} — ${priceLabel(model)}${byPrice ? ` · ${model.providerName}` : ''}`, model.key);
    option.dataset.search = `${model.providerName} ${model.provider} ${model.name} ${model.id}`;
    (byPrice ? $('models') : group).append(option);
  }
  if (!rows.length) $('models').append(new Option('No configured models available', ''));
  if (rows.some(model => model.key === preferred)) $('models').value = preferred;
  else $('models').value = rows[0]?.key ?? '';
  picker.sync();
  details();
}
async function loadModels(force = false) {
  loading = true; controls(); $('notice').textContent = 'Loading configured models…';
  try {
    const data = await api(force ? '/api/refresh' : '/api/models', force ? {} : undefined);
    catalogue = data.models; $('warnings').textContent = data.warnings.join('\n');
    const current = await api('/api/state'); showCurrent(current.current);
    render(current.current.modelKey ?? catalogue.find(model => model.id === current.current.providerModel)?.key);
    $('notice').textContent = `${catalogue.length} compatible models. Set new API environment variables before launching the panel.`;
    showJob(current.job); busy = current.busy;
    if (busy) startPolling();
  } catch (error) { report(error.message); $('notice').textContent = 'Could not load the panel. See the error above.'; }
  finally { loading = false; controls(); }
}
function showCurrent(current) {
  $('current').textContent = current.providerModel;
  $('endpoint').textContent = current.publicUrl; $('endpoint').href = current.publicUrl;
}
function showJob(job) {
  if (!job) return;
  $('progress').hidden = false;
  $('status').textContent = job.status === 'running' ? 'Updating Worker…' : job.status === 'done' ? 'Worker updated' : 'Update failed';
  $('steps').replaceChildren(...job.messages.map(entry => { const li = document.createElement('li'); li.textContent = entry.text; return li; }));
  $('error').hidden = !job.error; $('error').textContent = job.error || '';
  if (job.status === 'done') $('notice').textContent = `Active version: ${job.version}. Refresh models in the PiKins app to update its capabilities.`;
}
function startPolling() {
  if (polling) return;
  polling = setInterval(async () => {
    try {
      const state = await api('/api/state'); busy = state.busy; showJob(state.job); showCurrent(state.current); controls();
      if (!busy) { clearInterval(polling); polling = undefined; }
    } catch (error) {
      report(`${error.message}\nThe console may still be updating the Worker. Do not start another update until its state is confirmed.`);
    }
  }, 1000);
}
$('refresh').onclick = () => loadModels(true);
$('price-sort').onchange = () => render(); $('models').onchange = details;
$('update').onclick = async () => {
  const model = catalogue.find(model => model.key === $('models').value);
  if (!model || busy || loading || picker.pending) return;
  if (!confirm(`Test and deploy ${model.providerName} / ${model.id}?\n\nThis performs a small real model request and uses upstream quota.`)) return;
  busy = true; controls(); $('error').hidden = true;
  try { const job = await api('/api/switch', { modelKey: model.key }); showJob(job); startPolling(); }
  catch (error) {
    report(error.message);
    try {
      const state = await api('/api/state'); busy = state.busy;
      if (state.job) showJob(state.job);
      if (busy) startPolling();
    } catch { busy = true; report(`${error.message}\nCould not confirm whether the update started. Keep the console open and reload the panel to reconnect.`); }
    controls();
  }
};
$('close').onclick = async () => {
  try { await api('/api/shutdown', {}); if (polling) clearInterval(polling); $('notice').textContent = 'Panel closed. You can close this browser tab.'; document.body.classList.add('closed'); closed = true; controls(); }
  catch (error) { report(error.message); }
};
void loadModels();
