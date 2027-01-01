import { normalizePhoneDisplay } from '../types/place';
import { auth } from './firebase';

export interface ResolvedMapsLink {
  cleanUrl: string;
  resolvedUrl: string;
  name: string;
  address: string;
  locationArea: string;
  phone?: string;
  photoDataUrl?: string;
  photoFromOgImage?: boolean;
  photoCandidates?: string[];
  lat?: number;
  lng?: number;
}

const ALLOWED_MAPS_HOSTS = [
  'maps.app.goo.gl',
  'search.app.goo.gl',
  'goo.gl',
  'app.goo.gl',
  'g.page',
  'share.google',
  'www.share.google',
  'maps.google.com',
  'www.google.com',
  'google.com',
];

export function isAllowedGoogleMapsHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (ALLOWED_MAPS_HOSTS.includes(host)) return true;
  if (/^(www\.|maps\.)?google\.[a-z.]{2,6}$/i.test(host)) return true;
  return false;
}

/**
 * Extracts a concise neighborhood/district/city string (e.g. "Buca, İzmir" or "Kemeraltı, Konak")
 * from a Google Maps formatted address.
 */
export function extractLocationAreaFromAddress(address: string): string {
  const clean = address.trim();
  if (!clean) return '';

  // Remove country suffix like ", Türkiye" or ", Turkey"
  const withoutCountry = clean.replace(/,\s*(Türkiye|Turkey)$/i, '').trim();

  // Check for Turkish postal-code + "District/City" pattern (e.g. "35390 Buca/İzmir")
  const slashMatch = withoutCountry.match(/(?:\b\d{5}\s+)?([A-Za-zÇĞIİÖŞÜçğıöşü\s.-]+\/[A-Za-zÇĞIİÖŞÜçğıöşü\s.-]+)$/);
  const parts = withoutCountry
    .split(',')
    .map((p) => p.replace(/\b\d{5}\b/g, '').trim())
    .filter(Boolean);

  if (slashMatch?.[1]) {
    const districtCity = slashMatch[1].replace('/', ', ').trim();
    if (parts.length >= 2) {
      const prevPart = parts[parts.length - 2];
      // Include neighborhood if short and informative (not just a building number)
      if (prevPart && prevPart.length <= 28 && !/\bNo[:.\s]/i.test(prevPart)) {
        const combined = `${prevPart}, ${districtCity}`;
        if (combined.length <= 80) return combined;
      }
    }
    return districtCity.slice(0, 80);
  }

  if (parts.length >= 2) {
    return parts.slice(-2).join(', ').slice(0, 80);
  }
  return withoutCountry.slice(0, 80);
}

export function toTurkishTitleCase(raw: string | null | undefined): string {
  const clean = (raw || '').replace(/\s+/g, ' ').trim();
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

export function normalizeTurkishSearchText(value: string): string {
  return value
    .toLocaleLowerCase('tr')
    .replace(/ğ/g, 'g')
    .replace(/ü/g, 'u')
    .replace(/ş/g, 's')
    .replace(/ı/g, 'i')
    .replace(/ö/g, 'o')
    .replace(/ç/g, 'c')
    .replace(/\s+/g, ' ')
    .trim();
}

export function matchesMultiWordQuery(fields: Array<string | undefined | null>, rawQuery: string): boolean {
  const trimmed = rawQuery.trim();
  if (!trimmed) return true;

  const tokens = normalizeTurkishSearchText(trimmed).split(' ').filter(Boolean);
  if (tokens.length === 0) return true;

  const haystackRaw = fields.filter(Boolean).join(' ').toLocaleLowerCase('tr');
  const haystackFolded = normalizeTurkishSearchText(fields.filter(Boolean).join(' '));

  return tokens.every((token) => haystackRaw.includes(token) || haystackFolded.includes(token));
}

export function haversineDistanceKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

export function formatDistanceLabel(km: number): string {
  if (!Number.isFinite(km)) return '';
  if (km < 1) return `${Math.round(km * 1000)} m`;
  if (km < 10) return `${km.toFixed(1)} km`;
  return `${Math.round(km)} km`;
}

export function isWithinTurkeyBounds(lat: number, lng: number): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= 35.7 &&
    lat <= 42.3 &&
    lng >= 25.5 &&
    lng <= 45.1
  );
}

