import crypto from 'node:crypto';
import { del, put } from '@vercel/blob';
import { HttpError } from './httpUtils.js';

export const MAX_IMAGE_UPLOAD_BYTES = 4 * 1024 * 1024; // 4 MB (under Vercel 4.5 MB limit)

const EMPTY_BODY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const R2_ACCOUNT_ID_REGEX = /^[a-zA-Z0-9_-]{8,128}$/;
const R2_BUCKET_NAME_REGEX = /^[a-z0-9][a-z0-9.-]{1,62}$/i;
const R2_PROXY_KEY_REGEX =
  /^places\/[a-zA-Z0-9_-]{1,64}\/[a-zA-Z0-9._-]{1,128}\.(webp|jpg|jpeg|png|gif)$/i;
const R2_REGION = 'auto';
const R2_SERVICE = 's3';

interface R2Config {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucketName: string;
  publicBaseUrl: string;
  publicOrigin: string;
  publicBasePath: string;
}

function readCleanEnv(name: string): string {
  const raw = process.env[name]?.trim() || '';
  return raw.replace(/^["']+|["']+$/g, '').trim();
}

export function getNormalizedBlobToken(): string | null {
  return readCleanEnv('BLOB_READ_WRITE_TOKEN') || null;
}

export function getNormalizedBlobStoreId(): string | null {
  return readCleanEnv('BLOB_STORE_ID') || null;
}

let lastR2ConfigWarning = '';

function warnR2ConfigOnce(message: string): void {
  if (lastR2ConfigWarning === message) return;
  lastR2ConfigWarning = message;
  console.warn(`[R2 Config] ${message} Falling back to Vercel Blob if configured.`);
}

function getNormalizedR2Config(): R2Config | null {
  const accountId = readCleanEnv('R2_ACCOUNT_ID');
  const accessKeyId = readCleanEnv('R2_ACCESS_KEY_ID');
  const secretAccessKey = readCleanEnv('R2_SECRET_ACCESS_KEY');
  const bucketName = readCleanEnv('R2_BUCKET_NAME');
  const rawPublicBase = readCleanEnv('R2_PUBLIC_BASE_URL').replace(/\/+$/, '');

  const entries: Array<[string, string]> = [
    ['R2_ACCOUNT_ID', accountId],
    ['R2_ACCESS_KEY_ID', accessKeyId],
    ['R2_SECRET_ACCESS_KEY', secretAccessKey],
    ['R2_BUCKET_NAME', bucketName],
    ['R2_PUBLIC_BASE_URL', rawPublicBase],
  ];
  const anySet = entries.some(([, value]) => Boolean(value));
  if (!anySet) {
    return null;
  }

  const missing = entries.filter(([, value]) => !value).map(([name]) => name);
  if (missing.length > 0) {
    warnR2ConfigOnce(`Missing environment variable(s): ${missing.join(', ')}.`);
    return null;
  }

  if (!R2_ACCOUNT_ID_REGEX.test(accountId)) {
    const hint =
      accountId.includes('://') || accountId.includes('.r2.')
        ? ' (use only the Account ID, not the full endpoint URL)'
        : '';
    warnR2ConfigOnce(`Invalid format for R2_ACCOUNT_ID${hint}.`);
    return null;
  }

  if (!R2_BUCKET_NAME_REGEX.test(bucketName)) {
    warnR2ConfigOnce('Invalid format for R2_BUCKET_NAME.');
    return null;
  }

  try {
    const parsed = new URL(rawPublicBase);
    if (parsed.protocol !== 'https:') {
      warnR2ConfigOnce('R2_PUBLIC_BASE_URL must start with https://.');
      return null;
    }
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    lastR2ConfigWarning = '';
    return {
      accountId,
      accessKeyId,
      secretAccessKey,
      bucketName,
      publicBaseUrl: `${parsed.origin}${cleanPath}`,
      publicOrigin: parsed.origin,
      publicBasePath: cleanPath,
    };
  } catch {
    warnR2ConfigOnce('Invalid format for R2_PUBLIC_BASE_URL (must be a full https:// URL).');
    return null;
  }
}

export function isR2StorageConfigured(): boolean {
  return Boolean(getNormalizedR2Config());
}

export function isBlobStorageConfigured(): boolean {
  return Boolean(isR2StorageConfigured() || getNormalizedBlobToken() || getNormalizedBlobStoreId());
}

export function isVercelBlobUrl(rawUrl: unknown): boolean {
  if (typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return host === 'vercel-storage.com' || host.endsWith('.vercel-storage.com');
  } catch {
    return false;
  }
}

const DEFAULT_CUSTOM_MEDIA_BASE_URL = 'https://media.gurmelog.com';
const LEGACY_APP_ORIGINS = new Set(['https://www.gurmelog.com', 'https://gurmelog.com']);

function isLegacyProxyAppHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return (
    host === 'www.gurmelog.com' ||
    host === 'gurmelog.com' ||
    host.endsWith('.vercel.app') ||
    host.endsWith('.run.app')
  );
}

function isDisallowedMediaBase(parsed: URL): boolean {
  const host = parsed.hostname.toLowerCase();
  if (parsed.protocol !== 'https:') return true;
  if (host.endsWith('.r2.dev')) return true;
  if (LEGACY_APP_ORIGINS.has(parsed.origin.toLowerCase())) return true;
  if (parsed.pathname.toLowerCase().startsWith('/api/image')) return true;
  return false;
}

function decodeSafePublicR2Key(rawKey: string): string | null {
  const cleaned = rawKey.replace(/^\/+/, '').trim();
  if (!cleaned) return null;
  try {
    const decoded = cleaned
      .split('/')
      .map((seg) => decodeURIComponent(seg))
      .join('/');
    if (
      !decoded ||
      decoded.startsWith('/') ||
      decoded.includes('\\') ||
      decoded.split('/').some((s) => s === '..' || s === '.') ||
      !R2_PROXY_KEY_REGEX.test(decoded)
    ) {
      return null;
    }
    return decoded;
  } catch {
    return null;
  }
}

export function getCustomMediaBaseUrl(): string | null {
  const candidates = [
    readCleanEnv('MEDIA_BASE_URL'),
    readCleanEnv('VITE_MEDIA_BASE_URL'),
    readCleanEnv('R2_PUBLIC_BASE_URL'),
    DEFAULT_CUSTOM_MEDIA_BASE_URL,
  ];
  for (const raw of candidates) {
    const trimmed = raw.replace(/\/+$/, '');
    if (!trimmed) continue;
    try {
      const parsed = new URL(trimmed);
      if (isDisallowedMediaBase(parsed)) continue;
      const cleanPath = parsed.pathname.replace(/\/+$/, '');
      return `${parsed.origin}${cleanPath}`;
    } catch {
      continue;
    }
  }
  return DEFAULT_CUSTOM_MEDIA_BASE_URL;
}

export function buildPublicR2MediaUrl(rawKey: string): string | null {
  const base = getCustomMediaBaseUrl();
  if (!base) return null;
  const safeKey = decodeSafePublicR2Key(rawKey);
  if (!safeKey) return null;
  const encodedPath = safeKey
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
  return `${base}/${encodedPath}`;
}

export function buildPublicMediaRedirectUrl(rawKey: string): string | null {
  return buildPublicR2MediaUrl(rawKey);
}

export function extractR2ObjectKey(
  rawUrl: unknown,
  cfg: R2Config | null = getNormalizedR2Config()
): string | null {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith('/api/image?')) {
    try {
      const parsed = new URL(trimmed, 'https://local.invalid');
      if (parsed.pathname !== '/api/image') return null;
      const r2Param = parsed.searchParams.get('r2');
      return r2Param ? decodeSafePublicR2Key(r2Param) : null;
    } catch {
      return null;
    }
  }

  try {
    const parsed = new URL(trimmed);
    const protocol = parsed.protocol.toLowerCase();
    if (protocol !== 'https:' && protocol !== 'http:') return null;
    const hostLower = parsed.hostname.toLowerCase();

    // 0) Legacy absolute proxy URLs on Gurmelog / Vercel / Cloud Run preview domains
    if (isLegacyProxyAppHost(hostLower) && parsed.pathname === '/api/image') {
      const r2Param = parsed.searchParams.get('r2');
      return r2Param ? decodeSafePublicR2Key(r2Param) : null;
    }

    if (protocol !== 'https:') return null;

    // 1) Configured R2_PUBLIC_BASE_URL origin (supports arbitrary keys inside bucket)
    if (cfg && parsed.origin === cfg.publicOrigin && !isDisallowedMediaBase(parsed)) {
      const prefix = cfg.publicBasePath ? `${cfg.publicBasePath}/` : '/';
      if (parsed.pathname.startsWith(prefix)) {
        const rawKey = parsed.pathname.slice(prefix.length);
        if (rawKey) {
          const decoded = rawKey
            .split('/')
            .map((seg) => decodeURIComponent(seg))
            .join('/');
          if (
            decoded &&
            !decoded.startsWith('/') &&
            !decoded.includes('\\') &&
            !decoded.split('/').some((s) => s === '..' || s === '.')
          ) {
            return decoded;
          }
        }
      }
    }

    // 2) Legacy *.r2.dev URLs (strictly scoped to places/... image keys)
    if (hostLower.endsWith('.r2.dev')) {
      return decodeSafePublicR2Key(parsed.pathname);
    }

    // 3) Custom media domain origin (e.g., https://media.gurmelog.com/places/...)
    const customBase = getCustomMediaBaseUrl();
    if (customBase) {
      const customParsed = new URL(customBase);
      if (parsed.origin.toLowerCase() === customParsed.origin.toLowerCase()) {
        const basePath = customParsed.pathname.replace(/\/+$/, '');
        const prefix = basePath ? `${basePath}/` : '/';
        if (parsed.pathname.startsWith(prefix)) {
          return decodeSafePublicR2Key(parsed.pathname.slice(prefix.length));
        }
      }
    }

    return null;
  } catch {
    return null;
  }
}

