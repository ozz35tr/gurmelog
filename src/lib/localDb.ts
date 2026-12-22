import {
  STORAGE_LIMITS,
  normalizePhoneDisplay,
  type PlaceCategory,
  type PlaceItem,
  type PromoLinkItem,
  type ReviewItem,
  type VisitStatus,
} from '../types/place';
import {
  computeReviewAggregates,
  normalizeCategory,
  normalizeCuisineTags,
} from './tursoService';
import {
  extractAllUrlsFromText,
  extractPromoLinkInput,
  isInstagramUrl,
  normalizeLinkDedupeKey,
  toTurkishTitleCase,
} from './mapsLink';

export interface LegacyLocalPlace {
  id: string;
  name: string;
  category?: string;
  visitStatus?: VisitStatus;
  cuisineType?: string;
  cuisineTypes?: string[];
  locationArea?: string;
  lat?: number | null;
  lng?: number | null;
  mapsUrl?: string;
  promoUrl?: string;
  coverImage?: string;
  latestComment?: string;
  avgRating?: number;
  avgPriceRating?: number;
  priceRatingCount?: number;
  priceRatingSum?: number;
  updatedAt?: number;
}

export interface LegacyLocalReview {
  id: string;
  placeId: string;
  rating?: number;
  priceRating?: number;
  comment: string;
  photos?: string[];
  createdAt?: number;
}

const DB_NAME = 'mekannotu_local_db';
const DB_VERSION = 1;
const STORE_PLACES = 'places';
const STORE_REVIEWS = 'reviews';
const LOCAL_OWNER_ID = 'local-device';
const LOCAL_CHANGE_EVENT = 'mekannotu-local-db-changed';
const LOCAL_HIDDEN_CHANGE_EVENT = 'gourmand-local-hidden-changed';
const FALLBACK_STORAGE_KEY = 'mekannotu_local_fallback_v1';
const LOCAL_HIDDEN_STORAGE_KEY = 'gourmand_hidden_wishlist_v1';

interface FallbackStoreData {
  places: PlaceItem[];
  reviews: ReviewItem[];
}

let memoryFallback: FallbackStoreData = { places: [], reviews: [] };
let hiddenMemoryFallback: string[] = [];

function generateId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID().replace(/-/g, '');
  }
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

function notifyLocalChange(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(LOCAL_CHANGE_EVENT));
  }
}

function readFallbackStore(): FallbackStoreData {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const raw = window.localStorage.getItem(FALLBACK_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<FallbackStoreData>;
        return {
          places: Array.isArray(parsed.places) ? parsed.places : [],
          reviews: Array.isArray(parsed.reviews) ? parsed.reviews : [],
        };
      }
    }
  } catch {
    // Ignore storage access restriction and use memory fallback
  }
  return memoryFallback;
}

function writeFallbackStore(data: FallbackStoreData): void {
  memoryFallback = data;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(FALLBACK_STORAGE_KEY, JSON.stringify(data));
    }
  } catch {
    // Ignore quota/private-mode localStorage error; memoryFallback keeps session state
  }
}

export function readLocalHiddenWishlistIds(): string[] {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const raw = window.localStorage.getItem(LOCAL_HIDDEN_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as unknown;
        if (Array.isArray(parsed)) {
          return parsed.filter((x): x is string => typeof x === 'string');
        }
      }
    }
  } catch {
    // Ignore
  }
  return hiddenMemoryFallback;
}

export function writeLocalHiddenWishlistIds(ids: string[]): void {
  const clean = Array.from(new Set(ids.filter((x) => typeof x === 'string' && x.length > 0))).slice(0, 500);
  hiddenMemoryFallback = clean;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(LOCAL_HIDDEN_STORAGE_KEY, JSON.stringify(clean));
    }
  } catch {
    // Ignore
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(LOCAL_HIDDEN_CHANGE_EVENT));
  }
}

export function subscribeLocalHiddenWishlistIds(onData: (ids: string[]) => void): () => void {
  onData(readLocalHiddenWishlistIds());
  const handler = () => onData(readLocalHiddenWishlistIds());
  window.addEventListener(LOCAL_HIDDEN_CHANGE_EVENT, handler);
  return () => window.removeEventListener(LOCAL_HIDDEN_CHANGE_EVENT, handler);
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB desteklenmiyor.'));
      return;
    }
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_PLACES)) {
          db.createObjectStore(STORE_PLACES, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORE_REVIEWS)) {
          const reviewStore = db.createObjectStore(STORE_REVIEWS, { keyPath: 'id' });
          reviewStore.createIndex('placeId', 'placeId', { unique: false });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
        };
        resolve(db);
      };
      req.onerror = () => reject(req.error || new Error('Yerel veritabanı açılamadı.'));
      req.onblocked = () => reject(new Error('Yerel veritabanı meşgul.'));
    } catch (err) {
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

function reqToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Veritabanı okunamadı.'));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('Yerel kayıt tamamlanamadı.'));
    tx.onabort = () => reject(tx.error || new Error('Yerel işlem iptal edildi.'));
  });
}

function normalizePriceRating(raw: unknown): 1 | 2 | 3 | 4 | 5 | undefined {
  if (raw === 1 || raw === 2 || raw === 3 || raw === 4 || raw === 5) {
    return raw;
  }
  return undefined;
}

class LocalValidationError extends Error {}

function normalizePromoUrlKey(url: string): string {
  return normalizeLinkDedupeKey(url);
}

function normalizeLocalReviewSocialUrls(
  rawSocialUrls: unknown,
  rawLegacySocialUrl?: unknown
): string[] {
  const candidates: string[] = [];
  if (Array.isArray(rawSocialUrls)) {
    for (const item of rawSocialUrls) {
      if (typeof item !== 'string') {
        throw new LocalValidationError('Geçersiz sosyal medya bağlantısı.');
      }
      if (item.trim()) candidates.push(item.trim());
    }
  }
  if (rawLegacySocialUrl !== undefined && rawLegacySocialUrl !== null) {
    if (typeof rawLegacySocialUrl !== 'string') {
      throw new LocalValidationError('Geçersiz sosyal medya bağlantısı.');
    }
    if (rawLegacySocialUrl.trim()) candidates.push(rawLegacySocialUrl.trim());
  }

  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of candidates) {
    const { url } = extractPromoLinkInput(raw);
    if (!url) {
      throw new LocalValidationError(
        'Geçerli bir sosyal medya veya web bağlantısı girin (https://... veya http://...).'
      );
    }
    const key = normalizeLinkDedupeKey(url);
    if (seen.has(key)) {
      if (Array.isArray(rawSocialUrls)) {
        throw new LocalValidationError('Aynı bağlantıyı birden fazla kez ekleyemezsiniz.');
      }
      continue;
    }
    seen.add(key);
    out.push(url);
    if (out.length > STORAGE_LIMITS.MAX_REVIEW_SOCIAL_LINKS) {
      throw new LocalValidationError(
        `Bir yoruma en fazla ${STORAGE_LIMITS.MAX_REVIEW_SOCIAL_LINKS} bağlantı eklenebilir.`
      );
    }
  }
  return out;
}

function assertNoLocalDuplicatePlaceLinks(
  place: PlaceItem,
  existingReviews: ReviewItem[],
  socialUrls: string[],
  commentText: string,
  excludeReviewId?: string
): void {
  const commentUrls = extractAllUrlsFromText(commentText);
  const candidateUrls = [...socialUrls, ...commentUrls];
  if (candidateUrls.length === 0) return;

  const candidateKeys = new Set(candidateUrls.map((u) => normalizeLinkDedupeKey(u)).filter(Boolean));
  if (candidateKeys.size === 0) return;

  const placeUrls = [
    ...(place.promoUrl ? [place.promoUrl] : []),
    ...((place.promoLinks || []).map((item) => item.url) || []),
  ];
  if (placeUrls.some((u) => candidateKeys.has(normalizeLinkDedupeKey(u)))) {
    throw new LocalValidationError('Bu link bu mekân kartında zaten kayıtlı.');
  }

  for (const rev of existingReviews) {
    if (excludeReviewId && rev.id === excludeReviewId) continue;
    const revLinks = [
      ...(rev.socialUrls || []),
      ...(rev.socialUrl ? [rev.socialUrl] : []),
      ...extractAllUrlsFromText(rev.comment),
    ];
    if (revLinks.some((u) => candidateKeys.has(normalizeLinkDedupeKey(u)))) {
      throw new LocalValidationError(
        'Bu link bu mekânın başka bir yorumunda zaten paylaşılmış.'
      );
    }
  }
}

