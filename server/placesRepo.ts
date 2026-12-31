import type { Client, Row } from '@libsql/client/http';
import {
  canonicalizePublicR2Url,
  deleteVercelBlobsSafely,
  extractR2ObjectKey,
  isBlobStorageConfigured,
  isManagedBlobUrl,
  isSameStoredImageUrl,
  uploadDataUrlImageToVercelBlob,
} from './blobStorage.js';
import { HttpError } from './httpUtils.js';
import {
  ensureTursoSchema,
  isLegacyOzanUidsMarkedDone,
  markLegacyOzanUidsDone,
} from './turso.js';
import {
  assertValidDocId,
  computeStoredImageMeta,
  computeStoredPhotoListMeta,
  extractAllUrlsFromText,
  extractBinaryDataImageMatch,
  generateServerId,
  isBinaryDataImageUrl,
  isInstagramUrl,
  normalizeCategory,
  normalizeComment,
  normalizeCoord,
  normalizeCuisineTags,
  normalizeImageDataUrl,
  normalizeLinkDedupeKey,
  normalizeName,
  normalizeOptionalRating,
  normalizePhone,
  normalizePersistedImageUrl,
  normalizePersistedPhotoList,
  normalizePhotoList,
  normalizeRating,
  normalizeSafeUrl,
  normalizeTimestamp,
  SERVER_LIMITS,
  shortImageVersionHash,
  toTurkishTitleCase,
} from './validators.js';

function externalizeFromImageMeta(
  kind: 'place' | 'review' | 'receipt',
  id: string,
  metaOrRaw: string,
  idx = 0
): string {
  const trimmed = metaOrRaw.trim();
  if (!trimmed) return '';
  let v = '';
  if (trimmed.startsWith('b:')) {
    v = trimmed.slice(2).trim();
  } else if (isBinaryDataImageUrl(trimmed)) {
    v = shortImageVersionHash(trimmed);
  } else {
    return canonicalizePublicR2Url(trimmed);
  }
  if (!v) return '';
  if (kind === 'review') {
    return `/api/image?kind=review&id=${encodeURIComponent(id)}&idx=${idx}&v=${v}`;
  }
  return `/api/image?kind=${kind}&id=${encodeURIComponent(id)}&v=${v}`;
}

export function externalizeImageUrl(
  kind: 'place' | 'review' | 'receipt',
  id: string,
  raw: string,
  idx = 0
): string {
  return externalizeFromImageMeta(kind, id, raw, idx);
}

function externalizePlaceDto(place: PlaceDto): PlaceDto {
  if (!place.coverImage) return place;
  return {
    ...place,
    coverImage: externalizeImageUrl('place', place.id, place.coverImage),
  };
}

function externalizeReviewDto(review: ReviewDto): ReviewDto {
  const photos = review.photos.map((src, idx) => externalizeImageUrl('review', review.id, src, idx));
  const receiptImage = review.receiptImage
    ? externalizeImageUrl('receipt', review.id, review.receiptImage)
    : undefined;
  return {
    ...review,
    photos,
    ...(receiptImage ? { receiptImage } : {}),
  };
}

interface ParsedInternalImageRef {
  kind: 'place' | 'review' | 'receipt';
  id: string;
  idx: number;
}

function parseInternalImageRef(raw: unknown): ParsedInternalImageRef | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith('/api/image?')) return null;
  try {
    const parsed = new URL(trimmed, 'https://local.invalid');
    if (parsed.pathname !== '/api/image') return null;
    const kind = parsed.searchParams.get('kind');
    const id = parsed.searchParams.get('id') || '';
    if (kind !== 'place' && kind !== 'review' && kind !== 'receipt') return null;
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) return null;
    const idxRaw = parsed.searchParams.get('idx');
    const idx = idxRaw === null ? 0 : Number(idxRaw);
    if (!Number.isInteger(idx) || idx < 0 || idx >= SERVER_LIMITS.MAX_PHOTOS) return null;
    return { kind, id, idx };
  } catch {
    return null;
  }
}

async function resolveIncomingImageFromDb(
  raw: unknown,
  client: Client,
  fieldLabel = 'görsel'
): Promise<string> {
  const ref = parseInternalImageRef(raw);
  if (!ref) {
    const canonical = typeof raw === 'string' ? canonicalizePublicR2Url(raw) : raw;
    return normalizePersistedImageUrl(canonical, fieldLabel);
  }
  if (ref.kind === 'place') {
    const res = await client.execute({
      sql: `SELECT cover_image FROM places WHERE id = ?`,
      args: [ref.id],
    });
    return normalizeImageDataUrl(res.rows[0]?.cover_image);
  }
  if (ref.kind === 'receipt') {
    const res = await client.execute({
      sql: `SELECT receipt_image FROM reviews WHERE id = ?`,
      args: [ref.id],
    });
    return normalizeImageDataUrl(res.rows[0]?.receipt_image);
  }
  const res = await client.execute({
    sql: `SELECT photos_json FROM reviews WHERE id = ?`,
    args: [ref.id],
  });
  const row = res.rows[0];
  if (!row) return '';
  const photos = normalizePhotoList(parseJsonStringArray(row.photos_json));
  return photos[ref.idx] || '';
}

async function cleanupUnreferencedBlobs(
  client: Client,
  candidateUrls: Iterable<string>
): Promise<void> {
  if (!isBlobStorageConfigured()) return;

  const uniqueBlobUrls = Array.from(
    new Set(
      Array.from(candidateUrls)
        .map((u) => (typeof u === 'string' ? u.trim() : ''))
        .filter((u) => isManagedBlobUrl(u))
    )
  );
  if (uniqueBlobUrls.length === 0) return;

  const unreferenced: string[] = [];
  try {
    const refResults = await client.batch(
      uniqueBlobUrls.map((url) => {
        const r2Key = extractR2ObjectKey(url);
        if (r2Key) {
          const encodedR2Key = encodeURIComponent(r2Key);
          return {
            sql: `SELECT
                    EXISTS(SELECT 1 FROM places WHERE INSTR(cover_image, ?) > 0 OR INSTR(cover_image, ?) > 0) OR
                    EXISTS(SELECT 1 FROM user_wishlist WHERE INSTR(cover_image, ?) > 0 OR INSTR(cover_image, ?) > 0) OR
                    EXISTS(SELECT 1 FROM reviews WHERE INSTR(receipt_image, ?) > 0 OR INSTR(receipt_image, ?) > 0) OR
                    EXISTS(SELECT 1 FROM reviews WHERE INSTR(photos_json, ?) > 0 OR INSTR(photos_json, ?) > 0) AS is_used`,
            args: [r2Key, encodedR2Key, r2Key, encodedR2Key, r2Key, encodedR2Key, r2Key, encodedR2Key],
          };
        }
        return {
          sql: `SELECT
                  EXISTS(SELECT 1 FROM places WHERE cover_image = ?) OR
                  EXISTS(SELECT 1 FROM user_wishlist WHERE cover_image = ?) OR
                  EXISTS(SELECT 1 FROM reviews WHERE receipt_image = ?) OR
                  EXISTS(SELECT 1 FROM reviews WHERE INSTR(photos_json, ?) > 0) AS is_used`,
          args: [url, url, url, url],
        };
      }),
      'read'
    );
    uniqueBlobUrls.forEach((url, idx) => {
      if (Number(refResults[idx]?.rows[0]?.is_used || 0) === 0) {
        unreferenced.push(url);
      }
    });
  } catch (err) {
    console.warn('[Blob Reference Check Warning]', err instanceof Error ? err.message : err);
  }

  if (unreferenced.length > 0) {
    await deleteVercelBlobsSafely(unreferenced);
  }
}

async function resolveMigrationOrImportImageUrl(
  raw: unknown,
  ownerId: string
): Promise<string> {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (isBinaryDataImageUrl(trimmed)) {
    if (!isBlobStorageConfigured()) return '';
    try {
      return await uploadDataUrlImageToVercelBlob(trimmed, ownerId);
    } catch (err) {
      console.warn('[Blob Migration Warning]', err instanceof Error ? err.message : err);
      return '';
    }
  }
  if (/^https?:\/\//i.test(trimmed)) {
    return normalizeSafeUrl(trimmed, SERVER_LIMITS.IMAGE_URL_MAX);
  }
  return '';
}

async function resolveMigrationOrImportPhotoList(
  raw: unknown,
  ownerId: string
): Promise<string[]> {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    const resolved = await resolveMigrationOrImportImageUrl(item, ownerId);
    if (resolved) out.push(resolved);
    if (out.length >= SERVER_LIMITS.MAX_PHOTOS) break;
  }
  return out;
}

export async function getPublicImageBinary(
  kindRaw: string,
  idRaw: string,
  idxRaw = 0
): Promise<{ buffer: Buffer; contentType: string }> {
  if (kindRaw !== 'place' && kindRaw !== 'review' && kindRaw !== 'receipt') {
    throw new HttpError(400, 'Geçersiz görsel türü.');
  }
  const id = assertValidDocId(idRaw, 'görsel');
  const idx = Number.isInteger(idxRaw) && idxRaw >= 0 && idxRaw < SERVER_LIMITS.MAX_PHOTOS ? idxRaw : -1;
  if (kindRaw === 'review' && idx === -1) {
    throw new HttpError(400, 'Geçersiz görsel indeksi.');
  }

  const client = await ensureTursoSchema();
  let dataUrl = '';

  if (kindRaw === 'place') {
    const res = await client.execute({
      sql: `SELECT cover_image FROM places WHERE id = ?`,
      args: [id],
    });
    dataUrl = String(res.rows[0]?.cover_image || '');
  } else if (kindRaw === 'receipt') {
    const res = await client.execute({
      sql: `SELECT receipt_image FROM reviews WHERE id = ?`,
      args: [id],
    });
    dataUrl = String(res.rows[0]?.receipt_image || '');
  } else {
    const res = await client.execute({
      sql: `SELECT photos_json FROM reviews WHERE id = ?`,
      args: [id],
    });
    const row = res.rows[0];
    if (row) {
      const photos = normalizePhotoList(parseJsonStringArray(row.photos_json));
      dataUrl = photos[idx] || '';
    }
  }

  const match = extractBinaryDataImageMatch(dataUrl);
  if (!match) {
    throw new HttpError(404, 'Görsel bulunamadı.');
  }

  const mime = match[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : match[1].toLowerCase();
  const buffer = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
  if (buffer.length === 0) {
    throw new HttpError(404, 'Görsel bulunamadı.');
  }
  return { buffer, contentType: mime };
}

export interface PromoLinkDto {
  id: string;
  url: string;
  ownerId: string;
  authorName?: string;
  createdAt: number;
}

export interface PlaceDto {
  id: string;
  ownerId: string;
  authorName: string;
  name: string;
  category: string;
  categoryOwnerId?: string;
  visitStatus: 'visited' | 'wishlist' | 'catalog';
  cuisineType: string;
  cuisineTypes: string[];
  cuisineOwnerId?: string;
  locationArea: string;
  locationAreaOwnerId?: string;
  lat: number | null;
  lng: number | null;
  mapsUrl: string;
  mapsUrlOwnerId?: string;
  promoUrl?: string;
  promoUrlOwnerId?: string;
  promoLinks?: PromoLinkDto[];
  phone?: string;
  phoneOwnerId?: string;
  extraInfo?: string;
  coverImage: string;
  coverImageOwnerId?: string;
  latestComment: string;
  avgRating: number;
  reviewCount: number;
  ratingSum: number;
  avgPriceRating?: number;
  priceRatingCount?: number;
  priceRatingSum?: number;
  visitorCount?: number;
  hiddenByCount?: number;
  hasReceipt?: boolean;
  hasInstagramLink?: boolean;
  likeCount?: number;
  favoriteCount?: number;
  createdAt: number;
  updatedAt: number;
}

export interface ReviewDto {
  id: string;
  ownerId: string;
  authorName: string;
  placeId: string;
  rating: 1 | 2 | 3 | 4 | 5;
  priceRating?: 1 | 2 | 3 | 4 | 5;
  comment: string;
  photos: string[];
  receiptImage?: string;
  receiptNote?: string;
  socialUrl?: string;
  socialUrls?: string[];
  likeCount?: number;
  createdAt: number;
  updatedAt: number;
}

function parseJsonStringArray(raw: unknown): string[] {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function normalizePromoUrlKey(url: string): string {
  return normalizeLinkDedupeKey(url);
}

function normalizeReviewSocialUrlsFromDb(
  rawJsonOrArray: unknown,
  legacyUrlRaw?: unknown
): string[] {
  const candidates: string[] = [];
  if (Array.isArray(rawJsonOrArray)) {
    for (const item of rawJsonOrArray) {
      if (typeof item === 'string' && item.trim()) candidates.push(item);
    }
  } else if (typeof rawJsonOrArray === 'string' && rawJsonOrArray.trim()) {
    for (const item of parseJsonStringArray(rawJsonOrArray)) {
      if (item.trim()) candidates.push(item);
    }
  }
  if (typeof legacyUrlRaw === 'string' && legacyUrlRaw.trim()) {
    candidates.push(legacyUrlRaw);
  }

  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of candidates) {
    const clean = normalizeSafeUrl(raw, SERVER_LIMITS.PROMO_URL_MAX);
    if (!clean) continue;
    const key = normalizeLinkDedupeKey(clean);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= SERVER_LIMITS.MAX_REVIEW_SOCIAL_LINKS) break;
  }
  return out;
}

function parseReviewSocialUrlsInput(
  rawSocialUrls: unknown,
  rawLegacySocialUrl?: unknown
): string[] {
  const rawList: string[] = [];
  if (Array.isArray(rawSocialUrls)) {
    for (const item of rawSocialUrls) {
      if (typeof item !== 'string') {
        throw new HttpError(400, 'Geçersiz sosyal medya bağlantısı.');
      }
      if (item.trim()) rawList.push(item.trim());
    }
  } else if (rawSocialUrls !== undefined && rawSocialUrls !== null) {
    throw new HttpError(400, 'Geçersiz sosyal medya bağlantısı listesi.');
  }

  if (rawLegacySocialUrl !== undefined && rawLegacySocialUrl !== null) {
    if (typeof rawLegacySocialUrl !== 'string') {
      throw new HttpError(400, 'Geçersiz sosyal medya bağlantısı.');
    }
    if (rawLegacySocialUrl.trim()) {
      rawList.push(rawLegacySocialUrl.trim());
    }
  }

  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of rawList) {
    const clean = normalizeSafeUrl(item, SERVER_LIMITS.PROMO_URL_MAX);
    if (!clean) {
      throw new HttpError(
        400,
        'Geçerli bir sosyal medya veya web bağlantısı girin (https://... veya http://...).'
      );
    }
    const key = normalizeLinkDedupeKey(clean);
    if (seen.has(key)) {
      if (Array.isArray(rawSocialUrls)) {
        throw new HttpError(400, 'Aynı bağlantıyı birden fazla kez ekleyemezsiniz.');
      }
      continue;
    }
    seen.add(key);
    out.push(clean);
    if (out.length > SERVER_LIMITS.MAX_REVIEW_SOCIAL_LINKS) {
      throw new HttpError(
        400,
        `Bir yoruma en fazla ${SERVER_LIMITS.MAX_REVIEW_SOCIAL_LINKS} bağlantı eklenebilir.`
      );
    }
  }
  return out;
}

function computePlaceHasInstagram(promoLinks: PromoLinkDto[], reviews: ReviewDto[]): boolean {
  if (promoLinks.some((l) => isInstagramUrl(l.url))) return true;
  return reviews.some(
    (r) =>
      isInstagramUrl(r.socialUrl) ||
      (r.socialUrls || []).some((u) => isInstagramUrl(u)) ||
      extractAllUrlsFromText(r.comment).some((u) => isInstagramUrl(u))
  );
}

function normalizePromoLinks(
  rawJsonOrArray: unknown,
  legacyUrlRaw?: unknown,
  legacyOwnerIdRaw?: unknown,
  fallbackOwnerId = '',
  fallbackAuthorName = 'Kullanıcı',
  fallbackCreatedAt = Date.now()
): PromoLinkDto[] {
  let parsed: unknown[] = [];
  if (Array.isArray(rawJsonOrArray)) {
    parsed = rawJsonOrArray;
  } else if (typeof rawJsonOrArray === 'string' && rawJsonOrArray.trim()) {
    try {
      const json = JSON.parse(rawJsonOrArray);
      if (Array.isArray(json)) parsed = json;
    } catch {
      parsed = [];
    }
  }

  const out: PromoLinkDto[] = [];
  const seenUrls = new Set<string>();
  const seenIds = new Set<string>();

  for (const entry of parsed) {
    if (!entry || typeof entry !== 'object') continue;
    const rec = entry as Record<string, unknown>;
    const cleanUrl = normalizeSafeUrl(rec.url, SERVER_LIMITS.PROMO_URL_MAX);
    if (!cleanUrl) continue;
    const urlKey = normalizePromoUrlKey(cleanUrl);
    if (seenUrls.has(urlKey)) continue;
    seenUrls.add(urlKey);

    const rawId = typeof rec.id === 'string' ? rec.id.trim() : '';
    let id = /^[a-zA-Z0-9_-]{1,64}$/.test(rawId) ? rawId : generateServerId();
    while (seenIds.has(id)) {
      id = generateServerId();
    }
    seenIds.add(id);

    const rawOwner = typeof rec.ownerId === 'string' ? rec.ownerId.trim() : '';
    const ownerId = /^[a-zA-Z0-9_-]{1,128}$/.test(rawOwner)
      ? rawOwner
      : String(legacyOwnerIdRaw || fallbackOwnerId || '');
    const authorName =
      typeof rec.authorName === 'string' && rec.authorName.trim()
        ? rec.authorName.trim().slice(0, SERVER_LIMITS.AUTHOR_NAME_MAX)
        : undefined;
    const createdAt = normalizeTimestamp(rec.createdAt, fallbackCreatedAt);

    out.push({
      id,
      url: cleanUrl,
      ownerId,
      ...(authorName ? { authorName } : {}),
      createdAt,
    });

    if (out.length >= SERVER_LIMITS.MAX_PROMO_LINKS) break;
  }

  if (out.length === 0) {
    const cleanLegacyUrl = normalizeSafeUrl(legacyUrlRaw, SERVER_LIMITS.PROMO_URL_MAX);
    if (cleanLegacyUrl) {
      const ownerId = String(legacyOwnerIdRaw || fallbackOwnerId || '');
      out.push({
        id: 'primary',
        url: cleanLegacyUrl,
        ownerId,
        ...(fallbackAuthorName ? { authorName: fallbackAuthorName } : {}),
        createdAt: fallbackCreatedAt,
      });
    }
  }

  return out;
}

interface RowMapOptions {
  externalizeImages?: boolean;
  sharedPlaceCoverMap?: Map<string, string>;
}

function rowToPlace(
  row: Row,
  favoriteCountOverride?: number,
  options?: RowMapOptions
): PlaceDto {
  const id = String(row.id);
  const cuisineTypesRaw = parseJsonStringArray(row.cuisine_types_json);
  const { cuisineTypes, cuisineType } = normalizeCuisineTags(cuisineTypesRaw, row.cuisine_type);
  const reviewCount = Number(row.review_count || 0);
  const visitStatus: PlaceDto['visitStatus'] =
    reviewCount === 0
      ? row.visit_status === 'catalog'
        ? 'catalog'
        : 'wishlist'
      : 'visited';
  const favoriteCount =
    typeof favoriteCountOverride === 'number'
      ? Math.max(0, favoriteCountOverride)
      : Number(row.favorite_count || 0);
  const mapsUrl = String(row.maps_url || '');
  const ownerId = String(row.owner_id || '');
  const authorName = String(row.author_name || 'Kullanıcı');
  const createdAt = Number(row.created_at || Date.now());
  const promoLinks = normalizePromoLinks(
    row.promo_links_json,
    row.promo_url,
    row.promo_url_owner_id,
    ownerId,
    authorName,
    createdAt
  );
  const promoUrl = promoLinks[0]?.url || '';
  const promoUrlOwnerId = promoLinks[0]?.ownerId || '';
  const rawCoverImage = String(
    options?.externalizeImages && row.cover_image_meta !== undefined
      ? row.cover_image_meta
      : row.cover_image || ''
  );
  const coverImage = options?.externalizeImages
    ? externalizeFromImageMeta('place', id, rawCoverImage)
    : rawCoverImage;

  return {
    id,
    ownerId,
    authorName,
    name: String(row.name || ''),
    category: normalizeCategory(row.category),
    categoryOwnerId: String(row.category || '').trim()
      ? String(row.category_owner_id || ownerId || '')
      : '',
    visitStatus,
    cuisineType,
    cuisineTypes,
    cuisineOwnerId: cuisineTypes.length > 0
      ? String(row.cuisine_owner_id || ownerId || '')
      : '',
    locationArea: String(row.location_area || ''),
    locationAreaOwnerId: String(row.location_area || '').trim()
      ? String(row.location_area_owner_id || ownerId || '')
      : '',
    lat: typeof row.lat === 'number' && Number.isFinite(row.lat) ? row.lat : null,
    lng: typeof row.lng === 'number' && Number.isFinite(row.lng) ? row.lng : null,
    mapsUrl,
    mapsUrlOwnerId: mapsUrl
      ? String(row.maps_url_owner_id || ownerId || '')
      : '',
    promoUrl,
    promoUrlOwnerId,
    promoLinks,
    phone: normalizePhone(row.phone),
    phoneOwnerId: normalizePhone(row.phone)
      ? String(row.phone_owner_id || ownerId || '')
      : '',
    extraInfo: String(row.extra_info || ''),
    coverImage,
    coverImageOwnerId: rawCoverImage
      ? String(row.cover_image_owner_id || ownerId || '')
      : '',
    latestComment: String(row.latest_comment || ''),
    avgRating: Number(row.avg_rating || 0),
    reviewCount,
    ratingSum: Number(row.rating_sum || 0),
    avgPriceRating: Number(row.avg_price_rating || 0),
    priceRatingCount: Number(row.price_rating_count || 0),
    priceRatingSum: Number(row.price_rating_sum || 0),
    visitorCount: Number(row.visitor_count || 0),
    hiddenByCount: 0,
    hasReceipt: Boolean(row.has_receipt),
    hasInstagramLink:
      Boolean(row.has_instagram) || promoLinks.some((item) => isInstagramUrl(item.url)),
    likeCount: Math.max(0, Number(row.like_count || 0)),
    favoriteCount,
    createdAt,
    updatedAt: Number(row.updated_at || Date.now()),
  };
}

function rowToWishlistPlace(row: Row, options?: RowMapOptions): PlaceDto {
  const placeId = String(row.place_id);
  const cuisineTypesRaw = parseJsonStringArray(row.cuisine_types_json);
  const { cuisineTypes, cuisineType } = normalizeCuisineTags(cuisineTypesRaw, row.cuisine_type);
  const rawCoverImage = String(
    options?.externalizeImages && row.cover_image_meta !== undefined
      ? row.cover_image_meta
      : row.cover_image || ''
  );
  const sharedRawCover = options?.sharedPlaceCoverMap?.get(placeId);
  const coverImage =
    options?.externalizeImages &&
    sharedRawCover &&
    sharedRawCover === rawCoverImage &&
    (rawCoverImage.startsWith('b:') || isBinaryDataImageUrl(rawCoverImage))
      ? externalizeFromImageMeta('place', placeId, rawCoverImage)
      : rawCoverImage;
  const mapsUrl = String(row.maps_url || '');
  const ownerId = String(row.owner_id || row.user_id || '');
  const authorName = String(row.author_name || 'Kullanıcı');
  const createdAt = Number(row.created_at || Date.now());
  const promoLinks = normalizePromoLinks(
    row.promo_links_json,
    row.promo_url,
    row.promo_url_owner_id,
    ownerId,
    authorName,
    createdAt
  );
  const promoUrl = promoLinks[0]?.url || '';
  const promoUrlOwnerId = promoLinks[0]?.ownerId || '';
  return {
    id: placeId,
    ownerId,
    authorName,
    name: String(row.name || ''),
    category: normalizeCategory(row.category),
    categoryOwnerId: String(row.category || '').trim()
      ? String(row.category_owner_id || ownerId || '')
      : '',
    visitStatus: 'wishlist',
    cuisineType,
    cuisineTypes,
    cuisineOwnerId: cuisineTypes.length > 0
      ? String(row.cuisine_owner_id || ownerId || '')
      : '',
    locationArea: String(row.location_area || ''),
    locationAreaOwnerId: String(row.location_area || '').trim()
      ? String(row.location_area_owner_id || ownerId || '')
      : '',
    lat: typeof row.lat === 'number' && Number.isFinite(row.lat) ? row.lat : null,
    lng: typeof row.lng === 'number' && Number.isFinite(row.lng) ? row.lng : null,
    mapsUrl,
    mapsUrlOwnerId: mapsUrl
      ? String(row.maps_url_owner_id || ownerId || '')
      : '',
    promoUrl,
    promoUrlOwnerId,
    promoLinks,
    phone: normalizePhone(row.phone),
    phoneOwnerId: normalizePhone(row.phone)
      ? String(row.phone_owner_id || ownerId || '')
      : '',
    extraInfo: String(row.extra_info || ''),
    coverImage,
    coverImageOwnerId: rawCoverImage
      ? String(row.cover_image_owner_id || ownerId || '')
      : '',
    latestComment: String(row.latest_comment || ''),
    avgRating: 0,
    reviewCount: 0,
    ratingSum: 0,
    avgPriceRating: 0,
    priceRatingCount: 0,
    priceRatingSum: 0,
    visitorCount: 0,
    hiddenByCount: 0,
    hasReceipt: false,
    hasInstagramLink:
      Boolean(row.has_instagram) || promoLinks.some((item) => isInstagramUrl(item.url)),
    likeCount: 0,
    favoriteCount: 0,
    createdAt,
    updatedAt: Number(row.updated_at || Date.now()),
  };
}

