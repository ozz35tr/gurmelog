import { normalizePhoneDisplay, type PlaceCategory } from '../types/place';
import { auth } from './firebase';
import { toTurkishTitleCase } from './mapsLink';
import { inferPlaceMetadataFromText } from './socialLinkResolver';

export interface AutoFillPlaceInput {
  name?: string;
  mapsUrl?: string;
  promoUrl?: string;
  locationHint?: string;
  descriptionHint?: string;
  knownRegions?: string[];
  userLat?: number | null;
  userLng?: number | null;
}

export interface AutoFillPlaceCandidate {
  placeId?: string;
  name: string;
  category: PlaceCategory | null;
  categoryLabel?: string;
  address?: string;
  locationArea: string;
  cuisineTypes: string[];
  mapsUrl: string;
  promoUrl: string;
  phone?: string;
  noteSnippet: string;
  photoDataUrl?: string;
  photoCandidates?: string[];
  lat: number | null;
  lng: number | null;
  rating?: number;
  userRatingCount?: number;
  distanceMeters?: number;
}

export type AutoFillProvider = 'google_places' | 'gemini' | 'gemini_lite' | 'openstreetmap';

export interface AutoFillPlaceResult extends AutoFillPlaceCandidate {
  found: boolean;
  provider?: AutoFillProvider;
  candidates: AutoFillPlaceCandidate[];
  error?: string;
}

export interface NearbyPlaceQueryInput {
  lat: number;
  lng: number;
  radiusMeters?: number;
  query?: string;
}

export interface NearbyPlacesResult {
  found: boolean;
  provider?: AutoFillProvider;
  candidates: AutoFillPlaceCandidate[];
  error?: string;
}

const VALID_CATEGORIES = new Set<string>([
  'restaurant',
  'esnaf',
  'cafe',
  'bakery',
  'bistro',
  'bufe',
  'bar',
  'pastane',
  'hamburger',
  'kasap',
  'sarkuteri',
  'isletme',
]);

function normalizeCandidate(raw: Record<string, unknown>): AutoFillPlaceCandidate {
  const rawCategory = typeof raw.category === 'string' ? raw.category.trim() : '';
  const lowerCategory = rawCategory.toLocaleLowerCase('tr');
  const category: PlaceCategory | null =
    lowerCategory === 'hamburger' ||
    lowerCategory === 'hamburger restoranı' ||
    lowerCategory === 'hamburger rest.' ||
    lowerCategory === 'hamburger rest' ||
    lowerCategory === 'hamburger rst.' ||
    lowerCategory === 'hamburger rst'
      ? 'hamburger'
      : VALID_CATEGORIES.has(lowerCategory)
        ? (lowerCategory as PlaceCategory)
        : null;

  const cuisineTypes = Array.isArray(raw.cuisineTypes)
    ? raw.cuisineTypes
        .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
        .map((item) => item.trim())
    : [];

  return {
    placeId: typeof raw.placeId === 'string' ? raw.placeId.trim() : undefined,
    name: typeof raw.name === 'string' ? toTurkishTitleCase(raw.name) : '',
    category,
    categoryLabel: typeof raw.categoryLabel === 'string' ? raw.categoryLabel.trim() : undefined,
    address: typeof raw.address === 'string' ? raw.address.trim() : undefined,
    locationArea: typeof raw.locationArea === 'string' ? raw.locationArea.trim() : '',
    cuisineTypes,
    mapsUrl: typeof raw.mapsUrl === 'string' ? raw.mapsUrl.trim() : '',
    promoUrl: typeof raw.promoUrl === 'string' ? raw.promoUrl.trim() : '',
    phone: normalizePhoneDisplay(raw.phone) || undefined,
    noteSnippet: typeof raw.noteSnippet === 'string' ? raw.noteSnippet.trim() : '',
    photoDataUrl:
      typeof raw.photoDataUrl === 'string' && raw.photoDataUrl.startsWith('data:image/')
        ? raw.photoDataUrl
        : undefined,
    photoCandidates: Array.isArray(raw.photoCandidates)
      ? raw.photoCandidates
          .filter(
            (item): item is string => typeof item === 'string' && item.trim().length > 0
          )
          .slice(0, 3)
      : undefined,
    lat: typeof raw.lat === 'number' && Number.isFinite(raw.lat) ? raw.lat : null,
    lng: typeof raw.lng === 'number' && Number.isFinite(raw.lng) ? raw.lng : null,
    rating:
      typeof raw.rating === 'number' && Number.isFinite(raw.rating) && raw.rating > 0
        ? raw.rating
        : undefined,
    userRatingCount:
      typeof raw.userRatingCount === 'number' && Number.isFinite(raw.userRatingCount) && raw.userRatingCount >= 0
        ? raw.userRatingCount
        : undefined,
    distanceMeters:
      typeof raw.distanceMeters === 'number' && Number.isFinite(raw.distanceMeters) && raw.distanceMeters >= 0
        ? raw.distanceMeters
        : undefined,
  };
}