function computeLocalHasInstagram(place: PlaceItem, reviews: ReviewItem[]): boolean {
  if (isInstagramUrl(place.promoUrl)) return true;
  if ((place.promoLinks || []).some((l) => isInstagramUrl(l.url))) return true;
  return reviews.some(
    (r) =>
      isInstagramUrl(r.socialUrl) ||
      (r.socialUrls || []).some((u) => isInstagramUrl(u)) ||
      extractAllUrlsFromText(r.comment).some((u) => isInstagramUrl(u))
  );
}

function normalizePlace(raw: Partial<PlaceItem> & { id: string }): PlaceItem {
  const now = Date.now();
  const category = normalizeCategory(raw.category);
  const visitStatus: VisitStatus =
    raw.visitStatus === 'wishlist'
      ? 'wishlist'
      : raw.visitStatus === 'catalog'
        ? 'catalog'
        : 'visited';
  const { cuisineTypes, cuisineType } = normalizeCuisineTags(raw.cuisineTypes, raw.cuisineType);
  const reviewCount =
    typeof raw.reviewCount === 'number' && Number.isFinite(raw.reviewCount)
      ? raw.reviewCount
      : visitStatus === 'wishlist' || visitStatus === 'catalog'
        ? 0
        : 1;

  const rawPromoUrl = typeof raw.promoUrl === 'string' ? raw.promoUrl.trim() : '';
  const rawOwnerId = typeof raw.ownerId === 'string' && raw.ownerId ? raw.ownerId : LOCAL_OWNER_ID;
  const rawPromoOwner =
    typeof raw.promoUrlOwnerId === 'string' && raw.promoUrlOwnerId
      ? raw.promoUrlOwnerId
      : rawOwnerId;
  const seenPromoUrls = new Set<string>();
  const normalizedPromoLinks: PromoLinkItem[] = [];
  if (Array.isArray(raw.promoLinks)) {
    for (const item of raw.promoLinks) {
      if (!item || typeof item.url !== 'string') continue;
      const cleanUrl = item.url.trim().slice(0, STORAGE_LIMITS.PROMO_URL_MAX);
      if (!cleanUrl) continue;
      const key = cleanUrl.replace(/\/+$/, '').toLowerCase();
      if (seenPromoUrls.has(key)) continue;
      seenPromoUrls.add(key);
      normalizedPromoLinks.push({
        id: typeof item.id === 'string' && item.id ? item.id : generateId(),
        url: cleanUrl,
        ownerId: typeof item.ownerId === 'string' && item.ownerId ? item.ownerId : rawPromoOwner,
        ...(typeof item.authorName === 'string' && item.authorName.trim()
          ? { authorName: item.authorName.trim().slice(0, STORAGE_LIMITS.AUTHOR_NAME_MAX) }
          : {}),
        createdAt: typeof item.createdAt === 'number' && Number.isFinite(item.createdAt) ? item.createdAt : now,
      });
      if (normalizedPromoLinks.length >= STORAGE_LIMITS.MAX_PROMO_LINKS) break;
    }
  }
  if (normalizedPromoLinks.length === 0 && rawPromoUrl) {
    normalizedPromoLinks.push({
      id: 'primary',
      url: rawPromoUrl.slice(0, STORAGE_LIMITS.PROMO_URL_MAX),
      ownerId: rawPromoOwner,
      authorName:
        typeof raw.authorName === 'string' && raw.authorName.trim()
          ? raw.authorName.trim().slice(0, STORAGE_LIMITS.AUTHOR_NAME_MAX)
          : 'Bu Cihaz',
      createdAt: typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) ? raw.createdAt : now,
    });
  }

  return {
    id: raw.id,
    ownerId: rawOwnerId,
    authorName:
      typeof raw.authorName === 'string' && raw.authorName.trim()
        ? raw.authorName.trim().slice(0, STORAGE_LIMITS.AUTHOR_NAME_MAX)
        : 'Bu Cihaz',
    name: typeof raw.name === 'string' && raw.name ? raw.name : 'Mekan',
    category,
    visitStatus,
    cuisineType,
    cuisineTypes,
    locationArea:
      typeof raw.locationArea === 'string'
        ? raw.locationArea.trim().slice(0, STORAGE_LIMITS.LOCATION_AREA_MAX)
        : '',
    lat: typeof raw.lat === 'number' && Number.isFinite(raw.lat) ? raw.lat : null,
    lng: typeof raw.lng === 'number' && Number.isFinite(raw.lng) ? raw.lng : null,
    mapsUrl: typeof raw.mapsUrl === 'string' ? raw.mapsUrl : '',
    mapsUrlOwnerId:
      typeof raw.mapsUrlOwnerId === 'string'
        ? raw.mapsUrlOwnerId
        : typeof raw.mapsUrl === 'string' && raw.mapsUrl
          ? rawOwnerId
          : '',
    promoUrl: normalizedPromoLinks[0]?.url || '',
    promoUrlOwnerId: normalizedPromoLinks[0]?.ownerId || '',
    promoLinks: normalizedPromoLinks,
    phone: normalizePhoneDisplay(raw.phone),
    phoneOwnerId:
      typeof raw.phoneOwnerId === 'string'
        ? raw.phoneOwnerId
        : normalizePhoneDisplay(raw.phone)
          ? rawOwnerId
          : '',
    extraInfo:
      typeof raw.extraInfo === 'string'
        ? raw.extraInfo.trim().slice(0, STORAGE_LIMITS.EXTRA_INFO_MAX)
        : '',
    coverImage: typeof raw.coverImage === 'string' ? raw.coverImage : '',
    coverImageOwnerId:
      typeof raw.coverImageOwnerId === 'string'
        ? raw.coverImageOwnerId
        : typeof raw.coverImage === 'string' && raw.coverImage
          ? typeof raw.ownerId === 'string' && raw.ownerId
            ? raw.ownerId
            : LOCAL_OWNER_ID
          : '',
    latestComment: typeof raw.latestComment === 'string' ? raw.latestComment : '',
    avgRating: typeof raw.avgRating === 'number' && Number.isFinite(raw.avgRating) ? raw.avgRating : 0,
    reviewCount,
    ratingSum:
      typeof raw.ratingSum === 'number' && Number.isFinite(raw.ratingSum)
        ? raw.ratingSum
        : typeof raw.avgRating === 'number'
          ? raw.avgRating
          : 0,
    avgPriceRating:
      typeof raw.avgPriceRating === 'number' && Number.isFinite(raw.avgPriceRating)
        ? raw.avgPriceRating
        : 0,
    priceRatingCount:
      typeof raw.priceRatingCount === 'number' && Number.isFinite(raw.priceRatingCount)
        ? raw.priceRatingCount
        : 0,
    priceRatingSum:
      typeof raw.priceRatingSum === 'number' && Number.isFinite(raw.priceRatingSum)
        ? raw.priceRatingSum
        : 0,
    visitorCount:
      typeof raw.visitorCount === 'number' && Number.isFinite(raw.visitorCount)
        ? raw.visitorCount
        : reviewCount > 0
          ? 1
          : 0,
    hiddenByCount:
      typeof raw.hiddenByCount === 'number' && Number.isFinite(raw.hiddenByCount)
        ? raw.hiddenByCount
        : 0,
    hasReceipt: raw.hasReceipt === true,
    hasInstagramLink:
      raw.hasInstagramLink === true ||
      normalizedPromoLinks.some((item) => isInstagramUrl(item.url)),
    likeCount:
      typeof raw.likeCount === 'number' && Number.isFinite(raw.likeCount)
        ? Math.max(0, Math.floor(raw.likeCount))
        : 0,
    favoriteCount:
      typeof raw.favoriteCount === 'number' && Number.isFinite(raw.favoriteCount)
        ? Math.max(0, Math.floor(raw.favoriteCount))
        : 0,
    createdAt: typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) ? raw.createdAt : now,
    updatedAt: typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : now,
  };
}

