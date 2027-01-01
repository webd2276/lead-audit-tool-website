import type { GmailStatus, Lead } from '../../../shared/types';
import { getGmailOAuthConfig } from '../config';
import { decryptSecret, encryptSecret, getEncryptionKey } from '../crypto';
import { AppError, badGateway, configError, unprocessable } from '../errors';
import { createOAuthState } from '../gmail/oauth-state';
import { logger } from '../logger';
import type { CrmRepository } from '../repository/types';
import { logActivity, newId, nowIso, safeJsonParse } from './helpers';
import { GMAIL_SYNC_KEY, GMAIL_TOKEN_KEY, getAppSettings } from './settings';

export const GMAIL_SCOPES = [
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/gmail.readonly',
] as const;

const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
const GMAIL_API = 'https://gmail.googleapis.com/gmail/v1/users/me';
const GOOGLE_API_TIMEOUT_MS = 12000;

export interface GmailTokenRecord {
  refresh_token: string;
  access_token: string | null;
  access_token_expires_at: number | null;
  email: string;
  scopes: string[];
  connected_at: string;
  connected_by: string;
  invalid: boolean;
  invalid_reason: string | null;
}

export interface GmailSyncState {
  last_reply_sync_at: string | null;
  last_reply_sync_result: { checked: number; replies_found: number } | null;
}

// ── Token storage ───────────────────────────────────────────────────────────────
export async function readGmailTokenRecord(repo: CrmRepository): Promise<GmailTokenRecord | null> {
  const settings = await repo.getSettings();
  const raw = settings[GMAIL_TOKEN_KEY];
  if (!raw) return null;
  if (getEncryptionKey() === null) return null;
  try {
    const parsed = safeJsonParse<Partial<GmailTokenRecord>>(decryptSecret(raw), {});
    if (!parsed || typeof parsed.refresh_token !== 'string' || typeof parsed.email !== 'string') return null;
    return {
      refresh_token: parsed.refresh_token,
      access_token: typeof parsed.access_token === 'string' ? parsed.access_token : null,
      access_token_expires_at: typeof parsed.access_token_expires_at === 'number' ? parsed.access_token_expires_at : null,
      email: parsed.email,
      scopes: Array.isArray(parsed.scopes) ? parsed.scopes.filter((scope): scope is string => typeof scope === 'string') : [],
      connected_at: parsed.connected_at || nowIso(),
      connected_by: parsed.connected_by || 'unknown',
      invalid: Boolean(parsed.invalid),
      invalid_reason: typeof parsed.invalid_reason === 'string' ? parsed.invalid_reason : null,
    };
  } catch {
    logger.warn('Stored Gmail token could not be decrypted (encryption key may have changed).');
    return null;
  }
}

async function writeGmailTokenRecord(repo: CrmRepository, record: GmailTokenRecord): Promise<void> {
  const encrypted = encryptSecret(JSON.stringify(record));
  await repo.setSetting(GMAIL_TOKEN_KEY, encrypted);
}

export async function readGmailSyncState(repo: CrmRepository): Promise<GmailSyncState> {
  const settings = await repo.getSettings();
  const raw = settings[GMAIL_SYNC_KEY];
  if (!raw) return { last_reply_sync_at: null, last_reply_sync_result: null };
  const parsed = safeJsonParse<Partial<GmailSyncState>>(raw, {});
  return {
    last_reply_sync_at: typeof parsed.last_reply_sync_at === 'string' ? parsed.last_reply_sync_at : null,
    last_reply_sync_result:
      parsed.last_reply_sync_result && typeof parsed.last_reply_sync_result === 'object'
        ? {
            checked: Number(parsed.last_reply_sync_result.checked) || 0,
            replies_found: Number(parsed.last_reply_sync_result.replies_found) || 0,
          }
        : null,
  };
}

function missingGmailConfig(): string[] {
  const config = getGmailOAuthConfig();
  const missing = [...config.missing];
  if (getEncryptionKey() === null) missing.push('TOKEN_ENCRYPTION_KEY');
  return missing;
}

