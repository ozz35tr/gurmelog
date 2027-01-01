import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import {
  getQueryParam,
  HttpError,
  readJsonBody,
  sendCacheableJson,
  sendJson,
  type UnifiedRequest,
  type UnifiedResponse,
} from './httpUtils.js';
import { normalizePhone } from './validators.js';
import {
  checkBurstGuard,
  extractCallerKey,
  isZeroGoogleMode,
  TEMPORARY_ACCESS_ISSUE_MESSAGE,
} from './apiGuard.js';
import {
  releaseGooglePlacesQuota,
  releaseMeteredApiQuota,
  reserveGooglePlacesQuota,
  reserveMeteredApiQuota,
} from './turso.js';
import { optionalVerifiedActor, requireVerifiedActor } from './firebaseAuth.js';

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

export function isAllowedGoogleMapsUrl(rawUrl: string): URL | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    const host = parsed.hostname.toLowerCase();
    const allowed =
      ALLOWED_MAPS_HOSTS.includes(host) || /^(www\.|maps\.)?google\.[a-z.]{2,6}$/i.test(host);
    return allowed ? parsed : null;
  } catch {
    return null;
  }
}

function isAllowedMapsRedirectHopUrl(rawUrl: string): URL | null {
  const direct = isAllowedGoogleMapsUrl(rawUrl);
  if (direct) return direct;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    const host = parsed.hostname.toLowerCase();
    if (/^consent\.google\.[a-z.]{2,6}$/i.test(host)) return parsed;
    return null;
  } catch {
    return null;
  }
}

function isWithinTurkeyBounds(lat: number, lng: number): boolean {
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

function isKnownBogusGoogleCenter(lat: number, lng: number): boolean {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return true;
  if (Math.abs(lat) < 0.05 && Math.abs(lng) < 0.05) return true;
  return KNOWN_BOGUS_GOOGLE_CENTERS.some(
    (c) => Math.abs(lat - c.lat) <= c.tol && Math.abs(lng - c.lng) <= c.tol
  );
}

function isValidResolvedCoordPair(lat: number, lng: number): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180 &&
    !(Math.abs(lat) < 0.05 && Math.abs(lng) < 0.05)
  );
}

function extractCanonicalUrlFromHtml(html: string): string {
  const match =
    html.match(/<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)["']/i) ||
    html.match(/<link[^>]+href=["']([^"']+)["'][^>]+rel=["']canonical["']/i);
  return match?.[1] ? decodeHtmlEntities(match[1].trim()) : '';
}

function extractCoordsFromGoogleHtml(html: string): { lat: number; lng: number } | null {
  if (!html) return null;

  const tryPair = (latRaw: string | undefined, lngRaw: string | undefined) => {
    if (!latRaw || !lngRaw) return null;
    const lat = Number(latRaw);
    const lng = Number(lngRaw);
    if (!isValidResolvedCoordPair(lat, lng)) return null;
    if (isKnownBogusGoogleCenter(lat, lng)) return null;
    return { lat, lng };
  };

  const ogTitle = extractMetaTag(html, 'og:title');
  const ogDesc = extractMetaTag(html, 'og:description');
  const cleanOgTitle = ogTitle.replace(/\s*[-·]\s*Google\s*(Maps|Haritalar)\s*$/i, '').trim();
  const isGenericMapsShell =
    (!cleanOgTitle || /^Google\s*(Maps|Haritalar)$/i.test(cleanOgTitle)) &&
    (!ogDesc || /Find local businesses|Yerel işletmeleri/i.test(ogDesc));

  // 1) og:url / canonical URL often contains !3dLAT!4dLNG or @lat,lng
  for (const candidateUrl of [extractMetaTag(html, 'og:url'), extractCanonicalUrlFromHtml(html)]) {
    if (!candidateUrl) continue;
    const fromMeta = parseDetailsFromUrl(candidateUrl);
    if (
      typeof fromMeta.lat === 'number' &&
      typeof fromMeta.lng === 'number' &&
      !isKnownBogusGoogleCenter(fromMeta.lat, fromMeta.lng)
    ) {
      return { lat: fromMeta.lat, lng: fromMeta.lng };
    }
  }

  // 2) og:image / staticmap URL: prioritize explicit pin markers; NEVER trust generic zoom<=11 Geo-IP center
  const ogImage = extractMetaTag(html, 'og:image');
  if (ogImage) {
    try {
      const imgUrl = new URL(ogImage);
      const markersVal = imgUrl.searchParams.get('markers') || '';
      if (markersVal) {
        const markerMatch = markersVal.match(/(-?\d+\.\d+)\s*,\s*(-?\d+\.\d+)/);
        const markerPair = tryPair(markerMatch?.[1], markerMatch?.[2]);
        if (markerPair) return markerPair;
      }
      const zoomNum = Number(imgUrl.searchParams.get('zoom') || '0');
      if (!isGenericMapsShell && Number.isFinite(zoomNum) && zoomNum >= 12) {
        for (const key of ['center', 'll']) {
          const val = imgUrl.searchParams.get(key) || '';
          const match = val.match(/(-?\d+\.\d+)\s*,\s*(-?\d+\.\d+)/);
          const pair = tryPair(match?.[1], match?.[2]);
          if (pair) return pair;
        }
      }
    } catch {
      const markersMatch = ogImage.match(/markers=[^&]*?(-?\d+\.\d+)(?:,|%2C)(-?\d+\.\d+)/i);
      const markerPair = tryPair(markersMatch?.[1], markersMatch?.[2]);
      if (markerPair) return markerPair;
    }
  }

  // 3) Embedded protobuf / URL pin markers in Google Maps HTML (!8m2!3dLAT!4dLNG, !3dLAT!4dLNG)
  const pinMatch =
    html.match(/!8m2!3d(-?\d+\.\d{4,})!4d(-?\d+\.\d{4,})/) ||
    html.match(/!3d(-?\d+\.\d{4,})!4d(-?\d+\.\d{4,})/);
  const pinPair = tryPair(pinMatch?.[1], pinMatch?.[2]);
  if (pinPair) return pinPair;

  // Viewport fallbacks (@ and [null,null,lat,lng]) are only safe when Google served an actual place page
  if (!isGenericMapsShell) {
    const atMatch = html.match(/@(-?\d+\.\d{4,}),(-?\d+\.\d{4,})/);
    const atPair = tryPair(atMatch?.[1], atMatch?.[2]);
    if (atPair) return atPair;

    const initMatch = html.match(/\[null,null,(-?\d+\.\d{4,}),(-?\d+\.\d{4,})\]/);
    const initPair = tryPair(initMatch?.[1], initMatch?.[2]);
    if (initPair) return initPair;
  }

  return null;
}

function extractPhoneFromGoogleHtml(html: string): string {
  if (!html) return '';
  const telMatch = html.match(/href=["']tel:([+\d\s().-]{7,28})["']/i);
  if (telMatch?.[1]) {
    const clean = normalizePhone(decodeHtmlEntities(telMatch[1]));
    if (clean) return clean;
  }
  const intlMatch = html.match(/"(\+90[\s()-]*\d{3}[\s()-]*\d{3}[\s()-]*\d{2}[\s()-]*\d{2})"/);
  if (intlMatch?.[1]) {
    const clean = normalizePhone(intlMatch[1]);
    if (clean) return clean;
  }
  const trLocalMatch = html.match(/"(\(?0[2-5]\d{2}\)?[\s.-]*\d{3}[\s.-]*\d{2}[\s.-]*\d{2})"/);
  if (trLocalMatch?.[1]) {
    const clean = normalizePhone(trLocalMatch[1]);
    if (clean) return clean;
  }
  return '';
}

function decodeHtmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

function extractMetaTag(html: string, property: string): string {
  const regex = new RegExp(
    `<meta[^>]+(?:property|name)=["']${property}["'][^>]+content=["']([^"']+)["']`,
    'i'
  );
  const match = html.match(regex);
  if (match?.[1]) return decodeHtmlEntities(match[1].trim());

  const reverseRegex = new RegExp(
    `<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${property}["']`,
    'i'
  );
  const reverseMatch = html.match(reverseRegex);
  return reverseMatch?.[1] ? decodeHtmlEntities(reverseMatch[1].trim()) : '';
}

function sanitizeMapsOgDescription(raw: string): string {
  if (!raw) return '';
  const cleaned = decodeHtmlEntities(raw).replace(/\s+/g, ' ').trim();
  if (!cleaned || /Find local businesses/i.test(cleaned) || /Yerel işletmeleri/i.test(cleaned)) {
    return '';
  }
  const parts = cleaned
    .split(/\s*[·•|]\s*/u)
    .map((p) => p.trim())
    .filter(Boolean);
  const meaningful = parts.filter((part) => {
    if (/^[★☆⭐\d.,\s()]+$/u.test(part)) return false;
    if (/^[₺$€£+\-\s]+$/u.test(part)) return false;
    if (
      /^(restoran|restaurant|lokanta|esnaf lokantası|kafe|cafe|pastane|fırın|bakery|bar|pub|bistro|büfe|fast food|yemek|yiyecek|içecek|kahveci|kebapçı|köfteci|pideci|tatlıcı|kasap|şarküteri|hamburger|burger)$/i.test(
        part
      )
    ) {
      return false;
    }
    return part.length >= 2;
  });
  const candidate = (meaningful.join(', ') || parts[parts.length - 1] || '').trim();
  return candidate.replace(/^★+\s*[\d.,]+\s*·?\s*/u, '').slice(0, 140);
}

function parseDetailsFromUrl(
  urlStr: string,
  depth = 0
): {
  name: string;
  lat?: number;
  lng?: number;
  unwrappedUrl?: string;
} {
  try {
    const parsed = new URL(urlStr);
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
      if (continueParam && isAllowedGoogleMapsUrl(continueParam)) {
        const inner = parseDetailsFromUrl(continueParam, depth + 1);
        return {
          name: inner.name,
          lat: inner.lat,
          lng: inner.lng,
          unwrappedUrl: inner.unwrappedUrl || continueParam,
        };
      }
      return { name: '' };
    }

    let name = '';
    const placeMatch = parsed.pathname.match(/\/maps\/place\/([^/]+)/i);
    if (placeMatch?.[1]) {
      name = decodeURIComponent(placeMatch[1].replace(/\+/g, ' ')).trim();
    }

    const qParam = parsed.searchParams.get('q') || parsed.searchParams.get('query') || '';
    const llParam = parsed.searchParams.get('ll') || parsed.searchParams.get('sll') || '';
    // Pin coordinates (!8m2!3dLAT!4dLNG or !3dLAT!4dLNG) take priority over camera viewport (@LAT,LNG)
    const coordMatch =
      urlStr.match(/!8m2!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/) ||
      urlStr.match(/!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/) ||
      qParam.match(/^(?:loc:)?(-?\d+\.\d+)\s*,\s*(-?\d+\.\d+)(?:\s*\(.*\))?$/i) ||
      llParam.match(/^(?:loc:)?(-?\d+\.\d+)\s*,\s*(-?\d+\.\d+)(?:\s*\(.*\))?$/i) ||
      urlStr.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/);

    let lat: number | undefined;
    let lng: number | undefined;
    if (coordMatch) {
      const pLat = Number(coordMatch[1]);
      const pLng = Number(coordMatch[2]);
      if (isValidResolvedCoordPair(pLat, pLng)) {
        lat = pLat;
        lng = pLng;
      }
    } else if (qParam && !name && !isShareGoogleRedirect && !isSorryPage && !isConsentPage) {
      name = qParam.trim();
    }

    return { name, lat, lng };
  } catch {
    return { name: '' };
  }
}

const ALLOWED_SOCIAL_HOSTS = [
  'instagram.com',
  'www.instagram.com',
  'm.instagram.com',
  'instagr.am',
];

function isAllowedSocialUrl(rawUrl: string): URL | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    const host = parsed.hostname.toLowerCase();
    return ALLOWED_SOCIAL_HOSTS.includes(host) ? parsed : null;
  } catch {
    return null;
  }
}

function decodeUnicodeEscapes(str: string): string {
  return str
    .replace(/\\u([0-9a-fA-F]{4})/g, (_m, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\n/g, ' ')
    .replace(/\\\//g, '/')
    .replace(/\\"/g, '"');
}

function stripHtmlTags(str: string): string {
  return decodeHtmlEntities(str.replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function isGenericInstagramBoilerplate(text: string): boolean {
  const clean = text.trim();
  if (!clean) return true;
  return (
    /^(login\s*[•·-]\s*instagram|instagram|welcome back to instagram)/i.test(clean) ||
    /sign in to check out what your friends/i.test(clean) ||
    /create an account or log in to instagram/i.test(clean) ||
    /giriş yap\s*[•·-]\s*instagram/i.test(clean)
  );
}

function extractInstagramUsernameFromUrl(urlStr: string): string {
  try {
    const parsed = new URL(urlStr);
    const segments = parsed.pathname.split('/').filter(Boolean);
    if (segments.length === 0) return '';
    const first = segments[0].toLowerCase();
    const reserved = new Set([
      'p',
      'reel',
      'reels',
      'tv',
      'stories',
      'explore',
      'accounts',
      'direct',
      'share',
      's',
      'about',
      'legal',
      'developer',
    ]);
    if (reserved.has(first)) return '';
    return segments[0].replace(/^@/, '').trim();
  } catch {
    return '';
  }
}

function extractShortcodeFromInstagramUrl(urlStr: string): string | null {
  try {
    const parsed = new URL(urlStr);
    const match = parsed.pathname.match(/\/(?:p|reel|reels|tv)\/([A-Za-z0-9_-]+)/i);
    return match?.[1] || null;
  } catch {
    return null;
  }
}

function extractFirstAllowedMapsUrl(text: string): string {
  if (!text) return '';
  const matches = text.match(/https?:\/\/[^\s"'<>\\]+/gi) || [];
  for (const raw of matches) {
    const cleaned = raw.replace(/[),.;]+$/, '');
    const allowed = isAllowedGoogleMapsUrl(cleaned);
    if (allowed) return allowed.toString();
  }
  return '';
}

function parseInstagramHtmlMetadata(
  html: string,
  sourceUrl: string
): {
  username: string;
  displayName: string;
  description: string;
  locationText: string;
  mapsUrl: string;
} {
  let username = extractInstagramUsernameFromUrl(sourceUrl);
  let displayName = '';
  let description = '';
  let locationText = '';
  let mapsUrl = '';

  const titleTagMatch = html.match(/<title[^>]*>([^<]+)<\/title>/i);
  const rawTitle = titleTagMatch?.[1] ? decodeHtmlEntities(titleTagMatch[1].trim()) : '';
  const ogTitle = extractMetaTag(html, 'og:title');
  const ogDesc = extractMetaTag(html, 'og:description');
  const metaDesc = extractMetaTag(html, 'description');

  const candidateTitle = [ogTitle, rawTitle].find((t) => t && !isGenericInstagramBoilerplate(t)) || '';
  if (candidateTitle) {
    const handleMatch = candidateTitle.match(/\(@([A-Za-z0-9._]+)\)/);
    if (handleMatch?.[1] && !username) username = handleMatch[1];
    const onIgMatch = candidateTitle.match(/^(.+?)\s+(?:on Instagram|Instagram'da)\s*:/i);
    if (onIgMatch?.[1]) {
      displayName = onIgMatch[1].trim();
    } else {
      displayName = candidateTitle
        .replace(/\(@[A-Za-z0-9._]+\)/g, '')
        .replace(/\s*[•·|]\s*Instagram.*$/i, '')
        .trim();
    }
  }

  const candidateDesc = [ogDesc, metaDesc].find((d) => d && !isGenericInstagramBoilerplate(d)) || '';
  if (candidateDesc) {
    const fromMatch = candidateDesc.match(/See Instagram photos and videos from\s+(.+?)\s*\(@([A-Za-z0-9._]+)\)/i);
    if (fromMatch) {
      if (!displayName) displayName = fromMatch[1].trim();
      if (!username) username = fromMatch[2].trim();
    }
    const postDescMatch = candidateDesc.match(
      /^\d[\d.,KMBkmb\s]*(?:likes|beğeni)[^-]+-\s*([^\s:]+)\s+(?:on|tarihinde)[^:]*:\s*"?([\s\S]+)"?$/i
    );
    if (postDescMatch) {
      if (!username && !postDescMatch[1].includes(' ')) {
        username = postDescMatch[1].replace(/^@/, '').trim();
      }
      description = postDescMatch[2].replace(/^"|"$/g, '').trim();
    } else if (!/^[\d.,KMBkmb\s]+Followers/i.test(candidateDesc)) {
      description = candidateDesc;
    }
  }

  const jsonFullName = html.match(/"full_name"\s*:\s*"((?:\\.|[^"\\])+)"/);
  if (jsonFullName?.[1] && !displayName) {
    const decoded = decodeUnicodeEscapes(jsonFullName[1]).trim();
    if (decoded && !isGenericInstagramBoilerplate(decoded)) displayName = decoded;
  }

  const jsonBio = html.match(/"biography"\s*:\s*"((?:\\.|[^"\\])+)"/);
  if (jsonBio?.[1]) {
    const decoded = decodeUnicodeEscapes(jsonBio[1]).trim();
    if (decoded) description = description ? `${decoded} · ${description}` : decoded;
  }

  const jsonCity = html.match(/"city_name"\s*:\s*"((?:\\.|[^"\\])+)"/);
  const jsonStreet = html.match(/"street_address"\s*:\s*"((?:\\.|[^"\\])+)"/);
  const jsonLocName = html.match(/"location"\s*:\s*\{[^}]*"name"\s*:\s*"((?:\\.|[^"\\])+)"/);
  const locParts = [
    jsonStreet?.[1] ? decodeUnicodeEscapes(jsonStreet[1]).trim() : '',
    jsonCity?.[1] ? decodeUnicodeEscapes(jsonCity[1]).trim() : '',
    jsonLocName?.[1] ? decodeUnicodeEscapes(jsonLocName[1]).trim() : '',
  ].filter(Boolean);
  if (locParts.length > 0) locationText = Array.from(new Set(locParts)).join(', ');

  const embedUsername = html.match(/class=["'][^"']*UsernameText[^"']*["'][^>]*>([^<]+)</i);
  if (embedUsername?.[1] && !username) {
    username = decodeHtmlEntities(embedUsername[1]).replace(/^@/, '').trim();
  }
  const embedLocation = html.match(/class=["'][^"']*HeaderLocation[^"']*["'][^>]*>([\s\S]*?)<\/a>/i);
  if (embedLocation?.[1] && !locationText) locationText = stripHtmlTags(embedLocation[1]);
  const embedCaption = html.match(/class=["'][^"']*Caption[^"']*["'][^>]*>([\s\S]*?)<\/div>/i);
  if (embedCaption?.[1]) {
    const cleanCaption = stripHtmlTags(embedCaption[1]);
    if (cleanCaption && !description) description = cleanCaption;
  }

  const jsonExtUrl = html.match(/"external_url"\s*:\s*"((?:\\.|[^"\\])+)"/);
  if (jsonExtUrl?.[1]) {
    const ext = decodeUnicodeEscapes(jsonExtUrl[1]).trim();
    const allowedExtMap = extractFirstAllowedMapsUrl(ext);
    if (allowedExtMap) mapsUrl = allowedExtMap;
  }
  if (!mapsUrl && description) mapsUrl = extractFirstAllowedMapsUrl(description);

  if (displayName && /^@[A-Za-z0-9._]+$/.test(displayName)) {
    if (!username) username = displayName.slice(1);
    displayName = '';
  }

  return {
    username: username.slice(0, 80),
    displayName: displayName.slice(0, 120),
    description: description.slice(0, 500),
    locationText: locationText.slice(0, 120),
    mapsUrl,
  };
}

const ALLOWED_PLACE_CATEGORIES = new Set([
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

function isPrivateOrLocalHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    host === 'localhost' ||
    host === '::1' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local')
  ) {
    return true;
  }
  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!ipv4Match) return false;
  const [a, b] = [Number(ipv4Match[1]), Number(ipv4Match[2])];
  if (a === 127 || a === 10 || a === 0) return true;
  if (a === 169 && b === 254) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  return false;
}

function sanitizePublicHttpUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
    if (!parsed.hostname.includes('.') || isPrivateOrLocalHostname(parsed.hostname)) return '';
    return parsed.toString().slice(0, 600);
  } catch {
    return '';
  }
}

