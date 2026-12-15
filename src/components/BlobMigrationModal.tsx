import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  CloudUpload,
  Loader2,
  RefreshCw,
  X,
} from 'lucide-react';
import { formatFriendlyFirestoreError } from '../lib/firebase';
import {
  fetchLegacyImageMigrationStatus,
  runLegacyImageMigrationBatch,
  type LegacyImageMigrationStatus,
} from '../lib/tursoService';
import { useSheetPullToDismiss } from '../hooks/useSheetPullToDismiss';

interface BlobMigrationModalProps {
  open: boolean;
  isAdmin: boolean;
  onClose: () => void;
  onCompleted?: () => void;
}

interface TransferSummary {
  migratedPlaces: number;
  migratedReviews: number;
  migratedWishlist: number;
  uploadedBlobs: number;
  skippedCount: number;
  remaining: number;
}

export const BlobMigrationModal: React.FC<BlobMigrationModalProps> = ({
  open,
  isAdmin,
  onClose,
  onCompleted,
}) => {
  const [status, setStatus] = useState<LegacyImageMigrationStatus | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(false);
  const [running, setRunning] = useState(false);
  const [initialTotal, setInitialTotal] = useState(0);
  const [summary, setSummary] = useState<TransferSummary | null>(null);
  const [liveCounts, setLiveCounts] = useState<{
    uploadedBlobs: number;
    migratedRows: number;
    skippedCount: number;
  }>({ uploadedBlobs: 0, migratedRows: 0, skippedCount: 0 });
  const [error, setError] = useState<string | null>(null);
  const cancelledRef = useRef(false);

  const loadStatus = useCallback(async () => {
    if (!isAdmin) return;
    setLoadingStatus(true);
    setError(null);
    try {
      const next = await fetchLegacyImageMigrationStatus();
      setStatus(next);
    } catch (err) {
      setError(
        formatFriendlyFirestoreError(err, 'Eski fotoğraf kayıtlarının durumu alınamadı.')
      );
    } finally {
      setLoadingStatus(false);
    }
  }, [isAdmin]);

  useEffect(() => {
    if (!open) {
      cancelledRef.current = true;
      return;
    }
    cancelledRef.current = false;
    setSummary(null);
    setError(null);
    setInitialTotal(0);
    setLiveCounts({ uploadedBlobs: 0, migratedRows: 0, skippedCount: 0 });
    void loadStatus();
  }, [open, loadStatus]);

  const { backdropRef, sheetRef, headerRef, contentScrollRef } = useSheetPullToDismiss({
    onClose,
    disabled: running,
  });

  if (!open || !isAdmin) return null;

  const handleStartTransfer = async () => {
    if (running || !status?.blobConfigured) return;

    cancelledRef.current = false;
    setRunning(true);
    setError(null);
    setSummary(null);

    const totalStart = Math.max(1, status.totalRemaining);
    setInitialTotal(status.totalRemaining);

    let totalMigratedPlaces = 0;
    let totalMigratedReviews = 0;
    let totalMigratedWishlist = 0;
    let totalUploadedBlobs = 0;

    const skipPlaceIds = new Set<string>();
    const skipReviewIds = new Set<string>();
    const skipWishlistKeys = new Set<string>();

    let latestStatus = status;

    try {
      while (!cancelledRef.current) {
        const batch = await runLegacyImageMigrationBatch({
          limit: 8,
          skipPlaceIds: Array.from(skipPlaceIds),
          skipReviewIds: Array.from(skipReviewIds),
          skipWishlistKeys: Array.from(skipWishlistKeys),
        });

        totalMigratedPlaces += batch.migratedPlaces;
        totalMigratedReviews += batch.migratedReviews;
        totalMigratedWishlist += batch.migratedWishlist;
        totalUploadedBlobs += batch.uploadedBlobs;

        for (const id of batch.failedPlaceIds) skipPlaceIds.add(id);
        for (const id of batch.failedReviewIds) skipReviewIds.add(id);
        for (const key of batch.failedWishlistKeys) skipWishlistKeys.add(key);

        latestStatus = batch.status;
        setStatus(latestStatus);

        const skippedCount =
          skipPlaceIds.size + skipReviewIds.size + skipWishlistKeys.size;

        setLiveCounts({
          uploadedBlobs: totalUploadedBlobs,
          migratedRows:
            totalMigratedPlaces + totalMigratedReviews + totalMigratedWishlist,
          skippedCount,
        });

        const madeAnyProgress =
          batch.migratedPlaces > 0 ||
          batch.migratedReviews > 0 ||
          batch.migratedWishlist > 0 ||
          batch.uploadedBlobs > 0 ||
          batch.failedPlaceIds.length > 0 ||
          batch.failedReviewIds.length > 0 ||
          batch.failedWishlistKeys.length > 0;

        if (latestStatus.totalRemaining <= 0 || !madeAnyProgress) {
          break;
        }
      }

      const skippedTotal =
        skipPlaceIds.size + skipReviewIds.size + skipWishlistKeys.size;

      setSummary({
        migratedPlaces: totalMigratedPlaces,
        migratedReviews: totalMigratedReviews,
        migratedWishlist: totalMigratedWishlist,
        uploadedBlobs: totalUploadedBlobs,
        skippedCount: skippedTotal,
        remaining: latestStatus.totalRemaining,
      });

      if (
        totalMigratedPlaces > 0 ||
        totalMigratedReviews > 0 ||
        totalMigratedWishlist > 0
      ) {
        onCompleted?.();
      }
    } catch (err) {
      setError(
        formatFriendlyFirestoreError(
          err,
          'Fotoğraflar Vercel Blob depolamasına aktarılırken bir hata oluştu.'
        )
      );
    } finally {
      setRunning(false);
      void totalStart;
    }
  };

  const processedFromInitial =
    initialTotal > 0 && status
      ? Math.max(0, initialTotal - status.totalRemaining)
      : 0;
  const progressPercent =
    initialTotal > 0
      ? Math.min(100, Math.round((processedFromInitial / initialTotal) * 100))
      : 0;

  return (
    <div
      ref={backdropRef}
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/55 dark:bg-black/70 backdrop-blur-sm sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="blob-migration-title"
    >
      <div
        ref={sheetRef}
        className="w-full sm:max-w-lg max-h-[92dvh] bg-[var(--app-surface)] rounded-t-3xl sm:rounded-2xl border border-[var(--app-border)] shadow-2xl flex flex-col overflow-hidden will-change-transform"
      >
        <div
          ref={headerRef}
          className="shrink-0 touch-none sm:touch-auto select-none sm:select-auto cursor-grab active:cursor-grabbing sm:cursor-auto"
        >
          <div
            aria-label="Kapatmak için aşağı çekin"
            className="sm:hidden pt-3 pb-2 flex justify-center"
          >
            <div className="w-11 h-1.5 rounded-full bg-slate-300 dark:bg-zinc-600" />
          </div>

          <div className="px-5 py-3.5 border-b border-[var(--app-border)] flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-9 h-9 rounded-xl bg-emerald-500/12 dark:bg-emerald-500/20 border border-emerald-200 dark:border-emerald-400/35 flex items-center justify-center shrink-0">
                <CloudUpload className="w-4 h-4 text-emerald-700 dark:text-emerald-300" />
              </div>
              <div className="min-w-0">
                <h2
                  id="blob-migration-title"
                  className="text-base font-semibold text-slate-900 dark:text-zinc-100 truncate"
                >
                  Eski Fotoğrafları Blob&apos;a Aktar
                </h2>
                <p className="text-[11px] text-slate-500 dark:text-zinc-400 truncate">
                  Turso&apos;daki eski base64 görselleri Vercel Blob&apos;a taşır
                </p>
              </div>
            </div>

            <button
              type="button"
              disabled={running}
              onClick={onClose}
              aria-label="Kapat"
              className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-slate-500 dark:text-zinc-400 hover:bg-[var(--app-surface-subtle)] disabled:opacity-50"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        <div
          ref={contentScrollRef}
          className="flex-1 overflow-y-auto overscroll-contain p-5 space-y-4"
        >
          <div className="rounded-2xl bg-[var(--app-surface-soft)] border border-[var(--app-border)] p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-800 dark:text-zinc-100">
                Turso Görsel Durumu
              </span>
              <button
                type="button"
                disabled={loadingStatus || running}
                onClick={() => void loadStatus()}
                className="min-h-[30px] inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[var(--app-border)] bg-[var(--app-surface)] text-[11px] font-semibold text-slate-600 dark:text-zinc-300 hover:bg-[var(--app-surface-subtle)] disabled:opacity-50"
              >
                <RefreshCw className={`w-3 h-3 ${loadingStatus ? 'animate-spin' : ''}`} />
                <span>Yenile</span>
              </button>
            </div>

            {loadingStatus && !status ? (
              <div className="py-3 flex items-center gap-2 text-xs text-slate-500 dark:text-zinc-400">
                <Loader2 className="w-4 h-4 animate-spin text-emerald-700 dark:text-emerald-400" />
                <span>Mevcut kayıtlar taranıyor...</span>
              </div>
            ) : status ? (
              <div className="space-y-3">
                {status.blobConfigured ? (
                  <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                    <span>Vercel Blob bağlantısı hazır</span>
                  </div>
                ) : (
                  <div className="rounded-xl bg-amber-50 dark:bg-amber-500/15 border border-amber-200 dark:border-amber-400/35 p-3 space-y-1 text-xs text-amber-950 dark:text-amber-100">
                    <div className="flex items-center gap-1.5 font-semibold">
                      <AlertCircle className="w-4 h-4 text-amber-700 dark:text-amber-300 shrink-0" />
                      <span>BLOB_READ_WRITE_TOKEN tanımlı değil</span>
                    </div>
                    <p className="leading-relaxed">
                      Aktarımı başlatmak için bu işlemi{' '}
                      <code className="font-mono font-semibold">BLOB_READ_WRITE_TOKEN</code>{' '}
                      ortam değişkeninin tanımlı olduğu Vercel ortamında çalıştırın.
                    </p>
                  </div>
                )}

                <div className="grid grid-cols-3 gap-2 text-center">
                  <div className="rounded-xl bg-[var(--app-surface)] border border-[var(--app-border)] p-2.5">
                    <div className="font-mono text-base font-bold text-slate-900 dark:text-zinc-100 tabular-nums">
                      {status.reviewsCount}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-zinc-400">
                      Eski Yorum/Fiş
                    </div>
                  </div>
                  <div className="rounded-xl bg-[var(--app-surface)] border border-[var(--app-border)] p-2.5">
                    <div className="font-mono text-base font-bold text-slate-900 dark:text-zinc-100 tabular-nums">
                      {status.placesCount}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-zinc-400">
                      Eski Mekân
                    </div>
                  </div>
                  <div className="rounded-xl bg-[var(--app-surface)] border border-[var(--app-border)] p-2.5">
                    <div className="font-mono text-base font-bold text-slate-900 dark:text-zinc-100 tabular-nums">
                      {status.wishlistCount}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-zinc-400">
                      Eski Gidilecek
                    </div>
                  </div>
                </div>
              </div>
            ) : null}
          </div>

          <p className="text-xs text-slate-600 dark:text-zinc-300 leading-relaxed">
            Bu işlem Turso veritabanındaki eski base64 fotoğraf ve fiş görsellerini parçalar
            halinde Vercel Blob&apos;a yükler ve ilgili sütunları temiz URL&apos;lerle günceller.
            Turso veritabanı mekan, yorum, puan ve kullanıcı verileri için aktif kalmaya devam
            eder.
          </p>

          {running && (
            <div className="rounded-xl bg-emerald-50/75 dark:bg-emerald-500/12 border border-emerald-200 dark:border-emerald-400/35 p-3.5 space-y-2">
              <div className="flex items-center justify-between gap-2 text-xs font-medium text-emerald-900 dark:text-emerald-200">
                <span className="inline-flex items-center gap-2 min-w-0">
                  <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                  <span className="truncate">
                    Aktarılıyor ({liveCounts.uploadedBlobs} görsel yüklendi,{' '}
                    {status?.totalRemaining ?? 0} kayıt kaldı)...
                  </span>
                </span>
                <span className="font-mono text-[11px] tabular-nums shrink-0">
                  %{progressPercent}
                </span>
              </div>
              <div className="w-full h-2 rounded-full bg-emerald-200/70 dark:bg-emerald-950/60 overflow-hidden">
                <div
                  className="h-full rounded-full bg-emerald-600 transition-all duration-300"
                  style={{ width: `${Math.max(8, progressPercent)}%` }}
                />
              </div>
            </div>
          )}

          {summary && (
            <div className="rounded-xl bg-emerald-50 dark:bg-emerald-500/15 border border-emerald-200 dark:border-emerald-400/35 p-3.5 space-y-1.5 text-xs text-emerald-950 dark:text-emerald-100">
              <div className="flex items-center gap-1.5 font-semibold">
                <CheckCircle2 className="w-4 h-4 text-emerald-700 dark:text-emerald-300 shrink-0" />
                <span>
                  {summary.remaining === 0
                    ? 'Tüm eski görseller Blob depolamasına aktarıldı'
                    : 'Aktarım turu tamamlandı'}
                </span>
              </div>
              <p className="leading-relaxed">
                {summary.uploadedBlobs} görsel Blob&apos;a yüklendi; {summary.migratedReviews}{' '}
                yorum/fiş, {summary.migratedPlaces} mekân ve {summary.migratedWishlist} gidilecek
                kaydı URL formatına geçirildi.
                {summary.skippedCount > 0
                  ? ` ${summary.skippedCount} bozuk veya uyumsuz kayıt atlandı.`
                  : ''}
              </p>
            </div>
          )}

          {error && (
            <p
              role="alert"
              className="rounded-xl bg-rose-50 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-400/40 px-3.5 py-2.5 text-xs text-rose-700 dark:text-rose-200 font-medium break-words"
            >
              {error}
            </p>
          )}

          <button
            type="button"
            disabled={
              running ||
              loadingStatus ||
              !status?.blobConfigured ||
              (status?.totalRemaining ?? 0) === 0
            }
            onClick={() => void handleStartTransfer()}
            className="w-full min-h-[46px] rounded-xl bg-emerald-700 text-white text-sm font-semibold hover:bg-emerald-800 disabled:opacity-50 flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:cursor-not-allowed"
          >
            {running ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <CloudUpload className="w-4 h-4" />
            )}
            <span>
              {running
                ? 'Aktarılıyor...'
                : (status?.totalRemaining ?? 0) === 0
                  ? 'Aktarılacak Eski Fotoğraf Kalmadı'
                  : `Eski Fotoğrafları Blob'a Aktar (${status?.totalRemaining ?? 0})`}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
};