export function canonicalizePublicR2Url(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  const key = extractR2ObjectKey(trimmed);
  if (key && R2_PROXY_KEY_REGEX.test(key)) {
    return buildPublicR2MediaUrl(key) || trimmed;
  }
  return trimmed;
}

export function isSameStoredImageUrl(a: string, b: string): boolean {
  const left = a.trim();
  const right = b.trim();
  if (!left || !right) return false;
  if (left === right) return true;
  const keyA = extractR2ObjectKey(left);
  const keyB = extractR2ObjectKey(right);
  return Boolean(keyA && keyB && keyA === keyB);
}

export function isR2BlobUrl(rawUrl: unknown): boolean {
  return Boolean(extractR2ObjectKey(rawUrl));
}

export function isManagedBlobUrl(rawUrl: unknown): boolean {
  return isVercelBlobUrl(rawUrl) || isR2BlobUrl(rawUrl);
}

export interface DetectedImageType {
  mime: 'image/webp' | 'image/jpeg' | 'image/png' | 'image/gif';
  ext: 'webp' | 'jpg' | 'png' | 'gif';
}

export function detectVerifiedImageMime(buffer: Buffer): DetectedImageType | null {
  if (!Buffer.isBuffer(buffer) || buffer.byteLength < 12) {
    return null;
  }

  // WebP: "RIFF" <4 bytes size> "WEBP"
  if (
    buffer[0] === 0x52 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x46 &&
    buffer[8] === 0x57 &&
    buffer[9] === 0x45 &&
    buffer[10] === 0x42 &&
    buffer[11] === 0x50
  ) {
    return { mime: 'image/webp', ext: 'webp' };
  }

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { mime: 'image/jpeg', ext: 'jpg' };
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return { mime: 'image/png', ext: 'png' };
  }

  // GIF: GIF87a or GIF89a
  if (
    buffer[0] === 0x47 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x38 &&
    (buffer[4] === 0x37 || buffer[4] === 0x39) &&
    buffer[5] === 0x61
  ) {
    return { mime: 'image/gif', ext: 'gif' };
  }

  return null;
}