export async function reverseGeocodeAreaFromCoords(
  lat: number,
  lng: number
): Promise<{ area: string; city: string }> {
  try {
    const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(
      String(lat)
    )}&lon=${encodeURIComponent(String(lng))}&zoom=14&accept-language=tr`;
    const response = await fetch(url, {
      headers: {
        'User-Agent': 'MekanNotu/1.0',
        Accept: 'application/json',
        'Accept-Language': 'tr-TR,tr;q=0.9',
      },
      signal: AbortSignal.timeout(4000),
    });
    if (!response.ok) return { area: '', city: '' };
    const data = (await response.json()) as { address?: Record<string, string | undefined> };
    const addr = data.address || {};
    const district =
      addr.town ||
      addr.city_district ||
      addr.suburb ||
      addr.neighbourhood ||
      addr.county ||
      addr.city ||
      addr.province ||
      '';
    const city = addr.province || addr.city || addr.state || '';
    return { area: district.trim(), city: city.trim() };
  } catch {
    return { area: '', city: '' };
  }
}

const TEXT_FALLBACK_STOPWORDS = new Set([
  'turkiye',
  'turkey',
  'mahalle',
  'mahallesi',
  'mah',
  'cadde',
  'caddesi',
  'cad',
  'sokak',
  'sokagi',
  'sok',
  'bulvar',
  'bulvari',
  'blv',
  'merkez',
  'no',
  'kat',
  'daire',
  'restoran',
  'restaurant',
  'lokanta',
  'lokantasi',
  'kafe',
  'cafe',
  'sube',
  'subesi',
]);

function hasExplicitForeignLocationHint(text: string): boolean {
  const folded = foldTurkishText(text || '');
  if (!folded) return false;
  return /\b(almanya|germany|berlin|munih|frankfurt|hamburg|koln|stuttgart|dusseldorf|fransa|france|paris|lyon|nice|marsilya|italya|italy|roma|rome|milano|milan|venedik|floransa|napoli|ispanya|spain|madrid|barcelona|sevilla|ingiltere|england|uk|britain|londra|london|manchester|edinburgh|hollanda|netherlands|amsterdam|rotterdam|utrecht|belcika|belgium|bruksel|brussels|antwerp|yunanistan|greece|atina|athens|selanik|thessaloniki|avusturya|austria|viyana|vienna|salzburg|isvicre|switzerland|zurih|zurich|cenevre|geneva|abd|usa|united states|america|new york|manhattan|brooklyn|los angeles|chicago|san francisco|miami|boston|kanada|canada|toronto|vancouver|montreal|japonya|japan|tokyo|osaka|kyoto|korea|seoul|seul|dubai|abu dhabi|uae|qatar|doha|rusya|russia|moscow|moskova|azerbaycan|azerbaijan|baku|gurcistan|georgia|tbilisi|tiflis|batum|batumi|kibris|cyprus|lefkosa|girne|magosa|portekiz|portugal|lizbon|lisbon|porto|prag|prague|budapeste|budapest|varsova|krakov|saraybosna|belgrad|sofya|bukres|uskup|tiran|kahire|cairo|marakes|bangkok|bali|singapur|singapore|sydney|melbourne)\b/i.test(
    folded
  );
}

function extractSignificantTokens(text: string): string[] {
  const folded = foldTurkishText(text || '');
  if (!folded) return [];
  return Array.from(
    new Set(
      folded
        .split(/[^a-z0-9]+/)
        .map((t) => t.trim())
        .filter((t) => t.length >= 3 && !TEXT_FALLBACK_STOPWORDS.has(t))
    )
  );
}

function isReasonableTextFallbackMatch(params: {
  candidate: AutoFillPlaceCandidate;
  expectedName: string;
  expectedArea: string;
}): boolean {
  const { candidate, expectedName, expectedArea } = params;
  if (typeof candidate.lat !== 'number' || typeof candidate.lng !== 'number') return false;
  if (!isValidResolvedCoordPair(candidate.lat, candidate.lng)) return false;
  if (isKnownBogusGoogleCenter(candidate.lat, candidate.lng)) return false;

  const allowForeign = hasExplicitForeignLocationHint(`${expectedName} ${expectedArea}`);
  if (!allowForeign && !isWithinTurkeyBounds(candidate.lat, candidate.lng)) {
    return false;
  }

  const candidateNameFolded = foldTurkishText(`${candidate.name} ${candidate.address || ''}`);
  const nameTokens = extractSignificantTokens(expectedName);
  if (nameTokens.length > 0 && !nameTokens.some((token) => candidateNameFolded.includes(token))) {
    return false;
  }

  const areaTokens = extractSignificantTokens(expectedArea);
  if (areaTokens.length > 0) {
    const candidateAreaFolded = foldTurkishText(
      `${candidate.locationArea} ${candidate.address || ''}`
    );
    if (!areaTokens.some((token) => candidateAreaFolded.includes(token))) {
      return false;
    }
  }

  return true;
}

export async function handleResolveMapsLink(
  req: UnifiedRequest,
  res: UnifiedResponse
): Promise<void> {
  const rawUrl = getQueryParam(req, 'url').trim();
  const hintName = getQueryParam(req, 'hintName').trim().slice(0, 120);
  const hintArea = getQueryParam(req, 'hintArea').trim().slice(0, 80);
  const initial = isAllowedGoogleMapsUrl(rawUrl);

  if (!initial) {
    sendJson(res, 400, { error: 'Geçerli bir Google Haritalar bağlantısı giriniz.' });
    return;
  }

  let currentUrl = initial.toString();
  let finalHtml = '';

  try {
    for (let hop = 0; hop < 8; hop += 1) {
      const response = await fetch(currentUrl, {
        method: 'GET',
        redirect: 'manual',
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
          Cookie: 'CONSENT=YES+cb; SOCS=CAESHAgBEhJnd3NfMjAyNDAyMjEtMF9SQzIaAmVuIAEaBgiA_LquBg',
          Accept: 'text/html,application/xhtml+xml',
          'Accept-Language': 'tr-TR,tr;q=0.9,en;q=0.8',
        },
        signal: AbortSignal.timeout(6000),
      });

      const location = response.headers.get('location');
      if (response.status >= 300 && response.status < 400 && location) {
        const nextAbsolute = new URL(location, currentUrl).toString();
        const allowedHop = isAllowedMapsRedirectHopUrl(nextAbsolute);
        if (!allowedHop) break;
        const unwrapped = parseDetailsFromUrl(allowedHop.toString());
        currentUrl = unwrapped.unwrappedUrl || allowedHop.toString();
        continue;
      }

      if (response.ok) {
        const text = await response.text();
        finalHtml = text.slice(0, 350000);
      }
      break;
    }

    let urlInfo = parseDetailsFromUrl(currentUrl);
    if (urlInfo.unwrappedUrl) currentUrl = urlInfo.unwrappedUrl;
    let name = urlInfo.name;
    let address = '';

    if (finalHtml) {
      const continueMatch = finalHtml.match(
        /<input[^>]+name=["']continue["'][^>]+value=["']([^"']+)["']/i
      );
      const titleUrlMatch = finalHtml.match(/<title>(https?:\/\/[^<]+)<\/title>/i);
      const refreshMatch = finalHtml.match(
        /<meta[^>]+http-equiv=["']refresh["'][^>]+content=["'][^"']*url=([^"'>\s]+)/i
      );
      const embeddedTargetRaw = decodeHtmlEntities(
        (continueMatch?.[1] || titleUrlMatch?.[1] || refreshMatch?.[1] || '').trim()
      );
      if (embeddedTargetRaw) {
        const allowedEmbedded = isAllowedGoogleMapsUrl(embeddedTargetRaw);
        if (allowedEmbedded) {
          const embeddedInfo = parseDetailsFromUrl(allowedEmbedded.toString());
          if (!name && embeddedInfo.name) name = embeddedInfo.name;
          if (urlInfo.lat === undefined && embeddedInfo.lat !== undefined) {
            urlInfo = { ...urlInfo, lat: embeddedInfo.lat, lng: embeddedInfo.lng };
          }
          currentUrl = embeddedInfo.unwrappedUrl || allowedEmbedded.toString();
        }
      }

      if (urlInfo.lat === undefined || urlInfo.lng === undefined) {
        const htmlCoords = extractCoordsFromGoogleHtml(finalHtml);
        if (htmlCoords) {
          urlInfo = { ...urlInfo, lat: htmlCoords.lat, lng: htmlCoords.lng };
        }
      }

      const ogTitle = extractMetaTag(finalHtml, 'og:title');
      const ogDesc = extractMetaTag(finalHtml, 'og:description');
      const cleanOgTitle = ogTitle.replace(/\s*[-·]\s*Google\s*(Maps|Haritalar)\s*$/i, '').trim();

      if (
        cleanOgTitle &&
        !/^https?:\/\//i.test(cleanOgTitle) &&
        !/^Google\s*(Maps|Haritalar)$/i.test(cleanOgTitle) &&
        (!name || name.length < 2)
      ) {
        name = cleanOgTitle;
      }

      if (ogDesc) {
        address = sanitizeMapsOgDescription(ogDesc);
      }
    }

    let photoDataUrl = '';
    let photoFromOgImage = false;
    let phone = '';
    if (finalHtml) {
      const rawOgImage = extractMetaTag(finalHtml, 'og:image');
      const ogImage = rawOgImage.startsWith('//') ? `https:${rawOgImage}` : rawOgImage;
      if (ogImage) {
        photoDataUrl = await fetchAndEncodeGooglePhotoUrl(ogImage);
        photoFromOgImage = Boolean(photoDataUrl);
      }
      phone = extractPhoneFromGoogleHtml(finalHtml);
    }

    const effectiveName = name || hintName;
    const effectiveAreaHint = address || hintArea;
    const missingCoords =
      typeof urlInfo.lat !== 'number' || typeof urlInfo.lng !== 'number';

    let photoCandidates: string[] = [];
    if (
      (missingCoords || !photoDataUrl || !phone) &&
      (effectiveName || (typeof urlInfo.lat === 'number' && typeof urlInfo.lng === 'number'))
    ) {
      const actor = await optionalVerifiedActor(req).catch(() => null);
      const serverMapsKey = process.env.GOOGLE_MAPS_API_KEY?.trim() || '';
      const clientMapsKey = process.env.VITE_GOOGLE_MAPS_API_KEY?.trim() || '';
      const googleMapsApiKey = serverMapsKey || clientMapsKey;
      const usingClientFallbackKey = !serverMapsKey && Boolean(clientMapsKey);
      const callerKey = extractCallerKey(req, actor?.uid);
      const canTryPaidPlaces =
        Boolean(actor) &&
        Boolean(googleMapsApiKey) &&
        !isZeroGoogleMode() &&
        Date.now() >= googlePlacesCooldownUntil &&
        checkBurstGuard('paid_api', callerKey).allowed;
      if (canTryPaidPlaces) {
        try {
          const query = effectiveName
            ? [effectiveName, effectiveAreaHint].filter(Boolean).join(' ')
            : `${urlInfo.lat},${urlInfo.lng}`;
          const placesLookup = await searchPlacesWithGooglePlacesApi({
            apiKey: googleMapsApiKey,
            textQuery: query,
            locationBias:
              typeof urlInfo.lat === 'number' && typeof urlInfo.lng === 'number'
                ? { lat: urlInfo.lat, lng: urlInfo.lng }
                : undefined,
            pageSize: missingCoords ? 5 : 1,
            // Zero extra photo quota: if og:image already succeeded, still return ranked photoCandidates without downloading a second photo
            skipInitialPhotoFetch: Boolean(photoDataUrl),
            skipCooldownOnFallbackKey: usingClientFallbackKey,
          });
          if (placesLookup.ok && placesLookup.candidates.length > 0) {
            const matchedCandidate = missingCoords
              ? placesLookup.candidates.find((cand) =>
                  isReasonableTextFallbackMatch({
                    candidate: cand,
                    expectedName: effectiveName,
                    expectedArea: effectiveAreaHint,
                  })
                )
              : placesLookup.candidates[0];

            if (matchedCandidate) {
              if (!photoDataUrl && matchedCandidate.photoDataUrl) {
                photoDataUrl = matchedCandidate.photoDataUrl;
              }
              if (Array.isArray(matchedCandidate.photoCandidates) && matchedCandidate.photoCandidates.length > 0) {
                photoCandidates = matchedCandidate.photoCandidates;
              }
              if (!phone && matchedCandidate.phone) {
                phone = matchedCandidate.phone;
              }
              if (
                missingCoords &&
                typeof matchedCandidate.lat === 'number' &&
                typeof matchedCandidate.lng === 'number'
              ) {
                urlInfo = { ...urlInfo, lat: matchedCandidate.lat, lng: matchedCandidate.lng };
              }
              if (!address && (matchedCandidate.locationArea || matchedCandidate.address)) {
                address = matchedCandidate.locationArea || matchedCandidate.address || '';
              }
              if (!name && matchedCandidate.name) {
                name = matchedCandidate.name;
              }
            }
          } else if (
            !placesLookup.ok &&
            !placesLookup.quotaExceeded &&
            !(usingClientFallbackKey && placesLookup.errorCode === 'api_key_referrer') &&
            (placesLookup.status === 429 || placesLookup.status === 403)
          ) {
            googlePlacesCooldownUntil =
              Date.now() +
              (placesLookup.status === 403
                ? GOOGLE_PLACES_PERMISSION_COOLDOWN_MS
                : GOOGLE_PLACES_COOLDOWN_MS);
          }
        } catch {
          // Places lookup is optional; ignore errors
        }
      }
    }

    // Free OpenStreetMap Nominatim coordinate fallback if URL/HTML/Places did not yield coords
    if (
      (typeof urlInfo.lat !== 'number' || typeof urlInfo.lng !== 'number') &&
      effectiveName &&
      !hasExplicitForeignLocationHint(`${effectiveName} ${effectiveAreaHint}`)
    ) {
      const queries = Array.from(
        new Set(
          (effectiveAreaHint
            ? [
                [effectiveName, effectiveAreaHint].filter(Boolean).join(', '),
                hintArea ? `${effectiveName} ${hintArea}` : '',
              ]
            : [effectiveName]
          ).filter((q) => q.trim().length >= 3)
        )
      );
      for (const q of queries) {
        const osmRes = await searchPlacesWithNominatim(q);
        if (!osmRes.ok) continue;
        const matchedOsm = osmRes.candidates.find((cand) =>
          isReasonableTextFallbackMatch({
            candidate: cand,
            expectedName: effectiveName,
            expectedArea: effectiveAreaHint,
          })
        );
        if (matchedOsm && typeof matchedOsm.lat === 'number' && typeof matchedOsm.lng === 'number') {
          urlInfo = { ...urlInfo, lat: matchedOsm.lat, lng: matchedOsm.lng };
          if (!address && (matchedOsm.locationArea || matchedOsm.address)) {
            address = matchedOsm.locationArea || matchedOsm.address || '';
          }
          break;
        }
      }
    }

    if (!address && typeof urlInfo.lat === 'number' && typeof urlInfo.lng === 'number') {
      const geo = await reverseGeocodeAreaFromCoords(urlInfo.lat, urlInfo.lng);
      if (geo.area && geo.city && geo.area.toLowerCase() !== geo.city.toLowerCase()) {
        address = `${geo.area}, ${geo.city}`;
      } else if (geo.area || geo.city) {
        address = geo.area || geo.city;
      }
    }

    sendCacheableJson(
      req,
      res,
      200,
      {
        resolvedUrl: currentUrl,
        name,
        address,
        ...(phone ? { phone } : {}),
        ...(photoDataUrl ? { photoDataUrl } : {}),
        ...(photoFromOgImage ? { photoFromOgImage: true } : {}),
        ...(photoCandidates.length > 0 ? { photoCandidates } : {}),
        lat: urlInfo.lat,
        lng: urlInfo.lng,
      },
      { cacheControl: 'public, max-age=300, s-maxage=1800, stale-while-revalidate=86400' }
    );
  } catch {
    const urlInfo = parseDetailsFromUrl(currentUrl);
    sendJson(res, 200, {
      resolvedUrl: currentUrl,
      name: urlInfo.name,
      address: '',
      lat: urlInfo.lat,
      lng: urlInfo.lng,
    });
  }
}

export async function handleResolveSocialLink(
  req: UnifiedRequest,
  res: UnifiedResponse
): Promise<void> {
  const rawUrl = getQueryParam(req, 'url').trim();
  const initial = isAllowedSocialUrl(rawUrl);

  if (!initial) {
    sendJson(res, 400, { error: 'Geçerli bir Instagram bağlantısı giriniz.' });
    return;
  }

  let currentUrl = initial.toString();
  let finalHtml = '';

  const fetchWithBotUa = async (targetUrl: string, ua: string) => {
    return fetch(targetUrl, {
      method: 'GET',
      redirect: 'manual',
      headers: {
        'User-Agent': ua,
        Accept: 'text/html,application/xhtml+xml',
        'Accept-Language': 'tr-TR,tr;q=0.9,en;q=0.8',
      },
      signal: AbortSignal.timeout(5500),
    });
  };

  try {
    for (let hop = 0; hop < 5; hop += 1) {
      const response = await fetchWithBotUa(currentUrl, 'TelegramBot (like TwitterBot)');
      const location = response.headers.get('location');
      if (response.status >= 300 && response.status < 400 && location) {
        const nextAbsolute = new URL(location, currentUrl);
        if (nextAbsolute.pathname.toLowerCase().startsWith('/accounts/login')) break;
        const allowedNext = isAllowedSocialUrl(nextAbsolute.toString());
        if (!allowedNext) break;
        currentUrl = allowedNext.toString();
        continue;
      }
      if (response.ok) {
        const text = await response.text();
        finalHtml = text.slice(0, 160000);
      }
      break;
    }

    let meta = parseInstagramHtmlMetadata(finalHtml, currentUrl);

    const shortcode = extractShortcodeFromInstagramUrl(currentUrl);
    if (shortcode && (!meta.description || !meta.username || !meta.locationText)) {
      try {
        const embedUrl = `https://www.instagram.com/p/${encodeURIComponent(shortcode)}/embed/captioned/`;
        const embedRes = await fetchWithBotUa(embedUrl, 'Mozilla/5.0 (compatible; MekanNotu/1.0)');
        if (embedRes.ok) {
          const embedHtml = (await embedRes.text()).slice(0, 160000);
          const embedMeta = parseInstagramHtmlMetadata(embedHtml, currentUrl);
          meta = {
            username: meta.username || embedMeta.username,
            displayName: meta.displayName || embedMeta.displayName,
            description: meta.description || embedMeta.description,
            locationText: meta.locationText || embedMeta.locationText,
            mapsUrl: meta.mapsUrl || embedMeta.mapsUrl,
          };
        }
      } catch {
        // Ignore embed fetch errors
      }
    }

    sendCacheableJson(
      req,
      res,
      200,
      {
        resolvedUrl: currentUrl,
        username: meta.username,
        displayName: meta.displayName,
        description: meta.description,
        locationText: meta.locationText,
        mapsUrl: meta.mapsUrl,
      },
      { cacheControl: 'public, max-age=300, s-maxage=1800, stale-while-revalidate=86400' }
    );
  } catch {
    sendJson(res, 200, {
      resolvedUrl: currentUrl,
      username: extractInstagramUsernameFromUrl(currentUrl),
      displayName: '',
      description: '',
      locationText: '',
      mapsUrl: '',
    });
  }
}

