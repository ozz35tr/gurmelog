import { STORAGE_LIMITS } from '../types/place';
import { auth } from './firebase';

let cachedWebpSupport: boolean | null = null;

function supportsWebpEncoding(): boolean {
  if (cachedWebpSupport !== null) return cachedWebpSupport;
  if (typeof document === 'undefined') {
    cachedWebpSupport = false;
    return false;
  }
  try {
    const probe = document.createElement('canvas');
    probe.width = 1;
    probe.height = 1;
    cachedWebpSupport = probe.toDataURL('image/webp', 0.8).startsWith('data:image/webp');
  } catch {
    cachedWebpSupport = false;
  }
  return cachedWebpSupport;
}

function encodeCanvasImage(
  canvas: HTMLCanvasElement,
  quality: number,
  preferWebp: boolean
): string {
  if (preferWebp) {
    const webp = canvas.toDataURL('image/webp', quality);
    if (webp.startsWith('data:image/webp')) {
      return webp;
    }
  }
  return canvas.toDataURL('image/jpeg', quality);
}

function canvasToBlobAsync(
  canvas: HTMLCanvasElement,
  mime: string,
  quality: number
): Promise<Blob | null> {
  return new Promise((resolve) => {
    try {
      canvas.toBlob((blob) => resolve(blob), mime, quality);
    } catch {
      resolve(null);
    }
  });
}

async function encodeCanvasToBlob(
  canvas: HTMLCanvasElement,
  quality: number,
  preferWebp: boolean
): Promise<{ blob: Blob; mime: 'image/webp' | 'image/jpeg'; ext: 'webp' | 'jpg' }> {
  if (preferWebp) {
    const webpBlob = await canvasToBlobAsync(canvas, 'image/webp', quality);
    if (webpBlob && webpBlob.type === 'image/webp' && webpBlob.size > 0) {
      return { blob: webpBlob, mime: 'image/webp', ext: 'webp' };
    }
  }
  const jpegBlob = await canvasToBlobAsync(canvas, 'image/jpeg', quality);
  if (!jpegBlob || jpegBlob.size === 0) {
    throw new Error('Görsel dosyası sıkıştırılamadı.');
  }
  return { blob: jpegBlob, mime: 'image/jpeg', ext: 'jpg' };
}

function compressLoadedImage(
  img: HTMLImageElement,
  maxDimension: number,
  maxChars: number
): string {
  const hardLimit = Math.max(maxChars, STORAGE_LIMITS.MAX_IMAGE_CHARS);
  const scale = Math.min(1, maxDimension / Math.max(img.width, img.height));
  const width = Math.max(1, Math.round(img.width * scale));
  const height = Math.max(1, Math.round(img.height * scale));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Görsel işleme bağlamı oluşturulamadı.');
  }
  ctx.drawImage(img, 0, 0, width, height);

  const preferWebp = supportsWebpEncoding();
  let quality = 0.74;
  let result = encodeCanvasImage(canvas, quality, preferWebp);

  while (result.length > maxChars && quality > 0.36) {
    quality = Math.max(0.36, Number((quality - 0.08).toFixed(2)));
    result = encodeCanvasImage(canvas, quality, preferWebp);
    if (quality <= 0.36) break;
  }

  if (result.length > maxChars) {
    const smallCanvas = document.createElement('canvas');
    smallCanvas.width = Math.max(1, Math.round(width * 0.7));
    smallCanvas.height = Math.max(1, Math.round(height * 0.7));
    const sCtx = smallCanvas.getContext('2d');
    if (sCtx) {
      sCtx.drawImage(canvas, 0, 0, smallCanvas.width, smallCanvas.height);
      result = encodeCanvasImage(smallCanvas, 0.62, preferWebp);
      if (result.length > maxChars) {
        result = encodeCanvasImage(smallCanvas, 0.48, preferWebp);
      }
    }
  }

  if (result.length > hardLimit) {
    throw new Error('Görsel boyutu sıkıştırma sonrası bile çok büyük.');
  }

  return result;
}

