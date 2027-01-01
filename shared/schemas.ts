import { z } from 'zod';
import {
  CAMPAIGN_STATUSES,
  EMAIL_STYLES,
  LEAD_STATUSES,
  OPPORTUNITY_CATEGORIES,
  PRIORITIES,
} from './constants';

// ── Reusable field builders ─────────────────────────────────────────────────────
export const emptyToNull = (value: unknown) => {
  if (value === undefined || value === null) return null;
  return typeof value === 'string' && value.trim() === '' ? null : value;
};

export const optionalText = (max: number) =>
  z.preprocess(emptyToNull, z.string().trim().max(max).nullable()).transform((value) => value ?? null);

export const requiredText = (max: number, label = 'This field') =>
  z
    .string({ required_error: `${label} is required` })
    .trim()
    .min(1, `${label} is required`)
    .max(max, `${label} must be at most ${max} characters`);

/** Normalize a user-entered website, adding https:// when no scheme is supplied. */
export function normalizeWebsiteInput(value: string): string {
  const trimmed = value.trim();
  const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  const url = new URL(candidate);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('Website must be an http:// or https:// URL');
  }
  if (!url.hostname || !url.hostname.includes('.')) {
    throw new Error('Website must include a valid domain name');
  }
  if (url.username || url.password) throw new Error('Website URL must not contain credentials');
  if (candidate.length > 500) throw new Error('Website URL is too long');
  url.hash = '';
  return url.toString();
}

export const emailField = z.preprocess(
  (value) => {
    if (value === null || value === undefined) return null;
    if (typeof value === 'string') {
      const trimmed = value.trim().toLowerCase();
      return trimmed === '' ? null : trimmed;
    }
    return value;
  },
  z
    .string()
    .email('Enter a valid email address')
    .max(254, 'Email must be at most 254 characters')
    .nullable(),
);

export const requiredEmailField = z.preprocess(
  (value) => (typeof value === 'string' ? value.trim().toLowerCase() : value),
  z.string({ required_error: 'Recipient email is required' }).email('Enter a valid email address').max(254),
);

export const websiteField = z.preprocess(
  emptyToNull,
  z.string().trim().max(500).nullable(),
).transform((value, ctx) => {
  if (value === null) return null;
  try {
    return normalizeWebsiteInput(value);
  } catch (error) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: error instanceof Error ? error.message : 'Enter a valid website URL',
    });
    return z.NEVER;
  }
});

export const optionalDatetime = z.preprocess(
  emptyToNull,
  z
    .string()
    .datetime({ offset: true, message: 'Enter a valid ISO date/time' })
    .nullable(),
).transform((value) => value ?? null);

export const leadStatusSchema = z.enum(LEAD_STATUSES);
export const opportunityCategorySchema = z.enum(OPPORTUNITY_CATEGORIES);
export const prioritySchema = z.enum(PRIORITIES);

// ── Auth ────────────────────────────────────────────────────────────────────────
export const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email('Enter a valid email address').max(254),
  password: z.string().min(1, 'Password is required').max(256),
});
export type LoginInput = z.infer<typeof loginSchema>;

// ── Leads ───────────────────────────────────────────────────────────────────────
const leadBaseSchema = z.object({
  business_name: requiredText(200, 'Business name'),
  contact_name: optionalText(120),
  email: emailField,
  phone: optionalText(60),
  website: websiteField,
  country: optionalText(100),
  city: optionalText(100),
  industry: z.string().trim().min(1, 'Industry is required').max(100),
  source: z.string().trim().min(1).max(100),
  place_id: optionalText(200),
  audit_score: z.number().int().min(0).max(100).nullable().optional(),
  opportunity_category: opportunityCategorySchema.nullable().optional(),
  priority: prioritySchema.nullable(),
  status: leadStatusSchema,
  notes: z.string().trim().max(5000),
  last_contacted_at: optionalDatetime.optional(),
  next_followup_at: optionalDatetime,
  opt_out: z.boolean(),
  assigned_owner: optionalText(200),
  qualification_json: z.unknown().optional(),
});

export const leadCreateSchema = leadBaseSchema
  .omit({ audit_score: true, opportunity_category: true, last_contacted_at: true, qualification_json: true })
  .extend({
    source: z.string().trim().min(1).max(100).default('Manual'),
    industry: z.string().trim().min(1).max(100).default('Other'),
    status: leadStatusSchema.default('New'),
    priority: prioritySchema.nullable().default(null),
    notes: z.string().trim().max(5000).default(''),
    opt_out: z.boolean().default(false),
  });
export type LeadCreateInput = z.infer<typeof leadCreateSchema>;

export const leadUpdateSchema = leadBaseSchema
  .omit({
    audit_score: true,
    opportunity_category: true,
    last_contacted_at: true,
    qualification_json: true,
    place_id: true,
  })
  .partial()
  .refine((data) => Object.keys(data).length > 0, { message: 'No fields to update' });