export async function handleReverseGeocode(
  req: UnifiedRequest,
  res: UnifiedResponse
): Promise<void> {
  const lat = Number(getQueryParam(req, 'lat'));
  const lng = Number(getQueryParam(req, 'lng'));
  if (
    !Number.isFinite(lat) ||
    !Number.isFinite(lng) ||
    lat < -90 ||
    lat > 90 ||
    lng < -180 ||
    lng > 180
  ) {
    sendJson(res, 400, { error: 'Geçersiz koordinat.' });
    return;
  }

  const geo = await reverseGeocodeAreaFromCoords(lat, lng);
  sendCacheableJson(req, res, 200, geo, {
    cacheControl: 'public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800',
  });
}

export interface AutoFillPlaceCandidate {
  placeId?: string;
  name: string;
  category: string;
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
  lat?: number;
  lng?: number;
  rating?: number;
  userRatingCount?: number;
  distanceMeters?: number;
}

interface GooglePlaceAddressComponent {
  longText?: string;
  shortText?: string;
  types?: string[];
}

interface GooglePlacesPhoto {
  name?: string;
  widthPx?: number;
  heightPx?: number;
}

interface GooglePlacesTextSearchPlace {
  id?: string;
  displayName?: { text?: string; languageCode?: string };
  formattedAddress?: string;
  shortFormattedAddress?: string;
  addressComponents?: GooglePlaceAddressComponent[];
  location?: { latitude?: number; longitude?: number };
  googleMapsUri?: string;
  primaryType?: string;
  primaryTypeDisplayName?: { text?: string; languageCode?: string };
  types?: string[];
  websiteUri?: string;
  nationalPhoneNumber?: string;
  internationalPhoneNumber?: string;
  photos?: GooglePlacesPhoto[];
  rating?: number;
  userRatingCount?: number;
}

function isAllowedGooglePhotoHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return (
    host === 'streetviewpixels-pa.googleapis.com' ||
    /^lh\d+\.googleusercontent\.com$/.test(host) ||
    /^(?:geo|lh)\d+\.ggpht\.com$/.test(host)
  );
}

function isSafeGooglePhotoUrl(parsed: URL): boolean {
  if (parsed.protocol !== 'https:') return false;
  if (!isAllowedGooglePhotoHost(parsed.hostname)) return false;
  const fullLower = parsed.toString().toLowerCase();
  if (
    fullLower.includes('gstatic.com') ||
    fullLower.includes('google_logo') ||
    fullLower.includes('maps_logo') ||
    fullLower.includes('staticmap') ||
    fullLower.includes('/maps/vt')
  ) {
    return false;
  }
  return true;
}

async function fetchAndEncodeGooglePhotoUrl(rawUrl: string): Promise<string> {
  try {
    const normalized = rawUrl.trim();
    const withScheme = normalized.startsWith('//') ? `https:${normalized}` : normalized;
    let currentUrl = new URL(withScheme);
    if (!isSafeGooglePhotoUrl(currentUrl)) return '';

    let response: Response | null = null;
    for (let hop = 0; hop <= 3; hop += 1) {
      const candidateRes = await fetch(currentUrl.toString(), {
        method: 'GET',
        redirect: 'manual',
        headers: {
          Accept: 'image/webp,image/jpeg,image/png,image/*;q=0.8',
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        },
        signal: AbortSignal.timeout(6000),
      });
      if (candidateRes.status >= 300 && candidateRes.status < 400) {
        const location = candidateRes.headers.get('location');
        if (!location || hop === 3) return '';
        const nextUrl = new URL(location, currentUrl);
        if (!isSafeGooglePhotoUrl(nextUrl)) return '';
        currentUrl = nextUrl;
        continue;
      }
      response = candidateRes;
      break;
    }

    if (!response || !response.ok) return '';
    const contentType = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!contentType.startsWith('image/') || contentType === 'image/svg+xml') return '';
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.byteLength < 2500 || buffer.byteLength > 1_800_000) return '';
    return `data:${contentType};base64,${buffer.toString('base64')}`;
  } catch {
    return '';
  }
}

const VALID_GOOGLE_PHOTO_NAME_RE = /^places\/[A-Za-z0-9_-]+\/photos\/[A-Za-z0-9_-]+$/;
const MAX_PHOTO_CANDIDATES = 3;

function rankGooglePlacePhotos(photos: GooglePlacesPhoto[]): string[] {
  const scored: Array<{ name: string; score: number; index: number }> = [];
  const seen = new Set<string>();

  for (let i = 0; i < photos.length; i += 1) {
    const raw = photos[i];
    const name = typeof raw?.name === 'string' ? raw.name.trim() : '';
    if (!name || !VALID_GOOGLE_PHOTO_NAME_RE.test(name) || seen.has(name)) continue;
    seen.add(name);

    const w = typeof raw.widthPx === 'number' && Number.isFinite(raw.widthPx) && raw.widthPx > 0 ? raw.widthPx : 0;
    const h = typeof raw.heightPx === 'number' && Number.isFinite(raw.heightPx) && raw.heightPx > 0 ? raw.heightPx : 0;

    let score = 0;
    if (w > 0 && h > 0) {
      const ratio = w / h;
      // Prefer landscape photos matching card containers (~4:3 to ~16:9)
      if (ratio >= 1.25 && ratio <= 1.85) {
        score += 55;
      } else if (ratio >= 1.0 && ratio < 1.25) {
        score += 22;
      } else if (ratio > 1.85 && ratio <= 2.15) {
        score += 20;
      } else if (ratio < 0.75) {
        score -= 40;
      } else if (ratio < 1.0) {
        score -= 18;
      } else if (ratio > 2.3) {
        score -= 25;
      }

      // Resolution quality bonus / low-res penalty (0 extra API calls)
      if (w >= 1200 && h >= 700) {
        score += 28;
      } else if (w >= 800 && h >= 500) {
        score += 20;
      } else if (w >= 600 && h >= 400) {
        score += 8;
      } else if (w < 480 || h < 320) {
        score -= 30;
      }
    }

    // Small tie-breaker favoring Google's earlier ranking
    score += Math.max(0, 12 - i * 1.2);
    scored.push({ name, score, index: i });
  }

  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  return scored.slice(0, MAX_PHOTO_CANDIDATES).map((item) => item.name);
}

interface GooglePlacePhotoFetchResult {
  dataUrl: string;
  quotaUsed?: number;
  quotaLimit?: number;
  quotaRemaining?: number;
  dailyUsed?: number;
  dailyLimit?: number;
  dailyRemaining?: number;
  quotaDenied?: boolean;
  zeroGoogle?: boolean;
  error?: string;
  status?: number;
}

async function fetchGooglePlacePhotoWithQuota(
  photoResourceName: string,
  apiKey: string,
  options?: { skipCooldownOnFallbackKey?: boolean }
): Promise<GooglePlacePhotoFetchResult> {
  if (isZeroGoogleMode()) {
    return {
      dataUrl: '',
      zeroGoogle: true,
      quotaDenied: true,
      status: 503,
      error: 'Google API servisleri kapalı (zero-google modu aktif).',
    };
  }
  if (Date.now() < googlePlacesCooldownUntil) {
    return {
      dataUrl: '',
      status: 429,
      error: TEMPORARY_ACCESS_ISSUE_MESSAGE,
    };
  }
  const cleanName = photoResourceName.trim();
  if (!cleanName || !VALID_GOOGLE_PHOTO_NAME_RE.test(cleanName)) {
    return {
      dataUrl: '',
      status: 400,
      error: 'Geçersiz fotoğraf kimliği.',
    };
  }

  const quota = await reserveMeteredApiQuota('google_places_photo');
  if (!quota.allowed) {
    return {
      dataUrl: '',
      quotaUsed: quota.used,
      quotaLimit: quota.limit,
      quotaRemaining: quota.remaining,
      ...(typeof quota.dailyUsed === 'number' ? { dailyUsed: quota.dailyUsed } : {}),
      ...(typeof quota.dailyLimit === 'number' ? { dailyLimit: quota.dailyLimit } : {}),
      ...(typeof quota.dailyRemaining === 'number' ? { dailyRemaining: quota.dailyRemaining } : {}),
      quotaDenied: true,
      zeroGoogle: quota.reason === 'zero_google',
      status: 429,
      error: quota.message || 'Google fotoğraf kotası doldu.',
    };
  }

  try {
    const mediaMetaRes = await fetch(
      `https://places.googleapis.com/v1/${cleanName}/media?maxWidthPx=800&skipHttpRedirect=true`,
      {
        method: 'GET',
        headers: {
          'X-Goog-Api-Key': apiKey,
          'X-Goog-Maps-Solution-ID': 'gmp_mcp_codeassist_v1_aistudio',
        },
        signal: AbortSignal.timeout(5500),
      }
    );
    if (!mediaMetaRes.ok) {
      if (mediaMetaRes.status === 403 || mediaMetaRes.status === 429 || mediaMetaRes.status >= 500) {
        await releaseMeteredApiQuota('google_places_photo', quota.monthKey, quota.dayKey);
      }
      if (
        !options?.skipCooldownOnFallbackKey &&
        (mediaMetaRes.status === 429 || mediaMetaRes.status === 403)
      ) {
        googlePlacesCooldownUntil =
          Date.now() +
          (mediaMetaRes.status === 403
            ? GOOGLE_PLACES_PERMISSION_COOLDOWN_MS
            : GOOGLE_PLACES_COOLDOWN_MS);
      }
      return {
        dataUrl: '',
        quotaUsed: quota.used,
        quotaLimit: quota.limit,
        quotaRemaining: quota.remaining,
        ...(typeof quota.dailyUsed === 'number' ? { dailyUsed: quota.dailyUsed } : {}),
        ...(typeof quota.dailyLimit === 'number' ? { dailyLimit: quota.dailyLimit } : {}),
        ...(typeof quota.dailyRemaining === 'number' ? { dailyRemaining: quota.dailyRemaining } : {}),
        status: mediaMetaRes.status,
        error: TEMPORARY_ACCESS_ISSUE_MESSAGE,
      };
    }
    const mediaJson = (await mediaMetaRes.json()) as { photoUri?: string };
    if (!mediaJson.photoUri) {
      return {
        dataUrl: '',
        quotaUsed: quota.used,
        quotaLimit: quota.limit,
        quotaRemaining: quota.remaining,
        ...(typeof quota.dailyUsed === 'number' ? { dailyUsed: quota.dailyUsed } : {}),
        ...(typeof quota.dailyLimit === 'number' ? { dailyLimit: quota.dailyLimit } : {}),
        ...(typeof quota.dailyRemaining === 'number' ? { dailyRemaining: quota.dailyRemaining } : {}),
        status: 404,
        error: 'Fotoğraf bağlantısı bulunamadı.',
      };
    }
    const dataUrl = await fetchAndEncodeGooglePhotoUrl(mediaJson.photoUri);
    if (!dataUrl) {
      return {
        dataUrl: '',
        quotaUsed: quota.used,
        quotaLimit: quota.limit,
        quotaRemaining: quota.remaining,
        ...(typeof quota.dailyUsed === 'number' ? { dailyUsed: quota.dailyUsed } : {}),
        ...(typeof quota.dailyLimit === 'number' ? { dailyLimit: quota.dailyLimit } : {}),
        ...(typeof quota.dailyRemaining === 'number' ? { dailyRemaining: quota.dailyRemaining } : {}),
        status: 422,
        error: 'Bu fotoğraf uygun format veya boyutta olmadığı için atlandı.',
      };
    }
    return {
      dataUrl,
      quotaUsed: quota.used,
      quotaLimit: quota.limit,
      quotaRemaining: quota.remaining,
      ...(typeof quota.dailyUsed === 'number' ? { dailyUsed: quota.dailyUsed } : {}),
      ...(typeof quota.dailyLimit === 'number' ? { dailyLimit: quota.dailyLimit } : {}),
      ...(typeof quota.dailyRemaining === 'number' ? { dailyRemaining: quota.dailyRemaining } : {}),
      status: 200,
    };
  } catch {
    await releaseMeteredApiQuota('google_places_photo', quota.monthKey, quota.dayKey);
    return {
      dataUrl: '',
      status: 502,
      error: TEMPORARY_ACCESS_ISSUE_MESSAGE,
    };
  }
}

async function fetchGooglePlacePhotoDataUrl(
  photoResourceName: string,
  apiKey: string
): Promise<string> {
  const result = await fetchGooglePlacePhotoWithQuota(photoResourceName, apiKey);
  return result.dataUrl;
}

