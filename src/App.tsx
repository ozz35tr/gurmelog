import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  browserPopupRedirectResolver,
  createUserWithEmailAndPassword,
  getRedirectResult,
  GoogleAuthProvider,
  onAuthStateChanged,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithCredential,
  signInWithEmailAndPassword,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  updateProfile,
  type User,
} from 'firebase/auth';
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  BadgeTurkishLira,
  Bookmark,
  Check,
  ChevronDown,
  CloudUpload,
  Compass,
  Download,
  ExternalLink,
  Heart,
  LayoutGrid,
  List,
  Loader2,
  LogOut,
  Mail,
  Map as MapIcon,
  MapPin,
  MoreVertical,
  Navigation,
  Plus,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Star,
  Upload,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import { AddPlaceModal, type SelectExistingPlaceOptions } from './components/AddPlaceModal';
import { AuthModal, type AuthModalMode } from './components/AuthModal';
import { ConfirmDeleteModal } from './components/ConfirmDeleteModal';
import { EditSuggestionsModal } from './components/EditSuggestionsModal';
import { GoogleSignInButton } from './components/GoogleSignInButton';
import { GourmandLogo } from './components/GourmandLogo';
import { OfflineIndicator } from './components/OfflineIndicator';
import { PlaceCard } from './components/PlaceCard';
import { PlaceDetailSheet } from './components/PlaceDetailSheet';
import { PlaceMapView } from './components/PlaceMapView';
import { PromoPlatformIcon } from './components/PromoPlatformIcon';
import { PWAInstallButton } from './components/PWAInstallButton';
import { ThemeSwitcher } from './components/ThemeSwitcher';
import {
  auth,
  formatFriendlyFirestoreError,
  googleProvider,
  isSameOriginAuthActive,
} from './lib/firebase';
import { prewarmAuthPopupResolver } from './lib/authPopupLoader';
import { isInAppBrowser } from './lib/googleIdentity';
import { fetchEditSuggestions, refreshTursoBootstrap } from './lib/tursoService';
import { applyTheme, getStoredTheme, type AppTheme } from './lib/theme';
import {
  clearLegacyLocalDatabase,
  exportDatabaseBackup as exportLocalBackup,
  listPlaces as listLocalIndexedDbPlaces,
} from './lib/localDb';
import {
  haversineDistanceKm,
  matchesDetectedArea,
  matchesMultiWordQuery,
  normalizeTurkishSearchText,
  placeHasInstagramLink,
  reverseGeocodeArea,
} from './lib/mapsLink';
import { sharePlaceDetails } from './lib/sharePlace';
import { applyPageSeo } from './lib/seo';
import {
  readSharedPayloadFromLocation,
  stripShareQueryParamsFromWindowUrl,
  type SharedPlacePrefill,
} from './lib/shareTarget';
import {
  clearFirestoreReadCaches,
  exportBackup,
  formatVisitCooldownRemaining,
  importBackup,
  incrementPlaceVisitCount,
  migrateLegacyHamburgerCategories,
  removePlace,
  subscribeFavoritePlaceIds,
  subscribePlaceVisits,
  subscribeUserIsAdmin,
  subscribeUserOrLocalPlaces,
  subscribeUserWishlistPlaceIds,
  syncUserWishlistToShared,
  toggleExistingPlaceWishlist,
  toggleFavoritePlace,
  VISIT_COOLDOWN_MS,
  type CloudActor,
  type PlaceVisitEntry,
} from './lib/placeRepository';
import {
  countLegacyPersonalCloudPlaces,
  findUserReviewedPlaceIds,
  importBackupToTurso,
  migrateLegacyPersonalCloudToShared,
  formatShortPersonName,
  resolveSafeAuthorName,
  type UserReviewLookupCacheEntry,
} from './lib/tursoService';
import {
  PRODUCT_TYPE_PRESETS,
  getCategoryLabel,
  isUnreviewedPlace,
  type PlaceItem,
  type SortDirection,
  type SortField,
} from './types/place';

type ListFilter = 'all' | 'wishlist' | 'visited' | 'favorites' | 'explore' | 'mine';

const GOOGLE_REDIRECT_PENDING_KEY = 'gurme_google_redirect_pending_v1';

