import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AdvancedMarker,
  AdvancedMarkerAnchorPoint,
  APILoadingStatus,
  APIProvider,
  CollisionBehavior,
  ColorScheme,
  Map as GoogleMap,
  useApiLoadingStatus,
  useMap,
  useMapsLibrary,
} from '@vis.gl/react-google-maps';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  BookmarkPlus,
  Check,
  ExternalLink,
  Loader2,
  LocateFixed,
  MapPin,
  RefreshCw,
  Search,
  Star,
  X,
} from 'lucide-react';
import { findPotentialDuplicatePlaces } from '../lib/duplicatePlaceCheck';
import {
  isClientZeroGoogleMode,
  requestClientPlacesGuard,
} from '../lib/googleMapsGuard';
import {
  extractLocationAreaFromAddress,
  formatDistanceLabel,
  haversineDistanceKm,
  isKnownBogusGoogleCenter,
  isValidCoordinatePair,
  isWithinTurkeyBounds,
  toTurkishTitleCase,
} from '../lib/mapsLink';
import {
  fetchNearbyPlaces,
  inferCategoryAndCuisinesFromGoogleSignals,
  type AutoFillPlaceCandidate,
  type AutoFillProvider,
} from '../lib/placeAutoFill';
import type { CloudActor } from '../lib/placeRepository';
import type { AppTheme } from '../lib/theme';
import {
  getCategoryLabel,
  normalizePhoneDisplay,
  STORAGE_LIMITS,
  type PlaceItem,
  type VisitStatus,
} from '../types/place';

const FALLBACK_CENTER = { lat: 38.4237, lng: 27.1428 }; // İzmir merkez

const RADIUS_OPTIONS = [
  { value: 250, label: '250 m' },
  { value: 500, label: '500 m' },
  { value: 1000, label: '1 km' },
  { value: 2000, label: '2 km' },
] as const;

const NEARBY_FOOD_PRIMARY_TYPES = [
  'restaurant',
  'cafe',
  'bakery',
  'bar',
  'coffee_shop',
  'fast_food_restaurant',
  'hamburger_restaurant',
  'ice_cream_shop',
  'sandwich_shop',
  'steak_house',
  'tea_house',
  'dessert_shop',
  'pub',
  'bistro',
  'brunch_restaurant',
  'diner',
  'butcher_shop',
  'deli',
];

const PLACE_SEARCH_FIELDS = [
  'id',
  'displayName',
  'formattedAddress',
  'shortFormattedAddress',
  'addressComponents',
  'location',
  'googleMapsURI',
  'websiteURI',
  'nationalPhoneNumber',
  'primaryType',
  'primaryTypeDisplayName',
  'types',
  'rating',
  'userRatingCount',
  'photos',
];

export interface NearbyCandidateWithPreview extends AutoFillPlaceCandidate {
  livePhotoUrl?: string;
  photoAttributions?: Array<{ displayName: string; uri: string }>;
}

interface MapLocationPickerProps {
  theme: AppTheme;
  initialUserCoords?: { lat: number; lng: number } | null;
  onUserCoordsDetected?: (coords: { lat: number; lng: number }) => void;
  existingPlaces: PlaceItem[];
  actor?: CloudActor | null;
  visitStatus: VisitStatus;
  onConfirmPlace: (
    candidate: AutoFillPlaceCandidate,
    options?: { quickAddToWishlist?: boolean }
  ) => void | Promise<void>;
  onSelectExistingPlace?: (place: PlaceItem) => void;
  onBackToForm: () => void;
}

function getSearchZoomForRadius(radiusMeters: number): number {
  if (radiusMeters <= 300) return 16.5;
  if (radiusMeters <= 600) return 15.5;
  if (radiusMeters <= 1200) return 14.5;
  return 13.5;
}

interface PlaceAddressComponentLike {
  longText?: string | null;
  shortText?: string | null;
  types?: string[];
}

interface PlacePhotoAttributionLike {
  displayName?: string | null;
  uri?: string | null;
}

function extractLocationAreaFromAddressComponents(
  components?: PlaceAddressComponentLike[],
  fallbackAddress?: string
): string {
  if (Array.isArray(components) && components.length > 0) {
    let neighborhood = '';
    let district = '';
    let province = '';

    for (const comp of components) {
      const text = (comp.longText || comp.shortText || '').trim();
      if (!text) continue;
      const types = comp.types || [];
      if (
        !neighborhood &&
        (types.includes('sublocality_level_1') ||
          types.includes('sublocality') ||
          types.includes('neighborhood') ||
          types.includes('administrative_area_level_4'))
      ) {
        neighborhood = text.replace(/\s+(Mahallesi|Mah\.|Mh\.)$/i, '').trim();
      } else if (
        !district &&
        (types.includes('administrative_area_level_2') || types.includes('locality'))
      ) {
        district = text;
      } else if (!province && types.includes('administrative_area_level_1')) {
        province = text;
      }
    }

    if (
      neighborhood &&
      district &&
      neighborhood.toLocaleLowerCase('tr') !== district.toLocaleLowerCase('tr') &&
      neighborhood.length <= 24
    ) {
      return `${neighborhood}, ${district}`.slice(0, STORAGE_LIMITS.LOCATION_AREA_MAX);
    }
    if (
      district &&
      province &&
      district.toLocaleLowerCase('tr') !== province.toLocaleLowerCase('tr')
    ) {
      return `${district}, ${province}`.slice(0, STORAGE_LIMITS.LOCATION_AREA_MAX);
    }
    const single = district || province || neighborhood;
    if (single) return single.slice(0, STORAGE_LIMITS.LOCATION_AREA_MAX);
  }

  return fallbackAddress
    ? extractLocationAreaFromAddress(fallbackAddress).slice(0, STORAGE_LIMITS.LOCATION_AREA_MAX)
    : '';
}

