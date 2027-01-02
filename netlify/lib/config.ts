import { getEncryptionKey } from './crypto';
import { isSupportedPasswordHash } from './password';

export const DEFAULT_PORTFOLIO_URL = 'https://digitalwavesz.netlify.app';
export const DEFAULT_APP_URL = 'http://localhost:8888';

function clean(value: string | undefined): string {
  return (value || '').trim();
}

/** True only when running inside Netlify Functions / Lambda (not local dev servers). */
export function isHostedRuntime(): boolean {
  return Boolean(process.env.NETLIFY === 'true' || process.env.AWS_LAMBDA_FUNCTION_NAME || process.env.AWS_EXECUTION_ENV);
}

export function getEnvironmentName(): string {
  return clean(process.env.CONTEXT) || (isHostedRuntime() ? 'production' : 'development');
}

export function getAppUrl(): string {
  const raw = clean(process.env.APP_URL) || (isHostedRuntime() ? '' : DEFAULT_APP_URL);
  return raw.replace(/\/+$/, '');
}

export function getAppName(): string {
  return clean(process.env.AGENCY_NAME) || 'DigitalWave';
}

export function getProductName(): string {
  return 'DigitalWave Prospect AI';
}

export function getPortfolioUrl(): string {
  return (clean(process.env.AGENCY_PORTFOLIO_URL) || DEFAULT_PORTFOLIO_URL).replace(/\/+$/, '');
}

export function isSecureRequest(req: Request): boolean {
  if (isHostedRuntime()) return true;
  try {
    if (new URL(req.url).protocol === 'https:') return true;
  } catch {
    // ignore
  }
  return getAppUrl().startsWith('https://');
}

// ── Admin / session configuration ───────────────────────────────────────────────
export interface AdminConfig {
  configured: boolean;
  email: string | null;
  passwordHash: string | null;
  missing: string[];
  issue: string | null;
}

export function getAdminConfig(): AdminConfig {
  const email = clean(process.env.ADMIN_EMAIL).toLowerCase();
  const hash = clean(process.env.ADMIN_PASSWORD_HASH);
  const missing: string[] = [];
  let issue: string | null = null;

  if (!email) missing.push('ADMIN_EMAIL');
  else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) issue = 'ADMIN_EMAIL is not a valid email address.';
  if (!hash) missing.push('ADMIN_PASSWORD_HASH');
  else if (!isSupportedPasswordHash(hash)) issue = 'ADMIN_PASSWORD_HASH is not a valid scrypt hash. Generate one with npm run admin:hash.';

  const secret = clean(process.env.AUTH_SESSION_SECRET);
  if (!secret) missing.push('AUTH_SESSION_SECRET');
  else if (secret.length < 32) issue = 'AUTH_SESSION_SECRET must be at least 32 characters.';

  return {
    configured: missing.length === 0 && issue === null,
    email: email || null,
    passwordHash: hash || null,
    missing,
    issue,
  };
}

export function getSessionSecret(): string {
  const secret = clean(process.env.AUTH_SESSION_SECRET);
  if (secret.length < 32) {
    throw new Error('AUTH_SESSION_SECRET is not configured (minimum 32 characters)');
  }
  return secret;
}

export function getSessionTtlSeconds(): number {
  const hours = Number(process.env.SESSION_TTL_HOURS || 8);
  if (!Number.isFinite(hours)) return 8 * 3600;
  return Math.min(72, Math.max(1, Math.floor(hours))) * 3600;
}

// ── Google Sheets ───────────────────────────────────────────────────────────────
export interface SheetsConfig {
  configured: boolean;
  spreadsheetId: string;
  clientEmail: string;
  privateKey: string;
  missing: string[];
}

export function normalizePrivateKey(value: string): string {
  return value.replace(/\\n/g, '\n').trim();
}

export function getSheetsConfig(): SheetsConfig {
  const spreadsheetId = clean(process.env.GOOGLE_SHEETS_SPREADSHEET_ID);
  const clientEmail = clean(process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL);
  const privateKey = normalizePrivateKey(process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY || '');
  const missing: string[] = [];
  if (!spreadsheetId) missing.push('GOOGLE_SHEETS_SPREADSHEET_ID');
  if (!clientEmail) missing.push('GOOGLE_SERVICE_ACCOUNT_EMAIL');
  if (!privateKey) missing.push('GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY');
  return {
    configured: missing.length === 0,
    spreadsheetId,
    clientEmail,
    privateKey,
    missing,
  };
}