function normalizeReview(raw: Partial<ReviewItem> & { id: string; placeId: string }): ReviewItem {
  const now = Date.now();
  const rating: 1 | 2 | 3 | 4 | 5 =
    raw.rating === 1 || raw.rating === 2 || raw.rating === 3 || raw.rating === 4 || raw.rating === 5
      ? raw.rating
      : 5;
  const priceRating = normalizePriceRating(raw.priceRating);
  const receiptImage =
    typeof raw.receiptImage === 'string' && raw.receiptImage.length <= 160000
      ? raw.receiptImage
      : '';
  const receiptNote =
    typeof raw.receiptNote === 'string'
      ? raw.receiptNote.trim().slice(0, STORAGE_LIMITS.RECEIPT_NOTE_MAX)
      : '';
  const socialUrls: string[] = [];
  const seenSocial = new Set<string>();
  const rawSocialList = [
    ...(Array.isArray(raw.socialUrls) ? raw.socialUrls : []),
    ...(typeof raw.socialUrl === 'string' ? [raw.socialUrl] : []),
  ];
  for (const item of rawSocialList) {
    if (typeof item !== 'string' || !item.trim()) continue;
    const { url } = extractPromoLinkInput(item);
    if (!url) continue;
    const key = normalizeLinkDedupeKey(url);
    if (seenSocial.has(key)) continue;
    seenSocial.add(key);
    socialUrls.push(url);
    if (socialUrls.length >= STORAGE_LIMITS.MAX_REVIEW_SOCIAL_LINKS) break;
  }
  const socialUrl = socialUrls[0] || '';

  return {
    id: raw.id,
    ownerId: typeof raw.ownerId === 'string' && raw.ownerId ? raw.ownerId : LOCAL_OWNER_ID,
    authorName:
      typeof raw.authorName === 'string' && raw.authorName.trim()
        ? raw.authorName.trim().slice(0, STORAGE_LIMITS.AUTHOR_NAME_MAX)
        : 'Bu Cihaz',
    placeId: raw.placeId,
    rating,
    ...(priceRating ? { priceRating } : {}),
    comment: typeof raw.comment === 'string' ? raw.comment : '',
    photos: Array.isArray(raw.photos)
      ? raw.photos.filter((x): x is string => typeof x === 'string').slice(0, STORAGE_LIMITS.MAX_PHOTOS)
      : [],
    ...(receiptImage ? { receiptImage } : {}),
    ...(receiptNote ? { receiptNote } : {}),
    ...(socialUrl ? { socialUrl } : {}),
    ...(socialUrls.length > 0 ? { socialUrls } : {}),
    likeCount:
      typeof raw.likeCount === 'number' && Number.isFinite(raw.likeCount)
        ? Math.max(0, Math.floor(raw.likeCount))
        : 0,
    createdAt: typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) ? raw.createdAt : now,
    updatedAt: typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : now,
  };
}

export async function listPlaces(): Promise<PlaceItem[]> {
  try {
    const db = await openDb();
    if (!db.objectStoreNames.contains(STORE_PLACES)) return [];
    const tx = db.transaction(STORE_PLACES, 'readonly');
    const raw = await reqToPromise<Array<Partial<PlaceItem> & { id: string }>>(
      tx.objectStore(STORE_PLACES).getAll()
    );
    return raw.map(normalizePlace).sort((a, b) => b.updatedAt - a.updatedAt);
  } catch {
    return readFallbackStore()
      .places.map((p) => normalizePlace(p))
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }
}

export async function listLocalPlaceReviews(placeId: string): Promise<ReviewItem[]> {
  try {
    const db = await openDb();
    if (!db.objectStoreNames.contains(STORE_REVIEWS)) return [];
    const tx = db.transaction(STORE_REVIEWS, 'readonly');
    const index = tx.objectStore(STORE_REVIEWS).index('placeId');
    const raw = await reqToPromise<Array<Partial<ReviewItem> & { id: string; placeId: string }>>(
      index.getAll(placeId)
    );
    return raw.map(normalizeReview).sort((a, b) => b.createdAt - a.createdAt);
  } catch {
    return readFallbackStore()
      .reviews.filter((r) => r.placeId === placeId)
      .map((r) => normalizeReview(r))
      .sort((a, b) => b.createdAt - a.createdAt);
  }
}

export function subscribeLocalPlaces(
  onData: (places: PlaceItem[]) => void,
  onError: (error: Error) => void
): () => void {
  let active = true;
  const load = () => {
    void listPlaces()
      .then((items) => {
        if (active) onData(items);
      })
      .catch((err) => {
        if (active) onError(err instanceof Error ? err : new Error(String(err)));
      });
  };

  load();
  const handleChange = () => load();
  window.addEventListener(LOCAL_CHANGE_EVENT, handleChange);
  return () => {
    active = false;
    window.removeEventListener(LOCAL_CHANGE_EVENT, handleChange);
  };
}

export function subscribeLocalPlaceReviews(
  placeId: string,
  onData: (reviews: ReviewItem[]) => void,
  onError: (error: Error) => void
): () => void {
  let active = true;
  const load = () => {
    void listLocalPlaceReviews(placeId)
      .then((items) => {
        if (active) onData(items);
      })
      .catch((err) => {
        if (active) onError(err instanceof Error ? err : new Error(String(err)));
      });
  };

  load();
  const handleChange = () => load();
  window.addEventListener(LOCAL_CHANGE_EVENT, handleChange);
  return () => {
    active = false;
    window.removeEventListener(LOCAL_CHANGE_EVENT, handleChange);
  };
}