function rowToReview(row: Row, options?: RowMapOptions): ReviewDto {
  const id = String(row.id);
  const rawPhotoEntries =
    options?.externalizeImages && typeof row.photos_meta_json === 'string'
      ? parseJsonStringArray(row.photos_meta_json).slice(0, SERVER_LIMITS.MAX_PHOTOS)
      : normalizePhotoList(parseJsonStringArray(row.photos_json));
  const photos = options?.externalizeImages
    ? rawPhotoEntries
        .map((src, idx) =>
          src.startsWith('b:')
            ? externalizeFromImageMeta('review', id, src, idx)
            : externalizeFromImageMeta('review', id, normalizeImageDataUrl(src), idx)
        )
        .filter(Boolean)
    : rawPhotoEntries;
  const priceRating = normalizeOptionalRating(
    typeof row.price_rating === 'number' ? Number(row.price_rating) : undefined
  );
  const rawReceiptImage =
    options?.externalizeImages && typeof row.receipt_image_meta === 'string'
      ? String(row.receipt_image_meta)
      : String(row.receipt_image || '');
  const receiptImage = options?.externalizeImages
    ? rawReceiptImage.startsWith('b:')
      ? externalizeFromImageMeta('receipt', id, rawReceiptImage)
      : externalizeFromImageMeta('receipt', id, normalizeImageDataUrl(rawReceiptImage))
    : rawReceiptImage;
  const receiptNote = String(row.receipt_note || '');
  const socialUrls = normalizeReviewSocialUrlsFromDb(row.social_urls_json, row.social_url);
  const socialUrl = socialUrls[0] || '';

  return {
    id,
    ownerId: String(row.owner_id || ''),
    authorName: String(row.author_name || 'Kullanıcı'),
    placeId: String(row.place_id),
    rating: normalizeRating(Number(row.rating), 5),
    ...(priceRating ? { priceRating } : {}),
    comment: String(row.comment || ''),
    photos,
    ...(receiptImage ? { receiptImage } : {}),
    ...(receiptNote ? { receiptNote } : {}),
    ...(socialUrl ? { socialUrl } : {}),
    ...(socialUrls.length > 0 ? { socialUrls } : {}),
    likeCount: Math.max(0, Number(row.like_count || 0)),
    createdAt: Number(row.created_at || Date.now()),
    updatedAt: Number(row.updated_at || Date.now()),
  };
}

async function recomputePlaceAggregates(
  client: Client,
  placeId: string,
  now = Date.now(),
  preserveUpdatedAt = false
): Promise<PlaceDto | null> {
  const [placeRes, revRes, favRes] = await client.batch(
    [
      {
        sql: `SELECT * FROM places WHERE id = ?`,
        args: [placeId],
      },
      {
        sql: `SELECT id, place_id, owner_id, author_name, rating, price_rating, comment,
                     photos_json, receipt_note, social_url, social_urls_json, like_count,
                     created_at, updated_at,
                     CASE WHEN receipt_image != '' OR receipt_note != '' THEN 1 ELSE 0 END AS has_receipt_flag
              FROM reviews
              WHERE place_id = ?
              ORDER BY created_at DESC`,
        args: [placeId],
      },
      {
        sql: `SELECT COUNT(*) AS cnt FROM place_favorites WHERE place_id = ?`,
        args: [placeId],
      },
    ],
    'read'
  );
  const placeRow = placeRes.rows[0];
  if (!placeRow) return null;

  const reviews = revRes.rows.map((row) => rowToReview(row));

  const reviewCount = reviews.length;
  const ratingSum = reviews.reduce((acc, r) => acc + r.rating, 0);
  const avgRating = reviewCount > 0 ? Math.round((ratingSum / reviewCount) * 100) / 100 : 0;

  const priceReviews = reviews.filter((r) => typeof r.priceRating === 'number');
  const priceRatingCount = priceReviews.length;
  const priceRatingSum = priceReviews.reduce((acc, r) => acc + (r.priceRating || 0), 0);
  const avgPriceRating =
    priceRatingCount > 0 ? Math.round((priceRatingSum / priceRatingCount) * 100) / 100 : 0;

  const visitorCount = new Set(reviews.map((r) => r.ownerId).filter(Boolean)).size;
  const hasReceipt = revRes.rows.some((r) => Number(r.has_receipt_flag || 0) === 1) ? 1 : 0;
  const likeCount = reviews.reduce((acc, r) => acc + Math.max(0, r.likeCount || 0), 0);
  const latestComment = reviews[0]?.comment ?? '';
  const photoReview = reviews.find((r) => r.photos.length > 0);
  const fallbackCover = String(placeRow.cover_image || '');
  const fallbackCoverOwner = fallbackCover
    ? String(placeRow.cover_image_owner_id || placeRow.owner_id || '')
    : '';
  const coverImage = fallbackCover || (photoReview?.photos[0] ?? '');
  const coverImageOwnerId = fallbackCover
    ? fallbackCoverOwner
    : photoReview
      ? photoReview.ownerId
      : '';
  const nextVisitStatus: PlaceDto['visitStatus'] =
    reviewCount > 0
      ? 'visited'
      : placeRow.visit_status === 'catalog'
        ? 'catalog'
        : 'wishlist';
  const nextUpdatedAt = preserveUpdatedAt ? Number(placeRow.updated_at || now) : now;
  const placePromoLinks = normalizePromoLinks(
    placeRow.promo_links_json,
    placeRow.promo_url,
    placeRow.promo_url_owner_id,
    String(placeRow.owner_id || ''),
    String(placeRow.author_name || 'Kullanıcı'),
    Number(placeRow.created_at || now)
  );
  const hasInstagram = computePlaceHasInstagram(placePromoLinks, reviews) ? 1 : 0;
  const coverImageHash = computeStoredImageMeta(coverImage);
  const favCount = Number(favRes.rows[0]?.cnt || 0);

  await client.execute({
    sql: `UPDATE places
          SET avg_rating = ?,
              review_count = ?,
              rating_sum = ?,
              avg_price_rating = ?,
              price_rating_count = ?,
              price_rating_sum = ?,
              visitor_count = ?,
              has_receipt = ?,
              has_instagram = ?,
              like_count = ?,
              favorite_count = ?,
              latest_comment = ?,
              cover_image = ?,
              cover_image_hash = ?,
              cover_image_owner_id = ?,
              visit_status = ?,
              updated_at = ?
          WHERE id = ?`,
    args: [
      avgRating,
      reviewCount,
      ratingSum,
      avgPriceRating,
      priceRatingCount,
      priceRatingSum,
      visitorCount,
      hasReceipt,
      hasInstagram,
      likeCount,
      favCount,
      latestComment,
      coverImage,
      coverImageHash,
      coverImageOwnerId,
      nextVisitStatus,
      nextUpdatedAt,
      placeId,
    ],
  });

  const mergedRow = {
    ...placeRow,
    avg_rating: avgRating,
    review_count: reviewCount,
    rating_sum: ratingSum,
    avg_price_rating: avgPriceRating,
    price_rating_count: priceRatingCount,
    price_rating_sum: priceRatingSum,
    visitor_count: visitorCount,
    has_receipt: hasReceipt,
    has_instagram: hasInstagram,
    like_count: likeCount,
    favorite_count: favCount,
    latest_comment: latestComment,
    cover_image: coverImage,
    cover_image_hash: coverImageHash,
    cover_image_meta: coverImageHash || coverImage,
    cover_image_owner_id: coverImageOwnerId,
    visit_status: nextVisitStatus,
    updated_at: nextUpdatedAt,
  } as unknown as Row;

  return rowToPlace(mergedRow, favCount, { externalizeImages: true });
}

const OZAN_PRIMARY_UID = 'ZtOc5mHZI6hUKvb6AL4U7CagXb03';
const OZAN_LEGACY_UIDS = [
  'dKqj0D1h2bUKswRbPyEPMoTdR902',
  'TFKU79FjEdawwCoFtlrabAPYREb2',
  'FnXhgkb9ACgBkjpb8CRft3pMk7A2',
] as const;

const globalForRepo = globalThis as unknown as {
  _legacyOzanUidsConsolidated?: boolean;
  _legacyOzanConsolidationPromise?: Promise<void>;
};

async function ensureLegacyOwnerUidsConsolidated(client: Client): Promise<void> {
  if (globalForRepo._legacyOzanUidsConsolidated || isLegacyOzanUidsMarkedDone()) {
    globalForRepo._legacyOzanUidsConsolidated = true;
    return;
  }
  if (!globalForRepo._legacyOzanConsolidationPromise) {
    globalForRepo._legacyOzanConsolidationPromise = (async () => {
      try {
        const placeholders = OZAN_LEGACY_UIDS.map(() => '?').join(', ');
        const legacyArgs = [...OZAN_LEGACY_UIDS];

        const checkRes = await client.execute({
          sql: `SELECT
                  (SELECT COUNT(*) FROM places WHERE owner_id IN (${placeholders}) OR cover_image_owner_id IN (${placeholders}) OR maps_url_owner_id IN (${placeholders}) OR promo_url_owner_id IN (${placeholders})) +
                  (SELECT COUNT(*) FROM reviews WHERE owner_id IN (${placeholders})) +
                  (SELECT COUNT(*) FROM user_wishlist WHERE user_id IN (${placeholders}) OR owner_id IN (${placeholders}) OR cover_image_owner_id IN (${placeholders}) OR maps_url_owner_id IN (${placeholders}) OR promo_url_owner_id IN (${placeholders})) +
                  (SELECT COUNT(*) FROM place_favorites WHERE user_id IN (${placeholders})) +
                  (SELECT COUNT(*) FROM place_visits WHERE user_id IN (${placeholders})) +
                  (SELECT COUNT(*) FROM review_likes WHERE user_id IN (${placeholders})) AS total`,
          args: [
            ...legacyArgs,
            ...legacyArgs,
            ...legacyArgs,
            ...legacyArgs,
            ...legacyArgs,
            ...legacyArgs,
            ...legacyArgs,
            ...legacyArgs,
            ...legacyArgs,
            ...legacyArgs,
            ...legacyArgs,
            ...legacyArgs,
            ...legacyArgs,
          ],
        });

        const totalLegacyRows = Number(checkRes.rows[0]?.total || 0);
        if (totalLegacyRows === 0) {
          await markLegacyOzanUidsDone(client);
          globalForRepo._legacyOzanUidsConsolidated = true;
          return;
        }

        const affectedReviewsRes = await client.execute({
          sql: `SELECT DISTINCT place_id FROM reviews WHERE owner_id IN (${placeholders})`,
          args: legacyArgs,
        });
        const affectedPlaceIds = affectedReviewsRes.rows
          .map((r) => String(r.place_id || ''))
          .filter(Boolean);

        await client.batch(
          [
            {
              sql: `UPDATE places SET owner_id = ? WHERE owner_id IN (${placeholders})`,
              args: [OZAN_PRIMARY_UID, ...legacyArgs],
            },
            {
              sql: `UPDATE places SET cover_image_owner_id = ? WHERE cover_image_owner_id IN (${placeholders})`,
              args: [OZAN_PRIMARY_UID, ...legacyArgs],
            },
            {
              sql: `UPDATE places SET maps_url_owner_id = ? WHERE maps_url_owner_id IN (${placeholders})`,
              args: [OZAN_PRIMARY_UID, ...legacyArgs],
            },
            {
              sql: `UPDATE places SET promo_url_owner_id = ? WHERE promo_url_owner_id IN (${placeholders})`,
              args: [OZAN_PRIMARY_UID, ...legacyArgs],
            },
            {
              sql: `UPDATE places SET category_owner_id = ? WHERE category_owner_id IN (${placeholders})`,
              args: [OZAN_PRIMARY_UID, ...legacyArgs],
            },
            {
              sql: `UPDATE places SET cuisine_owner_id = ? WHERE cuisine_owner_id IN (${placeholders})`,
              args: [OZAN_PRIMARY_UID, ...legacyArgs],
            },
            {
              sql: `UPDATE places SET location_area_owner_id = ? WHERE location_area_owner_id IN (${placeholders})`,
              args: [OZAN_PRIMARY_UID, ...legacyArgs],
            },
            {
              sql: `UPDATE places SET phone_owner_id = ? WHERE phone_owner_id IN (${placeholders})`,
              args: [OZAN_PRIMARY_UID, ...legacyArgs],
            },
            {
              sql: `UPDATE reviews SET owner_id = ? WHERE owner_id IN (${placeholders})`,
              args: [OZAN_PRIMARY_UID, ...legacyArgs],
            },
            {
              sql: `INSERT OR IGNORE INTO place_favorites (place_id, user_id, created_at)
                    SELECT place_id, ?, created_at FROM place_favorites WHERE user_id IN (${placeholders})`,
              args: [OZAN_PRIMARY_UID, ...legacyArgs],
            },
            {
              sql: `DELETE FROM place_favorites WHERE user_id IN (${placeholders})`,
              args: legacyArgs,
            },
            {
              sql: `INSERT OR IGNORE INTO place_visits (place_id, user_id, visit_count, last_visited_at, created_at, updated_at)
                    SELECT place_id, ?, visit_count, last_visited_at, created_at, updated_at
                    FROM place_visits
                    WHERE user_id IN (${placeholders})`,
              args: [OZAN_PRIMARY_UID, ...legacyArgs],
            },
            {
              sql: `DELETE FROM place_visits WHERE user_id IN (${placeholders})`,
              args: legacyArgs,
            },
            {
              sql: `INSERT OR IGNORE INTO review_likes (review_id, place_id, user_id, created_at)
                    SELECT review_id, place_id, ?, created_at FROM review_likes WHERE user_id IN (${placeholders})`,
              args: [OZAN_PRIMARY_UID, ...legacyArgs],
            },
            {
              sql: `DELETE FROM review_likes WHERE user_id IN (${placeholders})`,
              args: legacyArgs,
            },
            {
              sql: `DELETE FROM review_likes
                    WHERE user_id = ?
                      AND review_id IN (SELECT id FROM reviews WHERE owner_id = ?)`,
              args: [OZAN_PRIMARY_UID, OZAN_PRIMARY_UID],
            },
            {
              sql: `INSERT OR IGNORE INTO user_wishlist (
                      user_id, place_id, owner_id, author_name, name, category,
                      cuisine_type, cuisine_types_json, location_area, lat, lng,
                      maps_url, maps_url_owner_id, promo_url, promo_url_owner_id, promo_links_json,
                      phone, phone_owner_id,
                      extra_info, cover_image, cover_image_hash, cover_image_owner_id, latest_comment,
                      has_instagram, created_at, updated_at
                    )
                    SELECT
                      ?, place_id, ?, author_name, name, category,
                      cuisine_type, cuisine_types_json, location_area, lat, lng,
                      maps_url, maps_url_owner_id, promo_url, promo_url_owner_id, promo_links_json,
                      phone, phone_owner_id,
                      extra_info, cover_image, cover_image_hash, cover_image_owner_id, latest_comment,
                      has_instagram, created_at, updated_at
                    FROM user_wishlist
                    WHERE user_id IN (${placeholders})`,
              args: [OZAN_PRIMARY_UID, OZAN_PRIMARY_UID, ...legacyArgs],
            },
            {
              sql: `DELETE FROM user_wishlist WHERE user_id IN (${placeholders})`,
              args: legacyArgs,
            },
            {
              sql: `UPDATE user_wishlist SET owner_id = ? WHERE owner_id IN (${placeholders})`,
              args: [OZAN_PRIMARY_UID, ...legacyArgs],
            },
            {
              sql: `UPDATE user_wishlist SET cover_image_owner_id = ? WHERE cover_image_owner_id IN (${placeholders})`,
              args: [OZAN_PRIMARY_UID, ...legacyArgs],
            },
            {
              sql: `UPDATE user_wishlist SET maps_url_owner_id = ? WHERE maps_url_owner_id IN (${placeholders})`,
              args: [OZAN_PRIMARY_UID, ...legacyArgs],
            },
            {
              sql: `UPDATE user_wishlist SET promo_url_owner_id = ? WHERE promo_url_owner_id IN (${placeholders})`,
              args: [OZAN_PRIMARY_UID, ...legacyArgs],
            },
            {
              sql: `UPDATE user_wishlist SET category_owner_id = ? WHERE category_owner_id IN (${placeholders})`,
              args: [OZAN_PRIMARY_UID, ...legacyArgs],
            },
            {
              sql: `UPDATE user_wishlist SET cuisine_owner_id = ? WHERE cuisine_owner_id IN (${placeholders})`,
              args: [OZAN_PRIMARY_UID, ...legacyArgs],
            },
            {
              sql: `UPDATE user_wishlist SET location_area_owner_id = ? WHERE location_area_owner_id IN (${placeholders})`,
              args: [OZAN_PRIMARY_UID, ...legacyArgs],
            },
            {
              sql: `UPDATE user_wishlist SET phone_owner_id = ? WHERE phone_owner_id IN (${placeholders})`,
              args: [OZAN_PRIMARY_UID, ...legacyArgs],
            },
            {
              sql: `DELETE FROM user_wishlist
                    WHERE user_id = ?
                      AND place_id IN (SELECT DISTINCT place_id FROM reviews WHERE owner_id = ?)`,
              args: [OZAN_PRIMARY_UID, OZAN_PRIMARY_UID],
            },
          ],
          'write'
        );

        for (const pid of affectedPlaceIds) {
          await client.execute({
            sql: `UPDATE reviews
                  SET like_count = (SELECT COUNT(*) FROM review_likes WHERE review_likes.review_id = reviews.id)
                  WHERE place_id = ?`,
            args: [pid],
          });
          await recomputePlaceAggregates(client, pid, Date.now(), true);
        }

        await markLegacyOzanUidsDone(client);
        globalForRepo._legacyOzanUidsConsolidated = true;
      } catch (err) {
        globalForRepo._legacyOzanConsolidationPromise = undefined;
        throw err;
      }
    })();
  }
  await globalForRepo._legacyOzanConsolidationPromise;
}

