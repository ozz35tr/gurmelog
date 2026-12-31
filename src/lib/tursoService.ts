import {
  BUILT_IN_CATEGORY_KEYS,
  CATEGORY_LABELS,
  STORAGE_LIMITS,
  type BuiltInPlaceCategory,
  type PlaceCategory,
  type PlaceEditSuggestion,
  type PlaceItem,
  type PromoLinkItem,
  type ReviewItem,
  type VisitStatus,
} from '../types/place';
import { auth } from './firebase';
import {
  clearCacheSnapshots,
  deleteCacheSnapshot,
  readCacheSnapshot,
  writeCacheSnapshot,
} from './firestoreCacheDb';

const BOOTSTRAP_TTL_MS = 15 * 60 * 1000;
const BOOTSTRAP_RELOAD_CACHE_TTL_MS = 2 * 60 * 1000;
const REVIEWS_TTL_MS = 15 * 60 * 1000;
const REVIEWS_RELOAD_CACHE_TTL_MS = 5 * 60 * 1000;
const EDIT_SUGGESTIONS_TTL_MS = 30 * 1000;
const RECENT_MUTATION_BYPASS_MS = 2 * 60 * 1000;

const CACHE_KEY_BOOTSTRAP = 'gourmand_turso_bootstrap_v1';
const CACHE_KEY_REVIEWS_PREFIX = 'gourmand_turso_reviews_v1_';
const LAST_MUTATION_TS_KEY = 'gourmelog_last_mutation_ts_v1';

const validatedBootstrapScopesInLoad = new Set<string>();
const validatedReviewsInLoad = new Set<string>();

function markRecentServerMutation(): void {
  invalidateInFlightBootstrap();
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(LAST_MUTATION_TS_KEY, String(Date.now()));
  } catch {
    // ignore storage failures
  }
}

function hasRecentServerMutation(now = Date.now()): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const raw = window.localStorage.getItem(LAST_MUTATION_TS_KEY);
    if (!raw) return false;
    const ts = Number(raw);
    return Number.isFinite(ts) && ts > 0 && now - ts < RECENT_MUTATION_BYPASS_MS;
  } catch {
    return false;
  }
}

export interface CreatePlaceInput {
  name: string;
  category: PlaceCategory;
  visitStatus: VisitStatus;
  cuisineType: string;
  cuisineTypes?: string[];
  locationArea: string;
  lat?: number | null;
  lng?: number | null;
  mapsUrl: string;
  promoUrl?: string;
  phone?: string;
  extraInfo?: string;
  initialRating?: 1 | 2 | 3 | 4 | 5;
  initialPriceRating?: 1 | 2 | 3 | 4 | 5;
  initialComment: string;
  photos: string[];
  receiptImage?: string;
  receiptNote?: string;
  initialSocialUrl?: string;
  initialSocialUrls?: string[];
  isFavorite?: boolean;
}

export interface UpdatePlaceTagsAndLocationInput {
  cuisineType?: string;
  cuisineTypes?: string[];
  locationArea?: string;
  category?: PlaceCategory;
  lat?: number | null;
  lng?: number | null;
  preserveUpdatedAt?: boolean;
}

export interface UpdatePlaceDetailsInput {
  extraInfo?: string;
  promoUrl?: string;
  name?: string;
  category?: PlaceCategory;
}

export interface AdminUpdatePlaceInput {
  name?: string;
  category?: PlaceCategory;
  locationArea?: string;
  cuisineType?: string;
  cuisineTypes?: string[];
  lat?: number | null;
  lng?: number | null;
  mapsUrl?: string;
  promoUrl?: string;
  phone?: string;
  extraInfo?: string;
}

export interface UpdatePromoUrlOptions {
  linkId?: string;
  action?: 'add' | 'update' | 'delete';
  isWishlist?: boolean;
}

export interface AddReviewInput {
  placeId: string;
  rating: 1 | 2 | 3 | 4 | 5;
  priceRating?: 1 | 2 | 3 | 4 | 5;
  comment: string;
  photos: string[];
  receiptImage?: string;
  receiptNote?: string;
  socialUrl?: string;
  socialUrls?: string[];
}

export interface UpdateReviewInput {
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
}

export interface TogglePlaceFavoriteResult {
  favorited: boolean;
  favoriteCount: number;
  favoriteIds: string[];
}

export interface AdminClearPlaceFavoritesResult {
  clearedCount: number;
  favoriteCount: number;
  favoriteIds: string[];
}

export interface ToggleReviewLikeResult {
  liked: boolean;
  likeCount: number;
  placeLikeCount: number;
  likedKeys: string[];
}

export interface BackupPayload {
  version: number;
  exportedAt: string;
  places: PlaceItem[];
  reviews: ReviewItem[];
}

export interface UserReviewLookupCacheEntry {
  signature: string;
  reviewed: boolean;
}

export const VISIT_COOLDOWN_MS = 3 * 60 * 60 * 1000;

export interface PlaceVisitEntry {
  count: number;
  lastVisitedAt: number;
}

export type IncrementPlaceVisitResult =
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
    };

export function formatVisitCooldownRemaining(remainingMs: number): string {
  const safeMs = Math.max(0, remainingMs);
  const totalMinutes = Math.ceil(safeMs / 60000);
  if (totalMinutes <= 1) return '1 dakika';
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours > 0 && minutes > 0) return `${hours} saat ${minutes} dakika`;
  if (hours > 0) return `${hours} saat`;
  return `${minutes} dakika`;
}

function normalizePlaceVisitsMap(raw: unknown): Record<string, PlaceVisitEntry> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const result: Record<string, PlaceVisitEntry> = {};
  for (const [placeId, entry] of Object.entries(raw as Record<string, unknown>)) {
    if (!placeId || !entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    const count = Number(obj.count);
    const lastVisitedAt = Number(obj.lastVisitedAt);
    if (!Number.isFinite(count) || count < 1) continue;
    result[placeId] = {
      count: Math.floor(count),
      lastVisitedAt: Number.isFinite(lastVisitedAt) && lastVisitedAt > 0 ? lastVisitedAt : 0,
    };
  }
  return result;
}

interface BootstrapResponse {
  places: PlaceItem[];
  myWishlistPlaces: PlaceItem[];
  myFavoritePlaceIds: string[];
  myReviewedPlaceIds: string[];
  myLikedReviewKeys: string[];
  myPlaceVisits: Record<string, PlaceVisitEntry>;
  isAdmin?: boolean;
}

export function resolveSafeAuthorName(
  displayName?: string | null,
  email?: string | null
): string {
  const candidate =
    displayName?.trim() ||
    (email ? email.split('@')[0]?.trim() : '') ||
    'Kullanıcı';
  const clean = candidate.slice(0, STORAGE_LIMITS.AUTHOR_NAME_MAX).trim();
  return clean.length >= 1 ? clean : 'Kullanıcı';
}

export function formatShortPersonName(rawName: string): string {
  const trimmed = rawName.trim().replace(/\s+/g, ' ');
  if (!trimmed) return 'Kullanıcı';
  const parts = trimmed.split(' ').filter(Boolean);
  if (parts.length < 2) return parts[0];
  const last = parts[parts.length - 1];
  const initial = last.charAt(0).toLocaleUpperCase('tr-TR');
  if (!initial) return parts.slice(0, -1).join(' ');
  return `${parts.slice(0, -1).join(' ')} ${initial}.`;
}

export function normalizeCategory(raw: unknown): PlaceCategory {
  if (typeof raw !== 'string') return 'restaurant';
  const clean = raw.trim().slice(0, STORAGE_LIMITS.CATEGORY_MAX);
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

  for (const key of BUILT_IN_CATEGORY_KEYS) {
    if (key.toLocaleLowerCase('tr') === lower) return key;
    const label = CATEGORY_LABELS[key as BuiltInPlaceCategory];
    if (label.toLocaleLowerCase('tr') === lower) return key;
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
      if (typeof item === 'string' && item.trim()) rawList.push(item.trim());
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
    const clean = tag.slice(0, STORAGE_LIMITS.CUISINE_TYPE_MAX).trim();
    if (!clean) continue;
    const key = clean.toLocaleLowerCase('tr');
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(clean);
    if (deduped.length >= STORAGE_LIMITS.MAX_CUISINE_TYPES) break;
  }

  return {
    cuisineTypes: deduped,
    cuisineType: deduped.join(', ').slice(0, STORAGE_LIMITS.CUISINE_SUMMARY_MAX),
  };
}

export function computeReviewAggregates(
  reviews: ReviewItem[],
  fallbackCover = ''
): {
  avgRating: number;
  reviewCount: number;
  ratingSum: number;
  avgPriceRating: number;
  priceRatingCount: number;
  priceRatingSum: number;
  visitorCount: number;
  hasReceipt: boolean;
  likeCount: number;
  latestComment: string;
  coverImage: string;
} {
  const sorted = [...reviews].sort((a, b) => b.createdAt - a.createdAt);
  const reviewCount = sorted.length;
  const ratingSum = sorted.reduce((acc, r) => acc + r.rating, 0);
  const avgRating = reviewCount > 0 ? Math.round((ratingSum / reviewCount) * 100) / 100 : 0;

  const priceReviews = sorted.filter((r) => typeof r.priceRating === 'number');
  const priceRatingCount = priceReviews.length;
  const priceRatingSum = priceReviews.reduce((acc, r) => acc + (r.priceRating || 0), 0);
  const avgPriceRating =
    priceRatingCount > 0 ? Math.round((priceRatingSum / priceRatingCount) * 100) / 100 : 0;

  const visitorIds = new Set(sorted.map((r) => r.ownerId).filter(Boolean));
  const visitorCount = visitorIds.size;
  const hasReceipt = sorted.some((r) => Boolean(r.receiptImage || r.receiptNote));
  const likeCount = sorted.reduce(
    (acc, r) =>
      acc + (typeof r.likeCount === 'number' && Number.isFinite(r.likeCount) ? Math.max(0, r.likeCount) : 0),
    0
  );

  const latestComment = sorted[0]?.comment ?? '';
  const coverImage = sorted.find((r) => r.photos.length > 0)?.photos[0] ?? fallbackCover;

  return {
    avgRating,
    reviewCount,
    ratingSum,
    avgPriceRating,
    priceRatingCount,
    priceRatingSum,
    visitorCount,
    hasReceipt,
    likeCount,
    latestComment,
    coverImage,
  };
}

