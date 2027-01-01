import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  BadgeTurkishLira,
  BookmarkCheck,
  BookmarkPlus,
  Camera,
  CheckCircle2,
  ChevronDown,
  ClipboardPaste,
  Compass,
  ExternalLink,
  Globe,
  Heart,
  Link2,
  Loader2,
  MapPin,
  MessageSquarePlus,
  Pencil,
  Phone,
  Plus,
  RefreshCw,
  Search,
  Star,
  UtensilsCrossed,
  X,
} from 'lucide-react';
import { findPotentialDuplicatePlaces } from '../lib/duplicatePlaceCheck';
import { auth, formatFriendlyFirestoreError } from '../lib/firebase';
import { compressAndUploadImageDataUrl } from '../lib/imageUtils';
import {
  extractPromoLinkInput,
  extractSharedMapsInput,
  fetchAlternateGooglePlacePhoto,
  isKnownBogusGoogleCenter,
  isValidCoordinatePair,
  maskAuthorName,
  resolveGoogleMapsLink,
  toTurkishTitleCase,
} from '../lib/mapsLink';
import { fetchPlaceAutoFill, type AutoFillPlaceCandidate, type AutoFillProvider } from '../lib/placeAutoFill';
import {
  classifyUnifiedPlaceInput,
  extractCleanNoteFromClipboardText,
  type SharedPlacePrefill,
} from '../lib/shareTarget';
import { inferPlaceMetadataFromText, resolveSocialLink } from '../lib/socialLinkResolver';
import { createPlace, type CloudActor } from '../lib/placeRepository';
import {
  CATEGORY_LABELS,
  BUILT_IN_CATEGORY_KEYS,
  PRODUCT_TYPE_PRESETS,
  STORAGE_LIMITS,
  getCategoryLabel,
  getTelHref,
  isUnreviewedPlace,
  normalizePhoneDisplay,
  type PlaceCategory,
  type PlaceItem,
  type VisitStatus,
} from '../types/place';
import { MapLocationPicker } from './MapLocationPicker';
import { PhotoUploader } from './PhotoUploader';
import { PriceRatingInput } from './PriceRating';
import { PromoPlatformIcon } from './PromoPlatformIcon';
import { ReceiptUploader } from './ReceiptUploader';
import { StarRatingInput } from './StarRating';
import { useSheetPullToDismiss } from '../hooks/useSheetPullToDismiss';
import type { AppTheme } from '../lib/theme';

export interface SelectExistingPlaceOptions {
  openReviewForm?: boolean;
  rating?: 1 | 2 | 3 | 4 | 5;
  priceRating?: 1 | 2 | 3 | 4 | 5;
  comment?: string;
}

interface AddPlaceModalProps {
  actor?: CloudActor | null;
  unverifiedEmail?: string | null;
  theme?: AppTheme;
  userCoords?: { lat: number; lng: number } | null;
  onUserCoordsDetected?: (coords: { lat: number; lng: number }) => void;
  defaultVisitStatus?: VisitStatus;
  defaultFavorite?: boolean;
  initialPrefill?: SharedPlacePrefill | null;
  knownRegions?: string[];
  existingPlaces?: PlaceItem[];
  myWishlistPlaceIds?: Set<string>;
  myReviewedPlaceIds?: Set<string>;
  onSelectExistingPlace?: (place: PlaceItem, options?: SelectExistingPlaceOptions) => void;
  onAddExistingToWishlist?: (place: PlaceItem) => Promise<void> | void;
  onRequestSignIn?: () => void;
  onClose: () => void;
  onCreated: (placeId: string, visitStatus: VisitStatus, isFavorite?: boolean) => void;
}