export type LeadUpdateInput = z.infer<typeof leadUpdateSchema>;

export const leadBulkStatusSchema = z.object({
  ids: z.array(z.string().trim().min(1)).min(1, 'Select at least one lead').max(200),
  status: leadStatusSchema,
});
export type LeadBulkStatusInput = z.infer<typeof leadBulkStatusSchema>;

export const leadImportSchema = z.object({
  rows: z.array(leadCreateSchema).min(1, 'No valid rows to import').max(500, 'Import is limited to 500 rows at a time'),
  source: z.string().trim().max(100).optional(),
});
export type LeadImportInput = z.infer<typeof leadImportSchema>;

export const LEAD_SORT_FIELDS = [
  'created_at',
  'updated_at',
  'business_name',
  'audit_score',
  'status',
  'next_followup_at',
  'last_contacted_at',
] as const;

export const leadListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(25),
  search: z.string().trim().max(200).optional().default(''),
  status: leadStatusSchema.optional(),
  category: opportunityCategorySchema.optional(),
  priority: prioritySchema.optional(),
  industry: z.string().trim().max(100).optional(),
  owner: z.string().trim().max(200).optional(),
  sortBy: z.enum(LEAD_SORT_FIELDS).default('created_at'),
  sortDir: z.enum(['asc', 'desc']).default('desc'),
});
export type LeadListQuery = z.infer<typeof leadListQuerySchema>;

// ── Lead discovery ──────────────────────────────────────────────────────────────
export const WEBSITE_FILTERS = ['any', 'has_website', 'no_website_listed'] as const;
export const WEBSITE_QUALITY_FILTERS = ['any', 'needs_audit', 'weak', 'fair', 'strong'] as const;
export type WebsiteFilter = (typeof WEBSITE_FILTERS)[number];
export type WebsiteQualityFilter = (typeof WEBSITE_QUALITY_FILTERS)[number];

export const leadSearchQuerySchema = z.object({
  niche: z.string().trim().max(100).optional().default(''),
  category: z.string().trim().max(100).optional().default(''),
  business_name: z.string().trim().max(120).optional().default(''),
  city: z.string().trim().max(100).optional().default(''),
  country: z.string().trim().max(100).optional().default(''),
  website_filter: z.enum(WEBSITE_FILTERS).optional().default('any'),
  website_quality: z.enum(WEBSITE_QUALITY_FILTERS).optional().default('any'),
  pageToken: z.string().trim().max(2048).optional().default(''),
  history: z.enum(['0', '1']).optional().default('0'),
  page: z.coerce.number().int().min(1).max(50).optional().default(1),
});
export type LeadSearchQuery = z.infer<typeof leadSearchQuerySchema>;

// ── Audits ──────────────────────────────────────────────────────────────────────
export const websiteAuditSchema = z.object({
  url: z.string().trim().min(1, 'Website URL is required').max(500),
  lead_id: z.preprocess(emptyToNull, z.string().trim().max(100).nullable()).optional(),
});
export type WebsiteAuditInput = z.infer<typeof websiteAuditSchema>;

export const auditListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(12),
  search: z.string().trim().max(200).optional().default(''),
  lead_id: z.string().trim().max(100).optional(),
  sortDir: z.enum(['asc', 'desc']).default('desc'),
});
export type AuditListQuery = z.infer<typeof auditListQuerySchema>;

export const auditAttachSchema = z.object({
  lead_id: z.preprocess(emptyToNull, z.string().trim().max(100).nullable()),
});
export type AuditAttachInput = z.infer<typeof auditAttachSchema>;

export const activityListQuerySchema = z.object({
  lead_id: z.string().trim().max(100).optional(),
  activity_type: z.string().trim().max(60).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional().default(50),
});

// ── Qualification ───────────────────────────────────────────────────────────────
const qualifyAutoSchema = z.object({
  mode: z.literal('auto').optional(),
  lead_id: z.string().trim().min(1, 'lead_id is required'),
  audit_id: z.preprocess(emptyToNull, z.string().trim().max(100).nullable()).optional(),
});
const qualifyManualSchema = z.object({
  mode: z.literal('manual'),
  lead_id: z.string().trim().min(1, 'lead_id is required'),
  score: z.number().int().min(0, 'Score must be 0–100').max(100, 'Score must be 0–100'),
  category: opportunityCategorySchema.optional(),
  reason: z.string().trim().min(3, 'Add a short reason for the manual adjustment').max(500),
});
export const qualifySchema = z.union([qualifyManualSchema, qualifyAutoSchema]);
export type QualifyInput = z.infer<typeof qualifySchema>;

