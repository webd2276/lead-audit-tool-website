const SECRET_ENV_NAMES = [
  'AUTH_SESSION_SECRET',
  'ADMIN_PASSWORD_HASH',
  'GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY',
  'GOOGLE_CLIENT_SECRET',
  'GOOGLE_PLACES_API_KEY',
  'PAGESPEED_API_KEY',
  'AI_API_KEY',
  'TOKEN_ENCRYPTION_KEY',
];

const SECRET_PATTERNS: RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{10,}/gi,
  /\bya29\.[A-Za-z0-9._-]+/g,
  /\bAIza[0-9A-Za-z_-]{20,}/g,
  /\bsk-[A-Za-z0-9_-]{16,}/g,
  /("?(?:access_token|refresh_token|id_token|client_secret|private_key|api_key|password)"?\s*[:=]\s*"?)[^",\s}]+/gi,
];

/** Remove known secret values and common credential shapes from a log string. */
export function redactString(input: string, extraSecrets: string[] = []): string {
  let output = String(input);
  const envSecrets = SECRET_ENV_NAMES.map((name) => process.env[name]).filter(
    (value): value is string => typeof value === 'string' && value.length >= 6,
  );
  for (const secret of [...envSecrets, ...extraSecrets]) {
    if (!secret) continue;
    const candidates = [secret];
    if (secret.includes('\\n')) candidates.push(secret.replace(/\\n/g, '\n'));
    for (const candidate of candidates) {
      if (candidate.length >= 6) output = output.split(candidate).join('[REDACTED]');
    }
  }
  for (const pattern of SECRET_PATTERNS) {
    output = output.replace(pattern, (match, prefix) => (typeof prefix === 'string' ? `${prefix}[REDACTED]` : '[REDACTED]'));
  }
  return output;
}

export function sanitizeError(error: unknown): Record<string, unknown> {
  if (error instanceof Error) {
    const record: Record<string, unknown> = {
      name: error.name,
      message: redactString(error.message || ''),
    };
    const maybe = error as Error & { code?: unknown; status?: unknown; response?: { status?: number } };
    if (typeof maybe.code === 'string' || typeof maybe.code === 'number') record.code = maybe.code;
    if (typeof maybe.status === 'number') record.status = maybe.status;
    if (maybe.response && typeof maybe.response.status === 'number') record.upstream_status = maybe.response.status;
    return record;
  }
  return { message: redactString(typeof error === 'string' ? error : JSON.stringify(error)) };
}

function write(level: 'info' | 'warn' | 'error', message: string, meta?: Record<string, unknown>) {
  const payload: Record<string, unknown> = {
    level,
    ts: new Date().toISOString(),
    message: redactString(message),
  };
  if (meta) {
    for (const [key, value] of Object.entries(meta)) {
      if (value === undefined) continue;
      if (typeof value === 'string') payload[key] = redactString(value);
      else if (value instanceof Error) payload[key] = sanitizeError(value);
      else payload[key] = value;
    }
  }
  const line = JSON.stringify(payload);
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
}

export const logger = {
  info: (message: string, meta?: Record<string, unknown>) => write('info', message, meta),
  warn: (message: string, meta?: Record<string, unknown>) => write('warn', message, meta),
  error: (message: string, meta?: Record<string, unknown>) => write('error', message, meta),
};
