import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import { Download, Share, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';
import { useSheetPullToDismiss } from '../hooks/useSheetPullToDismiss';

export const PWAInstallButton: React.FC<{ compact?: boolean }> = ({ compact = false }) => {
  const { isInstallable, isInstalled, isIOS, isInAppBrowser, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);
  const { backdropRef, sheetRef, headerRef } = useSheetPullToDismiss({
    onClose: () => setShowIOSGuide(false),
  });

  if (isInstalled) {
    return null;
  }

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => void install()}
        className="inline-flex items-center gap-2 min-h-[40px] px-3 py-1.5 rounded-xl border border-emerald-700/20 dark:border-emerald-400/30 bg-emerald-50 dark:bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 text-xs font-semibold hover:bg-emerald-100 dark:hover:bg-emerald-500/25 transition-colors whitespace-nowrap shrink-0"
      >
        <Download className="w-4 h-4 shrink-0" />
        <span>{compact ? 'Yükle' : 'Uygulamayı Yükle'}</span>
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          className="inline-flex items-center gap-1.5 min-h-[40px] px-3 py-1.5 rounded-xl border border-[var(--app-border)] bg-[var(--app-surface)] text-slate-700 dark:text-zinc-200 text-xs font-medium hover:bg-[var(--app-surface-subtle)] transition-colors whitespace-nowrap shrink-0"
        >
          <Share className="w-3.5 h-3.5 shrink-0 text-emerald-700 dark:text-emerald-400" />
          <span className={compact ? 'hidden sm:inline' : ''}>Ana Ekrana Ekle</span>
        </button>

        {showIOSGuide &&
          typeof document !== 'undefined' &&
          createPortal(
            <div
              ref={backdropRef}
              className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/55 dark:bg-black/70 backdrop-blur-sm sm:p-4 animate-ios-backdrop"
              role="dialog"
              aria-modal="true"
              aria-labelledby="ios-install-title"
              onClick={() => setShowIOSGuide(false)}
            >
              <div
                ref={sheetRef}
                className="w-full sm:max-w-sm rounded-t-3xl sm:rounded-2xl bg-[var(--app-surface)] shadow-2xl border border-[var(--app-border)] overflow-hidden will-change-transform animate-ios-sheet"
                onClick={(e) => e.stopPropagation()}
              >
                <div
                  ref={headerRef}
                  className="px-6 pt-3 sm:pt-6 pb-2 touch-none sm:touch-auto select-none sm:select-auto cursor-grab active:cursor-grabbing sm:cursor-auto"
                >
                  <div
                    aria-label="Kapatmak için aşağı çekin"
                    className="sm:hidden pb-3 flex justify-center"
                  >
                    <div className="w-11 h-1.5 rounded-full bg-slate-300 dark:bg-zinc-600" />
                  </div>

                  <div className="flex items-start justify-between gap-4">
                    <h3 id="ios-install-title" className="text-lg font-semibold text-slate-900 dark:text-zinc-100">
                      iPhone’a Uygulama Olarak Ekle
                    </h3>
                    <button
                      type="button"
                      onClick={() => setShowIOSGuide(false)}
                      className="min-h-[44px] min-w-[44px] -mr-2 -mt-2 flex items-center justify-center rounded-xl text-slate-500 dark:text-zinc-400 hover:bg-[var(--app-surface-subtle)]"
                      aria-label="Kapat"
                    >
                      <X className="w-5 h-5" />
                    </button>
                  </div>
                </div>

                <div className="px-6 pb-6 pb-safe">
                  {isInAppBrowser && (
                    <div className="mt-1 rounded-xl bg-amber-50 dark:bg-amber-500/15 border border-amber-200 dark:border-amber-400/30 p-3 text-xs text-amber-950 dark:text-amber-200 leading-relaxed">
                      Şu an uygulama içi tarayıcıdasınız. Bu adresi kopyalayıp doğrudan{' '}
                      <strong>Safari</strong>’de açtıktan sonra aşağıdaki adımları uygulayın.
                    </div>
                  )}

                  <ol className="mt-2 space-y-2.5 text-sm text-slate-600 dark:text-zinc-300 list-decimal list-inside leading-relaxed">
                    <li>
                      Sayfayı <strong>Safari</strong> ile açtığınızdan emin olun.
                    </li>
                    <li>
                      Alt (veya üst) araç çubuğundaki <strong>Paylaş</strong> simgesine (yukarı ok
                      çıkan kare) dokunun.
                    </li>
                    <li>
                      Açılan menüyü yukarı kaydırıp <strong>Ana Ekrana Ekle</strong> seçeneğine
                      dokunun.
                    </li>
                    <li>
                      Sağ üstten <strong>Ekle</strong> deyin. Ana ekranınızdaki{' '}
                      <strong>Gurme Log</strong> ikonuyla tam ekran açılacaktır.
                    </li>
                  </ol>

                  <div className="mt-4 rounded-xl bg-[var(--app-surface-subtle)] border border-[var(--app-border)] p-3 text-xs text-slate-600 dark:text-zinc-300 leading-relaxed space-y-1">
                    <p className="font-semibold text-slate-800 dark:text-zinc-100">
                      Instagram’dan iPhone’a Link Aktarma
                    </p>
                    <p>
                      iPhone’da web uygulamaları Paylaş menüsünde doğrudan görünmediği için Instagram’da bağlantıyı kopyalayıp uygulamada <strong>Ekle → Panodaki Linki Getir</strong> butonunu kullanabilirsiniz.
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={() => setShowIOSGuide(false)}
                    className="mt-5 w-full min-h-[46px] rounded-xl bg-emerald-700 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800 transition-colors"
                  >
                    Anladım
                  </button>
                </div>
              </div>
            </div>,
            document.body
          )}
      </>
    );
  }

  return null;
};