async function recordAdminAuditLog(
  client: Client,
  params: {
    adminUid: string;
    adminName: string;
    action: string;
    targetType: 'place' | 'review';
    targetId: string;
    details?: Record<string, unknown>;
    createdAt?: number;
  }
): Promise<void> {
  await client.execute({
    sql: `INSERT INTO admin_audit_logs (
            id, admin_uid, admin_name, action, target_type, target_id, details_json, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [
      generateServerId(),
      params.adminUid,
      params.adminName.slice(0, SERVER_LIMITS.AUTHOR_NAME_MAX),
      params.action.slice(0, 80),
      params.targetType,
      params.targetId,
      JSON.stringify(params.details || {}).slice(0, 4000),
      params.createdAt ?? Date.now(),
    ],
  });
}

export interface PlaceVisitEntry {
  count: number;
  lastVisitedAt: number;
}

export interface BootstrapPayload {
  places: PlaceDto[];
  myWishlistPlaces: PlaceDto[];
  myFavoritePlaceIds: string[];
  myReviewedPlaceIds: string[];
  myLikedReviewKeys: string[];
  myPlaceVisits: Record<string, PlaceVisitEntry>;
  isAdmin: boolean;
}

export interface UserBootstrapState {
  myWishlistPlaces: PlaceDto[];
  myFavoritePlaceIds: string[];
  myReviewedPlaceIds: string[];
  myLikedReviewKeys: string[];
  myPlaceVisits: Record<string, PlaceVisitEntry>;
  isAdmin: boolean;
}

const PUBLIC_PLACE_LIGHT_COLUMNS = `
  p.id, p.owner_id, p.author_name, p.name, p.category, p.category_owner_id, p.visit_status,
  p.cuisine_type, p.cuisine_types_json, p.cuisine_owner_id,
  p.location_area, p.location_area_owner_id, p.lat, p.lng,
  p.maps_url, p.maps_url_owner_id, p.promo_url, p.promo_url_owner_id,
  p.promo_links_json, p.phone, p.phone_owner_id, p.extra_info, p.cover_image_owner_id,
  p.latest_comment, p.avg_rating, p.review_count, p.rating_sum,
  p.avg_price_rating, p.price_rating_count, p.price_rating_sum,
  p.visitor_count, p.has_receipt, p.has_instagram, p.like_count, p.favorite_count,
  p.created_at, p.updated_at,
  CASE
    WHEN p.cover_image = '' THEN ''
    WHEN p.cover_image_hash != '' THEN p.cover_image_hash
    ELSE p.cover_image
  END AS cover_image_meta
`;

export async function getPublicPlacesData(options?: {
  limit?: number;
  offset?: number;
}): Promise<PlaceDto[]> {
  const client = await ensureTursoSchema();
  await ensureLegacyOwnerUidsConsolidated(client);

  const hasLimit =
    typeof options?.limit === 'number' &&
    Number.isFinite(options.limit) &&
    options.limit > 0;
  const safeLimit = hasLimit ? Math.min(Math.max(Math.floor(options!.limit!), 1), 500) : 0;
  const safeOffset =
    typeof options?.offset === 'number' &&
    Number.isFinite(options.offset) &&
    options.offset >= 0
      ? Math.floor(options.offset)
      : 0;

  const res = await client.execute({
    sql: hasLimit
      ? `SELECT ${PUBLIC_PLACE_LIGHT_COLUMNS}
         FROM places p
         ORDER BY p.created_at DESC, p.updated_at DESC
         LIMIT ? OFFSET ?`
      : `SELECT ${PUBLIC_PLACE_LIGHT_COLUMNS}
         FROM places p
         ORDER BY p.created_at DESC, p.updated_at DESC`,
    args: hasLimit ? [safeLimit, safeOffset] : [],
  });

  return res.rows.map((row) => rowToPlace(row, undefined, { externalizeImages: true }));
}

export async function getUserBootstrapState(
  userId: string,
  isAdmin = false
): Promise<UserBootstrapState> {
  const client = await ensureTursoSchema();
  await ensureLegacyOwnerUidsConsolidated(client);

  const [wishlistRes, favRes, reviewedRes, likesRes, visitsRes] = await client.batch(
    [
      {
        sql: `SELECT w.user_id, w.place_id, w.owner_id, w.author_name, w.name, w.category, w.category_owner_id,
                     w.cuisine_type, w.cuisine_types_json, w.cuisine_owner_id,
                     w.location_area, w.location_area_owner_id, w.lat, w.lng,
                     w.maps_url, w.maps_url_owner_id, w.promo_url, w.promo_url_owner_id,
                     w.promo_links_json, w.phone, w.phone_owner_id, w.extra_info, w.cover_image_owner_id,
                     w.latest_comment, w.has_instagram, w.created_at, w.updated_at,
                     CASE
                       WHEN w.cover_image = '' THEN ''
                       WHEN sp.cover_image_hash != '' AND w.cover_image_hash = sp.cover_image_hash THEN w.cover_image_hash
                       ELSE w.cover_image
                     END AS cover_image_meta,
                     CASE
                       WHEN sp.cover_image IS NULL OR sp.cover_image = '' THEN ''
                       WHEN sp.cover_image_hash != '' THEN sp.cover_image_hash
                       ELSE sp.cover_image
                     END AS shared_cover_image_meta
              FROM user_wishlist w
              LEFT JOIN places sp ON sp.id = w.place_id
              WHERE w.user_id = ?
              ORDER BY w.created_at DESC, w.updated_at DESC`,
        args: [userId],
      },
      {
        sql: `SELECT place_id FROM place_favorites WHERE user_id = ?`,
        args: [userId],
      },
      {
        sql: `SELECT DISTINCT place_id FROM reviews WHERE owner_id = ?`,
        args: [userId],
      },
      {
        sql: `SELECT place_id, review_id FROM review_likes WHERE user_id = ?`,
        args: [userId],
      },
      {
        sql: `SELECT place_id, visit_count, last_visited_at FROM place_visits WHERE user_id = ?`,
        args: [userId],
      },
    ],
    'read'
  );

  const sharedPlaceCoverMap = new Map<string, string>();
  for (const row of wishlistRes.rows) {
    const rawSharedCover = String(row.shared_cover_image_meta || '');
    if (rawSharedCover) sharedPlaceCoverMap.set(String(row.place_id), rawSharedCover);
  }

  const myPlaceVisits: Record<string, PlaceVisitEntry> = {};
  for (const row of visitsRes.rows) {
    const pid = String(row.place_id || '');
    if (!pid) continue;
    myPlaceVisits[pid] = {
      count: Math.max(1, Number(row.visit_count || 1)),
      lastVisitedAt: Number(row.last_visited_at || 0),
    };
  }

  return {
    myWishlistPlaces: wishlistRes.rows.map((row) =>
      rowToWishlistPlace(row, { externalizeImages: true, sharedPlaceCoverMap })
    ),
    myFavoritePlaceIds: favRes.rows.map((r) => String(r.place_id)),
    myReviewedPlaceIds: reviewedRes.rows.map((r) => String(r.place_id)),
    myLikedReviewKeys: likesRes.rows.map((r) => `${String(r.place_id)}:${String(r.review_id)}`),
    myPlaceVisits,
    isAdmin: Boolean(isAdmin),
  };
}

export async function getBootstrapData(
  userId?: string | null,
  isAdmin = false
): Promise<BootstrapPayload> {
  const client = await ensureTursoSchema();
  await ensureLegacyOwnerUidsConsolidated(client);

  const placesStmt = {
    sql: `SELECT ${PUBLIC_PLACE_LIGHT_COLUMNS}
          FROM places p
          ORDER BY p.created_at DESC, p.updated_at DESC`,
    args: [] as Array<string | number | null>,
  };

  if (!userId) {
    const res = await client.execute(placesStmt);
    return {
      places: res.rows.map((row) => rowToPlace(row, undefined, { externalizeImages: true })),
      myWishlistPlaces: [],
      myFavoritePlaceIds: [],
      myReviewedPlaceIds: [],
      myLikedReviewKeys: [],
      myPlaceVisits: {},
      isAdmin: false,
    };
  }

  const [placesRes, wishlistRes, favRes, reviewedRes, likesRes, visitsRes] = await client.batch(
    [
      placesStmt,
      {
        sql: `SELECT w.user_id, w.place_id, w.owner_id, w.author_name, w.name, w.category, w.category_owner_id,
                     w.cuisine_type, w.cuisine_types_json, w.cuisine_owner_id,
                     w.location_area, w.location_area_owner_id, w.lat, w.lng,
                     w.maps_url, w.maps_url_owner_id, w.promo_url, w.promo_url_owner_id,
                     w.promo_links_json, w.phone, w.phone_owner_id, w.extra_info, w.cover_image_owner_id,
                     w.latest_comment, w.has_instagram, w.created_at, w.updated_at,
                     CASE
                       WHEN w.cover_image = '' THEN ''
                       WHEN sp.cover_image_hash != '' AND w.cover_image_hash = sp.cover_image_hash THEN w.cover_image_hash
                       ELSE w.cover_image
                     END AS cover_image_meta
              FROM user_wishlist w
              LEFT JOIN places sp ON sp.id = w.place_id
              WHERE w.user_id = ?
              ORDER BY w.created_at DESC, w.updated_at DESC`,
        args: [userId],
      },
      {
        sql: `SELECT place_id FROM place_favorites WHERE user_id = ?`,
        args: [userId],
      },
      {
        sql: `SELECT DISTINCT place_id FROM reviews WHERE owner_id = ?`,
        args: [userId],
      },
      {
        sql: `SELECT place_id, review_id FROM review_likes WHERE user_id = ?`,
        args: [userId],
      },
      {
        sql: `SELECT place_id, visit_count, last_visited_at FROM place_visits WHERE user_id = ?`,
        args: [userId],
      },
    ],
    'read'
  );

  const sharedPlaceCoverMap = new Map<string, string>();
  for (const row of placesRes.rows) {
    const rawCover = String(row.cover_image_meta ?? row.cover_image ?? '');
    if (rawCover) sharedPlaceCoverMap.set(String(row.id), rawCover);
  }

  const myPlaceVisits: Record<string, PlaceVisitEntry> = {};
  for (const row of visitsRes.rows) {
    const pid = String(row.place_id || '');
    if (!pid) continue;
    myPlaceVisits[pid] = {
      count: Math.max(1, Number(row.visit_count || 1)),
      lastVisitedAt: Number(row.last_visited_at || 0),
    };
  }

  return {
    places: placesRes.rows.map((row) => rowToPlace(row, undefined, { externalizeImages: true })),
    myWishlistPlaces: wishlistRes.rows.map((row) =>
      rowToWishlistPlace(row, { externalizeImages: true, sharedPlaceCoverMap })
    ),
    myFavoritePlaceIds: favRes.rows.map((r) => String(r.place_id)),
    myReviewedPlaceIds: reviewedRes.rows.map((r) => String(r.place_id)),
    myLikedReviewKeys: likesRes.rows.map((r) => `${String(r.place_id)}:${String(r.review_id)}`),
    myPlaceVisits,
    isAdmin: Boolean(isAdmin),
  };
}

export async function getPlaceReviews(placeIdRaw: string): Promise<ReviewDto[]> {
  const placeId = assertValidDocId(placeIdRaw, 'mekân');
  const client = await ensureTursoSchema();
  const res = await client.execute({
    sql: `SELECT id, place_id, owner_id, author_name, rating, price_rating, comment,
                 receipt_note, social_url, social_urls_json, like_count, created_at, updated_at,
                 CASE
                   WHEN photos_json = '[]' OR photos_json = '' THEN '[]'
                   WHEN photos_hashes_json != '' THEN photos_hashes_json
                   ELSE photos_json
                 END AS photos_meta_json,
                 CASE
                   WHEN receipt_image = '' THEN ''
                   WHEN receipt_image_hash != '' THEN receipt_image_hash
                   ELSE receipt_image
                 END AS receipt_image_meta
          FROM reviews
          WHERE place_id = ?
          ORDER BY created_at DESC`,
    args: [placeId],
  });
  return res.rows.map((row) => rowToReview(row, { externalizeImages: true }));
}

export interface CreatePlacePayload {
  name?: unknown;
  category?: unknown;
  visitStatus?: unknown;
  cuisineType?: unknown;
  cuisineTypes?: unknown;
  locationArea?: unknown;
  lat?: unknown;
  lng?: unknown;
  mapsUrl?: unknown;
  promoUrl?: unknown;
  phone?: unknown;
  extraInfo?: unknown;
  initialRating?: unknown;
  initialPriceRating?: unknown;
  initialComment?: unknown;
  photos?: unknown;
  receiptImage?: unknown;
  receiptNote?: unknown;
  initialSocialUrl?: unknown;
  initialSocialUrls?: unknown;
  isFavorite?: unknown;
}

export async function createPlace(
  userId: string,
  authorName: string,
  input: CreatePlacePayload
): Promise<{ placeId: string; place: PlaceDto }> {
  const client = await ensureTursoSchema();
  const placeId = generateServerId();
  const now = Date.now();
  const visitStatus: 'visited' | 'wishlist' | 'catalog' =
    input.visitStatus === 'wishlist'
      ? 'wishlist'
      : input.visitStatus === 'catalog'
        ? 'catalog'
        : 'visited';

  const cleanName = normalizeName(input.name);
  const cleanCategory = normalizeCategory(input.category);
  const { cuisineTypes, cuisineType } = normalizeCuisineTags(input.cuisineTypes, input.cuisineType);
  const cleanArea =
    typeof input.locationArea === 'string'
      ? input.locationArea.trim().slice(0, SERVER_LIMITS.LOCATION_AREA_MAX)
      : '';
  const cleanLat = normalizeCoord(input.lat, -90, 90);
  const cleanLng = normalizeCoord(input.lng, -180, 180);
  const cleanMapsUrl = normalizeSafeUrl(input.mapsUrl, SERVER_LIMITS.MAPS_URL_MAX);
  const mapsUrlOwnerId = cleanMapsUrl ? userId : '';
  const cleanPromoUrl = normalizeSafeUrl(input.promoUrl, SERVER_LIMITS.PROMO_URL_MAX);
  const promoUrlOwnerId = cleanPromoUrl ? userId : '';
  const promoLinks: PromoLinkDto[] = cleanPromoUrl
    ? [
        {
          id: generateServerId(),
          url: cleanPromoUrl,
          ownerId: userId,
          authorName,
          createdAt: now,
        },
      ]
    : [];
  const promoLinksJson = JSON.stringify(promoLinks);
  const cleanPhone = normalizePhone(input.phone);
  const phoneOwnerId = cleanPhone ? userId : '';
  const cleanExtraInfo =
    typeof input.extraInfo === 'string'
      ? input.extraInfo.trim().slice(0, SERVER_LIMITS.EXTRA_INFO_MAX)
      : '';
  const cleanPhotos = normalizePersistedPhotoList(input.photos);
  const coverImage = cleanPhotos[0] || '';
  const coverImageHash = computeStoredImageMeta(coverImage);
  const coverImageOwnerId = coverImage ? userId : '';
  const cleanCommentRaw =
    typeof input.initialComment === 'string'
      ? input.initialComment.trim().slice(0, SERVER_LIMITS.COMMENT_MAX)
      : '';

  if (visitStatus === 'wishlist' || visitStatus === 'catalog') {
    const hasInstagram = promoLinks.some((item) => isInstagramUrl(item.url)) ? 1 : 0;
    const categoryOwnerId = cleanCategory ? userId : '';
    const cuisineOwnerId = cuisineTypes.length > 0 ? userId : '';
    const locationAreaOwnerId = cleanArea ? userId : '';
    const statements = [
      {
        sql: `INSERT INTO places (
                id, owner_id, author_name, name, category, category_owner_id, visit_status,
                cuisine_type, cuisine_types_json, cuisine_owner_id, location_area, location_area_owner_id, lat, lng,
                maps_url, maps_url_owner_id, promo_url, promo_url_owner_id, promo_links_json,
                phone, phone_owner_id,
                extra_info, cover_image, cover_image_hash, cover_image_owner_id, latest_comment,
                avg_rating, review_count, rating_sum, avg_price_rating,
                price_rating_count, price_rating_sum, visitor_count,
                has_receipt, has_instagram, like_count, created_at, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0, 0, 0, 0, 0, ?, 0, ?, ?)`,
        args: [
          placeId,
          userId,
          authorName,
          cleanName,
          cleanCategory,
          categoryOwnerId,
          visitStatus,
          cuisineType,
          JSON.stringify(cuisineTypes),
          cuisineOwnerId,
          cleanArea,
          locationAreaOwnerId,
          cleanLat,
          cleanLng,
          cleanMapsUrl,
          mapsUrlOwnerId,
          cleanPromoUrl,
          promoUrlOwnerId,
          promoLinksJson,
          cleanPhone,
          phoneOwnerId,
          cleanExtraInfo,
          coverImage,
          coverImageHash,
          coverImageOwnerId,
          cleanCommentRaw,
          hasInstagram,
          now,
          now,
        ],
      },
    ];

    if (visitStatus === 'wishlist') {
      statements.push({
        sql: `INSERT INTO user_wishlist (
                user_id, place_id, owner_id, author_name, name, category, category_owner_id,
                cuisine_type, cuisine_types_json, cuisine_owner_id, location_area, location_area_owner_id, lat, lng,
                maps_url, maps_url_owner_id, promo_url, promo_url_owner_id, promo_links_json,
                phone, phone_owner_id,
                extra_info, cover_image, cover_image_hash, cover_image_owner_id, latest_comment,
                has_instagram, created_at, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        args: [
          userId,
          placeId,
          userId,
          authorName,
          cleanName,
          cleanCategory,
          categoryOwnerId,
          cuisineType,
          JSON.stringify(cuisineTypes),
          cuisineOwnerId,
          cleanArea,
          locationAreaOwnerId,
          cleanLat,
          cleanLng,
          cleanMapsUrl,
          mapsUrlOwnerId,
          cleanPromoUrl,
          promoUrlOwnerId,
          promoLinksJson,
          cleanPhone,
          phoneOwnerId,
          cleanExtraInfo,
          coverImage,
          coverImageHash,
          coverImageOwnerId,
          cleanCommentRaw,
          hasInstagram,
          now,
          now,
        ],
      });
    }

    await client.batch(statements, 'write');

    const place: PlaceDto = {
      id: placeId,
      ownerId: userId,
      authorName,
      name: cleanName,
      category: cleanCategory,
      categoryOwnerId,
      visitStatus,
      cuisineType,
      cuisineTypes,
      cuisineOwnerId,
      locationArea: cleanArea,
      locationAreaOwnerId,
      lat: cleanLat,
      lng: cleanLng,
      mapsUrl: cleanMapsUrl,
      mapsUrlOwnerId,
      promoUrl: cleanPromoUrl,
      promoUrlOwnerId,
      promoLinks,
      phone: cleanPhone,
      phoneOwnerId,
      extraInfo: cleanExtraInfo,
      coverImage,
      coverImageOwnerId,
      latestComment: cleanCommentRaw,
      avgRating: 0,
      reviewCount: 0,
      ratingSum: 0,
      avgPriceRating: 0,
      priceRatingCount: 0,
      priceRatingSum: 0,
      visitorCount: 0,
      hiddenByCount: 0,
      hasReceipt: false,
      hasInstagramLink: Boolean(hasInstagram),
      likeCount: 0,
      favoriteCount: 0,
      createdAt: now,
      updatedAt: now,
    };

    return { placeId, place: externalizePlaceDto(place) };
  }

  const reviewId = generateServerId();
  const rating = normalizeRating(input.initialRating, 5);
  const priceRating = normalizeOptionalRating(input.initialPriceRating);
  const finalComment =
    cleanCommentRaw.length >= SERVER_LIMITS.COMMENT_MIN ? cleanCommentRaw : 'Ziyaret notu';
  const cleanReceiptImage = normalizePersistedImageUrl(input.receiptImage, 'adisyon fotoğrafı');
  const cleanReceiptNote =
    typeof input.receiptNote === 'string'
      ? input.receiptNote.trim().slice(0, SERVER_LIMITS.RECEIPT_NOTE_MAX)
      : '';
  const initialSocialUrlsRaw = parseReviewSocialUrlsInput(
    input.initialSocialUrls,
    input.initialSocialUrl
  );
  const cardPromoKey = cleanPromoUrl ? normalizeLinkDedupeKey(cleanPromoUrl) : '';
  const cleanInitialSocialUrls = initialSocialUrlsRaw.filter(
    (u) => !cardPromoKey || normalizeLinkDedupeKey(u) !== cardPromoKey
  );
  const cleanInitialSocialUrl = cleanInitialSocialUrls[0] || '';
  const commentUrls = extractAllUrlsFromText(finalComment);
  const hasReceipt = Boolean(cleanReceiptImage || cleanReceiptNote) ? 1 : 0;
  const hasInstagram =
    promoLinks.some((item) => isInstagramUrl(item.url)) ||
    cleanInitialSocialUrls.some((u) => isInstagramUrl(u)) ||
    commentUrls.some((u) => isInstagramUrl(u))
      ? 1
      : 0;
  const wantFavorite = input.isFavorite === true;

  const photosHashesJson = computeStoredPhotoListMeta(cleanPhotos);
  const receiptImageHash = computeStoredImageMeta(cleanReceiptImage);
  const categoryOwnerId = cleanCategory ? userId : '';
  const cuisineOwnerId = cuisineTypes.length > 0 ? userId : '';
  const locationAreaOwnerId = cleanArea ? userId : '';
  const statements = [
    {
      sql: `INSERT INTO places (
              id, owner_id, author_name, name, category, category_owner_id, visit_status,
              cuisine_type, cuisine_types_json, cuisine_owner_id, location_area, location_area_owner_id, lat, lng,
              maps_url, maps_url_owner_id, promo_url, promo_url_owner_id, promo_links_json,
              phone, phone_owner_id,
              extra_info, cover_image, cover_image_hash, cover_image_owner_id, latest_comment,
              avg_rating, review_count, rating_sum, avg_price_rating,
              price_rating_count, price_rating_sum, visitor_count,
              has_receipt, has_instagram, like_count, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, 'visited', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, 1, ?, ?, 0, ?, ?)`,
      args: [
        placeId,
        userId,
        authorName,
        cleanName,
        cleanCategory,
        categoryOwnerId,
        cuisineType,
        JSON.stringify(cuisineTypes),
        cuisineOwnerId,
        cleanArea,
        locationAreaOwnerId,
        cleanLat,
        cleanLng,
        cleanMapsUrl,
        mapsUrlOwnerId,
        cleanPromoUrl,
        promoUrlOwnerId,
        promoLinksJson,
        cleanPhone,
        phoneOwnerId,
        cleanExtraInfo,
        coverImage,
        coverImageHash,
        coverImageOwnerId,
        finalComment,
        rating,
        rating,
        priceRating ?? 0,
        priceRating ? 1 : 0,
        priceRating ?? 0,
        hasReceipt,
        hasInstagram,
        now,
        now,
      ],
    },
    {
      sql: `INSERT INTO reviews (
              id, place_id, owner_id, author_name, rating, price_rating,
              comment, photos_json, photos_hashes_json, receipt_image, receipt_image_hash, receipt_note, social_url, social_urls_json, like_count,
              created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
      args: [
        reviewId,
        placeId,
        userId,
        authorName,
        rating,
        priceRating ?? null,
        finalComment,
        JSON.stringify(cleanPhotos),
        photosHashesJson,
        cleanReceiptImage,
        receiptImageHash,
        cleanReceiptNote,
        cleanInitialSocialUrl,
        JSON.stringify(cleanInitialSocialUrls),
        now,
        now,
      ],
    },
  ];

  if (wantFavorite) {
    statements.push({
      sql: `INSERT OR IGNORE INTO place_favorites (place_id, user_id, created_at) VALUES (?, ?, ?)`,
      args: [placeId, userId, now],
    });
  }

  await client.batch(statements, 'write');

  const place: PlaceDto = {
    id: placeId,
    ownerId: userId,
    authorName,
    name: cleanName,
    category: cleanCategory,
    categoryOwnerId,
    visitStatus: 'visited',
    cuisineType,
    cuisineTypes,
    cuisineOwnerId,
    locationArea: cleanArea,
    locationAreaOwnerId,
    lat: cleanLat,
    lng: cleanLng,
    mapsUrl: cleanMapsUrl,
    mapsUrlOwnerId,
    promoUrl: cleanPromoUrl,
    promoUrlOwnerId,
    promoLinks,
    phone: cleanPhone,
    phoneOwnerId,
    extraInfo: cleanExtraInfo,
    coverImage,
    coverImageOwnerId,
    latestComment: finalComment,
    avgRating: rating,
    reviewCount: 1,
    ratingSum: rating,
    avgPriceRating: priceRating ?? 0,
    priceRatingCount: priceRating ? 1 : 0,
    priceRatingSum: priceRating ?? 0,
    visitorCount: 1,
    hiddenByCount: 0,
    hasReceipt: Boolean(hasReceipt),
    hasInstagramLink: Boolean(hasInstagram),
    likeCount: 0,
    favoriteCount: wantFavorite ? 1 : 0,
    createdAt: now,
    updatedAt: now,
  };

  return { placeId, place: externalizePlaceDto(place) };
}

async function mergePlacesAsAdmin(
  client: Client,
  adminUid: string,
  adminName: string,
  sourcePlaceId: string,
  targetPlaceId: string,
  now = Date.now()
): Promise<{ targetPlace: PlaceDto | null; sourcePlaceId: string }> {
  if (sourcePlaceId === targetPlaceId) {
    throw new HttpError(400, 'Aynı mekân kendisiyle birleştirilemez.');
  }

  const [sourceRes, targetRes, sourceReviewsRes, targetReviewsRes, sourceWishRes] =
    await client.batch(
      [
        { sql: `SELECT * FROM places WHERE id = ?`, args: [sourcePlaceId] },
        { sql: `SELECT * FROM places WHERE id = ?`, args: [targetPlaceId] },
        { sql: `SELECT * FROM reviews WHERE place_id = ?`, args: [sourcePlaceId] },
        { sql: `SELECT id, owner_id FROM reviews WHERE place_id = ?`, args: [targetPlaceId] },
        { sql: `SELECT user_id FROM user_wishlist WHERE place_id = ?`, args: [sourcePlaceId] },
      ],
      'read'
    );

  const sourceRow = sourceRes.rows[0];
  const targetRow = targetRes.rows[0];
  if (!sourceRow) {
    throw new HttpError(404, 'Birleştirilecek kaynak mekân bulunamadı.');
  }
  if (!targetRow) {
    throw new HttpError(404, 'Hedef mekân bulunamadı.');
  }

  const targetOwnerId = String(targetRow.owner_id || '');
  const sourceOwnerId = String(sourceRow.owner_id || '');
  const targetAuthorName = String(targetRow.author_name || 'Kullanıcı');
  const sourceAuthorName = String(sourceRow.author_name || 'Kullanıcı');

  const targetCuisineRaw = parseJsonStringArray(targetRow.cuisine_types_json);
  const sourceCuisineRaw = parseJsonStringArray(sourceRow.cuisine_types_json);
  const targetNormalizedCuisines = normalizeCuisineTags(targetCuisineRaw, targetRow.cuisine_type).cuisineTypes;
  const sourceNormalizedCuisines = normalizeCuisineTags(sourceCuisineRaw, sourceRow.cuisine_type).cuisineTypes;
  const { cuisineTypes: mergedCuisines, cuisineType: mergedCuisineSummary } = normalizeCuisineTags(
    [...targetNormalizedCuisines, ...sourceNormalizedCuisines],
    undefined
  );
  const nextCuisineOwnerId =
    targetNormalizedCuisines.length > 0
      ? String(targetRow.cuisine_owner_id || targetOwnerId || '')
      : sourceNormalizedCuisines.length > 0
        ? String(sourceRow.cuisine_owner_id || sourceOwnerId || '')
        : '';

  const targetLinks = normalizePromoLinks(
    targetRow.promo_links_json,
    targetRow.promo_url,
    targetRow.promo_url_owner_id,
    targetOwnerId,
    targetAuthorName,
    Number(targetRow.created_at || now)
  );
  const sourceLinks = normalizePromoLinks(
    sourceRow.promo_links_json,
    sourceRow.promo_url,
    sourceRow.promo_url_owner_id,
    sourceOwnerId,
    sourceAuthorName,
    Number(sourceRow.created_at || now)
  );

  const mergedLinks: PromoLinkDto[] = [];
  const seenLinkKeys = new Set<string>();
  const seenLinkIds = new Set<string>();
  for (const item of [...targetLinks, ...sourceLinks]) {
    const key = normalizePromoUrlKey(item.url);
    if (!key || seenLinkKeys.has(key)) continue;
    seenLinkKeys.add(key);
    let nextId = item.id;
    while (seenLinkIds.has(nextId)) {
      nextId = generateServerId();
    }
    seenLinkIds.add(nextId);
    mergedLinks.push({ ...item, id: nextId });
    if (mergedLinks.length >= SERVER_LIMITS.MAX_PROMO_LINKS) break;
  }

  const nextPrimaryPromoUrl = mergedLinks[0]?.url || '';
  const nextPrimaryPromoOwnerId = mergedLinks[0]?.ownerId || '';
  const nextPromoLinksJson = JSON.stringify(mergedLinks);

  const targetArea = String(targetRow.location_area || '').trim();
  const sourceArea = String(sourceRow.location_area || '').trim();
  const nextArea = targetArea || sourceArea;
  const nextAreaOwnerId = targetArea
    ? String(targetRow.location_area_owner_id || targetOwnerId || '')
    : sourceArea
      ? String(sourceRow.location_area_owner_id || sourceOwnerId || '')
      : '';

  const targetLat = typeof targetRow.lat === 'number' && Number.isFinite(targetRow.lat) ? targetRow.lat : null;
  const targetLng = typeof targetRow.lng === 'number' && Number.isFinite(targetRow.lng) ? targetRow.lng : null;
  const sourceLat = typeof sourceRow.lat === 'number' && Number.isFinite(sourceRow.lat) ? sourceRow.lat : null;
  const sourceLng = typeof sourceRow.lng === 'number' && Number.isFinite(sourceRow.lng) ? sourceRow.lng : null;
  const nextLat = targetLat !== null && targetLng !== null ? targetLat : sourceLat;
  const nextLng = targetLat !== null && targetLng !== null ? targetLng : sourceLng;

  const targetMapsUrl = String(targetRow.maps_url || '').trim();
  const sourceMapsUrl = String(sourceRow.maps_url || '').trim();
  const nextMapsUrl = targetMapsUrl || sourceMapsUrl;
  const nextMapsUrlOwnerId = targetMapsUrl
    ? String(targetRow.maps_url_owner_id || targetOwnerId || '')
    : sourceMapsUrl
      ? String(sourceRow.maps_url_owner_id || sourceOwnerId || '')
      : '';

  const targetCover = String(targetRow.cover_image || '').trim();
  const sourceCover = String(sourceRow.cover_image || '').trim();
  const nextCover = targetCover || sourceCover;
  const nextCoverOwnerId = targetCover
    ? String(targetRow.cover_image_owner_id || targetOwnerId || '')
    : sourceCover
      ? String(sourceRow.cover_image_owner_id || sourceOwnerId || '')
      : '';

  const targetExtraInfo = String(targetRow.extra_info || '').trim();
  const sourceExtraInfo = String(sourceRow.extra_info || '').trim();
  const nextExtraInfo = targetExtraInfo || sourceExtraInfo;

  const reviewedUserIdsAfterMerge = new Set<string>();
  for (const r of targetReviewsRes.rows) {
    if (r.owner_id) reviewedUserIdsAfterMerge.add(String(r.owner_id));
  }
  for (const r of sourceReviewsRes.rows) {
    if (r.owner_id) reviewedUserIdsAfterMerge.add(String(r.owner_id));
  }

  const nextCoverHash = computeStoredImageMeta(nextCover);
  const statements = [
    {
      sql: `UPDATE reviews SET place_id = ? WHERE place_id = ?`,
      args: [targetPlaceId, sourcePlaceId],
    },
    {
      sql: `UPDATE review_likes SET place_id = ? WHERE place_id = ?`,
      args: [targetPlaceId, sourcePlaceId],
    },
    {
      sql: `INSERT OR IGNORE INTO place_favorites (place_id, user_id, created_at)
            SELECT ?, user_id, created_at FROM place_favorites WHERE place_id = ?`,
      args: [targetPlaceId, sourcePlaceId],
    },
    {
      sql: `DELETE FROM place_favorites WHERE place_id = ?`,
      args: [sourcePlaceId],
    },
    {
      sql: `INSERT OR IGNORE INTO place_visits (place_id, user_id, visit_count, last_visited_at, created_at, updated_at)
            SELECT ?, user_id, visit_count, last_visited_at, created_at, updated_at
            FROM place_visits
            WHERE place_id = ?`,
      args: [targetPlaceId, sourcePlaceId],
    },
    {
      sql: `DELETE FROM place_visits WHERE place_id = ?`,
      args: [sourcePlaceId],
    },
    {
      sql: `DELETE FROM user_wishlist
            WHERE place_id = ?
              AND user_id IN (SELECT user_id FROM user_wishlist WHERE place_id = ?)`,
      args: [sourcePlaceId, targetPlaceId],
    },
    {
      sql: `UPDATE user_wishlist SET place_id = ? WHERE place_id = ?`,
      args: [targetPlaceId, sourcePlaceId],
    },
    {
      sql: `UPDATE places
            SET cuisine_type = ?,
                cuisine_types_json = ?,
                cuisine_owner_id = ?,
                location_area = ?,
                location_area_owner_id = ?,
                lat = ?,
                lng = ?,
                maps_url = ?,
                maps_url_owner_id = ?,
                promo_url = ?,
                promo_url_owner_id = ?,
                promo_links_json = ?,
                extra_info = ?,
                cover_image = ?,
                cover_image_hash = ?,
                cover_image_owner_id = ?,
                updated_at = ?
            WHERE id = ?`,
      args: [
        mergedCuisineSummary,
        JSON.stringify(mergedCuisines),
        nextCuisineOwnerId,
        nextArea,
        nextAreaOwnerId,
        nextLat,
        nextLng,
        nextMapsUrl,
        nextMapsUrlOwnerId,
        nextPrimaryPromoUrl,
        nextPrimaryPromoOwnerId,
        nextPromoLinksJson,
        nextExtraInfo,
        nextCover,
        nextCoverHash,
        nextCoverOwnerId,
        now,
        targetPlaceId,
      ],
    },
    {
      sql: `UPDATE user_wishlist
            SET cuisine_type = ?,
                cuisine_types_json = ?,
                cuisine_owner_id = ?,
                location_area = ?,
                location_area_owner_id = ?,
                lat = ?,
                lng = ?,
                maps_url = ?,
                maps_url_owner_id = ?,
                promo_url = ?,
                promo_url_owner_id = ?,
                promo_links_json = ?,
                extra_info = ?,
                cover_image = ?,
                cover_image_hash = ?,
                cover_image_owner_id = ?,
                updated_at = ?
            WHERE place_id = ?`,
      args: [
        mergedCuisineSummary,
        JSON.stringify(mergedCuisines),
        nextCuisineOwnerId,
        nextArea,
        nextAreaOwnerId,
        nextLat,
        nextLng,
        nextMapsUrl,
        nextMapsUrlOwnerId,
        nextPrimaryPromoUrl,
        nextPrimaryPromoOwnerId,
        nextPromoLinksJson,
        nextExtraInfo,
        nextCover,
        nextCoverHash,
        nextCoverOwnerId,
        now,
        targetPlaceId,
      ],
    },
    {
      sql: `DELETE FROM places WHERE id = ?`,
      args: [sourcePlaceId],
    },
  ];

  for (const wishUser of sourceWishRes.rows) {
    const uid = String(wishUser.user_id || '');
    if (uid && reviewedUserIdsAfterMerge.has(uid)) {
      statements.push({
        sql: `DELETE FROM user_wishlist WHERE user_id = ? AND place_id = ?`,
        args: [uid, targetPlaceId],
      });
    }
  }

  await client.batch(statements, 'write');

  const targetPlace = await recomputePlaceAggregates(client, targetPlaceId, now);
  if (sourceCover && targetCover && sourceCover !== targetCover) {
    await cleanupUnreferencedBlobs(client, [sourceCover]);
  }
  await recordAdminAuditLog(client, {
    adminUid,
    adminName,
    action: 'admin_merge_places',
    targetType: 'place',
    targetId: targetPlaceId,
    details: {
      sourcePlaceId,
      sourceName: String(sourceRow.name || ''),
      targetPlaceId,
      targetName: String(targetRow.name || ''),
      movedReviewsCount: sourceReviewsRes.rows.length,
    },
    createdAt: now,
  });

  return { targetPlace, sourcePlaceId };
}

export async function updatePlace(
  userId: string,
  payload: Record<string, unknown>,
  authorName = 'Kullanıcı',
  isAdmin = false
): Promise<Record<string, unknown> | void> {
  const client = await ensureTursoSchema();
  await ensureLegacyOwnerUidsConsolidated(client);
  const mode = typeof payload.mode === 'string' ? payload.mode : '';
  const now = Date.now();

  if (mode === 'reviewSuggestion') {
    if (!isAdmin) {
      throw new HttpError(403, 'Düzenleme önerilerini yalnızca admin onaylayabilir veya reddedebilir.');
    }
    return reviewEditSuggestion(client, userId, authorName, payload, now);
  }

  const placeId = assertValidDocId(payload.placeId, 'mekân');
  const isWishlist = payload.isWishlist === true;

  if (mode === 'suggestEdit') {
    return submitEditSuggestion(client, userId, authorName, placeId, payload, now);
  }

  if (mode === 'merge') {
    if (!isAdmin) {
      throw new HttpError(403, 'Çift kayıtları birleştirme işlemi yalnızca admin tarafından yapılabilir.');
    }
    const targetPlaceId = assertValidDocId(payload.targetPlaceId, 'hedef mekân');
    return mergePlacesAsAdmin(client, userId, authorName, placeId, targetPlaceId, now);
  }

  const [placeRes, wishRes] = await client.batch(
    [
      { sql: `SELECT * FROM places WHERE id = ?`, args: [placeId] },
      { sql: `SELECT * FROM user_wishlist WHERE user_id = ? AND place_id = ?`, args: [userId, placeId] },
    ],
    'read'
  );
  const placeRow = placeRes.rows[0];
  const wishRow = wishRes.rows[0];

  if (!placeRow && !wishRow) {
    throw new HttpError(404, 'Mekân kaydı bulunamadı.');
  }

  const canWriteShared = Boolean(placeRow);
  const sourcePlaceRow = placeRow ?? wishRow;
  const placeOwnerId = String(sourcePlaceRow?.owner_id || wishRow?.user_id || '');
  const placeAuthorName = String(sourcePlaceRow?.author_name || 'Kullanıcı');

  if (mode === 'coverImage') {
    if (typeof payload.coverImage !== 'string') {
      throw new HttpError(400, 'Geçersiz fotoğraf verisi.');
    }

    const rawCover = payload.coverImage.trim();
    const cleanCoverImage = rawCover
      ? await resolveIncomingImageFromDb(rawCover, client, 'kapak fotoğrafı')
      : '';
    if (rawCover && !cleanCoverImage) {
      throw new HttpError(400, 'Fotoğraf bağlantısı geçersiz.');
    }

    const revPhotosRes = await client.execute({
      sql: `SELECT owner_id, photos_json FROM reviews WHERE place_id = ?`,
      args: [placeId],
    });
    const firstReviewWithPhoto = revPhotosRes.rows.find(
      (r) => normalizePhotoList(parseJsonStringArray(r.photos_json)).length > 0
    );
    const hasReviewPhoto = Boolean(firstReviewWithPhoto);

    const existingCover = String(placeRow?.cover_image ?? wishRow?.cover_image ?? '').trim();
    const prevWishCover = String(wishRow?.cover_image || '').trim();
    const hasExistingPhoto = Boolean(existingCover) || hasReviewPhoto;
    const existingCoverOwnerId = existingCover
      ? String(
          placeRow?.cover_image_owner_id ||
            wishRow?.cover_image_owner_id ||
            placeRow?.owner_id ||
            wishRow?.owner_id ||
            ''
        )
      : firstReviewWithPhoto
        ? String(firstReviewWithPhoto.owner_id || '')
        : '';

    if (!hasExistingPhoto) {
      if (!cleanCoverImage) {
        throw new HttpError(400, 'Lütfen eklemek için bir fotoğraf seçin.');
      }
    } else if (!isAdmin && (!existingCover || existingCoverOwnerId !== userId)) {
      throw new HttpError(
        403,
        'Başkası tarafından eklenmiş fotoğrafı silemez veya güncelleyemezsiniz.'
      );
    }

    let extraWishlistCovers: string[] = [];
    if (isBlobStorageConfigured() && isAdmin && placeRow && hasExistingPhoto) {
      const wishCoversRes = await client.execute({
        sql: `SELECT cover_image FROM user_wishlist WHERE place_id = ? AND cover_image != ''`,
        args: [placeId],
      });
      extraWishlistCovers = wishCoversRes.rows.map((r) => String(r.cover_image || '').trim());
    }

    const isAdminOverride = isAdmin && hasExistingPhoto && existingCoverOwnerId !== userId;
    const nextCoverOwnerId = cleanCoverImage
      ? isAdminOverride
        ? existingCoverOwnerId || placeOwnerId || userId
        : userId
      : '';
    const nextCoverHash = computeStoredImageMeta(cleanCoverImage);
    const statements = [];
    if (placeRow) {
      statements.push({
        sql: `UPDATE places SET cover_image = ?, cover_image_hash = ?, cover_image_owner_id = ?, updated_at = ? WHERE id = ?`,
        args: [cleanCoverImage, nextCoverHash, nextCoverOwnerId, now, placeId],
      });
    }
    if (!hasExistingPhoto) {
      statements.push({
        sql: `UPDATE user_wishlist SET cover_image = ?, cover_image_hash = ?, cover_image_owner_id = ?, updated_at = ? WHERE place_id = ? AND cover_image = ''`,
        args: [cleanCoverImage, nextCoverHash, nextCoverOwnerId, now, placeId],
      });
    } else if (isAdmin && placeRow) {
      statements.push({
        sql: `UPDATE user_wishlist SET cover_image = ?, cover_image_hash = ?, cover_image_owner_id = ?, updated_at = ? WHERE place_id = ?`,
        args: [cleanCoverImage, nextCoverHash, nextCoverOwnerId, now, placeId],
      });
    } else if (wishRow) {
      statements.push({
        sql: `UPDATE user_wishlist SET cover_image = ?, cover_image_hash = ?, cover_image_owner_id = ?, updated_at = ? WHERE user_id = ? AND place_id = ?`,
        args: [cleanCoverImage, nextCoverHash, nextCoverOwnerId, now, userId, placeId],
      });
    }
    if (statements.length > 0) await client.batch(statements, 'write');

    const replacedCovers = [existingCover, prevWishCover, ...extraWishlistCovers].filter(
      (url) => url && !isSameStoredImageUrl(url, cleanCoverImage)
    );
    if (replacedCovers.length > 0) {
      await cleanupUnreferencedBlobs(client, replacedCovers);
    }

    if (isAdminOverride) {
      await recordAdminAuditLog(client, {
        adminUid: userId,
        adminName: authorName,
        action: cleanCoverImage ? 'admin_update_cover_image' : 'admin_delete_cover_image',
        targetType: 'place',
        targetId: placeId,
        details: { originalOwnerId: existingCoverOwnerId },
        createdAt: now,
      });
    }
    return {
      coverImage: placeRow
        ? externalizeImageUrl('place', placeId, cleanCoverImage)
        : cleanCoverImage,
      coverImageOwnerId: nextCoverOwnerId,
    };
  }

  if (mode === 'mapsUrl') {
    const rawMapsInput = typeof payload.mapsUrl === 'string' ? payload.mapsUrl.trim() : '';
    const cleanMapsUrl = normalizeSafeUrl(rawMapsInput, SERVER_LIMITS.MAPS_URL_MAX);
    if (rawMapsInput && !cleanMapsUrl) {
      throw new HttpError(400, 'Geçerli bir Google Haritalar bağlantısı girin.');
    }

    const existingMapsUrl = String(placeRow?.maps_url ?? wishRow?.maps_url ?? '').trim();
    const existingMapsOwnerId = existingMapsUrl
      ? String(
          placeRow?.maps_url_owner_id ||
            wishRow?.maps_url_owner_id ||
            placeRow?.owner_id ||
            wishRow?.owner_id ||
            ''
        )
      : '';

    if (!existingMapsUrl) {
      if (!cleanMapsUrl) {
        throw new HttpError(400, 'Lütfen eklemek için geçerli bir Google Haritalar linki girin.');
      }
    } else if (!isAdmin && existingMapsOwnerId !== userId) {
      throw new HttpError(
        403,
        'Başkası tarafından eklenmiş Google Haritalar linkini güncelleyemez veya silemezsiniz.'
      );
    }

    const isAdminOverride = isAdmin && Boolean(existingMapsUrl) && existingMapsOwnerId !== userId;
    const nextMapsOwnerId = cleanMapsUrl
      ? isAdminOverride
        ? existingMapsOwnerId || placeOwnerId || userId
        : userId
      : '';
    const statements = [];
    if (canWriteShared) {
      statements.push({
        sql: `UPDATE places SET maps_url = ?, maps_url_owner_id = ?, updated_at = ? WHERE id = ?`,
        args: [cleanMapsUrl, nextMapsOwnerId, now, placeId],
      });
    }
    if (!existingMapsUrl) {
      statements.push({
        sql: `UPDATE user_wishlist SET maps_url = ?, maps_url_owner_id = ?, updated_at = ? WHERE place_id = ? AND maps_url = ''`,
        args: [cleanMapsUrl, nextMapsOwnerId, now, placeId],
      });
    } else if (isAdmin && canWriteShared) {
      statements.push({
        sql: `UPDATE user_wishlist SET maps_url = ?, maps_url_owner_id = ?, updated_at = ? WHERE place_id = ?`,
        args: [cleanMapsUrl, nextMapsOwnerId, now, placeId],
      });
    } else if (wishRow || isWishlist) {
      statements.push({
        sql: `UPDATE user_wishlist SET maps_url = ?, maps_url_owner_id = ?, updated_at = ? WHERE user_id = ? AND place_id = ?`,
        args: [cleanMapsUrl, nextMapsOwnerId, now, userId, placeId],
      });
    }
    if (statements.length > 0) await client.batch(statements, 'write');
    if (isAdminOverride) {
      await recordAdminAuditLog(client, {
        adminUid: userId,
        adminName: authorName,
        action: cleanMapsUrl ? 'admin_update_maps_url' : 'admin_delete_maps_url',
        targetType: 'place',
        targetId: placeId,
        details: { originalOwnerId: existingMapsOwnerId },
        createdAt: now,
      });
    }
    return;
  }

  if (mode === 'phone') {
    const rawPhoneInput = typeof payload.phone === 'string' ? payload.phone.trim() : '';
    const cleanPhone = normalizePhone(rawPhoneInput);
    if (rawPhoneInput && !cleanPhone) {
      throw new HttpError(400, 'Geçerli bir telefon numarası girin.');
    }

    const existingPhone = normalizePhone(placeRow?.phone ?? wishRow?.phone ?? '');
    const existingPhoneOwnerId = existingPhone
      ? String(
          placeRow?.phone_owner_id ||
            wishRow?.phone_owner_id ||
            placeRow?.owner_id ||
            wishRow?.owner_id ||
            ''
        )
      : '';

    if (!existingPhone) {
      if (!cleanPhone) {
        throw new HttpError(400, 'Lütfen eklemek için geçerli bir telefon numarası girin.');
      }
    } else if (!isAdmin && existingPhoneOwnerId !== userId) {
      throw new HttpError(
        403,
        'Başkası tarafından eklenmiş telefon numarasını güncelleyemez veya silemezsiniz.'
      );
    }

    const isAdminOverride = isAdmin && Boolean(existingPhone) && existingPhoneOwnerId !== userId;
    const nextPhoneOwnerId = cleanPhone
      ? isAdminOverride
        ? existingPhoneOwnerId || placeOwnerId || userId
        : userId
      : '';

    const statements = [];
    if (canWriteShared) {
      statements.push({
        sql: `UPDATE places SET phone = ?, phone_owner_id = ?, updated_at = ? WHERE id = ?`,
        args: [cleanPhone, nextPhoneOwnerId, now, placeId],
      });
    }
    if (!existingPhone) {
      statements.push({
        sql: `UPDATE user_wishlist SET phone = ?, phone_owner_id = ?, updated_at = ? WHERE place_id = ? AND phone = ''`,
        args: [cleanPhone, nextPhoneOwnerId, now, placeId],
      });
    } else if (isAdmin && canWriteShared) {
      statements.push({
        sql: `UPDATE user_wishlist SET phone = ?, phone_owner_id = ?, updated_at = ? WHERE place_id = ?`,
        args: [cleanPhone, nextPhoneOwnerId, now, placeId],
      });
    } else if (wishRow || isWishlist) {
      statements.push({
        sql: `UPDATE user_wishlist SET phone = ?, phone_owner_id = ?, updated_at = ? WHERE user_id = ? AND place_id = ?`,
        args: [cleanPhone, nextPhoneOwnerId, now, userId, placeId],
      });
    }
    if (statements.length > 0) await client.batch(statements, 'write');
    if (isAdminOverride) {
      await recordAdminAuditLog(client, {
        adminUid: userId,
        adminName: authorName,
        action: cleanPhone ? 'admin_update_phone' : 'admin_delete_phone',
        targetType: 'place',
        targetId: placeId,
        details: { originalOwnerId: existingPhoneOwnerId },
        createdAt: now,
      });
    }
    return { phone: cleanPhone, phoneOwnerId: nextPhoneOwnerId };
  }

  if (mode === 'promoUrl') {
    const rawPromoInput = typeof payload.promoUrl === 'string' ? payload.promoUrl.trim() : '';
    const cleanPromoUrl = normalizeSafeUrl(rawPromoInput, SERVER_LIMITS.PROMO_URL_MAX);
    if (rawPromoInput && !cleanPromoUrl) {
      throw new HttpError(400, 'Geçerli bir sosyal medya veya web bağlantısı girin.');
    }

    const linkId = typeof payload.linkId === 'string' ? payload.linkId.trim() : '';
    const action =
      payload.action === 'add' || payload.action === 'update' || payload.action === 'delete'
        ? payload.action
        : '';

    const sourceRow = placeRow ?? wishRow;
    const existingLinks = normalizePromoLinks(
      sourceRow?.promo_links_json,
      sourceRow?.promo_url,
      sourceRow?.promo_url_owner_id,
      placeOwnerId,
      placeAuthorName,
      Number(sourceRow?.created_at || now)
    );

    const reviewsRes = await client.execute({
      sql: `SELECT id, social_url, social_urls_json, comment FROM reviews WHERE place_id = ?`,
      args: [placeId],
    });
    const reviewList = reviewsRes.rows.map((row) => rowToReview(row));

    const assertCardLinkNotInReviews = (candidateUrl: string) => {
      const targetKey = normalizeLinkDedupeKey(candidateUrl);
      if (!targetKey) return;
      for (const rev of reviewList) {
        const revLinks = [
          ...(rev.socialUrls || []),
          ...(rev.socialUrl ? [rev.socialUrl] : []),
          ...extractAllUrlsFromText(rev.comment),
        ];
        if (revLinks.some((u) => normalizeLinkDedupeKey(u) === targetKey)) {
          throw new HttpError(
            400,
            'Bu sosyal medya linki bu mekânın yorumlarında zaten paylaşılmış.'
          );
        }
      }
    };

    const nextLinks = [...existingLinks];
    let adminAuditAction = '';
    let adminAuditOwnerId = '';

    if (action === 'add' || (!linkId && !action && existingLinks.length === 0)) {
      if (existingLinks.length > 0) {
        throw new HttpError(
          403,
          'Bu kartta zaten bir sosyal medya linki var; ek sosyal medya linki eklenemez.'
        );
      }
      if (!isAdmin && placeOwnerId !== userId) {
        throw new HttpError(
          403,
          'Sosyal medya linki yalnızca kart sahibi tarafından kendi kartına eklenebilir.'
        );
      }
      if (!cleanPromoUrl) {
        throw new HttpError(400, 'Lütfen eklemek için geçerli bir sosyal medya linki girin.');
      }
      assertCardLinkNotInReviews(cleanPromoUrl);
      const isAdminOverride = isAdmin && placeOwnerId !== userId;
      nextLinks.push({
        id: generateServerId(),
        url: cleanPromoUrl,
        ownerId: isAdminOverride ? placeOwnerId || userId : userId,
        authorName: isAdminOverride ? placeAuthorName : authorName,
        createdAt: now,
      });
      if (isAdminOverride) {
        adminAuditAction = 'admin_add_promo_link';
        adminAuditOwnerId = placeOwnerId;
      }
    } else {
      const targetIdx = linkId
        ? existingLinks.findIndex((item) => item.id === linkId)
        : existingLinks.length > 0
          ? 0
          : -1;

      if (targetIdx === -1) {
        throw new HttpError(404, 'Güncellenecek sosyal medya linki bulunamadı.');
      }

      const targetLink = existingLinks[targetIdx];
      const targetOwnerId = targetLink.ownerId || placeOwnerId;
      if (!isAdmin && targetOwnerId !== userId) {
        throw new HttpError(
          403,
          'Başkası tarafından eklenmiş sosyal medya linkini güncelleyemez veya silemezsiniz.'
        );
      }
      const isAdminOverride = isAdmin && targetOwnerId !== userId;

      if (action === 'delete' || !cleanPromoUrl) {
        nextLinks.splice(targetIdx, 1);
        if (isAdminOverride) {
          adminAuditAction = 'admin_delete_promo_link';
          adminAuditOwnerId = targetOwnerId;
        }
      } else {
        const updatedKey = normalizePromoUrlKey(cleanPromoUrl);
        if (
          existingLinks.some(
            (item, idx) => idx !== targetIdx && normalizePromoUrlKey(item.url) === updatedKey
          )
        ) {
          throw new HttpError(400, 'Bu sosyal medya linki zaten eklenmiş.');
        }
        assertCardLinkNotInReviews(cleanPromoUrl);
        nextLinks[targetIdx] = {
          ...targetLink,
          url: cleanPromoUrl,
          ownerId: isAdminOverride ? targetOwnerId : userId,
          authorName: isAdminOverride ? targetLink.authorName || placeAuthorName : authorName,
        };
        if (isAdminOverride) {
          adminAuditAction = 'admin_update_promo_link';
          adminAuditOwnerId = targetOwnerId;
        }
      }
    }

    const nextPrimaryUrl = nextLinks[0]?.url || '';
    const nextPrimaryOwnerId = nextLinks[0]?.ownerId || '';
    const nextLinksJson = JSON.stringify(nextLinks);
    const nextHasInstagram = computePlaceHasInstagram(nextLinks, reviewList) ? 1 : 0;

    const statements = [];
    if (canWriteShared) {
      statements.push({
        sql: `UPDATE places SET promo_url = ?, promo_url_owner_id = ?, promo_links_json = ?, has_instagram = ?, updated_at = ? WHERE id = ?`,
        args: [nextPrimaryUrl, nextPrimaryOwnerId, nextLinksJson, nextHasInstagram, now, placeId],
      });
      statements.push({
        sql: `UPDATE user_wishlist SET promo_url = ?, promo_url_owner_id = ?, promo_links_json = ?, has_instagram = ?, updated_at = ? WHERE place_id = ?`,
        args: [nextPrimaryUrl, nextPrimaryOwnerId, nextLinksJson, nextHasInstagram, now, placeId],
      });
    } else if (wishRow || isWishlist) {
      statements.push({
        sql: `UPDATE user_wishlist SET promo_url = ?, promo_url_owner_id = ?, promo_links_json = ?, has_instagram = ?, updated_at = ? WHERE user_id = ? AND place_id = ?`,
        args: [nextPrimaryUrl, nextPrimaryOwnerId, nextLinksJson, nextHasInstagram, now, userId, placeId],
      });
    }
    if (statements.length > 0) await client.batch(statements, 'write');
    if (adminAuditAction) {
      await recordAdminAuditLog(client, {
        adminUid: userId,
        adminName: authorName,
        action: adminAuditAction,
        targetType: 'place',
        targetId: placeId,
        details: { originalOwnerId: adminAuditOwnerId },
        createdAt: now,
      });
    }
    return {
      promoUrl: nextPrimaryUrl,
      promoUrlOwnerId: nextPrimaryOwnerId,
      promoLinks: nextLinks,
      hasInstagramLink: Boolean(nextHasInstagram),
    };
  }

  if (mode === 'metadata') {
    const sourceRow = placeRow ?? wishRow;
    const hasCuisine = 'cuisineTypes' in payload || 'cuisineType' in payload;
    const { cuisineTypes, cuisineType } = hasCuisine
      ? normalizeCuisineTags(payload.cuisineTypes, payload.cuisineType)
      : { cuisineTypes: [], cuisineType: '' };
    const hasArea = 'locationArea' in payload && typeof payload.locationArea === 'string';
    const cleanArea = hasArea
      ? String(payload.locationArea).trim().slice(0, SERVER_LIMITS.LOCATION_AREA_MAX)
      : '';
    const hasCategory = typeof payload.category === 'string' && payload.category.trim().length > 0;
    const cleanCategory = hasCategory ? normalizeCategory(payload.category) : undefined;
    const hasLatLng = 'lat' in payload || 'lng' in payload;
    const cleanLat = normalizeCoord(payload.lat, -90, 90);
    const cleanLng = normalizeCoord(payload.lng, -180, 180);

    // Existing field values and effective owners (matching mapsUrl / coverImage strict ownership)
    const existingCategoryRaw = String(sourceRow?.category || '').trim();
    const existingCategory = existingCategoryRaw ? normalizeCategory(existingCategoryRaw) : '';
    const existingCategoryOwnerId = existingCategory
      ? String(sourceRow?.category_owner_id || placeOwnerId || '')
      : '';

    const existingCuisineList = normalizeCuisineTags(
      parseJsonStringArray(sourceRow?.cuisine_types_json),
      sourceRow?.cuisine_type
    ).cuisineTypes;
    const existingCuisineOwnerId =
      existingCuisineList.length > 0 ? String(sourceRow?.cuisine_owner_id || placeOwnerId || '') : '';

    const existingArea = String(sourceRow?.location_area || '').trim();
    const existingAreaOwnerId = existingArea
      ? String(sourceRow?.location_area_owner_id || placeOwnerId || '')
      : '';

    const existingLat =
      typeof sourceRow?.lat === 'number' && Number.isFinite(sourceRow.lat) ? sourceRow.lat : null;
    const existingLng =
      typeof sourceRow?.lng === 'number' && Number.isFinite(sourceRow.lng) ? sourceRow.lng : null;
    const existingMapsOwnerId = String(sourceRow?.maps_url_owner_id || placeOwnerId || '');

    const adminOverriddenFields: string[] = [];

    let shouldUpdateCategory = false;
    let nextCategoryOwnerId = existingCategoryOwnerId;
    if (cleanCategory !== undefined) {
      const categoryChanged =
        cleanCategory.toLocaleLowerCase('tr') !== existingCategory.toLocaleLowerCase('tr');
      if (categoryChanged) {
        if (!existingCategory) {
          shouldUpdateCategory = true;
          nextCategoryOwnerId = userId;
        } else if (isAdmin || existingCategoryOwnerId === userId) {
          shouldUpdateCategory = true;
          nextCategoryOwnerId =
            isAdmin && existingCategoryOwnerId !== userId ? existingCategoryOwnerId : userId;
          if (isAdmin && existingCategoryOwnerId !== userId) {
            adminOverriddenFields.push('category');
          }
        } else {
          throw new HttpError(
            403,
            'Mekân türü yalnızca kaydı oluşturan kullanıcı veya admin tarafından değiştirilebilir.'
          );
        }
      }
    }

    let shouldUpdateCuisine = false;
    let nextCuisineOwnerId = existingCuisineOwnerId;
    if (hasCuisine) {
      const existingSet = new Set(existingCuisineList.map((c) => c.toLocaleLowerCase('tr')));
      const nextSet = new Set(cuisineTypes.map((c) => c.toLocaleLowerCase('tr')));
      const cuisineChanged =
        existingSet.size !== nextSet.size || [...existingSet].some((tag) => !nextSet.has(tag));
      if (cuisineChanged) {
        if (existingCuisineList.length === 0) {
          shouldUpdateCuisine = cuisineTypes.length > 0;
          nextCuisineOwnerId = cuisineTypes.length > 0 ? userId : '';
        } else if (isAdmin || existingCuisineOwnerId === userId) {
          shouldUpdateCuisine = true;
          if (cuisineTypes.length === 0) {
            nextCuisineOwnerId = '';
          } else {
            nextCuisineOwnerId =
              isAdmin && existingCuisineOwnerId !== userId ? existingCuisineOwnerId : userId;
          }
          if (isAdmin && existingCuisineOwnerId !== userId) {
            adminOverriddenFields.push('cuisineTypes');
          }
        } else {
          throw new HttpError(
            403,
            'Ürün çeşidi yalnızca kaydı oluşturan kullanıcı veya admin tarafından değiştirilebilir veya silinebilir.'
          );
        }
      }
    }

    let shouldUpdateArea = false;
    let nextAreaOwnerId = existingAreaOwnerId;
    if (hasArea) {
      const areaChanged = cleanArea !== existingArea;
      if (areaChanged) {
        if (!existingArea) {
          shouldUpdateArea = Boolean(cleanArea);
          nextAreaOwnerId = cleanArea ? userId : '';
        } else if (isAdmin || existingAreaOwnerId === userId) {
          shouldUpdateArea = true;
          if (!cleanArea) {
            nextAreaOwnerId = '';
          } else {
            nextAreaOwnerId =
              isAdmin && existingAreaOwnerId !== userId ? existingAreaOwnerId : userId;
          }
          if (isAdmin && existingAreaOwnerId !== userId) {
            adminOverriddenFields.push('locationArea');
          }
        } else {
          throw new HttpError(
            403,
            'Bölge bilgisi yalnızca kaydı oluşturan kullanıcı veya admin tarafından değiştirilebilir.'
          );
        }
      }
    }

    let shouldUpdateLatLng = false;
    if (hasLatLng) {
      const coordsChanged =
        (cleanLat ?? null) !== (existingLat ?? null) || (cleanLng ?? null) !== (existingLng ?? null);
      if (coordsChanged) {
        const hasExistingCoords = existingLat !== null && existingLng !== null;
        if (
          !hasExistingCoords ||
          isAdmin ||
          placeOwnerId === userId ||
          (existingMapsOwnerId && existingMapsOwnerId === userId)
        ) {
          shouldUpdateLatLng = true;
        } else {
          throw new HttpError(
            403,
            'Mekân koordinatları yalnızca kaydı oluşturan kullanıcı veya admin tarafından değiştirilebilir.'
          );
        }
      }
    }

    const hasEffectiveChange =
      shouldUpdateCategory || shouldUpdateCuisine || shouldUpdateArea || shouldUpdateLatLng;
    if (!hasEffectiveChange) {
      return {
        categoryOwnerId: existingCategoryOwnerId,
        cuisineOwnerId: existingCuisineOwnerId,
        locationAreaOwnerId: existingAreaOwnerId,
      };
    }

    const preserveUpdatedAt = payload.preserveUpdatedAt === true;

    const buildMetaUpdate = (table: 'places' | 'user_wishlist') => {
      const sets: string[] = preserveUpdatedAt ? [] : ['updated_at = ?'];
      const args: Array<string | number | null> = preserveUpdatedAt ? [] : [now];
      if (shouldUpdateCuisine) {
        sets.push('cuisine_type = ?', 'cuisine_types_json = ?', 'cuisine_owner_id = ?');
        args.push(cuisineType, JSON.stringify(cuisineTypes), nextCuisineOwnerId);
      }
      if (shouldUpdateArea) {
        sets.push('location_area = ?', 'location_area_owner_id = ?');
        args.push(cleanArea, nextAreaOwnerId);
      }
      if (shouldUpdateCategory && cleanCategory !== undefined) {
        sets.push('category = ?', 'category_owner_id = ?');
        args.push(cleanCategory, nextCategoryOwnerId);
      }
      if (shouldUpdateLatLng) {
        sets.push('lat = ?', 'lng = ?');
        args.push(cleanLat, cleanLng);
      }
      if (table === 'places') {
        args.push(placeId);
        return { sql: `UPDATE places SET ${sets.join(', ')} WHERE id = ?`, args };
      }
      args.push(userId, placeId);
      return {
        sql: `UPDATE user_wishlist SET ${sets.join(', ')} WHERE user_id = ? AND place_id = ?`,
        args,
      };
    };

    const statements = [];
    if (canWriteShared) statements.push(buildMetaUpdate('places'));
    if (wishRow || isWishlist) statements.push(buildMetaUpdate('user_wishlist'));
    if (statements.length > 0) await client.batch(statements, 'write');

    if (adminOverriddenFields.length > 0) {
      await recordAdminAuditLog(client, {
        adminUid: userId,
        adminName: authorName,
        action: 'admin_update_metadata',
        targetType: 'place',
        targetId: placeId,
        details: {
          fields: adminOverriddenFields,
          originalOwnerId: placeOwnerId,
        },
        createdAt: now,
      });
    }

    return {
      categoryOwnerId: nextCategoryOwnerId,
      cuisineOwnerId: nextCuisineOwnerId,
      locationAreaOwnerId: nextAreaOwnerId,
    };
  }

  if (mode === 'adminFullEdit') {
    if (!isAdmin) {
      throw new HttpError(403, 'Bu işlem için yönetici yetkisi gerekiyor.');
    }

    const sourceRow = placeRow ?? wishRow;
    const cleanName =
      typeof payload.name === 'string' && payload.name.trim().length >= SERVER_LIMITS.NAME_MIN
        ? normalizeName(payload.name)
        : String(sourceRow?.name || '');
    const cleanCategory =
      typeof payload.category === 'string' && payload.category.trim()
        ? normalizeCategory(payload.category)
        : normalizeCategory(sourceRow?.category);
    const hasCuisine = 'cuisineTypes' in payload || 'cuisineType' in payload;
    const { cuisineTypes, cuisineType } = hasCuisine
      ? normalizeCuisineTags(payload.cuisineTypes, payload.cuisineType)
      : normalizeCuisineTags(parseJsonStringArray(sourceRow?.cuisine_types_json), sourceRow?.cuisine_type);
    const cleanArea =
      typeof payload.locationArea === 'string'
        ? payload.locationArea.trim().slice(0, SERVER_LIMITS.LOCATION_AREA_MAX)
        : String(sourceRow?.location_area || '');

    const hasLatLng = 'lat' in payload || 'lng' in payload;
    const cleanLat = hasLatLng
      ? normalizeCoord(payload.lat, -90, 90)
      : typeof sourceRow?.lat === 'number' && Number.isFinite(sourceRow.lat)
        ? sourceRow.lat
        : null;
    const cleanLng = hasLatLng
      ? normalizeCoord(payload.lng, -180, 180)
      : typeof sourceRow?.lng === 'number' && Number.isFinite(sourceRow.lng)
        ? sourceRow.lng
        : null;

    const hasMapsUrl = 'mapsUrl' in payload;
    const rawMapsInput = typeof payload.mapsUrl === 'string' ? payload.mapsUrl.trim() : '';
    const cleanMapsUrl = hasMapsUrl
      ? normalizeSafeUrl(rawMapsInput, SERVER_LIMITS.MAPS_URL_MAX)
      : String(sourceRow?.maps_url || '');
    if (hasMapsUrl && rawMapsInput && !cleanMapsUrl) {
      throw new HttpError(400, 'Geçerli bir Google Haritalar bağlantısı girin.');
    }
    const existingMapsOwner = String(sourceRow?.maps_url_owner_id || placeOwnerId || '');
    const nextMapsOwnerId = cleanMapsUrl ? existingMapsOwner || userId : '';

    const hasPromoUrl = 'promoUrl' in payload;
    const rawPromoInput = typeof payload.promoUrl === 'string' ? payload.promoUrl.trim() : '';
    const cleanPromoUrl = hasPromoUrl
      ? normalizeSafeUrl(rawPromoInput, SERVER_LIMITS.PROMO_URL_MAX)
      : undefined;
    if (hasPromoUrl && rawPromoInput && !cleanPromoUrl) {
      throw new HttpError(400, 'Geçerli bir sosyal medya veya web bağlantısı girin.');
    }

    const existingLinks = normalizePromoLinks(
      sourceRow?.promo_links_json,
      sourceRow?.promo_url,
      sourceRow?.promo_url_owner_id,
      placeOwnerId,
      placeAuthorName,
      Number(sourceRow?.created_at || now)
    );
    const reviewsRes = await client.execute({
      sql: `SELECT id, social_url, social_urls_json, comment FROM reviews WHERE place_id = ?`,
      args: [placeId],
    });
    const reviewList = reviewsRes.rows.map((row) => rowToReview(row));

    let nextLinks = [...existingLinks];
    if (cleanPromoUrl !== undefined) {
      if (!cleanPromoUrl) {
        if (nextLinks.length > 0) nextLinks.shift();
      } else {
        const targetKey = normalizeLinkDedupeKey(cleanPromoUrl);
        for (const rev of reviewList) {
          const revLinks = [
            ...(rev.socialUrls || []),
            ...(rev.socialUrl ? [rev.socialUrl] : []),
            ...extractAllUrlsFromText(rev.comment),
          ];
          if (revLinks.some((u) => normalizeLinkDedupeKey(u) === targetKey)) {
            throw new HttpError(
              400,
              'Bu sosyal medya linki bu mekânın yorumlarında zaten paylaşılmış.'
            );
          }
        }
        if (nextLinks.length > 0) {
          nextLinks = nextLinks.filter(
            (item, idx) => idx === 0 || normalizePromoUrlKey(item.url) !== targetKey
          );
          nextLinks[0] = {
            ...nextLinks[0],
            url: cleanPromoUrl,
            ownerId: nextLinks[0].ownerId || placeOwnerId || userId,
            authorName: nextLinks[0].authorName || placeAuthorName,
          };
        } else {
          nextLinks = [
            {
              id: generateServerId(),
              url: cleanPromoUrl,
              ownerId: placeOwnerId || userId,
              authorName: placeAuthorName,
              createdAt: now,
            },
          ];
        }
      }
    }

    const nextPrimaryPromoUrl = nextLinks[0]?.url || '';
    const nextPrimaryPromoOwnerId = nextLinks[0]?.ownerId || '';
    const nextLinksJson = JSON.stringify(nextLinks);
    const nextHasInstagram = computePlaceHasInstagram(nextLinks, reviewList) ? 1 : 0;

    const hasPhone = 'phone' in payload;
    const rawPhoneInput = typeof payload.phone === 'string' ? payload.phone.trim() : '';
    const cleanPhone = hasPhone
      ? normalizePhone(rawPhoneInput)
      : normalizePhone(sourceRow?.phone);
    if (hasPhone && rawPhoneInput && !cleanPhone) {
      throw new HttpError(400, 'Geçerli bir telefon numarası girin.');
    }
    const existingPhoneOwner = String(sourceRow?.phone_owner_id || placeOwnerId || '');
    const nextPhoneOwnerId = cleanPhone ? existingPhoneOwner || userId : '';

    const cleanExtraInfo =
      'extraInfo' in payload && typeof payload.extraInfo === 'string'
        ? payload.extraInfo.trim().slice(0, SERVER_LIMITS.EXTRA_INFO_MAX)
        : String(sourceRow?.extra_info || '');

    const statements = [];
    if (canWriteShared) {
      statements.push({
        sql: `UPDATE places
              SET name = ?,
                  category = ?,
                  cuisine_type = ?,
                  cuisine_types_json = ?,
                  location_area = ?,
                  lat = ?,
                  lng = ?,
                  maps_url = ?,
                  maps_url_owner_id = ?,
                  promo_url = ?,
                  promo_url_owner_id = ?,
                  promo_links_json = ?,
                  has_instagram = ?,
                  phone = ?,
                  phone_owner_id = ?,
                  extra_info = ?,
                  updated_at = ?
              WHERE id = ?`,
        args: [
          cleanName,
          cleanCategory,
          cuisineType,
          JSON.stringify(cuisineTypes),
          cleanArea,
          cleanLat,
          cleanLng,
          cleanMapsUrl,
          nextMapsOwnerId,
          nextPrimaryPromoUrl,
          nextPrimaryPromoOwnerId,
          nextLinksJson,
          nextHasInstagram,
          cleanPhone,
          nextPhoneOwnerId,
          cleanExtraInfo,
          now,
          placeId,
        ],
      });
      statements.push({
        sql: `UPDATE user_wishlist
              SET name = ?,
                  category = ?,
                  cuisine_type = ?,
                  cuisine_types_json = ?,
                  location_area = ?,
                  lat = ?,
                  lng = ?,
                  maps_url = ?,
                  maps_url_owner_id = ?,
                  promo_url = ?,
                  promo_url_owner_id = ?,
                  promo_links_json = ?,
                  has_instagram = ?,
                  phone = ?,
                  phone_owner_id = ?,
                  extra_info = ?,
                  updated_at = ?
              WHERE place_id = ?`,
        args: [
          cleanName,
          cleanCategory,
          cuisineType,
          JSON.stringify(cuisineTypes),
          cleanArea,
          cleanLat,
          cleanLng,
          cleanMapsUrl,
          nextMapsOwnerId,
          nextPrimaryPromoUrl,
          nextPrimaryPromoOwnerId,
          nextLinksJson,
          nextHasInstagram,
          cleanPhone,
          nextPhoneOwnerId,
          cleanExtraInfo,
          now,
          placeId,
        ],
      });
    } else if (wishRow) {
      statements.push({
        sql: `UPDATE user_wishlist
              SET name = ?,
                  category = ?,
                  cuisine_type = ?,
                  cuisine_types_json = ?,
                  location_area = ?,
                  lat = ?,
                  lng = ?,
                  maps_url = ?,
                  maps_url_owner_id = ?,
                  promo_url = ?,
                  promo_url_owner_id = ?,
                  promo_links_json = ?,
                  has_instagram = ?,
                  phone = ?,
                  phone_owner_id = ?,
                  extra_info = ?,
                  updated_at = ?
              WHERE user_id = ? AND place_id = ?`,
        args: [
          cleanName,
          cleanCategory,
          cuisineType,
          JSON.stringify(cuisineTypes),
          cleanArea,
          cleanLat,
          cleanLng,
          cleanMapsUrl,
          nextMapsOwnerId,
          nextPrimaryPromoUrl,
          nextPrimaryPromoOwnerId,
          nextLinksJson,
          nextHasInstagram,
          cleanPhone,
          nextPhoneOwnerId,
          cleanExtraInfo,
          now,
          userId,
          placeId,
        ],
      });
    }

    if (statements.length > 0) await client.batch(statements, 'write');

    if (placeOwnerId !== userId) {
      await recordAdminAuditLog(client, {
        adminUid: userId,
        adminName: authorName,
        action: 'admin_edit_place',
        targetType: 'place',
        targetId: placeId,
        details: {
          originalOwnerId: placeOwnerId,
          prevName: String(sourceRow?.name || ''),
          nextName: cleanName,
        },
        createdAt: now,
      });
    }

    if (canWriteShared) {
      const updatedPlace = await recomputePlaceAggregates(client, placeId, now);
      return { place: updatedPlace };
    }
    const refreshedWishRes = await client.execute({
      sql: `SELECT * FROM user_wishlist WHERE user_id = ? AND place_id = ?`,
      args: [userId, placeId],
    });
    return {
      place: refreshedWishRes.rows[0]
        ? rowToWishlistPlace(refreshedWishRes.rows[0], { externalizeImages: true })
        : null,
    };
  }

  if (mode === 'details') {
    const cleanExtraInfo =
      typeof payload.extraInfo === 'string'
        ? payload.extraInfo.trim().slice(0, SERVER_LIMITS.EXTRA_INFO_MAX)
        : '';
    const cleanPromoUrl =
      'promoUrl' in payload
        ? normalizeSafeUrl(payload.promoUrl, SERVER_LIMITS.PROMO_URL_MAX)
        : undefined;
    const sourceRow = placeRow ?? wishRow;
    if ('extraInfo' in payload && !isAdmin && placeOwnerId !== userId) {
      throw new HttpError(
        403,
        'Ek bilgiler ve linkler alanı yalnızca kaydı ekleyen kullanıcı tarafından düzenlenebilir.'
      );
    }
    if (('name' in payload || 'category' in payload) && !isAdmin && placeOwnerId !== userId) {
      throw new HttpError(403, 'Bu kaydın temel bilgilerini yalnızca kaydı ekleyen düzenleyebilir.');
    }
    const existingLinks = normalizePromoLinks(
      sourceRow?.promo_links_json,
      sourceRow?.promo_url,
      sourceRow?.promo_url_owner_id,
      placeOwnerId,
      placeAuthorName,
      Number(sourceRow?.created_at || now)
    );
    const existingPromoUrl = existingLinks[0]?.url || '';
    const existingPromoOwnerId = existingPromoUrl
      ? existingLinks[0]?.ownerId || placeOwnerId
      : '';
    if (cleanPromoUrl !== undefined && cleanPromoUrl !== existingPromoUrl && !isAdmin) {
      if (!existingPromoUrl) {
        if (placeOwnerId !== userId) {
          throw new HttpError(
            403,
            'Sosyal medya linki yalnızca kart sahibi tarafından kendi kartına eklenebilir.'
          );
        }
      } else if (existingPromoOwnerId !== userId) {
        throw new HttpError(
          403,
          'Başkası tarafından eklenmiş sosyal medya linkini güncelleyemez veya silemezsiniz.'
        );
      }
    }
    const shouldUpdatePromo = cleanPromoUrl !== undefined && cleanPromoUrl !== existingPromoUrl;
    let nextLinks = [...existingLinks];
    let reviewListForInstagram: ReviewDto[] = [];
    if (shouldUpdatePromo) {
      const reviewsRes = await client.execute({
        sql: `SELECT id, social_url, social_urls_json, comment FROM reviews WHERE place_id = ?`,
        args: [placeId],
      });
      reviewListForInstagram = reviewsRes.rows.map((row) => rowToReview(row));
      if (cleanPromoUrl) {
        const targetKey = normalizeLinkDedupeKey(cleanPromoUrl);
        for (const rev of reviewListForInstagram) {
          const revLinks = [
            ...(rev.socialUrls || []),
            ...(rev.socialUrl ? [rev.socialUrl] : []),
            ...extractAllUrlsFromText(rev.comment),
          ];
          if (revLinks.some((u) => normalizeLinkDedupeKey(u) === targetKey)) {
            throw new HttpError(
              400,
              'Bu sosyal medya linki bu mekânın yorumlarında zaten paylaşılmış.'
            );
          }
        }
      }
    }
    const isAdminOverride = isAdmin && placeOwnerId !== userId;
    if (shouldUpdatePromo && cleanPromoUrl !== undefined) {
      if (!cleanPromoUrl) {
        if (nextLinks.length > 0) nextLinks.shift();
      } else if (nextLinks.length > 0) {
        const updatedKey = normalizePromoUrlKey(cleanPromoUrl);
        nextLinks = nextLinks.filter(
          (item, idx) => idx === 0 || normalizePromoUrlKey(item.url) !== updatedKey
        );
        nextLinks[0] = {
          ...nextLinks[0],
          url: cleanPromoUrl,
          ownerId: isAdminOverride ? nextLinks[0].ownerId || placeOwnerId : userId,
          authorName: isAdminOverride ? nextLinks[0].authorName || placeAuthorName : authorName,
        };
      } else {
        nextLinks = [
          {
            id: generateServerId(),
            url: cleanPromoUrl,
            ownerId: isAdminOverride ? placeOwnerId || userId : userId,
            authorName: isAdminOverride ? placeAuthorName : authorName,
            createdAt: now,
          },
        ];
      }
    }
    const nextPrimaryUrl = nextLinks[0]?.url || '';
    const nextPrimaryOwnerId = nextLinks[0]?.ownerId || '';
    const nextLinksJson = JSON.stringify(nextLinks);
    const nextHasInstagram = shouldUpdatePromo
      ? computePlaceHasInstagram(nextLinks, reviewListForInstagram) ? 1 : 0
      : undefined;

    const cleanName =
      typeof payload.name === 'string' && payload.name.trim().length >= SERVER_LIMITS.NAME_MIN
        ? normalizeName(payload.name)
        : undefined;
    const cleanCategory =
      typeof payload.category === 'string' && payload.category.trim()
        ? normalizeCategory(payload.category)
        : undefined;

    const applyToTable = (table: 'places' | 'user_wishlist') => {
      const sets: string[] = ['extra_info = ?', 'updated_at = ?'];
      const args: Array<string | number | null> = [cleanExtraInfo, now];
      if (shouldUpdatePromo) {
        sets.push(
          'promo_url = ?',
          'promo_url_owner_id = ?',
          'promo_links_json = ?',
          'has_instagram = ?'
        );
        args.push(nextPrimaryUrl, nextPrimaryOwnerId, nextLinksJson, nextHasInstagram ?? 0);
      }
      if (cleanName !== undefined) {
        sets.push('name = ?');
        args.push(cleanName);
      }
      if (cleanCategory !== undefined) {
        sets.push('category = ?');
        args.push(cleanCategory);
      }
      if (table === 'places') {
        args.push(placeId);
        return { sql: `UPDATE places SET ${sets.join(', ')} WHERE id = ?`, args };
      }
      if (isAdmin && canWriteShared) {
        args.push(placeId);
        return {
          sql: `UPDATE user_wishlist SET ${sets.join(', ')} WHERE place_id = ?`,
          args,
        };
      }
      args.push(userId, placeId);
      return {
        sql: `UPDATE user_wishlist SET ${sets.join(', ')} WHERE user_id = ? AND place_id = ?`,
        args,
      };
    };

    const statements = [];
    if (canWriteShared) statements.push(applyToTable('places'));
    if (wishRow || isWishlist || (isAdmin && canWriteShared)) {
      statements.push(applyToTable('user_wishlist'));
    }
    if (statements.length > 0) await client.batch(statements, 'write');
    if (isAdminOverride) {
      await recordAdminAuditLog(client, {
        adminUid: userId,
        adminName: authorName,
        action: 'admin_update_details',
        targetType: 'place',
        targetId: placeId,
        details: { originalOwnerId: placeOwnerId },
        createdAt: now,
      });
    }
    if (shouldUpdatePromo) {
      return {
        promoUrl: nextPrimaryUrl,
        promoUrlOwnerId: nextPrimaryOwnerId,
        promoLinks: nextLinks,
        hasInstagramLink: Boolean(nextHasInstagram),
      };
    }
    return;
  }

  throw new HttpError(400, 'Geçersiz güncelleme modu.');
}

export async function deletePlace(
  userId: string,
  placeIdRaw: string,
  isWishlist = false,
  isAdmin = false,
  adminName = 'Admin'
): Promise<void> {
  const client = await ensureTursoSchema();
  await ensureLegacyOwnerUidsConsolidated(client);
  const placeId = assertValidDocId(placeIdRaw, 'mekân');

  const [placeRes, wishRes] = await client.batch(
    [
      {
        sql: `SELECT id, name, owner_id, review_count, cover_image FROM places WHERE id = ?`,
        args: [placeId],
      },
      {
        sql: `SELECT place_id, cover_image FROM user_wishlist WHERE user_id = ? AND place_id = ?`,
        args: [userId, placeId],
      },
    ],
    'read'
  );

  const placeRow = placeRes.rows[0];
  const wishRow = wishRes.rows[0];
  const isOwnerOfShared = Boolean(placeRow && String(placeRow.owner_id) === userId);
  const sharedReviewCount = Number(placeRow?.review_count || 0);
  const canModerateShared = Boolean(placeRow && isAdmin);

  if (!isOwnerOfShared && !wishRow && !canModerateShared) {
    throw new HttpError(403, 'Yalnızca kendi eklediğiniz mekânı veya istek listenizdeki kaydı silebilirsiniz.');
  }

  const blobCandidates: string[] = [];
  if (wishRow?.cover_image) {
    blobCandidates.push(String(wishRow.cover_image));
  }

  const statements = [];
  if (wishRow) {
    statements.push({
      sql: `DELETE FROM user_wishlist WHERE user_id = ? AND place_id = ?`,
      args: [userId, placeId],
    });
  }

  // Delete shared place if the caller owns it (or is admin) AND either it's not strictly a personal wishlist removal on a reviewed place
  const shouldDeleteShared =
    Boolean(placeRow) &&
    (isOwnerOfShared || canModerateShared) &&
    (!isWishlist || sharedReviewCount === 0);

  if (shouldDeleteShared) {
    if (placeRow?.cover_image) {
      blobCandidates.push(String(placeRow.cover_image));
    }
    if (isBlobStorageConfigured()) {
      const [revMediaRes, wishMediaRes] = await client.batch(
        [
          {
            sql: `SELECT photos_json, receipt_image FROM reviews WHERE place_id = ?`,
            args: [placeId],
          },
          {
            sql: `SELECT cover_image FROM user_wishlist WHERE place_id = ? AND cover_image != ''`,
            args: [placeId],
          },
        ],
        'read'
      );
      for (const r of revMediaRes.rows) {
        blobCandidates.push(...parseJsonStringArray(r.photos_json));
        if (r.receipt_image) blobCandidates.push(String(r.receipt_image));
      }
      for (const w of wishMediaRes.rows) {
        if (w.cover_image) blobCandidates.push(String(w.cover_image));
      }
    }

    statements.push(
      { sql: `DELETE FROM user_wishlist WHERE place_id = ?`, args: [placeId] },
      { sql: `DELETE FROM review_likes WHERE place_id = ?`, args: [placeId] },
      { sql: `DELETE FROM place_favorites WHERE place_id = ?`, args: [placeId] },
      { sql: `DELETE FROM place_visits WHERE place_id = ?`, args: [placeId] },
      { sql: `DELETE FROM reviews WHERE place_id = ?`, args: [placeId] },
      { sql: `DELETE FROM places WHERE id = ?`, args: [placeId] }
    );
  }

  if (statements.length > 0) {
    await client.batch(statements, 'write');
  }

  if (blobCandidates.length > 0) {
    await cleanupUnreferencedBlobs(client, blobCandidates);
  }

  if (shouldDeleteShared && canModerateShared && !isOwnerOfShared) {
    await recordAdminAuditLog(client, {
      adminUid: userId,
      adminName,
      action: 'admin_delete_place',
      targetType: 'place',
      targetId: placeId,
      details: {
        placeName: String(placeRow?.name || ''),
        originalOwnerId: String(placeRow?.owner_id || ''),
      },
    });
  }
}

async function assertNoDuplicatePlaceLinks(
  client: Client,
  placeId: string,
  socialUrls: string[],
  commentText: string,
  excludeReviewId?: string
): Promise<void> {
  const commentUrls = extractAllUrlsFromText(commentText);
  const candidateUrls = [...socialUrls, ...commentUrls];
  if (candidateUrls.length === 0) return;

  const candidateKeys = new Set(candidateUrls.map((u) => normalizeLinkDedupeKey(u)).filter(Boolean));
  if (candidateKeys.size === 0) return;

  const [placeRes, reviewsRes] = await client.batch(
    [
      {
        sql: `SELECT promo_url, promo_links_json FROM places WHERE id = ?`,
        args: [placeId],
      },
      {
        sql: `SELECT id, social_url, social_urls_json, comment FROM reviews WHERE place_id = ?`,
        args: [placeId],
      },
    ],
    'read'
  );

  const placeRow = placeRes.rows[0];
  if (placeRow) {
    const placeLinks = normalizePromoLinks(placeRow.promo_links_json, placeRow.promo_url);
    for (const item of placeLinks) {
      if (candidateKeys.has(normalizeLinkDedupeKey(item.url))) {
        throw new HttpError(400, 'Bu link bu mekân kartında zaten kayıtlı.');
      }
    }
  }

  for (const row of reviewsRes.rows) {
    if (excludeReviewId && String(row.id) === excludeReviewId) continue;
    const existingLinks = [
      ...normalizeReviewSocialUrlsFromDb(row.social_urls_json, row.social_url),
      ...extractAllUrlsFromText(row.comment),
    ];
    for (const u of existingLinks) {
      if (candidateKeys.has(normalizeLinkDedupeKey(u))) {
        throw new HttpError(
          400,
          'Bu link bu mekânın başka bir yorumunda zaten paylaşılmış.'
        );
      }
    }
  }
}

export async function addReviewToPlace(
  userId: string,
  authorName: string,
  payload: Record<string, unknown>
): Promise<{ review: ReviewDto; place: PlaceDto | null }> {
  const client = await ensureTursoSchema();
  const placeId = assertValidDocId(payload.placeId, 'mekân');
  const placeRes = await client.execute({ sql: `SELECT id FROM places WHERE id = ?`, args: [placeId] });
  if (!placeRes.rows[0]) {
    throw new HttpError(404, 'Değerlendirilecek mekân bulunamadı.');
  }

  const reviewId = generateServerId();
  const now = Date.now();
  const rating = normalizeRating(payload.rating, 5);
  const priceRating = normalizeOptionalRating(payload.priceRating);
  const comment = normalizeComment(payload.comment, true);
  const photos = normalizePersistedPhotoList(payload.photos);
  const receiptImage = normalizePersistedImageUrl(payload.receiptImage, 'adisyon fotoğrafı');
  const receiptNote =
    typeof payload.receiptNote === 'string'
      ? payload.receiptNote.trim().slice(0, SERVER_LIMITS.RECEIPT_NOTE_MAX)
      : '';
  const socialUrls = parseReviewSocialUrlsInput(payload.socialUrls, payload.socialUrl);
  const socialUrl = socialUrls[0] || '';

  await assertNoDuplicatePlaceLinks(client, placeId, socialUrls, comment);

  const photosHashesJson = computeStoredPhotoListMeta(photos);
  const receiptImageHash = computeStoredImageMeta(receiptImage);

  await client.batch(
    [
      {
        sql: `INSERT INTO reviews (
                id, place_id, owner_id, author_name, rating, price_rating,
                comment, photos_json, photos_hashes_json, receipt_image, receipt_image_hash, receipt_note, social_url, social_urls_json, like_count,
                created_at, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
        args: [
          reviewId,
          placeId,
          userId,
          authorName,
          rating,
          priceRating ?? null,
          comment,
          JSON.stringify(photos),
          photosHashesJson,
          receiptImage,
          receiptImageHash,
          receiptNote,
          socialUrl,
          JSON.stringify(socialUrls),
          now,
          now,
        ],
      },
      {
        sql: `DELETE FROM user_wishlist WHERE user_id = ? AND place_id = ?`,
        args: [userId, placeId],
      },
    ],
    'write'
  );

  const updatedPlace = await recomputePlaceAggregates(client, placeId, now);
  return {
    review: externalizeReviewDto({
      id: reviewId,
      ownerId: userId,
      authorName,
      placeId,
      rating,
      ...(priceRating ? { priceRating } : {}),
      comment,
      photos,
      ...(receiptImage ? { receiptImage } : {}),
      ...(receiptNote ? { receiptNote } : {}),
      ...(socialUrl ? { socialUrl } : {}),
      ...(socialUrls.length > 0 ? { socialUrls } : {}),
      likeCount: 0,
      createdAt: now,
      updatedAt: now,
    }),
    place: updatedPlace,
  };
}

