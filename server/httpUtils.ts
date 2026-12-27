import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import zlib from 'node:zlib';
import { applyResponseHeaders, buildSecurityHeaders } from './responseHeaders.js';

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
  applyResponseHeaders(res, buildSecurityHeaders({ isApi: true, noIndex: true }));
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('CDN-Cache-Control', 'no-store');
  res.setHeader('Vercel-CDN-Cache-Control', 'no-store');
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

  applyResponseHeaders(res, buildSecurityHeaders({ isApi: true, noIndex: true }));
  res.setHeader('Cache-Control', options.cacheControl);
  if (options.cacheControl.startsWith('public')) {
    res.setHeader('CDN-Cache-Control', options.cacheControl);
    res.setHeader('Vercel-CDN-Cache-Control', options.cacheControl);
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
  applyResponseHeaders(res, buildSecurityHeaders({ isApi: true, noIndex: false, includeCsp: false }));
  res.setHeader('Cache-Control', cacheControl);
  if (cacheControl.startsWith('public')) {
    res.setHeader('CDN-Cache-Control', cacheControl);
    res.setHeader('Vercel-CDN-Cache-Control', cacheControl);
  } else {
    res.setHeader('CDN-Cache-Control', 'no-store');
    res.setHeader('Vercel-CDN-Cache-Control', 'no-store');
  }
  res.setHeader('ETag', etag);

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

function readRawRequestBuffer(req: UnifiedRequest, maxBytes: number): Promise<Buffer> {
  if (Buffer.isBuffer(req.body)) {
    if (req.body.byteLength > maxBytes) {
      return Promise.reject(new HttpError(413, 'Görsel boyutu izin verilen sınırı aşıyor.'));
    }
    return Promise.resolve(req.body);
  }

  return new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;

    req.on('data', (chunk: Buffer | string) => {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'binary') : chunk;
      totalBytes += buf.length;
      if (totalBytes > maxBytes) {
        req.destroy();
        reject(new HttpError(413, 'Görsel boyutu izin verilen sınırı aşıyor.'));
        return;
      }
      chunks.push(buf);
    });

    req.on('end', () => {
      resolve(Buffer.concat(chunks));
    });

    req.on('error', (err) => {
      reject(new HttpError(400, err.message || 'Yüklenen dosya okunamadı.'));
    });
  });
}

function parseMultipartFilePart(
  rawBody: Buffer,
  boundary: string
): { buffer: Buffer; mimeType: string; filename: string } | null {
  const delimiter = Buffer.from(`--${boundary}`);
  let cursor = rawBody.indexOf(delimiter);
  let fallbackCandidate: { buffer: Buffer; mimeType: string; filename: string } | null = null;

  while (cursor !== -1) {
    let partStart = cursor + delimiter.length;
    if (rawBody[partStart] === 0x2d && rawBody[partStart + 1] === 0x2d) {
      break; // Closing boundary `--`
    }
    if (rawBody[partStart] === 0x0d && rawBody[partStart + 1] === 0x0a) {
      partStart += 2;
    } else if (rawBody[partStart] === 0x0a) {
      partStart += 1;
    }

    const nextBoundary = rawBody.indexOf(delimiter, partStart);
    if (nextBoundary === -1) break;

    let headerEnd = rawBody.indexOf(Buffer.from('\r\n\r\n'), partStart);
    let headerSepLen = 4;
    if (headerEnd === -1 || headerEnd > nextBoundary) {
      headerEnd = rawBody.indexOf(Buffer.from('\n\n'), partStart);
      headerSepLen = 2;
    }

    if (headerEnd !== -1 && headerEnd < nextBoundary) {
      const headersText = rawBody.subarray(partStart, headerEnd).toString('utf8');
      let dataEnd = nextBoundary;
      if (rawBody[dataEnd - 2] === 0x0d && rawBody[dataEnd - 1] === 0x0a) {
        dataEnd -= 2;
      } else if (rawBody[dataEnd - 1] === 0x0a) {
        dataEnd -= 1;
      }

      const contentStart = headerEnd + headerSepLen;
      const partBuffer =
        dataEnd >= contentStart ? rawBody.subarray(contentStart, dataEnd) : Buffer.alloc(0);

      const dispMatch = headersText.match(/content-disposition:\s*([^\r\n]+)/i);
      const disp = dispMatch?.[1] || '';
      const fieldNameMatch = disp.match(/\bname="([^"]+)"/i);
      const filenameMatch = disp.match(/\bfilename="([^"]*)"/i);
      const ctMatch = headersText.match(/content-type:\s*([^\r\n;]+)/i);

      const fieldName = (fieldNameMatch?.[1] || '').trim().toLowerCase();
      const filename = (filenameMatch?.[1] || '').trim();
      const mimeType = (ctMatch?.[1] || '').trim().toLowerCase();

      if (partBuffer.byteLength > 0 && (filename || mimeType.startsWith('image/'))) {
        const candidate = { buffer: partBuffer, mimeType, filename };
        if (fieldName === 'file' || fieldName === 'image' || fieldName === 'photo') {
          return candidate;
        }
        if (!fallbackCandidate) {
          fallbackCandidate = candidate;
        }
      }
    }

    cursor = nextBoundary;
  }

  return fallbackCandidate;
}

