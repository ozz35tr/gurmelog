import { getCategoryLabel, type PlaceItem } from '../types/place';

export type SharePlaceResult = 'shared' | 'copied' | 'cancelled' | 'unsupported';

export function buildPlaceShareUrl(placeId: string): string {
  if (typeof window === 'undefined') return '';
  const url = new URL(window.location.href);
  url.search = '';
  url.hash = '';
  url.searchParams.set('place', placeId);
  return url.toString();
}

export function buildPlaceShareText(place: PlaceItem): string {
  const isCatalog = place.visitStatus === 'catalog' && place.reviewCount === 0;
  const isWishlist = place.visitStatus === 'wishlist' && place.reviewCount === 0;
  const headerParts = [getCategoryLabel(place.category)];
  if (place.locationArea) {
    headerParts.push(place.locationArea);
  }

  const lines: string[] = [`📍 ${place.name} (${headerParts.join(' · ')})`];

  if (isCatalog) {
    lines.push('🧭 Keşfet Kaydı · Henüz puanlanmadı');
  } else if (isWishlist) {
    lines.push('🔖 Gitmek İstiyorum Listesi');
  } else {
    const ratingLine = `⭐ Puan: ${place.avgRating.toFixed(1)}/5 (${place.reviewCount} değerlendirme)`;
    const priceSuffix =
      (place.priceRatingCount ?? 0) > 0 && typeof place.avgPriceRating === 'number'
        ? ` · Fiyat: ${place.avgPriceRating.toFixed(1)}/5`
        : '';
    lines.push(`${ratingLine}${priceSuffix}`);
  }

  if (place.cuisineType) {
    lines.push(`🍽️ ${place.cuisineType}`);
  }

  const trimmedComment = (place.latestComment || '').trim();
  if (trimmedComment) {
    const snippet =
      trimmedComment.length > 220 ? `${trimmedComment.slice(0, 217)}...` : trimmedComment;
    lines.push(`💬 "${snippet}"`);
  }

  const trimmedExtra = (place.extraInfo || '').trim();
  if (trimmedExtra) {
    const extraSnippet =
      trimmedExtra.length > 180 ? `${trimmedExtra.slice(0, 177)}...` : trimmedExtra;
    lines.push(`ℹ️ Ek Bilgi: ${extraSnippet}`);
  }

  if (place.mapsUrl && /^https?:\/\//i.test(place.mapsUrl)) {
    lines.push(`🗺️ Harita: ${place.mapsUrl}`);
  }

  const promoUrls = Array.from(
    new Set(
      (place.promoLinks && place.promoLinks.length > 0
        ? place.promoLinks.map((item) => item.url)
        : place.promoUrl
          ? [place.promoUrl]
          : []
      ).filter((u) => Boolean(u && /^https?:\/\//i.test(u)))
    )
  );
  for (const url of promoUrls) {
    lines.push(`🔗 Bağlantı: ${url}`);
  }

  return lines.join('\n');
}

export async function sharePlaceDetails(place: PlaceItem): Promise<SharePlaceResult> {
  const title = `${place.name} — Gurme Log`;
  const text = buildPlaceShareText(place);
  const url = buildPlaceShareUrl(place.id);

  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    const shareData: ShareData = {
      title,
      text,
      ...(url ? { url } : {}),
    };

    try {
      if (typeof navigator.canShare !== 'function' || navigator.canShare(shareData)) {
        await navigator.share(shareData);
        return 'shared';
      }
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        return 'cancelled';
      }
      // Fall through to clipboard fallback if Web Share is blocked (e.g. iframe / desktop permissions)
    }
  }

  const clipboardText = url ? `${text}\n📲 Detay: ${url}` : text;
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(clipboardText);
      return 'copied';
    } catch {
      return 'unsupported';
    }
  }

  return 'unsupported';
}