function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (c) =>
    `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

function sha256Hex(data: Buffer | string): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return crypto.createHmac('sha256', key).update(data, 'utf8').digest();
}

function buildR2SignedRequest(params: {
  cfg: R2Config;
  method: 'PUT' | 'GET' | 'DELETE';
  objectKey: string;
  body?: Buffer;
  contentType?: string;
  cacheControl?: string;
}): { url: string; headers: Record<string, string> } {
  const { cfg, method, objectKey, body, contentType, cacheControl } = params;
  const host = `${cfg.accountId}.r2.cloudflarestorage.com`;
  const canonicalUri = `/${encodeRfc3986(cfg.bucketName)}/${objectKey
    .split('/')
    .map(encodeRfc3986)
    .join('/')}`;

  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = body ? sha256Hex(body) : EMPTY_BODY_SHA256;

  const headerMap: Record<string, string> = {
    host,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
  };
  if (contentType) {
    headerMap['content-type'] = contentType;
  }
  if (cacheControl) {
    headerMap['cache-control'] = cacheControl;
  }

  const sortedHeaderKeys = Object.keys(headerMap).sort();
  const canonicalHeaders = sortedHeaderKeys.map((k) => `${k}:${headerMap[k]}\n`).join('');
  const signedHeaders = sortedHeaderKeys.join(';');

  const canonicalRequest = [
    method,
    canonicalUri,
    '',
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const credentialScope = `${dateStamp}/${R2_REGION}/${R2_SERVICE}/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const kDate = hmacSha256(`AWS4${cfg.secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, R2_REGION);
  const kService = hmacSha256(kRegion, R2_SERVICE);
  const kSigning = hmacSha256(kService, 'aws4_request');
  const signature = crypto
    .createHmac('sha256', kSigning)
    .update(stringToSign, 'utf8')
    .digest('hex');

  const authorization = `AWS4-HMAC-SHA256 Credential=${cfg.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const headers: Record<string, string> = {
    Authorization: authorization,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
  };
  if (contentType) headers['Content-Type'] = contentType;
  if (cacheControl) headers['Cache-Control'] = cacheControl;

  return {
    url: `https://${host}${canonicalUri}`,
    headers,
  };
}

async function putObjectToR2(params: {
  cfg: R2Config;
  objectKey: string;
  buffer: Buffer;
  contentType: string;
}): Promise<string> {
  const { cfg, objectKey, buffer, contentType } = params;
  const signed = buildR2SignedRequest({
    cfg,
    method: 'PUT',
    objectKey,
    body: buffer,
    contentType,
    cacheControl: 'public, max-age=31536000, immutable',
  });

  const response = await fetch(signed.url, {
    method: 'PUT',
    headers: signed.headers,
    body: new Uint8Array(buffer),
    signal: AbortSignal.timeout(15000),
  });

  if (!response.ok) {
    let r2Code = '';
    try {
      const errText = (await response.text()).slice(0, 1024);
      const codeMatch = errText.match(/<Code>\s*([A-Za-z0-9_.-]{1,64})\s*<\/Code>/i);
      if (codeMatch) {
        r2Code = codeMatch[1];
      }
    } catch {
      // Ignore unreadable error body
    }
    console.error('[R2 Upload Error]', {
      status: response.status,
      code: r2Code || 'unknown',
      bucket: cfg.bucketName,
    });
    const codeSuffix = r2Code ? ` (${r2Code})` : '';
    if (response.status === 401 || response.status === 403) {
      throw new HttpError(
        503,
        `Cloudflare R2 erişimi reddedildi${codeSuffix}. R2 API token süresini, yetkilerini (Object Read & Write) ve Vercel anahtar bilgilerini kontrol edin.`
      );
    }
    if (response.status === 404) {
      throw new HttpError(
        503,
        `Cloudflare R2 bucket bulunamadı${codeSuffix}. R2_BUCKET_NAME ve R2_ACCOUNT_ID değerlerini kontrol edin.`
      );
    }
    throw new HttpError(
      502,
      `Görsel Cloudflare R2 deposuna yüklenemedi (${response.status}${codeSuffix}).`
    );
  }

  const directMediaUrl = buildPublicR2MediaUrl(objectKey);
  if (directMediaUrl) {
    return directMediaUrl;
  }
  return `${cfg.publicBaseUrl}/${objectKey}`;
}

export async function fetchR2ObjectBinary(
  rawKey: string
): Promise<{ buffer: Buffer; contentType: string }> {
  const key = rawKey.trim();
  if (
    !key ||
    key.includes('..') ||
    key.includes('\\') ||
    !R2_PROXY_KEY_REGEX.test(key)
  ) {
    throw new HttpError(400, 'Geçersiz görsel anahtarı.');
  }

  const cfg = getNormalizedR2Config();
  if (!cfg) {
    throw new HttpError(503, 'Cloudflare R2 depolama ayarları yapılandırılmamış.');
  }

  const signed = buildR2SignedRequest({
    cfg,
    method: 'GET',
    objectKey: key,
  });

  const response = await fetch(signed.url, {
    method: 'GET',
    headers: signed.headers,
    signal: AbortSignal.timeout(12000),
  });

  if (response.status === 404) {
    throw new HttpError(404, 'Görsel bulunamadı.');
  }
  if (!response.ok) {
    throw new HttpError(502, `Görsel Cloudflare R2 deposundan alınamadı (${response.status}).`);
  }

  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.byteLength === 0) {
    throw new HttpError(404, 'Görsel bulunamadı.');
  }
  if (buffer.byteLength > MAX_IMAGE_UPLOAD_BYTES) {
    throw new HttpError(502, 'Görsel boyutu beklenen sınırı aşıyor.');
  }

  const detected = detectVerifiedImageMime(buffer);
  const contentType = detected?.mime || 'image/webp';
  return { buffer, contentType };
}

