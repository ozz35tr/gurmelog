import type { PlaceItem, ReviewItem } from '../types/place';
import {
  addLocalReviewToPlace,
  deleteLocalPlace,
  deleteLocalReviewFromPlace,
  exportDatabaseBackup,
  markLocalVisitedAsWishlist,
  subscribeLocalPlaceReviews,
  subscribeLocalPlaces,
  updateLocalPlaceCoverImage,
  updateLocalPlaceDetails,
  updateLocalPlaceMapsUrl,
  updateLocalPlacePhone,
  updateLocalPlacePromoUrl,
  updateLocalPlaceTagsAndLocation,
  updateLocalReviewInPlace,
} from './localDb';
import {
  addExistingPlaceToWishlist,
  addReviewToPlace,
  clearFirestoreReadCaches,
  clearPlaceFavoritesAsAdmin as clearTursoPlaceFavoritesAsAdmin,
  createPlaceWithInitialReview,
  deletePlace,
  deleteReviewFromPlace,
  exportTursoBackup,
  importBackupToTurso,
  markVisitedPlaceAsWishlist,
  migrateLegacyHamburgerCategories,
  removeFromUserWishlist,
  subscribePlaceReviews,
  subscribePlaces,
  subscribeIsAdmin,
  formatVisitCooldownRemaining,
  incrementPlaceVisit as incrementTursoPlaceVisit,
  subscribeUserFavoritePlaceIds,
  subscribeUserPlaceVisits,
  subscribeUserWishlistPlaces,
  syncUserWishlistToShared,
  togglePlaceFavorite as toggleTursoPlaceFavorite,
  VISIT_COOLDOWN_MS,
  mergePlacesAsAdmin,
  updatePlaceCoverImage,
  updatePlaceDetails as updateTursoPlaceDetails,
  updatePlaceFullAsAdmin,
  updatePlaceMapsUrl,
  updatePlacePhone,
  updatePlacePromoUrl,
  updatePlaceTagsAndLocation,
  updateReviewInPlace,
  type AddReviewInput,
  type AdminClearPlaceFavoritesResult,
  type AdminUpdatePlaceInput,
  type CreatePlaceInput,
  type IncrementPlaceVisitResult,
  type PlaceVisitEntry,
  type TogglePlaceFavoriteResult,
  type UpdatePromoUrlOptions,
  type UpdatePlaceDetailsInput,
  type UpdatePlaceTagsAndLocationInput,
  type UpdateReviewInput,
} from './tursoService';

export {
  clearFirestoreReadCaches,
  formatVisitCooldownRemaining,
  migrateLegacyHamburgerCategories,
  syncUserWishlistToShared,
  VISIT_COOLDOWN_MS,
  type AdminUpdatePlaceInput,
  type IncrementPlaceVisitResult,
  type PlaceVisitEntry,
};

export interface CloudActor {
  uid: string;
  authorName: string;
  isAdmin?: boolean;
}

export function subscribeUserIsAdmin(
  userId: string | null | undefined,
  onData: (isAdmin: boolean) => void
): () => void {
  if (!userId) {
    onData(false);
    return () => {};
  }
  return subscribeIsAdmin(userId, onData);
}

export function isLocalDeviceRecord(ownerId?: string | null): boolean {
  return ownerId === 'local-device';
}

function mergePlaces(cloudPlaces: PlaceItem[], localPlaces: PlaceItem[]): PlaceItem[] {
  const map = new Map<string, PlaceItem>();
  for (const item of Array.isArray(localPlaces) ? localPlaces : []) map.set(item.id, item);
  for (const item of Array.isArray(cloudPlaces) ? cloudPlaces : []) map.set(item.id, item);
  return Array.from(map.values()).sort((a, b) => b.updatedAt - a.updatedAt);
}

function mergeReviews(cloudReviews: ReviewItem[], localReviews: ReviewItem[]): ReviewItem[] {
  const map = new Map<string, ReviewItem>();
  for (const item of Array.isArray(localReviews) ? localReviews : []) map.set(item.id, item);
  for (const item of Array.isArray(cloudReviews) ? cloudReviews : []) map.set(item.id, item);
  return Array.from(map.values()).sort((a, b) => b.createdAt - a.createdAt);
}