const KNOWN_BOGUS_GOOGLE_CENTERS: ReadonlyArray<{ lat: number; lng: number; tol: number }> = [
  { lat: 50.501038, lng: 4.46609995, tol: 0.03 }, // Belgium Geo-IP fallback
  { lat: 37.09024, lng: -95.712891, tol: 0.08 }, // USA geographic center fallback
  { lat: 39.0437567, lng: -77.4874416, tol: 0.08 }, // Ashburn VA (iad1) datacenter
  { lat: 51.165691, lng: 10.451526, tol: 0.05 }, // Germany centroid
  { lat: 53.1424, lng: -7.6921, tol: 0.05 }, // Ireland centroid
  { lat: 53.3498, lng: -6.2603, tol: 0.05 }, // Dublin datacenter
  { lat: 46.227638, lng: 2.213749, tol: 0.05 }, // France centroid
  { lat: 52.132633, lng: 5.291266, tol: 0.05 }, // Netherlands centroid
  { lat: 55.378051, lng: -3.435973, tol: 0.05 }, // UK centroid
];

export function isKnownBogusGoogleCenter(lat: number, lng: number): boolean {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return true;
  if (Math.abs(lat) < 0.05 && Math.abs(lng) < 0.05) return true;
  return KNOWN_BOGUS_GOOGLE_CENTERS.some(
    (c) => Math.abs(lat - c.lat) <= c.tol && Math.abs(lng - c.lng) <= c.tol
  );
}

export function isValidCoordinatePair(
  lat: number | null | undefined,
  lng: number | null | undefined
): boolean {
  if (typeof lat !== 'number' || typeof lng !== 'number') return false;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return false;
  if (Math.abs(lat) < 0.05 && Math.abs(lng) < 0.05) return false;
  return true;
}

export function matchesDetectedArea(
  placeLocationArea: string | undefined | null,
  detectedArea: string | null
): boolean {
  if (!placeLocationArea || !detectedArea) return false;
  const primarySegment = detectedArea.split(',')[0]?.trim() || detectedArea.trim();
  const areaNorm = normalizeTurkishSearchText(primarySegment);
  if (!areaNorm || areaNorm.length < 2) return false;
  const placeNorm = normalizeTurkishSearchText(placeLocationArea);
  return placeNorm.includes(areaNorm);
}

export async function reverseGeocodeArea(lat: number, lng: number): Promise<string> {
  const pickArea = (addr?: Record<string, string | undefined>): string => {
    if (!addr) return '';
    return (
      addr.town ||
      addr.city_district ||
      addr.suburb ||
      addr.neighbourhood ||
      addr.county ||
      addr.city ||
      addr.province ||
      ''
    ).trim();
  };

  try {
    const res = await fetch(
      `/api/resolve?fn=geocode&lat=${encodeURIComponent(String(lat))}&lng=${encodeURIComponent(String(lng))}`,
      { signal: AbortSignal.timeout(4000) }
    );
    if (res.ok) {
      const data = (await res.json()) as { area?: string };
      if (data.area && data.area.trim()) {
        return data.area.trim();
      }
    }
  } catch {
    // Fallback to direct Nominatim if /api route is unavailable (e.g. static host)
  }

  try {
    const nominatimRes = await fetch(
      `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(
        String(lat)
      )}&lon=${encodeURIComponent(String(lng))}&zoom=14&accept-language=tr`,
      { signal: AbortSignal.timeout(4000) }
    );
    if (nominatimRes.ok) {
      const data = (await nominatimRes.json()) as {
        address?: Record<string, string | undefined>;
      };
      return pickArea(data.address);
    }
  } catch {
    // Ignore reverse geocoding failure
  }

  return '';
}

