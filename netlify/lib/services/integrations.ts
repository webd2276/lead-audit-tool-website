import {
  getAdminConfig,
  getAiConfig,
  getAppName,
  getEnvironmentName,
  getPortfolioUrl,
  isPageSpeedConfigured,
  isPlacesConfigured,
} from '../config';
import { getEncryptionKey } from '../crypto';
import { getDatabaseSelection } from '../repository';
import type { CrmRepository } from '../repository/types';
import type { IntegrationStatus } from '../../../shared/types';
import { getAppSettings } from './settings';
import { getGmailStatus } from './gmail';

export async function getIntegrationStatus(repo: CrmRepository): Promise<IntegrationStatus> {
  const admin = getAdminConfig();
  const database = getDatabaseSelection();
  const ai = getAiConfig();
  const gmail = await getGmailStatus(repo);
  const encryption = getEncryptionKey() !== null;
  const placesConfigured = isPlacesConfigured();
  const pagespeedConfigured = isPageSpeedConfigured();
  const settings = await getAppSettings(repo).catch(() => null);

  let connected = false;
  let databaseMessage = database.message;
  if (database.configured && repo.provider !== 'memory') {
    try {
      await repo.ping();
      connected = true;
    } catch (error) {
      connected = false;
      databaseMessage = `Database connection failed: ${error instanceof Error ? error.message : 'unknown error'}`;
    }
  }

  return {
    app: {
      name: settings?.agency_name || getAppName(),
      portfolio_url: settings?.portfolio_url || getPortfolioUrl(),
      environment: getEnvironmentName(),
    },
    admin: {
      configured: admin.configured,
      email: admin.configured ? admin.email : null,
    },
    database: {
      provider: database.provider,
      configured: database.configured,
      connected,
      message: database.configured && !connected && repo.provider === 'memory' ? 'Using the in-memory test repository.' : databaseMessage,
      spreadsheet_url: database.spreadsheet_url,
      missing_config: database.missing,
    },
    google_places: {
      configured: placesConfigured,
      missing_config: placesConfigured ? [] : ['GOOGLE_PLACES_API_KEY'],
      message: placesConfigured
        ? 'Google Places API (New) key configured. Lead discovery is available.'
        : 'Add GOOGLE_PLACES_API_KEY (with the Places API (New) enabled) to discover leads.',
    },
    pagespeed: {
      configured: pagespeedConfigured,
      message: pagespeedConfigured
        ? 'PageSpeed Insights key configured. Audits blend real measured mobile metrics with deterministic checks.'
        : 'PAGESPEED_API_KEY is not set. Audits still run with deterministic HTML checks, but measured performance metrics will be unavailable.',
    },
    ai: {
      configured: ai.configured,
      provider: ai.provider,
      model: ai.model,
      mode: ai.configured ? 'ai' : 'deterministic',
      message: ai.configured
        ? `AI enabled via ${ai.providerLabel} (model ${ai.model}). Prompts are grounded in stored CRM and audit facts.`
        : `${ai.reason || 'AI is not configured.'} Qualification and email drafting use deterministic rules and templates.`,
    },
    gmail,
    encryption: {
      configured: encryption,
      message: encryption
        ? 'TOKEN_ENCRYPTION_KEY is configured. Gmail OAuth tokens are encrypted at rest with AES-256-GCM.'
        : 'TOKEN_ENCRYPTION_KEY is missing or invalid. Add a 32+ character random secret before connecting Gmail.',
    },
  };
}