export async function readUploadedFileBuffer(
  req: UnifiedRequest,
  maxBytes: number
): Promise<{ buffer: Buffer; mimeType: string; filename: string }> {
  const rawCt = req.headers['content-type'];
  const contentType = (Array.isArray(rawCt) ? rawCt[0] : rawCt || '').trim();
  const contentTypeLower = contentType.toLowerCase();

  const rawLen = req.headers['content-length'];
  const declaredLen = Number(Array.isArray(rawLen) ? rawLen[0] : rawLen || '');
  const multipartAllowance = 64 * 1024;
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes + multipartAllowance) {
    throw new HttpError(413, 'Görsel boyutu izin verilen sınırı aşıyor (en fazla 4 MB).');
  }

  if (contentTypeLower.includes('multipart/form-data')) {
    const boundaryMatch = contentType.match(/boundary=(?:"([^"]+)"|([^;\s]+))/i);
    const boundary = boundaryMatch?.[1] || boundaryMatch?.[2] || '';
    if (!boundary) {
      throw new HttpError(400, 'Geçersiz multipart form verisi.');
    }

    const rawBody = await readRawRequestBuffer(req, maxBytes + multipartAllowance);
    const parsed = parseMultipartFilePart(rawBody, boundary);
    if (!parsed) {
      throw new HttpError(400, 'Yüklenecek görsel dosyası bulunamadı.');
    }
    if (parsed.buffer.byteLength > maxBytes) {
      throw new HttpError(413, 'Görsel boyutu en fazla 4 MB olabilir.');
    }
    return parsed;
  }

  if (contentTypeLower.startsWith('image/')) {
    const rawBody = await readRawRequestBuffer(req, maxBytes);
    const rawName = req.headers['x-filename'];
    const filename = (Array.isArray(rawName) ? rawName[0] : rawName || 'upload').trim();
    return {
      buffer: rawBody,
      mimeType: contentTypeLower.split(';')[0].trim(),
      filename,
    };
  }

  throw new HttpError(400, 'Görsel yüklemek için geçerli bir görsel dosyası seçin.');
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
  const record = err as { code?: unknown; cause?: unknown } | null;
  const code = record && typeof record.code === 'string' ? record.code.toUpperCase() : '';
  const causeMsg =
    record?.cause instanceof Error ? record.cause.message : '';
  const lowerCombined = `${code} ${message} ${causeMsg}`.toLowerCase();
  if (
    code === 'SERVER_ERROR' ||
    code === 'HRANA_PROTO_ERROR' ||
    lowerCombined.includes('status 502') ||
    lowerCombined.includes('status 503') ||
    lowerCombined.includes('status 504') ||
    lowerCombined.includes('bad gateway') ||
    lowerCombined.includes('service unavailable') ||
    lowerCombined.includes('gateway timeout') ||
    lowerCombined.includes('econnreset') ||
    lowerCombined.includes('etimedout') ||
    lowerCombined.includes('fetch failed') ||
    lowerCombined.includes('socket hang up')
  ) {
    console.error('[API Transient DB Error]', err);
    sendJson(res, 503, {
      error: 'Veritabanı şu anda geçici olarak yanıt veremiyor. Lütfen birkaç saniye sonra tekrar deneyin.',
    });
    return;
  }
  console.error('[API Error]', err);
  sendJson(res, 500, { error: fallbackMessage });
}
