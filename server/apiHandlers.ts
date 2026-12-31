import {
  buildPublicMediaRedirectUrl,
  canonicalizePublicR2Url,
  fetchR2ObjectBinary,
  isR2BlobUrl,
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
  applyMissingPhonesBatch,
  clearPlaceFavoritesAsAdmin,
  createPlace,
  deletePlace,
  deleteReviewFromPlace,
  exportBackupData,
  getBootstrapData,
  getMigrationCounts,
  getPlaceReviews,
  getPublicImageBinary,
  getPublicPlacesData,
  getUserBootstrapState,
  importBackupData,
  incrementPlaceVisit,
  listEditSuggestions,
  listPlacesMissingPhone,
  migrateChunkToTurso,
  removeFromWishlist,
  togglePlaceFavorite,
  toggleReviewLike,
  updatePlace,
  updateReviewInPlace,
  type CreatePlacePayload,
  type MigrationChunkInput,
} from './placesRepo.js';
import { lookupPhoneForPlaceRecord } from './externalResolvers.js';
import { checkBurstGuard, extractCallerKey, isZeroGoogleMode } from './apiGuard.js';
import {
  getGooglePlacesMonthlyQuotaStatus,
  isTursoConfigured,
  releaseDailyUploadSlot,
  reserveDailyUploadSlot,
} from './turso.js';
import {
  applyResponseHeaders,
  buildSecurityHeaders,
  buildSitemapXml,
  CANONICAL_ORIGIN,
  isSecureRequest,
} from './responseHeaders.js';

const LARGE_BODY_LIMIT = 4 * 1024 * 1024; // 4 MB safe under Vercel 4.5 MB limit
const PUBLIC_LIST_CACHE_CONTROL = 'public, max-age=10, s-maxage=30, stale-while-revalidate=60';

function methodNotAllowed(res: UnifiedResponse): void {
  sendJson(res, 405, { error: 'Bu HTTP metodu desteklenmiyor.' });
}

export async function handleBootstrap(req: UnifiedRequest, res: UnifiedResponse): Promise<void> {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    methodNotAllowed(res);
    return;
  }
  try {
    const scope = getQueryParam(req, 'scope').trim().toLowerCase();
    const hasAuthHeader = Boolean(getBearerToken(req));

    if (scope === 'user') {
      if (!hasAuthHeader) {
        sendCacheableJson(
          req,
          res,
          200,
          {
            myWishlistPlaces: [],
            myFavoritePlaceIds: [],
            myReviewedPlaceIds: [],
            myLikedReviewKeys: [],
            myPlaceVisits: {},
            isAdmin: false,
          },
          {
            cacheControl: 'private, no-cache, must-revalidate',
            vary: 'Authorization',
          }
        );
        return;
      }
      const actor = await requireVerifiedActor(req);
      const userState = await getUserBootstrapState(actor.uid, actor.isAdmin);
      sendCacheableJson(req, res, 200, userState, {
        cacheControl: 'private, no-cache, must-revalidate',
        vary: 'Authorization',
      });
      return;
    }

    const actor = await optionalVerifiedActor(req);
    const data = await getBootstrapData(actor?.uid ?? null, actor?.isAdmin ?? false);
    const isPrivate = Boolean(actor || hasAuthHeader);
    sendCacheableJson(req, res, 200, data, {
      cacheControl: isPrivate
        ? 'private, no-cache, must-revalidate'
        : PUBLIC_LIST_CACHE_CONTROL,
      vary: 'Authorization',
    });
  } catch (err) {
    handleApiError(res, err, 'Mekân verileri yüklenemedi.');
  }
}