export async function updateReviewInPlace(
  userId: string,
  payload: Record<string, unknown>,
  isAdmin = false,
  adminName = 'Admin'
): Promise<{ review: ReviewDto; place: PlaceDto | null }> {
  const client = await ensureTursoSchema();
  await ensureLegacyOwnerUidsConsolidated(client);
  const placeId = assertValidDocId(payload.placeId, 'mekân');
  const reviewId = assertValidDocId(payload.reviewId, 'yorum');

  const existingRes = await client.execute({
    sql: `SELECT * FROM reviews WHERE id = ? AND place_id = ?`,
    args: [reviewId, placeId],
  });
  const existing = existingRes.rows[0];
  if (!existing) {
    throw new HttpError(404, 'Güncellenecek yorum bulunamadı.');
  }
  const reviewOwnerId = String(existing.owner_id || '');
  const reviewAuthorName = String(existing.author_name || 'Kullanıcı');
  if (!isAdmin && reviewOwnerId !== userId) {
    throw new HttpError(403, 'Yalnızca kendi yorumunuzu düzenleyebilirsiniz.');
  }

  const now = Date.now();
  const rating = normalizeRating(payload.rating, 5);
  const priceRating = normalizeOptionalRating(payload.priceRating);
  const comment = normalizeComment(payload.comment, true);
  const existingPhotos = normalizePhotoList(parseJsonStringArray(existing.photos_json));
  const rawPhotoInputs = Array.isArray(payload.photos) ? payload.photos : [];
  const photos: string[] = [];
  for (const item of rawPhotoInputs) {
    if (photos.length >= SERVER_LIMITS.MAX_PHOTOS) break;
    const ref = parseInternalImageRef(item);
    let resolved = '';
    if (ref && ref.kind === 'review' && ref.id === reviewId) {
      resolved = existingPhotos[ref.idx] || '';
    } else if (ref) {
      resolved = await resolveIncomingImageFromDb(item, client, 'fotoğraf');
    } else {
      resolved = normalizePersistedImageUrl(item, 'fotoğraf');
    }
    if (resolved) photos.push(resolved);
  }

  const existingReceipt = String(existing.receipt_image || '').trim();
  const receiptRef = parseInternalImageRef(payload.receiptImage);
  const receiptImage =
    receiptRef && receiptRef.kind === 'receipt' && receiptRef.id === reviewId
      ? normalizeImageDataUrl(existing.receipt_image)
      : receiptRef
        ? await resolveIncomingImageFromDb(payload.receiptImage, client, 'adisyon fotoğrafı')
        : normalizePersistedImageUrl(payload.receiptImage, 'adisyon fotoğrafı');
  const receiptNote =
    typeof payload.receiptNote === 'string'
      ? payload.receiptNote.trim().slice(0, SERVER_LIMITS.RECEIPT_NOTE_MAX)
      : '';
  const socialUrls = parseReviewSocialUrlsInput(payload.socialUrls, payload.socialUrl);
  const socialUrl = socialUrls[0] || '';

  await assertNoDuplicatePlaceLinks(client, placeId, socialUrls, comment, reviewId);

  const placeCoverRes = await client.execute({
    sql: `SELECT cover_image, cover_image_owner_id, owner_id FROM places WHERE id = ?`,
    args: [placeId],
  });
  const placeCoverRow = placeCoverRes.rows[0];
  const currentCover = String(placeCoverRow?.cover_image || '');
  const currentCoverOwner = currentCover
    ? String(placeCoverRow?.cover_image_owner_id || placeCoverRow?.owner_id || '')
    : '';
  const shouldRefreshCover =
    Boolean(currentCover) &&
    currentCoverOwner === reviewOwnerId &&
    existingPhotos.some((p) => isSameStoredImageUrl(p, currentCover)) &&
    !photos.some((p) => isSameStoredImageUrl(p, currentCover));

  const photosHashesJson = computeStoredPhotoListMeta(photos);
  const receiptImageHash = computeStoredImageMeta(receiptImage);

  const updateStmts = [
    {
      sql: `UPDATE reviews
            SET rating = ?,
                price_rating = ?,
                comment = ?,
                photos_json = ?,
                photos_hashes_json = ?,
                receipt_image = ?,
                receipt_image_hash = ?,
                receipt_note = ?,
                social_url = ?,
                social_urls_json = ?,
                updated_at = ?
            WHERE id = ? AND place_id = ?`,
      args: [
        rating,
        priceRating ?? null,
        comment,
        JSON.stringify(photos),
        photosHashesJson,
        receiptImage,
        receiptImageHash,
        receiptNote,
        socialUrl,
        JSON.stringify(socialUrls),
        now,
        reviewId,
        placeId,
      ],
    },
  ];
  if (shouldRefreshCover) {
    const replacementPhoto = photos[0] || '';
    updateStmts.push({
      sql: `UPDATE places SET cover_image = ?, cover_image_hash = ?, cover_image_owner_id = ? WHERE id = ?`,
      args: [
        replacementPhoto,
        computeStoredImageMeta(replacementPhoto),
        replacementPhoto ? reviewOwnerId : '',
        placeId,
      ],
    });
  }
  await client.batch(updateStmts, 'write');

  if (isAdmin && reviewOwnerId !== userId) {
    await recordAdminAuditLog(client, {
      adminUid: userId,
      adminName,
      action: 'admin_edit_review',
      targetType: 'review',
      targetId: reviewId,
      details: {
        placeId,
        originalOwnerId: reviewOwnerId,
        originalAuthorName: reviewAuthorName,
      },
      createdAt: now,
    });
  }

  const place = await recomputePlaceAggregates(client, placeId, now);

  const removedBlobCandidates: string[] = existingPhotos.filter(
    (p) => !photos.some((next) => isSameStoredImageUrl(p, next))
  );
  if (existingReceipt && !isSameStoredImageUrl(existingReceipt, receiptImage)) {
    removedBlobCandidates.push(existingReceipt);
  }
  if (shouldRefreshCover && currentCover) {
    removedBlobCandidates.push(currentCover);
  }
  if (removedBlobCandidates.length > 0) {
    await cleanupUnreferencedBlobs(client, removedBlobCandidates);
  }

  return {
    review: externalizeReviewDto({
      id: reviewId,
      ownerId: reviewOwnerId,
      authorName: reviewAuthorName,
      placeId,
      rating,
      ...(priceRating ? { priceRating } : {}),
      comment,
      photos,
      ...(receiptImage ? { receiptImage } : {}),
      ...(receiptNote ? { receiptNote } : {}),
      ...(socialUrl ? { socialUrl } : {}),
      ...(socialUrls.length > 0 ? { socialUrls } : {}),
      likeCount: Math.max(0, Number(existing.like_count || 0)),
      createdAt: Number(existing.created_at || now),
      updatedAt: now,
    }),
    place,
  };
}

