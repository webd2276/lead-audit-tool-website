/**
 * Local development / self-hosted server.
 * Serves the same /api routes as netlify.toml by calling the exact handler functions used by
 * the Netlify Functions. With --serve-dist it also serves the built SPA from ./dist.
 *
 *   npm run dev:api     API only on http://localhost:8888
 *   npm run dev         Vite (5173) + API (8888)
 *   npm start           Built app + API on http://localhost:8888
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import {
  activities,
  aiEmailGenerate,
  aiQualify,
  audits,
  authConfig,
  authLogin,
  authLogout,
  authSession,
  campaigns,
  dashboardStats,
  emails,
  followups,
  gmailAuthUrl,
  gmailDisconnect,
  gmailOAuthCallback,
  gmailRevoke,
  gmailSend,
  gmailStatus,
  gmailSyncReplies,
  integrationsStatus,
  leadSearch,
  leadSearchHistory,
  leads,
  leadsExport,
  leadsImport,
  notFoundHandler,
  settingsGet,
  settingsUpdate,
  suppression,
  websiteAudit,
} from '../netlify/lib/api/handlers';
import { errorToResponse, fail } from '../netlify/lib/http';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
dotenv.config({ path: path.join(ROOT, '.env') });
dotenv.config({ path: path.join(ROOT, '.env.local'), override: true });

type Handler = (req: Request) => Promise<Response> | Response;

interface Route {
  method: string;
  pattern: RegExp;
  params: string[];
  handler: Handler;
  /** Static query params appended by the Netlify redirect (e.g. bulk=1). */
  preset?: Record<string, string>;
}

function route(method: string, pathPattern: string, handler: Handler, preset?: Record<string, string>): Route {
  const params: string[] = [];
  const regexSource = pathPattern
    .split('/')
    .map((segment) => {
      if (segment.startsWith(':')) {
        params.push(segment.slice(1));
        return '([^/]+)';
      }
      return segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    })
    .join('/');
  return { method, pattern: new RegExp(`^${regexSource}$`), params, handler, preset };
}

const ROUTES: Route[] = [
  route('POST', '/api/auth/login', authLogin),
  route('POST', '/api/auth/logout', authLogout),
  route('GET', '/api/auth/session', authSession),
  route('GET', '/api/auth/config', authConfig),
  route('POST', '/api/leads/bulk', leads, { bulk: '1' }),
  route('POST', '/api/leads/import', leadsImport),
  route('GET', '/api/leads/export', leadsExport),
  route('GET', '/api/leads/:id', leads),
  route('PATCH', '/api/leads/:id', leads),
  route('PUT', '/api/leads/:id', leads),
  route('DELETE', '/api/leads/:id', leads),
  route('GET', '/api/leads', leads),
  route('POST', '/api/leads', leads),
  route('GET', '/api/lead-search/history', leadSearchHistory),
  route('DELETE', '/api/lead-search/history', leadSearchHistory),
  route('GET', '/api/lead-search', leadSearch),
  route('POST', '/api/website-audit', websiteAudit),
  route('GET', '/api/audits/:id', audits),
  route('PATCH', '/api/audits/:id', audits),
  route('GET', '/api/audits', audits),
  route('POST', '/api/ai/qualify', aiQualify),
  route('POST', '/api/ai/generate-email', aiEmailGenerate),
  route('POST', '/api/gmail/connect', gmailAuthUrl),
  route('GET', '/api/gmail/connect', gmailAuthUrl),
  route('POST', '/api/gmail/auth-url', gmailAuthUrl),
  route('GET', '/api/gmail/callback', gmailOAuthCallback),
  route('GET', '/api/gmail/status', gmailStatus),
  route('POST', '/api/gmail/send', gmailSend),
  route('POST', '/api/gmail/disconnect', gmailDisconnect),
  route('POST', '/api/gmail/revoke', gmailRevoke),
  route('POST', '/api/gmail/sync-replies', gmailSyncReplies),
  route('GET', '/api/emails/:id', emails),
  route('PATCH', '/api/emails/:id', emails),
  route('PUT', '/api/emails/:id', emails),
  route('DELETE', '/api/emails/:id', emails),
  route('GET', '/api/emails', emails),
  route('POST', '/api/emails', emails),
  route('GET', '/api/followups/:id', followups),
  route('PATCH', '/api/followups/:id', followups),
  route('PUT', '/api/followups/:id', followups),
  route('GET', '/api/followups', followups),
  route('GET', '/api/dashboard/stats', dashboardStats),
  route('PUT', '/api/settings/update', settingsUpdate),
  route('POST', '/api/settings/update', settingsUpdate),
  route('GET', '/api/settings', settingsGet),
  route('GET', '/api/integrations/status', integrationsStatus),
  route('GET', '/api/campaigns/:id', campaigns),
  route('PATCH', '/api/campaigns/:id', campaigns),
  route('PUT', '/api/campaigns/:id', campaigns),
  route('DELETE', '/api/campaigns/:id', campaigns),
  route('GET', '/api/campaigns', campaigns),
  route('POST', '/api/campaigns', campaigns),
  route('GET', '/api/suppression', suppression),
  route('POST', '/api/suppression', suppression),
  route('DELETE', '/api/suppression', suppression),
  route('GET', '/api/activities', activities),
];

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.map': 'application/json',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
};

