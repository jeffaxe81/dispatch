/**
 * R030 / R077 — Redação centralizada de segredos e credenciais para logs da API e do navegador.
 *
 * Remove chaves sensíveis (tokens, senhas, cookies, segredos HMAC, cabeçalhos Authorization)
 * e padrões inline (Bearer, JWT, hashes scrypt$) sem lançar erro em referências circulares.
 */
const SENSITIVE_KEY_RE =
  /(authorization|cookie|credential|password|passwd|secret|token|api[_-]?key|private[_-]?key|hmac|signature|session[_-]?hash|jti)/i;

const INLINE_SECRET_PATTERNS: readonly [RegExp, string][] = [
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}\b/gi, "Bearer [REDACTED]"],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, "[REDACTED_JWT]"],
  [/\bscrypt\$[A-Za-z0-9_-]+\$[A-Za-z0-9_-]+\b/g, "[REDACTED_HASH]"],
];

export function redactStringForLog(input: string): string {
  let result = input;
  for (const [pattern, replacement] of INLINE_SECRET_PATTERNS) {
    result = result.replace(pattern, replacement);
  }
  return result;
}

export function redactSecretsForLog(value: unknown, seen = new WeakSet<object>()): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === "string") return redactStringForLog(value);
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Error) {
    return {
      name: value.name,
      message: redactStringForLog(value.message),
    };
  }
  if (typeof value !== "object") return "[REDACTED]";
  if (seen.has(value)) return "[CIRCULAR]";
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map(item => redactSecretsForLog(item, seen));
  }

  const output: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEY_RE.test(key)) {
      output[key] = "[REDACTED]";
    } else {
      output[key] = redactSecretsForLog(entry, seen);
    }
  }
  return output;
}
