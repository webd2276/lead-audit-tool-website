import {
  CATEGORY_LABELS,
  type CampaignStatus,
  type EmailStatus,
  type LeadStatus,
  type OpportunityCategory,
  type Priority,
} from '../../shared/constants';

type BadgeTone = 'slate' | 'indigo' | 'blue' | 'emerald' | 'amber' | 'rose' | 'violet' | 'sky' | 'teal' | 'outline';

export const LEAD_STATUS_TONES: Record<LeadStatus, BadgeTone> = {
  New: 'slate',
  Qualified: 'indigo',
  Contacted: 'sky',
  Replied: 'blue',
  Interested: 'teal',
  'Meeting Scheduled': 'violet',
  'Proposal Sent': 'amber',
  Won: 'emerald',
  Lost: 'rose',
};

export const CATEGORY_TONES: Record<OpportunityCategory, BadgeTone> = {
  REDESIGN_REQUIRED: 'rose',
  NEW_WEBSITE_OPPORTUNITY: 'indigo',
  ECOMMERCE_OPPORTUNITY: 'violet',
  PERFORMANCE_IMPROVEMENT: 'amber',
  LOW_PRIORITY: 'slate',
};

export const PRIORITY_TONES: Record<Priority, BadgeTone> = {
  High: 'rose',
  Medium: 'amber',
  Low: 'slate',
};

export const EMAIL_STATUS_TONES: Record<EmailStatus, BadgeTone> = {
  draft: 'slate',
  approved: 'indigo',
  sending: 'sky',
  sent: 'emerald',
  failed: 'rose',
};

export const CAMPAIGN_STATUS_TONES: Record<CampaignStatus, BadgeTone> = {
  Draft: 'slate',
  Active: 'emerald',
  Paused: 'amber',
  Completed: 'indigo',
};

export const EMAIL_STATUS_LABELS: Record<EmailStatus, string> = {
  draft: 'Draft',
  approved: 'Approved',
  sending: 'Sending…',
  sent: 'Sent',
  failed: 'Failed',
};

export const STYLE_LABELS: Record<string, string> = {
  professional: 'Professional',
  friendly: 'Friendly',
  short: 'Short & direct',
  consultative: 'Consultative',
};

export function categoryLabel(category: OpportunityCategory | string | null | undefined): string {
  if (!category) return 'Uncategorised';
  return CATEGORY_LABELS[category as OpportunityCategory] ?? category;
}

export const STATUS_OPTIONS = ['New', 'Qualified', 'Contacted', 'Replied', 'Interested', 'Meeting Scheduled', 'Proposal Sent', 'Won', 'Lost'] as const;

export const PRIORITY_OPTIONS: Priority[] = ['High', 'Medium', 'Low'];