async function getAuthHeaders(
  includeJson = false,
  forceRefresh = false
): Promise<Record<string, string>> {
  const headers: Record<string, string> = {};
  if (includeJson) {
    headers['Content-Type'] = 'application/json';
  }
  const currentUser = auth.currentUser;
  if (currentUser) {
    try {
      const token = await currentUser.getIdToken(forceRefresh);
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }
    } catch {
      // Proceed without token if unavailable
    }
  }
  return headers;
}

const GET_TIMEOUT_MS = 15_000;
const MUTATION_TIMEOUT_MS = 25_000;
const MAX_GET_RETRIES = 2;
const RETRYABLE_HTTP_STATUSES = new Set([502, 503, 504]);

function delayWithJitter(attempt: number): Promise<void> {
  const base = 220 * Math.pow(2, attempt);
  const jitter = Math.floor(Math.random() * 120);
  return new Promise((resolve) => setTimeout(resolve, base + jitter));
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchWithSafeGetRetry(
  url: string,
  init: RequestInit,
  isSafeGet: boolean
): Promise<Response> {
  const timeoutMs = isSafeGet ? GET_TIMEOUT_MS : MUTATION_TIMEOUT_MS;
  const maxAttempts = isSafeGet ? MAX_GET_RETRIES + 1 : 1;
  let lastError: unknown;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      const response = await fetchWithTimeout(url, init, timeoutMs);
      if (isSafeGet && RETRYABLE_HTTP_STATUSES.has(response.status) && attempt < maxAttempts - 1) {
        await delayWithJitter(attempt);
        continue;
      }
      return response;
    } catch (err) {
      lastError = err;
      const isAbort = err instanceof Error && err.name === 'AbortError';
      if (!isSafeGet || attempt >= maxAttempts - 1) {
        if (isAbort) {
          throw new Error('Sunucu yanıt süresi doldu. Lütfen tekrar deneyin.');
        }
        throw err;
      }
      await delayWithJitter(attempt);
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error('Sunucuya bağlanılamadı. Lütfen tekrar deneyin.');
}

export async function apiRequest<T>(
  url: string,
  options: {
    method?: string;
    body?: unknown;
    requireAuth?: boolean;
  } = {}
): Promise<T> {
  const method = options.method || 'GET';
  const hasBody = options.body !== undefined;
  const headers = await getAuthHeaders(hasBody);

  if (options.requireAuth && !headers.Authorization) {
    throw new Error('Bu işlem için giriş yapmanız gerekiyor.');
  }

  const response = await fetchWithSafeGetRetry(
    url,
    {
      method,
      headers,
      cache: 'no-store',
      ...(hasBody ? { body: JSON.stringify(options.body) } : {}),
    },
    method === 'GET'
  );

  const text = await response.text();
  let parsed: Record<string, unknown> = {};
  if (text) {
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      if (response.ok) {
        throw new Error('Sunucudan geçersiz yanıt alındı.');
      }
      parsed = {};
    }
  }

  if (!response.ok) {
    const errMsg =
      typeof parsed.error === 'string' && parsed.error.trim()
        ? parsed.error
        : RETRYABLE_HTTP_STATUSES.has(response.status)
          ? 'Veritabanı şu anda geçici olarak yanıt veremiyor. Lütfen birkaç saniye sonra tekrar deneyin.'
          : `Sunucu hatası (${response.status}).`;
    throw new Error(errMsg);
  }

  return parsed as T;
}

type ConditionalGetResult<T> =
  | { notModified: true; etag?: string }
  | { notModified: false; data: T; etag?: string };

async function apiConditionalGet<T>(
  url: string,
  options: {
    etag?: string;
    requireAuth?: boolean;
    skipAuth?: boolean;
    cacheMode?: RequestCache;
    retryOn401?: boolean;
  } = {}
): Promise<ConditionalGetResult<T>> {
  const execute = async (forceRefresh: boolean): Promise<ConditionalGetResult<T>> => {
    const headers = options.skipAuth ? {} : await getAuthHeaders(false, forceRefresh);
    if (options.requireAuth && !headers.Authorization) {
      throw new Error('Bu işlem için giriş yapmanız gerekiyor.');
    }
    if (options.etag) {
      headers['If-None-Match'] = options.etag;
    }

    const response = await fetchWithSafeGetRetry(
      url,
      {
        method: 'GET',
        headers,
        cache: options.cacheMode ?? (options.skipAuth ? 'default' : 'no-cache'),
      },
      true
    );

    if (
      response.status === 401 &&
      !options.skipAuth &&
      options.retryOn401 &&
      !forceRefresh &&
      auth.currentUser
    ) {
      return execute(true);
    }

    const nextEtag = response.headers.get('etag') || options.etag || undefined;
    if (response.status === 304) {
      return { notModified: true, etag: nextEtag };
    }

    const text = await response.text();
    let parsed: Record<string, unknown> = {};
    if (text) {
      try {
        parsed = JSON.parse(text) as Record<string, unknown>;
      } catch {
        if (response.ok) {
          throw new Error('Sunucudan geçersiz yanıt alındı.');
        }
        parsed = {};
      }
    }

    if (!response.ok) {
      const errMsg =
        typeof parsed.error === 'string' && parsed.error.trim()
          ? parsed.error
          : RETRYABLE_HTTP_STATUSES.has(response.status)
            ? 'Veritabanı şu anda geçici olarak yanıt veremiyor. Lütfen birkaç saniye sonra tekrar deneyin.'
            : `Sunucu hatası (${response.status}).`;
      throw new Error(errMsg);
    }

    return {
      notModified: false,
      data: parsed as T,
      etag: response.headers.get('etag') || undefined,
    };
  };

  return execute(false);
}

function normalizeBootstrapResponse(raw: unknown): BootstrapResponse | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.places)) return null;
  return {
    places: obj.places as PlaceItem[],
    myWishlistPlaces: Array.isArray(obj.myWishlistPlaces) ? (obj.myWishlistPlaces as PlaceItem[]) : [],
    myFavoritePlaceIds: Array.isArray(obj.myFavoritePlaceIds)
      ? obj.myFavoritePlaceIds.filter((x): x is string => typeof x === 'string')
      : [],
    myReviewedPlaceIds: Array.isArray(obj.myReviewedPlaceIds)
      ? obj.myReviewedPlaceIds.filter((x): x is string => typeof x === 'string')
      : [],
    myLikedReviewKeys: Array.isArray(obj.myLikedReviewKeys)
      ? obj.myLikedReviewKeys.filter((x): x is string => typeof x === 'string')
      : [],
    myPlaceVisits: normalizePlaceVisitsMap(obj.myPlaceVisits),
    isAdmin: obj.isAdmin === true,
  };
}

interface BootstrapState {
  uid: string | null;
  data: BootstrapResponse | null;
  fetchedAt: number;
  etag?: string;
  publicPlacesEtag?: string;
  userStateEtag?: string;
}

const bootstrapState: BootstrapState = {
  uid: null,
  data: null,
  fetchedAt: 0,
  etag: undefined,
  publicPlacesEtag: undefined,
  userStateEtag: undefined,
};

let bootstrapInFlight: Promise<BootstrapResponse> | null = null;
let bootstrapInFlightUid: string | null = null;
let bootstrapSeq = 0;

function invalidateInFlightBootstrap(): void {
  bootstrapSeq += 1;
  bootstrapInFlight = null;
  bootstrapInFlightUid = null;
}

const placesListeners = new Set<(places: PlaceItem[]) => void>();
const placesErrorListeners = new Set<(err: Error) => void>();
const wishlistListeners = new Map<string, Set<(places: PlaceItem[]) => void>>();
const favoriteListeners = new Map<string, Set<(ids: string[]) => void>>();
const likedReviewKeysListeners = new Map<string, Set<(keys: string[]) => void>>();
const visitListeners = new Map<string, Set<(visits: Record<string, PlaceVisitEntry>) => void>>();
const adminListeners = new Map<string, Set<(isAdmin: boolean) => void>>();

const MAX_MEMORY_REVIEWS_ENTRIES = 80;
const reviewsState = new Map<string, { items: ReviewItem[]; fetchedAt: number; etag?: string }>();
const reviewsInFlight = new Map<string, Promise<ReviewItem[]>>();
const reviewListeners = new Map<string, Set<(reviews: ReviewItem[]) => void>>();

function setReviewsStateEntry(
  placeId: string,
  entry: { items: ReviewItem[]; fetchedAt: number; etag?: string }
): void {
  if (reviewsState.has(placeId)) {
    reviewsState.delete(placeId);
  }
  reviewsState.set(placeId, entry);
  while (reviewsState.size > MAX_MEMORY_REVIEWS_ENTRIES) {
    const oldestKey = reviewsState.keys().next().value;
    if (!oldestKey) break;
    reviewsState.delete(oldestKey);
    validatedReviewsInLoad.delete(oldestKey);
  }
}

