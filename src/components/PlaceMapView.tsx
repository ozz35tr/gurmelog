import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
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
import { PriceRatingDisplay } from './PriceRating';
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
import { getCategoryLabel, type PlaceCategory, type PlaceItem } from '../types/place';

export interface PlaceMapEntry {
  place: PlaceItem;
  distanceKm: number | null;
}

export interface PlaceMapViewProps {
  entries: PlaceMapEntry[];
  theme: AppTheme;
  actor: CloudActor | null;
  activeFilter: 'all' | 'wishlist' | 'visited' | 'favorites' | 'explore';
  myReviewedPlaceIds: Set<string>;
  myWishlistPlaceIds: Set<string>;
  favoritePlaceIdSet: Set<string>;
  userCoords: { lat: number; lng: number } | null;
  locatingUser: boolean;
  onRequestUserLocation: () => void;
  onOpenDetail: (place: PlaceItem, options?: { openReviewForm?: boolean }) => void;
  onToggleWishlist: (place: PlaceItem) => void;
  onToggleFavorite: (place: PlaceItem) => void;
  onAddPlace?: () => void;
}

type PinTone = 'favorite' | 'visited' | 'wishlist' | 'neutral';

interface MappedEntry extends PlaceMapEntry {
  lat: number;
  lng: number;
  tone: PinTone;
  isWishlistPlace: boolean;
  isMyReviewed: boolean;
  isMarkedWishlist: boolean;
  isFavorited: boolean;
}

const DEFAULT_CENTER: [number, number] = [39.9255, 32.8662]; // Türkiye merkezi
const DEFAULT_ZOOM = 6;

const OSM_TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const OSM_ATTRIBUTION = '&copy; OpenStreetMap katkıda bulunanlar';
const ARCGIS_FALLBACK_TILE_URL =
  'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}';
const ARCGIS_ATTRIBUTION = '&copy; Esri &amp; OpenStreetMap';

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

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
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

function getPinPalette(tone: PinTone, hasRating: boolean) {
  if (tone === 'favorite') {
    return { bg: '#e11d48', border: '#ffffff', text: '#ffffff' };
  }
  if (tone === 'wishlist') {
    return { bg: '#ea580c', border: '#ffffff', text: '#ffffff' };
  }
  if (tone === 'visited') {
    return { bg: '#0284c7', border: '#ffffff', text: '#ffffff' };
  }
  if (hasRating) {
    return { bg: '#047857', border: '#ffffff', text: '#ffffff' };
  }
  return { bg: '#475569', border: '#ffffff', text: '#ffffff' };
}

function getPinGlyphSvg(tone: PinTone): string {
  if (tone === 'favorite') {
    return '<svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor" aria-hidden="true"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>';
  }
  if (tone === 'wishlist') {
    return '<svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor" aria-hidden="true"><path d="M17 3H7c-1.1 0-2 .9-2 2v16l7-3 7 3V5c0-1.1-.9-2-2-2z"/></svg>';
  }
  if (tone === 'visited') {
    return '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>';
  }
  return '<svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor" aria-hidden="true"><path d="M12 17.27L18.18 21l-1.64-7.03L22 9.24l-7.19-.61L12 2 9.19 8.63 2 9.24l5.46 4.73L5.82 21z"/></svg>';
}

function createPlaceDivIcon(entry: MappedEntry, selected: boolean): L.DivIcon {
  const { place, tone } = entry;
  const hasRating = place.reviewCount > 0 && place.avgRating > 0;
  const palette = getPinPalette(tone, hasRating);
  const labelText = hasRating ? place.avgRating.toFixed(1) : '';
  const width = labelText ? 54 : 30;
  const height = 34;
  const scaleTransform = selected ? 'scale(1.18)' : 'scale(1)';
  const ringShadow = selected
    ? '0 0 0 3px rgba(15,23,42,0.28), 0 8px 18px rgba(15,23,42,0.34)'
    : '0 4px 10px rgba(15,23,42,0.28)';

  const html = `
    <div style="display:flex;flex-direction:column;align-items:center;transform:${scaleTransform};transform-origin:bottom center;transition:transform 150ms cubic-bezier(0.16,1,0.3,1);">
      <div style="height:28px;min-width:${labelText ? '48px' : '28px'};padding:${labelText ? '0 8px' : '0'};border-radius:9999px;background:${palette.bg};color:${palette.text};border:2px solid ${palette.border};box-shadow:${ringShadow};display:inline-flex;align-items:center;justify-content:center;gap:4px;font-family:'JetBrains Mono',ui-monospace,monospace;font-size:11px;font-weight:700;line-height:1;">
        ${getPinGlyphSvg(tone)}
        ${labelText ? `<span>${escapeHtml(labelText)}</span>` : ''}
      </div>
      <div style="width:0;height:0;border-left:5px solid transparent;border-right:5px solid transparent;border-top:6px solid ${palette.bg};margin-top:-1px;filter:drop-shadow(0 2px 2px rgba(15,23,42,0.2));"></div>
    </div>
  `;

  return L.divIcon({
    className: 'gurme-map-marker',
    html,
    iconSize: [width, height],
    iconAnchor: [width / 2, height],
  });
}