export function subscribeUserWishlistPlaceIds(
  actor: CloudActor | null | undefined,
  onData: (placeIds: Set<string>) => void
): () => void {
  if (!actor) {
    onData(new Set());
    return () => {};
  }
  return subscribeUserWishlistPlaces(
    actor.uid,
    (items) => onData(new Set((Array.isArray(items) ? items : []).map((p) => p.id))),
    () => onData(new Set())
  );
}

export function subscribeUserOrLocalPlaces(
  actor: CloudActor | null | undefined,
  onData: (places: PlaceItem[]) => void,
  onError: (error: Error) => void
): () => void {
  if (actor) {
    let sharedPlaces: PlaceItem[] = [];
    let wishlistPlaces: PlaceItem[] = [];
    let sharedReady = false;
    let wishlistReady = false;

    const emit = () => {
      if (sharedReady || wishlistReady) {
        const map = new Map<string, PlaceItem>();
        for (const item of Array.isArray(sharedPlaces) ? sharedPlaces : []) map.set(item.id, item);
        for (const item of Array.isArray(wishlistPlaces) ? wishlistPlaces : []) {
          if (!map.has(item.id)) map.set(item.id, item);
        }
        onData(Array.from(map.values()).sort((a, b) => b.updatedAt - a.updatedAt));
      }
    };

    const unsubShared = subscribePlaces(
      (items) => {
        sharedPlaces = Array.isArray(items) ? items : [];
        sharedReady = true;
        emit();
      },
      (err) => {
        sharedReady = true;
        if (wishlistReady) emit();
        else onError(err);
      }
    );

    const unsubWishlist = subscribeUserWishlistPlaces(
      actor.uid,
      (items) => {
        wishlistPlaces = Array.isArray(items) ? items : [];
        wishlistReady = true;
        emit();
      },
      (err) => {
        wishlistReady = true;
        if (sharedReady) emit();
        onError(err);
      }
    );

    return () => {
      unsubShared();
      unsubWishlist();
    };
  }

  let cloudPlaces: PlaceItem[] = [];
  let localPlaces: PlaceItem[] = [];
  let cloudReady = false;
  let localReady = false;

  const emit = () => {
    if (cloudReady || localReady) {
      onData(mergePlaces(cloudPlaces, localPlaces));
    }
  };

  const unsubCloud = subscribePlaces(
    (items) => {
      cloudPlaces = Array.isArray(items) ? items : [];
      cloudReady = true;
      emit();
    },
    (err) => {
      cloudReady = true;
      if (localReady && localPlaces.length > 0) emit();
      else onError(err);
    }
  );

  const unsubLocal = subscribeLocalPlaces(
    (items) => {
      localPlaces = Array.isArray(items) ? items : [];
      localReady = true;
      emit();
    },
    () => {
      localReady = true;
      emit();
    }
  );

  return () => {
    unsubCloud();
    unsubLocal();
  };
}

export function subscribeUserOrLocalPlaceReviews(
  actor: CloudActor | null | undefined,
  placeId: string,
  onData: (reviews: ReviewItem[]) => void,
  onError: (error: Error) => void
): () => void {
  if (actor) {
    return subscribePlaceReviews(placeId, onData, onError);
  }

  let cloudReviews: ReviewItem[] = [];
  let localReviews: ReviewItem[] = [];
  let cloudReady = false;
  let localReady = false;

  const emit = () => {
    if (cloudReady || localReady) {
      onData(mergeReviews(cloudReviews, localReviews));
    }
  };

  const unsubCloud = subscribePlaceReviews(
    placeId,
    (items) => {
      cloudReviews = Array.isArray(items) ? items : [];
      cloudReady = true;
      emit();
    },
    (err) => {
      cloudReady = true;
      if (localReady && localReviews.length > 0) emit();
      else onError(err);
    }
  );

  const unsubLocal = subscribeLocalPlaceReviews(
    placeId,
    (items) => {
      localReviews = Array.isArray(items) ? items : [];
      localReady = true;
      emit();
    },
    () => {
      localReady = true;
      emit();
    }
  );

  return () => {
    unsubCloud();
    unsubLocal();
  };
}

