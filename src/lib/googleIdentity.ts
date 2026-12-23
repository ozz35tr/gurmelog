export interface GoogleCredentialResponse {
  credential?: string;
  select_by?: string;
  clientId?: string;
}

interface GoogleIdRenderButtonOptions {
  type?: 'standard' | 'icon';
  theme?: 'outline' | 'filled_blue' | 'filled_black';
  size?: 'large' | 'medium' | 'small';
  text?: 'signin_with' | 'signup_with' | 'continue_with' | 'signin';
  shape?: 'rectangular' | 'pill' | 'circle' | 'square';
  logo_alignment?: 'left' | 'center';
  width?: number;
  locale?: string;
}

interface GoogleAccountsIdApi {
  initialize: (config: {
    client_id: string;
    callback: (response: GoogleCredentialResponse) => void;
    auto_select?: boolean;
    cancel_on_tap_outside?: boolean;
    context?: 'signin' | 'signup' | 'use';
    ux_mode?: 'popup' | 'redirect';
    itp_support?: boolean;
    use_fedcm_for_prompt?: boolean;
  }) => void;
  renderButton: (parent: HTMLElement, options: GoogleIdRenderButtonOptions) => void;
  cancel?: () => void;
}

declare global {
  interface Window {
    google?: {
      accounts?: {
        id?: GoogleAccountsIdApi;
      };
    };
  }
}

const GIS_SCRIPT_SRC = 'https://accounts.google.com/gsi/client';

let scriptPromise: Promise<GoogleAccountsIdApi> | null = null;
let initializedClientId: string | null = null;
let latestCredentialHandler: ((idToken: string) => void) | null = null;

export function isInAppBrowser(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  return /FBAN|FBAV|Instagram|Line\/|MicroMessenger|WhatsApp|Snapchat|TikTok/i.test(ua);
}

export function isGisEnabledHost(): boolean {
  if (typeof window === 'undefined') return false;
  if (String(import.meta.env.VITE_ENABLE_GIS || '').trim().toLowerCase() !== 'true') {
    return false;
  }
  const host = window.location.hostname.toLowerCase();
  if (
    !host ||
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '[::1]' ||
    /^\d+\.\d+\.\d+\.\d+$/.test(host) ||
    host.endsWith('.local') ||
    host.endsWith('.run.app') ||
    host.endsWith('.usercontent.goog')
  ) {
    return false;
  }
  return window.location.protocol === 'https:';
}

export function loadGoogleIdentityApi(): Promise<GoogleAccountsIdApi> {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return Promise.reject(new Error('Browser environment required'));
  }

  const existingApi = window.google?.accounts?.id;
  if (existingApi) {
    return Promise.resolve(existingApi);
  }

  if (scriptPromise) {
    return scriptPromise;
  }

  scriptPromise = new Promise<GoogleAccountsIdApi>((resolve, reject) => {
    const existingScript = document.querySelector<HTMLScriptElement>(
      `script[src="${GIS_SCRIPT_SRC}"]`
    );

    const resolveIfReady = () => {
      const api = window.google?.accounts?.id;
      if (api) {
        resolve(api);
      } else {
        scriptPromise = null;
        reject(new Error('Google Identity API failed to initialize'));
      }
    };

    const failLoad = () => {
      scriptPromise = null;
      reject(new Error('Google Identity script failed to load'));
    };

    if (existingScript) {
      existingScript.addEventListener('load', resolveIfReady, { once: true });
      existingScript.addEventListener('error', failLoad, { once: true });
      window.setTimeout(() => {
        if (window.google?.accounts?.id) {
          resolve(window.google.accounts.id);
        }
      }, 250);
      return;
    }

    const script = document.createElement('script');
    script.src = GIS_SCRIPT_SRC;
    script.async = true;
    script.defer = true;
    script.onload = resolveIfReady;
    script.onerror = failLoad;
    document.head.appendChild(script);
  });

  return scriptPromise;
}

export function setGoogleIdentityCredentialHandler(
  onCredential: (idToken: string) => void
): void {
  latestCredentialHandler = onCredential;
}

export function ensureGoogleIdentityInitialized(
  api: GoogleAccountsIdApi,
  clientId: string,
  onCredential: (idToken: string) => void
): void {
  latestCredentialHandler = onCredential;

  if (initializedClientId === clientId) {
    return;
  }

  initializedClientId = clientId;
  api.initialize({
    client_id: clientId,
    callback: (response: GoogleCredentialResponse) => {
      if (response.credential && latestCredentialHandler) {
        latestCredentialHandler(response.credential);
      }
    },
    auto_select: false,
    cancel_on_tap_outside: true,
    context: 'signin',
    ux_mode: 'popup',
    itp_support: true,
    use_fedcm_for_prompt: true,
  });
}
