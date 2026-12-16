import React, { useEffect } from 'react';
import { AlertTriangle, Loader2, Trash2, X } from 'lucide-react';
import { useSheetPullToDismiss } from '../hooks/useSheetPullToDismiss';

interface ConfirmDeleteModalProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  deleting?: boolean;
  error?: string | null;
  onCancel: () => void;
  onConfirm: () => void | Promise<void>;
}

export const ConfirmDeleteModal: React.FC<ConfirmDeleteModalProps> = ({
  open,
  title,
  description,
  confirmLabel = 'Evet, Sil',
  cancelLabel = 'Vazgeç',
  deleting = false,
  error = null,
  onCancel,
  onConfirm,
}) => {
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !deleting) {
        onCancel();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, deleting, onCancel]);

  const { backdropRef, sheetRef, headerRef } = useSheetPullToDismiss({
    onClose: onCancel,
    disabled: deleting,
  });

  if (!open) return null;

  return (
    <div
      ref={backdropRef}
      className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center bg-slate-950/60 dark:bg-black/75 backdrop-blur-xs sm:p-4 animate-ios-backdrop"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="confirm-delete-title"
      aria-describedby="confirm-delete-desc"
      onClick={() => {
        if (!deleting) onCancel();
      }}
    >
      <div
        ref={sheetRef}
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-md bg-[var(--app-surface)] rounded-t-3xl sm:rounded-2xl border border-[var(--app-border)] shadow-2xl overflow-hidden overscroll-contain will-change-transform animate-ios-sheet"
      >
        <div
          ref={headerRef}
          className="px-5 pt-3 sm:px-6 sm:pt-6 pb-3 touch-none sm:touch-auto select-none sm:select-auto cursor-grab active:cursor-grabbing sm:cursor-auto"
        >
          <div
            aria-label="Kapatmak için aşağı çekin"
            className="sm:hidden pb-3 flex justify-center"
          >
            <div className="w-11 h-1.5 rounded-full bg-slate-300 dark:bg-zinc-600" />
          </div>

          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-3 min-w-0">
              <div className="w-11 h-11 rounded-2xl bg-rose-500/12 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-400/35 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-5 h-5 text-rose-600 dark:text-rose-400" />
              </div>
              <div className="min-w-0 space-y-1">
                <h2
                  id="confirm-delete-title"
                  className="text-base font-bold text-slate-900 dark:text-zinc-100 leading-snug"
                >
                  {title}
                </h2>
                <p
                  id="confirm-delete-desc"
                  className="text-xs sm:text-sm text-slate-600 dark:text-zinc-300 leading-relaxed"
                >
                  {description}
                </p>
              </div>
            </div>

            <button
              type="button"
              disabled={deleting}
              onClick={onCancel}
              aria-label="Kapat"
              className="min-h-[40px] min-w-[40px] -mr-2 -mt-1 flex items-center justify-center rounded-xl text-slate-400 hover:text-slate-700 dark:hover:text-zinc-200 hover:bg-[var(--app-surface-subtle)] disabled:opacity-40 shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="px-5 pb-5 sm:px-6 sm:pb-6 space-y-4 pb-safe">

          {error && (
            <p
              role="alert"
              className="rounded-xl bg-rose-50 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-400/40 px-3.5 py-2 text-xs font-medium text-rose-700 dark:text-rose-200 break-words"
            >
              {error}
            </p>
          )}

          <div className="flex items-center gap-2.5 pt-1">
            <button
              type="button"
              disabled={deleting}
              onClick={onCancel}
              className="flex-1 min-h-[44px] px-4 rounded-xl border border-[var(--app-border)] bg-[var(--app-surface)] text-sm font-semibold text-slate-700 dark:text-zinc-200 hover:bg-[var(--app-surface-subtle)] disabled:opacity-50 transition-colors"
            >
              {cancelLabel}
            </button>
            <button
              type="button"
              disabled={deleting}
              onClick={() => void onConfirm()}
              className="flex-1 min-h-[44px] px-4 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-sm font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-50 transition-colors"
            >
              {deleting ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Trash2 className="w-4 h-4" />
              )}
              <span>{deleting ? 'Siliniyor...' : confirmLabel}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
