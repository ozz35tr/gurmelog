import {
  extractAllUrlsFromText,
  extractPromoLinkInput,
  extractSharedMapsInput,
  getPromoPlatformKind,
  isAllowedGoogleMapsHost,
  toTurkishTitleCase,
} from './mapsLink';
import { STORAGE_LIMITS } from '../types/place';

export interface SharedPlacePrefill {
  promoInput?: string;
  mapsInput?: string;
  nameHint?: string;
  noteHint?: string;
  source: 'share_target' | 'url_param' | 'clipboard';
}

const SHARE_QUERY_KEYS = [
  'share_url',
  'share_text',
  'share_title',
  'url',
  'text',
  'title',
] as const;

function isMapsUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return isAllowedGoogleMapsHost(parsed.hostname);
  } catch {
    return false;
  }
}

function isGenericShareBoilerplate(text: string): boolean {
  const clean = text.trim();
  if (!clean) return true;
  if (/^https?:\/\//i.test(clean)) return true;
  if (clean.length > 90) return true;
  if (clean.includes('#')) return true;
  return (
    /^(instagram|google maps|google haritalar|youtube|tiktok|facebook|x|share|paylaş)$/i.test(
      clean
    ) ||
    /(check out this|watch this reel|see instagram photos|login\s*[•·-]\s*instagram|instagram'da|on instagram)/i.test(
      clean
    )
  );
}

function cleanNameHint(raw: string): string {
  const withoutUrls = raw.replace(/https?:\/\/[^\s]+/gi, ' ').replace(/\s+/g, ' ').trim();
  if (!withoutUrls || withoutUrls.length < 2 || isGenericShareBoilerplate(withoutUrls)) {
    return '';
  }
  return toTurkishTitleCase(withoutUrls).slice(0, STORAGE_LIMITS.NAME_MAX);
}

export function extractCleanNoteFromClipboardText(rawText: string): string {
  let clean = (rawText || '')
    .replace(/https?:\/\/[^\s]+/gi, ' ')
    .replace(/(?:www\.)?(?:instagram\.com|instagr\.am|maps\.app\.goo\.gl|goo\.gl|share\.google)\/[^\s]+/gi, ' ')
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  if (!clean) return '';
  if (
    /\d+\s*(followers|following|posts|takipçi|takip|gönderi)/i.test(clean) &&
    /see instagram photos/i.test(clean)
  ) {
    return '';
  }

  const likesPrefixMatch = clean.match(
    /^[\d.,KMkm]+\s+likes?,\s+[\d.,KMkm]+\s+comments?\s+-\s+[^:]{1,80}:\s*[""']?([\s\S]+?)[""']?$/i
  );
  if (likesPrefixMatch?.[1]) {
    clean = likesPrefixMatch[1].trim();
  }

  if (
    /^(instagram|google maps|google haritalar|youtube|tiktok|facebook|check out this|watch this reel)$/i.test(
      clean
    )
  ) {
    return '';
  }

  return clean.slice(0, STORAGE_LIMITS.COMMENT_MAX);
}

export function parseSharedPlacePayload(input: {
  title?: string | null;
  text?: string | null;
  url?: string | null;
  source: SharedPlacePrefill['source'];
}): SharedPlacePrefill | null {
  const rawTitle = (input.title || '').trim();
  const rawText = (input.text || '').trim();
  const rawUrl = (input.url || '').trim();
  const combined = [rawUrl, rawText, rawTitle].filter(Boolean).join('\n').trim();

  if (!combined) return null;

  // 1. Check for Google Maps URL in url / text / title
  let mapsInput = '';
  let mapsLabel = '';
  for (const part of [rawUrl, rawText, rawTitle]) {
    if (!part) continue;
    const extracted = extractSharedMapsInput(part);
    if (extracted.url) {
      mapsInput = extracted.url;
      if (extracted.sharedLabel && !mapsLabel) {
        mapsLabel = extracted.sharedLabel;
      }
      break;
    }
  }

  // 2. Collect all non-Maps URLs (prioritizing Instagram, then TikTok/YouTube/Facebook/web)
  const urls = extractAllUrlsFromText(combined).filter((u) => !isMapsUrl(u));
  if (urls.length === 0 && rawUrl) {
    const single = extractPromoLinkInput(rawUrl);
    if (single.url && !isMapsUrl(single.url)) {
      urls.push(single.url);
    }
  }

  let promoInput = '';
  if (urls.length > 0) {
    const instagramFirst = urls.find((u) => getPromoPlatformKind(u) === 'instagram');
    promoInput = instagramFirst || urls[0];
  }

  // 3. Extract optional name hint ONLY from Maps shared label or explicit clean title
  let nameHint = '';
  if (mapsLabel) {
    nameHint = cleanNameHint(mapsLabel);
  }
  if (!nameHint && rawTitle) {
    nameHint = cleanNameHint(rawTitle);
  }
  if (!nameHint && !promoInput && !mapsInput && input.source !== 'clipboard' && rawText) {
    nameHint = cleanNameHint(rawText);
  }

  const hasInstagramLink =
    (promoInput ? getPromoPlatformKind(promoInput) === 'instagram' : false) ||
    urls.some((u) => getPromoPlatformKind(u) === 'instagram');

  // 4. Extract descriptive note hint (for optional note section only; never from Instagram links)
  let noteHint = '';
  if (rawText && !hasInstagramLink) {
    let candidateNote = extractCleanNoteFromClipboardText(rawText);
    if (
      candidateNote &&
      nameHint &&
      candidateNote.toLocaleLowerCase('tr') === nameHint.toLocaleLowerCase('tr')
    ) {
      candidateNote = '';
    }
    if (candidateNote && candidateNote.length >= 4) {
      noteHint = candidateNote;
    }
  }

  if (!promoInput && !mapsInput && !nameHint && !noteHint) {
    return null;
  }

  return {
    ...(promoInput ? { promoInput } : {}),
    ...(mapsInput ? { mapsInput } : {}),
    ...(nameHint ? { nameHint } : {}),
    ...(noteHint ? { noteHint } : {}),
    source: input.source,
  };
}

export function readSharedPayloadFromLocation(search: string): SharedPlacePrefill | null {
  if (!search) return null;
  const params = new URLSearchParams(search);
  const shareUrl = params.get('share_url');
  const shareText = params.get('share_text');
  const shareTitle = params.get('share_title');
  const fallbackUrl = params.get('url');
  const fallbackText = params.get('text');
  const fallbackTitle = params.get('title');

  const hasShareTargetParams = Boolean(shareUrl || shareText || shareTitle);
  const hasAliasParams = Boolean(fallbackUrl || fallbackText || fallbackTitle);

  if (!hasShareTargetParams && !hasAliasParams) {
    return null;
  }

  return parseSharedPlacePayload({
    url: shareUrl || fallbackUrl,
    text: shareText || fallbackText,
    title: shareTitle || fallbackTitle,
    source: hasShareTargetParams ? 'share_target' : 'url_param',
  });
}

export function stripShareQueryParamsFromWindowUrl(): void {
  if (typeof window === 'undefined') return;
  const url = new URL(window.location.href);
  let changed = false;
  for (const key of SHARE_QUERY_KEYS) {
    if (url.searchParams.has(key)) {
      url.searchParams.delete(key);
      changed = true;
    }
  }
  if (changed) {
    window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
  }
}

export function extractLinkPrefillFromClipboardText(rawText: string): SharedPlacePrefill | null {
  const trimmed = rawText.trim();
  if (!trimmed) return null;
  const parsed = parseSharedPlacePayload({
    text: trimmed,
    source: 'clipboard',
  });
  if (!parsed || (!parsed.promoInput && !parsed.mapsInput)) {
    return null;
  }
  return parsed;
}

export interface UnifiedPlaceInputClassification {
  kind: 'empty' | 'maps' | 'social' | 'both' | 'name' | 'invalid_url';
  mapsInput?: string;
  promoInput?: string;
  promoPlatform?: string | null;
  nameHint?: string;
  noteHint?: string;
}

const BARE_WEB_URL_REGEX =
  /^[a-z0-9.-]+\.(?:com|net|org|tr|io|co|cafe|bar|restaurant|istanbul|info|biz|me|shop|store)(?:\.[a-z]{2,3})?(?:\/[^\s]*)?$/i;

export function classifyUnifiedPlaceInput(rawText: string): UnifiedPlaceInputClassification {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { kind: 'empty' };
  }

  const parsed = parseSharedPlacePayload({
    text: trimmed,
    source: 'clipboard',
  });

  let mapsInput = parsed?.mapsInput || '';
  let promoInput = parsed?.promoInput || '';
  const nameHint = parsed?.nameHint || '';
  const noteHint = parsed?.noteHint || '';

  if (!mapsInput) {
    const directMaps = extractSharedMapsInput(trimmed);
    if (directMaps.url) {
      mapsInput = directMaps.url;
    }
  }

  if (!promoInput && !mapsInput && !/\s/.test(trimmed) && BARE_WEB_URL_REGEX.test(trimmed)) {
    const barePromo = extractPromoLinkInput(trimmed);
    if (barePromo.url && !isMapsUrl(barePromo.url)) {
      promoInput = barePromo.url;
    }
  }

  if (mapsInput && promoInput) {
    return {
      kind: 'both',
      mapsInput,
      promoInput,
      promoPlatform: extractPromoLinkInput(promoInput).platform,
      ...(nameHint ? { nameHint } : {}),
      ...(noteHint ? { noteHint } : {}),
    };
  }

  if (mapsInput) {
    return {
      kind: 'maps',
      mapsInput,
      ...(nameHint ? { nameHint } : {}),
      ...(noteHint ? { noteHint } : {}),
    };
  }

  if (promoInput) {
    return {
      kind: 'social',
      promoInput,
      promoPlatform: extractPromoLinkInput(promoInput).platform,
      ...(nameHint ? { nameHint } : {}),
      ...(noteHint ? { noteHint } : {}),
    };
  }

  if (/^(?:https?:\/\/|www\.)/i.test(trimmed)) {
    return { kind: 'invalid_url' };
  }

  return {
    kind: 'name',
    nameHint: trimmed,
  };
}
