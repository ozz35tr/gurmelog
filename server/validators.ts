import crypto from 'node:crypto';
import { HttpError } from './httpUtils.js';

export const SERVER_LIMITS = {
  AUTHOR_NAME_MAX: 60,
  CATEGORY_MAX: 40,
  CUISINE_TYPE_MAX: 40,
  CUISINE_SUMMARY_MAX: 160,
  MAX_CUISINE_TYPES: 6,
  LOCATION_AREA_MAX: 80,
  NAME_MIN: 2,
  NAME_MAX: 100,
  MAPS_URL_MAX: 600,
  PROMO_URL_MAX: 600,
  MAX_PROMO_LINKS: 15,
  MAX_REVIEW_SOCIAL_LINKS: 5,
  PHONE_MAX: 32,
  EXTRA_INFO_MAX: 1000,
  RECEIPT_NOTE_MAX: 300,
  COMMENT_MIN: 2,
  COMMENT_MAX: 1500,
  MAX_PHOTOS: 2,
  MAX_IMAGE_CHARS: 160000,
  IMAGE_URL_MAX: 1000,
} as const;

export const BUILT_IN_CATEGORIES: Record<string, string> = {
  restaurant: 'Restoran',
  esnaf: 'Lokanta',
  cafe: 'Kafe',
  pastane: 'Pastane',
  bufe: 'Büfe',
  bar: 'Bar',
  bakery: 'Tatlı & Fırın',
  bistro: 'Bistro',
  hamburger: 'Hamburger Rst.',
  kasap: 'Kasap',
  sarkuteri: 'Şarküteri',
  isletme: 'İşletme',
};

const VALID_DOC_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;
const BINARY_DATA_IMAGE_REGEX = /^data:(image\/(?:jpeg|jpg|png|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/i;

export function isBinaryDataImageUrl(value: string): boolean {
  return BINARY_DATA_IMAGE_REGEX.test(value.trim());
}

export function extractBinaryDataImageMatch(value: string): RegExpMatchArray | null {
  return value.trim().match(BINARY_DATA_IMAGE_REGEX);
}

export function shortImageVersionHash(value: string): string {
  return crypto.createHash('sha1').update(value).digest('base64url').slice(0, 12);
}

export function computeStoredImageMeta(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (isBinaryDataImageUrl(trimmed)) {
    return `b:${shortImageVersionHash(trimmed)}`;
  }
  return trimmed;
}

export function computeStoredPhotoListMeta(photos: string[]): string {
  const metaList = photos.map((p) => computeStoredImageMeta(p)).filter(Boolean);
  return JSON.stringify(metaList);
}

export function generateServerId(): string {
  return crypto.randomUUID().replace(/-/g, '');
}

export function assertValidDocId(id: unknown, label = 'kayıt'): string {
  if (typeof id !== 'string' || !VALID_DOC_ID_REGEX.test(id)) {
    throw new HttpError(400, `Geçersiz ${label} kimliği.`);
  }
  return id;
}

export function normalizeCategory(raw: unknown): string {
  if (typeof raw !== 'string') return 'restaurant';
  const clean = raw.trim().slice(0, SERVER_LIMITS.CATEGORY_MAX);
  if (!clean) return 'restaurant';

  const lower = clean.toLocaleLowerCase('tr');
  if (
    lower === 'hamburger' ||
    lower === 'hamburger restoranı' ||
    lower === 'hamburger restorani' ||
    lower === 'hamburger rest.' ||
    lower === 'hamburger rest' ||
    lower === 'hamburger rst.' ||
    lower === 'hamburger rst'
  ) {
    return 'hamburger';
  }
  if (lower === 'kasap') return 'kasap';
  if (lower === 'şarküteri' || lower === 'sarkuteri') return 'sarkuteri';
  if (lower === 'işletme' || lower === 'isletme') return 'isletme';

  for (const [key, label] of Object.entries(BUILT_IN_CATEGORIES)) {
    if (key.toLocaleLowerCase('tr') === lower || label.toLocaleLowerCase('tr') === lower) {
      return key;
    }
  }
  return clean;
}

export function normalizeCuisineTags(
  cuisineTypes?: unknown,
  cuisineTypeFallback?: unknown
): { cuisineTypes: string[]; cuisineType: string } {
  const rawList: string[] = [];

  if (Array.isArray(cuisineTypes)) {
    for (const item of cuisineTypes) {
      if (typeof item === 'string' && item.trim()) {
        rawList.push(item.trim());
      }
    }
  }

  if (rawList.length === 0 && typeof cuisineTypeFallback === 'string' && cuisineTypeFallback.trim()) {
    for (const part of cuisineTypeFallback.split(',')) {
      if (part.trim()) rawList.push(part.trim());
    }
  }

  const deduped: string[] = [];
  const seen = new Set<string>();
  for (const tag of rawList) {
    const clean = tag.slice(0, SERVER_LIMITS.CUISINE_TYPE_MAX).trim();
    if (!clean) continue;
    const key = clean.toLocaleLowerCase('tr');
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(clean);
    if (deduped.length >= SERVER_LIMITS.MAX_CUISINE_TYPES) break;
  }

  return {
    cuisineTypes: deduped,
    cuisineType: deduped.join(', ').slice(0, SERVER_LIMITS.CUISINE_SUMMARY_MAX),
  };
}

export function normalizeCoord(val: unknown, min: number, max: number): number | null {
  if (typeof val === 'number' && Number.isFinite(val) && val >= min && val <= max) {
    return val;
  }
  return null;
}

export function normalizeSafeUrl(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim().slice(0, maxLen);
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return '';
    }
    return trimmed;
  } catch {
    return '';
  }
}

