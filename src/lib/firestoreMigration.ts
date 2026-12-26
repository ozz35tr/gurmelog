import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  Timestamp,
  where,
  type DocumentData,
} from 'firebase/firestore';
import { STORAGE_LIMITS, type PlaceItem, type ReviewItem, type VisitStatus } from '../types/place';
import { db } from './firebase';
import {
  apiRequest,
  clearFirestoreReadCaches,
  normalizeCategory,
  normalizeCuisineTags,
  refreshTursoBootstrap,
  resolveSafeAuthorName,
} from './tursoService';

export interface TursoStatusSummary {
  configured: boolean;
  placesCount: number;
  reviewsCount: number;
  favoritesCount: number;
  myFavoritesCount: number;
  myWishlistCount: number;
}

export interface FirestoreMigrationSnapshot {
  places: PlaceItem[];
  reviews: ReviewItem[];
  wishlistPlaces: PlaceItem[];
  favoritePlaceIds: string[];
  likedReviewKeys: string[];
}

export interface MigrationProgress {
  completedSteps: number;
  totalSteps: number;
  label: string;
}

export interface MigrationResultSummary {
  placesUpserted: number;
  reviewsUpserted: number;
  wishlistUpserted: number;
  favoritesUpserted: number;
  reviewLikesUpserted: number;
}

function toMillis(val: unknown): number {
  if (val instanceof Timestamp) return val.toMillis();
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  return Date.now();
}

function mapRawPlace(id: string, data: DocumentData): PlaceItem {
  const { cuisineTypes, cuisineType } = normalizeCuisineTags(data.cuisineTypes, data.cuisineType);
  const reviewCount = typeof data.reviewCount === 'number' ? data.reviewCount : 0;
  const visitStatus: VisitStatus =
    data.visitStatus === 'wishlist' && reviewCount === 0 ? 'wishlist' : 'visited';

  return {
    id,
    ownerId: typeof data.ownerId === 'string' ? data.ownerId : '',
    authorName: resolveSafeAuthorName(
      typeof data.authorName === 'string' ? data.authorName : undefined
    ),
    name: typeof data.name === 'string' ? data.name : '',
    category: normalizeCategory(data.category),
    visitStatus,
    cuisineType,
    cuisineTypes,
    locationArea: typeof data.locationArea === 'string' ? data.locationArea : '',
    lat: typeof data.lat === 'number' && Number.isFinite(data.lat) ? data.lat : null,
    lng: typeof data.lng === 'number' && Number.isFinite(data.lng) ? data.lng : null,
    mapsUrl: typeof data.mapsUrl === 'string' ? data.mapsUrl : '',
    promoUrl: typeof data.promoUrl === 'string' ? data.promoUrl : '',
    extraInfo: typeof data.extraInfo === 'string' ? data.extraInfo : '',
    coverImage: typeof data.coverImage === 'string' ? data.coverImage : '',
    latestComment: typeof data.latestComment === 'string' ? data.latestComment : '',
    avgRating: typeof data.avgRating === 'number' ? data.avgRating : 0,
    reviewCount,
    ratingSum: typeof data.ratingSum === 'number' ? data.ratingSum : 0,
    avgPriceRating: typeof data.avgPriceRating === 'number' ? data.avgPriceRating : 0,
    priceRatingCount: typeof data.priceRatingCount === 'number' ? data.priceRatingCount : 0,
    priceRatingSum: typeof data.priceRatingSum === 'number' ? data.priceRatingSum : 0,
    visitorCount:
      typeof data.visitorCount === 'number' ? data.visitorCount : reviewCount > 0 ? 1 : 0,
    hiddenByCount: 0,
    hasReceipt: Boolean(data.hasReceipt),
    likeCount: typeof data.likeCount === 'number' ? data.likeCount : 0,
    favoriteCount: 0,
    createdAt: toMillis(data.createdAt),
    updatedAt: toMillis(data.updatedAt),
  };
}

