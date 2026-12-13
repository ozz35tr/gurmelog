import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import zlib from 'node:zlib';

export interface UnifiedRequest extends IncomingMessage {
  body?: unknown;
  query?: Record<string, unknown>;
}

export interface UnifiedResponse extends ServerResponse {
  status?: (code: number) => UnifiedResponse;
  json?: (payload: unknown) => void;
}

const DEFAULT_MAX_BODY_BYTES = 2 * 1024 * 1024; // 2 MB safe cap for Vercel & Express
const GZIP_MIN_BYTES = 1024;

function computeStrongEtag(data: Buffer | string): string {
  const digest = crypto.createHash('sha1').update(data).digest('base64url');
  return `"${digest}"`;
}

function normalizeEtagValue(tag: string): string {
  const trimmed = tag.trim();
  return trimmed.startsWith('W/') ? trimmed.slice(2).trim() : trimmed;
}

function isIfNoneMatchHit(req: UnifiedRequest, currentEtag: string): boolean {
  const raw = req.headers['if-none-match'];
  const header = Array.isArray(raw) ? raw.join(',') : raw;
  if (!header || typeof header !== 'string') return false;
  const target = normalizeEtagValue(currentEtag);
  return header.split(',').some((candidate) => {
    const clean = candidate.trim();
    return clean === '*' || normalizeEtagValue(clean) === target;
  });
}

function appendVary(existing: string | undefined, extra: string): string {
  const parts = new Set(
    [...(existing ? existing.split(',') : []), extra]
      .map((s) => s.trim())
      .filter(Boolean)
  );
  return Array.from(parts).join(', ');
}

function acceptsGzip(req: UnifiedRequest): boolean {
  const raw = req.headers['accept-encoding'];
  const header = Array.isArray(raw) ? raw.join(',') : raw;
  return typeof header === 'string' && /\bgzip\b/i.test(header);
}

export function sendJson(res: UnifiedResponse, statusCode: number, payload: unknown): void {
  res.setHeader('Cache-Control', 'no-store');
  const rawJson = JSON.stringify(payload);
  const reqRef = (res as UnifiedResponse & { req?: UnifiedRequest }).req;

  if (!res.headersSent && reqRef && acceptsGzip(reqRef)) {
    const rawBuffer = Buffer.from(rawJson, 'utf8');
    if (rawBuffer.length >= GZIP_MIN_BYTES) {
      const gzipped = zlib.gzipSync(rawBuffer, { level: 6 });
      res.statusCode = statusCode;
      res.setHeader('Vary', 'Accept-Encoding');
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Content-Length', String(gzipped.length));
      res.end(gzipped);
      return;
    }
  }

  if (typeof res.status === 'function' && typeof res.json === 'function') {
    const target = res.status(statusCode);
    if (typeof target.json === 'function') {
      target.json(payload);
      return;
    }
  }
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(rawJson);
}

export interface CacheableJsonOptions {
  cacheControl: string;
  vary?: string;
}

export function sendCacheableJson(
  req: UnifiedRequest,
  res: UnifiedResponse,
  statusCode: number,
  payload: unknown,
  options: CacheableJsonOptions
): void {
  const rawJson = JSON.stringify(payload);
  const etag = computeStrongEtag(rawJson);

  res.setHeader('Cache-Control', options.cacheControl);
  if (options.cacheControl.startsWith('public')) {
    res.setHeader('CDN-Cache-Control', options.cacheControl);
  } else {
    res.setHeader('CDN-Cache-Control', 'no-store');
    res.setHeader('Vercel-CDN-Cache-Control', 'no-store');
  }
  res.setHeader('ETag', etag);
  res.setHeader('Vary', appendVary(options.vary, 'Accept-Encoding'));

  if (statusCode === 200 && isIfNoneMatchHit(req, etag)) {
    res.statusCode = 304;
    res.end();
    return;
  }

  const rawBuffer = Buffer.from(rawJson, 'utf8');
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');

  if (rawBuffer.length >= GZIP_MIN_BYTES && acceptsGzip(req)) {
    const gzipped = zlib.gzipSync(rawBuffer, { level: 6 });
    res.setHeader('Content-Encoding', 'gzip');
    res.setHeader('Content-Length', String(gzipped.length));
    res.end(gzipped);
    return;
  }

  res.setHeader('Content-Length', String(rawBuffer.length));
  res.end(rawBuffer);
}