export function inferCategoryAndCuisinesFromGoogleSignals(params: {
  name: string;
  primaryType?: string | null;
  primaryTypeDisplayName?: string | null;
  types?: string[];
}): { category: PlaceCategory; cuisineTypes: string[] } {
  const primary = (params.primaryType || '').trim().toLowerCase();
  const types = (params.types || []).map((t) => t.trim().toLowerCase());
  const inferred = inferPlaceMetadataFromText([
    params.name,
    params.primaryTypeDisplayName || undefined,
    primary,
    ...types,
  ]);

  let category: PlaceCategory | null = null;
  if (primary === 'hamburger_restaurant' || types.includes('hamburger_restaurant')) {
    category = 'hamburger';
  } else if (primary === 'butcher_shop' || types.includes('butcher_shop')) {
    category = 'kasap';
  } else if (primary === 'deli' || primary === 'gourmet_grocery_store' || types.includes('deli')) {
    category = 'sarkuteri';
  } else if (
    primary === 'dessert_shop' ||
    primary === 'ice_cream_shop' ||
    primary === 'confectionery' ||
    primary === 'chocolate_shop' ||
    primary === 'pastry_shop'
  ) {
    category = 'pastane';
  } else if (primary === 'bakery' || types.includes('bakery')) {
    category = 'bakery';
  } else if (
    primary === 'cafe' ||
    primary === 'coffee_shop' ||
    primary === 'tea_house' ||
    primary === 'internet_cafe'
  ) {
    category = 'cafe';
  } else if (primary === 'bar' || primary === 'pub' || primary === 'wine_bar' || primary === 'night_club') {
    category = 'bar';
  } else if (primary === 'bistro' || primary === 'brunch_restaurant' || primary === 'steak_house') {
    category = 'bistro';
  } else if (primary === 'fast_food_restaurant' || primary === 'sandwich_shop' || primary === 'meal_takeaway') {
    category = 'bufe';
  } else if (primary === 'diner') {
    category = 'esnaf';
  }

  return {
    category: category || inferred.category || 'restaurant',
    cuisineTypes: inferred.cuisineTypes,
  };
}

const CLIENT_AUTOFILL_CACHE_TTL_MS = 30 * 60 * 1000;
const CLIENT_AUTOFILL_CACHE_MAX = 100;
const clientAutoFillCache = new Map<
  string,
  { expiresAt: number; result: AutoFillPlaceResult }
>();

const CLIENT_NEARBY_CACHE_TTL_MS = 5 * 60 * 1000;
const CLIENT_NEARBY_CACHE_MAX = 60;
const clientNearbyCache = new Map<
  string,
  { expiresAt: number; result: NearbyPlacesResult }
