import type {
  AuditCategoryKey,
  CampaignStatus,
  EmailStatus,
  LeadStatus,
  OpportunityCategory,
  Priority,
} from './constants';

// ── API envelope ────────────────────────────────────────────────────────────────
export interface ApiError {
  code: string;
  message: string;
  details?: unknown;
}

export type ApiResponse<T> =
  | { success: true; data: T; error: null }
  | { success: false; data: null; error: ApiError };

// ── Leads ───────────────────────────────────────────────────────────────────────
export interface QualificationAdjustment {
  date: string;
  from: number;
  to: number;
  by: string;
  reason: string;
}

export interface QualificationResult {
  score: number;
  category: OpportunityCategory;
  confidence: 'high' | 'medium' | 'low';
  evidence: string[];
  opportunities: string[];
  recommended_services: string[];
  reasoning: string;
  provider: 'ai' | 'deterministic';
  model: string | null;
  scored_at: string;
  baseline_score?: number;
  adjustments?: QualificationAdjustment[];
}

export interface Lead {
  lead_id: string;
  business_name: string;
  contact_name: string | null;
  email: string | null;
  phone: string | null;
  website: string | null;
  country: string | null;
  city: string | null;
  industry: string;
  source: string;
  place_id: string | null;
  audit_score: number | null;
  opportunity_category: OpportunityCategory | null;
  priority: Priority | null;
  status: LeadStatus;
  notes: string;
  created_at: string;
  updated_at: string;
  last_contacted_at: string | null;
  next_followup_at: string | null;
  opt_out: boolean;
  assigned_owner: string | null;
  qualification: QualificationResult | null;
}

export type LeadInput = Omit<
  Lead,
  | 'lead_id'
  | 'created_at'
  | 'updated_at'
  | 'last_contacted_at'
  | 'audit_score'
  | 'opportunity_category'
  | 'qualification'
> & {
  priority?: Priority | null;
};