async function compressLoadedImageToBlob(
  img: HTMLImageElement,
  maxDimension = 1080,
  targetMaxBytes = 240 * 1024
): Promise<{ blob: Blob; mime: 'image/webp' | 'image/jpeg'; ext: 'webp' | 'jpg' }> {
  const hardMaxBytes = 3.5 * 1024 * 1024;
  const scale = Math.min(1, maxDimension / Math.max(img.width, img.height));
  const width = Math.max(1, Math.round(img.width * scale));
  const height = Math.max(1, Math.round(img.height * scale));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Görsel işleme bağlamı oluşturulamadı.');
  }
  ctx.drawImage(img, 0, 0, width, height);

  const preferWebp = supportsWebpEncoding();
  let quality = 0.82;
  let encoded = await encodeCanvasToBlob(canvas, quality, preferWebp);

  while (encoded.blob.size > targetMaxBytes && quality > 0.42) {
    quality = Math.max(0.42, Number((quality - 0.1).toFixed(2)));
    encoded = await encodeCanvasToBlob(canvas, quality, preferWebp);
    if (quality <= 0.42) break;
  }

  if (encoded.blob.size > targetMaxBytes) {
    const smallCanvas = document.createElement('canvas');
    smallCanvas.width = Math.max(1, Math.round(width * 0.7));
    smallCanvas.height = Math.max(1, Math.round(height * 0.7));
    const sCtx = smallCanvas.getContext('2d');
    if (sCtx) {
      sCtx.drawImage(canvas, 0, 0, smallCanvas.width, smallCanvas.height);
      encoded = await encodeCanvasToBlob(smallCanvas, 0.68, preferWebp);
      if (encoded.blob.size > targetMaxBytes) {
        encoded = await encodeCanvasToBlob(smallCanvas, 0.52, preferWebp);
      }
    }
  }

  if (encoded.blob.size > hardMaxBytes) {
    throw new Error('Görsel boyutu sıkıştırma sonrası bile çok büyük (maksimum 4 MB).');
  }

  return encoded;
}

function assertSupportedImageFile(file: File): void {
  const mime = file.type.toLowerCase();
  if (mime === 'image/svg+xml' || /\.svg$/i.test(file.name)) {
    throw new Error('SVG dosyaları güvenlik nedeniyle yüklenemez. Lütfen JPG, PNG veya WebP seçin.');
  }
  const isImageByType = mime.startsWith('image/');
  const isImageByExt = /\.(jpe?g|png|webp|gif|heic|heif)$/i.test(file.name);
  if (!isImageByType && !isImageByExt) {
    throw new Error('Lütfen yalnızca görsel dosyası (JPG, PNG, WebP) seçin.');
  }
}

async function loadImageFromFile(file: File): Promise<HTMLImageElement> {
  assertSupportedImageFile(file);
  const bitmapUrl = URL.createObjectURL(file);
  try {
    return await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image();
      element.onload = () => resolve(element);
      element.onerror = () =>
        reject(
          new Error(
            'Görsel okunamadı. iPhone’da farklı bir fotoğraf seçmeyi veya Kamera ayarlarından "En Uyumlu" (JPG) formatını deneyin.'
          )
        );
      element.src = bitmapUrl;
    });
  } finally {
    URL.revokeObjectURL(bitmapUrl);
  }
}

async function loadImageFromDataUrl(dataUrl: string): Promise<HTMLImageElement> {
  const trimmed = dataUrl.trim();
  if (!trimmed.startsWith('data:image/') || trimmed.toLowerCase().startsWith('data:image/svg')) {
    throw new Error('Geçersiz görsel verisi.');
  }
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const element = new Image();
    element.onload = () => resolve(element);
    element.onerror = () => reject(new Error('Otomatik getirilen fotoğraf yüklenemedi.'));
    element.src = trimmed;
  });
}

/**
 * Compresses an uploaded image file to a WebP (or JPEG fallback) Data URL for offline/guest mode.
 */
export async function compressImageFile(
  file: File,
  maxDimension = 640,
  maxChars = 55000
): Promise<string> {
  const img = await loadImageFromFile(file);
  return compressLoadedImage(img, maxDimension, maxChars);
}

export async function compressImageDataUrl(
  dataUrl: string,
  maxDimension = 640,
  maxChars = 55000
): Promise<string> {
  const img = await loadImageFromDataUrl(dataUrl);
  return compressLoadedImage(img, maxDimension, maxChars);
}

