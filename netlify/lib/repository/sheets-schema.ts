/** Google Sheets schema definition. Order here is the order used when tabs/headers are first created. */

export const SHEET_TABS = {
  Leads: [
    'lead_id',
    'business_name',
    'contact_name',
    'email',
    'phone',
    'website',
    'country',
    'city',
    'industry',
    'source',
    'place_id',
    'audit_score',
    'opportunity_category',
    'priority',
    'status',
    'notes',
    'created_at',
    'updated_at',
    'last_contacted_at',
    'next_followup_at',
    'opt_out',
    // Extra columns added by Prospect AI to support ownership and stored qualification results.
    'assigned_owner',
    'qualification_json',
  ],
  Audits: [
    'audit_id',
    'lead_id',
    'website',
    'http_status',
    'https_enabled',
    'page_title',
    'meta_description',
    'viewport',
    'h1_present',
    'image_alt_coverage',
    'performance_score',
    'accessibility_score',
    'seo_score',
    'overall_score',
    'findings_json',
    'recommendations_json',
    'created_at',
  ],
  Emails: [
    'email_id',
    'lead_id',
    'recipient',
    'subject',
    'body',
    'status',
    'gmail_message_id',
    'created_at',
    'sent_at',
    'reply_status',
    'approved_by',
  ],
  Activities: ['activity_id', 'lead_id', 'activity_type', 'description', 'created_at', 'created_by'],
  Settings: ['setting_key', 'setting_value', 'updated_at'],
  Suppression: ['email', 'reason', 'created_at'],
} as const satisfies Record<string, readonly string[]>;

export type SheetTabName = keyof typeof SHEET_TABS;

export const SHEET_TAB_NAMES = Object.keys(SHEET_TABS) as SheetTabName[];

export const DEFAULT_SPREADSHEET_TITLE = 'DigitalWave Prospect AI CRM';
