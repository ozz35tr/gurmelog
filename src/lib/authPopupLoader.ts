import type { Auth, PopupRedirectResolver } from 'firebase/auth';
import type { AppTheme } from './theme';

interface PopupThemePalette {
  bg: string;
  card: string;
  border: string;
  text: string;
  muted: string;
  spinnerTrack: string;
  spinnerHead: string;
}

const POPUP_PALETTES: Record<AppTheme, PopupThemePalette> = {
  black: {
    bg: '#09090b',
    card: '#141418',
    border: '#27272a',
    text: '#f4f4f5',
    muted: '#a1a1aa',
    spinnerTrack: 'rgba(16, 185, 129, 0.2)',
    spinnerHead: '#34d399',
  },
  gray: {
    bg: '#262930',
    card: '#31353e',
    border: '#474d5a',
    text: '#f4f4f5',
    muted: '#cbd5e1',
    spinnerTrack: 'rgba(16, 185, 129, 0.22)',
    spinnerHead: '#34d399',
  },
  light: {
    bg: '#f8fafc',
    card: '#ffffff',
    border: '#e2e8f0',
    text: '#0f172a',
    muted: '#64748b',
    spinnerTrack: 'rgba(16, 185, 129, 0.2)',
    spinnerHead: '#059669',
  },
};

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function buildPopupSplashHtml(theme: AppTheme, logoUrl: string): string {
  const p = POPUP_PALETTES[theme] || POPUP_PALETTES.black;
  const safeLogoUrl = escapeHtmlAttr(logoUrl);

  return `<!doctype html>
<html lang="tr">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>Gurme Log — Google ile Giriş</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    height: 100%;
    width: 100%;
    background: ${p.bg};
    color: ${p.text};
    font-family: -apple-system, BlinkMacSystemFont, "Plus Jakarta Sans", "Segoe UI", Roboto, sans-serif;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 24px;
    -webkit-font-smoothing: antialiased;
  }
  .card {
    width: 100%;
    max-width: 310px;
    background: ${p.card};
    border: 1px solid ${p.border};
    border-radius: 24px;
    padding: 28px 24px;
    text-align: center;
    box-shadow: 0 24px 48px rgba(0, 0, 0, 0.28);
  }
  .spinner-wrap {
    position: relative;
    width: 68px;
    height: 68px;
    margin: 0 auto 18px;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .ring {
    position: absolute;
    inset: 0;
    border-radius: 9999px;
    border: 3px solid ${p.spinnerTrack};
    border-top-color: ${p.spinnerHead};
    animation: gurme-spin 0.85s linear infinite;
  }
  .logo {
    width: 40px;
    height: 40px;
    border-radius: 10px;
    object-fit: contain;
    display: block;
  }
  .title {
    font-size: 15px;
    font-weight: 600;
    line-height: 1.4;
    margin-bottom: 6px;
  }
  .subtitle {
    font-size: 12px;
    line-height: 1.5;
    color: ${p.muted};
  }
  @keyframes gurme-spin {
    from { transform: rotate(0deg); }
    to { transform: rotate(360deg); }
  }
</style>
</head>
<body>
  <div class="card">
    <div class="spinner-wrap">
      <div class="ring" aria-hidden="true"></div>
      <img class="logo" src="${safeLogoUrl}" alt="Gurme Log" />
    </div>
    <p class="title">Google hesabına bağlanılıyor...</p>
    <p class="subtitle">Hesap seçimi hazırlanıyor, lütfen bekleyin.</p>
  </div>
</body>
</html>`;
}

export function prewarmAuthPopupResolver(auth: Auth, resolver: PopupRedirectResolver): void {
  try {
    const internal = resolver as unknown as {
      _initialize?: (authInstance: Auth) => Promise<unknown>;
    };
    if (typeof internal._initialize === 'function') {
      void internal._initialize(auth).catch(() => {
        // Non-blocking warmup
      });
    }
  } catch {
    // Ignore internal API differences
  }
}

function isMobileAuthSheetBrowser(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const isIos =
    /iPad|iPhone|iPod/i.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isMobile = isIos || /Android|Mobile/i.test(ua);
  return isMobile;
}

/**
 * Intercepts Firebase Auth's `/__/auth/handler` `window.open` call synchronously so
 * desktop popups render a themed spinning Gurme Log splash while waiting for the
 * Firebase/Google response. On mobile/iOS Safari, opens the handler URL directly
 * inside the tap gesture to avoid the extra `about:blank` -> `location.replace`
 * transition and blank redirect stall.
 */
export async function runWithThemedAuthPopup<T>(
  theme: AppTheme,
  run: () => Promise<T>
): Promise<T> {
  if (
    typeof window === 'undefined' ||
    typeof window.open !== 'function' ||
    isMobileAuthSheetBrowser()
  ) {
    return run();
  }

  const originalOpen = window.open;
  let restored = false;

  const restoreOpen = () => {
    if (restored) return;
    restored = true;
    try {
      window.open = originalOpen;
    } catch {
      // Ignore readonly window.open environments
    }
  };

  const baseUrl = import.meta.env.BASE_URL || '/';
  const normalizedBase = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
  const logoUrl = `${window.location.origin}${normalizedBase}pin-taste-192.png?v=11`;

  try {
    window.open = function themedAuthWindowOpen(
      url?: string | URL,
      target?: string,
      features?: string
    ): Window | null {
      const urlStr = url ? String(url) : '';
      const isFirebaseHandler =
        urlStr.includes('/__/auth/handler') || urlStr.includes('/emulator/auth/handler');

      if (!isFirebaseHandler) {
        return originalOpen.call(window, url, target, features);
      }

      restoreOpen();

      const popup = originalOpen.call(window, '', target, features);
      if (!popup) {
        return null;
      }

      let paintedSplash = false;
      try {
        const html = buildPopupSplashHtml(theme, logoUrl);
        popup.document.open();
        popup.document.write(html);
        popup.document.close();
        paintedSplash = true;
      } catch {
        paintedSplash = false;
      }

      const navigateToHandler = () => {
        try {
          if (!popup.closed) {
            popup.location.replace(urlStr);
          }
        } catch {
          try {
            if (!popup.closed) {
              popup.location.href = urlStr;
            }
          } catch {
            // Ignore closed/cross-origin popup failures
          }
        }
      };

      if (paintedSplash) {
        let navigated = false;
        const triggerNavigation = () => {
          if (navigated) return;
          navigated = true;
          navigateToHandler();
        };

        try {
          if (typeof popup.requestAnimationFrame === 'function') {
            popup.requestAnimationFrame(() => {
              window.setTimeout(triggerNavigation, 20);
            });
          }
        } catch {
          // Handled by fallback timeout
        }
        window.setTimeout(triggerNavigation, 45);
      } else {
        navigateToHandler();
      }

      return popup;
    };
  } catch {
    return run();
  }

  try {
    return await run();
  } finally {
    restoreOpen();
  }
}
