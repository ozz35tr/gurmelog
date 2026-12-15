import {
  isBlobStorageConfigured,
  MAX_IMAGE_UPLOAD_BYTES,
  uploadImageToVercelBlob,
} from './blobStorage.js';
import { optionalVerifiedActor, requireVerifiedActor } from './firebaseAuth.js';
import {
  getBearerToken,
  getQueryParam,
  handleApiError,
  HttpError,
  readJsonBody,
  readUploadedFileBuffer,
  sendCacheableBinary,
  sendCacheableJson,
  sendJson,
  type UnifiedRequest,
  type UnifiedResponse,
} from './httpUtils.js';
import {
  addOrMarkWishlist,
  addReviewToPlace,
  clearPlaceFavoritesAsAdmin,
  createPlace,
  deletePlace,
  deleteReviewFromPlace,
  exportBackupData,
  getBootstrapData,
  getLegacyImageMigrationStatus,
  getMigrationCounts,
  getPlaceReviews,
  getPublicImageBinary,
  getPublicPlacesData,
  getUserBootstrapState,
  importBackupData,
  migrateChunkToTurso,
  migrateLegacyImagesToBlobBatch,
  removeFromWishlist,
  togglePlaceFavorite,
  toggleReviewLike,
  updatePlace,
  updateReviewInPlace,
  type CreatePlacePayload,
  type MigrationChunkInput,
} from './placesRepo.js';
import { isTursoConfigured } from './turso.js';

const LARGE_BODY_LIMIT = 4 * 1024 * 1024; // 4 MB safe under Vercel 4.5 MB limit

function methodNotAllowed(res: UnifiedResponse): void {
  sendJson(res, 405, { error: 'Bu HTTP metodu desteklenmiyor.' });
}

export async function handleBootstrap(req: UnifiedRequest, res: UnifiedResponse): Promise<void> {
  if (req.method !== 'GET') {
    methodNotAllowed(res);
    return;
  }
  try {
    const scope = getQueryParam(req, 'scope').trim().toLowerCase();
    const hasAuthHeader = Boolean(getBearerToken(req));
    const actor = await optionalVerifiedActor(req);

    if (scope === 'user') {
      if (!actor) {
        sendCacheableJson(
          req,
          res,
          200,
          {
            myWishlistPlaces: [],
            myFavoritePlaceIds: [],
            myReviewedPlaceIds: [],
            myLikedReviewKeys: [],
            isAdmin: false,
          },
          {
            cacheControl: 'private, no-cache, must-revalidate',
            vary: 'Authorization',
          }
        );
        return;
      }
      const userState = await getUserBootstrapState(actor.uid, actor.isAdmin);
      sendCacheableJson(req, res, 200, userState, {
        cacheControl: 'private, no-cache, must-revalidate',
        vary: 'Authorization',
      });
      return;
    }

    const data = await getBootstrapData(actor?.uid ?? null, actor?.isAdmin ?? false);
    const isPrivate = Boolean(actor || hasAuthHeader);
    sendCacheableJson(req, res, 200, data, {
      cacheControl: isPrivate
        ? 'private, no-cache, must-revalidate'
        : 'no-cache, must-revalidate',
      vary: 'Authorization',
    });
  } catch (err) {
    handleApiError(res, err, 'Mekân verileri yüklenemedi.');
  }
}

export async function handleImage(req: UnifiedRequest, res: UnifiedResponse): Promise<void> {
  if (req.method !== 'GET') {
    methodNotAllowed(res);
    return;
  }
  try {
    const kind = getQueryParam(req, 'kind');
    const id = getQueryParam(req, 'id');
    const idxParam = getQueryParam(req, 'idx');
    const version = getQueryParam(req, 'v');
    const idx = idxParam === '' ? 0 : Number(idxParam);
    const { buffer, contentType } = await getPublicImageBinary(kind, id, idx);
    const cacheControl = version
      ? 'public, max-age=31536000, s-maxage=31536000, immutable'
      : 'no-cache, must-revalidate';
    sendCacheableBinary(req, res, buffer, contentType, cacheControl);
  } catch (err) {
    handleApiError(res, err, 'Görsel yüklenemedi.');
  }
}