function foldTurkishText(value: string): string {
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

function extractLocationAreaFromGooglePlace(place: GooglePlacesTextSearchPlace): string {
  const components = Array.isArray(place.addressComponents) ? place.addressComponents : [];
  const findComponent = (targetTypes: string[]): string => {
    for (const type of targetTypes) {
      const match = components.find((c) => Array.isArray(c.types) && c.types.includes(type));
      const text = (match?.longText || match?.shortText || '').trim();
      if (text) return text;
    }
    return '';
  };

  const cleanNeighborhood = (raw: string): string =>
    raw.replace(/\s+(Mahallesi|Mah\.|Mh\.)$/i, '').trim();

  const neighborhood = cleanNeighborhood(
    findComponent(['neighborhood', 'sublocality_level_2', 'sublocality_level_1', 'sublocality'])
  );
  const district = findComponent([
    'administrative_area_level_2',
    'locality',
    'postal_town',
  ]);
  const province = findComponent(['administrative_area_level_1']);

  if (district && province && foldTurkishText(district) !== foldTurkishText(province)) {
    if (
      neighborhood &&
      foldTurkishText(neighborhood) !== foldTurkishText(district) &&
      foldTurkishText(neighborhood) !== foldTurkishText(province) &&
      neighborhood.length <= 24
    ) {
      return `${neighborhood}, ${district}`.slice(0, 80);
    }
    return `${district}, ${province}`.slice(0, 80);
  }

  if (neighborhood && (district || province)) {
    const parent = district || province;
    if (foldTurkishText(neighborhood) !== foldTurkishText(parent)) {
      return `${neighborhood}, ${parent}`.slice(0, 80);
    }
  }

  if (district || province) {
    return (district || province).slice(0, 80);
  }

  const rawAddress = (place.shortFormattedAddress || place.formattedAddress || '')
    .replace(/,\s*(Türkiye|Turkey)$/i, '')
    .trim();
  if (!rawAddress) return '';

  const slashMatch = rawAddress.match(
    /(?:\b\d{5}\s+)?([A-Za-zÇĞIİÖŞÜçğıöşü\s.-]+\/[A-Za-zÇĞIİÖŞÜçğıöşü\s.-]+)$/
  );
  if (slashMatch?.[1]) {
    return slashMatch[1].replace('/', ', ').trim().slice(0, 80);
  }

  const parts = rawAddress
    .split(',')
    .map((p) => p.replace(/\b\d{5}\b/g, '').trim())
    .filter(Boolean);
  if (parts.length >= 2) {
    return parts.slice(-2).join(', ').slice(0, 80);
  }
  return rawAddress.slice(0, 80);
}

const SERVER_CUISINE_PATTERNS: readonly { tag: string; patterns: string[] }[] = [
  { tag: 'Kebap', patterns: ['kebap', 'kebab', 'ocakbasi', 'beyti', 'cag kebap'] },
  { tag: 'Köfte', patterns: ['kofte', 'inegol', 'akcaabat'] },
  { tag: 'Et', patterns: ['steak', 'steakhouse', 'kasap', 'pirzola', 'antrikot', 'mangal', 'et lokanta', 'et restoran'] },
  { tag: 'Tavuk', patterns: ['tavuk', 'pilic', 'kanat', 'chicken'] },
  { tag: 'Çiğ Köfte', patterns: ['cigkofte', 'cig kofte'] },
  { tag: 'Kokoreç', patterns: ['kokorec', 'sirdan', 'mumbar', 'uykuluk'] },
  { tag: 'Hamburger', patterns: ['hamburger', 'burger', 'smash'] },
  { tag: 'Balık & Deniz Ürünleri', patterns: ['balik', 'deniz urun', 'seafood', 'fish', 'kalamar', 'hamsi'] },
  { tag: 'Döner & İskender', patterns: ['doner', 'iskender', 'shawarma'] },
  { tag: 'Lahmacun & Pide', patterns: ['lahmacun', 'pide', 'etli ekmek'] },
  { tag: 'Pizza', patterns: ['pizza', 'pizzeria', 'napoliten'] },
  { tag: 'Ev Yemeği', patterns: ['ev yemek', 'sulu yemek', 'esnaf lokanta', 'fasulye', 'corba', 'iskembe', 'kelle paca'] },
  { tag: 'Kahve & Tatlı', patterns: ['kahve', 'coffee', 'espresso', 'roastery', 'tatli', 'pastane', 'baklava', 'kunefe', 'kadayif', 'waffle', 'dondurma', 'sutlac', 'kruvasan'] },
  { tag: 'Kahvaltı', patterns: ['kahvalti', 'breakfast', 'brunch', 'serpme', 'boyoz', 'simit'] },
  { tag: 'Sokak Lezzetleri', patterns: ['kumru', 'tost', 'tantuni', 'midye', 'sogus', 'sandwich', 'sandvic', 'fast_food'] },
];

function inferCategoryAndCuisinesFromSignals(params: {
  primaryType?: string;
  types?: string[];
  textParts: Array<string | undefined>;
}): {
  category: string;
  cuisineTypes: string[];
} {
  const primaryType = (params.primaryType || '').toLowerCase();
  const types = Array.isArray(params.types) ? params.types.map((t) => t.toLowerCase()) : [];
  const textSignal = foldTurkishText(
    [...params.textParts, primaryType, ...types].filter(Boolean).join(' ')
  );

  const hasKeyword = (kw: string) => textSignal.includes(foldTurkishText(kw));

  const cuisineTypes: string[] = [];
  for (const entry of SERVER_CUISINE_PATTERNS) {
    if (cuisineTypes.length >= 4) break;
    if (entry.patterns.some((p) => hasKeyword(p))) {
      cuisineTypes.push(entry.tag);
    }
  }

  let category = '';
  const hasType = (candidates: string[]) =>
    candidates.includes(primaryType) || candidates.some((t) => types.includes(t));

  if (primaryType === 'hamburger_restaurant' || hasKeyword('hamburger') || hasKeyword('burger')) {
    category = 'hamburger';
  } else if (primaryType === 'butcher_shop' || primaryType === 'butcher' || (hasKeyword('kasap') && !hasKeyword('doner'))) {
    category = 'kasap';
  } else if (hasType(['deli', 'cheese_shop', 'gourmet_grocery_store']) || hasKeyword('sarkuteri')) {
    category = 'sarkuteri';
  } else if (
    hasType(['dessert_shop', 'ice_cream_shop', 'ice_cream', 'pastry_shop', 'pastry', 'confectionery', 'chocolate_shop']) ||
    ['pastane', 'baklava', 'kunefe', 'dondurma', 'tatli'].some(hasKeyword)
  ) {
    category = 'pastane';
  } else if (
    hasType(['cafe', 'coffee_shop', 'tea_house']) ||
    ['kahve', 'coffee', 'espresso', 'roastery'].some(hasKeyword)
  ) {
    category = 'cafe';
  } else if (
    hasType(['bakery', 'bagel_shop']) ||
    ['firin', 'ekmek', 'borek', 'boyoz'].some(hasKeyword)
  ) {
    category = 'bakery';
  } else if (
    ['esnaf', 'lokanta', 'sulu yemek', 'ev yemek', 'corbaci', 'fasulye'].some(hasKeyword)
  ) {
    category = 'esnaf';
  } else if (
    hasType(['fast_food_restaurant', 'fast_food', 'sandwich_shop', 'meal_takeaway', 'food_court']) ||
    ['bufe', 'kokorec', 'kumru', 'tantuni', 'midye', 'sogus', 'tost'].some(hasKeyword)
  ) {
    category = 'bufe';
  } else if (hasType(['bar', 'pub', 'wine_bar', 'cocktail_bar', 'night_club', 'biergarten'])) {
    category = 'bar';
  } else if (
    hasType(['bistro', 'steak_house', 'bar_and_grill']) ||
    ['meyhane', 'ocakbasi', 'bistro', 'steakhouse'].some(hasKeyword)
  ) {
    category = 'bistro';
  } else if (
    primaryType.includes('restaurant') ||
    types.some((t) => t === 'restaurant' || t.endsWith('_restaurant')) ||
    primaryType === 'kebab_shop' ||
    primaryType === 'seafood_restaurant'
  ) {
    category = 'restaurant';
  } else if (types.includes('food') || types.includes('establishment')) {
    category = 'isletme';
  }

  return { category, cuisineTypes };
}

function inferCategoryAndCuisinesFromGooglePlace(place: GooglePlacesTextSearchPlace): {
  category: string;
  cuisineTypes: string[];
} {
  return inferCategoryAndCuisinesFromSignals({
    primaryType: place.primaryType,
    types: place.types,
    textParts: [place.displayName?.text, place.primaryTypeDisplayName?.text],
  });
}

function buildSearchQueryText(params: {
  nameHint: string;
  locationHint: string;
  mapsUrl: string;
}): string {
  let queryName = params.nameHint;
  if (!queryName && params.mapsUrl) {
    const parsed = parseDetailsFromUrl(params.mapsUrl);
    queryName = parsed.name;
  }
  const parts = [queryName, params.locationHint].map((s) => s.trim()).filter(Boolean);
  return parts.join(' ').trim();
}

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

interface GoogleApiErrorDetail {
  reason?: string;
  domain?: string;
  metadata?: Record<string, unknown>;
}

async function parseGooglePlacesApiError(
  response: Response,
  fallbackPrefix: string
): Promise<{ message: string; errorCode: GooglePlacesErrorCode }> {
  let rawMsg = '';
  let rpcStatus = '';
  let reason = '';
  let metaSuffix = '';

  try {
    const errJson = (await response.json()) as {
      error?: {
        message?: string;
        status?: string;
        details?: GoogleApiErrorDetail[];
      };
    };
    rawMsg = typeof errJson?.error?.message === 'string' ? errJson.error.message.trim() : '';
    rpcStatus = typeof errJson?.error?.status === 'string' ? errJson.error.status.trim() : '';
    if (Array.isArray(errJson?.error?.details)) {
      const withReason = errJson.error.details.find(
        (d) => d && typeof d.reason === 'string' && d.reason.trim().length > 0
      );
      if (withReason?.reason) {
        reason = withReason.reason.trim();
      }
      const meta = withReason?.metadata;
      if (meta && typeof meta === 'object') {
        const metaParts: string[] = [];
        if (typeof meta.service === 'string' && meta.service.trim()) {
          metaParts.push(`servis: ${meta.service.trim()}`);
        }
        if (typeof meta.consumer === 'string' && meta.consumer.trim()) {
          metaParts.push(`proje: ${meta.consumer.trim()}`);
        }
        if (metaParts.length > 0) {
          metaSuffix = ` [${metaParts.join(', ')}]`;
        }
      }
    }
  } catch {
    // keep defaults
  }

  const combined = `${reason} ${rpcStatus} ${rawMsg}`.toUpperCase();

  if (
    response.status === 429 ||
    combined.includes('RATE_LIMIT_EXCEEDED') ||
    combined.includes('QUOTA_EXCEEDED') ||
    combined.includes('RESOURCE_EXHAUSTED')
  ) {
    const detailSuffix = rawMsg ? ` (${rawMsg.slice(0, 140)})` : '';
    return {
      errorCode: 'rate_limit',
      message: `Google Places anlık/günlük kota sınırına (429) takıldı${detailSuffix}`,
    };
  }

  if (
    reason === 'BILLING_DISABLED' ||
    combined.includes('BILLING_DISABLED') ||
    combined.includes('BILLING NOT ENABLED') ||
    combined.includes('MUST ENABLE BILLING')
  ) {
    const detailSuffix = rawMsg ? ` — ${rawMsg.slice(0, 140)}` : '';
    return {
      errorCode: 'billing',
      message: `Google Cloud Billing bu API anahtarının bağlı olduğu projede etkin görünmüyor (${reason || 'BILLING_DISABLED'})${detailSuffix}`,
    };
  }

  if (
    reason === 'API_KEY_HTTP_REFERRER_BLOCKED' ||
    combined.includes('REFERRER_BLOCKED') ||
    combined.includes('REFERER') && combined.includes('BLOCKED')
  ) {
    return {
      errorCode: 'api_key_referrer',
      message: `API anahtarında HTTP referrer (alan adı) kısıtlaması olduğu için sunucu isteği reddedildi (403 ${reason || 'API_KEY_HTTP_REFERRER_BLOCKED'}). Sunucu tarafı için kısıtlaması "None" veya yalnızca Places API (New) kısıtlı bir GOOGLE_MAPS_API_KEY tanımlanmalı.`,
    };
  }

  if (reason === 'API_KEY_IP_ADDRESS_BLOCKED' || combined.includes('IP_ADDRESS_BLOCKED')) {
    return {
      errorCode: 'api_key_restriction',
      message: `API anahtarında IP kısıtlaması olduğu için sunucu isteği reddedildi (403 ${reason || 'API_KEY_IP_ADDRESS_BLOCKED'}). Vercel sunucu IP'leri dinamik olduğu için IP kısıtlaması kaldırılmalı.`,
    };
  }

  if (reason === 'API_KEY_SERVICE_BLOCKED' || combined.includes('SERVICE_BLOCKED')) {
    return {
      errorCode: 'api_key_restriction',
      message: `Bu API anahtarında Places API (New) izni kapalı (403 ${reason || 'API_KEY_SERVICE_BLOCKED'}). Google Cloud Console → API keys → API restrictions bölümünde "Places API (New)" işaretlenmeli.`,
    };
  }

  if (reason === 'SERVICE_DISABLED' || combined.includes('HAS NOT BEEN USED IN PROJECT') || combined.includes('IS DISABLED')) {
    return {
      errorCode: 'api_disabled',
      message: `Places API (New) bu API anahtarının projesinde etkinleştirilmemiş (403 ${reason || 'SERVICE_DISABLED'}).${rawMsg ? ` — ${rawMsg.slice(0, 120)}` : ''}`,
    };
  }

  if (reason === 'API_KEY_INVALID' || combined.includes('API KEY NOT VALID')) {
    return {
      errorCode: 'invalid_key',
      message: `Google Maps API anahtarı geçersiz görünüyor (${reason || response.status}).`,
    };
  }

  if (response.status === 403 || rpcStatus === 'PERMISSION_DENIED') {
    const tag = reason || rpcStatus || '403';
    return {
      errorCode: 'permission',
      message: `Google Places API erişim hatası (${tag}): ${rawMsg || 'Yetki veya API kısıtlaması.'}${metaSuffix}`,
    };
  }

  return {
    errorCode: 'other',
    message: rawMsg || `${fallbackPrefix} (${response.status}).`,
  };
}

async function searchPlacesWithGooglePlacesApi(params: {
  apiKey: string;
  textQuery: string;
  locationBias?: { lat: number; lng: number };
  radiusMeters?: number;
  pageSize?: number;
  includeRatings?: boolean;
  skipPhotos?: boolean;
  skipInitialPhotoFetch?: boolean;
  skipCooldownOnFallbackKey?: boolean;
}): Promise<{
  ok: boolean;
  status: number;
  candidates: AutoFillPlaceCandidate[];
  errorMessage?: string;
  errorCode?: GooglePlacesErrorCode;
  quotaExceeded?: boolean;
}> {
  const quota = await reserveGooglePlacesQuota('google_places_text');
  if (!quota.allowed) {
    return {
      ok: false,
      status: 429,
      candidates: [],
      errorMessage: quota.message,
      errorCode: 'quota',
      quotaExceeded: true,
    };
  }

  const endpoint = 'https://places.googleapis.com/v1/places:searchText';
  const fieldMaskParts = [
    'places.id',
    'places.displayName',
    'places.formattedAddress',
    'places.shortFormattedAddress',
    'places.addressComponents',
    'places.location',
    'places.googleMapsUri',
    'places.primaryType',
    'places.primaryTypeDisplayName',
    'places.types',
    'places.websiteUri',
    'places.nationalPhoneNumber',
    'places.internationalPhoneNumber',
  ];
  if (!params.skipPhotos) {
    fieldMaskParts.push('places.photos');
  }
  if (params.includeRatings) {
    fieldMaskParts.push('places.rating', 'places.userRatingCount');
  }
  const fieldMask = fieldMaskParts.join(',');

  const requestBody: Record<string, unknown> = {
    textQuery: params.textQuery,
    languageCode: 'tr',
    regionCode: 'TR',
    pageSize: params.pageSize ?? 8,
  };
  if (
    params.locationBias &&
    Number.isFinite(params.locationBias.lat) &&
    Number.isFinite(params.locationBias.lng)
  ) {
    requestBody.locationBias = {
      circle: {
        center: {
          latitude: params.locationBias.lat,
          longitude: params.locationBias.lng,
        },
        radius: params.radiusMeters ?? 600.0,
      },
    };
  }

  // Do not automatically retry 429/403/400 responses from Places API (New)
  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': params.apiKey,
        'X-Goog-Maps-Solution-ID': 'gmp_mcp_codeassist_v1_aistudio',
        'X-Goog-FieldMask': fieldMask,
      },
      body: JSON.stringify(requestBody),
      signal: AbortSignal.timeout(8000),
    });
  } catch (err) {
    await releaseGooglePlacesQuota('google_places_text', quota.monthKey);
    throw err;
  }

  if (!response.ok) {
    if (response.status === 403 || response.status === 429 || response.status >= 500) {
      await releaseGooglePlacesQuota('google_places_text', quota.monthKey);
    }
    const parsedErr = await parseGooglePlacesApiError(
      response,
      'Google Places araması başarısız oldu'
    );
    return {
      ok: false,
      status: response.status,
      candidates: [],
      errorMessage: parsedErr.message,
      errorCode: parsedErr.errorCode,
    };
  }

  const data = (await response.json()) as { places?: GooglePlacesTextSearchPlace[] };
  const rawPlaces = Array.isArray(data.places) ? data.places : [];

  const candidates: AutoFillPlaceCandidate[] = [];
  for (let i = 0; i < rawPlaces.length; i += 1) {
    const place = rawPlaces[i];
    const cleanName = (place.displayName?.text || '').trim().slice(0, 100);
    if (!cleanName) continue;

    const locationArea = extractLocationAreaFromGooglePlace(place);
    const { category, cuisineTypes } = inferCategoryAndCuisinesFromGooglePlace(place);
    const address = (place.shortFormattedAddress || place.formattedAddress || '')
      .replace(/,\s*(Türkiye|Turkey)$/i, '')
      .trim()
      .slice(0, 140);
    const mapsUri =
      place.googleMapsUri && isAllowedGoogleMapsUrl(place.googleMapsUri)
        ? place.googleMapsUri.trim()
        : '';

    const promoUrl = place.websiteUri ? sanitizePublicHttpUrl(place.websiteUri) : '';
    const phone = normalizePhone(place.nationalPhoneNumber || place.internationalPhoneNumber);

    const lat =
      typeof place.location?.latitude === 'number' && Number.isFinite(place.location.latitude)
        ? place.location.latitude
        : undefined;
    const lng =
      typeof place.location?.longitude === 'number' && Number.isFinite(place.location.longitude)
        ? place.location.longitude
        : undefined;

    let photoDataUrl: string | undefined;
    let photoCandidates: string[] | undefined;
    if (!params.skipPhotos && Array.isArray(place.photos) && place.photos.length > 0) {
      const ranked = rankGooglePlacePhotos(place.photos);
      if (ranked.length > 0) {
        photoCandidates = ranked;
        if (!params.skipInitialPhotoFetch && i === 0) {
          const firstPhoto = await fetchGooglePlacePhotoWithQuota(ranked[0], params.apiKey, {
            skipCooldownOnFallbackKey: params.skipCooldownOnFallbackKey,
          });
          if (firstPhoto.dataUrl) {
            photoDataUrl = firstPhoto.dataUrl;
          } else if (
            ranked.length > 1 &&
            !firstPhoto.quotaDenied &&
            (firstPhoto.status === 404 || firstPhoto.status === 422)
          ) {
            const secondPhoto = await fetchGooglePlacePhotoWithQuota(ranked[1], params.apiKey, {
              skipCooldownOnFallbackKey: params.skipCooldownOnFallbackKey,
            });
            if (secondPhoto.dataUrl) {
              photoDataUrl = secondPhoto.dataUrl;
            }
          }
        }
      }
    }

    const distanceMeters =
      params.locationBias && typeof lat === 'number' && typeof lng === 'number'
        ? computeServerDistanceMeters(params.locationBias.lat, params.locationBias.lng, lat, lng)
        : undefined;

    candidates.push({
      placeId: place.id,
      name: cleanName,
      category,
      categoryLabel: (place.primaryTypeDisplayName?.text || '').trim().slice(0, 50) || undefined,
      address: address || undefined,
      locationArea,
      cuisineTypes,
      mapsUrl: mapsUri,
      promoUrl,
      ...(phone ? { phone } : {}),
      noteSnippet: '',
      ...(photoDataUrl ? { photoDataUrl } : {}),
      ...(photoCandidates && photoCandidates.length > 0 ? { photoCandidates } : {}),
      lat,
      lng,
      ...(typeof place.rating === 'number' && Number.isFinite(place.rating)
        ? { rating: place.rating }
        : {}),
      ...(typeof place.userRatingCount === 'number' && Number.isFinite(place.userRatingCount)
        ? { userRatingCount: place.userRatingCount }
        : {}),
      ...(typeof distanceMeters === 'number' ? { distanceMeters } : {}),
    });
  }

  return { ok: true, status: 200, candidates };
}

interface NominatimSearchRow {
  osm_type?: string;
  osm_id?: number;
  class?: string;
  category?: string;
  type?: string;
  name?: string;
  display_name?: string;
  lat?: string;
  lon?: string;
  address?: Record<string, string | undefined>;
  extratags?: Record<string, string | undefined>;
  namedetails?: Record<string, string | undefined>;
}

const OSM_CATEGORY_LABELS_TR: Record<string, string> = {
  restaurant: 'Restoran',
  cafe: 'Kafe',
  fast_food: 'Büfe / Hızlı Yemek',
  bakery: 'Fırın',
  pastry: 'Pastane',
  confectionery: 'Tatlıcı',
  ice_cream: 'Dondurmacı',
  bar: 'Bar',
  pub: 'Pub',
  butcher: 'Kasap',
  deli: 'Şarküteri',
  biergarten: 'Bira Bahçesi',
};

const OSM_VENUE_CLASSES = new Set(['amenity', 'shop', 'tourism', 'leisure', 'craft']);

function extractLocationAreaFromNominatim(addr?: Record<string, string | undefined>): string {
  if (!addr) return '';
  const cleanNeigh = (raw: string) => raw.replace(/\s+(Mahallesi|Mah\.|Mh\.)$/i, '').trim();
  const neighborhood = cleanNeigh(addr.neighbourhood || addr.suburb || addr.quarter || '');
  const district = (addr.town || addr.city_district || addr.county || addr.district || '').trim();
  const province = (addr.province || addr.city || addr.state || '').trim();

  if (district && province && foldTurkishText(district) !== foldTurkishText(province)) {
    if (
      neighborhood &&
      foldTurkishText(neighborhood) !== foldTurkishText(district) &&
      foldTurkishText(neighborhood) !== foldTurkishText(province) &&
      neighborhood.length <= 24
    ) {
      return `${neighborhood}, ${district}`.slice(0, 80);
    }
    return `${district}, ${province}`.slice(0, 80);
  }

  if (neighborhood && (district || province)) {
    const parent = district || province;
    if (foldTurkishText(neighborhood) !== foldTurkishText(parent)) {
      return `${neighborhood}, ${parent}`.slice(0, 80);
    }
  }

  return (district || province || neighborhood).slice(0, 80);
}

function formatAddressFromNominatim(
  addr: Record<string, string | undefined> | undefined,
  displayName: string
): string {
  if (addr) {
    const street = [addr.road || addr.pedestrian || addr.footway, addr.house_number]
      .filter(Boolean)
      .join(' ')
      .trim();
    const neighbourhood = (addr.neighbourhood || addr.suburb || '').trim();
    const district = (addr.town || addr.city_district || addr.county || '').trim();
    const province = (addr.province || addr.city || '').trim();
    const parts = [street, neighbourhood, district, province].filter(Boolean);
    const deduped: string[] = [];
    for (const part of parts) {
      if (!deduped.some((existing) => foldTurkishText(existing) === foldTurkishText(part))) {
        deduped.push(part);
      }
    }
    if (deduped.length > 0) {
      return deduped.join(', ').slice(0, 140);
    }
  }
  return displayName
    .replace(/,\s*(Türkiye|Turkey)$/i, '')
    .trim()
    .slice(0, 140);
}

const OSM_QUERY_HAS_VENUE_KEYWORD_RE =
  /\b(restoran|restaurant|lokanta|lokantasi|kafe|cafe|coffee|kahve|kahveci|pastane|firin|bakery|kebap|kofte|pide|lahmacun|doner|iskender|kokorec|pizza|burger|hamburger|balik|meyhane|bistro|ocakbasi|bufe|bar|pub|kasap|sarkuteri|tatli|baklava|kunefe|dondurma|corba|tantuni|manti|borek|midye)\b/i;

async function fetchNominatimVenueRows(
  query: string,
  options?: { biasLat?: number; biasLng?: number; limit?: number }
): Promise<{ ok: boolean; venueRows: NominatimSearchRow[] }> {
  const limit = options?.limit ?? 12;
  const params = new URLSearchParams({
    format: 'jsonv2',
    q: query,
    countrycodes: 'tr',
    addressdetails: '1',
    extratags: '1',
    namedetails: '1',
    limit: String(limit),
    'accept-language': 'tr',
  });
  if (
    typeof options?.biasLat === 'number' &&
    Number.isFinite(options.biasLat) &&
    typeof options?.biasLng === 'number' &&
    Number.isFinite(options.biasLng)
  ) {
    const dLat = 0.25;
    const dLng = 0.3;
    params.set(
      'viewbox',
      `${(options.biasLng - dLng).toFixed(4)},${(options.biasLat + dLat).toFixed(4)},${(
        options.biasLng + dLng
      ).toFixed(4)},${(options.biasLat - dLat).toFixed(4)}`
    );
  }

  const response = await fetch(`https://nominatim.openstreetmap.org/search?${params.toString()}`, {
    headers: {
      'User-Agent': 'MekanNotu/1.0',
      Accept: 'application/json',
      'Accept-Language': 'tr-TR,tr;q=0.9',
    },
    signal: AbortSignal.timeout(5000),
  });

  if (!response.ok) return { ok: false, venueRows: [] };
  const rows = (await response.json()) as NominatimSearchRow[];
  if (!Array.isArray(rows) || rows.length === 0) {
    return { ok: true, venueRows: [] };
  }

  const venueRows = rows.filter((row) => {
    const rowCat = (row.category || row.class || '').toLowerCase();
    return Boolean(rowCat && OSM_VENUE_CLASSES.has(rowCat));
  });
  return { ok: true, venueRows };
}