export async function createLocalPlaceWithInitialReview(input: {
  name: string;
  category: PlaceCategory;
  visitStatus?: VisitStatus;
  cuisineType?: string;
  cuisineTypes?: string[];
  locationArea?: string;
  lat?: number | null;
  lng?: number | null;
  mapsUrl?: string;
  promoUrl?: string;
  phone?: string;
  extraInfo?: string;
  initialRating?: 1 | 2 | 3 | 4 | 5;
  initialPriceRating?: 1 | 2 | 3 | 4 | 5;
  initialComment?: string;
  photos: string[];
  receiptImage?: string;
  receiptNote?: string;
  initialSocialUrl?: string;
  initialSocialUrls?: string[];
}): Promise<string> {
  const placeId = generateId();
  const now = Date.now();
  const visitStatus: VisitStatus =
    input.visitStatus === 'wishlist'
      ? 'wishlist'
      : input.visitStatus === 'catalog'
        ? 'catalog'
        : 'visited';

  const cleanName = toTurkishTitleCase(input.name).slice(0, STORAGE_LIMITS.NAME_MAX);
  const { cuisineTypes, cuisineType } = normalizeCuisineTags(input.cuisineTypes, input.cuisineType);
  const cleanLocationArea = (input.locationArea || '').trim().slice(0, STORAGE_LIMITS.LOCATION_AREA_MAX);
  const cleanLat = typeof input.lat === 'number' && Number.isFinite(input.lat) ? input.lat : null;
  const cleanLng = typeof input.lng === 'number' && Number.isFinite(input.lng) ? input.lng : null;
  const cleanMapsUrl = (input.mapsUrl || '').trim().slice(0, STORAGE_LIMITS.MAPS_URL_MAX);
  const cleanPromoUrl = (input.promoUrl || '').trim().slice(0, STORAGE_LIMITS.PROMO_URL_MAX);
  const cleanPhone = normalizePhoneDisplay(input.phone);
  const cleanExtraInfo = (input.extraInfo || '').trim().slice(0, STORAGE_LIMITS.EXTRA_INFO_MAX);
  const cleanComment = (input.initialComment || '').trim().slice(0, STORAGE_LIMITS.COMMENT_MAX);
  const cleanPhotos = input.photos
    .filter((p) => typeof p === 'string' && p.length <= 160000)
    .slice(0, STORAGE_LIMITS.MAX_PHOTOS);
  const cleanReceiptImage =
    typeof input.receiptImage === 'string' && input.receiptImage.length <= 160000
      ? input.receiptImage
      : '';
  const cleanReceiptNote = (input.receiptNote || '')
    .trim()
    .slice(0, STORAGE_LIMITS.RECEIPT_NOTE_MAX);

  if (visitStatus === 'wishlist' || visitStatus === 'catalog') {
    const place: PlaceItem = {
      id: placeId,
      ownerId: LOCAL_OWNER_ID,
      authorName: 'Bu Cihaz',
      name: cleanName,
      category: normalizeCategory(input.category),
      visitStatus,
      cuisineType,
      cuisineTypes,
      locationArea: cleanLocationArea,
      lat: cleanLat,
      lng: cleanLng,
      mapsUrl: cleanMapsUrl,
      mapsUrlOwnerId: cleanMapsUrl ? LOCAL_OWNER_ID : '',
      promoUrl: cleanPromoUrl,
      promoUrlOwnerId: cleanPromoUrl ? LOCAL_OWNER_ID : '',
      promoLinks: cleanPromoUrl
        ? [
            {
              id: generateId(),
              url: cleanPromoUrl,
              ownerId: LOCAL_OWNER_ID,
              authorName: 'Bu Cihaz',
              createdAt: now,
            },
          ]
        : [],
      phone: cleanPhone,
      phoneOwnerId: cleanPhone ? LOCAL_OWNER_ID : '',
      extraInfo: cleanExtraInfo,
      coverImage: cleanPhotos[0] || '',
      coverImageOwnerId: cleanPhotos[0] ? LOCAL_OWNER_ID : '',
      latestComment: cleanComment,
      avgRating: 0,
      reviewCount: 0,
      ratingSum: 0,
      avgPriceRating: 0,
      priceRatingCount: 0,
      priceRatingSum: 0,
      visitorCount: 0,
      hiddenByCount: 0,
      hasReceipt: false,
      hasInstagramLink: Boolean(cleanPromoUrl && isInstagramUrl(cleanPromoUrl)),
      likeCount: 0,
      createdAt: now,
      updatedAt: now,
    };

    try {
      const db = await openDb();
      const tx = db.transaction(STORE_PLACES, 'readwrite');
      tx.objectStore(STORE_PLACES).put(place);
      await txDone(tx);
    } catch {
      const data = readFallbackStore();
      data.places.unshift(place);
      writeFallbackStore(data);
    }

    notifyLocalChange();
    return placeId;
  }

  const reviewId = generateId();
  const rating: 1 | 2 | 3 | 4 | 5 = input.initialRating || 5;
  const priceRating = normalizePriceRating(input.initialPriceRating);
  const finalComment = cleanComment.length >= STORAGE_LIMITS.COMMENT_MIN ? cleanComment : 'Ziyaret notu';
  const rawInitialSocials = normalizeLocalReviewSocialUrls(
    input.initialSocialUrls,
    input.initialSocialUrl
  );
  const cleanInitialSocials = rawInitialSocials.filter(
    (u) => !cleanPromoUrl || normalizePromoUrlKey(u) !== normalizePromoUrlKey(cleanPromoUrl)
  );
  const cleanInitialSocialUrl = cleanInitialSocials[0] || '';

  const review: ReviewItem = {
    id: reviewId,
    ownerId: LOCAL_OWNER_ID,
    authorName: 'Bu Cihaz',
    placeId,
    rating,
    ...(priceRating ? { priceRating } : {}),
    comment: finalComment,
    photos: cleanPhotos,
    ...(cleanReceiptImage ? { receiptImage: cleanReceiptImage } : {}),
    ...(cleanReceiptNote ? { receiptNote: cleanReceiptNote } : {}),
    ...(cleanInitialSocialUrl ? { socialUrl: cleanInitialSocialUrl } : {}),
    ...(cleanInitialSocials.length > 0 ? { socialUrls: cleanInitialSocials } : {}),
    likeCount: 0,
    createdAt: now,
    updatedAt: now,
  };

  const aggs = computeReviewAggregates([review]);

  const place: PlaceItem = {
    id: placeId,
    ownerId: LOCAL_OWNER_ID,
    authorName: 'Bu Cihaz',
    name: cleanName,
    category: normalizeCategory(input.category),
    visitStatus: 'visited',
    cuisineType,
    cuisineTypes,
    locationArea: cleanLocationArea,
    lat: cleanLat,
    lng: cleanLng,
    mapsUrl: cleanMapsUrl,
    mapsUrlOwnerId: cleanMapsUrl ? LOCAL_OWNER_ID : '',
    promoUrl: cleanPromoUrl,
    promoUrlOwnerId: cleanPromoUrl ? LOCAL_OWNER_ID : '',
    promoLinks: cleanPromoUrl
      ? [
          {
            id: generateId(),
            url: cleanPromoUrl,
            ownerId: LOCAL_OWNER_ID,
            authorName: 'Bu Cihaz',
            createdAt: now,
          },
        ]
      : [],
    phone: cleanPhone,
    phoneOwnerId: cleanPhone ? LOCAL_OWNER_ID : '',
    extraInfo: cleanExtraInfo,
    coverImage: aggs.coverImage,
    coverImageOwnerId: aggs.coverImage ? LOCAL_OWNER_ID : '',
    latestComment: finalComment,
    avgRating: aggs.avgRating,
    reviewCount: aggs.reviewCount,
    ratingSum: aggs.ratingSum,
    avgPriceRating: aggs.avgPriceRating,
    priceRatingCount: aggs.priceRatingCount,
    priceRatingSum: aggs.priceRatingSum,
    visitorCount: 1,
    hiddenByCount: 0,
    hasReceipt: aggs.hasReceipt,
    hasInstagramLink:
      Boolean(cleanPromoUrl && isInstagramUrl(cleanPromoUrl)) ||
      cleanInitialSocials.some((u) => isInstagramUrl(u)) ||
      extractAllUrlsFromText(finalComment).some((u) => isInstagramUrl(u)),
    likeCount: aggs.likeCount,
    createdAt: now,
    updatedAt: now,
  };

  try {
    const db = await openDb();
    const tx = db.transaction([STORE_PLACES, STORE_REVIEWS], 'readwrite');
    tx.objectStore(STORE_PLACES).put(place);
    tx.objectStore(STORE_REVIEWS).put(review);
    await txDone(tx);
  } catch {
    const data = readFallbackStore();
    data.places.unshift(place);
    data.reviews.unshift(review);
    writeFallbackStore(data);
  }

  notifyLocalChange();
  return placeId;
}

export async function updateLocalPlaceMapsUrl(placeId: string, mapsUrl: string): Promise<void> {
  const cleanMapsUrl = mapsUrl.trim().slice(0, STORAGE_LIMITS.MAPS_URL_MAX);
  const now = Date.now();

  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_PLACES, 'readwrite');
      const store = tx.objectStore(STORE_PLACES);
      const getReq = store.get(placeId);
      getReq.onsuccess = () => {
        const existing = getReq.result as (Partial<PlaceItem> & { id: string }) | undefined;
        if (!existing) {
          reject(new Error('Mekan bulunamadı.'));
          return;
        }
        const updated = normalizePlace(existing);
        updated.mapsUrl = cleanMapsUrl;
        updated.mapsUrlOwnerId = cleanMapsUrl ? LOCAL_OWNER_ID : '';
        updated.updatedAt = now;
        store.put(updated);
      };
      getReq.onerror = () => reject(getReq.error || new Error('Mekan güncellenemedi.'));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Yerel kayıt tamamlanamadı.'));
      tx.onabort = () => reject(tx.error || new Error('Yerel işlem iptal edildi.'));
    });
  } catch (err) {
    if (err instanceof Error && err.message === 'Mekan bulunamadı.') throw err;
    const data = readFallbackStore();
    const idx = data.places.findIndex((p) => p.id === placeId);
    if (idx === -1) throw new Error('Mekan bulunamadı.');
    data.places[idx] = {
      ...normalizePlace(data.places[idx]),
      mapsUrl: cleanMapsUrl,
      mapsUrlOwnerId: cleanMapsUrl ? LOCAL_OWNER_ID : '',
      updatedAt: now,
    };
    writeFallbackStore(data);
  }

  notifyLocalChange();
}

export async function updateLocalPlacePhone(placeId: string, phone: string): Promise<void> {
  const cleanPhone = normalizePhoneDisplay(phone);
  if (phone.trim() && !cleanPhone) {
    throw new Error('Geçerli bir telefon numarası girin (en az 7 rakam).');
  }
  const now = Date.now();

  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_PLACES, 'readwrite');
      const store = tx.objectStore(STORE_PLACES);
      const getReq = store.get(placeId);
      getReq.onsuccess = () => {
        const existing = getReq.result as (Partial<PlaceItem> & { id: string }) | undefined;
        if (!existing) {
          reject(new Error('Mekan bulunamadı.'));
          return;
        }
        const updated = normalizePlace(existing);
        updated.phone = cleanPhone;
        updated.phoneOwnerId = cleanPhone ? LOCAL_OWNER_ID : '';
        updated.updatedAt = now;
        store.put(updated);
      };
      getReq.onerror = () => reject(getReq.error || new Error('Mekan güncellenemedi.'));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Yerel kayıt tamamlanamadı.'));
      tx.onabort = () => reject(tx.error || new Error('Yerel işlem iptal edildi.'));
    });
  } catch (err) {
    if (err instanceof Error && err.message === 'Mekan bulunamadı.') throw err;
    const data = readFallbackStore();
    const idx = data.places.findIndex((p) => p.id === placeId);
    if (idx === -1) throw new Error('Mekan bulunamadı.');
    data.places[idx] = {
      ...normalizePlace(data.places[idx]),
      phone: cleanPhone,
      phoneOwnerId: cleanPhone ? LOCAL_OWNER_ID : '',
      updatedAt: now,
    };
    writeFallbackStore(data);
  }

  notifyLocalChange();
}