function notifyAllBootstrapSubscribers(): void {
  const data = bootstrapState.data;
  if (!data) return;

  for (const listener of placesListeners) {
    listener(data.places);
  }

  const uid = bootstrapState.uid;
  if (uid) {
    const wishSet = wishlistListeners.get(uid);
    if (wishSet) {
      for (const listener of wishSet) listener(data.myWishlistPlaces);
    }
    const favSet = favoriteListeners.get(uid);
    if (favSet) {
      for (const listener of favSet) listener(data.myFavoritePlaceIds);
    }
    const likeSet = likedReviewKeysListeners.get(uid);
    if (likeSet) {
      for (const listener of likeSet) listener(data.myLikedReviewKeys);
    }
    const visitSet = visitListeners.get(uid);
    if (visitSet) {
      for (const listener of visitSet) listener(data.myPlaceVisits);
    }
    const adminSet = adminListeners.get(uid);
    if (adminSet) {
      for (const listener of adminSet) listener(Boolean(data.isAdmin));
    }
  }
}

function notifyPlaceReviews(placeId: string): void {
  const entry = reviewsState.get(placeId);
  const listeners = reviewListeners.get(placeId);
  if (!entry || !listeners) return;
  for (const cb of listeners) {
    cb(entry.items);
  }
}

interface UserBootstrapResponse {
  myWishlistPlaces?: PlaceItem[];
  myFavoritePlaceIds?: string[];
  myReviewedPlaceIds?: string[];
  myLikedReviewKeys?: string[];
  myPlaceVisits?: Record<string, PlaceVisitEntry>;
  isAdmin?: boolean;
}

function parsePackedEtags(packed?: string): { publicEtag?: string; userEtag?: string } {
  if (!packed) return {};
  if (packed.startsWith('{')) {
    try {
      const parsed = JSON.parse(packed) as { p?: unknown; u?: unknown };
      return {
        publicEtag: typeof parsed.p === 'string' ? parsed.p : undefined,
        userEtag: typeof parsed.u === 'string' ? parsed.u : undefined,
      };
    } catch {
      return {};
    }
  }
  return {};
}

function packEtags(publicEtag?: string, userEtag?: string): string | undefined {
  if (!publicEtag && !userEtag) return undefined;
  return JSON.stringify({
    ...(publicEtag ? { p: publicEtag } : {}),
    ...(userEtag ? { u: userEtag } : {}),
  });
}

async function persistBootstrapToCache(
  uid: string | null,
  data: BootstrapResponse,
  publicPlacesEtag?: string,
  userStateEtag?: string
): Promise<void> {
  const now = Date.now();
  const packedEtag = packEtags(publicPlacesEtag, userStateEtag);
  bootstrapState.uid = uid;
  bootstrapState.data = data;
  bootstrapState.fetchedAt = now;
  bootstrapState.etag = packedEtag;
  bootstrapState.publicPlacesEtag = publicPlacesEtag;
  bootstrapState.userStateEtag = userStateEtag;
  const cacheKey = `${CACHE_KEY_BOOTSTRAP}_${uid || 'guest'}`;
  await writeCacheSnapshot(cacheKey, data, now, packedEtag);
}

export async function refreshTursoBootstrap(force = false): Promise<BootstrapResponse> {
  const currentUid = auth.currentUser?.uid ?? null;
  const scopeKey = currentUid || 'guest';
  const now = Date.now();
  const recentMutation = hasRecentServerMutation(now);
  const bypassCache = force || recentMutation;

  if (
    !bypassCache &&
    validatedBootstrapScopesInLoad.has(scopeKey) &&
    bootstrapState.data &&
    bootstrapState.uid === currentUid &&
    now - bootstrapState.fetchedAt < BOOTSTRAP_TTL_MS
  ) {
    return bootstrapState.data;
  }

  if (bootstrapInFlight && bootstrapInFlightUid === currentUid && !force) {
    return bootstrapInFlight;
  }

  const cacheKey = `${CACHE_KEY_BOOTSTRAP}_${scopeKey}`;

  const mySeq = ++bootstrapSeq;
  bootstrapInFlightUid = currentUid;
  let currentPromise: Promise<BootstrapResponse> | null = null;
  currentPromise = (async () => {
    try {
      if (!bootstrapState.data || bootstrapState.uid !== currentUid) {
        bootstrapState.etag = undefined;
        bootstrapState.publicPlacesEtag = undefined;
        bootstrapState.userStateEtag = undefined;
        const cached = await readCacheSnapshot<BootstrapResponse>(cacheKey);
        if (mySeq !== bootstrapSeq || (auth.currentUser?.uid ?? null) !== currentUid) {
          return bootstrapState.data ?? normalizeBootstrapResponse(cached?.data) ?? {
            places: [],
            myWishlistPlaces: [],
            myFavoritePlaceIds: [],
            myReviewedPlaceIds: [],
            myLikedReviewKeys: [],
            myPlaceVisits: {},
            isAdmin: false,
          };
        }
        const normalizedCached = normalizeBootstrapResponse(cached?.data);
        if (cached && normalizedCached) {
          const unpacked = parsePackedEtags(cached.etag);
          bootstrapState.uid = currentUid;
          bootstrapState.data = normalizedCached;
          bootstrapState.fetchedAt = cached.fetchedAt;
          bootstrapState.etag = cached.etag;
          bootstrapState.publicPlacesEtag = unpacked.publicEtag;
          bootstrapState.userStateEtag = unpacked.userEtag;
          notifyAllBootstrapSubscribers();
          if (
            !bypassCache &&
            Date.now() - cached.fetchedAt < BOOTSTRAP_RELOAD_CACHE_TTL_MS
          ) {
            validatedBootstrapScopesInLoad.add(scopeKey);
            return normalizedCached;
          }
        }
      }

      const fetchNow = Date.now();
      const publicUrl = bypassCache ? `/api/places?public=1&t=${fetchNow}` : '/api/places?public=1';
      const userUrl = currentUid
        ? `/api/bootstrap?scope=user&s=${encodeURIComponent(currentUid.slice(0, 8))}${bypassCache ? `&t=${fetchNow}` : ''}`
        : null;
      const publicEtagToSend =
        !bypassCache && bootstrapState.data ? bootstrapState.publicPlacesEtag : undefined;
      const userEtagToSend =
        !bypassCache && bootstrapState.uid === currentUid && bootstrapState.data
          ? bootstrapState.userStateEtag
          : undefined;

      const [publicRes, userRes] = await Promise.all([
        apiConditionalGet<{ places: PlaceItem[] }>(publicUrl, {
          etag: publicEtagToSend,
          skipAuth: true,
          cacheMode: bypassCache ? 'no-store' : 'default',
        }),
        userUrl
          ? apiConditionalGet<UserBootstrapResponse>(userUrl, {
              etag: userEtagToSend,
              requireAuth: true,
              retryOn401: true,
              cacheMode: bypassCache ? 'no-store' : 'no-cache',
            })
          : Promise.resolve(null),
      ]);

      if (mySeq !== bootstrapSeq || (auth.currentUser?.uid ?? null) !== currentUid) {
        return bootstrapState.data ?? {
          places: [],
          myWishlistPlaces: [],
          myFavoritePlaceIds: [],
          myReviewedPlaceIds: [],
          myLikedReviewKeys: [],
          myPlaceVisits: {},
          isAdmin: false,
        };
      }

      let nextPlaces: PlaceItem[] | undefined;
      let nextPublicEtag = publicRes.etag;
      if (publicRes.notModified) {
        if (bootstrapState.data?.places) {
          nextPlaces = bootstrapState.data.places;
          nextPublicEtag = publicRes.etag || bootstrapState.publicPlacesEtag;
        } else {
          const rawPublic = await apiConditionalGet<{ places: PlaceItem[] }>(publicUrl, {
            skipAuth: true,
          });
          if (!rawPublic.notModified) {
            nextPlaces = rawPublic.data.places;
            nextPublicEtag = rawPublic.etag;
          }
        }
      } else {
        nextPlaces = publicRes.data.places;
      }

      let nextUserState: UserBootstrapResponse = {
        myWishlistPlaces: [],
        myFavoritePlaceIds: [],
        myReviewedPlaceIds: [],
        myLikedReviewKeys: [],
        myPlaceVisits: {},
        isAdmin: false,
      };
      let nextUserEtag: string | undefined;

      if (userRes && userUrl) {
        if (userRes.notModified) {
          if (bootstrapState.data && bootstrapState.uid === currentUid) {
            nextUserState = {
              myWishlistPlaces: bootstrapState.data.myWishlistPlaces,
              myFavoritePlaceIds: bootstrapState.data.myFavoritePlaceIds,
              myReviewedPlaceIds: bootstrapState.data.myReviewedPlaceIds,
              myLikedReviewKeys: bootstrapState.data.myLikedReviewKeys,
              myPlaceVisits: bootstrapState.data.myPlaceVisits,
              isAdmin: bootstrapState.data.isAdmin,
            };
            nextUserEtag = userRes.etag || bootstrapState.userStateEtag;
          } else {
            const rawUser = await apiRequest<UserBootstrapResponse>(userUrl, {
              method: 'GET',
              requireAuth: true,
            });
            nextUserState = rawUser;
          }
        } else {
          nextUserState = userRes.data;
          nextUserEtag = userRes.etag;
        }
      }

      if (mySeq !== bootstrapSeq || (auth.currentUser?.uid ?? null) !== currentUid) {
        return bootstrapState.data ?? {
          places: nextPlaces ?? [],
          myWishlistPlaces: [],
          myFavoritePlaceIds: [],
          myReviewedPlaceIds: [],
          myLikedReviewKeys: [],
          myPlaceVisits: {},
          isAdmin: false,
        };
      }

      const fresh = normalizeBootstrapResponse({
        places: nextPlaces,
        ...nextUserState,
      });
      if (!fresh) {
        throw new Error('Mekân verileri geçersiz formatta döndü.');
      }
      validatedBootstrapScopesInLoad.add(scopeKey);
      await persistBootstrapToCache(currentUid, fresh, nextPublicEtag, nextUserEtag);
      notifyAllBootstrapSubscribers();
      return fresh;
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      if (mySeq === bootstrapSeq && !bootstrapState.data) {
        for (const cb of placesErrorListeners) cb(error);
      }
      throw error;
    } finally {
      if (bootstrapInFlight === currentPromise) {
        bootstrapInFlight = null;
        bootstrapInFlightUid = null;
      }
    }
  })();

  bootstrapInFlight = currentPromise;
  return currentPromise;
}