async function searchPlacesWithNominatim(
  textQuery: string,
  options?: { biasLat?: number; biasLng?: number; expandFoodFallback?: boolean }
): Promise<{
  ok: boolean;
  candidates: AutoFillPlaceCandidate[];
}> {
  const trimmed = textQuery.trim();
  if (trimmed.length < 2) return { ok: true, candidates: [] };

  try {
    const primary = await fetchNominatimVenueRows(trimmed, {
      biasLat: options?.biasLat,
      biasLng: options?.biasLng,
      limit: 12,
    });
    if (!primary.ok) return { ok: false, candidates: [] };

    let allVenueRows = primary.venueRows;
    if (
      allVenueRows.length === 0 &&
      options?.expandFoodFallback !== false &&
      !OSM_QUERY_HAS_VENUE_KEYWORD_RE.test(foldTurkishText(trimmed))
    ) {
      const [restRes, cafeRes] = await Promise.all([
        fetchNominatimVenueRows(`${trimmed} restoran`, {
          biasLat: options?.biasLat,
          biasLng: options?.biasLng,
          limit: 8,
        }).catch(() => ({ ok: false, venueRows: [] })),
        fetchNominatimVenueRows(`${trimmed} kafe`, {
          biasLat: options?.biasLat,
          biasLng: options?.biasLng,
          limit: 6,
        }).catch(() => ({ ok: false, venueRows: [] })),
      ]);
      allVenueRows = [...restRes.venueRows, ...cafeRes.venueRows];
    }

    if (allVenueRows.length === 0) {
      return { ok: true, candidates: [] };
    }

    const candidates: AutoFillPlaceCandidate[] = [];
    const seenKeys = new Set<string>();
    const hasBias =
      typeof options?.biasLat === 'number' &&
      Number.isFinite(options.biasLat) &&
      typeof options?.biasLng === 'number' &&
      Number.isFinite(options.biasLng);

    for (const row of allVenueRows) {
      const rawName = (
        row.namedetails?.['name:tr'] ||
        row.namedetails?.name ||
        row.name ||
        (row.display_name ? row.display_name.split(',')[0] : '') ||
        ''
      )
        .trim()
        .slice(0, 100);
      if (!rawName) continue;

      const lat = Number(row.lat);
      const lng = Number(row.lon);
      const validLat = Number.isFinite(lat) ? lat : undefined;
      const validLng = Number.isFinite(lng) ? lng : undefined;
      const locationArea = extractLocationAreaFromNominatim(row.address);

      const dedupeKey = `${foldTurkishText(rawName)}|${foldTurkishText(locationArea)}`;
      if (seenKeys.has(dedupeKey)) continue;
      seenKeys.add(dedupeKey);

      const rowCat = (row.category || row.class || '').toLowerCase();
      const osmType = (row.type || '').toLowerCase();
      const osmCuisine = row.extratags?.cuisine || '';
      const { category, cuisineTypes } = inferCategoryAndCuisinesFromSignals({
        primaryType: osmType,
        types: [rowCat, osmType, ...osmCuisine.split(';').map((s) => s.trim())].filter(Boolean),
        textParts: [rawName, osmCuisine, row.extratags?.description],
      });

      let promoUrl = '';
      const igTag = row.extratags?.['contact:instagram'] || row.extratags?.instagram || '';
      if (igTag) {
        const cleanIg = igTag.trim();
        if (/^@?[A-Za-z0-9._]{2,60}$/.test(cleanIg)) {
          promoUrl = `https://www.instagram.com/${cleanIg.replace(/^@/, '')}/`;
        } else {
          promoUrl = sanitizePublicHttpUrl(cleanIg);
        }
      }
      if (!promoUrl) {
        promoUrl = sanitizePublicHttpUrl(
          row.extratags?.['contact:website'] || row.extratags?.website || ''
        );
      }

      const mapsUrl =
        validLat !== undefined && validLng !== undefined
          ? `https://www.google.com/maps/search/?api=1&query=${validLat},${validLng}`
          : '';

      const address = formatAddressFromNominatim(row.address, row.display_name || '');
      const phone = normalizePhone(
        row.extratags?.['contact:phone'] || row.extratags?.phone || row.extratags?.['contact:mobile'] || ''
      );
      const distanceMeters =
        hasBias && validLat !== undefined && validLng !== undefined
          ? computeServerDistanceMeters(
              options!.biasLat as number,
              options!.biasLng as number,
              validLat,
              validLng
            )
          : undefined;

      candidates.push({
        placeId:
          row.osm_type && row.osm_id !== undefined
            ? `osm:${row.osm_type}:${row.osm_id}`
            : undefined,
        name: rawName,
        category: category || 'isletme',
        categoryLabel: OSM_CATEGORY_LABELS_TR[osmType] || undefined,
        address: address || undefined,
        locationArea,
        cuisineTypes,
        mapsUrl,
        promoUrl,
        ...(phone ? { phone } : {}),
        noteSnippet: '',
        lat: validLat,
        lng: validLng,
        ...(typeof distanceMeters === 'number' ? { distanceMeters } : {}),
      });

      if (candidates.length >= 8) break;
    }

    if (hasBias) {
      candidates.sort((a, b) => (a.distanceMeters ?? 999999) - (b.distanceMeters ?? 999999));
    }

    return { ok: true, candidates: candidates.slice(0, 6) };
  } catch {
    return { ok: false, candidates: [] };
  }
}

function isQuotaOrRateLimitError(err: unknown): boolean {
  const raw = err instanceof Error ? err.message : String(err || '');
  return /429|RESOURCE_EXHAUSTED|quota/i.test(raw);
}

function formatFriendlyGeminiError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err || '');
  if (/429|RESOURCE_EXHAUSTED|quota/i.test(raw)) {
    return 'Otomatik mekân arama kotası şu an dolu (429). Biraz sonra tekrar deneyebilir veya bilgileri manuel girebilirsiniz.';
  }
  if (/403|PERMISSION_DENIED|API_KEY_INVALID|400/i.test(raw)) {
    return 'Sunucudaki arama anahtarı geçersiz veya yetkisiz görünüyor.';
  }
  return raw || 'Otomatik mekân araması başarısız oldu.';
}

const AUTOFILL_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const AUTOFILL_CACHE_MAX_ENTRIES = 300;
const autoFillServerCache = new Map<
  string,
  { expiresAt: number; payload: Record<string, unknown> }
>();

const GOOGLE_PLACES_COOLDOWN_MS = 2 * 60 * 1000;
const GOOGLE_PLACES_PERMISSION_COOLDOWN_MS = 3 * 60 * 1000;
const GEMINI_GROUNDING_COOLDOWN_MS = 10 * 60 * 1000;
const GEMINI_LITE_COOLDOWN_MS = 3 * 60 * 1000;
let googlePlacesCooldownUntil = 0;
let geminiGroundingCooldownUntil = 0;
let geminiLiteCooldownUntil = 0;

function buildServerAutoFillCacheKey(params: {
  nameHint: string;
  mapsUrl: string;
  promoUrl: string;
  locationHint: string;
  userLat?: number;
  userLng?: number;
}): string {
  const latKey = typeof params.userLat === 'number' ? params.userLat.toFixed(1) : '';
  const lngKey = typeof params.userLng === 'number' ? params.userLng.toFixed(1) : '';
  return JSON.stringify([
    params.nameHint.toLocaleLowerCase('tr'),
    params.mapsUrl,
    params.promoUrl,
    params.locationHint.toLocaleLowerCase('tr'),
    latKey,
    lngKey,
  ]);
}

function readServerAutoFillCache(key: string): Record<string, unknown> | null {
  const entry = autoFillServerCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    autoFillServerCache.delete(key);
    return null;
  }
  return entry.payload;
}

function writeServerAutoFillCache(key: string, payload: Record<string, unknown>): void {
  if (autoFillServerCache.size >= AUTOFILL_CACHE_MAX_ENTRIES) {
    const oldestKey = autoFillServerCache.keys().next().value;
    if (oldestKey !== undefined) {
      autoFillServerCache.delete(oldestKey);
    }
  }
  autoFillServerCache.set(key, {
    expiresAt: Date.now() + AUTOFILL_CACHE_TTL_MS,
    payload,
  });
}

async function extractMetadataWithGeminiLite(params: {
  geminiApiKey: string;
  nameHint: string;
  locationHint: string;
  descriptionHint: string;
  promoUrl: string;
  knownRegions: string[];
}): Promise<AutoFillPlaceCandidate | null> {
  if (!params.geminiApiKey || isZeroGoogleMode() || Date.now() < geminiLiteCooldownUntil) {
    return null;
  }
  if (!params.descriptionHint && !params.promoUrl) {
    return null;
  }

  const quota = await reserveMeteredApiQuota('gemini_autofill');
  if (!quota.allowed) {
    return null;
  }

  try {
    const ai = new GoogleGenAI({
      apiKey: params.geminiApiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });

    const prompt = [
      'Aşağıdaki kullanıcı tarafından sağlanan mekân metnini ve bağlantıyı analiz et.',
      'Web araması yapmadan SADECE verilen bilgilerden çıkarılabilen alanları JSON olarak döndür.',
      'Bilmediğin adresi, harita linkini veya diğer alanları uydurma; emin değilsen boş ("") bırak.',
      '',
      params.nameHint ? `- Mekân adı ipucu: ${params.nameHint}` : '',
      params.locationHint ? `- Bölge ipucu: ${params.locationHint}` : '',
      params.promoUrl ? `- Sosyal medya/web linki: ${params.promoUrl}` : '',
      params.descriptionHint ? `- Açıklama/biyografi metni: ${params.descriptionHint}` : '',
      params.knownRegions.length > 0
        ? `- Kullanıcının sık kullandığı bölgeler: ${params.knownRegions.join(', ')}`
        : '',
      '',
      'İzin verilen category değerleri: restaurant, esnaf, cafe, bakery, bistro, bufe, bar, pastane, hamburger, kasap, sarkuteri, isletme (veya "").',
      'Öncelikli cuisineTypes etiketleri: Kebap, Köfte, Et, Tavuk, Çiğ Köfte, Kokoreç, Hamburger, Balık & Deniz Ürünleri, Döner & İskender, Lahmacun & Pide, Pizza, Ev Yemeği, Kahve & Tatlı, Kahvaltı, Sokak Lezzetleri.',
      'Sadece şu JSON formatında yanıt ver: {"found":boolean,"name":string,"category":string,"locationArea":string,"cuisineTypes":string[],"noteSnippet":string}',
    ]
      .filter(Boolean)
      .join('\n');

    const response = await ai.models.generateContent({
      model: 'gemini-3.5-flash-lite',
      contents: prompt,
      config: {
        responseMimeType: 'application/json',
        thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
      },
    });

    const rawText = (response.text ?? '').trim();
    const jsonMatch = rawText.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return null;

    const parsed = JSON.parse(jsonMatch[0]) as {
      found?: boolean;
      name?: string;
      category?: string;
      locationArea?: string;
      cuisineTypes?: unknown;
      noteSnippet?: string;
    };

    const cleanName = typeof parsed.name === 'string' ? parsed.name.trim().slice(0, 100) : '';
    if (!parsed.found || !cleanName) return null;

    const cleanCategory =
      typeof parsed.category === 'string' && ALLOWED_PLACE_CATEGORIES.has(parsed.category.trim())
        ? parsed.category.trim()
        : '';
    const cleanLocationArea =
      typeof parsed.locationArea === 'string' ? parsed.locationArea.trim().slice(0, 80) : '';
    const cleanCuisines = Array.isArray(parsed.cuisineTypes)
      ? parsed.cuisineTypes
          .filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)
          .map((entry) => entry.trim().slice(0, 40))
          .slice(0, 6)
      : [];
    const noteSnippet =
      typeof parsed.noteSnippet === 'string' ? parsed.noteSnippet.trim().slice(0, 220) : '';

    return {
      name: cleanName,
      category: cleanCategory,
      locationArea: cleanLocationArea,
      cuisineTypes: cleanCuisines,
      mapsUrl: '',
      promoUrl: params.promoUrl ? sanitizePublicHttpUrl(params.promoUrl) : '',
      noteSnippet,
    };
  } catch (err) {
    await releaseMeteredApiQuota('gemini_autofill', quota.monthKey);
    if (isQuotaOrRateLimitError(err)) {
      geminiLiteCooldownUntil = Date.now() + GEMINI_LITE_COOLDOWN_MS;
    }
    return null;
  }
}

async function unwrapGoogleMapsUrlQuick(rawUrl: string): Promise<{
  resolvedUrl: string;
  name: string;
  area: string;
  coords?: { lat: number; lng: number };
}> {
  const initial = isAllowedGoogleMapsUrl(rawUrl);
  if (!initial) {
    return { resolvedUrl: rawUrl, name: '', area: '' };
  }
  let currentUrl = initial.toString();
  let finalHtml = '';
  try {
    for (let hop = 0; hop < 6; hop += 1) {
      const response = await fetch(currentUrl, {
        method: 'GET',
        redirect: 'manual',
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
          Cookie: 'CONSENT=YES+cb; SOCS=CAESHAgBEhJnd3NfMjAyNDAyMjEtMF9SQzIaAmVuIAEaBgiA_LquBg',
          Accept: 'text/html,application/xhtml+xml',
          'Accept-Language': 'tr-TR,tr;q=0.9,en;q=0.8',
        },
        signal: AbortSignal.timeout(4000),
      });
      const location = response.headers.get('location');
      if (response.status >= 300 && response.status < 400 && location) {
        const nextAbsolute = new URL(location, currentUrl).toString();
        const allowedHop = isAllowedMapsRedirectHopUrl(nextAbsolute);
        if (!allowedHop) break;
        const unwrapped = parseDetailsFromUrl(allowedHop.toString());
        currentUrl = unwrapped.unwrappedUrl || allowedHop.toString();
        continue;
      }
      if (response.ok) {
        finalHtml = (await response.text()).slice(0, 220000);
      }
      break;
    }
  } catch {
    // Keep best-effort parsed URL state
  }

  const parsed = parseDetailsFromUrl(currentUrl);
  if (parsed.unwrappedUrl) currentUrl = parsed.unwrappedUrl;
  let name = parsed.name;
  let area = '';
  let coords =
    typeof parsed.lat === 'number' &&
    typeof parsed.lng === 'number' &&
    isValidResolvedCoordPair(parsed.lat, parsed.lng) &&
    !isKnownBogusGoogleCenter(parsed.lat, parsed.lng)
      ? { lat: parsed.lat, lng: parsed.lng }
      : undefined;

  if (finalHtml) {
    if (!coords) {
      coords = extractCoordsFromGoogleHtml(finalHtml) ?? undefined;
    }
    const ogTitle = extractMetaTag(finalHtml, 'og:title');
    const cleanOgTitle = ogTitle.replace(/\s*[-·]\s*Google\s*(Maps|Haritalar)\s*$/i, '').trim();
    if (
      !name &&
      cleanOgTitle &&
      !/^https?:\/\//i.test(cleanOgTitle) &&
      !/^Google\s*(Maps|Haritalar)$/i.test(cleanOgTitle)
    ) {
      name = cleanOgTitle;
    }
    const ogDesc = extractMetaTag(finalHtml, 'og:description');
    if (ogDesc) {
      area = sanitizeMapsOgDescription(ogDesc).slice(0, 120);
    }
  }

  return { resolvedUrl: currentUrl, name, area, coords };
}

