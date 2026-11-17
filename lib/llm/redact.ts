/** Mask a key for display: "sk-or-v1-abc…8F2a" → "sk-or-••••••••8F2a" (FR-AI5). */
export function maskKey(key: string): string {
  const k = key.trim();
  if (k.length <= 8) return '••••••••';
  const prefix = /^([a-z]+-(?:[a-z]+-)?)/i.exec(k)?.[1] ?? '';
  return `${prefix.slice(0, 7)}••••••••${k.slice(-4)}`;
}

const TOKEN_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{8,}/g, // OpenAI / OpenRouter / Anthropic / DeepSeek style
  /\bAIza[0-9A-Za-z_-]{20,}/g, // Google
  /\bBearer\s+[A-Za-z0-9._~+/-]{8,}=*/gi,
  /([?&](?:key|api_key|apikey|access_token)=)[^&\s]+/gi,
];

/** Remove secrets from any text before it is shown, logged or stored. */
export function redact(text: string, secrets: string[] = []): string {
  let out = text;
  for (const s of secrets) {
    if (s && s.length >= 4) out = out.split(s).join('[redacted]');
  }
  for (const re of TOKEN_PATTERNS) {
    out = out.replace(re, (match, p1: unknown) => (typeof p1 === 'string' && match.startsWith(p1) ? `${p1}[redacted]` : '[redacted]'));
  }
  return out;
}

/** A user-safe error message (never a stack trace, never a key). */
export function safeErrorMessage(err: unknown, secrets: string[] = []): string {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : 'Unknown error';
  return redact(raw, secrets).slice(0, 300);
}