async function nodeRequestToWebRequest(req: http.IncomingMessage, origin: string): Promise<Request> {
  const url = `${origin}${req.url || '/'}`;
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) for (const item of value) headers.append(key, item);
    else headers.set(key, value);
  }
  const method = (req.method || 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD') {
    return new Request(url, { method, headers });
  }
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  const body = Buffer.concat(chunks);
  return new Request(url, { method, headers, body: body.length ? new Uint8Array(body) : undefined });
}

async function sendWebResponse(res: http.ServerResponse, webResponse: Response): Promise<void> {
  const headers: Record<string, string | string[]> = {};
  webResponse.headers.forEach((value, key) => {
    if (key === 'set-cookie') return;
    headers[key] = value;
  });
  const cookies = typeof webResponse.headers.getSetCookie === 'function' ? webResponse.headers.getSetCookie() : [];
  if (cookies.length > 0) headers['set-cookie'] = cookies;
  res.writeHead(webResponse.status, headers);
  const buffer = Buffer.from(await webResponse.arrayBuffer());
  res.end(buffer);
}

function serveStatic(req: http.IncomingMessage, res: http.ServerResponse, pathname: string): boolean {
  const distDir = path.join(ROOT, 'dist');
  if (!fs.existsSync(distDir)) return false;
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return false;
  }
  const relative = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
  let filePath = path.resolve(distDir, relative);
  if (!filePath.startsWith(path.resolve(distDir) + path.sep) && filePath !== path.resolve(distDir)) return false;
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    // SPA fallback for client-side routes (only for GET requests without a file extension).
    if ((req.method || 'GET').toUpperCase() !== 'GET' || path.extname(relative)) return false;
    filePath = path.join(distDir, 'index.html');
    if (!fs.existsSync(filePath)) return false;
  }
  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, {
    'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'X-Frame-Options': 'DENY',
    ...(relative.startsWith('assets/') ? { 'Cache-Control': 'public, max-age=31536000, immutable' } : { 'Cache-Control': 'no-cache' }),
  });
  fs.createReadStream(filePath).pipe(res);
  return true;
}

async function handleApi(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const pathname = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, '') : url.pathname;
  let pathMatched = false;
  for (const entry of ROUTES) {
    const match = entry.pattern.exec(pathname);
    if (!match) continue;
    pathMatched = true;
    if (entry.method !== req.method.toUpperCase()) continue;
    const target = new URL(req.url);
    if (entry.preset) for (const [key, value] of Object.entries(entry.preset)) target.searchParams.set(key, value);
    entry.params.forEach((name, index) => target.searchParams.set(name, decodeURIComponent(match[index + 1])));
    // Preserve the original path for handlers/logging while exposing redirect-style query params.
    const forwardHeaders = new Headers(req.headers);
    forwardHeaders.set('x-original-path', url.pathname);
    const forwarded = new Request(target.toString(), {
      method: req.method,
      headers: forwardHeaders,
      body: req.method === 'GET' || req.method === 'HEAD' ? undefined : req.body,
      // @ts-expect-error duplex is required by undici for streaming bodies
      duplex: 'half',
    });
    try {
      return await entry.handler(forwarded);
    } catch (error) {
      return errorToResponse(error);
    }
  }
  if (pathMatched) {
    return fail('METHOD_NOT_ALLOWED', `Method ${req.method} is not allowed for this route.`, 405);
  }
  return notFoundHandler();
}

const serveDist = process.argv.includes('--serve-dist') || process.env.SERVE_DIST === '1';
const port = Number(process.env.PORT || 8888);
const host = process.env.HOST || '127.0.0.1';

const server = http.createServer(async (req, res) => {
  try {
    const origin = `http://${req.headers.host || `127.0.0.1:${port}`}`;
    const url = new URL(req.url || '/', origin);
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
      const webRequest = await nodeRequestToWebRequest(req, origin);
      const webResponse = await handleApi(webRequest);
      await sendWebResponse(res, webResponse);
      return;
    }
    if (url.pathname === '/healthz') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (serveDist && serveStatic(req, res, url.pathname)) return;
    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(
      JSON.stringify({
        success: false,
        data: null,
        error: {
          code: 'NOT_FOUND',
          message: serveDist
            ? 'Not found. Run "npm run build" first to generate the dist folder.'
            : 'This local server only handles /api routes. Run "npm run dev" and open http://localhost:5173 for the UI, or "npm start" to serve the built app.',
        },
      }),
    );
  } catch (error) {
    console.error('[dev-server] Unhandled request error', error);
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ success: false, data: null, error: { code: 'INTERNAL_ERROR', message: 'Unexpected server error.' } }));
    } else {
      res.end();
    }
  }
});

server.listen(port, host, () => {
  console.log(`[dev-server] API listening on http://${host === '127.0.0.1' ? 'localhost' : host}:${port}${serveDist ? ' (serving ./dist)' : ''}`);
  console.log('[dev-server] Routes: /api/auth/*, /api/leads*, /api/lead-search*, /api/website-audit, /api/audits*, /api/ai/*, /api/emails*, /api/followups*, /api/campaigns*, /api/dashboard/stats, /api/settings*, /api/integrations/status, /api/gmail/*, /api/suppression, /api/activities');
});

server.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`[dev-server] Port ${port} is already in use. Stop the other process or set PORT to a free port.`);
  } else {
    console.error('[dev-server] Server error', error);
  }
  process.exit(1);
});
