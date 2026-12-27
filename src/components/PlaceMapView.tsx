import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  isClientZeroGoogleMode,
  TEMPORARY_ACCESS_ISSUE_MESSAGE,
} from '../lib/googleMapsGuard';
import {
  AlertCircle,
  AlertTriangle,
  Bookmark,
  Check,
  ChevronRight,
  Coffee,
  Croissant,
  ExternalLink,
  Flame,
  Heart,
  Loader2,
  MapPin,
  Maximize2,
  Minus,
  Navigation,
  Plus,
  RefreshCw,
  Sparkles,
  Star,
  Store,
  Trash2,
  Utensils,
  Wine,
  X,
} from 'lucide-react';
import { GooglePlaceMapCanvas } from './GooglePlaceMapCanvas';
import { PriceRatingDisplay } from './PriceRating';
import { ResilientImage } from './ResilientImage';
import type {
  MapCameraHandle,
  MappedEntry,
  PinTone,
  PlaceMapEntry,
} from '../lib/mapViewTypes';
import {
  formatDistanceLabel,
  haversineDistanceKm,
  isKnownBogusGoogleCenter,
  isValidCoordinatePair,
  isWithinTurkeyBounds,
  parseGoogleMapsUrlLocally,
  resolveGoogleMapsLink,
} from '../lib/mapsLink';
import {
  isLocalDeviceRecord,
  updatePlaceMetadata,
  type CloudActor,
} from '../lib/placeRepository';
import type { AppTheme } from '../lib/theme';
import {
  getCategoryLabel,
  isUnreviewedPlace,
  type PlaceCategory,
  type PlaceItem,
} from '../types/place';

export type { PlaceMapEntry };

export interface PlaceMapViewProps {
  entries: PlaceMapEntry[];
  theme: AppTheme;
  actor: CloudActor | null;
  activeFilter: 'all' | 'wishlist' | 'visited' | 'favorites' | 'explore' | 'mine';
  myReviewedPlaceIds: Set<string>;
  myWishlistPlaceIds: Set<string>;
  favoritePlaceIdSet: Set<string>;
  userCoords: { lat: number; lng: number } | null;
  locatingUser: boolean;
  googleQuotaExceeded?: boolean;
  onRequestUserLocation: () => void;
  onOpenDetail: (place: PlaceItem, options?: { openReviewForm?: boolean }) => void;
  onToggleWishlist: (place: PlaceItem) => void;
  onToggleFavorite: (place: PlaceItem) => void;
  onAddPlace?: () => void;
}

const RESOLVED_COORDS_CACHE_KEY = 'gurme_resolved_map_coords_v2';
const RESOLVED_COORDS_CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const RESOLVED_COORDS_MISS_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const RESOLVED_COORDS_CACHE_MAX = 500;

interface CachedResolvedCoord {
  lat: number | null;
  lng: number | null;
  ts: number;
}

function isUsableMapCoordPair(
  lat: number | null | undefined,
  lng: number | null | undefined
): boolean {
  return (
    isValidCoordinatePair(lat, lng) &&
    !isKnownBogusGoogleCenter(lat as number, lng as number)
  );
}

function readResolvedCoordsCache(): Record<string, CachedResolvedCoord> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(RESOLVED_COORDS_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, CachedResolvedCoord>;
    if (!parsed || typeof parsed !== 'object') return {};
    const now = Date.now();
    const clean: Record<string, CachedResolvedCoord> = {};
    for (const [key, val] of Object.entries(parsed)) {
      if (!val || typeof val.ts !== 'number') continue;
      if (isUsableMapCoordPair(val.lat, val.lng)) {
        if (now - val.ts < RESOLVED_COORDS_CACHE_TTL_MS) {
          clean[key] = val;
        }
      } else if (val.lat === null && val.lng === null && now - val.ts < RESOLVED_COORDS_MISS_TTL_MS) {
        clean[key] = val;
      }
    }
    return clean;
  } catch {
    return {};
  }
}

function writeResolvedCoordsCacheEntry(mapsUrl: string, lat: number | null, lng: number | null): void {
  if (typeof window === 'undefined' || !mapsUrl) return;
  const isHit = isUsableMapCoordPair(lat, lng);
  const isMiss = lat === null && lng === null;
  if (!isHit && !isMiss) return;
  try {
    const cache = readResolvedCoordsCache();
    cache[mapsUrl] = { lat: isHit ? lat : null, lng: isHit ? lng : null, ts: Date.now() };
    const entries = Object.entries(cache);
    if (entries.length > RESOLVED_COORDS_CACHE_MAX) {
      entries.sort((a, b) => b[1].ts - a[1].ts);
      const trimmed: Record<string, CachedResolvedCoord> = {};
      for (const [k, v] of entries.slice(0, RESOLVED_COORDS_CACHE_MAX)) {
        trimmed[k] = v;
      }
      window.localStorage.setItem(RESOLVED_COORDS_CACHE_KEY, JSON.stringify(trimmed));
      return;
    }
    window.localStorage.setItem(RESOLVED_COORDS_CACHE_KEY, JSON.stringify(cache));
  } catch {
    // Ignore quota errors
  }
}


