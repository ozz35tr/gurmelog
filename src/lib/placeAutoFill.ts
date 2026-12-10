import type { PlaceCategory } from '../types/place';
import { toTurkishTitleCase } from './mapsLink';

export interface AutoFillPlaceInput {
  name?: string;
  mapsUrl?: string;
  promoUrl?: string;
  locationHint?: string;
  descriptionHint?: string;
  knownRegions?: string[];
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
  noteSnippet: string;
  photoDataUrl?: string;
  lat: number | null;
  lng: number | null;
}

export type AutoFillProvider = 'google_places' | 'gemini' | 'gemini_lite' | 'openstreetmap';

export interface AutoFillPlaceResult extends AutoFillPlaceCandidate {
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
    noteSnippet: typeof raw.noteSnippet === 'string' ? raw.noteSnippet.trim() : '',
    photoDataUrl:
      typeof raw.photoDataUrl === 'string' && raw.photoDataUrl.startsWith('data:image/')
        ? raw.photoDataUrl
        : undefined,
    lat: typeof raw.lat === 'number' && Number.isFinite(raw.lat) ? raw.lat : null,
    lng: typeof raw.lng === 'number' && Number.isFinite(raw.lng) ? raw.lng : null,
  };
}

const CLIENT_AUTOFILL_CACHE_TTL_MS = 30 * 60 * 1000;
const CLIENT_AUTOFILL_CACHE_MAX = 100;
const clientAutoFillCache = new Map<
  string,
  { expiresAt: number; result: AutoFillPlaceResult }
>();

function buildClientCacheKey(input: AutoFillPlaceInput): string {
  return JSON.stringify([
    (input.name || '').trim().toLocaleLowerCase('tr'),
    (input.mapsUrl || '').trim(),
    (input.promoUrl || '').trim(),
    (input.locationHint || '').trim().toLocaleLowerCase('tr'),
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

  try {
    const response = await fetch('/api/resolve?fn=autofill', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: input.name || '',
        mapsUrl: input.mapsUrl || '',
        promoUrl: input.promoUrl || '',
        locationHint: input.locationHint || '',
        descriptionHint: input.descriptionHint || '',
        knownRegions: input.knownRegions || [],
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
      if (clientAutoFillCache.size >= CLIENT_AUTOFILL_CACHE_MAX) {
        const oldestKey = clientAutoFillCache.keys().next().value;
        if (oldestKey !== undefined) clientAutoFillCache.delete(oldestKey);
      }
      clientAutoFillCache.set(cacheKey, {
        expiresAt: Date.now() + CLIENT_AUTOFILL_CACHE_TTL_MS,
        result: empty,
      });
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
}