function isPlacesQuotaError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || '');
  return /429|RESOURCE_EXHAUSTED|OVER_QUERY_LIMIT|quota/i.test(msg);
}

interface InnerPickerCanvasProps {
  isDarkMap: boolean;
  searchCenter: { lat: number; lng: number };
  userGps: { lat: number; lng: number } | null;
  radiusMeters: number;
  debouncedQuery: string;
  refreshTick: number;
  placesQuotaBlocked: boolean;
  candidates: NearbyCandidateWithPreview[];
  selectedIdx: number | null;
  onMapLoadFailed: () => void;
  onPlacesLibReady: () => void;
  onSearchCenterChange: (coords: { lat: number; lng: number }) => void;
  onSelectCandidateIdx: (idx: number) => void;
  onPlacesQuotaTriggered: () => void;
  onSearchStateChange: (state: {
    loading: boolean;
    error: string | null;
    provider?: AutoFillProvider;
    candidates?: NearbyCandidateWithPreview[];
  }) => void;
}

const InnerPickerCanvas: React.FC<InnerPickerCanvasProps> = ({
  isDarkMap,
  searchCenter,
  userGps,
  radiusMeters,
  debouncedQuery,
  refreshTick,
  placesQuotaBlocked,
  candidates,
  selectedIdx,
  onMapLoadFailed,
  onPlacesLibReady,
  onSearchCenterChange,
  onSelectCandidateIdx,
  onPlacesQuotaTriggered,
  onSearchStateChange,
}) => {
  const map = useMap();
  const placesLib = useMapsLibrary('places');
  const apiLoadingStatus = useApiLoadingStatus();
  const googleMapId =
    (import.meta.env.VITE_GOOGLE_MAPS_MAP_ID as string | undefined)?.trim() || 'DEMO_MAP_ID';

  const lastSearchKeyRef = useRef<string>('');
  const searchSeqRef = useRef<number>(0);
  const lastCameraKeyRef = useRef<string>('');

  const onMapLoadFailedRef = useRef(onMapLoadFailed);
  onMapLoadFailedRef.current = onMapLoadFailed;
  const onPlacesLibReadyRef = useRef(onPlacesLibReady);
  onPlacesLibReadyRef.current = onPlacesLibReady;
  const onPlacesQuotaTriggeredRef = useRef(onPlacesQuotaTriggered);
  onPlacesQuotaTriggeredRef.current = onPlacesQuotaTriggered;
  const onSearchStateChangeRef = useRef(onSearchStateChange);
  onSearchStateChangeRef.current = onSearchStateChange;

  useEffect(() => {
    if (placesLib) {
      onPlacesLibReadyRef.current();
    }
  }, [placesLib]);

  useEffect(() => {
    if (
      apiLoadingStatus === APILoadingStatus.FAILED ||
      apiLoadingStatus === APILoadingStatus.AUTH_FAILURE
    ) {
      onMapLoadFailedRef.current();
    }
  }, [apiLoadingStatus]);

  const centerLatKey = searchCenter.lat.toFixed(5);
  const centerLngKey = searchCenter.lng.toFixed(5);

  useEffect(() => {
    if (!map) return;
    const camKey = `${centerLatKey}:${centerLngKey}:${radiusMeters}`;
    if (lastCameraKeyRef.current === camKey) return;
    lastCameraKeyRef.current = camKey;
    map.panTo({ lat: Number(centerLatKey), lng: Number(centerLngKey) });
    map.setZoom(getSearchZoomForRadius(radiusMeters));
  }, [map, centerLatKey, centerLngKey, radiusMeters]);

  const searchCenterRef = useRef(searchCenter);
  searchCenterRef.current = searchCenter;

  const isPlacesLibReady = Boolean(placesLib);
  const searchKey = `${searchCenter.lat.toFixed(4)}:${searchCenter.lng.toFixed(
    4
  )}:${radiusMeters}:${debouncedQuery.toLocaleLowerCase('tr')}:${refreshTick}:${isPlacesLibReady}:${placesQuotaBlocked}`;

  useEffect(() => {
    if (!isPlacesLibReady && !placesQuotaBlocked) {
      return;
    }
    if (lastSearchKeyRef.current === searchKey) {
      return;
    }
    lastSearchKeyRef.current = searchKey;

    const seq = ++searchSeqRef.current;
    const controller = new AbortController();
    const targetLat = searchCenterRef.current.lat;
    const targetLng = searchCenterRef.current.lng;

    const runBackendFallback = async () => {
      const fallback = await fetchNearbyPlaces(
        {
          lat: targetLat,
          lng: targetLng,
          radiusMeters,
          query: debouncedQuery,
        },
        controller.signal
      );
      if (controller.signal.aborted || seq !== searchSeqRef.current) return;
      onSearchStateChangeRef.current({
        loading: false,
        error: fallback.error || null,
        provider: fallback.provider,
        candidates: fallback.candidates,
      });
    };

    const runSearch = async () => {
      onSearchStateChangeRef.current({ loading: true, error: null });

      if (placesQuotaBlocked || !placesLib) {
        await runBackendFallback();
        return;
      }

      try {
        const cleanQuery = debouncedQuery.trim();
        const searchKind: 'text' | 'nearby' = cleanQuery.length >= 2 ? 'text' : 'nearby';

        // Atomic pre-check (fail-closed): never invoke Google Places JS SDK if denied.
        const guard = await requestClientPlacesGuard(searchKind, controller.signal);
        if (controller.signal.aborted || seq !== searchSeqRef.current) return;
        if (!guard.allowed) {
          if (guard.reason === 'monthly_limit' || guard.reason === 'zero_google') {
            onPlacesQuotaTriggeredRef.current();
          }
          await runBackendFallback();
          return;
        }

        const searchResponse =
          searchKind === 'text'
            ? await placesLib.Place.searchByText({
                textQuery: cleanQuery,
                fields: PLACE_SEARCH_FIELDS,
                locationBias: {
                  center: { lat: targetLat, lng: targetLng },
                  radius: Math.max(radiusMeters, 5000),
                },
                maxResultCount: 15,
                language: 'tr',
                region: 'TR',
                internalUsageAttributionIds: ['gmp_mcp_codeassist_v1_aistudio'],
              })
            : await placesLib.Place.searchNearby({
                fields: PLACE_SEARCH_FIELDS,
                locationRestriction: {
                  center: { lat: targetLat, lng: targetLng },
                  radius: radiusMeters,
                },
                includedPrimaryTypes: NEARBY_FOOD_PRIMARY_TYPES,
                maxResultCount: 15,
                rankPreference: placesLib.SearchNearbyRankPreference.DISTANCE,
                language: 'tr',
                region: 'TR',
                internalUsageAttributionIds: ['gmp_mcp_codeassist_v1_aistudio'],
              });

        if (controller.signal.aborted || seq !== searchSeqRef.current) return;

        const places = Array.isArray(searchResponse.places) ? searchResponse.places : [];
        const mapped: NearbyCandidateWithPreview[] = [];

        for (const place of places) {
          const displayName = toTurkishTitleCase(place.displayName || '').slice(
            0,
            STORAGE_LIMITS.NAME_MAX
          );
          if (!displayName) continue;

          const pLat = place.location?.lat();
          const pLng = place.location?.lng();
          if (
            typeof pLat !== 'number' ||
            typeof pLng !== 'number' ||
            !isValidCoordinatePair(pLat, pLng) ||
            isKnownBogusGoogleCenter(pLat, pLng)
          ) {
            continue;
          }

          const distanceMeters = Math.round(
            haversineDistanceKm(targetLat, targetLng, pLat, pLng) * 1000
          );

          const address = (place.shortFormattedAddress || place.formattedAddress || '').trim();
          const locationArea = extractLocationAreaFromAddressComponents(
            place.addressComponents,
            place.formattedAddress || address
          );

          const { category, cuisineTypes } = inferCategoryAndCuisinesFromGoogleSignals({
            name: displayName,
            primaryType: place.primaryType,
            primaryTypeDisplayName: place.primaryTypeDisplayName,
            types: place.types,
          });

          const firstPhoto = place.photos && place.photos.length > 0 ? place.photos[0] : undefined;
          let livePhotoUrl: string | undefined;
          let photoAttributions: Array<{ displayName: string; uri: string }> | undefined;
          if (firstPhoto) {
            try {
              livePhotoUrl = firstPhoto.getURI({ maxWidth: 480 });
              const rawAttrs = (firstPhoto.authorAttributions || []) as PlacePhotoAttributionLike[];
              const attrs = rawAttrs
                .map((attr) => ({
                  displayName: (attr.displayName || '').trim(),
                  uri: (attr.uri || '').trim(),
                }))
                .filter((attr) => Boolean(attr.displayName));
              if (attrs.length > 0) {
                photoAttributions = attrs;
              }
            } catch {
              livePhotoUrl = undefined;
            }
          }

          mapped.push({
            placeId: place.id || undefined,
            name: displayName,
            category,
            categoryLabel: place.primaryTypeDisplayName || undefined,
            address: address || undefined,
            locationArea,
            cuisineTypes,
            mapsUrl:
              (place.googleMapsURI || '').trim() ||
              `https://www.google.com/maps/search/?api=1&query=${pLat},${pLng}`,
            promoUrl: (place.websiteURI || '').trim(),
            phone: normalizePhoneDisplay(place.nationalPhoneNumber || '') || undefined,
            noteSnippet: '',
            lat: pLat,
            lng: pLng,
            rating:
              typeof place.rating === 'number' && place.rating > 0 ? place.rating : undefined,
            userRatingCount:
              typeof place.userRatingCount === 'number' && place.userRatingCount >= 0
                ? place.userRatingCount
                : undefined,
            distanceMeters,
            livePhotoUrl,
            photoAttributions,
          });
        }

        mapped.sort((a, b) => (a.distanceMeters ?? 999999) - (b.distanceMeters ?? 999999));

        if (mapped.length === 0) {
          await runBackendFallback();
          return;
        }

        onSearchStateChangeRef.current({
          loading: false,
          error: null,
          provider: 'google_places',
          candidates: mapped,
        });
      } catch (err) {
        if (controller.signal.aborted || seq !== searchSeqRef.current) return;
        if (isPlacesQuotaError(err)) {
          window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
          onPlacesQuotaTriggeredRef.current();
        }
        await runBackendFallback();
      }
    };

    void runSearch();

    return () => {
      controller.abort();
    };
  }, [searchKey, isPlacesLibReady, placesQuotaBlocked, placesLib, radiusMeters, debouncedQuery]);

  const handleUseViewportCenter = () => {
    if (!map) return;
    const c = map.getCenter();
    if (!c) return;
    const lat = c.lat();
    const lng = c.lng();
    if (isValidCoordinatePair(lat, lng)) {
      onSearchCenterChange({ lat, lng });
    }
  };

  return (
    <div className="relative h-52 sm:h-60 w-full rounded-2xl overflow-hidden border border-[var(--app-border)] bg-[var(--app-surface-subtle)]">
      <GoogleMap
        defaultCenter={searchCenter}
        defaultZoom={getSearchZoomForRadius(radiusMeters)}
        mapId={googleMapId}
        colorScheme={isDarkMap ? ColorScheme.DARK : ColorScheme.LIGHT}
        gestureHandling="greedy"
        disableDefaultUI
        clickableIcons={false}
        internalUsageAttributionIds={['gmp_mcp_codeassist_v1_aistudio']}
        onClick={(e) => {
          const latLng = e.detail?.latLng;
          if (!latLng) return;
          if (isValidCoordinatePair(latLng.lat, latLng.lng)) {
            onSearchCenterChange({ lat: latLng.lat, lng: latLng.lng });
          }
        }}
        className="w-full h-full"
        style={{ width: '100%', height: '100%' }}
      >
        {userGps && (
          <AdvancedMarker
            position={userGps}
            anchorPoint={AdvancedMarkerAnchorPoint.CENTER}
            title="Mevcut GPS konumunuz"
            zIndex={700}
          >
            <div
              style={{
                width: 24,
                height: 24,
                borderRadius: 9999,
                background: 'rgba(14, 165, 233, 0.22)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <div
                style={{
                  width: 12,
                  height: 12,
                  borderRadius: 9999,
                  background: '#0284c7',
                  border: '2px solid #ffffff',
                  boxShadow: '0 2px 6px rgba(15,23,42,0.35)',
                }}
              />
            </div>
          </AdvancedMarker>
        )}

        <AdvancedMarker
          position={searchCenter}
          draggable
          title="Arama merkezi (haritada dokunun veya sürükleyin)"
          zIndex={850}
          onDragEnd={(e) => {
            const lat = e.latLng?.lat();
            const lng = e.latLng?.lng();
            if (typeof lat === 'number' && typeof lng === 'number' && isValidCoordinatePair(lat, lng)) {
              onSearchCenterChange({ lat, lng });
            }
          }}
        >
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              cursor: 'grab',
            }}
          >
            <div
              style={{
                width: 28,
                height: 28,
                borderRadius: 9999,
                background: '#f97316',
                color: '#ffffff',
                border: '2.5px solid #ffffff',
                boxShadow: '0 4px 12px rgba(249,115,22,0.45)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <MapPin style={{ width: 14, height: 14 }} />
            </div>
            <div
              style={{
                width: 0,
                height: 0,
                borderLeft: '5px solid transparent',
                borderRight: '5px solid transparent',
                borderTop: '6px solid #f97316',
                marginTop: -1,
              }}
            />
          </div>
        </AdvancedMarker>

        {candidates.map((cand, idx) => {
          if (typeof cand.lat !== 'number' || typeof cand.lng !== 'number') return null;
          const isSelected = selectedIdx === idx;
          return (
            <AdvancedMarker
              key={`${cand.placeId || cand.name}-${idx}`}
              position={{ lat: cand.lat, lng: cand.lng }}
              title={cand.name}
              zIndex={isSelected ? 1000 : 400 - idx}
              collisionBehavior={
                isSelected
                  ? CollisionBehavior.REQUIRED
                  : CollisionBehavior.OPTIONAL_AND_HIDES_LOWER_PRIORITY
              }
              onClick={() => onSelectCandidateIdx(idx)}
            >
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  transform: isSelected ? 'scale(1.18)' : 'scale(1)',
                  transformOrigin: 'bottom center',
                  transition: 'transform 150ms cubic-bezier(0.16,1,0.3,1)',
                  cursor: 'pointer',
                }}
              >
                <div
                  style={{
                    minWidth: 26,
                    height: 26,
                    padding: '0 7px',
                    borderRadius: 9999,
                    background: isSelected ? '#059669' : '#0f172a',
                    color: '#ffffff',
                    border: isSelected ? '2.5px solid #ffffff' : '2px solid #e2e8f0',
                    boxShadow: isSelected
                      ? '0 0 0 3px rgba(16,185,129,0.3), 0 6px 14px rgba(15,23,42,0.35)'
                      : '0 3px 8px rgba(15,23,42,0.28)',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontFamily: "'JetBrains Mono', ui-monospace, monospace",
                    fontSize: 11,
                    fontWeight: 700,
                    lineHeight: 1,
                  }}
                >
                  {idx + 1}
                </div>
                <div
                  style={{
                    width: 0,
                    height: 0,
                    borderLeft: '4px solid transparent',
                    borderRight: '4px solid transparent',
                    borderTop: `5px solid ${isSelected ? '#059669' : '#0f172a'}`,
                    marginTop: -1,
                  }}
                />
              </div>
            </AdvancedMarker>
          );
        })}
      </GoogleMap>

      <div className="absolute top-2.5 left-2.5 right-2.5 flex items-center justify-between gap-2 pointer-events-none">
        <span className="pointer-events-auto inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white/92 dark:bg-zinc-900/90 backdrop-blur-sm border border-slate-200/90 dark:border-zinc-700/80 text-[11px] font-medium text-slate-700 dark:text-zinc-200 shadow-xs">
          <span className="w-2 h-2 rounded-full bg-orange-500 shrink-0" />
          <span>Haritaya dokunarak veya pini sürükleyerek merkez seçin</span>
        </span>
        <button
          type="button"
          onClick={handleUseViewportCenter}
          className="pointer-events-auto min-h-[32px] shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white/95 dark:bg-zinc-900/95 backdrop-blur-sm border border-slate-300/90 dark:border-zinc-700 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-zinc-800 shadow-sm cursor-pointer"
        >
          <RefreshCw className="w-3 h-3" />
          <span>Bu Noktayı Tara</span>
        </button>
      </div>
    </div>
  );
};

