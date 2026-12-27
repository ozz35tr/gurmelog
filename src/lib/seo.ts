import { getCategoryLabel, type PlaceItem } from '../types/place';

const CANONICAL_ORIGIN = 'https://www.gurmelog.com';
const DEFAULT_TITLE = 'Gurme Log — Lezzet & Mekan Rehberim';
const DEFAULT_DESCRIPTION =
  'Gidilen ve gidilecek restoran, esnaf lokantası ve kafeleri ürün çeşidi, bölge ve konumlarıyla kaydedip puanlayabileceğiniz mobil PWA rehber.';
const DEFAULT_OG_IMAGE = `${CANONICAL_ORIGIN}/og-image.png`;
const DYNAMIC_JSON_LD_ID = 'gurme-dynamic-place-jsonld';

const NOINDEX_ROUTE_PREFIXES = [
  '/admin',
  '/account',
  '/profile',
  '/settings',
  '/wishlist',
  '/favorites',
  '/drafts',
  '/login',
  '/auth',
];

export function isNoIndexPathname(pathname: string): boolean {
  const normalized = (pathname || '/').toLowerCase().replace(/\/+$/, '') || '/';
  return NOINDEX_ROUTE_PREFIXES.some(
    (prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`)
  );
}

function setMetaByName(name: string, content: string): void {
  let el = document.querySelector<HTMLMetaElement>(`meta[name="${name}"]`);
  if (!el) {
    el = document.createElement('meta');
    el.setAttribute('name', name);
    document.head.appendChild(el);
  }
  el.setAttribute('content', content);
}

function setMetaByProperty(property: string, content: string): void {
  let el = document.querySelector<HTMLMetaElement>(`meta[property="${property}"]`);
  if (!el) {
    el = document.createElement('meta');
    el.setAttribute('property', property);
    document.head.appendChild(el);
  }
  el.setAttribute('content', content);
}

function setCanonicalLink(href: string): void {
  let el = document.querySelector<HTMLLinkElement>('link[rel="canonical"]');
  if (!el) {
    el = document.createElement('link');
    el.setAttribute('rel', 'canonical');
    document.head.appendChild(el);
  }
  el.setAttribute('href', href);
}

function mapCategoryToSchemaType(category: string | undefined): string {
  const lower = (category || '').toLowerCase();
  if (lower.includes('kafe') || lower.includes('cafe') || lower.includes('kahve')) {
    return 'CafeOrCoffeeShop';
  }
  if (lower.includes('firin') || lower.includes('fırın') || lower.includes('pastane') || lower.includes('tatli') || lower.includes('tatlı')) {
    return 'Bakery';
  }
  if (lower.includes('bar') || lower.includes('pub') || lower.includes('meyhane')) {
    return 'BarOrPub';
  }
  if (lower.includes('restoran') || lower.includes('lokanta') || lower.includes('kebap') || lower.includes('burger') || lower.includes('pizza') || lower.includes('balık') || lower.includes('balik') || lower.includes('esnaf')) {
    return 'Restaurant';
  }
  return 'LocalBusiness';
}

function buildPlaceCanonicalUrl(placeId: string): string {
  return `${CANONICAL_ORIGIN}/?place=${encodeURIComponent(placeId)}`;
}

function resolvePlaceOgImage(place: PlaceItem): string {
  const url = typeof place.coverImage === 'string' ? place.coverImage.trim() : '';
  if (url && /^https:\/\//i.test(url)) {
    return url;
  }
  return DEFAULT_OG_IMAGE;
}

function buildPlaceDescription(place: PlaceItem): string {
  const parts: string[] = [];
  const label = getCategoryLabel(place.category);
  if (label) parts.push(label);
  if (place.locationArea) parts.push(place.locationArea);
  if (place.cuisineType) parts.push(place.cuisineType);
  const header = parts.length > 0 ? `${place.name} (${parts.join(' · ')})` : place.name;

  if (place.reviewCount > 0 && place.avgRating > 0) {
    const snippet = (place.latestComment || '').trim().slice(0, 80);
    return snippet
      ? `${header} — ${place.avgRating.toFixed(1)}/5 (${place.reviewCount} yorum). "${snippet}"`.slice(0, 160)
      : `${header} — Gurme Log üzerinde ${place.avgRating.toFixed(1)}/5 puan (${place.reviewCount} değerlendirme).`.slice(0, 160);
  }
  return `${header} — Gurme Log lezzet ve mekân rehberindeki detayları, konumu ve notları inceleyin.`.slice(0, 160);
}

function updatePlaceJsonLd(place: PlaceItem | null): void {
  const existing = document.getElementById(DYNAMIC_JSON_LD_ID);
  if (!place) {
    existing?.remove();
    return;
  }

  const schema: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': mapCategoryToSchemaType(place.category),
    name: place.name,
    url: buildPlaceCanonicalUrl(place.id),
    image: resolvePlaceOgImage(place),
    inLanguage: 'tr',
  };

  if (place.cuisineType) {
    schema.servesCuisine = place.cuisineType;
  }

  if (place.phone) {
    schema.telephone = place.phone;
  }

  if (place.locationArea) {
    schema.address = {
      '@type': 'PostalAddress',
      addressLocality: place.locationArea,
      addressCountry: 'TR',
    };
  }

  if (
    typeof place.lat === 'number' &&
    typeof place.lng === 'number' &&
    Number.isFinite(place.lat) &&
    Number.isFinite(place.lng)
  ) {
    schema.geo = {
      '@type': 'GeoCoordinates',
      latitude: place.lat,
      longitude: place.lng,
    };
  }

  if (place.mapsUrl && /^https?:\/\//i.test(place.mapsUrl)) {
    schema.hasMap = place.mapsUrl;
  }

  if (place.reviewCount > 0 && place.avgRating > 0) {
    schema.aggregateRating = {
      '@type': 'AggregateRating',
      ratingValue: Number(place.avgRating.toFixed(1)),
      reviewCount: place.reviewCount,
      bestRating: 5,
      worstRating: 1,
    };
  }

  let script = existing as HTMLScriptElement | null;
  if (!script) {
    script = document.createElement('script');
    script.id = DYNAMIC_JSON_LD_ID;
    script.type = 'application/ld+json';
    document.head.appendChild(script);
  }
  script.textContent = JSON.stringify(schema);
}

export interface PageSeoState {
  place: PlaceItem | null;
  sectionTitle?: string;
  sectionDescription?: string;
  noIndex?: boolean;
}

export function applyPageSeo(state: PageSeoState): void {
  if (typeof document === 'undefined' || typeof window === 'undefined') return;

  const isPrivateRoute = isNoIndexPathname(window.location.pathname);
  const noIndex = Boolean(state.noIndex || isPrivateRoute);
  const robotsValue = noIndex ? 'noindex,nofollow' : 'index,follow';

  if (state.place) {
    const title = `${state.place.name} — Gurme Log`;
    const description = buildPlaceDescription(state.place);
    const canonical = buildPlaceCanonicalUrl(state.place.id);
    const ogImage = resolvePlaceOgImage(state.place);

    document.title = title;
    setMetaByName('description', description);
    setMetaByName('robots', robotsValue);
    setCanonicalLink(canonical);
    setMetaByProperty('og:type', 'restaurant.restaurant');
    setMetaByProperty('og:title', title);
    setMetaByProperty('og:description', description);
    setMetaByProperty('og:url', canonical);
    setMetaByProperty('og:image', ogImage);
    setMetaByProperty('og:image:alt', title);
    setMetaByName('twitter:title', title);
    setMetaByName('twitter:description', description);
    setMetaByName('twitter:url', canonical);
    setMetaByName('twitter:image', ogImage);
    setMetaByName('twitter:image:alt', title);
    updatePlaceJsonLd(state.place);
    return;
  }

  const title = state.sectionTitle ? `${state.sectionTitle} — Gurme Log` : DEFAULT_TITLE;
  const description = state.sectionDescription || DEFAULT_DESCRIPTION;
  const canonical = isPrivateRoute
    ? `${CANONICAL_ORIGIN}${window.location.pathname}`
    : `${CANONICAL_ORIGIN}/`;

  document.title = title;
  setMetaByName('description', description);
  setMetaByName('robots', robotsValue);
  setCanonicalLink(canonical);
  setMetaByProperty('og:type', 'website');
  setMetaByProperty('og:title', title);
  setMetaByProperty('og:description', description);
  setMetaByProperty('og:url', canonical);
  setMetaByProperty('og:image', DEFAULT_OG_IMAGE);
  setMetaByProperty('og:image:alt', DEFAULT_TITLE);
  setMetaByName('twitter:title', title);
  setMetaByName('twitter:description', description);
  setMetaByName('twitter:url', canonical);
  setMetaByName('twitter:image', DEFAULT_OG_IMAGE);
  setMetaByName('twitter:image:alt', DEFAULT_TITLE);
  updatePlaceJsonLd(null);
}