export interface LeadListResult {
  items: Lead[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  statusCounts?: Record<string, number>;
}

// ── Website audits ──────────────────────────────────────────────────────────────
export type CheckStatus = 'pass' | 'warn' | 'fail' | 'info';
export type CheckSeverity = 'critical' | 'high' | 'medium' | 'low' | 'info';
export type EvidenceSource = 'measured' | 'observed' | 'heuristic';

export interface AuditCheck {
  id: string;
  category: AuditCategoryKey;
  label: string;
  status: CheckStatus;
  severity: CheckSeverity;
  source: EvidenceSource;
  evidence: string;
  recommendation?: string;
}

export interface AuditCategoryScore {
  key: AuditCategoryKey;
  label: string;
  score: number;
  weight: number;
  source: 'heuristic' | 'measured' | 'blended';
  summary: string;
}

export interface PageSpeedMetric {
  id: string;
  label: string;
  display_value: string;
  numeric_value?: number | null;
  rating?: 'good' | 'needs-improvement' | 'poor' | 'unknown';
}

export interface PageSpeedResult {
  configured: boolean;
  available: boolean;
  strategy: 'mobile';
  error: string | null;
  fetched_at: string | null;
  final_url: string | null;
  scores: {
    performance: number | null;
    accessibility: number | null;
    best_practices: number | null;
    seo: number | null;
  };
  metrics: PageSpeedMetric[];
}

export interface RedirectHop {
  from: string;
  to: string;
  status: number;
}

export interface AuditFindings {
  requested_url: string;
  final_url: string | null;
  fetched_at: string;
  fetch_ok: boolean;
  fetch_error: string | null;
  http_status: number | null;
  https_enabled: boolean | null;
  response_time_ms: number | null;
  content_type: string | null;
  page_size_bytes: number | null;
  body_truncated: boolean;
  redirect_chain: RedirectHop[];
  title: string | null;
  title_length: number | null;
  meta_description: string | null;
  meta_description_length: number | null;
  viewport: boolean | null;
  viewport_content: string | null;
  h1_present: boolean | null;
  h1_count: number | null;
  h1_text: string | null;
  heading_outline: { level: number; text: string }[];
  heading_hierarchy_ok: boolean | null;
  images_total: number | null;
  images_missing_alt: number | null;
  image_alt_coverage: number | null;
  canonical_url: string | null;
  robots_meta: string | null;
  social: {
    og_title: boolean;
    og_description: boolean;
    og_image: boolean;
    twitter_card: boolean;
    present_count: number;
    total: number;
  };
  mobile: {
    viewport: boolean;
    responsive_images: number;
    media_queries_in_inline_css: number;
    legacy_plugins: boolean;
  };
  nav: {
    nav_elements: number;
    internal_links: number;
    external_links: number;
    has_header: boolean;
    has_footer: boolean;
  };
  contact: {
    emails: string[];
    phones: string[];
    has_contact_link: boolean;
    has_contact_form: boolean;
  };
  ecommerce: {
    signals: string[];
    platforms: string[];
    has_product_schema: boolean;
    has_cart_link: boolean;
    has_checkout_link: boolean;
    has_price_mentions: boolean;
    has_payment_provider: boolean;
  };
  accessibility: {
    lang: string | null;
    forms_total: number;
    forms_unlabeled: number;
    empty_links: number;
    skip_link: boolean;
  };
  design: {
    tables: number;
    legacy_tags: number;
    marquee_tags: number;
    font_tags: number;
    doctype_html5: boolean | null;
  };
  checks: AuditCheck[];
  categories: AuditCategoryScore[];
  overall_score: number | null;
  grade: string;
  pagespeed: PageSpeedResult;
  scoring_method: string;
}

export interface AuditPriority {
  rank: number;
  title: string;
  why: string;
  service: string;
  impact: 'High' | 'Medium' | 'Low';
  effort: 'Low' | 'Medium' | 'High';
}

export interface AuditRecommendations {
  critical_findings: string[];
  priorities: AuditPriority[];
  redesign_priorities: string[];
  opportunities: string[];
  suggested_services: string[];
}

export interface Audit {
  audit_id: string;
  lead_id: string | null;
  website: string;
  http_status: number | null;
  https_enabled: boolean | null;
  page_title: string | null;
  meta_description: string | null;
  viewport: boolean | null;
  h1_present: boolean | null;
  image_alt_coverage: number | null;
  performance_score: number | null;
  accessibility_score: number | null;
  seo_score: number | null;
  overall_score: number | null;
  findings: AuditFindings;
  recommendations: AuditRecommendations;
  created_at: string;
}

export interface AuditListItem extends Omit<Audit, 'findings' | 'recommendations'> {
  critical_count: number;
  top_priority: string | null;
  pagespeed_available: boolean;
  category_scores: Pick<AuditCategoryScore, 'key' | 'label' | 'score'>[];
}

// ── Emails ──────────────────────────────────────────────────────────────────────
export interface EmailDraft {
  email_id: string;
  lead_id: string | null;
  recipient: string;
  subject: string;
  body: string;
  status: EmailStatus;
  gmail_message_id: string | null;
  created_at: string;
  sent_at: string | null;
  reply_status: 'none' | 'replied';
  approved_by: string | null;
}

export interface GeneratedEmail {
  subject: string;
  body: string;
  provider: 'ai' | 'deterministic';
  model: string | null;
  style: string;
  email_type: 'initial' | 'followup';
  notice: string | null;
  evidence_used: string[];
}

export interface GeneratedSubjects {
  subjects: string[];
  provider: 'ai' | 'deterministic';
  model: string | null;
  notice: string | null;
}

// ── Activities ──────────────────────────────────────────────────────────────────
export interface Activity {
  activity_id: string;
  lead_id: string | null;
  activity_type: string;
  description: string;
  created_at: string;
  created_by: string;
}

// ── Settings / campaigns / suppression ──────────────────────────────────────────
export interface AppSettings {
  agency_name: string;
  portfolio_url: string;
  sender_name: string;
  reply_to: string;
  email_signature: string;
  default_followup_days: number;
  daily_send_limit: number;
}

export interface Campaign {
  campaign_id: string;
  name: string;
  description: string;
  target_industry: string;
  status: CampaignStatus;
  created_at: string;
  updated_at: string;
  created_by: string;
}

export interface CampaignWithStats extends Campaign {
  matching_leads: number;
  qualified_leads: number;
  emails_sent: number;
  replies: number;
}

export interface SuppressionEntry {
  email: string;
  reason: string;
  created_at: string;
}

// ── Dashboard ───────────────────────────────────────────────────────────────────
export interface DashboardStats {
  metrics: {
    total_leads: number;
    new_leads: number;
    qualified_leads: number;
    websites_audited: number;
    redesign_opportunities: number;
    ecommerce_opportunities: number;
    new_website_opportunities: number;
    performance_opportunities: number;
    email_drafts: number;
    emails_sent: number;
    replies_received: number;
    interested_prospects: number;
    meetings_scheduled: number;
    proposals_sent: number;
    won_clients: number;
    lost_leads: number;
  };
  conversion: {
    lead_to_qualified: number;
    contacted_to_replied: number;
    replied_to_interested: number;
    lead_to_won: number;
    sent_to_reply: number;
    interested_to_won: number;
  };
  charts: {
    lead_acquisition: { date: string; leads: number; qualified: number }[];
    status_distribution: { status: string; count: number }[];
    opportunity_categories: { category: string; label: string; count: number }[];
    outreach_activity: { date: string; drafts: number; sent: number; replies: number }[];
    monthly_conversion: { month: string; leads: number; won: number; conversion_rate: number }[];
  };
  recent_activity: Activity[];
  generated_at: string;
}

// ── Lead discovery ──────────────────────────────────────────────────────────────
export type LeadSearchSource = 'google_places' | 'openstreetmap';

export interface DiscoveredBusiness {
  place_id: string;
  business_name: string;
  category: string | null;
  address: string | null;
  website: string | null;
  phone: string | null;
  email: string | null;
  map_url: string | null;
  rating: number | null;
  rating_count: number | null;
  country: string | null;
  city: string | null;
  industry: string;
  website_listing: 'listed' | 'not_listed';
  existing_lead_id: string | null;
  existing_audit_score: number | null;
}

export interface LeadSearchResult {
  items: DiscoveredBusiness[];
  next_page_token: string | null;
  page: number;
  returned: number;
  total_available: number | null;
  filters_echo: Record<string, string>;
  duplicates_in_page: number;
  source: LeadSearchSource;
  notice: string | null;
}

export interface SearchHistoryEntry {
  id: string;
  filters: Record<string, string>;
  result_count: number;
  searched_at: string;
  searched_by: string;
}

// ── Follow-ups ──────────────────────────────────────────────────────────────────
export type FollowupBucket = 'overdue' | 'today' | 'upcoming' | 'unscheduled';

export interface FollowupItem {
  lead_id: string;
  business_name: string;
  contact_name: string | null;
  email: string | null;
  status: LeadStatus;
  opportunity_category: OpportunityCategory | null;
  priority: Priority | null;
  next_followup_at: string | null;
  last_contacted_at: string | null;
  bucket: FollowupBucket;
  last_activity: Pick<Activity, 'activity_type' | 'description' | 'created_at'> | null;
}

export interface FollowupsResult {
  items: FollowupItem[];
  counts: { overdue: number; today: number; upcoming: number; unscheduled: number };
  generated_at: string;
}

// ── Gmail / integrations ────────────────────────────────────────────────────────
export interface GmailStatus {
  configured: boolean;
  connected: boolean;
  email: string | null;
  scopes: string[];
  connected_at: string | null;
  connected_by: string | null;
  has_refresh_token: boolean;
  invalid: boolean;
  can_send: boolean;
  can_read_replies: boolean;
  last_reply_sync_at: string | null;
  last_reply_sync_result: { checked: number; replies_found: number } | null;
  missing_config: string[];
}

export interface IntegrationStatus {
  app: {
    name: string;
    portfolio_url: string;
    environment: string;
  };
  admin: {
    configured: boolean;
    email: string | null;
  };
  database: {
    provider: 'google_sheets' | 'local_json' | 'not_configured';
    configured: boolean;
    connected: boolean;
    message: string;
    spreadsheet_url: string | null;
    missing_config: string[];
  };
  lead_discovery: {
    configured: boolean;
    provider: LeadSearchSource;
    provider_label: string;
    free: boolean;
    missing_config: string[];
    message: string;
  };
  pagespeed: {
    configured: boolean;
    message: string;
  };
  ai: {
    configured: boolean;
    provider: string;
    model: string | null;
    mode: 'ai' | 'deterministic';
    message: string;
  };
  gmail: GmailStatus;
  encryption: {
    configured: boolean;
    message: string;
  };
}

// ── Session ─────────────────────────────────────────────────────────────────────
export interface SessionInfo {
  user: { email: string; role: 'admin' };
  expires_at: string;
  csrf_token: string;
  app_name: string;
}