>();
const clientAutoFillInFlight = new Map<string, Promise<AutoFillPlaceResult>>();
const clientNearbyInFlight = new Map<string, Promise<NearbyPlacesResult>>();

function buildClientCacheKey(input: AutoFillPlaceInput): string {
  const latKey =
    typeof input.userLat === 'number' && Number.isFinite(input.userLat)
      ? input.userLat.toFixed(1)
      : '';
  const lngKey =
    typeof input.userLng === 'number' && Number.isFinite(input.userLng)
      ? input.userLng.toFixed(1)
      : '';
  return JSON.stringify([
    (input.name || '').trim().toLocaleLowerCase('tr'),
    (input.mapsUrl || '').trim(),
    (input.promoUrl || '').trim(),
    (input.locationHint || '').trim().toLocaleLowerCase('tr'),
    latKey,
    lngKey,
  ]);
}

export async function fetchPlaceAutoFill(
  input: AutoFillPlaceInput,
  signal?: AbortSignal
): Promise<AutoFillPlaceResult> {
  const empty: AutoFillPlaceResult = {
    found: false,
    name: '',
    category: null,
    locationArea: '',
    cuisineTypes: [],
    mapsUrl: '',
    promoUrl: '',
    noteSnippet: '',
    lat: null,
    lng: null,
    candidates: [],
  };

  const cacheKey = buildClientCacheKey(input);
  const cached = clientAutoFillCache.get(cacheKey);
  if (cached) {
    if (cached.expiresAt > Date.now()) {
      return cached.result;
    }
    clientAutoFillCache.delete(cacheKey);
  }
  if (!signal) {
    const pending = clientAutoFillInFlight.get(cacheKey);
    if (pending) return pending;
  }

  const runRequest = async (): Promise<AutoFillPlaceResult> => {
  try {
    const token = await auth.currentUser?.getIdToken().catch(() => null);
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    const response = await fetch('/api/resolve?fn=autofill', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        name: input.name || '',
        mapsUrl: input.mapsUrl || '',
        promoUrl: input.promoUrl || '',
        locationHint: input.locationHint || '',
        descriptionHint: input.descriptionHint || '',
        knownRegions: input.knownRegions || [],
        ...(typeof input.userLat === 'number' &&
        Number.isFinite(input.userLat) &&
        typeof input.userLng === 'number' &&
        Number.isFinite(input.userLng)
          ? { userLat: input.userLat, userLng: input.userLng }
          : {}),
      }),
      signal,
    });

    if (signal?.aborted) return empty;

    const payload = (await response.json().catch(() => ({}))) as Record<string, unknown> & {
      found?: boolean;
      provider?: AutoFillProvider;
      candidates?: unknown;
      error?: unknown;
    };

    if (!response.ok) {
      return {
        ...empty,
        error:
          typeof payload.error === 'string' && payload.error.trim()
            ? payload.error.trim()
            : 'Mekân bilgileri otomatik aranamadı.',
      };
    }

    if (!payload.found) {
      return empty;
    }

    const rawCandidates = Array.isArray(payload.candidates)
      ? payload.candidates.filter((c): c is Record<string, unknown> => Boolean(c && typeof c === 'object'))
      : [];
    const candidates =
      rawCandidates.length > 0
        ? rawCandidates.map(normalizeCandidate).filter((c) => Boolean(c.name))
        : [normalizeCandidate(payload)].filter((c) => Boolean(c.name));

    if (candidates.length === 0) {
      return empty;
    }

    const result: AutoFillPlaceResult = {
      found: true,
      provider: payload.provider,
      candidates,
      ...candidates[0],
    };
    if (clientAutoFillCache.size >= CLIENT_AUTOFILL_CACHE_MAX) {
      const oldestKey = clientAutoFillCache.keys().next().value;
      if (oldestKey !== undefined) clientAutoFillCache.delete(oldestKey);
    }
    clientAutoFillCache.set(cacheKey, {
      expiresAt: Date.now() + CLIENT_AUTOFILL_CACHE_TTL_MS,
      result,
    });
    return result;
  } catch (err) {
    if (signal?.aborted) return empty;
    return {
      ...empty,
      error: err instanceof Error ? err.message : 'Mekân araması sırasında bağlantı hatası oluştu.',
    };
  }
  };

  if (signal) return runRequest();
  const req = runRequest().finally(() => {
    clientAutoFillInFlight.delete(cacheKey);
  });
  clientAutoFillInFlight.set(cacheKey, req);
  return req;
}