export async function deleteReviewFromPlace(
  userId: string,
  placeIdRaw: string,
  reviewIdRaw: string,
  isAdmin = false,
  adminName = 'Admin'
): Promise<{ place: PlaceDto | null }> {
  const client = await ensureTursoSchema();
  await ensureLegacyOwnerUidsConsolidated(client);
  const placeId = assertValidDocId(placeIdRaw, 'mekân');
  const reviewId = assertValidDocId(reviewIdRaw, 'yorum');

  const [existingRes, placeCoverRes] = await client.batch(
    [
      {
        sql: `SELECT owner_id, author_name, photos_json, receipt_image FROM reviews WHERE id = ? AND place_id = ?`,
        args: [reviewId, placeId],
      },
      {
        sql: `SELECT cover_image, cover_image_owner_id, owner_id FROM places WHERE id = ?`,
        args: [placeId],
      },
    ],
    'read'
  );
  const existing = existingRes.rows[0];
  if (!existing) {
    throw new HttpError(404, 'Silinecek yorum bulunamadı.');
  }
  const reviewOwnerId = String(existing.owner_id || '');
  if (!isAdmin && reviewOwnerId !== userId) {
    throw new HttpError(403, 'Yalnızca kendi yorumunuzu silebilirsiniz.');
  }

  const deletedPhotos = normalizePhotoList(parseJsonStringArray(existing.photos_json));
  const deletedReceipt = String(existing.receipt_image || '').trim();
  const placeCoverRow = placeCoverRes.rows[0];
  const currentCover = String(placeCoverRow?.cover_image || '');
  const currentCoverOwner = currentCover
    ? String(placeCoverRow?.cover_image_owner_id || placeCoverRow?.owner_id || '')
    : '';
  const shouldClearCover =
    Boolean(currentCover) &&
    currentCoverOwner === reviewOwnerId &&
    deletedPhotos.some((p) => isSameStoredImageUrl(p, currentCover));

  const deleteStmts = [
    { sql: `DELETE FROM review_likes WHERE review_id = ?`, args: [reviewId] },
    { sql: `DELETE FROM reviews WHERE id = ? AND place_id = ?`, args: [reviewId, placeId] },
  ];
  if (shouldClearCover) {
    deleteStmts.push({
      sql: `UPDATE places SET cover_image = '', cover_image_hash = '', cover_image_owner_id = '' WHERE id = ?`,
      args: [placeId],
    });
  }

  await client.batch(deleteStmts, 'write');

  if (isAdmin && reviewOwnerId !== userId) {
    await recordAdminAuditLog(client, {
      adminUid: userId,
      adminName,
      action: 'admin_delete_review',
      targetType: 'review',
      targetId: reviewId,
      details: {
        placeId,
        originalOwnerId: reviewOwnerId,
        originalAuthorName: String(existing.author_name || 'Kullanıcı'),
      },
    });
  }

  const place = await recomputePlaceAggregates(client, placeId, Date.now());

  const removedBlobCandidates = [
    ...deletedPhotos,
    ...(deletedReceipt ? [deletedReceipt] : []),
    ...(shouldClearCover && currentCover ? [currentCover] : []),
  ];
  if (removedBlobCandidates.length > 0) {
    await cleanupUnreferencedBlobs(client, removedBlobCandidates);
  }

  return { place };
}

