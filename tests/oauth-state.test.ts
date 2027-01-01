import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SignJWT } from 'jose';
import { OAUTH_STATE_COOKIE_MAX_AGE, createOAuthState, verifyOAuthState } from '../netlify/lib/gmail/oauth-state';
import { TEST_ADMIN_EMAIL, TEST_SESSION_SECRET, applyBaseEnv, expectAppError } from './helpers';

const STATE_ISSUER = 'digitalwave-prospect-ai';
const STATE_AUDIENCE = 'dw-gmail-oauth-state';

async function signState(
  payload: Record<string, unknown>,
  options: { secret?: string; expiresIn?: number | string; subject?: string; omitExp?: boolean } = {},
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const jwt = new SignJWT(payload)
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(options.subject ?? TEST_ADMIN_EMAIL)
    .setIssuer(STATE_ISSUER)
    .setAudience(STATE_AUDIENCE);
  if (!options.omitExp) jwt.setExpirationTime(options.expiresIn ?? '10m');
  jwt.setIssuedAt(now);
  return jwt.sign(new TextEncoder().encode(options.secret ?? TEST_SESSION_SECRET));
}

describe('Gmail OAuth state', () => {
  beforeAll(() => {
    applyBaseEnv();
  });

  beforeEach(() => {
    applyBaseEnv();
  });

  it('creates a signed, single-use-looking state bound to the admin email with a short lifetime', async () => {
    const first = await createOAuthState(TEST_ADMIN_EMAIL.toUpperCase());
    const second = await createOAuthState(TEST_ADMIN_EMAIL);

    expect(first.state.split('.')).toHaveLength(3);
    expect(first.nonce.length).toBeGreaterThanOrEqual(24);
    expect(first.state).not.toBe(second.state);
    expect(first.nonce).not.toBe(second.nonce);

    const expiresInMs = new Date(first.expiresAt).getTime() - Date.now();
    expect(expiresInMs).toBeGreaterThan(9 * 60 * 1000);
    expect(expiresInMs).toBeLessThanOrEqual(10 * 60 * 1000 + 2000);
    expect(OAUTH_STATE_COOKIE_MAX_AGE).toBe(630);
  });

  it('verifies a matching state and nonce and returns the normalized email', async () => {
    const { state, nonce } = await createOAuthState(TEST_ADMIN_EMAIL);
    const verified = await verifyOAuthState(state, nonce);
    expect(verified.email).toBe(TEST_ADMIN_EMAIL);
    expect(verified.nonce).toBe(nonce);
    expect(verified.exp).toBeGreaterThan(Math.floor(Date.now() / 1000));

    const verifiedWithEmail = await verifyOAuthState(state, nonce, TEST_ADMIN_EMAIL.toUpperCase());
    expect(verifiedWithEmail.email).toBe(TEST_ADMIN_EMAIL);
  });

  it('rejects a state whose nonce does not match the browser cookie (login CSRF / state swapping)', async () => {
    const { state } = await createOAuthState(TEST_ADMIN_EMAIL);
    const other = await createOAuthState(TEST_ADMIN_EMAIL);
    await expectAppError(verifyOAuthState(state, other.nonce), { code: 'OAUTH_STATE_MISMATCH', status: 403 });
    await expectAppError(verifyOAuthState(state, `${other.nonce}x`), { code: 'OAUTH_STATE_MISMATCH', status: 403 });
  });

  it('rejects a state that belongs to a different signed-in user', async () => {
    const { state, nonce } = await createOAuthState('other-admin@digitalwave.test');
    await expectAppError(verifyOAuthState(state, nonce, TEST_ADMIN_EMAIL), { code: 'OAUTH_STATE_MISMATCH', status: 403 });
  });

  it('rejects missing state or missing nonce cookie', async () => {
    const { state } = await createOAuthState(TEST_ADMIN_EMAIL);
    await expectAppError(verifyOAuthState('', 'nonce'), { code: 'OAUTH_STATE_INVALID', status: 403 });
    await expectAppError(verifyOAuthState(state, ''), { code: 'OAUTH_STATE_INVALID', status: 403 });
  });

  it('rejects tampered, wrong-secret, wrong-type and malformed states', async () => {
    const { state, nonce } = await createOAuthState(TEST_ADMIN_EMAIL);
    const [header, body, signature] = state.split('.');
    const tampered = `${header}.${body}.${signature.slice(0, -4)}AAAA`;
    await expectAppError(verifyOAuthState(tampered, nonce), { code: 'OAUTH_STATE_INVALID', status: 403 });
    await expectAppError(verifyOAuthState('not-a-jwt', nonce), { code: 'OAUTH_STATE_INVALID', status: 403 });

    const wrongSecret = await signState({ nonce, typ: 'gmail_oauth_state' }, { secret: 'another-secret-that-is-long-enough-0123456789' });
    await expectAppError(verifyOAuthState(wrongSecret, nonce), { code: 'OAUTH_STATE_INVALID', status: 403 });

    const wrongType = await signState({ nonce, typ: 'something_else' });
    await expectAppError(verifyOAuthState(wrongType, nonce), { code: 'OAUTH_STATE_INVALID', status: 403 });

    const noNonce = await signState({ typ: 'gmail_oauth_state' });
    await expectAppError(verifyOAuthState(noNonce, nonce), { code: 'OAUTH_STATE_INVALID', status: 403 });
  });

  it('rejects an expired state with OAUTH_STATE_EXPIRED', async () => {
    const nonce = 'nonce-from-cookie-value';
    const expired = await signState({ nonce, typ: 'gmail_oauth_state' }, { expiresIn: Math.floor(Date.now() / 1000) - 60 });
    await expectAppError(verifyOAuthState(expired, nonce), { code: 'OAUTH_STATE_EXPIRED', status: 403 });
  });

  it('refuses to sign or verify when the session secret is missing or too short', async () => {
    process.env.AUTH_SESSION_SECRET = 'short-secret';
    await expectAppError(createOAuthState(TEST_ADMIN_EMAIL), { code: 'AUTH_NOT_CONFIGURED', status: 503 });
    await expectAppError(verifyOAuthState('a.b.c', 'nonce'), { code: 'AUTH_NOT_CONFIGURED', status: 503 });
  });
});
