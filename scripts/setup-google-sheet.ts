/**
 * Create the Google Sheets CRM spreadsheet with all required tabs and headers, then print the
 * values to add to your environment.
 *
 *   npm run sheets:setup
 *
 * Requires GOOGLE_SERVICE_ACCOUNT_EMAIL and GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY in .env / .env.local
 * (or the shell environment). Uses the Google Sheets + Drive REST APIs through a service-account JWT.
 * Never prints the private key.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { JWT } from 'google-auth-library';
import { SHEET_TABS, SHEET_TAB_NAMES } from '../netlify/lib/repository/sheets-schema';
import { normalizePrivateKey } from '../netlify/lib/config';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
dotenv.config({ path: path.join(ROOT, '.env') });
dotenv.config({ path: path.join(ROOT, '.env.local'), override: true });

const SCOPES = [
  'https://www.googleapis.com/auth/spreadsheets',
  'https://www.googleapis.com/auth/drive',
];

async function main() {
  const clientEmail = (process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL || '').trim();
  const privateKey = normalizePrivateKey(process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY || '');
  const adminEmail = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  if (!clientEmail || !privateKey) {
    console.error('Set GOOGLE_SERVICE_ACCOUNT_EMAIL and GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY first (see README → Google Sheets setup).');
    process.exit(1);
  }

  const auth = new JWT({ email: clientEmail, key: privateKey, scopes: SCOPES });
  const tokenResponse = await auth.getAccessToken();
  const token = typeof tokenResponse === 'string' ? tokenResponse : tokenResponse?.token;
  if (!token) throw new Error('Could not obtain a Google access token. Check the service account key.');
  const authHeaders = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

  console.log('Creating spreadsheet "DigitalWave Prospect AI CRM"…');
  const createResponse = await fetch('https://sheets.googleapis.com/v4/spreadsheets', {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({
      properties: { title: 'DigitalWave Prospect AI CRM', locale: 'en_US', timeZone: 'Etc/UTC' },
      sheets: SHEET_TAB_NAMES.map((name) => ({
        properties: { title: name, gridProperties: { rowCount: 1000, columnCount: Math.max(12, SHEET_TABS[name].length + 2) } },
      })),
    }),
  });
  const created = (await createResponse.json()) as { spreadsheetId?: string; spreadsheetUrl?: string; error?: { message?: string } };
  if (!createResponse.ok || !created.spreadsheetId) {
    throw new Error(`Could not create the spreadsheet: ${created.error?.message || `HTTP ${createResponse.status}`}`);
  }
  const spreadsheetId = created.spreadsheetId;
  console.log(`Created spreadsheet ${spreadsheetId}`);

  // Write header rows.
  const data = SHEET_TAB_NAMES.map((name) => ({
    range: `'${name}'!A1`,
    values: [[...SHEET_TABS[name]]],
  }));
  const updateResponse = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values:batchUpdate`,
    {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ valueInputOption: 'RAW', data }),
    },
  );
  if (!updateResponse.ok) {
    const errorBody = (await updateResponse.json().catch(() => ({}))) as { error?: { message?: string } };
    throw new Error(`Spreadsheet created, but writing headers failed: ${errorBody.error?.message || `HTTP ${updateResponse.status}`}`);
  }
  console.log('Tabs and headers are ready.');

  // Best-effort: share with the admin so they can open it from the browser.
  let shared = false;
  if (adminEmail) {
    const shareResponse = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(spreadsheetId)}/permissions?sendNotificationEmail=false&supportsAllDrives=true`,
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ role: 'writer', type: 'user', emailAddress: adminEmail }),
      },
    );
    shared = shareResponse.ok;
    if (!shared) {
      const body = await shareResponse.text().catch(() => '');
      console.warn(`Could not share the sheet with ${adminEmail} automatically${body ? ` (${body.slice(0, 160)})` : ''}.`);
      console.warn('Share it manually (Editor access) or enable the Google Drive API for the project.');
    } else {
      console.log(`Shared the spreadsheet with ${adminEmail} as Editor.`);
    }
  }

  console.log('');
  console.log('Add these to your environment (Netlify → Site configuration → Environment variables, or .env.local):');
  console.log('');
  console.log(`DATABASE_PROVIDER=google`);
  console.log(`GOOGLE_SHEETS_SPREADSHEET_ID=${spreadsheetId}`);
  console.log('');
  console.log(`Spreadsheet URL: ${created.spreadsheetUrl || `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`}`);
  console.log(`Service account: ${clientEmail} (must have Editor access — keep sharing with it)`);
  if (!shared) console.log('If you share the sheet with your own Google account, keep the service account as an Editor too.');
  console.log('The app also creates missing tabs/headers automatically on first use.');
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