export async function togglePlaceFavorite(
  userId: string,
  placeIdRaw: string,
  desiredFavorite?: boolean
): Promise<{ favorited: boolean; favoriteCount: number; favoriteIds: string[] }> {
  const client = await ensureTursoSchema();
  const placeId = assertValidDocId(placeIdRaw, 'mekân');

  if (typeof desiredFavorite === 'boolean') {
    const mutateStmt = desiredFavorite
      ? {
          sql: `INSERT OR IGNORE INTO place_favorites (place_id, user_id, created_at)
                SELECT id, ?, ?
                FROM places
                WHERE id = ? AND NOT (visit_status IN ('wishlist', 'catalog') AND review_count = 0)`,
          args: [userId, Date.now(), placeId],
        }
      : {
          sql: `DELETE FROM place_favorites WHERE place_id = ? AND user_id = ?`,
          args: [placeId, userId],
        };

    const [, , placeRes, countRes, userFavsRes] = await client.batch(
      [
        mutateStmt,
        {
          sql: `UPDATE places
                SET favorite_count = (SELECT COUNT(*) FROM place_favorites WHERE place_id = ?)
                WHERE id = ?`,
          args: [placeId, placeId],
        },
        {
          sql: `SELECT id, visit_status, review_count FROM places WHERE id = ?`,
          args: [placeId],
        },
        {
          sql: `SELECT COUNT(*) AS cnt FROM place_favorites WHERE place_id = ?`,
          args: [placeId],
        },
        {
          sql: `SELECT place_id FROM place_favorites WHERE user_id = ?`,
          args: [userId],
        },
      ],
      'write'
    );

    const placeRow = placeRes.rows[0];
    if (!placeRow) {
      throw new HttpError(404, 'Favoriye eklenecek mekân bulunamadı.');
    }
    const isUnreviewed =
      (placeRow.visit_status === 'wishlist' || placeRow.visit_status === 'catalog') &&
      Number(placeRow.review_count || 0) === 0;
    if (isUnreviewed) {
      throw new HttpError(400, 'Yalnızca gidilen mekânlar favorilere eklenebilir.');
    }

    return {
      favorited: desiredFavorite,
      favoriteCount: Number(countRes.rows[0]?.cnt || 0),
      favoriteIds: userFavsRes.rows.map((r) => String(r.place_id)),
    };
  }

  const [placeRes, existingFavRes] = await client.batch(
    [
      {
        sql: `SELECT id, visit_status, review_count FROM places WHERE id = ?`,
        args: [placeId],
      },
      {
        sql: `SELECT 1 AS ok FROM place_favorites WHERE place_id = ? AND user_id = ?`,
        args: [placeId, userId],
      },
    ],
    'read'
  );

  const placeRow = placeRes.rows[0];
  if (!placeRow) {
    throw new HttpError(404, 'Favoriye eklenecek mekân bulunamadı.');
  }
  const isUnreviewed =
    (placeRow.visit_status === 'wishlist' || placeRow.visit_status === 'catalog') &&
    Number(placeRow.review_count || 0) === 0;
  if (isUnreviewed) {
    throw new HttpError(400, 'Yalnızca gidilen mekânlar favorilere eklenebilir.');
  }

  const currentlyFavorited = existingFavRes.rows.length > 0;
  const targetFavorited = !currentlyFavorited;

  const [, , countRes, userFavsRes] = await client.batch(
    [
      targetFavorited
        ? {
            sql: `INSERT OR IGNORE INTO place_favorites (place_id, user_id, created_at) VALUES (?, ?, ?)`,
            args: [placeId, userId, Date.now()],
          }
        : {
            sql: `DELETE FROM place_favorites WHERE place_id = ? AND user_id = ?`,
            args: [placeId, userId],
          },
      {
        sql: `UPDATE places
              SET favorite_count = (SELECT COUNT(*) FROM place_favorites WHERE place_id = ?)
              WHERE id = ?`,
        args: [placeId, placeId],
      },
      {
        sql: `SELECT COUNT(*) AS cnt FROM place_favorites WHERE place_id = ?`,
        args: [placeId],
      },
      {
        sql: `SELECT place_id FROM place_favorites WHERE user_id = ?`,
        args: [userId],
      },
    ],
    'write'
  );

  return {
    favorited: targetFavorited,
    favoriteCount: Number(countRes.rows[0]?.cnt || 0),
    favoriteIds: userFavsRes.rows.map((r) => String(r.place_id)),
  };
}

export const VISIT_COOLDOWN_MS = 3 * 60 * 60 * 1000; // 3 saat

function formatServerCooldownRemaining(remainingMs: number): string {
  const totalMinutes = Math.max(1, Math.ceil(remainingMs / 60000));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours > 0 && minutes > 0) return `${hours} sa ${minutes} dk`;
  if (hours > 0) return `${hours} sa`;
  return `${minutes} dk`;
}

export async function incrementPlaceVisit(
  userId: string,
  placeIdRaw: string
): Promise<
  | {
      ok: true;
      placeId: string;
      count: number;
      lastVisitedAt: number;
      nextAllowedAt: number;
    }
  | {
      ok: false;
      status: 429;
      placeId: string;
      count: number;
      lastVisitedAt: number;
      nextAllowedAt: number;
      retryAfterMs: number;
      error: string;
    }
> {
  const client = await ensureTursoSchema();
  const placeId = assertValidDocId(placeIdRaw, 'mekân');

  const [placeRes, reviewedRes] = await client.batch(
    [
      {
        sql: `SELECT id, owner_id, visit_status, review_count FROM places WHERE id = ?`,
        args: [placeId],
      },
      {
        sql: `SELECT 1 AS ok FROM reviews WHERE place_id = ? AND owner_id = ? LIMIT 1`,
        args: [placeId, userId],
      },
    ],
    'read'
  );

  const placeRow = placeRes.rows[0];
  if (!placeRow) {
    throw new HttpError(404, 'Mekân bulunamadı.');
  }

  const isUnreviewed =
    (placeRow.visit_status === 'wishlist' || placeRow.visit_status === 'catalog') &&
    Number(placeRow.review_count || 0) === 0;
  const isUserVisited =
    (String(placeRow.owner_id || '') === userId && placeRow.visit_status === 'visited') ||
    reviewedRes.rows.length > 0;

  if (isUnreviewed || !isUserVisited) {
    throw new HttpError(400, 'Gidilme sayacı yalnızca gidilen mekânlar için artırılabilir.');
  }

  const nowMs = Date.now();
  const writeRes = await client.execute({
    sql: `INSERT INTO place_visits (place_id, user_id, visit_count, last_visited_at, created_at, updated_at)
          VALUES (?, ?, 2, ?, ?, ?)
          ON CONFLICT(place_id, user_id) DO UPDATE SET
            visit_count = place_visits.visit_count + 1,
            last_visited_at = excluded.last_visited_at,
            updated_at = excluded.updated_at
          WHERE (? - place_visits.last_visited_at) >= ?`,
    args: [placeId, userId, nowMs, nowMs, nowMs, nowMs, VISIT_COOLDOWN_MS],
  });

  const currentRes = await client.execute({
    sql: `SELECT visit_count, last_visited_at FROM place_visits WHERE place_id = ? AND user_id = ?`,
    args: [placeId, userId],
  });
  const currentRow = currentRes.rows[0];
  const count = Math.max(1, Number(currentRow?.visit_count ?? 2));
  const lastVisitedAt = Number(currentRow?.last_visited_at ?? nowMs);
  const nextAllowedAt = lastVisitedAt + VISIT_COOLDOWN_MS;

  if (Number(writeRes.rowsAffected || 0) === 0) {
    const retryAfterMs = Math.max(1000, nextAllowedAt - nowMs);
    return {
      ok: false,
      status: 429,
      placeId,
      count,
      lastVisitedAt,
      nextAllowedAt,
      retryAfterMs,
      error: `Gidilme sayacı ${formatServerCooldownRemaining(retryAfterMs)} sonra tekrar artırılabilir.`,
    };
  }

  return {
    ok: true,
    placeId,
    count,
    lastVisitedAt,
    nextAllowedAt,
  };
}

export async function clearPlaceFavoritesAsAdmin(
  adminUid: string,
  adminName: string,
  placeIdRaw: string
): Promise<{ clearedCount: number; favoriteCount: number; favoriteIds: string[] }> {
  const client = await ensureTursoSchema();
  await ensureLegacyOwnerUidsConsolidated(client);
  const placeId = assertValidDocId(placeIdRaw, 'mekân');

  const [placeRes, existingFavUsersRes] = await client.batch(
    [
      {
        sql: `SELECT id, name FROM places WHERE id = ?`,
        args: [placeId],
      },
      {
        sql: `SELECT user_id FROM place_favorites WHERE place_id = ?`,
        args: [placeId],
      },
    ],
    'read'
  );

  const placeRow = placeRes.rows[0];
  if (!placeRow) {
    throw new HttpError(404, 'Favorileri temizlenecek mekân bulunamadı.');
  }

  const clearedUserIds = existingFavUsersRes.rows
    .map((r) => String(r.user_id || ''))
    .filter(Boolean);

  const [, , userFavsRes] = await client.batch(
    [
      {
        sql: `DELETE FROM place_favorites WHERE place_id = ?`,
        args: [placeId],
      },
      {
        sql: `UPDATE places SET favorite_count = 0 WHERE id = ?`,
        args: [placeId],
      },
      {
        sql: `SELECT place_id FROM place_favorites WHERE user_id = ?`,
        args: [adminUid],
      },
    ],
    'write'
  );

  await recordAdminAuditLog(client, {
    adminUid,
    adminName,
    action: 'admin_clear_place_favorites',
    targetType: 'place',
    targetId: placeId,
    details: {
      placeName: String(placeRow.name || ''),
      clearedCount: clearedUserIds.length,
      clearedUserIds: clearedUserIds.slice(0, 50),
    },
  });

  return {
    clearedCount: clearedUserIds.length,
    favoriteCount: 0,
    favoriteIds: userFavsRes.rows.map((r) => String(r.place_id)),
  };
}

export async function toggleReviewLike(
  userId: string,
  placeIdRaw: string,
  reviewIdRaw: string,
  desiredLiked?: boolean
): Promise<{ liked: boolean; likeCount: number; placeLikeCount: number; likedKeys: string[] }> {
  const client = await ensureTursoSchema();
  const placeId = assertValidDocId(placeIdRaw, 'mekân');
  const reviewId = assertValidDocId(reviewIdRaw, 'yorum');

  const [reviewRes, existingLikeRes] = await client.batch(
    [
      {
        sql: `SELECT id, owner_id FROM reviews WHERE id = ? AND place_id = ?`,
        args: [reviewId, placeId],
      },
      {
        sql: `SELECT 1 AS ok FROM review_likes WHERE review_id = ? AND user_id = ?`,
        args: [reviewId, userId],
      },
    ],
    'read'
  );

  const reviewRow = reviewRes.rows[0];
  if (!reviewRow) {
    throw new HttpError(404, 'Beğenilecek yorum bulunamadı.');
  }
  if (String(reviewRow.owner_id) === userId) {
    throw new HttpError(400, 'Kendi yorumunuzu beğenemezsiniz.');
  }

  const currentlyLiked = existingLikeRes.rows.length > 0;
  const targetLiked = typeof desiredLiked === 'boolean' ? desiredLiked : !currentlyLiked;

  if (targetLiked === currentlyLiked) {
    const [revCntRes, placeCntRes, userLikesRes] = await client.batch(
      [
        { sql: `SELECT like_count FROM reviews WHERE id = ?`, args: [reviewId] },
        { sql: `SELECT like_count FROM places WHERE id = ?`, args: [placeId] },
        { sql: `SELECT place_id, review_id FROM review_likes WHERE user_id = ?`, args: [userId] },
      ],
      'read'
    );
    return {
      liked: targetLiked,
      likeCount: Number(revCntRes.rows[0]?.like_count || 0),
      placeLikeCount: Number(placeCntRes.rows[0]?.like_count || 0),
      likedKeys: userLikesRes.rows.map((r) => `${String(r.place_id)}:${String(r.review_id)}`),
    };
  }

  const [, , , revCntRes, placeCntRes, userLikesRes] = await client.batch(
    [
      targetLiked
        ? {
            sql: `INSERT OR IGNORE INTO review_likes (review_id, place_id, user_id, created_at) VALUES (?, ?, ?, ?)`,
            args: [reviewId, placeId, userId, Date.now()],
          }
        : {
            sql: `DELETE FROM review_likes WHERE review_id = ? AND user_id = ?`,
            args: [reviewId, userId],
          },
      {
        sql: `UPDATE reviews
              SET like_count = (SELECT COUNT(*) FROM review_likes WHERE review_id = ?)
              WHERE id = ?`,
        args: [reviewId, reviewId],
      },
      {
        sql: `UPDATE places
              SET like_count = (SELECT COALESCE(SUM(like_count), 0) FROM reviews WHERE place_id = ?)
              WHERE id = ?`,
        args: [placeId, placeId],
      },
      { sql: `SELECT like_count FROM reviews WHERE id = ?`, args: [reviewId] },
      { sql: `SELECT like_count FROM places WHERE id = ?`, args: [placeId] },
      { sql: `SELECT place_id, review_id FROM review_likes WHERE user_id = ?`, args: [userId] },
    ],
    'write'
  );

  return {
    liked: targetLiked,
    likeCount: Number(revCntRes.rows[0]?.like_count || 0),
    placeLikeCount: Number(placeCntRes.rows[0]?.like_count || 0),
    likedKeys: userLikesRes.rows.map((r) => `${String(r.place_id)}:${String(r.review_id)}`),
  };
}