export function normalizePhone(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const cleaned = raw
    .replace(/[^\d+\s()-]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, SERVER_LIMITS.PHONE_MAX);
  const digits = cleaned.replace(/\D/g, '');
  if (digits.length < 7 || digits.length > 15) return '';
  return cleaned;
}

export function normalizeImageDataUrl(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > SERVER_LIMITS.MAX_IMAGE_CHARS) return '';
  if (
    /^data:image\/(?:jpeg|jpg|png|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i.test(trimmed) ||
    trimmed.startsWith('https://') ||
    trimmed.startsWith('http://')
  ) {
    return trimmed;
  }
  return '';
}

export function normalizePhotoList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    const clean = normalizeImageDataUrl(item);
    if (clean) out.push(clean);
    if (out.length >= SERVER_LIMITS.MAX_PHOTOS) break;
  }
  return out;
}

export function normalizePersistedImageUrl(raw: unknown, fieldLabel = 'görsel'): string {
  if (raw === undefined || raw === null) return '';
  if (typeof raw !== 'string') {
    throw new HttpError(400, `Geçersiz ${fieldLabel} verisi.`);
  }
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (isBinaryDataImageUrl(trimmed) || /^data:/i.test(trimmed)) {
    throw new HttpError(
      400,
      'Veritabanına base64/dosya verisi doğrudan kaydedilemez. Görseli önce yükleme servisi üzerinden aktarın.'
    );
  }
  if (trimmed.length > SERVER_LIMITS.IMAGE_URL_MAX) {
    throw new HttpError(400, `${fieldLabel} bağlantısı çok uzun.`);
  }
  const safe = normalizeSafeUrl(trimmed, SERVER_LIMITS.IMAGE_URL_MAX);
  if (!safe) {
    throw new HttpError(400, `Geçersiz ${fieldLabel} bağlantısı.`);
  }
  return safe;
}

export function normalizePersistedPhotoList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    const clean = normalizePersistedImageUrl(item, 'fotoğraf');
    if (clean) out.push(clean);
    if (out.length >= SERVER_LIMITS.MAX_PHOTOS) break;
  }
  return out;
}