export async function updateLocalPlacePromoUrl(
  placeId: string,
  promoUrl: string,
  options?: { linkId?: string; action?: 'add' | 'update' | 'delete' }
): Promise<void> {
  const cleanPromoUrl = promoUrl.trim().slice(0, STORAGE_LIMITS.PROMO_URL_MAX);
  const now = Date.now();
  const normalizeUrlKey = (u: string) => normalizeLinkDedupeKey(u);

  const applyPromoUpdate = (place: PlaceItem, placeReviews: ReviewItem[]): PlaceItem => {
    const existingLinks = [...(place.promoLinks || [])];
    const linkId = options?.linkId?.trim() || '';
    const action = options?.action || '';

    const assertCardNotInReviews = (candidateUrl: string) => {
      const targetKey = normalizeUrlKey(candidateUrl);
      if (!targetKey) return;
      for (const rev of placeReviews) {
        const revLinks = [
          ...(rev.socialUrls || []),
          ...(rev.socialUrl ? [rev.socialUrl] : []),
          ...extractAllUrlsFromText(rev.comment),
        ];
        if (revLinks.some((u) => normalizeUrlKey(u) === targetKey)) {
          throw new LocalValidationError(
            'Bu sosyal medya linki bu mekânın yorumlarında zaten paylaşılmış.'
          );
        }
      }
    };

    if (action === 'add' || (!linkId && !action && existingLinks.length === 0)) {
      if (existingLinks.length > 0) {
        throw new Error('Bu kartta zaten bir sosyal medya linki var; ek sosyal medya linki eklenemez.');
      }
      if ((place.ownerId || LOCAL_OWNER_ID) !== LOCAL_OWNER_ID) {
        throw new Error('Sosyal medya linki yalnızca kart sahibi tarafından kendi kartına eklenebilir.');
      }
      if (!cleanPromoUrl) throw new Error('Lütfen eklemek için geçerli bir sosyal medya linki girin.');
      assertCardNotInReviews(cleanPromoUrl);
      existingLinks.push({
        id: generateId(),
        url: cleanPromoUrl,
        ownerId: LOCAL_OWNER_ID,
        authorName: 'Bu Cihaz',
        createdAt: now,
      });
    } else {
      const targetIdx = linkId
        ? existingLinks.findIndex((item) => item.id === linkId)
        : existingLinks.length > 0
          ? 0
          : -1;
      if (targetIdx === -1) throw new Error('Güncellenecek sosyal medya linki bulunamadı.');
      const targetOwnerId = existingLinks[targetIdx].ownerId || place.ownerId || LOCAL_OWNER_ID;
      if (targetOwnerId !== LOCAL_OWNER_ID) {
        throw new Error('Başkası tarafından eklenmiş sosyal medya linkini güncelleyemez veya silemezsiniz.');
      }
      if (action === 'delete' || !cleanPromoUrl) {
        existingLinks.splice(targetIdx, 1);
      } else {
        const key = normalizeUrlKey(cleanPromoUrl);
        if (existingLinks.some((item, idx) => idx !== targetIdx && normalizeUrlKey(item.url) === key)) {
          throw new Error('Bu sosyal medya linki zaten eklenmiş.');
        }
        assertCardNotInReviews(cleanPromoUrl);
        existingLinks[targetIdx] = {
          ...existingLinks[targetIdx],
          url: cleanPromoUrl,
          ownerId: LOCAL_OWNER_ID,
        };
      }
    }

    const updatedPlace: PlaceItem = {
      ...place,
      promoLinks: existingLinks,
      promoUrl: existingLinks[0]?.url || '',
      promoUrlOwnerId: existingLinks[0]?.ownerId || '',
      updatedAt: now,
    };
    updatedPlace.hasInstagramLink = computeLocalHasInstagram(updatedPlace, placeReviews);
    return updatedPlace;
  };

  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([STORE_PLACES, STORE_REVIEWS], 'readwrite');
      const store = tx.objectStore(STORE_PLACES);
      const revStore = tx.objectStore(STORE_REVIEWS);
      const getReq = store.get(placeId);
      const revReq = revStore.index('placeId').getAll(placeId);
      getReq.onsuccess = () => {
        const existing = getReq.result as (Partial<PlaceItem> & { id: string }) | undefined;
        if (!existing) {
          reject(new Error('Mekan bulunamadı.'));
          return;
        }
        revReq.onsuccess = () => {
          const placeReviews = ((revReq.result || []) as Array<
            Partial<ReviewItem> & { id: string; placeId: string }
          >).map(normalizeReview);
          try {
            store.put(applyPromoUpdate(normalizePlace(existing), placeReviews));
          } catch (err) {
            reject(err instanceof Error ? err : new Error(String(err)));
          }
        };
      };
      getReq.onerror = () => reject(getReq.error || new Error('Mekan güncellenemedi.'));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Yerel kayıt tamamlanamadı.'));
      tx.onabort = () => reject(tx.error || new Error('Yerel işlem iptal edildi.'));
    });
  } catch (err) {
    if (
      err instanceof LocalValidationError ||
      (err instanceof Error &&
        (err.message === 'Mekan bulunamadı.' ||
          err.message.includes('sosyal medya') ||
          err.message.includes('zaten')))
    ) {
      throw err;
    }
    const data = readFallbackStore();
    const idx = data.places.findIndex((p) => p.id === placeId);
    if (idx === -1) throw new Error('Mekan bulunamadı.');
    const placeReviews = data.reviews.filter((r) => r.placeId === placeId).map(normalizeReview);
    data.places[idx] = applyPromoUpdate(normalizePlace(data.places[idx]), placeReviews);
    writeFallbackStore(data);
  }

  notifyLocalChange();
}

export async function updateLocalPlaceTagsAndLocation(
  placeId: string,
  input: {
    cuisineTypes?: string[];
    cuisineType?: string;
    locationArea?: string;
    category?: PlaceCategory;
    lat?: number | null;
    lng?: number | null;
    preserveUpdatedAt?: boolean;
  }
): Promise<void> {
  const now = Date.now();

  const applyUpdate = (place: PlaceItem): PlaceItem => {
    const next = {
      ...place,
      ...(input.preserveUpdatedAt ? {} : { updatedAt: now }),
    };
    if (input.cuisineTypes !== undefined || input.cuisineType !== undefined) {
      const normalized = normalizeCuisineTags(input.cuisineTypes, input.cuisineType);
      next.cuisineTypes = normalized.cuisineTypes;
      next.cuisineType = normalized.cuisineType;
    }
    if (input.locationArea !== undefined) {
      next.locationArea = input.locationArea.trim().slice(0, STORAGE_LIMITS.LOCATION_AREA_MAX);
    }
    if (input.category !== undefined) {
      next.category = normalizeCategory(input.category);
    }
    if (input.lat !== undefined) {
      next.lat = typeof input.lat === 'number' && Number.isFinite(input.lat) ? input.lat : null;
    }
    if (input.lng !== undefined) {
      next.lng = typeof input.lng === 'number' && Number.isFinite(input.lng) ? input.lng : null;
    }
    return next;
  };

  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_PLACES, 'readwrite');
      const store = tx.objectStore(STORE_PLACES);
      const getReq = store.get(placeId);
      getReq.onsuccess = () => {
        const existing = getReq.result as (Partial<PlaceItem> & { id: string }) | undefined;
        if (!existing) {
          reject(new Error('Mekan bulunamadı.'));
          return;
        }
        store.put(applyUpdate(normalizePlace(existing)));
      };
      getReq.onerror = () => reject(getReq.error || new Error('Mekan güncellenemedi.'));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Yerel kayıt tamamlanamadı.'));
      tx.onabort = () => reject(tx.error || new Error('Yerel işlem iptal edildi.'));
    });
  } catch (err) {
    if (err instanceof Error && err.message === 'Mekan bulunamadı.') throw err;
    const data = readFallbackStore();
    const idx = data.places.findIndex((p) => p.id === placeId);
    if (idx === -1) throw new Error('Mekan bulunamadı.');
    data.places[idx] = applyUpdate(normalizePlace(data.places[idx]));
    writeFallbackStore(data);
  }

  notifyLocalChange();
}

export async function updateLocalPlaceDetails(
  placeId: string,
  input: {
    extraInfo?: string;
  }
): Promise<void> {
  const now = Date.now();
  const applyUpdate = (place: PlaceItem): PlaceItem => {
    const next = { ...place, updatedAt: now };
    if (input.extraInfo !== undefined) {
      next.extraInfo = input.extraInfo.trim().slice(0, STORAGE_LIMITS.EXTRA_INFO_MAX);
    }
    return next;
  };

  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_PLACES, 'readwrite');
      const store = tx.objectStore(STORE_PLACES);
      const getReq = store.get(placeId);
      getReq.onsuccess = () => {
        const existing = getReq.result as (Partial<PlaceItem> & { id: string }) | undefined;
        if (!existing) {
          reject(new Error('Mekan bulunamadı.'));
          return;
        }
        store.put(applyUpdate(normalizePlace(existing)));
      };
      getReq.onerror = () => reject(getReq.error || new Error('Mekan güncellenemedi.'));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Yerel kayıt tamamlanamadı.'));
      tx.onabort = () => reject(tx.error || new Error('Yerel işlem iptal edildi.'));
    });
  } catch (err) {
    if (err instanceof Error && err.message === 'Mekan bulunamadı.') throw err;
    const data = readFallbackStore();
    const idx = data.places.findIndex((p) => p.id === placeId);
    if (idx === -1) throw new Error('Mekan bulunamadı.');
    data.places[idx] = applyUpdate(normalizePlace(data.places[idx]));
    writeFallbackStore(data);
  }

  notifyLocalChange();
}

