import type { AppSettings } from '../../../shared/types';
import type { SettingsUpdateInput } from '../../../shared/schemas';
import { getAppName, getPortfolioUrl } from '../config';
import type { CrmRepository } from '../repository/types';
import { safeJsonParse } from './helpers';

export const SETTING_KEYS = {
  agency_name: 'app.agency_name',
  portfolio_url: 'app.portfolio_url',
  sender_name: 'app.sender_name',
  reply_to: 'app.reply_to',
  email_signature: 'app.email_signature',
  default_followup_days: 'app.default_followup_days',
  daily_send_limit: 'app.daily_send_limit',
} as const;

export const GMAIL_TOKEN_KEY = 'integration.gmail_oauth_token';
export const GMAIL_SYNC_KEY = 'integration.gmail_reply_sync';
export const CAMPAIGNS_KEY = 'crm.campaigns';
export const SEARCH_HISTORY_KEY = 'discovery.search_history';

export function defaultAppSettings(): AppSettings {
  const agency = getAppName();
  const portfolio = getPortfolioUrl();
  return {
    agency_name: agency,
    portfolio_url: portfolio,
    sender_name: `${agency} Team`,
    reply_to: '',
    email_signature: `Best regards,\n${agency} Team\n${portfolio}`,
    default_followup_days: 3,
    daily_send_limit: 40,
  };
}

function parseStoredString(raw: string | undefined, fallback: string): string {
  if (raw === undefined || raw === '') return fallback;
  const parsed = safeJsonParse<unknown>(raw, undefined);
  if (typeof parsed === 'string') return parsed;
  return raw;
}

function parseStoredNumber(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (raw === undefined || raw === '') return fallback;
  const parsed = safeJsonParse<unknown>(raw, undefined);
  const value = typeof parsed === 'number' ? parsed : Number(raw);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

export async function getAppSettings(repo: CrmRepository): Promise<AppSettings> {
  const raw = await repo.getSettings();
  const defaults = defaultAppSettings();
  return {
    agency_name: parseStoredString(raw[SETTING_KEYS.agency_name], defaults.agency_name),
    portfolio_url: parseStoredString(raw[SETTING_KEYS.portfolio_url], defaults.portfolio_url),
    sender_name: parseStoredString(raw[SETTING_KEYS.sender_name], defaults.sender_name),
    reply_to: parseStoredString(raw[SETTING_KEYS.reply_to], '') || '',
    email_signature: parseStoredString(raw[SETTING_KEYS.email_signature], defaults.email_signature),
    default_followup_days: parseStoredNumber(raw[SETTING_KEYS.default_followup_days], defaults.default_followup_days, 1, 60),
    daily_send_limit: parseStoredNumber(raw[SETTING_KEYS.daily_send_limit], defaults.daily_send_limit, 1, 300),
  };
}

export async function updateAppSettings(
  repo: CrmRepository,
  input: SettingsUpdateInput,
  _actor: string,
): Promise<AppSettings> {
  await repo.setSetting(SETTING_KEYS.agency_name, JSON.stringify(input.agency_name));
  await repo.setSetting(SETTING_KEYS.portfolio_url, JSON.stringify(input.portfolio_url));
  await repo.setSetting(SETTING_KEYS.sender_name, JSON.stringify(input.sender_name));
  await repo.setSetting(SETTING_KEYS.reply_to, input.reply_to ? JSON.stringify(input.reply_to) : '');
  await repo.setSetting(SETTING_KEYS.email_signature, JSON.stringify(input.email_signature));
  await repo.setSetting(SETTING_KEYS.default_followup_days, JSON.stringify(input.default_followup_days));
  await repo.setSetting(SETTING_KEYS.daily_send_limit, JSON.stringify(input.daily_send_limit));
  return getAppSettings(repo);
}
