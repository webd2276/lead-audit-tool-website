import { SignJWT, jwtVerify, errors as joseErrors } from 'jose';
import { getSessionSecret } from '../config';
import { randomToken, timingSafeEqualStrings } from '../crypto';
import { AppError, forbidden } from '../errors';

const STATE_ISSUER = 'digitalwave-prospect-ai';
const STATE_AUDIENCE = 'dw-gmail-oauth-state';
const STATE_TTL_SECONDS = 600;

export interface OAuthState {
  state: string;
  nonce: string;
  expiresAt: string;
}

export interface VerifiedOAuthState {
  email: string;
  nonce: string;
  exp: number;
}

export async function createOAuthState(email: string): Promise<OAuthState> {
  let secret: string;
  try {
    secret = getSessionSecret();
  } catch (error) {
    throw new AppError(503, 'AUTH_NOT_CONFIGURED', (error as Error).message);
  }
  const nonce = randomToken(24);
  const now = Math.floor(Date.now() / 1000);
  const state = await new SignJWT({ nonce, typ: 'gmail_oauth_state' })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(email.trim().toLowerCase())
    .setIssuer(STATE_ISSUER)
    .setAudience(STATE_AUDIENCE)
    .setJti(randomToken(12))
    .setIssuedAt(now)
    .setExpirationTime(now + STATE_TTL_SECONDS)
    .sign(new TextEncoder().encode(secret));
  return { state, nonce, expiresAt: new Date((now + STATE_TTL_SECONDS) * 1000).toISOString() };
}

export async function verifyOAuthState(
  state: string,
  nonceFromCookie: string,
  expectedEmail?: string,
): Promise<VerifiedOAuthState> {
  if (!state || !nonceFromCookie) {
    throw forbidden('OAuth state is missing. Start the Gmail connection again.', 'OAUTH_STATE_INVALID');
  }
  let secret: string;
  try {
    secret = getSessionSecret();
  } catch (error) {
    throw new AppError(503, 'AUTH_NOT_CONFIGURED', (error as Error).message);
  }
  try {
    const { payload } = await jwtVerify(state, new TextEncoder().encode(secret), {
      algorithms: ['HS256'],
      issuer: STATE_ISSUER,
      audience: STATE_AUDIENCE,
    });
    const email = typeof payload.sub === 'string' ? payload.sub.toLowerCase() : '';
    const nonce = typeof payload.nonce === 'string' ? payload.nonce : '';
    if (!email || !nonce || payload.typ !== 'gmail_oauth_state' || typeof payload.exp !== 'number') {
      throw forbidden('OAuth state is invalid. Start the Gmail connection again.', 'OAUTH_STATE_INVALID');
    }
    if (!timingSafeEqualStrings(nonce, nonceFromCookie)) {
      throw forbidden('OAuth state does not match this browser session. Start the Gmail connection again.', 'OAUTH_STATE_MISMATCH');
    }
    if (expectedEmail && email !== expectedEmail.toLowerCase()) {
      throw forbidden('OAuth state does not belong to the signed-in user.', 'OAUTH_STATE_MISMATCH');
    }
    return { email, nonce, exp: payload.exp };
  } catch (error) {
    if (error instanceof AppError) throw error;
    if (error instanceof joseErrors.JWTExpired) {
      throw forbidden('The Gmail connection request expired. Start again.', 'OAUTH_STATE_EXPIRED');
    }
    throw forbidden('OAuth state is invalid. Start the Gmail connection again.', 'OAUTH_STATE_INVALID');
  }
}

/** State cookie max age matches the signed state lifetime (plus a small clock-skew buffer). */
export const OAUTH_STATE_COOKIE_MAX_AGE = STATE_TTL_SECONDS + 30;
