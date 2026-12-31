const ASSETS = {
  pikins: { brandName: 'PiKins', monochrome: false },
  openai: { brandName: 'OpenAI', monochrome: true },
  anthropic: { brandName: 'Anthropic', monochrome: true },
  google: { brandName: 'Google', monochrome: false },
  gemini: { brandName: 'Google Gemini', monochrome: false },
  vertexai: { brandName: 'Vertex AI', monochrome: true },
  xai: { brandName: 'xAI', monochrome: true },
  groq: { brandName: 'Groq', monochrome: true },
  mistral: { brandName: 'Mistral AI', monochrome: false },
  meta: { brandName: 'Meta', monochrome: false },
  deepseek: { brandName: 'DeepSeek', monochrome: false },
  openrouter: { brandName: 'OpenRouter', monochrome: true },
  bedrock: { brandName: 'Amazon Bedrock', monochrome: true },
  azureai: { brandName: 'Azure AI', monochrome: false },
  githubcopilot: { brandName: 'GitHub Copilot', monochrome: true },
  antgroup: { brandName: 'Ant Group', monochrome: true },
  baseten: { brandName: 'Baseten', monochrome: true },
  cerebras: { brandName: 'Cerebras', monochrome: true },
  cloudflare: { brandName: 'Cloudflare', monochrome: false },
  fireworks: { brandName: 'Fireworks AI', monochrome: true },
  huggingface: { brandName: 'Hugging Face', monochrome: false },
  inferx: { brandName: 'InferX', monochrome: true },
  inception: { brandName: 'Inception', monochrome: true },
  llamacpp: { brandName: 'llama.cpp', monochrome: false },
  kimi: { brandName: 'Kimi', monochrome: true },
  minimax: { brandName: 'MiniMax', monochrome: false },
  moonshot: { brandName: 'Moonshot AI', monochrome: true },
  nvidia: { brandName: 'NVIDIA', monochrome: false },
  opencode: { brandName: 'OpenCode', monochrome: true },
  qwen: { brandName: 'Qwen', monochrome: false },
  radius: { brandName: 'Radius', monochrome: true },
  typesafe: { brandName: 'TypeSafe', monochrome: true },
  xiaomi: { brandName: 'Xiaomi MiMo', monochrome: true },
  together: { brandName: 'Together AI', monochrome: false },
  vercel: { brandName: 'Vercel', monochrome: true },
  zai: { brandName: 'Z.ai', monochrome: true },
} as const;
export type ProviderLogoAssetId = keyof typeof ASSETS;
export interface ProviderLogoMetadata {
  readonly assetId: ProviderLogoAssetId;
  readonly brandName: string;
  readonly monochrome: boolean;
}

const IDS = {
  'pikins': 'pikins',
  'openai': 'openai', 'openai-codex': 'openai', 'codex': 'openai',
  'anthropic': 'anthropic',
  'google': 'google', 'google-vertex': 'vertexai', 'vertexai': 'vertexai',
  'gemini': 'gemini', 'google-gemini': 'gemini', 'google-ai-studio': 'gemini',
  'xai': 'xai', 'grok': 'xai', 'groq': 'groq',
  'mistral': 'mistral', 'mistral-ai': 'mistral', 'deepseek': 'deepseek', 'meta': 'meta',
  'openrouter': 'openrouter',
  'amazon-bedrock': 'bedrock', 'aws-bedrock': 'bedrock', 'bedrock': 'bedrock',
  'azure-openai-responses': 'azureai', 'azure-openai': 'azureai', 'azure-ai': 'azureai', 'azure': 'azureai',
  'github-copilot': 'githubcopilot', 'githubcopilot': 'githubcopilot', 'copilot': 'githubcopilot',
  'ant-ling': 'antgroup', 'baseten': 'baseten', 'cerebras': 'cerebras',
  'cloudflare-ai-gateway': 'cloudflare', 'cloudflare-workers-ai': 'cloudflare', 'cloudflare': 'cloudflare',
  'fireworks': 'fireworks', 'huggingface': 'huggingface', 'hugging-face': 'huggingface',
  'inferx': 'inferx', 'inception': 'inception', 'llamacpp': 'llamacpp',
  'kimi-coding': 'kimi', 'kimi': 'kimi', 'minimax': 'minimax', 'minimax-cn': 'minimax',
  'moonshotai': 'moonshot', 'moonshotai-cn': 'moonshot', 'moonshot-ai': 'moonshot',
  'nvidia': 'nvidia', 'opencode': 'opencode', 'opencode-go': 'opencode',
  'qwen': 'qwen', 'qwen-token-plan': 'qwen', 'qwen-token-plan-cn': 'qwen', 'qwen-token-plan-individual': 'qwen',
  'radius': 'radius', 'typesafe': 'typesafe',
  'xiaomi': 'xiaomi', 'xiaomi-token-plan-ams': 'xiaomi', 'xiaomi-token-plan-cn': 'xiaomi', 'xiaomi-token-plan-sgp': 'xiaomi',
  'together': 'together', 'vercel-ai-gateway': 'vercel', 'vercel': 'vercel',
  'zai': 'zai', 'zai-coding-cn': 'zai',
} as const satisfies Readonly<Record<string, ProviderLogoAssetId>>;

export function getProviderLogoMetadata(providerId: string): ProviderLogoMetadata | undefined {
  const id = providerId.trim().toLowerCase();
  if (!Object.hasOwn(IDS, id)) return undefined;
  const assetId = IDS[id as keyof typeof IDS];
  return { assetId, ...ASSETS[assetId] };
}

function initials(value: string): string {
  const words = value.match(/[\p{L}\p{N}]+/gu) ?? [];
  return (words.length > 1 ? words.slice(0, 2).map(word => Array.from(word)[0]).join('') : Array.from(words[0] ?? '?').slice(0, 2).join('')).toUpperCase();
}

export function providerLogo(providerId: string, providerName?: string): HTMLElement {
  const container = document.createElement('span');
  container.className = 'provider-logo';
  container.setAttribute('aria-hidden', 'true');
  const metadata = getProviderLogoMetadata(providerId);
  if (!metadata) {
    container.className += ' provider-logo-fallback';
    container.textContent = initials(providerName?.trim() || providerId);
    return container;
  }
  if (metadata.monochrome) container.className += ' provider-logo-monochrome';
  const image = document.createElement('img');
  image.setAttribute('src', metadata.assetId === 'pikins' ? './assets/icon.svg' : `./assets/providers/${metadata.assetId}.svg`);
  image.setAttribute('alt', '');
  image.setAttribute('width', '24');
  image.setAttribute('height', '24');
  image.setAttribute('decoding', 'async');
  container.appendChild(image);
  return container;
}