if (typeof window !== 'undefined') {
  let lastFocusCheck = 0;
  const refreshIfStale = () => {
    if (document.visibilityState === 'hidden') return;
    const now = Date.now();
    if (now - lastFocusCheck < 30000) return;
    lastFocusCheck = now;
    if (now - bootstrapState.fetchedAt > BOOTSTRAP_TTL_MS) {
      void refreshTursoBootstrap(false).catch(() => {});
    }
  };
  window.addEventListener('focus', refreshIfStale);
  document.addEventListener('visibilitychange', refreshIfStale);
}

export function clearFirestoreReadCaches(): void {
  bootstrapSeq += 1;
  bootstrapInFlight = null;
  bootstrapInFlightUid = null;
  bootstrapState.data = null;
  bootstrapState.fetchedAt = 0;
  bootstrapState.uid = null;
  bootstrapState.etag = undefined;
  bootstrapState.publicPlacesEtag = undefined;
  bootstrapState.userStateEtag = undefined;
  validatedBootstrapScopesInLoad.clear();
  validatedReviewsInLoad.clear();
  reviewsState.clear();
  clearEditSuggestionsCache();
  void clearCacheSnapshots();
}

export function subscribePlaces(
  onData: (places: PlaceItem[]) => void,
  onError: (error: Error) => void
): () => void {
  placesListeners.add(onData);
  placesErrorListeners.add(onError);

  if (bootstrapState.data) {
    onData(bootstrapState.data.places);
  }
  void refreshTursoBootstrap(false).catch((err) => {
    if (!bootstrapState.data) {
      onError(err instanceof Error ? err : new Error(String(err)));
    }
  });

  return () => {
    placesListeners.delete(onData);
    placesErrorListeners.delete(onError);
  };
}

export function subscribeUserWishlistPlaces(
  userId: string,
  onData: (places: PlaceItem[]) => void,
  onError: (error: Error) => void
): () => void {
  let set = wishlistListeners.get(userId);
  if (!set) {
    set = new Set();
    wishlistListeners.set(userId, set);
  }
  set.add(onData);

  if (bootstrapState.data && bootstrapState.uid === userId) {
    onData(bootstrapState.data.myWishlistPlaces);
  }
  void refreshTursoBootstrap(false).catch((err) => {
    if (!bootstrapState.data) {
      onError(err instanceof Error ? err : new Error(String(err)));
    }
  });

  return () => {
    wishlistListeners.get(userId)?.delete(onData);
  };
}

export function subscribeUserFavoritePlaceIds(
  userId: string,
  onData: (ids: string[]) => void,
  onError?: (error: Error) => void
): () => void {
  let set = favoriteListeners.get(userId);
  if (!set) {
    set = new Set();
    favoriteListeners.set(userId, set);
  }
  set.add(onData);

  if (bootstrapState.data && bootstrapState.uid === userId) {
    onData(bootstrapState.data.myFavoritePlaceIds);
  }
  void refreshTursoBootstrap(false).catch((err) => {
    if (!bootstrapState.data && onError) {
      onError(err instanceof Error ? err : new Error(String(err)));
    }
  });

  return () => {
    favoriteListeners.get(userId)?.delete(onData);
  };
}

export function subscribeUserLikedReviewKeys(
  userId: string,
  onData: (keys: string[]) => void,
  onError?: (error: Error) => void
): () => void {
  let set = likedReviewKeysListeners.get(userId);
  if (!set) {
    set = new Set();
    likedReviewKeysListeners.set(userId, set);
  }
  set.add(onData);

  if (bootstrapState.data && bootstrapState.uid === userId) {
    onData(bootstrapState.data.myLikedReviewKeys);
  }
  void refreshTursoBootstrap(false).catch((err) => {
    if (!bootstrapState.data && onError) {
      onError(err instanceof Error ? err : new Error(String(err)));
    }
  });

  return () => {
    likedReviewKeysListeners.get(userId)?.delete(onData);
  };
}

export function subscribeUserPlaceVisits(
  userId: string,
  onData: (visits: Record<string, PlaceVisitEntry>) => void,
  onError?: (error: Error) => void
): () => void {
  let set = visitListeners.get(userId);
  if (!set) {
    set = new Set();
    visitListeners.set(userId, set);
  }
  set.add(onData);

  if (bootstrapState.data && bootstrapState.uid === userId) {
    onData(bootstrapState.data.myPlaceVisits);
  }
  void refreshTursoBootstrap(false).catch((err) => {
    if (!bootstrapState.data && onError) {
      onError(err instanceof Error ? err : new Error(String(err)));
    }
  });

  return () => {
    visitListeners.get(userId)?.delete(onData);
  };
}

export function subscribeIsAdmin(
  userId: string,
  onData: (isAdmin: boolean) => void
): () => void {
  let set = adminListeners.get(userId);
  if (!set) {
    set = new Set();
    adminListeners.set(userId, set);
  }
  set.add(onData);

  if (bootstrapState.data && bootstrapState.uid === userId) {
    onData(Boolean(bootstrapState.data.isAdmin));
  }
  void refreshTursoBootstrap(false).catch(() => {});

  return () => {
    adminListeners.get(userId)?.delete(onData);
  };
}

export async function findUserReviewedPlaceIds(
  userId: string,
  _places: PlaceItem[],
  _cache: Map<string, UserReviewLookupCacheEntry>,
  _options?: { fetchMissing?: boolean }
): Promise<Set<string>> {
  if (bootstrapState.data && bootstrapState.uid === userId) {
    return new Set(bootstrapState.data.myReviewedPlaceIds);
  }
  try {
    const data = await refreshTursoBootstrap(false);
    return new Set(data.myReviewedPlaceIds);
  } catch {
    return new Set();
  }
}

async function fetchReviewsOnce(placeId: string, force = false): Promise<ReviewItem[]> {
  const now = Date.now();
  const bypassCache = force;
  const mem = reviewsState.get(placeId);
  if (
    !bypassCache &&
    validatedReviewsInLoad.has(placeId) &&
    mem &&
    now - mem.fetchedAt < REVIEWS_TTL_MS
  ) {
    return mem.items;
  }

  const pending = reviewsInFlight.get(placeId);
  if (pending && !force) return pending;

  const cacheKey = `${CACHE_KEY_REVIEWS_PREFIX}${placeId}`;
  let req: Promise<ReviewItem[]> | null = null;
  req = (async () => {
    try {
      let cachedEtag = reviewsState.get(placeId)?.etag;
      if (!reviewsState.get(placeId)) {
        const cached = await readCacheSnapshot<ReviewItem[]>(cacheKey);
        if (cached && Array.isArray(cached.data)) {
          cachedEtag = cached.etag;
          setReviewsStateEntry(placeId, {
            items: cached.data,
            fetchedAt: cached.fetchedAt,
            etag: cached.etag,
          });
          notifyPlaceReviews(placeId);
          if (!bypassCache && Date.now() - cached.fetchedAt < REVIEWS_RELOAD_CACHE_TTL_MS) {
            validatedReviewsInLoad.add(placeId);
            return cached.data;
          }
        }
      }

      const fetchNow = Date.now();
      const reviewsUrl = bypassCache
        ? `/api/reviews?placeId=${encodeURIComponent(placeId)}&t=${fetchNow}`
        : `/api/reviews?placeId=${encodeURIComponent(placeId)}`;

      const res = await apiConditionalGet<{ reviews: ReviewItem[] }>(reviewsUrl, {
        etag: bypassCache ? undefined : cachedEtag,
        skipAuth: true,
        cacheMode: bypassCache ? 'no-store' : 'default',
      });
      const currentMem = reviewsState.get(placeId);
      if (res.notModified && currentMem) {
        const ts = Date.now();
        const nextEtag = res.etag || currentMem.etag;
        setReviewsStateEntry(placeId, { items: currentMem.items, fetchedAt: ts, etag: nextEtag });
        validatedReviewsInLoad.add(placeId);
        await writeCacheSnapshot(cacheKey, currentMem.items, ts, nextEtag);
        return currentMem.items;
      }

      let raw: { reviews: ReviewItem[] };
      let freshEtag: string | undefined;
      if (res.notModified) {
        const fallbackRes = await apiConditionalGet<{ reviews: ReviewItem[] }>(reviewsUrl, {
          skipAuth: true,
        });
        raw = fallbackRes.notModified ? { reviews: [] } : fallbackRes.data;
        freshEtag = fallbackRes.etag;
      } else {
        raw = res.data;
        freshEtag = res.etag;
      }
      const items = Array.isArray(raw.reviews) ? raw.reviews : [];
      const ts = Date.now();
      setReviewsStateEntry(placeId, { items, fetchedAt: ts, etag: freshEtag });
      validatedReviewsInLoad.add(placeId);
      await writeCacheSnapshot(cacheKey, items, ts, freshEtag);
      notifyPlaceReviews(placeId);
      return items;
    } finally {
      if (reviewsInFlight.get(placeId) === req) {
        reviewsInFlight.delete(placeId);
      }
    }
  })();

  reviewsInFlight.set(placeId, req);
  return req;
}

export function subscribePlaceReviews(
  placeId: string,
  onData: (reviews: ReviewItem[]) => void,
  onError: (error: Error) => void
): () => void {
  let set = reviewListeners.get(placeId);
  if (!set) {
    set = new Set();
    reviewListeners.set(placeId, set);
  }
  set.add(onData);

  const mem = reviewsState.get(placeId);
  if (mem) onData(mem.items);

  void fetchReviewsOnce(placeId, false).catch((err) => {
    if (!reviewsState.get(placeId)) {
      onError(err instanceof Error ? err : new Error(String(err)));
    }
  });

  return () => {
    reviewListeners.get(placeId)?.delete(onData);
  };
}