export async function updateLocalPlaceCoverImage(
  placeId: string,
  coverImage: string
): Promise<void> {
  const trimmed = coverImage.trim();
  const cleanCover =
    trimmed &&
    trimmed.length <= 160000 &&
    (trimmed.startsWith('data:image/') ||
      trimmed.startsWith('https://') ||
      trimmed.startsWith('http://'))
      ? trimmed
      : '';
  if (trimmed && !cleanCover) {
    throw new Error('Fotoğraf formatı geçersiz veya boyutu çok büyük.');
  }

  const now = Date.now();
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_PLACES, 'readwrite');
      const store = tx.objectStore(STORE_PLACES);
      const getReq = store.get(placeId);
      getReq.onsuccess = () => {
        const existing = getReq.result as (Partial<PlaceItem> & { id: string }) | undefined;
        if (!existing) {
          reject(new Error('Mekan bulunamadı.'));
          return;
        }
        const updated = normalizePlace(existing);
        updated.coverImage = cleanCover;
        updated.coverImageOwnerId = cleanCover ? LOCAL_OWNER_ID : '';
        updated.updatedAt = now;
        store.put(updated);
      };
      getReq.onerror = () => reject(getReq.error || new Error('Mekan güncellenemedi.'));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Yerel kayıt tamamlanamadı.'));
      tx.onabort = () => reject(tx.error || new Error('Yerel işlem iptal edildi.'));
    });
  } catch (err) {
    if (err instanceof Error && err.message === 'Mekan bulunamadı.') throw err;
    const data = readFallbackStore();
    const idx = data.places.findIndex((p) => p.id === placeId);
    if (idx === -1) throw new Error('Mekan bulunamadı.');
    data.places[idx] = {
      ...normalizePlace(data.places[idx]),
      coverImage: cleanCover,
      coverImageOwnerId: cleanCover ? LOCAL_OWNER_ID : '',
      updatedAt: now,
    };
    writeFallbackStore(data);
  }

  notifyLocalChange();
}

export async function addLocalReviewToPlace(input: {
  placeId: string;
  rating: 1 | 2 | 3 | 4 | 5;
  priceRating?: 1 | 2 | 3 | 4 | 5;
  comment: string;
  photos: string[];
  receiptImage?: string;
  receiptNote?: string;
  socialUrl?: string;
  socialUrls?: string[];
}): Promise<void> {
  const now = Date.now();
  const cleanComment = input.comment.trim().slice(0, STORAGE_LIMITS.COMMENT_MAX);
  const cleanPriceRating = normalizePriceRating(input.priceRating);
  const cleanPhotos = input.photos
    .filter((p) => typeof p === 'string' && p.length <= 160000)
    .slice(0, STORAGE_LIMITS.MAX_PHOTOS);
  const cleanReceiptImage =
    typeof input.receiptImage === 'string' && input.receiptImage.length <= 160000
      ? input.receiptImage
      : '';
  const cleanReceiptNote = (input.receiptNote || '')
    .trim()
    .slice(0, STORAGE_LIMITS.RECEIPT_NOTE_MAX);
  const cleanSocialUrls = normalizeLocalReviewSocialUrls(input.socialUrls, input.socialUrl);
  const cleanSocialUrl = cleanSocialUrls[0] || '';

  const review: ReviewItem = {
    id: generateId(),
    ownerId: LOCAL_OWNER_ID,
    authorName: 'Bu Cihaz',
    placeId: input.placeId,
    rating: input.rating,
    ...(cleanPriceRating ? { priceRating: cleanPriceRating } : {}),
    comment: cleanComment,
    photos: cleanPhotos,
    ...(cleanReceiptImage ? { receiptImage: cleanReceiptImage } : {}),
    ...(cleanReceiptNote ? { receiptNote: cleanReceiptNote } : {}),
    ...(cleanSocialUrl ? { socialUrl: cleanSocialUrl } : {}),
    ...(cleanSocialUrls.length > 0 ? { socialUrls: cleanSocialUrls } : {}),
    createdAt: now,
    updatedAt: now,
  };

  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([STORE_PLACES, STORE_REVIEWS], 'readwrite');
      const placeStore = tx.objectStore(STORE_PLACES);
      const reviewStore = tx.objectStore(STORE_REVIEWS);

      const getReq = placeStore.get(input.placeId);
      const listReq = reviewStore.index('placeId').getAll(input.placeId);

      getReq.onsuccess = () => {
        const existing = getReq.result as (Partial<PlaceItem> & { id: string }) | undefined;
        if (!existing) {
          reject(new LocalValidationError('Mekan bulunamadı.'));
          return;
        }
        listReq.onsuccess = () => {
          const allRaw = (listReq.result || []) as Array<
            Partial<ReviewItem> & { id: string; placeId: string }
          >;
          const place = normalizePlace(existing);
          const existingReviews = allRaw.map(normalizeReview);
          try {
            assertNoLocalDuplicatePlaceLinks(place, existingReviews, cleanSocialUrls, cleanComment);
          } catch (dupErr) {
            reject(dupErr);
            return;
          }

          const allReviews = [review, ...existingReviews];
          const aggs = computeReviewAggregates(allReviews, place.coverImage);
          place.reviewCount = aggs.reviewCount;
          place.ratingSum = aggs.ratingSum;
          place.avgRating = aggs.avgRating;
          place.priceRatingCount = aggs.priceRatingCount;
          place.priceRatingSum = aggs.priceRatingSum;
          place.avgPriceRating = aggs.avgPriceRating;
          place.visitorCount = aggs.visitorCount;
          place.hasReceipt = aggs.hasReceipt;
          place.hasInstagramLink = computeLocalHasInstagram(place, allReviews);
          place.latestComment = cleanComment || aggs.latestComment;
          place.coverImage = place.coverImage || aggs.coverImage;
          place.visitStatus = 'visited';
          place.updatedAt = now;

          placeStore.put(place);
          reviewStore.put(review);
        };
      };
      getReq.onerror = () => reject(getReq.error || new Error('Mekan okunamadı.'));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Yerel kayıt tamamlanamadı.'));
      tx.onabort = () => reject(tx.error || new Error('Yerel işlem iptal edildi.'));
    });
  } catch (err) {
    if (err instanceof LocalValidationError) throw err;
    const data = readFallbackStore();
    const idx = data.places.findIndex((p) => p.id === input.placeId);
    if (idx === -1) throw new Error('Mekan bulunamadı.');
    const place = normalizePlace(data.places[idx]);
    const existingReviews = data.reviews
      .filter((r) => r.placeId === input.placeId)
      .map(normalizeReview);
    assertNoLocalDuplicatePlaceLinks(place, existingReviews, cleanSocialUrls, cleanComment);
    const allReviews = [review, ...existingReviews];
    const aggs = computeReviewAggregates(allReviews, place.coverImage);
    data.places[idx] = {
      ...place,
      ...aggs,
      hasInstagramLink: computeLocalHasInstagram(place, allReviews),
      latestComment: cleanComment || aggs.latestComment,
      coverImage: place.coverImage || aggs.coverImage,
      visitStatus: 'visited',
      updatedAt: now,
    };
    data.reviews.unshift(review);
    writeFallbackStore(data);
  }

  notifyLocalChange();
}

