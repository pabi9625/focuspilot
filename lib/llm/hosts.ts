// Pure data (no chrome/browser APIs): imported by wxt.config.ts for the manifest.

/** Known provider API domains → `host_permissions` (FR-AI6). */
export const PROVIDER_HOST_PERMISSIONS = [
  'https://openrouter.ai/*',
  'https://api.openai.com/*',
  'https://api.anthropic.com/*',
  'https://api.deepseek.com/*',
  'https://generativelanguage.googleapis.com/*',
  'https://*.openai.azure.com/*',
  'https://*.cognitiveservices.azure.com/*',
];

/** Custom OpenAI-compatible base URLs → requested at runtime when saved (FR-AI6). */
export const OPTIONAL_HOST_PERMISSIONS = ['https://*/*', 'http://localhost/*', 'http://127.0.0.1/*'];

/** Origin match pattern for a custom base URL, e.g. "http://localhost:11434/v1" → "http://localhost/*". */
export function originPatternFor(baseUrl: string): string {
  const u = new URL(baseUrl);
  return `${u.protocol}//${u.hostname}/*`;
}