async function deleteObjectsFromR2(cfg: R2Config, keys: string[]): Promise<void> {
  if (keys.length === 0) return;
  const results = await Promise.allSettled(
    keys.map(async (objectKey) => {
      const signed = buildR2SignedRequest({
        cfg,
        method: 'DELETE',
        objectKey,
      });
      const response = await fetch(signed.url, {
        method: 'DELETE',
        headers: signed.headers,
        signal: AbortSignal.timeout(10000),
      });
      if (!response.ok && response.status !== 404) {
        throw new Error(`R2 delete failed (${response.status}) for ${objectKey}`);
      }
    })
  );
  for (const r of results) {
    if (r.status === 'rejected') {
      console.warn('[R2 Delete Warning]', r.reason instanceof Error ? r.reason.message : r.reason);
    }
  }
}

export async function uploadImageToVercelBlob(params: {
  buffer: Buffer;
  actorUid: string;
  claimedMime?: string;
}): Promise<string> {
  const r2Cfg = getNormalizedR2Config();
  const token = getNormalizedBlobToken();
  const storeId = getNormalizedBlobStoreId();
  if (!r2Cfg && !token && !storeId) {
    throw new HttpError(
      503,
      'Görsel depolama hizmeti (Cloudflare R2 veya Vercel Blob) sunucu ayarlarında tanımlanmamış.'
    );
  }

  const { buffer, actorUid, claimedMime } = params;
  if (!Buffer.isBuffer(buffer) || buffer.byteLength === 0) {
    throw new HttpError(400, 'Boş görsel dosyası yüklenemez.');
  }
  if (buffer.byteLength > MAX_IMAGE_UPLOAD_BYTES) {
    throw new HttpError(413, 'Görsel boyutu en fazla 4 MB olabilir.');
  }

  const normalizedClaimed = (claimedMime || '').split(';')[0].trim().toLowerCase();
  if (normalizedClaimed) {
    if (!normalizedClaimed.startsWith('image/') || normalizedClaimed === 'image/svg+xml') {
      throw new HttpError(400, 'Yalnızca desteklenen görsel türleri (WebP, JPEG, PNG, GIF) yüklenebilir.');
    }
  }

  const detected = detectVerifiedImageMime(buffer);
  if (!detected) {
    throw new HttpError(
      400,
      'Dosya içeriği geçerli bir görsel (WebP, JPEG, PNG veya GIF) olarak doğrulanamadı.'
    );
  }

  const safeUid = actorUid.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64) || 'user';
  const pathname = `places/${safeUid}/${crypto.randomUUID()}.${detected.ext}`;

  // Primary: Cloudflare R2 (zero egress, direct CDN URL)
  if (r2Cfg) {
    return putObjectToR2({
      cfg: r2Cfg,
      objectKey: pathname,
      buffer,
      contentType: detected.mime,
    });
  }

  // Fallback: Vercel Blob (preserves compatibility in environments without R2 configured)
  const putBaseOptions = {
    access: 'public' as const,
    contentType: detected.mime,
    addRandomSuffix: true,
    cacheControlMaxAge: 31536000,
  };

  try {
    if (token) {
      try {
        const blob = await put(pathname, buffer, { ...putBaseOptions, token });
        return blob.url;
      } catch (tokenErr) {
        if (!storeId) {
          throw tokenErr;
        }
        const blob = await put(pathname, buffer, putBaseOptions);
        return blob.url;
      }
    }

    const blob = await put(pathname, buffer, putBaseOptions);
    return blob.url;
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err || '');
    const lower = rawMsg.toLowerCase();
    if (
      lower.includes('access denied') ||
      lower.includes('valid token') ||
      lower.includes('unauthorized') ||
      lower.includes('forbidden') ||
      lower.includes('oidc')
    ) {
      throw new HttpError(
        503,
        'Vercel Blob erişimi reddedildi. Vercel panelinde projeyi Redeploy edin (yeni Store ID / OIDC ayarı için) ve Blob Store türünün Public olduğundan emin olun.'
      );
    }
    if (lower.includes('store') && (lower.includes('not found') || lower.includes('suspended'))) {
      throw new HttpError(
        503,
        'Vercel Blob deposu bulunamadı veya askıya alınmış. Storage sekmesinden yeni bir Public Blob Store bağlayın.'
      );
    }
    throw err;
  }
}