function hasScope(record: GmailTokenRecord | null, scope: string): boolean {
  if (!record) return false;
  return record.scopes.includes(scope) || record.scopes.includes('https://mail.google.com/');
}

export async function getGmailStatus(repo: CrmRepository): Promise<GmailStatus> {
  const config = getGmailOAuthConfig();
  const missing = missingGmailConfig();
  const record = await readGmailTokenRecord(repo);
  const sync = await readGmailSyncState(repo);
  const connected = Boolean(record && !record.invalid);
  return {
    configured: missing.length === 0,
    connected,
    email: record?.email ?? null,
    scopes: record?.scopes ?? [],
    connected_at: record?.connected_at ?? null,
    connected_by: record?.connected_by ?? null,
    has_refresh_token: Boolean(record?.refresh_token),
    invalid: Boolean(record?.invalid),
    can_send: connected && hasScope(record, 'https://www.googleapis.com/auth/gmail.send'),
    can_read_replies: connected && hasScope(record, 'https://www.googleapis.com/auth/gmail.readonly'),
    last_reply_sync_at: sync.last_reply_sync_at,
    last_reply_sync_result: sync.last_reply_sync_result,
    missing_config: Array.from(new Set(missing)),
  };
}

// ── OAuth ───────────────────────────────────────────────────────────────────────
export async function buildGmailAuthUrl(email: string): Promise<{ url: string; state: string; nonce: string; expires_at: string; redirect_uri: string }> {
  const config = getGmailOAuthConfig();
  const missing = missingGmailConfig();
  if (missing.length > 0) {
    throw configError(
      `Gmail is not fully configured. Missing: ${Array.from(new Set(missing)).join(', ')}.`,
      'GMAIL_NOT_CONFIGURED',
      { missing: Array.from(new Set(missing)) },
    );
  }
  const { state, nonce, expiresAt } = await createOAuthState(email);
  const params = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: 'code',
    scope: GMAIL_SCOPES.join(' '),
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'true',
    state,
  });
  return { url: `${GOOGLE_AUTH_URL}?${params.toString()}`, state, nonce, expires_at: expiresAt, redirect_uri: config.redirectUri };
}

interface TokenResponse {
  access_token?: string;
  expires_in?: number;
  refresh_token?: string;
  scope?: string;
  token_type?: string;
  error?: string;
  error_description?: string;
}

async function requestToken(params: Record<string, string>, fetchImpl: typeof fetch): Promise<TokenResponse> {
  let response: Response;
  try {
    response = await fetchImpl(GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams(params).toString(),
      signal: AbortSignal.timeout(GOOGLE_API_TIMEOUT_MS),
    });
  } catch {
    throw badGateway('Could not reach Google to complete the Gmail connection. Try again.', 'GMAIL_OAUTH_UNREACHABLE');
  }
  const payload = (await response.json().catch(() => ({}))) as TokenResponse;
  if (!response.ok) {
    const code = payload.error || `HTTP_${response.status}`;
    if (code === 'invalid_grant') {
      throw unprocessable('Google rejected the Gmail authorization. Start the connection again.', 'GMAIL_INVALID_GRANT');
    }
    throw badGateway(
      `Google rejected the Gmail token request (${code}). Check GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and the redirect URI.`,
      'GMAIL_TOKEN_EXCHANGE_FAILED',
    );
  }
  return payload;
}

async function fetchGmailProfile(accessToken: string, fetchImpl: typeof fetch): Promise<{ emailAddress?: string }> {
  const response = await fetchImpl(`${GMAIL_API}/profile`, {
    headers: { Authorization: `Bearer ${accessToken}`, accept: 'application/json' },
    signal: AbortSignal.timeout(GOOGLE_API_TIMEOUT_MS),
  });
  if (!response.ok) throw badGateway('Could not read the connected Gmail profile.', 'GMAIL_PROFILE_FAILED');
  return (await response.json()) as { emailAddress?: string };
}

