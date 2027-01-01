/** RFC 4180-compatible CSV helpers used by CRM export, import and discovery export. */

export function csvEscape(value: unknown): string {
  if (value === null || value === undefined) return '';
  const text = typeof value === 'string' ? value : String(value);
  if (/[",\r\n]/.test(text) || /^\s|\s$/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

export function toCsv(headers: string[], rows: Array<Array<unknown>>): string {
  const lines = [headers.map(csvEscape).join(',')];
  for (const row of rows) lines.push(row.map(csvEscape).join(','));
  return `${lines.join('\r\n')}\r\n`;
}

/** Parse CSV text into a matrix of raw string cells. Handles quoted newlines and escaped quotes. */
export function parseCsvMatrix(input: string): string[][] {
  const text = input.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (inQuotes) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += char;
      }
      continue;
    }
    if (char === '"') {
      inQuotes = true;
    } else if (char === ',') {
      row.push(cell);
      cell = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[i + 1] === '\n') i += 1;
      row.push(cell);
      cell = '';
      if (row.some((value) => value.trim() !== '')) rows.push(row);
      row = [];
    } else {
      cell += char;
    }
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell);
    if (row.some((value) => value.trim() !== '')) rows.push(row);
  }
  return rows;
}

export function parseCsvObjects(input: string): { headers: string[]; rows: Record<string, string>[] } {
  const matrix = parseCsvMatrix(input);
  if (matrix.length === 0) return { headers: [], rows: [] };
  const headers = matrix[0].map((header) => header.trim());
  const rows = matrix.slice(1).map((cells) => {
    const record: Record<string, string> = {};
    headers.forEach((header, index) => {
      record[header] = (cells[index] ?? '').trim();
    });
    return record;
  });
  return { headers, rows };
}

export function normalizeHeader(header: string): string {
  return header
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_')
    .replace(/[^a-z0-9_]/g, '');
}

export const LEAD_IMPORT_ALIASES: Record<string, string[]> = {
  business_name: ['business_name', 'business', 'business name', 'company', 'company name', 'name', 'organization'],
  contact_name: ['contact_name', 'contact', 'contact person', 'contact name', 'full name', 'owner'],
  email: ['email', 'business email', 'e-mail', 'email address', 'contact email'],
  phone: ['phone', 'business phone', 'phone number', 'telephone', 'mobile'],
  website: ['website', 'website url', 'url', 'web', 'site'],
  country: ['country'],
  city: ['city', 'town'],
  industry: ['industry', 'niche', 'category', 'business category'],
  status: ['status', 'lead status', 'stage'],
  priority: ['priority'],
  source: ['source', 'lead source'],
  notes: ['notes', 'note', 'comments', 'description'],
  assigned_owner: ['assigned_owner', 'owner', 'assigned to', 'assigned owner'],
  next_followup_at: ['next_followup_at', 'next follow-up', 'next follow up', 'follow-up date', 'followup date', 'followup_at'],
  opt_out: ['opt_out', 'optout', 'unsubscribed', 'do not contact'],
};

export const LEAD_EXPORT_HEADERS = [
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
  'assigned_owner',
  'notes',
  'created_at',
  'updated_at',
  'last_contacted_at',
  'next_followup_at',
  'opt_out',
] as const;

/** Convert truthy CSV values (true/1/yes/y) into booleans. */
export function parseCsvBoolean(value: string): boolean {
  return ['true', '1', 'yes', 'y'].includes(value.trim().toLowerCase());
}

/** Convert a CSV date into ISO datetime when possible. Returns original value when unparsable (server will reject). */
export function parseCsvDate(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return '';
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return trimmed;
  return parsed.toISOString();
}