function createClusterDivIcon(items: MappedEntry[], isDark: boolean): L.DivIcon {
  const counts: Record<PinTone, number> = {
    favorite: 0,
    visited: 0,
    wishlist: 0,
    neutral: 0,
  };
  for (const item of items) {
    counts[item.tone] += 1;
  }

  let primaryColor = '#047857';
  if (counts.favorite > 0 && counts.favorite >= items.length / 2) {
    primaryColor = '#e11d48';
  } else if (counts.wishlist > 0 && counts.wishlist >= items.length / 2) {
    primaryColor = '#ea580c';
  } else if (counts.visited > 0 && counts.visited >= items.length / 2) {
    primaryColor = '#0284c7';
  }

  const size = items.length >= 25 ? 44 : 38;
  const ringBorder = isDark ? 'rgba(255,255,255,0.88)' : '#ffffff';
  const halo = isDark ? 'rgba(16,185,129,0.26)' : 'rgba(4,120,87,0.2)';

  const html = `
    <div style="width:${size}px;height:${size}px;border-radius:9999px;background:${primaryColor};color:#ffffff;border:2.5px solid ${ringBorder};box-shadow:0 0 0 5px ${halo}, 0 6px 14px rgba(15,23,42,0.28);display:flex;align-items:center;justify-content:center;font-family:'JetBrains Mono',ui-monospace,monospace;font-size:12px;font-weight:700;font-variant-numeric:tabular-nums;">
      ${items.length}
    </div>
  `;

  return L.divIcon({
    className: 'gurme-map-cluster',
    html,
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
  });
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
  onRequestUserLocation,
  onOpenDetail,
  onToggleWishlist,
  onToggleFavorite,
  onAddPlace,
}) => {
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapInstanceRef = useRef<L.Map | null>(null);
  const tileLayerRef = useRef<L.TileLayer | null>(null);
  const markersLayerRef = useRef<L.LayerGroup | null>(null);
  const userLayerRef = useRef<L.LayerGroup | null>(null);
  const lastFittedSignatureRef = useRef<string>('');
  const userMovedMapRef = useRef<boolean>(false);
  const attemptedAutoResolveRef = useRef<Set<string>>(new Set());
  const isMountedRef = useRef<boolean>(true);
  const autoResolveRunningRef = useRef<boolean>(false);
  const autoResolveControllerRef = useRef<AbortController | null>(null);
  const actorRef = useRef(actor);
  actorRef.current = actor;
  const canPersistRecordRef = useRef<(place: PlaceItem) => boolean>(() => false);

  const [selectedPlaceId, setSelectedPlaceId] = useState<string | null>(null);
  const [selectedClusterIds, setSelectedClusterIds] = useState<string[] | null>(null);
  const [previewImgError, setPreviewImgError] = useState(false);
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

      const isWishlistPlace = place.visitStatus === 'wishlist' && place.reviewCount === 0;
      const isMyReviewed = actor
        ? (place.ownerId === actor.uid && place.visitStatus === 'visited') ||
          myReviewedPlaceIds.has(place.id)
        : false;
      const isMarkedWishlist = actor ? myWishlistPlaceIds.has(place.id) : false;
      const isFavorited = Boolean(actor && !isWishlistPlace && favoritePlaceIdSet.has(place.id));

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
        isWishlistPlace,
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

  const fitMapToEntries = useCallback(
    (targetMap: L.Map, targetEntries: MappedEntry[], includeUser: boolean) => {
      const points: L.LatLngExpression[] = targetEntries.map((item) => [item.lat, item.lng]);
      if (includeUser && userCoords) {
        points.push([userCoords.lat, userCoords.lng]);
      }

      if (points.length === 0) {
        if (userCoords) {
          targetMap.setView([userCoords.lat, userCoords.lng], 13, { animate: true });
        } else {
          targetMap.setView(DEFAULT_CENTER, DEFAULT_ZOOM, { animate: false });
        }
        return;
      }

      if (points.length === 1) {
        targetMap.setView(points[0], 14, { animate: true });
        return;
      }

      const bounds = L.latLngBounds(points);
      if (bounds.isValid()) {
        targetMap.fitBounds(bounds, {
          padding: [48, 48],
          maxZoom: 15,
          animate: true,
        });
      }
    },
    [userCoords]
  );

  const renderClusters = useCallback(() => {
    const map = mapInstanceRef.current;
    const layer = markersLayerRef.current;
    if (!map || !layer) return;

    layer.clearLayers();

    if (mappedEntries.length === 0) return;

    const zoom = map.getZoom();
    const cellSizePx = zoom >= 16 ? 20 : zoom >= 14 ? 38 : 48;
    const buckets = new Map<string, MappedEntry[]>();

    for (const item of mappedEntries) {
      const point = map.latLngToLayerPoint([item.lat, item.lng]);
      const cellX = Math.floor(point.x / cellSizePx);
      const cellY = Math.floor(point.y / cellSizePx);
      const key = `${cellX}:${cellY}`;
      const existing = buckets.get(key);
      if (existing) {
        existing.push(item);
      } else {
        buckets.set(key, [item]);
      }
    }

    for (const items of buckets.values()) {
      if (items.length === 1) {
        const entry = items[0];
        const isSelected = selectedPlaceId === entry.place.id;
        const marker = L.marker([entry.lat, entry.lng], {
          icon: createPlaceDivIcon(entry, isSelected),
          zIndexOffset: isSelected ? 1000 : entry.tone === 'favorite' ? 200 : 0,
        });

        marker.bindTooltip(escapeHtml(entry.place.name), {
          direction: 'top',
          offset: [0, -34],
          opacity: 0.94,
          className: 'gurme-map-tooltip',
        });

        marker.on('click', (ev) => {
          L.DomEvent.stopPropagation(ev);
          setSelectedClusterIds(null);
          setSelectedPlaceId(entry.place.id);
          setShowMissingPanel(false);
          setShowSuspiciousPanel(false);
        });

        marker.addTo(layer);
      } else {
        let sumLat = 0;
        let sumLng = 0;
        for (const item of items) {
          sumLat += item.lat;
          sumLng += item.lng;
        }
        const centerLat = sumLat / items.length;
        const centerLng = sumLng / items.length;

        const clusterMarker = L.marker([centerLat, centerLng], {
          icon: createClusterDivIcon(items, isDarkMap),
          zIndexOffset: 300,
        });

        clusterMarker.on('click', (ev) => {
          L.DomEvent.stopPropagation(ev);
          setShowMissingPanel(false);
          setShowSuspiciousPanel(false);
          const bounds = L.latLngBounds(items.map((item) => [item.lat, item.lng] as [number, number]));
          const latSpan = Math.abs(bounds.getNorth() - bounds.getSouth());
          const lngSpan = Math.abs(bounds.getEast() - bounds.getWest());
          const areIdenticalSpot = latSpan < 0.00025 && lngSpan < 0.00025;

          if (!areIdenticalSpot && map.getZoom() < 16) {
            setSelectedPlaceId(null);
            setSelectedClusterIds(null);
            map.flyToBounds(bounds, {
              padding: [64, 64],
              maxZoom: 17,
              duration: 0.4,
            });
          } else {
            setSelectedPlaceId(null);
            setSelectedClusterIds(items.map((i) => i.place.id));
          }
        });

        clusterMarker.addTo(layer);
      }
    }
  }, [mappedEntries, selectedPlaceId, isDarkMap]);

  const renderClustersRef = useRef(renderClusters);
  renderClustersRef.current = renderClusters;

  useEffect(() => {
    const container = mapContainerRef.current;
    if (!container || mapInstanceRef.current) return;

    const map = L.map(container, {
      center: DEFAULT_CENTER,
      zoom: DEFAULT_ZOOM,
      zoomControl: false,
      attributionControl: true,
    });

    let tileErrorCount = 0;
    let usingFallbackTiles = false;
    const tileLayer = L.tileLayer(OSM_TILE_URL, {
      attribution: OSM_ATTRIBUTION,
      maxZoom: 19,
    }).addTo(map);

    tileLayer.on('tileload', () => {
      tileErrorCount = 0;
    });

    tileLayer.on('tileerror', () => {
      if (usingFallbackTiles) return;
      tileErrorCount += 1;
      if (tileErrorCount >= 3) {
        usingFallbackTiles = true;
        tileLayer.setUrl(ARCGIS_FALLBACK_TILE_URL);
        map.attributionControl?.removeAttribution(OSM_ATTRIBUTION);
        map.attributionControl?.addAttribution(ARCGIS_ATTRIBUTION);
      }
    });

    const markersLayer = L.layerGroup().addTo(map);
    const userLayer = L.layerGroup().addTo(map);

    map.on('dragstart', () => {
      userMovedMapRef.current = true;
    });

    map.on('zoomend moveend', () => {
      renderClustersRef.current();
    });

    map.on('click', () => {
      setSelectedPlaceId(null);
      setSelectedClusterIds(null);
      setShowMissingPanel(false);
      setShowSuspiciousPanel(false);
    });

    mapInstanceRef.current = map;
    tileLayerRef.current = tileLayer;
    markersLayerRef.current = markersLayer;
    userLayerRef.current = userLayer;

    const handleResize = () => {
      map.invalidateSize();
    };
    const resizeObserver =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(handleResize) : null;
    resizeObserver?.observe(container);

    return () => {
      resizeObserver?.disconnect();
      map.remove();
      mapInstanceRef.current = null;
      tileLayerRef.current = null;
      markersLayerRef.current = null;
      userLayerRef.current = null;
    };
  }, []);

  useEffect(() => {
    renderClusters();
  }, [renderClusters]);

  useEffect(() => {
    userMovedMapRef.current = false;
  }, [activeFilter]);

  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!map) return;

    const fitTargets = turkeyEntries.length > 0 ? turkeyEntries : mappedEntries;
    const signature = fitTargets
      .map((item) => `${item.place.id}:${item.lat.toFixed(4)},${item.lng.toFixed(4)}`)
      .join('|');
    if (lastFittedSignatureRef.current === signature) return;
    const hadNoneBefore = lastFittedSignatureRef.current === '';
    lastFittedSignatureRef.current = signature;

    if (!userMovedMapRef.current || hadNoneBefore) {
      fitMapToEntries(map, fitTargets, Boolean(userCoords));
    }
  }, [mappedEntries, turkeyEntries, userCoords, fitMapToEntries]);

  useEffect(() => {
    const userLayer = userLayerRef.current;
    if (!userLayer) return;
    userLayer.clearLayers();
    if (!userCoords) return;

    L.circleMarker([userCoords.lat, userCoords.lng], {
      radius: 16,
      stroke: false,
      fillColor: '#0ea5e9',
      fillOpacity: 0.2,
      interactive: false,
    }).addTo(userLayer);

    L.circleMarker([userCoords.lat, userCoords.lng], {
      radius: 7,
      color: '#ffffff',
      weight: 2.5,
      fillColor: '#0284c7',
      fillOpacity: 1,
    })
      .bindTooltip('Konumunuz', { direction: 'top', offset: [0, -8] })
      .addTo(userLayer);
  }, [userCoords]);

  const handleFitAll = () => {
    const map = mapInstanceRef.current;
    if (!map) return;
    userMovedMapRef.current = false;
    fitMapToEntries(map, turkeyEntries.length > 0 ? turkeyEntries : mappedEntries, Boolean(userCoords));
  };

  const handleCenterOnUser = () => {
    const map = mapInstanceRef.current;
    if (userCoords && map) {
      userMovedMapRef.current = true;
      map.flyTo([userCoords.lat, userCoords.lng], 14, { duration: 0.45 });
      return;
    }
    onRequestUserLocation();
  };

  const handleFocusOutlierOnMap = (entry: MappedEntry) => {
    const map = mapInstanceRef.current;
    if (!map) return;
    userMovedMapRef.current = true;
    setShowSuspiciousPanel(false);
    setSelectedClusterIds(null);
    setSelectedPlaceId(entry.place.id);
    map.flyTo([entry.lat, entry.lng], 14, { duration: 0.55 });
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

        <div className="flex items-center gap-3 text-[11px] text-slate-500 dark:text-zinc-400">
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
      <div
        className={`relative isolate z-0 h-[calc(100dvh-285px)] min-h-[430px] max-h-[680px] lg:h-[calc(100vh-250px)] lg:min-h-[540px] lg:max-h-[780px] w-full ${
          isDarkMap ? 'gurme-map-dark' : ''
        }`}
      >
        <div
          ref={mapContainerRef}
          aria-label="Mekan harita görünümü"
          className="h-full w-full relative isolate z-0"
        />

        {/* Floating Map Controls (Top-Right) */}
        <div className="absolute top-3 right-3 z-20 flex flex-col gap-1.5">
          <div className="rounded-xl border border-[var(--app-border)] bg-[var(--app-surface-translucent)] backdrop-blur-md shadow-md overflow-hidden flex flex-col">
            <button
              type="button"
              onClick={() => mapInstanceRef.current?.zoomIn()}
              aria-label="Haritayı yakınlaştır"
              title="Yakınlaştır"
              className="w-10 h-10 flex items-center justify-center text-slate-700 dark:text-zinc-200 hover:bg-[var(--app-surface-subtle)] border-b border-[var(--app-border)] transition-colors cursor-pointer"
            >
              <Plus className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => mapInstanceRef.current?.zoomOut()}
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
                  <img
                    src={selectedEntry.place.coverImage}
                    alt={selectedEntry.place.name}
                    referrerPolicy="no-referrer"
                    onError={() => setPreviewImgError(true)}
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
                  ) : (
                    <span className="text-[11px] font-medium text-orange-700 dark:text-orange-300">
                      Gidilecek yer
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
      </div>
    </div>
  );
};
