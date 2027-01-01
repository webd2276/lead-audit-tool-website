import type { CampaignCreateInput, CampaignUpdateInput } from '../../../shared/schemas';
import type { Campaign, CampaignWithStats, EmailDraft, Lead } from '../../../shared/types';
import { conflict, notFound } from '../errors';
import type { CrmRepository } from '../repository/types';
import { logActivity, newId, nowIso, safeJsonParse } from './helpers';
import { CAMPAIGNS_KEY } from './settings';

async function readCampaigns(repo: CrmRepository): Promise<Campaign[]> {
  const raw = (await repo.getSettings())[CAMPAIGNS_KEY];
  const parsed = safeJsonParse<unknown>(raw, []);
  if (!Array.isArray(parsed)) return [];
  return parsed.filter((item): item is Campaign => Boolean(item && typeof item === 'object' && typeof (item as Campaign).campaign_id === 'string'));
}

async function writeCampaigns(repo: CrmRepository, campaigns: Campaign[]): Promise<void> {
  await repo.setSetting(CAMPAIGNS_KEY, JSON.stringify(campaigns));
}

function normalizeName(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLowerCase();
}

function matchingLeads(campaign: Pick<Campaign, 'target_industry'>, leads: Lead[]): Lead[] {
  const industry = campaign.target_industry.trim().toLowerCase();
  if (!industry) return leads;
  return leads.filter((lead) => (lead.industry || '').toLowerCase() === industry);
}

function isQualified(lead: Lead): boolean {
  return lead.status !== 'New' && !['Lost'].includes(lead.status) && (lead.qualification !== null || lead.opportunity_category !== null || lead.status === 'Qualified');
}

function withStats(campaign: Campaign, leads: Lead[], emails: EmailDraft[]): CampaignWithStats {
  const matching = matchingLeads(campaign, leads);
  const matchingIds = new Set(matching.map((lead) => lead.lead_id));
  const relatedEmails = emails.filter((email) => email.lead_id && matchingIds.has(email.lead_id));
  return {
    ...campaign,
    matching_leads: matching.length,
    qualified_leads: matching.filter(isQualified).length,
    emails_sent: relatedEmails.filter((email) => email.status === 'sent').length,
    replies: relatedEmails.filter((email) => email.reply_status === 'replied').length,
  };
}

export async function listCampaigns(repo: CrmRepository): Promise<CampaignWithStats[]> {
  const [campaigns, leads, emails] = await Promise.all([readCampaigns(repo), repo.listLeads(), repo.listEmails()]);
  return campaigns
    .map((campaign) => withStats(campaign, leads, emails))
    .sort((a, b) => new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime());
}

export async function getCampaign(repo: CrmRepository, campaignId: string): Promise<CampaignWithStats> {
  const campaigns = await readCampaigns(repo);
  const campaign = campaigns.find((item) => item.campaign_id === campaignId);
  if (!campaign) throw notFound('Campaign not found', 'CAMPAIGN_NOT_FOUND');
  const [leads, emails] = await Promise.all([repo.listLeads(), repo.listEmails()]);
  return withStats(campaign, leads, emails);
}

export async function createCampaign(repo: CrmRepository, input: CampaignCreateInput, actor: string): Promise<CampaignWithStats> {
  const campaigns = await readCampaigns(repo);
  if (campaigns.some((item) => normalizeName(item.name) === normalizeName(input.name))) {
    throw conflict('A campaign with this name already exists.', 'DUPLICATE_CAMPAIGN');
  }
  const now = nowIso();
  const campaign: Campaign = {
    campaign_id: newId('camp'),
    name: input.name.trim(),
    description: input.description.trim(),
    target_industry: input.target_industry.trim(),
    status: input.status,
    created_at: now,
    updated_at: now,
    created_by: actor,
  };
  await writeCampaigns(repo, [...campaigns, campaign]);
  await logActivity(repo, {
    lead_id: null,
    activity_type: 'campaign_created',
    description: `Campaign "${campaign.name}" created${campaign.target_industry ? ` targeting ${campaign.target_industry}` : ''} (status ${campaign.status}).`,
    created_by: actor,
  });
  return getCampaign(repo, campaign.campaign_id);
}

export async function updateCampaign(repo: CrmRepository, campaignId: string, input: CampaignUpdateInput, actor: string): Promise<CampaignWithStats> {
  const campaigns = await readCampaigns(repo);
  const index = campaigns.findIndex((item) => item.campaign_id === campaignId);
  if (index === -1) throw notFound('Campaign not found', 'CAMPAIGN_NOT_FOUND');
  const current = campaigns[index];
  if (input.name !== undefined && campaigns.some((item) => item.campaign_id !== campaignId && normalizeName(item.name) === normalizeName(input.name as string))) {
    throw conflict('A campaign with this name already exists.', 'DUPLICATE_CAMPAIGN');
  }
  const updated: Campaign = {
    ...current,
    ...(input.name !== undefined ? { name: input.name.trim() } : {}),
    ...(input.description !== undefined ? { description: input.description.trim() } : {}),
    ...(input.target_industry !== undefined ? { target_industry: input.target_industry.trim() } : {}),
    ...(input.status !== undefined ? { status: input.status } : {}),
    updated_at: nowIso(),
  };
  const next = [...campaigns];
  next[index] = updated;
  await writeCampaigns(repo, next);
  const changes: string[] = [];
  if (input.status && input.status !== current.status) changes.push(`status ${current.status} → ${input.status}`);
  if (input.name && input.name.trim() !== current.name) changes.push(`renamed to "${updated.name}"`);
  if (input.target_industry !== undefined && input.target_industry.trim() !== current.target_industry) changes.push(`target industry → ${updated.target_industry || 'all industries'}`);
  if (input.description !== undefined && input.description.trim() !== current.description) changes.push('description updated');
  if (changes.length > 0) {
    await logActivity(repo, {
      lead_id: null,
      activity_type: 'campaign_updated',
      description: `Campaign "${updated.name}" updated: ${changes.join('; ')}.`,
      created_by: actor,
    });
  }
  return getCampaign(repo, campaignId);
}

export async function deleteCampaign(repo: CrmRepository, campaignId: string, actor: string): Promise<void> {
  const campaigns = await readCampaigns(repo);
  const campaign = campaigns.find((item) => item.campaign_id === campaignId);
  if (!campaign) throw notFound('Campaign not found', 'CAMPAIGN_NOT_FOUND');
  await writeCampaigns(repo, campaigns.filter((item) => item.campaign_id !== campaignId));
  await logActivity(repo, {
    lead_id: null,
    activity_type: 'campaign_deleted',
    description: `Campaign "${campaign.name}" deleted. Leads and email history are unchanged.`,
    created_by: actor,
  });
}
