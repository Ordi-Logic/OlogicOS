import { ollama } from './ollama.js';
import { openai } from './openai.js';
import { anthropic } from './anthropic.js';

const PROVIDERS = { ollama, 'openai-compatible': openai, anthropic };
export { LlmError } from './common.js';

/** Adaptateur du `providerType` (Ollama par défaut). */
export const providerOf = (type) => PROVIDERS[type] ?? PROVIDERS.ollama;
export const PROVIDER_TYPES = Object.keys(PROVIDERS);