export async function uploadDataUrlImageToVercelBlob(
  dataUrl: string,
  actorUid: string
): Promise<string> {
  const match = dataUrl
    .trim()
    .match(/^data:(image\/(?:jpeg|jpg|png|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/i);
  if (!match) {
    throw new HttpError(400, 'Geçersiz görsel veri formatı.');
  }
  const buffer = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
  return uploadImageToVercelBlob({
    buffer,
    actorUid,
    claimedMime: match[1].toLowerCase(),
  });
}

export async function deleteVercelBlobsSafely(urls: Iterable<string>): Promise<void> {
  const r2Cfg = getNormalizedR2Config();
  const token = getNormalizedBlobToken();
  const storeId = getNormalizedBlobStoreId();

  const r2Keys = new Set<string>();
  const vercelTargets = new Set<string>();

  for (const raw of urls) {
    const u = typeof raw === 'string' ? raw.trim() : '';
    if (!u) continue;
    const key = r2Cfg ? extractR2ObjectKey(u, r2Cfg) : null;
    if (key) {
      r2Keys.add(key);
    } else if (isVercelBlobUrl(u)) {
      vercelTargets.add(u);
    }
  }

  const tasks: Promise<void>[] = [];

  if (r2Cfg && r2Keys.size > 0) {
    tasks.push(deleteObjectsFromR2(r2Cfg, Array.from(r2Keys)));
  }

  if ((token || storeId) && vercelTargets.size > 0) {
    const targets = Array.from(vercelTargets);
    tasks.push(
      (async () => {
        try {
          if (token) {
            try {
              await del(targets, { token });
              return;
            } catch (tokenErr) {
              if (!storeId) {
                throw tokenErr;
              }
              await del(targets);
              return;
            }
          }
          await del(targets);
        } catch (err) {
          console.warn('[Blob Delete Warning]', err instanceof Error ? err.message : err);
        }
      })()
    );
  }

  if (tasks.length > 0) {
    await Promise.allSettled(tasks);
  }
}
