import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowRightLeft,
  CheckCircle2,
  Database,
  Loader2,
  RefreshCw,
  Users,
  X,
} from 'lucide-react';
import { formatFriendlyFirestoreError } from '../lib/firebase';
import {
  fetchTursoMigrationStatus,
  scanFirestoreForMigration,
  uploadFirestoreSnapshotToTurso,
  type FirestoreMigrationSnapshot,
  type MigrationProgress,
  type MigrationResultSummary,
  type TursoStatusSummary,
} from '../lib/firestoreMigration';
import type { CloudActor } from '../lib/placeRepository';
import { useSheetPullToDismiss } from '../hooks/useSheetPullToDismiss';

interface MigrationModalProps {
  open: boolean;
  actor: CloudActor | null;
  unverifiedEmail?: string | null;
  onRequestSignIn: () => void;
  onClose: () => void;
  onCompleted?: (summary: MigrationResultSummary) => void;
}

export const MigrationModal: React.FC<MigrationModalProps> = ({
  open,
  actor,
  unverifiedEmail = null,
  onRequestSignIn,
  onClose,
  onCompleted,
}) => {
  const [status, setStatus] = useState<TursoStatusSummary | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(false);
  const [running, setRunning] = useState(false);
  const [stageText, setStageText] = useState('');
  const [progress, setProgress] = useState<MigrationProgress | null>(null);
  const [scanned, setScanned] = useState<FirestoreMigrationSnapshot | null>(null);
  const [result, setResult] = useState<MigrationResultSummary | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadStatus = useCallback(async () => {
    setLoadingStatus(true);
    setError(null);
    try {
      const next = await fetchTursoMigrationStatus();
      setStatus(next);
    } catch (err) {
      setError(formatFriendlyFirestoreError(err, 'Turso bağlantı durumu kontrol edilemedi.'));
    } finally {
      setLoadingStatus(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setResult(null);
    setScanned(null);
    setProgress(null);
    setStageText('');
    setError(null);
    void loadStatus();
  }, [open, loadStatus]);

  const { backdropRef, sheetRef, headerRef, contentScrollRef } = useSheetPullToDismiss({
    onClose,
    disabled: running,
  });

  if (!open) return null;

  const handleOneClickMigration = async () => {
    if (!actor || running) return;
    setRunning(true);
    setError(null);
    setResult(null);
    setProgress(null);

    try {
      setStageText('Firestore üzerindeki mevcut mekân, yorum ve favoriler taranıyor...');
      const snapshot = await scanFirestoreForMigration(actor.uid);
      setScanned(snapshot);

      const totalFound =
        snapshot.places.length +
        snapshot.reviews.length +
        snapshot.wishlistPlaces.length +
        snapshot.favoritePlaceIds.length +
        snapshot.likedReviewKeys.length;

      if (totalFound === 0) {
        setStageText('');
        setResult({
          placesUpserted: 0,
          reviewsUpserted: 0,
          wishlistUpserted: 0,
          favoritesUpserted: 0,
          reviewLikesUpserted: 0,
        });
        return;
      }

      setStageText('Veriler güvenli parçalar halinde Turso veritabanına yazılıyor...');
      const summary = await uploadFirestoreSnapshotToTurso(snapshot, (prog) => {
        setProgress(prog);
        setStageText(prog.label);
      });

      setResult(summary);
      setStageText('');
      await loadStatus();
      onCompleted?.(summary);
    } catch (err) {
      setStageText('');
      setError(
        formatFriendlyFirestoreError(
          err,
          'Firestore verileri Turso veritabanına aktarılırken bir hata oluştu.'
        )
      );
    } finally {
      setRunning(false);
    }
  };

  const progressPercent =
    progress && progress.totalSteps > 0
      ? Math.min(100, Math.round((progress.completedSteps / progress.totalSteps) * 100))
      : 0;

  return (
    <div
      ref={backdropRef}
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/55 dark:bg-black/70 backdrop-blur-sm sm:p-4 animate-ios-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="turso-migration-title"
    >
      <div
        ref={sheetRef}
        className="w-full sm:max-w-lg max-h-[92dvh] bg-[var(--app-surface)] rounded-t-3xl sm:rounded-2xl border border-[var(--app-border)] shadow-2xl flex flex-col overflow-hidden will-change-transform animate-ios-sheet"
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
                <Database className="w-4 h-4 text-emerald-700 dark:text-emerald-300" />
              </div>
              <div className="min-w-0">
                <h2
                  id="turso-migration-title"
                  className="text-base font-semibold text-slate-900 dark:text-zinc-100 truncate"
                >
                  Turso Veritabanı Aktarımı
                </h2>
                <p className="text-[11px] text-slate-500 dark:text-zinc-400 truncate">
                  Firestore kayıtlarını tek tıkla Turso&apos;ya taşıyın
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
          className="flex-1 overflow-y-auto overscroll-contain p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] space-y-4"
        >
          {/* Turso Live Connection & Counts */}
          <div className="rounded-2xl bg-[var(--app-surface-soft)] border border-[var(--app-border)] p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-800 dark:text-zinc-100">
                Turso Bağlantı Durumu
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
                <span>Turso durumu kontrol ediliyor...</span>
              </div>
            ) : status?.configured ? (
              <div className="space-y-2.5">
                <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>Turso bağlantısı aktif</span>
                </div>
                <div className="grid grid-cols-3 gap-2 text-center">
                  <div className="rounded-xl bg-[var(--app-surface)] border border-[var(--app-border)] p-2.5">
                    <div className="font-mono text-base font-bold text-slate-900 dark:text-zinc-100 tabular-nums">
                      {status.placesCount}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-zinc-400">Mekân</div>
                  </div>
                  <div className="rounded-xl bg-[var(--app-surface)] border border-[var(--app-border)] p-2.5">
                    <div className="font-mono text-base font-bold text-slate-900 dark:text-zinc-100 tabular-nums">
                      {status.reviewsCount}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-zinc-400">Yorum</div>
                  </div>
                  <div className="rounded-xl bg-[var(--app-surface)] border border-[var(--app-border)] p-2.5">
                    <div className="font-mono text-base font-bold text-slate-900 dark:text-zinc-100 tabular-nums">
                      {status.favoritesCount}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-zinc-400">Toplam Favori</div>
                  </div>
                </div>
              </div>
            ) : (
              <div className="rounded-xl bg-amber-50 dark:bg-amber-500/15 border border-amber-200 dark:border-amber-400/35 p-3 space-y-1.5 text-xs text-amber-950 dark:text-amber-100">
                <div className="flex items-center gap-1.5 font-semibold">
                  <AlertCircle className="w-4 h-4 text-amber-700 dark:text-amber-300 shrink-0" />
                  <span>Turso ortam değişkenleri henüz tanımlı değil</span>
                </div>
                <p className="leading-relaxed">
                  Aktarım yapabilmek için AI Studio Secrets ve Vercel Environment Variables
                  ayarlarına <code className="font-mono font-semibold">TURSO_DATABASE_URL</code> ve{' '}
                  <code className="font-mono font-semibold">TURSO_AUTH_TOKEN</code> değerlerini
                  ekleyip yeniden yayınlayın.
                </p>
              </div>
            )}
          </div>

          {!actor ? (
            <div className="rounded-2xl bg-[var(--app-surface-soft)] border border-[var(--app-border)] p-4 text-center space-y-3">
              <p className="text-xs text-slate-700 dark:text-zinc-200 leading-relaxed">
                {unverifiedEmail
                  ? `Firestore aktarımını başlatmak için önce ${unverifiedEmail} hesabınızın e-posta doğrulamasını tamamlayın.`
                  : 'Mevcut Firestore mekânlarınızı, yorumlarınızı, fişlerinizi ve favorilerinizi Turso veritabanına aktarmak için hesabınızla giriş yapın.'}
              </p>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onRequestSignIn();
                }}
                className="min-h-[42px] inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl bg-emerald-700 text-white text-xs font-semibold hover:bg-emerald-800 transition-colors"
              >
                <Users className="w-4 h-4" />
                <span>{unverifiedEmail ? 'E-postayı Doğrula' : 'Giriş Yap'}</span>
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              <p className="text-xs text-slate-600 dark:text-zinc-300 leading-relaxed">
                Bu araç Firestore&apos;daki tüm ortak mekânları, yorumları, fotoğrafları, fişleri
                ve hesabınıza ait kişisel favori ile gidilecekler listesini okuyup Turso&apos;ya
                aktarır. Tekrar çalıştırmak güvenlidir; mevcut kayıtlar güncellenir, yeni olanlar
                eklenir.
              </p>

              {scanned && (
                <div className="rounded-xl bg-[var(--app-surface-soft)] border border-[var(--app-border)] px-3.5 py-2.5 text-xs text-slate-700 dark:text-zinc-200 flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="font-semibold">Firestore&apos;da bulunan:</span>
                  <span className="tabular-nums">{scanned.places.length} mekân</span>
                  <span className="tabular-nums">{scanned.reviews.length} yorum</span>
                  <span className="tabular-nums">{scanned.favoritePlaceIds.length} favorim</span>
                  <span className="tabular-nums">{scanned.wishlistPlaces.length} gideceğim</span>
                </div>
              )}

              {running && (
                <div className="rounded-xl bg-emerald-50/75 dark:bg-emerald-500/12 border border-emerald-200 dark:border-emerald-400/35 p-3.5 space-y-2">
                  <div className="flex items-center justify-between gap-2 text-xs font-medium text-emerald-900 dark:text-emerald-200">
                    <span className="inline-flex items-center gap-2 min-w-0">
                      <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                      <span className="truncate">{stageText || 'Aktarım sürüyor...'}</span>
                    </span>
                    {progress && (
                      <span className="font-mono text-[11px] tabular-nums shrink-0">
                        %{progressPercent}
                      </span>
                    )}
                  </div>
                  <div className="w-full h-2 rounded-full bg-emerald-200/70 dark:bg-emerald-950/60 overflow-hidden">
                    <div
                      className="h-full rounded-full bg-emerald-600 transition-all duration-300"
                      style={{ width: `${Math.max(8, progressPercent)}%` }}
                    />
                  </div>
                </div>
              )}

              {result && (
                <div className="rounded-xl bg-emerald-50 dark:bg-emerald-500/15 border border-emerald-200 dark:border-emerald-400/35 p-3.5 space-y-1.5 text-xs text-emerald-950 dark:text-emerald-100">
                  <div className="flex items-center gap-1.5 font-semibold">
                    <CheckCircle2 className="w-4 h-4 text-emerald-700 dark:text-emerald-300 shrink-0" />
                    <span>Aktarım tamamlandı</span>
                  </div>
                  <p className="leading-relaxed">
                    {result.placesUpserted} mekân, {result.reviewsUpserted} yorum,{' '}
                    {result.favoritesUpserted} favori ve {result.wishlistUpserted} gidecek kaydı
                    Turso&apos;ya işlendi.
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
                disabled={running || !status?.configured}
                onClick={() => void handleOneClickMigration()}
                className="w-full min-h-[46px] rounded-xl bg-emerald-700 text-white text-sm font-semibold hover:bg-emerald-800 disabled:opacity-50 flex items-center justify-center gap-2 transition-colors"
              >
                {running ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <ArrowRightLeft className="w-4 h-4" />
                )}
                <span>
                  {running
                    ? 'Aktarılıyor...'
                    : "Firestore'yu Tara ve Turso'ya Aktar"}
                </span>
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
