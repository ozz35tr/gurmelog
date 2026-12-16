import crypto from 'node:crypto';
import { del, put } from '@vercel/blob';
import { HttpError } from './httpUtils.js';

export const MAX_IMAGE_UPLOAD_BYTES = 4 * 1024 * 1024; // 4 MB (under Vercel 4.5 MB limit)

export function getNormalizedBlobToken(): string | null {
  const raw = process.env.BLOB_READ_WRITE_TOKEN?.trim() || '';
  const unquoted = raw.replace(/^["']+|["']+$/g, '').trim();
  return unquoted || null;
}

export function getNormalizedBlobStoreId(): string | null {
  const raw = process.env.BLOB_STORE_ID?.trim() || '';
  const unquoted = raw.replace(/^["']+|["']+$/g, '').trim();
  return unquoted || null;
}

export function isBlobStorageConfigured(): boolean {
  return Boolean(getNormalizedBlobToken() || getNormalizedBlobStoreId());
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

export async function uploadImageToVercelBlob(params: {
  buffer: Buffer;
  actorUid: string;
  claimedMime?: string;
}): Promise<string> {
  const token = getNormalizedBlobToken();
  const storeId = getNormalizedBlobStoreId();
  if (!token && !storeId) {
    throw new HttpError(
      503,
      'Görsel depolama hizmeti (BLOB_READ_WRITE_TOKEN veya BLOB_STORE_ID) sunucu ayarlarında tanımlanmamış.'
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

  const putBaseOptions = {
    access: 'public' as const,
    contentType: detected.mime,
    addRandomSuffix: true,
    cacheControlMaxAge: 31536000,
  };

  try {
    // Prefer OIDC when BLOB_STORE_ID is present alongside Vercel OIDC, or fall back to explicit token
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
  const token = getNormalizedBlobToken();
  const storeId = getNormalizedBlobStoreId();
  if (!token && !storeId) return;

  const targets = Array.from(
    new Set(
      Array.from(urls)
        .map((u) => (typeof u === 'string' ? u.trim() : ''))
        .filter((u) => isVercelBlobUrl(u))
    )
  );

  if (targets.length === 0) return;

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
}