function hasFreshGoogleRedirectPending(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const raw = window.sessionStorage.getItem(GOOGLE_REDIRECT_PENDING_KEY);
    if (!raw) return false;
    const ts = Number(raw);
    if (!Number.isFinite(ts) || Date.now() - ts > 90000) {
      window.sessionStorage.removeItem(GOOGLE_REDIRECT_PENDING_KEY);
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function setGoogleRedirectPending(pending: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    if (pending) {
      window.sessionStorage.setItem(GOOGLE_REDIRECT_PENDING_KEY, String(Date.now()));
    } else {
      window.sessionStorage.removeItem(GOOGLE_REDIRECT_PENDING_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}

function formatAuthErrorMessage(err: unknown): string {
  const code = (err as { code?: string } | null)?.code || '';
  const msg = err instanceof Error ? err.message : String(err || '');

  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    return 'Giriş penceresi kapatıldı. Devam etmek için tekrar deneyin.';
  }
  if (code === 'auth/unauthorized-domain') {
    const host = typeof window !== 'undefined' ? window.location.hostname : '';
    return `Bu site adresi (${host}) Firebase Yetkili Alan Adları (Authorized domains) listesinde ekli değil.`;
  }
  if (code === 'auth/email-already-in-use') {
    return 'Bu e-posta adresi zaten kayıtlı. Giriş Yap sekmesinden şifrenizle giriş yapabilirsiniz.';
  }
  if (code === 'auth/invalid-email') {
    return 'Geçerli bir e-posta adresi girin.';
  }
  if (code === 'auth/weak-password') {
    return 'Şifreniz en az 6 karakter uzunluğunda olmalıdır.';
  }
  if (
    code === 'auth/user-not-found' ||
    code === 'auth/wrong-password' ||
    code === 'auth/invalid-credential'
  ) {
    return 'E-posta adresi veya şifre hatalı.';
  }
  if (code === 'auth/too-many-requests') {
    return 'Çok fazla deneme yapıldı. Lütfen biraz bekleyip tekrar deneyin.';
  }
  if (code === 'auth/operation-not-allowed') {
    return 'E-posta & Şifre girişi Firebase Console üzerinden henüz etkinleştirilmemiş.';
  }
  if (code === 'auth/user-disabled') {
    return 'Bu kullanıcı hesabı devre dışı bırakılmış.';
  }
  if (code === 'auth/account-exists-with-different-credential') {
    return 'Bu e-posta adresi başka bir giriş yöntemiyle (ör. Google) kayıtlı. Google ile Giriş Yap seçeneğini kullanabilirsiniz.';
  }
  if (code === 'auth/network-request-failed') {
    return 'İnternet bağlantısı kurulamadı. Bağlantınızı kontrol edip tekrar deneyin.';
  }
  if (
    /Requested action is invalid|missing initial state|missing-or-invalid-nonce|invalid-action-code/i.test(
      `${code} ${msg}`
    )
  ) {
    return 'Mobil tarayıcı çerez/depolama kısıtlaması nedeniyle yönlendirme tamamlanamadı. Sayfayı Safari veya Chrome üzerinden doğrudan açıp tekrar deneyin.';
  }
  if (code === 'auth/popup-blocked') {
    return 'Tarayıcı giriş penceresini engelledi. Açılır pencerelere izin verip tekrar deneyin.';
  }
  if (code === 'auth/operation-not-supported-in-this-environment') {
    return 'Bu ortamda Google açılır pencere girişi desteklenmiyor. Uygulamayı doğrudan tarayıcı sekmesinde açın veya E-posta & Şifre ile giriş yapın.';
  }
  if (code === 'auth/internal-error') {
    return 'Google giriş servisi geçici bir hata döndürdü. Lütfen tekrar deneyin veya E-posta & Şifre ile giriş yapın.';
  }
  if (isInAppBrowser()) {
    return 'Google, uygulama içi tarayıcılardan (WhatsApp/Instagram vb.) girişe izin vermiyor. Bağlantıyı Safari veya Chrome ile açın veya E-posta & Şifre ile giriş yapın.';
  }
  return msg ? `Giriş yapılamadı: ${msg}` : 'Giriş yapılamadı.';
}

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  const [authLoadingStage, setAuthLoadingStage] = useState<
    'idle' | 'google-completing' | 'google-redirecting'
  >(() => (hasFreshGoogleRedirectPending() ? 'google-completing' : 'idle'));
  const [showCancelAuthOverlay, setShowCancelAuthOverlay] = useState(false);
  const [authRevision, setAuthRevision] = useState(0);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authModalMode, setAuthModalMode] = useState<AuthModalMode>('login');
  const [checkingVerificationBanner, setCheckingVerificationBanner] = useState(false);

  const [allPlaces, setAllPlaces] = useState<PlaceItem[]>([]);
  const [loadingPlaces, setLoadingPlaces] = useState(true);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [searchText, setSearchText] = useState('');
  const [listFilter, setListFilter] = useState<ListFilter>('all');
  const [productFilter, setProductFilter] = useState<string>('all');
  const [regionFilter, setRegionFilter] = useState<string>('all');
  const [instagramOnly, setInstagramOnly] = useState(false);

  const [myWishlistPlaceIds, setMyWishlistPlaceIds] = useState<Set<string>>(() => new Set());
  const [myReviewedPlaceIds, setMyReviewedPlaceIds] = useState<Set<string>>(() => new Set());
  const [favoritePlaceIds, setFavoritePlaceIds] = useState<string[]>([]);
  const [myPlaceVisits, setMyPlaceVisits] = useState<Record<string, PlaceVisitEntry>>({});
  const [cooldownNowMs, setCooldownNowMs] = useState(() => Date.now());
  const userReviewCacheRef = useRef<Map<string, UserReviewLookupCacheEntry>>(new Map());

  const [userCoords, setUserCoords] = useState<{ lat: number; lng: number } | null>(null);
  const [detectedUserArea, setDetectedUserArea] = useState<string | null>(null);
  const [locatingUser, setLocatingUser] = useState(false);
  const [bestInAreaActive, setBestInAreaActive] = useState(false);
  const [locatingBestInArea, setLocatingBestInArea] = useState(false);

  const [sortField, setSortField] = useState<SortField>('date');
  const [sortDir, setSortDir] = useState<SortDirection>('desc');
  const [viewMode, setViewMode] = useState<'list' | 'map'>('list');
  const [listDensity, setListDensity] = useState<'card' | 'compact'>(() => {
    if (typeof window === 'undefined') return 'card';
    try {
      const saved = window.localStorage.getItem('gurme_list_density_v1');
      return saved === 'compact' ? 'compact' : 'card';
    } catch {
      return 'card';
    }
  });

  useEffect(() => {
    try {
      window.localStorage.setItem('gurme_list_density_v1', listDensity);
    } catch {
      // Ignore storage errors
    }
  }, [listDensity]);

  const [detailPlace, setDetailPlace] = useState<PlaceItem | null>(null);
  const [detailDraftOptions, setDetailDraftOptions] = useState<SelectExistingPlaceOptions | null>(null);
  const [showAddModal, setShowAddModal] = useState(false);
  const [pendingSharePrefill, setPendingSharePrefill] = useState<SharedPlacePrefill | null>(() => {
    if (typeof window === 'undefined') return null;
    return readSharedPayloadFromLocation(window.location.search);
  });
  const [activeSharePrefill, setActiveSharePrefill] = useState<SharedPlacePrefill | null>(null);
  const [pendingAddAfterAuth, setPendingAddAfterAuth] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const inFlightWishlistIdsRef = useRef<Set<string>>(new Set());
  const inFlightFavoriteIdsRef = useRef<Set<string>>(new Set());
  const inFlightVisitIdsRef = useRef<Set<string>>(new Set());
  const [localLegacyCount, setLocalLegacyCount] = useState(0);
  const [legacyCloudCount, setLegacyCloudCount] = useState(0);
  const [migratingLegacy, setMigratingLegacy] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [userAvatarError, setUserAvatarError] = useState(false);
  const [activeInfoTip, setActiveInfoTip] = useState<string | null>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [pendingDeletePlace, setPendingDeletePlace] = useState<{
    placeId: string;
    name: string;
    isWishlist: boolean;
  } | null>(null);
  const [deletingPlace, setDeletingPlace] = useState(false);
  const [deletePlaceError, setDeletePlaceError] = useState<string | null>(null);
  const [theme, setTheme] = useState<AppTheme>(() => getStoredTheme());
  const [gmpQuotaExceeded, setGmpQuotaExceeded] = useState(false);
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);
  const [showAllProductPills, setShowAllProductPills] = useState(false);
  const INITIAL_VISIBLE_PLACES = 12;
  const PLACE_LOAD_STEP = 12;
  const [visiblePlaceCount, setVisiblePlaceCount] = useState(INITIAL_VISIBLE_PLACES);
  const loadMoreSentinelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onQuotaExceeded = () => setGmpQuotaExceeded(true);
    window.addEventListener('gmp-quota-exceeded', onQuotaExceeded);
    return () => window.removeEventListener('gmp-quota-exceeded', onQuotaExceeded);
  }, []);

  useEffect(() => {
    applyTheme(theme, true);
  }, [theme]);

  const activeAuthUser =
    auth.currentUser && user && auth.currentUser.uid === user.uid ? auth.currentUser : user;
  const authUid = activeAuthUser?.uid ?? null;
  const authDisplayNameRaw =
    activeAuthUser?.displayName ||
    activeAuthUser?.providerData?.find((p) => p?.displayName?.trim())?.displayName ||
    '';
  const authEmail = activeAuthUser?.email ?? null;
  const isEmailVerified = Boolean(activeAuthUser?.emailVerified);
  const unverifiedUser = activeAuthUser && !isEmailVerified ? activeAuthUser : null;

  const loggedInDisplayName = useMemo(() => {
    if (!authUid) return '';
    return resolveSafeAuthorName(authDisplayNameRaw, authEmail);
  }, [authUid, authDisplayNameRaw, authEmail, authRevision]);

  const loggedInShortName = useMemo(() => {
    if (!loggedInDisplayName) return '';
    return formatShortPersonName(loggedInDisplayName);
  }, [loggedInDisplayName]);

  const [isAdmin, setIsAdmin] = useState(false);
  const [editSuggestionsOpen, setEditSuggestionsOpen] = useState(false);
  const [pendingSuggestionsCount, setPendingSuggestionsCount] = useState(0);

  const actor: CloudActor | null = useMemo(
    () =>
      authReady && authUid && isEmailVerified
        ? {
            uid: authUid,
            authorName: loggedInDisplayName,
            isAdmin,
          }
        : null,
    [authReady, authUid, isEmailVerified, loggedInDisplayName, isAdmin]
  );

  useEffect(() => {
    if (!authReady || !authUid || !isEmailVerified) {
      setIsAdmin(false);
      setPendingSuggestionsCount(0);
      return;
    }
    return subscribeUserIsAdmin(authUid, setIsAdmin);
  }, [authReady, authUid, isEmailVerified]);

  const refreshPendingSuggestionsCount = useCallback(() => {
    if (!actor?.isAdmin) {
      setPendingSuggestionsCount(0);
      return;
    }
    void fetchEditSuggestions()
      .then((res) => setPendingSuggestionsCount(res.pendingCount))
      .catch(() => {
        // Non-blocking badge count fetch
      });
  }, [actor?.isAdmin]);

  useEffect(() => {
    refreshPendingSuggestionsCount();
  }, [refreshPendingSuggestionsCount]);

  const infoTipContent = useMemo<Record<string, { title: string; text: string }>>(
    () => ({
      'tab:all': {
        title: 'Tümü',
        text: actor
          ? 'Gidecekleriniz, gittikleriniz, favorileriniz ve henüz gidildi/gidilecek işareti olmayan keşfet kayıtları dahil ortak listedeki tüm mekânları gösterir.'
          : 'Ortak listedeki tüm mekânları gösterir.',
      },
      'tab:wishlist': {
        title: 'Gideceklerim',
        text: 'Yalnızca kendi Gitmek İstiyorum listenize eklediğiniz mekânları listeler.',
      },
      'tab:visited': {
        title: 'Gittiklerim',
        text: 'Sizin eklediğiniz veya gidip puan/yorum bıraktığınız mekânları gösterir. Kart üzerindeki mavi tik gidildiğini, kalp ikonu ise favori durumunu belirtir.',
      },
      'tab:favorites': {
        title: 'Favorilerim',
        text: 'Gidip çok beğendiğiniz ve kart veya detay ekranından kalp ile işaretlediğiniz favori mekânlarınızı listeler.',
      },
      'tab:explore': {
        title: 'Keşfet',
        text: 'Diğer kullanıcıların eklediği veya henüz Gidildi / Gidilecek işareti konulmamış sade mekân kayıtlarını burada keşfedebilirsiniz.',
      },
      'tab:mine': {
        title: 'Kayıtlarım',
        text: 'Yalnızca sizin sisteme eklediğiniz tüm mekân kayıtlarını (gidildi, gidilecek ve keşfet dahil) listeler.',
      },
      'action:near': {
        title: 'Yakınımdakiler',
        text: 'Cihazınızın konumunu kullanarak koordinatı kayıtlı mekânları size olan uzaklığına göre yakından uzağa sıralar.',
      },
      'action:best': {
        title: 'Bölgenin En İyileri',
        text: 'Bulunduğunuz veya seçtiğiniz bölgedeki en yüksek yıldızlı mekânları üst sıralara taşır.',
      },
      legend: {
        title: 'Kart Renkleri ve İkonlar',
        text: 'Mavi kartlar ve mavi tik gittiğiniz mekânları gösterir. İçi dolu kalp favorilerinize eklediklerinizi, turuncu kartlar gitmek istediklerinizi, nötr kartlar ise henüz gidildi/gidilecek işareti konulmamış keşfet kayıtlarını gösterir.',
      },
    }),
    [actor]
  );

  const toggleInfoTip = (key: string) => {
    setActiveInfoTip((prev) => (prev === key ? null : key));
  };

  useEffect(() => {
    if (!activeInfoTip) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setActiveInfoTip(null);
    };
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target;
      if (!(target instanceof Element)) {
        setActiveInfoTip(null);
        return;
      }
      if (
        target.closest('[data-info-tip-panel="true"]') ||
        target.closest('[data-info-tip-trigger]')
      ) {
        return;
      }
      setActiveInfoTip(null);
    };
    window.addEventListener('keydown', onKeyDown);
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [activeInfoTip]);

  useEffect(() => {
    if (!mobileMenuOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileMenuOpen(false);
    };
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target;
      if (!(target instanceof Element)) {
        setMobileMenuOpen(false);
        return;
      }
      if (target.closest('[data-mobile-menu="true"]')) return;
      setMobileMenuOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [mobileMenuOpen]);

  useEffect(() => {
    setUserAvatarError(false);
  }, [user?.photoURL]);

  useEffect(() => {
    const hadRedirectPending = hasFreshGoogleRedirectPending();
    if (hadRedirectPending) {
      setGoogleRedirectPending(false);
    }

    let cancelled = false;
    void getRedirectResult(auth, browserPopupRedirectResolver)
      .then(async (res) => {
        if (cancelled) return;
        if (res?.user) {
          setUser(res.user);
          setAuthReady(true);
          setAuthRevision((r) => r + 1);
          setAuthModalOpen(false);
          setAuthError(null);
          if (res.user.emailVerified) {
            void refreshTursoBootstrap(true).catch(() => {});
          }
          setNotice('Google hesabınızla giriş yapıldı!');
          window.setTimeout(() => setNotice(null), 2600);
        } else if (hadRedirectPending) {
          try {
            await auth.authStateReady();
          } catch {
            // Proceed to check auth.currentUser
          }
          if (cancelled) return;
          if (!auth.currentUser) {
            setAuthError(
              'Tarayıcı çerez/depolama kısıtlaması nedeniyle Google yönlendirmesi tamamlanamadı. Açılır pencereye (popup) izin verip tekrar deneyin veya E-posta & Şifre ile giriş yapın.'
            );
          }
        }
      })
      .catch((err) => {
        if (!cancelled && err) {
          setAuthError(formatAuthErrorMessage(err));
        }
      })
      .finally(() => {
        if (!cancelled && hadRedirectPending) {
          setGoogleRedirectPending(false);
          setAuthLoadingStage((prev) => (prev === 'google-completing' ? 'idle' : prev));
        }
      });

    const unsub = onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
      setAuthRevision((r) => r + 1);
      if (nextUser) {
        setGoogleRedirectPending(false);
        setAuthLoadingStage('idle');
      }
    });
    return () => {
      cancelled = true;
      unsub();
    };
  }, []);

  useEffect(() => {
    if (authLoadingStage === 'idle') {
      setShowCancelAuthOverlay(false);
      return;
    }
    const cancelRevealTimer = window.setTimeout(() => {
      setShowCancelAuthOverlay(true);
    }, 3500);
    const hardTimeoutTimer = window.setTimeout(() => {
      setGoogleRedirectPending(false);
      setAuthLoadingStage('idle');
    }, 20000);
    return () => {
      window.clearTimeout(cancelRevealTimer);
      window.clearTimeout(hardTimeoutTimer);
    };
  }, [authLoadingStage]);

  const handleCheckVerification = useCallback(async (silent = false): Promise<boolean> => {
    const current = auth.currentUser;
    if (!current) return false;
    try {
      await current.reload();
      if (auth.currentUser?.emailVerified) {
        await auth.currentUser.getIdToken(true);
        setUser(auth.currentUser);
        setAuthRevision((r) => r + 1);
        setAuthModalOpen(false);
        setAuthError(null);
        setNotice('E-posta adresiniz doğrulandı! Ortak liste ve kişisel listeniz aktif.');
        window.setTimeout(() => setNotice(null), 3200);
        return true;
      }
      setAuthRevision((r) => r + 1);
      return false;
    } catch (err) {
      if (!silent) {
        throw new Error(formatAuthErrorMessage(err));
      }
      return false;
    }
  }, []);

  useEffect(() => {
    if (!unverifiedUser) return;
    const onCheckNow = () => {
      if (document.visibilityState === 'hidden') return;
      void handleCheckVerification(true);
    };
    window.addEventListener('focus', onCheckNow);
    document.addEventListener('visibilitychange', onCheckNow);
    return () => {
      window.removeEventListener('focus', onCheckNow);
      document.removeEventListener('visibilitychange', onCheckNow);
    };
  }, [unverifiedUser, handleCheckVerification]);

  const lastUidRef = useRef<string | null>(null);

  useEffect(() => {
    if (!authReady) {
      return;
    }

    const prevUid = lastUidRef.current;
    const currentUid = actor?.uid ?? null;
    const uidChanged = prevUid !== currentUid;
    lastUidRef.current = currentUid;

    if (uidChanged) {
      userReviewCacheRef.current.clear();
      setMyReviewedPlaceIds(new Set());
      setMyWishlistPlaceIds(new Set());
      setFavoritePlaceIds([]);
      setMyPlaceVisits({});
      if (prevUid !== null) {
        clearFirestoreReadCaches();
      }
    }

    setLoadingPlaces(true);
    setSyncError(null);

    const unsubPlaces = subscribeUserOrLocalPlaces(
      actor,
      (places) => {
        setAllPlaces(places);
        setLoadingPlaces(false);
      },
      (err) => {
        setLoadingPlaces(false);
        setSyncError(
          formatFriendlyFirestoreError(err, 'Veriler yüklenirken bir hata oluştu.')
        );
      }
    );

    if (!actor) {
      setListFilter('all');
      setMyWishlistPlaceIds(new Set());
      setFavoritePlaceIds([]);
      setMyPlaceVisits({});
      setActiveInfoTip((prev) =>
        prev === 'legend' || prev?.startsWith('tab:') ? null : prev
      );
    }

    const unsubFavorites = subscribeFavoritePlaceIds(
      actor,
      (ids) => {
        setFavoritePlaceIds(ids);
      },
      (err) => {
        setNotice(formatFriendlyFirestoreError(err, 'Favori listeniz yüklenemedi.'));
      }
    );

    const unsubWishlistIds = subscribeUserWishlistPlaceIds(actor, (ids) => {
      setMyWishlistPlaceIds(ids);
    });

    const unsubVisits = subscribePlaceVisits(actor, (visits) => {
      setMyPlaceVisits(visits);
    });

    if (actor) {
      void syncUserWishlistToShared(actor.uid, actor.authorName);
      void migrateLegacyHamburgerCategories(actor.uid);

      void listLocalIndexedDbPlaces()
        .then((localItems) => {
          setLocalLegacyCount(localItems.length);
        })
        .catch(() => {
          setLocalLegacyCount(0);
        });

      void countLegacyPersonalCloudPlaces(actor.uid)
        .then((count) => {
          setLegacyCloudCount(count);
        })
        .catch(() => {
          setLegacyCloudCount(0);
        });
    } else {
      setLocalLegacyCount(0);
      setLegacyCloudCount(0);
    }

    return () => {
      unsubPlaces();
      unsubFavorites();
      unsubWishlistIds();
      unsubVisits();
    };
  }, [authReady, actor]);

  useEffect(() => {
    if (!actor) {
      setMyReviewedPlaceIds(new Set());
      return;
    }

    let cancelled = false;
    void findUserReviewedPlaceIds(actor.uid, allPlaces, userReviewCacheRef.current, {
      fetchMissing: true,
    }).then((ids) => {
      if (!cancelled) {
        setMyReviewedPlaceIds(ids);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [actor, allPlaces]);

  const wishlistPlaceIdSet = myWishlistPlaceIds;
  const favoritePlaceIdSet = useMemo(() => new Set(favoritePlaceIds), [favoritePlaceIds]);

  const hasActiveVisitCooldown = useMemo(() => {
    const now = Date.now();
    return Object.values(myPlaceVisits).some(
      (entry) => entry && entry.lastVisitedAt > 0 && entry.lastVisitedAt + VISIT_COOLDOWN_MS > now
    );
  }, [myPlaceVisits]);

  useEffect(() => {
    if (!hasActiveVisitCooldown) return;
    setCooldownNowMs(Date.now());
    const interval = window.setInterval(() => {
      setCooldownNowMs(Date.now());
    }, 60000);
    return () => window.clearInterval(interval);
  }, [hasActiveVisitCooldown]);

  const liveDetailPlace = useMemo(() => {
    if (!detailPlace) return null;
    const detailIsWish = detailPlace.visitStatus === 'wishlist' && detailPlace.reviewCount === 0;
    return (
      allPlaces.find(
        (p) =>
          p.id === detailPlace.id &&
          (p.visitStatus === 'wishlist' && p.reviewCount === 0) === detailIsWish
      ) ||
      allPlaces.find((p) => p.id === detailPlace.id) ||
      null
    );
  }, [allPlaces, detailPlace]);

  const deepLinkHandledRef = useRef(false);

  useEffect(() => {
    if (deepLinkHandledRef.current || loadingPlaces || allPlaces.length === 0) return;
    const params = new URLSearchParams(window.location.search);
    const sharedPlaceId = params.get('place');
    if (!sharedPlaceId) {
      deepLinkHandledRef.current = true;
      return;
    }
    const matched = allPlaces.find((p) => p.id === sharedPlaceId);
    if (matched) {
      deepLinkHandledRef.current = true;
      setDetailPlace(matched);
    }
  }, [allPlaces, loadingPlaces]);

  useEffect(() => {
    const isPersonalView =
      listFilter === 'wishlist' ||
      listFilter === 'favorites' ||
      listFilter === 'mine';
    const isPrivateModalOpen = authModalOpen || showAddModal || editSuggestionsOpen;
    const sectionTitle =
      listFilter === 'wishlist'
        ? 'Gitmek İstediklerim'
        : listFilter === 'favorites'
          ? 'Favorilerim'
          : listFilter === 'mine'
            ? 'Eklediklerim'
            : listFilter === 'explore'
              ? 'Keşfet'
              : listFilter === 'visited'
                ? 'Gidilen Mekanlar'
                : undefined;

    applyPageSeo({
      place: liveDetailPlace,
      sectionTitle: liveDetailPlace ? undefined : sectionTitle,
      noIndex: isPersonalView || isPrivateModalOpen,
    });
  }, [liveDetailPlace, listFilter, authModalOpen, showAddModal, editSuggestionsOpen]);

  useEffect(() => {
    if (!authReady || !pendingSharePrefill) return;
    stripShareQueryParamsFromWindowUrl();
    setActiveSharePrefill(pendingSharePrefill);
    setPendingSharePrefill(null);
    setDetailPlace(null);
    if (!actor) {
      setPendingAddAfterAuth(true);
      setNotice(
        unverifiedUser
          ? 'Paylaşılan bağlantıyı mekân olarak eklemek için önce e-posta doğrulamasını tamamlayın.'
          : 'Paylaşılan bağlantıyı mekân olarak eklemek için giriş yapın veya kayıt olun.'
      );
      window.setTimeout(() => setNotice(null), 3500);
      openAuthModal(unverifiedUser ? 'login' : 'register');
      return;
    }
    setPendingAddAfterAuth(false);
    setShowAddModal(true);
  }, [authReady, pendingSharePrefill, actor, unverifiedUser]);

  useEffect(() => {
    if (!actor || !pendingAddAfterAuth) return;
    setPendingAddAfterAuth(false);
    setShowAddModal(true);
  }, [actor, pendingAddAfterAuth]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handlePopState = () => {
      const incoming = readSharedPayloadFromLocation(window.location.search);
      if (incoming) {
        setPendingSharePrefill(incoming);
      }
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  useEffect(() => {
    const hasOverlayOpen =
      showAddModal ||
      authModalOpen ||
      Boolean(liveDetailPlace) ||
      Boolean(pendingDeletePlace);
    if (!hasOverlayOpen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [showAddModal, authModalOpen, liveDetailPlace, pendingDeletePlace]);

  const handleCloseDetailPlace = () => {
    setDetailPlace(null);
    setDetailDraftOptions(null);
    if (typeof window !== 'undefined' && window.location.search.includes('place=')) {
      const url = new URL(window.location.href);
      url.searchParams.delete('place');
      window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
    }
  };

  const handleConfirmDeletePlace = async () => {
    if (!pendingDeletePlace || deletingPlace) return;
    setDeletingPlace(true);
    setDeletePlaceError(null);
    try {
      await removePlace(actor, pendingDeletePlace.placeId, pendingDeletePlace.isWishlist);
      const deletedName = pendingDeletePlace.name;
      setPendingDeletePlace(null);
      setNotice(`${deletedName} listeden silindi.`);
      window.setTimeout(() => setNotice(null), 2600);
    } catch (err) {
      setDeletePlaceError(formatFriendlyFirestoreError(err, 'Mekan silinemedi.'));
    } finally {
      setDeletingPlace(false);
    }
  };

  const handleSharePlace = async (sourcePlace: PlaceItem) => {
    const result = await sharePlaceDetails(sourcePlace);
    if (result === 'copied') {
      setNotice(`${sourcePlace.name} bilgileri panoya kopyalandı.`);
      window.setTimeout(() => setNotice(null), 2600);
    } else if (result === 'unsupported') {
      setNotice('Bu tarayıcıda paylaşım desteklenmiyor.');
      window.setTimeout(() => setNotice(null), 3000);
    }
  };

  const openAuthModal = (mode: AuthModalMode = 'login') => {
    setAuthError(null);
    setAuthModalMode(mode);
    setAuthModalOpen(true);
    prewarmAuthPopupResolver(auth, browserPopupRedirectResolver);
  };

  const requestAddPlace = () => {
    if (!actor) {
      setPendingAddAfterAuth(true);
      setNotice(
        unverifiedUser
          ? 'Mekân eklemek için önce e-posta doğrulamasını tamamlayın.'
          : 'Mekân eklemek için giriş yapın veya kayıt olun.'
      );
      window.setTimeout(() => setNotice(null), 3200);
      openAuthModal(unverifiedUser ? 'login' : 'register');
      return;
    }
    setShowAddModal(true);
  };

  const handleTogglePlaceWishlist = async (sourcePlace: PlaceItem) => {
    if (!actor) {
      setNotice(
        unverifiedUser
          ? 'Gitmek İstiyorum listenize eklemek için önce e-posta doğrulamasını tamamlayın.'
          : 'Gitmek İstiyorum listenize eklemek için giriş yapın.'
      );
      window.setTimeout(() => setNotice(null), 3200);
      openAuthModal('login');
      return;
    }
    if (inFlightWishlistIdsRef.current.has(sourcePlace.id)) return;
    inFlightWishlistIdsRef.current.add(sourcePlace.id);

    const currentlyInWishlist = wishlistPlaceIdSet.has(sourcePlace.id);
    const nextInWishlist = !currentlyInWishlist;
    const prevWishlistSnapshot = new Set(wishlistPlaceIdSet);

    setMyWishlistPlaceIds((prev) => {
      const next = new Set(prev);
      if (nextInWishlist) next.add(sourcePlace.id);
      else next.delete(sourcePlace.id);
      return next;
    });
    setNotice(
      nextInWishlist
        ? `${sourcePlace.name} Gitmek İstiyorum listenize eklendi.`
        : `${sourcePlace.name} Gitmek İstiyorum listenizden çıkarıldı.`
    );
    window.setTimeout(() => setNotice(null), 2600);

    try {
      await toggleExistingPlaceWishlist(actor, sourcePlace, nextInWishlist);
    } catch (err) {
      setMyWishlistPlaceIds(prevWishlistSnapshot);
      setNotice(
        formatFriendlyFirestoreError(err, 'Gitmek İstiyorum listesi güncellenemedi.')
      );
      window.setTimeout(() => setNotice(null), 4000);
    } finally {
      inFlightWishlistIdsRef.current.delete(sourcePlace.id);
    }
  };

  const handleToggleFavoritePlace = async (targetPlace: PlaceItem) => {
    if (!actor) {
      setNotice(
        unverifiedUser
          ? 'Favorilerinize eklemek için önce e-posta doğrulamasını tamamlayın.'
          : 'Favorilerinize eklemek için giriş yapın.'
      );
      window.setTimeout(() => setNotice(null), 3200);
      openAuthModal('login');
      return;
    }
    if (inFlightFavoriteIdsRef.current.has(targetPlace.id)) return;
    inFlightFavoriteIdsRef.current.add(targetPlace.id);

    const currentlyFavorited = favoritePlaceIdSet.has(targetPlace.id);
    const targetFavorited = !currentlyFavorited;
    const prevFavIds = favoritePlaceIds;

    setFavoritePlaceIds((prev) =>
      targetFavorited
        ? Array.from(new Set([...prev, targetPlace.id]))
        : prev.filter((id) => id !== targetPlace.id)
    );
    setNotice(
      targetFavorited
        ? `${targetPlace.name} Favorilerim listenize eklendi!`
        : `${targetPlace.name} Favorilerim listenizden çıkarıldı.`
    );
    window.setTimeout(() => setNotice(null), 2400);

    try {
      const result = await toggleFavoritePlace(actor, targetPlace, targetFavorited);
      setFavoritePlaceIds(result.favoriteIds);
    } catch (err) {
      setFavoritePlaceIds(prevFavIds);
      setNotice(formatFriendlyFirestoreError(err, 'Favori durumu güncellenemedi.'));
      window.setTimeout(() => setNotice(null), 3500);
    } finally {
      inFlightFavoriteIdsRef.current.delete(targetPlace.id);
    }
  };

  const handleIncrementPlaceVisit = async (targetPlace: PlaceItem) => {
    if (!actor) {
      setNotice(
        unverifiedUser
          ? 'Gidilme sayısını artırmak için önce e-posta doğrulamasını tamamlayın.'
          : 'Gidilme sayısını artırmak için giriş yapın.'
      );
      window.setTimeout(() => setNotice(null), 3200);
      openAuthModal('login');
      return;
    }
    if (inFlightVisitIdsRef.current.has(targetPlace.id)) return;

    const now = Date.now();
    const prevEntry = myPlaceVisits[targetPlace.id];
    if (prevEntry && prevEntry.lastVisitedAt > 0) {
      const remainingMs = prevEntry.lastVisitedAt + VISIT_COOLDOWN_MS - now;
      if (remainingMs > 0) {
        setCooldownNowMs(now);
        setNotice(
          `Gidilme sayacı ${formatVisitCooldownRemaining(remainingMs)} sonra tekrar artırılabilir.`
        );
        window.setTimeout(() => setNotice(null), 3200);
        return;
      }
    }

    inFlightVisitIdsRef.current.add(targetPlace.id);
    const prevCount = Math.max(1, prevEntry?.count ?? 1);
    setCooldownNowMs(now);
    setMyPlaceVisits((prev) => ({
      ...prev,
      [targetPlace.id]: {
        count: prevCount + 1,
        lastVisitedAt: now,
      },
    }));

    try {
      const res = await incrementPlaceVisitCount(actor, targetPlace.id);
      setCooldownNowMs(Date.now());
      if (!res.ok) {
        setMyPlaceVisits((prev) => ({
          ...prev,
          [targetPlace.id]: {
            count: res.count,
            lastVisitedAt: res.lastVisitedAt,
          },
        }));
        setNotice(res.error);
        window.setTimeout(() => setNotice(null), 3200);
        return;
      }
      setMyPlaceVisits((prev) => ({
        ...prev,
        [targetPlace.id]: {
          count: res.count,
          lastVisitedAt: res.lastVisitedAt,
        },
      }));
      setNotice(
        `${targetPlace.name} gidilme sayınız ${res.count} olarak güncellendi. (3 saat sonra tekrar artırılabilir)`
      );
      window.setTimeout(() => setNotice(null), 2800);
    } catch (err) {
      setMyPlaceVisits((prev) => {
        const next = { ...prev };
        if (prevEntry) {
          next[targetPlace.id] = prevEntry;
        } else {
          delete next[targetPlace.id];
        }
        return next;
      });
      setNotice(formatFriendlyFirestoreError(err, 'Gidilme sayısı güncellenemedi.'));
      window.setTimeout(() => setNotice(null), 3500);
    } finally {
      inFlightVisitIdsRef.current.delete(targetPlace.id);
    }
  };

  const resolveAndStoreUserArea = async (lat: number, lng: number): Promise<string> => {
    const area = await reverseGeocodeArea(lat, lng);
    if (area) {
      setDetectedUserArea(area);
      return area;
    }
    return '';
  };

  const handleToggleNearMe = () => {
    if (userCoords && !bestInAreaActive) {
      setUserCoords(null);
      setDetectedUserArea(null);
      if (sortField === 'distance') {
        setSortField('date');
        setSortDir('desc');
      }
      return;
    }

    if (userCoords && bestInAreaActive) {
      setBestInAreaActive(false);
      setSortField('distance');
      setSortDir('asc');
      return;
    }

    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setNotice('Tarayıcınız konum servisini desteklemiyor; arama kutusuna semt/ilçe yazabilirsiniz.');
      window.setTimeout(() => setNotice(null), 3500);
      return;
    }

    setLocatingUser(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const { latitude, longitude } = pos.coords;
        setUserCoords({ lat: latitude, lng: longitude });
        setBestInAreaActive(false);
        setSortField('distance');
        setSortDir('asc');
        setLocatingUser(false);
        void resolveAndStoreUserArea(latitude, longitude);
        setNotice('Konumunuz alındı; koordinatlı mekanlar yakınlığa göre sıralandı.');
        window.setTimeout(() => setNotice(null), 3000);
      },
      () => {
        setLocatingUser(false);
        setNotice('Konum izni alınamadı. Arama kutusuna veya Bölge filtresine semt/ilçe yazabilirsiniz.');
        window.setTimeout(() => setNotice(null), 3500);
      },
      { enableHighAccuracy: false, timeout: 8000, maximumAge: 60000 }
    );
  };

  const handleToggleBestInArea = () => {
    if (bestInAreaActive) {
      setBestInAreaActive(false);
      if (sortField === 'rating') {
        setSortField(userCoords ? 'distance' : 'date');
        setSortDir(userCoords ? 'asc' : 'desc');
      }
      return;
    }

    const activateWithCoords = async (lat: number, lng: number) => {
      setBestInAreaActive(true);
      setSortField('rating');
      setSortDir('desc');
      if (listFilter === 'wishlist') {
        setListFilter('all');
      }
      const resolvedArea = detectedUserArea || (await resolveAndStoreUserArea(lat, lng));
      setNotice(
        resolvedArea
          ? `${resolvedArea} bölgesindeki en yüksek yıldızlı mekanlar gösteriliyor.`
          : 'Konumunuzdaki en yüksek yıldızlı mekanlar gösteriliyor.'
      );
      window.setTimeout(() => setNotice(null), 3200);
    };

    if (userCoords) {
      void activateWithCoords(userCoords.lat, userCoords.lng);
      return;
    }

    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setBestInAreaActive(true);
      setSortField('rating');
      setSortDir('desc');
      if (listFilter === 'wishlist') setListFilter('all');
      setNotice('Konum servisi kullanılamıyor; mevcut görünümdeki en yüksek puanlı yerler sıralandı.');
      window.setTimeout(() => setNotice(null), 3500);
      return;
    }

    setLocatingBestInArea(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const { latitude, longitude } = pos.coords;
        setUserCoords({ lat: latitude, lng: longitude });
        setLocatingBestInArea(false);
        void activateWithCoords(latitude, longitude);
      },
      () => {
        setLocatingBestInArea(false);
        setBestInAreaActive(true);
        setSortField('rating');
        setSortDir('desc');
        if (listFilter === 'wishlist') setListFilter('all');
        setNotice(
          'Konum izni alınamadı; Bölge seçerek veya listedeki en yüksek yıldızlı yerlerden devam edebilirsiniz.'
        );
        window.setTimeout(() => setNotice(null), 3500);
      },
      { enableHighAccuracy: false, timeout: 8000, maximumAge: 60000 }
    );
  };

  const handleGoogleCredentialSignIn = async (idToken: string): Promise<void> => {
    setSigningIn(true);
    setAuthLoadingStage('google-completing');
    setAuthError(null);
    try {
      const credential = GoogleAuthProvider.credential(idToken);
      const cred = await signInWithCredential(auth, credential);
      setGoogleRedirectPending(false);
      setUser(cred.user);
      setAuthReady(true);
      setAuthRevision((r) => r + 1);
      setAuthModalOpen(false);
      if (cred.user.emailVerified) {
        void refreshTursoBootstrap(true).catch(() => {});
      }
      setNotice('Google hesabınızla giriş yapıldı!');
      window.setTimeout(() => setNotice(null), 2600);
    } catch (err) {
      const friendly = formatAuthErrorMessage(err);
      setAuthError(friendly);
      throw new Error(friendly);
    } finally {
      setSigningIn(false);
      setAuthLoadingStage('idle');
    }
  };

  const handleGoogleSignIn = async (): Promise<boolean> => {
    if (isInAppBrowser()) {
      setAuthError(
        'Google, uygulama içi tarayıcılardan (WhatsApp/Instagram vb.) girişe izin vermiyor. Sağ alttan/üstten Safari veya Chrome ile açın ya da E-posta & Şifre yöntemini kullanın.'
      );
      return false;
    }

    setGoogleRedirectPending(false);
    setSigningIn(true);
    setAuthError(null);
    let transitioningToRedirect = false;
    try {
      const cred = await signInWithPopup(auth, googleProvider, browserPopupRedirectResolver);
      setGoogleRedirectPending(false);
      setUser(cred.user);
      setAuthReady(true);
      setAuthRevision((r) => r + 1);
      setAuthModalOpen(false);
      if (cred.user.emailVerified) {
        void refreshTursoBootstrap(true).catch(() => {});
      }
      setNotice('Google hesabınızla giriş yapıldı!');
      window.setTimeout(() => setNotice(null), 2600);
      return true;
    } catch (err) {
      const code = (err as { code?: string } | null)?.code || '';
      const insideIframe = (() => {
        try {
          return window.self !== window.top;
        } catch {
          return true;
        }
      })();
      if (
        !insideIframe &&
        isSameOriginAuthActive() &&
        (code === 'auth/popup-blocked' ||
          code === 'auth/operation-not-supported-in-this-environment')
      ) {
        try {
          transitioningToRedirect = true;
          setGoogleRedirectPending(true);
          setAuthLoadingStage('google-redirecting');
          await signInWithRedirect(auth, googleProvider, browserPopupRedirectResolver);
          return true;
        } catch (redirectErr) {
          transitioningToRedirect = false;
          setGoogleRedirectPending(false);
          setAuthLoadingStage('idle');
          setAuthError(formatAuthErrorMessage(redirectErr));
          return false;
        }
      } else {
        setAuthError(formatAuthErrorMessage(err));
        return false;
      }
    } finally {
      setSigningIn(false);
      if (!transitioningToRedirect) {
        setAuthLoadingStage('idle');
      }
    }
  };

  const handleEmailLogin = async (email: string, password: string): Promise<void> => {
    setAuthError(null);
    try {
      const cred = await signInWithEmailAndPassword(auth, email, password);
      setUser(cred.user);
      setAuthReady(true);
      setAuthRevision((r) => r + 1);
      if (cred.user.emailVerified) {
        setAuthModalOpen(false);
        void refreshTursoBootstrap(true).catch(() => {});
        setNotice('Giriş yapıldı! Hoş geldiniz.');
        window.setTimeout(() => setNotice(null), 2600);
      }
    } catch (err) {
      throw new Error(formatAuthErrorMessage(err));
    }
  };

  const handleEmailRegister = async (
    displayName: string,
    email: string,
    password: string
  ): Promise<void> => {
    setAuthError(null);
    try {
      const cred = await createUserWithEmailAndPassword(auth, email, password);
      const cleanName = displayName.trim().slice(0, 60);
      if (cleanName) {
        try {
          await updateProfile(cred.user, { displayName: cleanName });
        } catch {
          // Display name update is non-blocking
        }
      }
      await sendEmailVerification(cred.user);
      try {
        await cred.user.reload();
      } catch {
        // Non-blocking
      }
      setUser(auth.currentUser ?? cred.user);
      setAuthRevision((r) => r + 1);
    } catch (err) {
      throw new Error(formatAuthErrorMessage(err));
    }
  };

  const handlePasswordReset = async (email: string): Promise<void> => {
    setAuthError(null);
    try {
      await sendPasswordResetEmail(auth, email);
    } catch (err) {
      throw new Error(formatAuthErrorMessage(err));
    }
  };

  const handleResendVerification = async (): Promise<void> => {
    const current = auth.currentUser;
    if (!current) {
      throw new Error('Oturum bulunamadı. Lütfen tekrar giriş yapın.');
    }
    try {
      await sendEmailVerification(current);
    } catch (err) {
      throw new Error(formatAuthErrorMessage(err));
    }
  };

  const handleSignOut = async () => {
    clearFirestoreReadCaches();
    await signOut(auth);
    setDetailPlace(null);
    setAuthError(null);
    setAuthRevision((r) => r + 1);
  };

  const handleMigrateToShared = async () => {
    if (!actor?.isAdmin) {
      setNotice('Bu işlem için yönetici (admin) yetkisi gerekiyor.');
      window.setTimeout(() => setNotice(null), 3000);
      return;
    }
    setMigratingLegacy(true);
    try {
      let totalMoved = 0;

      if (localLegacyCount > 0) {
        const localPayload = await exportLocalBackup();
        const importedLocal = await importBackupToTurso(JSON.stringify(localPayload));
        await clearLegacyLocalDatabase();
        setLocalLegacyCount(0);
        totalMoved += importedLocal;
      }

      if (legacyCloudCount > 0) {
        const migratedCloud = await migrateLegacyPersonalCloudToShared(
          actor.uid,
          actor.authorName
        );
        setLegacyCloudCount(0);
        totalMoved += migratedCloud;
      }

      setNotice(`${totalMoved} kayıt ortak listeye aktarıldı.`);
      window.setTimeout(() => setNotice(null), 3500);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Eski kayıtlar aktarılamadı.');
    } finally {
      setMigratingLegacy(false);
    }
  };

  const handleSort = (field: SortField) => {
    if (sortField === field) {
      setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortField(field);
      setSortDir(
        field === 'rating' ||
          field === 'price' ||
          field === 'date' ||
          field === 'mostFavorited'
          ? 'desc'
          : 'asc'
      );
    }
  };

  const totalCatalogCount = allPlaces.length;

  const personalWishlistCount = useMemo(() => {
    if (!actor) return 0;
    return allPlaces.filter((p) => myWishlistPlaceIds.has(p.id)).length;
  }, [allPlaces, actor, myWishlistPlaceIds]);

  const mineVisitedCount = useMemo(() => {
    if (!actor) return 0;
    return allPlaces.filter((p) => {
      if (isUnreviewedPlace(p)) return false;
      return p.ownerId === actor.uid || myReviewedPlaceIds.has(p.id);
    }).length;
  }, [allPlaces, actor, myReviewedPlaceIds]);

  const myFavoritesCount = useMemo(() => {
    if (!actor) return 0;
    return allPlaces.filter((p) => {
      if (isUnreviewedPlace(p)) return false;
      return favoritePlaceIdSet.has(p.id);
    }).length;
  }, [allPlaces, actor, favoritePlaceIdSet]);

  const exploreCount = useMemo(() => {
    if (!actor) return totalCatalogCount;
    return allPlaces.filter((p) => {
      if (p.visitStatus === 'catalog' && p.reviewCount === 0) {
        return !myWishlistPlaceIds.has(p.id);
      }
      if (p.visitStatus === 'wishlist' && p.reviewCount === 0) {
        return false;
      }
      return p.ownerId !== actor.uid && !myReviewedPlaceIds.has(p.id);
    }).length;
  }, [allPlaces, actor, myReviewedPlaceIds, myWishlistPlaceIds, totalCatalogCount]);

  const myCreatedCount = useMemo(() => {
    if (!actor) return 0;
    return allPlaces.filter((p) => p.ownerId === actor.uid).length;
  }, [allPlaces, actor]);

  useEffect(() => {
    if (loadingPlaces) return;
    if (listFilter === 'mine' && (!actor || myCreatedCount === 0)) {
      setListFilter('all');
    }
  }, [actor, listFilter, loadingPlaces, myCreatedCount]);

  const statusScopedPlaces = useMemo(() => {
    return allPlaces.filter((p) => {
      const isCatalogOnly = p.visitStatus === 'catalog' && p.reviewCount === 0;
      const isWishOnly = p.visitStatus === 'wishlist' && p.reviewCount === 0;
      const isUnreviewed = isCatalogOnly || isWishOnly;

      if (!actor) {
        return true;
      }

      switch (listFilter) {
        case 'all':
          return true;
        case 'wishlist':
          return myWishlistPlaceIds.has(p.id);
        case 'visited':
          return !isUnreviewed && (p.ownerId === actor.uid || myReviewedPlaceIds.has(p.id));
        case 'favorites':
          return !isUnreviewed && favoritePlaceIdSet.has(p.id);
        case 'explore':
          if (isCatalogOnly) return !myWishlistPlaceIds.has(p.id);
          if (isWishOnly) return false;
          return p.ownerId !== actor.uid && !myReviewedPlaceIds.has(p.id);
        case 'mine':
          return p.ownerId === actor.uid;
        default:
          return true;
      }
    });
  }, [
    allPlaces,
    listFilter,
    actor,
    myReviewedPlaceIds,
    myWishlistPlaceIds,
    favoritePlaceIdSet,
  ]);

  const knownRegions = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of allPlaces) {
      const area = (p.locationArea || '').trim();
      if (!area) continue;
      const key = normalizeTurkishSearchText(area);
      if (!map.has(key)) map.set(key, area);
    }
    return Array.from(map.values()).sort((a, b) => a.localeCompare(b, 'tr'));
  }, [allPlaces]);

  const productFilterOptions = useMemo(() => {
    const counts = new Map<string, { label: string; count: number }>();

    for (const preset of PRODUCT_TYPE_PRESETS) {
      counts.set(normalizeTurkishSearchText(preset), { label: preset, count: 0 });
    }

    for (const p of statusScopedPlaces) {
      if (regionFilter !== 'all') {
        const areaKey = normalizeTurkishSearchText(p.locationArea || '');
        if (!areaKey.includes(regionFilter)) continue;
      }
      for (const tag of p.cuisineTypes) {
        const clean = tag.trim();
        if (!clean) continue;
        const key = normalizeTurkishSearchText(clean);
        const existing = counts.get(key);
        if (existing) {
          existing.count += 1;
        } else {
          counts.set(key, { label: clean, count: 1 });
        }
      }
    }

    return Array.from(counts.entries())
      .map(([key, info]) => ({ key, ...info }))
      .sort((a, b) => {
        if (b.count > 0 && a.count === 0) return 1;
        if (a.count > 0 && b.count === 0) return -1;
        if (b.count !== a.count) return b.count - a.count;
        return a.label.localeCompare(b.label, 'tr');
      });
  }, [statusScopedPlaces, regionFilter]);

  const visibleWebProductPills = useMemo(() => {
    const MAX_COLLAPSED_PILLS = 8;
    if (showAllProductPills || productFilterOptions.length <= MAX_COLLAPSED_PILLS) {
      return productFilterOptions;
    }
    const base = productFilterOptions.slice(0, MAX_COLLAPSED_PILLS);
    if (productFilter !== 'all' && !base.some((o) => o.key === productFilter)) {
      const selected = productFilterOptions.find((o) => o.key === productFilter);
      if (selected) {
        return [...base.slice(0, MAX_COLLAPSED_PILLS - 1), selected];
      }
    }
    return base;
  }, [productFilterOptions, showAllProductPills, productFilter]);

  const hiddenProductPillsCount = Math.max(
    0,
    productFilterOptions.length - visibleWebProductPills.length
  );

  const activeMobileFilterCount =
    (productFilter !== 'all' ? 1 : 0) +
    (regionFilter !== 'all' ? 1 : 0) +
    (instagramOnly ? 1 : 0);

  const sortOptions = useMemo(
    () =>
      [
        ...(userCoords ? ([['distance', 'Mesafe']] as const) : []),
        ['date', 'Tarih'],
        ['rating', 'Lokanta Puanı'],
        ['price', 'Fiyat Puanı'],
        ['mostFavorited', 'En Çok Favorilenenler'],
        ['name', 'Mekan Adı'],
        ['product', 'Ürün Çeşidi'],
        ['location', 'Bölge'],
      ] as const,
    [userCoords]
  );

  const regionFilterOptions = useMemo(() => {
    const counts = new Map<string, { label: string; count: number }>();

    for (const p of statusScopedPlaces) {
      if (productFilter !== 'all') {
        const hasProduct = p.cuisineTypes.some(
          (t) => normalizeTurkishSearchText(t) === productFilter
        );
        if (!hasProduct) continue;
      }
      const area = (p.locationArea || '').trim();
      if (!area) continue;
      const key = normalizeTurkishSearchText(area);
      const existing = counts.get(key);
      if (existing) {
        existing.count += 1;
      } else {
        counts.set(key, { label: area, count: 1 });
      }
    }

    return Array.from(counts.entries())
      .map(([key, info]) => ({ key, ...info }))
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, 'tr'));
  }, [statusScopedPlaces, productFilter]);

  // Bidirectional intelligence: detect active product or region from explicit filter OR search query
  const inferredSearchProduct = useMemo(() => {
    if (productFilter !== 'all') {
      return productFilterOptions.find((o) => o.key === productFilter) || null;
    }
    const qNorm = normalizeTurkishSearchText(searchText);
    if (!qNorm || qNorm.length < 3) return null;
    const matched = productFilterOptions.find(
      (o) => o.key === qNorm || (o.key.includes(qNorm) && qNorm.length >= 4)
    );
    return matched || null;
  }, [productFilter, productFilterOptions, searchText]);

  const inferredSearchRegion = useMemo(() => {
    if (regionFilter !== 'all') {
      return regionFilterOptions.find((o) => o.key === regionFilter) || null;
    }
    const qNorm = normalizeTurkishSearchText(searchText);
    if (!qNorm || qNorm.length < 3) return null;
    const matched = regionFilterOptions.find(
      (o) => o.key === qNorm || o.key.includes(qNorm)
    );
    return matched || null;
  }, [regionFilter, regionFilterOptions, searchText]);

  const regionsForActiveProduct = useMemo(() => {
    if (!inferredSearchProduct) return [];
    const targetKey = inferredSearchProduct.key;
    const map = new Map<string, { key: string; label: string; count: number }>();

    for (const p of statusScopedPlaces) {
      const matchesProd = p.cuisineTypes.some(
        (t) => normalizeTurkishSearchText(t) === targetKey
      );
      if (!matchesProd) continue;
      const area = (p.locationArea || '').trim();
      if (!area) continue;
      const key = normalizeTurkishSearchText(area);
      const existing = map.get(key);
      if (existing) {
        existing.count += 1;
      } else {
        map.set(key, { key, label: area, count: 1 });
      }
    }
    return Array.from(map.values()).sort(
      (a, b) => b.count - a.count || a.label.localeCompare(b.label, 'tr')
    );
  }, [inferredSearchProduct, statusScopedPlaces]);

  const productsInActiveRegion = useMemo(() => {
    if (!inferredSearchRegion) return [];
    const targetRegionKey = inferredSearchRegion.key;
    const map = new Map<string, { key: string; label: string; count: number }>();

    for (const p of statusScopedPlaces) {
      const areaKey = normalizeTurkishSearchText(p.locationArea || '');
      if (!areaKey.includes(targetRegionKey)) continue;
      for (const tag of p.cuisineTypes) {
        const clean = tag.trim();
        if (!clean) continue;
        const key = normalizeTurkishSearchText(clean);
        const existing = map.get(key);
        if (existing) {
          existing.count += 1;
        } else {
          map.set(key, { key, label: clean, count: 1 });
        }
      }
    }
    return Array.from(map.values()).sort(
      (a, b) => b.count - a.count || a.label.localeCompare(b.label, 'tr')
    );
  }, [inferredSearchRegion, statusScopedPlaces]);

  const effectiveDetectedArea = useMemo(() => {
    if (detectedUserArea && detectedUserArea.trim()) return detectedUserArea.trim();
    if (!userCoords) return null;

    let nearestArea = '';
    let nearestDist = Infinity;
    for (const p of allPlaces) {
      if (p.lat === null || p.lng === null || !p.locationArea.trim()) continue;
      const dist = haversineDistanceKm(userCoords.lat, userCoords.lng, p.lat, p.lng);
      if (dist <= 12 && dist < nearestDist) {
        nearestDist = dist;
        nearestArea = p.locationArea.split(',')[0]?.trim() || p.locationArea.trim();
      }
    }
    return nearestArea || null;
  }, [detectedUserArea, userCoords, allPlaces]);

  const instagramCount = useMemo(
    () => statusScopedPlaces.filter((p) => placeHasInstagramLink(p)).length,
    [statusScopedPlaces]
  );

  const bestInAreaResult = useMemo(() => {
    const filtered = statusScopedPlaces.filter((p) => {
      if (instagramOnly && !placeHasInstagramLink(p)) {
        return false;
      }
      if (productFilter !== 'all') {
        const hasProduct = p.cuisineTypes.some(
          (t) => normalizeTurkishSearchText(t) === productFilter
        );
        if (!hasProduct) return false;
      }
      if (regionFilter !== 'all') {
        const areaKey = normalizeTurkishSearchText(p.locationArea || '');
        if (!areaKey.includes(regionFilter)) return false;
      }
      return matchesMultiWordQuery(
        [
          p.name,
          p.locationArea,
          p.cuisineType,
          ...p.cuisineTypes,
          p.latestComment,
          p.authorName,
          getCategoryLabel(p.category),
          p.mapsUrl,
          p.promoUrl,
          ...(p.promoLinks || []).map((l) => l.url),
        ],
        searchText
      );
    });

    const withDistance = filtered.map((place) => ({
      place,
      distanceKm:
        userCoords && place.lat !== null && place.lng !== null
          ? haversineDistanceKm(userCoords.lat, userCoords.lng, place.lat, place.lng)
          : null,
    }));

    let workingList = withDistance;
    let usedAreaScope = false;
    let usedGlobalFallback = false;

    if (bestInAreaActive && regionFilter === 'all' && userCoords) {
      const inRegion = withDistance.filter(
        (item) =>
          (item.distanceKm !== null && item.distanceKm <= 12) ||
          matchesDetectedArea(item.place.locationArea, effectiveDetectedArea)
      );
      if (inRegion.length > 0) {
        workingList = inRegion;
        usedAreaScope = true;
      } else {
        usedGlobalFallback = true;
      }
    }

    const factor = sortDir === 'asc' ? 1 : -1;
    const sorted = [...workingList].sort((aWrap, bWrap) => {
      const a = aWrap.place;
      const b = bWrap.place;
      switch (sortField) {
        case 'distance': {
          if (aWrap.distanceKm !== null && bWrap.distanceKm !== null) {
            return (aWrap.distanceKm - bWrap.distanceKm) * factor;
          }
          if (aWrap.distanceKm !== null) return -1;
          if (bWrap.distanceKm !== null) return 1;
          return a.name.localeCompare(b.name, 'tr');
        }
        case 'name':
          return a.name.localeCompare(b.name, 'tr') * factor;
        case 'product': {
          const prodA = a.cuisineType || getCategoryLabel(a.category);
          const prodB = b.cuisineType || getCategoryLabel(b.category);
          return (prodA.localeCompare(prodB, 'tr') || a.name.localeCompare(b.name, 'tr')) * factor;
        }
        case 'rating': {
          const ratingDiff = a.avgRating - b.avgRating;
          if (ratingDiff !== 0) return ratingDiff * factor;
          const reviewDiff = a.reviewCount - b.reviewCount;
          if (reviewDiff !== 0) return reviewDiff * factor;
          if (aWrap.distanceKm !== null && bWrap.distanceKm !== null) {
            return aWrap.distanceKm - bWrap.distanceKm;
          }
          return a.name.localeCompare(b.name, 'tr');
        }
        case 'price': {
          const priceA = a.avgPriceRating ?? 0;
          const priceB = b.avgPriceRating ?? 0;
          if (priceA > 0 && priceB <= 0) return -1;
          if (priceB > 0 && priceA <= 0) return 1;
          if (priceA !== priceB) return (priceA - priceB) * factor;
          if (b.avgRating !== a.avgRating) return b.avgRating - a.avgRating;
          return a.name.localeCompare(b.name, 'tr');
        }
        case 'mostFavorited': {
          const favA = a.favoriteCount ?? 0;
          const favB = b.favoriteCount ?? 0;
          if (favA !== favB) return (favA - favB) * factor;
          if (b.avgRating !== a.avgRating) return b.avgRating - a.avgRating;
          return a.name.localeCompare(b.name, 'tr');
        }
        case 'location': {
          const locA = a.locationArea || a.mapsUrl || '';
          const locB = b.locationArea || b.mapsUrl || '';
          return locA.localeCompare(locB, 'tr') * factor;
        }
        case 'comment':
          return (a.latestComment || '').localeCompare(b.latestComment || '', 'tr') * factor;
        case 'date':
        default: {
          const createdDiff = (a.createdAt || a.updatedAt) - (b.createdAt || b.updatedAt);
          if (createdDiff !== 0) return createdDiff * factor;
          return (a.updatedAt - b.updatedAt) * factor;
        }
      }
    });

    return {
      items: sorted,
      usedAreaScope,
      usedGlobalFallback,
    };
  }, [
    statusScopedPlaces,
    instagramOnly,
    productFilter,
    regionFilter,
    searchText,
    sortField,
    sortDir,
    userCoords,
    bestInAreaActive,
    effectiveDetectedArea,
  ]);

  const sortedAndFilteredPlaces = bestInAreaResult.items;

  const filterTransitionKey = `${listFilter}|${productFilter}|${regionFilter}|${
    instagramOnly ? 'ig1' : 'ig0'
  }|${bestInAreaActive ? 'best1' : 'best0'}|${userCoords ? 'loc1' : 'loc0'}|${sortField}|${sortDir}|${listDensity}`;

  const visiblePlaces = useMemo(
    () => sortedAndFilteredPlaces.slice(0, visiblePlaceCount),
    [sortedAndFilteredPlaces, visiblePlaceCount]
  );
  const remainingPlacesCount = Math.max(0, sortedAndFilteredPlaces.length - visiblePlaces.length);

  // Reset visible batch whenever active filters, search query, sort order, or density changes
  useEffect(() => {
    setVisiblePlaceCount(INITIAL_VISIBLE_PLACES);
  }, [filterTransitionKey, searchText]);

  // Sequentially append next batch when the bottom sentinel approaches the viewport
  useEffect(() => {
    if (viewMode === 'map' || remainingPlacesCount <= 0) return;
    const sentinel = loadMoreSentinelRef.current;
    if (!sentinel || typeof IntersectionObserver === 'undefined') return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisiblePlaceCount((prev) =>
            Math.min(sortedAndFilteredPlaces.length, prev + PLACE_LOAD_STEP)
          );
        }
      },
      { rootMargin: '420px 0px', threshold: 0 }
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [viewMode, remainingPlacesCount, sortedAndFilteredPlaces.length, visiblePlaceCount]);

  const handleExport = async () => {
    if (!actor?.isAdmin) {
      setNotice('Yedek indirme işlemi yalnızca yöneticiler içindir.');
      window.setTimeout(() => setNotice(null), 3000);
      return;
    }
    try {
      const payload = await exportBackup(actor);
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `gurme-log-yedek-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      setNotice('Yedek dosyası indirildi.');
      window.setTimeout(() => setNotice(null), 2500);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Yedek indirilemedi.');
      window.setTimeout(() => setNotice(null), 3500);
    }
  };

  const handleImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!actor) {
      if (fileInputRef.current) fileInputRef.current.value = '';
      setNotice(
        unverifiedUser
          ? 'Yedek yüklemek için önce e-posta doğrulamasını tamamlayın.'
          : 'Yedek yüklemek için giriş yapın veya kayıt olun.'
      );
      window.setTimeout(() => setNotice(null), 3200);
      openAuthModal(unverifiedUser ? 'login' : 'register');
      return;
    }
    if (!actor.isAdmin) {
      if (fileInputRef.current) fileInputRef.current.value = '';
      setNotice('Yedek yükleme işlemi yalnızca yöneticiler içindir.');
      window.setTimeout(() => setNotice(null), 3000);
      return;
    }
    try {
      const text = await file.text();
      const count = await importBackup(actor, text);
      setNotice(`${count} mekan listenize eklendi.`);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Yedek okunamadı.');
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
      window.setTimeout(() => setNotice(null), 3000);
    }
  };

  return (
    <div className="min-h-dvh flex flex-col bg-[var(--app-bg)] text-slate-900 dark:text-zinc-100">
      {gmpQuotaExceeded && (
        <div className="bg-amber-50 border-b border-amber-200 text-amber-900 px-4 py-2.5 pt-safe text-xs md:text-sm text-center sticky top-0 z-50 shadow-sm">
          <span>
            Google Maps Platform quota reached. If you are the app owner, visit{' '}
            <a
              href="https://developers.google.com/maps/ai/ai-studio?utm_campaign=gmp_mcp_codeassist_v1_aistudio#quota_exceeded_errors"
              target="_blank"
              rel="noopener noreferrer"
              className="underline font-semibold text-amber-950 hover:text-amber-800"
            >
              maps developer site
            </a>{' '}
            for instructions to update your account.
          </span>
        </div>
      )}
      {/* Compact Safe-Area Header */}
      <header className="sticky top-0 z-30 bg-[var(--app-surface-translucent)] backdrop-blur-xl border-b border-[var(--app-border)] pt-safe px-safe select-none">
        <div className="h-14 px-2.5 sm:px-6 flex items-center justify-between gap-1.5 sm:gap-2">
          <div className="flex items-center min-w-0 shrink-0">
            <button
              type="button"
              data-no-press-scale="true"
              onClick={() => {
                clearFirestoreReadCaches();
                window.location.reload();
              }}
              title="Sayfayı yenile"
              aria-label="gurmelog - Sayfayı yenile"
              className="h-[40px] sm:h-[44px] md:h-[48px] inline-flex items-center justify-center rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 cursor-pointer shrink-0"
            >
              <img
                src={
                  theme === 'light'
                    ? '/brand/gurmelog-user-clean-light.png'
                    : '/brand/gurmelog-user-clean.png'
                }
                alt="gurmelog - Lezzet Rehberi & Günlüğü"
                width={1100}
                height={380}
                decoding="async"
                fetchPriority="high"
                className="h-full w-auto object-contain block select-none pointer-events-none"
              />
            </button>
          </div>

          <div className="flex items-center gap-1 sm:gap-2 min-w-0 justify-end">
            <ThemeSwitcher theme={theme} onChange={setTheme} />
            <PWAInstallButton compact />

            {actor?.isAdmin && (
              <>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="application/json,.json"
                  className="hidden"
                  onChange={(e) => void handleImport(e)}
                />
                <button
                  type="button"
                  onClick={() => void handleExport()}
                  title="Yedek İndir"
                  aria-label="Yedek İndir"
                  className="hidden md:inline-flex min-h-[40px] min-w-[40px] items-center justify-center gap-1.5 px-2.5 rounded-xl border border-[var(--app-border)] bg-[var(--app-surface)] text-slate-600 dark:text-zinc-300 hover:text-slate-900 dark:hover:text-zinc-100 hover:bg-[var(--app-surface-subtle)] text-xs font-medium shrink-0 transition-colors"
                >
                  <Download className="w-4 h-4 text-emerald-700 dark:text-emerald-400" />
                  <span className="hidden lg:inline">Yedekle</span>
                </button>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  title="Yedek Yükle"
                  aria-label="Yedek Yükle"
                  className="hidden md:inline-flex min-h-[40px] min-w-[40px] items-center justify-center gap-1.5 px-2.5 rounded-xl border border-[var(--app-border)] bg-[var(--app-surface)] text-slate-600 dark:text-zinc-300 hover:text-slate-900 dark:hover:text-zinc-100 hover:bg-[var(--app-surface-subtle)] text-xs font-medium shrink-0 transition-colors"
                >
                  <Upload className="w-4 h-4 text-emerald-700 dark:text-emerald-400" />
                  <span className="hidden lg:inline">Yükle</span>
                </button>
              </>
            )}

            <button
              type="button"
              onClick={requestAddPlace}
              className="hidden md:inline-flex min-h-[44px] items-center gap-2 px-4 py-2 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 text-white text-sm font-bold shadow-sm hover:from-emerald-500 hover:to-teal-500 active:scale-[0.98] transition-all whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Plus className="w-4 h-4 shrink-0" />
              <span>Ekle</span>
            </button>

            {activeAuthUser ? (
              <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
                <div
                  title={
                    activeAuthUser.email
                      ? `${loggedInShortName} (${activeAuthUser.email})`
                      : loggedInShortName
                  }
                  className="inline-flex items-center justify-center gap-1.5 shrink-0 h-[38px] sm:h-[40px] px-1.5 rounded-xl bg-[var(--app-surface-subtle)] border border-[var(--app-border)] overflow-hidden"
                >
                  {activeAuthUser.photoURL && !userAvatarError ? (
                    <img
                      src={activeAuthUser.photoURL}
                      alt={loggedInShortName}
                      referrerPolicy="no-referrer"
                      onError={() => setUserAvatarError(true)}
                      className="w-6 h-6 rounded-full object-cover shrink-0 border border-white dark:border-zinc-700"
                    />
                  ) : (
                    <span
                      aria-hidden="true"
                      className="w-6 h-6 rounded-full bg-emerald-700 text-white text-[11px] font-semibold inline-flex items-center justify-center shrink-0"
                    >
                      {loggedInShortName.charAt(0).toLocaleUpperCase('tr-TR')}
                    </span>
                  )}
                  <span className="hidden sm:inline text-xs font-semibold text-slate-800 dark:text-zinc-100 truncate max-w-[140px]">
                    {loggedInShortName}
                  </span>
                  {actor?.isAdmin && (
                    <button
                      type="button"
                      onClick={() => setEditSuggestionsOpen(true)}
                      title={
                        pendingSuggestionsCount > 0
                          ? `Bekleyen ${pendingSuggestionsCount} düzenleme önerisi var`
                          : 'Yönetici (Admin) Yetkisi Aktif — Düzenleme önerilerini gör'
                      }
                      aria-label={
                        pendingSuggestionsCount > 0
                          ? `Yönetici — ${pendingSuggestionsCount} bekleyen öneri`
                          : 'Yönetici — Düzenleme önerileri'
                      }
                      className="relative inline-flex items-center justify-center gap-1 h-6 w-6 sm:w-auto sm:px-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-[10px] font-semibold leading-none shrink-0 transition-colors cursor-pointer"
                    >
                      <ShieldCheck className="w-3.5 h-3.5 sm:w-3 sm:h-3 shrink-0" />
                      <span className="hidden sm:inline">Admin</span>
                      {pendingSuggestionsCount > 0 && (
                        <span className="absolute -top-1.5 -right-1.5 sm:static sm:ml-0.5 min-w-[16px] h-[16px] px-1 inline-flex items-center justify-center rounded-full bg-amber-500 text-slate-950 text-[10px] font-bold leading-none tabular-nums">
                          {pendingSuggestionsCount > 99 ? '99+' : pendingSuggestionsCount}
                        </span>
                      )}
                    </button>
                  )}
                  {unverifiedUser && (
                    <button
                      type="button"
                      onClick={() => openAuthModal('login')}
                      className="inline-flex items-center justify-center h-6 px-2 rounded-lg bg-amber-100 dark:bg-amber-500/25 text-amber-900 dark:text-amber-200 text-[10px] font-semibold leading-none hover:bg-amber-200 dark:hover:bg-amber-500/35 shrink-0 cursor-pointer"
                    >
                      Doğrula
                    </button>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => void handleSignOut()}
                  title="Çıkış Yap"
                  aria-label="Çıkış Yap"
                  className="hidden sm:flex h-[38px] w-[36px] sm:h-[40px] sm:w-[38px] items-center justify-center rounded-xl text-slate-500 dark:text-zinc-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-500/15 shrink-0 transition-colors"
                >
                  <LogOut className="w-4 h-4" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => openAuthModal('login')}
                disabled={signingIn}
                title="Google veya E-posta & Şifre ile giriş yapın"
                className="h-[38px] sm:h-[40px] inline-flex items-center gap-1.5 px-2.5 rounded-xl border border-[var(--app-border)] bg-[var(--app-surface)] text-slate-700 dark:text-zinc-200 hover:text-slate-900 dark:hover:text-zinc-100 hover:bg-[var(--app-surface-subtle)] text-xs font-semibold whitespace-nowrap shrink-0 disabled:opacity-50 transition-colors cursor-pointer"
              >
                {signingIn ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-700 dark:text-emerald-400" />
                ) : (
                  <Users className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400" />
                )}
                <span>Giriş Yap</span>
              </button>
            )}

            {/* Mobile overflow button + native iOS Bottom Action Sheet for account & admin backup actions */}
            {(actor?.isAdmin || activeAuthUser) && (
              <div className="relative md:hidden shrink-0" data-mobile-menu="true">
                <button
                  type="button"
                  onClick={() => setMobileMenuOpen((prev) => !prev)}
                  aria-label="Diğer işlemler"
                  aria-expanded={mobileMenuOpen}
                  className="h-[38px] w-[36px] inline-flex items-center justify-center rounded-xl border border-[var(--app-border)] bg-[var(--app-surface)] text-slate-600 dark:text-zinc-300 hover:bg-[var(--app-surface-subtle)] active:scale-95 shrink-0 transition-all"
                >
                  <MoreVertical className="w-4 h-4" />
                </button>

                {mobileMenuOpen &&
                  typeof document !== 'undefined' &&
                  createPortal(
                    <div
                      role="dialog"
                      aria-modal="true"
                      aria-label="Diğer işlemler"
                      onClick={() => setMobileMenuOpen(false)}
                      className="md:hidden fixed inset-0 z-[70] flex items-end justify-center bg-slate-900/55 dark:bg-black/70 backdrop-blur-sm animate-ios-backdrop"
                    >
                      <div
                        data-mobile-menu="true"
                        onClick={(e) => e.stopPropagation()}
                        className="w-full rounded-t-3xl bg-[var(--app-surface)] border-t border-x border-[var(--app-border)] shadow-2xl px-4 pt-3 pb-safe animate-ios-sheet"
                      >
                        <div className="pb-3 flex justify-center">
                          <div className="w-11 h-1.5 rounded-full bg-slate-300 dark:bg-zinc-600" />
                        </div>
                        <p className="px-2 pb-2 text-xs font-semibold text-slate-500 dark:text-zinc-400">
                          {actor?.isAdmin ? 'Yedekleme ve Hesap İşlemleri' : 'Hesap İşlemleri'}
                        </p>
                        <div role="menu" className="space-y-1.5">
                          {actor?.isAdmin && (
                            <>
                              <button
                                type="button"
                                role="menuitem"
                                onClick={() => {
                                  setMobileMenuOpen(false);
                                  void handleExport();
                                }}
                                className="w-full min-h-[48px] px-3.5 rounded-2xl border border-[var(--app-border)] bg-[var(--app-surface-soft)] flex items-center gap-3 text-sm font-semibold text-slate-800 dark:text-zinc-100 hover:bg-[var(--app-surface-subtle)] active:scale-95 text-left transition-all"
                              >
                                <Download className="w-4.5 h-4.5 text-emerald-700 dark:text-emerald-400 shrink-0" />
                                <span>Yedek İndir</span>
                              </button>
                              <button
                                type="button"
                                role="menuitem"
                                onClick={() => {
                                  setMobileMenuOpen(false);
                                  fileInputRef.current?.click();
                                }}
                                className="w-full min-h-[48px] px-3.5 rounded-2xl border border-[var(--app-border)] bg-[var(--app-surface-soft)] flex items-center gap-3 text-sm font-semibold text-slate-800 dark:text-zinc-100 hover:bg-[var(--app-surface-subtle)] active:scale-95 text-left transition-all"
                              >
                                <Upload className="w-4.5 h-4.5 text-emerald-700 dark:text-emerald-400 shrink-0" />
                                <span>Yedek Yükle</span>
                              </button>
                            </>
                          )}
                          {activeAuthUser && (
                            <button
                              type="button"
                              role="menuitem"
                              onClick={() => {
                                setMobileMenuOpen(false);
                                void handleSignOut();
                              }}
                              className="sm:hidden w-full min-h-[48px] px-3.5 rounded-2xl border border-rose-200 dark:border-rose-500/30 bg-rose-50/70 dark:bg-rose-500/10 flex items-center justify-between gap-3 text-sm font-semibold text-rose-700 dark:text-rose-300 hover:bg-rose-100/70 dark:hover:bg-rose-500/20 active:scale-95 text-left transition-all"
                            >
                              <span className="inline-flex items-center gap-3 min-w-0">
                                <LogOut className="w-4.5 h-4.5 shrink-0" />
                                <span>Çıkış Yap</span>
                              </span>
                              <span className="text-xs font-medium text-rose-600/80 dark:text-rose-300/80 truncate max-w-[140px]">
                                {loggedInShortName}
                              </span>
                            </button>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => setMobileMenuOpen(false)}
                          className="mt-3 w-full min-h-[46px] rounded-2xl bg-[var(--app-surface-subtle)] text-sm font-semibold text-slate-700 dark:text-zinc-200 hover:opacity-90 active:scale-95 transition-all"
                        >
                          Vazgeç
                        </button>
                      </div>
                    </div>,
                    document.body
                  )}
              </div>
            )}
          </div>
        </div>
      </header>

      <main className="flex-1 w-full max-w-7xl mx-auto px-3.5 sm:px-6 py-4 sm:py-5 space-y-4 pb-[calc(5.25rem+env(safe-area-inset-bottom))] md:pb-12">
        {notice && (
          <div
            role="status"
            className="fixed bottom-[calc(4.75rem+env(safe-area-inset-bottom))] md:bottom-6 right-4 left-4 md:left-auto md:max-w-sm z-[60] rounded-xl bg-slate-900 dark:bg-[var(--app-surface-subtle)] text-white dark:text-zinc-100 shadow-lg border border-slate-700 dark:border-[var(--app-border-strong)] px-4 py-2.5 text-xs font-medium"
          >
            {notice}
          </div>
        )}

        {(syncError || (authError && !authModalOpen)) && (
          <div
            role="alert"
            className="rounded-xl bg-rose-50 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-400/40 px-3.5 py-2.5 text-xs font-medium text-rose-700 dark:text-rose-200 break-words"
          >
            {syncError || authError}
          </div>
        )}

        {unverifiedUser && (
          <div className="rounded-xl bg-amber-50 dark:bg-amber-500/15 border border-amber-200 dark:border-amber-400/35 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-start gap-2.5 min-w-0">
              <Mail className="w-4 h-4 text-amber-700 dark:text-amber-300 shrink-0 mt-0.5" />
              <p className="text-xs text-amber-950 dark:text-amber-100 leading-relaxed">
                <span className="font-semibold">{unverifiedUser.email}</span> için e-posta
                doğrulaması bekleniyor. Ortak listeye mekân veya yorum ekleyebilmek için
                e-postanızdaki doğrulama bağlantısına tıklayın.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={checkingVerificationBanner}
                onClick={async () => {
                  setCheckingVerificationBanner(true);
                  try {
                    const ok = await handleCheckVerification(false);
                    if (!ok) {
                      setNotice(
                        'Henüz doğrulanmamış görünüyor. E-postanızdaki bağlantıya tıklayıp tekrar deneyin.'
                      );
                      window.setTimeout(() => setNotice(null), 3200);
                    }
                  } catch (err) {
                    setNotice(
                      err instanceof Error ? err.message : 'Doğrulama durumu kontrol edilemedi.'
                    );
                    window.setTimeout(() => setNotice(null), 3200);
                  } finally {
                    setCheckingVerificationBanner(false);
                  }
                }}
                className="min-h-[36px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-700 text-white text-xs font-semibold hover:bg-amber-800 disabled:opacity-50 cursor-pointer"
              >
                {checkingVerificationBanner && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Doğruladım, Kontrol Et</span>
              </button>
              <button
                type="button"
                onClick={() => openAuthModal('login')}
                className="min-h-[36px] px-2.5 py-1.5 rounded-lg border border-amber-300 dark:border-amber-400/40 text-xs font-semibold text-amber-900 dark:text-amber-200 hover:bg-amber-100 dark:hover:bg-amber-500/20 cursor-pointer"
              >
                Seçenekler
              </button>
            </div>
          </div>
        )}

        {actor?.isAdmin && localLegacyCount + legacyCloudCount > 0 && (
          <div className="rounded-xl bg-amber-50 dark:bg-amber-500/15 border border-amber-200 dark:border-amber-400/35 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs text-amber-950 dark:text-amber-100">
              Daha önce kişisel olarak kaydedilmiş{' '}
              <span className="font-mono font-semibold">{localLegacyCount + legacyCloudCount}</span>{' '}
              mekan bulundu. Herkesle ortak listeye taşıyabilirsiniz.
            </p>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => void handleMigrateToShared()}
                disabled={migratingLegacy}
                className="min-h-[36px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-700 text-white text-xs font-semibold hover:bg-amber-800 disabled:opacity-50"
              >
                {migratingLegacy ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <CloudUpload className="w-3.5 h-3.5" />
                )}
                <span>Ortak Listeye Aktar</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setLocalLegacyCount(0);
                  setLegacyCloudCount(0);
                }}
                className="min-h-[36px] px-2.5 py-1.5 rounded-lg text-xs font-medium text-amber-900 dark:text-amber-200 hover:bg-amber-100 dark:hover:bg-amber-500/20"
              >
                Gizle
              </button>
            </div>
          </div>
        )}

        {/* Üst Çubuk: Masaüstü Sekmeler / Misafir Girişi + Görünüm Değiştirici */}
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-2.5 min-w-0">
          {actor ? (
            <div
              role="tablist"
              aria-label="Mekan listesi görünümü"
              className="hidden md:flex items-center gap-1.5 flex-wrap min-w-0 flex-1"
            >
              {(
                [
                  { key: 'all', label: 'Tümü', count: totalCatalogCount, icon: null },
                  {
                    key: 'wishlist',
                    label: 'Gideceklerim',
                    count: personalWishlistCount,
                    icon: 'bookmark',
                  },
                  {
                    key: 'visited',
                    label: 'Gittiklerim',
                    count: mineVisitedCount,
                    icon: 'check',
                  },
                  {
                    key: 'favorites',
                    label: 'Favorilerim',
                    count: myFavoritesCount,
                    icon: 'heart',
                  },
                  {
                    key: 'explore',
                    label: 'Keşfet',
                    count: exploreCount,
                    icon: 'compass',
                  },
                  ...(myCreatedCount > 0 || listFilter === 'mine'
                    ? ([
                        {
                          key: 'mine',
                          label: 'Kayıtlarım',
                          count: myCreatedCount,
                          icon: 'userCheck',
                        },
                      ] as const)
                    : []),
                ] as const
              ).map(({ key, label, count, icon }) => {
                const active = listFilter === key;
                return (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    data-active={active ? 'true' : 'false'}
                    onClick={() => setListFilter(key)}
                    className={`filter-btn-motion min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs whitespace-nowrap shrink-0 tabular-nums cursor-pointer ${
                      active
                        ? key === 'favorites'
                          ? 'bg-rose-500/12 dark:bg-rose-500/20 border-rose-300 dark:border-rose-400/50 font-semibold text-rose-900 dark:text-rose-100 shadow-sm shadow-rose-500/10'
                          : key === 'wishlist'
                            ? 'bg-orange-500/12 dark:bg-orange-500/20 border-orange-300 dark:border-orange-400/45 font-semibold text-orange-950 dark:text-orange-100 shadow-sm shadow-orange-500/10'
                            : key === 'visited'
                              ? 'bg-sky-500/12 dark:bg-sky-500/20 border-sky-300 dark:border-sky-400/45 font-semibold text-sky-950 dark:text-sky-100 shadow-sm shadow-sky-500/10'
                              : key === 'mine'
                                ? 'bg-violet-500/12 dark:bg-violet-500/20 border-violet-300 dark:border-violet-400/45 font-semibold text-violet-950 dark:text-violet-100 shadow-sm shadow-violet-500/10'
                                : 'bg-emerald-50 dark:bg-emerald-500/15 border-emerald-200 dark:border-emerald-400/40 font-semibold text-emerald-900 dark:text-emerald-200 shadow-sm shadow-emerald-600/10'
                        : 'bg-[var(--app-surface)] border-[var(--app-border)] font-medium text-slate-600 dark:text-zinc-300 hover:text-slate-900 dark:hover:text-zinc-100 hover:bg-[var(--app-surface-subtle)]'
                    }`}
                  >
                    {icon === 'bookmark' && (
                      <Bookmark className="filter-btn-icon w-3.5 h-3.5 text-orange-600 dark:text-orange-300 shrink-0" />
                    )}
                    {icon === 'check' && (
                      <Check className="filter-btn-icon w-3.5 h-3.5 text-sky-600 dark:text-sky-300 stroke-[2.5] shrink-0" />
                    )}
                    {icon === 'heart' && (
                      <Heart
                        className={`filter-btn-icon w-3.5 h-3.5 shrink-0 ${
                          active || myFavoritesCount > 0
                            ? 'fill-rose-500 text-rose-500'
                            : 'text-rose-500'
                        }`}
                      />
                    )}
                    {icon === 'compass' && (
                      <Compass className="filter-btn-icon w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400 shrink-0" />
                    )}
                    {icon === 'userCheck' && (
                      <UserCheck className="filter-btn-icon w-3.5 h-3.5 text-violet-700 dark:text-violet-300 shrink-0" />
                    )}
                    <span>{label}</span>
                    <span
                      className={`inline-flex items-center justify-center min-w-[18px] px-1 rounded text-[10px] tabular-nums transition-colors duration-200 ${
                        active
                          ? key === 'favorites'
                            ? 'bg-rose-200/80 dark:bg-rose-500/30 text-rose-950 dark:text-rose-50 font-semibold'
                            : key === 'wishlist'
                              ? 'bg-orange-200/80 dark:bg-orange-500/30 text-orange-950 dark:text-orange-50 font-semibold'
                              : key === 'visited'
                                ? 'bg-sky-200/80 dark:bg-sky-500/30 text-sky-950 dark:text-sky-50 font-semibold'
                                : key === 'mine'
                                  ? 'bg-violet-200/80 dark:bg-violet-500/30 text-violet-950 dark:text-violet-50 font-semibold'
                                  : 'bg-emerald-100/90 dark:bg-emerald-500/25 text-emerald-950 dark:text-emerald-100 font-semibold'
                          : 'bg-slate-100 dark:bg-white/10 text-slate-600 dark:text-zinc-300'
                      }`}
                    >
                      {count}
                    </span>
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2.5 sm:gap-3 w-full md:w-auto min-w-0 flex-1">
              <div className="flex items-center justify-between sm:justify-start gap-2">
                <span className="min-h-[38px] inline-flex items-center px-3 py-1.5 rounded-xl bg-[var(--app-surface)] border border-[var(--app-border)] text-xs font-semibold text-slate-900 dark:text-zinc-100 tabular-nums shrink-0">
                  Mekânlar ({totalCatalogCount})
                </span>
                {!unverifiedUser && (
                  <span className="text-[11px] font-medium text-slate-500 dark:text-zinc-400 sm:hidden">
                    Giriş yöntemi seçin
                  </span>
                )}
              </div>
              {!unverifiedUser && (
                <div className="flex flex-wrap items-center gap-2.5 sm:gap-3 w-full sm:w-auto min-w-0">
                  <span className="hidden sm:inline text-xs text-slate-500 dark:text-zinc-400 leading-snug shrink-0">
                    Giriş seçin:
                  </span>
                  <div className="inline-flex items-center shrink-0">
                    <GoogleSignInButton
                      theme={theme}
                      variant="compact"
                      disabled={signingIn}
                      loading={signingIn}
                      onCredentialSignIn={handleGoogleCredentialSignIn}
                      onFallbackSignIn={() => void handleGoogleSignIn()}
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => openAuthModal('login')}
                    disabled={signingIn}
                    className="min-h-[40px] inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-full border border-emerald-200 dark:border-emerald-400/35 bg-emerald-50 dark:bg-emerald-500/15 text-emerald-800 dark:text-emerald-200 hover:bg-emerald-100 dark:hover:bg-emerald-500/25 text-xs font-semibold whitespace-nowrap disabled:opacity-50 transition-colors cursor-pointer shrink-0"
                  >
                    <Mail className="w-3.5 h-3.5 shrink-0" />
                    <span>E-posta &amp; Şifre</span>
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Sağ Üst Durum + 3-Yönlü Görünüm Değiştirici (Kart | Liste | Harita) */}
          <div className="flex items-center justify-between md:justify-end gap-2 text-xs text-slate-500 dark:text-zinc-400 tabular-nums shrink-0">
            <div className="flex items-center gap-1.5 min-w-0">
              <p className="truncate">
                <span className="font-mono font-semibold text-slate-900 dark:text-zinc-100">
                  {sortedAndFilteredPlaces.length}
                </span>{' '}
                mekan
                {actor ? (
                  <span className="md:hidden">
                    {' · '}
                    <span className="font-semibold text-slate-700 dark:text-zinc-200">
                      {listFilter === 'all'
                        ? 'Tümü'
                        : listFilter === 'wishlist'
                          ? 'Gideceklerim'
                          : listFilter === 'visited'
                            ? 'Gittiklerim'
                            : listFilter === 'favorites'
                              ? 'Favorilerim'
                              : listFilter === 'mine'
                                ? 'Kayıtlarım'
                                : 'Keşfet'}
                    </span>
                  </span>
                ) : (
                  <span className="hidden sm:inline"> · Ortak deneyim</span>
                )}
              </p>
              <button
                type="button"
                data-info-tip-trigger={actor ? `tab:${listFilter}` : 'tab:all'}
                onClick={() => toggleInfoTip(actor ? `tab:${listFilter}` : 'tab:all')}
                aria-label="Liste görünümü hakkında bilgi"
                aria-expanded={activeInfoTip === (actor ? `tab:${listFilter}` : 'tab:all')}
                title="Bu liste neyi gösterir?"
                className={`min-h-[28px] min-w-[28px] inline-flex items-center justify-center rounded-lg text-[11px] font-medium transition-colors shrink-0 ${
                  activeInfoTip === (actor ? `tab:${listFilter}` : 'tab:all')
                    ? 'bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                    : 'text-slate-400 dark:text-zinc-400 hover:text-emerald-700 dark:hover:text-emerald-300 hover:bg-[var(--app-surface-subtle)]'
                }`}
              >
                <AlertCircle className="w-3.5 h-3.5" />
              </button>
            </div>

            <div
              role="group"
              aria-label="Görünüm seçimi"
              className="inline-flex items-center p-0.5 rounded-xl border border-[var(--app-border)] bg-[var(--app-surface-subtle)] shrink-0"
            >
              <button
                type="button"
                aria-pressed={viewMode === 'list' && listDensity === 'card'}
                data-active={viewMode === 'list' && listDensity === 'card' ? 'true' : 'false'}
                onClick={() => {
                  setViewMode('list');
                  setListDensity('card');
                }}
                className={`filter-btn-motion min-h-[32px] px-2.5 inline-flex items-center gap-1 rounded-[10px] text-xs font-semibold whitespace-nowrap cursor-pointer ${
                  viewMode === 'list' && listDensity === 'card'
                    ? 'bg-[var(--app-surface)] text-slate-900 dark:text-zinc-100 shadow-sm'
                    : 'text-slate-600 dark:text-zinc-300 hover:text-slate-900 dark:hover:text-zinc-100'
                }`}
              >
                <LayoutGrid className="filter-btn-icon w-3.5 h-3.5 shrink-0" />
                <span>Kart</span>
              </button>
              <button
                type="button"
                aria-pressed={viewMode === 'list' && listDensity === 'compact'}
                data-active={viewMode === 'list' && listDensity === 'compact' ? 'true' : 'false'}
                onClick={() => {
                  setViewMode('list');
                  setListDensity('compact');
                }}
                className={`filter-btn-motion min-h-[32px] px-2.5 inline-flex items-center gap-1 rounded-[10px] text-xs font-semibold whitespace-nowrap cursor-pointer ${
                  viewMode === 'list' && listDensity === 'compact'
                    ? 'bg-[var(--app-surface)] text-slate-900 dark:text-zinc-100 shadow-sm'
                    : 'text-slate-600 dark:text-zinc-300 hover:text-slate-900 dark:hover:text-zinc-100'
                }`}
              >
                <List className="filter-btn-icon w-3.5 h-3.5 shrink-0" />
                <span>Liste</span>
              </button>
              <button
                type="button"
                aria-pressed={viewMode === 'map'}
                data-active={viewMode === 'map' ? 'true' : 'false'}
                onClick={() => setViewMode('map')}
                className={`filter-btn-motion min-h-[32px] px-2.5 inline-flex items-center gap-1 rounded-[10px] text-xs font-semibold whitespace-nowrap cursor-pointer ${
                  viewMode === 'map'
                    ? 'bg-emerald-700 text-white shadow-sm shadow-emerald-700/20'
                    : 'text-slate-600 dark:text-zinc-300 hover:text-slate-900 dark:hover:text-zinc-100'
                }`}
              >
                <MapIcon className="filter-btn-icon w-3.5 h-3.5 shrink-0" />
                <span>Harita</span>
              </button>
            </div>
          </div>
        </div>

        {/* Masaüstü 2-Sütun Keşif Düzeni (Sol: Sabit Filtre & Sıralama Kenar Çubuğu | Sağ: Arama + Liste/Harita) */}
        <div className="grid grid-cols-1 lg:grid-cols-[260px_minmax(0,1fr)] gap-5 items-start">
          {/* Masaüstü Sol Kenar Çubuğu */}
          <aside
            aria-label="Filtreler ve sıralama"
            className="hidden lg:block sticky top-20 max-h-[calc(100dvh-6rem)] overflow-y-auto no-scrollbar space-y-3"
          >
            {/* Hızlı Konum & Sosyal Filtreler */}
            <section className="rounded-2xl bg-[var(--app-surface)] border border-[var(--app-border)] p-3.5 space-y-2">
              <h2 className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-zinc-400">
                Hızlı Filtreler
              </h2>

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={handleToggleNearMe}
                  disabled={locatingUser || locatingBestInArea}
                  data-active={Boolean(userCoords && !bestInAreaActive) ? 'true' : 'false'}
                  className={`filter-btn-motion flex-1 min-w-0 min-h-[38px] px-2.5 inline-flex items-center justify-start gap-2 rounded-xl border text-xs font-semibold cursor-pointer ${
                    userCoords && !bestInAreaActive
                      ? 'bg-emerald-700 text-white border-emerald-700 shadow-sm shadow-emerald-700/20'
                      : 'bg-[var(--app-surface-subtle)] text-slate-700 dark:text-zinc-200 border-[var(--app-border)] hover:bg-[var(--app-surface-soft)]'
                  }`}
                >
                  {locatingUser ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                  ) : (
                    <Navigation className="filter-btn-icon w-3.5 h-3.5 shrink-0" />
                  )}
                  <span className="truncate">
                    {userCoords && !bestInAreaActive ? 'Yakınımda Aktif' : 'Yakınımdakiler'}
                  </span>
                </button>
                <button
                  type="button"
                  data-info-tip-trigger="action:near"
                  onClick={() => toggleInfoTip('action:near')}
                  aria-label="Yakınımdakiler hakkında bilgi"
                  aria-expanded={activeInfoTip === 'action:near'}
                  className={`filter-btn-motion min-h-[34px] min-w-[28px] inline-flex items-center justify-center rounded-lg shrink-0 ${
                    activeInfoTip === 'action:near'
                      ? 'text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-500/15'
                      : 'text-slate-400 dark:text-zinc-400 hover:text-emerald-700 dark:hover:text-emerald-400'
                  }`}
                >
                  <AlertCircle className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={handleToggleBestInArea}
                  disabled={locatingUser || locatingBestInArea}
                  data-active={bestInAreaActive ? 'true' : 'false'}
                  className={`filter-btn-motion flex-1 min-w-0 min-h-[38px] px-2.5 inline-flex items-center justify-start gap-2 rounded-xl border text-xs font-semibold cursor-pointer ${
                    bestInAreaActive
                      ? 'bg-slate-900 dark:bg-zinc-100 text-white dark:text-zinc-950 border-slate-900 dark:border-zinc-100 shadow-sm'
                      : 'bg-[var(--app-surface-subtle)] text-slate-700 dark:text-zinc-200 border-[var(--app-border)] hover:bg-[var(--app-surface-soft)]'
                  }`}
                >
                  {locatingBestInArea ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                  ) : (
                    <Star
                      className={`filter-btn-icon w-3.5 h-3.5 shrink-0 ${
                        bestInAreaActive
                          ? 'fill-amber-400 text-amber-400 dark:fill-amber-500 dark:text-amber-500'
                          : 'fill-amber-500 text-amber-500'
                      }`}
                    />
                  )}
                  <span className="truncate">Bölgenin En İyileri</span>
                </button>
                <button
                  type="button"
                  data-info-tip-trigger="action:best"
                  onClick={() => toggleInfoTip('action:best')}
                  aria-label="Bölgenin En İyileri hakkında bilgi"
                  aria-expanded={activeInfoTip === 'action:best'}
                  className={`filter-btn-motion min-h-[34px] min-w-[28px] inline-flex items-center justify-center rounded-lg shrink-0 ${
                    activeInfoTip === 'action:best'
                      ? 'text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-500/15'
                      : 'text-slate-400 dark:text-zinc-400 hover:text-emerald-700 dark:hover:text-emerald-400'
                  }`}
                >
                  <AlertCircle className="w-3.5 h-3.5" />
                </button>
              </div>

              <button
                type="button"
                aria-pressed={instagramOnly}
                data-active={instagramOnly ? 'true' : 'false'}
                onClick={() => setInstagramOnly((prev) => !prev)}
                className={`filter-btn-motion w-full min-h-[38px] inline-flex items-center justify-between gap-2 px-2.5 rounded-xl text-xs font-semibold border cursor-pointer ${
                  instagramOnly
                    ? 'bg-pink-600 text-white border-pink-600 shadow-sm shadow-pink-600/20'
                    : 'bg-[var(--app-surface-subtle)] text-slate-700 dark:text-zinc-200 border-[var(--app-border)] hover:bg-[var(--app-surface-soft)]'
                }`}
              >
                <span className="inline-flex items-center gap-2 min-w-0">
                  <PromoPlatformIcon
                    url="https://www.instagram.com/"
                    className={`filter-btn-icon w-3.5 h-3.5 shrink-0 ${instagramOnly ? '!text-white' : ''}`}
                  />
                  <span>Instagram Kayıtlı</span>
                </span>
                {instagramCount > 0 && (
                  <span className="text-[11px] font-mono opacity-80">{instagramCount}</span>
                )}
              </button>
            </section>

            {/* Sıralama (Liste/Kart modunda) */}
            {viewMode === 'list' && (
              <section className="rounded-2xl bg-[var(--app-surface)] border border-[var(--app-border)] p-3.5 space-y-2">
                <div className="flex items-center justify-between">
                  <h2 className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-zinc-400">
                    Sıralama
                  </h2>
                  <button
                    type="button"
                    onClick={() => setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'))}
                    className="filter-btn-motion inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[11px] font-semibold text-slate-600 dark:text-zinc-300 hover:bg-[var(--app-surface-subtle)] cursor-pointer"
                  >
                    <ArrowUp
                      className={`w-3 h-3 transition-transform duration-250 ease-out ${
                        sortDir === 'desc' ? 'rotate-180' : 'rotate-0'
                      }`}
                    />
                    <span>{sortDir === 'asc' ? 'Artan' : 'Azalan'}</span>
                  </button>
                </div>

                <div className="space-y-1">
                  {sortOptions.map(([field, label]) => {
                    const active = sortField === field;
                    return (
                      <button
                        key={field}
                        type="button"
                        data-active={active ? 'true' : 'false'}
                        onClick={() => handleSort(field)}
                        className={`filter-btn-motion w-full min-h-[34px] px-2.5 rounded-xl text-xs font-medium flex items-center justify-between gap-2 cursor-pointer ${
                          active
                            ? 'bg-slate-900 dark:bg-zinc-100 text-white dark:text-zinc-950 font-semibold shadow-sm'
                            : 'text-slate-600 dark:text-zinc-300 hover:bg-[var(--app-surface-subtle)] hover:text-slate-900 dark:hover:text-zinc-100'
                        }`}
                      >
                        <span className="inline-flex items-center gap-1.5 min-w-0 truncate">
                          {field === 'rating' && (
                            <Star className="filter-btn-icon w-3.5 h-3.5 fill-amber-500 text-amber-500 shrink-0" />
                          )}
                          {field === 'price' && (
                            <BadgeTurkishLira
                              className={`filter-btn-icon w-3.5 h-3.5 shrink-0 ${
                                active ? 'text-emerald-300 dark:text-emerald-700' : 'text-emerald-700 dark:text-emerald-400'
                              }`}
                            />
                          )}
                          {field === 'mostFavorited' && (
                            <Heart className="filter-btn-icon w-3.5 h-3.5 fill-rose-500 text-rose-500 shrink-0" />
                          )}
                          <span className="truncate">{label}</span>
                        </span>
                        {active ? (
                          <ArrowUp
                            className={`w-3.5 h-3.5 shrink-0 transition-transform duration-250 ease-out ${
                              sortDir === 'desc' ? 'rotate-180' : 'rotate-0'
                            }`}
                          />
                        ) : (
                          <ArrowUpDown className="w-3 h-3 opacity-40 shrink-0" />
                        )}
                      </button>
                    );
                  })}
                </div>
              </section>
            )}

            {/* Bölge Filtresi */}
            <section className="rounded-2xl bg-[var(--app-surface)] border border-[var(--app-border)] p-3.5 space-y-2">
              <div className="flex items-center justify-between">
                <label
                  htmlFor="desktop-region-select-filter"
                  className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-zinc-400"
                >
                  Bölge
                </label>
                {regionFilter !== 'all' && (
                  <button
                    type="button"
                    onClick={() => setRegionFilter('all')}
                    className="animate-filter-chip-in filter-btn-motion text-[11px] font-semibold text-emerald-700 dark:text-emerald-400 hover:underline cursor-pointer"
                  >
                    Tümü
                  </button>
                )}
              </div>
              <select
                id="desktop-region-select-filter"
                value={regionFilter}
                onChange={(e) => setRegionFilter(e.target.value)}
                className="w-full min-h-[38px] px-2.5 py-1.5 rounded-xl border border-[var(--app-border)] bg-[var(--app-surface-subtle)] text-xs font-medium text-slate-700 dark:text-zinc-200 focus:outline-none focus:ring-2 focus:ring-emerald-600 transition-colors"
              >
                <option value="all">Tüm Bölgeler</option>
                {regionFilterOptions.map((opt) => (
                  <option key={opt.key} value={opt.key}>
                    {opt.label} ({opt.count})
                  </option>
                ))}
              </select>
            </section>

            {/* Lezzetler Filtresi */}
            <section className="rounded-2xl bg-[var(--app-surface)] border border-[var(--app-border)] p-3.5 space-y-2">
              <div className="flex items-center justify-between">
                <label
                  htmlFor="desktop-product-select-filter"
                  className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-zinc-400"
                >
                  Lezzetler
                </label>
                {productFilter !== 'all' && (
                  <button
                    type="button"
                    onClick={() => setProductFilter('all')}
                    className="animate-filter-chip-in filter-btn-motion text-[11px] font-semibold text-emerald-700 dark:text-emerald-400 hover:underline cursor-pointer"
                  >
                    Tümü
                  </button>
                )}
              </div>
              <select
                id="desktop-product-select-filter"
                value={productFilter}
                onChange={(e) => setProductFilter(e.target.value)}
                className="w-full min-h-[38px] px-2.5 py-1.5 rounded-xl border border-[var(--app-border)] bg-[var(--app-surface-subtle)] text-xs font-medium text-slate-700 dark:text-zinc-200 focus:outline-none focus:ring-2 focus:ring-emerald-600 transition-colors"
              >
                <option value="all">Tüm Lezzetler</option>
                {productFilterOptions.map((opt) => (
                  <option key={opt.key} value={opt.key}>
                    {opt.label}
                    {opt.count > 0 ? ` (${opt.count})` : ''}
                  </option>
                ))}
              </select>

              <div className="flex flex-wrap gap-1.5 pt-1">
                {visibleWebProductPills.map((opt, idx) => {
                  const active = productFilter === opt.key;
                  const isNewlyExpanded = showAllProductPills && idx >= 8;
                  return (
                    <button
                      key={opt.key}
                      type="button"
                      data-active={active ? 'true' : 'false'}
                      style={
                        isNewlyExpanded
                          ? { animationDelay: `${Math.min(idx - 8, 8) * 18}ms` }
                          : undefined
                      }
                      onClick={() => setProductFilter(active ? 'all' : opt.key)}
                      className={`filter-btn-motion ${
                        isNewlyExpanded ? 'animate-filter-chip-in' : ''
                      } min-h-[30px] px-2.5 py-1 rounded-lg text-[11px] font-medium border tabular-nums cursor-pointer ${
                        active
                          ? 'bg-emerald-700 text-white border-emerald-700 shadow-sm shadow-emerald-700/20'
                          : 'bg-[var(--app-surface-subtle)] text-slate-600 dark:text-zinc-300 border-[var(--app-border)] hover:text-slate-900 dark:hover:text-zinc-100'
                      }`}
                    >
                      {opt.label}
                      {opt.count > 0 ? ` (${opt.count})` : ''}
                    </button>
                  );
                })}
                {productFilterOptions.length > 8 && (
                  <button
                    type="button"
                    onClick={() => setShowAllProductPills((prev) => !prev)}
                    className="filter-btn-motion min-h-[30px] inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold border border-dashed border-[var(--app-border-strong)] bg-transparent text-slate-600 dark:text-zinc-300 hover:text-slate-900 dark:hover:text-zinc-100 cursor-pointer"
                  >
                    <span>{showAllProductPills ? 'Daha az' : `+${hiddenProductPillsCount} daha`}</span>
                    <ChevronDown
                      className={`w-3 h-3 transition-transform duration-250 ease-out ${
                        showAllProductPills ? 'rotate-180' : 'rotate-0'
                      }`}
                    />
                  </button>
                )}
              </div>
            </section>

            {actor && (
              <section className="rounded-2xl bg-[var(--app-surface)] border border-[var(--app-border)] px-3.5 py-2.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[11px] font-medium text-slate-600 dark:text-zinc-300">
                <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                  <span className="w-2.5 h-2.5 rounded-xs bg-sky-500/25 border border-sky-400/70 inline-block" aria-hidden="true" />
                  <span>Gidilen</span>
                </span>
                <span className="inline-flex items-center gap-1 whitespace-nowrap">
                  <Heart className="w-3 h-3 fill-rose-500 text-rose-500 shrink-0" aria-hidden="true" />
                  <span>Favori</span>
                </span>
                <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                  <span className="w-2.5 h-2.5 rounded-xs bg-orange-500/25 border border-orange-400/70 inline-block" aria-hidden="true" />
                  <span>Gidecek</span>
                </span>
                <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                  <span className="w-2.5 h-2.5 rounded-xs bg-stone-200 border border-stone-300 dark:bg-zinc-800 dark:border-zinc-600 inline-block" aria-hidden="true" />
                  <span>Keşfet</span>
                </span>
                <button
                  type="button"
                  data-info-tip-trigger="legend"
                  onClick={() => toggleInfoTip('legend')}
                  aria-label="Kart renkleri ve ikonları hakkında bilgi"
                  aria-expanded={activeInfoTip === 'legend'}
                  className="ml-auto inline-flex items-center justify-center min-w-[24px] min-h-[24px] rounded-md text-slate-400 hover:text-emerald-700 dark:hover:text-emerald-400 cursor-pointer"
                >
                  <AlertCircle className="w-3.5 h-3.5" />
                </button>
              </section>
            )}
          </aside>

          {/* Sağ Ana Alan: Arama + Mobil Araç Çubuğu + Aktif Filtreler + Kart/Liste/Harita */}
          <div className="min-w-0 space-y-3.5">
            {/* Akıllı Arama */}
            <div className="relative group">
              <div
                aria-hidden="true"
                className="pointer-events-none absolute -inset-1 rounded-[20px] bg-gradient-to-r from-[#39ff14]/45 via-lime-400/35 to-emerald-400/35 dark:from-[#39ff14]/24 dark:via-lime-400/16 dark:to-emerald-400/16 blur-md opacity-80 group-focus-within:opacity-100 transition-opacity duration-200"
              />
              <div className="relative z-10">
                <Search className="w-[18px] h-[18px] sm:w-5 sm:h-5 text-[#22c500] dark:text-[#39ff14] absolute left-3 sm:left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  enterKeyHint="search"
                  aria-label="Canın ne çekiyor?, Nerdesin?, Hangi Mekan?"
                  value={searchText}
                  onChange={(e) => setSearchText(e.target.value)}
                  placeholder="Canın ne çekiyor?, Nerdesin?, Hangi Mekan?"
                  className={`w-full min-h-[48px] sm:min-h-[52px] pl-9.5 sm:pl-11 ${
                    searchText ? 'pr-11' : 'pr-3.5 sm:pr-11'
                  } py-2.5 rounded-2xl border-2 border-[#39ff14] dark:border-[#39ff14] theme-gray:border-[#39ff14] bg-[var(--app-surface)] text-base font-medium text-slate-900 dark:text-zinc-100 placeholder:text-[13px] placeholder:tracking-[-0.015em] sm:placeholder:text-base sm:placeholder:tracking-normal placeholder:text-slate-500 dark:placeholder:text-zinc-400 shadow-[0_6px_22px_-6px_rgba(57,255,20,0.42)] focus:outline-none focus:border-[#39ff14] focus:ring-4 focus:ring-[#39ff14]/25 transition-shadow`}
                />
                {searchText && (
                  <button
                    type="button"
                    onClick={() => setSearchText('')}
                    aria-label="Aramayı temizle"
                    className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-xl text-[#22c500] dark:text-[#39ff14] hover:bg-[#39ff14]/15 absolute right-2 top-1/2 -translate-y-1/2 transition-colors"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>

            {/* Mobil / Tablet Araç Çubuğu (lg altında görünür; masaüstünde sol kenar çubuğu devralır) */}
            <div className="lg:hidden space-y-2.5">
              <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5 min-w-0">
                <button
                  type="button"
                  onClick={() => setMobileFiltersOpen((prev) => !prev)}
                  aria-expanded={mobileFiltersOpen}
                  data-active={mobileFiltersOpen ? 'true' : 'false'}
                  className={`filter-btn-motion min-h-[38px] px-2.5 inline-flex items-center gap-1.5 rounded-xl border text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer ${
                    mobileFiltersOpen || activeMobileFilterCount > 0
                      ? 'bg-emerald-50 dark:bg-emerald-500/15 border-emerald-300 dark:border-emerald-400/45 text-emerald-900 dark:text-emerald-200 shadow-sm shadow-emerald-600/10'
                      : 'bg-[var(--app-surface)] border-[var(--app-border)] text-slate-700 dark:text-zinc-200'
                  }`}
                >
                  <SlidersHorizontal className="filter-btn-icon w-3.5 h-3.5 shrink-0" />
                  <span>Filtreler</span>
                  {activeMobileFilterCount > 0 && (
                    <span className="animate-filter-chip-in inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded-full bg-emerald-700 text-white text-[10px] font-bold tabular-nums">
                      {activeMobileFilterCount}
                    </span>
                  )}
                  <ChevronDown
                    className={`w-3.5 h-3.5 shrink-0 transition-transform duration-250 ease-out ${
                      mobileFiltersOpen ? 'rotate-180' : 'rotate-0'
                    }`}
                  />
                </button>

                <button
                  type="button"
                  onClick={handleToggleNearMe}
                  disabled={locatingUser || locatingBestInArea}
                  data-active={Boolean(userCoords && !bestInAreaActive) ? 'true' : 'false'}
                  className={`filter-btn-motion min-h-[38px] px-2.5 inline-flex items-center gap-1 rounded-xl border text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer ${
                    userCoords && !bestInAreaActive
                      ? 'bg-emerald-700 text-white border-emerald-700 shadow-sm shadow-emerald-700/20'
                      : 'bg-[var(--app-surface)] text-slate-700 dark:text-zinc-200 border-[var(--app-border)]'
                  }`}
                >
                  {locatingUser ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                  ) : (
                    <Navigation className="filter-btn-icon w-3.5 h-3.5 shrink-0" />
                  )}
                  <span>Yakınımda</span>
                </button>

                <button
                  type="button"
                  onClick={handleToggleBestInArea}
                  disabled={locatingUser || locatingBestInArea}
                  data-active={bestInAreaActive ? 'true' : 'false'}
                  className={`filter-btn-motion min-h-[38px] px-2.5 inline-flex items-center gap-1 rounded-xl border text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer ${
                    bestInAreaActive
                      ? 'bg-slate-900 dark:bg-zinc-100 text-white dark:text-zinc-950 border-slate-900 dark:border-zinc-100 shadow-sm'
                      : 'bg-[var(--app-surface)] text-slate-700 dark:text-zinc-200 border-[var(--app-border)]'
                  }`}
                >
                  {locatingBestInArea ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                  ) : (
                    <Star
                      className={`filter-btn-icon w-3.5 h-3.5 shrink-0 ${
                        bestInAreaActive
                          ? 'fill-amber-400 text-amber-400 dark:fill-amber-500 dark:text-amber-500'
                          : 'fill-amber-500 text-amber-500'
                      }`}
                    />
                  )}
                  <span>En İyiler</span>
                </button>

                {actor && (
                  <button
                    type="button"
                    data-active={listFilter === 'explore' ? 'true' : 'false'}
                    onClick={() => setListFilter(listFilter === 'explore' ? 'all' : 'explore')}
                    className={`filter-btn-motion md:hidden min-h-[38px] px-2.5 inline-flex items-center gap-1 rounded-xl border text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer ${
                      listFilter === 'explore'
                        ? 'bg-emerald-700 text-white border-emerald-700 shadow-sm shadow-emerald-700/20'
                        : 'bg-[var(--app-surface)] text-slate-700 dark:text-zinc-200 border-[var(--app-border)]'
                    }`}
                  >
                    <Compass className="filter-btn-icon w-3.5 h-3.5 shrink-0" />
                    <span>Keşfet</span>
                    <span className="text-[10px] opacity-80 tabular-nums">({exploreCount})</span>
                  </button>
                )}

                {actor && (myCreatedCount > 0 || listFilter === 'mine') && (
                  <button
                    type="button"
                    data-active={listFilter === 'mine' ? 'true' : 'false'}
                    aria-pressed={listFilter === 'mine'}
                    onClick={() => setListFilter(listFilter === 'mine' ? 'all' : 'mine')}
                    className={`filter-btn-motion md:hidden min-h-[38px] px-2.5 inline-flex items-center gap-1 rounded-xl border text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer ${
                      listFilter === 'mine'
                        ? 'bg-violet-700 text-white border-violet-700 shadow-sm shadow-violet-700/20'
                        : 'bg-[var(--app-surface)] text-slate-700 dark:text-zinc-200 border-[var(--app-border)]'
                    }`}
                  >
                    <UserCheck className="filter-btn-icon w-3.5 h-3.5 shrink-0" />
                    <span>Kayıtlarım</span>
                    <span className="text-[10px] opacity-80 tabular-nums">({myCreatedCount})</span>
                  </button>
                )}

                <button
                  type="button"
                  aria-pressed={instagramOnly}
                  data-active={instagramOnly ? 'true' : 'false'}
                  onClick={() => setInstagramOnly((prev) => !prev)}
                  className={`filter-btn-motion min-h-[38px] px-2.5 inline-flex items-center gap-1 rounded-xl border text-xs font-semibold whitespace-nowrap shrink-0 tabular-nums cursor-pointer ${
                    instagramOnly
                      ? 'bg-pink-600 text-white border-pink-600 shadow-sm shadow-pink-600/20'
                      : 'bg-[var(--app-surface)] text-slate-700 dark:text-zinc-200 border-[var(--app-border)]'
                  }`}
                >
                  <PromoPlatformIcon
                    url="https://www.instagram.com/"
                    className={`filter-btn-icon w-3.5 h-3.5 shrink-0 ${instagramOnly ? '!text-white' : ''}`}
                  />
                  <span>Instagram</span>
                </button>
              </div>

              <div
                data-open={mobileFiltersOpen ? 'true' : 'false'}
                aria-hidden={!mobileFiltersOpen}
                className="filter-collapse-grid"
              >
                <div className="filter-collapse-inner">
                  <div className="rounded-2xl bg-[var(--app-surface)] border border-[var(--app-border)] p-3 space-y-2.5">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <div>
                        <label htmlFor="product-select-filter" className="block text-[11px] font-semibold text-slate-500 dark:text-zinc-400 mb-1">
                          Lezzetler
                        </label>
                        <select
                          id="product-select-filter"
                          value={productFilter}
                          onChange={(e) => setProductFilter(e.target.value)}
                          className="w-full min-h-[42px] px-3 py-1.5 rounded-xl border border-[var(--app-border)] bg-[var(--app-surface-subtle)] text-sm sm:text-xs font-medium text-slate-700 dark:text-zinc-200 focus:outline-none focus:ring-2 focus:ring-emerald-600 transition-colors"
                        >
                          <option value="all">Tüm Lezzetler</option>
                          {productFilterOptions.map((opt) => (
                            <option key={opt.key} value={opt.key}>
                              {opt.label}
                              {opt.count > 0 ? ` (${opt.count})` : ''}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label htmlFor="region-select-filter" className="block text-[11px] font-semibold text-slate-500 dark:text-zinc-400 mb-1">
                          Bölgeler
                        </label>
                        <select
                          id="region-select-filter"
                          value={regionFilter}
                          onChange={(e) => setRegionFilter(e.target.value)}
                          className="w-full min-h-[42px] px-3 py-1.5 rounded-xl border border-[var(--app-border)] bg-[var(--app-surface-subtle)] text-sm sm:text-xs font-medium text-slate-700 dark:text-zinc-200 focus:outline-none focus:ring-2 focus:ring-emerald-600 transition-colors"
                        >
                          <option value="all">Tüm Bölgeler</option>
                          {regionFilterOptions.map((opt) => (
                            <option key={opt.key} value={opt.key}>
                              {opt.label} ({opt.count})
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    {viewMode === 'list' && (
                      <div className="flex items-center gap-1.5">
                        <label htmlFor="mobile-sort-select" className="sr-only">
                          Sıralama ölçütü
                        </label>
                        <select
                          id="mobile-sort-select"
                          value={sortField}
                          onChange={(e) => {
                            const nextField = e.target.value as SortField;
                            setSortField(nextField);
                            setSortDir(
                              nextField === 'rating' ||
                                nextField === 'price' ||
                                nextField === 'date' ||
                                nextField === 'mostFavorited'
                                ? 'desc'
                                : 'asc'
                            );
                          }}
                          className="flex-1 min-w-0 min-h-[40px] px-3 py-1.5 rounded-xl border border-[var(--app-border)] bg-[var(--app-surface-subtle)] text-xs font-semibold text-slate-700 dark:text-zinc-200 focus:outline-none focus:ring-2 focus:ring-emerald-600 transition-colors"
                        >
                          {sortOptions.map(([field, label]) => (
                            <option key={field} value={field}>
                              Sırala: {label}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          onClick={() => setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'))}
                          aria-label={sortDir === 'asc' ? 'Artan sıralama' : 'Azalan sıralama'}
                          className="filter-btn-motion min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded-xl border border-[var(--app-border)] bg-[var(--app-surface-subtle)] text-slate-700 dark:text-zinc-200 shrink-0 cursor-pointer"
                        >
                          <ArrowUp
                            className={`w-4 h-4 transition-transform duration-250 ease-out ${
                              sortDir === 'desc' ? 'rotate-180' : 'rotate-0'
                            }`}
                          />
                        </button>
                      </div>
                    )}

                    {actor && (
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 pt-1 border-t border-[var(--app-border)] text-[11px] font-medium text-slate-600 dark:text-zinc-300">
                        <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                          <span className="w-2.5 h-2.5 rounded-xs bg-sky-500/25 border border-sky-400/70 inline-block" aria-hidden="true" />
                          <span>Gidilenler</span>
                        </span>
                        <span className="inline-flex items-center gap-1 whitespace-nowrap">
                          <Heart className="w-3 h-3 fill-rose-500 text-rose-500 shrink-0" aria-hidden="true" />
                          <span>Favorim</span>
                        </span>
                        <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                          <span className="w-2.5 h-2.5 rounded-xs bg-orange-500/25 border border-orange-400/70 inline-block" aria-hidden="true" />
                          <span>Gidecekler</span>
                        </span>
                        <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                          <span className="w-2.5 h-2.5 rounded-xs bg-stone-200 border border-stone-300 dark:bg-zinc-800 dark:border-zinc-600 inline-block" aria-hidden="true" />
                          <span>Keşfet</span>
                        </span>
                        <button
                          type="button"
                          data-info-tip-trigger="legend"
                          onClick={() => toggleInfoTip('legend')}
                          aria-label="Kart renkleri ve ikonları hakkında bilgi"
                          aria-expanded={activeInfoTip === 'legend'}
                          className="filter-btn-motion ml-auto inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 dark:text-emerald-400 cursor-pointer"
                        >
                          <AlertCircle className="w-3.5 h-3.5" />
                          <span>Açıklama</span>
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* Mobil Liste Hızlı Sıralama Satırı (Filtre çekmecesi kapalıyken de tek dokunuşla sırala) */}
              {viewMode === 'list' && !mobileFiltersOpen && (
                <div className="animate-filter-chip-in flex items-center justify-between gap-2 min-w-0">
                  <span className="text-[11px] font-medium text-slate-500 dark:text-zinc-400 truncate">
                    {sortOptions.find(([f]) => f === sortField)?.[1] ?? 'Sıralama'}
                  </span>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <select
                      aria-label="Sıralama ölçütü"
                      value={sortField}
                      onChange={(e) => {
                        const nextField = e.target.value as SortField;
                        setSortField(nextField);
                        setSortDir(
                          nextField === 'rating' ||
                            nextField === 'price' ||
                            nextField === 'date' ||
                            nextField === 'mostFavorited'
                            ? 'desc'
                            : 'asc'
                        );
                      }}
                      className="min-h-[34px] max-w-[170px] px-2.5 py-1 rounded-lg border border-[var(--app-border)] bg-[var(--app-surface)] text-xs font-semibold text-slate-700 dark:text-zinc-200 focus:outline-none focus:ring-2 focus:ring-emerald-600 transition-colors"
                    >
                      {sortOptions.map(([field, label]) => (
                        <option key={field} value={field}>
                          {label}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'))}
                      aria-label={sortDir === 'asc' ? 'Artan sıralama' : 'Azalan sıralama'}
                      className="filter-btn-motion min-h-[34px] min-w-[34px] inline-flex items-center justify-center rounded-lg border border-[var(--app-border)] bg-[var(--app-surface)] text-slate-700 dark:text-zinc-200 shrink-0 cursor-pointer"
                    >
                      <ArrowUp
                        className={`w-3.5 h-3.5 transition-transform duration-250 ease-out ${
                          sortDir === 'desc' ? 'rotate-180' : 'rotate-0'
                        }`}
                      />
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Aktif Filtre Özeti & Tek Dokunuşla Kaldırma */}
            {(productFilter !== 'all' ||
              regionFilter !== 'all' ||
              instagramOnly ||
              Boolean(searchText.trim()) ||
              (userCoords && !bestInAreaActive) ||
              bestInAreaActive) && (
              <div className="flex flex-wrap items-center gap-1.5">
                {searchText.trim() && (
                  <button
                    type="button"
                    onClick={() => setSearchText('')}
                    className="animate-filter-chip-in filter-btn-motion min-h-[30px] inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[var(--app-surface)] border border-[var(--app-border)] text-xs font-medium text-slate-700 dark:text-zinc-200 hover:bg-[var(--app-surface-subtle)] cursor-pointer"
                  >
                    <span>Arama: &ldquo;{searchText.trim()}&rdquo;</span>
                    <X className="w-3 h-3 text-slate-400" />
                  </button>
                )}
                {productFilter !== 'all' && (
                  <button
                    type="button"
                    onClick={() => setProductFilter('all')}
                    className="animate-filter-chip-in filter-btn-motion min-h-[30px] inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-500/15 border border-emerald-200 dark:border-emerald-400/35 text-xs font-semibold text-emerald-900 dark:text-emerald-200 cursor-pointer"
                  >
                    <span>
                      {productFilterOptions.find((o) => o.key === productFilter)?.label ??
                        productFilter}
                    </span>
                    <X className="w-3 h-3" />
                  </button>
                )}
                {regionFilter !== 'all' && (
                  <button
                    type="button"
                    onClick={() => setRegionFilter('all')}
                    className="animate-filter-chip-in filter-btn-motion min-h-[30px] inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-sky-50 dark:bg-sky-500/15 border border-sky-200 dark:border-sky-400/35 text-xs font-semibold text-sky-900 dark:text-sky-200 cursor-pointer"
                  >
                    <span>
                      {regionFilterOptions.find((o) => o.key === regionFilter)?.label ??
                        regionFilter}
                    </span>
                    <X className="w-3 h-3" />
                  </button>
                )}
                {instagramOnly && (
                  <button
                    type="button"
                    onClick={() => setInstagramOnly(false)}
                    className="animate-filter-chip-in filter-btn-motion min-h-[30px] inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-pink-50 dark:bg-pink-500/15 border border-pink-200 dark:border-pink-400/35 text-xs font-semibold text-pink-900 dark:text-pink-200 cursor-pointer"
                  >
                    <span>Instagram</span>
                    <X className="w-3 h-3" />
                  </button>
                )}
                {userCoords && !bestInAreaActive && (
                  <button
                    type="button"
                    onClick={() => {
                      setUserCoords(null);
                      if (sortField === 'distance') {
                        setSortField('date');
                        setSortDir('desc');
                      }
                    }}
                    className="animate-filter-chip-in filter-btn-motion min-h-[30px] inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-500/15 border border-emerald-200 dark:border-emerald-400/35 text-xs font-semibold text-emerald-900 dark:text-emerald-200 cursor-pointer"
                  >
                    <span>Yakınımda</span>
                    <X className="w-3 h-3" />
                  </button>
                )}
                {bestInAreaActive && (
                  <button
                    type="button"
                    onClick={() => {
                      setBestInAreaActive(false);
                      setSortField(userCoords ? 'distance' : 'date');
                      setSortDir(userCoords ? 'asc' : 'desc');
                    }}
                    className="animate-filter-chip-in filter-btn-motion min-h-[30px] inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-50 dark:bg-amber-500/15 border border-amber-200 dark:border-amber-400/35 text-xs font-semibold text-amber-900 dark:text-amber-200 cursor-pointer"
                  >
                    <span>En İyiler</span>
                    <X className="w-3 h-3" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setProductFilter('all');
                    setRegionFilter('all');
                    setSearchText('');
                    setInstagramOnly(false);
                    setBestInAreaActive(false);
                  }}
                  className="animate-filter-chip-in filter-btn-motion min-h-[30px] px-2 py-1 text-xs font-semibold text-slate-500 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-100 underline underline-offset-2 cursor-pointer"
                >
                  Temizle
                </button>
              </div>
            )}

            {bestInAreaActive && (
              <div className="animate-filter-chip-in rounded-xl bg-amber-50/80 dark:bg-amber-500/15 border border-amber-200 dark:border-amber-400/35 px-3.5 py-2 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-950 dark:text-amber-100">
                <div className="flex items-center gap-1.5 min-w-0">
                  <Star className="w-3.5 h-3.5 fill-amber-500 text-amber-500 shrink-0" />
                  <span>
                    {bestInAreaResult.usedAreaScope ? (
                      <>
                        <span className="font-semibold">
                          {effectiveDetectedArea || 'Bulunduğunuz bölge'}
                        </span>{' '}
                        içindeki en yüksek yıldızlı mekanlar sıralanıyor
                      </>
                    ) : bestInAreaResult.usedGlobalFallback ? (
                      <>
                        Konumunuzdaki bölgede (
                        <span className="font-semibold">{effectiveDetectedArea || '12 km çevre'}</span>)
                        henüz kayıt yok; tüm bölgelerdeki en yüksek puanlılar gösteriliyor
                      </>
                    ) : (
                      <>
                        {regionFilter !== 'all'
                          ? 'Seçili bölgedeki en yüksek yıldızlı mekanlar gösteriliyor'
                          : 'En yüksek yıldızlı mekanlar gösteriliyor'}
                      </>
                    )}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setBestInAreaActive(false);
                    setSortField(userCoords ? 'distance' : 'date');
                    setSortDir(userCoords ? 'asc' : 'desc');
                  }}
                  className="filter-btn-motion font-semibold text-amber-900 dark:text-amber-200 hover:underline shrink-0 cursor-pointer"
                >
                  Filtreyi Kapat
                </button>
              </div>
            )}

            {/* Çift Yönlü Ürün ↔ Bölge Özeti */}
            {(inferredSearchProduct || inferredSearchRegion) && (
              <div className="animate-filter-chip-in rounded-xl bg-[var(--app-surface)] border border-[var(--app-border)] px-3.5 py-2.5 space-y-2">
                {inferredSearchProduct && (
                  <div className="flex flex-wrap items-center gap-1.5 text-xs">
                    <span className="font-semibold text-slate-700 dark:text-zinc-200 inline-flex items-center gap-1 mr-1">
                      <MapPin className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400" />
                      {inferredSearchProduct.label} bulunan bölgeler:
                    </span>
                    {regionsForActiveProduct.length === 0 ? (
                      <span className="text-slate-500 dark:text-zinc-400">Henüz bölge bilgisi eklenmemiş</span>
                    ) : (
                      regionsForActiveProduct.map((reg) => {
                        const active = regionFilter === reg.key;
                        return (
                          <button
                            key={reg.key}
                            type="button"
                            data-active={active ? 'true' : 'false'}
                            onClick={() => setRegionFilter(active ? 'all' : reg.key)}
                            className={`filter-btn-motion min-h-[32px] px-2.5 py-1 rounded-lg text-xs font-medium border tabular-nums cursor-pointer ${
                              active
                                ? 'bg-slate-900 dark:bg-zinc-100 text-white dark:text-zinc-950 border-slate-900 dark:border-zinc-100 shadow-sm'
                                : 'bg-[var(--app-surface-subtle)] text-slate-700 dark:text-zinc-200 border-[var(--app-border)] hover:bg-[var(--app-surface-soft)]'
                            }`}
                          >
                            {reg.label} · {reg.count}
                          </button>
                        );
                      })
                    )}
                  </div>
                )}

                {inferredSearchRegion && (
                  <div className="flex flex-wrap items-center gap-1.5 text-xs">
                    <span className="font-semibold text-slate-700 dark:text-zinc-200 mr-1">
                      {inferredSearchRegion.label} bölgesindeki ürünler:
                    </span>
                    {productsInActiveRegion.length === 0 ? (
                      <span className="text-slate-500 dark:text-zinc-400">Bu bölgede henüz ürün etiketi yok</span>
                    ) : (
                      productsInActiveRegion.map((prod) => {
                        const active = productFilter === prod.key;
                        return (
                          <button
                            key={prod.key}
                            type="button"
                            data-active={active ? 'true' : 'false'}
                            onClick={() => setProductFilter(active ? 'all' : prod.key)}
                            className={`filter-btn-motion min-h-[32px] px-2.5 py-1 rounded-lg text-xs font-medium border tabular-nums cursor-pointer ${
                              active
                                ? 'bg-emerald-700 text-white border-emerald-700 shadow-sm shadow-emerald-700/20'
                                : 'bg-[var(--app-surface-subtle)] text-slate-700 dark:text-zinc-200 border-[var(--app-border)] hover:bg-[var(--app-surface-soft)]'
                            }`}
                          >
                            {prod.label} · {prod.count}
                          </button>
                        );
                      })
                    )}
                  </div>
                )}
              </div>
            )}

            {/* İçerik Alanı: Yükleniyor | Boş Durum | Harita | Kart/Kompakt Liste */}
            {loadingPlaces ? (
              <div className="py-16 flex flex-col items-center justify-center text-slate-400 dark:text-zinc-500 gap-2">
                <Loader2 className="w-6 h-6 animate-spin text-emerald-700 dark:text-emerald-400" />
                <p className="text-xs text-slate-500 dark:text-zinc-400">Liste yükleniyor...</p>
              </div>
            ) : sortedAndFilteredPlaces.length === 0 ? (
              <div
                key={`empty-${filterTransitionKey}`}
                className="animate-filter-results rounded-2xl bg-[var(--app-surface)] border border-[var(--app-border)] p-6 sm:p-8 text-center space-y-3.5 max-w-xl mx-auto mt-2"
              >
                <h1 className="text-lg sm:text-xl font-semibold text-slate-900 dark:text-zinc-100">
                  {allPlaces.length === 0
                    ? 'Gittiğiniz ve Gideceğiniz Mekanları Ekleyin'
                    : listFilter === 'visited' &&
                        mineVisitedCount === 0 &&
                        !searchText &&
                        productFilter === 'all' &&
                        regionFilter === 'all' &&
                        !instagramOnly
                      ? 'Henüz Değerlendirdiğiniz Bir Mekan Yok'
                      : listFilter === 'favorites' &&
                          myFavoritesCount === 0 &&
                          !searchText &&
                          productFilter === 'all' &&
                          regionFilter === 'all' &&
                          !instagramOnly
                        ? 'Henüz Favori Mekanınız Yok'
                        : listFilter === 'explore' &&
                            exploreCount === 0 &&
                            !searchText &&
                            productFilter === 'all' &&
                            regionFilter === 'all' &&
                            !instagramOnly
                          ? 'Keşfedilecek Yeni Bir Mekan Yok'
                          : listFilter === 'mine' &&
                              myCreatedCount === 0 &&
                              !searchText &&
                              productFilter === 'all' &&
                              regionFilter === 'all' &&
                              !instagramOnly
                            ? 'Henüz Eklediğiniz Bir Mekan Yok'
                            : 'Seçili Filtreye Uygun Mekan Yok'}
                </h1>
                <p className="text-sm text-slate-600 dark:text-zinc-300 leading-relaxed">
                  {allPlaces.length === 0
                    ? 'İster gittiğiniz restoran ve lokantaları puanlayın, ister Google Haritalar’dan seçtiğiniz mekanları Gitmek İstiyorum listenize ekleyin.'
                    : listFilter === 'visited' &&
                        mineVisitedCount === 0 &&
                        !searchText &&
                        productFilter === 'all' &&
                        regionFilter === 'all' &&
                        !instagramOnly
                      ? 'Yeni bir lezzet noktası ekleyebilir veya topluluktaki mevcut mekanlara yorum ve puan bırakarak kendi listenizi oluşturabilirsiniz.'
                      : listFilter === 'favorites' &&
                          myFavoritesCount === 0 &&
                          !searchText &&
                          productFilter === 'all' &&
                          regionFilter === 'all' &&
                          !instagramOnly
                        ? 'Gittiğiniz mekan kartlarının sağ üstündeki kalp ikonuna dokunarak gidip beğendiklerinizi Favorilerim listesine ekleyebilirsiniz.'
                        : listFilter === 'explore' &&
                            exploreCount === 0 &&
                            !searchText &&
                            productFilter === 'all' &&
                            regionFilter === 'all' &&
                            !instagramOnly
                          ? 'Topluluktaki mevcut lezzet noktalarının tamamını değerlendirmişsiniz veya henüz başka bir kullanıcının eklediği mekan yok.'
                          : listFilter === 'mine' &&
                              myCreatedCount === 0 &&
                              !searchText &&
                              productFilter === 'all' &&
                              regionFilter === 'all' &&
                              !instagramOnly
                            ? 'Yeni bir mekân eklediğinizde sadece sizin oluşturduğunuz kayıtları buradan hızlıca filtreleyebilirsiniz.'
                            : 'Farklı bir ürün çeşidi, bölge veya liste sekmesi seçebilir ya da yeni bir mekan ekleyebilirsiniz.'}
                </p>
                <div className="pt-1 flex flex-wrap items-center justify-center gap-2.5">
                  <button
                    type="button"
                    onClick={requestAddPlace}
                    className="filter-btn-motion min-h-[44px] inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-emerald-700 text-white text-xs sm:text-sm font-semibold hover:bg-emerald-800 whitespace-nowrap cursor-pointer"
                  >
                    <Plus className="w-4 h-4 shrink-0" />
                    <span>Yeni Mekân Ekle</span>
                  </button>
                  {(productFilter !== 'all' ||
                    regionFilter !== 'all' ||
                    searchText ||
                    listFilter !== 'all' ||
                    bestInAreaActive ||
                    instagramOnly) && (
                    <button
                      type="button"
                      onClick={() => {
                        setProductFilter('all');
                        setRegionFilter('all');
                        setSearchText('');
                        setListFilter('all');
                        setBestInAreaActive(false);
                        setInstagramOnly(false);
                      }}
                      className="filter-btn-motion min-h-[44px] inline-flex items-center gap-2 px-4 py-2 rounded-xl border border-[var(--app-border)] bg-[var(--app-surface)] text-slate-700 dark:text-zinc-200 text-xs sm:text-sm font-semibold hover:bg-[var(--app-surface-subtle)] cursor-pointer"
                    >
                      Filtreleri Temizle
                    </button>
                  )}
                  <a
                    href="https://www.google.com/maps"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="min-h-[44px] inline-flex items-center gap-2 px-4 py-2 rounded-xl border border-[var(--app-border)] bg-[var(--app-surface-subtle)] text-slate-700 dark:text-zinc-200 text-xs sm:text-sm font-semibold hover:bg-[var(--app-surface-soft)] transition-colors"
                  >
                    <span>Google Haritalar&apos;dan Seç</span>
                    <ExternalLink className="w-4 h-4 text-emerald-700 dark:text-emerald-400" />
                  </a>
                </div>
              </div>
            ) : viewMode === 'map' ? (
              <PlaceMapView
                entries={sortedAndFilteredPlaces}
                theme={theme}
                actor={actor}
                activeFilter={listFilter}
                myReviewedPlaceIds={myReviewedPlaceIds}
                myWishlistPlaceIds={myWishlistPlaceIds}
                favoritePlaceIdSet={favoritePlaceIdSet}
                userCoords={userCoords}
                locatingUser={locatingUser}
                googleQuotaExceeded={gmpQuotaExceeded}
                onRequestUserLocation={handleToggleNearMe}
                onOpenDetail={(targetPlace, options) => {
                  setDetailDraftOptions(options?.openReviewForm ? { openReviewForm: true } : null);
                  setDetailPlace(targetPlace);
                }}
                onToggleWishlist={(targetPlace) => void handleTogglePlaceWishlist(targetPlace)}
                onToggleFavorite={(targetPlace) => void handleToggleFavoritePlace(targetPlace)}
                onAddPlace={requestAddPlace}
              />
            ) : (
              <>
                <div
                  key={`results-${filterTransitionKey}`}
                  className={`animate-filter-results ${
                    listDensity === 'compact'
                      ? 'grid grid-cols-1 md:grid-cols-2 gap-2.5 items-stretch'
                      : 'grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4 items-stretch'
                  }`}
                >
                  {visiblePlaces.map(({ place, distanceKm }, index) => {
                    const isWishlistOrigin = place.visitStatus === 'wishlist' && place.reviewCount === 0;
                    const isUnreviewed = isUnreviewedPlace(place);
                    const isMyReviewed = actor
                      ? (place.ownerId === actor.uid && place.visitStatus === 'visited') ||
                        myReviewedPlaceIds.has(place.id)
                      : false;
                    const isMarkedWishlist = actor ? myWishlistPlaceIds.has(place.id) : false;
                    const isFavorited = Boolean(actor && !isUnreviewed && favoritePlaceIdSet.has(place.id));

                    return (
                      <PlaceCard
                        key={`${place.id}-${isWishlistOrigin ? 'w' : place.visitStatus === 'catalog' ? 'c' : 'v'}-${listDensity}`}
                        place={place}
                        distanceKm={distanceKm}
                        actor={actor}
                        activeFilter={listFilter}
                        compact={listDensity === 'compact'}
                        prioritizeImage={index < 3}
                        isMyReviewed={isMyReviewed}
                        isMarkedWishlist={isMarkedWishlist}
                        isFavorited={isFavorited}
                        visitEntry={actor ? myPlaceVisits[place.id] : undefined}
                        cooldownNowMs={cooldownNowMs}
                        onOpenDetail={(targetPlace, options) => {
                          setDetailDraftOptions(options?.openReviewForm ? { openReviewForm: true } : null);
                          setDetailPlace(targetPlace);
                        }}
                        onToggleWishlist={(targetPlace) => void handleTogglePlaceWishlist(targetPlace)}
                        onToggleFavorite={(targetPlace) => void handleToggleFavoritePlace(targetPlace)}
                        onIncrementVisit={
                          actor ? (targetPlace) => void handleIncrementPlaceVisit(targetPlace) : undefined
                        }
                        onShare={(targetPlace) => void handleSharePlace(targetPlace)}
                        onDelete={(placeId, targetIsWishlist) => {
                          setDeletePlaceError(null);
                          setPendingDeletePlace({
                            placeId,
                            name: place.name,
                            isWishlist: targetIsWishlist,
                          });
                        }}
                      />
                    );
                  })}
                </div>

                {remainingPlacesCount > 0 && (
                  <div
                    ref={loadMoreSentinelRef}
                    className="mt-6 flex flex-col items-center justify-center gap-2 py-2"
                  >
                    <p className="text-xs text-slate-500 dark:text-zinc-400 tabular-nums">
                      {visiblePlaces.length} / {sortedAndFilteredPlaces.length} mekân gösteriliyor
                    </p>
                    <button
                      type="button"
                      onClick={() =>
                        setVisiblePlaceCount((prev) =>
                          Math.min(sortedAndFilteredPlaces.length, prev + PLACE_LOAD_STEP)
                        )
                      }
                      className="min-h-[40px] px-5 py-2 rounded-xl border border-[var(--app-border)] bg-[var(--app-surface)] text-xs font-semibold text-slate-700 dark:text-zinc-200 hover:bg-[var(--app-surface-subtle)] hover:border-[var(--app-border-strong)] transition-colors cursor-pointer"
                    >
                      Daha fazla göster ({remainingPlacesCount} kaldı)
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </main>

      {showAddModal && actor && (
        <AddPlaceModal
          actor={actor}
          unverifiedEmail={unverifiedUser?.email ?? null}
          theme={theme}
          userCoords={userCoords}
          onUserCoordsDetected={setUserCoords}
          defaultVisitStatus={
            actor && listFilter === 'wishlist'
              ? 'wishlist'
              : actor && listFilter === 'favorites'
                ? 'visited'
                : 'catalog'
          }
          defaultFavorite={Boolean(actor && listFilter === 'favorites')}
          initialPrefill={activeSharePrefill}
          knownRegions={knownRegions}
          existingPlaces={allPlaces}
          myWishlistPlaceIds={myWishlistPlaceIds}
          myReviewedPlaceIds={myReviewedPlaceIds}
          onSelectExistingPlace={(existing, options) => {
            setShowAddModal(false);
            setActiveSharePrefill(null);
            setDetailDraftOptions(options || null);
            setDetailPlace(existing);
          }}
          onAddExistingToWishlist={async (existing) => {
            await handleTogglePlaceWishlist(existing);
            if (actor) {
              setShowAddModal(false);
              setActiveSharePrefill(null);
            }
          }}
          onRequestSignIn={() => openAuthModal('login')}
          onClose={() => {
            setShowAddModal(false);
            setActiveSharePrefill(null);
          }}
          onCreated={(_createdId, createdStatus, addedFavorite) => {
            setShowAddModal(false);
            setActiveSharePrefill(null);
            if (searchText.trim()) setSearchText('');
            if (productFilter !== 'all') setProductFilter('all');
            if (regionFilter !== 'all') setRegionFilter('all');
            if (instagramOnly) setInstagramOnly(false);
            if (bestInAreaActive) setBestInAreaActive(false);
            if (
              sortField === 'rating' ||
              sortField === 'price' ||
              sortField === 'mostFavorited' ||
              (sortField === 'date' && sortDir === 'asc')
            ) {
              setSortField('date');
              setSortDir('desc');
            }
            if (createdStatus === 'catalog') {
              const targetFilter =
                actor && listFilter !== 'all' && listFilter !== 'explore' && listFilter !== 'mine'
                  ? 'explore'
                  : listFilter;
              if (actor && targetFilter !== listFilter) {
                setListFilter(targetFilter);
              }
              const targetLabel =
                targetFilter === 'mine'
                  ? 'Kayıtlarım'
                  : targetFilter === 'all'
                    ? 'Tümü'
                    : 'Keşfet';
              setNotice(`Mekân ${targetLabel} listesinin en üstüne kaydedildi.`);
              window.setTimeout(() => setNotice(null), 3000);
              return;
            }
            if (actor) {
              if (createdStatus === 'wishlist') {
                setListFilter('wishlist');
              } else if (addedFavorite && listFilter === 'favorites') {
                setListFilter('favorites');
              } else if (
                listFilter === 'wishlist' ||
                listFilter === 'explore' ||
                (listFilter === 'favorites' && !addedFavorite)
              ) {
                setListFilter('visited');
              }
            }
          }}
        />
      )}

      {liveDetailPlace && (
        <PlaceDetailSheet
          key={liveDetailPlace.id}
          actor={actor}
          unverifiedEmail={unverifiedUser?.email ?? null}
          place={liveDetailPlace}
          allPlaces={allPlaces}
          isInUserWishlist={actor ? myWishlistPlaceIds.has(liveDetailPlace.id) : false}
          isFavorited={
            actor
              ? !isUnreviewedPlace(liveDetailPlace) &&
                favoritePlaceIdSet.has(liveDetailPlace.id)
              : false
          }
          isMyVisited={
            actor
              ? (liveDetailPlace.ownerId === actor.uid &&
                  liveDetailPlace.visitStatus === 'visited') ||
                myReviewedPlaceIds.has(liveDetailPlace.id)
              : false
          }
          visitEntry={actor ? myPlaceVisits[liveDetailPlace.id] : undefined}
          cooldownNowMs={cooldownNowMs}
          initialShowReviewForm={Boolean(detailDraftOptions?.openReviewForm)}
          initialReviewRating={detailDraftOptions?.rating ?? 5}
          initialReviewPriceRating={detailDraftOptions?.priceRating ?? 3}
          initialReviewComment={detailDraftOptions?.comment ?? ''}
          onToggleUserWishlist={actor ? handleTogglePlaceWishlist : undefined}
          onToggleFavorite={actor ? handleToggleFavoritePlace : undefined}
          onIncrementVisit={actor ? handleIncrementPlaceVisit : undefined}
          onRevertedToWishlist={(revertedPlace) => {
            setNotice(`${revertedPlace.name} Gitmek İstiyorum olarak güncellendi.`);
            window.setTimeout(() => setNotice(null), 2800);
          }}
          onMerged={(targetPlace) => {
            if (targetPlace) {
              setDetailPlace(targetPlace);
              setNotice(`Kayıt "${targetPlace.name}" ile birleştirildi.`);
            } else {
              handleCloseDetailPlace();
              setNotice('Çift mekân kaydı birleştirildi.');
            }
            window.setTimeout(() => setNotice(null), 3200);
          }}
          onFavoritesCleared={(targetPlace) => {
            setFavoritePlaceIds((prev) => prev.filter((id) => id !== targetPlace.id));
            setNotice(`${targetPlace.name} kaydındaki favori işareti kaldırıldı.`);
            window.setTimeout(() => setNotice(null), 2800);
          }}
          onSuggestionsChanged={(count) => {
            if (typeof count === 'number') {
              setPendingSuggestionsCount(count);
            } else {
              refreshPendingSuggestionsCount();
            }
          }}
          onRequestSignIn={() => openAuthModal('login')}
          onClose={handleCloseDetailPlace}
          onDeleted={handleCloseDetailPlace}
        />
      )}

      {actor?.isAdmin && (
        <EditSuggestionsModal
          open={editSuggestionsOpen}
          onClose={() => setEditSuggestionsOpen(false)}
          onChanged={(count) => setPendingSuggestionsCount(count)}
          onPhonesUpdated={(updates) => {
            if (updates.length === 0) return;
            const phoneMap = new Map(updates.map((item) => [item.placeId, item.phone]));
            const now = Date.now();
            setAllPlaces((prev) =>
              prev.map((place) => {
                const nextPhone = phoneMap.get(place.id);
                return nextPhone ? { ...place, phone: nextPhone, updatedAt: now } : place;
              })
            );
            setDetailPlace((prev) => {
              if (!prev) return prev;
              const nextPhone = phoneMap.get(prev.id);
              return nextPhone ? { ...prev, phone: nextPhone, updatedAt: now } : prev;
            });
          }}
          onOpenPlace={(targetPlaceId) => {
            const target = allPlaces.find((p) => p.id === targetPlaceId);
            if (target) setDetailPlace(target);
          }}
        />
      )}

      <AuthModal
        open={authModalOpen}
        theme={theme}
        initialMode={authModalMode}
        unverifiedUser={unverifiedUser}
        signingInWithGoogle={signingIn}
        onGoogleSignIn={handleGoogleSignIn}
        onGoogleCredentialSignIn={handleGoogleCredentialSignIn}
        onEmailLogin={handleEmailLogin}
        onEmailRegister={handleEmailRegister}
        onPasswordReset={handlePasswordReset}
        onResendVerification={handleResendVerification}
        onCheckVerification={() => handleCheckVerification(false)}
        onSignOut={handleSignOut}
        externalError={authError}
        onClearExternalError={() => setAuthError(null)}
        onClose={() => {
          setAuthModalOpen(false);
          if (!actor) {
            setPendingAddAfterAuth(false);
          }
        }}
      />

      {authLoadingStage !== 'idle' && (
        <div
          role="status"
          aria-live="polite"
          className="fixed inset-0 z-[80] bg-[var(--app-bg)]/90 backdrop-blur-md flex items-center justify-center p-6 pt-safe pb-safe"
        >
          <div className="w-full max-w-xs rounded-3xl bg-[var(--app-surface)] border border-[var(--app-border)] shadow-2xl p-6 text-center space-y-4">
            <div className="relative w-16 h-16 mx-auto flex items-center justify-center">
              <div className="absolute inset-0 rounded-full border-[3px] border-emerald-500/20 border-t-emerald-600 dark:border-t-emerald-400 animate-spin" />
              <GourmandLogo className="w-10 h-10" />
            </div>
            <div className="space-y-1.5">
              <p className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                {authLoadingStage === 'google-redirecting'
                  ? 'Google hesabına bağlanılıyor...'
                  : 'Google hesabınız doğrulanıyor...'}
              </p>
              <p className="text-xs text-slate-500 dark:text-zinc-400 leading-relaxed">
                Ortak lezzet listeniz hazırlanıyor, lütfen bekleyin.
              </p>
            </div>
            {showCancelAuthOverlay && (
              <button
                type="button"
                onClick={() => {
                  setGoogleRedirectPending(false);
                  setAuthLoadingStage('idle');
                  setSigningIn(false);
                }}
                className="min-h-[38px] px-4 py-1.5 rounded-xl border border-[var(--app-border)] text-xs font-semibold text-slate-600 dark:text-zinc-300 hover:bg-[var(--app-surface-subtle)] transition-colors cursor-pointer"
              >
                Sayfaya Dön
              </button>
            )}
          </div>
        </div>
      )}

      {/* Non-shifting Floating Info Tip Overlay */}
      {activeInfoTip && infoTipContent[activeInfoTip] && (
        <div
          role="status"
          data-info-tip-panel="true"
          className="fixed bottom-[calc(4.75rem+env(safe-area-inset-bottom))] md:bottom-6 left-4 right-4 md:left-auto md:right-6 md:max-w-md z-[60] rounded-2xl bg-slate-900 dark:bg-[var(--app-surface-subtle)] border border-slate-700 dark:border-[var(--app-border-strong)] text-white dark:text-zinc-100 px-4 py-3 text-xs flex items-start justify-between gap-3 shadow-2xl"
        >
          <div className="flex items-start gap-2.5 min-w-0">
            <AlertCircle className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
            <p className="leading-relaxed">
              <span className="font-semibold text-white">
                {infoTipContent[activeInfoTip].title}:
              </span>{' '}
              <span className="text-slate-200 dark:text-zinc-300">
                {infoTipContent[activeInfoTip].text}
              </span>
            </p>
          </div>
          <button
            type="button"
            onClick={() => setActiveInfoTip(null)}
            aria-label="Bilgi kutusunu kapat"
            className="min-h-[32px] min-w-[32px] -mr-1.5 -mt-1 flex items-center justify-center rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 dark:hover:bg-white/10 shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      <ConfirmDeleteModal
        open={Boolean(pendingDeletePlace)}
        title={pendingDeletePlace ? `${pendingDeletePlace.name} silinsin mi?` : 'Mekân silinsin mi?'}
        description={
          actor?.isAdmin
            ? 'Bu mekân kaydı ve ilgili tüm değerlendirmeler kalıcı olarak silinecektir. Bu işlem geri alınamaz.'
            : 'Bu mekân kaydı ve size ait değerlendirmeler kalıcı olarak silinecektir. Bu işlem geri alınamaz.'
        }
        confirmLabel="Mekânı Sil"
        deleting={deletingPlace}
        error={deletePlaceError}
        onCancel={() => {
          if (!deletingPlace) {
            setPendingDeletePlace(null);
            setDeletePlaceError(null);
          }
        }}
        onConfirm={handleConfirmDeletePlace}
      />

      {/* Native Mobile App Bottom Navigation Bar */}
      <nav
        aria-label="Mobil hızlı işlemler"
        className="md:hidden fixed bottom-0 inset-x-0 z-40 bg-[var(--app-surface-translucent)] backdrop-blur-xl border-t border-[var(--app-border)] pb-[env(safe-area-inset-bottom,0px)] px-safe select-none shadow-[0_-4px_20px_rgba(0,0,0,0.06)] dark:shadow-[0_-6px_24px_rgba(0,0,0,0.35)]"
      >
        {actor ? (
          <div className="h-[58px] px-1.5 grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)] items-center gap-1">
            <button
              type="button"
              data-active={listFilter === 'all' ? 'true' : 'false'}
              onClick={() => {
                setListFilter('all');
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
              aria-current={listFilter === 'all' ? 'page' : undefined}
              className={`filter-btn-motion relative min-h-[46px] flex flex-col items-center justify-center gap-0.5 rounded-xl text-[10px] font-semibold tracking-tight ${
                listFilter === 'all'
                  ? 'text-emerald-700 dark:text-emerald-400 bg-emerald-500/12'
                  : 'text-slate-600 dark:text-zinc-300 hover:bg-[var(--app-surface-subtle)]'
              }`}
            >
              {listFilter === 'all' && (
                <span aria-hidden="true" className="animate-filter-chip-in absolute top-0.5 w-5 h-0.5 rounded-full bg-emerald-600 dark:bg-emerald-400" />
              )}
              <Compass className="filter-btn-icon w-[18px] h-[18px] shrink-0" />
              <span>Tümü</span>
            </button>

            <button
              type="button"
              data-active={listFilter === 'wishlist' ? 'true' : 'false'}
              onClick={() => {
                setListFilter('wishlist');
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
              aria-current={listFilter === 'wishlist' ? 'page' : undefined}
              className={`filter-btn-motion relative min-h-[46px] flex flex-col items-center justify-center gap-0.5 rounded-xl text-[10px] font-semibold tracking-tight ${
                listFilter === 'wishlist'
                  ? 'text-orange-700 dark:text-orange-300 bg-orange-500/12'
                  : 'text-slate-600 dark:text-zinc-300 hover:bg-[var(--app-surface-subtle)]'
              }`}
            >
              {listFilter === 'wishlist' && (
                <span aria-hidden="true" className="animate-filter-chip-in absolute top-0.5 w-5 h-0.5 rounded-full bg-orange-500 dark:bg-orange-400" />
              )}
              <Bookmark className={`filter-btn-icon w-[18px] h-[18px] shrink-0 ${listFilter === 'wishlist' ? 'fill-current' : ''}`} />
              <span>Gidilecek</span>
            </button>

            <button
              type="button"
              onClick={requestAddPlace}
              aria-label="Yeni Mekân Ekle"
              className="min-h-[46px] -mt-1.5 px-2.5 inline-flex items-center justify-center gap-1 rounded-2xl bg-gradient-to-r from-emerald-600 to-teal-600 text-white text-xs font-bold shadow-lg shadow-emerald-600/30 ring-2 ring-[var(--app-surface)] hover:from-emerald-500 hover:to-teal-500 active:scale-95 transition-all whitespace-nowrap cursor-pointer"
            >
              <Plus className="w-4 h-4 shrink-0 stroke-[2.5]" />
              <span>Ekle</span>
            </button>

            <button
              type="button"
              data-active={listFilter === 'visited' ? 'true' : 'false'}
              onClick={() => {
                setListFilter('visited');
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
              aria-current={listFilter === 'visited' ? 'page' : undefined}
              className={`filter-btn-motion relative min-h-[46px] flex flex-col items-center justify-center gap-0.5 rounded-xl text-[10px] font-semibold tracking-tight ${
                listFilter === 'visited'
                  ? 'text-sky-700 dark:text-sky-300 bg-sky-500/12'
                  : 'text-slate-600 dark:text-zinc-300 hover:bg-[var(--app-surface-subtle)]'
              }`}
            >
              {listFilter === 'visited' && (
                <span aria-hidden="true" className="animate-filter-chip-in absolute top-0.5 w-5 h-0.5 rounded-full bg-sky-600 dark:bg-sky-400" />
              )}
              <Check className="filter-btn-icon w-[18px] h-[18px] shrink-0 stroke-[2.5]" />
              <span>Gittim</span>
            </button>

            <button
              type="button"
              data-active={listFilter === 'favorites' ? 'true' : 'false'}
              onClick={() => {
                setListFilter('favorites');
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
              aria-current={listFilter === 'favorites' ? 'page' : undefined}
              className={`filter-btn-motion relative min-h-[46px] flex flex-col items-center justify-center gap-0.5 rounded-xl text-[10px] font-semibold tracking-tight ${
                listFilter === 'favorites'
                  ? 'text-rose-600 dark:text-rose-300 bg-rose-500/12'
                  : 'text-slate-600 dark:text-zinc-300 hover:bg-[var(--app-surface-subtle)]'
              }`}
            >
              {listFilter === 'favorites' && (
                <span aria-hidden="true" className="animate-filter-chip-in absolute top-0.5 w-5 h-0.5 rounded-full bg-rose-500 dark:bg-rose-400" />
              )}
              <Heart
                className={`filter-btn-icon w-[18px] h-[18px] shrink-0 ${
                  listFilter === 'favorites' ? 'fill-rose-500 text-rose-500' : ''
                }`}
              />
              <span>Favori</span>
              {myFavoritesCount > 0 && (
                <span className="absolute top-1 right-2 min-w-[15px] h-[15px] px-1 rounded-full bg-rose-500 text-white text-[9px] font-bold inline-flex items-center justify-center tabular-nums">
                  {myFavoritesCount}
                </span>
              )}
            </button>
          </div>
        ) : (
          <div className="h-[58px] px-3 flex items-center justify-around gap-2">
            <button
              type="button"
              onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
              className="min-h-[44px] flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl text-xs font-semibold text-emerald-700 dark:text-emerald-400 bg-emerald-500/10 active:scale-95 transition-all"
            >
              <Compass className="w-4 h-4 shrink-0" />
              <span>Keşfet</span>
            </button>

            <button
              type="button"
              onClick={requestAddPlace}
              className="min-h-[46px] -mt-1.5 flex-[1.55] inline-flex items-center justify-center gap-1.5 px-4 rounded-2xl bg-gradient-to-r from-emerald-600 to-teal-600 text-white text-sm font-bold shadow-lg shadow-emerald-600/30 ring-2 ring-[var(--app-surface)] hover:from-emerald-500 hover:to-teal-500 active:scale-95 transition-all whitespace-nowrap cursor-pointer"
            >
              <Plus className="w-4 h-4 shrink-0 stroke-[2.5]" />
              <span>Ekle</span>
            </button>

            <button
              type="button"
              onClick={() => openAuthModal('login')}
              disabled={signingIn}
              className="min-h-[44px] flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl text-xs font-semibold text-slate-700 dark:text-zinc-200 hover:bg-[var(--app-surface-subtle)] active:scale-95 disabled:opacity-50 transition-all"
            >
              {signingIn ? (
                <Loader2 className="w-4 h-4 animate-spin text-emerald-700 dark:text-emerald-400 shrink-0" />
              ) : (
                <Users className="w-4 h-4 text-emerald-700 dark:text-emerald-400 shrink-0" />
              )}
              <span>{unverifiedUser ? 'Doğrula' : 'Giriş Yap'}</span>
            </button>
          </div>
        )}
      </nav>

      <OfflineIndicator />
    </div>
  );
}