export async function compressImageFileToWebpBlob(
  file: File,
  maxDimension = 1080,
  maxBytes = 240 * 1024
): Promise<{ blob: Blob; mime: 'image/webp' | 'image/jpeg'; ext: 'webp' | 'jpg' }> {
  const img = await loadImageFromFile(file);
  return compressLoadedImageToBlob(img, maxDimension, maxBytes);
}

export async function compressImageDataUrlToWebpBlob(
  dataUrl: string,
  maxDimension = 1080,
  maxBytes = 240 * 1024
): Promise<{ blob: Blob; mime: 'image/webp' | 'image/jpeg'; ext: 'webp' | 'jpg' }> {
  const img = await loadImageFromDataUrl(dataUrl);
  return compressLoadedImageToBlob(img, maxDimension, maxBytes);
}

async function sendUploadRequest(blob: Blob, ext: string, forceRefreshToken: boolean): Promise<Response> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) {
    throw new Error('Görsel yüklemek için doğrulanmış bir hesapla giriş yapmanız gerekiyor.');
  }
  const token = await user.getIdToken(forceRefreshToken);
  const formData = new FormData();
  formData.append('file', blob, `photo.${ext}`);
  return fetch('/api/upload', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
    },
    body: formData,
  });
}

export async function uploadImageBlobToServer(blob: Blob, ext = 'webp'): Promise<string> {
  let res = await sendUploadRequest(blob, ext, false);
  if (res.status === 401) {
    res = await sendUploadRequest(blob, ext, true);
  }
  let payload: { url?: string; error?: string } | null = null;
  try {
    payload = (await res.json()) as { url?: string; error?: string };
  } catch {
    payload = null;
  }
  if (!res.ok) {
    throw new Error(payload?.error || `Görsel yüklenemedi (HTTP ${res.status}).`);
  }
  if (!payload?.url || typeof payload.url !== 'string') {
    throw new Error('Sunucudan geçerli bir görsel bağlantısı alınamadı.');
  }
  const resolvedUrl = resolveDisplayImageUrl(payload.url);
  if (!resolvedUrl || !/^https?:\/\//i.test(resolvedUrl)) {
    throw new Error('Sunucudan geçerli bir görsel bağlantısı alınamadı.');
  }
  return resolvedUrl;
}

export async function compressAndUploadImageFile(file: File): Promise<string> {
  const { blob, ext } = await compressImageFileToWebpBlob(file);
  return uploadImageBlobToServer(blob, ext);
}

export async function compressAndUploadImageDataUrl(dataUrl: string): Promise<string> {
  const { blob, ext } = await compressImageDataUrlToWebpBlob(dataUrl);
  return uploadImageBlobToServer(blob, ext);
}

export const DEFAULT_MEDIA_BASE_URL = 'https://media.gurmelog.com';

const R2_PUBLIC_KEY_PATTERN =
  /^places\/[a-zA-Z0-9_-]{1,64}\/[a-zA-Z0-9._-]{1,128}\.(webp|jpg|jpeg|png|gif)$/i;

const KNOWN_APP_ORIGINS = new Set(['https://www.gurmelog.com', 'https://gurmelog.com']);

