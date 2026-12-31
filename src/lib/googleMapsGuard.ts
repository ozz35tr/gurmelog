import { auth } from './firebase';

export const TEMPORARY_ACCESS_ISSUE_MESSAGE =
  'Şu an erişim sorunu var, lütfen biraz sonra tekrar deneyin.';

export function isClientZeroGoogleMode(): boolean {
  const raw = ((import.meta.env.VITE_ZERO_GOOGLE_MODE as string | undefined) || '')
    .trim()
    .toLowerCase();
  return raw === 'true' || raw === '1' || raw === 'yes' || raw === 'on';
}

export interface ClientPlacesGuardResponse {
  allowed: boolean;
  reason?:
    | 'zero_google'
    | 'monthly_limit'
    | 'quota_unavailable'
    | 'burst_caller'
    | 'burst_global'
    | 'guard_error';
  message?: string;
  retryAfterSeconds?: number;
}

/**
 * Atomic pre-check called before client-side Google Places JS SDK searches
 * (MapLocationPicker Place.searchByText / Place.searchNearby).
 * Fails CLOSED if the guard endpoint is unreachable or returns an error.
 */
export async function requestClientPlacesGuard(
  kind: 'text' | 'nearby',
  signal?: AbortSignal
): Promise<ClientPlacesGuardResponse> {
  if (isClientZeroGoogleMode()) {
    return {
      allowed: false,
      reason: 'zero_google',
      message: 'Google Maps servisleri kapalı (ücretsiz/yerel mod aktif).',
    };
  }

  const timeoutController = new AbortController();
  const timeoutId = window.setTimeout(() => timeoutController.abort(), 3500);
  const onParentAbort = () => timeoutController.abort();
  signal?.addEventListener('abort', onParentAbort, { once: true });

  try {
    const token = await auth.currentUser?.getIdToken().catch(() => null);
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    const res = await fetch('/api/resolve?fn=places-guard', {
      method: 'POST',
      headers,
      body: JSON.stringify({ kind }),
      signal: timeoutController.signal,
    });

    if (!res.ok) {
      return {
        allowed: false,
        reason: 'guard_error',
        message: TEMPORARY_ACCESS_ISSUE_MESSAGE,
      };
    }

    const data = (await res.json()) as Partial<ClientPlacesGuardResponse>;
    if (data.allowed !== true) {
      return {
        allowed: false,
        reason: data.reason || 'guard_error',
        message: data.message || TEMPORARY_ACCESS_ISSUE_MESSAGE,
        retryAfterSeconds: data.retryAfterSeconds,
      };
    }

    return { allowed: true };
  } catch {
    return {
      allowed: false,
      reason: 'guard_error',
      message: TEMPORARY_ACCESS_ISSUE_MESSAGE,
    };
  } finally {
    window.clearTimeout(timeoutId);
    signal?.removeEventListener('abort', onParentAbort);
  }
}