export function sendCacheableBinary(
  req: UnifiedRequest,
  res: UnifiedResponse,
  buffer: Buffer,
  contentType: string,
  cacheControl: string
): void {
  const etag = computeStrongEtag(buffer);
  res.setHeader('Cache-Control', cacheControl);
  if (cacheControl.startsWith('public')) {
    res.setHeader('CDN-Cache-Control', cacheControl);
  } else {
    res.setHeader('CDN-Cache-Control', 'no-store');
    res.setHeader('Vercel-CDN-Cache-Control', 'no-store');
  }
  res.setHeader('ETag', etag);
  res.setHeader('X-Content-Type-Options', 'nosniff');

  if (isIfNoneMatchHit(req, etag)) {
    res.statusCode = 304;
    res.end();
    return;
  }

  res.statusCode = 200;
  res.setHeader('Content-Type', contentType);
  res.setHeader('Content-Length', String(buffer.length));
  res.end(buffer);
}

export function getQueryParam(req: UnifiedRequest, key: string): string {
  if (req.query && typeof req.query === 'object' && key in req.query) {
    const val = req.query[key];
    if (Array.isArray(val)) return typeof val[0] === 'string' ? val[0] : '';
    return typeof val === 'string' ? val : '';
  }
  const rawUrl = req.url || '';
  const qIndex = rawUrl.indexOf('?');
  if (qIndex === -1) return '';
  const params = new URLSearchParams(rawUrl.slice(qIndex + 1));
  return params.get(key) || '';
}

export async function readJsonBody<T = Record<string, unknown>>(
  req: UnifiedRequest,
  maxBytes = DEFAULT_MAX_BODY_BYTES
): Promise<T> {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === 'string') {
      if (Buffer.byteLength(req.body, 'utf8') > maxBytes) {
        throw new HttpError(413, 'İstek boyutu izin verilen sınırı aşıyor.');
      }
      return (req.body.trim() ? JSON.parse(req.body) : {}) as T;
    }
    return req.body as T;
  }

  return new Promise<T>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;

    req.on('data', (chunk: Buffer | string) => {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
      totalBytes += buf.length;
      if (totalBytes > maxBytes) {
        req.destroy();
        reject(new HttpError(413, 'İstek boyutu izin verilen sınırı aşıyor.'));
        return;
      }
      chunks.push(buf);
    });

    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8').trim();
        if (!raw) {
          resolve({} as T);
          return;
        }
        resolve(JSON.parse(raw) as T);
      } catch {
        reject(new HttpError(400, 'Geçersiz JSON istek gövdesi.'));
      }
    });

    req.on('error', (err) => {
      reject(new HttpError(400, err.message || 'İstek gövdesi okunamadı.'));
    });
  });
}

export function getBearerToken(req: UnifiedRequest): string | null {
  const raw = req.headers.authorization;
  const header = Array.isArray(raw) ? raw[0] : raw;
  if (!header || typeof header !== 'string') return null;
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match?.[1]?.trim() || null;
}

export class HttpError extends Error {
  readonly statusCode: number;

  constructor(statusCode: number, message: string) {
    super(message);
    this.name = 'HttpError';
    this.statusCode = statusCode;
  }
}

export function handleApiError(res: UnifiedResponse, err: unknown, fallbackMessage: string): void {
  if (err instanceof HttpError) {
    sendJson(res, err.statusCode, { error: err.message });
    return;
  }
  const message = err instanceof Error ? err.message : fallbackMessage;
  if (
    message.includes('TURSO_DATABASE_URL') ||
    message.includes('Turso veritabanı')
  ) {
    sendJson(res, 503, { error: message });
    return;
  }
  console.error('[API Error]', err);
  sendJson(res, 500, { error: message || fallbackMessage });
}