export async function updateLocalReviewInPlace(input: {
  placeId: string;
  reviewId: string;
  rating: 1 | 2 | 3 | 4 | 5;
  priceRating?: 1 | 2 | 3 | 4 | 5;
  comment: string;
  photos: string[];
  receiptImage?: string;
  receiptNote?: string;
  socialUrl?: string;
  socialUrls?: string[];
}): Promise<void> {
  const now = Date.now();
  const cleanComment = input.comment.trim().slice(0, STORAGE_LIMITS.COMMENT_MAX);
  const cleanPriceRating = normalizePriceRating(input.priceRating);
  const cleanPhotos = input.photos
    .filter((p) => typeof p === 'string' && p.length <= 160000)
    .slice(0, STORAGE_LIMITS.MAX_PHOTOS);
  const cleanReceiptImage =
    typeof input.receiptImage === 'string' && input.receiptImage.length <= 160000
      ? input.receiptImage
      : '';
  const cleanReceiptNote = (input.receiptNote || '')
    .trim()
    .slice(0, STORAGE_LIMITS.RECEIPT_NOTE_MAX);
  const cleanSocialUrls = normalizeLocalReviewSocialUrls(input.socialUrls, input.socialUrl);
  const cleanSocialUrl = cleanSocialUrls[0] || '';

  const patchReview = (r: ReviewItem): ReviewItem => {
    const next: ReviewItem = {
      ...r,
      rating: input.rating,
      comment: cleanComment,
      photos: cleanPhotos,
      updatedAt: now,
    };
    if (cleanPriceRating) next.priceRating = cleanPriceRating;
    else delete next.priceRating;
    if (cleanReceiptImage) next.receiptImage = cleanReceiptImage;
    else delete next.receiptImage;
    if (cleanReceiptNote) next.receiptNote = cleanReceiptNote;
    else delete next.receiptNote;
    if (cleanSocialUrl) next.socialUrl = cleanSocialUrl;
    else delete next.socialUrl;
    if (cleanSocialUrls.length > 0) next.socialUrls = cleanSocialUrls;
    else delete next.socialUrls;
    return next;
  };

  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([STORE_PLACES, STORE_REVIEWS], 'readwrite');
      const placeStore = tx.objectStore(STORE_PLACES);
      const reviewStore = tx.objectStore(STORE_REVIEWS);

      const listReq = reviewStore.index('placeId').getAll(input.placeId);
      const placeReq = placeStore.get(input.placeId);
      listReq.onsuccess = () => {
        const allRaw = (listReq.result || []) as Array<
          Partial<ReviewItem> & { id: string; placeId: string }
        >;
        const existingReviews = allRaw.map(normalizeReview);
        placeReq.onsuccess = () => {
          const existing = placeReq.result as (Partial<PlaceItem> & { id: string }) | undefined;
          const place = existing ? normalizePlace(existing) : null;
          if (place) {
            try {
              assertNoLocalDuplicatePlaceLinks(
                place,
                existingReviews,
                cleanSocialUrls,
                cleanComment,
                input.reviewId
              );
            } catch (dupErr) {
              reject(dupErr);
              return;
            }
          }

          const updatedReviews = existingReviews
            .map((r) => (r.id === input.reviewId ? patchReview(r) : r))
            .sort((a, b) => b.createdAt - a.createdAt);

          const edited = updatedReviews.find((r) => r.id === input.reviewId);
          if (edited) reviewStore.put(edited);

          if (place) {
            const aggs = computeReviewAggregates(updatedReviews);
            placeStore.put({
              ...place,
              ...aggs,
              hasInstagramLink: computeLocalHasInstagram(place, updatedReviews),
              updatedAt: now,
            });
          }
        };
      };
      listReq.onerror = () => reject(listReq.error || new Error('Yorum güncellenemedi.'));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Yerel kayıt tamamlanamadı.'));
      tx.onabort = () => reject(tx.error || new Error('Yerel işlem iptal edildi.'));
    });
  } catch (err) {
    if (err instanceof LocalValidationError) throw err;
    const data = readFallbackStore();
    const idx = data.places.findIndex((p) => p.id === input.placeId);
    const place = idx !== -1 ? normalizePlace(data.places[idx]) : null;
    const placeReviews = data.reviews
      .filter((r) => r.placeId === input.placeId)
      .map(normalizeReview);
    if (place) {
      assertNoLocalDuplicatePlaceLinks(
        place,
        placeReviews,
        cleanSocialUrls,
        cleanComment,
        input.reviewId
      );
    }

    data.reviews = data.reviews.map((r) =>
      r.id === input.reviewId ? patchReview(normalizeReview(r)) : r
    );
    const updatedReviews = data.reviews
      .filter((r) => r.placeId === input.placeId)
      .map(normalizeReview)
      .sort((a, b) => b.createdAt - a.createdAt);
    if (idx !== -1 && place) {
      const aggs = computeReviewAggregates(updatedReviews);
      data.places[idx] = {
        ...place,
        ...aggs,
        hasInstagramLink: computeLocalHasInstagram(place, updatedReviews),
        updatedAt: now,
      };
    }
    writeFallbackStore(data);
  }

  notifyLocalChange();
}

export async function deleteLocalReviewFromPlace(placeId: string, reviewId: string): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([STORE_PLACES, STORE_REVIEWS], 'readwrite');
      const placeStore = tx.objectStore(STORE_PLACES);
      const reviewStore = tx.objectStore(STORE_REVIEWS);

      reviewStore.delete(reviewId);
      const listReq = reviewStore.index('placeId').getAll(placeId);
      listReq.onsuccess = () => {
        const allReviews = (listReq.result || []) as Array<
          Partial<ReviewItem> & { id: string; placeId: string }
        >;
        const remaining = allReviews
          .filter((r) => r.id !== reviewId)
          .map(normalizeReview)
          .sort((a, b) => b.createdAt - a.createdAt);

        const placeReq = placeStore.get(placeId);
        placeReq.onsuccess = () => {
          const existing = placeReq.result as (Partial<PlaceItem> & { id: string }) | undefined;
          if (existing) {
            const place = normalizePlace(existing);
            const aggs = computeReviewAggregates(remaining, place.coverImage);
            placeStore.put({
              ...place,
              ...aggs,
              hasInstagramLink: computeLocalHasInstagram(place, remaining),
              updatedAt: Date.now(),
            });
          }
        };
      };
      listReq.onerror = () => reject(listReq.error || new Error('Yorum silinemedi.'));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Yerel kayıt tamamlanamadı.'));
      tx.onabort = () => reject(tx.error || new Error('Yerel işlem iptal edildi.'));
    });
  } catch {
    const data = readFallbackStore();
    data.reviews = data.reviews.filter((r) => r.id !== reviewId);
    const remaining = data.reviews
      .filter((r) => r.placeId === placeId)
      .map(normalizeReview)
      .sort((a, b) => b.createdAt - a.createdAt);
    const idx = data.places.findIndex((p) => p.id === placeId);
    if (idx !== -1) {
      const place = normalizePlace(data.places[idx]);
      const aggs = computeReviewAggregates(remaining, place.coverImage);
      data.places[idx] = {
        ...place,
        ...aggs,
        hasInstagramLink: computeLocalHasInstagram(place, remaining),
        updatedAt: Date.now(),
      };
    }
    writeFallbackStore(data);
  }

  notifyLocalChange();
}

export async function markLocalVisitedAsWishlist(placeId: string): Promise<void> {
  const now = Date.now();
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([STORE_PLACES, STORE_REVIEWS], 'readwrite');
      const placeStore = tx.objectStore(STORE_PLACES);
      const reviewStore = tx.objectStore(STORE_REVIEWS);

      const revReq = reviewStore.index('placeId').getAll(placeId);
      revReq.onsuccess = () => {
        const reviews = (revReq.result || []) as Array<{ id: string }>;
        for (const rev of reviews) {
          reviewStore.delete(rev.id);
        }
        const placeReq = placeStore.get(placeId);
        placeReq.onsuccess = () => {
          const existing = placeReq.result as (Partial<PlaceItem> & { id: string }) | undefined;
          if (existing) {
            const place = normalizePlace(existing);
            placeStore.put({
              ...place,
              visitStatus: 'wishlist',
              avgRating: 0,
              reviewCount: 0,
              ratingSum: 0,
              avgPriceRating: 0,
              priceRatingCount: 0,
              priceRatingSum: 0,
              visitorCount: 0,
              hasReceipt: false,
              likeCount: 0,
              latestComment: '',
              updatedAt: now,
            });
          }
        };
      };
      revReq.onerror = () => reject(revReq.error || new Error('Mekan güncellenemedi.'));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Yerel kayıt tamamlanamadı.'));
      tx.onabort = () => reject(tx.error || new Error('Yerel işlem iptal edildi.'));
    });
  } catch {
    const data = readFallbackStore();
    data.reviews = data.reviews.filter((r) => r.placeId !== placeId);
    const idx = data.places.findIndex((p) => p.id === placeId);
    if (idx !== -1) {
      const place = normalizePlace(data.places[idx]);
      data.places[idx] = {
        ...place,
        visitStatus: 'wishlist',
        avgRating: 0,
        reviewCount: 0,
        ratingSum: 0,
        avgPriceRating: 0,
        priceRatingCount: 0,
        priceRatingSum: 0,
        visitorCount: 0,
        hasReceipt: false,
        likeCount: 0,
        latestComment: '',
        updatedAt: now,
      };
    }
    writeFallbackStore(data);
  }

  notifyLocalChange();
}

