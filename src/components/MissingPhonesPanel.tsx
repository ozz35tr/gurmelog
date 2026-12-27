import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  Info,
  Loader2,
  Phone,
  RefreshCw,
  Search,
  Square,
} from 'lucide-react';
import { formatFriendlyFirestoreError } from '../lib/firebase';
import {
  applyMissingPhones,
  fetchMissingPhonePlaces,
  lookupMissingPhonesBatch,
  type GooglePlacesErrorCode,
  type GooglePlacesKeySource,
  type GooglePlacesMonthlyQuota,
  type MissingPhonePlace,
  type PhoneLookupResult,
  type PhoneLookupSource,
} from '../lib/tursoService';

interface MissingPhonesPanelProps {
  active: boolean;
  onClose: () => void;
  onOpenPlace?: (placeId: string) => void;
  onCountChange?: (missingCount: number) => void;
  onPhonesUpdated?: (updates: Array<{ placeId: string; phone: string }>) => void;
  onBusyChange?: (busy: boolean) => void;
}

interface RowState {
  scanned: boolean;
  phone: string;
  selected: boolean;
  source: PhoneLookupSource | null;
  matchedName?: string;
  matchedArea?: string;
  error?: string;
}

const LOOKUP_BATCH_SIZE = 3;

function getSourceBadge(source: PhoneLookupSource | null): {
  label: string;
  className: string;
} | null {
  if (!source) return null;
  switch (source) {
    case 'google_places':
      return {
        label: 'Google Places',
        className:
          'bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30',
      };
    case 'google_maps':
      return {
        label: 'Google Maps',
        className:
          'bg-sky-50 text-sky-800 border-sky-200 dark:bg-sky-500/15 dark:text-sky-300 dark:border-sky-500/30',
      };
    case 'osm':
      return {
        label: 'OpenStreetMap',
        className:
          'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/30',
      };
    case 'none':
      return {
        label: 'Bulunamadı',
        className:
          'bg-slate-100 text-slate-600 border-slate-200 dark:bg-zinc-800 dark:text-zinc-400 dark:border-zinc-700',
      };
  }
}

function hasValidPhoneDigits(raw: string): boolean {
  const digits = raw.replace(/\D/g, '');
  return digits.length >= 7 && digits.length <= 15;
}

function buildGoogleSearchUrl(place: MissingPhonePlace): string {
  const query = [place.name, place.locationArea, 'telefon'].filter(Boolean).join(' ');
  return `https://www.google.com/search?q=${encodeURIComponent(query)}`;
}

type FallbackReason = 'quota' | 'billing' | 'rate_limit' | 'config';

function isQuotaExhaustedMessage(message?: string): boolean {
  if (!message) return false;
  return /ayki ücretsiz Google Places|ücret oluşmaması/i.test(message);
}

function classifyGoogleFallbackReason(result?: Pick<PhoneLookupResult, 'error' | 'errorCode' | 'errorStatus'>): FallbackReason | null {
  if (!result) return null;
  const code: GooglePlacesErrorCode | undefined = result.errorCode;
  const msg = result.error || '';

  if (code === 'quota' || isQuotaExhaustedMessage(msg)) {
    return 'quota';
  }
  if (code === 'billing') {
    return 'billing';
  }
  if (code === 'rate_limit' || result.errorStatus === 429) {
    return 'rate_limit';
  }
  if (
    code === 'api_key_referrer' ||
    code === 'api_key_restriction' ||
    code === 'api_disabled' ||
    code === 'invalid_key' ||
    code === 'permission' ||
    result.errorStatus === 403
  ) {
    return 'config';
  }

  // Fallback for responses without structured errorCode
  if (!msg) return null;
  if (/BILLING_DISABLED|billing not enabled|must enable billing|Cloud Billing/i.test(msg)) {
    return 'billing';
  }
  if (/429|RESOURCE_EXHAUSTED|RATE_LIMIT_EXCEEDED|QUOTA_EXCEEDED|kotası/i.test(msg)) {
    return 'rate_limit';
  }
  if (/403|erişim hatası|Permission denied|API key|API_KEY_|SERVICE_DISABLED|REFERRER|kısıtlama/i.test(msg)) {
    return 'config';
  }
  return null;
}

function buildFallbackSummaryText(reason: FallbackReason): string {
  switch (reason) {
    case 'quota':
      return 'Aylık ücretsiz Google Places kotasına ulaşıldığı için ücretsiz kaynaklar kullanıldı.';
    case 'billing':
      return 'Google Cloud Billing hatası döndüğü için ücretsiz kaynaklar kullanıldı.';
    case 'rate_limit':
      return 'Google Places anlık/günlük kota sınırına (429) takıldığı için ücretsiz kaynaklar kullanıldı.';
    case 'config':
      return 'Google Places API anahtarı/erişim kısıtlaması (403) nedeniyle ücretsiz kaynaklar kullanıldı.';
  }
}