function mapRawReview(id: string, placeId: string, data: DocumentData): ReviewItem {
  const r = data.rating;
  const rating: 1 | 2 | 3 | 4 | 5 = r === 1 || r === 2 || r === 3 || r === 4 || r === 5 ? r : 5;
  const pr = data.priceRating;
  const priceRating: 1 | 2 | 3 | 4 | 5 | undefined =
    pr === 1 || pr === 2 || pr === 3 || pr === 4 || pr === 5 ? pr : undefined;

  return {
    id,
    ownerId: typeof data.ownerId === 'string' ? data.ownerId : '',
    authorName: resolveSafeAuthorName(
      typeof data.authorName === 'string' ? data.authorName : undefined
    ),
    placeId,
    rating,
    ...(priceRating ? { priceRating } : {}),
    comment: typeof data.comment === 'string' ? data.comment : '',
    photos: Array.isArray(data.photos)
      ? data.photos
          .filter((p): p is string => typeof p === 'string')
          .slice(0, STORAGE_LIMITS.MAX_PHOTOS)
      : [],
    ...(typeof data.receiptImage === 'string' && data.receiptImage
      ? { receiptImage: data.receiptImage }
      : {}),
    ...(typeof data.receiptNote === 'string' && data.receiptNote
      ? { receiptNote: data.receiptNote }
      : {}),
    likeCount: typeof data.likeCount === 'number' ? Math.max(0, data.likeCount) : 0,
    createdAt: toMillis(data.createdAt),
    updatedAt: toMillis(data.updatedAt),
  };
}

export async function fetchTursoMigrationStatus(): Promise<TursoStatusSummary> {
  return apiRequest<TursoStatusSummary>('/api/migrate', { method: 'GET', requireAuth: true });
}

export async function scanFirestoreForMigration(
  userId: string
): Promise<FirestoreMigrationSnapshot> {
  const [sharedSnap, wishSnap, cardLikesSnap, legacyFavSnap, likesSnap, legacyPersonalSnap] =
    await Promise.all([
      getDocs(query(collection(db, 'places'), where('visibility', '==', 'shared'), limit(500))),
      getDocs(
        query(
          collection(db, `users/${userId}/wishlist`),
          where('ownerId', '==', userId),
          limit(300)
        )
      ),
      getDoc(doc(db, `users/${userId}/preferences/cardLikes`)).catch(() => null),
      getDoc(doc(db, `users/${userId}/preferences/favorites`)).catch(() => null),
      getDoc(doc(db, `users/${userId}/preferences/likes`)).catch(() => null),
      getDocs(
        query(
          collection(db, `users/${userId}/places`),
          where('ownerId', '==', userId),
          limit(200)
        )
      ).catch(() => null),
    ]);

  const placeMap = new Map<string, PlaceItem>();
  for (const d of sharedSnap.docs) {
    placeMap.set(d.id, mapRawPlace(d.id, d.data()));
  }

  const allReviews: ReviewItem[] = [];
  const sharedIds = Array.from(placeMap.keys());
  for (let i = 0; i < sharedIds.length; i += 6) {
    const chunk = sharedIds.slice(i, i + 6);
    const revSnaps = await Promise.all(
      chunk.map((pid) =>
        getDocs(
          query(
            collection(db, `places/${pid}/reviews`),
            where('visibility', '==', 'shared'),
            limit(100)
          )
        )
      )
    );
    chunk.forEach((pid, idx) => {
      for (const rd of revSnaps[idx].docs) {
        allReviews.push(mapRawReview(rd.id, pid, rd.data()));
      }
    });
  }

  // Also include any legacy personal cloud places & reviews if present
  if (legacyPersonalSnap && !legacyPersonalSnap.empty) {
    for (const d of legacyPersonalSnap.docs) {
      if (!placeMap.has(d.id)) {
        placeMap.set(d.id, mapRawPlace(d.id, d.data()));
      }
      const pRevSnap = await getDocs(
        query(
          collection(db, `users/${userId}/places/${d.id}/reviews`),
          where('ownerId', '==', userId),
          limit(50)
        )
      ).catch(() => null);
      if (pRevSnap) {
        for (const rd of pRevSnap.docs) {
          allReviews.push(mapRawReview(rd.id, d.id, rd.data()));
        }
      }
    }
  }

  const wishlistPlaces = wishSnap.docs.map((d) => ({
    ...mapRawPlace(d.id, d.data()),
    visitStatus: 'wishlist' as VisitStatus,
  }));

  const favIdsSet = new Set<string>();
  const cardLikesData = cardLikesSnap?.exists() ? cardLikesSnap.data() : null;
  if (cardLikesData && Array.isArray(cardLikesData.likedPlaceIds)) {
    for (const id of cardLikesData.likedPlaceIds) {
      if (typeof id === 'string' && id) favIdsSet.add(id);
    }
  }
  const legacyFavData = legacyFavSnap?.exists() ? legacyFavSnap.data() : null;
  if (legacyFavData && Array.isArray(legacyFavData.favoritePlaceIds)) {
    for (const id of legacyFavData.favoritePlaceIds) {
      if (typeof id === 'string' && id) favIdsSet.add(id);
    }
  }

  const likedReviewKeys: string[] = [];
  const likesData = likesSnap?.exists() ? likesSnap.data() : null;
  if (likesData && Array.isArray(likesData.likedReviewKeys)) {
    for (const k of likesData.likedReviewKeys) {
      if (typeof k === 'string' && k.includes(':')) likedReviewKeys.push(k);
    }
  }

  return {
    places: Array.from(placeMap.values()),
    reviews: allReviews,
    wishlistPlaces,
    favoritePlaceIds: Array.from(favIdsSet),
    likedReviewKeys,
  };
}