export async function deleteLocalPlace(placeId: string): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([STORE_PLACES, STORE_REVIEWS], 'readwrite');
      const placeStore = tx.objectStore(STORE_PLACES);
      const reviewStore = tx.objectStore(STORE_REVIEWS);

      const revReq = reviewStore.index('placeId').getAll(placeId);
      revReq.onsuccess = () => {
        const reviews = (revReq.result || []) as Array<{ id: string }>;
        for (const rev of reviews) {
          reviewStore.delete(rev.id);
        }
        placeStore.delete(placeId);
      };
      revReq.onerror = () => reject(revReq.error || new Error('Mekan silinemedi.'));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Yerel kayıt tamamlanamadı.'));
      tx.onabort = () => reject(tx.error || new Error('Yerel işlem iptal edildi.'));
    });
  } catch {
    const data = readFallbackStore();
    data.places = data.places.filter((p) => p.id !== placeId);
    data.reviews = data.reviews.filter((r) => r.placeId !== placeId);
    writeFallbackStore(data);
  }

  notifyLocalChange();
}

export async function exportDatabaseBackup(): Promise<{
  version: number;
  exportedAt: string;
  places: LegacyLocalPlace[];
  reviews: LegacyLocalReview[];
}> {
  try {
    const db = await openDb();
    const tx = db.transaction([STORE_PLACES, STORE_REVIEWS], 'readonly');
    const [places, reviews] = await Promise.all([
      reqToPromise<LegacyLocalPlace[]>(tx.objectStore(STORE_PLACES).getAll()),
      reqToPromise<LegacyLocalReview[]>(tx.objectStore(STORE_REVIEWS).getAll()),
    ]);

    return {
      version: 5,
      exportedAt: new Date().toISOString(),
      places,
      reviews,
    };
  } catch {
    const data = readFallbackStore();
    return {
      version: 5,
      exportedAt: new Date().toISOString(),
      places: data.places,
      reviews: data.reviews,
    };
  }
}

export async function importBackupToLocal(jsonText: string): Promise<number> {
  const parsed = JSON.parse(jsonText) as {
    places?: Array<Partial<PlaceItem>>;
    reviews?: Array<Partial<ReviewItem>>;
  };
  if (!parsed || !Array.isArray(parsed.places)) {
    throw new Error('Geçersiz yedek dosyası formatı.');
  }

  const reviewsByPlace = new Map<
    string,
    Array<{
      rating: 1 | 2 | 3 | 4 | 5;
      priceRating?: 1 | 2 | 3 | 4 | 5;
      comment: string;
      photos: string[];
      socialUrl?: string;
      socialUrls?: string[];
    }>
  >();

  if (Array.isArray(parsed.reviews)) {
    for (const r of parsed.reviews) {
      if (r && typeof r.placeId === 'string' && typeof r.comment === 'string') {
        const list = reviewsByPlace.get(r.placeId) || [];
        const priceRating = normalizePriceRating(r.priceRating);
        const socialUrls: string[] = [];
        const seenR = new Set<string>();
        const rawList = [
          ...(Array.isArray(r.socialUrls) ? r.socialUrls : []),
          ...(typeof r.socialUrl === 'string' ? [r.socialUrl] : []),
        ];
        for (const item of rawList) {
          if (typeof item !== 'string' || !item.trim()) continue;
          const u = extractPromoLinkInput(item).url || '';
          if (!u) continue;
          const k = normalizeLinkDedupeKey(u);
          if (seenR.has(k)) continue;
          seenR.add(k);
          socialUrls.push(u);
          if (socialUrls.length >= STORAGE_LIMITS.MAX_REVIEW_SOCIAL_LINKS) break;
        }
        list.push({
          rating:
            r.rating === 1 || r.rating === 2 || r.rating === 3 || r.rating === 4 || r.rating === 5
              ? r.rating
              : 5,
          ...(priceRating ? { priceRating } : {}),
          comment: r.comment,
          photos: Array.isArray(r.photos) ? r.photos.slice(0, STORAGE_LIMITS.MAX_PHOTOS) : [],
          ...(socialUrls[0] ? { socialUrl: socialUrls[0] } : {}),
          ...(socialUrls.length > 0 ? { socialUrls } : {}),
        });
        reviewsByPlace.set(r.placeId, list);
      }
    }
  }

  let imported = 0;
  for (const p of parsed.places) {
    if (!p || typeof p.name !== 'string' || p.name.trim().length < 2) continue;
    const relatedReviews = p.id ? reviewsByPlace.get(p.id) || [] : [];
    const firstRev = relatedReviews[0];
    const isCatalog = p.visitStatus === 'catalog' && relatedReviews.length === 0;
    const isWishlist = p.visitStatus === 'wishlist' && relatedReviews.length === 0;
    const isUnreviewed = isCatalog || isWishlist;
    const comment = (firstRev?.comment || p.latestComment || (isUnreviewed ? '' : 'Ziyaret notu')).trim();
    const avg = typeof p.avgRating === 'number' ? p.avgRating : 5;
    const rating: 1 | 2 | 3 | 4 | 5 =
      firstRev?.rating ||
      (avg >= 4.5 ? 5 : avg >= 3.5 ? 4 : avg >= 2.5 ? 3 : avg >= 1.5 ? 2 : 1);
    const derivedPriceRating: 1 | 2 | 3 | 4 | 5 | undefined =
      firstRev?.priceRating ||
      (typeof p.avgPriceRating === 'number' && p.avgPriceRating > 0
        ? p.avgPriceRating >= 4.5
          ? 5
          : p.avgPriceRating >= 3.5
            ? 4
            : p.avgPriceRating >= 2.5
              ? 3
              : p.avgPriceRating >= 1.5
                ? 2
                : 1
        : undefined);

    const seenSocialKeys = new Set<string>();
    const cardPromo = typeof p.promoUrl === 'string' ? extractPromoLinkInput(p.promoUrl).url || '' : '';
    if (cardPromo) seenSocialKeys.add(normalizePromoUrlKey(cardPromo));
    const firstSocials = (firstRev?.socialUrls || (firstRev?.socialUrl ? [firstRev.socialUrl] : [])).filter(
      (u) => {
        const k = normalizePromoUrlKey(u);
        if (!k || seenSocialKeys.has(k)) return false;
        seenSocialKeys.add(k);
        return true;
      }
    );

    const placeId = await createLocalPlaceWithInitialReview({
      name: p.name,
      category: normalizeCategory(p.category),
      visitStatus: isCatalog ? 'catalog' : isWishlist ? 'wishlist' : 'visited',
      cuisineType: typeof p.cuisineType === 'string' ? p.cuisineType : '',
      cuisineTypes: Array.isArray(p.cuisineTypes) ? p.cuisineTypes : undefined,
      locationArea: typeof p.locationArea === 'string' ? p.locationArea : '',
      lat: typeof p.lat === 'number' ? p.lat : null,
      lng: typeof p.lng === 'number' ? p.lng : null,
      mapsUrl: typeof p.mapsUrl === 'string' ? p.mapsUrl : '',
      promoUrl: typeof p.promoUrl === 'string' ? p.promoUrl : '',
      initialRating: rating,
      initialPriceRating: isUnreviewed ? undefined : derivedPriceRating,
      initialComment: isUnreviewed ? comment : comment.length >= 2 ? comment : 'Ziyaret notu',
      photos: firstRev?.photos || (p.coverImage ? [p.coverImage] : []),
      initialSocialUrls: firstSocials,
    });

    for (const extraRev of relatedReviews.slice(1)) {
      const extraSocials = (
        extraRev.socialUrls || (extraRev.socialUrl ? [extraRev.socialUrl] : [])
      ).filter((u) => {
        const k = normalizePromoUrlKey(u);
        if (!k || seenSocialKeys.has(k)) return false;
        seenSocialKeys.add(k);
        return true;
      });

      await addLocalReviewToPlace({
        placeId,
        rating: extraRev.rating,
        priceRating: extraRev.priceRating,
        comment: extraRev.comment.trim().length >= 2 ? extraRev.comment : 'Ziyaret notu',
        photos: extraRev.photos,
        ...(extraSocials.length > 0 ? { socialUrls: extraSocials } : {}),
      });
    }
    imported += 1;
  }

  return imported;
}

export async function clearLegacyLocalDatabase(): Promise<void> {
  writeFallbackStore({ places: [], reviews: [] });
  try {
    const db = await openDb();
    const storeNames = [STORE_PLACES, STORE_REVIEWS].filter((s) =>
      db.objectStoreNames.contains(s)
    );
    if (storeNames.length === 0) return;
    const tx = db.transaction(storeNames, 'readwrite');
    for (const name of storeNames) {
      tx.objectStore(name).clear();
    }
    await txDone(tx);
  } catch {
    // Ignore IDB clear failure when fallback already cleared
  }
  notifyLocalChange();
}
