import type { IncomingMessage, ServerResponse } from 'node:http';

export const CANONICAL_HOST = 'www.gurmelog.com';
export const CANONICAL_ORIGIN = `https://${CANONICAL_HOST}`;
export const APEX_HOST = 'gurmelog.com';

export const KNOWN_PUBLIC_SPA_PATHS = new Set([
  '/',
  '/kesfet',
  '/mekanlar',
  '/harita',
]);

export const NOINDEX_ROUTE_PREFIXES = [
  '/admin',
  '/account',
  '/profile',
  '/settings',
  '/wishlist',
  '/favorites',
  '/drafts',
  '/login',
  '/auth',
];

const PERMISSIONS_POLICY =
  'camera=(self), microphone=(), geolocation=(self), payment=(), usb=()';

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
  "frame-ancestors 'self' https://aistudio.google.com https://*.google.com",
  "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob: https://accounts.google.com https://apis.google.com https://maps.googleapis.com https://*.gstatic.com",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  "img-src 'self' data: blob: https:",
  "connect-src 'self' blob: data: https://media.gurmelog.com https://*.r2.dev https://*.public.blob.vercel-storage.com https://fonts.googleapis.com https://fonts.gstatic.com https://accounts.google.com https://apis.google.com https://*.googleapis.com https://*.gstatic.com https://*.google.com https://*.firebaseio.com https://my-project-1520322965491.firebaseapp.com https://nominatim.openstreetmap.org https://*.tile.openstreetmap.org https://*.basemaps.cartocdn.com https://tiles.openfreemap.org",
  "frame-src 'self' https://accounts.google.com https://my-project-1520322965491.firebaseapp.com https://www.google.com",
  "worker-src 'self' blob:",
  "manifest-src 'self'",
].join('; ');

const API_CONTENT_SECURITY_POLICY = "default-src 'none'; frame-ancestors 'none'";

export const SECURITY_HEADER_DEFAULTS = {
  permissionsPolicy: PERMISSIONS_POLICY,
  csp: CONTENT_SECURITY_POLICY,
  apiCsp: API_CONTENT_SECURITY_POLICY,
  hsts: 'max-age=31536000; includeSubDomains; preload',
} as const;

export function normalizePathname(rawPath: string): string {
  const pathOnly = (rawPath || '/').split('?')[0].split('#')[0] || '/';
  const clean = pathOnly.replace(/\/+/g, '/');
  if (clean.length > 1 && clean.endsWith('/')) {
    return clean.slice(0, -1);
  }
  return clean || '/';
}

export function isNoIndexPath(rawPath: string): boolean {
  const pathname = normalizePathname(rawPath).toLowerCase();
  if (pathname === '/api' || pathname.startsWith('/api/')) return true;
  if (pathname.startsWith('/__/')) return true;
  return NOINDEX_ROUTE_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)
  );
}

export function isKnownSpaPath(rawPath: string): boolean {
  const pathname = normalizePathname(rawPath).toLowerCase();
  if (KNOWN_PUBLIC_SPA_PATHS.has(pathname)) return true;
  return NOINDEX_ROUTE_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)
  );
}

export function isApiPath(rawPath: string): boolean {
  const pathname = normalizePathname(rawPath).toLowerCase();
  return pathname === '/api' || pathname.startsWith('/api/');
}

export interface SecurityHeaderOptions {
  isApi?: boolean;
  noIndex?: boolean;
  includeCsp?: boolean;
  includeHsts?: boolean;
}

export function buildSecurityHeaders(
  options: SecurityHeaderOptions = {}
): Record<string, string> {
  const headers: Record<string, string> = {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': PERMISSIONS_POLICY,
  };

  if (options.includeCsp !== false) {
    headers['Content-Security-Policy'] = options.isApi
      ? API_CONTENT_SECURITY_POLICY
      : CONTENT_SECURITY_POLICY;
  }

  if (options.includeHsts) {
    headers['Strict-Transport-Security'] = SECURITY_HEADER_DEFAULTS.hsts;
  }

  if (options.noIndex) {
    headers['X-Robots-Tag'] = 'noindex, nofollow';
  }

  return headers;
}

export function applyResponseHeaders(
  res: ServerResponse,
  headers: Record<string, string>
): void {
  if (res.headersSent) return;
  for (const [key, value] of Object.entries(headers)) {
    res.setHeader(key, value);
  }
}

