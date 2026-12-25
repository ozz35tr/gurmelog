import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
import './index.css';

if (typeof window !== 'undefined') {
  const gmpWindow = window as unknown as { gm_authFailure?: () => void };
  const prevAuthFailure = gmpWindow.gm_authFailure;
  gmpWindow.gm_authFailure = () => {
    prevAuthFailure?.();
    window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
  };

  const origConsoleError = console.error;
  console.error = (...args: unknown[]) => {
    origConsoleError.apply(console, args);
    const msg = args.map((a) => String(a)).join(' ');
    if (msg.includes('OverQuotaMapError') || msg.includes('QuotaExceededError')) {
      window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
    }
  };

  // Native iOS/Android PWA zoom lock (iOS Safari ignores user-scalable=no since iOS 10)
  const ALLOW_ZOOM_SELECTOR = '.gm-style, .leaflet-container, .maplibregl-map, [data-allow-zoom]';
  const INTERACTIVE_TAP_SELECTOR =
    'button, [role="button"], a, input, textarea, select, label, [contenteditable="true"]';
  const isZoomAllowedTarget = (target: EventTarget | null): boolean =>
    target instanceof Element && Boolean(target.closest(ALLOW_ZOOM_SELECTOR));

  const preventGestureZoom = (e: Event) => {
    if (!isZoomAllowedTarget(e.target)) {
      e.preventDefault();
    }
  };

  document.addEventListener('gesturestart', preventGestureZoom, { passive: false });
  document.addEventListener('gesturechange', preventGestureZoom, { passive: false });
  document.addEventListener('gestureend', preventGestureZoom, { passive: false });

  document.addEventListener(
    'touchmove',
    (e: TouchEvent) => {
      if (e.touches.length > 1 && !isZoomAllowedTarget(e.target)) {
        e.preventDefault();
      }
    },
    { passive: false }
  );

  let lastTouchEndTime = 0;
  let lastTouchX = 0;
  let lastTouchY = 0;
  document.addEventListener(
    'touchend',
    (e: TouchEvent) => {
      if (e.touches.length > 0 || e.changedTouches.length !== 1) return;
      const target = e.target;
      if (
        isZoomAllowedTarget(target) ||
        (target instanceof Element && target.closest(INTERACTIVE_TAP_SELECTOR))
      ) {
        lastTouchEndTime = 0;
        return;
      }
      const touch = e.changedTouches[0];
      const now = Date.now();
      const dx = Math.abs(touch.clientX - lastTouchX);
      const dy = Math.abs(touch.clientY - lastTouchY);
      if (now - lastTouchEndTime <= 320 && dx < 40 && dy < 40) {
        e.preventDefault();
        lastTouchEndTime = 0;
        return;
      }
      lastTouchEndTime = now;
      lastTouchX = touch.clientX;
      lastTouchY = touch.clientY;
    },
    { passive: false }
  );
}

if (import.meta.env.PROD) {
  const SW_RELOAD_GUARD_KEY = 'gurme_sw_reload_at';
  let hasController =
    typeof navigator !== 'undefined' &&
    'serviceWorker' in navigator &&
    Boolean(navigator.serviceWorker.controller);
  let reloadedForUpdate = false;

  const reloadForNewVersion = () => {
    if (reloadedForUpdate) return;
    try {
      const lastReload = Number(window.sessionStorage.getItem(SW_RELOAD_GUARD_KEY) || '0');
      if (Number.isFinite(lastReload) && Date.now() - lastReload < 5000) {
        return;
      }
      window.sessionStorage.setItem(SW_RELOAD_GUARD_KEY, String(Date.now()));
    } catch {
      // Ignore sessionStorage restrictions
    }
    reloadedForUpdate = true;
    window.location.reload();
  };

  if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (hasController) {
        reloadForNewVersion();
      }
      hasController = true;
    });
  }

  let updateSW: ((reloadPage?: boolean) => Promise<void>) | null = null;
  updateSW = registerSW({
    immediate: true,
    onNeedRefresh() {
      void updateSW?.(true);
    },
    onRegisteredSW(_swUrl, registration) {
      if (!registration) return;

      const activateWaitingWorker = () => {
        if (registration.waiting) {
          registration.waiting.postMessage({ type: 'SKIP_WAITING' });
        }
      };

      activateWaitingWorker();

      registration.addEventListener('updatefound', () => {
        const installing = registration.installing;
        if (!installing) return;
        installing.addEventListener('statechange', () => {
          if (installing.state === 'installed' && navigator.serviceWorker.controller) {
            activateWaitingWorker();
          }
        });
      });

      let lastCheckAt = 0;
      const checkUpdate = (force = false) => {
        if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
        if (!force && document.visibilityState !== 'visible') return;
        const now = Date.now();
        if (!force && now - lastCheckAt < 10_000) return;
        lastCheckAt = now;
        void registration.update().catch(() => {});
      };

      // Mobil PWA açılır açılmaz beklemeden yeni sürüm kontrolü yap
      checkUpdate(true);

      const handleResumeCheck = () => checkUpdate(false);
      window.addEventListener('focus', handleResumeCheck);
      window.addEventListener('pageshow', handleResumeCheck);
      window.addEventListener('online', () => checkUpdate(true));
      document.addEventListener('visibilitychange', handleResumeCheck);
      window.setInterval(() => checkUpdate(false), 3 * 60 * 1000);
    },
  });
} else if (typeof window !== 'undefined') {
  if ('serviceWorker' in navigator) {
    void navigator.serviceWorker.getRegistrations().then((registrations) => {
      registrations.forEach((registration) => {
        void registration.unregister();
      });
    });
  }
  if ('caches' in window) {
    void caches.keys().then((keys) => {
      keys.forEach((key) => {
        void caches.delete(key);
      });
    });
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>
);