export async function handleImage(req: UnifiedRequest, res: UnifiedResponse): Promise<void> {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    methodNotAllowed(res);
    return;
  }
  try {
    const r2Key = getQueryParam(req, 'r2').trim();
    if (r2Key) {
      const directUrl = buildPublicMediaRedirectUrl(r2Key);
      if (directUrl) {
        const immutableCache = 'public, max-age=31536000, s-maxage=31536000, immutable';
        res.setHeader('Cache-Control', immutableCache);
        res.setHeader('CDN-Cache-Control', immutableCache);
        res.setHeader('Vercel-CDN-Cache-Control', immutableCache);
        res.setHeader('Location', directUrl);
        res.statusCode = 301;
        res.end();
        return;
      }
      const { buffer, contentType } = await fetchR2ObjectBinary(r2Key);
      sendCacheableBinary(
        req,
        res,
        buffer,
        contentType,
        'public, max-age=31536000, s-maxage=31536000, immutable'
      );
      return;
    }
    const kind = getQueryParam(req, 'kind');
    const id = getQueryParam(req, 'id');
    const idxParam = getQueryParam(req, 'idx');
    const version = getQueryParam(req, 'v');
    const idx = idxParam === '' ? 0 : Number(idxParam);
    const { buffer, contentType } = await getPublicImageBinary(kind, id, idx);
    const cacheControl = version
      ? 'public, max-age=31536000, s-maxage=31536000, immutable'
      : 'public, max-age=300, s-maxage=3600, stale-while-revalidate=86400';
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
  let actorUid = '';
  let reservedDayKey = '';
  try {
    const actor = await requireVerifiedActor(req);
    actorUid = actor.uid;
    const slot = await reserveDailyUploadSlot(actorUid, { isAdmin: actor.isAdmin });
    if (slot.reserved) {
      reservedDayKey = slot.dayKey;
    }
    const { buffer, mimeType } = await readUploadedFileBuffer(req, MAX_IMAGE_UPLOAD_BYTES);
    const url = canonicalizePublicR2Url(
      await uploadImageToVercelBlob({
        buffer,
        actorUid,
        claimedMime: mimeType,
      })
    );
    reservedDayKey = '';
    res.setHeader('X-Storage-Provider', isR2BlobUrl(url) ? 'r2' : 'vercel-blob');
    sendJson(res, 200, { url });
  } catch (err) {
    if (actorUid && reservedDayKey) {
      await releaseDailyUploadSlot(actorUid, reservedDayKey);
    }
    handleApiError(res, err, 'Fotoğraf yüklenemedi.');
  }
}