export function subscribeFavoritePlaceIds(
  actor: CloudActor | null | undefined,
  onData: (ids: string[]) => void,
  onError?: (error: Error) => void
): () => void {
  if (actor) {
    return subscribeUserFavoritePlaceIds(actor.uid, onData, onError);
  }
  onData([]);
  return () => {};
}

export async function toggleFavoritePlace(
  actor: CloudActor | null | undefined,
  place: PlaceItem,
  desiredFavorite?: boolean
): Promise<TogglePlaceFavoriteResult> {
  if (!actor) {
    throw new Error('Favorilere eklemek için giriş yapın.');
  }
  return toggleTursoPlaceFavorite(actor.uid, place, desiredFavorite);
}

export function subscribePlaceVisits(
  actor: CloudActor | null | undefined,
  onData: (visits: Record<string, PlaceVisitEntry>) => void,
  onError?: (error: Error) => void
): () => void {
  if (actor) {
    return subscribeUserPlaceVisits(actor.uid, onData, onError);
  }
  onData({});
  return () => {};
}

export async function incrementPlaceVisitCount(
  actor: CloudActor | null | undefined,
  placeId: string
): Promise<IncrementPlaceVisitResult> {
  if (!actor) {
    throw new Error('Gidilme sayısını güncellemek için giriş yapın.');
  }
  return incrementTursoPlaceVisit(actor.uid, placeId);
}

export async function createPlace(
  actor: CloudActor | null | undefined,
  input: CreatePlaceInput
): Promise<string> {
  if (!actor) {
    throw new Error('Mekân eklemek için giriş yapmanız veya kayıt olmanız gerekiyor.');
  }
  return createPlaceWithInitialReview(actor.uid, actor.authorName, input);
}

export async function updateMapsUrl(
  actor: CloudActor | null | undefined,
  placeId: string,
  mapsUrl: string,
  isWishlist?: boolean
): Promise<void> {
  if (actor) {
    return updatePlaceMapsUrl(placeId, mapsUrl, actor.uid, isWishlist);
  }
  return updateLocalPlaceMapsUrl(placeId, mapsUrl);
}

export async function updatePhone(
  actor: CloudActor | null | undefined,
  placeId: string,
  phone: string,
  isWishlist?: boolean
): Promise<void> {
  if (actor) {
    await updatePlacePhone(placeId, phone, actor.uid, isWishlist);
    return;
  }
  return updateLocalPlacePhone(placeId, phone);
}

export async function updatePromoUrl(
  actor: CloudActor | null | undefined,
  placeId: string,
  promoUrl: string,
  optionsOrWishlist?: boolean | UpdatePromoUrlOptions
): Promise<void> {
  if (actor) {
    return updatePlacePromoUrl(placeId, promoUrl, actor.uid, optionsOrWishlist);
  }
  const opts =
    typeof optionsOrWishlist === 'boolean' ? undefined : optionsOrWishlist;
  return updateLocalPlacePromoUrl(placeId, promoUrl, opts);
}

export async function updatePlaceMetadata(
  actor: CloudActor | null | undefined,
  placeId: string,
  input: UpdatePlaceTagsAndLocationInput,
  isWishlist?: boolean
): Promise<void> {
  if (actor) {
    return updatePlaceTagsAndLocation(placeId, input, actor.uid, isWishlist);
  }
  return updateLocalPlaceTagsAndLocation(placeId, input);
}

export async function updatePlaceDetails(
  actor: CloudActor | null | undefined,
  placeId: string,
  input: UpdatePlaceDetailsInput,
  isWishlist?: boolean
): Promise<void> {
  if (actor) {
    return updateTursoPlaceDetails(placeId, input, actor.uid, isWishlist);
  }
  return updateLocalPlaceDetails(placeId, input);
}