export async function handleAutofillPlace(
  req: UnifiedRequest,
  res: UnifiedResponse,
  actorUid?: string
): Promise<void> {
  const serverMapsKey = process.env.GOOGLE_MAPS_API_KEY?.trim() || '';
  const clientMapsKey = process.env.VITE_GOOGLE_MAPS_API_KEY?.trim() || '';
  const googleMapsApiKey = serverMapsKey || clientMapsKey;
  const usingClientFallbackKey = !serverMapsKey && Boolean(clientMapsKey);
  const geminiApiKey = process.env.GEMINI_API_KEY?.trim() || '';

  const body = await readJsonBody<{
    name?: unknown;
    mapsUrl?: unknown;
    promoUrl?: unknown;
    locationHint?: unknown;
    descriptionHint?: unknown;
    knownRegions?: unknown;
    userLat?: unknown;
    userLng?: unknown;
  }>(req);

  const nameHint = typeof body.name === 'string' ? body.name.trim().slice(0, 120) : '';
  const rawMapsUrl = typeof body.mapsUrl === 'string' ? body.mapsUrl.trim().slice(0, 600) : '';
  const promoUrl = typeof body.promoUrl === 'string' ? body.promoUrl.trim().slice(0, 600) : '';
  const locationHint =
    typeof body.locationHint === 'string' ? body.locationHint.trim().slice(0, 120) : '';
  const descriptionHint =
    typeof body.descriptionHint === 'string' ? body.descriptionHint.trim().slice(0, 300) : '';
  const knownRegions = Array.isArray(body.knownRegions)
    ? body.knownRegions
        .filter((r): r is string => typeof r === 'string' && r.trim().length > 0)
        .slice(0, 15)
    : [];
  const rawUserLat = typeof body.userLat === 'number' ? body.userLat : Number.NaN;
  const rawUserLng = typeof body.userLng === 'number' ? body.userLng : Number.NaN;
  const validUserCoords =
    isValidResolvedCoordPair(rawUserLat, rawUserLng) &&
    !isKnownBogusGoogleCenter(rawUserLat, rawUserLng)
      ? { lat: rawUserLat, lng: rawUserLng }
      : undefined;

  if (nameHint.length < 2 && !rawMapsUrl && !promoUrl) {
    sendJson(res, 400, { error: 'Arama için mekân adı, Harita linki veya Instagram linki girin.' });
    return;
  }

  let mapsUrl = rawMapsUrl;
  let effectiveNameHint = nameHint;
  let effectiveLocationHint = locationHint;
  let mapsBiasCoords: { lat: number; lng: number } | undefined;

  if (rawMapsUrl && isAllowedGoogleMapsUrl(rawMapsUrl)) {
    const initialParsed = parseDetailsFromUrl(rawMapsUrl);
    if (
      typeof initialParsed.lat === 'number' &&
      typeof initialParsed.lng === 'number' &&
      isValidResolvedCoordPair(initialParsed.lat, initialParsed.lng) &&
      !isKnownBogusGoogleCenter(initialParsed.lat, initialParsed.lng)
    ) {
      mapsBiasCoords = { lat: initialParsed.lat, lng: initialParsed.lng };
    }
    if (!initialParsed.name || !mapsBiasCoords) {
      const unwrapped = await unwrapGoogleMapsUrlQuick(rawMapsUrl);
      if (unwrapped.resolvedUrl) mapsUrl = unwrapped.resolvedUrl;
      if (!effectiveNameHint && unwrapped.name) effectiveNameHint = unwrapped.name.slice(0, 120);
      if (!effectiveLocationHint && unwrapped.area) effectiveLocationHint = unwrapped.area.slice(0, 120);
      if (!mapsBiasCoords && unwrapped.coords) mapsBiasCoords = unwrapped.coords;
    }
  }

  const effectiveBiasCoords = mapsBiasCoords || validUserCoords;
  const cacheKey = buildServerAutoFillCacheKey({
    nameHint: effectiveNameHint,
    mapsUrl,
    promoUrl,
    locationHint: effectiveLocationHint,
    userLat: effectiveBiasCoords?.lat,
    userLng: effectiveBiasCoords?.lng,
  });
  const cachedPayload = readServerAutoFillCache(cacheKey);
  if (cachedPayload) {
    sendJson(res, 200, cachedPayload);
    return;
  }

  const textQuery = buildSearchQueryText({
    nameHint: effectiveNameHint,
    locationHint: effectiveLocationHint,
    mapsUrl,
  });
  let placesErrorMessage = '';
  let geminiErrorMessage = '';
  let placesAttemptFailed = false;

  const zeroGoogleActive = isZeroGoogleMode();
  const callerKey = extractCallerKey(req, actorUid);
  const paidBurstCheck = zeroGoogleActive
    ? { allowed: false, message: undefined }
    : checkBurstGuard('paid_api', callerKey);

  // 1) Primary: Google Maps Places API (New) Text Search (fast, returns multiple verified places)
  if (
    googleMapsApiKey &&
    !zeroGoogleActive &&
    paidBurstCheck.allowed &&
    textQuery.length >= 2 &&
    Date.now() >= googlePlacesCooldownUntil
  ) {
    try {
      const allowForeignScope = hasExplicitForeignLocationHint(
        `${effectiveNameHint} ${effectiveLocationHint}`
      );
      const placesResult = await searchPlacesWithGooglePlacesApi({
        apiKey: googleMapsApiKey,
        textQuery,
        skipCooldownOnFallbackKey: usingClientFallbackKey,
        ...(effectiveBiasCoords && (Boolean(mapsBiasCoords) || !allowForeignScope)
          ? {
              locationBias: effectiveBiasCoords,
              radiusMeters: mapsBiasCoords ? 2500 : 35000,
            }
          : {}),
      });

      if (placesResult.ok) {
        const scopedCandidates = allowForeignScope
          ? placesResult.candidates
          : placesResult.candidates.filter(
              (c) =>
                typeof c.lat !== 'number' ||
                typeof c.lng !== 'number' ||
                isWithinTurkeyBounds(c.lat, c.lng)
            );
        const finalCandidates =
          scopedCandidates.length > 0 ? scopedCandidates : placesResult.candidates;

        if (finalCandidates.length > 0) {
          const primary = finalCandidates[0];
          const okPayload = {
            found: true,
            provider: 'google_places',
            candidates: finalCandidates,
            ...primary,
          };
          writeServerAutoFillCache(cacheKey, okPayload);
          sendJson(res, 200, okPayload);
          return;
        }

        // Single smart retry on Google Places:
        // - If locationHint caused 0 results (e.g. noisy Maps og:description), retry with clean place name + locationBias.
        // - Otherwise, if a bare name (no food keyword) returned 0 matches, retry with "<name> restoran".
        const cleanRetryName = buildSearchQueryText({
          nameHint: effectiveNameHint,
          locationHint: '',
          mapsUrl,
        });
        const shouldRetryNameOnly =
          Boolean(effectiveLocationHint) &&
          cleanRetryName.length >= 2 &&
          foldTurkishText(cleanRetryName) !== foldTurkishText(textQuery);
        const shouldRetryWithRestoran =
          !shouldRetryNameOnly &&
          !mapsUrl &&
          effectiveNameHint.length >= 2 &&
          !OSM_QUERY_HAS_VENUE_KEYWORD_RE.test(foldTurkishText(textQuery));

        if (shouldRetryNameOnly || shouldRetryWithRestoran) {
          const retryPlaces = await searchPlacesWithGooglePlacesApi({
            apiKey: googleMapsApiKey,
            textQuery: shouldRetryNameOnly ? cleanRetryName : `${textQuery} restoran`,
            skipCooldownOnFallbackKey: usingClientFallbackKey,
            ...(effectiveBiasCoords && (Boolean(mapsBiasCoords) || !allowForeignScope)
              ? {
                  locationBias: effectiveBiasCoords,
                  radiusMeters: mapsBiasCoords ? 3000 : 35000,
                }
              : {}),
          });
          if (retryPlaces.ok && retryPlaces.candidates.length > 0) {
            const scopedRetry = allowForeignScope
              ? retryPlaces.candidates
              : retryPlaces.candidates.filter(
                  (c) =>
                    typeof c.lat !== 'number' ||
                    typeof c.lng !== 'number' ||
                    isWithinTurkeyBounds(c.lat, c.lng)
                );
            const finalRetry = scopedRetry.length > 0 ? scopedRetry : retryPlaces.candidates;
            if (finalRetry.length > 0) {
              const primary = finalRetry[0];
              const okPayload = {
                found: true,
                provider: 'google_places',
                candidates: finalRetry,
                ...primary,
              };
              writeServerAutoFillCache(cacheKey, okPayload);
              sendJson(res, 200, okPayload);
              return;
            }
          }
        }
      } else {
        const isClientKeyReferrerMismatch =
          usingClientFallbackKey && placesResult.errorCode === 'api_key_referrer';
        if (!isClientKeyReferrerMismatch) {
          placesAttemptFailed = true;
          if (
            !placesResult.quotaExceeded &&
            (placesResult.status === 429 || placesResult.status === 403)
          ) {
            googlePlacesCooldownUntil =
              Date.now() +
              (placesResult.status === 403
                ? GOOGLE_PLACES_PERMISSION_COOLDOWN_MS
                : GOOGLE_PLACES_COOLDOWN_MS);
          }
          placesErrorMessage = placesResult.errorMessage || '';
        }
      }
    } catch {
      placesAttemptFailed = true;
      placesErrorMessage = TEMPORARY_ACCESS_ISSUE_MESSAGE;
    }
  }

  // 2) Secondary: Gemini with Google Search grounding (supports social/URL lookups & multi-candidate)
  let geminiGroundingQuotaMonthKey = '';
  const canTryGeminiGrounding =
    Boolean(geminiApiKey) &&
    !zeroGoogleActive &&
    paidBurstCheck.allowed &&
    Date.now() >= geminiGroundingCooldownUntil;
  if (canTryGeminiGrounding) {
    const geminiQuota = await reserveMeteredApiQuota('gemini_autofill');
    if (!geminiQuota.allowed) {
      geminiErrorMessage = geminiQuota.message || '';
    } else {
      geminiGroundingQuotaMonthKey = geminiQuota.monthKey;
    }
  }
  if (geminiGroundingQuotaMonthKey) {
    try {
      const ai = new GoogleGenAI({
        apiKey: geminiApiKey,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          },
        },
      });

      const promptParts = [
        'Sen Türkiye ağırlıklı bir yeme-içme ve mekân rehberi için gerçek mekân bilgisi doğrulayıcı asistanısın.',
        'Kullanıcının girdiği ipuçlarını Google Arama ile araştır ve eşleşen gerçek, doğrulanmış mekânları (birden fazla şube veya benzer isimli farklı mekân varsa en fazla 5 adede kadar) listele.',
        'Kesinlikle uydurma link, uydurma adres veya tahminî Instagram/Google Harita adresi üretme; emin olmadığın alanı boş ("") bırak.',
        '',
        'Girdi ipuçları:',
        nameHint ? `- Mekân adı: ${nameHint}` : '',
        mapsUrl ? `- Google Haritalar linki: ${mapsUrl}` : '',
        promoUrl ? `- Sosyal medya / web linki: ${promoUrl}` : '',
        locationHint ? `- Bölge ipucu: ${locationHint}` : '',
        descriptionHint ? `- Açıklama/biyografi ipucu: ${descriptionHint}` : '',
        knownRegions.length > 0 ? `- Kullanıcının sık kullandığı bölgeler: ${knownRegions.join(', ')}` : '',
        '',
        'İzin verilen category değerleri (sadece birini seç veya boş bırak):',
        'restaurant (Restoran), esnaf (Lokanta/Esnaf), cafe (Kafe), pastane (Pastane/Tatlıcı), bufe (Büfe/Sokak Lezzeti/Kokoreç/Kumru), bar (Bar/Pub), bakery (Tatlı & Fırın), bistro (Bistro/Meyhane/Ocakbaşı), hamburger (Hamburger Rst./Burgerci), kasap (Kasap/Et Satış & Izgara), sarkuteri (Şarküteri/Kahvaltılık/Meze), isletme (Genel İşletme).',
        '',
        'Öncelikli cuisineTypes etiketleri (uygunsa bunlardan 1-4 tane seç, gerekirse kısa Türkçe yemek adı ekle):',
        'Kebap, Köfte, Et, Tavuk, Çiğ Köfte, Kokoreç, Hamburger, Balık & Deniz Ürünleri, Döner & İskender, Lahmacun & Pide, Pizza, Ev Yemeği, Kahve & Tatlı, Kahvaltı, Sokak Lezzetleri.',
        '',
        'SADECE aşağıdaki şemada geçerli tek bir JSON nesnesi döndür, başka hiçbir metin yazma:',
        '{',
        '  "found": true veya false,',
        '  "candidates": [',
        '    {',
        '      "name": "Mekânın gerçek resmi adı (en fazla 100 karakter)",',
        '      "category": "restaurant|esnaf|cafe|bakery|bistro|bufe|bar|pastane|hamburger|kasap|sarkuteri|isletme veya boş string",',
        '      "address": "Kısa açık adres veya mahalle/cadde bilgisi (en fazla 120 karakter)",',
        '      "locationArea": "Semt/İlçe, Şehir (ör. Bostanlı, Karşıyaka veya Kadıköy, İstanbul)",',
        '      "cuisineTypes": ["Etiket1", "Etiket2"],',
        '      "mapsUrl": "Bulunan gerçek Google Haritalar linki veya boş string",',
        '      "promoUrl": "Bulunan resmi Instagram veya web sitesi linki veya boş string",',
        '      "phone": "Bulunan doğrulanmış telefon numarası veya boş string",',
        '      "noteSnippet": "Mekânın öne çıkan yemeği/özelliği hakkında tek kısa Türkçe cümle veya boş string"',
        '    }',
        '  ]',
        '}',
      ]
        .filter(Boolean)
        .join('\n');

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: promptParts,
        config: {
          tools: [{ googleSearch: {} }],
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        },
      });

      const rawText = (response.text ?? '').trim();
      const jsonMatch = rawText.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0]) as {
          found?: boolean;
          candidates?: Array<{
            name?: string;
            category?: string;
            address?: string;
            locationArea?: string;
            cuisineTypes?: unknown;
            mapsUrl?: string;
            promoUrl?: string;
            phone?: string;
            noteSnippet?: string;
          }>;
          name?: string;
          category?: string;
          address?: string;
          locationArea?: string;
          cuisineTypes?: unknown;
          mapsUrl?: string;
          promoUrl?: string;
          phone?: string;
          noteSnippet?: string;
        };

        const rawList =
          Array.isArray(parsed.candidates) && parsed.candidates.length > 0
            ? parsed.candidates.slice(0, 5)
            : parsed.found && parsed.name
              ? [parsed]
              : [];

        if (parsed.found && rawList.length > 0) {
          const groundingChunks = response.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
          let groundedMapsUrl = '';
          let groundedInstagramUrl = '';
          for (const chunk of groundingChunks) {
            const uri = chunk?.web?.uri;
            if (!uri) continue;
            if (!groundedMapsUrl && isAllowedGoogleMapsUrl(uri)) groundedMapsUrl = uri;
            if (!groundedInstagramUrl && /^https?:\/\/(?:www\.)?instagram\.com\/[^/?#]+/i.test(uri)) {
              groundedInstagramUrl = uri;
            }
          }

          const candidates: AutoFillPlaceCandidate[] = [];
          for (let i = 0; i < rawList.length; i += 1) {
            const item = rawList[i];
            const cleanName = typeof item.name === 'string' ? item.name.trim().slice(0, 100) : '';
            if (!cleanName) continue;

            const cleanCategory =
              typeof item.category === 'string' && ALLOWED_PLACE_CATEGORIES.has(item.category.trim())
                ? item.category.trim()
                : '';
            const cleanAddress =
              typeof item.address === 'string' ? item.address.trim().slice(0, 140) : '';
            const cleanLocationArea =
              typeof item.locationArea === 'string' ? item.locationArea.trim().slice(0, 80) : '';
            const cleanCuisines = Array.isArray(item.cuisineTypes)
              ? item.cuisineTypes
                  .filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)
                  .map((entry) => entry.trim().slice(0, 40))
                  .slice(0, 6)
              : [];

            const candidateMaps = typeof item.mapsUrl === 'string' ? item.mapsUrl.trim() : '';
            const validMapsUrl = isAllowedGoogleMapsUrl(candidateMaps)
              ? candidateMaps
              : i === 0
                ? groundedMapsUrl
                : '';

            let validPromoUrl =
              typeof item.promoUrl === 'string' ? sanitizePublicHttpUrl(item.promoUrl) : '';
            if (!validPromoUrl && i === 0 && groundedInstagramUrl) {
              validPromoUrl = groundedInstagramUrl.slice(0, 600);
            }

            const noteSnippet =
              typeof item.noteSnippet === 'string' ? item.noteSnippet.trim().slice(0, 220) : '';

            let lat: number | undefined;
            let lng: number | undefined;
            if (!mapsUrl && i === 0 && cleanLocationArea && !hasExplicitForeignLocationHint(`${cleanName} ${cleanLocationArea}`)) {
              const osmGeo = await searchPlacesWithNominatim(`${cleanName} ${cleanLocationArea}`);
              const matchedGeo = osmGeo.ok
                ? osmGeo.candidates.find((cand) =>
                    isReasonableTextFallbackMatch({
                      candidate: cand,
                      expectedName: cleanName,
                      expectedArea: cleanLocationArea,
                    })
                  )
                : undefined;
              if (matchedGeo && typeof matchedGeo.lat === 'number' && typeof matchedGeo.lng === 'number') {
                lat = matchedGeo.lat;
                lng = matchedGeo.lng;
              }
            }

            const validPhone = normalizePhone(item.phone);
            candidates.push({
              name: cleanName,
              category: cleanCategory,
              address: cleanAddress || undefined,
              locationArea: cleanLocationArea,
              cuisineTypes: cleanCuisines,
              mapsUrl: validMapsUrl,
              promoUrl: validPromoUrl,
              ...(validPhone ? { phone: validPhone } : {}),
              noteSnippet,
              lat,
              lng,
            });
          }

          if (candidates.length > 0) {
            if (
              !candidates[0].photoDataUrl &&
              !placesAttemptFailed &&
              !zeroGoogleActive &&
              googleMapsApiKey &&
              Date.now() >= googlePlacesCooldownUntil &&
              (candidates[0].mapsUrl || candidates[0].locationArea || (candidates[0].lat !== undefined && candidates[0].lng !== undefined))
            ) {
              try {
                const photoQuery = [candidates[0].name, candidates[0].locationArea].filter(Boolean).join(' ');
                const placesPhotoLookup = await searchPlacesWithGooglePlacesApi({
                  apiKey: googleMapsApiKey,
                  textQuery: photoQuery,
                  locationBias:
                    typeof candidates[0].lat === 'number' && typeof candidates[0].lng === 'number'
                      ? { lat: candidates[0].lat, lng: candidates[0].lng }
                      : undefined,
                  pageSize: 1,
                });
                if (placesPhotoLookup.ok && placesPhotoLookup.candidates[0]) {
                  if (placesPhotoLookup.candidates[0].photoDataUrl) {
                    candidates[0].photoDataUrl = placesPhotoLookup.candidates[0].photoDataUrl;
                  }
                  if (placesPhotoLookup.candidates[0].photoCandidates?.length) {
                    candidates[0].photoCandidates = placesPhotoLookup.candidates[0].photoCandidates;
                  }
                }
              } catch {
                // Optional photo enrichment; ignore errors
              }
            }

            const okPayload = {
              found: true,
              provider: 'gemini',
              candidates,
              ...candidates[0],
            };
            writeServerAutoFillCache(cacheKey, okPayload);
            sendJson(res, 200, okPayload);
            return;
          }
        }
      }
    } catch (err) {
      if (geminiGroundingQuotaMonthKey) {
        await releaseMeteredApiQuota('gemini_autofill', geminiGroundingQuotaMonthKey);
      }
      if (isQuotaOrRateLimitError(err)) {
        geminiGroundingCooldownUntil = Date.now() + GEMINI_GROUNDING_COOLDOWN_MS;
      }
      geminiErrorMessage = formatFriendlyGeminiError(err);
    }
  }

  // 3) Free Fallback: OpenStreetMap Nominatim real POI search (no API key / zero Google quota)
  let nominatimRanOk = false;
  if (textQuery.length >= 2) {
    const osmResult = await searchPlacesWithNominatim(textQuery, {
      biasLat: effectiveBiasCoords?.lat,
      biasLng: effectiveBiasCoords?.lng,
      expandFoodFallback: true,
    });
    nominatimRanOk = osmResult.ok;
    let osmCandidates = osmResult.ok ? osmResult.candidates : [];

    if (osmCandidates.length === 0 && effectiveLocationHint) {
      const nameOnlyQuery = buildSearchQueryText({
        nameHint: effectiveNameHint,
        locationHint: '',
        mapsUrl,
      });
      if (
        nameOnlyQuery.length >= 2 &&
        foldTurkishText(nameOnlyQuery) !== foldTurkishText(textQuery)
      ) {
        const osmRetry = await searchPlacesWithNominatim(nameOnlyQuery, {
          biasLat: effectiveBiasCoords?.lat,
          biasLng: effectiveBiasCoords?.lng,
          expandFoodFallback: true,
        });
        nominatimRanOk = nominatimRanOk || osmRetry.ok;
        if (osmRetry.ok && osmRetry.candidates.length > 0) {
          osmCandidates = osmRetry.candidates;
        }
      }
    }

    if (osmCandidates.length > 0) {
      const okPayload = {
        found: true,
        provider: 'openstreetmap',
        candidates: osmCandidates,
        ...osmCandidates[0],
      };
      writeServerAutoFillCache(cacheKey, okPayload);
      sendJson(res, 200, okPayload);
      return;
    }
  }

  // 4) Lighter Fallback: gemini-3.5-flash-lite without Google Search tool (extracts metadata from social bio/URL hints)
  if (geminiApiKey && (descriptionHint || promoUrl)) {
    const liteCandidate = await extractMetadataWithGeminiLite({
      geminiApiKey,
      nameHint: effectiveNameHint,
      locationHint: effectiveLocationHint,
      descriptionHint,
      promoUrl,
      knownRegions,
    });
    if (liteCandidate) {
      if (liteCandidate.name) {
        const osmVerify = await searchPlacesWithNominatim(
          [liteCandidate.name, liteCandidate.locationArea].filter(Boolean).join(' ')
        );
        if (osmVerify.ok && osmVerify.candidates.length > 0) {
          const matched = osmVerify.candidates[0];
          const merged: AutoFillPlaceCandidate = {
            ...matched,
            category: liteCandidate.category || matched.category,
            cuisineTypes:
              liteCandidate.cuisineTypes.length > 0
                ? liteCandidate.cuisineTypes
                : matched.cuisineTypes,
            promoUrl: liteCandidate.promoUrl || matched.promoUrl,
            noteSnippet: liteCandidate.noteSnippet || matched.noteSnippet,
          };
          const okPayload = {
            found: true,
            provider: 'openstreetmap',
            candidates: [merged, ...osmVerify.candidates.slice(1)],
            ...merged,
          };
          writeServerAutoFillCache(cacheKey, okPayload);
          sendJson(res, 200, okPayload);
          return;
        }
      }

      const okPayload = {
        found: true,
        provider: 'gemini_lite',
        candidates: [liteCandidate],
        ...liteCandidate,
      };
      writeServerAutoFillCache(cacheKey, okPayload);
      sendJson(res, 200, okPayload);
      return;
    }
  }

  if (placesAttemptFailed && !nominatimRanOk) {
    const combined =
      placesErrorMessage && geminiErrorMessage
        ? `${placesErrorMessage} (${geminiErrorMessage})`
        : placesErrorMessage || geminiErrorMessage;
    sendJson(res, 502, { error: combined });
    return;
  }

  sendJson(res, 200, {
    found: false,
    provider: nominatimRanOk ? 'openstreetmap' : 'google_places',
    candidates: [],
  });
}

function computeServerDistanceMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371000;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c);
}

const NEARBY_FOOD_PRIMARY_TYPES = [
  'restaurant',
  'cafe',
  'bakery',
  'bar',
  'bistro',
  'fast_food_restaurant',
  'hamburger_restaurant',
  'ice_cream_shop',
  'dessert_shop',
  'coffee_shop',
  'pastry_shop',
  'sandwich_shop',
  'steak_house',
  'seafood_restaurant',
  'kebab_shop',
  'turkish_restaurant',
  'breakfast_restaurant',
  'pub',
  'butcher_shop',
  'deli',
  'pizza_restaurant',
  'tea_house',
];

const NEARBY_CACHE_TTL_MS = 5 * 60 * 1000;
const NEARBY_CACHE_MAX_ENTRIES = 120;
const nearbyServerCache = new Map<string, { expiresAt: number; payload: Record<string, unknown> }>();

async function searchNearbyWithGooglePlacesApi(params: {
  apiKey: string;
  lat: number;
  lng: number;
  radiusMeters: number;
  maxResultCount?: number;
}): Promise<{
  ok: boolean;
  status: number;
  candidates: AutoFillPlaceCandidate[];
  errorMessage?: string;
  errorCode?: GooglePlacesErrorCode;
  quotaExceeded?: boolean;
}> {
  const quota = await reserveGooglePlacesQuota('google_places_nearby');
  if (!quota.allowed) {
    return {
      ok: false,
      status: 429,
      candidates: [],
      errorMessage: quota.message,
      errorCode: 'quota',
      quotaExceeded: true,
    };
  }

  const endpoint = 'https://places.googleapis.com/v1/places:searchNearby';
  const fieldMask = [
    'places.id',
    'places.displayName',
    'places.formattedAddress',
    'places.shortFormattedAddress',
    'places.addressComponents',
    'places.location',
    'places.googleMapsUri',
    'places.primaryType',
    'places.primaryTypeDisplayName',
    'places.types',
    'places.websiteUri',
    'places.nationalPhoneNumber',
    'places.internationalPhoneNumber',
    'places.rating',
    'places.userRatingCount',
  ].join(',');

  // Do not automatically retry 429/403/400 responses from Places API (New)
  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': params.apiKey,
        'X-Goog-Maps-Solution-ID': 'gmp_mcp_codeassist_v1_aistudio',
        'X-Goog-FieldMask': fieldMask,
      },
      body: JSON.stringify({
        includedPrimaryTypes: NEARBY_FOOD_PRIMARY_TYPES,
        maxResultCount: params.maxResultCount ?? 15,
        rankPreference: 'DISTANCE',
        languageCode: 'tr',
        regionCode: 'TR',
        locationRestriction: {
          circle: {
            center: {
              latitude: params.lat,
              longitude: params.lng,
            },
            radius: params.radiusMeters,
          },
        },
      }),
      signal: AbortSignal.timeout(8000),
    });
  } catch (err) {
    await releaseGooglePlacesQuota('google_places_nearby', quota.monthKey);
    throw err;
  }

  if (!response.ok) {
    if (response.status === 403 || response.status === 429 || response.status >= 500) {
      await releaseGooglePlacesQuota('google_places_nearby', quota.monthKey);
    }
    const parsedErr = await parseGooglePlacesApiError(
      response,
      'Google Places yakın arama başarısız oldu'
    );
    return {
      ok: false,
      status: response.status,
      candidates: [],
      errorMessage: parsedErr.message,
      errorCode: parsedErr.errorCode,
    };
  }

  const data = (await response.json()) as { places?: GooglePlacesTextSearchPlace[] };
  const rawPlaces = Array.isArray(data.places) ? data.places : [];
  const candidates: AutoFillPlaceCandidate[] = [];

  for (const place of rawPlaces) {
    const cleanName = (place.displayName?.text || '').trim().slice(0, 100);
    if (!cleanName) continue;
    const lat =
      typeof place.location?.latitude === 'number' && Number.isFinite(place.location.latitude)
        ? place.location.latitude
        : undefined;
    const lng =
      typeof place.location?.longitude === 'number' && Number.isFinite(place.location.longitude)
        ? place.location.longitude
        : undefined;
    const distanceMeters =
      typeof lat === 'number' && typeof lng === 'number'
        ? computeServerDistanceMeters(params.lat, params.lng, lat, lng)
        : undefined;
    const locationArea = extractLocationAreaFromGooglePlace(place);
    const { category, cuisineTypes } = inferCategoryAndCuisinesFromGooglePlace(place);
    const address = (place.shortFormattedAddress || place.formattedAddress || '')
      .replace(/,\s*(Türkiye|Turkey)$/i, '')
      .trim()
      .slice(0, 140);
    const mapsUri =
      place.googleMapsUri && isAllowedGoogleMapsUrl(place.googleMapsUri)
        ? place.googleMapsUri.trim()
        : typeof lat === 'number' && typeof lng === 'number'
          ? `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`
          : '';
    const promoUrl = place.websiteUri ? sanitizePublicHttpUrl(place.websiteUri) : '';
    const phone = normalizePhone(place.nationalPhoneNumber || place.internationalPhoneNumber);

    candidates.push({
      placeId: place.id,
      name: cleanName,
      category,
      categoryLabel: (place.primaryTypeDisplayName?.text || '').trim().slice(0, 50) || undefined,
      address: address || undefined,
      locationArea,
      cuisineTypes,
      mapsUrl: mapsUri,
      promoUrl,
      ...(phone ? { phone } : {}),
      noteSnippet: '',
      lat,
      lng,
      ...(typeof place.rating === 'number' && Number.isFinite(place.rating)
        ? { rating: place.rating }
        : {}),
      ...(typeof place.userRatingCount === 'number' && Number.isFinite(place.userRatingCount)
        ? { userRatingCount: place.userRatingCount }
        : {}),
      ...(typeof distanceMeters === 'number' ? { distanceMeters } : {}),
    });
  }

  candidates.sort((a, b) => (a.distanceMeters ?? 999999) - (b.distanceMeters ?? 999999));
  return { ok: true, status: 200, candidates };
}

interface OverpassElement {
  type?: string;
  id?: number;
  lat?: number;
  lon?: number;
  center?: { lat?: number; lon?: number };
  tags?: Record<string, string | undefined>;
}

async function searchNearbyWithOverpass(params: {
  lat: number;
  lng: number;
  radiusMeters: number;
  query: string;
}): Promise<{
  ok: boolean;
  candidates: AutoFillPlaceCandidate[];
}> {
  const clampedRadius = Math.min(Math.max(Math.round(params.radiusMeters), 150), 2500);
  const overpassQuery = `
[out:json][timeout:8];
(
  node["amenity"~"^(restaurant|cafe|fast_food|bakery|bar|pub|ice_cream|biergarten)$"]["name"](around:${clampedRadius},${params.lat},${params.lng});
  way["amenity"~"^(restaurant|cafe|fast_food|bakery|bar|pub|ice_cream|biergarten)$"]["name"](around:${clampedRadius},${params.lat},${params.lng});
  node["shop"~"^(bakery|pastry|confectionery|butcher|deli|coffee|tea)$"]["name"](around:${clampedRadius},${params.lat},${params.lng});
  way["shop"~"^(bakery|pastry|confectionery|butcher|deli|coffee|tea)$"]["name"](around:${clampedRadius},${params.lat},${params.lng});
);
out center 40;
`.trim();

  try {
    const response = await fetch('https://overpass-api.de/api/interpreter', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
        'User-Agent': 'MekanNotu/1.0',
      },
      body: `data=${encodeURIComponent(overpassQuery)}`,
      signal: AbortSignal.timeout(7000),
    });
    if (!response.ok) return { ok: false, candidates: [] };
    const data = (await response.json()) as { elements?: OverpassElement[] };
    const elements = Array.isArray(data.elements) ? data.elements : [];

    const qFolded = foldTurkishText(params.query || '');
    const areaGeo = await reverseGeocodeAreaFromCoords(params.lat, params.lng);
    const defaultArea =
      areaGeo.area && areaGeo.city && foldTurkishText(areaGeo.area) !== foldTurkishText(areaGeo.city)
        ? `${areaGeo.area}, ${areaGeo.city}`.slice(0, 80)
        : (areaGeo.area || areaGeo.city || '').slice(0, 80);

    const seen = new Set<string>();
    const candidates: AutoFillPlaceCandidate[] = [];

    for (const el of elements) {
      const tags = el.tags || {};
      const rawName = (tags['name:tr'] || tags.name || '').trim().slice(0, 100);
      if (!rawName) continue;

      const cLat = typeof el.lat === 'number' ? el.lat : el.center?.lat;
      const cLng = typeof el.lon === 'number' ? el.lon : el.center?.lon;
      if (typeof cLat !== 'number' || typeof cLng !== 'number') continue;
      if (!isValidResolvedCoordPair(cLat, cLng)) continue;

      const osmType = (tags.amenity || tags.shop || '').toLowerCase();
      const osmCuisine = tags.cuisine || '';
      const { category, cuisineTypes } = inferCategoryAndCuisinesFromSignals({
        primaryType: osmType,
        types: [osmType, ...osmCuisine.split(';').map((s) => s.trim())].filter(Boolean),
        textParts: [rawName, osmCuisine, tags.description],
      });

      const subArea = (tags['addr:suburb'] || tags['addr:neighbourhood'] || '').trim();
      const cityArea = (tags['addr:district'] || tags['addr:city'] || tags['addr:province'] || '').trim();
      const locationArea =
        subArea && cityArea && foldTurkishText(subArea) !== foldTurkishText(cityArea)
          ? `${subArea}, ${cityArea}`.slice(0, 80)
          : defaultArea || cityArea || subArea;

      const street = [tags['addr:street'], tags['addr:housenumber']].filter(Boolean).join(' ').trim();
      const address = [street, locationArea].filter(Boolean).join(', ').slice(0, 140);

      if (qFolded.length >= 2) {
        const haystack = foldTurkishText(
          `${rawName} ${osmCuisine} ${cuisineTypes.join(' ')} ${address} ${OSM_CATEGORY_LABELS_TR[osmType] || ''}`
        );
        if (!qFolded.split(' ').filter(Boolean).every((tok) => haystack.includes(tok))) {
          continue;
        }
      }

      const dedupeKey = `${foldTurkishText(rawName)}|${cLat.toFixed(4)}|${cLng.toFixed(4)}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);

      let promoUrl = '';
      const igTag = tags['contact:instagram'] || tags.instagram || '';
      if (igTag) {
        const cleanIg = igTag.trim();
        promoUrl = /^@?[A-Za-z0-9._]{2,60}$/.test(cleanIg)
          ? `https://www.instagram.com/${cleanIg.replace(/^@/, '')}/`
          : sanitizePublicHttpUrl(cleanIg);
      }
      if (!promoUrl) {
        promoUrl = sanitizePublicHttpUrl(tags['contact:website'] || tags.website || '');
      }

      const phone = normalizePhone(tags['contact:phone'] || tags.phone || tags['contact:mobile'] || '');

      candidates.push({
        placeId: el.type && el.id !== undefined ? `osm:${el.type}:${el.id}` : undefined,
        name: rawName,
        category: category || 'restaurant',
        categoryLabel: OSM_CATEGORY_LABELS_TR[osmType] || undefined,
        address: address || undefined,
        locationArea,
        cuisineTypes,
        mapsUrl: `https://www.google.com/maps/search/?api=1&query=${cLat},${cLng}`,
        promoUrl,
        ...(phone ? { phone } : {}),
        noteSnippet: '',
        lat: cLat,
        lng: cLng,
        distanceMeters: computeServerDistanceMeters(params.lat, params.lng, cLat, cLng),
      });
    }

    candidates.sort((a, b) => (a.distanceMeters ?? 999999) - (b.distanceMeters ?? 999999));
    return { ok: true, candidates: candidates.slice(0, 18) };
  } catch {
    return { ok: false, candidates: [] };
  }
}

export async function handleNearbyPlaces(
  req: UnifiedRequest,
  res: UnifiedResponse,
  actorUid?: string
): Promise<void> {
  const lat = Number(getQueryParam(req, 'lat'));
  const lng = Number(getQueryParam(req, 'lng'));
  const rawRadius = Number(getQueryParam(req, 'radius') || '500');
  const query = getQueryParam(req, 'q').trim().slice(0, 80);

  if (
    !Number.isFinite(lat) ||
    !Number.isFinite(lng) ||
    lat < -90 ||
    lat > 90 ||
    lng < -180 ||
    lng > 180
  ) {
    sendJson(res, 400, { error: 'Geçerli bir koordinat giriniz.' });
    return;
  }

  const radiusMeters = Number.isFinite(rawRadius)
    ? Math.min(Math.max(Math.round(rawRadius), 150), 5000)
    : 500;

  const cacheKey = `${lat.toFixed(4)}:${lng.toFixed(4)}:${radiusMeters}:${foldTurkishText(query)}`;
  const cached = nearbyServerCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    sendCacheableJson(req, res, 200, cached.payload, {
      cacheControl: 'public, max-age=300, s-maxage=900, stale-while-revalidate=3600',
    });
    return;
  }

  const serverMapsKey = process.env.GOOGLE_MAPS_API_KEY?.trim() || '';
  const clientMapsKey = process.env.VITE_GOOGLE_MAPS_API_KEY?.trim() || '';
  const googleMapsApiKey = serverMapsKey || clientMapsKey;
  const usingClientFallbackKey = !serverMapsKey && Boolean(clientMapsKey);
  const callerKey = extractCallerKey(req, actorUid);
  const canTryPaidPlaces =
    Boolean(googleMapsApiKey) &&
    !isZeroGoogleMode() &&
    Date.now() >= googlePlacesCooldownUntil &&
    checkBurstGuard('paid_api', callerKey).allowed;

  if (canTryPaidPlaces) {
    try {
      const placesRes =
        query.length >= 2
          ? await searchPlacesWithGooglePlacesApi({
              apiKey: googleMapsApiKey,
              textQuery: query,
              locationBias: { lat, lng },
              radiusMeters,
              pageSize: 15,
              includeRatings: true,
              skipPhotos: true,
            })
          : await searchNearbyWithGooglePlacesApi({
              apiKey: googleMapsApiKey,
              lat,
              lng,
              radiusMeters,
              maxResultCount: 15,
            });

      if (placesRes.ok) {
        const sorted = [...placesRes.candidates].sort(
          (a, b) => (a.distanceMeters ?? 999999) - (b.distanceMeters ?? 999999)
        );
        const payload = {
          found: sorted.length > 0,
          provider: 'google_places',
          candidates: sorted,
        };
        if (nearbyServerCache.size >= NEARBY_CACHE_MAX_ENTRIES) {
          const oldest = nearbyServerCache.keys().next().value;
          if (oldest !== undefined) nearbyServerCache.delete(oldest);
        }
        nearbyServerCache.set(cacheKey, {
          expiresAt: Date.now() + NEARBY_CACHE_TTL_MS,
          payload,
        });
        sendCacheableJson(req, res, 200, payload, {
          cacheControl: 'public, max-age=300, s-maxage=900, stale-while-revalidate=3600',
        });
        return;
      }

      if (
        !placesRes.quotaExceeded &&
        !(usingClientFallbackKey && placesRes.errorCode === 'api_key_referrer') &&
        (placesRes.status === 429 || placesRes.status === 403)
      ) {
        googlePlacesCooldownUntil =
          Date.now() +
          (placesRes.status === 403
            ? GOOGLE_PLACES_PERMISSION_COOLDOWN_MS
            : GOOGLE_PLACES_COOLDOWN_MS);
      }
    } catch {
      // Fall through to OpenStreetMap Overpass
    }
  }

  const overpassRes = await searchNearbyWithOverpass({
    lat,
    lng,
    radiusMeters,
    query,
  });

  let fallbackCandidates = overpassRes.candidates;
  let fallbackRanOk = overpassRes.ok;

  if (query.length >= 2 && fallbackCandidates.length === 0) {
    const nominatimNamed = await searchPlacesWithNominatim(query, {
      biasLat: lat,
      biasLng: lng,
      expandFoodFallback: true,
    });
    if (nominatimNamed.ok && nominatimNamed.candidates.length > 0) {
      fallbackCandidates = nominatimNamed.candidates;
      fallbackRanOk = true;
    }
  }

  if (fallbackRanOk) {
    const payload = {
      found: fallbackCandidates.length > 0,
      provider: 'openstreetmap',
      candidates: fallbackCandidates,
    };
    if (fallbackCandidates.length > 0) {
      if (nearbyServerCache.size >= NEARBY_CACHE_MAX_ENTRIES) {
        const oldest = nearbyServerCache.keys().next().value;
        if (oldest !== undefined) nearbyServerCache.delete(oldest);
      }
      nearbyServerCache.set(cacheKey, {
        expiresAt: Date.now() + NEARBY_CACHE_TTL_MS,
        payload,
      });
    }
    sendCacheableJson(req, res, 200, payload, {
      cacheControl: 'public, max-age=300, s-maxage=900, stale-while-revalidate=3600',
    });
    return;
  }

  sendJson(res, 200, { found: false, provider: 'openstreetmap', candidates: [] });
}

async function handlePlacesGuard(
  req: UnifiedRequest,
  res: UnifiedResponse,
  actorUid: string
): Promise<void> {
  if (isZeroGoogleMode()) {
    sendJson(res, 200, {
      allowed: false,
      reason: 'zero_google',
      message: 'Google Maps servisleri kapalı (zero-google modu aktif); ücretsiz kaynaklar kullanılıyor.',
    });
    return;
  }

  const callerKey = extractCallerKey(req, actorUid);
  const burstCheck = checkBurstGuard('paid_api', callerKey);
  if (!burstCheck.allowed) {
    if (burstCheck.retryAfterSeconds) {
      res.setHeader('Retry-After', String(burstCheck.retryAfterSeconds));
    }
    sendJson(res, 200, {
      allowed: false,
      reason: burstCheck.reason,
      retryAfterSeconds: burstCheck.retryAfterSeconds,
      message: TEMPORARY_ACCESS_ISSUE_MESSAGE,
    });
    return;
  }

  if (Date.now() < googlePlacesCooldownUntil) {
    sendJson(res, 200, {
      allowed: false,
      reason: 'quota_unavailable',
      message: TEMPORARY_ACCESS_ISSUE_MESSAGE,
    });
    return;
  }

  let kind: 'text' | 'nearby' = 'nearby';
  try {
    const body = await readJsonBody<{ kind?: unknown }>(req);
    if (body.kind === 'text') kind = 'text';
  } catch {
    // default to nearby
  }

  const sku = kind === 'text' ? 'google_places_text' : 'google_places_nearby';
  const quota = await reserveMeteredApiQuota(sku);
  if (!quota.allowed) {
    sendJson(res, 200, {
      allowed: false,
      reason: quota.reason || 'monthly_limit',
      message: quota.message || TEMPORARY_ACCESS_ISSUE_MESSAGE,
    });
    return;
  }

  sendJson(res, 200, { allowed: true });
}

async function requireAuthenticatedResolveActor(
  req: UnifiedRequest,
  res: UnifiedResponse,
  unauthorizedMessage: string
): Promise<string | null> {
  try {
    const actor = await requireVerifiedActor(req);
    return actor.uid;
  } catch (err) {
    const status = err instanceof HttpError ? err.statusCode : 401;
    const message =
      err instanceof HttpError && err.message ? err.message : unauthorizedMessage;
    sendJson(res, status, { error: message });
    return null;
  }
}