export async function completeGmailOAuth(
  repo: CrmRepository,
  input: { code: string; actor: string },
  fetchImpl: typeof fetch = fetch,
): Promise<{ email: string }> {
  const config = getGmailOAuthConfig();
  if (!config.configured) throw configError('Gmail OAuth is not configured.', 'GMAIL_NOT_CONFIGURED');
  if (getEncryptionKey() === null) throw configError('TOKEN_ENCRYPTION_KEY is required to store Gmail tokens.', 'GMAIL_NOT_CONFIGURED');

  const token = await requestToken(
    {
      code: input.code,
      client_id: config.clientId,
      client_secret: config.clientSecret,
      redirect_uri: config.redirectUri,
      grant_type: 'authorization_code',
    },
    fetchImpl,
  );
  if (!token.access_token) throw badGateway('Google did not return an access token.', 'GMAIL_TOKEN_EXCHANGE_FAILED');
  if (!token.refresh_token) {
    throw unprocessable(
      'Google did not return a refresh token. Remove the app from your Google account permissions and connect again so offline access is granted.',
      'GMAIL_NO_REFRESH_TOKEN',
    );
  }

  let email = '';
  try {
    const profile = await fetchGmailProfile(token.access_token, fetchImpl);
    email = (profile.emailAddress || '').toLowerCase();
  } catch {
    email = '';
  }
  if (!email) throw badGateway('Could not determine the Gmail address for the connected account.', 'GMAIL_PROFILE_FAILED');

  const scopes = String(token.scope || GMAIL_SCOPES.join(' ')).split(/\s+/).filter(Boolean);
  const now = nowIso();
  const record: GmailTokenRecord = {
    refresh_token: token.refresh_token,
    access_token: token.access_token,
    access_token_expires_at: Date.now() + (Number(token.expires_in) || 3600) * 1000,
    email,
    scopes,
    connected_at: now,
    connected_by: input.actor,
    invalid: false,
    invalid_reason: null,
  };
  await writeGmailTokenRecord(repo, record);
  await logActivity(repo, {
    lead_id: null,
    activity_type: 'gmail_connected',
    description: `Gmail account ${email} connected for outreach (scopes: ${scopes.join(', ')}).`,
    created_by: input.actor,
  });
  return { email };
}

export interface AccessTokenResult {
  accessToken: string;
  record: GmailTokenRecord;
}

/** Return a valid access token, refreshing via the encrypted refresh token when needed. */
export async function getGmailAccessToken(repo: CrmRepository, fetchImpl: typeof fetch = fetch): Promise<AccessTokenResult> {
  const config = getGmailOAuthConfig();
  if (!config.configured) {
    throw configError('Gmail OAuth is not configured. Add GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and the redirect URI.', 'GMAIL_NOT_CONFIGURED');
  }
  const record = await readGmailTokenRecord(repo);
  if (!record) throw unprocessable('Gmail is not connected. Connect a Google account in Integrations first.', 'GMAIL_NOT_CONNECTED');
  if (record.invalid) {
    throw unprocessable('The Gmail connection is no longer valid. Reconnect the account in Integrations.', 'GMAIL_RECONNECT_REQUIRED');
  }
  if (record.access_token && record.access_token_expires_at && record.access_token_expires_at > Date.now() + 60_000) {
    return { accessToken: record.access_token, record };
  }

  let token: TokenResponse;
  try {
    token = await requestToken(
      {
        refresh_token: record.refresh_token,
        client_id: config.clientId,
        client_secret: config.clientSecret,
        grant_type: 'refresh_token',
      },
      fetchImpl,
    );
  } catch (error) {
    if (error instanceof AppError && (error.code === 'GMAIL_INVALID_GRANT' || error.status === 400)) {
      record.invalid = true;
      record.invalid_reason = 'Google rejected the refresh token (revoked, expired, or password changed).';
      record.access_token = null;
      await writeGmailTokenRecord(repo, record).catch(() => undefined);
      throw unprocessable('The Gmail connection has expired or was revoked. Reconnect the account in Integrations.', 'GMAIL_RECONNECT_REQUIRED');
    }
    throw error;
  }
  if (!token.access_token) throw badGateway('Google did not return a refreshed access token.', 'GMAIL_REFRESH_FAILED');
  record.access_token = token.access_token;
  record.access_token_expires_at = Date.now() + (Number(token.expires_in) || 3600) * 1000;
  if (token.scope) record.scopes = token.scope.split(/\s+/).filter(Boolean);
  await writeGmailTokenRecord(repo, record);
  return { accessToken: token.access_token, record };
}