const BARE_MAPS_URL_REGEX =
  /(?:www\.)?(?:maps\.app\.goo\.gl|search\.app\.goo\.gl|goo\.gl\/maps|app\.goo\.gl|g\.page|share\.google|maps\.google\.[a-z.]{2,6}|(?:www\.)?google\.[a-z.]{2,6}\/maps)\/[^\s<>"']*/i;

/**
 * Extracts a Google Maps URL and any shared title text from clipboard/share input.
 */
export function extractSharedMapsInput(rawText: string): {
  url: string | null;
  sharedLabel: string;
} {
  const trimmed = rawText.trim();
  const explicitMatch = trimmed.match(/https?:\/\/[^\s]+/i);
  const bareMatch = !explicitMatch ? trimmed.match(BARE_MAPS_URL_REGEX) : null;
  const rawMatched = explicitMatch?.[0] || bareMatch?.[0] || '';
  if (!rawMatched) {
    return { url: null, sharedLabel: trimmed };
  }

  const cleanedToken = rawMatched.replace(/[),.;]+$/, '');
  const candidateUrl = /^https?:\/\//i.test(cleanedToken)
    ? cleanedToken
    : `https://${cleanedToken}`;
  const remainingText = trimmed.replace(rawMatched, '').trim();

  try {
    const parsed = new URL(candidateUrl);
    if ((parsed.protocol === 'https:' || parsed.protocol === 'http:') && isAllowedGoogleMapsHost(parsed.hostname)) {
      return {
        url: parsed.toString(),
        sharedLabel: remainingText,
      };
    }
  } catch {
    return { url: null, sharedLabel: '' };
  }

  return { url: null, sharedLabel: '' };
}

export function parseGoogleMapsUrlLocally(urlString: string, depth = 0): Partial<ResolvedMapsLink> {
  try {
    const parsed = new URL(urlString);
    const hostLower = parsed.hostname.toLowerCase();
    const pathnameLower = parsed.pathname.toLowerCase();
    const isSorryPage = pathnameLower === '/sorry' || pathnameLower.startsWith('/sorry/');
    const isConsentPage = /^consent\.google\.[a-z.]{2,6}$/i.test(hostLower);
    const isShareGoogleRedirect =
      hostLower === 'share.google' ||
      hostLower === 'www.share.google' ||
      pathnameLower === '/share.google';

    if ((isSorryPage || isConsentPage) && depth < 3) {
      const continueParam = parsed.searchParams.get('continue');
      if (continueParam) {
        try {
          const continueParsed = new URL(continueParam);
          if (isAllowedGoogleMapsHost(continueParsed.hostname)) {
            return parseGoogleMapsUrlLocally(continueParsed.toString(), depth + 1);
          }
        } catch {
          // Ignore malformed continue param
        }
      }
      return { name: '', resolvedUrl: urlString };
    }

    let name = '';
    let lat: number | undefined;
    let lng: number | undefined;

    const placeMatch = parsed.pathname.match(/\/maps\/place\/([^/]+)/i);
    if (placeMatch && placeMatch[1]) {
      name = decodeURIComponent(placeMatch[1].replace(/\+/g, ' ')).trim();
    }

    const qParam = parsed.searchParams.get('q') || parsed.searchParams.get('query') || '';
    const llParam = parsed.searchParams.get('ll') || parsed.searchParams.get('sll') || '';
    // Pin coordinates (!8m2!3dLAT!4dLNG or !3dLAT!4dLNG) take strict priority over camera viewport (@LAT,LNG)
    const coordMatch =
      urlString.match(/!8m2!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/) ||
      urlString.match(/!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/) ||
      qParam.match(/^(?:loc:)?(-?\d+\.\d+)\s*,\s*(-?\d+\.\d+)(?:\s*\(.*\))?$/i) ||
      llParam.match(/^(?:loc:)?(-?\d+\.\d+)\s*,\s*(-?\d+\.\d+)(?:\s*\(.*\))?$/i) ||
      urlString.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/);

    if (coordMatch) {
      const parsedLat = Number(coordMatch[1]);
      const parsedLng = Number(coordMatch[2]);
      if (isValidCoordinatePair(parsedLat, parsedLng)) {
        lat = parsedLat;
        lng = parsedLng;
      }
    } else if (qParam && !name && !isShareGoogleRedirect && !isSorryPage && !isConsentPage) {
      name = qParam.trim();
    }

    return { name, lat, lng, resolvedUrl: urlString };
  } catch {
    return {};
  }
}