export async function fetchNearbyPlaces(
  input: NearbyPlaceQueryInput,
  signal?: AbortSignal
): Promise<NearbyPlacesResult> {
  const empty: NearbyPlacesResult = {
    found: false,
    candidates: [],
  };

  const radius = Math.min(Math.max(Math.round(input.radiusMeters ?? 500), 150), 5000);
  const query = (input.query || '').trim().slice(0, 80);
  const cacheKey = `${input.lat.toFixed(4)}:${input.lng.toFixed(4)}:${radius}:${query.toLocaleLowerCase('tr')}`;

  const cached = clientNearbyCache.get(cacheKey);
  if (cached) {
    if (cached.expiresAt > Date.now()) {
      return cached.result;
    }
    clientNearbyCache.delete(cacheKey);
  }
  if (!signal) {
    const pending = clientNearbyInFlight.get(cacheKey);
    if (pending) return pending;
  }

  const runNearbyRequest = async (): Promise<NearbyPlacesResult> => {
  try {
    const params = new URLSearchParams({
      fn: 'nearby',
      lat: String(input.lat),
      lng: String(input.lng),
      radius: String(radius),
    });
    if (query) {
      params.set('q', query);
    }

    const token = await auth.currentUser?.getIdToken().catch(() => null);
    const headers: Record<string, string> = {};
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    const response = await fetch(`/api/resolve?${params.toString()}`, {
      signal,
      headers,
      cache: 'default',
    });
    if (signal?.aborted) return empty;

    const payload = (await response.json().catch(() => ({}))) as {
      found?: boolean;
      provider?: AutoFillProvider;
      candidates?: unknown;
      error?: unknown;
    };

    if (!response.ok) {
      return {
        ...empty,
        error:
          typeof payload.error === 'string' && payload.error.trim()
            ? payload.error.trim()
            : 'Yakındaki mekânlar getirilemedi.',
      };
    }

    const rawCandidates = Array.isArray(payload.candidates)
      ? payload.candidates.filter((c): c is Record<string, unknown> => Boolean(c && typeof c === 'object'))
      : [];
    const candidates = rawCandidates
      .map(normalizeCandidate)
      .filter((c) => Boolean(c.name))
      .sort((a, b) => (a.distanceMeters ?? 999999) - (b.distanceMeters ?? 999999));

    const result: NearbyPlacesResult = {
      found: candidates.length > 0,
      provider: payload.provider,
      candidates,
    };

    if (clientNearbyCache.size >= CLIENT_NEARBY_CACHE_MAX) {
      const oldest = clientNearbyCache.keys().next().value;
      if (oldest !== undefined) clientNearbyCache.delete(oldest);
    }
    clientNearbyCache.set(cacheKey, {
      expiresAt: Date.now() + CLIENT_NEARBY_CACHE_TTL_MS,
      result,
    });

    return result;
  } catch (err) {
    if (signal?.aborted) return empty;
    return {
      ...empty,
      error: err instanceof Error ? err.message : 'Yakındaki mekânlar aranırken bağlantı hatası oluştu.',
    };
  }
  };

  if (signal) return runNearbyRequest();
  const req = runNearbyRequest().finally(() => {
    clientNearbyInFlight.delete(cacheKey);
  });
  clientNearbyInFlight.set(cacheKey, req);
  return req;
}