// ── MIME ────────────────────────────────────────────────────────────────────────
function encodeHeader(value: string): string {
  const clean = value.replace(/[\r\n]+/g, ' ').trim();
  // eslint-disable-next-line no-control-regex
  if (/^[\x20-\x7E]*$/.test(clean)) return clean;
  return `=?UTF-8?B?${Buffer.from(clean, 'utf8').toString('base64')}?=`;
}

function assertHeaderSafe(value: string, label: string): string {
  if (/[\r\n]/.test(value)) throw unprocessable(`${label} must not contain line breaks.`, 'INVALID_EMAIL_HEADER');
  return value;
}

export function buildMimeMessage(input: {
  from: string;
  fromName?: string | null;
  to: string;
  replyTo?: string | null;
  subject: string;
  body: string;
}): string {
  const from = assertHeaderSafe(input.from, 'Sender address');
  const to = assertHeaderSafe(input.to, 'Recipient address');
  const subject = assertHeaderSafe(input.subject, 'Subject');
  const fromName = (input.fromName || '').replace(/[\r\n"]/g, ' ').trim();
  const fromHeader = fromName ? `${encodeHeader(fromName)} <${from}>` : from;
  const headers = [
    `From: ${fromHeader}`,
    `To: ${to}`,
    ...(input.replyTo ? [`Reply-To: ${assertHeaderSafe(input.replyTo, 'Reply-To')}`] : []),
    `Subject: ${encodeHeader(subject)}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
  ];
  const normalizedBody = input.body.replace(/\r\n/g, '\n').replace(/\n/g, '\r\n');
  const encodedBody = Buffer.from(normalizedBody, 'utf8').toString('base64').replace(/.{1,76}/g, '$&\r\n');
  return `${headers.join('\r\n')}\r\n\r\n${encodedBody}`;
}

function toBase64Url(value: string): string {
  return Buffer.from(value, 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export interface GmailSendResult {
  id: string;
  threadId: string | null;
  from: string;
}

export async function sendGmailMessage(
  repo: CrmRepository,
  input: { to: string; subject: string; body: string; fromName?: string | null; replyTo?: string | null },
  fetchImpl: typeof fetch = fetch,
): Promise<GmailSendResult> {
  const { accessToken, record } = await getGmailAccessToken(repo, fetchImpl);
  if (!hasScope(record, 'https://www.googleapis.com/auth/gmail.send')) {
    throw unprocessable('The connected Gmail account was not granted send permission. Reconnect it in Integrations.', 'GMAIL_SEND_SCOPE_MISSING');
  }
  const raw = buildMimeMessage({
    from: record.email,
    fromName: input.fromName,
    to: input.to,
    replyTo: input.replyTo,
    subject: input.subject,
    body: input.body,
  });
  let response: Response;
  try {
    response = await fetchImpl(`${GMAIL_API}/messages/send`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ raw: toBase64Url(raw) }),
      signal: AbortSignal.timeout(GOOGLE_API_TIMEOUT_MS),
    });
  } catch (error) {
    const name = (error as { name?: string })?.name;
    throw badGateway(
      name === 'TimeoutError' || name === 'AbortError'
        ? 'Gmail did not respond in time. The email may or may not have been sent — check the Sent folder before trying again.'
        : 'Gmail could not be reached. Check your connection and try again.',
      'GMAIL_SEND_UNREACHABLE',
    );
  }
  const payload = (await response.json().catch(() => ({}))) as { id?: string; threadId?: string; error?: { message?: string; status?: string } };
  if (!response.ok) {
    if (response.status === 401) {
      record.access_token = null;
      record.access_token_expires_at = null;
      await writeGmailTokenRecord(repo, record).catch(() => undefined);
      throw badGateway('Gmail rejected the access token. Try sending again; if it persists, reconnect Gmail.', 'GMAIL_UNAUTHORIZED');
    }
    if (response.status === 403) {
      throw unprocessable('Gmail refused to send this message (permission or sending limit issue). Check the connected account and try again.', 'GMAIL_SEND_FORBIDDEN');
    }
    throw badGateway(
      `Gmail could not send the email${payload.error?.message ? `: ${payload.error.message}` : ` (HTTP ${response.status})`}.`,
      'GMAIL_SEND_FAILED',
    );
  }
  if (!payload.id) throw badGateway('Gmail did not return a message id; delivery could not be confirmed.', 'GMAIL_SEND_UNCONFIRMED');
  return { id: payload.id, threadId: payload.threadId || null, from: record.email };
}

// ── Reply detection ─────────────────────────────────────────────────────────────
interface GmailHeader {
  name?: string;
  value?: string;
}
interface GmailMessageMeta {
  id?: string;
  threadId?: string;
  labelIds?: string[];
  payload?: { headers?: GmailHeader[] };
  error?: { code?: number; message?: string };
}

function headerValue(message: GmailMessageMeta, name: string): string {
  const header = message.payload?.headers?.find((entry) => (entry.name || '').toLowerCase() === name.toLowerCase());
  return header?.value || '';
}

function extractEmail(value: string): string {
  const match = value.match(/<([^>]+)>/);
  return (match ? match[1] : value).trim().toLowerCase();
}

async function gmailGet<T>(accessToken: string, path: string, fetchImpl: typeof fetch): Promise<T> {
  const response = await fetchImpl(`${GMAIL_API}${path}`, {
    headers: { Authorization: `Bearer ${accessToken}`, accept: 'application/json' },
    signal: AbortSignal.timeout(GOOGLE_API_TIMEOUT_MS),
  });
  const payload = (await response.json().catch(() => ({}))) as T & { error?: { message?: string } };
  if (!response.ok) {
    const message = payload.error?.message || `HTTP ${response.status}`;
    throw new AppError(
      response.status === 401 ? 502 : 502,
      'GMAIL_READ_FAILED',
      `Gmail could not read replies (${message}).`,
    );
  }
  return payload;
}

export interface ReplySyncResult {
  checked: number;
  replies_found: number;
  marked_lead_ids: string[];
  errors: string[];
}

/**
 * Reply detection: for every sent email that has no reply recorded, inspect its Gmail thread.
 * A thread message from anyone other than the connected account (and other than the original
 * message) marks the email as replied and advances the lead status to Replied when appropriate.
 */
export async function syncGmailReplies(repo: CrmRepository, actor: string, fetchImpl: typeof fetch = fetch): Promise<ReplySyncResult> {
  const { accessToken, record } = await getGmailAccessToken(repo, fetchImpl);
  if (!hasScope(record, 'https://www.googleapis.com/auth/gmail.readonly')) {
    throw unprocessable('The connected Gmail account was not granted read permission, so replies cannot be detected. Reconnect it in Integrations.', 'GMAIL_READ_SCOPE_MISSING');
  }
  const emails = await repo.listEmails();
  const pending = emails
    .filter((email) => email.status === 'sent' && email.reply_status !== 'replied' && Boolean(email.gmail_message_id))
    .sort((a, b) => new Date(b.sent_at || b.created_at).getTime() - new Date(a.sent_at || a.created_at).getTime())
    .slice(0, 25);

  const result: ReplySyncResult = { checked: 0, replies_found: 0, marked_lead_ids: [], errors: [] };
  const myAddress = record.email.toLowerCase();
  const threadCache = new Map<string, GmailMessageMeta[]>();

  for (const email of pending) {
    result.checked += 1;
    try {
      const meta = await gmailGet<GmailMessageMeta>(accessToken, `/messages/${encodeURIComponent(email.gmail_message_id as string)}?format=metadata`, fetchImpl);
      const threadId = meta.threadId;
      if (!threadId) continue;
      let messages = threadCache.get(threadId);
      if (!messages) {
        const thread = await gmailGet<{ messages?: GmailMessageMeta[] }>(
          accessToken,
          `/threads/${encodeURIComponent(threadId)}?format=metadata&metadataHeaders=From&metadataHeaders=To`,
          fetchImpl,
        );
        messages = Array.isArray(thread.messages) ? thread.messages : [];
        threadCache.set(threadId, messages);
      }
      const reply = messages.find((message) => {
        if (!message.id || message.id === email.gmail_message_id) return false;
        const from = extractEmail(headerValue(message, 'From'));
        return from && from !== myAddress;
      });
      if (!reply) continue;

      await repo.updateEmail(email.email_id, { reply_status: 'replied' }, { expected: { reply_status: 'none' } }).catch(() => undefined);
      result.replies_found += 1;
      await logActivity(repo, {
        lead_id: email.lead_id,
        activity_type: 'reply_detected',
        description: `Reply detected in Gmail for "${email.subject}" sent to ${email.recipient}.`,
        created_by: actor,
      });

      if (email.lead_id) {
        const lead: Lead | null = await repo.getLead(email.lead_id);
        // Only advance leads that have not already moved further down the funnel.
        if (lead && ['New', 'Qualified', 'Contacted'].includes(lead.status)) {
          await repo.updateLead(lead.lead_id, { status: 'Replied' }, { expected: { updated_at: lead.updated_at } }).catch(() => undefined);
          result.marked_lead_ids.push(lead.lead_id);
        }
      }
    } catch (error) {
      result.errors.push(error instanceof AppError ? error.message : 'Could not inspect one Gmail thread.');
      if (error instanceof AppError && error.code === 'GMAIL_READ_FAILED' && /401|invalid/i.test(error.message)) break;
    }
  }

  const syncState: GmailSyncState = {
    last_reply_sync_at: nowIso(),
    last_reply_sync_result: { checked: result.checked, replies_found: result.replies_found },
  };
  await repo.setSetting(GMAIL_SYNC_KEY, JSON.stringify(syncState));
  await logActivity(repo, {
    lead_id: null,
    activity_type: 'gmail_sync',
    description: `Gmail reply check finished: ${result.checked} sent email(s) checked, ${result.replies_found} new reply(ies) detected${result.errors.length ? `, ${result.errors.length} thread(s) could not be read` : ''}.`,
    created_by: actor,
  });
  return result;
}

// ── Disconnect / revoke ─────────────────────────────────────────────────────────
export async function disconnectGmail(repo: CrmRepository, actor: string, options: { revoke?: boolean } = {}, fetchImpl: typeof fetch = fetch): Promise<{ revoked: boolean; warned: boolean }> {
  const record = await readGmailTokenRecord(repo);
  let revoked = false;
  if (record && options.revoke) {
    try {
      const response = await fetchImpl(`${GOOGLE_REVOKE_URL}?token=${encodeURIComponent(record.refresh_token)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        signal: AbortSignal.timeout(GOOGLE_API_TIMEOUT_MS),
      });
      revoked = response.ok;
    } catch {
      revoked = false;
    }
  }
  await repo.setSetting(GMAIL_TOKEN_KEY, '');
  await logActivity(repo, {
    lead_id: null,
    activity_type: 'gmail_disconnected',
    description: options.revoke
      ? `Gmail account ${record?.email || '(unknown)'} disconnected${revoked ? ' and access revoked at Google.' : ' locally (Google revocation could not be confirmed).'}`
      : `Gmail account ${record?.email || '(unknown)'} disconnected locally.`,
    created_by: actor,
  });
  return { revoked, warned: Boolean(options.revoke && !revoked) };
}

/** Used by tests to create a valid encrypted token without the OAuth round trip. */
export async function storeGmailTokenForTests(repo: CrmRepository, record: GmailTokenRecord): Promise<void> {
  await writeGmailTokenRecord(repo, record);
}

/** Build settings-aware send options for Gmail. */
export async function gmailSenderOptions(repo: CrmRepository): Promise<{ fromName: string | null; replyTo: string | null }> {
  const settings = await getAppSettings(repo);
  return { fromName: settings.sender_name || null, replyTo: settings.reply_to || null };
}

export function newEmailId(): string {
  return newId('email');
}