export async function createPlaceWithInitialReview(
  userId: string,
  _authorName: string,
  input: CreatePlaceInput
): Promise<string> {
  const res = await apiRequest<{ placeId: string; place: PlaceItem }>('/api/places', {
    method: 'POST',
    body: input,
    requireAuth: true,
  });
  markRecentServerMutation();

  if (res.place && bootstrapState.data && bootstrapState.uid === userId) {
    const nextPlaces = [
      res.place,
      ...bootstrapState.data.places.filter((p) => p.id !== res.placeId),
    ];
    const nextWish =
      res.place.visitStatus === 'wishlist'
        ? [res.place, ...bootstrapState.data.myWishlistPlaces.filter((p) => p.id !== res.placeId)]
        : bootstrapState.data.myWishlistPlaces;
    const nextReviewed =
      res.place.visitStatus === 'visited' && !bootstrapState.data.myReviewedPlaceIds.includes(res.placeId)
        ? [...bootstrapState.data.myReviewedPlaceIds, res.placeId]
        : bootstrapState.data.myReviewedPlaceIds;
    const nextFavs =
      input.isFavorite && res.place.visitStatus === 'visited'
        ? Array.from(new Set([...bootstrapState.data.myFavoritePlaceIds, res.placeId]))
        : bootstrapState.data.myFavoritePlaceIds;

    const nextBootstrap: BootstrapResponse = {
      ...bootstrapState.data,
      places: nextPlaces,
      myWishlistPlaces: nextWish,
      myReviewedPlaceIds: nextReviewed,
      myFavoritePlaceIds: nextFavs,
    };
    bootstrapState.data = nextBootstrap;
    bootstrapState.fetchedAt = Date.now();
    bootstrapState.etag = undefined;
    bootstrapState.publicPlacesEtag = undefined;
    bootstrapState.userStateEtag = undefined;
    notifyAllBootstrapSubscribers();
    await persistBootstrapToCache(userId, nextBootstrap);
  } else {
    await refreshTursoBootstrap(true);
  }

  return res.placeId;
}

async function patchPlaceLocally(
  placeId: string,
  patch: Partial<PlaceItem>,
  options?: { preserveUpdatedAt?: boolean }
): Promise<void> {
  if (!bootstrapState.data) {
    await refreshTursoBootstrap(true);
    return;
  }
  const existsInLists =
    bootstrapState.data.places.some((p) => p.id === placeId) ||
    bootstrapState.data.myWishlistPlaces.some((p) => p.id === placeId);
  if (!existsInLists) {
    await refreshTursoBootstrap(true);
    return;
  }
  const now = Date.now();
  const apply = (list: PlaceItem[]) =>
    list.map((p) =>
      p.id === placeId
        ? { ...p, ...patch, ...(options?.preserveUpdatedAt ? {} : { updatedAt: now }) }
        : p
    );

  await persistBootstrapToCache(bootstrapState.uid, {
    ...bootstrapState.data,
    places: apply(bootstrapState.data.places),
    myWishlistPlaces: apply(bootstrapState.data.myWishlistPlaces),
  });
  notifyAllBootstrapSubscribers();
}

export async function updatePlaceMapsUrl(
  placeId: string,
  mapsUrl: string,
  userId?: string,
  isWishlist?: boolean
): Promise<void> {
  const cleanUrl = mapsUrl.trim();
  await apiRequest('/api/places', {
    method: 'PATCH',
    body: { mode: 'mapsUrl', placeId, mapsUrl: cleanUrl, isWishlist: Boolean(isWishlist) },
    requireAuth: true,
  });
  markRecentServerMutation();
  await patchPlaceLocally(placeId, {
    mapsUrl: cleanUrl,
    mapsUrlOwnerId: cleanUrl ? userId || bootstrapState.uid || '' : '',
  });
}

export async function updatePlacePhone(
  placeId: string,
  phone: string,
  userId?: string,
  isWishlist?: boolean
): Promise<{ phone: string; phoneOwnerId: string }> {
  const cleanPhone = phone.trim();
  const res = await apiRequest<{
    ok?: boolean;
    phone?: string;
    phoneOwnerId?: string;
  }>('/api/places', {
    method: 'PATCH',
    body: { mode: 'phone', placeId, phone: cleanPhone, isWishlist: Boolean(isWishlist) },
    requireAuth: true,
  });
  markRecentServerMutation();
  const finalPhone = typeof res.phone === 'string' ? res.phone : cleanPhone;
  const finalOwner =
    typeof res.phoneOwnerId === 'string'
      ? res.phoneOwnerId
      : finalPhone
        ? userId || bootstrapState.uid || ''
        : '';
  await patchPlaceLocally(placeId, {
    phone: finalPhone,
    phoneOwnerId: finalOwner,
  });
  return { phone: finalPhone, phoneOwnerId: finalOwner };
}

export async function updatePlacePromoUrl(
  placeId: string,
  promoUrl: string,
  userId?: string,
  optionsOrWishlist?: boolean | UpdatePromoUrlOptions
): Promise<void> {
  const cleanUrl = promoUrl.trim();
  const opts: UpdatePromoUrlOptions =
    typeof optionsOrWishlist === 'boolean'
      ? { isWishlist: optionsOrWishlist }
      : optionsOrWishlist || {};

  const res = await apiRequest<{
    ok?: boolean;
    promoUrl?: string;
    promoUrlOwnerId?: string;
    promoLinks?: PromoLinkItem[];
    hasInstagramLink?: boolean;
  }>('/api/places', {
    method: 'PATCH',
    body: {
      mode: 'promoUrl',
      placeId,
      promoUrl: cleanUrl,
      ...(opts.linkId ? { linkId: opts.linkId } : {}),
      ...(opts.action ? { action: opts.action } : {}),
      isWishlist: Boolean(opts.isWishlist),
    },
    requireAuth: true,
  });
  markRecentServerMutation();

  if (Array.isArray(res.promoLinks)) {
    await patchPlaceLocally(placeId, {
      promoUrl: res.promoUrl ?? res.promoLinks[0]?.url ?? '',
      promoUrlOwnerId: res.promoUrlOwnerId ?? res.promoLinks[0]?.ownerId ?? '',
      promoLinks: res.promoLinks,
      ...(typeof res.hasInstagramLink === 'boolean'
        ? { hasInstagramLink: res.hasInstagramLink }
        : {}),
    });
  } else {
    await patchPlaceLocally(placeId, {
      promoUrl: cleanUrl,
      promoUrlOwnerId: cleanUrl ? userId || bootstrapState.uid || '' : '',
      ...(typeof res.hasInstagramLink === 'boolean'
        ? { hasInstagramLink: res.hasInstagramLink }
        : {}),
    });
  }
}

export async function updatePlaceTagsAndLocation(
  placeId: string,
  input: UpdatePlaceTagsAndLocationInput,
  _userId?: string,
  isWishlist?: boolean
): Promise<void> {
  const res = await apiRequest<{
    ok?: boolean;
    categoryOwnerId?: string;
    cuisineOwnerId?: string;
    locationAreaOwnerId?: string;
  }>('/api/places', {
    method: 'PATCH',
    body: { mode: 'metadata', placeId, ...input, isWishlist: Boolean(isWishlist) },
    requireAuth: true,
  });
  markRecentServerMutation();
  const hasCuisine = input.cuisineTypes !== undefined || input.cuisineType !== undefined;
  const { cuisineTypes, cuisineType } = hasCuisine
    ? normalizeCuisineTags(input.cuisineTypes, input.cuisineType)
    : { cuisineTypes: [], cuisineType: '' };
  await patchPlaceLocally(
    placeId,
    {
      ...(hasCuisine ? { cuisineTypes, cuisineType } : {}),
      ...(input.locationArea !== undefined ? { locationArea: input.locationArea.trim() } : {}),
      ...(input.category !== undefined ? { category: normalizeCategory(input.category) } : {}),
      ...(res.categoryOwnerId !== undefined ? { categoryOwnerId: res.categoryOwnerId } : {}),
      ...(res.cuisineOwnerId !== undefined ? { cuisineOwnerId: res.cuisineOwnerId } : {}),
      ...(res.locationAreaOwnerId !== undefined
        ? { locationAreaOwnerId: res.locationAreaOwnerId }
        : {}),
      ...(input.lat !== undefined ? { lat: input.lat } : {}),
      ...(input.lng !== undefined ? { lng: input.lng } : {}),
    },
    { preserveUpdatedAt: Boolean(input.preserveUpdatedAt) }
  );
}

export async function updatePlaceDetails(
  placeId: string,
  input: UpdatePlaceDetailsInput,
  userId?: string,
  isWishlist?: boolean
): Promise<void> {
  const res = await apiRequest<{
    ok?: boolean;
    promoUrl?: string;
    promoUrlOwnerId?: string;
    promoLinks?: PromoLinkItem[];
    hasInstagramLink?: boolean;
  }>('/api/places', {
    method: 'PATCH',
    body: { mode: 'details', placeId, ...input, isWishlist: Boolean(isWishlist) },
    requireAuth: true,
  });
  markRecentServerMutation();
  const cleanPromoUrl = input.promoUrl !== undefined ? input.promoUrl.trim() : undefined;
  await patchPlaceLocally(placeId, {
    ...(input.extraInfo !== undefined ? { extraInfo: input.extraInfo.trim() } : {}),
    ...(Array.isArray(res.promoLinks)
      ? {
          promoUrl: res.promoUrl ?? res.promoLinks[0]?.url ?? '',
          promoUrlOwnerId: res.promoUrlOwnerId ?? res.promoLinks[0]?.ownerId ?? '',
          promoLinks: res.promoLinks,
          ...(typeof res.hasInstagramLink === 'boolean'
            ? { hasInstagramLink: res.hasInstagramLink }
            : {}),
        }
      : cleanPromoUrl !== undefined
        ? {
            promoUrl: cleanPromoUrl,
            promoUrlOwnerId: cleanPromoUrl ? userId || bootstrapState.uid || '' : '',
            ...(typeof res.hasInstagramLink === 'boolean'
              ? { hasInstagramLink: res.hasInstagramLink }
              : {}),
          }
        : {}),
    ...(input.name !== undefined ? { name: input.name.trim() } : {}),
    ...(input.category !== undefined ? { category: normalizeCategory(input.category) } : {}),
  });
}

