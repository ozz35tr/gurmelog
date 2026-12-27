import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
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
  DEFAULT_CENTER,
  DEFAULT_ZOOM,
  getClusterColor,
  getPinPalette,
  type MapCameraHandle,
  type MappedEntry,
  type PinTone,
} from '../lib/mapViewTypes';
import {
  isClientZeroGoogleMode,
  TEMPORARY_ACCESS_ISSUE_MESSAGE,
} from '../lib/googleMapsGuard';

function projectLngToWorldX(lng: number, worldSize: number): number {
  return ((lng + 180) / 360) * worldSize;
}

function projectLatToWorldY(lat: number, worldSize: number): number {
  const sinLat = Math.sin((lat * Math.PI) / 180);
  const clamped = Math.min(Math.max(sinLat, -0.9999), 0.9999);
  const y = 0.5 - Math.log((1 + clamped) / (1 - clamped)) / (4 * Math.PI);
  return y * worldSize;
}

function PinToneIcon({ tone }: { tone: PinTone }) {
  if (tone === 'favorite') {
    return (
      <svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor" aria-hidden="true">
        <path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z" />
      </svg>
    );
  }
  if (tone === 'wishlist') {
    return (
      <svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor" aria-hidden="true">
        <path d="M17 3H7c-1.1 0-2 .9-2 2v16l7-3 7 3V5c0-1.1-.9-2-2-2z" />
      </svg>
    );
  }
  if (tone === 'visited') {
    return (
      <svg
        viewBox="0 0 24 24"
        width="12"
        height="12"
        fill="none"
        stroke="currentColor"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <polyline points="20 6 9 17 4 12" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor" aria-hidden="true">
      <path d="M12 17.27L18.18 21l-1.64-7.03L22 9.24l-7.19-.61L12 2 9.19 8.63 2 9.24l5.46 4.73L5.82 21z" />
    </svg>
  );
}

interface GooglePlaceMapCanvasProps {
  apiKey: string;
  mappedEntries: MappedEntry[];
  turkeyEntries: MappedEntry[];
  activeFilter: string;
  isDarkMap: boolean;
  userCoords: { lat: number; lng: number } | null;
  selectedPlaceId: string | null;
  onSelectPlace: (placeId: string | null) => void;
  onSelectCluster: (placeIds: string[] | null) => void;
  onMapClick: () => void;
}

interface InnerGoogleMapProps extends Omit<GooglePlaceMapCanvasProps, 'apiKey'> {
  cameraRef: React.Ref<MapCameraHandle>;
  onLoadFailed: () => void;
}

const InnerGoogleMap = ({
  mappedEntries,
  turkeyEntries,
  activeFilter,
  isDarkMap,
  userCoords,
  selectedPlaceId,
  onSelectPlace,
  onSelectCluster,
  onMapClick,
  onLoadFailed,
  cameraRef,
}: InnerGoogleMapProps) => {
  const map = useMap();
  const coreLib = useMapsLibrary('core');
  const apiLoadingStatus = useApiLoadingStatus();
  const [viewportZoom, setViewportZoom] = useState<number>(DEFAULT_ZOOM);
  const lastFittedSignatureRef = useRef<string>('');
  const userMovedMapRef = useRef<boolean>(false);
  const onLoadFailedRef = useRef(onLoadFailed);
  onLoadFailedRef.current = onLoadFailed;

  const googleMapId =
    (import.meta.env.VITE_GOOGLE_MAPS_MAP_ID as string | undefined)?.trim() || 'DEMO_MAP_ID';

  useEffect(() => {
    if (
      apiLoadingStatus === APILoadingStatus.FAILED ||
      apiLoadingStatus === APILoadingStatus.AUTH_FAILURE
    ) {
      onLoadFailedRef.current();
    }
  }, [apiLoadingStatus]);

  type GoogleMapInstance = NonNullable<ReturnType<typeof useMap>>;

  const fitMapToEntries = useCallback(
    (
      targetMap: GoogleMapInstance,
      targetEntries: MappedEntry[],
      coords: { lat: number; lng: number } | null
    ) => {
      const points: Array<{ lat: number; lng: number }> = targetEntries.map((item) => ({
        lat: item.lat,
        lng: item.lng,
      }));
      if (coords) {
        points.push({ lat: coords.lat, lng: coords.lng });
      }

      if (points.length === 0) {
        if (coords) {
          targetMap.setCenter({ lat: coords.lat, lng: coords.lng });
          targetMap.setZoom(13);
        } else {
          targetMap.setCenter({ lat: DEFAULT_CENTER[0], lng: DEFAULT_CENTER[1] });
          targetMap.setZoom(DEFAULT_ZOOM);
        }
        return;
      }

      if (points.length === 1 || !coreLib) {
        targetMap.setCenter(points[0]);
        targetMap.setZoom(14);
        return;
      }

      const bounds = new coreLib.LatLngBounds();
      for (const pt of points) {
        bounds.extend(pt);
      }
      targetMap.fitBounds(bounds, 48);
      const idleOnce = targetMap.addListener('idle', () => {
        idleOnce.remove();
        const currentZoom = targetMap.getZoom();
        if (typeof currentZoom === 'number' && currentZoom > 15) {
          targetMap.setZoom(15);
        }
      });
    },
    [coreLib]
  );

  useImperativeHandle(
    cameraRef,
    () => ({
      zoomIn: () => {
        if (!map) return;
        const current = map.getZoom() ?? DEFAULT_ZOOM;
        map.setZoom(Math.min(21, current + 1));
      },
      zoomOut: () => {
        if (!map) return;
        const current = map.getZoom() ?? DEFAULT_ZOOM;
        map.setZoom(Math.max(2, current - 1));
      },
      fitAll: (targetEntries, coords) => {
        if (!map) return;
        userMovedMapRef.current = false;
        fitMapToEntries(map, targetEntries, coords);
      },
      panToUser: (coords) => {
        if (!map) return;
        userMovedMapRef.current = true;
        map.panTo({ lat: coords.lat, lng: coords.lng });
        const current = map.getZoom() ?? DEFAULT_ZOOM;
        if (current < 14) {
          map.setZoom(14);
        }
      },
      focusEntry: (entry) => {
        if (!map) return;
        userMovedMapRef.current = true;
        map.panTo({ lat: entry.lat, lng: entry.lng });
        map.setZoom(14);
      },
    }),
    [map, fitMapToEntries]
  );

  useEffect(() => {
    if (!map) return;
    const syncZoom = () => {
      const z = map.getZoom();
      if (typeof z === 'number') {
        setViewportZoom(z);
      }
    };
    syncZoom();
    const idleListener = map.addListener('idle', syncZoom);
    const dragListener = map.addListener('dragstart', () => {
      userMovedMapRef.current = true;
    });
    return () => {
      idleListener.remove();
      dragListener.remove();
    };
  }, [map]);

  useEffect(() => {
    userMovedMapRef.current = false;
  }, [activeFilter]);

  const userLatKey = userCoords ? userCoords.lat.toFixed(5) : '';
  const userLngKey = userCoords ? userCoords.lng.toFixed(5) : '';

  useEffect(() => {
    if (!map || !coreLib) return;
    const fitTargets = turkeyEntries.length > 0 ? turkeyEntries : mappedEntries;
    const signature = fitTargets
      .map((item) => `${item.place.id}:${item.lat.toFixed(4)},${item.lng.toFixed(4)}`)
      .join('|');
    if (lastFittedSignatureRef.current === signature) return;
    const hadNoneBefore = lastFittedSignatureRef.current === '';
    lastFittedSignatureRef.current = signature;

    if (!userMovedMapRef.current || hadNoneBefore) {
      const coords =
        userLatKey && userLngKey
          ? { lat: Number(userLatKey), lng: Number(userLngKey) }
          : null;
      fitMapToEntries(map, fitTargets, coords);
    }
  }, [map, coreLib, mappedEntries, turkeyEntries, userLatKey, userLngKey, fitMapToEntries]);

  const clusteredBuckets = useMemo(() => {
    if (mappedEntries.length === 0) return [];
    const zoom = viewportZoom;
    const cellSizePx = zoom >= 16 ? 20 : zoom >= 14 ? 38 : 48;
    const worldSize = Math.pow(2, zoom) * 256;
    const buckets: Record<string, MappedEntry[]> = Object.create(null);

    for (const item of mappedEntries) {
      const wx = projectLngToWorldX(item.lng, worldSize);
      const wy = projectLatToWorldY(item.lat, worldSize);
      const cellX = Math.floor(wx / cellSizePx);
      const cellY = Math.floor(wy / cellSizePx);
      const key = `${cellX}:${cellY}`;
      if (buckets[key]) {
        buckets[key].push(item);
      } else {
        buckets[key] = [item];
      }
    }

    return Object.entries(buckets).map(([bucketKey, items]) => ({
      bucketKey,
      items,
    }));
  }, [mappedEntries, viewportZoom]);

  const handleClusterMarkerClick = useCallback(
    (items: MappedEntry[]) => {
      if (!map) return;
      let minLat = Infinity;
      let maxLat = -Infinity;
      let minLng = Infinity;
      let maxLng = -Infinity;
      for (const item of items) {
        if (item.lat < minLat) minLat = item.lat;
        if (item.lat > maxLat) maxLat = item.lat;
        if (item.lng < minLng) minLng = item.lng;
        if (item.lng > maxLng) maxLng = item.lng;
      }

      const latSpan = Math.abs(maxLat - minLat);
      const lngSpan = Math.abs(maxLng - minLng);
      const areIdenticalSpot = latSpan < 0.00025 && lngSpan < 0.00025;
      const currentZoom = map.getZoom() ?? viewportZoom;

      if (!areIdenticalSpot && currentZoom < 16 && coreLib) {
        onSelectPlace(null);
        onSelectCluster(null);
        const bounds = new coreLib.LatLngBounds(
          { lat: minLat, lng: minLng },
          { lat: maxLat, lng: maxLng }
        );
        map.fitBounds(bounds, 64);
        const idleOnce = map.addListener('idle', () => {
          idleOnce.remove();
          const z = map.getZoom();
          if (typeof z === 'number' && z > 17) {
            map.setZoom(17);
          }
        });
      } else {
        onSelectPlace(null);
        onSelectCluster(items.map((item) => item.place.id));
      }
    },
    [map, coreLib, viewportZoom, onSelectPlace, onSelectCluster]
  );

  return (
    <GoogleMap
      defaultCenter={{ lat: DEFAULT_CENTER[0], lng: DEFAULT_CENTER[1] }}
      defaultZoom={DEFAULT_ZOOM}
      mapId={googleMapId}
      colorScheme={isDarkMap ? ColorScheme.DARK : ColorScheme.LIGHT}
      gestureHandling="greedy"
      disableDefaultUI
      clickableIcons={false}
      internalUsageAttributionIds={['gmp_mcp_codeassist_v1_aistudio']}
      onClick={() => onMapClick()}
      className="w-full h-full"
      style={{ width: '100%', height: '100%' }}
    >
      {clusteredBuckets.map(({ bucketKey, items }) => {
        if (items.length === 1) {
          const entry = items[0];
          const isSelected = selectedPlaceId === entry.place.id;
          const hasRating = entry.place.reviewCount > 0 && entry.place.avgRating > 0;
          const palette = getPinPalette(entry.tone, hasRating);
          const labelText = hasRating ? entry.place.avgRating.toFixed(1) : '';
          const zIndex = isSelected ? 1000 : entry.tone === 'favorite' ? 200 : 10;

          return (
            <AdvancedMarker
              key={`place-${entry.place.id}`}
              position={{ lat: entry.lat, lng: entry.lng }}
              title={entry.place.name}
              zIndex={zIndex}
              collisionBehavior={
                isSelected
                  ? CollisionBehavior.REQUIRED
                  : CollisionBehavior.OPTIONAL_AND_HIDES_LOWER_PRIORITY
              }
              onClick={() => {
                onSelectCluster(null);
                onSelectPlace(entry.place.id);
              }}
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
                    height: 28,
                    minWidth: labelText ? 48 : 28,
                    padding: labelText ? '0 8px' : '0',
                    borderRadius: 9999,
                    background: palette.bg,
                    color: palette.text,
                    border: `2px solid ${palette.border}`,
                    boxShadow: isSelected
                      ? '0 0 0 3px rgba(15,23,42,0.28), 0 8px 18px rgba(15,23,42,0.34)'
                      : '0 4px 10px rgba(15,23,42,0.28)',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 4,
                    fontFamily: "'JetBrains Mono', ui-monospace, monospace",
                    fontSize: 11,
                    fontWeight: 700,
                    lineHeight: 1,
                  }}
                >
                  <PinToneIcon tone={entry.tone} />
                  {labelText && <span>{labelText}</span>}
                </div>
                <div
                  style={{
                    width: 0,
                    height: 0,
                    borderLeft: '5px solid transparent',
                    borderRight: '5px solid transparent',
                    borderTop: `6px solid ${palette.bg}`,
                    marginTop: -1,
                    filter: 'drop-shadow(0 2px 2px rgba(15,23,42,0.2))',
                  }}
                />
              </div>
            </AdvancedMarker>
          );
        }

        let sumLat = 0;
        let sumLng = 0;
        for (const item of items) {
          sumLat += item.lat;
          sumLng += item.lng;
        }
        const centerLat = sumLat / items.length;
        const centerLng = sumLng / items.length;
        const primaryColor = getClusterColor(items);
        const size = items.length >= 25 ? 44 : 38;
        const ringBorder = isDarkMap ? 'rgba(255,255,255,0.88)' : '#ffffff';
        const halo = isDarkMap ? 'rgba(16,185,129,0.26)' : 'rgba(4,120,87,0.2)';

        return (
          <AdvancedMarker
            key={`cluster-${bucketKey}-${items.length}`}
            position={{ lat: centerLat, lng: centerLng }}
            anchorPoint={AdvancedMarkerAnchorPoint.CENTER}
            title={`${items.length} mekân`}
            zIndex={300}
            onClick={() => handleClusterMarkerClick(items)}
          >
            <div
              style={{
                width: size,
                height: size,
                borderRadius: 9999,
                background: primaryColor,
                color: '#ffffff',
                border: `2.5px solid ${ringBorder}`,
                boxShadow: `0 0 0 5px ${halo}, 0 6px 14px rgba(15,23,42,0.28)`,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontFamily: "'JetBrains Mono', ui-monospace, monospace",
                fontSize: 12,
                fontWeight: 700,
                fontVariantNumeric: 'tabular-nums',
                cursor: 'pointer',
              }}
            >
              {items.length}
            </div>
          </AdvancedMarker>
        );
      })}

      {userCoords && (
        <AdvancedMarker
          position={{ lat: userCoords.lat, lng: userCoords.lng }}
          anchorPoint={AdvancedMarkerAnchorPoint.CENTER}
          title="Konumunuz"
          zIndex={900}
        >
          <div
            style={{
              width: 32,
              height: 32,
              borderRadius: 9999,
              background: 'rgba(14, 165, 233, 0.2)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <div
              style={{
                width: 14,
                height: 14,
                borderRadius: 9999,
                background: '#0284c7',
                border: '2.5px solid #ffffff',
                boxShadow: '0 2px 6px rgba(15,23,42,0.35)',
              }}
            />
          </div>
        </AdvancedMarker>
      )}
    </GoogleMap>
  );
};

export const GooglePlaceMapCanvas = forwardRef<MapCameraHandle, GooglePlaceMapCanvasProps>(
  function GooglePlaceMapCanvas({ apiKey, ...rest }, ref) {
    const [loadFailed, setLoadFailed] = useState(false);
    const zeroGoogle = isClientZeroGoogleMode();

    const handleLoadFailed = useCallback(() => {
      setLoadFailed(true);
    }, []);

    if (zeroGoogle || !apiKey) {
      return (
        <div
          className="h-full w-full flex items-center justify-center p-4 bg-[var(--app-surface-subtle)]"
          aria-label="Google Maps kapalı"
        >
          <div className="max-w-sm w-full rounded-2xl border border-[var(--app-border)] bg-[var(--app-surface)] p-5 text-center space-y-2 shadow-sm">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
              {zeroGoogle ? 'Harita servisi geçici olarak kapalı' : 'Google Maps anahtarı bulunamadı'}
            </h3>
            <p className="text-xs text-slate-600 dark:text-zinc-300 leading-relaxed">
              {zeroGoogle
                ? 'Ücretsiz/yerel mod aktif olduğu için Google Haritalar çağrısı yapılmıyor.'
                : TEMPORARY_ACCESS_ISSUE_MESSAGE}
            </p>
          </div>
        </div>
      );
    }

    return (
      <div className="h-full w-full relative isolate z-0" aria-label="Google Maps harita görünümü">
        <APIProvider
          apiKey={apiKey}
          libraries={['marker']}
          language="tr"
          region="TR"
          onError={handleLoadFailed}
        >
          <InnerGoogleMap {...rest} onLoadFailed={handleLoadFailed} cameraRef={ref} />
        </APIProvider>

        {loadFailed && (
          <div className="absolute inset-0 z-20 flex items-center justify-center p-4 bg-[var(--app-surface)]/90 backdrop-blur-sm">
            <div className="max-w-sm w-full rounded-2xl border border-[var(--app-border)] bg-[var(--app-surface)] p-5 text-center space-y-2 shadow-lg">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                Google Maps yüklenemedi
              </h3>
              <p className="text-xs text-slate-600 dark:text-zinc-300 leading-relaxed">
                {TEMPORARY_ACCESS_ISSUE_MESSAGE}
              </p>
            </div>
          </div>
        )}
      </div>
    );
  }
);