// ── Email generation & drafts ───────────────────────────────────────────────────
export const generateEmailSchema = z.object({
  lead_id: z.string().trim().min(1, 'Select a lead'),
  audit_id: z.preprocess(emptyToNull, z.string().trim().max(100).nullable()).optional(),
  style: z.enum(EMAIL_STYLES).default('professional'),
  email_type: z.enum(['initial', 'followup']).default('initial'),
  mode: z.enum(['full', 'subjects']).default('full'),
  additional_context: z.string().trim().max(500).optional().default(''),
});
export type GenerateEmailInput = z.infer<typeof generateEmailSchema>;

export const emailDraftCreateSchema = z.object({
  lead_id: z.preprocess(emptyToNull, z.string().trim().max(100).nullable()).optional().default(null),
  recipient: requiredEmailField,
  subject: z.string().trim().min(1, 'Subject is required').max(200, 'Subject must be at most 200 characters'),
  body: z.string().trim().min(1, 'Email body is required').max(20000, 'Email body is too long'),
});
export type EmailDraftCreateInput = z.infer<typeof emailDraftCreateSchema>;

export const emailDraftUpdateSchema = z
  .object({
    recipient: requiredEmailField.optional(),
    subject: z.string().trim().min(1).max(200).optional(),
    body: z.string().trim().min(1).max(20000).optional(),
    status: z.enum(['draft', 'approved']).optional(),
  })
  .refine((data) => Object.keys(data).length > 0, { message: 'No changes to save' });
export type EmailDraftUpdateInput = z.infer<typeof emailDraftUpdateSchema>;

export const emailListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(30),
  status: z.enum(['draft', 'approved', 'sending', 'sent', 'failed']).optional(),
  search: z.string().trim().max(200).optional().default(''),
  lead_id: z.string().trim().max(100).optional(),
});
export type EmailListQuery = z.infer<typeof emailListQuerySchema>;

export const gmailSendSchema = z.object({
  email_id: z.string().trim().min(1, 'email_id is required'),
  confirm: z.literal(true, { errorMap: () => ({ message: 'Explicit send confirmation is required' }) }),
});
export type GmailSendInput = z.infer<typeof gmailSendSchema>;

// ── Follow-ups ──────────────────────────────────────────────────────────────────
export const followupListQuerySchema = z.object({
  view: z.enum(['all', 'upcoming', 'overdue', 'today', 'unscheduled']).optional().default('all'),
  from: z.string().datetime({ offset: true }).optional(),
  to: z.string().datetime({ offset: true }).optional(),
  search: z.string().trim().max(200).optional().default(''),
});
export type FollowupListQuery = z.infer<typeof followupListQuerySchema>;

export const followupUpdateSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('complete') }),
  z.object({ action: z.literal('cancel') }),
  z.object({ action: z.literal('snooze'), days: z.number().int().min(1).max(60).default(3) }),
  z.object({
    action: z.literal('reschedule'),
    next_followup_at: z.string().datetime({ offset: true, message: 'Enter a valid date/time' }),
  }),
]);
export type FollowupUpdateInput = z.infer<typeof followupUpdateSchema>;

// ── Campaigns ───────────────────────────────────────────────────────────────────
export const campaignCreateSchema = z.object({
  name: requiredText(120, 'Campaign name'),
  description: z.string().trim().max(1000).default(''),
  target_industry: z.string().trim().max(100).default(''),
  status: z.enum(CAMPAIGN_STATUSES).default('Draft'),
});
export type CampaignCreateInput = z.infer<typeof campaignCreateSchema>;
export const campaignUpdateSchema = campaignCreateSchema.partial().refine((data) => Object.keys(data).length > 0, {
  message: 'No changes to save',
});
export type CampaignUpdateInput = z.infer<typeof campaignUpdateSchema>;

// ── Settings / suppression ──────────────────────────────────────────────────────
export const settingsUpdateSchema = z.object({
  agency_name: requiredText(100, 'Agency name'),
  portfolio_url: requiredText(500, 'Portfolio URL').transform((value, ctx) => {
    try {
      const url = new URL(value);
      if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('bad protocol');
      return url.toString().replace(/\/$/, '');
    } catch {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Portfolio URL must be a valid http(s) URL' });
      return z.NEVER;
    }
  }),
  sender_name: requiredText(100, 'Sender name'),
  reply_to: z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? null : value),
    z.string().trim().email('Reply-to must be a valid email').max(254).nullable(),
  ),
  email_signature: z.string().trim().min(1, 'Signature is required').max(1000),
  default_followup_days: z.coerce.number().int().min(1).max(60),
  daily_send_limit: z.coerce.number().int().min(1).max(300),
});
export type SettingsUpdateInput = z.infer<typeof settingsUpdateSchema>;

export const suppressionCreateSchema = z.object({
  email: requiredEmailField,
  reason: z.string().trim().min(2, 'Reason is required').max(300),
});
export type SuppressionCreateInput = z.infer<typeof suppressionCreateSchema>;