export async function adminUpdatePlace(
  actor: CloudActor | null | undefined,
  placeId: string,
  input: AdminUpdatePlaceInput,
  isWishlist?: boolean
): Promise<PlaceItem | null> {
  if (!actor || !actor.isAdmin) {
    throw new Error('Bu işlem için yönetici yetkisi gerekiyor.');
  }
  return updatePlaceFullAsAdmin(placeId, input, isWishlist);
}

export async function adminMergePlaces(
  actor: CloudActor | null | undefined,
  sourcePlaceId: string,
  targetPlaceId: string
): Promise<PlaceItem | null> {
  if (!actor || !actor.isAdmin) {
    throw new Error('Bu işlem için yönetici yetkisi gerekiyor.');
  }
  return mergePlacesAsAdmin(sourcePlaceId, targetPlaceId);
}

export async function adminClearPlaceFavorites(
  actor: CloudActor | null | undefined,
  placeId: string
): Promise<AdminClearPlaceFavoritesResult> {
  if (!actor || !actor.isAdmin) {
    throw new Error('Bu işlem için yönetici yetkisi gerekiyor.');
  }
  return clearTursoPlaceFavoritesAsAdmin(placeId);
}

export async function updateCoverImage(
  actor: CloudActor | null | undefined,
  placeId: string,
  coverImage: string,
  isWishlist?: boolean
): Promise<void> {
  if (actor) {
    return updatePlaceCoverImage(placeId, coverImage, actor.uid, isWishlist);
  }
  return updateLocalPlaceCoverImage(placeId, coverImage);
}

export async function addReview(
  actor: CloudActor | null | undefined,
  input: AddReviewInput
): Promise<void> {
  if (actor) {
    return addReviewToPlace(actor.uid, actor.authorName, input);
  }
  return addLocalReviewToPlace(input);
}

export async function updateReview(
  actor: CloudActor | null | undefined,
  input: UpdateReviewInput
): Promise<void> {
  if (actor) {
    return updateReviewInPlace(input);
  }
  return updateLocalReviewInPlace(input);
}

export async function deleteReview(
  actor: CloudActor | null | undefined,
  placeId: string,
  reviewId: string
): Promise<void> {
  if (actor) {
    return deleteReviewFromPlace(placeId, reviewId);
  }
  return deleteLocalReviewFromPlace(placeId, reviewId);
}

export async function toggleExistingPlaceWishlist(
  actor: CloudActor,
  sourcePlace: PlaceItem,
  add: boolean
): Promise<void> {
  if (add) {
    return addExistingPlaceToWishlist(actor.uid, actor.authorName, sourcePlace);
  }
  return removeFromUserWishlist(actor.uid, sourcePlace.id);
}

export async function markPlaceAsWishlist(
  actor: CloudActor | null | undefined,
  sourcePlace: PlaceItem
): Promise<void> {
  if (actor) {
    return markVisitedPlaceAsWishlist(actor.uid, actor.authorName, sourcePlace);
  }
  return markLocalVisitedAsWishlist(sourcePlace.id);
}

export async function removePlace(
  actor: CloudActor | null | undefined,
  placeId: string,
  isWishlist?: boolean
): Promise<void> {
  if (actor) {
    return deletePlace(actor.uid, placeId, isWishlist);
  }
  return deleteLocalPlace(placeId);
}

export async function exportBackup(actor: CloudActor | null | undefined) {
  if (actor?.isAdmin) {
    return exportTursoBackup();
  }
  const local = await exportDatabaseBackup();
  return {
    version: 6,
    exportedAt: new Date().toISOString(),
    places: Array.isArray(local.places) ? local.places : [],
    reviews: Array.isArray(local.reviews) ? local.reviews : [],
  };
}

export async function importBackup(
  actor: CloudActor | null | undefined,
  jsonText: string
): Promise<number> {
  if (!actor) {
    throw new Error('Yedek yüklemek için giriş yapmanız veya kayıt olmanız gerekiyor.');
  }
  return importBackupToTurso(jsonText);
}