export async function handleUpload(req: UnifiedRequest, res: UnifiedResponse): Promise<void> {
  if (req.method !== 'POST') {
    methodNotAllowed(res);
    return;
  }
  try {
    const actor = await requireVerifiedActor(req);
    const { buffer, mimeType } = await readUploadedFileBuffer(req, MAX_IMAGE_UPLOAD_BYTES);
    const url = await uploadImageToVercelBlob({
      buffer,
      actorUid: actor.uid,
      claimedMime: mimeType,
    });
    sendJson(res, 200, { url });
  } catch (err) {
    handleApiError(res, err, 'Fotoğraf yüklenemedi.');
  }
}

export async function handlePlaces(req: UnifiedRequest, res: UnifiedResponse): Promise<void> {
  try {
    if (req.method === 'GET') {
      const publicOnly = getQueryParam(req, 'public') === '1';
      const bypassCdn = Boolean(getQueryParam(req, 't'));
      const hasAuthHeader = Boolean(getBearerToken(req));

      if (publicOnly || !hasAuthHeader) {
        const places = await getPublicPlacesData();
        sendCacheableJson(
          req,
          res,
          200,
          { places },
          {
            cacheControl: bypassCdn
              ? 'private, no-cache, must-revalidate'
              : 'no-cache, must-revalidate',
          }
        );
        return;
      }

      const actor = await optionalVerifiedActor(req);
      const data = await getBootstrapData(actor?.uid ?? null, actor?.isAdmin ?? false);
      const isPrivate = Boolean(actor || hasAuthHeader);
      sendCacheableJson(
        req,
        res,
        200,
        { places: data.places, myWishlistPlaces: data.myWishlistPlaces },
        {
          cacheControl: isPrivate
            ? 'private, no-cache, must-revalidate'
            : 'no-cache, must-revalidate',
          vary: 'Authorization',
        }
      );
      return;
    }

    const actor = await requireVerifiedActor(req);

    if (req.method === 'POST') {
      const body = await readJsonBody<CreatePlacePayload>(req);
      const result = await createPlace(actor.uid, actor.authorName, body);
      sendJson(res, 201, result);
      return;
    }

    if (req.method === 'PATCH') {
      const body = await readJsonBody<Record<string, unknown>>(req);
      const result = await updatePlace(actor.uid, body, actor.authorName, actor.isAdmin);
      sendJson(res, 200, { ok: true, ...(result || {}) });
      return;
    }

    if (req.method === 'DELETE') {
      const placeId = getQueryParam(req, 'id') || getQueryParam(req, 'placeId');
      const isWishlist = getQueryParam(req, 'isWishlist') === '1';
      await deletePlace(actor.uid, placeId, isWishlist, actor.isAdmin, actor.authorName);
      sendJson(res, 200, { ok: true });
      return;
    }

    methodNotAllowed(res);
  } catch (err) {
    handleApiError(res, err, 'Mekân işlemi tamamlanamadı.');
  }
}

export async function handleReviews(req: UnifiedRequest, res: UnifiedResponse): Promise<void> {
  try {
    if (req.method === 'GET') {
      const placeId = getQueryParam(req, 'placeId');
      const bypassCdn = Boolean(getQueryParam(req, 't'));
      const reviews = await getPlaceReviews(placeId);
      sendCacheableJson(
        req,
        res,
        200,
        { reviews },
        {
          cacheControl: bypassCdn
            ? 'private, no-cache, must-revalidate'
            : 'no-cache, must-revalidate',
        }
      );
      return;
    }

    const actor = await requireVerifiedActor(req);

    if (req.method === 'POST') {
      const body = await readJsonBody<Record<string, unknown>>(req);
      const result = await addReviewToPlace(actor.uid, actor.authorName, body);
      sendJson(res, 201, result);
      return;
    }

    if (req.method === 'PATCH') {
      const body = await readJsonBody<Record<string, unknown>>(req);
      const result = await updateReviewInPlace(actor.uid, body, actor.isAdmin, actor.authorName);
      sendJson(res, 200, result);
      return;
    }

    if (req.method === 'DELETE') {
      const placeId = getQueryParam(req, 'placeId');
      const reviewId = getQueryParam(req, 'reviewId');
      const result = await deleteReviewFromPlace(
        actor.uid,
        placeId,
        reviewId,
        actor.isAdmin,
        actor.authorName
      );
      sendJson(res, 200, result);
      return;
    }

    methodNotAllowed(res);
  } catch (err) {
    handleApiError(res, err, 'Yorum işlemi tamamlanamadı.');
  }
}