export function parseCoordinatePairInput(rawInput: string): { lat: number; lng: number } | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  if (/^https?:\/\//i.test(trimmed)) {
    const parsed = parseGoogleMapsUrlLocally(trimmed);
    if (isValidCoordinatePair(parsed.lat, parsed.lng)) {
      return { lat: parsed.lat as number, lng: parsed.lng as number };
    }
    return null;
  }

  const pairMatch = trimmed.match(
    /^\s*(-?\d{1,2}(?:\.\d+)?)\s*[,;\s]\s*(-?\d{1,3}(?:\.\d+)?)\s*$/
  );
  if (!pairMatch) return null;
  const lat = Number(pairMatch[1]);
  const lng = Number(pairMatch[2]);
  if (!isValidCoordinatePair(lat, lng)) return null;
  return { lat, lng };
}

const MAPS_RESOLVE_CACHE_TTL_MS = 30 * 60 * 1000;
const MAPS_RESOLVE_CACHE_MAX = 80;
const mapsResolveCache = new Map<string, { expiresAt: number; value: ResolvedMapsLink }>();
const mapsResolveInFlight = new Map<string, Promise<ResolvedMapsLink | null>>();

export async function resolveGoogleMapsLink(
  rawInput: string,
  signal?: AbortSignal,
  hints?: { name?: string; locationArea?: string }
): Promise<ResolvedMapsLink | null> {
  const { url, sharedLabel } = extractSharedMapsInput(rawInput);
  if (!url) return null;

  const hintName = hints?.name?.trim().slice(0, 120) || '';
  const hintArea = hints?.locationArea?.trim().slice(0, 80) || '';
  const authScope = auth.currentUser?.uid || 'anon';
  const cacheKey = `${authScope}|${url}|${hintName.toLocaleLowerCase('tr')}|${hintArea.toLocaleLowerCase('tr')}`;
  const cached = mapsResolveCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }
  if (!signal) {
    const pending = mapsResolveInFlight.get(cacheKey);
    if (pending) return pending;
  }

  const localParsed = parseGoogleMapsUrlLocally(url);

  const runFetch = async (): Promise<ResolvedMapsLink | null> => {
    try {
      const params = new URLSearchParams({
        fn: 'maps',
        url,
      });
      if (hintName) params.set('hintName', hintName);
      if (hintArea) params.set('hintArea', hintArea);
      const token = await auth.currentUser?.getIdToken().catch(() => null);
      const headers: Record<string, string> = {};
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }
      const res = await fetch(`/api/resolve?${params.toString()}`, {
        signal,
        headers,
        cache: 'default',
      });
      if (res.ok) {
        const data = (await res.json()) as Partial<ResolvedMapsLink>;
        const resolvedUrl = data.resolvedUrl || url;
        const resolvedUrlParsed = parseGoogleMapsUrlLocally(resolvedUrl);
        const address = data.address || '';
        const lat =
          typeof data.lat === 'number'
            ? data.lat
            : typeof resolvedUrlParsed.lat === 'number'
              ? resolvedUrlParsed.lat
              : localParsed.lat;
        const lng =
          typeof data.lng === 'number'
            ? data.lng
            : typeof resolvedUrlParsed.lng === 'number'
              ? resolvedUrlParsed.lng
              : localParsed.lng;
        const normalizedPhone = normalizePhoneDisplay(data.phone);
        const result: ResolvedMapsLink = {
          cleanUrl: url,
          resolvedUrl,
          name: data.name || resolvedUrlParsed.name || localParsed.name || sharedLabel || '',
          address,
          locationArea: extractLocationAreaFromAddress(address),
          ...(normalizedPhone ? { phone: normalizedPhone } : {}),
          photoDataUrl:
            typeof data.photoDataUrl === 'string' && data.photoDataUrl.startsWith('data:image/')
              ? data.photoDataUrl
              : undefined,
          photoFromOgImage: data.photoFromOgImage === true ? true : undefined,
          photoCandidates: Array.isArray(data.photoCandidates)
            ? data.photoCandidates
                .filter(
                  (item): item is string => typeof item === 'string' && item.trim().length > 0
                )
                .slice(0, 3)
            : undefined,
          lat,
          lng,
        };
        if (mapsResolveCache.size >= MAPS_RESOLVE_CACHE_MAX) {
          const oldest = mapsResolveCache.keys().next().value;
          if (oldest !== undefined) mapsResolveCache.delete(oldest);
        }
        mapsResolveCache.set(cacheKey, {
          expiresAt: Date.now() + MAPS_RESOLVE_CACHE_TTL_MS,
          value: result,
        });
        return result;
      }
    } catch {
      // Offline or timeout fallback uses locally extracted metadata
    }

    return {
      cleanUrl: url,
      resolvedUrl: url,
      name: localParsed.name || sharedLabel || '',
      address: '',
      locationArea: '',
      lat: localParsed.lat,
      lng: localParsed.lng,
    };
  };

  if (signal) {
    return runFetch();
  }
  const req = runFetch().finally(() => {
    mapsResolveInFlight.delete(cacheKey);
  });
  mapsResolveInFlight.set(cacheKey, req);
  return req;
}

