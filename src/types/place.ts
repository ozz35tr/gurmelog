export type BuiltInPlaceCategory =
  | 'restaurant'
  | 'esnaf'
  | 'cafe'
  | 'bakery'
  | 'bistro'
  | 'bufe'
  | 'bar'
  | 'pastane'
  | 'hamburger'
  | 'kasap'
  | 'sarkuteri'
  | 'isletme';

export type PlaceCategory = BuiltInPlaceCategory | (string & {});

export type VisitStatus = 'visited' | 'wishlist' | 'catalog';

export function isUnreviewedPlace(place: {
  visitStatus?: VisitStatus | string;
  reviewCount?: number;
}): boolean {
  return (
    (place.visitStatus === 'wishlist' || place.visitStatus === 'catalog') &&
    Number(place.reviewCount || 0) === 0
  );
}
export type SortField =
  | 'name'
  | 'product'
  | 'rating'
  | 'price'
  | 'mostFavorited'
  | 'location'
  | 'distance'
  | 'comment'
  | 'date';
export type SortDirection = 'asc' | 'desc';

export interface PromoLinkItem {
  id: string;
  url: string;
  ownerId: string;
  authorName?: string;
  createdAt: number;
}

export interface PlaceItem {
  id: string;
  ownerId: string;
  authorName: string;
  name: string;
  category: PlaceCategory;
  categoryOwnerId?: string;
  visitStatus: VisitStatus;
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
  promoLinks?: PromoLinkItem[];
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

export interface PlaceEditSuggestion {
  id: string;
  placeId: string;
  placeName: string;
  requesterUid: string;
  requesterName: string;
  currentCategory: PlaceCategory;
  currentCuisineTypes: string[];
  suggestedCategory: PlaceCategory | null;
  suggestedCuisineTypes: string[] | null;
  note: string;
  status: 'pending' | 'approved' | 'rejected';
  createdAt: number;
  updatedAt: number;
}

export interface ReviewItem {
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

export const CATEGORY_LABELS: Record<BuiltInPlaceCategory, string> = {
  restaurant: 'Restoran',
  esnaf: 'Lokanta',
  cafe: 'Kafe',
  pastane: 'Pastane',
  bufe: 'Büfe',
  bar: 'Bar',
  bakery: 'Tatlı & Fırın',
  bistro: 'Bistro',
  hamburger: 'Hamburger Rst.',
  kasap: 'Kasap',
  sarkuteri: 'Şarküteri',
  isletme: 'İşletme',
};

export const BUILT_IN_CATEGORY_KEYS = Object.keys(CATEGORY_LABELS) as BuiltInPlaceCategory[];

export function getCategoryLabel(category: string | null | undefined): string {
  const clean = (category || '').trim();
  if (!clean) return CATEGORY_LABELS.restaurant;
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
    return CATEGORY_LABELS.hamburger;
  }
  if (lower === 'kasap') return CATEGORY_LABELS.kasap;
  if (lower === 'şarküteri' || lower === 'sarkuteri') return CATEGORY_LABELS.sarkuteri;
  if (lower === 'işletme' || lower === 'isletme') return CATEGORY_LABELS.isletme;
  if (Object.prototype.hasOwnProperty.call(CATEGORY_LABELS, clean)) {
    return CATEGORY_LABELS[clean as BuiltInPlaceCategory];
  }
  for (const [key, label] of Object.entries(CATEGORY_LABELS)) {
    if (key.toLocaleLowerCase('tr') === lower || label.toLocaleLowerCase('tr') === lower) {
      return label;
    }
  }
  return clean;
}

export const PRODUCT_TYPE_PRESETS: readonly string[] = [
  'Kebap',
  'Köfte',
  'Et',
  'Tavuk',
  'Çiğ Köfte',
  'Kokoreç',
  'Hamburger',
  'Balık & Deniz Ürünleri',
  'Döner & İskender',
  'Lahmacun & Pide',
  'Pizza',
  'Ev Yemeği',
  'Kahve & Tatlı',
  'Kahvaltı',
  'Sokak Lezzetleri',
];

export const STORAGE_LIMITS = {
  AUTHOR_NAME_MAX: 60,
  CATEGORY_MAX: 40,
  CUISINE_TYPE_MAX: 40,
  CUISINE_SUMMARY_MAX: 160,
  MAX_CUISINE_TYPES: 6,
  LOCATION_AREA_MAX: 80,
  NAME_MIN: 2,
  NAME_MAX: 100,
  MAPS_URL_MAX: 600,
  PROMO_URL_MAX: 600,
  MAX_PROMO_LINKS: 15,
  MAX_REVIEW_SOCIAL_LINKS: 5,
  PHONE_MAX: 32,
  EXTRA_INFO_MAX: 1000,
  RECEIPT_NOTE_MAX: 300,
  COMMENT_MIN: 2,
  COMMENT_MAX: 1500,
  MAX_PHOTOS: 2,
  MAX_IMAGE_CHARS: 155000,
} as const;

export function normalizePhoneDisplay(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const cleaned = raw
    .replace(/[^\d+\s()-]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, STORAGE_LIMITS.PHONE_MAX);
  const digits = cleaned.replace(/\D/g, '');
  if (digits.length < 7) return '';
  return cleaned;
}

export function getTelHref(raw: string | null | undefined): string {
  if (!raw || typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  const hasPlus = trimmed.startsWith('+');
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length < 7 || digits.length > 15) return '';
  return `tel:${hasPlus ? '+' : ''}${digits}`;
}