function buildDirectionsUrl(place: PlaceItem, lat?: number, lng?: number): string {
  if (place.mapsUrl && /^https?:\/\//i.test(place.mapsUrl)) {
    return place.mapsUrl;
  }
  if (typeof lat === 'number' && typeof lng === 'number') {
    return `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`;
  }
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(
    [place.name, place.locationArea].filter(Boolean).join(' ')
  )}`;
}

function CategoryThumbIcon({ category, className }: { category: PlaceCategory; className?: string }) {
  const lower = (category || '').toLocaleLowerCase('tr');
  if (lower === 'cafe') return <Coffee className={className} />;
  if (lower === 'pastane' || lower === 'bakery') return <Croissant className={className} />;
  if (lower === 'bar') return <Wine className={className} />;
  if (lower === 'bufe' || lower === 'hamburger' || lower.includes('hamburger')) {
    return <Flame className={className} />;
  }
  if (
    lower === 'esnaf' ||
    lower === 'kasap' ||
    lower === 'sarkuteri' ||
    lower === 'şarküteri' ||
    lower === 'isletme' ||
    lower === 'işletme'
  ) {
    return <Store className={className} />;
  }
  return <Utensils className={className} />;
}

export const PlaceMapView: React.FC<PlaceMapViewProps> = ({
  entries,
  theme,
  actor,
  activeFilter,
  myReviewedPlaceIds,
  myWishlistPlaceIds,
  favoritePlaceIdSet,
  userCoords,
  locatingUser,
  googleQuotaExceeded = false,
  onRequestUserLocation,
  onOpenDetail,
  onToggleWishlist,
  onToggleFavorite,
  onAddPlace,
}) => {
  const cameraRef = useRef<MapCameraHandle | null>(null);
  const attemptedAutoResolveRef = useRef<Set<string>>(new Set());
  const isMountedRef = useRef<boolean>(true);
  const autoResolveRunningRef = useRef<boolean>(false);
  const autoResolveControllerRef = useRef<AbortController | null>(null);
  const actorRef = useRef(actor);
  actorRef.current = actor;
  const canPersistRecordRef = useRef<(place: PlaceItem) => boolean>(() => false);

  const zeroGoogleActive = isClientZeroGoogleMode();
  const googleMapsApiKey = zeroGoogleActive
    ? ''
    : (import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string | undefined)?.trim() || '';
  const canRenderGoogleMap = Boolean(googleMapsApiKey) && !googleQuotaExceeded;

  const [selectedPlaceId, setSelectedPlaceId] = useState<string | null>(null);
  const [selectedClusterIds, setSelectedClusterIds] = useState<string[] | null>(null);
  const [previewImgError, setPreviewImgError] = useState(false);
  const [showCarousel, setShowCarousel] = useState(true);
  const [showMissingPanel, setShowMissingPanel] = useState(false);
  const [showSuspiciousPanel, setShowSuspiciousPanel] = useState(false);
  const [resolvingOutlierId, setResolvingOutlierId] = useState<string | null>(null);
  const [outlierStatusMsg, setOutlierStatusMsg] = useState<string | null>(null);
  const healedLocalMismatchRef = useRef<Set<string>>(new Set());
  const [backfillingCoords, setBackfillingCoords] = useState(false);
  const [backfillProgress, setBackfillProgress] = useState<{ done: number; total: number } | null>(
    null
  );
  const [autoResolveProgress, setAutoResolveProgress] = useState<{
    done: number;
    total: number;
  } | null>(null);
  const [autoResolveTick, setAutoResolveTick] = useState(0);
  const [backfillStatusMsg, setBackfillStatusMsg] = useState<string | null>(null);
  const [resolvedUrlCoords, setResolvedUrlCoords] = useState<Record<string, { lat: number; lng: number }>>(
    () => {
      const cached = readResolvedCoordsCache();
      const out: Record<string, { lat: number; lng: number }> = {};
      for (const [url, item] of Object.entries(cached)) {
        if (isUsableMapCoordPair(item.lat, item.lng)) {
          out[url] = { lat: item.lat as number, lng: item.lng as number };
        }
      }
      return out;
    }
  );

  const isDarkMap = theme === 'black' || theme === 'gray';

  const { mappedEntries, unmappedEntries, localHealTargets } = useMemo(() => {
    const mapped: MappedEntry[] = [];
    const unmapped: PlaceMapEntry[] = [];
    const healTargets: Array<{ place: PlaceItem; lat: number; lng: number }> = [];

    for (const entry of entries) {
      const { place } = entry;
      const dbHasCoords = isValidCoordinatePair(place.lat, place.lng);
      const dbIsBogusCenter =
        dbHasCoords && isKnownBogusGoogleCenter(place.lat as number, place.lng as number);
      const parsedLocal = place.mapsUrl ? parseGoogleMapsUrlLocally(place.mapsUrl) : {};
      const localHasCoords = isUsableMapCoordPair(parsedLocal.lat, parsedLocal.lng);

      let resolvedLat: number | null | undefined = dbIsBogusCenter ? null : place.lat;
      let resolvedLng: number | null | undefined = dbIsBogusCenter ? null : place.lng;

      if (
        localHasCoords &&
        isUsableMapCoordPair(resolvedLat, resolvedLng) &&
        haversineDistanceKm(
          resolvedLat as number,
          resolvedLng as number,
          parsedLocal.lat as number,
          parsedLocal.lng as number
        ) > 2
      ) {
        resolvedLat = parsedLocal.lat as number;
        resolvedLng = parsedLocal.lng as number;
        healTargets.push({ place, lat: resolvedLat, lng: resolvedLng });
      }

      if (!isUsableMapCoordPair(resolvedLat, resolvedLng) && place.mapsUrl) {
        if (localHasCoords) {
          resolvedLat = parsedLocal.lat as number;
          resolvedLng = parsedLocal.lng as number;
          if (dbIsBogusCenter) {
            healTargets.push({ place, lat: resolvedLat, lng: resolvedLng });
          }
        } else {
          const cached = resolvedUrlCoords[place.mapsUrl];
          if (cached && isUsableMapCoordPair(cached.lat, cached.lng)) {
            resolvedLat = cached.lat;
            resolvedLng = cached.lng;
          }
        }
      }

      if (!isUsableMapCoordPair(resolvedLat, resolvedLng)) {
        unmapped.push(entry);
        continue;
      }

      const isUnreviewed = isUnreviewedPlace(place);
      const isMyReviewed = actor
        ? (place.ownerId === actor.uid && place.visitStatus === 'visited') ||
          myReviewedPlaceIds.has(place.id)
        : false;
      const isMarkedWishlist = actor ? myWishlistPlaceIds.has(place.id) : false;
      const isFavorited = Boolean(actor && !isUnreviewed && favoritePlaceIdSet.has(place.id));

      let tone: PinTone = 'neutral';
      if (isFavorited) {
        tone = 'favorite';
      } else if (actor && (activeFilter === 'wishlist' || (isMarkedWishlist && !isMyReviewed))) {
        tone = 'wishlist';
      } else if (isMyReviewed) {
        tone = 'visited';
      }

      mapped.push({
        ...entry,
        lat: resolvedLat as number,
        lng: resolvedLng as number,
        tone,
        isWishlistPlace: isUnreviewed,
        isMyReviewed,
        isMarkedWishlist,
        isFavorited,
      });
    }

    return { mappedEntries: mapped, unmappedEntries: unmapped, localHealTargets: healTargets };
  }, [
    entries,
    resolvedUrlCoords,
    actor,
    activeFilter,
    myReviewedPlaceIds,
    myWishlistPlaceIds,
    favoritePlaceIdSet,
  ]);

  const outOfTurkeyEntries = useMemo(
    () => mappedEntries.filter((entry) => !isWithinTurkeyBounds(entry.lat, entry.lng)),
    [mappedEntries]
  );

  const turkeyEntries = useMemo(
    () => mappedEntries.filter((entry) => isWithinTurkeyBounds(entry.lat, entry.lng)),
    [mappedEntries]
  );

  const mappedById = useMemo(() => {
    const map = new Map<string, MappedEntry>();
    for (const item of mappedEntries) {
      map.set(item.place.id, item);
    }
    return map;
  }, [mappedEntries]);

  const selectedEntry = useMemo(
    () => (selectedPlaceId ? mappedById.get(selectedPlaceId) || null : null),
    [selectedPlaceId, mappedById]
  );

  const selectedClusterEntries = useMemo(() => {
    if (!selectedClusterIds || selectedClusterIds.length === 0) return [];
    return selectedClusterIds
      .map((id) => mappedById.get(id))
      .filter((item): item is MappedEntry => Boolean(item));
  }, [selectedClusterIds, mappedById]);

  useEffect(() => {
    setPreviewImgError(false);
  }, [selectedEntry?.place.id, selectedEntry?.place.coverImage]);

  useEffect(() => {
    if (selectedPlaceId && !mappedById.has(selectedPlaceId)) {
      setSelectedPlaceId(null);
    }
  }, [selectedPlaceId, mappedById]);

  const editableWithMapsUrl = useMemo(() => {
    return unmappedEntries.filter(({ place }) => {
      const hasMaps = Boolean(place.mapsUrl && /^https?:\/\//i.test(place.mapsUrl));
      if (!hasMaps) return false;
      if (actor) {
        return Boolean(actor.isAdmin || place.ownerId === actor.uid);
      }
      return isLocalDeviceRecord(place.ownerId);
    });
  }, [unmappedEntries, actor]);

  const canPersistRecord = useCallback(
    (place: PlaceItem) => {
      if (actor) {
        return Boolean(actor.isAdmin || place.ownerId === actor.uid);
      }
      return isLocalDeviceRecord(place.ownerId);
    },
    [actor]
  );
  canPersistRecordRef.current = canPersistRecord;

  useEffect(() => {
    if (localHealTargets.length === 0) return;
    for (const target of localHealTargets) {
      if (!canPersistRecord(target.place)) continue;
      const key = `${target.place.id}:${target.lat.toFixed(5)}:${target.lng.toFixed(5)}`;
      if (healedLocalMismatchRef.current.has(key)) continue;
      healedLocalMismatchRef.current.add(key);
      const isWishlist =
        target.place.visitStatus === 'wishlist' && target.place.reviewCount === 0;
      void updatePlaceMetadata(
        actor,
        target.place.id,
        {
          lat: target.lat,
          lng: target.lng,
          preserveUpdatedAt: true,
        },
        isWishlist
      ).catch(() => {});
    }
  }, [localHealTargets, canPersistRecord, actor]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      autoResolveControllerRef.current?.abort();
      autoResolveControllerRef.current = null;
    };
  }, []);

  // Automatically resolve coordinates in the background for records that already have a Google Maps link
  const unmappedWithMapsUrl = useMemo(() => {
    const cached = readResolvedCoordsCache();
    return unmappedEntries
      .map((e) => e.place)
      .filter(
        (p) =>
          Boolean(p.mapsUrl && /^https?:\/\//i.test(p.mapsUrl)) &&
          !cached[p.mapsUrl] &&
          !attemptedAutoResolveRef.current.has(`${p.id}:${p.mapsUrl}`)
      );
  }, [unmappedEntries]);

  useEffect(() => {
    if (autoResolveRunningRef.current || unmappedWithMapsUrl.length === 0) return;

    autoResolveRunningRef.current = true;
    const controller = new AbortController();
    autoResolveControllerRef.current = controller;

    const queue = unmappedWithMapsUrl.slice(0, 40);
    for (const item of queue) {
      attemptedAutoResolveRef.current.add(`${item.id}:${item.mapsUrl}`);
    }

    const total = queue.length;
    let done = 0;
    let cursor = 0;
    setAutoResolveProgress({ done: 0, total });

    const worker = async () => {
      while (isMountedRef.current && !controller.signal.aborted) {
        const idx = cursor;
        cursor += 1;
        if (idx >= queue.length) break;

        const place = queue[idx];
        try {
          const resolved = await resolveGoogleMapsLink(place.mapsUrl, controller.signal, {
            name: place.name,
            locationArea: place.locationArea,
          });
          if (!isMountedRef.current || controller.signal.aborted) break;

          if (resolved && isUsableMapCoordPair(resolved.lat, resolved.lng)) {
            const lat = resolved.lat as number;
            const lng = resolved.lng as number;
            writeResolvedCoordsCacheEntry(place.mapsUrl, lat, lng);
            setResolvedUrlCoords((prev) => {
              const existing = prev[place.mapsUrl];
              if (existing && existing.lat === lat && existing.lng === lng) return prev;
              return { ...prev, [place.mapsUrl]: { lat, lng } };
            });

            if (canPersistRecordRef.current(place)) {
              const isWishlist = place.visitStatus === 'wishlist' && place.reviewCount === 0;
              void updatePlaceMetadata(
                actorRef.current,
                place.id,
                {
                  lat,
                  lng,
                  ...(!place.locationArea && resolved.locationArea
                    ? { locationArea: resolved.locationArea }
                    : {}),
                  preserveUpdatedAt: true,
                },
                isWishlist
              ).catch(() => {});
            }
          } else {
            writeResolvedCoordsCacheEntry(place.mapsUrl, null, null);
            if (
              canPersistRecordRef.current(place) &&
              isValidCoordinatePair(place.lat, place.lng) &&
              isKnownBogusGoogleCenter(place.lat as number, place.lng as number)
            ) {
              const isWishlist = place.visitStatus === 'wishlist' && place.reviewCount === 0;
              void updatePlaceMetadata(
                actorRef.current,
                place.id,
                {
                  lat: null,
                  lng: null,
                  preserveUpdatedAt: true,
                },
                isWishlist
              ).catch(() => {});
            }
          }
        } catch {
          // Ignore transient lookup failures
        } finally {
          done += 1;
          if (isMountedRef.current) {
            setAutoResolveProgress(done >= total ? null : { done, total });
          }
        }
      }
    };

    const workerCount = Math.min(2, queue.length);
    void Promise.all(Array.from({ length: workerCount }, () => worker())).finally(() => {
      autoResolveRunningRef.current = false;
      if (autoResolveControllerRef.current === controller) {
        autoResolveControllerRef.current = null;
      }
      if (isMountedRef.current) {
        setAutoResolveProgress(null);
        setAutoResolveTick((t) => t + 1);
      }
    });
  }, [unmappedWithMapsUrl, autoResolveTick]);

  const handleSelectPlaceFromMap = useCallback((placeId: string | null) => {
    setShowMissingPanel(false);
    setShowSuspiciousPanel(false);
    setSelectedPlaceId(placeId);
  }, []);

  const handleSelectClusterFromMap = useCallback((placeIds: string[] | null) => {
    setShowMissingPanel(false);
    setShowSuspiciousPanel(false);
    setSelectedClusterIds(placeIds);
  }, []);

  const handleMapCanvasClick = useCallback(() => {
    setSelectedPlaceId(null);
    setSelectedClusterIds(null);
    setShowMissingPanel(false);
    setShowSuspiciousPanel(false);
  }, []);

  const handleFitAll = () => {
    cameraRef.current?.fitAll(
      turkeyEntries.length > 0 ? turkeyEntries : mappedEntries,
      userCoords
    );
  };

  const handleCenterOnUser = () => {
    if (userCoords && cameraRef.current) {
      cameraRef.current.panToUser(userCoords);
      return;
    }
    onRequestUserLocation();
  };

  const handleFocusOutlierOnMap = (entry: MappedEntry) => {
    setShowSuspiciousPanel(false);
    setSelectedClusterIds(null);
    setSelectedPlaceId(entry.place.id);
    cameraRef.current?.focusEntry(entry);
  };

  const handleResolveOutlier = async (entry: MappedEntry) => {
    const { place } = entry;
    if (resolvingOutlierId) return;
    setResolvingOutlierId(place.id);
    setOutlierStatusMsg(null);
    const isWishlist = place.visitStatus === 'wishlist' && place.reviewCount === 0;
    try {
      let nextLat: number | null = null;
      let nextLng: number | null = null;
      let nextArea = '';

      if (place.mapsUrl && /^https?:\/\//i.test(place.mapsUrl)) {
        const resolved = await resolveGoogleMapsLink(place.mapsUrl, undefined, {
          name: place.name,
          locationArea: place.locationArea,
        });
        if (
          resolved &&
          isUsableMapCoordPair(resolved.lat, resolved.lng) &&
          isWithinTurkeyBounds(resolved.lat as number, resolved.lng as number)
        ) {
          nextLat = resolved.lat as number;
          nextLng = resolved.lng as number;
          nextArea = resolved.locationArea || '';
        }
      }

      if (nextLat !== null && nextLng !== null) {
        if (place.mapsUrl) {
          writeResolvedCoordsCacheEntry(place.mapsUrl, nextLat, nextLng);
          setResolvedUrlCoords((prev) => ({
            ...prev,
            [place.mapsUrl]: { lat: nextLat as number, lng: nextLng as number },
          }));
        }
        if (canPersistRecord(place)) {
          await updatePlaceMetadata(
            actor,
            place.id,
            {
              lat: nextLat,
              lng: nextLng,
              ...(!place.locationArea && nextArea ? { locationArea: nextArea } : {}),
              preserveUpdatedAt: true,
            },
            isWishlist
          );
        }
        setOutlierStatusMsg(`${place.name} için doğru Türkiye konumu güncellendi.`);
      } else {
        if (place.mapsUrl) {
          writeResolvedCoordsCacheEntry(place.mapsUrl, null, null);
        }
        if (canPersistRecord(place)) {
          await updatePlaceMetadata(
            actor,
            place.id,
            {
              lat: null,
              lng: null,
              preserveUpdatedAt: true,
            },
            isWishlist
          );
          setOutlierStatusMsg(
            `${place.name} için hatalı dış konum temizlendi; karttan doğru linki veya koordinatı girebilirsiniz.`
          );
        } else {
          setOutlierStatusMsg(
            `${place.name} için bağlantıdan kesin Türkiye koordinatı alınamadı.`
          );
        }
      }
    } catch {
      setOutlierStatusMsg('Konum yeniden taranırken bir sorun oluştu.');
    } finally {
      setResolvingOutlierId(null);
    }
  };

  const handleClearOutlierCoords = async (entry: MappedEntry) => {
    const { place } = entry;
    if (resolvingOutlierId || !canPersistRecord(place)) return;
    setResolvingOutlierId(place.id);
    setOutlierStatusMsg(null);
    const isWishlist = place.visitStatus === 'wishlist' && place.reviewCount === 0;
    try {
      if (place.mapsUrl) {
        writeResolvedCoordsCacheEntry(place.mapsUrl, null, null);
      }
      await updatePlaceMetadata(
        actor,
        place.id,
        {
          lat: null,
          lng: null,
          preserveUpdatedAt: true,
        },
        isWishlist
      );
      setOutlierStatusMsg(
        `${place.name} kaydının hatalı koordinatı temizlendi.`
      );
    } catch {
      setOutlierStatusMsg('Koordinat temizlenemedi.');
    } finally {
      setResolvingOutlierId(null);
    }
  };

  const handleBackfillMissingCoords = async () => {
    if (backfillingCoords || editableWithMapsUrl.length === 0) return;
    setBackfillingCoords(true);
    setBackfillStatusMsg(null);
    const targets = editableWithMapsUrl.slice(0, 35);
    setBackfillProgress({ done: 0, total: targets.length });

    let updatedCount = 0;
    for (let i = 0; i < targets.length; i += 1) {
      const { place } = targets[i];
      try {
        const resolved = await resolveGoogleMapsLink(place.mapsUrl, undefined, {
          name: place.name,
          locationArea: place.locationArea,
        });
        if (resolved && isUsableMapCoordPair(resolved.lat, resolved.lng)) {
          const lat = resolved.lat as number;
          const lng = resolved.lng as number;
          writeResolvedCoordsCacheEntry(place.mapsUrl, lat, lng);
          setResolvedUrlCoords((prev) => ({
            ...prev,
            [place.mapsUrl]: { lat, lng },
          }));
          const isWishlist = place.visitStatus === 'wishlist' && place.reviewCount === 0;
          await updatePlaceMetadata(
            actor,
            place.id,
            {
              lat,
              lng,
              ...(!place.locationArea && resolved.locationArea
                ? { locationArea: resolved.locationArea }
                : {}),
              preserveUpdatedAt: true,
            },
            isWishlist
          );
          updatedCount += 1;
        }
      } catch {
        // Skip failed record and continue
      }
      setBackfillProgress({ done: i + 1, total: targets.length });
    }

    setBackfillingCoords(false);
    setBackfillProgress(null);
    setBackfillStatusMsg(
      updatedCount > 0
        ? `${updatedCount} kaydın konumu haritaya eklendi.`
        : 'Harita bağlantılarından yeni koordinat çözümlenemedi.'
    );
  };

  return (
    <div className="relative isolate z-0 rounded-2xl border border-[var(--app-border)] bg-[var(--app-surface)] overflow-hidden shadow-xs">
      {/* Top Map Status & Missing Coords Summary */}
      <div className="px-3.5 py-2.5 border-b border-[var(--app-border)] bg-[var(--app-surface)] flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-2 text-slate-600 dark:text-zinc-300 tabular-nums">
          <span className="inline-flex items-center gap-1.5 font-semibold text-slate-900 dark:text-zinc-100">
            <MapPin className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400 shrink-0" />
            <span>
              {mappedEntries.length} / {entries.length} mekan haritada
            </span>
          </span>
          {autoResolveProgress && (
            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
              <Loader2 className="w-3 h-3 animate-spin shrink-0" />
              <span>
                Konumlar taranıyor ({autoResolveProgress.done}/{autoResolveProgress.total})
              </span>
            </span>
          )}
          {unmappedEntries.length > 0 && (
            <>
              <span aria-hidden="true" className="text-slate-300 dark:text-zinc-600">
                ·
              </span>
              <button
                type="button"
                onClick={() => {
                  setShowMissingPanel((prev) => !prev);
                  setShowSuspiciousPanel(false);
                }}
                className={`min-h-[30px] px-2 py-1 rounded-lg inline-flex items-center gap-1 font-medium transition-colors cursor-pointer ${
                  showMissingPanel
                    ? 'bg-amber-500/15 text-amber-800 dark:text-amber-200'
                    : 'text-amber-700 dark:text-amber-300 hover:bg-amber-500/10'
                }`}
              >
                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                <span>Konumu eksik ({unmappedEntries.length})</span>
              </button>
            </>
          )}
          {outOfTurkeyEntries.length > 0 && (
            <>
              <span aria-hidden="true" className="text-slate-300 dark:text-zinc-600">
                ·
              </span>
              <button
                type="button"
                onClick={() => {
                  setShowSuspiciousPanel((prev) => !prev);
                  setShowMissingPanel(false);
                }}
                className={`min-h-[30px] px-2 py-1 rounded-lg inline-flex items-center gap-1 font-medium transition-colors cursor-pointer ${
                  showSuspiciousPanel
                    ? 'bg-rose-500/15 text-rose-800 dark:text-rose-200'
                    : 'text-rose-700 dark:text-rose-300 hover:bg-rose-500/10'
                }`}
              >
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                <span>Türkiye dışı konum ({outOfTurkeyEntries.length})</span>
              </button>
            </>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-500 dark:text-zinc-400">
          <span className="hidden sm:inline-flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-full bg-sky-600 inline-block" aria-hidden="true" />
            Gittiklerim
          </span>
          <span className="hidden sm:inline-flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-full bg-rose-600 inline-block" aria-hidden="true" />
            Favorim
          </span>
          <span className="hidden sm:inline-flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-full bg-orange-600 inline-block" aria-hidden="true" />
            Gideceklerim
          </span>
          <span className="hidden sm:inline-flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-full bg-emerald-700 inline-block" aria-hidden="true" />
            Keşfet
          </span>
        </div>
      </div>

      {/* Expandable Missing Coordinates Panel */}
      {showMissingPanel && unmappedEntries.length > 0 && (
        <div className="border-b border-[var(--app-border)] bg-[var(--app-surface-soft)] px-3.5 py-3 space-y-2.5 max-h-64 overflow-y-auto">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-slate-600 dark:text-zinc-300 leading-relaxed">
              Koordinatı bulunmayan kayıtlar haritada gösterilmez. Bir kayda dokunup Google Haritalar linki ekleyerek haritaya dahil edebilirsiniz.
            </p>
            <div className="flex items-center gap-2 shrink-0">
              {editableWithMapsUrl.length > 0 && (
                <button
                  type="button"
                  disabled={backfillingCoords}
                  onClick={() => void handleBackfillMissingCoords()}
                  className="min-h-[34px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-700 text-white text-xs font-semibold hover:bg-emerald-800 disabled:opacity-60 transition-colors cursor-pointer"
                >
                  {backfillingCoords ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                  ) : (
                    <Sparkles className="w-3.5 h-3.5 shrink-0" />
                  )}
                  <span>
                    {backfillProgress
                      ? `${backfillProgress.done}/${backfillProgress.total} tamamlanıyor...`
                      : `Linkten Konum Tamamla (${Math.min(editableWithMapsUrl.length, 35)})`}
                  </span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowMissingPanel(false)}
                aria-label="Konumu eksik listesini kapat"
                className="min-h-[34px] min-w-[34px] flex items-center justify-center rounded-lg text-slate-500 dark:text-zinc-400 hover:bg-[var(--app-surface-subtle)]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {backfillStatusMsg && (
            <p className="text-xs font-medium text-emerald-700 dark:text-emerald-300">
              {backfillStatusMsg}
            </p>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-1.5">
            {unmappedEntries.slice(0, 30).map(({ place }) => (
              <button
                key={place.id}
                type="button"
                onClick={() => onOpenDetail(place)}
                className="min-h-[40px] px-2.5 py-1.5 rounded-xl border border-[var(--app-border)] bg-[var(--app-surface)] hover:bg-[var(--app-surface-subtle)] text-left flex items-center justify-between gap-2 transition-colors cursor-pointer"
              >
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-slate-900 dark:text-zinc-100 truncate">
                    {place.name}
                  </p>
                  <p className="text-[11px] text-slate-500 dark:text-zinc-400 truncate">
                    {[getCategoryLabel(place.category), place.locationArea]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                </div>
                <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
              </button>
            ))}
          </div>
          {unmappedEntries.length > 30 && (
            <p className="text-[11px] text-slate-500 dark:text-zinc-400">
              Ve {unmappedEntries.length - 30} kayıt daha… Arama veya bölge filtresiyle daraltabilirsiniz.
            </p>
          )}
        </div>
      )}

      {/* Expandable Out-of-Turkey Suspicious Coordinates Panel */}
      {showSuspiciousPanel && outOfTurkeyEntries.length > 0 && (
        <div className="border-b border-[var(--app-border)] bg-[var(--app-surface-soft)] px-3.5 py-3 space-y-2.5 max-h-72 overflow-y-auto">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-slate-600 dark:text-zinc-300 leading-relaxed">
              Bu kayıtların koordinatı Türkiye sınırları dışında görünüyor. Bağlantıyı yeniden tarayabilir, hatalı pini temizleyebilir veya detaydan doğru konumu girebilirsiniz.
            </p>
            <button
              type="button"
              onClick={() => setShowSuspiciousPanel(false)}
              aria-label="Türkiye dışı konum listesini kapat"
              className="min-h-[34px] min-w-[34px] flex items-center justify-center rounded-lg text-slate-500 dark:text-zinc-400 hover:bg-[var(--app-surface-subtle)] shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {outlierStatusMsg && (
            <p className="text-xs font-medium text-emerald-700 dark:text-emerald-300">
              {outlierStatusMsg}
            </p>
          )}

          <div className="space-y-1.5">
            {outOfTurkeyEntries.map((entry) => {
              const { place } = entry;
              const isBusy = resolvingOutlierId === place.id;
              const canEdit = canPersistRecord(place);
              return (
                <div
                  key={place.id}
                  className="rounded-xl border border-[var(--app-border)] bg-[var(--app-surface)] px-3 py-2 flex flex-wrap items-center justify-between gap-2"
                >
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-semibold text-slate-900 dark:text-zinc-100 truncate">
                      {place.name}
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-zinc-400 truncate font-mono tabular-nums">
                      {[getCategoryLabel(place.category), place.locationArea]
                        .filter(Boolean)
                        .join(' · ')}
                      {(place.locationArea || place.category) ? ' · ' : ''}
                      {entry.lat.toFixed(4)}, {entry.lng.toFixed(4)}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleFocusOutlierOnMap(entry)}
                      className="min-h-[32px] px-2.5 py-1 rounded-lg border border-[var(--app-border)] bg-[var(--app-surface-soft)] text-[11px] font-medium text-slate-700 dark:text-zinc-200 hover:bg-[var(--app-surface-subtle)] cursor-pointer"
                    >
                      Haritada Göster
                    </button>
                    {canEdit && place.mapsUrl && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleResolveOutlier(entry)}
                        className="min-h-[32px] inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-700 text-white text-[11px] font-semibold hover:bg-emerald-800 disabled:opacity-50 cursor-pointer"
                      >
                        {isBusy ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <RefreshCw className="w-3 h-3" />
                        )}
                        <span>Yeniden Tara</span>
                      </button>
                    )}
                    {canEdit && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleClearOutlierCoords(entry)}
                        title="Hatalı koordinatı temizle"
                        aria-label={`${place.name} koordinatını temizle`}
                        className="min-h-[32px] inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-rose-200 dark:border-rose-400/35 bg-rose-50/70 dark:bg-rose-500/15 text-rose-700 dark:text-rose-300 text-[11px] font-medium hover:bg-rose-100 dark:hover:bg-rose-500/25 disabled:opacity-50 cursor-pointer"
                      >
                        <Trash2 className="w-3 h-3" />
                        <span>Temizle</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onOpenDetail(place)}
                      className="min-h-[32px] px-2.5 py-1 rounded-lg border border-[var(--app-border)] bg-[var(--app-surface)] text-[11px] font-semibold text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-500/15 cursor-pointer"
                    >
                      Düzelt
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Map Canvas Container */}
      <div className="relative isolate z-0 h-[calc(100dvh-285px)] min-h-[430px] max-h-[680px] lg:h-[calc(100vh-250px)] lg:min-h-[540px] lg:max-h-[780px] w-full">
        {canRenderGoogleMap ? (
          <GooglePlaceMapCanvas
            ref={cameraRef}
            apiKey={googleMapsApiKey}
            mappedEntries={mappedEntries}
            turkeyEntries={turkeyEntries}
            activeFilter={activeFilter}
            isDarkMap={isDarkMap}
            userCoords={userCoords}
            selectedPlaceId={selectedPlaceId}
            onSelectPlace={handleSelectPlaceFromMap}
            onSelectCluster={handleSelectClusterFromMap}
            onMapClick={handleMapCanvasClick}
          />
        ) : (
          <div className="h-full w-full flex items-center justify-center p-4 bg-[var(--app-surface-subtle)]">
            <div className="max-w-sm w-full rounded-2xl border border-[var(--app-border)] bg-[var(--app-surface)] p-5 text-center space-y-2 shadow-sm">
              <div className="w-10 h-10 rounded-xl bg-amber-500/12 text-amber-700 dark:text-amber-300 flex items-center justify-center mx-auto">
                <AlertCircle className="w-5 h-5" />
              </div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                {zeroGoogleActive
                  ? 'Harita servisi geçici olarak kapalı'
                  : googleQuotaExceeded
                    ? 'Harita servisi geçici olarak beklemede'
                    : 'Google Maps anahtarı bulunamadı'}
              </h3>
              <p className="text-xs text-slate-600 dark:text-zinc-300 leading-relaxed">
                {zeroGoogleActive
                  ? 'Ücretsiz/yerel mod aktif olduğu için Google Haritalar çağrısı yapılmıyor. Mekân listesini ve filtreleri kullanmaya devam edebilirsiniz.'
                  : googleQuotaExceeded
                    ? TEMPORARY_ACCESS_ISSUE_MESSAGE
                    : 'Haritayı görüntülemek için VITE_GOOGLE_MAPS_API_KEY ortam değişkeni tanımlanmalıdır.'}
              </p>
            </div>
          </div>
        )}

        {/* Floating Map Controls (Top-Right) */}
        <div className="absolute top-3 right-3 z-20 flex flex-col gap-1.5">
          <div className="rounded-xl border border-[var(--app-border)] bg-[var(--app-surface-translucent)] backdrop-blur-md shadow-md overflow-hidden flex flex-col">
            <button
              type="button"
              onClick={() => cameraRef.current?.zoomIn()}
              aria-label="Haritayı yakınlaştır"
              title="Yakınlaştır"
              className="w-10 h-10 flex items-center justify-center text-slate-700 dark:text-zinc-200 hover:bg-[var(--app-surface-subtle)] border-b border-[var(--app-border)] transition-colors cursor-pointer"
            >
              <Plus className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => cameraRef.current?.zoomOut()}
              aria-label="Haritayı uzaklaştır"
              title="Uzaklaştır"
              className="w-10 h-10 flex items-center justify-center text-slate-700 dark:text-zinc-200 hover:bg-[var(--app-surface-subtle)] transition-colors cursor-pointer"
            >
              <Minus className="w-4 h-4" />
            </button>
          </div>

          <button
            type="button"
            onClick={handleCenterOnUser}
            disabled={locatingUser}
            aria-label="Konumuma odaklan"
            title="Konumuma Git"
            className={`w-10 h-10 rounded-xl border shadow-md backdrop-blur-md flex items-center justify-center transition-colors cursor-pointer ${
              userCoords
                ? 'bg-sky-600 text-white border-sky-500 hover:bg-sky-700'
                : 'bg-[var(--app-surface-translucent)] border-[var(--app-border)] text-slate-700 dark:text-zinc-200 hover:bg-[var(--app-surface-subtle)]'
            }`}
          >
            {locatingUser ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Navigation className="w-4 h-4" />
            )}
          </button>

          {mappedEntries.length > 0 && (
            <button
              type="button"
              onClick={handleFitAll}
              aria-label="Tüm mekanları sığdır"
              title="Tümünü Sığdır"
              className="w-10 h-10 rounded-xl border border-[var(--app-border)] bg-[var(--app-surface-translucent)] backdrop-blur-md shadow-md flex items-center justify-center text-slate-700 dark:text-zinc-200 hover:bg-[var(--app-surface-subtle)] transition-colors cursor-pointer"
            >
              <Maximize2 className="w-4 h-4" />
            </button>
          )}
        </div>

        {/* Empty Map Overlay when no mappable places match filter */}
        {mappedEntries.length === 0 && (
          <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center p-4">
            <div className="pointer-events-auto max-w-sm w-full rounded-2xl border border-[var(--app-border)] bg-[var(--app-surface-translucent)] backdrop-blur-md p-5 text-center space-y-3 shadow-xl">
              <div className="w-11 h-11 rounded-2xl bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 flex items-center justify-center mx-auto">
                <MapPin className="w-5 h-5" />
              </div>
              <div className="space-y-1">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                  {entries.length === 0
                    ? 'Bu filtrede haritada gösterilecek mekân yok'
                    : 'Bu listedeki mekânların konum koordinatı eksik'}
                </h3>
                <p className="text-xs text-slate-600 dark:text-zinc-300 leading-relaxed">
                  {entries.length === 0
                    ? 'Farklı bir sekme veya bölge seçebilir ya da yeni bir mekân ekleyebilirsiniz.'
                    : 'Yukarıdaki "Konumu eksik" listesinden mekân açıp Google Haritalar linki ekleyebilirsiniz.'}
                </p>
              </div>
              {entries.length === 0 && onAddPlace && (
                <button
                  type="button"
                  onClick={onAddPlace}
                  className="min-h-[40px] inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-700 text-white text-xs font-semibold hover:bg-emerald-800 transition-colors cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  <span>Yeni Mekan Ekle</span>
                </button>
              )}
            </div>
          </div>
        )}

        {/* Selected Single Place Preview Card */}
        {selectedEntry && (
          <div
            role="region"
            aria-label={`${selectedEntry.place.name} önizleme kartı`}
            className="absolute bottom-3 left-3 right-3 sm:left-4 sm:right-auto sm:w-[410px] z-30 rounded-2xl border border-[var(--app-border)] bg-[var(--app-surface)]/95 backdrop-blur-md shadow-2xl p-3.5 space-y-3"
          >
            <div className="flex items-start gap-3">
              {/* Thumbnail */}
              <button
                type="button"
                onClick={() => onOpenDetail(selectedEntry.place)}
                className="w-20 h-20 rounded-xl overflow-hidden border border-[var(--app-border)] bg-[var(--app-surface-subtle)] shrink-0 flex items-center justify-center cursor-pointer"
              >
                {selectedEntry.place.coverImage && !previewImgError ? (
                  <ResilientImage
                    src={selectedEntry.place.coverImage}
                    alt={selectedEntry.place.name}
                    loading="lazy"
                    decoding="async"
                    referrerPolicy="no-referrer"
                    onPermanentError={() => setPreviewImgError(true)}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <CategoryThumbIcon
                    category={selectedEntry.place.category}
                    className="w-7 h-7 text-slate-400 dark:text-zinc-500"
                  />
                )}
              </button>

              {/* Details */}
              <div className="flex-1 min-w-0 space-y-1">
                <div className="flex items-start justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => onOpenDetail(selectedEntry.place)}
                    className="text-left min-w-0 flex-1 cursor-pointer"
                  >
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-zinc-100 truncate hover:text-emerald-700 dark:hover:text-emerald-400">
                      {selectedEntry.place.name}
                    </h3>
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedPlaceId(null)}
                    aria-label="Önizlemeyi kapat"
                    className="min-h-[32px] min-w-[32px] -mt-1 -mr-1 flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-zinc-200 hover:bg-[var(--app-surface-subtle)] shrink-0"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                <p className="text-xs text-slate-500 dark:text-zinc-400 truncate">
                  {[
                    getCategoryLabel(selectedEntry.place.category),
                    selectedEntry.place.locationArea,
                    selectedEntry.distanceKm !== null
                      ? formatDistanceLabel(selectedEntry.distanceKm)
                      : '',
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>

                <div className="flex flex-wrap items-center gap-2 pt-0.5 text-xs">
                  {selectedEntry.place.reviewCount > 0 && selectedEntry.place.avgRating > 0 ? (
                    <span className="inline-flex items-center gap-1 font-mono font-semibold text-slate-900 dark:text-zinc-100 tabular-nums">
                      <Star className="w-3.5 h-3.5 fill-amber-500 text-amber-500 shrink-0" />
                      <span>{selectedEntry.place.avgRating.toFixed(1)}</span>
                      <span className="text-[11px] font-sans font-normal text-slate-500 dark:text-zinc-400">
                        ({selectedEntry.place.reviewCount})
                      </span>
                    </span>
                  ) : selectedEntry.tone === 'wishlist' ? (
                    <span className="text-[11px] font-medium text-orange-700 dark:text-orange-300">
                      Gidilecek yer
                    </span>
                  ) : (
                    <span className="text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                      Keşfet · Puanlanmadı
                    </span>
                  )}

                  {!selectedEntry.isWishlistPlace && (selectedEntry.place.avgPriceRating ?? 0) > 0 && (
                    <>
                      <span aria-hidden="true" className="text-slate-300 dark:text-zinc-600">
                        ·
                      </span>
                      <PriceRatingDisplay
                        rating={selectedEntry.place.avgPriceRating || 0}
                        size="sm"
                      />
                    </>
                  )}

                  {selectedEntry.tone === 'favorite' && (
                    <>
                      <span aria-hidden="true" className="text-slate-300 dark:text-zinc-600">
                        ·
                      </span>
                      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-rose-600 dark:text-rose-300">
                        <Heart className="w-3 h-3 fill-rose-500 text-rose-500" />
                        Favorim
                      </span>
                    </>
                  )}
                  {selectedEntry.tone === 'visited' && (
                    <>
                      <span aria-hidden="true" className="text-slate-300 dark:text-zinc-600">
                        ·
                      </span>
                      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-sky-700 dark:text-sky-300">
                        <Check className="w-3 h-3" />
                        Gidildi
                      </span>
                    </>
                  )}
                </div>
              </div>
            </div>

            {/* Out-of-Turkey Warning */}
            {!isWithinTurkeyBounds(selectedEntry.lat, selectedEntry.lng) && (
              <div className="rounded-xl bg-amber-50/90 dark:bg-amber-500/15 border border-amber-200 dark:border-amber-400/35 px-2.5 py-1.5 flex items-center justify-between gap-2 text-[11px] text-amber-900 dark:text-amber-100">
                <span className="inline-flex items-center gap-1.5 min-w-0">
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-700 dark:text-amber-300 shrink-0" />
                  <span className="truncate">
                    Konum Türkiye dışında ({selectedEntry.lat.toFixed(3)}, {selectedEntry.lng.toFixed(3)})
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() => onOpenDetail(selectedEntry.place)}
                  className="font-semibold text-amber-950 dark:text-amber-200 underline shrink-0 cursor-pointer"
                >
                  Düzelt
                </button>
              </div>
            )}

            {/* Preview Actions */}
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => onOpenDetail(selectedEntry.place)}
                className="flex-1 min-h-[42px] px-3.5 rounded-xl bg-emerald-700 text-white text-xs font-semibold hover:bg-emerald-800 transition-colors cursor-pointer"
              >
                Detayı Aç
              </button>

              <a
                href={buildDirectionsUrl(
                  selectedEntry.place,
                  selectedEntry.lat,
                  selectedEntry.lng
                )}
                target="_blank"
                rel="noopener noreferrer"
                className="min-h-[42px] inline-flex items-center justify-center gap-1.5 px-3.5 rounded-xl border border-[var(--app-border)] bg-[var(--app-surface-subtle)] text-xs font-semibold text-slate-700 dark:text-zinc-200 hover:bg-[var(--app-surface-soft)] transition-colors whitespace-nowrap"
              >
                <span>Yol Tarifi</span>
                <ExternalLink className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400 shrink-0" />
              </a>

              {actor && !selectedEntry.isWishlistPlace && (
                <button
                  type="button"
                  onClick={() => onToggleFavorite(selectedEntry.place)}
                  aria-pressed={selectedEntry.isFavorited}
                  aria-label={
                    selectedEntry.isFavorited ? 'Favorilerden çıkar' : 'Favorilere ekle'
                  }
                  className={`min-h-[42px] min-w-[42px] rounded-xl border flex items-center justify-center transition-colors cursor-pointer ${
                    selectedEntry.isFavorited
                      ? 'border-rose-300 dark:border-rose-400/50 bg-rose-500/12 text-rose-500'
                      : 'border-[var(--app-border)] bg-[var(--app-surface)] text-slate-600 dark:text-zinc-300 hover:text-rose-500'
                  }`}
                >
                  <Heart
                    className={`w-4 h-4 ${
                      selectedEntry.isFavorited ? 'fill-rose-500 text-rose-500' : ''
                    }`}
                  />
                </button>
              )}

              {actor && !selectedEntry.isMyReviewed && (
                <button
                  type="button"
                  onClick={() => onToggleWishlist(selectedEntry.place)}
                  aria-pressed={selectedEntry.isMarkedWishlist}
                  aria-label={
                    selectedEntry.isMarkedWishlist
                      ? 'Gideceklerimden çıkar'
                      : 'Gideceklerime ekle'
                  }
                  className={`min-h-[42px] min-w-[42px] rounded-xl border flex items-center justify-center transition-colors cursor-pointer ${
                    selectedEntry.isMarkedWishlist
                      ? 'border-orange-300 dark:border-orange-400/50 bg-orange-500/12 text-orange-600 dark:text-orange-300'
                      : 'border-[var(--app-border)] bg-[var(--app-surface)] text-slate-600 dark:text-zinc-300 hover:text-orange-600'
                  }`}
                >
                  <Bookmark
                    className={`w-4 h-4 ${
                      selectedEntry.isMarkedWishlist
                        ? 'fill-orange-500 text-orange-500'
                        : ''
                    }`}
                  />
                </button>
              )}
            </div>
          </div>
        )}

        {/* Overlapping Cluster Picker Card */}
        {!selectedEntry && selectedClusterEntries.length > 0 && (
          <div
            role="region"
            aria-label="Bu konumdaki mekanlar"
            className="absolute bottom-3 left-3 right-3 sm:left-4 sm:right-auto sm:w-[400px] z-30 rounded-2xl border border-[var(--app-border)] bg-[var(--app-surface)]/95 backdrop-blur-md shadow-2xl overflow-hidden"
          >
            <div className="px-3.5 py-2.5 border-b border-[var(--app-border)] flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-900 dark:text-zinc-100 tabular-nums">
                Bu konumdaki mekanlar ({selectedClusterEntries.length})
              </span>
              <button
                type="button"
                onClick={() => setSelectedClusterIds(null)}
                aria-label="Listeyi kapat"
                className="min-h-[32px] min-w-[32px] flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-zinc-200 hover:bg-[var(--app-surface-subtle)]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="max-h-56 overflow-y-auto divide-y divide-[var(--app-border)]">
              {selectedClusterEntries.map((item) => (
                <button
                  key={item.place.id}
                  type="button"
                  onClick={() => {
                    setSelectedClusterIds(null);
                    setSelectedPlaceId(item.place.id);
                  }}
                  className="w-full min-h-[48px] px-3.5 py-2 text-left hover:bg-[var(--app-surface-subtle)] flex items-center justify-between gap-2.5 transition-colors cursor-pointer"
                >
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-semibold text-slate-900 dark:text-zinc-100 truncate">
                      {item.place.name}
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-zinc-400 truncate">
                      {[getCategoryLabel(item.place.category), item.place.locationArea]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {item.place.reviewCount > 0 && item.place.avgRating > 0 && (
                      <span className="inline-flex items-center gap-1 font-mono text-xs font-semibold text-slate-900 dark:text-zinc-100 tabular-nums">
                        <Star className="w-3 h-3 fill-amber-500 text-amber-500" />
                        {item.place.avgRating.toFixed(1)}
                      </span>
                    )}
                    <ChevronRight className="w-4 h-4 text-slate-400" />
                  </div>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Bottom Horizontal Mini-Card Carousel (when no preview/cluster picker is active) */}
        {mappedEntries.length > 0 && !selectedEntry && selectedClusterEntries.length === 0 && (
          showCarousel ? (
            <div
              role="region"
              aria-label="Haritadaki mekanlar şeridi"
              className="pointer-events-none absolute bottom-2.5 inset-x-2.5 sm:inset-x-3.5 z-20 flex flex-col gap-1.5"
            >
              <div className="flex items-center justify-end">
                <button
                  type="button"
                  onClick={() => setShowCarousel(false)}
                  aria-label="Mekan şeridini gizle"
                  className="pointer-events-auto min-h-[28px] inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[var(--app-border)] bg-[var(--app-surface-translucent)] backdrop-blur-md text-[11px] font-semibold text-slate-600 dark:text-zinc-300 hover:text-slate-900 dark:hover:text-zinc-100 shadow-sm cursor-pointer"
                >
                  <span>Şeridi Gizle</span>
                  <X className="w-3 h-3" />
                </button>
              </div>
              <div className="pointer-events-auto flex items-stretch gap-2.5 overflow-x-auto no-scrollbar snap-x snap-mandatory pb-0.5">
                {mappedEntries.slice(0, 40).map((item) => {
                  const toneDot =
                    item.tone === 'favorite'
                      ? 'bg-rose-500'
                      : item.tone === 'wishlist'
                        ? 'bg-orange-500'
                        : item.tone === 'visited'
                          ? 'bg-sky-500'
                          : 'bg-emerald-600';
                  return (
                    <button
                      key={item.place.id}
                      type="button"
                      onClick={() => {
                        setSelectedClusterIds(null);
                        setSelectedPlaceId(item.place.id);
                        cameraRef.current?.focusEntry(item);
                      }}
                      className="snap-start w-[235px] sm:w-[255px] shrink-0 rounded-xl border border-[var(--app-border)] bg-[var(--app-surface)]/95 backdrop-blur-md shadow-lg p-2.5 flex items-center gap-2.5 text-left hover:border-emerald-500/60 active:scale-[0.99] transition-all cursor-pointer"
                    >
                      <div className="w-12 h-12 rounded-lg overflow-hidden border border-[var(--app-border)] bg-[var(--app-surface-subtle)] shrink-0 flex items-center justify-center">
                        {item.place.coverImage ? (
                          <ResilientImage
                            src={item.place.coverImage}
                            alt=""
                            loading="lazy"
                            decoding="async"
                            referrerPolicy="no-referrer"
                            showRetryFallback
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          <CategoryThumbIcon
                            category={item.place.category}
                            className="w-5 h-5 text-slate-400 dark:text-zinc-500"
                          />
                        )}
                      </div>

                      <div className="flex-1 min-w-0 space-y-0.5">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className={`w-2 h-2 rounded-full shrink-0 ${toneDot}`} aria-hidden="true" />
                          <p className="text-xs font-semibold text-slate-900 dark:text-zinc-100 truncate">
                            {item.place.name}
                          </p>
                        </div>

                        <p className="text-[11px] text-slate-500 dark:text-zinc-400 truncate">
                          {[
                            item.place.locationArea || getCategoryLabel(item.place.category),
                            item.distanceKm !== null ? formatDistanceLabel(item.distanceKm) : '',
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </p>

                        <div className="flex items-center gap-1.5 text-[11px] tabular-nums">
                          {item.place.reviewCount > 0 && item.place.avgRating > 0 ? (
                            <span className="inline-flex items-center gap-0.5 font-mono font-semibold text-slate-900 dark:text-zinc-100">
                              <Star className="w-3 h-3 fill-amber-500 text-amber-500 shrink-0" />
                              <span>{item.place.avgRating.toFixed(1)}</span>
                              <span className="font-sans font-normal text-slate-400">
                                ({item.place.reviewCount})
                              </span>
                            </span>
                          ) : item.tone === 'wishlist' ? (
                            <span className="font-medium text-orange-700 dark:text-orange-300">
                              Gidilecek
                            </span>
                          ) : (
                            <span className="font-medium text-slate-600 dark:text-zinc-300">
                              Keşfet
                            </span>
                          )}
                          {item.isFavorited && (
                            <Heart className="w-3 h-3 fill-rose-500 text-rose-500 shrink-0 ml-auto" />
                          )}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setShowCarousel(true)}
              className="absolute bottom-3 left-3 z-20 min-h-[36px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-[var(--app-border)] bg-[var(--app-surface-translucent)] backdrop-blur-md shadow-md text-xs font-semibold text-slate-700 dark:text-zinc-200 hover:text-slate-900 dark:hover:text-zinc-100 cursor-pointer"
            >
              <MapPin className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400 shrink-0" />
              <span>Mekan Şeridi ({mappedEntries.length})</span>
            </button>
          )
        )}
      </div>
    </div>
  );
};