export const MapLocationPicker: React.FC<MapLocationPickerProps> = ({
  theme,
  initialUserCoords = null,
  onUserCoordsDetected,
  existingPlaces,
  actor,
  visitStatus,
  onConfirmPlace,
  onSelectExistingPlace,
  onBackToForm,
}) => {
  const zeroGoogleActive = isClientZeroGoogleMode();
  const googleMapsApiKey = zeroGoogleActive
    ? ''
    : (import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string | undefined)?.trim() || '';
  const isDarkMap = theme === 'black' || theme === 'gray';

  const defaultSeedCenter = useMemo(() => {
    if (
      initialUserCoords &&
      isValidCoordinatePair(initialUserCoords.lat, initialUserCoords.lng) &&
      !isKnownBogusGoogleCenter(initialUserCoords.lat, initialUserCoords.lng)
    ) {
      return initialUserCoords;
    }
    const existingTurkeyPlace = existingPlaces.find(
      (p) =>
        isValidCoordinatePair(p.lat, p.lng) &&
        isWithinTurkeyBounds(p.lat as number, p.lng as number)
    );
    if (existingTurkeyPlace) {
      return {
        lat: existingTurkeyPlace.lat as number,
        lng: existingTurkeyPlace.lng as number,
      };
    }
    return FALLBACK_CENTER;
  }, [initialUserCoords, existingPlaces]);

  const [userGps, setUserGps] = useState<{ lat: number; lng: number } | null>(() =>
    initialUserCoords && isValidCoordinatePair(initialUserCoords.lat, initialUserCoords.lng)
      ? initialUserCoords
      : null
  );
  const [searchCenter, setSearchCenter] = useState<{ lat: number; lng: number }>(defaultSeedCenter);
  const [locatingGps, setLocatingGps] = useState(false);
  const [gpsStatusMsg, setGpsStatusMsg] = useState<string | null>(null);

  const [radiusMeters, setRadiusMeters] = useState<number>(500);
  const [queryInput, setQueryInput] = useState<string>('');
  const [debouncedQuery, setDebouncedQuery] = useState<string>('');
  const [refreshTick, setRefreshTick] = useState<number>(0);

  const [mapLoadFailed, setMapLoadFailed] = useState<boolean>(false);
  const [placesLibReady, setPlacesLibReady] = useState<boolean>(false);
  const [placesQuotaBlocked, setPlacesQuotaBlocked] = useState<boolean>(() => zeroGoogleActive);

  const [loadingPlaces, setLoadingPlaces] = useState<boolean>(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [provider, setProvider] = useState<AutoFillProvider | undefined>(undefined);
  const [candidates, setCandidates] = useState<NearbyCandidateWithPreview[]>([]);
  const [selectedIdx, setSelectedIdx] = useState<number | null>(null);
  const [savingWishlistDirect, setSavingWishlistDirect] = useState<boolean>(false);

  const onUserCoordsDetectedRef = useRef(onUserCoordsDetected);
  onUserCoordsDetectedRef.current = onUserCoordsDetected;

  const requestGpsLocation = useCallback((silentIfUnavailable = false) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      if (!silentIfUnavailable) {
        setGpsStatusMsg(
          'Tarayıcı konum servisi desteklenmiyor; haritadan dokunarak konum seçebilirsiniz.'
        );
      }
      return;
    }

    setLocatingGps(true);
    setGpsStatusMsg(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const nextCoords = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        setLocatingGps(false);
        if (isValidCoordinatePair(nextCoords.lat, nextCoords.lng)) {
          setUserGps(nextCoords);
          setSearchCenter(nextCoords);
          onUserCoordsDetectedRef.current?.(nextCoords);
          setGpsStatusMsg(null);
        }
      },
      () => {
        setLocatingGps(false);
        setGpsStatusMsg(
          'Konum izni alınamadı. Harita merkezini kaydırarak veya arama kutusunu kullanarak mekân bulabilirsiniz.'
        );
      },
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 45000 }
    );
  }, []);

  useEffect(() => {
    if (!initialUserCoords) {
      requestGpsLocation(true);
    }
  }, [initialUserCoords, requestGpsLocation]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(queryInput.trim());
    }, 420);
    return () => window.clearTimeout(timer);
  }, [queryInput]);

  useEffect(() => {
    if (!googleMapsApiKey || mapLoadFailed || placesQuotaBlocked || placesLibReady) {
      return;
    }
    const timer = window.setTimeout(() => {
      setMapLoadFailed(true);
    }, 10000);
    return () => window.clearTimeout(timer);
  }, [googleMapsApiKey, mapLoadFailed, placesQuotaBlocked, placesLibReady]);

  // Fallback server-side nearby lookup when Maps JS API key is missing or map failed to load
  const fallbackKeyRef = useRef<string>('');
  useEffect(() => {
    if (googleMapsApiKey && !mapLoadFailed && !placesQuotaBlocked) return;
    const key = `${searchCenter.lat.toFixed(4)}:${searchCenter.lng.toFixed(
      4
    )}:${radiusMeters}:${debouncedQuery.toLocaleLowerCase('tr')}:${refreshTick}`;
    if (fallbackKeyRef.current === key) return;
    fallbackKeyRef.current = key;

    const controller = new AbortController();
    setLoadingPlaces(true);
    setSearchError(null);

    void fetchNearbyPlaces(
      {
        lat: searchCenter.lat,
        lng: searchCenter.lng,
        radiusMeters,
        query: debouncedQuery,
      },
      controller.signal
    ).then((res) => {
      if (controller.signal.aborted) return;
      setLoadingPlaces(false);
      setSearchError(res.error || null);
      setProvider(res.provider);
      setCandidates(res.candidates);
      setSelectedIdx(res.candidates.length > 0 ? 0 : null);
    });

    return () => controller.abort();
  }, [googleMapsApiKey, mapLoadFailed, placesQuotaBlocked, searchCenter, radiusMeters, debouncedQuery, refreshTick]);

  const handleSearchStateChange = useCallback(
    (state: {
      loading: boolean;
      error: string | null;
      provider?: AutoFillProvider;
      candidates?: NearbyCandidateWithPreview[];
    }) => {
      setLoadingPlaces(state.loading);
      setSearchError(state.error);
      if (state.provider !== undefined) {
        setProvider(state.provider);
      }
      if (state.candidates !== undefined) {
        setCandidates(state.candidates);
        setSelectedIdx(state.candidates.length > 0 ? 0 : null);
      }
    },
    []
  );

  const selectedCandidate =
    selectedIdx !== null && candidates[selectedIdx] ? candidates[selectedIdx] : null;

  const selectedDuplicateMatches = useMemo(() => {
    if (!selectedCandidate) return [];
    return findPotentialDuplicatePlaces(
      existingPlaces,
      {
        name: selectedCandidate.name,
        locationArea: selectedCandidate.locationArea,
        mapsUrl: selectedCandidate.mapsUrl,
        lat: selectedCandidate.lat,
        lng: selectedCandidate.lng,
      },
      2
    );
  }, [existingPlaces, selectedCandidate]);

  const hasExactDuplicate = selectedDuplicateMatches.some((m) => m.strength === 'exact');

  const stripPreviewOnlyFields = (cand: NearbyCandidateWithPreview): AutoFillPlaceCandidate => ({
    placeId: cand.placeId,
    name: cand.name,
    category: cand.category,
    categoryLabel: cand.categoryLabel,
    address: cand.address,
    locationArea: cand.locationArea,
    cuisineTypes: cand.cuisineTypes,
    mapsUrl: cand.mapsUrl,
    promoUrl: cand.promoUrl,
    phone: cand.phone,
    noteSnippet: cand.noteSnippet,
    lat: cand.lat,
    lng: cand.lng,
    rating: cand.rating,
    userRatingCount: cand.userRatingCount,
    distanceMeters: cand.distanceMeters,
  });

  const handleConfirmSelected = async (quickAddToWishlist = false) => {
    if (!selectedCandidate) return;
    const clean = stripPreviewOnlyFields(selectedCandidate);
    if (quickAddToWishlist) {
      setSavingWishlistDirect(true);
      try {
        await onConfirmPlace(clean, { quickAddToWishlist: true });
      } finally {
        setSavingWishlistDirect(false);
      }
      return;
    }
    await onConfirmPlace(clean);
  };

  return (
    <div className="space-y-3.5">
      {/* Üst Kontroller: GPS Konumum + Yarıçap + Opsiyonel Filtre */}
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={onBackToForm}
            className="min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-[var(--app-border-strong)] bg-[var(--app-surface-soft)] text-xs font-semibold text-slate-700 dark:text-zinc-200 hover:bg-[var(--app-surface-subtle)] transition-colors cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Forma Dön</span>
          </button>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => requestGpsLocation(false)}
              disabled={locatingGps}
              className="min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-sky-600 text-white text-xs font-semibold hover:bg-sky-500 shadow-xs transition-colors disabled:opacity-60 cursor-pointer"
            >
              {locatingGps ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <LocateFixed className="w-3.5 h-3.5" />
              )}
              <span>{locatingGps ? 'Konum Alınıyor...' : 'Konumuma Git'}</span>
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
            {RADIUS_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                onClick={() => setRadiusMeters(opt.value)}
                className={`min-h-[34px] px-2.5 py-1 rounded-lg text-xs font-semibold border transition-colors whitespace-nowrap cursor-pointer ${
                  radiusMeters === opt.value
                    ? 'bg-emerald-600 border-emerald-600 text-white shadow-xs'
                    : 'bg-[var(--app-surface-soft)] border-[var(--app-border-strong)] text-slate-700 dark:text-zinc-200 hover:bg-[var(--app-surface-subtle)]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setRefreshTick((t) => t + 1)}
            disabled={loadingPlaces}
            className="min-h-[34px] inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[var(--app-border-strong)] bg-[var(--app-surface-soft)] text-[11px] font-semibold text-slate-700 dark:text-zinc-200 hover:bg-[var(--app-surface-subtle)] disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`w-3 h-3 ${loadingPlaces ? 'animate-spin' : ''}`} />
            <span>Yenile</span>
          </button>
        </div>

        <div className="flex gap-2">
          <div className="relative flex-1 min-w-0">
            <Search className="w-4 h-4 text-slate-400 dark:text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={queryInput}
              onChange={(e) => setQueryInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  setDebouncedQuery(queryInput.trim());
                  setRefreshTick((t) => t + 1);
                }
              }}
              placeholder="Yakında ara / filtrele (ör. kokoreç, kahve, kebap)..."
              className="w-full min-h-[42px] pl-9 pr-8 py-2 rounded-xl border border-[var(--app-border-strong)] bg-[var(--app-surface-soft)] text-base sm:text-xs text-slate-900 dark:text-zinc-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-emerald-600"
            />
            {queryInput && (
              <button
                type="button"
                aria-label="Aramayı temizle"
                onClick={() => {
                  setQueryInput('');
                  setDebouncedQuery('');
                }}
                className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded-md text-slate-400 hover:text-slate-600 dark:hover:text-zinc-200"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={() => {
              setDebouncedQuery(queryInput.trim());
              setRefreshTick((t) => t + 1);
            }}
            className="min-h-[42px] shrink-0 inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-500 shadow-xs cursor-pointer"
          >
            <Search className="w-3.5 h-3.5" />
            <span>Ara</span>
          </button>
        </div>

        {gpsStatusMsg && (
          <p className="text-[11px] text-amber-800 dark:text-amber-200 bg-amber-50 dark:bg-amber-500/12 border border-amber-200 dark:border-amber-400/35 rounded-xl px-3 py-2">
            {gpsStatusMsg}
          </p>
        )}
      </div>

      {/* İnteraktif Google Haritası */}
      {googleMapsApiKey && !mapLoadFailed && !placesQuotaBlocked ? (
        <APIProvider
          apiKey={googleMapsApiKey}
          libraries={['marker', 'places']}
          language="tr"
          region="TR"
          onError={() => setMapLoadFailed(true)}
        >
          <InnerPickerCanvas
            isDarkMap={isDarkMap}
            searchCenter={searchCenter}
            userGps={userGps}
            radiusMeters={radiusMeters}
            debouncedQuery={debouncedQuery}
            refreshTick={refreshTick}
            placesQuotaBlocked={placesQuotaBlocked}
            candidates={candidates}
            selectedIdx={selectedIdx}
            onMapLoadFailed={() => setMapLoadFailed(true)}
            onPlacesLibReady={() => setPlacesLibReady(true)}
            onSearchCenterChange={setSearchCenter}
            onSelectCandidateIdx={setSelectedIdx}
            onPlacesQuotaTriggered={() => setPlacesQuotaBlocked(true)}
            onSearchStateChange={handleSearchStateChange}
          />
        </APIProvider>
      ) : (
        <div className="rounded-2xl border border-[var(--app-border)] bg-[var(--app-surface-subtle)] p-3.5 text-xs text-slate-600 dark:text-zinc-300 space-y-1.5">
          <p className="font-semibold text-slate-800 dark:text-zinc-100">
            Harita önizlemesi yüklenemedi; konumunuza göre yakındaki mekânlar listeleniyor
          </p>
          <p className="text-[11px] opacity-90">
            Merkez koordinat: {searchCenter.lat.toFixed(4)}, {searchCenter.lng.toFixed(4)} · Arama yarıçapı:{' '}
            {radiusMeters >= 1000 ? `${radiusMeters / 1000} km` : `${radiusMeters} m`}
          </p>
        </div>
      )}

      {/* Seçili Mekân Önizleme Kartı */}
      {selectedCandidate && (
        <div
          aria-label="Seçili mekân önizlemesi"
          className="rounded-2xl border border-emerald-300 dark:border-emerald-400/45 bg-emerald-50/60 dark:bg-emerald-500/10 p-3.5 space-y-3"
        >
          <div className="flex items-start gap-3">
            {selectedCandidate.livePhotoUrl && (
              <div className="w-16 h-16 sm:w-20 sm:h-20 rounded-xl overflow-hidden shrink-0 border border-[var(--app-border)] bg-slate-200 dark:bg-zinc-800">
                <img
                  src={selectedCandidate.livePhotoUrl}
                  alt={selectedCandidate.name}
                  className="w-full h-full object-cover"
                  loading="lazy"
                />
              </div>
            )}

            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="inline-flex items-center justify-center w-5 h-5 rounded-full bg-emerald-600 text-white text-[11px] font-bold font-mono shrink-0">
                      {(selectedIdx ?? 0) + 1}
                    </span>
                    <h3 className="text-sm font-bold text-slate-900 dark:text-zinc-100 truncate">
                      {selectedCandidate.name}
                    </h3>
                  </div>
                  <p className="text-[11px] text-slate-600 dark:text-zinc-300 mt-0.5">
                    {selectedCandidate.categoryLabel ||
                      getCategoryLabel(selectedCandidate.category)}
                    {typeof selectedCandidate.distanceMeters === 'number' && (
                      <> · ~{formatDistanceLabel(selectedCandidate.distanceMeters / 1000)}</>
                    )}
                    {selectedCandidate.locationArea && <> · {selectedCandidate.locationArea}</>}
                  </p>
                </div>

                {typeof selectedCandidate.rating === 'number' && (
                  <span className="shrink-0 inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-amber-100/90 dark:bg-amber-500/20 text-amber-900 dark:text-amber-200 text-[11px] font-semibold tabular-nums">
                    <Star className="w-3 h-3 fill-amber-500 text-amber-500" />
                    <span>{selectedCandidate.rating.toFixed(1)}</span>
                    {typeof selectedCandidate.userRatingCount === 'number' &&
                      selectedCandidate.userRatingCount > 0 && (
                        <span className="opacity-75">({selectedCandidate.userRatingCount})</span>
                      )}
                  </span>
                )}
              </div>

              {selectedCandidate.address && (
                <p className="text-[11px] text-slate-500 dark:text-zinc-400 line-clamp-2">
                  {selectedCandidate.address}
                </p>
              )}

              {selectedCandidate.cuisineTypes.length > 0 && (
                <div className="flex flex-wrap gap-1 pt-0.5">
                  {selectedCandidate.cuisineTypes.slice(0, 4).map((tag) => (
                    <span
                      key={tag}
                      className="px-2 py-0.5 rounded-md bg-[var(--app-surface)] border border-[var(--app-border)] text-[10px] font-semibold text-slate-700 dark:text-zinc-200"
                    >
                      {tag}
                    </span>
                  ))}
                </div>
              )}

              {selectedCandidate.photoAttributions &&
                selectedCandidate.photoAttributions.length > 0 && (
                  <p className="text-[10px] text-slate-500 dark:text-zinc-400">
                    Fotoğraf:{' '}
                    {selectedCandidate.photoAttributions[0].uri ? (
                      <a
                        href={selectedCandidate.photoAttributions[0].uri}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="underline hover:text-slate-700 dark:hover:text-zinc-200"
                      >
                        {selectedCandidate.photoAttributions[0].displayName}
                      </a>
                    ) : (
                      selectedCandidate.photoAttributions[0].displayName
                    )}
                  </p>
                )}
            </div>
          </div>

          {selectedDuplicateMatches.length > 0 && (
            <div className="rounded-xl bg-amber-50 dark:bg-amber-500/15 border border-amber-300/80 dark:border-amber-400/40 px-3 py-2 flex items-center justify-between gap-2">
              <div className="flex items-start gap-2 min-w-0">
                <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-300 shrink-0 mt-0.5" />
                <div className="min-w-0 text-[11px] text-amber-950 dark:text-amber-100">
                  <p className="font-semibold truncate">
                    {hasExactDuplicate
                      ? 'Bu mekân listede zaten kayıtlı'
                      : 'Benzer bir kayıt bulundu'}
                    : {selectedDuplicateMatches[0].place.name}
                  </p>
                  <p className="opacity-85 truncate">{selectedDuplicateMatches[0].reason}</p>
                </div>
              </div>
              {onSelectExistingPlace && (
                <button
                  type="button"
                  onClick={() => onSelectExistingPlace(selectedDuplicateMatches[0].place)}
                  className="min-h-[32px] shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-600 text-white text-[11px] font-semibold hover:bg-amber-500 cursor-pointer"
                >
                  <span>Kayda Git</span>
                  <ArrowRight className="w-3 h-3" />
                </button>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleConfirmSelected(false)}
              className="flex-1 min-w-[180px] min-h-[42px] inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-500 shadow-sm cursor-pointer"
            >
              <Check className="w-4 h-4" />
              <span>Mekân Doğru · Bilgileri Forma Aktar</span>
            </button>

            {actor && visitStatus === 'wishlist' && !hasExactDuplicate && (
              <button
                type="button"
                disabled={savingWishlistDirect}
                onClick={() => void handleConfirmSelected(true)}
                className="min-h-[42px] inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl bg-orange-500 text-white text-xs font-semibold hover:bg-orange-400 shadow-sm disabled:opacity-60 cursor-pointer"
              >
                {savingWishlistDirect ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <BookmarkPlus className="w-3.5 h-3.5" />
                )}
                <span>Doğrudan Listeye Ekle</span>
              </button>
            )}

            {selectedCandidate.mapsUrl && (
              <a
                href={selectedCandidate.mapsUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="min-h-[42px] inline-flex items-center justify-center gap-1 px-3 py-2 rounded-xl border border-[var(--app-border-strong)] bg-[var(--app-surface)] text-xs font-semibold text-slate-700 dark:text-zinc-200 hover:bg-[var(--app-surface-subtle)]"
              >
                <span>Harita</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            )}
          </div>
        </div>
      )}

      {/* Bulunan Mekânlar Listesi (Yakından Uzağa Sıralı) */}
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h4 className="text-xs font-semibold text-slate-800 dark:text-zinc-100">
            {loadingPlaces
              ? 'Yakındaki mekânlar taranıyor...'
              : candidates.length > 0
                ? `Yakında ${candidates.length} mekân bulundu (yakından uzağa)`
                : 'Yakındaki mekânlar'}
          </h4>
          {provider && !loadingPlaces && candidates.length > 0 && (
            <span className="text-[10px] font-medium text-slate-500 dark:text-zinc-400">
              {provider === 'google_places' ? 'Google Places' : 'OpenStreetMap'}
            </span>
          )}
        </div>

        {loadingPlaces ? (
          <div className="rounded-xl border border-[var(--app-border)] bg-[var(--app-surface-soft)] px-4 py-6 flex items-center justify-center gap-2 text-xs text-slate-600 dark:text-zinc-300">
            <Loader2 className="w-4 h-4 animate-spin text-emerald-600" />
            <span>Konum çevresindeki mekânlar getiriliyor...</span>
          </div>
        ) : searchError ? (
          <div className="rounded-xl border border-amber-200 dark:border-amber-400/35 bg-amber-50/75 dark:bg-amber-500/12 px-3.5 py-3 text-xs text-amber-900 dark:text-amber-200">
            {searchError}
          </div>
        ) : candidates.length === 0 ? (
          <div className="rounded-xl border border-[var(--app-border)] bg-[var(--app-surface-soft)] px-3.5 py-4 text-center space-y-1.5">
            <p className="text-xs font-medium text-slate-700 dark:text-zinc-200">
              Bu noktada seçili yarıçapta mekân bulunamadı.
            </p>
            <p className="text-[11px] text-slate-500 dark:text-zinc-400">
              Yarıçapı büyütebilir (1 km / 2 km), haritada başka bir noktaya dokunabilir veya arama kutusunu temizleyebilirsiniz.
            </p>
          </div>
        ) : (
          <div className="space-y-1.5 max-h-56 overflow-y-auto pr-0.5">
            {candidates.map((cand, idx) => {
              const isSelected = selectedIdx === idx;
              const distText =
                typeof cand.distanceMeters === 'number'
                  ? formatDistanceLabel(cand.distanceMeters / 1000)
                  : '';
              const catLabel = cand.categoryLabel || getCategoryLabel(cand.category);

              return (
                <button
                  key={`${cand.placeId || cand.name}-${idx}`}
                  type="button"
                  onClick={() => setSelectedIdx(idx)}
                  className={`w-full min-h-[52px] text-left rounded-xl border px-3 py-2 flex items-center justify-between gap-2.5 transition-colors cursor-pointer ${
                    isSelected
                      ? 'bg-emerald-100/80 dark:bg-emerald-500/20 border-emerald-400 dark:border-emerald-400/60'
                      : 'bg-[var(--app-surface-soft)] border-[var(--app-border)] hover:border-emerald-400/70 hover:bg-[var(--app-surface-subtle)]'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0 flex-1">
                    <span
                      className={`w-6 h-6 rounded-full text-[11px] font-bold font-mono flex items-center justify-center shrink-0 ${
                        isSelected
                          ? 'bg-emerald-600 text-white'
                          : 'bg-slate-200 dark:bg-zinc-700 text-slate-700 dark:text-zinc-200'
                      }`}
                    >
                      {idx + 1}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-semibold text-slate-900 dark:text-zinc-100 truncate">
                        {cand.name}
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-zinc-400 truncate mt-0.5">
                        {[catLabel, cand.address || cand.locationArea].filter(Boolean).join(' · ')}
                      </p>
                    </div>
                  </div>

                  <div className="shrink-0 flex items-center gap-2">
                    {typeof cand.rating === 'number' && (
                      <span className="inline-flex items-center gap-0.5 text-[11px] font-semibold text-amber-700 dark:text-amber-300 tabular-nums">
                        <Star className="w-3 h-3 fill-amber-500 text-amber-500" />
                        {cand.rating.toFixed(1)}
                      </span>
                    )}
                    {distText && (
                      <span className="px-2 py-0.5 rounded-md bg-[var(--app-surface)] border border-[var(--app-border)] text-[11px] font-mono font-semibold text-slate-700 dark:text-zinc-200 tabular-nums">
                        {distText}
                      </span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