export async function updatePlaceCoverImage(
  placeId: string,
  coverImage: string,
  userId?: string,
  isWishlist?: boolean
): Promise<void> {
  const cleanCover = coverImage.trim();
  const res = await apiRequest<{
    ok?: boolean;
    coverImage?: string;
    coverImageOwnerId?: string;
  }>('/api/places', {
    method: 'PATCH',
    body: {
      mode: 'coverImage',
      placeId,
      coverImage: cleanCover,
      isWishlist: Boolean(isWishlist),
    },
    requireAuth: true,
  });
  markRecentServerMutation();
  const finalCover = res.coverImage !== undefined ? res.coverImage : cleanCover;
  const nextOwner =
    res.coverImageOwnerId !== undefined
      ? res.coverImageOwnerId
      : finalCover
        ? userId || bootstrapState.uid || ''
        : '';
  await patchPlaceLocally(placeId, {
    coverImage: finalCover,
    coverImageOwnerId: nextOwner,
  });
}

export async function updatePlaceFullAsAdmin(
  placeId: string,
  input: AdminUpdatePlaceInput,
  isWishlist?: boolean
): Promise<PlaceItem | null> {
  const res = await apiRequest<{ ok?: boolean; place?: PlaceItem | null }>('/api/places', {
    method: 'PATCH',
    body: {
      mode: 'adminFullEdit',
      placeId,
      ...input,
      isWishlist: Boolean(isWishlist),
    },
    requireAuth: true,
  });
  markRecentServerMutation();

  if (res.place && bootstrapState.data) {
    const updatedPlace = res.place;
    const replaceMatching = (list: PlaceItem[]) =>
      list.map((p) => (p.id === placeId ? updatedPlace : p));
    await persistBootstrapToCache(bootstrapState.uid, {
      ...bootstrapState.data,
      places: replaceMatching(bootstrapState.data.places),
      myWishlistPlaces: replaceMatching(bootstrapState.data.myWishlistPlaces),
    });
    notifyAllBootstrapSubscribers();
    return updatedPlace;
  }

  await refreshTursoBootstrap(true);
  return res.place ?? null;
}

export async function mergePlacesAsAdmin(
  sourcePlaceId: string,
  targetPlaceId: string
): Promise<PlaceItem | null> {
  const res = await apiRequest<{
    ok?: boolean;
    targetPlace?: PlaceItem | null;
    sourcePlaceId?: string;
  }>('/api/places', {
    method: 'PATCH',
    body: {
      mode: 'merge',
      placeId: sourcePlaceId,
      targetPlaceId,
    },
    requireAuth: true,
  });
  markRecentServerMutation();

  reviewsState.delete(sourcePlaceId);
  reviewsState.delete(targetPlaceId);
  await Promise.all([
    deleteCacheSnapshot(`${CACHE_KEY_REVIEWS_PREFIX}${sourcePlaceId}`),
    deleteCacheSnapshot(`${CACHE_KEY_REVIEWS_PREFIX}${targetPlaceId}`),
  ]);

  await Promise.all([
    refreshTursoBootstrap(true),
    fetchReviewsOnce(targetPlaceId, true).catch(() => []),
  ]);

  return res.targetPlace ?? null;
}

export async function addReviewToPlace(
  userId: string,
  _authorName: string,
  input: AddReviewInput
): Promise<void> {
  const res = await apiRequest<{ review: ReviewItem; place: PlaceItem | null }>('/api/reviews', {
    method: 'POST',
    body: input,
    requireAuth: true,
  });
  markRecentServerMutation();

  const existingReviews = reviewsState.get(input.placeId)?.items || [];
  const nextReviews = [res.review, ...existingReviews.filter((r) => r.id !== res.review.id)];
  const now = Date.now();
  setReviewsStateEntry(input.placeId, { items: nextReviews, fetchedAt: now });
  await writeCacheSnapshot(`${CACHE_KEY_REVIEWS_PREFIX}${input.placeId}`, nextReviews, now);
  notifyPlaceReviews(input.placeId);

  if (bootstrapState.data) {
    const nextPlaces = res.place
      ? [res.place, ...bootstrapState.data.places.filter((p) => p.id !== input.placeId)]
      : bootstrapState.data.places;
    await persistBootstrapToCache(userId, {
      ...bootstrapState.data,
      places: nextPlaces,
      myWishlistPlaces: bootstrapState.data.myWishlistPlaces.filter((p) => p.id !== input.placeId),
      myReviewedPlaceIds: Array.from(
        new Set([...bootstrapState.data.myReviewedPlaceIds, input.placeId])
      ),
    });
    notifyAllBootstrapSubscribers();
  } else {
    await refreshTursoBootstrap(true);
  }
}

export async function updateReviewInPlace(input: UpdateReviewInput): Promise<void> {
  const res = await apiRequest<{ review?: ReviewItem; place: PlaceItem | null }>('/api/reviews', {
    method: 'PATCH',
    body: input,
    requireAuth: true,
  });
  markRecentServerMutation();

  if (res.review) {
    const existingReviews = reviewsState.get(input.placeId)?.items || [];
    const nextReviews = existingReviews.some((r) => r.id === res.review!.id)
      ? existingReviews.map((r) => (r.id === res.review!.id ? res.review! : r))
      : [res.review, ...existingReviews];
    const now = Date.now();
    setReviewsStateEntry(input.placeId, { items: nextReviews, fetchedAt: now });
    await writeCacheSnapshot(`${CACHE_KEY_REVIEWS_PREFIX}${input.placeId}`, nextReviews, now);
    notifyPlaceReviews(input.placeId);
  } else {
    await fetchReviewsOnce(input.placeId, true);
  }

  if (res.place && bootstrapState.data) {
    await persistBootstrapToCache(bootstrapState.uid, {
      ...bootstrapState.data,
      places: bootstrapState.data.places.map((p) => (p.id === input.placeId ? res.place! : p)),
    });
    notifyAllBootstrapSubscribers();
  }
}

export async function deleteReviewFromPlace(placeId: string, reviewId: string): Promise<void> {
  const res = await apiRequest<{ place: PlaceItem | null }>(
    `/api/reviews?placeId=${encodeURIComponent(placeId)}&reviewId=${encodeURIComponent(reviewId)}`,
    {
      method: 'DELETE',
      requireAuth: true,
    }
  );
  markRecentServerMutation();

  const nextReviews = await fetchReviewsOnce(placeId, true);
  if (bootstrapState.data) {
    const uid = bootstrapState.uid;
    const stillReviewed = uid ? nextReviews.some((r) => r.ownerId === uid) : false;
    await persistBootstrapToCache(uid, {
      ...bootstrapState.data,
      places: res.place
        ? bootstrapState.data.places.map((p) => (p.id === placeId ? res.place! : p))
        : bootstrapState.data.places,
      myReviewedPlaceIds: stillReviewed
        ? bootstrapState.data.myReviewedPlaceIds
        : bootstrapState.data.myReviewedPlaceIds.filter((id) => id !== placeId),
    });
    notifyAllBootstrapSubscribers();
  }
}

export async function addExistingPlaceToWishlist(
  userId: string,
  _authorName: string,
  sourcePlace: PlaceItem
): Promise<void> {
  const prevData = bootstrapState.data;
  if (prevData && bootstrapState.uid === userId) {
    const nextWishlistEntry: PlaceItem = {
      ...sourcePlace,
      visitStatus: 'wishlist',
      updatedAt: Date.now(),
    };
    const nextWishlist = [
      nextWishlistEntry,
      ...prevData.myWishlistPlaces.filter((p) => p.id !== sourcePlace.id),
    ];
    void persistBootstrapToCache(userId, {
      ...prevData,
      myWishlistPlaces: nextWishlist,
    });
    notifyAllBootstrapSubscribers();
  }

  try {
    await apiRequest('/api/wishlist', {
      method: 'POST',
      body: { mode: 'addExisting', place: sourcePlace },
      requireAuth: true,
    });
    markRecentServerMutation();
    if (bootstrapState.data && bootstrapState.uid === userId) {
      await persistBootstrapToCache(userId, bootstrapState.data);
    } else if (!prevData) {
      await refreshTursoBootstrap(true);
    }
  } catch (err) {
    if (prevData) {
      await persistBootstrapToCache(userId, prevData);
      notifyAllBootstrapSubscribers();
    }
    throw err;
  }
}

export async function markVisitedPlaceAsWishlist(
  _userId: string,
  _authorName: string,
  sourcePlace: PlaceItem
): Promise<void> {
  await apiRequest('/api/wishlist', {
    method: 'POST',
    body: { mode: 'revertVisited', place: sourcePlace },
    requireAuth: true,
  });
  markRecentServerMutation();
  await Promise.all([refreshTursoBootstrap(true), fetchReviewsOnce(sourcePlace.id, true)]);
}

export async function removeFromUserWishlist(userId: string, placeId: string): Promise<void> {
  const prevData = bootstrapState.data;
  if (prevData && bootstrapState.uid === userId) {
    void persistBootstrapToCache(userId, {
      ...prevData,
      myWishlistPlaces: prevData.myWishlistPlaces.filter((p) => p.id !== placeId),
    });
    notifyAllBootstrapSubscribers();
  }

  try {
    await apiRequest(`/api/wishlist?placeId=${encodeURIComponent(placeId)}`, {
      method: 'DELETE',
      requireAuth: true,
    });
    markRecentServerMutation();
    if (bootstrapState.data && bootstrapState.uid === userId) {
      await persistBootstrapToCache(userId, bootstrapState.data);
    }
  } catch (err) {
    if (prevData) {
      await persistBootstrapToCache(userId, prevData);
      notifyAllBootstrapSubscribers();
    }
    throw err;
  }
}

