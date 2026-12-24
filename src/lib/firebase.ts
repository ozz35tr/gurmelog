import { getApp, getApps, initializeApp } from 'firebase/app';
import {
  browserLocalPersistence,
  browserPopupRedirectResolver,
  browserSessionPersistence,
  getAuth,
  GoogleAuthProvider,
  indexedDBLocalPersistence,
  initializeAuth,
  inMemoryPersistence,
  type Auth,
} from 'firebase/auth';
import {
  getFirestore,
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  type Firestore,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';

export const OAUTH_CLIENT_ID = firebaseConfig.oAuthClientId || '';

function isSameOriginAuthProxyHost(host: string): boolean {
  if (!host) return false;
  if (String(import.meta.env.VITE_SAME_ORIGIN_AUTH || '').trim().toLowerCase() !== 'true') {
    return false;
  }
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '[::1]' ||
    /^\d+\.\d+\.\d+\.\d+$/.test(host) ||
    host.endsWith('.local') ||
    host.endsWith('.run.app') ||
    host.endsWith('.usercontent.goog') ||
    host.endsWith('.firebaseapp.com') ||
    host.endsWith('.web.app')
  ) {
    return false;
  }
  return window.location.protocol === 'https:';
}

function resolveAuthDomain(): string {
  if (typeof window !== 'undefined') {
    const host = window.location.hostname.toLowerCase();
    // vercel.json proxies /__/auth/* to firebaseapp.com on Vercel/production hosts
    // so Google auth stays same-origin instead of flashing firebaseapp.com.
    if (isSameOriginAuthProxyHost(host)) {
      return window.location.host;
    }
  }
  return firebaseConfig.authDomain;
}

const RESOLVED_AUTH_DOMAIN = resolveAuthDomain();

export function isSameOriginAuthActive(): boolean {
  if (typeof window === 'undefined') return false;
  return RESOLVED_AUTH_DOMAIN === window.location.host;
}

const app = getApps().length
  ? getApp()
  : initializeApp({
      ...firebaseConfig,
      authDomain: RESOLVED_AUTH_DOMAIN,
    });

let dbInstance: Firestore;
try {
  dbInstance = initializeFirestore(
    app,
    {
      localCache: persistentLocalCache({
        tabManager: persistentMultipleTabManager(),
      }),
      experimentalAutoDetectLongPolling: true,
    },
    firebaseConfig.firestoreDatabaseId
  );
} catch {
  dbInstance = getFirestore(app, firebaseConfig.firestoreDatabaseId);
}
export const db = dbInstance;

let authInstance: Auth;
try {
  authInstance = initializeAuth(app, {
    persistence: [
      indexedDBLocalPersistence,
      browserLocalPersistence,
      browserSessionPersistence,
      inMemoryPersistence,
    ],
    popupRedirectResolver: browserPopupRedirectResolver,
  });
} catch {
  authInstance = getAuth(app);
}
export const auth = authInstance;

export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export function formatFriendlyFirestoreError(err: unknown, fallback: string): string {
  const raw = err instanceof Error ? err.message : String(err || '');
  if (!raw) return fallback;

  if (raw.startsWith('{')) {
    try {
      const parsed = JSON.parse(raw) as Partial<FirestoreErrorInfo>;
      const inner = parsed.error || '';
      if (inner.includes('Quota exceeded')) {
        return 'Ücretsiz günlük Firestore kullanım kotası doldu. Kota yarın sıfırlanır.';
      }
      if (inner.includes('Missing or insufficient permissions')) {
        if (parsed.authInfo && parsed.authInfo.emailVerified === false) {
          return 'Hesabınızın e-posta doğrulaması henüz tamamlanmamış. E-postanızı doğrulayın veya doğrulanmış bir Google hesabı ile giriş yapın.';
        }
        return 'Bulut veritabanı izin hatası oluştu. Lütfen sayfayı yenileyip tekrar deneyin.';
      }
      if (inner) return inner;
    } catch {
      // Fall through to raw message
    }
  }

  if (raw.includes('Quota exceeded')) {
    return 'Ücretsiz günlük Firestore kullanım kotası doldu. Kota yarın sıfırlanır.';
  }
  if (raw.includes('Missing or insufficient permissions')) {
    return 'Bulut veritabanı izin hatası oluştu. Lütfen sayfayı yenileyip tekrar deneyin.';
  }

  return raw;
}