export async function uploadFirestoreSnapshotToTurso(
  snapshot: FirestoreMigrationSnapshot,
  onProgress?: (progress: MigrationProgress) => void
): Promise<MigrationResultSummary> {
  const CHUNK_SIZE = 5;
  const reviewsByPlace = new Map<string, ReviewItem[]>();
  for (const rev of snapshot.reviews) {
    const list = reviewsByPlace.get(rev.placeId) || [];
    list.push(rev);
    reviewsByPlace.set(rev.placeId, list);
  }

  const placeChunks: PlaceItem[][] = [];
  for (let i = 0; i < snapshot.places.length; i += CHUNK_SIZE) {
    placeChunks.push(snapshot.places.slice(i, i + CHUNK_SIZE));
  }

  const hasPersonalChunk =
    snapshot.wishlistPlaces.length > 0 ||
    snapshot.favoritePlaceIds.length > 0 ||
    snapshot.likedReviewKeys.length > 0;

  const totalSteps = Math.max(1, placeChunks.length + (hasPersonalChunk ? 1 : 0));
  let completedSteps = 0;

  const totals: MigrationResultSummary = {
    placesUpserted: 0,
    reviewsUpserted: 0,
    wishlistUpserted: 0,
    favoritesUpserted: 0,
    reviewLikesUpserted: 0,
  };

  for (let idx = 0; idx < placeChunks.length; idx += 1) {
    const chunkPlaces = placeChunks[idx];
    const chunkReviews: ReviewItem[] = [];
    for (const p of chunkPlaces) {
      const list = reviewsByPlace.get(p.id);
      if (list) chunkReviews.push(...list);
    }

    onProgress?.({
      completedSteps,
      totalSteps,
      label: `Mekânlar ve yorumlar aktarılıyor (${Math.min((idx + 1) * CHUNK_SIZE, snapshot.places.length)} / ${snapshot.places.length})...`,
    });

    const res = await apiRequest<MigrationResultSummary>('/api/migrate', {
      method: 'POST',
      body: {
        places: chunkPlaces,
        reviews: chunkReviews,
      },
      requireAuth: true,
    });

    totals.placesUpserted += res.placesUpserted;
    totals.reviewsUpserted += res.reviewsUpserted;
    completedSteps += 1;
  }

  if (hasPersonalChunk) {
    onProgress?.({
      completedSteps,
      totalSteps,
      label: 'Kişisel istek listesi ve favoriler aktarılıyor...',
    });

    const res = await apiRequest<MigrationResultSummary>('/api/migrate', {
      method: 'POST',
      body: {
        wishlistPlaces: snapshot.wishlistPlaces,
        favoritePlaceIds: snapshot.favoritePlaceIds,
        likedReviewKeys: snapshot.likedReviewKeys,
      },
      requireAuth: true,
    });

    totals.wishlistUpserted += res.wishlistUpserted;
    totals.favoritesUpserted += res.favoritesUpserted;
    totals.reviewLikesUpserted += res.reviewLikesUpserted;
    completedSteps += 1;
  }

  onProgress?.({
    completedSteps: totalSteps,
    totalSteps,
    label: 'Aktarım tamamlandı, veriler yenileniyor...',
  });

  clearFirestoreReadCaches();
  await refreshTursoBootstrap(true);

  return totals;
}