export function getPlaceExternalMapsUrl(place: {
  mapsUrl?: string;
  lat?: number | null;
  lng?: number | null;
  name: string;
  address?: string;
  locationArea?: string;
}): string {
  if (place.mapsUrl && /^https?:\/\//i.test(place.mapsUrl)) {
    return place.mapsUrl;
  }
  if (typeof place.lat === 'number' && typeof place.lng === 'number') {
    return `https://www.google.com/maps/search/?api=1&query=${place.lat},${place.lng}`;
  }
  const q = [place.name, place.locationArea, place.address].filter(Boolean).join(' ');
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}`;
}

export type PromoPlatformKind =
  | 'instagram'
  | 'youtube'
  | 'facebook'
  | 'tiktok'
  | 'x'
  | 'linkedin'
  | 'web';

export function getPromoPlatformKind(urlString: string): PromoPlatformKind {
  try {
    const host = new URL(urlString).hostname.toLowerCase();
    if (/(^|\.)(instagram\.com|instagr\.am)$/i.test(host)) return 'instagram';
    if (/(^|\.)(youtube\.com|youtu\.be|m\.youtube\.com)$/i.test(host)) return 'youtube';
    if (/(^|\.)(facebook\.com|fb\.watch|fb\.com|m\.facebook\.com)$/i.test(host)) return 'facebook';
    if (/(^|\.)(tiktok\.com|vm\.tiktok\.com)$/i.test(host)) return 'tiktok';
    if (/(^|\.)(x\.com|twitter\.com)$/i.test(host)) return 'x';
    if (/(^|\.)(linkedin\.com|lnkd\.in)$/i.test(host)) return 'linkedin';
    return 'web';
  } catch {
    return 'web';
  }
}

export function getPromoPlatformLabel(urlString: string): string | null {
  switch (getPromoPlatformKind(urlString)) {
    case 'instagram':
      return 'Instagram';
    case 'youtube':
      return 'YouTube';
    case 'facebook':
      return 'Facebook';
    case 'tiktok':
      return 'TikTok';
    case 'x':
      return 'X';
    case 'linkedin':
      return 'LinkedIn';
    default:
      return null;
  }
}

export function extractPromoLinkInput(rawText: string): {
  url: string | null;
  platform: string | null;
  kind: PromoPlatformKind | null;
} {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { url: null, platform: null, kind: null };
  }

  const urlMatch = trimmed.match(/https?:\/\/[^\s]+/i);
  let candidate = urlMatch ? urlMatch[0].replace(/[),.;]+$/, '') : '';

  if (!candidate) {
    const bareMatch = trimmed.match(
      /(?:www\.)?(?:instagram\.com|instagr\.am|tiktok\.com|youtube\.com|youtu\.be|facebook\.com|fb\.watch|x\.com|twitter\.com|linkedin\.com|lnkd\.in|[a-z0-9-]+\.[a-z]{2,})(?:\/[^\s]*)?/i
    );
    if (bareMatch) {
      candidate = `https://${bareMatch[0].replace(/[),.;]+$/, '')}`;
    }
  }

  if (!candidate) {
    return { url: null, platform: null, kind: null };
  }

  try {
    const parsed = new URL(candidate);
    if ((parsed.protocol === 'https:' || parsed.protocol === 'http:') && parsed.hostname.includes('.')) {
      const normalized = parsed.toString().slice(0, 600);
      return {
        url: normalized,
        platform: getPromoPlatformLabel(normalized),
        kind: getPromoPlatformKind(normalized),
      };
    }
  } catch {
    return { url: null, platform: null, kind: null };
  }

  return { url: null, platform: null, kind: null };
}