// ── Gmail OAuth ─────────────────────────────────────────────────────────────────
export interface GmailOAuthConfig {
  configured: boolean;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  missing: string[];
}

export function getGmailRedirectUri(): string {
  const explicit = clean(process.env.GOOGLE_REDIRECT_URI);
  if (explicit) return explicit;
  const base = getAppUrl();
  return base ? `${base}/api/gmail/callback` : '';
}

export function getGmailOAuthConfig(): GmailOAuthConfig {
  const clientId = clean(process.env.GOOGLE_CLIENT_ID);
  const clientSecret = clean(process.env.GOOGLE_CLIENT_SECRET);
  const redirectUri = getGmailRedirectUri();
  const missing: string[] = [];
  if (!clientId) missing.push('GOOGLE_CLIENT_ID');
  if (!clientSecret) missing.push('GOOGLE_CLIENT_SECRET');
  if (!redirectUri) missing.push('GOOGLE_REDIRECT_URI');
  return { configured: missing.length === 0, clientId, clientSecret, redirectUri, missing };
}

// ── Encryption ──────────────────────────────────────────────────────────────────
export function getEncryptionStatus(): { configured: boolean; message: string } {
  const configured = getEncryptionKey() !== null;
  return {
    configured,
    message: configured
      ? 'Token encryption key is configured (AES-256-GCM).'
      : 'TOKEN_ENCRYPTION_KEY is missing or shorter than 32 characters. Gmail cannot be connected until it is set.',
  };
}

// ── Other integrations ──────────────────────────────────────────────────────────
export function isPlacesConfigured(): boolean {
  return clean(process.env.GOOGLE_PLACES_API_KEY).length > 0;
}

export type LeadSearchProvider = 'google_places' | 'openstreetmap';
export type LeadSearchMode = 'auto' | LeadSearchProvider;

export interface LeadSearchConfig {
  mode: LeadSearchMode;
  provider: LeadSearchProvider;
  configured: boolean;
  label: string;
  free: boolean;
  missing: string[];
  message: string;
}

export function getLeadSearchMode(): LeadSearchMode {
  const raw = clean(process.env.LEAD_SEARCH_PROVIDER).toLowerCase();
  if (raw === 'osm' || raw === 'openstreetmap' || raw === 'open_street_map') return 'openstreetmap';
  if (raw === 'google' || raw === 'google_places' || raw === 'places') return 'google_places';
  return 'auto';
}

/**
 * Resolve the active lead-discovery source.
 * - auto (default): Google Places when GOOGLE_PLACES_API_KEY is set, otherwise the free OpenStreetMap provider.
 * - google_places: requires GOOGLE_PLACES_API_KEY.
 * - openstreetmap / osm: always uses the free OpenStreetMap provider (no API key or billing).
 */
export function getLeadSearchConfig(): LeadSearchConfig {
  const mode = getLeadSearchMode();
  const hasPlacesKey = isPlacesConfigured();
  const provider: LeadSearchProvider = mode === 'openstreetmap' || (mode === 'auto' && !hasPlacesKey) ? 'openstreetmap' : 'google_places';

  if (provider === 'openstreetmap') {
    return {
      mode,
      provider,
      configured: true,
      label: 'OpenStreetMap (free, no API key)',
      free: true,
      missing: [],
      message:
        'Free OpenStreetMap lead discovery is active (Nominatim geocoding + Overpass API). No API key or billing is required; results depend on local OpenStreetMap coverage.',
    };
  }

  if (!hasPlacesKey) {
    return {
      mode,
      provider,
      configured: false,
      label: 'Google Places API (New)',
      free: false,
      missing: ['GOOGLE_PLACES_API_KEY'],
      message: 'LEAD_SEARCH_PROVIDER is set to google_places, but GOOGLE_PLACES_API_KEY is missing. Add the key or switch LEAD_SEARCH_PROVIDER to osm for the free provider.',
    };
  }

  return {
    mode,
    provider,
    configured: true,
    label: 'Google Places API (New)',
    free: false,
    missing: [],
    message: 'Google Places API (New) key configured. Lead discovery is available.',
  };
}