export async function deletePlace(
  _userId: string,
  placeId: string,
  isWishlist?: boolean
): Promise<void> {
  await apiRequest(
    `/api/places?id=${encodeURIComponent(placeId)}${isWishlist ? '&isWishlist=1' : ''}`,
    {
      method: 'DELETE',
      requireAuth: true,
    }
  );
  markRecentServerMutation();
  reviewsState.delete(placeId);
  await deleteCacheSnapshot(`${CACHE_KEY_REVIEWS_PREFIX}${placeId}`);
  await refreshTursoBootstrap(true);
}

export async function togglePlaceFavorite(
  userId: string,
  place: PlaceItem,
  desiredFavorite?: boolean
): Promise<TogglePlaceFavoriteResult> {
  const isUnreviewed =
    (place.visitStatus === 'wishlist' || place.visitStatus === 'catalog') &&
    place.reviewCount === 0;
  if (isUnreviewed) {
    throw new Error('Yalnızca gidilen mekânlar favorilere eklenebilir.');
  }

  const prevData = bootstrapState.data;
  if (prevData && bootstrapState.uid === userId) {
    const currentlyFav = prevData.myFavoritePlaceIds.includes(place.id);
    const targetFav = typeof desiredFavorite === 'boolean' ? desiredFavorite : !currentlyFav;
    if (targetFav !== currentlyFav) {
      const nextIds = targetFav
        ? [...prevData.myFavoritePlaceIds, place.id]
        : prevData.myFavoritePlaceIds.filter((id) => id !== place.id);
      const delta = targetFav ? 1 : -1;
      const nextPlaces = prevData.places.map((p) =>
        p.id === place.id
          ? { ...p, favoriteCount: Math.max(0, (p.favoriteCount ?? 0) + delta) }
          : p
      );
      void persistBootstrapToCache(userId, {
        ...prevData,
        places: nextPlaces,
        myFavoritePlaceIds: nextIds,
      });
      notifyAllBootstrapSubscribers();
    }
  }

  try {
    const res = await apiRequest<TogglePlaceFavoriteResult>('/api/favorites', {
      method: 'POST',
      body: {
        placeId: place.id,
        ...(typeof desiredFavorite === 'boolean' ? { desiredFavorite } : {}),
      },
      requireAuth: true,
    });
    markRecentServerMutation();

    if (bootstrapState.data && bootstrapState.uid === userId) {
      await persistBootstrapToCache(userId, {
        ...bootstrapState.data,
        places: bootstrapState.data.places.map((p) =>
          p.id === place.id ? { ...p, favoriteCount: res.favoriteCount } : p
        ),
        myFavoritePlaceIds: res.favoriteIds,
      });
      notifyAllBootstrapSubscribers();
    }
    return res;
  } catch (err) {
    if (prevData) {
      await persistBootstrapToCache(userId, prevData);
      notifyAllBootstrapSubscribers();
    }
    throw err;
  }
}

export async function incrementPlaceVisit(
  userId: string,
  placeId: string
): Promise<IncrementPlaceVisitResult> {
  const headers = await getAuthHeaders(true);
  if (!headers.Authorization) {
    throw new Error('Bu işlem için giriş yapmanız gerekiyor.');
  }

  const response = await fetchWithSafeGetRetry(
    '/api/visits',
    {
      method: 'POST',
      headers,
      cache: 'no-store',
      body: JSON.stringify({ placeId }),
    },
    false
  );

  const text = await response.text();
  let parsed: Record<string, unknown> = {};
  if (text) {
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      if (response.ok) {
        throw new Error('Sunucudan geçersiz yanıt alındı.');
      }
      parsed = {};
    }
  }

  if (response.status === 429) {
    const count = Math.max(1, Number(parsed.count) || 1);
    const lastVisitedAt = Number(parsed.lastVisitedAt) || 0;
    const nextAllowedAt = Number(parsed.nextAllowedAt) || lastVisitedAt + VISIT_COOLDOWN_MS;
    const retryAfterMs = Math.max(1000, Number(parsed.retryAfterMs) || nextAllowedAt - Date.now());
    const error =
      typeof parsed.error === 'string' && parsed.error.trim()
        ? parsed.error
        : `Gidilme sayacı ${formatVisitCooldownRemaining(retryAfterMs)} sonra tekrar artırılabilir.`;

    if (bootstrapState.data && bootstrapState.uid === userId && lastVisitedAt > 0) {
      await persistBootstrapToCache(userId, {
        ...bootstrapState.data,
        myPlaceVisits: {
          ...bootstrapState.data.myPlaceVisits,
          [placeId]: { count, lastVisitedAt },
        },
      });
      notifyAllBootstrapSubscribers();
    }

    return {
      ok: false,
      status: 429,
      placeId,
      count,
      lastVisitedAt,
      nextAllowedAt,
      retryAfterMs,
      error,
    };
  }

  if (!response.ok) {
    const errMsg =
      typeof parsed.error === 'string' && parsed.error.trim()
        ? parsed.error
        : RETRYABLE_HTTP_STATUSES.has(response.status)
          ? 'Veritabanı şu anda geçici olarak yanıt veremiyor. Lütfen birkaç saniye sonra tekrar deneyin.'
          : `Sunucu hatası (${response.status}).`;
    throw new Error(errMsg);
  }

  const count = Math.max(1, Number(parsed.count) || 2);
  const lastVisitedAt = Number(parsed.lastVisitedAt) || Date.now();
  const nextAllowedAt = Number(parsed.nextAllowedAt) || lastVisitedAt + VISIT_COOLDOWN_MS;
  markRecentServerMutation();

  if (bootstrapState.data && bootstrapState.uid === userId) {
    await persistBootstrapToCache(userId, {
      ...bootstrapState.data,
      myPlaceVisits: {
        ...bootstrapState.data.myPlaceVisits,
        [placeId]: { count, lastVisitedAt },
      },
    });
    notifyAllBootstrapSubscribers();
  }

  return {
    ok: true,
    placeId: typeof parsed.placeId === 'string' ? parsed.placeId : placeId,
    count,
    lastVisitedAt,
    nextAllowedAt,
  };
}

export async function clearPlaceFavoritesAsAdmin(
  placeId: string
): Promise<AdminClearPlaceFavoritesResult> {
  const res = await apiRequest<AdminClearPlaceFavoritesResult>(
    `/api/favorites?placeId=${encodeURIComponent(placeId)}`,
    {
      method: 'DELETE',
      requireAuth: true,
    }
  );
  markRecentServerMutation();

  if (bootstrapState.data) {
    await persistBootstrapToCache(bootstrapState.uid, {
      ...bootstrapState.data,
      places: bootstrapState.data.places.map((p) =>
        p.id === placeId ? { ...p, favoriteCount: 0 } : p
      ),
      myFavoritePlaceIds: Array.isArray(res.favoriteIds)
        ? res.favoriteIds
        : bootstrapState.data.myFavoritePlaceIds.filter((id) => id !== placeId),
    });
    notifyAllBootstrapSubscribers();
  }

  return res;
}

export async function toggleReviewLike(
  userId: string,
  placeId: string,
  reviewId: string,
  desiredLiked?: boolean
): Promise<ToggleReviewLikeResult> {
  const key = `${placeId}:${reviewId}`;
  const prevData = bootstrapState.data;
  const prevReviewsEntry = reviewsState.get(placeId);

  if (prevData && bootstrapState.uid === userId) {
    const currentlyLiked = prevData.myLikedReviewKeys.includes(key);
    const targetLiked = typeof desiredLiked === 'boolean' ? desiredLiked : !currentlyLiked;
    if (targetLiked !== currentlyLiked) {
      const delta = targetLiked ? 1 : -1;
      const nextKeys = targetLiked
        ? [...prevData.myLikedReviewKeys, key]
        : prevData.myLikedReviewKeys.filter((k) => k !== key);
      void persistBootstrapToCache(userId, {
        ...prevData,
        places: prevData.places.map((p) =>
          p.id === placeId ? { ...p, likeCount: Math.max(0, (p.likeCount ?? 0) + delta) } : p
        ),
        myLikedReviewKeys: nextKeys,
      });
      notifyAllBootstrapSubscribers();

      if (prevReviewsEntry) {
        const nextItems = prevReviewsEntry.items.map((r) =>
          r.id === reviewId
            ? { ...r, likeCount: Math.max(0, (r.likeCount ?? 0) + delta) }
            : r
        );
        const now = Date.now();
        setReviewsStateEntry(placeId, { items: nextItems, fetchedAt: now });
        notifyPlaceReviews(placeId);
      }
    }
  }

  try {
    const res = await apiRequest<ToggleReviewLikeResult>('/api/review-likes', {
      method: 'POST',
      body: {
        placeId,
        reviewId,
        ...(typeof desiredLiked === 'boolean' ? { desiredLiked } : {}),
      },
      requireAuth: true,
    });
    markRecentServerMutation();

    const cachedRev = reviewsState.get(placeId);
    if (cachedRev) {
      const nextItems = cachedRev.items.map((r) =>
        r.id === reviewId ? { ...r, likeCount: res.likeCount } : r
      );
      const now = Date.now();
      setReviewsStateEntry(placeId, { items: nextItems, fetchedAt: now });
      await writeCacheSnapshot(`${CACHE_KEY_REVIEWS_PREFIX}${placeId}`, nextItems, now);
      notifyPlaceReviews(placeId);
    }

    if (bootstrapState.data && bootstrapState.uid === userId) {
      await persistBootstrapToCache(userId, {
        ...bootstrapState.data,
        places: bootstrapState.data.places.map((p) =>
          p.id === placeId ? { ...p, likeCount: res.placeLikeCount } : p
        ),
        myLikedReviewKeys: res.likedKeys,
      });
      notifyAllBootstrapSubscribers();
    }

    return res;
  } catch (err) {
    if (prevData) {
      await persistBootstrapToCache(userId, prevData);
      notifyAllBootstrapSubscribers();
    }
    if (prevReviewsEntry) {
      setReviewsStateEntry(placeId, prevReviewsEntry);
      notifyPlaceReviews(placeId);
    }
    throw err;
  }
}

