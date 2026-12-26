import React, { useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { OAUTH_CLIENT_ID } from '../lib/firebase';
import {
  ensureGoogleIdentityInitialized,
  isGisEnabledHost,
  isInAppBrowser,
  loadGoogleIdentityApi,
  setGoogleIdentityCredentialHandler,
} from '../lib/googleIdentity';
import type { AppTheme } from '../lib/theme';

interface GoogleSignInButtonProps {
  theme: AppTheme;
  variant?: 'full' | 'compact';
  label?: string;
  disabled?: boolean;
  loading?: boolean;
  onCredentialSignIn: (idToken: string) => Promise<void> | void;
  onFallbackSignIn: () => void;
}

export function GoogleLogoIcon({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className={className}>
      <path
        fill="#EA4335"
        d="M12 10.2v3.9h5.45c-.24 1.26-.96 2.33-2.04 3.04l3.3 2.56c1.92-1.77 3.03-4.38 3.03-7.48 0-.72-.06-1.41-.19-2.07H12z"
      />
      <path
        fill="#34A853"
        d="M12 22c2.75 0 5.06-.91 6.75-2.46l-3.3-2.56c-.91.61-2.08.98-3.45.98-2.65 0-4.9-1.79-5.7-4.2H2.89v2.64A10.18 10.18 0 0 0 12 22z"
      />
      <path
        fill="#FBBC05"
        d="M6.3 13.76A6.1 6.1 0 0 1 5.98 12c0-.61.11-1.2.32-1.76V7.6H2.89A10.18 10.18 0 0 0 1.82 12c0 1.64.39 3.19 1.07 4.4l3.41-2.64z"
      />
      <path
        fill="#4285F4"
        d="M12 6.04c1.5 0 2.84.52 3.9 1.53l2.92-2.92C17.05 3.01 14.74 2 12 2 8.02 2 4.58 4.28 2.89 7.6l3.41 2.64c.8-2.41 3.05-4.2 5.7-4.2z"
      />
    </svg>
  );
}

export const GoogleSignInButton: React.FC<GoogleSignInButtonProps> = ({
  theme,
  variant = 'full',
  label,
  disabled = false,
  loading = false,
  onCredentialSignIn,
  onFallbackSignIn,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const onCredentialRef = useRef(onCredentialSignIn);
  onCredentialRef.current = onCredentialSignIn;

  const canUseGis = Boolean(OAUTH_CLIENT_ID) && isGisEnabledHost() && !isInAppBrowser();
  const [gisReady, setGisReady] = useState(false);
  const [gisFailed, setGisFailed] = useState(false);

  useEffect(() => {
    if (!canUseGis) {
      setGisReady(false);
      return;
    }

    let cancelled = false;
    setGisFailed(false);

    void loadGoogleIdentityApi()
      .then((api) => {
        if (cancelled) return;
        const container = containerRef.current;
        if (!container) return;

        ensureGoogleIdentityInitialized(api, OAUTH_CLIENT_ID, (idToken) => {
          void Promise.resolve(onCredentialRef.current(idToken)).catch(() => {});
        });

        container.innerHTML = '';
        const availableWidth = container.parentElement?.clientWidth || container.clientWidth || 320;
        const viewportSafeWidth =
          typeof window !== 'undefined' ? window.innerWidth - 48 : 280;
        const buttonWidth =
          variant === 'full'
            ? Math.max(220, Math.min(360, availableWidth > 200 ? availableWidth - 24 : viewportSafeWidth))
            : Math.max(220, Math.min(280, viewportSafeWidth));

        api.renderButton(container, {
          type: 'standard',
          theme: theme === 'light' ? 'outline' : 'filled_black',
          size: 'large',
          text: variant === 'full' ? 'continue_with' : 'signin',
          shape: variant === 'full' ? 'rectangular' : 'pill',
          logo_alignment: variant === 'full' ? 'center' : 'left',
          ...(buttonWidth ? { width: buttonWidth } : {}),
          locale: 'tr',
        });
        setGisReady(true);
      })
      .catch(() => {
        if (!cancelled) {
          setGisFailed(true);
          setGisReady(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [canUseGis, theme, variant]);

  const showFallback = !canUseGis || gisFailed || !gisReady;
  const fallbackText =
    label || (variant === 'full' ? 'Google ile Devam Et' : 'Google ile Giriş');

  if (!canUseGis || gisFailed) {
    return (
      <button
        type="button"
        onClick={onFallbackSignIn}
        disabled={disabled || loading}
        className={
          variant === 'full'
            ? 'w-full min-h-[46px] inline-flex items-center justify-center gap-2.5 px-4 py-2.5 rounded-xl border border-[var(--app-border-strong)] bg-[var(--app-surface)] text-slate-800 dark:text-zinc-100 text-sm font-semibold hover:bg-[var(--app-surface-subtle)] active:scale-[0.99] disabled:opacity-50 transition-all cursor-pointer shadow-2xs'
            : 'min-h-[40px] inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-full border border-[var(--app-border)] bg-[var(--app-surface)] text-slate-700 dark:text-zinc-200 hover:bg-[var(--app-surface-subtle)] text-xs font-semibold whitespace-nowrap disabled:opacity-50 transition-colors cursor-pointer'
        }
      >
        {loading ? (
          <Loader2 className="w-4 h-4 animate-spin text-emerald-700 dark:text-emerald-400 shrink-0" />
        ) : (
          <GoogleLogoIcon className={variant === 'full' ? 'w-4 h-4 shrink-0' : 'w-3.5 h-3.5 shrink-0'} />
        )}
        <span>{fallbackText}</span>
      </button>
    );
  }

  return (
    <div
      style={{ colorScheme: 'light' }}
      onPointerDownCapture={() => {
        setGoogleIdentityCredentialHandler((idToken) => {
          void Promise.resolve(onCredentialRef.current(idToken)).catch(() => {});
        });
      }}
      className={
        variant === 'full'
          ? 'relative w-full min-h-[44px] flex items-center justify-center overflow-visible'
          : 'relative inline-flex items-center justify-center min-h-[44px] shrink-0 overflow-visible px-0.5'
      }
    >
      {showFallback && (
        <button
          type="button"
          onClick={onFallbackSignIn}
          disabled={disabled || loading}
          className={
            variant === 'full'
              ? 'w-full min-h-[46px] inline-flex items-center justify-center gap-2.5 px-4 py-2.5 rounded-xl border border-[var(--app-border-strong)] bg-[var(--app-surface)] text-slate-800 dark:text-zinc-100 text-sm font-semibold hover:bg-[var(--app-surface-subtle)] disabled:opacity-50 transition-all cursor-pointer'
              : 'min-h-[40px] inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-full border border-[var(--app-border)] bg-[var(--app-surface)] text-slate-700 dark:text-zinc-200 hover:bg-[var(--app-surface-subtle)] text-xs font-semibold whitespace-nowrap disabled:opacity-50 transition-colors cursor-pointer'
          }
        >
          {loading ? (
            <Loader2 className="w-4 h-4 animate-spin text-emerald-700 dark:text-emerald-400 shrink-0" />
          ) : (
            <GoogleLogoIcon className={variant === 'full' ? 'w-4 h-4 shrink-0' : 'w-3.5 h-3.5 shrink-0'} />
          )}
          <span>{fallbackText}</span>
        </button>
      )}

      <div
        ref={containerRef}
        style={{ colorScheme: 'light' }}
        className={`gis-button-host overflow-visible ${
          variant === 'full' ? 'w-full' : 'shrink-0'
        } ${gisReady ? 'flex items-center justify-center' : 'hidden'} ${
          disabled || loading ? 'pointer-events-none opacity-50' : ''
        }`}
      />

      {loading && gisReady && (
        <div
          className={`absolute inset-0 flex items-center justify-center bg-[var(--app-surface)]/75 backdrop-blur-[1px] ${
            variant === 'full' ? 'rounded-xl' : 'rounded-full'
          }`}
        >
          <Loader2 className="w-4 h-4 animate-spin text-emerald-700 dark:text-emerald-400" />
        </div>
      )}
    </div>
  );
};