export async function handlePlaces(req: UnifiedRequest, res: UnifiedResponse): Promise<void> {
  try {
    if (req.method === 'GET' || req.method === 'HEAD') {
      if (getQueryParam(req, 'suggestions') === '1') {
        const actor = await requireVerifiedActor(req);
        const placeId = getQueryParam(req, 'placeId').trim() || undefined;
        const result = await listEditSuggestions(actor.uid, actor.isAdmin, placeId);
        res.setHeader('Cache-Control', 'private, no-store');
        res.setHeader('Vary', 'Authorization');
        sendJson(res, 200, result);
        return;
      }

      const publicOnly = getQueryParam(req, 'public') === '1';
      const bypassCdn = Boolean(getQueryParam(req, 't'));
      const hasAuthHeader = Boolean(getBearerToken(req));

      if (publicOnly || !hasAuthHeader) {
        const limitRaw = getQueryParam(req, 'limit');
        const offsetRaw = getQueryParam(req, 'offset');
        const parsedLimit = limitRaw ? Number(limitRaw) : undefined;
        const parsedOffset = offsetRaw ? Number(offsetRaw) : undefined;
        const pagination =
          parsedLimit !== undefined && Number.isFinite(parsedLimit) && parsedLimit > 0
            ? {
                limit: Math.min(Math.max(Math.floor(parsedLimit), 1), 500),
                offset:
                  parsedOffset !== undefined && Number.isFinite(parsedOffset) && parsedOffset >= 0
                    ? Math.floor(parsedOffset)
                    : 0,
              }
            : undefined;
        const places = await getPublicPlacesData(pagination);
        sendCacheableJson(
          req,
          res,
          200,
          { places },
          {
            cacheControl: bypassCdn
              ? 'private, no-cache, must-revalidate'
              : PUBLIC_LIST_CACHE_CONTROL,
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
            : PUBLIC_LIST_CACHE_CONTROL,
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

export async function handleVisits(req: UnifiedRequest, res: UnifiedResponse): Promise<void> {
  if (req.method !== 'POST') {
    methodNotAllowed(res);
    return;
  }
  try {
    const actor = await requireVerifiedActor(req);
    const body = await readJsonBody<{ placeId?: unknown }>(req);
    const result = await incrementPlaceVisit(
      actor.uid,
      typeof body.placeId === 'string' ? body.placeId : ''
    );
    if (!result.ok) {
      res.setHeader('Retry-After', String(Math.ceil(result.retryAfterMs / 1000)));
      sendJson(res, 429, {
        error: result.error,
        placeId: result.placeId,
        count: result.count,
        lastVisitedAt: result.lastVisitedAt,
        nextAllowedAt: result.nextAllowedAt,
        retryAfterMs: result.retryAfterMs,
      });
      return;
    }
    sendJson(res, 200, {
      placeId: result.placeId,
      count: result.count,
      lastVisitedAt: result.lastVisitedAt,
      nextAllowedAt: result.nextAllowedAt,
    });
  } catch (err) {
    handleApiError(res, err, 'Gidilme sayısı güncellenemedi.');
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
    if (req.method === 'GET') {
      const actor = await requireVerifiedActor(req);
      if (!actor.isAdmin) {
        throw new HttpError(403, 'Aktarım durumunu görüntülemek için yönetici yetkisi gerekiyor.');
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
      const counts = await getMigrationCounts(actor.uid);
      sendJson(res, 200, { configured: true, ...counts });
      return;
    }

    if (req.method === 'POST') {
      const actor = await requireVerifiedActor(req);
      if (!actor.isAdmin) {
        throw new HttpError(403, 'Firestore aktarım işlemi için yönetici yetkisi gerekiyor.');
      }
      const body = await readJsonBody<MigrationChunkInput>(req, LARGE_BODY_LIMIT);
      const result = await migrateChunkToTurso(actor.uid, actor.authorName, body);
      sendJson(res, 200, result);
      return;
    }

    methodNotAllowed(res);
  } catch (err) {
    handleApiError(res, err, 'Firestore aktarım işlemi başarısız oldu.');
  }
}

export async function handleBackup(req: UnifiedRequest, res: UnifiedResponse): Promise<void> {
  try {
    if (req.method === 'GET') {
      const actor = await requireVerifiedActor(req);
      if (!actor.isAdmin) {
        throw new HttpError(403, 'Yedek indirme işlemi için yönetici yetkisi gerekiyor.');
      }
      const backup = await exportBackupData(actor.uid);
      sendJson(res, 200, backup);
      return;
    }

    if (req.method === 'POST') {
      const actor = await requireVerifiedActor(req);
      if (!actor.isAdmin) {
        throw new HttpError(403, 'Yedek yükleme işlemi için yönetici yetkisi gerekiyor.');
      }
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

export async function handlePlacesDispatch(
  req: UnifiedRequest,
  res: UnifiedResponse
): Promise<void> {
  const fn = getQueryParam(req, 'fn').trim().toLowerCase();
  if (fn === 'bootstrap') {
    await handleBootstrap(req, res);
    return;
  }
  if (!fn || fn === 'places') {
    await handlePlaces(req, res);
    return;
  }
  sendJson(res, 400, { error: 'Geçersiz mekân işlemi.' });
}

export async function handleReviewsDispatch(
  req: UnifiedRequest,
  res: UnifiedResponse
): Promise<void> {
  const fn = getQueryParam(req, 'fn').trim().toLowerCase();
  if (fn === 'favorites') {
    await handleFavorites(req, res);
    return;
  }
  if (fn === 'visits') {
    await handleVisits(req, res);
    return;
  }
  if (fn === 'review-likes') {
    await handleReviewLikes(req, res);
    return;
  }
  if (fn === 'wishlist') {
    await handleWishlist(req, res);
    return;
  }
  if (!fn || fn === 'reviews') {
    await handleReviews(req, res);
    return;
  }
  sendJson(res, 400, { error: 'Geçersiz yorum işlemi.' });
}

export async function handleAdminPhones(
  req: UnifiedRequest,
  res: UnifiedResponse
): Promise<void> {
  try {
    const actor = await requireVerifiedActor(req);
    if (!actor.isAdmin) {
      throw new HttpError(403, 'Bu işlem için yönetici yetkisi gerekiyor.');
    }

    if (req.method === 'GET') {
      const [data, googlePlacesQuota] = await Promise.all([
        listPlacesMissingPhone(),
        getGooglePlacesMonthlyQuotaStatus(),
      ]);
      const zeroGoogleMode = isZeroGoogleMode();
      const serverKeyConfigured = Boolean(process.env.GOOGLE_MAPS_API_KEY?.trim());
      const clientFallbackConfigured = Boolean(process.env.VITE_GOOGLE_MAPS_API_KEY?.trim());
      const googlePlacesConfigured =
        !zeroGoogleMode && (serverKeyConfigured || clientFallbackConfigured);
      const googlePlacesKeySource: 'server' | 'client_fallback' | 'none' = zeroGoogleMode
        ? 'none'
        : serverKeyConfigured
          ? 'server'
          : clientFallbackConfigured
            ? 'client_fallback'
            : 'none';
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('Vary', 'Authorization');
      sendJson(res, 200, {
        ...data,
        googlePlacesConfigured,
        googlePlacesKeySource,
        googlePlacesQuota,
        zeroGoogleMode,
      });
      return;
    }

    if (req.method === 'POST') {
      const body = await readJsonBody<{
        action?: unknown;
        placeIds?: unknown;
        updates?: unknown;
        skipGooglePlaces?: unknown;
      }>(req);

      const action = typeof body.action === 'string' ? body.action.trim().toLowerCase() : '';
      const zeroGoogleMode = isZeroGoogleMode();
      const adminPaidAllowed =
        !zeroGoogleMode &&
        !body.skipGooglePlaces &&
        checkBurstGuard('paid_api_admin', extractCallerKey(req, actor.uid)).allowed;
      const skipGooglePlaces = !adminPaidAllowed;

      if (action === 'lookup') {
        if (!Array.isArray(body.placeIds) || body.placeIds.length === 0) {
          throw new HttpError(400, 'Taranacak mekân listesi boş.');
        }
        const requestedIds = Array.from(
          new Set(
            body.placeIds
              .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
              .map((id) => id.trim())
          )
        ).slice(0, 6);

        if (requestedIds.length === 0) {
          throw new HttpError(400, 'Geçerli mekân kimliği bulunamadı.');
        }

        const { places } = await listPlacesMissingPhone(requestedIds);
        const results: Array<{
          placeId: string;
          name: string;
          locationArea: string;
          phone: string;
          source: 'google_places' | 'google_maps' | 'osm' | 'none';
          matchedName?: string;
          matchedArea?: string;
          error?: string;
          errorCode?: string;
          errorStatus?: number;
        }> = [];

        const concurrency = 3;
        for (let i = 0; i < places.length; i += concurrency) {
          const chunk = places.slice(i, i + concurrency);
          const chunkResults = await Promise.all(
            chunk.map(async (place) => {
              try {
                const found = await lookupPhoneForPlaceRecord({
                  name: place.name,
                  locationArea: place.locationArea,
                  lat: place.lat,
                  lng: place.lng,
                  mapsUrl: place.mapsUrl,
                  skipGooglePlaces,
                });
                return {
                  placeId: place.id,
                  name: place.name,
                  locationArea: place.locationArea,
                  ...found,
                };
              } catch (err) {
                return {
                  placeId: place.id,
                  name: place.name,
                  locationArea: place.locationArea,
                  phone: '',
                  source: 'none' as const,
                  error: err instanceof Error ? err.message : 'Sorgu başarısız oldu.',
                };
              }
            })
          );
          results.push(...chunkResults);
        }

        const googlePlacesQuota = await getGooglePlacesMonthlyQuotaStatus();
        sendJson(res, 200, { results, googlePlacesQuota });
        return;
      }

      if (action === 'apply') {
        if (!Array.isArray(body.updates) || body.updates.length === 0) {
          throw new HttpError(400, 'Kaydedilecek telefon güncellemesi bulunamadı.');
        }
        const normalizedUpdates = body.updates
          .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
          .map((item) => ({
            placeId: typeof item.placeId === 'string' ? item.placeId : '',
            phone: typeof item.phone === 'string' ? item.phone : '',
          }));
        const result = await applyMissingPhonesBatch(actor.uid, actor.authorName, normalizedUpdates);
        sendJson(res, 200, result);
        return;
      }

      throw new HttpError(400, 'Geçersiz telefon güncelleme işlemi.');
    }

    methodNotAllowed(res);
  } catch (err) {
    handleApiError(res, err, 'Eksik telefon işlemi tamamlanamadı.');
  }
}

export async function handleAdminDispatch(
  req: UnifiedRequest,
  res: UnifiedResponse
): Promise<void> {
  const fn = getQueryParam(req, 'fn').trim().toLowerCase();
  if (fn === 'backup') {
    await handleBackup(req, res);
    return;
  }
  if (fn === 'migrate') {
    await handleMigrate(req, res);
    return;
  }
  if (fn === 'phones') {
    await handleAdminPhones(req, res);
    return;
  }
  sendJson(res, 400, { error: 'Geçersiz yönetim işlemi.' });
}

export async function handleSitemap(req: UnifiedRequest, res: UnifiedResponse): Promise<void> {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    methodNotAllowed(res);
    return;
  }

  let places: Array<{ id: string; updatedAt?: number; createdAt?: number }> = [];
  if (isTursoConfigured()) {
    try {
      const publicPlaces = await getPublicPlacesData({ limit: 500, offset: 0 });
      places = publicPlaces.map((p) => ({
        id: p.id,
        updatedAt: p.updatedAt,
        createdAt: p.createdAt,
      }));
    } catch (err) {
      console.warn('[Sitemap Fallback]', err instanceof Error ? err.message : err);
    }
  }

  const xml = buildSitemapXml(places, CANONICAL_ORIGIN);
  const cacheControl = 'public, max-age=3600, s-maxage=3600, stale-while-revalidate=86400';
  applyResponseHeaders(
    res,
    buildSecurityHeaders({
      isApi: false,
      noIndex: false,
      includeCsp: false,
      includeHsts: isSecureRequest(req),
    })
  );
  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/xml; charset=utf-8');
  res.setHeader('Cache-Control', cacheControl);
  res.setHeader('CDN-Cache-Control', cacheControl);
  res.setHeader('Vercel-CDN-Cache-Control', cacheControl);
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  res.end(xml);
}
