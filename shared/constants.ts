export const LEAD_STATUSES = [
  'New',
  'Qualified',
  'Contacted',
  'Replied',
  'Interested',
  'Meeting Scheduled',
  'Proposal Sent',
  'Won',
  'Lost',
] as const;
export type LeadStatus = (typeof LEAD_STATUSES)[number];

/** Statuses that mean a prospect is interested or further down the funnel. */
export const INTERESTED_STATUSES: LeadStatus[] = [
  'Interested',
  'Meeting Scheduled',
  'Proposal Sent',
  'Won',
];

export const OPPORTUNITY_CATEGORIES = [
  'REDESIGN_REQUIRED',
  'NEW_WEBSITE_OPPORTUNITY',
  'ECOMMERCE_OPPORTUNITY',
  'PERFORMANCE_IMPROVEMENT',
  'LOW_PRIORITY',
] as const;
export type OpportunityCategory = (typeof OPPORTUNITY_CATEGORIES)[number];

export const CATEGORY_LABELS: Record<OpportunityCategory, string> = {
  REDESIGN_REQUIRED: 'Redesign required',
  NEW_WEBSITE_OPPORTUNITY: 'New website opportunity',
  ECOMMERCE_OPPORTUNITY: 'E-commerce opportunity',
  PERFORMANCE_IMPROVEMENT: 'Performance improvement',
  LOW_PRIORITY: 'Low priority',
};

export const PRIORITIES = ['High', 'Medium', 'Low'] as const;
export type Priority = (typeof PRIORITIES)[number];

export const EMAIL_STATUSES = ['draft', 'approved', 'sending', 'sent', 'failed'] as const;
export type EmailStatus = (typeof EMAIL_STATUSES)[number];

export const EMAIL_STYLES = ['professional', 'friendly', 'short', 'consultative'] as const;
export type EmailStyle = (typeof EMAIL_STYLES)[number];

export const TARGET_INDUSTRIES = [
  'Restaurants',
  'Hotels',
  'Travel agencies',
  'Clinics',
  'Real estate',
  'E-commerce brands',
  'Clothing stores',
  'Beauty salons',
  'Construction companies',
  'Local service businesses',
  'Digital agencies',
  'Other',
] as const;

/** Industries where an absent online store is a meaningful e-commerce signal. */
export const ECOMMERCE_SENSITIVE_INDUSTRIES = [
  'E-commerce brands',
  'Clothing stores',
  'Beauty salons',
  'Restaurants',
];

export const SERVICE_CATALOG = [
  'Elementor Website Redesign',
  'WooCommerce Store Development',
  'Mobile Optimization',
  'Speed Optimization',
  'Landing Page Redesign',
  'Website Maintenance',
  'SEO Foundations',
  'Accessibility Remediation',
  'WordPress Migration & Rebuild',
] as const;
export type ServiceName = (typeof SERVICE_CATALOG)[number];

export const AUDIT_CATEGORY_KEYS = [
  'technical',
  'seo',
  'mobile',
  'accessibility',
  'ecommerce',
  'design',
] as const;
export type AuditCategoryKey = (typeof AUDIT_CATEGORY_KEYS)[number];

export const AUDIT_CATEGORY_META: Record<
  AuditCategoryKey,
  { label: string; weight: number; description: string }
> = {
  technical: {
    label: 'Technical health',
    weight: 0.25,
    description: 'HTTPS, response status, fetch reliability and measured speed signals.',
  },
  seo: {
    label: 'SEO basics',
    weight: 0.2,
    description: 'Title, meta description, headings, canonical, robots and social metadata.',
  },
  mobile: {
    label: 'Mobile experience',
    weight: 0.15,
    description: 'Viewport, responsive images, inline media queries and measured mobile speed.',
  },
  accessibility: {
    label: 'Accessibility',
    weight: 0.15,
    description: 'Language, alt text, form labels, link names, heading structure and measured audit.',
  },
  ecommerce: {
    label: 'E-commerce readiness',
    weight: 0.1,
    description: 'Public storefront, product, cart, checkout, payment and product-schema signals.',
  },
  design: {
    label: 'Design & conversion',
    weight: 0.15,
    description: 'Observable structure, contact visibility and legacy markup heuristics.',
  },
};

export const CAMPAIGN_STATUSES = ['Draft', 'Active', 'Paused', 'Completed'] as const;
export type CampaignStatus = (typeof CAMPAIGN_STATUSES)[number];

export const SUPPRESSION_REASONS = ['Opt-out request', 'Hard bounce', 'Manual do-not-contact', 'Other'] as const;