export async function handleFavorites(req: UnifiedRequest, res: UnifiedResponse): Promise<void> {
  if (req.method === 'DELETE') {
    try {
      const actor = await requireVerifiedActor(req);
      if (!actor.isAdmin) {
        throw new HttpError(403, 'Bu işlem için yönetici yetkisi gerekiyor.');
      }
      const placeId = getQueryParam(req, 'placeId') || getQueryParam(req, 'id');
      const result = await clearPlaceFavoritesAsAdmin(actor.uid, actor.authorName, placeId);
      sendJson(res, 200, result);
    } catch (err) {
      handleApiError(res, err, 'Favori işaretleri kaldırılamadı.');
    }
    return;
  }

  if (req.method !== 'POST') {
    methodNotAllowed(res);
    return;
  }
  try {
    const actor = await requireVerifiedActor(req);
    const body = await readJsonBody<{ placeId?: unknown; desiredFavorite?: unknown; action?: unknown }>(req);
    if (body.action === 'adminClearPlaceFavorites') {
      if (!actor.isAdmin) {
        throw new HttpError(403, 'Bu işlem için yönetici yetkisi gerekiyor.');
      }
      const result = await clearPlaceFavoritesAsAdmin(
        actor.uid,
        actor.authorName,
        typeof body.placeId === 'string' ? body.placeId : ''
      );
      sendJson(res, 200, result);
      return;
    }
    const desired =
      typeof body.desiredFavorite === 'boolean' ? body.desiredFavorite : undefined;
    const result = await togglePlaceFavorite(
      actor.uid,
      typeof body.placeId === 'string' ? body.placeId : '',
      desired
    );
    sendJson(res, 200, result);
  } catch (err) {
    handleApiError(res, err, 'Favori durumu güncellenemedi.');
  }
}

export async function handleReviewLikes(req: UnifiedRequest, res: UnifiedResponse): Promise<void> {
  if (req.method !== 'POST') {
    methodNotAllowed(res);
    return;
  }
  try {
    const actor = await requireVerifiedActor(req);
    const body = await readJsonBody<{
      placeId?: unknown;
      reviewId?: unknown;
      desiredLiked?: unknown;
    }>(req);
    const desired = typeof body.desiredLiked === 'boolean' ? body.desiredLiked : undefined;
    const result = await toggleReviewLike(
      actor.uid,
      typeof body.placeId === 'string' ? body.placeId : '',
      typeof body.reviewId === 'string' ? body.reviewId : '',
      desired
    );
    sendJson(res, 200, result);
  } catch (err) {
    handleApiError(res, err, 'Yorum beğenisi güncellenemedi.');
  }
}

export async function handleWishlist(req: UnifiedRequest, res: UnifiedResponse): Promise<void> {
  try {
    const actor = await requireVerifiedActor(req);

    if (req.method === 'POST') {
      const body = await readJsonBody<Record<string, unknown>>(req);
      await addOrMarkWishlist(actor.uid, actor.authorName, body);
      sendJson(res, 200, { ok: true });
      return;
    }

    if (req.method === 'DELETE') {
      const placeId = getQueryParam(req, 'placeId') || getQueryParam(req, 'id');
      await removeFromWishlist(actor.uid, placeId);
      sendJson(res, 200, { ok: true });
      return;
    }

    methodNotAllowed(res);
  } catch (err) {
    handleApiError(res, err, 'İstek listesi güncellenemedi.');
  }
}