export async function addOrMarkWishlist(
  userId: string,
  authorName: string,
  payload: Record<string, unknown>
): Promise<void> {
  const client = await ensureTursoSchema();
  const mode = payload.mode === 'revertVisited' ? 'revertVisited' : 'addExisting';
  const source = (payload.place || payload) as Record<string, unknown>;
  const placeId = assertValidDocId(source.id ?? payload.placeId, 'mekân');
  const now = Date.now();

  const rawName = typeof source.name === 'string' ? toTurkishTitleCase(source.name) : '';
  const cleanName = (rawName.length >= SERVER_LIMITS.NAME_MIN ? rawName : 'Mekan').slice(
    0,
    SERVER_LIMITS.NAME_MAX
  );
  const cleanCategory = normalizeCategory(source.category);
  const { cuisineTypes, cuisineType } = normalizeCuisineTags(
    source.cuisineTypes,
    source.cuisineType
  );
  const cleanArea =
    typeof source.locationArea === 'string'
      ? source.locationArea.trim().slice(0, SERVER_LIMITS.LOCATION_AREA_MAX)
      : '';
  const cleanLat = normalizeCoord(source.lat, -90, 90);
  const cleanLng = normalizeCoord(source.lng, -180, 180);
  const cleanMapsUrl = normalizeSafeUrl(source.mapsUrl, SERVER_LIMITS.MAPS_URL_MAX);
  const cleanPromoUrl = normalizeSafeUrl(source.promoUrl, SERVER_LIMITS.PROMO_URL_MAX);
  const cleanPhone = normalizePhone(source.phone);
  const cleanExtraInfo =
    typeof source.extraInfo === 'string'
      ? source.extraInfo.trim().slice(0, SERVER_LIMITS.EXTRA_INFO_MAX)
      : '';
  let cleanCover = '';
  if (typeof source.coverImage === 'string' && source.coverImage.trim()) {
    const rawSourceCover = source.coverImage.trim();
    if (parseInternalImageRef(rawSourceCover)) {
      cleanCover = '';
    } else {
      cleanCover = normalizePersistedImageUrl(rawSourceCover, 'kapak fotoğrafı');
    }
  }

  if (mode === 'revertVisited') {
    const revertedBlobCandidates: string[] = [];
    if (isBlobStorageConfigured()) {
      const revertedRevMediaRes = await client.execute({
        sql: `SELECT photos_json, receipt_image FROM reviews WHERE place_id = ? AND owner_id = ?`,
        args: [placeId, userId],
      });
      for (const r of revertedRevMediaRes.rows) {
        revertedBlobCandidates.push(...parseJsonStringArray(r.photos_json));
        if (r.receipt_image) revertedBlobCandidates.push(String(r.receipt_image));
      }
    }

    await client.batch(
      [
        {
          sql: `DELETE FROM place_favorites WHERE place_id = ? AND user_id = ?`,
          args: [placeId, userId],
        },
        {
          sql: `DELETE FROM review_likes WHERE review_id IN (SELECT id FROM reviews WHERE place_id = ? AND owner_id = ?)`,
          args: [placeId, userId],
        },
        {
          sql: `DELETE FROM reviews WHERE place_id = ? AND owner_id = ?`,
          args: [placeId, userId],
        },
      ],
      'write'
    );
    await recomputePlaceAggregates(client, placeId, now);
    if (revertedBlobCandidates.length > 0) {
      await cleanupUnreferencedBlobs(client, revertedBlobCandidates);
    }
  }

  const placeMetaRes = await client.execute({
    sql: `SELECT cover_image, cover_image_owner_id, maps_url, maps_url_owner_id, promo_url, promo_url_owner_id, promo_links_json, phone, phone_owner_id, owner_id, author_name, created_at FROM places WHERE id = ?`,
    args: [placeId],
  });
  const placeMetaRow = placeMetaRes.rows[0];
  const effectiveCover = cleanCover || String(placeMetaRow?.cover_image || '');
  const effectiveCoverOwner = effectiveCover
    ? String(
        placeMetaRow?.cover_image_owner_id ||
          (typeof source.coverImageOwnerId === 'string' ? source.coverImageOwnerId : '') ||
          placeMetaRow?.owner_id ||
          (typeof source.ownerId === 'string' ? source.ownerId : '') ||
          userId
      )
    : '';
  const effectiveMapsUrl = String(placeMetaRow?.maps_url || cleanMapsUrl || '');
  const effectiveMapsOwner = effectiveMapsUrl
    ? String(
        placeMetaRow?.maps_url_owner_id ||
          (typeof source.mapsUrlOwnerId === 'string' ? source.mapsUrlOwnerId : '') ||
          placeMetaRow?.owner_id ||
          (typeof source.ownerId === 'string' ? source.ownerId : '') ||
          userId
      )
    : '';
  const effectivePromoLinks = normalizePromoLinks(
    placeMetaRow?.promo_links_json ?? source.promoLinks,
    placeMetaRow?.promo_url || cleanPromoUrl,
    placeMetaRow?.promo_url_owner_id ?? source.promoUrlOwnerId,
    String(
      placeMetaRow?.owner_id ||
        (typeof source.ownerId === 'string' ? source.ownerId : '') ||
        userId
    ),
    String(placeMetaRow?.author_name || authorName),
    Number(placeMetaRow?.created_at || now)
  );
  const effectivePromoUrl = effectivePromoLinks[0]?.url || '';
  const effectivePromoOwner = effectivePromoLinks[0]?.ownerId || '';
  const effectivePromoLinksJson = JSON.stringify(effectivePromoLinks);

  const effectivePhone = normalizePhone(placeMetaRow?.phone || cleanPhone || '');
  const effectivePhoneOwner = effectivePhone
    ? String(
        placeMetaRow?.phone_owner_id ||
          (typeof source.phoneOwnerId === 'string' ? source.phoneOwnerId : '') ||
          placeMetaRow?.owner_id ||
          (typeof source.ownerId === 'string' ? source.ownerId : '') ||
          userId
      )
    : '';
  const effectiveCoverHash = computeStoredImageMeta(effectiveCover);

  await client.execute({
    sql: `INSERT INTO user_wishlist (
            user_id, place_id, owner_id, author_name, name, category,
            cuisine_type, cuisine_types_json, location_area, lat, lng,
            maps_url, maps_url_owner_id, promo_url, promo_url_owner_id, promo_links_json,
            phone, phone_owner_id,
            extra_info, cover_image, cover_image_hash, cover_image_owner_id, latest_comment,
            created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?)
          ON CONFLICT(user_id, place_id) DO UPDATE SET
            name = excluded.name,
            category = excluded.category,
            cuisine_type = excluded.cuisine_type,
            cuisine_types_json = excluded.cuisine_types_json,
            location_area = excluded.location_area,
            lat = excluded.lat,
            lng = excluded.lng,
            maps_url = excluded.maps_url,
            maps_url_owner_id = excluded.maps_url_owner_id,
            promo_url = excluded.promo_url,
            promo_url_owner_id = excluded.promo_url_owner_id,
            promo_links_json = excluded.promo_links_json,
            phone = excluded.phone,
            phone_owner_id = excluded.phone_owner_id,
            extra_info = excluded.extra_info,
            cover_image = excluded.cover_image,
            cover_image_hash = excluded.cover_image_hash,
            cover_image_owner_id = excluded.cover_image_owner_id,
            updated_at = excluded.updated_at`,
    args: [
      userId,
      placeId,
      userId,
      authorName,
      cleanName,
      cleanCategory,
      cuisineType,
      JSON.stringify(cuisineTypes),
      cleanArea,
      cleanLat,
      cleanLng,
      effectiveMapsUrl,
      effectiveMapsOwner,
      effectivePromoUrl,
      effectivePromoOwner,
      effectivePromoLinksJson,
      effectivePhone,
      effectivePhoneOwner,
      cleanExtraInfo,
      effectiveCover,
      effectiveCoverHash,
      effectiveCoverOwner,
      now,
      now,
    ],
  });
}

export async function removeFromWishlist(userId: string, placeIdRaw: string): Promise<void> {
  const client = await ensureTursoSchema();
  const placeId = assertValidDocId(placeIdRaw, 'mekân');
  await client.execute({
    sql: `DELETE FROM user_wishlist WHERE user_id = ? AND place_id = ?`,
    args: [userId, placeId],
  });
}

export async function getMigrationCounts(userId?: string | null): Promise<{
  placesCount: number;
  reviewsCount: number;
  favoritesCount: number;
  myFavoritesCount: number;
  myWishlistCount: number;
}> {
  const client = await ensureTursoSchema();
  const readStmts = [
    { sql: `SELECT COUNT(*) AS cnt FROM places`, args: [] as Array<string | number | null> },
    { sql: `SELECT COUNT(*) AS cnt FROM reviews`, args: [] as Array<string | number | null> },
    { sql: `SELECT COUNT(*) AS cnt FROM place_favorites`, args: [] as Array<string | number | null> },
  ];
  if (userId) {
    readStmts.push(
      { sql: `SELECT COUNT(*) AS cnt FROM place_favorites WHERE user_id = ?`, args: [userId] },
      { sql: `SELECT COUNT(*) AS cnt FROM user_wishlist WHERE user_id = ?`, args: [userId] }
    );
  }
  const results = await client.batch(readStmts, 'read');

  return {
    placesCount: Number(results[0]?.rows[0]?.cnt || 0),
    reviewsCount: Number(results[1]?.rows[0]?.cnt || 0),
    favoritesCount: Number(results[2]?.rows[0]?.cnt || 0),
    myFavoritesCount: userId ? Number(results[3]?.rows[0]?.cnt || 0) : 0,
    myWishlistCount: userId ? Number(results[4]?.rows[0]?.cnt || 0) : 0,
  };
}

export interface MigrationChunkInput {
  places?: Array<Record<string, unknown>>;
  reviews?: Array<Record<string, unknown>>;
  wishlistPlaces?: Array<Record<string, unknown>>;
  favoritePlaceIds?: unknown[];
  likedReviewKeys?: unknown[];
}

export async function migrateChunkToTurso(
  userId: string,
  authorName: string,
  chunk: MigrationChunkInput
): Promise<{
  placesUpserted: number;
  reviewsUpserted: number;
  wishlistUpserted: number;
  favoritesUpserted: number;
  reviewLikesUpserted: number;
}> {
  const client = await ensureTursoSchema();
  const now = Date.now();
  const affectedPlaceIds = new Set<string>();

  let placesUpserted = 0;
  let reviewsUpserted = 0;
  let wishlistUpserted = 0;
  let favoritesUpserted = 0;
  let reviewLikesUpserted = 0;

  const placesList = Array.isArray(chunk.places) ? chunk.places.slice(0, 25) : [];
  if (placesList.length > 0) {
    const placeStmts = [];
    for (const raw of placesList) {
      if (!raw || typeof raw !== 'object') continue;
      const placeId = assertValidDocId(raw.id, 'mekân');
      const rawName = typeof raw.name === 'string' ? raw.name.trim() : '';
      if (rawName.length < SERVER_LIMITS.NAME_MIN) continue;

      const ownerId =
        typeof raw.ownerId === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(raw.ownerId)
          ? raw.ownerId
          : userId;
      const pAuthor =
        typeof raw.authorName === 'string' && raw.authorName.trim()
          ? raw.authorName.trim().slice(0, SERVER_LIMITS.AUTHOR_NAME_MAX)
          : authorName;
      const cleanName = toTurkishTitleCase(rawName).slice(0, SERVER_LIMITS.NAME_MAX);
      const cleanCategory = normalizeCategory(raw.category);
      const { cuisineTypes, cuisineType } = normalizeCuisineTags(raw.cuisineTypes, raw.cuisineType);
      const cleanArea =
        typeof raw.locationArea === 'string'
          ? raw.locationArea.trim().slice(0, SERVER_LIMITS.LOCATION_AREA_MAX)
          : '';
      const cleanLat = normalizeCoord(raw.lat, -90, 90);
      const cleanLng = normalizeCoord(raw.lng, -180, 180);
      const cleanMapsUrl = normalizeSafeUrl(raw.mapsUrl, SERVER_LIMITS.MAPS_URL_MAX);
      const cleanMapsUrlOwnerId = cleanMapsUrl
        ? typeof raw.mapsUrlOwnerId === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(raw.mapsUrlOwnerId)
          ? raw.mapsUrlOwnerId
          : ownerId
        : '';
      const promoLinks = normalizePromoLinks(
        raw.promoLinks,
        raw.promoUrl,
        raw.promoUrlOwnerId,
        ownerId,
        pAuthor,
        normalizeTimestamp(raw.createdAt, now)
      );
      const cleanPromoUrl = promoLinks[0]?.url || '';
      const cleanPromoUrlOwnerId = promoLinks[0]?.ownerId || '';
      const promoLinksJson = JSON.stringify(promoLinks);
      const cleanPhone = normalizePhone(raw.phone);
      const cleanPhoneOwnerId = cleanPhone
        ? typeof raw.phoneOwnerId === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(raw.phoneOwnerId)
          ? raw.phoneOwnerId
          : ownerId
        : '';
      const cleanExtraInfo =
        typeof raw.extraInfo === 'string'
          ? raw.extraInfo.trim().slice(0, SERVER_LIMITS.EXTRA_INFO_MAX)
          : '';
      const cleanCover = await resolveMigrationOrImportImageUrl(raw.coverImage, ownerId);
      const cleanCoverOwnerId = cleanCover
        ? typeof raw.coverImageOwnerId === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(raw.coverImageOwnerId)
          ? raw.coverImageOwnerId
          : ownerId
        : '';
      const cleanComment =
        typeof raw.latestComment === 'string'
          ? raw.latestComment.trim().slice(0, SERVER_LIMITS.COMMENT_MAX)
          : '';
      const reviewCount = Math.max(0, Math.round(Number(raw.reviewCount || 0)));
      const visitStatus =
        reviewCount === 0
          ? raw.visitStatus === 'catalog'
            ? 'catalog'
            : 'wishlist'
          : 'visited';
      const avgRating = Number(raw.avgRating || 0);
      const ratingSum = Number(raw.ratingSum || 0);
      const avgPriceRating = Number(raw.avgPriceRating || 0);
      const priceRatingCount = Math.max(0, Math.round(Number(raw.priceRatingCount || 0)));
      const priceRatingSum = Number(raw.priceRatingSum || 0);
      const visitorCount = Math.max(0, Math.round(Number(raw.visitorCount || 0)));
      const hasReceipt = raw.hasReceipt === true ? 1 : 0;
      const likeCount = Math.max(0, Math.round(Number(raw.likeCount || 0)));
      const createdAt = normalizeTimestamp(raw.createdAt, now);
      const updatedAt = normalizeTimestamp(raw.updatedAt, createdAt);

      const cleanCoverHash = computeStoredImageMeta(cleanCover);
      placeStmts.push({
        sql: `INSERT INTO places (
                id, owner_id, author_name, name, category, visit_status,
                cuisine_type, cuisine_types_json, location_area, lat, lng,
                maps_url, maps_url_owner_id, promo_url, promo_url_owner_id, promo_links_json,
                phone, phone_owner_id,
                extra_info, cover_image, cover_image_hash, cover_image_owner_id, latest_comment,
                avg_rating, review_count, rating_sum, avg_price_rating,
                price_rating_count, price_rating_sum, visitor_count,
                has_receipt, like_count, created_at, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(id) DO UPDATE SET
                name = excluded.name,
                category = excluded.category,
                cuisine_type = excluded.cuisine_type,
                cuisine_types_json = excluded.cuisine_types_json,
                location_area = excluded.location_area,
                lat = excluded.lat,
                lng = excluded.lng,
                maps_url = excluded.maps_url,
                maps_url_owner_id = CASE WHEN excluded.maps_url != '' THEN excluded.maps_url_owner_id ELSE '' END,
                promo_url = excluded.promo_url,
                promo_url_owner_id = CASE WHEN excluded.promo_url != '' THEN excluded.promo_url_owner_id ELSE '' END,
                promo_links_json = excluded.promo_links_json,
                phone = CASE WHEN excluded.phone != '' THEN excluded.phone ELSE places.phone END,
                phone_owner_id = CASE WHEN excluded.phone != '' THEN excluded.phone_owner_id ELSE places.phone_owner_id END,
                extra_info = excluded.extra_info,
                cover_image = CASE WHEN excluded.cover_image != '' THEN excluded.cover_image ELSE places.cover_image END,
                cover_image_hash = CASE WHEN excluded.cover_image != '' THEN excluded.cover_image_hash ELSE places.cover_image_hash END,
                cover_image_owner_id = CASE WHEN excluded.cover_image != '' THEN excluded.cover_image_owner_id ELSE places.cover_image_owner_id END
              WHERE places.updated_at <= excluded.updated_at`,
        args: [
          placeId,
          ownerId,
          pAuthor,
          cleanName,
          cleanCategory,
          visitStatus,
          cuisineType,
          JSON.stringify(cuisineTypes),
          cleanArea,
          cleanLat,
          cleanLng,
          cleanMapsUrl,
          cleanMapsUrlOwnerId,
          cleanPromoUrl,
          cleanPromoUrlOwnerId,
          promoLinksJson,
          cleanPhone,
          cleanPhoneOwnerId,
          cleanExtraInfo,
          cleanCover,
          cleanCoverHash,
          cleanCoverOwnerId,
          cleanComment,
          avgRating,
          reviewCount,
          ratingSum,
          avgPriceRating,
          priceRatingCount,
          priceRatingSum,
          visitorCount,
          hasReceipt,
          likeCount,
          createdAt,
          updatedAt,
        ],
      });
      affectedPlaceIds.add(placeId);
      placesUpserted += 1;
    }

    if (placeStmts.length > 0) {
      await client.batch(placeStmts, 'write');
    }
  }

  const reviewsList = Array.isArray(chunk.reviews) ? chunk.reviews.slice(0, 100) : [];
  if (reviewsList.length > 0) {
    const revStmts = [];
    for (const raw of reviewsList) {
      if (!raw || typeof raw !== 'object') continue;
      const reviewId = assertValidDocId(raw.id, 'yorum');
      const placeId = assertValidDocId(raw.placeId, 'mekân');
      const ownerId =
        typeof raw.ownerId === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(raw.ownerId)
          ? raw.ownerId
          : userId;
      const rAuthor =
        typeof raw.authorName === 'string' && raw.authorName.trim()
          ? raw.authorName.trim().slice(0, SERVER_LIMITS.AUTHOR_NAME_MAX)
          : authorName;
      const rating = normalizeRating(raw.rating, 5);
      const priceRating = normalizeOptionalRating(raw.priceRating);
      const rawComment =
        typeof raw.comment === 'string'
          ? raw.comment.trim().slice(0, SERVER_LIMITS.COMMENT_MAX)
          : '';
      const comment = rawComment.length >= SERVER_LIMITS.COMMENT_MIN ? rawComment : 'Ziyaret notu';
      const photos = await resolveMigrationOrImportPhotoList(raw.photos, ownerId);
      const receiptImage = await resolveMigrationOrImportImageUrl(raw.receiptImage, ownerId);
      const receiptNote =
        typeof raw.receiptNote === 'string'
          ? raw.receiptNote.trim().slice(0, SERVER_LIMITS.RECEIPT_NOTE_MAX)
          : '';
      const socialUrls = normalizeReviewSocialUrlsFromDb(raw.socialUrls, raw.socialUrl);
      const socialUrl = socialUrls[0] || '';
      const likeCount = Math.max(0, Math.round(Number(raw.likeCount || 0)));
      const createdAt = normalizeTimestamp(raw.createdAt, now);
      const updatedAt = normalizeTimestamp(raw.updatedAt, createdAt);

      const photosHashesJson = computeStoredPhotoListMeta(photos);
      const receiptImageHash = computeStoredImageMeta(receiptImage);

      revStmts.push({
        sql: `INSERT INTO reviews (
                id, place_id, owner_id, author_name, rating, price_rating,
                comment, photos_json, photos_hashes_json, receipt_image, receipt_image_hash, receipt_note, social_url, social_urls_json, like_count,
                created_at, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(id) DO UPDATE SET
                rating = excluded.rating,
                price_rating = excluded.price_rating,
                comment = excluded.comment,
                photos_json = excluded.photos_json,
                photos_hashes_json = excluded.photos_hashes_json,
                receipt_image = excluded.receipt_image,
                receipt_image_hash = excluded.receipt_image_hash,
                receipt_note = excluded.receipt_note,
                social_url = COALESCE(NULLIF(excluded.social_url, ''), reviews.social_url),
                social_urls_json = CASE WHEN excluded.social_urls_json != '[]' THEN excluded.social_urls_json ELSE reviews.social_urls_json END,
                like_count = MAX(reviews.like_count, excluded.like_count),
                updated_at = MAX(reviews.updated_at, excluded.updated_at)`,
        args: [
          reviewId,
          placeId,
          ownerId,
          rAuthor,
          rating,
          priceRating ?? null,
          comment,
          JSON.stringify(photos),
          photosHashesJson,
          receiptImage,
          receiptImageHash,
          receiptNote,
          socialUrl,
          JSON.stringify(socialUrls),
          likeCount,
          createdAt,
          updatedAt,
        ],
      });
      affectedPlaceIds.add(placeId);
      reviewsUpserted += 1;
    }

    if (revStmts.length > 0) {
      await client.batch(revStmts, 'write');
    }
  }

  for (const pid of affectedPlaceIds) {
    await recomputePlaceAggregates(client, pid, now, true);
  }

  const wishlistList = Array.isArray(chunk.wishlistPlaces) ? chunk.wishlistPlaces.slice(0, 100) : [];
  if (wishlistList.length > 0) {
    const wishStmts = [];
    for (const raw of wishlistList) {
      if (!raw || typeof raw !== 'object') continue;
      const placeId = assertValidDocId(raw.id, 'mekân');
      const rawName = typeof raw.name === 'string' ? toTurkishTitleCase(raw.name) : '';
      const cleanName = (rawName.length >= SERVER_LIMITS.NAME_MIN ? rawName : 'Mekan').slice(
        0,
        SERVER_LIMITS.NAME_MAX
      );
      const cleanCategory = normalizeCategory(raw.category);
      const { cuisineTypes, cuisineType } = normalizeCuisineTags(raw.cuisineTypes, raw.cuisineType);
      const cleanArea =
        typeof raw.locationArea === 'string'
          ? raw.locationArea.trim().slice(0, SERVER_LIMITS.LOCATION_AREA_MAX)
          : '';
      const cleanLat = normalizeCoord(raw.lat, -90, 90);
      const cleanLng = normalizeCoord(raw.lng, -180, 180);
      const cleanMapsUrl = normalizeSafeUrl(raw.mapsUrl, SERVER_LIMITS.MAPS_URL_MAX);
      const cleanMapsUrlOwnerId = cleanMapsUrl
        ? typeof raw.mapsUrlOwnerId === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(raw.mapsUrlOwnerId)
          ? raw.mapsUrlOwnerId
          : userId
        : '';
      const promoLinks = normalizePromoLinks(
        raw.promoLinks,
        raw.promoUrl,
        raw.promoUrlOwnerId,
        userId,
        authorName,
        normalizeTimestamp(raw.createdAt, now)
      );
      const cleanPromoUrl = promoLinks[0]?.url || '';
      const cleanPromoUrlOwnerId = promoLinks[0]?.ownerId || '';
      const promoLinksJson = JSON.stringify(promoLinks);
      const cleanPhone = normalizePhone(raw.phone);
      const cleanPhoneOwnerId = cleanPhone
        ? typeof raw.phoneOwnerId === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(raw.phoneOwnerId)
          ? raw.phoneOwnerId
          : userId
        : '';
      const cleanExtraInfo =
        typeof raw.extraInfo === 'string'
          ? raw.extraInfo.trim().slice(0, SERVER_LIMITS.EXTRA_INFO_MAX)
          : '';
      const cleanCover = await resolveMigrationOrImportImageUrl(raw.coverImage, userId);
      const cleanCoverOwnerId = cleanCover
        ? typeof raw.coverImageOwnerId === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(raw.coverImageOwnerId)
          ? raw.coverImageOwnerId
          : userId
        : '';
      const cleanComment =
        typeof raw.latestComment === 'string'
          ? raw.latestComment.trim().slice(0, SERVER_LIMITS.COMMENT_MAX)
          : '';
      const createdAt = normalizeTimestamp(raw.createdAt, now);
      const updatedAt = normalizeTimestamp(raw.updatedAt, createdAt);

      const cleanCoverHash = computeStoredImageMeta(cleanCover);

      wishStmts.push({
        sql: `INSERT INTO user_wishlist (
                user_id, place_id, owner_id, author_name, name, category,
                cuisine_type, cuisine_types_json, location_area, lat, lng,
                maps_url, maps_url_owner_id, promo_url, promo_url_owner_id, promo_links_json,
                phone, phone_owner_id,
                extra_info, cover_image, cover_image_hash, cover_image_owner_id, latest_comment,
                created_at, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(user_id, place_id) DO NOTHING`,
        args: [
          userId,
          placeId,
          userId,
          authorName,
          cleanName,
          cleanCategory,
          cuisineType,
          JSON.stringify(cuisineTypes),
          cleanArea,
          cleanLat,
          cleanLng,
          cleanMapsUrl,
          cleanMapsUrlOwnerId,
          cleanPromoUrl,
          cleanPromoUrlOwnerId,
          promoLinksJson,
          cleanPhone,
          cleanPhoneOwnerId,
          cleanExtraInfo,
          cleanCover,
          cleanCoverHash,
          cleanCoverOwnerId,
          cleanComment,
          createdAt,
          updatedAt,
        ],
      });
      wishlistUpserted += 1;
    }

    if (wishStmts.length > 0) {
      await client.batch(wishStmts, 'write');
    }
  }

  const favIds = Array.isArray(chunk.favoritePlaceIds) ? chunk.favoritePlaceIds.slice(0, 500) : [];
  if (favIds.length > 0) {
    const validFavIds: string[] = [];
    const favStmts = [];
    for (const id of favIds) {
      if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(id)) continue;
      validFavIds.push(id);
      favStmts.push({
        sql: `INSERT OR IGNORE INTO place_favorites (place_id, user_id, created_at)
              SELECT id, ?, ? FROM places WHERE id = ? AND NOT (visit_status IN ('wishlist', 'catalog') AND review_count = 0)`,
        args: [userId, now, id],
      });
      favoritesUpserted += 1;
    }
    if (favStmts.length > 0) {
      const uniqueFavIds = Array.from(new Set(validFavIds));
      const placeholders = uniqueFavIds.map(() => '?').join(', ');
      favStmts.push({
        sql: `UPDATE places
              SET favorite_count = (SELECT COUNT(*) FROM place_favorites pf WHERE pf.place_id = places.id)
              WHERE id IN (${placeholders})`,
        args: uniqueFavIds,
      });
      await client.batch(favStmts, 'write');
    }
  }

  const likedKeys = Array.isArray(chunk.likedReviewKeys) ? chunk.likedReviewKeys.slice(0, 500) : [];
  if (likedKeys.length > 0) {
    const likeStmts = [];
    for (const k of likedKeys) {
      if (typeof k !== 'string' || !/^[a-zA-Z0-9_-]{1,128}:[a-zA-Z0-9_-]{1,128}$/.test(k)) {
        continue;
      }
      const [placeId, reviewId] = k.split(':');
      likeStmts.push({
        sql: `INSERT OR IGNORE INTO review_likes (review_id, place_id, user_id, created_at)
              SELECT id, place_id, ?, ? FROM reviews WHERE id = ? AND place_id = ? AND owner_id != ?`,
        args: [userId, now, reviewId, placeId, userId],
      });
      reviewLikesUpserted += 1;
    }
    if (likeStmts.length > 0) {
      await client.batch(likeStmts, 'write');
    }
  }

  return {
    placesUpserted,
    reviewsUpserted,
    wishlistUpserted,
    favoritesUpserted,
    reviewLikesUpserted,
  };
}