export function isSecureRequest(req: IncomingMessage): boolean {
  const forwarded = req.headers['x-forwarded-proto'];
  const proto = (Array.isArray(forwarded) ? forwarded[0] : forwarded || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  if (proto === 'https') return true;
  const socket = req.socket as { encrypted?: boolean } | undefined;
  return Boolean(socket?.encrypted);
}

export function resolveCanonicalRedirect(req: IncomingMessage): string | null {
  const rawHost = req.headers['x-forwarded-host'] || req.headers.host || '';
  const host = (Array.isArray(rawHost) ? rawHost[0] : rawHost)
    .split(',')[0]
    .trim()
    .toLowerCase()
    .split(':')[0];

  if (host !== APEX_HOST && host !== CANONICAL_HOST) {
    return null;
  }

  const secure = isSecureRequest(req);
  if (host === CANONICAL_HOST && secure) {
    return null;
  }

  const rawUrl = typeof req.url === 'string' && req.url.length > 0 ? req.url : '/';
  const urlPath = `/${rawUrl.replace(/^\/+/, '')}`;
  return `${CANONICAL_ORIGIN}${urlPath}`;
}

export function resolveCacheControlForPath(rawPath: string): string {
  const pathname = normalizePathname(rawPath);
  const lower = pathname.toLowerCase();
  if (lower.startsWith('/assets/')) {
    return 'public, max-age=31536000, immutable';
  }
  if (lower === '/sw.js' || lower === '/register-sw.js') {
    return 'no-cache, no-store, must-revalidate';
  }
  if (
    lower === '/manifest.webmanifest' ||
    lower === '/site.webmanifest' ||
    lower === '/manifest.json'
  ) {
    return 'no-cache, must-revalidate';
  }
  if (lower === '/robots.txt' || lower === '/sitemap.xml') {
    return 'public, max-age=3600, stale-while-revalidate=86400';
  }
  if (
    /\.(?:png|jpe?g|webp|gif|svg|ico|woff2?|ttf|otf)$/i.test(lower)
  ) {
    return 'public, max-age=86400, stale-while-revalidate=604800';
  }
  return 'no-cache, must-revalidate';
}

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatIsoDate(value: number | string | undefined | null): string | null {
  if (value === undefined || value === null || value === '') return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString().slice(0, 10);
}

export interface SitemapPlaceEntry {
  id: string;
  updatedAt?: number | string | null;
  createdAt?: number | string | null;
}

export function buildSitemapXml(
  places: SitemapPlaceEntry[] = [],
  origin = CANONICAL_ORIGIN
): string {
  const safeOrigin = origin.replace(/\/+$/, '');
  const today = new Date().toISOString().slice(0, 10);

  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    '  <url>',
    `    <loc>${escapeXml(`${safeOrigin}/`)}</loc>`,
    `    <lastmod>${today}</lastmod>`,
    '    <changefreq>daily</changefreq>',
    '    <priority>1.0</priority>',
    '  </url>',
  ];

  const seenIds = new Set<string>();
  for (const place of places) {
    const id = typeof place.id === 'string' ? place.id.trim() : '';
    if (!id || seenIds.has(id) || id.length > 160) continue;
    seenIds.add(id);
    const lastmod = formatIsoDate(place.updatedAt) || formatIsoDate(place.createdAt) || today;
    lines.push('  <url>');
    lines.push(`    <loc>${escapeXml(`${safeOrigin}/?place=${encodeURIComponent(id)}`)}</loc>`);
    lines.push(`    <lastmod>${lastmod}</lastmod>`);
    lines.push('    <changefreq>weekly</changefreq>');
    lines.push('    <priority>0.7</priority>');
    lines.push('  </url>');
  }

  lines.push('</urlset>');
  return `${lines.join('\n')}\n`;
}

export function buildNotFoundHtml(rawPath: string): string {
  const safePath = escapeHtml(normalizePathname(rawPath).slice(0, 120));
  return `<!doctype html>
<html lang="tr">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="robots" content="noindex, nofollow" />
    <title>Sayfa Bulunamadı — Gurme Log</title>
    <link rel="icon" type="image/svg+xml" href="/icon.svg?v=11" />
    <link rel="icon" href="/favicon.ico?v=11" sizes="any" />
    <style>
      :root { color-scheme: dark light; }
      body {
        margin: 0;
        min-height: 100vh;
        display: grid;
        place-items: center;
        padding: 24px;
        font-family: "Plus Jakarta Sans", system-ui, -apple-system, sans-serif;
        background: #09090b;
        color: #f4f4f5;
      }
      main {
        max-width: 440px;
        width: 100%;
        text-align: center;
        padding: 32px 24px;
        border-radius: 20px;
        border: 1px solid rgba(255, 255, 255, 0.12);
        background: rgba(24, 24, 27, 0.92);
      }
      .code {
        font-family: "JetBrains Mono", ui-monospace, monospace;
        font-size: 44px;
        font-weight: 700;
        color: #FF451A;
        margin: 0 0 8px;
      }
      h1 { font-size: 20px; margin: 0 0 8px; }
      p { font-size: 14px; line-height: 1.5; color: #a1a1aa; margin: 0 0 20px; word-break: break-word; }
      a {
        display: inline-block;
        padding: 10px 18px;
        border-radius: 12px;
        background: #059669;
        color: #fff;
        font-weight: 600;
        font-size: 14px;
        text-decoration: none;
      }
      a:hover { background: #047857; }
    </style>
  </head>
  <body>
    <main>
      <p class="code">404</p>
      <h1>Aradığınız sayfa bulunamadı</h1>
      <p><code>${safePath}</code> adresi mevcut değil veya taşınmış olabilir.</p>
      <a href="/">Ana Sayfaya Dön</a>
    </main>
  </body>
</html>
`;
}