function normalizeMediaBaseUrl(raw: unknown): string {
  if (typeof raw !== 'string') return DEFAULT_MEDIA_BASE_URL;
  const trimmed = raw.trim().replace(/^["']+|["']+$/g, '').replace(/\/+$/, '');
  if (!trimmed) return DEFAULT_MEDIA_BASE_URL;
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    if (
      parsed.protocol !== 'https:' ||
      host.endsWith('.r2.dev') ||
      KNOWN_APP_ORIGINS.has(parsed.origin.toLowerCase()) ||
      parsed.pathname.toLowerCase().startsWith('/api/image')
    ) {
      return DEFAULT_MEDIA_BASE_URL;
    }
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    return `${parsed.origin}${cleanPath}`;
  } catch {
    return DEFAULT_MEDIA_BASE_URL;
  }
}

export const MEDIA_BASE_URL = normalizeMediaBaseUrl(
  import.meta.env.VITE_MEDIA_BASE_URL as string | undefined
);

const MEDIA_BASE_PARSED = (() => {
  try {
    const parsed = new URL(MEDIA_BASE_URL);
    return {
      origin: parsed.origin.toLowerCase(),
      basePath: parsed.pathname.replace(/\/+$/, ''),
    };
  } catch {
    return { origin: 'https://media.gurmelog.com', basePath: '' };
  }
})();

function decodeSafeR2ObjectKey(rawKey: string): string | null {
  const cleaned = rawKey.replace(/^\/+/, '').trim();
  if (!cleaned) return null;
  try {
    const decoded = cleaned
      .split('/')
      .map((seg) => decodeURIComponent(seg))
      .join('/');
    if (
      !decoded ||
      decoded.includes('..') ||
      decoded.includes('\\') ||
      !R2_PUBLIC_KEY_PATTERN.test(decoded)
    ) {
      return null;
    }
    return decoded;
  } catch {
    return null;
  }
}

export function buildDirectMediaUrl(objectKey: string): string | null {
  const safeKey = decodeSafeR2ObjectKey(objectKey);
  if (!safeKey) return null;
  const encodedPath = safeKey
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
  return `${MEDIA_BASE_URL}/${encodedPath}`;
}

export function extractPublicR2Key(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  // 1) Relative legacy proxy path: /api/image?r2=places%2F...
  if (trimmed.startsWith('/api/image?')) {
    try {
      const parsed = new URL(trimmed, 'https://local.invalid');
      if (parsed.pathname !== '/api/image') return null;
      const r2Param = parsed.searchParams.get('r2');
      return r2Param ? decodeSafeR2ObjectKey(r2Param) : null;
    } catch {
      return null;
    }
  }

  if (!/^https?:\/\//i.test(trimmed)) {
    return null;
  }

  try {
    const parsed = new URL(trimmed);
    const protocol = parsed.protocol.toLowerCase();
    const originLower = parsed.origin.toLowerCase();
    const hostLower = parsed.hostname.toLowerCase();

    // 2) Absolute legacy proxy URL on app / Vercel preview / Cloud Run dev domains
    const isAppOrigin =
      KNOWN_APP_ORIGINS.has(originLower) ||
      hostLower.endsWith('.vercel.app') ||
      hostLower.endsWith('.run.app') ||
      (typeof window !== 'undefined' && originLower === window.location.origin.toLowerCase());
    if (isAppOrigin && parsed.pathname === '/api/image') {
      const r2Param = parsed.searchParams.get('r2');
      return r2Param ? decodeSafeR2ObjectKey(r2Param) : null;
    }

    if (protocol !== 'https:') {
      return null;
    }

    // 3) Legacy shared *.r2.dev public URLs
    if (hostLower.endsWith('.r2.dev')) {
      return decodeSafeR2ObjectKey(parsed.pathname);
    }

    // 4) Configured custom media domain (e.g., https://media.gurmelog.com/places/...)
    if (originLower === MEDIA_BASE_PARSED.origin) {
      const prefix = MEDIA_BASE_PARSED.basePath ? `${MEDIA_BASE_PARSED.basePath}/` : '/';
      if (!parsed.pathname.startsWith(prefix)) return null;
      return decodeSafeR2ObjectKey(parsed.pathname.slice(prefix.length));
    }

    return null;
  } catch {
    return null;
  }
}

/**
 * Resolves public Cloudflare R2 image URLs (*.r2.dev and legacy /api/image?r2=...)
 * directly to the configured custom media domain (VITE_MEDIA_BASE_URL, default
 * https://media.gurmelog.com) so image traffic bypasses Vercel Serverless Functions.
 * Legacy DB base64 endpoints (/api/image?kind=...), Vercel Blob URLs, inline data URLs,
 * and third-party external URLs are returned unchanged.
 */
export function resolveDisplayImageUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  const r2Key = extractPublicR2Key(trimmed);
  if (r2Key) {
    return buildDirectMediaUrl(r2Key) || trimmed;
  }
  return trimmed;
}

/**
 * Returns a canonical dedupe key so identical photos stored under legacy *.r2.dev,
 * /api/image?r2=..., and https://media.gurmelog.com/... collapse to one entry.
 */
export function getCanonicalImageDedupeKey(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  const r2Key = extractPublicR2Key(trimmed);
  if (r2Key) {
    return `r2:${r2Key}`;
  }
  if (trimmed.startsWith('/api/image?')) {
    try {
      const parsed = new URL(trimmed, 'https://local.invalid');
      const v = parsed.searchParams.get('v');
      if (v) return `v:${v}`;
    } catch {
      // fall through
    }
  }
  return trimmed;
}