export async function exportBackupData(userId?: string | null): Promise<{
  version: number;
  exportedAt: string;
  places: PlaceDto[];
  reviews: ReviewDto[];
}> {
  const client = await ensureTursoSchema();
  await ensureLegacyOwnerUidsConsolidated(client);
  const readStmts = [
    {
      sql: `SELECT p.* FROM places p ORDER BY p.updated_at DESC`,
      args: [] as Array<string | number | null>,
    },
    {
      sql: `SELECT * FROM reviews ORDER BY created_at DESC`,
      args: [] as Array<string | number | null>,
    },
  ];
  if (userId) {
    readStmts.push({
      sql: `SELECT * FROM user_wishlist WHERE user_id = ? ORDER BY updated_at DESC`,
      args: [userId],
    });
  }
  const exportRes = await client.batch(readStmts, 'read');
  const placesRes = exportRes[0];
  const reviewsRes = exportRes[1];
  const wishlistRes = userId ? exportRes[2] : { rows: [] };

  const placeMap = new Map<string, PlaceDto>();
  for (const row of placesRes.rows) {
    const p = rowToPlace(row);
    placeMap.set(p.id, p);
  }
  for (const row of wishlistRes.rows) {
    const wp = rowToWishlistPlace(row);
    if (!placeMap.has(wp.id)) {
      placeMap.set(wp.id, wp);
    }
  }

  return {
    version: 6,
    exportedAt: new Date().toISOString(),
    places: Array.from(placeMap.values()),
    reviews: reviewsRes.rows.map((row) => rowToReview(row)),
  };
}

export async function importBackupData(
  userId: string,
  authorName: string,
  places: Array<Record<string, unknown>>,
  reviews: Array<Record<string, unknown>>
): Promise<number> {
  const boundedPlaces = places.slice(0, 250);
  const boundedReviews = reviews.slice(0, 1000);
  const reviewsByPlace = new Map<string, Array<Record<string, unknown>>>();
  for (const r of boundedReviews) {
    if (r && typeof r.placeId === 'string' && typeof r.comment === 'string') {
      const list = reviewsByPlace.get(r.placeId) || [];
      list.push(r);
      reviewsByPlace.set(r.placeId, list);
    }
  }

  let imported = 0;
  for (const p of boundedPlaces) {
    if (!p || typeof p.name !== 'string' || p.name.trim().length < SERVER_LIMITS.NAME_MIN) continue;
    const oldId = typeof p.id === 'string' ? p.id : '';
    const related = reviewsByPlace.get(oldId) || [];
    const firstRev = related[0];
    const isCatalog = p.visitStatus === 'catalog' && related.length === 0;
    const isWishlist = p.visitStatus === 'wishlist' && related.length === 0;
    const isUnreviewed = isCatalog || isWishlist;
    const comment = String(
      firstRev?.comment || p.latestComment || (isUnreviewed ? '' : 'Ziyaret notu')
    ).trim();
    const avgRating = Number(p.avgRating || 0);
    const derivedRating =
      normalizeOptionalRating(firstRev?.rating) ||
      (avgRating >= 4.5 ? 5 : avgRating >= 3.5 ? 4 : avgRating >= 2.5 ? 3 : avgRating >= 1.5 ? 2 : 1);
    const avgPrice = Number(p.avgPriceRating || 0);
    const derivedPrice =
      normalizeOptionalRating(firstRev?.priceRating) ||
      (avgPrice > 0
        ? avgPrice >= 4.5
          ? 5
          : avgPrice >= 3.5
            ? 4
            : avgPrice >= 2.5
              ? 3
              : avgPrice >= 1.5
                ? 2
                : 1
        : undefined);

    const seenSocialKeys = new Set<string>();
    const cleanCardPromo = normalizeSafeUrl(p.promoUrl, SERVER_LIMITS.PROMO_URL_MAX);
    if (cleanCardPromo) seenSocialKeys.add(normalizePromoUrlKey(cleanCardPromo));
    const firstRevSocials = normalizeReviewSocialUrlsFromDb(
      firstRev?.socialUrls,
      firstRev?.socialUrl
    ).filter((u) => {
      const k = normalizeLinkDedupeKey(u);
      if (!k || seenSocialKeys.has(k)) return false;
      seenSocialKeys.add(k);
      return true;
    });

    const rawPlacePhotos = Array.isArray(firstRev?.photos)
      ? firstRev.photos
      : p.coverImage
        ? [p.coverImage]
        : [];
    const importedPhotos = await resolveMigrationOrImportPhotoList(rawPlacePhotos, userId);
    const importedReceiptImage = await resolveMigrationOrImportImageUrl(
      firstRev?.receiptImage,
      userId
    );

    const { placeId } = await createPlace(userId, authorName, {
      name: p.name,
      category: p.category,
      visitStatus: isCatalog ? 'catalog' : isWishlist ? 'wishlist' : 'visited',
      cuisineType: p.cuisineType,
      cuisineTypes: p.cuisineTypes,
      locationArea: p.locationArea,
      lat: p.lat,
      lng: p.lng,
      mapsUrl: p.mapsUrl,
      promoUrl: p.promoUrl,
      phone: p.phone,
      extraInfo: p.extraInfo,
      initialRating: derivedRating,
      initialPriceRating: isUnreviewed ? undefined : derivedPrice,
      initialComment: isUnreviewed ? comment : comment.length >= 2 ? comment : 'Ziyaret notu',
      photos: importedPhotos,
      receiptImage: importedReceiptImage || undefined,
      receiptNote: firstRev?.receiptNote,
      initialSocialUrls: firstRevSocials,
    });

    for (const extraRev of related.slice(1)) {
      const extraSocials = normalizeReviewSocialUrlsFromDb(
        extraRev.socialUrls,
        extraRev.socialUrl
      ).filter((u) => {
        const k = normalizeLinkDedupeKey(u);
        if (!k || seenSocialKeys.has(k)) return false;
        seenSocialKeys.add(k);
        return true;
      });
      const extraPhotos = await resolveMigrationOrImportPhotoList(extraRev.photos, userId);
      const extraReceiptImage = await resolveMigrationOrImportImageUrl(
        extraRev.receiptImage,
        userId
      );

      await addReviewToPlace(userId, authorName, {
        placeId,
        rating: extraRev.rating,
        priceRating: extraRev.priceRating,
        comment:
          typeof extraRev.comment === 'string' && extraRev.comment.trim().length >= 2
            ? extraRev.comment
            : 'Ziyaret notu',
        photos: extraPhotos,
        receiptImage: extraReceiptImage || undefined,
        receiptNote: extraRev.receiptNote,
        ...(extraSocials.length > 0 ? { socialUrls: extraSocials } : {}),
      });
    }

    imported += 1;
  }

  return imported;
}

export interface EditSuggestionDto {
  id: string;
  placeId: string;
  placeName: string;
  requesterUid: string;
  requesterName: string;
  currentCategory: string;
  currentCuisineTypes: string[];
  suggestedCategory: string | null;
  suggestedCuisineTypes: string[] | null;
  note: string;
  status: 'pending' | 'approved' | 'rejected';
  createdAt: number;
  updatedAt: number;
}

const MAX_SUGGESTION_NOTE_LEN = 300;
const MAX_PENDING_SUGGESTIONS_PER_USER = 25;

function rowToEditSuggestion(row: Row): EditSuggestionDto {
  const rawSuggestedCategory = String(row.suggested_category || '').trim();
  const hasSuggestedCuisines =
    row.suggested_cuisine_types_json !== null && row.suggested_cuisine_types_json !== undefined;
  const suggestedCuisines = hasSuggestedCuisines
    ? normalizeCuisineTags(parseJsonStringArray(row.suggested_cuisine_types_json), undefined)
        .cuisineTypes
    : null;
  const currentCuisines = normalizeCuisineTags(
    parseJsonStringArray(row.current_cuisine_types_json),
    row.current_cuisine_type
  ).cuisineTypes;
  const statusRaw = String(row.status || 'pending');
  const status: 'pending' | 'approved' | 'rejected' =
    statusRaw === 'approved' || statusRaw === 'rejected' ? statusRaw : 'pending';

  return {
    id: String(row.id || ''),
    placeId: String(row.place_id || ''),
    placeName: String(row.place_name || ''),
    requesterUid: String(row.requester_uid || ''),
    requesterName: String(row.requester_name || 'Kullanıcı'),
    currentCategory: normalizeCategory(row.current_category),
    currentCuisineTypes: currentCuisines,
    suggestedCategory: rawSuggestedCategory ? normalizeCategory(rawSuggestedCategory) : null,
    suggestedCuisineTypes: suggestedCuisines,
    note: String(row.note || ''),
    status,
    createdAt: Number(row.created_at || 0),
    updatedAt: Number(row.updated_at || 0),
  };
}

export async function listEditSuggestions(
  actorUid: string,
  isAdmin: boolean,
  placeId?: string
): Promise<{ suggestions: EditSuggestionDto[]; pendingCount: number }> {
  const client = await ensureTursoSchema();
  const cleanPlaceId = placeId ? assertValidDocId(placeId, 'mekân') : '';

  const whereParts = [`s.status = 'pending'`];
  const args: Array<string | number> = [];

  if (!isAdmin) {
    whereParts.push(`s.requester_uid = ?`);
    args.push(actorUid);
  }
  if (cleanPlaceId) {
    whereParts.push(`s.place_id = ?`);
    args.push(cleanPlaceId);
  }

  const countSql = isAdmin
    ? `SELECT COUNT(*) AS cnt FROM place_edit_suggestions WHERE status = 'pending'`
    : `SELECT COUNT(*) AS cnt FROM place_edit_suggestions WHERE status = 'pending' AND requester_uid = ?`;
  const countArgs = isAdmin ? [] : [actorUid];

  const [listRes, countRes] = await client.batch(
    [
      {
        sql: `SELECT s.id, s.place_id, s.requester_uid, s.requester_name,
                     s.suggested_category, s.suggested_cuisine_types_json,
                     s.note, s.status, s.created_at, s.updated_at,
                     p.name AS place_name,
                     p.category AS current_category,
                     p.cuisine_type AS current_cuisine_type,
                     p.cuisine_types_json AS current_cuisine_types_json
              FROM place_edit_suggestions s
              INNER JOIN places p ON p.id = s.place_id
              WHERE ${whereParts.join(' AND ')}
              ORDER BY s.updated_at DESC, s.created_at DESC
              LIMIT 100`,
        args,
      },
      { sql: countSql, args: countArgs },
    ],
    'read'
  );

  return {
    suggestions: listRes.rows.map(rowToEditSuggestion),
    pendingCount: Math.max(0, Number(countRes.rows[0]?.cnt || 0)),
  };
}

async function submitEditSuggestion(
  client: Client,
  userId: string,
  authorName: string,
  placeId: string,
  payload: Record<string, unknown>,
  now: number
): Promise<{ suggestion: EditSuggestionDto }> {
  const [placeRes, existingRes, pendingCountRes] = await client.batch(
    [
      {
        sql: `SELECT id, name, category, cuisine_type, cuisine_types_json FROM places WHERE id = ?`,
        args: [placeId],
      },
      {
        sql: `SELECT id, created_at FROM place_edit_suggestions
              WHERE place_id = ? AND requester_uid = ? AND status = 'pending'
              ORDER BY created_at DESC LIMIT 1`,
        args: [placeId, userId],
      },
      {
        sql: `SELECT COUNT(*) AS cnt FROM place_edit_suggestions
              WHERE requester_uid = ? AND status = 'pending'`,
        args: [userId],
      },
    ],
    'read'
  );

  const placeRow = placeRes.rows[0];
  if (!placeRow) {
    throw new HttpError(404, 'Öneri gönderilecek mekân kaydı bulunamadı.');
  }

  const currentCategory = normalizeCategory(placeRow.category);
  const currentCuisines = normalizeCuisineTags(
    parseJsonStringArray(placeRow.cuisine_types_json),
    placeRow.cuisine_type
  ).cuisineTypes;

  const hasCategoryInput = typeof payload.category === 'string' && payload.category.trim().length > 0;
  const candidateCategory = hasCategoryInput ? normalizeCategory(payload.category) : '';
  const categoryChanged =
    Boolean(candidateCategory) &&
    candidateCategory.toLocaleLowerCase('tr') !== currentCategory.toLocaleLowerCase('tr');

  const hasCuisineInput = 'cuisineTypes' in payload && Array.isArray(payload.cuisineTypes);
  const candidateCuisines = hasCuisineInput
    ? normalizeCuisineTags(payload.cuisineTypes, undefined).cuisineTypes
    : [];
  const currentCuisineSet = new Set(currentCuisines.map((c) => c.toLocaleLowerCase('tr')));
  const nextCuisineSet = new Set(candidateCuisines.map((c) => c.toLocaleLowerCase('tr')));
  const cuisineChanged =
    hasCuisineInput &&
    (currentCuisineSet.size !== nextCuisineSet.size ||
      [...currentCuisineSet].some((tag) => !nextCuisineSet.has(tag)));

  if (!categoryChanged && !cuisineChanged) {
    throw new HttpError(
      400,
      'Değişiklik önermek için mevcut mekân türü veya ürün çeşidinde en az bir değişiklik yapın.'
    );
  }

  const cleanNote =
    typeof payload.note === 'string'
      ? payload.note.trim().slice(0, MAX_SUGGESTION_NOTE_LEN)
      : '';
  const suggestedCategoryValue = categoryChanged ? candidateCategory : '';
  const suggestedCuisineJson = cuisineChanged ? JSON.stringify(candidateCuisines) : null;
  const cleanAuthor = (authorName || 'Kullanıcı').trim().slice(0, SERVER_LIMITS.AUTHOR_NAME_MAX);

  const existingRow = existingRes.rows[0];
  let suggestionId = '';
  let createdAt = now;

  if (existingRow?.id) {
    suggestionId = String(existingRow.id);
    createdAt = Number(existingRow.created_at || now);
    await client.execute({
      sql: `UPDATE place_edit_suggestions
            SET requester_name = ?,
                suggested_category = ?,
                suggested_cuisine_types_json = ?,
                note = ?,
                updated_at = ?
            WHERE id = ? AND requester_uid = ? AND status = 'pending'`,
      args: [
        cleanAuthor,
        suggestedCategoryValue,
        suggestedCuisineJson,
        cleanNote,
        now,
        suggestionId,
        userId,
      ],
    });
  } else {
    const userPendingCount = Number(pendingCountRes.rows[0]?.cnt || 0);
    if (userPendingCount >= MAX_PENDING_SUGGESTIONS_PER_USER) {
      throw new HttpError(
        429,
        'Çok fazla bekleyen öneriniz var. Lütfen mevcut önerilerinizin incelenmesini bekleyin.'
      );
    }
    suggestionId = generateServerId();
    await client.execute({
      sql: `INSERT INTO place_edit_suggestions (
              id, place_id, requester_uid, requester_name,
              suggested_category, suggested_cuisine_types_json,
              note, status, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
      args: [
        suggestionId,
        placeId,
        userId,
        cleanAuthor,
        suggestedCategoryValue,
        suggestedCuisineJson,
        cleanNote,
        now,
        now,
      ],
    });
  }

  return {
    suggestion: {
      id: suggestionId,
      placeId,
      placeName: String(placeRow.name || ''),
      requesterUid: userId,
      requesterName: cleanAuthor,
      currentCategory,
      currentCuisineTypes: currentCuisines,
      suggestedCategory: suggestedCategoryValue || null,
      suggestedCuisineTypes: cuisineChanged ? candidateCuisines : null,
      note: cleanNote,
      status: 'pending',
      createdAt,
      updatedAt: now,
    },
  };
}

async function reviewEditSuggestion(
  client: Client,
  adminUid: string,
  adminName: string,
  payload: Record<string, unknown>,
  now: number
): Promise<{
  status: 'approved' | 'rejected';
  suggestionId: string;
  place?: Record<string, unknown>;
}> {
  const suggestionId = assertValidDocId(payload.suggestionId, 'düzenleme önerisi');
  const decision = payload.decision === 'approve' || payload.decision === 'reject'
    ? payload.decision
    : '';
  if (!decision) {
    throw new HttpError(400, 'Geçersiz onay kararı.');
  }

  const sugRes = await client.execute({
    sql: `SELECT id, place_id, requester_uid, requester_name,
                 suggested_category, suggested_cuisine_types_json, note, status
          FROM place_edit_suggestions
          WHERE id = ?`,
    args: [suggestionId],
  });
  const sugRow = sugRes.rows[0];
  if (!sugRow) {
    throw new HttpError(404, 'Düzenleme önerisi bulunamadı.');
  }
  if (String(sugRow.status || '') !== 'pending') {
    throw new HttpError(409, 'Bu öneri daha önce incelenmiş.');
  }

  const placeId = String(sugRow.place_id || '');
  const cleanAdminName = (adminName || 'Admin').trim().slice(0, SERVER_LIMITS.AUTHOR_NAME_MAX);

  if (decision === 'reject') {
    await client.execute({
      sql: `UPDATE place_edit_suggestions
            SET status = 'rejected',
                reviewed_by_uid = ?,
                reviewed_by_name = ?,
                reviewed_at = ?,
                updated_at = ?
            WHERE id = ? AND status = 'pending'`,
      args: [adminUid, cleanAdminName, now, now, suggestionId],
    });
    await recordAdminAuditLog(client, {
      adminUid,
      adminName: cleanAdminName,
      action: 'admin_reject_edit_suggestion',
      targetType: 'place',
      targetId: placeId,
      details: { suggestionId, requesterUid: String(sugRow.requester_uid || '') },
      createdAt: now,
    });
    return { status: 'rejected', suggestionId };
  }

  const placeRes = await client.execute({
    sql: `SELECT id, owner_id, category, category_owner_id, cuisine_type, cuisine_types_json, cuisine_owner_id
          FROM places WHERE id = ?`,
    args: [placeId],
  });
  const placeRow = placeRes.rows[0];
  if (!placeRow) {
    throw new HttpError(404, 'İlgili mekân kaydı artık mevcut değil.');
  }

  const suggestedCategoryRaw = String(sugRow.suggested_category || '').trim();
  const hasSuggestedCategory = Boolean(suggestedCategoryRaw);
  const nextCategory = hasSuggestedCategory
    ? normalizeCategory(suggestedCategoryRaw)
    : normalizeCategory(placeRow.category);

  const hasSuggestedCuisines =
    sugRow.suggested_cuisine_types_json !== null && sugRow.suggested_cuisine_types_json !== undefined;
  const { cuisineTypes: nextCuisines, cuisineType: nextCuisineSummary } = hasSuggestedCuisines
    ? normalizeCuisineTags(parseJsonStringArray(sugRow.suggested_cuisine_types_json), undefined)
    : normalizeCuisineTags(parseJsonStringArray(placeRow.cuisine_types_json), placeRow.cuisine_type);

  const placeOwnerId = String(placeRow.owner_id || '');
  const nextCategoryOwnerId =
    String(placeRow.category_owner_id || placeOwnerId || String(sugRow.requester_uid || ''));
  const nextCuisineOwnerId =
    nextCuisines.length === 0
      ? ''
      : String(placeRow.cuisine_owner_id || placeOwnerId || String(sugRow.requester_uid || ''));

  const placeSets = ['updated_at = ?'];
  const placeArgs: Array<string | number> = [now];
  const wishSets = ['updated_at = ?'];
  const wishArgs: Array<string | number> = [now];

  if (hasSuggestedCategory) {
    placeSets.push('category = ?', 'category_owner_id = ?');
    placeArgs.push(nextCategory, nextCategoryOwnerId);
    wishSets.push('category = ?', 'category_owner_id = ?');
    wishArgs.push(nextCategory, nextCategoryOwnerId);
  }
  if (hasSuggestedCuisines) {
    const nextJson = JSON.stringify(nextCuisines);
    placeSets.push('cuisine_type = ?', 'cuisine_types_json = ?', 'cuisine_owner_id = ?');
    placeArgs.push(nextCuisineSummary, nextJson, nextCuisineOwnerId);
    wishSets.push('cuisine_type = ?', 'cuisine_types_json = ?', 'cuisine_owner_id = ?');
    wishArgs.push(nextCuisineSummary, nextJson, nextCuisineOwnerId);
  }

  placeArgs.push(placeId);
  wishArgs.push(placeId);

  await client.batch(
    [
      { sql: `UPDATE places SET ${placeSets.join(', ')} WHERE id = ?`, args: placeArgs },
      { sql: `UPDATE user_wishlist SET ${wishSets.join(', ')} WHERE place_id = ?`, args: wishArgs },
      {
        sql: `UPDATE place_edit_suggestions
              SET status = 'approved',
                  reviewed_by_uid = ?,
                  reviewed_by_name = ?,
                  reviewed_at = ?,
                  updated_at = ?
              WHERE id = ? AND status = 'pending'`,
        args: [adminUid, cleanAdminName, now, now, suggestionId],
      },
    ],
    'write'
  );

  await recordAdminAuditLog(client, {
    adminUid,
    adminName: cleanAdminName,
    action: 'admin_approve_edit_suggestion',
    targetType: 'place',
    targetId: placeId,
    details: {
      suggestionId,
      requesterUid: String(sugRow.requester_uid || ''),
      appliedCategory: hasSuggestedCategory ? nextCategory : undefined,
      appliedCuisineTypes: hasSuggestedCuisines ? nextCuisines : undefined,
    },
    createdAt: now,
  });

  return {
    status: 'approved',
    suggestionId,
    place: {
      id: placeId,
      ...(hasSuggestedCategory ? { category: nextCategory, categoryOwnerId: nextCategoryOwnerId } : {}),
      ...(hasSuggestedCuisines
        ? {
            cuisineType: nextCuisineSummary,
            cuisineTypes: nextCuisines,
            cuisineOwnerId: nextCuisineOwnerId,
          }
        : {}),
    },
  };
}

export interface MissingPhonePlaceDto {
  id: string;
  name: string;
  locationArea: string;
  category: string;
  lat: number | null;
  lng: number | null;
  mapsUrl: string;
}

export async function listPlacesMissingPhone(filterIds?: string[]): Promise<{
  totalPlaces: number;
  missingCount: number;
  places: MissingPhonePlaceDto[];
}> {
  const client = await ensureTursoSchema();

  const countsRes = await client.execute({
    sql: `SELECT
            COUNT(*) AS total_count,
            SUM(CASE WHEN TRIM(COALESCE(phone, '')) = '' THEN 1 ELSE 0 END) AS missing_count
          FROM places`,
    args: [],
  });
  const countRow = countsRes.rows[0];
  const totalPlaces = Number(countRow?.total_count ?? 0);
  const missingCount = Number(countRow?.missing_count ?? 0);

  const sanitizedIds = Array.isArray(filterIds)
    ? Array.from(
        new Set(
          filterIds
            .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
            .map((id) => id.trim())
        )
      ).slice(0, 20)
    : [];

  const rowsRes =
    sanitizedIds.length > 0
      ? await client.execute({
          sql: `SELECT id, name, location_area, category, lat, lng, maps_url
                FROM places
                WHERE TRIM(COALESCE(phone, '')) = ''
                  AND id IN (${sanitizedIds.map(() => '?').join(', ')})
                ORDER BY updated_at DESC`,
          args: sanitizedIds,
        })
      : await client.execute({
          sql: `SELECT id, name, location_area, category, lat, lng, maps_url
                FROM places
                WHERE TRIM(COALESCE(phone, '')) = ''
                ORDER BY updated_at DESC`,
          args: [],
        });

  const places: MissingPhonePlaceDto[] = rowsRes.rows.map((row: Row) => ({
    id: String(row.id || ''),
    name: String(row.name || ''),
    locationArea: String(row.location_area || ''),
    category: String(row.category || 'restaurant'),
    lat: row.lat === null || row.lat === undefined ? null : Number(row.lat),
    lng: row.lng === null || row.lng === undefined ? null : Number(row.lng),
    mapsUrl: String(row.maps_url || ''),
  }));

  return {
    totalPlaces,
    missingCount,
    places,
  };
}

export async function applyMissingPhonesBatch(
  adminUid: string,
  adminName: string,
  updates: Array<{ placeId: string; phone: string }>
): Promise<{
  updatedCount: number;
  skippedCount: number;
  applied: Array<{ placeId: string; phone: string }>;
}> {
  const client = await ensureTursoSchema();
  const deduped = new Map<string, string>();
  let skippedCount = 0;

  for (const rawItem of updates.slice(0, 100)) {
    const placeId = assertValidDocId(rawItem.placeId, 'mekân');
    const cleanPhone = normalizePhone(rawItem.phone);
    if (!cleanPhone) {
      skippedCount += 1;
      continue;
    }
    if (!deduped.has(placeId)) {
      deduped.set(placeId, cleanPhone);
    }
  }

  const now = Date.now();
  const applied: Array<{ placeId: string; phone: string }> = [];

  for (const [placeId, phone] of deduped.entries()) {
    const updatePlaceRes = await client.execute({
      sql: `UPDATE places
            SET phone = ?,
                phone_owner_id = ?,
                updated_at = ?
            WHERE id = ?
              AND TRIM(COALESCE(phone, '')) = ''`,
      args: [phone, adminUid, now, placeId],
    });

    if (updatePlaceRes.rowsAffected > 0) {
      applied.push({ placeId, phone });
      await client.execute({
        sql: `UPDATE user_wishlist
              SET phone = ?,
                  phone_owner_id = ?,
                  updated_at = ?
              WHERE place_id = ?
                AND TRIM(COALESCE(phone, '')) = ''`,
        args: [phone, adminUid, now, placeId],
      });
    } else {
      skippedCount += 1;
    }
  }

  if (applied.length > 0) {
    const cleanAdminName = (adminName || 'Admin').trim().slice(0, SERVER_LIMITS.AUTHOR_NAME_MAX);
    await recordAdminAuditLog(client, {
      adminUid,
      adminName: cleanAdminName,
      action: 'admin_backfill_phones',
      targetType: 'place',
      targetId: 'batch',
      details: {
        requestedCount: updates.length,
        updatedCount: applied.length,
        updatedPlaceIds: applied.slice(0, 50).map((item) => item.placeId),
      },
      createdAt: now,
    });
  }

  return {
    updatedCount: applied.length,
    skippedCount,
    applied,
  };
}