export function isPageSpeedConfigured(): boolean {
  return clean(process.env.PAGESPEED_API_KEY).length > 0;
}

export interface AiConfig {
  configured: boolean;
  provider: 'openai' | 'openai-compatible' | 'ollama' | 'none';
  providerLabel: string;
  model: string | null;
  apiKey: string;
  baseUrl: string;
  reason: string | null;
}

function isLocalHostname(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname === '[::1]';
}

export function getAiConfig(): AiConfig {
  const rawProvider = clean(process.env.AI_PROVIDER).toLowerCase();
  const model = clean(process.env.AI_MODEL) || null;
  const apiKey = clean(process.env.AI_API_KEY);

  const disabled: AiConfig = {
    configured: false,
    provider: 'none',
    providerLabel: 'Deterministic fallback',
    model: null,
    apiKey: '',
    baseUrl: '',
    reason: null,
  };

  if (rawProvider === 'none' || rawProvider === 'disabled' || rawProvider === 'off') {
    return { ...disabled, reason: 'AI is disabled via AI_PROVIDER.' };
  }

  if (rawProvider === 'ollama') {
    const baseUrl = (clean(process.env.AI_BASE_URL) || 'http://localhost:11434').replace(/\/+$/, '');
    if (!model) return { ...disabled, provider: 'ollama', providerLabel: 'Ollama', reason: 'AI_MODEL is required for Ollama.' };
    try {
      const parsed = new URL(baseUrl);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw new Error('bad protocol');
      if (isHostedRuntime() && parsed.protocol !== 'https:') {
        return { ...disabled, provider: 'ollama', providerLabel: 'Ollama', model, reason: 'Hosted Ollama endpoints must use HTTPS.' };
      }
      if (isHostedRuntime() && isLocalHostname(parsed.hostname)) {
        return { ...disabled, provider: 'ollama', providerLabel: 'Ollama', model, reason: 'A serverless function cannot reach localhost Ollama. Expose it via a secure HTTPS endpoint.' };
      }
    } catch {
      return { ...disabled, provider: 'ollama', providerLabel: 'Ollama', model, reason: 'AI_BASE_URL is not a valid URL.' };
    }
    return {
      configured: true,
      provider: 'ollama',
      providerLabel: 'Ollama (local / self-hosted)',
      model,
      apiKey,
      baseUrl,
      reason: null,
    };
  }

  const provider: AiConfig['provider'] =
    rawProvider === 'openai' ? 'openai' : rawProvider === 'openai-compatible' || rawProvider === 'compatible' || rawProvider === ''
      ? rawProvider === ''
        ? 'openai'
        : 'openai-compatible'
      : 'none';
  if (provider === 'none') {
    return { ...disabled, reason: `Unsupported AI_PROVIDER "${rawProvider}". Use openai, openai-compatible, ollama or none.` };
  }
  if (!apiKey || !model) {
    return {
      ...disabled,
      provider,
      providerLabel: provider === 'openai' ? 'OpenAI-compatible' : 'OpenAI-compatible provider',
      model,
      reason: 'AI_API_KEY and AI_MODEL are required to enable AI. Deterministic fallback is active.',
    };
  }
  const baseUrl = (clean(process.env.AI_BASE_URL) || 'https://api.openai.com/v1').replace(/\/+$/, '');
  try {
    const parsed = new URL(baseUrl);
    if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && !isHostedRuntime() && isLocalHostname(parsed.hostname))) {
      return { ...disabled, provider, providerLabel: 'OpenAI-compatible', model, reason: 'AI_BASE_URL must use HTTPS (HTTP is only allowed for localhost during local development).' };
    }
  } catch {
    return { ...disabled, provider, providerLabel: 'OpenAI-compatible', model, reason: 'AI_BASE_URL is not a valid URL.' };
  }
  return {
    configured: true,
    provider,
    providerLabel: provider === 'openai' ? 'OpenAI-compatible' : 'OpenAI-compatible provider',
    model,
    apiKey,
    baseUrl,
    reason: null,
  };
}
