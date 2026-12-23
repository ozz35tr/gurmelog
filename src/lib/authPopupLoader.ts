import type { Auth, PopupRedirectResolver } from 'firebase/auth';
import type { AppTheme } from './theme';

export function prewarmAuthPopupResolver(_auth: Auth, _resolver: PopupRedirectResolver): void {
  // Intentionally no-op: avoid calling Firebase's private internal _initialize API,
  // which can interfere with popup/redirect state in some browsers and iframes.
}

/**
 * Runs Firebase Auth popup sign-in directly inside the synchronous user click
 * gesture without monkey-patching `window.open` to `about:blank` + delayed
 * `location.replace`, which breaks OAuth popup handoff on modern browsers and
 * preview iframes.
 */
export async function runWithThemedAuthPopup<T>(
  _theme: AppTheme,
  run: () => Promise<T>
): Promise<T> {
  return run();
}