export async function handleResolveDispatch(
  req: UnifiedRequest,
  res: UnifiedResponse
): Promise<void> {
  const fn = getQueryParam(req, 'fn').trim().toLowerCase();

  if (fn === 'places-guard') {
    if (req.method !== 'POST') {
      sendJson(res, 405, { error: 'Bu HTTP metodu desteklenmiyor.' });
      return;
    }
    const actorUid = await requireAuthenticatedResolveActor(
      req,
      res,
      'Harita araması için giriş yapmanız gerekiyor.'
    );
    if (!actorUid) return;
    await handlePlacesGuard(req, res, actorUid);
    return;
  }

  if (fn === 'nearby') {
    if (req.method !== 'GET') {
      sendJson(res, 405, { error: 'Bu HTTP metodu desteklenmiyor.' });
      return;
    }
    const actorUid = await requireAuthenticatedResolveActor(
      req,
      res,
      'Yakındaki mekânları aramak için giriş yapmanız gerekiyor.'
    );
    if (!actorUid) return;
    const nearbyBurst = checkBurstGuard('public_resolve', extractCallerKey(req, actorUid));
    if (!nearbyBurst.allowed) {
      if (nearbyBurst.retryAfterSeconds) {
        res.setHeader('Retry-After', String(nearbyBurst.retryAfterSeconds));
      }
      sendJson(res, 429, { error: TEMPORARY_ACCESS_ISSUE_MESSAGE });
      return;
    }
    await handleNearbyPlaces(req, res, actorUid);
    return;
  }

  if (fn === 'autofill') {
    if (req.method !== 'POST') {
      sendJson(res, 405, { error: 'Bu HTTP metodu desteklenmiyor.' });
      return;
    }
    const actorUid = await requireAuthenticatedResolveActor(
      req,
      res,
      'Otomatik mekân araması için giriş yapmanız gerekiyor.'
    );
    if (!actorUid) return;
    const autofillBurst = checkBurstGuard('public_resolve', extractCallerKey(req, actorUid));
    if (!autofillBurst.allowed) {
      if (autofillBurst.retryAfterSeconds) {
        res.setHeader('Retry-After', String(autofillBurst.retryAfterSeconds));
      }
      sendJson(res, 429, { error: TEMPORARY_ACCESS_ISSUE_MESSAGE });
      return;
    }
    await handleAutofillPlace(req, res, actorUid);
    return;
  }

  if (fn === 'place-photo') {
    if (req.method !== 'POST') {
      sendJson(res, 405, { error: 'Bu HTTP metodu desteklenmiyor.' });
      return;
    }
    await handleResolvePlacePhoto(req, res);
    return;
  }

  // Gentle burst protection for remaining public /api/resolve handlers (maps/social/geocode).
  const callerKey = extractCallerKey(req);
  const publicBurst = checkBurstGuard('public_resolve', callerKey);
  if (!publicBurst.allowed) {
    if (publicBurst.retryAfterSeconds) {
      res.setHeader('Retry-After', String(publicBurst.retryAfterSeconds));
    }
    sendJson(res, 429, { error: TEMPORARY_ACCESS_ISSUE_MESSAGE });
    return;
  }

  if (fn === 'maps') {
    if (req.method !== 'GET') {
      sendJson(res, 405, { error: 'Bu HTTP metodu desteklenmiyor.' });
      return;
    }
    await handleResolveMapsLink(req, res);
    return;
  }
  if (fn === 'social') {
    if (req.method !== 'GET') {
      sendJson(res, 405, { error: 'Bu HTTP metodu desteklenmiyor.' });
      return;
    }
    await handleResolveSocialLink(req, res);
    return;
  }
  if (fn === 'geocode') {
    if (req.method !== 'GET') {
      sendJson(res, 405, { error: 'Bu HTTP metodu desteklenmiyor.' });
      return;
    }
    await handleReverseGeocode(req, res);
    return;
  }
  sendJson(res, 400, { error: 'Geçersiz çözümleme işlemi.' });
}

async function handleResolvePlacePhoto(
  req: UnifiedRequest,
  res: UnifiedResponse
): Promise<void> {
  let actorUid = '';
  try {
    const actor = await requireVerifiedActor(req);
    actorUid = actor.uid;
  } catch {
    sendJson(res, 401, { error: 'Alternatif fotoğraf yüklemek için giriş yapmanız gerekiyor.' });
    return;
  }

  const callerKey = extractCallerKey(req, actorUid);
  const burst = checkBurstGuard('paid_api', callerKey);
  if (!burst.allowed) {
    if (burst.retryAfterSeconds) {
      res.setHeader('Retry-After', String(burst.retryAfterSeconds));
    }
    sendJson(res, 429, { error: TEMPORARY_ACCESS_ISSUE_MESSAGE });
    return;
  }

  const body = await readJsonBody<{ photoName?: string }>(req);
  const photoName = typeof body?.photoName === 'string' ? body.photoName.trim() : '';
  if (!photoName || !VALID_GOOGLE_PHOTO_NAME_RE.test(photoName)) {
    sendJson(res, 400, { error: 'Geçersiz fotoğraf kimliği.' });
    return;
  }

  const googleMapsApiKey =
    process.env.GOOGLE_MAPS_API_KEY?.trim() || process.env.VITE_GOOGLE_MAPS_API_KEY?.trim() || '';
  if (!googleMapsApiKey) {
    sendJson(res, 503, { error: 'Google Places fotoğraf servisi yapılandırılmamış.' });
    return;
  }

  const result = await fetchGooglePlacePhotoWithQuota(photoName, googleMapsApiKey);
  if (!result.dataUrl) {
    sendJson(res, result.status || 422, {
      error: result.error || TEMPORARY_ACCESS_ISSUE_MESSAGE,
      ...(typeof result.quotaUsed === 'number' ? { quotaUsed: result.quotaUsed } : {}),
      ...(typeof result.quotaLimit === 'number' ? { quotaLimit: result.quotaLimit } : {}),
      ...(typeof result.quotaRemaining === 'number' ? { quotaRemaining: result.quotaRemaining } : {}),
      ...(typeof result.dailyUsed === 'number' ? { dailyUsed: result.dailyUsed } : {}),
      ...(typeof result.dailyLimit === 'number' ? { dailyLimit: result.dailyLimit } : {}),
      ...(typeof result.dailyRemaining === 'number' ? { dailyRemaining: result.dailyRemaining } : {}),
      ...(result.quotaDenied ? { quotaDenied: true } : {}),
      ...(result.zeroGoogle ? { zeroGoogle: true } : {}),
    });
    return;
  }

  sendJson(res, 200, {
    photoDataUrl: result.dataUrl,
    ...(typeof result.quotaUsed === 'number' ? { quotaUsed: result.quotaUsed } : {}),
    ...(typeof result.quotaLimit === 'number' ? { quotaLimit: result.quotaLimit } : {}),
    ...(typeof result.quotaRemaining === 'number' ? { quotaRemaining: result.quotaRemaining } : {}),
    ...(typeof result.dailyUsed === 'number' ? { dailyUsed: result.dailyUsed } : {}),
    ...(typeof result.dailyLimit === 'number' ? { dailyLimit: result.dailyLimit } : {}),
    ...(typeof result.dailyRemaining === 'number' ? { dailyRemaining: result.dailyRemaining } : {}),
  });
}

export type PhoneLookupSource = 'google_places' | 'google_maps' | 'osm' | 'none';

export interface PlacePhoneLookupResult {
  phone: string;
  source: PhoneLookupSource;
  matchedName?: string;
  matchedArea?: string;
  error?: string;
  errorCode?: GooglePlacesErrorCode;
  errorStatus?: number;
}

function isPhoneLookupCandidateMatch(params: {
  candidate: AutoFillPlaceCandidate;
  expectedName: string;
  expectedArea: string;
  hasCoords: boolean;
}): boolean {
  const { candidate, expectedName, expectedArea, hasCoords } = params;
  if (typeof candidate.lat !== 'number' || typeof candidate.lng !== 'number') return false;
  if (!isValidResolvedCoordPair(candidate.lat, candidate.lng)) return false;
  if (isKnownBogusGoogleCenter(candidate.lat, candidate.lng)) return false;

  const allowForeign = hasExplicitForeignLocationHint(`${expectedName} ${expectedArea}`);
  if (!allowForeign && !isWithinTurkeyBounds(candidate.lat, candidate.lng)) {
    return false;
  }

  const candidateNameFolded = foldTurkishText(`${candidate.name} ${candidate.address || ''}`);
  const nameTokens = extractSignificantTokens(expectedName);
  if (nameTokens.length > 0 && !nameTokens.some((token) => candidateNameFolded.includes(token))) {
    return false;
  }

  // If the stored place has valid coordinates and Google returned a close match,
  // don't reject it just because Google omits neighborhood names like Çamdibi/Mersinli.
  if (hasCoords && typeof candidate.distanceMeters === 'number' && candidate.distanceMeters <= 450) {
    return true;
  }

  return isReasonableTextFallbackMatch({ candidate, expectedName, expectedArea });
}

async function lookupPhoneWithOverpass(params: {
  lat: number;
  lng: number;
  expectedName: string;
}): Promise<{ phone: string; matchedName: string; matchedArea: string } | null> {
  const nameTokens = extractSignificantTokens(params.expectedName);
  if (nameTokens.length === 0) return null;

  const latStr = params.lat.toFixed(6);
  const lngStr = params.lng.toFixed(6);
  const query = `[out:json][timeout:4];(node(around:220,${latStr},${lngStr})[name];way(around:220,${latStr},${lngStr})[name];);out center tags 40;`;

  try {
    const response = await fetch('https://overpass-api.de/api/interpreter', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'User-Agent': 'Gurmelog/1.0',
        Accept: 'application/json',
      },
      body: `data=${encodeURIComponent(query)}`,
      signal: AbortSignal.timeout(4000),
    });
    if (!response.ok) return null;

    const payload = (await response.json()) as {
      elements?: Array<{
        lat?: number;
        lon?: number;
        center?: { lat?: number; lon?: number };
        tags?: Record<string, string | undefined>;
      }>;
    };
    const elements = Array.isArray(payload.elements) ? payload.elements : [];
    const expectedFolded = foldTurkishText(params.expectedName);

    let best: {
      phone: string;
      matchedName: string;
      matchedArea: string;
      score: number;
      distance: number;
    } | null = null;

    for (const el of elements) {
      const tags = el.tags;
      if (!tags) continue;
      const rawPhone =
        tags['contact:phone'] || tags.phone || tags['contact:mobile'] || tags['phone:TR'] || '';
      const cleanPhone = normalizePhone(rawPhone);
      if (!cleanPhone) continue;

      const elName = (tags['name:tr'] || tags.name || '').trim();
      if (!elName) continue;
      const elNameFolded = foldTurkishText(elName);

      const matchedTokenCount = nameTokens.filter((token) => elNameFolded.includes(token)).length;
      if (matchedTokenCount === 0) continue;

      const elLat = typeof el.lat === 'number' ? el.lat : el.center?.lat;
      const elLng = typeof el.lon === 'number' ? el.lon : el.center?.lon;
      const distance =
        typeof elLat === 'number' && typeof elLng === 'number'
          ? computeServerDistanceMeters(params.lat, params.lng, elLat, elLng)
          : 9999;

      const exactBonus = elNameFolded === expectedFolded ? 10 : 0;
      const score = exactBonus + matchedTokenCount * 3 - Math.min(distance, 250) / 100;

      if (!best || score > best.score) {
        best = {
          phone: cleanPhone,
          matchedName: elName.slice(0, 100),
          matchedArea: [tags['addr:suburb'], tags['addr:district'], tags['addr:city']]
            .filter(Boolean)
            .join(', ')
            .slice(0, 100),
          score,
          distance,
        };
      }
    }

    if (!best) return null;
    return {
      phone: best.phone,
      matchedName: best.matchedName,
      matchedArea: best.matchedArea,
    };
  } catch {
    return null;
  }
}

export async function lookupPhoneForPlaceRecord(input: {
  name: string;
  locationArea?: string;
  lat?: number | null;
  lng?: number | null;
  mapsUrl?: string;
  skipGooglePlaces?: boolean;
}): Promise<PlacePhoneLookupResult> {
  const cleanName = input.name.trim().slice(0, 120);
  const cleanArea = (input.locationArea || '').trim().slice(0, 100);
  const hasCoords =
    typeof input.lat === 'number' &&
    typeof input.lng === 'number' &&
    isValidResolvedCoordPair(input.lat, input.lng) &&
    !isKnownBogusGoogleCenter(input.lat, input.lng);

  if (!cleanName && !input.mapsUrl) {
    return { phone: '', source: 'none' };
  }

  let diagnosticError = '';
  let diagnosticErrorCode: GooglePlacesErrorCode | undefined;
  let diagnosticErrorStatus: number | undefined;

  // 1) Google Places API (New) — skipped when user chooses billing-free mode
  const serverMapsKey = process.env.GOOGLE_MAPS_API_KEY?.trim() || '';
  const clientMapsKey = process.env.VITE_GOOGLE_MAPS_API_KEY?.trim() || '';
  const googleMapsApiKey = serverMapsKey || clientMapsKey;
  const usingClientFallbackKey = !serverMapsKey && Boolean(clientMapsKey);

  if (!input.skipGooglePlaces && !isZeroGoogleMode() && googleMapsApiKey && cleanName) {
    if (Date.now() < googlePlacesCooldownUntil) {
      diagnosticError = TEMPORARY_ACCESS_ISSUE_MESSAGE;
      diagnosticErrorCode = 'rate_limit';
      diagnosticErrorStatus = 429;
    } else {
      try {
        const textQuery = [cleanName, cleanArea].filter(Boolean).join(' ');
        const placesLookup = await searchPlacesWithGooglePlacesApi({
          apiKey: googleMapsApiKey,
          textQuery,
          locationBias: hasCoords ? { lat: input.lat as number, lng: input.lng as number } : undefined,
          pageSize: 6,
          skipPhotos: true,
        });
        if (placesLookup.ok && placesLookup.candidates.length > 0) {
          const matching = placesLookup.candidates
            .filter(
              (cand) =>
                Boolean(cand.phone) &&
                isPhoneLookupCandidateMatch({
                  candidate: cand,
                  expectedName: cleanName,
                  expectedArea: cleanArea,
                  hasCoords,
                })
            )
            .sort((a, b) => {
              const distA = typeof a.distanceMeters === 'number' ? a.distanceMeters : Number.MAX_SAFE_INTEGER;
              const distB = typeof b.distanceMeters === 'number' ? b.distanceMeters : Number.MAX_SAFE_INTEGER;
              return distA - distB;
            });

          const matched = matching[0];
          if (matched?.phone) {
            return {
              phone: normalizePhone(matched.phone),
              source: 'google_places',
              matchedName: matched.name,
              matchedArea: matched.locationArea || matched.address,
            };
          }
        } else if (!placesLookup.ok) {
          if (
            !placesLookup.quotaExceeded &&
            (placesLookup.status === 429 || placesLookup.status === 403)
          ) {
            googlePlacesCooldownUntil =
              Date.now() +
              (placesLookup.status === 403
                ? GOOGLE_PLACES_PERMISSION_COOLDOWN_MS
                : GOOGLE_PLACES_COOLDOWN_MS);
          }
          diagnosticErrorCode = placesLookup.errorCode || (placesLookup.quotaExceeded ? 'quota' : 'other');
          diagnosticErrorStatus = placesLookup.status;
          let msg = placesLookup.errorMessage || `Google Places hatası (${placesLookup.status}).`;
          if (
            usingClientFallbackKey &&
            (diagnosticErrorCode === 'api_key_referrer' ||
              diagnosticErrorCode === 'api_key_restriction' ||
              diagnosticErrorCode === 'billing' ||
              diagnosticErrorCode === 'api_disabled')
          ) {
            msg = `${msg} (Not: Sunucuda GOOGLE_MAPS_API_KEY tanımlı olmadığı için VITE_GOOGLE_MAPS_API_KEY kullanıldı.)`;
          }
          diagnosticError = msg.slice(0, 320);
        }
      } catch (err) {
        diagnosticErrorCode = 'other';
        diagnosticError = (
          err instanceof Error ? `Google Places isteği başarısız: ${err.message}` : 'Google Places isteği başarısız.'
        ).slice(0, 220);
      }
    }
  }

  // 2) Google Maps URL HTML extraction fallback (free, follows safe redirect hops only)
  const initialMapsUrl = input.mapsUrl ? isAllowedGoogleMapsUrl(input.mapsUrl.trim()) : null;
  if (initialMapsUrl) {
    try {
      let currentUrl = initialMapsUrl.toString();
      let finalHtml = '';
      for (let hop = 0; hop < 4; hop += 1) {
        const response = await fetch(currentUrl, {
          method: 'GET',
          redirect: 'manual',
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
            Cookie: 'CONSENT=YES+cb; SOCS=CAESHAgBEhJnd3NfMjAyNDAyMjEtMF9SQzIaAmVuIAEaBgiA_LquBg',
            Accept: 'text/html,application/xhtml+xml',
            'Accept-Language': 'tr-TR,tr;q=0.9,en;q=0.8',
          },
          signal: AbortSignal.timeout(3500),
        });
        const location = response.headers.get('location');
        if (response.status >= 300 && response.status < 400 && location) {
          const nextAbsolute = new URL(location, currentUrl).toString();
          const allowedHop = isAllowedMapsRedirectHopUrl(nextAbsolute);
          if (!allowedHop) break;
          const unwrapped = parseDetailsFromUrl(allowedHop.toString());
          currentUrl = unwrapped.unwrappedUrl || allowedHop.toString();
          continue;
        }
        if (response.ok) {
          finalHtml = (await response.text()).slice(0, 350000);
        }
        break;
      }
      if (finalHtml) {
        const htmlPhone = extractPhoneFromGoogleHtml(finalHtml);
        if (htmlPhone) {
          return {
            phone: htmlPhone,
            source: 'google_maps',
            matchedName: cleanName,
            matchedArea: cleanArea,
          };
        }
      }
    } catch {
      // Fall through to OSM fallback
    }
  }

  // 3) Free OpenStreetMap Overpass coordinate lookup (no API key, no billing)
  if (hasCoords && cleanName && !hasExplicitForeignLocationHint(`${cleanName} ${cleanArea}`)) {
    const overpassMatch = await lookupPhoneWithOverpass({
      lat: input.lat as number,
      lng: input.lng as number,
      expectedName: cleanName,
    });
    if (overpassMatch?.phone) {
      return {
        phone: overpassMatch.phone,
        source: 'osm',
        matchedName: overpassMatch.matchedName,
        matchedArea: overpassMatch.matchedArea || cleanArea,
      };
    }
  }

  // 4) Free OpenStreetMap Nominatim fallback (Turkey only, strict name/area match)
  if (cleanName && !hasExplicitForeignLocationHint(`${cleanName} ${cleanArea}`)) {
    try {
      const osmQuery = [cleanName, cleanArea].filter(Boolean).join(' ');
      const osmResult = await searchPlacesWithNominatim(osmQuery);
      if (osmResult.ok && osmResult.candidates.length > 0) {
        const matched = osmResult.candidates.find(
          (cand) =>
            Boolean(cand.phone) &&
            isPhoneLookupCandidateMatch({
              candidate: cand,
              expectedName: cleanName,
              expectedArea: cleanArea,
              hasCoords,
            })
        );
        if (matched?.phone) {
          return {
            phone: normalizePhone(matched.phone),
            source: 'osm',
            matchedName: matched.name,
            matchedArea: matched.locationArea || matched.address,
          };
        }
      }
    } catch {
      // Return not found
    }
  }

  return {
    phone: '',
    source: 'none',
    ...(diagnosticError ? { error: diagnosticError } : {}),
    ...(diagnosticErrorCode ? { errorCode: diagnosticErrorCode } : {}),
    ...(typeof diagnosticErrorStatus === 'number' ? { errorStatus: diagnosticErrorStatus } : {}),
  };
}


