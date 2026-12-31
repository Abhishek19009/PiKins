import { MODEL_KEY, DEFAULT_THINKING } from './identity.mjs';

export function defaultThinking(levels = []) {
  return levels.includes(DEFAULT_THINKING) ? DEFAULT_THINKING : levels.includes('off') ? 'off' : levels[0] ?? '';
}

export function initialSelection(last, models) {
  if (last) {
    const model = models.find(item => item.key === last.modelKey);
    const supported = model?.levels ?? ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
    return model ? { modelKey: model.key, thinking: supported.includes(last.thinking) ? last.thinking : model.key === MODEL_KEY ? defaultThinking(supported) : '' } : { modelKey: '', thinking: '' };
  }
  const model = models.find(item => item.key === MODEL_KEY);
  return model ? { modelKey: model.key, thinking: defaultThinking(model.levels) } : { modelKey: '', thinking: '' };
}

export function applyDocfooDefaults(data, models, preferred) {
  let changed = false;
  for (const [field, thinkingField, vision] of [['answerModelKey', 'answerThinking', false], ['readerModelKey', 'readerThinking', true]]) {
    if (data[field]) continue;
    const eligible = models.filter(model => !vision || model.vision);
    const model = eligible.find(model => model.key === MODEL_KEY) ?? eligible.find(model => model.key === preferred) ?? eligible[0];
    if (!model) continue;
    data[field] = model.key;
    if (model.key === MODEL_KEY) data[thinkingField] = defaultThinking(model.levels);
    changed = true;
  }
  return changed;
}

export function applyUnsetDefaults(bots) {
  for (const bot of bots) {
    if (bot.id === 'builtin-docfoo' || bot.modelKey || bot.defaultModelKey || bot.sessionModelKey) continue;
    bot.modelKey = bot.defaultModelKey = MODEL_KEY;
    bot.thinking = bot.defaultThinking = DEFAULT_THINKING;
  }
}