export const MissingPhonesPanel: React.FC<MissingPhonesPanelProps> = ({
  active,
  onClose,
  onOpenPlace,
  onCountChange,
  onPhonesUpdated,
  onBusyChange,
}) => {
  const [places, setPlaces] = useState<MissingPhonePlace[]>([]);
  const [totalPlaces, setTotalPlaces] = useState(0);
  const [googlePlacesConfigured, setGooglePlacesConfigured] = useState(true);
  const [googlePlacesKeySource, setGooglePlacesKeySource] = useState<GooglePlacesKeySource | undefined>(undefined);
  const [zeroGoogleMode, setZeroGoogleMode] = useState(false);
  const [quota, setQuota] = useState<GooglePlacesMonthlyQuota | null>(null);
  const [freeOnlyMode, setFreeOnlyMode] = useState(false);
  const [autoSwitchedFree, setAutoSwitchedFree] = useState<FallbackReason | null>(null);
  const [autoSwitchedDetail, setAutoSwitchedDetail] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadedOnce, setLoadedOnce] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [singleLookupId, setSingleLookupId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [scanProgress, setScanProgress] = useState({ done: 0, total: 0 });
  const [rowStates, setRowStates] = useState<Record<string, RowState>>({});
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ tone: 'success' | 'warning'; text: string } | null>(
    null
  );

  const abortRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current = true;
    };
  }, []);

  useEffect(() => {
    onBusyChange?.(scanning || saving || Boolean(singleLookupId));
  }, [scanning, saving, singleLookupId, onBusyChange]);

  const loadList = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchMissingPhonePlaces();
      if (!mountedRef.current) return;
      setPlaces(data.places);
      setTotalPlaces(data.totalPlaces);
      setGooglePlacesConfigured(data.googlePlacesConfigured);
      setGooglePlacesKeySource(data.googlePlacesKeySource);
      const isZeroGoogle = Boolean(data.zeroGoogleMode || data.googlePlacesQuota?.zeroGoogleMode);
      setZeroGoogleMode(isZeroGoogle);
      if (data.googlePlacesQuota) {
        setQuota(data.googlePlacesQuota);
        if (isZeroGoogle) {
          setFreeOnlyMode(true);
          setAutoSwitchedFree(null);
          setAutoSwitchedDetail(null);
        } else if (data.googlePlacesQuota.textRemaining <= 0) {
          setFreeOnlyMode(true);
          setAutoSwitchedFree('quota');
          setAutoSwitchedDetail(null);
        }
      }
      if (!data.googlePlacesConfigured || isZeroGoogle) {
        setFreeOnlyMode(true);
      }
      setLoadedOnce(true);
      onCountChange?.(data.missingCount);
      setRowStates((prev) => {
        const next: Record<string, RowState> = {};
        for (const place of data.places) {
          if (prev[place.id]) {
            next[place.id] = prev[place.id];
          }
        }
        return next;
      });
    } catch (err) {
      if (!mountedRef.current) return;
      setError(formatFriendlyFirestoreError(err, 'Eksik telefon listesi yüklenemedi.'));
    } finally {
      if (mountedRef.current) {
        setLoading(false);
      }
    }
  }, [onCountChange]);

  useEffect(() => {
    if (active && !loadedOnce && !loading) {
      void loadList();
    }
  }, [active, loadedOnce, loading, loadList]);

  useEffect(() => {
    if (!active && scanning) {
      abortRef.current = true;
    }
  }, [active, scanning]);

  const applyLookupResults = useCallback(
    (batch: MissingPhonePlace[], results: PhoneLookupResult[]): number => {
      const byId = new Map(results.map((item) => [item.placeId, item]));
      let matchedInBatch = 0;
      for (const place of batch) {
        const found = byId.get(place.id);
        if (hasValidPhoneDigits((found?.phone || '').trim())) {
          matchedInBatch += 1;
        }
      }

      setRowStates((prev) => {
        const next = { ...prev };
        for (const place of batch) {
          const found = byId.get(place.id);
          const cleanPhone = (found?.phone || '').trim();
          const isMatch = hasValidPhoneDigits(cleanPhone);
          const prevState = prev[place.id];
          const preserveManual =
            !isMatch && prevState && hasValidPhoneDigits(prevState.phone) && prevState.selected;
          next[place.id] = {
            scanned: true,
            phone: preserveManual ? prevState.phone : cleanPhone,
            selected: preserveManual ? true : isMatch,
            source: found?.source ?? 'none',
            matchedName: found?.matchedName,
            matchedArea: found?.matchedArea,
            error: found?.error || undefined,
          };
        }
        return next;
      });

      return matchedInBatch;
    },
    []
  );

  const selectedUpdates = useMemo(() => {
    const out: Array<{ placeId: string; phone: string }> = [];
    for (const place of places) {
      const state = rowStates[place.id];
      if (!state?.selected) continue;
      const trimmed = state.phone.trim();
      if (!hasValidPhoneDigits(trimmed)) continue;
      out.push({ placeId: place.id, phone: trimmed });
    }
    return out;
  }, [places, rowStates]);

  const scannedCount = useMemo(
    () => places.filter((place) => rowStates[place.id]?.scanned).length,
    [places, rowStates]
  );

  const foundCount = useMemo(
    () =>
      places.filter((place) => {
        const st = rowStates[place.id];
        return st && hasValidPhoneDigits(st.phone);
      }).length,
    [places, rowStates]
  );

  const handleLookupSingle = async (place: MissingPhonePlace) => {
    if (scanning || saving || singleLookupId) return;
    setSingleLookupId(place.id);
    setError(null);
    setFeedback(null);
    try {
      const { results, googlePlacesQuota } = await lookupMissingPhonesBatch([place.id], {
        skipGooglePlaces: freeOnlyMode,
      });
      if (!mountedRef.current) return;
      if (googlePlacesQuota) {
        setQuota(googlePlacesQuota);
      }
      const matched = applyLookupResults([place], results);
      const firstResult = results[0];
      const firstError = firstResult?.error;
      const quotaExhausted =
        isQuotaExhaustedMessage(firstError) ||
        firstResult?.errorCode === 'quota' ||
        (googlePlacesQuota ? googlePlacesQuota.textRemaining <= 0 : false);
      const fallbackReason = quotaExhausted
        ? 'quota'
        : classifyGoogleFallbackReason(firstResult);

      if (fallbackReason) {
        setFreeOnlyMode(true);
        setAutoSwitchedFree(fallbackReason);
        setAutoSwitchedDetail(firstError || null);
      }
      if (matched > 0) {
        setFeedback({
          tone: 'success',
          text: `"${place.name}" için telefon numarası bulundu. Kontrol edip kaydedebilirsiniz.`,
        });
      } else if (fallbackReason === 'quota') {
        setFeedback({
          tone: 'warning',
          text: `Bu ayki ücretsiz Google Places kotası dolduğu için ücretsiz kaynaklar denendi ancak "${place.name}" bulunamadı. "Ara" ile elle ekleyebilirsiniz.`,
        });
      } else if (fallbackReason) {
        setFeedback({
          tone: 'warning',
          text: `${buildFallbackSummaryText(fallbackReason)} "${place.name}" ücretsiz kaynaklarda bulunamadı.${firstError ? ` Ayrıntı: ${firstError}` : ''}`,
        });
      } else if (firstError) {
        setError(`${place.name}: ${firstError}`);
      } else {
        setFeedback({
          tone: 'warning',
          text: `"${place.name}" için otomatik numara bulunamadı. "Ara" bağlantısı ile Google'da kontrol edip elle girebilirsiniz.`,
        });
      }
    } catch (err) {
      if (mountedRef.current) {
        setError(formatFriendlyFirestoreError(err, 'Telefon sorgusu başarısız oldu.'));
      }
    } finally {
      if (mountedRef.current) {
        setSingleLookupId(null);
      }
    }
  };

  const handleScan = async () => {
    if (scanning || saving || singleLookupId || places.length === 0) return;
    abortRef.current = false;
    setScanning(true);
    setError(null);
    setFeedback(null);

    const targets = places.filter((place) => !rowStates[place.id]?.scanned);
    const listToScan = targets.length > 0 ? targets : places;
    setScanProgress({ done: 0, total: listToScan.length });

    let done = 0;
    let matchedTotal = 0;
    let stopped = false;
    let skipGoogleForRun = freeOnlyMode;
    let fellBackReason: FallbackReason | null = null;
    let fellBackDetail: string | null = null;

    try {
      for (let i = 0; i < listToScan.length; i += LOOKUP_BATCH_SIZE) {
        if (abortRef.current || !mountedRef.current) {
          stopped = true;
          break;
        }
        const batch = listToScan.slice(i, i + LOOKUP_BATCH_SIZE);
        const { results, googlePlacesQuota } = await lookupMissingPhonesBatch(
          batch.map((p) => p.id),
          { skipGooglePlaces: skipGoogleForRun }
        );
        if (!mountedRef.current) return;
        if (googlePlacesQuota) {
          setQuota(googlePlacesQuota);
        }

        matchedTotal += applyLookupResults(batch, results);
        done += batch.length;
        setScanProgress({ done, total: listToScan.length });

        const hitQuotaLimit =
          !skipGoogleForRun &&
          ((googlePlacesQuota && googlePlacesQuota.textRemaining <= 0) ||
            results.some(
              (item) => item.errorCode === 'quota' || isQuotaExhaustedMessage(item.error)
            ));

        if (hitQuotaLimit) {
          skipGoogleForRun = true;
          fellBackReason = 'quota';
          fellBackDetail = null;
          setFreeOnlyMode(true);
          setAutoSwitchedFree('quota');
          setAutoSwitchedDetail(null);
        } else if (!skipGoogleForRun) {
          const blockingItem = results.find(
            (item) => !hasValidPhoneDigits(item.phone) && Boolean(classifyGoogleFallbackReason(item))
          );
          const reason = classifyGoogleFallbackReason(blockingItem);
          if (reason && blockingItem) {
            skipGoogleForRun = true;
            fellBackReason = reason;
            fellBackDetail = blockingItem.error || null;
            setFreeOnlyMode(true);
            setAutoSwitchedFree(reason);
            setAutoSwitchedDetail(fellBackDetail);
          }
        }
      }

      if (mountedRef.current) {
        const freeNote = fellBackReason
          ? ` (${buildFallbackSummaryText(fellBackReason)}${fellBackDetail ? ` Ayrıntı: ${fellBackDetail}` : ''})`
          : '';
        if (stopped) {
          setFeedback({
            tone: matchedTotal > 0 ? 'success' : 'warning',
            text: `Tarama durduruldu (${done}/${listToScan.length} mekân tarandı, ${matchedTotal} telefon bulundu).${freeNote}`,
          });
        } else {
          setFeedback({
            tone: matchedTotal > 0 ? 'success' : 'warning',
            text:
              matchedTotal > 0
                ? `Tarama tamamlandı: ${listToScan.length} mekândan ${matchedTotal} tanesi için telefon numarası bulundu.${freeNote}`
                : `Tarama tamamlandı (${listToScan.length} mekân kontrol edildi) ancak ücretsiz kaynaklarda numara bulunamadı. Satırlardaki "Ara" bağlantısı ile elle ekleyebilirsiniz.${freeNote}`,
          });
        }
      }
    } catch (err) {
      if (mountedRef.current) {
        setError(formatFriendlyFirestoreError(err, 'Telefon taraması sırasında hata oluştu.'));
      }
    } finally {
      if (mountedRef.current) {
        setScanning(false);
      }
    }
  };

  const handleStopScan = () => {
    abortRef.current = true;
  };

  const handleSaveSelected = async () => {
    if (saving || scanning || singleLookupId || selectedUpdates.length === 0) return;
    setSaving(true);
    setError(null);
    setFeedback(null);
    try {
      const res = await applyMissingPhones(selectedUpdates);
      if (!mountedRef.current) return;

      const appliedIds = new Set(res.applied.map((item) => item.placeId));
      const remaining = places.filter((place) => !appliedIds.has(place.id));
      setPlaces(remaining);
      onCountChange?.(remaining.length);
      if (res.applied.length > 0) {
        onPhonesUpdated?.(res.applied);
      }
      setRowStates((prev) => {
        const next = { ...prev };
        for (const id of appliedIds) {
          delete next[id];
        }
        return next;
      });

      setFeedback({
        tone: 'success',
        text:
          res.skippedCount > 0
            ? `${res.updatedCount} mekânın telefonu kaydedildi (${res.skippedCount} kayıt zaten dolu veya geçersiz olduğu için atlandı).`
            : `${res.updatedCount} mekânın telefon numarası başarıyla kaydedildi.`,
      });
    } catch (err) {
      if (mountedRef.current) {
        setError(formatFriendlyFirestoreError(err, 'Telefon numaraları kaydedilemedi.'));
      }
    } finally {
      if (mountedRef.current) {
        setSaving(false);
      }
    }
  };

  const toggleRowSelected = (placeId: string) => {
    setRowStates((prev) => {
      const current = prev[placeId];
      if (!current) return prev;
      return {
        ...prev,
        [placeId]: {
          ...current,
          selected: !current.selected,
        },
      };
    });
  };

  const updateRowPhone = (placeId: string, value: string) => {
    setRowStates((prev) => {
      const current = prev[placeId] || {
        scanned: false,
        phone: '',
        selected: false,
        source: null,
      };
      const valid = hasValidPhoneDigits(value);
      return {
        ...prev,
        [placeId]: {
          ...current,
          phone: value,
          selected: valid ? true : false,
        },
      };
    });
  };

  const toggleSelectAllValid = () => {
    const validIds = places
      .filter((place) => {
        const st = rowStates[place.id];
        return st && hasValidPhoneDigits(st.phone);
      })
      .map((place) => place.id);
    if (validIds.length === 0) return;

    const allChecked = validIds.every((id) => rowStates[id]?.selected);
    setRowStates((prev) => {
      const next = { ...prev };
      for (const id of validIds) {
        next[id] = {
          ...next[id],
          selected: !allChecked,
        };
      }
      return next;
    });
  };

  if (!active) return null;

  return (
    <div className="flex flex-col flex-1 min-h-0">
      <div className="flex-1 overflow-y-auto p-4 space-y-3">
        <div className="rounded-xl bg-[var(--app-surface-soft)] border border-[var(--app-border)] p-3 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600 dark:text-zinc-300">
              <span>
                Toplam mekân:{' '}
                <strong className="font-semibold text-slate-900 dark:text-zinc-100">
                  {totalPlaces}
                </strong>
              </span>
              <span>
                Telefonu eksik:{' '}
                <strong className="font-semibold text-amber-700 dark:text-amber-400">
                  {places.length}
                </strong>
              </span>
              {scannedCount > 0 && (
                <span>
                  Taranan:{' '}
                  <strong className="font-semibold text-slate-900 dark:text-zinc-100">
                    {scannedCount}
                  </strong>
                </span>
              )}
              {foundCount > 0 && (
                <span>
                  Bulunan:{' '}
                  <strong className="font-semibold text-emerald-700 dark:text-emerald-400">
                    {foundCount}
                  </strong>
                </span>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => void loadList()}
                disabled={loading || scanning || saving || Boolean(singleLookupId)}
                aria-label="Eksik listeyi yenile"
                className="min-h-[34px] min-w-[34px] inline-flex items-center justify-center rounded-lg border border-[var(--app-border)] bg-[var(--app-surface)] text-slate-500 dark:text-zinc-400 hover:bg-[var(--app-surface-subtle)] disabled:opacity-40 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              </button>

              {scanning ? (
                <button
                  type="button"
                  onClick={handleStopScan}
                  className="min-h-[34px] inline-flex items-center gap-1.5 px-3 rounded-lg bg-rose-600 text-white text-xs font-semibold hover:bg-rose-700 cursor-pointer"
                >
                  <Square className="w-3 h-3 fill-current" />
                  <span>Durdur</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void handleScan()}
                  disabled={loading || saving || Boolean(singleLookupId) || places.length === 0}
                  className="min-h-[34px] inline-flex items-center gap-1.5 px-3 rounded-lg bg-emerald-700 text-white text-xs font-semibold hover:bg-emerald-800 disabled:opacity-45 cursor-pointer"
                >
                  <Search className="w-3.5 h-3.5" />
                  <span>{freeOnlyMode ? 'Ücretsiz Tara' : 'Eksik Telefonları Tara'}</span>
                </button>
              )}
            </div>
          </div>

          {googlePlacesConfigured && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="flex items-center gap-2 text-[11px] text-slate-600 dark:text-zinc-300 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={freeOnlyMode}
                  disabled={scanning || saving || (quota !== null && quota.textRemaining <= 0)}
                  onChange={(e) => {
                    setFreeOnlyMode(e.target.checked);
                    if (!e.target.checked) {
                      setAutoSwitchedFree(null);
                      setAutoSwitchedDetail(null);
                    }
                  }}
                  className="h-3.5 w-3.5 rounded border-slate-300 dark:border-zinc-600 text-emerald-700 focus:ring-emerald-600 disabled:opacity-50"
                />
                <span>
                  Google Places API&apos;yi atla (yalnızca ücretsiz kaynaklar)
                </span>
              </label>

              {quota && (
                <span
                  title={`Aylık dönem: ${quota.monthKey} (Yakın arama: ${quota.nearbyUsed}/${quota.limit})`}
                  className={`inline-flex items-center px-2 py-0.5 rounded-md border text-[10px] font-semibold tabular-nums ${
                    quota.textRemaining <= 0
                      ? 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/30'
                      : quota.textRemaining <= 100
                        ? 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/30'
                        : 'bg-[var(--app-surface)] text-slate-600 border-[var(--app-border)] dark:text-zinc-300'
                  }`}
                >
                  Aylık Kota: {quota.textUsed} / {quota.limit}
                </span>
              )}
            </div>
          )}

          {scanning && scanProgress.total > 0 && (
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[11px] text-slate-600 dark:text-zinc-300">
                <span className="inline-flex items-center gap-1.5">
                  <Loader2 className="w-3 h-3 animate-spin text-emerald-700 dark:text-emerald-400" />
                  {freeOnlyMode ? 'Ücretsiz kaynaklarda taranıyor...' : 'Otomatik taranıyor...'}
                </span>
                <span>
                  {scanProgress.done} / {scanProgress.total}
                </span>
              </div>
              <div className="h-1.5 rounded-full bg-slate-200 dark:bg-zinc-700 overflow-hidden">
                <div
                  className="h-full bg-emerald-600 dark:bg-emerald-400 transition-all duration-200"
                  style={{
                    width: `${Math.min(100, Math.round((scanProgress.done / scanProgress.total) * 100))}%`,
                  }}
                />
              </div>
            </div>
          )}

          {autoSwitchedFree === 'quota' && (
            <div className="flex items-start gap-2 rounded-lg bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/30 px-2.5 py-2 text-[11px] text-amber-800 dark:text-amber-200 leading-relaxed">
              <Info className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>
                Bu ayki ücretsiz Google Places kotasına ({quota?.limit ?? 950}/
                {quota?.limit ?? 950}) ulaşıldığı için ücret oluşmaması adına servis yeni ay başına
                kadar durduruldu. Ücretsiz kaynaklar (Google Maps &amp; OpenStreetMap) aktif.
              </span>
            </div>
          )}

          {autoSwitchedFree === 'billing' && (
            <div className="flex items-start gap-2 rounded-lg bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/30 px-2.5 py-2 text-[11px] text-amber-800 dark:text-amber-200 leading-relaxed">
              <Info className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p>
                  Google Cloud Billing bu API anahtarının projesinde etkin görünmediği için tarama{' '}
                  <strong>ücretsiz moda</strong> alındı. Billing hesabını yeni bağladıysanız birkaç
                  dakika bekleyip yeniden deneyin ve anahtarın aynı Cloud projesine ait olduğundan
                  emin olun.
                </p>
                {autoSwitchedDetail && (
                  <p className="font-mono text-[10px] opacity-90 break-words">
                    {autoSwitchedDetail}
                  </p>
                )}
              </div>
            </div>
          )}

          {autoSwitchedFree === 'rate_limit' && (
            <div className="flex items-start gap-2 rounded-lg bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/30 px-2.5 py-2 text-[11px] text-amber-800 dark:text-amber-200 leading-relaxed">
              <Info className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p>
                  Google Places API <strong>anlık/günlük kota sınırına (429)</strong> takıldığı için
                  tarama geçici olarak <strong>ücretsiz moda</strong> alındı. Bu bir Billing hatası
                  değildir.
                </p>
                {autoSwitchedDetail && (
                  <p className="font-mono text-[10px] opacity-90 break-words">
                    {autoSwitchedDetail}
                  </p>
                )}
              </div>
            </div>
          )}

          {autoSwitchedFree === 'config' && (
            <div className="flex items-start gap-2 rounded-lg bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/30 px-2.5 py-2 text-[11px] text-amber-800 dark:text-amber-200 leading-relaxed">
              <Info className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p>
                  Google Places API <strong>erişim veya anahtar kısıtlaması (403)</strong> döndüğü
                  için tarama <strong>ücretsiz moda</strong> alındı. Bu hata anahtar/API kısıtlaması,
                  proje eşleşmemesi veya faturalandırma/senkronizasyon sorunu olabilir;
                  Google&apos;dan dönen gerçek neden aşağıdadır:
                </p>
                {autoSwitchedDetail && (
                  <p className="font-mono text-[10px] opacity-90 break-words">
                    {autoSwitchedDetail}
                  </p>
                )}
              </div>
            </div>
          )}

          {googlePlacesConfigured && googlePlacesKeySource === 'client_fallback' && !autoSwitchedFree && (
            <div className="flex items-start gap-2 rounded-lg bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/30 px-2.5 py-2 text-[11px] text-amber-800 dark:text-amber-200 leading-relaxed">
              <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>
                Sunucuda <code className="font-mono text-[10px]">GOOGLE_MAPS_API_KEY</code> tanımlı
                değil; geçici olarak <code className="font-mono text-[10px]">VITE_GOOGLE_MAPS_API_KEY</code>{' '}
                kullanılıyor. Bu anahtarda alan adı (HTTP referrer) kısıtlaması varsa sunucu
                aramaları 403 hatası verebilir.
              </span>
            </div>
          )}

          {!scanning && !autoSwitchedFree && places.length > 0 && scannedCount === 0 && (
            <div className="flex items-start gap-2 rounded-lg bg-sky-50 dark:bg-sky-500/10 border border-sky-200 dark:border-sky-500/30 px-2.5 py-2 text-[11px] text-sky-900 dark:text-sky-200 leading-relaxed">
              <Info className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>
                Bu liste henüz taranmadı. Otomatik doldurmak için{' '}
                <strong>{freeOnlyMode ? 'Ücretsiz Tara' : 'Eksik Telefonları Tara'}</strong>{' '}
                butonuna basın veya tek bir mekân için satırdaki <strong>Bul</strong> butonunu
                deneyin.
              </span>
            </div>
          )}

          {zeroGoogleMode ? (
            <div className="flex items-start gap-2 rounded-lg bg-sky-50 dark:bg-sky-500/10 border border-sky-200 dark:border-sky-500/30 px-2.5 py-2 text-[11px] text-sky-900 dark:text-sky-200 leading-relaxed">
              <Info className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>
                <strong>Zero-Google modu</strong> aktif olduğu için Google Places API çağrısı
                yapılmıyor. Tarama yalnızca ücretsiz Google Maps ve OpenStreetMap kaynakları
                üzerinden yapılır.
              </span>
            </div>
          ) : !googlePlacesConfigured ? (
            <div className="flex items-start gap-2 rounded-lg bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/30 px-2.5 py-2 text-[11px] text-amber-800 dark:text-amber-200 leading-relaxed">
              <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>
                Sunucuda <code className="font-mono text-[10px]">GOOGLE_MAPS_API_KEY</code> tanımlı
                olmadığı için tarama yalnızca ücretsiz Google Maps ve OpenStreetMap kaynakları
                üzerinden yapılır. Numaraları elle de girebilirsiniz.
              </span>
            </div>
          ) : null}
        </div>

        {error && (
          <div className="flex items-start gap-2 rounded-xl bg-rose-50 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-500/30 px-3 py-2 text-xs text-rose-800 dark:text-rose-200">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        {feedback && (
          <div
            className={`flex items-start gap-2 rounded-xl border px-3 py-2 text-xs ${
              feedback.tone === 'warning'
                ? 'bg-amber-50 dark:bg-amber-500/15 border-amber-200 dark:border-amber-500/30 text-amber-800 dark:text-amber-200'
                : 'bg-emerald-50 dark:bg-emerald-500/15 border-emerald-200 dark:border-emerald-500/30 text-emerald-800 dark:text-emerald-200'
            }`}
          >
            {feedback.tone === 'warning' ? (
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            ) : (
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
            )}
            <span>{feedback.text}</span>
          </div>
        )}

        {loading && places.length === 0 ? (
          <div className="py-10 flex items-center justify-center gap-2 text-xs text-slate-500 dark:text-zinc-400">
            <Loader2 className="w-4 h-4 animate-spin text-emerald-700 dark:text-emerald-400" />
            <span>Eksik telefon listesi yükleniyor...</span>
          </div>
        ) : places.length === 0 ? (
          <div className="py-10 text-center space-y-1.5">
            <Phone className="w-6 h-6 mx-auto text-emerald-600 dark:text-emerald-400" />
            <p className="text-sm font-semibold text-slate-700 dark:text-zinc-200">
              Telefonu eksik kayıt bulunmuyor
            </p>
            <p className="text-xs text-slate-500 dark:text-zinc-400">
              Tüm mekân kayıtlarında bir telefon numarası tanımlı.
            </p>
          </div>
        ) : (
          <div className="space-y-2">
            {foundCount > 0 && (
              <div className="flex items-center justify-between px-1">
                <span className="text-[11px] text-slate-500 dark:text-zinc-400">
                  Mevcut dolu telefonlar hiçbir zaman ezilmez.
                </span>
                <button
                  type="button"
                  onClick={toggleSelectAllValid}
                  className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-400 hover:underline cursor-pointer"
                >
                  Tümünü seç / kaldır
                </button>
              </div>
            )}

            {places.map((place) => {
              const st = rowStates[place.id];
              const badge = getSourceBadge(st?.source ?? null);
              const isValidPhone = Boolean(st && hasValidPhoneDigits(st.phone));
              const isLookingUpThis = singleLookupId === place.id;

              return (
                <div
                  key={place.id}
                  className="rounded-xl bg-[var(--app-surface-soft)] border border-[var(--app-border)] p-3 space-y-2"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-start gap-2.5 min-w-0">
                      <input
                        type="checkbox"
                        checked={Boolean(st?.selected && isValidPhone)}
                        disabled={!isValidPhone || saving}
                        onChange={() => toggleRowSelected(place.id)}
                        aria-label={`${place.name} telefonunu kaydet`}
                        className="mt-0.5 h-4 w-4 rounded border-slate-300 dark:border-zinc-600 text-emerald-700 focus:ring-emerald-600 disabled:opacity-40 cursor-pointer"
                      />
                      <div className="min-w-0">
                        <button
                          type="button"
                          onClick={() => {
                            onClose();
                            onOpenPlace?.(place.id);
                          }}
                          className="inline-flex items-center gap-1 text-sm font-semibold text-slate-900 dark:text-zinc-100 hover:text-emerald-700 dark:hover:text-emerald-400 text-left cursor-pointer"
                        >
                          <span className="truncate">{place.name}</span>
                          <ExternalLink className="w-3 h-3 shrink-0 opacity-70" />
                        </button>
                        {place.locationArea && (
                          <p className="text-[11px] text-slate-500 dark:text-zinc-400 truncate">
                            {place.locationArea}
                          </p>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {badge && (
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded-md border text-[10px] font-semibold ${badge.className}`}
                        >
                          {badge.label}
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => void handleLookupSingle(place)}
                        disabled={scanning || saving || Boolean(singleLookupId)}
                        className="min-h-[26px] inline-flex items-center gap-1 px-2 rounded-md border border-[var(--app-border)] bg-[var(--app-surface)] text-[11px] font-semibold text-slate-600 dark:text-zinc-300 hover:text-emerald-700 dark:hover:text-emerald-400 hover:border-emerald-300 dark:hover:border-emerald-500/40 disabled:opacity-40 cursor-pointer"
                      >
                        {isLookingUpThis ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <Search className="w-3 h-3" />
                        )}
                        <span>Bul</span>
                      </button>
                    </div>
                  </div>

                  <div className="pl-6 space-y-1">
                    <div className="flex items-center gap-1.5">
                      <input
                        type="tel"
                        value={st?.phone ?? ''}
                        disabled={saving}
                        onChange={(e) => updateRowPhone(place.id, e.target.value)}
                        placeholder="Telefon numarası (ör. 0232 123 45 67)"
                        className="flex-1 min-w-0 min-h-[34px] rounded-lg border border-[var(--app-border)] bg-[var(--app-surface)] px-2.5 text-xs text-slate-900 dark:text-zinc-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-emerald-600/35"
                      />
                      <a
                        href={buildGoogleSearchUrl(place)}
                        target="_blank"
                        rel="noopener noreferrer"
                        title="Google'da telefonunu ara"
                        className="shrink-0 min-h-[34px] inline-flex items-center gap-1 px-2.5 rounded-lg border border-[var(--app-border)] bg-[var(--app-surface)] text-[11px] font-medium text-slate-500 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-100 hover:bg-[var(--app-surface-subtle)]"
                      >
                        <span>Ara</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    </div>
                    {st?.matchedName && st.matchedName !== place.name && (
                      <p className="text-[10px] text-slate-500 dark:text-zinc-400 truncate">
                        Eşleşen: {st.matchedName}
                        {st.matchedArea ? ` · ${st.matchedArea}` : ''}
                      </p>
                    )}
                    {st?.error && (
                      <p className="text-[10px] text-rose-600 dark:text-rose-400 leading-snug">
                        {st.error}
                      </p>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="shrink-0 flex items-center justify-between gap-3 px-4 py-3 border-t border-[var(--app-border)] bg-[var(--app-surface)]">
        <span className="text-xs text-slate-500 dark:text-zinc-400">
          {selectedUpdates.length > 0
            ? `${selectedUpdates.length} kayıt seçildi`
            : 'Kaydetmek için numara tarayın veya girin'}
        </span>
        <button
          type="button"
          onClick={() => void handleSaveSelected()}
          disabled={saving || scanning || Boolean(singleLookupId) || selectedUpdates.length === 0}
          className="min-h-[36px] inline-flex items-center gap-1.5 px-4 rounded-xl bg-emerald-700 text-white text-xs font-semibold hover:bg-emerald-800 disabled:opacity-45 cursor-pointer"
        >
          {saving ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <Phone className="w-3.5 h-3.5" />
          )}
          <span>Seçilenleri Kaydet ({selectedUpdates.length})</span>
        </button>
      </div>
    </div>
  );
};