export async function syncUserWishlistToShared(
  _userId: string,
  _authorName: string
): Promise<number> {
  return 0;
}

export async function migrateLegacyHamburgerCategories(_userId: string): Promise<number> {
  return 0;
}

export async function countLegacyPersonalCloudPlaces(_userId: string): Promise<number> {
  return 0;
}

export async function migrateLegacyPersonalCloudToShared(
  _userId: string,
  _authorName: string
): Promise<number> {
  return 0;
}

export async function exportTursoBackup(): Promise<BackupPayload> {
  return apiRequest<BackupPayload>('/api/backup', { method: 'GET', requireAuth: true });
}

export async function importBackupToTurso(jsonText: string): Promise<number> {
  const parsed = JSON.parse(jsonText) as Partial<BackupPayload>;
  if (!parsed || !Array.isArray(parsed.places)) {
    throw new Error('Geçersiz yedek dosyası formatı.');
  }

  const res = await apiRequest<{ imported: number }>('/api/backup', {
    method: 'POST',
    body: {
      places: parsed.places,
      reviews: Array.isArray(parsed.reviews) ? parsed.reviews : [],
    },
    requireAuth: true,
  });

  await refreshTursoBootstrap(true);
  return res.imported;
}

const editSuggestionsCache = new Map<
  string,
  { expiresAt: number; value: { suggestions: PlaceEditSuggestion[]; pendingCount: number } }
>();
const editSuggestionsInFlight = new Map<
  string,
  Promise<{ suggestions: PlaceEditSuggestion[]; pendingCount: number }>
>();

function clearEditSuggestionsCache(): void {
  editSuggestionsCache.clear();
}

export async function fetchEditSuggestions(
  placeId?: string,
  options?: { force?: boolean }
): Promise<{ suggestions: PlaceEditSuggestion[]; pendingCount: number }> {
  const uid = auth.currentUser?.uid || 'anon';
  const cacheKey = `${uid}:${placeId || '*'}`;
  if (!options?.force) {
    const cached = editSuggestionsCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value;
    }
    const pending = editSuggestionsInFlight.get(cacheKey);
    if (pending) return pending;
  }

  const qs = placeId
    ? `?suggestions=1&placeId=${encodeURIComponent(placeId)}`
    : '?suggestions=1';
  const req = apiRequest<{
    suggestions?: PlaceEditSuggestion[];
    pendingCount?: number;
  }>(`/api/places${qs}`, {
    method: 'GET',
    requireAuth: true,
  })
    .then((res) => {
      const value = {
        suggestions: Array.isArray(res.suggestions) ? res.suggestions : [],
        pendingCount: Math.max(0, Number(res.pendingCount || 0)),
      };
      editSuggestionsCache.set(cacheKey, {
        expiresAt: Date.now() + EDIT_SUGGESTIONS_TTL_MS,
        value,
      });
      return value;
    })
    .finally(() => {
      editSuggestionsInFlight.delete(cacheKey);
    });

  editSuggestionsInFlight.set(cacheKey, req);
  return req;
}

export async function submitPlaceEditSuggestion(
  placeId: string,
  input: {
    category?: PlaceCategory;
    cuisineTypes?: string[];
    note?: string;
  }
): Promise<PlaceEditSuggestion> {
  const res = await apiRequest<{ suggestion: PlaceEditSuggestion }>('/api/places', {
    method: 'PATCH',
    body: {
      mode: 'suggestEdit',
      placeId,
      ...(input.category !== undefined ? { category: input.category } : {}),
      ...(input.cuisineTypes !== undefined ? { cuisineTypes: input.cuisineTypes } : {}),
      ...(input.note !== undefined ? { note: input.note } : {}),
    },
    requireAuth: true,
  });
  clearEditSuggestionsCache();
  return res.suggestion;
}

export async function reviewPlaceEditSuggestion(
  suggestionId: string,
  decision: 'approve' | 'reject'
): Promise<{
  status: 'approved' | 'rejected';
  suggestionId: string;
  place?: Partial<PlaceItem> & { id: string };
}> {
  const res = await apiRequest<{
    status: 'approved' | 'rejected';
    suggestionId: string;
    place?: Partial<PlaceItem> & { id: string };
  }>('/api/places', {
    method: 'PATCH',
    body: {
      mode: 'reviewSuggestion',
      suggestionId,
      decision,
    },
    requireAuth: true,
  });
  clearEditSuggestionsCache();
  if (res.status === 'approved' && res.place?.id) {
    markRecentServerMutation();
    const { id, ...patch } = res.place;
    await patchPlaceLocally(id, patch);
  }
  return res;
}

export type PhoneLookupSource = 'google_places' | 'google_maps' | 'osm' | 'none';

export type GooglePlacesErrorCode =
  | 'billing'
  | 'quota'
  | 'rate_limit'
  | 'api_key_referrer'
  | 'api_key_restriction'
  | 'api_disabled'
  | 'invalid_key'
  | 'permission'
  | 'other';

export type GooglePlacesKeySource = 'server' | 'client_fallback' | 'none';

export interface MissingPhonePlace {
  id: string;
  name: string;
  locationArea: string;
  category: string;
  lat: number | null;
  lng: number | null;
  mapsUrl: string;
}

export interface PhoneLookupResult {
  placeId: string;
  name: string;
  locationArea: string;
  phone: string;
  source: PhoneLookupSource;
  matchedName?: string;
  matchedArea?: string;
  error?: string;
  errorCode?: GooglePlacesErrorCode;
  errorStatus?: number;
}

export interface GooglePlacesMonthlyQuota {
  monthKey: string;
  limit: number;
  textUsed: number;
  textRemaining: number;
  nearbyUsed: number;
  nearbyRemaining: number;
  photoUsed?: number;
  photoRemaining?: number;
  photoDailyLimit?: number;
  photoDailyUsed?: number;
  photoDailyRemaining?: number;
  geminiLimit?: number;
  geminiUsed?: number;
  geminiRemaining?: number;
  zeroGoogleMode?: boolean;
}

export interface MissingPhoneListResponse {
  totalPlaces: number;
  missingCount: number;
  places: MissingPhonePlace[];
  googlePlacesConfigured: boolean;
  googlePlacesKeySource?: GooglePlacesKeySource;
  googlePlacesQuota?: GooglePlacesMonthlyQuota;
  zeroGoogleMode?: boolean;
}

export interface ApplyMissingPhonesResponse {
  updatedCount: number;
  skippedCount: number;
  applied: Array<{ placeId: string; phone: string }>;
}

export async function fetchMissingPhonePlaces(): Promise<MissingPhoneListResponse> {
  const res = await apiRequest<Partial<MissingPhoneListResponse>>('/api/admin?fn=phones', {
    method: 'GET',
    requireAuth: true,
  });
  return {
    totalPlaces: Math.max(0, Number(res.totalPlaces || 0)),
    missingCount: Math.max(0, Number(res.missingCount || 0)),
    places: Array.isArray(res.places) ? res.places : [],
    googlePlacesConfigured: Boolean(res.googlePlacesConfigured),
    googlePlacesKeySource: res.googlePlacesKeySource,
    googlePlacesQuota: res.googlePlacesQuota,
  };
}

export async function lookupMissingPhonesBatch(
  placeIds: string[],
  options?: { skipGooglePlaces?: boolean }
): Promise<{
  results: PhoneLookupResult[];
  googlePlacesQuota?: GooglePlacesMonthlyQuota;
}> {
  const res = await apiRequest<{
    results?: PhoneLookupResult[];
    googlePlacesQuota?: GooglePlacesMonthlyQuota;
  }>('/api/admin?fn=phones', {
    method: 'POST',
    body: {
      action: 'lookup',
      placeIds,
      ...(options?.skipGooglePlaces ? { skipGooglePlaces: true } : {}),
    },
    requireAuth: true,
  });
  return {
    results: Array.isArray(res.results) ? res.results : [],
    googlePlacesQuota: res.googlePlacesQuota,
  };
}

export async function applyMissingPhones(
  updates: Array<{ placeId: string; phone: string }>
): Promise<ApplyMissingPhonesResponse> {
  const res = await apiRequest<Partial<ApplyMissingPhonesResponse>>('/api/admin?fn=phones', {
    method: 'POST',
    body: {
      action: 'apply',
      updates,
    },
    requireAuth: true,
  });

  const applied = Array.isArray(res.applied) ? res.applied : [];
  const updatedCount = Math.max(0, Number(res.updatedCount || applied.length));
  const skippedCount = Math.max(0, Number(res.skippedCount || 0));

  if (updatedCount > 0 && applied.length > 0) {
    markRecentServerMutation();
    if (bootstrapState.data) {
      const phoneMap = new Map(applied.map((item) => [item.placeId, item.phone]));
      const now = Date.now();
      const applyList = (list: PlaceItem[]) =>
        list.map((place) => {
          const nextPhone = phoneMap.get(place.id);
          if (!nextPhone) return place;
          return {
            ...place,
            phone: nextPhone,
            updatedAt: now,
          };
        });
      await persistBootstrapToCache(bootstrapState.uid, {
        ...bootstrapState.data,
        places: applyList(bootstrapState.data.places),
        myWishlistPlaces: applyList(bootstrapState.data.myWishlistPlaces),
      });
    }
  }

  return { updatedCount, skippedCount, applied };
}