export function normalizeRating(raw: unknown, fallback: 1 | 2 | 3 | 4 | 5 = 5): 1 | 2 | 3 | 4 | 5 {
  if (raw === 1 || raw === 2 || raw === 3 || raw === 4 || raw === 5) {
    return raw;
  }
  return fallback;
}

export function normalizeOptionalRating(raw: unknown): 1 | 2 | 3 | 4 | 5 | undefined {
  if (raw === 1 || raw === 2 || raw === 3 || raw === 4 || raw === 5) {
    return raw;
  }
  return undefined;
}

export function toTurkishTitleCase(raw: string): string {
  const clean = raw.replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  const lower = clean.toLocaleLowerCase('tr');
  let capitalizeNext = true;
  let out = '';
  for (const ch of lower) {
    if (capitalizeNext && /\p{L}/u.test(ch)) {
      out += ch.toLocaleUpperCase('tr');
      capitalizeNext = false;
    } else {
      out += ch;
      if (ch === "'" || ch === '’') {
        capitalizeNext = false;
      } else if (!/[\p{L}\p{N}'’]/u.test(ch)) {
        capitalizeNext = true;
      } else {
        capitalizeNext = false;
      }
    }
  }
  return out;
}

export function normalizeName(raw: unknown): string {
  const clean = typeof raw === 'string' ? toTurkishTitleCase(raw).slice(0, SERVER_LIMITS.NAME_MAX) : '';
  if (clean.length < SERVER_LIMITS.NAME_MIN) {
    throw new HttpError(400, `Mekan adı en az ${SERVER_LIMITS.NAME_MIN} karakter olmalıdır.`);
  }
  return clean;
}

export function normalizeComment(raw: unknown, required = true): string {
  const clean = typeof raw === 'string' ? raw.trim().slice(0, SERVER_LIMITS.COMMENT_MAX) : '';
  if (required && clean.length < SERVER_LIMITS.COMMENT_MIN) {
    throw new HttpError(400, `Yorum en az ${SERVER_LIMITS.COMMENT_MIN} karakter olmalıdır.`);
  }
  return clean;
}

export function normalizeTimestamp(raw: unknown, fallback: number): number {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return Math.round(raw);
  }
  return fallback;
}

export function normalizeLinkDedupeKey(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    const path = parsed.pathname.replace(/\/+$/, '');
    const search = parsed.search || '';
    return `${host}${path}${search}`.toLowerCase();
  } catch {
    return trimmed
      .replace(/^https?:\/\//i, '')
      .replace(/^www\./i, '')
      .replace(/\/+$/, '')
      .toLowerCase();
  }
}

export function isInstagramUrl(urlString: unknown): boolean {
  if (typeof urlString !== 'string') return false;
  const trimmed = urlString.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    return host === 'instagram.com' || host.endsWith('.instagram.com') || host === 'instagr.am';
  } catch {
    return false;
  }
}

export function extractAllUrlsFromText(rawText: unknown): string[] {
  if (typeof rawText !== 'string') return [];
  const text = rawText.trim();
  if (!text) return [];
  const matches = text.match(
    /(?:https?:\/\/[^\s<>"']+|(?:www\.)?(?:instagram\.com|instagr\.am|tiktok\.com|youtube\.com|youtu\.be|facebook\.com|fb\.watch|x\.com|twitter\.com|linkedin\.com|lnkd\.in)\/[^\s<>"']+|www\.[^\s<>"']+)/gi
  );
  if (!matches) return [];

  const out: string[] = [];
  const seen = new Set<string>();
  for (const rawToken of matches) {
    const cleanToken = rawToken.replace(/[.,;:!?)]+$/, '');
    const withProtocol = /^https?:\/\//i.test(cleanToken) ? cleanToken : `https://${cleanToken}`;
    const safe = normalizeSafeUrl(withProtocol, SERVER_LIMITS.PROMO_URL_MAX);
    if (!safe) continue;
    const key = normalizeLinkDedupeKey(safe);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(safe);
  }
  return out;
}