export async function handleMigrate(req: UnifiedRequest, res: UnifiedResponse): Promise<void> {
  try {
    const queryAction = getQueryParam(req, 'action').trim();

    if (req.method === 'GET') {
      if (queryAction === 'legacyImagesStatus') {
        const actor = await requireVerifiedActor(req);
        if (!actor.isAdmin) {
          throw new HttpError(403, 'Bu işlem yalnızca yönetici (Admin) yetkisiyle yapılabilir.');
        }
        if (!isTursoConfigured()) {
          sendJson(res, 200, {
            blobConfigured: isBlobStorageConfigured(),
            placesCount: 0,
            reviewsCount: 0,
            wishlistCount: 0,
            totalRemaining: 0,
          });
          return;
        }
        const status = await getLegacyImageMigrationStatus();
        sendJson(res, 200, status);
        return;
      }

      if (!isTursoConfigured()) {
        sendJson(res, 200, {
          configured: false,
          placesCount: 0,
          reviewsCount: 0,
          favoritesCount: 0,
          myFavoritesCount: 0,
          myWishlistCount: 0,
        });
        return;
      }
      const actor = await optionalVerifiedActor(req);
      const counts = await getMigrationCounts(actor?.uid ?? null);
      sendJson(res, 200, { configured: true, ...counts });
      return;
    }

    if (req.method === 'POST') {
      const actor = await requireVerifiedActor(req);
      const body = await readJsonBody<
        MigrationChunkInput & {
          action?: unknown;
          limit?: unknown;
          skipPlaceIds?: unknown;
          skipReviewIds?: unknown;
          skipWishlistKeys?: unknown;
        }
      >(req, LARGE_BODY_LIMIT);

      if (body.action === 'migrateImagesToBlob' || queryAction === 'migrateImagesToBlob') {
        if (!actor.isAdmin) {
          throw new HttpError(403, 'Bu işlem yalnızca yönetici (Admin) yetkisiyle yapılabilir.');
        }
        const result = await migrateLegacyImagesToBlobBatch(actor.uid, actor.authorName, {
          limit: typeof body.limit === 'number' ? body.limit : undefined,
          skipPlaceIds: body.skipPlaceIds,
          skipReviewIds: body.skipReviewIds,
          skipWishlistKeys: body.skipWishlistKeys,
        });
        sendJson(res, 200, result);
        return;
      }

      const result = await migrateChunkToTurso(actor.uid, actor.authorName, body);
      sendJson(res, 200, result);
      return;
    }

    methodNotAllowed(res);
  } catch (err) {
    handleApiError(res, err, 'Aktarım işlemi başarısız oldu.');
  }
}

export async function handleBackup(req: UnifiedRequest, res: UnifiedResponse): Promise<void> {
  try {
    if (req.method === 'GET') {
      const actor = await optionalVerifiedActor(req);
      const backup = await exportBackupData(actor?.uid ?? null);
      sendJson(res, 200, backup);
      return;
    }

    if (req.method === 'POST') {
      const actor = await requireVerifiedActor(req);
      const body = await readJsonBody<{ places?: unknown; reviews?: unknown }>(
        req,
        LARGE_BODY_LIMIT
      );
      if (!Array.isArray(body.places)) {
        throw new HttpError(400, 'Geçersiz yedek dosyası formatı.');
      }
      const places = body.places.filter(
        (x): x is Record<string, unknown> => Boolean(x && typeof x === 'object')
      );
      const reviews = Array.isArray(body.reviews)
        ? body.reviews.filter(
            (x): x is Record<string, unknown> => Boolean(x && typeof x === 'object')
          )
        : [];
      const imported = await importBackupData(actor.uid, actor.authorName, places, reviews);
      sendJson(res, 200, { imported });
      return;
    }

    methodNotAllowed(res);
  } catch (err) {
    handleApiError(res, err, 'Yedekleme işlemi tamamlanamadı.');
  }
}