export const AddPlaceModal: React.FC<AddPlaceModalProps> = ({
  actor,
  unverifiedEmail = null,
  theme = 'black',
  userCoords = null,
  onUserCoordsDetected,
  defaultVisitStatus = 'catalog',
  defaultFavorite = false,
  initialPrefill = null,
  knownRegions = [],
  existingPlaces = [],
  myWishlistPlaceIds,
  myReviewedPlaceIds,
  onSelectExistingPlace,
  onAddExistingToWishlist,
  onRequestSignIn,
  onClose,
  onCreated,
}) => {
  const [modalMode, setModalMode] = useState<'form' | 'map_picker'>('form');
  const [visitStatus, setVisitStatus] = useState<VisitStatus>(
    actor
      ? initialPrefill
        ? 'catalog'
        : defaultVisitStatus
      : defaultVisitStatus === 'visited'
        ? 'visited'
        : 'catalog'
  );
  const [isFavorite, setIsFavorite] = useState<boolean>(
    actor ? defaultFavorite : false
  );

  const effectiveVisitStatus: VisitStatus = actor
    ? visitStatus
    : visitStatus === 'visited'
      ? 'visited'
      : 'catalog';

  const [smartInput, setSmartInput] = useState<string>(
    () =>
      initialPrefill?.mapsInput ||
      initialPrefill?.promoInput ||
      initialPrefill?.nameHint ||
      ''
  );
  const smartInputRef = useRef<HTMLInputElement | null>(null);
  const [quickClipboardHint, setQuickClipboardHint] = useState<string | null>(null);
  const prevSmartUrlSignatureRef = useRef<string>(
    `${initialPrefill?.mapsInput || ''}|${initialPrefill?.promoInput || ''}`
  );

  const [mapsInput, setMapsInput] = useState(initialPrefill?.mapsInput || '');
  const [cleanMapsUrl, setCleanMapsUrl] = useState('');
  const [resolvedMapsUrl, setResolvedMapsUrl] = useState('');
  const [resolvingLink, setResolvingLink] = useState(false);
  const [linkStatus, setLinkStatus] = useState<'idle' | 'valid' | 'invalid'>('idle');
  const [pasteHint, setPasteHint] = useState<string | null>(null);
  const mapsInputRef = useRef<HTMLInputElement | null>(null);

  const [promoInput, setPromoInput] = useState(initialPrefill?.promoInput || '');
  const [promoPasteHint, setPromoPasteHint] = useState<string | null>(null);
  const [resolvingSocial, setResolvingSocial] = useState(false);
  const promoInputRef = useRef<HTMLInputElement | null>(null);
  const noteTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  const [name, setName] = useState(() =>
    toTurkishTitleCase(initialPrefill?.nameHint || '').slice(0, STORAGE_LIMITS.NAME_MAX)
  );
  const [category, setCategory] = useState<PlaceCategory>('restaurant');
  const nameTouchedRef = useRef(false);
  const categoryTouchedRef = useRef(false);
  const locationTouchedRef = useRef(false);
  const cuisinesTouchedRef = useRef(false);
  const mapsTouchedRef = useRef(false);
  const promoTouchedRef = useRef(false);
  const phoneTouchedRef = useRef(false);
  const photosTouchedRef = useRef(false);

  const [autoFilling, setAutoFilling] = useState(false);
  const [searchCandidates, setSearchCandidates] = useState<AutoFillPlaceCandidate[]>([]);
  const [searchProvider, setSearchProvider] = useState<AutoFillProvider | undefined>(undefined);
  const [selectedCandidateIdx, setSelectedCandidateIdx] = useState<number | null>(null);
  const [showCandidatesList, setShowCandidatesList] = useState(false);
  const [autoFillInfo, setAutoFillInfo] = useState<{
    filledLabels: string[];
    noteSnippet: string;
    sourceLabel: string;
    error?: string;
  } | null>(null);
  const autoFillAbortRef = useRef<AbortController | null>(null);
  const autoFillSeqRef = useRef(0);
  const autoFilledNameRef = useRef('');
  const autoFilledMapsUrlRef = useRef('');
  const autoFilledPromoUrlRef = useRef('');
  const autoFilledPhoneRef = useRef('');
  const autoFilledPhotoRef = useRef('');
  const lastLookupKeyRef = useRef('');
  const activeManualLookupRef = useRef(false);

  const [phone, setPhone] = useState('');
  const [selectedCuisines, setSelectedCuisines] = useState<string[]>([]);
  const [customCuisineInput, setCustomCuisineInput] = useState('');
  const [locationArea, setLocationArea] = useState('');
  const [coords, setCoords] = useState<{ lat: number | null; lng: number | null }>({
    lat: null,
    lng: null,
  });

  const [rating, setRating] = useState<1 | 2 | 3 | 4 | 5>(5);
  const [priceRating, setPriceRating] = useState<1 | 2 | 3 | 4 | 5>(3);
  const [ratingTab, setRatingTab] = useState<'venue' | 'price'>('venue');
  const [comment, setComment] = useState(() => {
    const prefillHasInstagram = Boolean(
      initialPrefill?.promoInput &&
        extractPromoLinkInput(initialPrefill.promoInput).kind === 'instagram'
    );
    if (prefillHasInstagram) return '';
    return initialPrefill?.noteHint
      ? initialPrefill.noteHint.slice(0, STORAGE_LIMITS.COMMENT_MAX)
      : '';
  });
  const [notePasteHint, setNotePasteHint] = useState<string | null>(null);
  const [photos, setPhotos] = useState<string[]>([]);
  const [receiptImage, setReceiptImage] = useState('');
  const [receiptNote, setReceiptNote] = useState('');
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [uploadingReceipt, setUploadingReceipt] = useState(false);
  const [uploadingAutoPhoto, setUploadingAutoPhoto] = useState(false);
  const [photoCandidates, setPhotoCandidates] = useState<string[]>([]);
  const [activePhotoIdx, setActivePhotoIdx] = useState<number>(-1);
  const [fetchingAltPhoto, setFetchingAltPhoto] = useState(false);
  const [altPhotoNotice, setAltPhotoNotice] = useState<{
    tone: 'info' | 'warn';
    text: string;
  } | null>(null);
  const [photoQuotaBlocked, setPhotoQuotaBlocked] = useState(false);
  const altPhotoCacheRef = useRef<Map<string, string>>(new Map());
  const uploadingMedia =
    uploadingPhoto || uploadingReceipt || uploadingAutoPhoto || fetchingAltPhoto;
  const [customCategoryInput, setCustomCategoryInput] = useState('');
  const [addedCustomCategories, setAddedCustomCategories] = useState<string[]>([]);

  const [showDetailsEditor, setShowDetailsEditor] = useState(false);
  const [showMediaSection, setShowMediaSection] = useState(true);

  const smartClassification = useMemo(
    () => classifyUnifiedPlaceInput(smartInput),
    [smartInput]
  );

  const availableCategories = useMemo(() => {
    const builtInLower = new Set<string>();
    for (const k of BUILT_IN_CATEGORY_KEYS) {
      builtInLower.add(k.toLocaleLowerCase('tr'));
      builtInLower.add(CATEGORY_LABELS[k].toLocaleLowerCase('tr'));
    }
    const customMap = new Map<string, string>();
    const consider = (rawCat: string | null | undefined) => {
      const label = getCategoryLabel(rawCat).trim().slice(0, STORAGE_LIMITS.CATEGORY_MAX);
      if (!label) return;
      const lower = label.toLocaleLowerCase('tr');
      if (builtInLower.has(lower)) return;
      if (!customMap.has(lower)) {
        customMap.set(lower, label);
      }
    };
    for (const p of existingPlaces) consider(p.category);
    for (const c of addedCustomCategories) consider(c);
    consider(category);
    return [...BUILT_IN_CATEGORY_KEYS, ...Array.from(customMap.values())];
  }, [existingPlaces, addedCustomCategories, category]);

  const handleAddCustomCategory = () => {
    const clean = customCategoryInput.trim().slice(0, STORAGE_LIMITS.CATEGORY_MAX);
    if (!clean) return;
    categoryTouchedRef.current = true;
    const lower = clean.toLocaleLowerCase('tr');
    const matchedBuiltIn = BUILT_IN_CATEGORY_KEYS.find(
      (k) =>
        k.toLocaleLowerCase('tr') === lower ||
        CATEGORY_LABELS[k].toLocaleLowerCase('tr') === lower
    );
    if (matchedBuiltIn) {
      setCategory(matchedBuiltIn);
    } else {
      setAddedCustomCategories((prev) =>
        prev.some((c) => c.toLocaleLowerCase('tr') === lower) ? prev : [...prev, clean]
      );
      setCategory(clean);
    }
    setCustomCategoryInput('');
  };

  const [submitting, setSubmitting] = useState(false);
  const { backdropRef, sheetRef, headerRef, contentScrollRef } = useSheetPullToDismiss({
    onClose,
    disabled: submitting,
  });
  const [error, setError] = useState<string | null>(null);
  const [addingWishlistPlaceId, setAddingWishlistPlaceId] = useState<string | null>(null);
  const [overrideStrongDuplicate, setOverrideStrongDuplicate] = useState(false);
  const duplicateAlertRef = useRef<HTMLDivElement | null>(null);

  const trimmedPromoInput = promoInput.trim();
  const rawPreviewMapsUrl = resolvedMapsUrl || cleanMapsUrl;
  const previewMapsUrl = /^https?:\/\//i.test(rawPreviewMapsUrl) ? rawPreviewMapsUrl : '';
  const parsedPromo = trimmedPromoInput
    ? extractPromoLinkInput(trimmedPromoInput)
    : { url: null, platform: null, kind: null };
  const promoLinkStatus: 'idle' | 'valid' | 'invalid' = !trimmedPromoInput
    ? 'idle'
    : parsedPromo.url
      ? 'valid'
      : 'invalid';

  const duplicateCandidates = useMemo(
    () =>
      findPotentialDuplicatePlaces(existingPlaces, {
        name,
        locationArea,
        mapsUrl: cleanMapsUrl,
        resolvedMapsUrl,
        promoUrl: parsedPromo.url || '',
        lat: coords.lat,
        lng: coords.lng,
      }),
    [
      existingPlaces,
      name,
      locationArea,
      cleanMapsUrl,
      resolvedMapsUrl,
      parsedPromo.url,
      coords.lat,
      coords.lng,
    ]
  );

  const hasExactMatch = duplicateCandidates.some((c) => c.strength === 'exact');
  const hasStrongMatch = duplicateCandidates.some((c) => c.strength === 'strong');
  const hasStrongOrExactMatch = hasExactMatch || hasStrongMatch;
  const isDuplicateBlocked = hasExactMatch || (hasStrongMatch && !overrideStrongDuplicate);

  useEffect(() => {
    setOverrideStrongDuplicate(false);
  }, [name, locationArea, cleanMapsUrl, resolvedMapsUrl, parsedPromo.url]);

  useEffect(() => {
    if (linkStatus === 'invalid' || promoLinkStatus === 'invalid') {
      setShowDetailsEditor(true);
    }
  }, [linkStatus, promoLinkStatus]);

  const latestFormRef = useRef({
    name,
    category,
    locationArea,
    selectedCuisines,
    mapsInput,
    promoInput,
    phone,
    coords,
    comment,
    photos,
    effectiveVisitStatus,
  });
  latestFormRef.current = {
    name,
    category,
    locationArea,
    selectedCuisines,
    mapsInput,
    promoInput,
    phone,
    coords,
    comment,
    photos,
    effectiveVisitStatus,
  };

  useEffect(() => {
    return () => {
      autoFillAbortRef.current?.abort();
    };
  }, []);

  const resetUntouchedAutoFilledFields = (options?: { keepName?: boolean }) => {
    autoFillAbortRef.current?.abort();
    setAutoFilling(false);
    setAutoFillInfo(null);
    setSearchCandidates([]);
    setSearchProvider(undefined);
    setSelectedCandidateIdx(null);
    setShowCandidatesList(false);
    lastLookupKeyRef.current = '';

    if (!options?.keepName && !nameTouchedRef.current) {
      autoFilledNameRef.current = '';
      setName('');
    }
    if (!categoryTouchedRef.current) {
      setCategory('restaurant');
    }
    if (!locationTouchedRef.current) {
      setLocationArea('');
    }
    if (!cuisinesTouchedRef.current) {
      setSelectedCuisines([]);
    }
    if (!mapsTouchedRef.current) {
      autoFilledMapsUrlRef.current = '';
      setMapsInput('');
      setCleanMapsUrl('');
      setResolvedMapsUrl('');
      setCoords({ lat: null, lng: null });
    }
    if (!promoTouchedRef.current) {
      autoFilledPromoUrlRef.current = '';
      setPromoInput('');
    }
    if (!phoneTouchedRef.current) {
      autoFilledPhoneRef.current = '';
      setPhone('');
    }
    if (!photosTouchedRef.current) {
      autoFilledPhotoRef.current = '';
      setPhotos([]);
      setPhotoCandidates([]);
      setActivePhotoIdx(-1);
      setAltPhotoNotice(null);
      setPhotoQuotaBlocked(false);
      altPhotoCacheRef.current.clear();
    }
  };

  const applyAutoFillData = (
    data: {
      name?: string;
      category?: PlaceCategory | null;
      locationArea?: string;
      cuisineTypes?: string[];
      mapsUrl?: string;
      promoUrl?: string;
      phone?: string;
      noteSnippet?: string;
      photoDataUrl?: string;
      photoFromOgImage?: boolean;
      photoCandidates?: string[];
      lat?: number | null;
      lng?: number | null;
    },
    options: {
      source: 'name' | 'maps' | 'promo';
      sourceLabel: string;
      allowNameOverwrite?: boolean;
      forceCandidateOverwrite?: boolean;
    }
  ): { filledLabels: string[]; noteSnippet: string } => {
    const current = latestFormRef.current;
    const filledLabels: string[] = [];
    const force = Boolean(options.forceCandidateOverwrite);

    const nextName = data.name
      ? toTurkishTitleCase(data.name).slice(0, STORAGE_LIMITS.NAME_MAX)
      : '';
    if (
      nextName &&
      (force || !current.name.trim() || (options.allowNameOverwrite && !nameTouchedRef.current))
    ) {
      autoFilledNameRef.current = nextName;
      nameTouchedRef.current = false;
      setName((prev) => (prev.trim() && !options.allowNameOverwrite && !force ? prev : nextName));
      filledLabels.push('Mekân Adı');
    }

    if (data.category && (force || (!categoryTouchedRef.current && current.category !== data.category))) {
      categoryTouchedRef.current = false;
      setCategory(data.category);
      filledLabels.push('Mekân Türü');
    }

    const nextLocation = data.locationArea?.trim().slice(0, STORAGE_LIMITS.LOCATION_AREA_MAX) || '';
    if (nextLocation && (force || (!current.locationArea.trim() && !locationTouchedRef.current))) {
      locationTouchedRef.current = false;
      setLocationArea((prev) => (prev.trim() && !force ? prev : nextLocation));
      filledLabels.push('Bölge');
    }

    const nextCuisines = (data.cuisineTypes || []).slice(0, STORAGE_LIMITS.MAX_CUISINE_TYPES);
    if (
      nextCuisines.length > 0 &&
      (force || (current.selectedCuisines.length === 0 && !cuisinesTouchedRef.current))
    ) {
      cuisinesTouchedRef.current = false;
      setSelectedCuisines((prev) => (prev.length > 0 && !force ? prev : nextCuisines));
      filledLabels.push('Ürün Çeşidi');
    }

    const nextMaps = data.mapsUrl?.trim() || '';
    if (nextMaps && (force || (!current.mapsInput.trim() && !mapsTouchedRef.current))) {
      autoFilledMapsUrlRef.current = nextMaps;
      mapsTouchedRef.current = false;
      setMapsInput((prev) => (prev.trim() && !force ? prev : nextMaps));
      filledLabels.push('Harita Linki');
    }

    const nextPromo = data.promoUrl?.trim() || '';
    if (nextPromo && (force || (!current.promoInput.trim() && !promoTouchedRef.current))) {
      autoFilledPromoUrlRef.current = nextPromo;
      promoTouchedRef.current = false;
      setPromoInput((prev) => (prev.trim() && !force ? prev : nextPromo));
      filledLabels.push('Sosyal Medya');
    }

    const nextPhone = normalizePhoneDisplay(data.phone);
    if (nextPhone && (force || (!current.phone.trim() && !phoneTouchedRef.current))) {
      autoFilledPhoneRef.current = nextPhone;
      phoneTouchedRef.current = false;
      setPhone((prev) => (prev.trim() && !force ? prev : nextPhone));
      filledLabels.push('Telefon');
    }

    if (
      isValidCoordinatePair(data.lat, data.lng) &&
      !isKnownBogusGoogleCenter(data.lat as number, data.lng as number) &&
      (force || (current.coords.lat === null && current.coords.lng === null))
    ) {
      setCoords({ lat: data.lat as number, lng: data.lng as number });
    }

    const isInstagramSource =
      options.source === 'promo' ||
      Boolean(data.promoUrl && extractPromoLinkInput(data.promoUrl).kind === 'instagram') ||
      Boolean(current.promoInput && extractPromoLinkInput(current.promoInput).kind === 'instagram');

    const snippet = isInstagramSource ? '' : data.noteSnippet?.trim() || '';
    if (snippet && current.effectiveVisitStatus !== 'visited' && !current.comment.trim()) {
      setComment((prev) => (prev.trim() ? prev : snippet.slice(0, STORAGE_LIMITS.COMMENT_MAX)));
      filledLabels.push('Not');
    }

    const rawPhoto = data.photoDataUrl?.trim() || '';
    const canAttachAutoPhoto =
      Boolean(rawPhoto) &&
      !photosTouchedRef.current &&
      (current.photos.length === 0 ||
        (force &&
          current.photos.length === 1 &&
          current.photos[0] === autoFilledPhotoRef.current));

    const incomingPhotoCandidates = Array.isArray(data.photoCandidates)
      ? data.photoCandidates
          .filter((item) => typeof item === 'string' && item.trim().length > 0)
          .slice(0, 3)
      : [];
    if (incomingPhotoCandidates.length > 0 && !photosTouchedRef.current) {
      setPhotoCandidates(incomingPhotoCandidates);
      setAltPhotoNotice(null);
      setPhotoQuotaBlocked(false);
      if (rawPhoto && !data.photoFromOgImage) {
        setActivePhotoIdx(0);
      } else {
        setActivePhotoIdx(-1);
      }
    } else if (force && incomingPhotoCandidates.length === 0 && !photosTouchedRef.current) {
      setPhotoCandidates([]);
      setActivePhotoIdx(-1);
      setAltPhotoNotice(null);
    }

    if (canAttachAutoPhoto) {
      filledLabels.push('Fotoğraf');
      if (incomingPhotoCandidates.length > 0 && !data.photoFromOgImage) {
        altPhotoCacheRef.current.set(incomingPhotoCandidates[0], rawPhoto);
      }
      autoFilledPhotoRef.current = rawPhoto;
      setPhotos([rawPhoto]);
    }

    if (filledLabels.length > 0 || snippet) {
      setAutoFillInfo({
        filledLabels: Array.from(new Set(filledLabels)),
        noteSnippet: snippet,
        sourceLabel: options.sourceLabel,
      });
    }

    return { filledLabels, noteSnippet: snippet };
  };

  const canTryAlternatePhoto =
    Boolean(actor) &&
    (photoCandidates.length >= 2 || (photoCandidates.length === 1 && activePhotoIdx === -1));

  const handleTryAlternatePhoto = async () => {
    if (!actor || fetchingAltPhoto || uploadingAutoPhoto || photoCandidates.length === 0) return;

    const nextIdx =
      activePhotoIdx < 0
        ? 0
        : (activePhotoIdx + 1) % photoCandidates.length;
    const candidateName = photoCandidates[nextIdx];
    if (!candidateName) return;

    const cached = altPhotoCacheRef.current.get(candidateName);
    if (cached) {
      setActivePhotoIdx(nextIdx);
      setPhotos((prev) => {
        if (prev.length === 0) {
          autoFilledPhotoRef.current = cached;
          return [cached];
        }
        const replaced = [...prev];
        replaced[0] = cached;
        autoFilledPhotoRef.current = cached;
        return replaced;
      });
      setAltPhotoNotice({
        tone: 'info',
        text: `Önbellekten gösterildi (${nextIdx + 1}/${photoCandidates.length}) — ek kota harcanmadı.`,
      });
      return;
    }

    if (photoQuotaBlocked) {
      setAltPhotoNotice({
        tone: 'warn',
        text: 'Google fotoğraf kotası dolu veya kapalı olduğu için yeni deneme yapılamıyor.',
      });
      return;
    }

    setFetchingAltPhoto(true);
    setAltPhotoNotice(null);
    try {
      const token = await auth.currentUser?.getIdToken().catch(() => null);
      const res = await fetchAlternateGooglePlacePhoto(candidateName, token);
      if (res.quotaDenied || res.zeroGoogle) {
        setPhotoQuotaBlocked(true);
        setAltPhotoNotice({
          tone: 'warn',
          text: res.error || 'Google fotoğraf kotası dolu olduğu için yeni deneme durduruldu.',
        });
        return;
      }
      if (!res.photoDataUrl) {
        setActivePhotoIdx(nextIdx);
        setAltPhotoNotice({
          tone: 'warn',
          text:
            res.error ||
            'Bu aday fotoğraf uygun değildi; tekrar tıklayıp sıradakini deneyebilirsiniz.',
        });
        return;
      }

      // Keep validated data URL in memory for crisp instant preview; R2 WebP upload happens only when user clicks Save
      const previewDataUrl = res.photoDataUrl;
      altPhotoCacheRef.current.set(candidateName, previewDataUrl);
      setActivePhotoIdx(nextIdx);
      setPhotos((prev) => {
        if (prev.length === 0) {
          autoFilledPhotoRef.current = previewDataUrl;
          return [previewDataUrl];
        }
        const replaced = [...prev];
        replaced[0] = previewDataUrl;
        autoFilledPhotoRef.current = previewDataUrl;
        return replaced;
      });

      if (typeof res.dailyRemaining === 'number' && res.dailyRemaining <= 5) {
        setAltPhotoNotice({
          tone: 'warn',
          text: `Fotoğraf güncellendi (${nextIdx + 1}/${photoCandidates.length}). Uyarı: Günlük foto kotası azalıyor (${res.dailyRemaining}/${res.dailyLimit ?? 50} kaldı).`,
        });
      } else if (typeof res.quotaRemaining === 'number' && res.quotaRemaining <= 150) {
        setAltPhotoNotice({
          tone: 'warn',
          text: `Fotoğraf güncellendi (${nextIdx + 1}/${photoCandidates.length}). Uyarı: Aylık foto kotası azalıyor (${res.quotaRemaining} kaldı).`,
        });
      } else {
        setAltPhotoNotice({
          tone: 'info',
          text: `Fotoğraf güncellendi (${nextIdx + 1}/${photoCandidates.length}) — kaydettiğinizde yüklenecek.`,
        });
      }
    } catch (err) {
      setAltPhotoNotice({
        tone: 'warn',
        text:
          err instanceof Error && err.message.trim()
            ? err.message
            : 'Fotoğraf önizlemesi hazırlanamadı. Biraz sonra tekrar deneyin.',
      });
    } finally {
      setFetchingAltPhoto(false);
    }
  };

  const getProviderSourceLabel = (
    provider: AutoFillProvider | undefined,
    fallbackSource: 'name' | 'maps' | 'promo'
  ): string => {
    if (provider === 'openstreetmap') return 'OpenStreetMap';
    if (provider === 'google_places') return 'Google Places';
    if (provider === 'gemini_lite') return 'Akıllı Ayrıştırma';
    if (provider === 'gemini') return 'Google Arama';
    return fallbackSource === 'maps'
      ? 'Google Haritalar'
      : fallbackSource === 'promo'
        ? 'Sosyal Medya'
        : 'Google Arama';
  };

  const handleSelectCandidate = (candidate: AutoFillPlaceCandidate, idx: number) => {
    setSelectedCandidateIdx(idx);
    setShowCandidatesList(false);
    applyAutoFillData(candidate, {
      source: 'name',
      sourceLabel: getProviderSourceLabel(searchProvider, 'name'),
      allowNameOverwrite: true,
      forceCandidateOverwrite: true,
    });
  };

  const handleConfirmMapCandidate = async (
    candidate: AutoFillPlaceCandidate,
    options?: { quickAddToWishlist?: boolean }
  ) => {
    setError(null);

    if (!actor) {
      setError(
        unverifiedEmail
          ? 'Mekân eklemek için önce e-posta doğrulamasını tamamlayın.'
          : 'Mekân eklemek için giriş yapmanız veya kayıt olmanız gerekiyor.'
      );
      onRequestSignIn?.();
      return;
    }

    let quickAddConflictMessage: string | null = null;
    if (options?.quickAddToWishlist) {
      const dupes = findPotentialDuplicatePlaces(existingPlaces, {
        name: candidate.name,
        locationArea: candidate.locationArea,
        mapsUrl: candidate.mapsUrl,
        promoUrl: candidate.promoUrl,
        lat: candidate.lat,
        lng: candidate.lng,
      });
      const exactDupe = dupes.find((d) => d.strength === 'exact');
      if (exactDupe && onSelectExistingPlace) {
        onSelectExistingPlace(exactDupe.place);
        return;
      }

      if (dupes.some((d) => d.strength === 'exact' || d.strength === 'strong')) {
        quickAddConflictMessage =
          'Benzer isimli veya aynı konumda bir kayıt zaten var. Aşağıdaki uyarıyı kontrol edip mevcut kayda devam edebilir veya farklı bir işletmeyse onaylayıp ekleyebilirsiniz.';
      } else {
        try {
          const cleanName = toTurkishTitleCase(candidate.name).slice(0, STORAGE_LIMITS.NAME_MAX);
          const cleanCuisines = (candidate.cuisineTypes || []).slice(
            0,
            STORAGE_LIMITS.MAX_CUISINE_TYPES
          );
          const placeId = await createPlace(actor, {
            name: cleanName,
            category: candidate.category || 'restaurant',
            visitStatus: 'wishlist',
            isFavorite: false,
            cuisineTypes: cleanCuisines,
            cuisineType: cleanCuisines.join(', '),
            locationArea: (candidate.locationArea || '').slice(
              0,
              STORAGE_LIMITS.LOCATION_AREA_MAX
            ),
            lat:
              isValidCoordinatePair(candidate.lat, candidate.lng) &&
              !isKnownBogusGoogleCenter(candidate.lat as number, candidate.lng as number)
                ? (candidate.lat as number)
                : null,
            lng:
              isValidCoordinatePair(candidate.lat, candidate.lng) &&
              !isKnownBogusGoogleCenter(candidate.lat as number, candidate.lng as number)
                ? (candidate.lng as number)
                : null,
            mapsUrl: (candidate.mapsUrl || '').slice(0, STORAGE_LIMITS.MAPS_URL_MAX),
            promoUrl: (candidate.promoUrl || '').slice(0, STORAGE_LIMITS.PROMO_URL_MAX),
            phone: normalizePhoneDisplay(candidate.phone) || undefined,
            initialComment: '',
            photos: [],
          });
          onCreated(placeId, 'wishlist', false);
          return;
        } catch (err) {
          setError(formatFriendlyFirestoreError(err, 'Mekân listeye eklenemedi.'));
          return;
        }
      }
    }

    nameTouchedRef.current = false;
    categoryTouchedRef.current = false;
    locationTouchedRef.current = false;
    cuisinesTouchedRef.current = false;
    mapsTouchedRef.current = false;
    promoTouchedRef.current = false;
    phoneTouchedRef.current = false;

    autoFilledMapsUrlRef.current = candidate.mapsUrl?.trim() || '';
    autoFilledPromoUrlRef.current = candidate.promoUrl?.trim() || '';
    autoFilledPhoneRef.current = normalizePhoneDisplay(candidate.phone);
    lastLookupKeyRef.current = JSON.stringify([
      candidate.name.trim().toLocaleLowerCase('tr'),
      candidate.mapsUrl?.trim() || '',
      candidate.promoUrl?.trim() || '',
    ]);

    const displayInput =
      candidate.mapsUrl?.trim() ||
      candidate.promoUrl?.trim() ||
      toTurkishTitleCase(candidate.name).slice(0, STORAGE_LIMITS.NAME_MAX);
    prevSmartUrlSignatureRef.current = `${candidate.mapsUrl?.trim() || ''}|${candidate.promoUrl?.trim() || ''}`;
    setSmartInput(displayInput);

    applyAutoFillData(candidate, {
      source: 'maps',
      sourceLabel: 'Haritadan Seçim',
      allowNameOverwrite: true,
      forceCandidateOverwrite: true,
    });
    if (quickAddConflictMessage) {
      setError(quickAddConflictMessage);
    }
    setModalMode('form');
  };

  const runSmartAutoFill = async (params: {
    source: 'name' | 'maps' | 'promo';
    nameHint?: string;
    mapsUrl?: string;
    promoUrl?: string;
    locationHint?: string;
    descriptionHint?: string;
    manual?: boolean;
  }) => {
    const cleanName = params.nameHint?.trim() || '';
    const cleanMaps = params.mapsUrl?.trim() || '';
    const cleanPromo = params.promoUrl?.trim() || '';
    const lookupKey = JSON.stringify([
      cleanName.toLocaleLowerCase('tr'),
      cleanMaps,
      cleanPromo,
    ]);

    if (!params.manual && activeManualLookupRef.current) {
      return;
    }
    if (!params.manual && lookupKey === lastLookupKeyRef.current) {
      return;
    }
    if (cleanName.length < 2 && !cleanMaps && !cleanPromo) {
      return;
    }

    if (params.manual) {
      activeManualLookupRef.current = true;
    }
    lastLookupKeyRef.current = lookupKey;
    autoFillAbortRef.current?.abort();
    const controller = new AbortController();
    autoFillAbortRef.current = controller;
    const seq = ++autoFillSeqRef.current;

    const fallbackLabel =
      params.source === 'maps'
        ? 'Google Haritalar'
        : params.source === 'promo'
          ? 'Sosyal Medya'
          : 'Google Arama';

    setAutoFilling(true);
    setSearchCandidates([]);
    setSearchProvider(undefined);
    setSelectedCandidateIdx(null);
    setShowCandidatesList(false);
    if (params.manual) {
      setAutoFillInfo(null);
    }

    try {
      const result = await fetchPlaceAutoFill(
        {
          name: cleanName,
          mapsUrl: cleanMaps,
          promoUrl: cleanPromo,
          locationHint: params.locationHint,
          descriptionHint: params.descriptionHint,
          knownRegions,
          userLat: userCoords?.lat ?? null,
          userLng: userCoords?.lng ?? null,
        },
        controller.signal
      );

      if (controller.signal.aborted || seq !== autoFillSeqRef.current) {
        return;
      }

      const resolvedSourceLabel = getProviderSourceLabel(result.provider, params.source);

      if (result.error) {
        setAutoFillInfo({
          filledLabels: [],
          noteSnippet: '',
          sourceLabel: fallbackLabel,
          error: result.error,
        });
        return;
      }

      if (!result.found || result.candidates.length === 0) {
        if (params.manual) {
          const current = latestFormRef.current;
          const alreadyResolvedFromMaps =
            (params.source === 'maps' || Boolean(cleanMaps)) &&
            current.name.trim().length >= 2 &&
            Boolean(
              current.locationArea.trim() ||
                (current.coords.lat !== null && current.coords.lng !== null) ||
                current.phone.trim() ||
                current.photos.length > 0
            );
          if (alreadyResolvedFromMaps) {
            const existingFilledLabels = [
              current.name.trim() ? 'Mekân Adı' : '',
              current.locationArea.trim() ? 'Bölge' : '',
              current.phone.trim() ? 'Telefon' : '',
              current.photos.length > 0 ? 'Fotoğraf' : '',
            ].filter(Boolean);
            setAutoFillInfo({
              filledLabels: existingFilledLabels,
              noteSnippet: '',
              sourceLabel: 'Google Haritalar',
            });
          } else {
            setAutoFillInfo({
              filledLabels: [],
              noteSnippet: '',
              sourceLabel: resolvedSourceLabel,
              error: 'Bu mekân için eşleşen sonuç bulunamadı. Alanları alttaki Düzenle bölümünden elle tamamlayabilirsiniz.',
            });
          }
        }
        return;
      }

      setSearchCandidates(result.candidates);
      setSearchProvider(result.provider);

      if (
        result.candidates.length > 1 &&
        (params.source === 'name' ||
          (params.source === 'maps' &&
            !latestFormRef.current.locationArea.trim() &&
            !params.locationHint?.trim()))
      ) {
        setAutoFillInfo(null);
        setShowCandidatesList(true);
        return;
      }

      setSelectedCandidateIdx(0);
      setShowCandidatesList(false);
      applyAutoFillData(result.candidates[0], {
        source: params.source,
        sourceLabel: resolvedSourceLabel,
        allowNameOverwrite: params.source === 'maps' || params.source === 'promo' || params.manual,
      });
    } finally {
      if (!controller.signal.aborted && seq === autoFillSeqRef.current) {
        activeManualLookupRef.current = false;
        setAutoFilling(false);
      }
    }
  };

  useEffect(() => {
    const trimmed = mapsInput.trim();
    if (!trimmed) {
      setCleanMapsUrl('');
      setResolvedMapsUrl('');
      setLinkStatus('idle');
      setResolvingLink(false);
      setCoords({ lat: null, lng: null });
      return;
    }

    const { url, sharedLabel } = extractSharedMapsInput(trimmed);
    if (!url) {
      setCleanMapsUrl('');
      setResolvedMapsUrl('');
      setLinkStatus('invalid');
      setResolvingLink(false);
      setCoords({ lat: null, lng: null });
      return;
    }

    setCleanMapsUrl(url);
    setLinkStatus('valid');
    setPasteHint(null);

    if (trimmed === autoFilledMapsUrlRef.current) {
      setResolvedMapsUrl(url);
      setResolvingLink(false);
      return;
    }

    setResolvedMapsUrl('');
    setCoords({ lat: null, lng: null });

    if (sharedLabel && !latestFormRef.current.name.trim() && !nameTouchedRef.current) {
      const trimmedLabel = toTurkishTitleCase(sharedLabel).slice(0, STORAGE_LIMITS.NAME_MAX);
      autoFilledNameRef.current = trimmedLabel;
      setName(trimmedLabel);
    }

    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setResolvingLink(true);
      try {
        const resolved = await resolveGoogleMapsLink(trimmed, controller.signal, {
          name: latestFormRef.current.name.trim(),
          locationArea: latestFormRef.current.locationArea.trim(),
        });
        if (controller.signal.aborted) return;

        if (resolved?.resolvedUrl) {
          setResolvedMapsUrl(resolved.resolvedUrl);
        }

        const resolvedName = (resolved?.name || sharedLabel || '').trim();
        const resolvedArea = (resolved?.locationArea || '').trim();
        const localInferred = inferPlaceMetadataFromText([resolvedName, resolvedArea], knownRegions);

        applyAutoFillData(
          {
            name: resolvedName,
            locationArea: resolvedArea || localInferred.locationArea,
            category: localInferred.category,
            cuisineTypes: localInferred.cuisineTypes,
            phone: resolved?.phone,
            photoDataUrl: resolved?.photoDataUrl,
            photoFromOgImage: resolved?.photoFromOgImage,
            photoCandidates: resolved?.photoCandidates,
            lat: typeof resolved?.lat === 'number' ? resolved.lat : null,
            lng: typeof resolved?.lng === 'number' ? resolved.lng : null,
          },
          {
            source: 'maps',
            sourceLabel: 'Google Haritalar',
          }
        );

        const hasResolvedCoords =
          typeof resolved?.lat === 'number' && typeof resolved?.lng === 'number';
        if (
          !activeManualLookupRef.current &&
          (!resolvedName || !resolvedArea || !hasResolvedCoords)
        ) {
          void runSmartAutoFill({
            source: 'maps',
            nameHint: resolvedName || latestFormRef.current.name.trim(),
            mapsUrl: resolved?.resolvedUrl || url,
            promoUrl: parsedPromo.url || undefined,
            locationHint: resolvedArea || latestFormRef.current.locationArea.trim(),
          });
        }
      } finally {
        if (!controller.signal.aborted) {
          setResolvingLink(false);
        }
      }
    }, 250);

    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [mapsInput]);

  useEffect(() => {
    if (!trimmedPromoInput || !parsedPromo.url) {
      setResolvingSocial(false);
      return;
    }

    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      let resolvedName = '';
      let resolvedArea = '';
      let resolvedSnippet = '';
      let resolvedUrl = parsedPromo.url || '';

      if (parsedPromo.kind === 'instagram') {
        setResolvingSocial(true);
        try {
          const resolved = await resolveSocialLink(
            trimmedPromoInput,
            knownRegions,
            controller.signal
          );
          if (controller.signal.aborted) return;

          if (resolved) {
            resolvedName = resolved.name;
            resolvedArea = resolved.locationArea;
            resolvedSnippet = resolved.noteSnippet;
            resolvedUrl = resolved.resolvedUrl || resolvedUrl;

            applyAutoFillData(
              {
                name: resolved.name,
                category: resolved.category,
                locationArea: resolved.locationArea,
                cuisineTypes: resolved.cuisineTypes,
                mapsUrl: resolved.mapsUrl,
                promoUrl: resolved.resolvedUrl || resolvedUrl,
                noteSnippet: '',
              },
              {
                source: 'promo',
                sourceLabel: 'Instagram',
              }
            );
          }
        } finally {
          if (!controller.signal.aborted) {
            setResolvingSocial(false);
          }
        }
      }

      const alreadyHasCoreDetails =
        Boolean(resolvedName || latestFormRef.current.name.trim()) &&
        Boolean(resolvedArea || latestFormRef.current.locationArea.trim()) &&
        Boolean(latestFormRef.current.mapsInput.trim());

      if (
        !controller.signal.aborted &&
        trimmedPromoInput !== autoFilledPromoUrlRef.current &&
        !alreadyHasCoreDetails
      ) {
        void runSmartAutoFill({
          source: 'promo',
          nameHint: resolvedName || latestFormRef.current.name.trim(),
          mapsUrl: latestFormRef.current.mapsInput.trim() || undefined,
          promoUrl: resolvedUrl,
          locationHint: resolvedArea || latestFormRef.current.locationArea.trim(),
          descriptionHint: resolvedSnippet,
        });
      }
    }, 280);

    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [trimmedPromoInput, parsedPromo.kind, parsedPromo.url, knownRegions]);

  useEffect(() => {
    const trimmed = name.trim();
    if (!trimmed) {
      if (!cleanMapsUrl && !parsedPromo.url) {
        setAutoFillInfo(null);
        setSearchCandidates([]);
        setSelectedCandidateIdx(null);
        setShowCandidatesList(false);
      }
      return;
    }

    if (trimmed.length >= 3) {
      const localInferred = inferPlaceMetadataFromText([trimmed], knownRegions);
      if (localInferred.category && !categoryTouchedRef.current) {
        setCategory(localInferred.category);
      }
      if (
        localInferred.cuisineTypes.length > 0 &&
        !cuisinesTouchedRef.current &&
        latestFormRef.current.selectedCuisines.length === 0
      ) {
        setSelectedCuisines(localInferred.cuisineTypes.slice(0, STORAGE_LIMITS.MAX_CUISINE_TYPES));
      }
      if (
        localInferred.locationArea &&
        !locationTouchedRef.current &&
        !latestFormRef.current.locationArea.trim()
      ) {
        setLocationArea(localInferred.locationArea.slice(0, STORAGE_LIMITS.LOCATION_AREA_MAX));
      }
    }
  }, [name, knownRegions, cleanMapsUrl, parsedPromo.url]);

  const applyUnifiedInput = (
    rawText: string,
    options?: { fromClipboard?: boolean; autoSearchName?: boolean }
  ): boolean => {
    setError(null);
    setQuickClipboardHint(null);
    setSmartInput(rawText);

    const classified = classifyUnifiedPlaceInput(rawText);
    const nextSignature = `${classified.mapsInput || ''}|${classified.promoInput || ''}`;
    const urlSignatureChanged = nextSignature !== prevSmartUrlSignatureRef.current;

    if (classified.kind === 'empty') {
      prevSmartUrlSignatureRef.current = '|';
      mapsTouchedRef.current = false;
      promoTouchedRef.current = false;
      resetUntouchedAutoFilledFields();
      return false;
    }

    if (classified.kind === 'invalid_url') {
      if (urlSignatureChanged) {
        prevSmartUrlSignatureRef.current = '|';
        mapsTouchedRef.current = false;
        promoTouchedRef.current = false;
        resetUntouchedAutoFilledFields();
      }
      if (options?.fromClipboard) {
        setQuickClipboardHint(
          'Panodaki bağlantı tanınamadı. Google Haritalar veya sosyal medya bağlantısı kopyalayıp deneyin.'
        );
      }
      return false;
    }

    if (classified.kind === 'name') {
      const nextName = (classified.nameHint || '').slice(0, STORAGE_LIMITS.NAME_MAX);
      const prevFilledLower = autoFilledNameRef.current.trim().toLocaleLowerCase('tr');
      const nextNameLower = nextName.trim().toLocaleLowerCase('tr');
      const switchedNameFromAutoFill =
        Boolean(prevFilledLower) && nextNameLower !== prevFilledLower;

      if (prevSmartUrlSignatureRef.current !== '|' || switchedNameFromAutoFill) {
        prevSmartUrlSignatureRef.current = '|';
        mapsTouchedRef.current = false;
        promoTouchedRef.current = false;
        resetUntouchedAutoFilledFields({ keepName: true });
      } else if (autoFillInfo?.error) {
        setAutoFillInfo(null);
      }

      if (!nameTouchedRef.current) {
        autoFilledNameRef.current = '';
        setName(nextName);
      }
      if ((options?.fromClipboard || options?.autoSearchName) && nextName.length >= 2) {
        void runSmartAutoFill({
          source: 'name',
          nameHint: nextName,
          locationHint:
            switchedNameFromAutoFill && !locationTouchedRef.current
              ? undefined
              : latestFormRef.current.locationArea.trim() || undefined,
          manual: true,
        });
      }
      return true;
    }

    // Link detected (maps, social, or both)
    if (urlSignatureChanged) {
      prevSmartUrlSignatureRef.current = nextSignature;
      mapsTouchedRef.current = false;
      promoTouchedRef.current = false;
      resetUntouchedAutoFilledFields();
    }

    if (classified.mapsInput) {
      autoFilledMapsUrlRef.current = '';
      setMapsInput(classified.mapsInput);
      setPasteHint(null);
    }
    if (classified.promoInput) {
      autoFilledPromoUrlRef.current = '';
      setPromoInput(classified.promoInput);
      setPromoPasteHint(null);
    }
    if (classified.nameHint && !nameTouchedRef.current) {
      const titled = toTurkishTitleCase(classified.nameHint).slice(0, STORAGE_LIMITS.NAME_MAX);
      autoFilledNameRef.current = titled;
      setName(titled);
    }
    const isInstagramClassification = Boolean(
      classified.promoInput && extractPromoLinkInput(classified.promoInput).kind === 'instagram'
    );
    if (
      !isInstagramClassification &&
      classified.noteHint &&
      effectiveVisitStatus !== 'visited' &&
      !latestFormRef.current.comment.trim()
    ) {
      setComment(classified.noteHint.slice(0, STORAGE_LIMITS.COMMENT_MAX));
    }

    return true;
  };

  const handleClearSmartInput = () => {
    setError(null);
    setQuickClipboardHint(null);
    setSmartInput('');
    prevSmartUrlSignatureRef.current = '|';
    nameTouchedRef.current = false;
    categoryTouchedRef.current = false;
    locationTouchedRef.current = false;
    cuisinesTouchedRef.current = false;
    mapsTouchedRef.current = false;
    promoTouchedRef.current = false;
    photosTouchedRef.current = false;
    resetUntouchedAutoFilledFields();
    smartInputRef.current?.focus();
  };

  const handleSmartQuickPasteFromClipboard = async () => {
    setError(null);
    setQuickClipboardHint(null);

    if (!navigator.clipboard?.readText) {
      setQuickClipboardHint(
        'Tarayıcı tek tıkla pano erişimine izin vermiyor. Kutu seçildi — Ctrl+V (Mac’te Cmd+V) veya basılı tutup Yapıştır yapabilirsiniz.'
      );
      smartInputRef.current?.focus();
      smartInputRef.current?.select();
      return;
    }

    try {
      const clipText = (await navigator.clipboard.readText()).trim();
      if (!clipText) {
        setQuickClipboardHint(
          'Panoda kopyalanmış link veya metin bulunamadı. Google Haritalar veya sosyal medyadan link kopyalayıp tekrar deneyin.'
        );
        return;
      }
      applyUnifiedInput(clipText, { fromClipboard: true });
    } catch {
      setQuickClipboardHint(
        'Tarayıcı tek tıkla pano erişimini kısıtladı. Kutu seçildi — Ctrl+V (Mac’te Cmd+V) veya basılı tutup Yapıştır yapabilirsiniz.'
      );
      smartInputRef.current?.focus();
      smartInputRef.current?.select();
    }
  };

  useEffect(() => {
    const isFreshEmptyForm =
      !initialPrefill && !smartInput.trim() && !mapsInput && !promoInput && !name;
    if (!isFreshEmptyForm) return;

    const onDocPaste = (e: ClipboardEvent) => {
      if (e.defaultPrevented) return;
      const active = document.activeElement as HTMLElement | null;
      if (
        active &&
        (active.tagName === 'INPUT' ||
          active.tagName === 'TEXTAREA' ||
          active.tagName === 'SELECT' ||
          active.isContentEditable)
      ) {
        return;
      }

      const items = e.clipboardData?.items;
      if (items) {
        for (const item of Array.from(items)) {
          if (item.kind === 'file' && item.type.startsWith('image/')) {
            return;
          }
        }
      }

      const pastedText = e.clipboardData?.getData('text') || '';
      if (!pastedText.trim()) return;
      if (applyUnifiedInput(pastedText, { fromClipboard: true })) {
        e.preventDefault();
      }
    };

    document.addEventListener('paste', onDocPaste);
    return () => document.removeEventListener('paste', onDocPaste);
  }, [initialPrefill, smartInput, mapsInput, promoInput, name, actor]);

  const handlePasteFromClipboard = async () => {
    setError(null);
    setPasteHint(null);

    if (navigator.clipboard?.readText) {
      try {
        const clipText = await navigator.clipboard.readText();
        if (clipText.trim()) {
          const { url } = extractSharedMapsInput(clipText);
          if (!url) {
            setPasteHint('Panodaki metin geçerli bir Google Haritalar bağlantısı içermiyor.');
            return;
          }
          mapsTouchedRef.current = true;
          autoFilledMapsUrlRef.current = '';
          setMapsInput(clipText.trim());
          return;
        }
        setPasteHint('Panoda kopyalanmış metin yok. Bağlantıyı doğrudan kutuya yapıştırabilirsiniz.');
      } catch {
        setPasteHint(
          'Tarayıcı tek tıkla pano erişimine izin vermedi. Kutu seçildi — Ctrl+V (Mac’te Cmd+V) veya sağ tık → Yapıştır yapabilirsiniz.'
        );
      }
    } else {
      setPasteHint(
        'Kutu seçildi — Ctrl+V (Mac’te Cmd+V) veya sağ tık → Yapıştır ile yapıştırabilirsiniz.'
      );
    }

    mapsInputRef.current?.focus();
    mapsInputRef.current?.select();
  };

  const handlePastePromoFromClipboard = async () => {
    setError(null);
    setPromoPasteHint(null);

    if (navigator.clipboard?.readText) {
      try {
        const clipText = await navigator.clipboard.readText();
        if (clipText.trim()) {
          const parsed = extractPromoLinkInput(clipText);
          if (!parsed.url) {
            setPromoPasteHint('Panodaki metin geçerli bir sosyal medya veya web bağlantısı içermiyor.');
            return;
          }
          promoTouchedRef.current = true;
          autoFilledPromoUrlRef.current = '';
          setPromoInput(parsed.url);
          return;
        }
        setPromoPasteHint('Panoda kopyalanmış metin yok. Bağlantıyı doğrudan kutuya yapıştırabilirsiniz.');
      } catch {
        setPromoPasteHint(
          'Tarayıcı tek tıkla pano erişimine izin vermedi. Kutu seçildi — Ctrl+V (Mac’te Cmd+V) veya sağ tık → Yapıştır yapabilirsiniz.'
        );
      }
    } else {
      setPromoPasteHint(
        'Kutu seçildi — Ctrl+V (Mac’te Cmd+V) veya sağ tık → Yapıştır ile yapıştırabilirsiniz.'
      );
    }

    promoInputRef.current?.focus();
    promoInputRef.current?.select();
  };

  const handlePasteNoteFromClipboard = async () => {
    setError(null);
    setNotePasteHint(null);

    if (!navigator.clipboard?.readText) {
      setNotePasteHint(
        'Kutu seçildi — Ctrl+V (Mac’te Cmd+V) veya sağ tık → Yapıştır ile notunuzu yapıştırabilirsiniz.'
      );
      noteTextareaRef.current?.focus();
      return;
    }

    try {
      const clipText = (await navigator.clipboard.readText()).trim();
      if (!clipText) {
        setNotePasteHint('Panoda kopyalanmış not metni bulunamadı.');
        return;
      }
      const cleanNote = extractCleanNoteFromClipboardText(clipText);
      if (!cleanNote) {
        setNotePasteHint('Panoda yalnızca bağlantı var; buraya sadece isteğe bağlı not metni yapıştırılabilir.');
        return;
      }
      setComment((prev) =>
        (prev.trim() ? `${prev.trim()}\n${cleanNote}` : cleanNote).slice(0, STORAGE_LIMITS.COMMENT_MAX)
      );
    } catch {
      setNotePasteHint(
        'Tarayıcı tek tıkla pano erişimine izin vermedi. Kutu seçildi — Ctrl+V (Mac’te Cmd+V) veya sağ tık → Yapıştır yapabilirsiniz.'
      );
      noteTextareaRef.current?.focus();
    }
  };

  const triggerSmartLookup = () => {
    if (autoFilling) return;

    if (smartClassification.kind === 'invalid_url') {
      setError('Girilen bağlantı tanınamadı. Geçerli bir Google Haritalar veya sosyal medya bağlantısı ya da mekân adı girin.');
      return;
    }

    const activeName =
      smartClassification.kind === 'name'
        ? smartClassification.nameHint?.trim() || name.trim()
        : name.trim();

    if (activeName.length < 2 && !cleanMapsUrl && !parsedPromo.url) {
      return;
    }

    void runSmartAutoFill({
      source:
        cleanMapsUrl && parsedPromo.url
          ? 'maps'
          : cleanMapsUrl
            ? 'maps'
            : parsedPromo.url
              ? 'promo'
              : 'name',
      nameHint: activeName,
      mapsUrl: resolvedMapsUrl || cleanMapsUrl || undefined,
      promoUrl: parsedPromo.url || undefined,
      locationHint: locationArea.trim() || undefined,
      manual: true,
    });
  };

  const toggleCuisineTag = (label: string) => {
    const clean = label.trim().slice(0, STORAGE_LIMITS.CUISINE_TYPE_MAX);
    if (!clean) return;
    const key = clean.toLocaleLowerCase('tr');

    setSelectedCuisines((prev) => {
      const exists = prev.some((item) => item.toLocaleLowerCase('tr') === key);
      const next = exists
        ? prev.filter((item) => item.toLocaleLowerCase('tr') !== key)
        : prev.length >= STORAGE_LIMITS.MAX_CUISINE_TYPES
          ? prev
          : [...prev, clean];
      cuisinesTouchedRef.current = next.length > 0;
      return next;
    });
  };

  const handleAddCustomCuisine = () => {
    const parts = customCuisineInput
      .split(',')
      .map((s) => s.trim().slice(0, STORAGE_LIMITS.CUISINE_TYPE_MAX))
      .filter(Boolean);
    if (parts.length === 0) return;

    cuisinesTouchedRef.current = true;
    setSelectedCuisines((prev) => {
      const next = [...prev];
      for (const p of parts) {
        if (next.length >= STORAGE_LIMITS.MAX_CUISINE_TYPES) break;
        if (!next.some((item) => item.toLocaleLowerCase('tr') === p.toLocaleLowerCase('tr'))) {
          next.push(p);
        }
      }
      return next;
    });
    setCustomCuisineInput('');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!actor) {
      setError(
        unverifiedEmail
          ? 'Mekân eklemek için önce e-posta doğrulamasını tamamlayın.'
          : 'Mekân eklemek için giriş yapmanız veya kayıt olmanız gerekiyor.'
      );
      onRequestSignIn?.();
      return;
    }

    const fallbackPlainName =
      !name.trim() && smartClassification.kind === 'name'
        ? smartClassification.nameHint || ''
        : '';
    const trimmedName = toTurkishTitleCase(name || fallbackPlainName).slice(
      0,
      STORAGE_LIMITS.NAME_MAX
    );
    const trimmedComment = comment.trim();
    const trimmedMapsInput = mapsInput.trim();
    const extracted = trimmedMapsInput ? extractSharedMapsInput(trimmedMapsInput) : { url: null };
    const finalUrl = cleanMapsUrl || extracted.url || '';

    const pendingCustom = customCuisineInput
      .split(',')
      .map((s) => s.trim().slice(0, STORAGE_LIMITS.CUISINE_TYPE_MAX))
      .filter(Boolean);
    const finalCuisines = [...selectedCuisines];
    for (const p of pendingCustom) {
      if (finalCuisines.length >= STORAGE_LIMITS.MAX_CUISINE_TYPES) break;
      if (!finalCuisines.some((item) => item.toLocaleLowerCase('tr') === p.toLocaleLowerCase('tr'))) {
        finalCuisines.push(p);
      }
    }

    if (smartClassification.kind === 'invalid_url' && trimmedName.length < STORAGE_LIMITS.NAME_MIN) {
      setError('Lütfen geçerli bir Google Haritalar veya sosyal medya bağlantısı ya da en az 2 karakterlik mekân adı girin.');
      smartInputRef.current?.focus();
      return;
    }

    if (trimmedName.length < STORAGE_LIMITS.NAME_MIN) {
      setError('Mekân adı henüz belirlenmedi. Mekân adını yukarıya veya aşağıdaki Mekân Adı alanına en az 2 karakter olarak girin.');
      setShowDetailsEditor(true);
      return;
    }
    if (trimmedMapsInput && !finalUrl) {
      setError(
        'Girilen bağlantı geçerli bir Google Haritalar linki değil. İsterseniz link alanını temizleyerek de kaydedebilirsiniz.'
      );
      setShowDetailsEditor(true);
      return;
    }
    if (trimmedPromoInput && !parsedPromo.url) {
      setError(
        'Girilen sosyal medya bağlantısı geçerli bir web bağlantısı değil (Instagram, YouTube, Facebook vb.). İsterseniz alanı boş bırakarak da kaydedebilirsiniz.'
      );
      setShowDetailsEditor(true);
      return;
    }
    if (effectiveVisitStatus === 'visited' && trimmedComment.length < STORAGE_LIMITS.COMMENT_MIN) {
      setError('Lütfen mekan hakkında kısa bir yorum yazın.');
      return;
    }
    if (isDuplicateBlocked) {
      setError(
        hasExactMatch
          ? 'Bu mekân daha önce eklenmiş. Mevcut kayda puan/yorum ekleyebilir veya Gitmek İstiyorum listenize alabilirsiniz.'
          : 'Benzer isimli bir kayıt bulundu. Farklı bir işletmeyse aşağıdaki onay kutusunu işaretleyebilir veya mevcut kayda devam edebilirsiniz.'
      );
      duplicateAlertRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }

    setSubmitting(true);
    setError(null);

    try {
      const pendingCat = customCategoryInput.trim().slice(0, STORAGE_LIMITS.CATEGORY_MAX);
      const finalCategory = pendingCat || category;

      let finalLat = coords.lat;
      let finalLng = coords.lng;
      let finalLocationArea = locationArea.trim().slice(0, STORAGE_LIMITS.LOCATION_AREA_MAX);

      let finalPhone = normalizePhoneDisplay(phone);
      if (phone.trim() && !finalPhone) {
        setError('Geçerli bir telefon numarası girin (en az 7 rakam) veya alanı boş bırakın.');
        return;
      }

      if (finalUrl && (finalLat === null || finalLng === null)) {
        try {
          const resolved = await resolveGoogleMapsLink(finalUrl, AbortSignal.timeout(3500), {
            name: trimmedName,
            locationArea: finalLocationArea,
          });
          if (
            resolved &&
            isValidCoordinatePair(resolved.lat, resolved.lng) &&
            !isKnownBogusGoogleCenter(resolved.lat as number, resolved.lng as number)
          ) {
            finalLat = resolved.lat as number;
            finalLng = resolved.lng as number;
          }
          if (!finalLocationArea && resolved?.locationArea) {
            finalLocationArea = resolved.locationArea.trim().slice(0, STORAGE_LIMITS.LOCATION_AREA_MAX);
          }
          if (!finalPhone && resolved?.phone) {
            finalPhone = normalizePhoneDisplay(resolved.phone);
          }
        } catch {
          // Proceed without coords if network lookup fails
        }
      }

      const shouldMarkFavorite = Boolean(actor && effectiveVisitStatus === 'visited' && isFavorite);

      let submitPhotos = photos;
      let submitReceiptImage = effectiveVisitStatus === 'visited' ? receiptImage : undefined;

      if (actor) {
        const preparedPhotos: string[] = [];
        for (const p of photos) {
          if (p.startsWith('data:image/')) {
            try {
              preparedPhotos.push(await compressAndUploadImageDataUrl(p));
            } catch (uploadErr) {
              const errMsg = uploadErr instanceof Error ? uploadErr.message : '';
              const isUnconfiguredStorage =
                p === autoFilledPhotoRef.current &&
                (/depolama hizmeti/i.test(errMsg) || /503/.test(errMsg) || /tanımlanmamış/i.test(errMsg));
              if (isUnconfiguredStorage) {
                continue;
              }
              throw uploadErr;
            }
          } else {
            preparedPhotos.push(p);
          }
        }
        submitPhotos = preparedPhotos;

        if (submitReceiptImage && submitReceiptImage.startsWith('data:image/')) {
          submitReceiptImage = await compressAndUploadImageDataUrl(submitReceiptImage);
        }
      }

      const placeId = await createPlace(actor, {
        name: trimmedName,
        category: finalCategory,
        visitStatus: effectiveVisitStatus,
        isFavorite: shouldMarkFavorite,
        cuisineTypes: finalCuisines,
        cuisineType: finalCuisines.join(', '),
        locationArea: finalLocationArea,
        lat: finalLat,
        lng: finalLng,
        mapsUrl: finalUrl,
        promoUrl: parsedPromo.url || '',
        phone: finalPhone || undefined,
        initialRating: effectiveVisitStatus === 'visited' ? rating : undefined,
        initialPriceRating: effectiveVisitStatus === 'visited' ? priceRating : undefined,
        initialComment: trimmedComment,
        photos: submitPhotos,
        receiptImage: submitReceiptImage,
        receiptNote: effectiveVisitStatus === 'visited' ? receiptNote : undefined,
      });
      onCreated(placeId, effectiveVisitStatus, shouldMarkFavorite);
    } catch (err) {
      setError(formatFriendlyFirestoreError(err, 'Mekan kaydedilemedi.'));
    } finally {
      setSubmitting(false);
    }
  };

  const phonePreviewHref = getTelHref(phone);
  const hasPopulatedSummary = Boolean(
    name.trim() ||
      cleanMapsUrl ||
      parsedPromo.url ||
      phone.trim() ||
      locationArea.trim() ||
      selectedCuisines.length > 0 ||
      photos.length > 0 ||
      showDetailsEditor
  );

  const isBusyLookup = autoFilling || resolvingLink || resolvingSocial;

  const canRunLookup = Boolean(
    !isBusyLookup &&
      smartClassification.kind !== 'invalid_url' &&
      (name.trim().length >= 2 ||
        (smartClassification.kind === 'name' && (smartClassification.nameHint?.trim().length || 0) >= 2) ||
        cleanMapsUrl ||
        parsedPromo.url)
  );

  const hasVerifiedCoords =
    isValidCoordinatePair(coords.lat, coords.lng) &&
    !isKnownBogusGoogleCenter(coords.lat as number, coords.lng as number);

  return (
    <div
      ref={backdropRef}
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/55 dark:bg-black/70 backdrop-blur-sm sm:p-4 animate-ios-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="add-place-title"
    >
      <div
        ref={sheetRef}
        className="w-full sm:max-w-lg max-h-[92dvh] bg-[var(--app-surface)] rounded-t-3xl sm:rounded-2xl border border-[var(--app-border)] shadow-2xl flex flex-col overflow-hidden will-change-transform animate-ios-sheet"
      >
        <div
          ref={headerRef}
          className="shrink-0 touch-none sm:touch-auto select-none sm:select-auto cursor-grab active:cursor-grabbing sm:cursor-auto"
        >
          <div
            aria-label="Kapatmak için aşağı çekin"
            className="sm:hidden pt-3 pb-2 flex justify-center"
          >
            <div className="w-11 h-1.5 rounded-full bg-slate-300 dark:bg-zinc-600" />
          </div>

          <div className="px-5 py-3.5 border-b border-[var(--app-border)] flex items-center justify-between">
            <h2 id="add-place-title" className="text-lg font-semibold text-slate-900 dark:text-zinc-100">
              {modalMode === 'map_picker' ? 'Haritadan Konum Bul' : 'Yeni Mekân Ekle'}
            </h2>
            <button
              type="button"
              onClick={onClose}
              aria-label="Kapat"
              className="min-h-[44px] min-w-[44px] -mr-2 flex items-center justify-center rounded-xl text-slate-500 dark:text-zinc-400 hover:bg-[var(--app-surface-subtle)]"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {modalMode === 'map_picker' ? (
          <div
            ref={contentScrollRef}
            className="flex-1 overflow-y-auto overscroll-contain p-4 sm:p-5 space-y-3"
          >
            {error && (
              <div
                role="alert"
                className="rounded-xl bg-rose-50 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-400/40 px-3.5 py-2.5 text-xs font-medium text-rose-700 dark:text-rose-200"
              >
                {error}
              </div>
            )}
            <MapLocationPicker
              theme={theme}
              initialUserCoords={userCoords}
              onUserCoordsDetected={onUserCoordsDetected}
              existingPlaces={existingPlaces}
              actor={actor}
              visitStatus={effectiveVisitStatus}
              onConfirmPlace={handleConfirmMapCandidate}
              onSelectExistingPlace={(place) => onSelectExistingPlace?.(place)}
              onBackToForm={() => setModalMode('form')}
            />
          </div>
        ) : (
        <form
          onSubmit={(e) => void handleSubmit(e)}
          className="flex-1 flex flex-col min-h-0 overflow-hidden"
        >
          <div
            ref={contentScrollRef}
            className="flex-1 overflow-y-auto overscroll-contain p-4 sm:p-5 space-y-4"
          >
          {!actor && (
            <div className="rounded-xl bg-amber-50 dark:bg-amber-500/15 border border-amber-200 dark:border-amber-400/35 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-950 dark:text-amber-200">
              <span>
                {unverifiedEmail
                  ? `Hesabınızın (${unverifiedEmail}) e-posta doğrulaması henüz tamamlanmadı. Mekân ekleyebilmek için e-postanızı doğrulayın.`
                  : 'Mekân ekleyebilmek için giriş yapmanız veya kayıt olmanız gerekiyor.'}
              </span>
              {onRequestSignIn && (
                <button
                  type="button"
                  onClick={onRequestSignIn}
                  className="font-semibold text-emerald-800 dark:text-emerald-300 hover:underline shrink-0"
                >
                  {unverifiedEmail ? 'E-postayı Doğrula' : 'Giriş Yap / Kayıt Ol'}
                </button>
              )}
            </div>
          )}

          {initialPrefill && (
            <div className="rounded-xl bg-fuchsia-50 dark:bg-fuchsia-500/15 border border-fuchsia-200 dark:border-fuchsia-400/35 px-3.5 py-2.5 flex items-start gap-2.5 text-xs text-fuchsia-950 dark:text-fuchsia-100">
              <PromoPlatformIcon
                url={initialPrefill.promoInput || 'https://www.instagram.com/'}
                className="w-4 h-4 shrink-0 mt-0.5"
              />
              <div className="space-y-0.5 min-w-0">
                <p className="font-semibold">
                  Paylaşılan bağlantı Gurme Log’a aktarıldı
                </p>
                <p className="text-[11px] opacity-90 leading-relaxed">
                  Mekân adı, bölge, kategori ve harita bilgileri otomatik dolduruluyor. En altta kayıt türünü seçip tamamlayabilirsiniz.
                </p>
              </div>
            </div>
          )}

          {/* Tek Akıllı Kutu: Tek Link (Google Konumu / Sosyal Medya) veya Mekân Adı + Hızlı Seçim */}
          <div className="rounded-2xl bg-[var(--app-surface-soft)] border border-[var(--app-border)] p-3.5 space-y-3">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="smart-place-input"
                  className="text-xs font-semibold text-slate-800 dark:text-zinc-100"
                >
                  Tek Link veya Mekân Adı *
                </label>
                {smartClassification.kind !== 'empty' && smartClassification.kind !== 'name' && (
                  <span
                    className={`inline-flex items-center gap-1 text-[11px] font-semibold ${
                      smartClassification.kind === 'invalid_url'
                        ? 'text-rose-600 dark:text-rose-400'
                        : 'text-emerald-700 dark:text-emerald-400'
                    }`}
                  >
                    {smartClassification.kind === 'maps' && (
                      <>
                        <MapPin className="w-3 h-3 shrink-0" />
                        <span>Google Haritalar linki algılandı</span>
                      </>
                    )}
                    {smartClassification.kind === 'social' && (
                      <>
                        <PromoPlatformIcon kind={parsedPromo.kind} className="w-3.5 h-3.5 shrink-0" />
                        <span>
                          {smartClassification.promoPlatform
                            ? `${smartClassification.promoPlatform} linki algılandı`
                            : 'Web linki algılandı'}
                        </span>
                      </>
                    )}
                    {smartClassification.kind === 'both' && (
                      <>
                        <CheckCircle2 className="w-3 h-3 shrink-0" />
                        <span>Harita + Sosyal link algılandı</span>
                      </>
                    )}
                    {smartClassification.kind === 'invalid_url' && (
                      <span>Bağlantı formatı tanınamadı</span>
                    )}
                  </span>
                )}
              </div>

              <div className="flex gap-2">
                <div className="relative flex-1 min-w-0">
                  <input
                    ref={smartInputRef}
                    id="smart-place-input"
                    type="text"
                    autoComplete="off"
                    value={smartInput}
                    onChange={(e) => applyUnifiedInput(e.target.value)}
                    onBlur={() => {
                      if (
                        smartClassification.kind === 'name' &&
                        !autoFilling &&
                        smartInput.trim()
                      ) {
                        const titled = toTurkishTitleCase(smartInput).slice(
                          0,
                          STORAGE_LIMITS.NAME_MAX
                        );
                        setSmartInput(titled);
                        if (!nameTouchedRef.current) {
                          setName(titled);
                        }
                      }
                    }}
                    onPaste={(e) => {
                      const pasted = e.clipboardData?.getData('text') || '';
                      if (pasted.trim()) {
                        e.preventDefault();
                        applyUnifiedInput(pasted.trim(), { autoSearchName: true });
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        triggerSmartLookup();
                      }
                    }}
                    placeholder="Google konum linki, Instagram/sosyal link veya mekân adı..."
                    className={`w-full min-h-[44px] pl-3.5 py-2 rounded-xl border border-[var(--app-border-strong)] bg-[var(--app-surface)] text-base sm:text-sm text-slate-900 dark:text-zinc-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-emerald-600 ${
                      smartInput ? 'pr-9' : 'pr-3.5'
                    }`}
                  />
                  {smartInput && (
                    <button
                      type="button"
                      onClick={handleClearSmartInput}
                      aria-label="Girişi temizle"
                      className="absolute right-1.5 top-1/2 -translate-y-1/2 min-h-[32px] min-w-[32px] flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-700 dark:text-zinc-400 dark:hover:text-zinc-200 hover:bg-[var(--app-surface-subtle)]"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  )}
                </div>

                <button
                  type="button"
                  disabled={!canRunLookup}
                  onClick={triggerSmartLookup}
                  title="Girilen tek bağlantı veya mekân adından tüm bilgileri otomatik doldur"
                  className="min-h-[44px] shrink-0 inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-emerald-600 bg-emerald-600 text-xs font-semibold text-white hover:bg-emerald-500 shadow-xs transition-all disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
                >
                  {isBusyLookup ? (
                    <Loader2 className="w-4 h-4 animate-spin text-white" />
                  ) : (
                    <Search className="w-4 h-4 text-white" />
                  )}
                  <span>{isBusyLookup ? 'Bulunuyor...' : 'Bilgileri Bul'}</span>
                </button>
              </div>

              <p className="text-[11px] leading-relaxed text-slate-600 dark:text-zinc-300">
                Bu tek alana yalnızca <strong>tek bir Google konumu</strong>,{' '}
                <strong>Instagram / sosyal medya linki</strong> veya <strong>mekân adı</strong>{' '}
                girmeniz yeterlidir; mekân adı, tür, bölge, ürün çeşidi, konum ve diğer alanlar otomatik doldurulur.
              </p>
            </div>

            {/* Korunan Hızlı İşlemler: Haritadan Seç · Google'da Seç · Panodan Getir */}
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setModalMode('map_picker');
                }}
                className="flex-1 min-w-[120px] sm:min-w-0 min-h-[42px] inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-500 shadow-xs transition-colors cursor-pointer whitespace-nowrap"
              >
                <MapPin className="w-3.5 h-3.5 text-white shrink-0" />
                <span>Haritadan Seç</span>
              </button>

              <a
                href="https://www.google.com/maps"
                target="_blank"
                rel="noopener noreferrer"
                className="flex-1 min-w-[120px] sm:min-w-0 min-h-[42px] inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-sky-600 text-white text-xs font-semibold hover:bg-sky-500 shadow-xs transition-colors whitespace-nowrap"
              >
                <span>Google&apos;da Seç</span>
                <ExternalLink className="w-3.5 h-3.5 text-white shrink-0" />
              </a>

              <button
                type="button"
                onClick={() => void handleSmartQuickPasteFromClipboard()}
                className="flex-1 min-w-[130px] sm:min-w-0 min-h-[42px] inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-pink-600 text-white text-xs font-semibold hover:bg-pink-500 shadow-xs transition-colors cursor-pointer whitespace-nowrap"
              >
                <ClipboardPaste className="w-3.5 h-3.5 text-white shrink-0" />
                <span>Panodan Getir</span>
              </button>
            </div>

            {quickClipboardHint && (
              <p className="text-[11px] text-slate-700 dark:text-zinc-200 bg-[var(--app-surface)] border border-[var(--app-border)] rounded-lg px-3 py-2 leading-relaxed">
                {quickClipboardHint}
              </p>
            )}

            {(autoFilling || resolvingLink || resolvingSocial) && (
              <div className="rounded-xl bg-[var(--app-surface)] border border-[var(--app-border)] px-3 py-2 flex items-start gap-2 text-xs text-slate-600 dark:text-zinc-300">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-700 dark:text-emerald-400 shrink-0 mt-0.5" />
                <div className="space-y-0.5">
                  <p className="font-medium">
                    {autoFilling
                      ? 'Mekân bilgileri aranıp otomatik dolduruluyor...'
                      : 'Bağlantı çözümleniyor ve alanlar dolduruluyor...'}
                  </p>
                  <p className="text-[11px] text-slate-500 dark:text-zinc-400">
                    Tüm ilgili alanlar otomatik tamamlanır; isterseniz sonradan düzenleyebilirsiniz.
                  </p>
                </div>
              </div>
            )}

            {!autoFilling && searchCandidates.length > 1 && (
              <div className="rounded-2xl border border-emerald-200/90 dark:border-emerald-400/35 bg-emerald-50/55 dark:bg-emerald-500/10 p-3 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-semibold text-emerald-950 dark:text-emerald-100">
                    {showCandidatesList
                      ? `${searchProvider === 'openstreetmap' ? 'OpenStreetMap’te' : 'Aramada'} ${searchCandidates.length} mekân bulundu — seçmek istediğinize dokunun:`
                      : `${searchCandidates.length} sonuç arasından biri seçildi`}
                  </p>
                  {!showCandidatesList && (
                    <button
                      type="button"
                      onClick={() => setShowCandidatesList(true)}
                      className="shrink-0 text-[11px] font-semibold text-emerald-800 dark:text-emerald-300 hover:underline"
                    >
                      Diğer Sonuçları Gör ({searchCandidates.length})
                    </button>
                  )}
                </div>

                {showCandidatesList && (
                  <>
                    <p className="text-[11px] text-emerald-900/80 dark:text-emerald-200/80">
                      Seçtiğiniz kaydın tüm alanları otomatik doldurulur.
                    </p>
                    <div className="space-y-1.5 max-h-60 overflow-y-auto pr-0.5">
                      {searchCandidates.map((cand, idx) => {
                        const isPicked = selectedCandidateIdx === idx;
                        const catLabel =
                          cand.categoryLabel ||
                          (cand.category ? getCategoryLabel(cand.category) : '');
                        const subline = [catLabel, cand.address || cand.locationArea]
                          .filter(Boolean)
                          .join(' · ');

                        return (
                          <button
                            key={`${cand.placeId || cand.name}-${idx}`}
                            type="button"
                            onClick={() => handleSelectCandidate(cand, idx)}
                            className={`w-full text-left rounded-xl border px-3 py-2 flex items-center justify-between gap-2.5 transition-colors cursor-pointer ${
                              isPicked
                                ? 'bg-emerald-100/80 dark:bg-emerald-500/20 border-emerald-400 dark:border-emerald-400/60'
                                : 'bg-[var(--app-surface)] border-[var(--app-border)] hover:border-emerald-400/70 hover:bg-[var(--app-surface-subtle)]'
                            }`}
                          >
                            <div className="min-w-0 flex-1">
                              <p className="text-xs font-semibold text-slate-900 dark:text-zinc-100 truncate">
                                {cand.name}
                              </p>
                              {subline && (
                                <p className="text-[11px] text-slate-500 dark:text-zinc-400 line-clamp-1 mt-0.5">
                                  {subline}
                                </p>
                              )}
                            </div>
                            <span
                              className={`shrink-0 px-2.5 py-1 rounded-lg text-[11px] font-semibold ${
                                isPicked
                                  ? 'bg-emerald-600 text-white shadow-xs'
                                  : 'bg-emerald-600/15 dark:bg-emerald-500/25 text-emerald-800 dark:text-emerald-200 border border-emerald-500/45'
                              }`}
                            >
                              {isPicked ? 'Seçildi' : 'Seç'}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </>
                )}
              </div>
            )}

            {!autoFilling && autoFillInfo && (
              <div
                className={`rounded-xl border px-3 py-2 space-y-1 text-[11px] ${
                  autoFillInfo.error
                    ? 'bg-amber-50/80 dark:bg-amber-500/15 border-amber-200 dark:border-amber-400/35 text-amber-950 dark:text-amber-200'
                    : 'bg-emerald-50/80 dark:bg-emerald-500/15 border-emerald-200 dark:border-emerald-400/35 text-emerald-900 dark:text-emerald-200'
                }`}
              >
                {autoFillInfo.error ? (
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-medium flex-1 min-w-[200px]">{autoFillInfo.error}</p>
                    <button
                      type="button"
                      onClick={() => {
                        setError(null);
                        setModalMode('map_picker');
                      }}
                      className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 text-white text-[11px] font-semibold hover:bg-emerald-500 transition-colors cursor-pointer"
                    >
                      <MapPin className="w-3 h-3" />
                      <span>Haritadan Seç</span>
                    </button>
                  </div>
                ) : (
                  <>
                    {autoFillInfo.filledLabels.length > 0 && (
                      <p className="font-semibold">
                        {autoFillInfo.sourceLabel} bilgisinden otomatik dolduruldu:{' '}
                        <span className="font-normal">{autoFillInfo.filledLabels.join(', ')}</span>
                      </p>
                    )}
                    {autoFillInfo.noteSnippet &&
                      effectiveVisitStatus === 'visited' &&
                      !comment.trim() && (
                        <div className="flex flex-wrap items-center justify-between gap-2 text-slate-700 dark:text-zinc-200 pt-0.5">
                          <span className="line-clamp-2 flex-1">{autoFillInfo.noteSnippet}</span>
                          <button
                            type="button"
                            onClick={() =>
                              setComment(
                                autoFillInfo.noteSnippet.slice(0, STORAGE_LIMITS.COMMENT_MAX)
                              )
                            }
                            className="shrink-0 font-semibold text-emerald-800 dark:text-emerald-300 hover:underline"
                          >
                            Yoruma Ekle
                          </button>
                        </div>
                      )}
                  </>
                )}
              </div>
            )}
          </div>

          {/* Benzer Kayıt Kontrolü */}
          {duplicateCandidates.length > 0 && (
            <div
              ref={duplicateAlertRef}
              role="region"
              aria-label="Benzer mekan uyarısı"
              className={`rounded-2xl border p-3.5 space-y-2.5 ${
                hasExactMatch
                  ? 'bg-rose-500/10 dark:bg-rose-500/15 border-rose-300/80 dark:border-rose-400/40'
                  : 'bg-amber-50/75 dark:bg-amber-500/12 border-amber-200/80 dark:border-amber-400/35'
              }`}
            >
              <div className="flex items-start gap-2">
                <AlertTriangle
                  className={`w-4 h-4 shrink-0 mt-0.5 ${
                    hasExactMatch
                      ? 'text-rose-600 dark:text-rose-400'
                      : 'text-amber-500 dark:text-amber-400'
                  }`}
                />
                <div className="min-w-0">
                  <p
                    className={`text-xs font-semibold ${
                      hasExactMatch
                        ? 'text-rose-950 dark:text-rose-200'
                        : 'text-amber-950 dark:text-amber-200'
                    }`}
                  >
                    {hasExactMatch
                      ? 'Bu mekân daha önce eklenmiş!'
                      : hasStrongMatch
                        ? 'Benzer isimli bir mekân bulundu'
                        : 'Benzer isimde veya farklı konumda mevcut kayıt(lar) bulundu'}
                  </p>
                  <p
                    className={`text-[11px] leading-relaxed mt-0.5 ${
                      hasExactMatch
                        ? 'text-rose-900/90 dark:text-rose-200/85'
                        : 'text-amber-900/90 dark:text-amber-200/85'
                    }`}
                  >
                    {hasExactMatch
                      ? 'Aynı mekânın tekrar eklenmesini önlemek için yeni kayıt engellendi. Mevcut kayda puan/yorum ekleyebilir veya listenize alabilirsiniz.'
                      : hasStrongMatch
                        ? 'Mevcut kayda puan/yorum ekleyebilirsiniz. Eğer tamamen farklı bir işletme veya şubeyse aşağıdan onaylayıp yeni kayıt olarak ekleyebilirsiniz.'
                        : 'Farklı bir şube veya işletmeyse yeni kayıt olarak ekleyebilir ya da mevcut kayda puan/yorum bırakabilirsiniz.'}
                  </p>
                </div>
              </div>

              <div className="space-y-2">
                {duplicateCandidates.map(({ place, strength, reason }) => {
                  const isPlaceUnreviewed = isUnreviewedPlace(place);
                  const isPlaceWishlist = place.visitStatus === 'wishlist' && place.reviewCount === 0;
                  const isAlreadyInMyWishlist = Boolean(myWishlistPlaceIds?.has(place.id));
                  const isAlreadyReviewed = Boolean(
                    actor &&
                      ((place.ownerId === actor.uid && place.visitStatus === 'visited' && !isPlaceUnreviewed) ||
                        myReviewedPlaceIds?.has(place.id))
                  );
                  const isAddingWish = addingWishlistPlaceId === place.id;

                  return (
                    <div
                      key={place.id}
                      className={`rounded-xl bg-[var(--app-surface)] border p-2.5 space-y-2 ${
                        hasStrongOrExactMatch
                          ? 'border-rose-200/80 dark:border-rose-400/35'
                          : 'border-amber-200/80 dark:border-amber-400/35'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-slate-900 dark:text-zinc-100 truncate">
                            {place.name}
                          </p>
                          <p className="text-[11px] text-slate-500 dark:text-zinc-400 truncate">
                            {getCategoryLabel(place.category)}
                            {place.locationArea ? ` · ${place.locationArea}` : ''}
                            {' · '}Ekleyen: {maskAuthorName(place.authorName)}
                          </p>
                          <p
                            className={`text-[11px] font-medium mt-0.5 ${
                              strength === 'exact' || strength === 'strong'
                                ? 'text-amber-700 dark:text-amber-300'
                                : 'text-slate-600 dark:text-zinc-300'
                            }`}
                          >
                            Eşleşme: {reason}
                          </p>
                        </div>
                        <div className="shrink-0 text-right">
                          {isPlaceUnreviewed ? (
                            <span
                              className={`inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-semibold ${
                                isPlaceWishlist
                                  ? 'bg-amber-100/80 dark:bg-amber-500/20 text-amber-900 dark:text-amber-200'
                                  : 'bg-emerald-50 dark:bg-emerald-500/15 text-emerald-800 dark:text-emerald-200'
                              }`}
                            >
                              {isPlaceWishlist ? 'Gitmek İstiyorum' : 'Keşfet Kaydı'}
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-50 dark:bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 text-[11px] font-semibold tabular-nums">
                              <Star className="w-3 h-3 fill-amber-500 text-amber-500" />
                              {place.avgRating.toFixed(1)} ({place.reviewCount})
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        {onSelectExistingPlace && (
                          <button
                            type="button"
                            onClick={() =>
                              onSelectExistingPlace(place, {
                                openReviewForm:
                                  effectiveVisitStatus === 'visited' && !isAlreadyReviewed,
                                rating:
                                  effectiveVisitStatus === 'visited' ? rating : undefined,
                                priceRating:
                                  effectiveVisitStatus === 'visited' ? priceRating : undefined,
                                comment: comment.trim() ? comment.trim() : undefined,
                              })
                            }
                            className="min-h-[34px] inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 text-white text-[11px] font-semibold hover:bg-emerald-500 shadow-xs transition-colors"
                          >
                            {effectiveVisitStatus === 'visited' && !isAlreadyReviewed ? (
                              <>
                                <MessageSquarePlus className="w-3.5 h-3.5" />
                                <span>Mevcut Mekâna Puan / Yorum Ekle</span>
                              </>
                            ) : (
                              <>
                                <ArrowRight className="w-3.5 h-3.5" />
                                <span>Mevcut Kayda Git</span>
                              </>
                            )}
                          </button>
                        )}

                        {onAddExistingToWishlist && !isAlreadyReviewed && (
                          <button
                            type="button"
                            disabled={isAddingWish || isAlreadyInMyWishlist}
                            onClick={async () => {
                              setAddingWishlistPlaceId(place.id);
                              try {
                                await onAddExistingToWishlist(place);
                              } finally {
                                setAddingWishlistPlaceId(null);
                              }
                            }}
                            className={`min-h-[34px] inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors ${
                              isAlreadyInMyWishlist
                                ? 'bg-amber-100 dark:bg-amber-500/25 border-amber-400/60 text-amber-950 dark:text-amber-100'
                                : 'bg-orange-500 border-orange-500 text-white hover:bg-orange-600 shadow-xs'
                            }`}
                          >
                            {isAddingWish ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : isAlreadyInMyWishlist ? (
                              <BookmarkCheck className="w-3.5 h-3.5 text-amber-800 dark:text-amber-200" />
                            ) : (
                              <BookmarkPlus className="w-3.5 h-3.5 text-white" />
                            )}
                            <span>
                              {isAlreadyInMyWishlist
                                ? 'Gitmek İstiyorum Listemde'
                                : 'Gitmek İstiyorum Listeme Ekle'}
                            </span>
                          </button>
                        )}

                        {onSelectExistingPlace && effectiveVisitStatus === 'visited' && !isAlreadyReviewed && (
                          <button
                            type="button"
                            onClick={() => onSelectExistingPlace(place)}
                            className="min-h-[34px] inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-sky-300 dark:border-sky-400/45 bg-sky-50 dark:bg-sky-500/15 text-[11px] font-semibold text-sky-900 dark:text-sky-100 hover:bg-sky-100 dark:hover:bg-sky-500/25 transition-colors"
                          >
                            <span>Detayı Gör</span>
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Otomatik Doldurulan Mekân Özeti & İsteğe Bağlı Düzenleyici */}
          {!hasPopulatedSummary ? (
            <div className="flex items-center justify-end">
              <button
                type="button"
                onClick={() => setShowDetailsEditor(true)}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-zinc-300 hover:text-emerald-700 dark:hover:text-emerald-400 transition-colors cursor-pointer"
              >
                <Pencil className="w-3.5 h-3.5" />
                <span>Tür, bölge ve bağlantıları elle düzenle</span>
              </button>
            </div>
          ) : (
            <div className="rounded-2xl border border-[var(--app-border)] bg-[var(--app-surface-soft)] overflow-hidden">
              <div className="px-3.5 py-3 flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="text-sm font-semibold text-slate-900 dark:text-zinc-100 truncate">
                      {name.trim() || 'Mekân Adı Belirlenmedi'}
                    </span>
                  </div>
                  <p className="text-xs text-slate-600 dark:text-zinc-300 leading-snug">
                    {[
                      getCategoryLabel(category),
                      locationArea.trim() || 'Bölge belirtilmedi',
                      selectedCuisines.length > 0 ? selectedCuisines.join(', ') : '',
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                  {(previewMapsUrl || parsedPromo.url || phonePreviewHref || hasVerifiedCoords || photos.length > 0) && (
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-1 text-[11px] font-medium text-slate-600 dark:text-zinc-300">
                      {previewMapsUrl && (
                        <a
                          href={previewMapsUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400 hover:underline"
                        >
                          <MapPin className="w-3 h-3 shrink-0" />
                          <span>Harita Bağlantısı ✓</span>
                          <ExternalLink className="w-2.5 h-2.5 shrink-0" />
                        </a>
                      )}
                      {parsedPromo.url && (
                        <a
                          href={parsedPromo.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-fuchsia-700 dark:text-fuchsia-300 hover:underline"
                        >
                          <PromoPlatformIcon kind={parsedPromo.kind} className="w-3 h-3 shrink-0" />
                          <span>{parsedPromo.platform || 'Web'} ✓</span>
                          <ExternalLink className="w-2.5 h-2.5 shrink-0" />
                        </a>
                      )}
                      {phonePreviewHref && (
                        <a
                          href={phonePreviewHref}
                          className="inline-flex items-center gap-1 text-teal-700 dark:text-teal-300 hover:underline tabular-nums"
                        >
                          <Phone className="w-3 h-3 shrink-0" />
                          <span>{phone.trim()}</span>
                        </a>
                      )}
                      {hasVerifiedCoords && (
                        <span className="inline-flex items-center gap-1 text-sky-700 dark:text-sky-300">
                          <CheckCircle2 className="w-3 h-3 shrink-0" />
                          <span>Konum Pini ✓</span>
                        </span>
                      )}
                      {photos.length > 0 && (
                        <span className="inline-flex items-center gap-1 text-slate-700 dark:text-zinc-200">
                          <Camera className="w-3 h-3 shrink-0" />
                          <span>{photos.length} Fotoğraf ✓</span>
                        </span>
                      )}
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => setShowDetailsEditor((prev) => !prev)}
                  aria-expanded={showDetailsEditor}
                  className="min-h-[36px] shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[var(--app-border-strong)] bg-[var(--app-surface)] text-xs font-semibold text-slate-700 dark:text-zinc-200 hover:bg-[var(--app-surface-subtle)] transition-colors cursor-pointer"
                >
                  <Pencil className="w-3 h-3 shrink-0" />
                  <span>{showDetailsEditor ? 'Gizle' : 'Düzenle'}</span>
                  <ChevronDown
                    className={`w-3.5 h-3.5 transition-transform ${
                      showDetailsEditor ? 'rotate-180' : ''
                    }`}
                  />
                </button>
              </div>

              {showDetailsEditor && (
                <div className="px-3.5 pb-4 pt-3 border-t border-[var(--app-border)] space-y-4 bg-[var(--app-surface)]">
                  {/* Mekân Adı */}
                  <div>
                    <label htmlFor="place-name" className="block text-xs font-semibold text-slate-700 dark:text-zinc-200 mb-1.5">
                      Mekân Adı *
                    </label>
                    <input
                      id="place-name"
                      type="text"
                      maxLength={STORAGE_LIMITS.NAME_MAX}
                      value={name}
                      onChange={(e) => {
                        const val = e.target.value;
                        nameTouchedRef.current = Boolean(val.trim());
                        if (autoFilledNameRef.current && val !== autoFilledNameRef.current) {
                          autoFilledNameRef.current = '';
                        }
                        setName(val);
                      }}
                      onBlur={() => {
                        if (!autoFilling && name.trim()) {
                          setName((prev) =>
                            toTurkishTitleCase(prev).slice(0, STORAGE_LIMITS.NAME_MAX)
                          );
                        }
                      }}
                      placeholder="Örn: İlk Isırık Kokoreç"
                      className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[var(--app-border-strong)] bg-[var(--app-surface-soft)] text-base sm:text-sm text-slate-900 dark:text-zinc-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-emerald-600"
                    />
                  </div>

                  {/* Mekân Türü */}
                  <div className="space-y-2">
                    <span className="block text-xs font-semibold text-slate-700 dark:text-zinc-200">
                      Mekân Türü
                    </span>
                    <div className="flex flex-wrap gap-1.5 p-1 bg-[var(--app-surface-subtle)] rounded-xl">
                      {availableCategories.map((cat) => (
                        <button
                          key={cat}
                          type="button"
                          onClick={() => {
                            categoryTouchedRef.current = true;
                            setCategory(cat);
                          }}
                          className={`min-h-[38px] flex-1 min-w-[92px] px-2.5 py-1 rounded-lg text-xs font-semibold transition-all whitespace-nowrap ${
                            category.toLocaleLowerCase('tr') === cat.toLocaleLowerCase('tr')
                              ? 'bg-emerald-600 text-white shadow-sm'
                              : 'bg-[var(--app-surface)] text-slate-700 dark:text-zinc-200 border border-emerald-500/25 hover:bg-emerald-50 dark:hover:bg-emerald-500/15 hover:text-emerald-900 dark:hover:text-emerald-100'
                          }`}
                        >
                          {getCategoryLabel(cat)}
                        </button>
                      ))}
                    </div>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        maxLength={STORAGE_LIMITS.CATEGORY_MAX}
                        value={customCategoryInput}
                        onChange={(e) => setCustomCategoryInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            handleAddCustomCategory();
                          }
                        }}
                        placeholder="Özel mekân türü ekleyin (ör. Ocakbaşı, Kahvaltıcı)"
                        className="flex-1 min-w-0 min-h-[40px] px-3 py-1.5 rounded-xl border border-[var(--app-border-strong)] bg-[var(--app-surface-soft)] text-base sm:text-xs text-slate-900 dark:text-zinc-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-emerald-600"
                      />
                      <button
                        type="button"
                        onClick={handleAddCustomCategory}
                        disabled={!customCategoryInput.trim()}
                        className="min-h-[40px] shrink-0 inline-flex items-center gap-1 px-3.5 py-1.5 rounded-xl border border-emerald-600 bg-emerald-600 text-xs font-semibold text-white hover:bg-emerald-500 shadow-xs transition-colors disabled:bg-slate-200 disabled:border-slate-300 disabled:text-slate-500 dark:disabled:bg-zinc-800 dark:disabled:border-zinc-700 dark:disabled:text-zinc-500 disabled:shadow-none"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>Tür Ekle</span>
                      </button>
                    </div>
                  </div>

                  {/* Bölge / Lokasyon */}
                  <div className="space-y-2">
                    <label
                      htmlFor="place-location-area"
                      className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-zinc-200"
                    >
                      <MapPin className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400" />
                      <span>Bölge / Semt / İlçe</span>
                    </label>
                    <input
                      id="place-location-area"
                      type="text"
                      maxLength={STORAGE_LIMITS.LOCATION_AREA_MAX}
                      value={locationArea}
                      onChange={(e) => {
                        locationTouchedRef.current = Boolean(e.target.value.trim());
                        setLocationArea(e.target.value);
                      }}
                      placeholder="Örn: Buca, İzmir veya Kemeraltı, Konak"
                      className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[var(--app-border-strong)] bg-[var(--app-surface-soft)] text-base sm:text-sm text-slate-900 dark:text-zinc-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-emerald-600"
                    />
                    {knownRegions.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        {knownRegions.slice(0, 8).map((region) => (
                          <button
                            key={region}
                            type="button"
                            onClick={() => {
                              locationTouchedRef.current = true;
                              setLocationArea(region);
                            }}
                            className={`min-h-[32px] px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors whitespace-nowrap ${
                              locationArea.toLocaleLowerCase('tr') === region.toLocaleLowerCase('tr')
                                ? 'bg-sky-600 text-white border-sky-600 shadow-xs'
                                : 'bg-sky-50/80 dark:bg-sky-500/15 text-sky-900 dark:text-sky-100 border-sky-300/80 dark:border-sky-400/35 hover:bg-sky-100 dark:hover:bg-sky-500/25'
                            }`}
                          >
                            {region}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Çoklu Ürün Çeşidi Seçimi */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <label htmlFor="cuisine-type" className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-zinc-200">
                        <UtensilsCrossed className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400" />
                        <span>
                          Ürün Çeşidi ({selectedCuisines.length}/{STORAGE_LIMITS.MAX_CUISINE_TYPES})
                        </span>
                      </label>
                      {selectedCuisines.length > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            cuisinesTouchedRef.current = false;
                            setSelectedCuisines([]);
                          }}
                          className="text-[11px] font-medium text-slate-500 dark:text-zinc-400 hover:text-slate-800 dark:hover:text-zinc-200"
                        >
                          Temizle
                        </button>
                      )}
                    </div>

                    <div className="flex flex-wrap gap-1.5">
                      {PRODUCT_TYPE_PRESETS.map((preset) => {
                        const active = selectedCuisines.some(
                          (c) => c.toLocaleLowerCase('tr') === preset.toLocaleLowerCase('tr')
                        );
                        return (
                          <button
                            key={preset}
                            type="button"
                            onClick={() => toggleCuisineTag(preset)}
                            className={`min-h-[36px] px-2.5 py-1 rounded-lg text-xs font-semibold border transition-colors whitespace-nowrap ${
                              active
                                ? 'bg-emerald-600 text-white border-emerald-600 shadow-xs'
                                : 'bg-emerald-50/70 dark:bg-emerald-500/10 text-emerald-950 dark:text-emerald-100 border-emerald-300/80 dark:border-emerald-400/35 hover:bg-emerald-100 dark:hover:bg-emerald-500/20'
                            }`}
                          >
                            {preset}
                          </button>
                        );
                      })}
                      {selectedCuisines
                        .filter(
                          (c) =>
                            !PRODUCT_TYPE_PRESETS.some(
                              (preset) => preset.toLocaleLowerCase('tr') === c.toLocaleLowerCase('tr')
                            )
                        )
                        .map((custom) => (
                          <button
                            key={custom}
                            type="button"
                            onClick={() => toggleCuisineTag(custom)}
                            className="min-h-[36px] inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold bg-emerald-600 text-white border border-emerald-600 shadow-xs whitespace-nowrap"
                          >
                            <span>{custom}</span>
                            <X className="w-3 h-3" />
                          </button>
                        ))}
                    </div>

                    <div className="flex gap-2">
                      <input
                        id="cuisine-type"
                        type="text"
                        maxLength={STORAGE_LIMITS.CUISINE_TYPE_MAX}
                        value={customCuisineInput}
                        onChange={(e) => setCustomCuisineInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            handleAddCustomCuisine();
                          }
                        }}
                        placeholder="Özel ürün ekleyin (ör. Tantuni, Midye)"
                        className="flex-1 min-w-0 min-h-[44px] px-3.5 py-2 rounded-xl border border-[var(--app-border-strong)] bg-[var(--app-surface-soft)] text-base sm:text-sm text-slate-900 dark:text-zinc-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-emerald-600"
                      />
                      <button
                        type="button"
                        onClick={handleAddCustomCuisine}
                        disabled={
                          !customCuisineInput.trim() ||
                          selectedCuisines.length >= STORAGE_LIMITS.MAX_CUISINE_TYPES
                        }
                        className="min-h-[44px] shrink-0 inline-flex items-center gap-1 px-3.5 py-2 rounded-xl border border-emerald-600 bg-emerald-600 text-xs font-semibold text-white hover:bg-emerald-500 shadow-xs transition-colors disabled:bg-slate-200 disabled:border-slate-300 disabled:text-slate-500 dark:disabled:bg-zinc-800 dark:disabled:border-zinc-700 dark:disabled:text-zinc-500 disabled:shadow-none"
                      >
                        <Plus className="w-4 h-4" />
                        <span>Ekle</span>
                      </button>
                    </div>
                  </div>

                  {/* Bağlantıları Düzenle (İsteğe Bağlı) */}
                  <div className="space-y-3 pt-1 border-t border-[var(--app-border)]">
                    <div className="space-y-1.5">
                      <label htmlFor="maps-share-link" className="block text-xs font-semibold text-slate-700 dark:text-zinc-200">
                        Google Haritalar Linki (İsteğe Bağlı)
                      </label>
                      <div className="flex gap-2">
                        <div className="relative flex-1 min-w-0">
                          <Link2 className="w-4 h-4 text-slate-400 dark:text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                          <input
                            ref={mapsInputRef}
                            id="maps-share-link"
                            type="text"
                            inputMode="url"
                            autoComplete="off"
                            value={mapsInput}
                            onChange={(e) => {
                              const val = e.target.value;
                              mapsTouchedRef.current = Boolean(val.trim());
                              if (autoFilledMapsUrlRef.current && val !== autoFilledMapsUrlRef.current) {
                                autoFilledMapsUrlRef.current = '';
                              }
                              setMapsInput(val);
                            }}
                            onPaste={(e) => {
                              const pasted = e.clipboardData?.getData('text');
                              if (pasted) {
                                e.preventDefault();
                                mapsTouchedRef.current = true;
                                autoFilledMapsUrlRef.current = '';
                                setMapsInput(pasted.trim());
                                setPasteHint(null);
                              }
                            }}
                            placeholder="https://maps.app.goo.gl/..."
                            className={`w-full min-h-[42px] pl-9 py-2 rounded-xl border border-[var(--app-border-strong)] bg-[var(--app-surface-soft)] text-base sm:text-sm text-slate-900 dark:text-zinc-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-emerald-600 ${
                              !resolvingLink && previewMapsUrl ? 'pr-20' : 'pr-8'
                            }`}
                          />
                          {resolvingLink && (
                            <Loader2 className="w-4 h-4 text-emerald-700 dark:text-emerald-400 animate-spin absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                          )}
                          {!resolvingLink && previewMapsUrl && (
                            <a
                              href={previewMapsUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              title="Harita linkini yeni sekmede aç"
                              aria-label="Google Haritalar linkini aç"
                              className="absolute right-1.5 top-1/2 -translate-y-1/2 min-h-[30px] inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-emerald-600 border border-emerald-600 text-[11px] font-semibold text-white hover:bg-emerald-500 shadow-xs transition-colors whitespace-nowrap"
                            >
                              <span>Aç</span>
                              <ExternalLink className="w-3 h-3 shrink-0" />
                            </a>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => void handlePasteFromClipboard()}
                          className="min-h-[42px] shrink-0 inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-indigo-600 border border-indigo-600 text-xs font-semibold text-white hover:bg-indigo-500 shadow-xs transition-colors"
                        >
                          <ClipboardPaste className="w-4 h-4 text-white" />
                          <span>Yapıştır</span>
                        </button>
                      </div>
                      {pasteHint && (
                        <p className="text-[11px] text-slate-600 dark:text-zinc-300 bg-[var(--app-surface-soft)] border border-[var(--app-border)] rounded-lg px-2.5 py-1.5">
                          {pasteHint}
                        </p>
                      )}
                      {linkStatus === 'invalid' && (
                        <p className="text-[11px] font-medium text-rose-600 dark:text-rose-400">
                          Geçerli bir Google Haritalar linki gibi görünmüyor; isterseniz alanı temizleyip linksiz kaydedebilirsiniz.
                        </p>
                      )}
                    </div>

                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <label
                          htmlFor="promo-share-link"
                          className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-zinc-200"
                        >
                          <Globe className="w-3.5 h-3.5 text-slate-500 dark:text-zinc-400 shrink-0" />
                          <span>Sosyal Medya / Web Linki (İsteğe Bağlı)</span>
                        </label>
                        {parsedPromo.url && (
                          <a
                            href={parsedPromo.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-[11px] font-semibold text-fuchsia-700 dark:text-fuchsia-300 hover:underline"
                          >
                            <span>{parsedPromo.platform ? `${parsedPromo.platform} Önizle` : 'Önizle'}</span>
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        )}
                      </div>
                      <div className="flex gap-2">
                        <div className="relative flex-1 min-w-0">
                          <span className="absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none flex items-center justify-center">
                            <PromoPlatformIcon kind={parsedPromo.kind} className="w-4 h-4" />
                          </span>
                          <input
                            ref={promoInputRef}
                            id="promo-share-link"
                            type="text"
                            inputMode="url"
                            autoComplete="off"
                            maxLength={STORAGE_LIMITS.PROMO_URL_MAX}
                            value={promoInput}
                            onChange={(e) => {
                              const val = e.target.value;
                              promoTouchedRef.current = Boolean(val.trim());
                              if (autoFilledPromoUrlRef.current && val !== autoFilledPromoUrlRef.current) {
                                autoFilledPromoUrlRef.current = '';
                              }
                              setPromoInput(val);
                              setPromoPasteHint(null);
                            }}
                            onPaste={(e) => {
                              const pasted = e.clipboardData?.getData('text');
                              if (pasted) {
                                e.preventDefault();
                                promoTouchedRef.current = true;
                                autoFilledPromoUrlRef.current = '';
                                setPromoInput(pasted.trim());
                                setPromoPasteHint(null);
                              }
                            }}
                            placeholder="https://... (Instagram, YouTube, Facebook veya web)"
                            className="w-full min-h-[42px] pl-9 pr-8 py-2 rounded-xl border border-[var(--app-border-strong)] bg-[var(--app-surface-soft)] text-base sm:text-sm text-slate-900 dark:text-zinc-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-emerald-600"
                          />
                          {resolvingSocial && (
                            <Loader2 className="w-4 h-4 text-emerald-700 dark:text-emerald-400 animate-spin absolute right-3 top-1/2 -translate-y-1/2" />
                          )}
                          {!resolvingSocial && promoLinkStatus === 'valid' && (
                            <CheckCircle2 className="w-4 h-4 text-emerald-700 dark:text-emerald-400 absolute right-3 top-1/2 -translate-y-1/2" />
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => void handlePastePromoFromClipboard()}
                          className="min-h-[42px] shrink-0 inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-violet-600 border border-violet-600 text-xs font-semibold text-white hover:bg-violet-500 shadow-xs transition-colors"
                        >
                          <ClipboardPaste className="w-4 h-4 text-white" />
                          <span>Yapıştır</span>
                        </button>
                      </div>
                      {promoPasteHint && (
                        <p className="text-[11px] text-slate-600 dark:text-zinc-300 bg-[var(--app-surface-soft)] border border-[var(--app-border)] rounded-lg px-2.5 py-1.5">
                          {promoPasteHint}
                        </p>
                      )}
                      {promoLinkStatus === 'invalid' && (
                        <p className="text-[11px] font-medium text-rose-600 dark:text-rose-400">
                          Geçerli bir sosyal medya linki girin (Instagram, YouTube, Facebook veya web); isterseniz boş bırakabilirsiniz.
                        </p>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Son Adım · Kayıt Türü Seçimi (Sadece Kayıt / Gidilecek / Gittim) */}
          <div className="rounded-2xl border border-[var(--app-border)] bg-[var(--app-surface-soft)] p-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-800 dark:text-zinc-100">
                Son Adım · Nasıl Kaydedilsin?
              </span>
              <span className="text-[11px] font-medium text-slate-500 dark:text-zinc-400">
                İsteğe bağlı işaretleme
              </span>
            </div>

            <div className={`grid ${actor ? 'grid-cols-3' : 'grid-cols-2'} gap-1.5 p-1 bg-[var(--app-surface-subtle)] rounded-xl`}>
              <button
                type="button"
                onClick={() => {
                  setVisitStatus('catalog');
                  setError(null);
                }}
                className={`min-h-[44px] inline-flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-lg text-xs font-semibold border transition-all whitespace-nowrap cursor-pointer ${
                  effectiveVisitStatus === 'catalog'
                    ? 'bg-emerald-600 border-emerald-600 text-white shadow-md shadow-emerald-600/25 dark:bg-emerald-500 dark:border-emerald-400'
                    : 'bg-[var(--app-surface)] border-transparent text-slate-700 dark:text-zinc-200 hover:bg-emerald-50 dark:hover:bg-emerald-500/15'
                }`}
              >
                <Compass
                  className={`w-3.5 h-3.5 shrink-0 ${
                    effectiveVisitStatus === 'catalog' ? 'text-white' : 'text-emerald-700 dark:text-emerald-400'
                  }`}
                />
                <span>Sadece Kayıt</span>
              </button>

              {actor && (
                <button
                  type="button"
                  onClick={() => {
                    setVisitStatus('wishlist');
                    setError(null);
                  }}
                  className={`min-h-[44px] inline-flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-lg text-xs font-semibold border transition-all whitespace-nowrap cursor-pointer ${
                    effectiveVisitStatus === 'wishlist'
                      ? 'bg-orange-500 border-orange-500 text-white shadow-md shadow-orange-500/25 dark:bg-orange-500 dark:border-orange-400'
                      : 'bg-[var(--app-surface)] border-transparent text-slate-700 dark:text-zinc-200 hover:bg-orange-50 dark:hover:bg-orange-500/15'
                  }`}
                >
                  <BookmarkPlus
                    className={`w-3.5 h-3.5 shrink-0 ${
                      effectiveVisitStatus === 'wishlist' ? 'text-white' : 'text-orange-600 dark:text-orange-300'
                    }`}
                  />
                  <span>Gidilecek</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  setVisitStatus('visited');
                  setError(null);
                }}
                className={`min-h-[44px] inline-flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-lg text-xs font-semibold border transition-all whitespace-nowrap cursor-pointer ${
                  effectiveVisitStatus === 'visited'
                    ? 'bg-sky-600 border-sky-600 text-white shadow-md shadow-sky-600/25 dark:bg-sky-500 dark:border-sky-400'
                    : 'bg-[var(--app-surface)] border-transparent text-slate-700 dark:text-zinc-200 hover:bg-sky-50 dark:hover:bg-sky-500/15'
                }`}
              >
                <CheckCircle2
                  className={`w-3.5 h-3.5 shrink-0 ${
                    effectiveVisitStatus === 'visited' ? 'text-white' : 'text-sky-600 dark:text-sky-300'
                  }`}
                />
                <span>Gittim</span>
              </button>
            </div>

            <p className="text-[11px] leading-relaxed text-slate-600 dark:text-zinc-300">
              {effectiveVisitStatus === 'catalog'
                ? 'Gidildi veya gidilecek işareti olmadan ortak Keşfet listesinde yayınlanır; istediğiniz zaman işaretleyebilirsiniz.'
                : effectiveVisitStatus === 'wishlist'
                  ? 'Mekân sisteme kaydedilir ve kişisel Gideceklerim listenize eklenir.'
                  : 'Lokanta puanı, fiyat puanı ve yorumunuzla birlikte Gittiklerim listenize eklenir.'}
            </p>
          </div>

          {/* Lokanta Puanı & Fiyat Puanı Sekmeleri */}
          {effectiveVisitStatus === 'visited' && (
            <div className="rounded-xl bg-[var(--app-surface-soft)] border border-[var(--app-border)] p-3 space-y-2.5">
              <div
                role="tablist"
                aria-label="Puanlama türü"
                className="grid grid-cols-2 gap-1.5 p-1 bg-[var(--app-surface-subtle)] rounded-xl"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={ratingTab === 'venue'}
                  onClick={() => setRatingTab('venue')}
                  className={`min-h-[38px] inline-flex items-center justify-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold transition-all whitespace-nowrap ${
                    ratingTab === 'venue'
                      ? 'bg-amber-500 text-white shadow-sm'
                      : 'bg-amber-50/75 dark:bg-amber-500/12 text-amber-900 dark:text-amber-200 hover:bg-amber-100 dark:hover:bg-amber-500/20'
                  }`}
                >
                  <Star
                    className={`w-3.5 h-3.5 shrink-0 ${
                      ratingTab === 'venue' ? 'fill-white text-white' : 'fill-amber-500 text-amber-500'
                    }`}
                  />
                  <span>Lokanta Puanı · {rating}/5</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={ratingTab === 'price'}
                  onClick={() => setRatingTab('price')}
                  className={`min-h-[38px] inline-flex items-center justify-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold transition-all whitespace-nowrap ${
                    ratingTab === 'price'
                      ? 'bg-emerald-600 text-white shadow-sm'
                      : 'bg-emerald-50/75 dark:bg-emerald-500/12 text-emerald-900 dark:text-emerald-200 hover:bg-emerald-100 dark:hover:bg-emerald-500/20'
                  }`}
                >
                  <BadgeTurkishLira
                    className={`w-3.5 h-3.5 shrink-0 ${
                      ratingTab === 'price' ? 'text-white' : 'text-emerald-700 dark:text-emerald-400'
                    }`}
                  />
                  <span>Fiyat Puanı · {priceRating}/5</span>
                </button>
              </div>

              {ratingTab === 'venue' ? (
                <div>
                  <span className="block text-[11px] font-medium text-slate-500 dark:text-zinc-400 mb-1">
                    Lezzet, servis ve genel mekan puanı *
                  </span>
                  <StarRatingInput value={rating} onChange={setRating} />
                </div>
              ) : (
                <div>
                  <span className="block text-[11px] font-medium text-slate-500 dark:text-zinc-400 mb-1">
                    Fiyat / performans değerlendirmesi (1 Çok Pahalı – 5 Çok Uygun)
                  </span>
                  <PriceRatingInput value={priceRating} onChange={setPriceRating} />
                </div>
              )}
            </div>
          )}

          {actor && effectiveVisitStatus === 'visited' && (
            <button
              type="button"
              role="switch"
              aria-checked={isFavorite}
              onClick={() => setIsFavorite((prev) => !prev)}
              className={`w-full rounded-xl border px-3.5 py-2.5 flex items-center justify-between gap-3 text-left transition-colors cursor-pointer ${
                isFavorite
                  ? 'bg-rose-50/90 border-rose-300 text-rose-950 dark:bg-rose-500/15 dark:border-rose-400/45 dark:text-rose-100 theme-gray:bg-rose-500/20 theme-gray:border-rose-400/45 theme-gray:text-rose-50'
                  : 'bg-[var(--app-surface-soft)] border-[var(--app-border)] text-slate-700 dark:text-zinc-200 hover:bg-[var(--app-surface-subtle)]'
              }`}
            >
              <span className="flex items-center gap-2.5 min-w-0">
                <span
                  className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 border transition-colors ${
                    isFavorite
                      ? 'bg-white dark:bg-zinc-900 border-rose-300 dark:border-rose-400/50 text-rose-500'
                      : 'bg-[var(--app-surface)] border-[var(--app-border)] text-slate-400 dark:text-zinc-400'
                  }`}
                >
                  <Heart className={`w-4 h-4 ${isFavorite ? 'fill-rose-500 text-rose-500' : ''}`} />
                </span>
                <span className="min-w-0">
                  <span className="block text-xs font-semibold">Favorilerime de Ekle</span>
                  <span className="block text-[11px] text-slate-500 dark:text-zinc-400">
                    Gidip çok beğendim — Favorilerim listemde görünsün
                  </span>
                </span>
              </span>
              <span
                aria-hidden="true"
                className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold shrink-0 transition-colors ${
                  isFavorite
                    ? 'bg-rose-600 text-white shadow-xs'
                    : 'bg-rose-50 dark:bg-rose-500/15 border border-rose-300 dark:border-rose-400/40 text-rose-700 dark:text-rose-200'
                }`}
              >
                {isFavorite ? 'Favorim' : 'Seç'}
              </span>
            </button>
          )}

          <div>
            <div className="flex items-center justify-between gap-2 mb-1.5">
              <label htmlFor="place-comment" className="text-xs font-semibold text-slate-700 dark:text-zinc-200">
                {effectiveVisitStatus === 'visited' ? 'Yorum *' : 'Not (İsteğe Bağlı)'}
              </label>
              <div className="flex items-center gap-2">
                {effectiveVisitStatus !== 'visited' && (
                  <button
                    type="button"
                    onClick={() => void handlePasteNoteFromClipboard()}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[var(--app-surface-subtle)] border border-[var(--app-border)] text-[11px] font-semibold text-slate-700 dark:text-zinc-200 hover:bg-[var(--app-surface-soft)] transition-colors"
                  >
                    <ClipboardPaste className="w-3 h-3 shrink-0" />
                    <span>Panodan Yapıştır</span>
                  </button>
                )}
                <span className="font-mono text-[11px] text-slate-400 dark:text-zinc-400 tabular-nums">
                  {comment.length}/{STORAGE_LIMITS.COMMENT_MAX}
                </span>
              </div>
            </div>
            <textarea
              ref={noteTextareaRef}
              id="place-comment"
              required={effectiveVisitStatus === 'visited'}
              rows={effectiveVisitStatus === 'visited' ? 3 : 2}
              maxLength={STORAGE_LIMITS.COMMENT_MAX}
              value={comment}
              onChange={(e) => {
                setComment(e.target.value);
                if (notePasteHint) setNotePasteHint(null);
              }}
              onPaste={(e) => {
                if (effectiveVisitStatus === 'visited') return;
                const pasted = e.clipboardData?.getData('text');
                if (pasted) {
                  e.preventDefault();
                  const cleanNote = extractCleanNoteFromClipboardText(pasted);
                  if (!cleanNote) {
                    setNotePasteHint(
                      'Panoda yalnızca bağlantı var; buraya sadece isteğe bağlı not metni yapıştırılabilir.'
                    );
                    return;
                  }
                  setNotePasteHint(null);
                  setComment((prev) =>
                    (prev.trim() ? `${prev.trim()}\n${cleanNote}` : cleanNote).slice(
                      0,
                      STORAGE_LIMITS.COMMENT_MAX
                    )
                  );
                }
              }}
              placeholder={
                effectiveVisitStatus === 'visited'
                  ? 'Yemekler, kahve veya ortam nasıldı? Varsa link de ekleyebilirsiniz.'
                  : effectiveVisitStatus === 'wishlist'
                    ? 'Neden gitmek istiyorsunuz? (Örn: Kokoreçi meşhurmuş, hafta sonu bakalım)'
                    : 'Mekân hakkında kısa bilgi veya not ekleyebilirsiniz (isteğe bağlı).'
              }
              className="w-full px-3.5 py-2.5 rounded-xl border border-[var(--app-border-strong)] bg-[var(--app-surface-soft)] text-base sm:text-sm text-slate-900 dark:text-zinc-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-emerald-600 resize-y"
            />
            {effectiveVisitStatus !== 'visited' && notePasteHint && (
              <p className="mt-1 text-[11px] text-slate-600 dark:text-zinc-300 bg-[var(--app-surface-subtle)] border border-[var(--app-border)] rounded-lg px-2.5 py-1.5">
                {notePasteHint}
              </p>
            )}
          </div>

          {/* Telefon (İsteğe Bağlı) */}
          <div className="space-y-1.5">
            <label
              htmlFor="place-phone"
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-zinc-200"
            >
              <Phone className="w-3.5 h-3.5 text-teal-700 dark:text-teal-400 shrink-0" />
              <span>Telefon</span>
              <span className="font-normal text-slate-400 dark:text-zinc-500">(isteğe bağlı)</span>
            </label>
            <div className="relative">
              <input
                id="place-phone"
                type="tel"
                inputMode="tel"
                autoComplete="tel"
                maxLength={STORAGE_LIMITS.PHONE_MAX}
                value={phone}
                onChange={(e) => {
                  const val = e.target.value;
                  phoneTouchedRef.current = Boolean(val.trim());
                  if (autoFilledPhoneRef.current && val !== autoFilledPhoneRef.current) {
                    autoFilledPhoneRef.current = '';
                  }
                  setPhone(val);
                }}
                placeholder="Örn: 0212 555 00 00"
                className="w-full min-h-[42px] px-3.5 pr-9 py-2 rounded-xl border border-[var(--app-border-strong)] bg-[var(--app-surface-soft)] text-base sm:text-sm text-slate-900 dark:text-zinc-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-emerald-600 tabular-nums"
              />
              {phone && (
                <button
                  type="button"
                  onClick={() => {
                    phoneTouchedRef.current = false;
                    autoFilledPhoneRef.current = '';
                    setPhone('');
                  }}
                  aria-label="Telefonu temizle"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 w-6 h-6 rounded-full flex items-center justify-center text-slate-400 hover:text-slate-700 dark:hover:text-zinc-200"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

          {/* Fotoğraf & Fiş */}
          <div className="rounded-2xl border border-[var(--app-border)] bg-[var(--app-surface-soft)] overflow-hidden">
            <button
              type="button"
              onClick={() => setShowMediaSection((prev) => !prev)}
              aria-expanded={showMediaSection}
              className="w-full min-h-[44px] px-3.5 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-[var(--app-surface-subtle)] transition-colors cursor-pointer"
            >
              <div className="flex items-center gap-2 min-w-0">
                <Camera className="w-4 h-4 text-emerald-700 dark:text-emerald-400 shrink-0" />
                <span className="text-xs font-semibold text-slate-800 dark:text-zinc-100 truncate">
                  {effectiveVisitStatus === 'visited'
                    ? 'Fotoğraf & Fiş Ekle'
                    : 'Mekân Fotoğrafı Ekle'}
                </span>
                {(photos.length > 0 || (effectiveVisitStatus === 'visited' && (receiptImage || receiptNote.trim()))) && (
                  <span className="text-[11px] font-medium text-emerald-700 dark:text-emerald-400 shrink-0">
                    {[
                      photos.length > 0 ? `${photos.length} fotoğraf` : '',
                      effectiveVisitStatus === 'visited' && (receiptImage || receiptNote.trim())
                        ? 'Fiş ✓'
                        : '',
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                )}
              </div>
              <ChevronDown
                className={`w-4 h-4 text-slate-500 dark:text-zinc-400 shrink-0 transition-transform ${
                  showMediaSection ? 'rotate-180' : ''
                }`}
              />
            </button>

            {showMediaSection && (
              <div className="px-3.5 pb-3.5 pt-2.5 border-t border-[var(--app-border)] space-y-3.5 bg-[var(--app-surface)]">
                <PhotoUploader
                  photos={photos}
                  onChange={(next) => {
                    photosTouchedRef.current = true;
                    setPhotos(next);
                  }}
                  onProcessingChange={setUploadingPhoto}
                  label={
                    effectiveVisitStatus !== 'visited'
                      ? `Mekân Fotoğrafı (en fazla ${STORAGE_LIMITS.MAX_PHOTOS})`
                      : undefined
                  }
                />

                {canTryAlternatePhoto && (
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void handleTryAlternatePhoto()}
                        disabled={fetchingAltPhoto || uploadingAutoPhoto || photoQuotaBlocked}
                        className="min-h-[34px] inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-[var(--app-border-strong)] bg-[var(--app-surface-subtle)] text-[11px] font-semibold text-slate-700 dark:text-zinc-200 hover:bg-slate-200/70 dark:hover:bg-zinc-700/70 disabled:opacity-55 disabled:cursor-not-allowed transition-colors cursor-pointer"
                      >
                        {fetchingAltPhoto ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                        ) : (
                          <RefreshCw className="w-3.5 h-3.5 shrink-0" />
                        )}
                        <span>
                          {fetchingAltPhoto
                            ? 'Yükleniyor...'
                            : activePhotoIdx >= 0
                              ? `Başka fotoğraf dene (${activePhotoIdx + 1}/${photoCandidates.length})`
                              : `Google'dan başka fotoğraf dene (${photoCandidates.length} aday)`}
                        </span>
                      </button>
                      <span className="text-[11px] text-slate-500 dark:text-zinc-400">
                        Önbellekte yoksa her deneme 1 foto kotası kullanır
                      </span>
                    </div>
                    {altPhotoNotice && (
                      <p
                        className={`text-[11px] leading-snug flex items-start gap-1.5 ${
                          altPhotoNotice.tone === 'warn'
                            ? 'text-amber-700 dark:text-amber-300'
                            : 'text-slate-600 dark:text-zinc-300'
                        }`}
                      >
                        {altPhotoNotice.tone === 'warn' && (
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                        )}
                        <span>{altPhotoNotice.text}</span>
                      </p>
                    )}
                  </div>
                )}

                {effectiveVisitStatus === 'visited' && (
                  <ReceiptUploader
                    receiptImage={receiptImage}
                    receiptNote={receiptNote}
                    onImageChange={setReceiptImage}
                    onNoteChange={setReceiptNote}
                    onProcessingChange={setUploadingReceipt}
                  />
                )}
              </div>
            )}
          </div>

          {!hasExactMatch && hasStrongMatch && (
            <label className="flex items-start gap-2.5 rounded-xl border border-amber-200/90 dark:border-amber-400/35 bg-amber-50/80 dark:bg-amber-500/12 px-3.5 py-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={overrideStrongDuplicate}
                onChange={(e) => setOverrideStrongDuplicate(e.target.checked)}
                className="mt-0.5 w-4 h-4 rounded border-amber-400 text-emerald-700 focus:ring-emerald-600 shrink-0"
              />
              <span className="text-xs font-medium text-amber-950 dark:text-amber-100 leading-snug">
                Yukarıdaki kayıttan farklı bir işletme / şube olduğunu onaylıyorum, yeni kayıt olarak ekle
              </span>
            </label>
          )}

          {isDuplicateBlocked && (
            <div
              role="status"
              className={`rounded-xl border p-3.5 space-y-2 ${
                hasExactMatch
                  ? 'bg-rose-500/10 dark:bg-rose-500/15 border-rose-300/80 dark:border-rose-400/40'
                  : 'bg-amber-50/80 dark:bg-amber-500/12 border-amber-200/80 dark:border-amber-400/35'
              }`}
            >
              <div className="flex items-start gap-2.5">
                <AlertTriangle
                  className={`w-4 h-4 shrink-0 mt-0.5 ${
                    hasExactMatch
                      ? 'text-rose-600 dark:text-rose-400'
                      : 'text-amber-600 dark:text-amber-400'
                  }`}
                />
                <div className="space-y-1">
                  <p
                    className={`text-xs font-semibold ${
                      hasExactMatch
                        ? 'text-rose-950 dark:text-rose-200'
                        : 'text-amber-950 dark:text-amber-200'
                    }`}
                  >
                    {hasExactMatch
                      ? 'Bu mekân daha önce eklenmiş.'
                      : 'Benzer isimli mevcut bir kayıt tespit edildi.'}
                  </p>
                  <p
                    className={`text-[11px] leading-relaxed ${
                      hasExactMatch
                        ? 'text-rose-900/90 dark:text-rose-200/85'
                        : 'text-amber-900/90 dark:text-amber-200/85'
                    }`}
                  >
                    {hasExactMatch
                      ? 'Aynı mekânın tekrar kaydedilmemesi için ekleme işlemi kapatıldı. Mevcut kayda puan/yorum ekleyebilir veya Gitmek İstiyorum listenize alabilirsiniz.'
                      : 'Farklı bir işletmeyse yukarıdaki onay kutusunu işaretleyerek kaydedebilir veya mevcut kayda puan/yorum ekleyebilirsiniz.'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() =>
                  duplicateAlertRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
                }
                className={`text-[11px] font-semibold hover:underline ${
                  hasExactMatch
                    ? 'text-rose-700 dark:text-rose-300'
                    : 'text-amber-800 dark:text-amber-300'
                }`}
              >
                Eşleşen mevcut kaydı incele ↑
              </button>
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="rounded-xl bg-rose-50 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-400/40 px-3.5 py-2.5 text-xs font-medium text-rose-700 dark:text-rose-200 break-words"
            >
              {error}
            </div>
          )}

          </div>

          <div className="shrink-0 border-t border-[var(--app-border)] bg-[var(--app-surface)] px-4 sm:px-5 py-3 pb-safe flex items-center gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[52px] px-4 rounded-2xl border border-slate-300 dark:border-zinc-600 bg-slate-100 dark:bg-zinc-800 text-sm font-semibold text-slate-800 dark:text-zinc-100 hover:bg-slate-200 dark:hover:bg-zinc-700 transition-colors cursor-pointer"
            >
              Vazgeç
            </button>
            <button
              type="submit"
              disabled={submitting || uploadingMedia || isDuplicateBlocked}
              className={`flex-1 min-h-[52px] px-5 rounded-2xl text-white text-[15px] font-bold active:scale-[0.99] transition-all flex items-center justify-center gap-2 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer ${
                effectiveVisitStatus === 'wishlist'
                  ? 'bg-gradient-to-r from-orange-500 to-amber-500 hover:from-orange-400 hover:to-amber-400 shadow-lg shadow-orange-500/30'
                  : effectiveVisitStatus === 'visited'
                    ? 'bg-gradient-to-r from-sky-600 to-emerald-600 hover:from-sky-500 hover:to-emerald-500 shadow-lg shadow-sky-600/30'
                    : 'bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 shadow-lg shadow-emerald-600/30'
              }`}
            >
              {(submitting || uploadingMedia) && <Loader2 className="w-4.5 h-4.5 animate-spin" />}
              <span>
                {submitting
                  ? 'Kaydediliyor...'
                  : uploadingMedia
                    ? 'Görsel yükleniyor...'
                    : hasExactMatch
                      ? 'Bu Mekân Zaten Kayıtlı'
                      : isDuplicateBlocked
                        ? 'Önce Benzer Kaydı Onaylayın'
                        : effectiveVisitStatus === 'wishlist'
                          ? 'Gidilecek Olarak Kaydet'
                          : effectiveVisitStatus === 'visited'
                            ? 'Gittim Olarak Kaydet'
                            : 'Kaydı Tamamla'}
              </span>
            </button>
          </div>
        </form>
        )}
      </div>
    </div>
  );
};