export function maskAuthorName(name: string | null | undefined): string {
  const trimmed = (name || '').trim();
  if (!trimmed) return 'K***';
  const words = trimmed.split(/\s+/).filter(Boolean);
  if (words.length === 0) return 'K***';

  return words
    .map((word) => {
      const chars = Array.from(word);
      if (chars.length <= 1) return `${chars[0]}**`;
      if (chars.length <= 3) return `${chars[0]}${'*'.repeat(chars.length - 1)}`;
      return `${chars.slice(0, 2).join('')}${'*'.repeat(Math.min(chars.length - 2, 4))}`;
    })
    .join(' ');
}

export function isInstagramUrl(urlString: string | null | undefined): boolean {
  const trimmed = (urlString || '').trim();
  if (!trimmed) return false;
  return getPromoPlatformKind(trimmed) === 'instagram';
}

export function placeHasInstagramLink(place: {
  hasInstagramLink?: boolean;
  promoUrl?: string;
  promoLinks?: Array<{ url: string }>;
}): boolean {
  if (place.hasInstagramLink) return true;
  if (place.promoUrl && isInstagramUrl(place.promoUrl)) return true;
  if (Array.isArray(place.promoLinks) && place.promoLinks.some((item) => isInstagramUrl(item.url))) {
    return true;
  }
  return false;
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

export function extractAllUrlsFromText(rawText: string | null | undefined): string[] {
  const text = (rawText || '').trim();
  if (!text) return [];
  const matches = text.match(
    /(?:https?:\/\/[^\s<>"']+|(?:www\.)?(?:maps\.app\.goo\.gl|search\.app\.goo\.gl|goo\.gl\/maps|app\.goo\.gl|g\.page|share\.google|maps\.google\.[a-z.]{2,6}|(?:www\.)?google\.[a-z.]{2,6}\/maps)\/[^\s<>"']+|(?:www\.)?(?:instagram\.com|instagr\.am|tiktok\.com|youtube\.com|youtu\.be|facebook\.com|fb\.watch|x\.com|twitter\.com|linkedin\.com|lnkd\.in)\/[^\s<>"']+|www\.[^\s<>"']+)/gi
  );
  if (!matches) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const token of matches) {
    const { url } = extractPromoLinkInput(token);
    if (!url) continue;
    const key = normalizeLinkDedupeKey(url);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(url);
  }
  return out;
}

export interface AlternatePlacePhotoResult {
  photoDataUrl?: string;
  error?: string;
  quotaUsed?: number;
  quotaLimit?: number;
  quotaRemaining?: number;
  dailyUsed?: number;
  dailyLimit?: number;
  dailyRemaining?: number;
  quotaDenied?: boolean;
  zeroGoogle?: boolean;
}

export async function fetchAlternateGooglePlacePhoto(
  photoName: string,
  authToken?: string | null
): Promise<AlternatePlacePhotoResult> {
  try {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (authToken) {
      headers.Authorization = `Bearer ${authToken}`;
    }
    const res = await fetch('/api/resolve?fn=place-photo', {
      method: 'POST',
      headers,
      body: JSON.stringify({ photoName }),
    });
    const parsed = (await res.json().catch(() => ({}))) as AlternatePlacePhotoResult;
    if (!res.ok) {
      return {
        error: parsed.error || 'Alternatif fotoğraf yüklenemedi.',
        quotaUsed: parsed.quotaUsed,
        quotaLimit: parsed.quotaLimit,
        quotaRemaining: parsed.quotaRemaining,
        dailyUsed: parsed.dailyUsed,
        dailyLimit: parsed.dailyLimit,
        dailyRemaining: parsed.dailyRemaining,
        quotaDenied: parsed.quotaDenied,
        zeroGoogle: parsed.zeroGoogle,
      };
    }
    return parsed;
  } catch {
    return {
      error: 'Bağlantı hatası nedeniyle alternatif fotoğraf alınamadı.',
    };
  }
}
