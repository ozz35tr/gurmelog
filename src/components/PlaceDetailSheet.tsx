import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  BadgeTurkishLira,
  Bookmark,
  BookmarkCheck,
  BookmarkPlus,
  Camera,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  ExternalLink,
  GitMerge,
  Globe,
  Heart,
  HeartOff,
  Link2,
  Loader2,
  Lock,
  MapPin,
  MessageSquarePlus,
  Pencil,
  Phone,
  Plus,
  Receipt,
  RefreshCw,
  RotateCcw,
  Send,
  Share2,
  ShieldCheck,
  Star,
  Trash2,
  Users,
  UtensilsCrossed,
  X,
} from 'lucide-react';
import { formatFriendlyFirestoreError } from '../lib/firebase';
import {
  extractAllUrlsFromText,
  extractPromoLinkInput,
  extractSharedMapsInput,
  getPlaceExternalMapsUrl,
  getPromoPlatformLabel,
  isKnownBogusGoogleCenter,
  isValidCoordinatePair,
  isWithinTurkeyBounds,
  maskAuthorName,
  normalizeLinkDedupeKey,
  normalizeTurkishSearchText,
  parseCoordinatePairInput,
  resolveGoogleMapsLink,
  toTurkishTitleCase,
} from '../lib/mapsLink';
import { compressAndUploadImageDataUrl, getCanonicalImageDedupeKey } from '../lib/imageUtils';
import { sharePlaceDetails } from '../lib/sharePlace';
import {
  addReview,
  adminClearPlaceFavorites,
  adminMergePlaces,
  adminUpdatePlace,
  deleteReview,
  formatVisitCooldownRemaining,
  isLocalDeviceRecord,
  markPlaceAsWishlist,
  removePlace,
  subscribeUserOrLocalPlaceReviews,
  updateCoverImage,
  updateMapsUrl,
  updatePhone,
  updatePlaceMetadata,
  updatePromoUrl,
  updateReview,
  VISIT_COOLDOWN_MS,
  type CloudActor,
  type PlaceVisitEntry,
} from '../lib/placeRepository';
import {
  fetchEditSuggestions,
  reviewPlaceEditSuggestion,
  submitPlaceEditSuggestion,
} from '../lib/tursoService';
import {
  BUILT_IN_CATEGORY_KEYS,
  PRODUCT_TYPE_PRESETS,
  STORAGE_LIMITS,
  getCategoryLabel,
  getTelHref,
  isUnreviewedPlace,
  normalizePhoneDisplay,
  type PlaceCategory,
  type PlaceEditSuggestion,
  type PlaceItem,
  type PromoLinkItem,
  type ReviewItem,
} from '../types/place';
import { ConfirmDeleteModal } from './ConfirmDeleteModal';
import { LinkifiedText } from './LinkifiedText';
import { PhotoUploader } from './PhotoUploader';
import { PriceRatingDisplay, PriceRatingInput, PRICE_RATING_LABELS } from './PriceRating';
import { PromoPlatformIcon } from './PromoPlatformIcon';
import { ReceiptUploader } from './ReceiptUploader';
import { ResilientImage } from './ResilientImage';
import { StarRatingDisplay, StarRatingInput } from './StarRating';
import { useSheetPullToDismiss } from '../hooks/useSheetPullToDismiss';

interface PlaceDetailSheetProps {
  actor?: CloudActor | null;
  unverifiedEmail?: string | null;
  place: PlaceItem;
  allPlaces?: PlaceItem[];
  isInUserWishlist?: boolean;
  isFavorited?: boolean;
  isMyVisited?: boolean;
  visitEntry?: PlaceVisitEntry;
  cooldownNowMs?: number;
  initialShowReviewForm?: boolean;
  initialReviewRating?: 1 | 2 | 3 | 4 | 5;
  initialReviewPriceRating?: 1 | 2 | 3 | 4 | 5;
  initialReviewComment?: string;
  onToggleUserWishlist?: (place: PlaceItem) => Promise<void> | void;
  onToggleFavorite?: (place: PlaceItem) => Promise<void> | void;
  onIncrementVisit?: (place: PlaceItem) => Promise<void> | void;
  onRevertedToWishlist?: (place: PlaceItem) => void;
  onMerged?: (targetPlace: PlaceItem | null) => void;
  onFavoritesCleared?: (place: PlaceItem, clearedCount: number) => void;
  onSuggestionsChanged?: (pendingCount?: number) => void;
  onRequestSignIn?: () => void;
  onClose: () => void;
  onDeleted: () => void;
}

function formatDate(ts: number): string {
  if (!ts) return 'Az önce';
  return new Date(ts).toLocaleDateString('tr-TR', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

function formatCoordsDraft(lat?: number | null, lng?: number | null): string {
  if (!isValidCoordinatePair(lat, lng)) return '';
  return `${Number((lat as number).toFixed(6))}, ${Number((lng as number).toFixed(6))}`;
}

export const PlaceDetailSheet: React.FC<PlaceDetailSheetProps> = ({
  actor,
  unverifiedEmail = null,
  place,
  allPlaces = [],
  isInUserWishlist = false,
  isFavorited = false,
  isMyVisited = false,
  visitEntry,
  cooldownNowMs,
  initialShowReviewForm = false,
  initialReviewRating = 5,
  initialReviewPriceRating = 3,
  initialReviewComment = '',
  onToggleUserWishlist,
  onToggleFavorite,
  onIncrementVisit,
  onRevertedToWishlist,
  onMerged,
  onFavoritesCleared,
  onSuggestionsChanged,
  onRequestSignIn,
  onClose,
  onDeleted,
}) => {
  const [reviews, setReviews] = useState<ReviewItem[]>([]);
  const [loadingReviews, setLoadingReviews] = useState(true);
  const [detailTab, setDetailTab] = useState<'overview' | 'media' | 'manage'>('overview');
  const [showReviewForm, setShowReviewForm] = useState(initialShowReviewForm);
  const reviewFormContainerRef = useRef<HTMLDivElement | null>(null);
  const reviewCommentRef = useRef<HTMLTextAreaElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const backdropPointerDownRef = useRef(false);
  const [confirmRevertWishlist, setConfirmRevertWishlist] = useState(false);
  const [revertingToWishlist, setRevertingToWishlist] = useState(false);

  const [rating, setRating] = useState<1 | 2 | 3 | 4 | 5>(initialReviewRating);
  const [priceRating, setPriceRating] = useState<1 | 2 | 3 | 4 | 5>(initialReviewPriceRating);
  const [newReviewRatingTab, setNewReviewRatingTab] = useState<'venue' | 'price'>('venue');
  const [comment, setComment] = useState(initialReviewComment);
  const [photos, setPhotos] = useState<string[]>([]);
  const [receiptImage, setReceiptImage] = useState('');
  const [receiptNote, setReceiptNote] = useState('');
  const [uploadingNewPhoto, setUploadingNewPhoto] = useState(false);
  const [uploadingNewReceipt, setUploadingNewReceipt] = useState(false);
  const uploadingNewMedia = uploadingNewPhoto || uploadingNewReceipt;
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lightboxImage, setLightboxImage] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);
  const [shareFeedback, setShareFeedback] = useState<'shared' | 'copied' | null>(null);
  const [sharing, setSharing] = useState(false);

  // Per-user own review editing state
  const [editingReviewId, setEditingReviewId] = useState<string | null>(null);
  const [editReviewRating, setEditReviewRating] = useState<1 | 2 | 3 | 4 | 5>(5);
  const [editReviewPriceRating, setEditReviewPriceRating] = useState<1 | 2 | 3 | 4 | 5 | undefined>(undefined);
  const [editReviewRatingTab, setEditReviewRatingTab] = useState<'venue' | 'price'>('venue');
  const [editReviewComment, setEditReviewComment] = useState('');
  const [editReviewPhotos, setEditReviewPhotos] = useState<string[]>([]);
  const [editReviewReceiptImage, setEditReviewReceiptImage] = useState('');
  const [editReviewReceiptNote, setEditReviewReceiptNote] = useState('');
  const [uploadingEditPhoto, setUploadingEditPhoto] = useState(false);
  const [uploadingEditReceipt, setUploadingEditReceipt] = useState(false);
  const uploadingEditMedia = uploadingEditPhoto || uploadingEditReceipt;
  const [editReviewError, setEditReviewError] = useState<string | null>(null);
  const [savingReviewEdit, setSavingReviewEdit] = useState(false);

  const [editingLink, setEditingLink] = useState(false);
  const [linkDraft, setLinkDraft] = useState(place.mapsUrl || '');
  const [coordsDraft, setCoordsDraft] = useState(() => formatCoordsDraft(place.lat, place.lng));
  const [coordsHint, setCoordsHint] = useState<string | null>(null);
  const [resolvingCoords, setResolvingCoords] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [savingLink, setSavingLink] = useState(false);

  const [editingPhone, setEditingPhone] = useState(false);
  const [phoneDraft, setPhoneDraft] = useState(place.phone || '');
  const [phoneError, setPhoneError] = useState<string | null>(null);
  const [savingPhone, setSavingPhone] = useState(false);

  const [editingPromoLinkId, setEditingPromoLinkId] = useState<string | null>(null);
  const [addingPromoLink, setAddingPromoLink] = useState(false);
  const [promoDraft, setPromoDraft] = useState('');
  const [promoError, setPromoError] = useState<string | null>(null);
  const [savingPromo, setSavingPromo] = useState(false);
  const [copiedPromoLinkId, setCopiedPromoLinkId] = useState<string | null>(null);
  const [showAllCommunityLinks, setShowAllCommunityLinks] = useState(false);

  // Cover photo editing (no rating/review required)
  const [editingCoverPhoto, setEditingCoverPhoto] = useState(false);
  const [coverPhotoDraft, setCoverPhotoDraft] = useState(place.coverImage || '');
  const [compressingCoverPhoto, setCompressingCoverPhoto] = useState(false);
  const [savingCoverPhoto, setSavingCoverPhoto] = useState(false);
  const [coverPhotoError, setCoverPhotoError] = useState<string | null>(null);

  // Multi-product, location & category metadata editing
  const [editingMeta, setEditingMeta] = useState(false);
  const [selectedCuisines, setSelectedCuisines] = useState<string[]>(place.cuisineTypes || []);
  const [customCuisineInput, setCustomCuisineInput] = useState('');
  const [locationDraft, setLocationDraft] = useState(place.locationArea || '');
  const [categoryDraft, setCategoryDraft] = useState<PlaceCategory>(place.category);
  const [customCategoryInput, setCustomCategoryInput] = useState('');
  const [savingMeta, setSavingMeta] = useState(false);

  // Edit suggestion flow for locked category / cuisine fields
  const [suggestOpen, setSuggestOpen] = useState(false);
  const [suggestCategoryDraft, setSuggestCategoryDraft] = useState<PlaceCategory>(place.category);
  const [suggestCustomCategory, setSuggestCustomCategory] = useState('');
  const [suggestCuisinesDraft, setSuggestCuisinesDraft] = useState<string[]>(place.cuisineTypes || []);
  const [suggestCustomCuisine, setSuggestCustomCuisine] = useState('');
  const [suggestNoteDraft, setSuggestNoteDraft] = useState('');
  const [submittingSuggestion, setSubmittingSuggestion] = useState(false);
  const [suggestionError, setSuggestionError] = useState<string | null>(null);
  const [suggestionFeedback, setSuggestionFeedback] = useState<string | null>(null);
  const [myPendingSuggestion, setMyPendingSuggestion] = useState<PlaceEditSuggestion | null>(null);
  const [adminPlaceSuggestions, setAdminPlaceSuggestions] = useState<PlaceEditSuggestion[]>([]);
  const [actingSuggestionId, setActingSuggestionId] = useState<string | null>(null);

  // Admin full place edit & duplicate merge states
  const [editingAdminPlace, setEditingAdminPlace] = useState(false);
  const [adminNameDraft, setAdminNameDraft] = useState(place.name);
  const [adminCategoryDraft, setAdminCategoryDraft] = useState<PlaceCategory>(place.category);
  const [adminCustomCategory, setAdminCustomCategory] = useState('');
  const [adminLocationDraft, setAdminLocationDraft] = useState(place.locationArea || '');
  const [adminCuisinesDraft, setAdminCuisinesDraft] = useState<string[]>(place.cuisineTypes || []);
  const [adminCustomCuisine, setAdminCustomCuisine] = useState('');
  const [adminMapsUrlDraft, setAdminMapsUrlDraft] = useState(place.mapsUrl || '');
  const [adminCoordsDraft, setAdminCoordsDraft] = useState(() => formatCoordsDraft(place.lat, place.lng));
  const [adminCoordsHint, setAdminCoordsHint] = useState<string | null>(null);
  const [resolvingAdminCoords, setResolvingAdminCoords] = useState(false);
  const [adminPromoUrlDraft, setAdminPromoUrlDraft] = useState(place.promoUrl || '');
  const [adminPhoneDraft, setAdminPhoneDraft] = useState(place.phone || '');
  const [savingAdminPlace, setSavingAdminPlace] = useState(false);
  const [adminPlaceError, setAdminPlaceError] = useState<string | null>(null);

  const [mergingPlaceOpen, setMergingPlaceOpen] = useState(false);
  const [mergeSearchQuery, setMergeSearchQuery] = useState('');
  const [selectedMergeTargetId, setSelectedMergeTargetId] = useState('');
  const [mergingPlace, setMergingPlace] = useState(false);
  const [mergeError, setMergeError] = useState<string | null>(null);

  const [confirmClearFavoritesOpen, setConfirmClearFavoritesOpen] = useState(false);
  const [clearingFavorites, setClearingFavorites] = useState(false);
  const [clearFavoritesError, setClearFavoritesError] = useState<string | null>(null);

  // Delete confirmation states
  const [confirmDeletePlaceOpen, setConfirmDeletePlaceOpen] = useState(false);
  const [deletingPlace, setDeletingPlace] = useState(false);
  const [deletePlaceError, setDeletePlaceError] = useState<string | null>(null);
  const [pendingDeleteReview, setPendingDeleteReview] = useState<ReviewItem | null>(null);
  const [deletingReview, setDeletingReview] = useState(false);
  const [deleteReviewError, setDeleteReviewError] = useState<string | null>(null);

  const {
    backdropRef,
    sheetRef,
    headerRef,
    contentScrollRef,
    heightDvh,
    setHeightDvh,
    isFullHeight,
    isDesktopDrawer,
    shouldIgnoreBackdropClick,
  } = useSheetPullToDismiss({
    onClose,
    disabled: Boolean(lightboxImage || confirmDeletePlaceOpen || pendingDeleteReview),
    mouseBreakpointPx: 1024,
    restrictTouchToBreakpoint: true,
    resizable: true,
    initialHeightDvh: 100,
  });

  const isLocalPlace = isLocalDeviceRecord(place.ownerId);
  const isAdmin = Boolean(actor?.isAdmin);
  const canWritePlaceOrReview = Boolean(actor) || isLocalPlace;
  const canAddReview = Boolean(actor);
  const canManagePlace = actor ? place.ownerId === actor.uid || isAdmin : isLocalPlace;

  const hasSavedCategory = Boolean((place.category || '').trim());
  const effectiveCategoryOwnerId = hasSavedCategory
    ? place.categoryOwnerId || place.ownerId
    : '';
  const canEditCategory = !hasSavedCategory
    ? canWritePlaceOrReview
    : actor
      ? effectiveCategoryOwnerId === actor.uid || isAdmin
      : isLocalPlace;

  const hasSavedCuisines = (place.cuisineTypes || []).length > 0;
  const effectiveCuisineOwnerId = hasSavedCuisines
    ? place.cuisineOwnerId || place.ownerId
    : '';
  const canEditCuisines = !hasSavedCuisines
    ? canWritePlaceOrReview
    : actor
      ? effectiveCuisineOwnerId === actor.uid || isAdmin
      : isLocalPlace;

  const hasSavedLocationArea = Boolean((place.locationArea || '').trim());
  const effectiveLocationOwnerId = hasSavedLocationArea
    ? place.locationAreaOwnerId || place.ownerId
    : '';
  const canEditLocationArea = !hasSavedLocationArea
    ? canWritePlaceOrReview
    : actor
      ? effectiveLocationOwnerId === actor.uid || isAdmin
      : isLocalPlace;

  const canEditAnyMeta = canEditCategory || canEditCuisines || canEditLocationArea;
  const canSuggestLockedFields =
    Boolean(actor) && !isAdmin && !isLocalPlace && (!canEditCategory || !canEditCuisines);
  const canOnlyFillMissingMeta =
    canEditAnyMeta &&
    ((canEditCategory && !hasSavedCategory) ||
      (canEditCuisines && !hasSavedCuisines) ||
      (canEditLocationArea && !hasSavedLocationArea)) &&
    !(
      (canEditCategory && hasSavedCategory) ||
      (canEditCuisines && hasSavedCuisines) ||
      (canEditLocationArea && hasSavedLocationArea)
    );

  const isWishlist = place.visitStatus === 'wishlist' && place.reviewCount === 0;
  const isUnreviewed = isUnreviewedPlace(place);
  const hasUserVisited = Boolean(
    actor &&
      ((place.ownerId === actor.uid && place.visitStatus === 'visited') ||
        reviews.some((r) => r.ownerId === actor.uid))
  );
  const canRevertToWishlist = !isUnreviewed && (actor ? hasUserVisited : isLocalPlace);

  const distinctReviewerCount = new Set(reviews.map((r) => r.ownerId).filter(Boolean)).size;
  const visitorCount =
    !loadingReviews && reviews.length > 0
      ? Math.max(place.visitorCount ?? 0, distinctReviewerCount)
      : place.visitorCount ?? (isUnreviewed ? 0 : place.reviewCount > 0 ? 1 : 0);

  const hasAnyReceipt = Boolean(
    place.hasReceipt || reviews.some((r) => Boolean(r.receiptImage || r.receiptNote))
  );

  useEffect(() => {
    setLinkDraft(place.mapsUrl || '');
    setCoordsDraft(formatCoordsDraft(place.lat, place.lng));
    setCoordsHint(null);
    setEditingLink(false);
    setLinkError(null);
  }, [place.id, place.mapsUrl, place.lat, place.lng]);

  useEffect(() => {
    setPhoneDraft(place.phone || '');
    setEditingPhone(false);
    setPhoneError(null);
  }, [place.id, place.phone]);

  useEffect(() => {
    setEditingPromoLinkId(null);
    setAddingPromoLink(false);
    setPromoDraft('');
    setPromoError(null);
    setCopiedPromoLinkId(null);
    setShowAllCommunityLinks(false);
    setEditingReviewId(null);
    setEditReviewError(null);
    setEditingAdminPlace(false);
    setAdminPlaceError(null);
    setMergingPlaceOpen(false);
    setMergeSearchQuery('');
    setSelectedMergeTargetId('');
    setMergeError(null);
    setEditingMeta(false);
    setSuggestOpen(false);
    setSuggestionError(null);
    setSuggestionFeedback(null);
    setDetailTab('overview');
  }, [place.id]);

  useEffect(() => {
    setCoverPhotoDraft(place.coverImage || '');
    setEditingCoverPhoto(false);
    setCoverPhotoError(null);
  }, [place.id, place.coverImage]);

  useEffect(() => {
    setSelectedCuisines(place.cuisineTypes || []);
    setLocationDraft(place.locationArea || '');
    setCategoryDraft(place.category);
    setAdminNameDraft(place.name);
    setAdminCategoryDraft(place.category);
    setAdminLocationDraft(place.locationArea || '');
    setAdminCuisinesDraft(place.cuisineTypes || []);
    setAdminMapsUrlDraft(place.mapsUrl || '');
    setAdminCoordsDraft(formatCoordsDraft(place.lat, place.lng));
    setAdminCoordsHint(null);
    setAdminPromoUrlDraft(place.promoUrl || '');
    setAdminPhoneDraft(place.phone || '');
  }, [
    place.name,
    place.cuisineTypes,
    place.locationArea,
    place.category,
    place.mapsUrl,
    place.lat,
    place.lng,
    place.promoUrl,
    place.phone,
  ]);

  useEffect(() => {
    setLoadingReviews(true);
    const unsub = subscribeUserOrLocalPlaceReviews(
      actor,
      place.id,
      (items) => {
        setReviews(items);
        setLoadingReviews(false);
      },
      (err) => {
        setError(formatFriendlyFirestoreError(err, 'Yorumlar yüklenemedi.'));
        setLoadingReviews(false);
      }
    );
    return () => unsub();
  }, [actor, place.id]);

  useEffect(() => {
    if (!actor || isLocalPlace) {
      setMyPendingSuggestion(null);
      setAdminPlaceSuggestions([]);
      return;
    }
    if (!isAdmin && !canSuggestLockedFields) {
      setMyPendingSuggestion(null);
      return;
    }
    let cancelled = false;
    void fetchEditSuggestions(place.id)
      .then((res) => {
        if (cancelled) return;
        if (isAdmin) {
          setAdminPlaceSuggestions(res.suggestions);
          onSuggestionsChanged?.(res.pendingCount);
        } else {
          setMyPendingSuggestion(res.suggestions[0] || null);
        }
      })
      .catch(() => {
        // Non-blocking suggestion load
      });
    return () => {
      cancelled = true;
    };
  }, [actor, isAdmin, isLocalPlace, place.id, canSuggestLockedFields]);

  const openReviewForm = (focusComment = true) => {
    setError(null);
    setDetailTab('overview');
    setShowReviewForm(true);
    window.setTimeout(() => {
      reviewFormContainerRef.current?.scrollIntoView({
        behavior: 'smooth',
        block: 'nearest',
      });
      if (focusComment) {
        reviewCommentRef.current?.focus({ preventScroll: true });
      }
    }, 60);
  };

  useEffect(() => {
    if (initialShowReviewForm) {
      openReviewForm(true);
    }
  }, [initialShowReviewForm]);

  const getImageDedupeKey = (src: string): string => getCanonicalImageDedupeKey(src);
  const seenPhotoKeys = new Set<string>();
  const allPhotos = [
    ...(place.coverImage ? [place.coverImage] : []),
    ...reviews.flatMap((r) => r.photos || []),
  ].filter((src) => {
    const key = getImageDedupeKey(src);
    if (seenPhotoKeys.has(key)) return false;
    seenPhotoKeys.add(key);
    return true;
  });

  const receiptReviews = reviews.filter((r) => Boolean(r.receiptImage || r.receiptNote));
  const mediaCount = allPhotos.length + receiptReviews.length;
  const hasAnyPhoto = allPhotos.length > 0 || Boolean(place.coverImage);
  const effectiveCoverOwnerId = place.coverImage
    ? place.coverImageOwnerId || place.ownerId
    : '';
  const canAddMissingCoverPhoto =
    Boolean(actor || isLocalPlace) &&
    !hasAnyPhoto &&
    (!loadingReviews || place.reviewCount === 0);
  const canEditExistingCoverPhoto = Boolean(
    place.coverImage && (actor ? effectiveCoverOwnerId === actor.uid || isAdmin : isLocalPlace)
  );
  const canManageCoverPhoto = canAddMissingCoverPhoto || canEditExistingCoverPhoto;

  const getReviewSocialUrls = (rev: ReviewItem): string[] => {
    const raw =
      rev.socialUrls && rev.socialUrls.length > 0
        ? rev.socialUrls
        : rev.socialUrl
          ? [rev.socialUrl]
          : [];
    const out: string[] = [];
    const seen = new Set<string>();
    for (const u of raw) {
      if (!u || !/^https?:\/\//i.test(u)) continue;
      const key = normalizeLinkDedupeKey(u);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push(u);
    }
    return out;
  };

  const getCardSocialLinks = (): PromoLinkItem[] =>
    place.promoLinks && place.promoLinks.length > 0
      ? place.promoLinks.filter((item) => Boolean(item.url && /^https?:\/\//i.test(item.url)))
      : place.promoUrl && /^https?:\/\//i.test(place.promoUrl)
        ? [
            {
              id: 'primary',
              url: place.promoUrl,
              ownerId: place.promoUrlOwnerId || place.ownerId,
              authorName: place.authorName,
              createdAt: place.createdAt,
            },
          ]
        : [];

  const findDuplicatePlaceLinkError = (
    candidateUrls: string[],
    commentText: string,
    excludeReviewId?: string
  ): string | null => {
    const cardKeys = new Set(
      getCardSocialLinks()
        .map((l) => normalizeLinkDedupeKey(l.url))
        .filter(Boolean)
    );
    const otherReviewKeys = new Set<string>();
    for (const rev of reviews) {
      if (excludeReviewId && rev.id === excludeReviewId) continue;
      for (const u of getReviewSocialUrls(rev)) {
        const key = normalizeLinkDedupeKey(u);
        if (key) otherReviewKeys.add(key);
      }
      for (const u of extractAllUrlsFromText(rev.comment)) {
        const key = normalizeLinkDedupeKey(u);
        if (key) otherReviewKeys.add(key);
      }
    }

    const seenCandidate = new Set<string>();
    for (const u of candidateUrls) {
      const key = normalizeLinkDedupeKey(u);
      if (!key) continue;
      if (seenCandidate.has(key)) {
        return 'Aynı bağlantıyı birden fazla kez ekleyemezsiniz.';
      }
      seenCandidate.add(key);
      if (cardKeys.has(key)) {
        return 'Bu bağlantı mekânın ana sosyal medya linkinde zaten ekli.';
      }
      if (otherReviewKeys.has(key)) {
        return 'Bu bağlantı daha önce başka bir yorumda paylaşılmış.';
      }
    }

    for (const u of extractAllUrlsFromText(commentText)) {
      const key = normalizeLinkDedupeKey(u);
      if (!key) continue;
      if (cardKeys.has(key) || otherReviewKeys.has(key)) {
        return 'Yorum metnindeki bir bağlantı bu mekânda zaten paylaşılmış.';
      }
    }
    return null;
  };

  const handleSubmitReview = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canAddReview) {
      setError('Yorum yazmak ve tıklanabilir bağlantı eklemek için giriş yapmanız gerekiyor.');
      return;
    }
    const trimmed = comment.trim();
    if (trimmed.length < STORAGE_LIMITS.COMMENT_MIN) {
      setError('Lütfen en az 2 karakterlik bir yorum yazın.');
      return;
    }
    const dupErr = findDuplicatePlaceLinkError([], trimmed);
    if (dupErr) {
      setError(dupErr);
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      let submitPhotos = photos;
      let submitReceiptImage = receiptImage;
      if (actor) {
        const prepared: string[] = [];
        for (const p of photos) {
          prepared.push(p.startsWith('data:image/') ? await compressAndUploadImageDataUrl(p) : p);
        }
        submitPhotos = prepared;
        if (submitReceiptImage.startsWith('data:image/')) {
          submitReceiptImage = await compressAndUploadImageDataUrl(submitReceiptImage);
        }
      }

      await addReview(actor, {
        placeId: place.id,
        rating,
        priceRating,
        comment: trimmed,
        photos: submitPhotos,
        receiptImage: submitReceiptImage,
        receiptNote: receiptNote.trim().slice(0, STORAGE_LIMITS.RECEIPT_NOTE_MAX),
      });
      setComment('');
      setPhotos([]);
      setReceiptImage('');
      setReceiptNote('');
      setRating(5);
      setPriceRating(3);
      setNewReviewRatingTab('venue');
      setShowReviewForm(false);
    } catch (err) {
      setError(formatFriendlyFirestoreError(err, 'Yorum eklenemedi.'));
    } finally {
      setSubmitting(false);
    }
  };

  const startEditingReview = (rev: ReviewItem) => {
    setError(null);
    setEditReviewError(null);
    setEditingReviewId(rev.id);
    setEditReviewRating(rev.rating);
    setEditReviewPriceRating(rev.priceRating);
    setEditReviewRatingTab('venue');
    const existingInlineKeys = new Set(
      extractAllUrlsFromText(rev.comment).map((u) => normalizeLinkDedupeKey(u))
    );
    const legacyExtraUrls = getReviewSocialUrls(rev).filter(
      (u) => !existingInlineKeys.has(normalizeLinkDedupeKey(u))
    );
    const mergedComment =
      legacyExtraUrls.length > 0
        ? [rev.comment.trim(), ...legacyExtraUrls].filter(Boolean).join('\n').slice(0, STORAGE_LIMITS.COMMENT_MAX)
        : rev.comment;
    setEditReviewComment(mergedComment);
    setEditReviewPhotos(rev.photos || []);
    setEditReviewReceiptImage(rev.receiptImage || '');
    setEditReviewReceiptNote(rev.receiptNote || '');
  };

  const handleSaveReviewEdit = async (e: React.FormEvent, rev: ReviewItem) => {
    e.preventDefault();
    if (actor && !isAdmin && rev.ownerId !== actor.uid) {
      setEditReviewError('Yalnızca kendi yorumunuzu düzenleyebilirsiniz.');
      return;
    }
    const trimmed = editReviewComment.trim();
    if (trimmed.length < STORAGE_LIMITS.COMMENT_MIN) {
      setEditReviewError('Lütfen en az 2 karakterlik bir yorum yazın.');
      return;
    }
    const dupErr = findDuplicatePlaceLinkError([], trimmed, rev.id);
    if (dupErr) {
      setEditReviewError(dupErr);
      return;
    }
    setSavingReviewEdit(true);
    setEditReviewError(null);
    setError(null);
    try {
      let submitPhotos = editReviewPhotos;
      let submitReceiptImage = editReviewReceiptImage;
      if (actor) {
        const prepared: string[] = [];
        for (const p of editReviewPhotos) {
          prepared.push(p.startsWith('data:image/') ? await compressAndUploadImageDataUrl(p) : p);
        }
        submitPhotos = prepared;
        if (submitReceiptImage.startsWith('data:image/')) {
          submitReceiptImage = await compressAndUploadImageDataUrl(submitReceiptImage);
        }
      }

      await updateReview(actor, {
        placeId: place.id,
        reviewId: rev.id,
        rating: editReviewRating,
        priceRating: editReviewPriceRating,
        comment: trimmed,
        photos: submitPhotos,
        receiptImage: submitReceiptImage,
        receiptNote: editReviewReceiptNote.trim().slice(0, STORAGE_LIMITS.RECEIPT_NOTE_MAX),
        socialUrl: '',
        socialUrls: [],
      });
      setEditingReviewId(null);
    } catch (err) {
      setEditReviewError(formatFriendlyFirestoreError(err, 'Yorum güncellenemedi.'));
    } finally {
      setSavingReviewEdit(false);
    }
  };

  const handleRefreshLinkCoords = async () => {
    const rawUrl = (linkDraft || place.mapsUrl || '').trim();
    const { url } = extractSharedMapsInput(rawUrl);
    if (!url) {
      setLinkError('Konumu yenilemek için geçerli bir Google Haritalar bağlantısı girin.');
      return;
    }
    setResolvingCoords(true);
    setLinkError(null);
    setCoordsHint(null);
    try {
      const resolved = await resolveGoogleMapsLink(url, undefined, {
        name: place.name,
        locationArea: place.locationArea,
      });
      if (
        resolved &&
        isValidCoordinatePair(resolved.lat, resolved.lng) &&
        !isKnownBogusGoogleCenter(resolved.lat as number, resolved.lng as number)
      ) {
        const nextStr = formatCoordsDraft(resolved.lat, resolved.lng);
        setCoordsDraft(nextStr);
        setCoordsHint(
          isWithinTurkeyBounds(resolved.lat as number, resolved.lng as number)
            ? `Yeni konum bulundu (${nextStr}). Kaydet düğmesine basın.`
            : `Bulunan konum Türkiye dışında (${nextStr}); emin değilseniz temizleyip manuel koordinat girebilirsiniz.`
        );
      } else {
        setCoordsDraft('');
        setCoordsHint(
          'Bağlantıdan kesin koordinat alınamadı. Google Haritalar’dan enlem, boylam kopyalayıp yapıştırabilir veya boş bırakarak hatalı pini temizleyebilirsiniz.'
        );
      }
    } catch {
      setLinkError('Bağlantı şu anda çözümlenemedi.');
    } finally {
      setResolvingCoords(false);
    }
  };

  const handleSaveLink = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManageMapsUrl || savingLink) return;
    const trimmed = linkDraft.trim();
    const trimmedCoords = coordsDraft.trim();
    const initialCoordsStr = formatCoordsDraft(place.lat, place.lng);
    const coordsWereEdited = trimmedCoords !== initialCoordsStr;

    let parsedManualCoords: { lat: number; lng: number } | null = null;
    if (trimmedCoords) {
      parsedManualCoords = parseCoordinatePairInput(trimmedCoords);
      if (
        !parsedManualCoords ||
        isKnownBogusGoogleCenter(parsedManualCoords.lat, parsedManualCoords.lng)
      ) {
        setLinkError(
          'Koordinat formatı geçersiz. Örn: 38.465934, 27.223154 veya @lat,lng içeren Google Haritalar linki yapıştırın.'
        );
        return;
      }
    }

    if (!trimmed) {
      if (!hasSavedMapsUrl) {
        setLinkError('Lütfen eklemek için geçerli bir Google Haritalar bağlantısı girin.');
        return;
      }
      setSavingLink(true);
      setLinkError(null);
      try {
        await updateMapsUrl(actor, place.id, '', isWishlist);
        await updatePlaceMetadata(
          actor,
          place.id,
          {
            lat: parsedManualCoords ? parsedManualCoords.lat : null,
            lng: parsedManualCoords ? parsedManualCoords.lng : null,
          },
          isWishlist
        );
        setEditingLink(false);
      } catch (err) {
        setLinkError(formatFriendlyFirestoreError(err, 'Bağlantı güncellenemedi.'));
      } finally {
        setSavingLink(false);
      }
      return;
    }
    const { url } = extractSharedMapsInput(trimmed);
    if (!url) {
      setLinkError('Geçerli bir Google Haritalar bağlantısı girin.');
      return;
    }
    setSavingLink(true);
    setLinkError(null);
    try {
      const urlChanged = url !== (place.mapsUrl || '');
      if (urlChanged) {
        await updateMapsUrl(actor, place.id, url, isWishlist);
      }

      let nextLat: number | null = place.lat ?? null;
      let nextLng: number | null = place.lng ?? null;
      let nextArea = place.locationArea || '';

      if (coordsWereEdited) {
        nextLat = parsedManualCoords ? parsedManualCoords.lat : null;
        nextLng = parsedManualCoords ? parsedManualCoords.lng : null;
      } else {
        const resolved = await resolveGoogleMapsLink(url, undefined, {
          name: place.name,
          locationArea: place.locationArea,
        });
        if (!place.locationArea && resolved?.locationArea) {
          nextArea = resolved.locationArea;
        }
        const resolvedHasGoodCoords = Boolean(
          resolved &&
            isValidCoordinatePair(resolved.lat, resolved.lng) &&
            !isKnownBogusGoogleCenter(resolved.lat as number, resolved.lng as number)
        );
        if (urlChanged) {
          nextLat = resolvedHasGoodCoords ? (resolved!.lat as number) : null;
          nextLng = resolvedHasGoodCoords ? (resolved!.lng as number) : null;
        } else if (resolvedHasGoodCoords) {
          nextLat = resolved!.lat as number;
          nextLng = resolved!.lng as number;
        } else if (
          isValidCoordinatePair(place.lat, place.lng) &&
          isKnownBogusGoogleCenter(place.lat as number, place.lng as number)
        ) {
          nextLat = null;
          nextLng = null;
        }
      }

      const coordsChanged =
        (nextLat ?? null) !== (place.lat ?? null) || (nextLng ?? null) !== (place.lng ?? null);
      const areaAdded = !place.locationArea && Boolean(nextArea);

      if (coordsChanged || areaAdded || urlChanged) {
        await updatePlaceMetadata(
          actor,
          place.id,
          {
            ...(areaAdded ? { locationArea: nextArea } : {}),
            lat: nextLat,
            lng: nextLng,
          },
          isWishlist
        );
      }
      setLinkDraft(url);
      setCoordsDraft(formatCoordsDraft(nextLat, nextLng));
      setCoordsHint(null);
      setEditingLink(false);
    } catch (err) {
      setLinkError(formatFriendlyFirestoreError(err, 'Bağlantı güncellenemedi.'));
    } finally {
      setSavingLink(false);
    }
  };

  const isPromoUrlUsedInReviews = (url: string): boolean => {
    const targetKey = normalizeLinkDedupeKey(url);
    if (!targetKey) return false;
    for (const rev of reviews) {
      for (const u of getReviewSocialUrls(rev)) {
        if (normalizeLinkDedupeKey(u) === targetKey) return true;
      }
      for (const u of extractAllUrlsFromText(rev.comment)) {
        if (normalizeLinkDedupeKey(u) === targetKey) return true;
      }
    }
    return false;
  };

  const handleSaveNewPromoLink = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canAddSocialLink || savingPromo) return;
    const trimmed = promoDraft.trim();
    if (!trimmed) {
      setPromoError('Lütfen eklemek için geçerli bir sosyal medya bağlantısı girin.');
      return;
    }

    const { url } = extractPromoLinkInput(trimmed);
    if (!url) {
      setPromoError('Geçerli bir sosyal medya bağlantısı girin (Instagram, YouTube, Facebook veya web).');
      return;
    }
    if (isPromoUrlUsedInReviews(url)) {
      setPromoError('Bu bağlantı bu mekândaki bir yorumda zaten paylaşılmış.');
      return;
    }

    setSavingPromo(true);
    setPromoError(null);
    try {
      await updatePromoUrl(actor, place.id, url, { action: 'add', isWishlist });
      setPromoDraft('');
      setAddingPromoLink(false);
    } catch (err) {
      setPromoError(formatFriendlyFirestoreError(err, 'Sosyal medya linki eklenemedi.'));
    } finally {
      setSavingPromo(false);
    }
  };

  const handleSaveExistingPromoLink = async (e: React.FormEvent, link: PromoLinkItem) => {
    e.preventDefault();
    if (!canManageSingleSocialLink(link) || savingPromo) return;
    const trimmed = promoDraft.trim();
    if (!trimmed) {
      setSavingPromo(true);
      setPromoError(null);
      try {
        await updatePromoUrl(actor, place.id, '', {
          linkId: link.id,
          action: 'delete',
          isWishlist,
        });
        setEditingPromoLinkId(null);
        setPromoDraft('');
      } catch (err) {
        setPromoError(formatFriendlyFirestoreError(err, 'Sosyal medya linki kaldırılamadı.'));
      } finally {
        setSavingPromo(false);
      }
      return;
    }

    const { url } = extractPromoLinkInput(trimmed);
    if (!url) {
      setPromoError('Geçerli bir sosyal medya bağlantısı girin (Instagram, YouTube, Facebook veya web).');
      return;
    }
    if (isPromoUrlUsedInReviews(url)) {
      setPromoError('Bu bağlantı bu mekândaki bir yorumda zaten paylaşılmış.');
      return;
    }

    setSavingPromo(true);
    setPromoError(null);
    try {
      await updatePromoUrl(actor, place.id, url, {
        linkId: link.id,
        action: 'update',
        isWishlist,
      });
      setPromoDraft('');
      setEditingPromoLinkId(null);
    } catch (err) {
      setPromoError(formatFriendlyFirestoreError(err, 'Sosyal medya linki güncellenemedi.'));
    } finally {
      setSavingPromo(false);
    }
  };

  const handleDeleteExistingPromoLink = async (link: PromoLinkItem) => {
    if (!canManageSingleSocialLink(link) || savingPromo) return;
    setSavingPromo(true);
    setPromoError(null);
    try {
      await updatePromoUrl(actor, place.id, '', {
        linkId: link.id,
        action: 'delete',
        isWishlist,
      });
      setEditingPromoLinkId(null);
      setPromoDraft('');
    } catch (err) {
      setPromoError(formatFriendlyFirestoreError(err, 'Sosyal medya linki kaldırılamadı.'));
    } finally {
      setSavingPromo(false);
    }
  };

  const toggleCuisineTag = (label: string) => {
    const clean = label.trim().slice(0, STORAGE_LIMITS.CUISINE_TYPE_MAX);
    if (!clean) return;
    const key = clean.toLocaleLowerCase('tr');

    setSelectedCuisines((prev) => {
      const exists = prev.some((item) => item.toLocaleLowerCase('tr') === key);
      if (exists) {
        return prev.filter((item) => item.toLocaleLowerCase('tr') !== key);
      }
      if (prev.length >= STORAGE_LIMITS.MAX_CUISINE_TYPES) {
        return prev;
      }
      return [...prev, clean];
    });
  };

  const handleAddCustomCuisine = () => {
    const parts = customCuisineInput
      .split(',')
      .map((s) => s.trim().slice(0, STORAGE_LIMITS.CUISINE_TYPE_MAX))
      .filter(Boolean);
    if (parts.length === 0) return;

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

  const handleAddCustomCategory = () => {
    const clean = customCategoryInput.trim().slice(0, STORAGE_LIMITS.CATEGORY_MAX);
    if (!clean) return;
    setCategoryDraft(clean);
    setCustomCategoryInput('');
  };

  const handleSaveCoverPhoto = async () => {
    if (!canManageCoverPhoto || savingCoverPhoto || compressingCoverPhoto) return;
    if (!hasAnyPhoto && !coverPhotoDraft.trim()) {
      setCoverPhotoError('Lütfen eklemek için bir fotoğraf seçin.');
      return;
    }
    setSavingCoverPhoto(true);
    setCoverPhotoError(null);
    setError(null);
    try {
      const nextCover =
        actor && coverPhotoDraft.startsWith('data:image/')
          ? await compressAndUploadImageDataUrl(coverPhotoDraft)
          : coverPhotoDraft;
      await updateCoverImage(actor, place.id, nextCover, isWishlist);
      setEditingCoverPhoto(false);
    } catch (err) {
      setCoverPhotoError(formatFriendlyFirestoreError(err, 'Mekân fotoğrafı kaydedilemedi.'));
    } finally {
      setSavingCoverPhoto(false);
    }
  };

  const handleRevertToWishlist = async () => {
    if (revertingToWishlist) return;
    setRevertingToWishlist(true);
    setError(null);
    try {
      await markPlaceAsWishlist(actor, place);
      setConfirmRevertWishlist(false);
      setEditingReviewId(null);
      onRevertedToWishlist?.(place);
    } catch (err) {
      setError(formatFriendlyFirestoreError(err, 'Mekân durumu Gidilecek olarak güncellenemedi.'));
    } finally {
      setRevertingToWishlist(false);
    }
  };

  const handleSaveMeta = async () => {
    if (!canEditAnyMeta) {
      setEditingMeta(false);
      return;
    }
    setSavingMeta(true);
    setError(null);
    try {
      const payload: {
        cuisineTypes?: string[];
        cuisineType?: string;
        locationArea?: string;
        category?: PlaceCategory;
      } = {};

      let nextCuisines = selectedCuisines;
      if (canEditCuisines) {
        const pendingCustom = customCuisineInput
          .split(',')
          .map((s) => s.trim().slice(0, STORAGE_LIMITS.CUISINE_TYPE_MAX))
          .filter(Boolean);
        nextCuisines = [...selectedCuisines];
        for (const p of pendingCustom) {
          if (nextCuisines.length >= STORAGE_LIMITS.MAX_CUISINE_TYPES) break;
          if (!nextCuisines.some((item) => item.toLocaleLowerCase('tr') === p.toLocaleLowerCase('tr'))) {
            nextCuisines.push(p);
          }
        }
        payload.cuisineTypes = nextCuisines;
        payload.cuisineType = nextCuisines.join(', ');
      }

      if (canEditLocationArea) {
        payload.locationArea = locationDraft.trim().slice(0, STORAGE_LIMITS.LOCATION_AREA_MAX);
      }

      let nextCategory = categoryDraft;
      if (canEditCategory) {
        const pendingCategory = customCategoryInput.trim().slice(0, STORAGE_LIMITS.CATEGORY_MAX);
        nextCategory = pendingCategory || categoryDraft;
        payload.category = nextCategory;
      }

      if (Object.keys(payload).length === 0) {
        setEditingMeta(false);
        return;
      }

      await updatePlaceMetadata(actor, place.id, payload, isWishlist);
      if (canEditCuisines) {
        setSelectedCuisines(nextCuisines);
        setCustomCuisineInput('');
      }
      if (canEditCategory) {
        setCategoryDraft(nextCategory);
        setCustomCategoryInput('');
      }
      setEditingMeta(false);
    } catch (err) {
      setError(formatFriendlyFirestoreError(err, 'Ürün çeşidi ve bölge kaydedilemedi.'));
    } finally {
      setSavingMeta(false);
    }
  };

  const openSuggestEditForm = () => {
    setSuggestionError(null);
    setSuggestionFeedback(null);
    setSuggestCategoryDraft(myPendingSuggestion?.suggestedCategory || place.category);
    setSuggestCustomCategory('');
    setSuggestCuisinesDraft(
      myPendingSuggestion?.suggestedCuisineTypes !== null &&
        myPendingSuggestion?.suggestedCuisineTypes !== undefined
        ? myPendingSuggestion.suggestedCuisineTypes
        : place.cuisineTypes || []
    );
    setSuggestCustomCuisine('');
    setSuggestNoteDraft(myPendingSuggestion?.note || '');
    setSuggestOpen(true);
  };

  const toggleSuggestCuisineTag = (tag: string) => {
    setSuggestCuisinesDraft((prev) => {
      const exists = prev.some((c) => c.toLocaleLowerCase('tr') === tag.toLocaleLowerCase('tr'));
      if (exists) {
        return prev.filter((c) => c.toLocaleLowerCase('tr') !== tag.toLocaleLowerCase('tr'));
      }
      if (prev.length >= STORAGE_LIMITS.MAX_CUISINE_TYPES) return prev;
      return [...prev, tag];
    });
  };

  const handleAddSuggestCustomCuisine = () => {
    const clean = suggestCustomCuisine.trim().slice(0, STORAGE_LIMITS.CUISINE_TYPE_MAX);
    if (!clean) return;
    setSuggestCuisinesDraft((prev) => {
      if (prev.length >= STORAGE_LIMITS.MAX_CUISINE_TYPES) return prev;
      if (prev.some((c) => c.toLocaleLowerCase('tr') === clean.toLocaleLowerCase('tr'))) {
        return prev;
      }
      return [...prev, clean];
    });
    setSuggestCustomCuisine('');
  };

  const handleSubmitSuggestion = async () => {
    if (submittingSuggestion) return;
    setSubmittingSuggestion(true);
    setSuggestionError(null);
    setSuggestionFeedback(null);
    try {
      const nextCuisines = [...suggestCuisinesDraft];
      const pendingCustom = suggestCustomCuisine
        .split(',')
        .map((s) => s.trim().slice(0, STORAGE_LIMITS.CUISINE_TYPE_MAX))
        .filter(Boolean);
      for (const p of pendingCustom) {
        if (nextCuisines.length >= STORAGE_LIMITS.MAX_CUISINE_TYPES) break;
        if (!nextCuisines.some((c) => c.toLocaleLowerCase('tr') === p.toLocaleLowerCase('tr'))) {
          nextCuisines.push(p);
        }
      }
      const pendingCat = suggestCustomCategory.trim().slice(0, STORAGE_LIMITS.CATEGORY_MAX);
      const nextCategory = (pendingCat || suggestCategoryDraft) as PlaceCategory;

      const saved = await submitPlaceEditSuggestion(place.id, {
        ...(!canEditCategory ? { category: nextCategory } : {}),
        ...(!canEditCuisines ? { cuisineTypes: nextCuisines } : {}),
        note: suggestNoteDraft.trim().slice(0, 300),
      });
      setMyPendingSuggestion(saved);
      setSuggestOpen(false);
      setSuggestionFeedback('Öneriniz admin onayına gönderildi.');
    } catch (err) {
      setSuggestionError(formatFriendlyFirestoreError(err, 'Düzenleme önerisi gönderilemedi.'));
    } finally {
      setSubmittingSuggestion(false);
    }
  };

  const handleAdminSuggestionDecision = async (
    suggestion: PlaceEditSuggestion,
    decision: 'approve' | 'reject'
  ) => {
    if (!isAdmin || actingSuggestionId) return;
    setActingSuggestionId(suggestion.id);
    setError(null);
    try {
      await reviewPlaceEditSuggestion(suggestion.id, decision);
      setAdminPlaceSuggestions((prev) => prev.filter((item) => item.id !== suggestion.id));
      onSuggestionsChanged?.();
    } catch (err) {
      setError(formatFriendlyFirestoreError(err, 'Öneri işlemi tamamlanamadı.'));
    } finally {
      setActingSuggestionId(null);
    }
  };

  const handleConfirmDeletePlace = async () => {
    if (deletingPlace) return;
    setDeletingPlace(true);
    setDeletePlaceError(null);
    setError(null);
    try {
      await removePlace(actor, place.id, isWishlist);
      setConfirmDeletePlaceOpen(false);
      onDeleted();
    } catch (err) {
      const message = formatFriendlyFirestoreError(err, 'Mekan silinemedi.');
      setDeletePlaceError(message);
      setError(message);
    } finally {
      setDeletingPlace(false);
    }
  };

  const handleConfirmDeleteReview = async () => {
    if (!pendingDeleteReview || deletingReview) return;
    setDeletingReview(true);
    setDeleteReviewError(null);
    setError(null);
    try {
      await deleteReview(actor, place.id, pendingDeleteReview.id);
      setPendingDeleteReview(null);
    } catch (err) {
      const message = formatFriendlyFirestoreError(err, 'Yorum silinemedi.');
      setDeleteReviewError(message);
      setError(message);
    } finally {
      setDeletingReview(false);
    }
  };

  const toggleAdminCuisineTag = (label: string) => {
    const clean = label.trim().slice(0, STORAGE_LIMITS.CUISINE_TYPE_MAX);
    if (!clean) return;
    const key = clean.toLocaleLowerCase('tr');

    setAdminCuisinesDraft((prev) => {
      const exists = prev.some((item) => item.toLocaleLowerCase('tr') === key);
      if (exists) {
        return prev.filter((item) => item.toLocaleLowerCase('tr') !== key);
      }
      if (prev.length >= STORAGE_LIMITS.MAX_CUISINE_TYPES) {
        return prev;
      }
      return [...prev, clean];
    });
  };

  const handleAddAdminCustomCuisine = () => {
    const parts = adminCustomCuisine
      .split(',')
      .map((s) => s.trim().slice(0, STORAGE_LIMITS.CUISINE_TYPE_MAX))
      .filter(Boolean);
    if (parts.length === 0) return;

    setAdminCuisinesDraft((prev) => {
      const next = [...prev];
      for (const p of parts) {
        if (next.length >= STORAGE_LIMITS.MAX_CUISINE_TYPES) break;
        if (!next.some((item) => item.toLocaleLowerCase('tr') === p.toLocaleLowerCase('tr'))) {
          next.push(p);
        }
      }
      return next;
    });
    setAdminCustomCuisine('');
  };

  const handleRefreshAdminCoords = async () => {
    const rawUrl = (adminMapsUrlDraft || place.mapsUrl || '').trim();
    const { url } = extractSharedMapsInput(rawUrl);
    if (!url) {
      setAdminPlaceError('Konumu yenilemek için geçerli bir Google Haritalar bağlantısı girin.');
      return;
    }
    setResolvingAdminCoords(true);
    setAdminPlaceError(null);
    setAdminCoordsHint(null);
    try {
      const resolved = await resolveGoogleMapsLink(url, undefined, {
        name: adminNameDraft.trim() || place.name,
        locationArea: adminLocationDraft.trim() || place.locationArea,
      });
      if (
        resolved &&
        isValidCoordinatePair(resolved.lat, resolved.lng) &&
        !isKnownBogusGoogleCenter(resolved.lat as number, resolved.lng as number)
      ) {
        const nextStr = formatCoordsDraft(resolved.lat, resolved.lng);
        setAdminCoordsDraft(nextStr);
        if (!adminLocationDraft.trim() && resolved.locationArea) {
          setAdminLocationDraft(resolved.locationArea.slice(0, STORAGE_LIMITS.LOCATION_AREA_MAX));
        }
        setAdminCoordsHint(
          isWithinTurkeyBounds(resolved.lat as number, resolved.lng as number)
            ? `Yeni konum bulundu (${nextStr}).`
            : `Bulunan konum Türkiye dışında (${nextStr}); temizleyip manuel koordinat girebilirsiniz.`
        );
      } else {
        setAdminCoordsDraft('');
        setAdminCoordsHint(
          'Bağlantıdan kesin koordinat alınamadı. Manuel enlem, boylam girebilir veya boş bırakarak pini temizleyebilirsiniz.'
        );
      }
    } catch {
      setAdminPlaceError('Bağlantı şu anda çözümlenemedi.');
    } finally {
      setResolvingAdminCoords(false);
    }
  };

  const handleSaveAdminPlace = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdmin || savingAdminPlace) return;

    const formattedName = toTurkishTitleCase(adminNameDraft.trim());
    if (formattedName.length < STORAGE_LIMITS.NAME_MIN) {
      setAdminPlaceError(`Mekân adı en az ${STORAGE_LIMITS.NAME_MIN} karakter olmalıdır.`);
      return;
    }

    const rawMaps = adminMapsUrlDraft.trim();
    let cleanMapsUrl = '';
    if (rawMaps) {
      const parsed = extractSharedMapsInput(rawMaps);
      if (!parsed.url) {
        setAdminPlaceError('Geçerli bir Google Haritalar bağlantısı girin.');
        return;
      }
      cleanMapsUrl = parsed.url;
    }

    const trimmedAdminCoords = adminCoordsDraft.trim();
    const initialAdminCoordsStr = formatCoordsDraft(place.lat, place.lng);
    const adminCoordsWereEdited = trimmedAdminCoords !== initialAdminCoordsStr;
    let parsedAdminCoords: { lat: number; lng: number } | null = null;
    if (trimmedAdminCoords) {
      parsedAdminCoords = parseCoordinatePairInput(trimmedAdminCoords);
      if (
        !parsedAdminCoords ||
        isKnownBogusGoogleCenter(parsedAdminCoords.lat, parsedAdminCoords.lng)
      ) {
        setAdminPlaceError(
          'Koordinat formatı geçersiz. Örn: 38.465934, 27.223154 veya @lat,lng içeren Google Haritalar linki yapıştırın.'
        );
        return;
      }
    }

    const rawPromo = adminPromoUrlDraft.trim();
    let cleanPromoUrl = '';
    if (rawPromo) {
      const parsedPromo = extractPromoLinkInput(rawPromo);
      if (!parsedPromo.url) {
        setAdminPlaceError(
          'Geçerli bir sosyal medya veya web bağlantısı girin (Instagram, YouTube, Facebook veya web).'
        );
        return;
      }
      if (isPromoUrlUsedInReviews(parsedPromo.url)) {
        setAdminPlaceError('Bu sosyal medya bağlantısı bu mekândaki bir yorumda zaten paylaşılmış.');
        return;
      }
      cleanPromoUrl = parsedPromo.url;
    }

    setSavingAdminPlace(true);
    setAdminPlaceError(null);
    setError(null);
    try {
      const pendingCustomCuisines = adminCustomCuisine
        .split(',')
        .map((s) => s.trim().slice(0, STORAGE_LIMITS.CUISINE_TYPE_MAX))
        .filter(Boolean);
      const nextCuisines = [...adminCuisinesDraft];
      for (const p of pendingCustomCuisines) {
        if (nextCuisines.length >= STORAGE_LIMITS.MAX_CUISINE_TYPES) break;
        if (!nextCuisines.some((item) => item.toLocaleLowerCase('tr') === p.toLocaleLowerCase('tr'))) {
          nextCuisines.push(p);
        }
      }
      const pendingCategory = adminCustomCategory.trim().slice(0, STORAGE_LIMITS.CATEGORY_MAX);
      const nextCategory = pendingCategory || adminCategoryDraft;

      let nextArea = adminLocationDraft.trim().slice(0, STORAGE_LIMITS.LOCATION_AREA_MAX);
      let nextLat: number | null = place.lat ?? null;
      let nextLng: number | null = place.lng ?? null;

      if (adminCoordsWereEdited) {
        nextLat = parsedAdminCoords ? parsedAdminCoords.lat : null;
        nextLng = parsedAdminCoords ? parsedAdminCoords.lng : null;
      } else if (cleanMapsUrl && cleanMapsUrl !== (place.mapsUrl || '')) {
        const resolved = await resolveGoogleMapsLink(cleanMapsUrl, undefined, {
          name: formattedName,
          locationArea: nextArea,
        }).catch(() => null);
        if (
          resolved &&
          isValidCoordinatePair(resolved.lat, resolved.lng) &&
          !isKnownBogusGoogleCenter(resolved.lat as number, resolved.lng as number)
        ) {
          nextLat = resolved.lat as number;
          nextLng = resolved.lng as number;
        } else {
          nextLat = null;
          nextLng = null;
        }
        if (!nextArea && resolved?.locationArea) {
          nextArea = resolved.locationArea.slice(0, STORAGE_LIMITS.LOCATION_AREA_MAX);
        }
      } else if (!cleanMapsUrl) {
        nextLat = null;
        nextLng = null;
      }

      const cleanAdminPhone = normalizePhoneDisplay(adminPhoneDraft);
      if (adminPhoneDraft.trim() && !cleanAdminPhone) {
        setAdminPlaceError('Geçerli bir telefon numarası girin (en az 7 rakam) veya boş bırakın.');
        setSavingAdminPlace(false);
        return;
      }

      await adminUpdatePlace(
        actor,
        place.id,
        {
          name: formattedName,
          category: nextCategory,
          locationArea: nextArea,
          cuisineTypes: nextCuisines,
          cuisineType: nextCuisines.join(', '),
          lat: nextLat,
          lng: nextLng,
          mapsUrl: cleanMapsUrl,
          promoUrl: cleanPromoUrl,
          phone: cleanAdminPhone,
        },
        isWishlist
      );

      setAdminNameDraft(formattedName);
      setAdminCategoryDraft(nextCategory);
      setAdminCustomCategory('');
      setAdminCuisinesDraft(nextCuisines);
      setAdminCustomCuisine('');
      setAdminLocationDraft(nextArea);
      setAdminMapsUrlDraft(cleanMapsUrl);
      setAdminCoordsDraft(formatCoordsDraft(nextLat, nextLng));
      setAdminCoordsHint(null);
      setAdminPromoUrlDraft(cleanPromoUrl);
      setAdminPhoneDraft(cleanAdminPhone);
      setEditingAdminPlace(false);
    } catch (err) {
      setAdminPlaceError(formatFriendlyFirestoreError(err, 'Mekân bilgileri güncellenemedi.'));
    } finally {
      setSavingAdminPlace(false);
    }
  };

  const mergeCandidatePlaces = (() => {
    if (!isAdmin || !mergingPlaceOpen) return [];
    const currentTokens = normalizeTurkishSearchText(place.name)
      .split(/\s+/)
      .filter((t) => t.length >= 2);
    const queryNorm = normalizeTurkishSearchText(mergeSearchQuery);

    const others = allPlaces.filter((p) => p.id !== place.id);
    const filtered = queryNorm
      ? others.filter((p) => {
          const hay = normalizeTurkishSearchText(
            `${p.name} ${p.locationArea} ${getCategoryLabel(p.category)} ${p.authorName}`
          );
          return queryNorm.split(/\s+/).every((part) => hay.includes(part));
        })
      : others;

    return [...filtered]
      .sort((a, b) => {
        const score = (item: PlaceItem) => {
          const itemNorm = normalizeTurkishSearchText(item.name);
          const overlap = currentTokens.reduce(
            (acc, token) => acc + (itemNorm.includes(token) ? 1 : 0),
            0
          );
          return overlap * 10 + item.reviewCount;
        };
        return score(b) - score(a);
      })
      .slice(0, queryNorm ? 15 : 8);
  })();

  const handleConfirmMergePlace = async () => {
    if (!isAdmin || !selectedMergeTargetId || mergingPlace) return;
    setMergingPlace(true);
    setMergeError(null);
    setError(null);
    try {
      const targetPlace = await adminMergePlaces(actor, place.id, selectedMergeTargetId);
      setMergingPlaceOpen(false);
      setSelectedMergeTargetId('');
      onMerged?.(targetPlace);
    } catch (err) {
      setMergeError(formatFriendlyFirestoreError(err, 'Mekânlar birleştirilemedi.'));
    } finally {
      setMergingPlace(false);
    }
  };

  const handleConfirmClearFavorites = async () => {
    if (!isAdmin || clearingFavorites) return;
    setClearingFavorites(true);
    setClearFavoritesError(null);
    setError(null);
    try {
      const res = await adminClearPlaceFavorites(actor, place.id);
      setConfirmClearFavoritesOpen(false);
      onFavoritesCleared?.(place, res.clearedCount);
    } catch (err) {
      setClearFavoritesError(
        formatFriendlyFirestoreError(err, 'Favori işaretleri kaldırılamadı.')
      );
    } finally {
      setClearingFavorites(false);
    }
  };

  const hasSavedMapsUrl = Boolean(place.mapsUrl && /^https?:\/\//i.test(place.mapsUrl));
  const effectiveMapsUrlOwnerId = hasSavedMapsUrl ? place.mapsUrlOwnerId || place.ownerId : '';
  const canManageMapsUrl = !hasSavedMapsUrl
    ? canWritePlaceOrReview
    : actor
      ? effectiveMapsUrlOwnerId === actor.uid || isAdmin
      : isLocalPlace;

  const telHref = getTelHref(place.phone);
  const hasSavedPhone = Boolean(telHref && place.phone);
  const effectivePhoneOwnerId = hasSavedPhone ? place.phoneOwnerId || place.ownerId : '';
  const canManagePhone = !hasSavedPhone
    ? canWritePlaceOrReview
    : actor
      ? effectivePhoneOwnerId === actor.uid || isAdmin
      : isLocalPlace;

  const handleSavePhone = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManagePhone || savingPhone) return;
    const raw = phoneDraft.trim();
    const normalized = raw ? normalizePhoneDisplay(raw) : '';
    if (raw && !normalized) {
      setPhoneError('Geçerli bir telefon numarası girin (en az 7 rakam).');
      return;
    }
    setSavingPhone(true);
    setPhoneError(null);
    try {
      await updatePhone(actor, place.id, normalized, isWishlist);
      setPhoneDraft(normalized);
      setEditingPhone(false);
    } catch (err) {
      setPhoneError(formatFriendlyFirestoreError(err, 'Telefon bilgisi kaydedilemedi.'));
    } finally {
      setSavingPhone(false);
    }
  };

  const socialLinks: PromoLinkItem[] = getCardSocialLinks();
  const canAddSocialLink = canManagePlace && socialLinks.length === 0;
  const canManageSingleSocialLink = (_link: PromoLinkItem): boolean => canManagePlace;
  const communitySocialEntries = reviews.flatMap((rev) =>
    getReviewSocialUrls(rev).map((url, idx) => ({
      id: `${rev.id}-${idx}`,
      reviewId: rev.id,
      url,
      authorName: rev.authorName,
      ownerId: rev.ownerId,
    }))
  );
  const fallbackSearchUrl = getPlaceExternalMapsUrl(place);

  const handleCopyMapsUrl = async () => {
    if (!hasSavedMapsUrl || !navigator.clipboard?.writeText) return;
    try {
      await navigator.clipboard.writeText(place.mapsUrl);
      setCopiedLink(true);
      window.setTimeout(() => setCopiedLink(false), 1800);
    } catch {
      // Ignore clipboard failure
    }
  };

  const handleCopyPromoUrl = async (linkId: string, url: string) => {
    if (!url || !navigator.clipboard?.writeText) return;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedPromoLinkId(linkId);
      window.setTimeout(() => setCopiedPromoLinkId(null), 1800);
    } catch {
      // Ignore clipboard failure
    }
  };

  const handleSharePlace = async () => {
    if (sharing) return;
    setSharing(true);
    try {
      const result = await sharePlaceDetails(place);
      if (result === 'shared' || result === 'copied') {
        setShareFeedback(result);
        window.setTimeout(() => setShareFeedback(null), 2200);
      } else if (result === 'unsupported') {
        setError('Bu tarayıcıda paylaşım veya pano kopyalama desteklenmiyor.');
      }
    } finally {
      setSharing(false);
    }
  };

  const renderReviewFormPanel = () => (
    <div ref={reviewFormContainerRef} id="place-review-form" className="scroll-mt-4">
      {!canAddReview ? (
        <div className="rounded-2xl bg-[var(--app-surface-soft)] border border-[var(--app-border)] p-4 space-y-3 text-center">
          <p className="text-xs text-slate-700 dark:text-zinc-200 leading-relaxed">
            {unverifiedEmail
              ? `Bu mekana yorum yazmak ve tıklanabilir linkler eklemek için önce ${unverifiedEmail} adresine gönderilen doğrulama bağlantısını onaylayın.`
              : 'Yorum yazmak ve tıklanabilir linkler eklemek için yalnızca giriş yapmış kullanıcılar işlem yapabilir.'}
          </p>
          {onRequestSignIn && (
            <button
              type="button"
              onClick={onRequestSignIn}
              className="min-h-[42px] inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl bg-emerald-700 text-white text-xs font-semibold hover:bg-emerald-800 transition-colors"
            >
              <Users className="w-4 h-4" />
              <span>{unverifiedEmail ? 'E-postayı Doğrula' : 'Giriş Yap / Kayıt Ol'}</span>
            </button>
          )}
        </div>
      ) : (
        <form
          onSubmit={(e) => void handleSubmitReview(e)}
          className="rounded-2xl bg-[var(--app-surface-soft)] border border-emerald-500/40 dark:border-emerald-400/35 p-4 space-y-3.5 shadow-xs"
        >
          {isUnreviewed && (
            <div className="flex items-center justify-between gap-2 pb-1 border-b border-[var(--app-border)]">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-800 dark:text-emerald-300">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>Gidildi Olarak İşaretle &amp; Puanla</span>
              </span>
              <button
                type="button"
                onClick={() => setShowReviewForm(false)}
                className="text-xs font-medium text-slate-500 dark:text-zinc-400 hover:text-slate-800 dark:hover:text-zinc-200"
              >
                Vazgeç
              </button>
            </div>
          )}

          <div className="space-y-2">
            <div
              role="tablist"
              aria-label="Yorum puanlama türü"
              className="grid grid-cols-2 gap-1.5 p-1 bg-[var(--app-surface-subtle)] rounded-xl"
            >
              <button
                type="button"
                role="tab"
                aria-selected={newReviewRatingTab === 'venue'}
                onClick={() => setNewReviewRatingTab('venue')}
                className={`min-h-[36px] inline-flex items-center justify-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                  newReviewRatingTab === 'venue'
                    ? 'bg-[var(--app-surface)] text-slate-900 dark:text-zinc-100 shadow-xs'
                    : 'text-slate-600 dark:text-zinc-300 hover:text-slate-900 dark:hover:text-zinc-100'
                }`}
              >
                <Star className="w-3.5 h-3.5 fill-amber-500 text-amber-500 shrink-0" />
                <span>Lokanta Puanı · {rating}/5</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={newReviewRatingTab === 'price'}
                onClick={() => setNewReviewRatingTab('price')}
                className={`min-h-[36px] inline-flex items-center justify-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                  newReviewRatingTab === 'price'
                    ? 'bg-[var(--app-surface)] text-slate-900 dark:text-zinc-100 shadow-xs'
                    : 'text-slate-600 dark:text-zinc-300 hover:text-slate-900 dark:hover:text-zinc-100'
                }`}
              >
                <BadgeTurkishLira className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400 shrink-0" />
                <span>Fiyat Puanı · {priceRating}/5</span>
              </button>
            </div>
            {newReviewRatingTab === 'venue' ? (
              <StarRatingInput value={rating} onChange={setRating} />
            ) : (
              <PriceRatingInput value={priceRating} onChange={setPriceRating} />
            )}
          </div>

          <div>
            <div className="flex items-center justify-between gap-2 mb-1">
              <label
                htmlFor="new-review-comment"
                className="block text-xs font-semibold text-slate-700 dark:text-zinc-200"
              >
                Yorumunuz{' '}
                <span className="font-normal text-slate-500 dark:text-zinc-400">
                  (tıklanabilir linkler ekleyebilirsiniz)
                </span>
              </label>
              <span className="font-mono text-[11px] text-slate-400 dark:text-zinc-400 tabular-nums">
                {comment.length}/{STORAGE_LIMITS.COMMENT_MAX}
              </span>
            </div>
            <textarea
              ref={reviewCommentRef}
              id="new-review-comment"
              required
              rows={3}
              maxLength={STORAGE_LIMITS.COMMENT_MAX}
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              placeholder="Yorumunuzu ve varsa Instagram, YouTube veya web linklerini yazın..."
              className="w-full px-3 py-2 rounded-xl border border-[var(--app-border-strong)] bg-[var(--app-surface)] text-base sm:text-sm text-slate-900 dark:text-zinc-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-emerald-600"
            />
            <p className="mt-1 text-[11px] text-slate-500 dark:text-zinc-400">
              Metin kutusuna yazdığınız bağlantılar otomatik olarak tıklanabilir olur; aynı link tekrar eklenemez.
            </p>
          </div>

          <PhotoUploader
            photos={photos}
            onChange={setPhotos}
            onProcessingChange={setUploadingNewPhoto}
            enableGlobalPaste={!editingCoverPhoto && !editingReviewId}
          />

          <ReceiptUploader
            receiptImage={receiptImage}
            receiptNote={receiptNote}
            onImageChange={setReceiptImage}
            onNoteChange={setReceiptNote}
            onProcessingChange={setUploadingNewReceipt}
          />

          {error && (
            <p role="alert" className="text-xs text-rose-600 dark:text-rose-400 font-medium break-words">
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={submitting || uploadingNewMedia}
            className="w-full min-h-[44px] rounded-xl bg-emerald-700 text-white text-sm font-semibold hover:bg-emerald-800 flex items-center justify-center gap-2 disabled:opacity-50"
          >
            {(submitting || uploadingNewMedia) && <Loader2 className="w-4 h-4 animate-spin" />}
            <span>
              {submitting
                ? 'Kaydediliyor...'
                : uploadingNewMedia
                  ? 'Görsel yükleniyor...'
                  : isUnreviewed
                    ? 'Gidildi Olarak Kaydet & Puanla'
                    : 'Yorumu Kaydet'}
            </span>
          </button>
        </form>
      )}
    </div>
  );

  return (
    <>
      <div
        ref={backdropRef}
        onPointerDown={(e) => {
          backdropPointerDownRef.current = e.target === backdropRef.current;
        }}
        onClick={(e) => {
          if (
            backdropPointerDownRef.current &&
            e.target === backdropRef.current &&
            !shouldIgnoreBackdropClick()
          ) {
            onClose();
          }
          backdropPointerDownRef.current = false;
        }}
        className="fixed inset-0 z-50 flex items-end lg:items-stretch lg:justify-end bg-slate-900/55 dark:bg-black/70 backdrop-blur-sm animate-ios-backdrop"
        role="dialog"
        aria-modal="true"
        aria-labelledby="detail-place-title"
      >
        <div
          ref={sheetRef}
          style={!isDesktopDrawer ? { height: `${heightDvh}dvh` } : undefined}
          className={`w-full lg:max-w-lg lg:h-full lg:max-h-full bg-[var(--app-surface)] ${
            isFullHeight ? 'rounded-t-none' : 'rounded-t-3xl'
          } lg:rounded-none lg:border-l border-[var(--app-border)] shadow-2xl flex flex-col overflow-hidden will-change-[transform,height] animate-ios-sheet lg:animate-ios-drawer`}
        >
          <div
            ref={headerRef}
            className={`shrink-0 touch-none lg:touch-auto select-none lg:select-auto cursor-ns-resize lg:cursor-auto ${
              !isDesktopDrawer && isFullHeight ? 'pt-[env(safe-area-inset-top)]' : ''
            }`}
          >
            <div
              data-resize-handle="true"
              role="button"
              tabIndex={0}
              aria-label={
                isFullHeight
                  ? 'Boyutlandırmak için aşağı sürükleyin veya dokunun'
                  : 'Tam ekran yapmak için yukarı sürükleyin veya dokunun'
              }
              title="Aşağı veya yukarı çekerek boyutlandırın"
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setHeightDvh(isFullHeight ? 60 : 100);
                } else if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  setHeightDvh((prev) => Math.max(36, prev - 15));
                } else if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  setHeightDvh((prev) => Math.min(100, prev + 15));
                }
              }}
              className="lg:hidden pt-3 pb-2.5 flex justify-center items-center cursor-ns-resize touch-none select-none group/handle focus-visible:outline-none"
            >
              <div className="w-12 h-1.5 rounded-full bg-slate-300 dark:bg-zinc-600 group-hover/handle:bg-slate-400 dark:group-hover/handle:bg-zinc-500 group-active/handle:bg-emerald-600 dark:group-active/handle:bg-emerald-400 transition-colors" />
            </div>

            <div className="px-5 py-3 border-b border-[var(--app-border)] flex items-center justify-between gap-3">
              <div className="min-w-0 flex-1">
                <p className="text-xs text-slate-500 dark:text-zinc-400 truncate">
                  {getCategoryLabel(place.category)}
                  {place.locationArea ? ` · ${place.locationArea}` : ''}
                  {place.cuisineType ? ` · ${place.cuisineType}` : ''}
                  {' · '}Ekleyen: <span className="font-medium text-slate-700 dark:text-zinc-200">{maskAuthorName(place.authorName)}</span>
                </p>
                <h2 id="detail-place-title" className="text-lg font-semibold text-slate-900 dark:text-zinc-100 truncate">
                  {place.name}
                </h2>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  disabled={sharing}
                  onClick={() => void handleSharePlace()}
                  aria-label={`${place.name} mekânını paylaş`}
                  className={`min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-semibold transition-colors disabled:opacity-50 ${
                    shareFeedback
                      ? 'bg-emerald-50 dark:bg-emerald-500/15 border-emerald-200 dark:border-emerald-400/35 text-emerald-700 dark:text-emerald-300'
                      : 'bg-[var(--app-surface)] border-[var(--app-border)] text-slate-700 dark:text-zinc-200 hover:bg-[var(--app-surface-subtle)] hover:text-emerald-700 dark:hover:text-emerald-300 hover:border-emerald-200 dark:hover:border-emerald-400/40'
                  }`}
                >
                  {sharing ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : shareFeedback ? (
                    <Check className="w-4 h-4 text-emerald-700 dark:text-emerald-300" />
                  ) : (
                    <Share2 className="w-4 h-4" />
                  )}
                  <span>
                    {shareFeedback === 'copied'
                      ? 'Kopyalandı'
                      : shareFeedback === 'shared'
                        ? 'Paylaşıldı'
                        : 'Paylaş'}
                  </span>
                </button>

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
          </div>

          <div
            role="tablist"
            aria-label="Mekân detay sekmeleri"
            className="shrink-0 px-4 sm:px-5 py-2 border-b border-[var(--app-border)] bg-[var(--app-surface)] grid grid-cols-3 gap-1.5"
          >
            <button
              type="button"
              role="tab"
              aria-selected={detailTab === 'overview'}
              onClick={() => {
                setDetailTab('overview');
                scrollContainerRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
              }}
              className={`min-h-[38px] px-2 py-1.5 rounded-xl text-xs font-semibold transition-colors whitespace-nowrap truncate ${
                detailTab === 'overview'
                  ? 'bg-emerald-700 text-white shadow-xs'
                  : 'bg-[var(--app-surface-subtle)] text-slate-600 dark:text-zinc-300 hover:text-slate-900 dark:hover:text-zinc-100'
              }`}
            >
              {`Genel (${place.reviewCount})`}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={detailTab === 'media'}
              onClick={() => {
                setDetailTab('media');
                scrollContainerRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
              }}
              className={`min-h-[38px] px-2 py-1.5 rounded-xl text-xs font-semibold transition-colors whitespace-nowrap truncate ${
                detailTab === 'media'
                  ? 'bg-emerald-700 text-white shadow-xs'
                  : 'bg-[var(--app-surface-subtle)] text-slate-600 dark:text-zinc-300 hover:text-slate-900 dark:hover:text-zinc-100'
              }`}
            >
              {`Foto & Fiş${mediaCount > 0 ? ` (${mediaCount})` : ''}`}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={detailTab === 'manage'}
              onClick={() => {
                setDetailTab('manage');
                scrollContainerRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
              }}
              className={`min-h-[38px] px-2 py-1.5 rounded-xl text-xs font-semibold transition-colors whitespace-nowrap truncate ${
                detailTab === 'manage'
                  ? 'bg-emerald-700 text-white shadow-xs'
                  : 'bg-[var(--app-surface-subtle)] text-slate-600 dark:text-zinc-300 hover:text-slate-900 dark:hover:text-zinc-100'
              }`}
            >
              Konum &amp; Düzenle
            </button>
          </div>

          <div
            ref={(node) => {
              scrollContainerRef.current = node;
              contentScrollRef(node);
            }}
            className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-4 sm:p-5 space-y-5"
          >
            {!showReviewForm && error && (
              <p
                role="alert"
                className="rounded-xl bg-rose-50 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-400/40 px-3.5 py-2 text-xs text-rose-700 dark:text-rose-200 font-medium break-words"
              >
                {error}
              </p>
            )}

            {detailTab === 'media' && (
              <div className="space-y-5">
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                      Fotoğraflar ({allPhotos.length})
                    </h3>
                  </div>

                  {allPhotos.length > 0 && (
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                      {allPhotos.map((src, idx) => (
                        <button
                          key={idx}
                          type="button"
                          onClick={() => setLightboxImage(src)}
                          className="aspect-[4/3] rounded-xl overflow-hidden bg-[var(--app-surface-subtle)] border border-[var(--app-border)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600"
                        >
                          <ResilientImage
                            src={src}
                            alt={`${place.name} fotoğraf ${idx + 1}`}
                            referrerPolicy="no-referrer"
                            loading="lazy"
                            decoding="async"
                            showRetryFallback
                            className="w-full h-full object-cover"
                          />
                        </button>
                      ))}
                    </div>
                  )}

                  {canManageCoverPhoto ? (
                    editingCoverPhoto ? (
                      <div className="rounded-2xl bg-[var(--app-surface-soft)] border border-emerald-500/40 dark:border-emerald-400/35 p-3.5 space-y-3">
                        <PhotoUploader
                          maxPhotos={1}
                          photos={coverPhotoDraft ? [coverPhotoDraft] : []}
                          onChange={(next) => {
                            setCoverPhotoDraft(next[0] || '');
                            setCoverPhotoError(null);
                          }}
                          onProcessingChange={setCompressingCoverPhoto}
                          label={place.coverImage ? 'Mekân Fotoğrafını Güncelle' : 'Mekân Fotoğrafı Ekle'}
                          enableGlobalPaste={true}
                        />
                        <p className="text-[11px] text-slate-500 dark:text-zinc-400">
                          Mekâna henüz gitmemiş olsanız da puan veya yorum eklemeden fotoğraf kaydedebilirsiniz.
                        </p>
                        {coverPhotoError && (
                          <p role="alert" className="text-xs text-rose-600 dark:text-rose-400 font-medium break-words">
                            {coverPhotoError}
                          </p>
                        )}
                        <div className="flex items-center justify-end gap-2">
                          <button
                            type="button"
                            disabled={savingCoverPhoto}
                            onClick={() => {
                              setEditingCoverPhoto(false);
                              setCoverPhotoDraft(place.coverImage || '');
                              setCoverPhotoError(null);
                            }}
                            className="min-h-[38px] px-3.5 rounded-xl border border-[var(--app-border)] bg-[var(--app-surface)] text-xs font-medium text-slate-600 dark:text-zinc-300 hover:bg-[var(--app-surface-subtle)] disabled:opacity-50"
                          >
                            İptal
                          </button>
                          <button
                            type="button"
                            disabled={
                              savingCoverPhoto ||
                              compressingCoverPhoto ||
                              coverPhotoDraft === (place.coverImage || '')
                            }
                            onClick={() => void handleSaveCoverPhoto()}
                            className="min-h-[38px] inline-flex items-center gap-1.5 px-4 rounded-xl bg-emerald-700 text-white text-xs font-semibold hover:bg-emerald-800 disabled:opacity-50"
                          >
                            {(savingCoverPhoto || compressingCoverPhoto) && (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            )}
                            <span>
                              {compressingCoverPhoto
                                ? 'Hazırlanıyor...'
                                : savingCoverPhoto
                                  ? 'Kaydediliyor...'
                                  : 'Kaydet'}
                            </span>
                          </button>
                        </div>
                      </div>
                    ) : !hasAnyPhoto ? (
                      <div className="rounded-xl bg-[var(--app-surface-soft)] border border-dashed border-[var(--app-border)] px-3 py-2.5 flex items-center justify-between gap-2.5">
                        <div className="flex items-center gap-2 min-w-0">
                          <Camera className="w-4 h-4 text-slate-400 dark:text-zinc-400 shrink-0" />
                          <div className="min-w-0">
                            <p className="text-xs font-medium text-slate-700 dark:text-zinc-200 truncate">
                              Mekân fotoğrafı eklenmemiş
                            </p>
                            <p className="text-[11px] text-slate-500 dark:text-zinc-400 truncate">
                              Puan veya yorum olmadan da ekleyebilirsiniz
                            </p>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setCoverPhotoError(null);
                            setCoverPhotoDraft(place.coverImage || '');
                            setEditingCoverPhoto(true);
                          }}
                          className="min-h-[36px] shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--app-surface)] border border-[var(--app-border)] text-xs font-semibold text-emerald-700 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-500/15"
                        >
                          <Camera className="w-3.5 h-3.5" />
                          <span>Fotoğraf Ekle</span>
                        </button>
                      </div>
                    ) : canEditExistingCoverPhoto ? (
                      <div className="flex justify-end">
                        <button
                          type="button"
                          onClick={() => {
                            setCoverPhotoError(null);
                            setCoverPhotoDraft(place.coverImage || '');
                            setEditingCoverPhoto(true);
                          }}
                          className="min-h-[34px] inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-[var(--app-surface-soft)] border border-[var(--app-border)] text-xs font-semibold text-slate-700 dark:text-zinc-200 hover:bg-[var(--app-surface-subtle)] hover:text-emerald-700 dark:hover:text-emerald-300"
                        >
                          <Camera className="w-3.5 h-3.5" />
                          <span>Mekân Fotoğrafını Güncelle</span>
                        </button>
                      </div>
                    ) : null
                  ) : (
                    !actor &&
                    !isLocalPlace &&
                    !hasAnyPhoto &&
                    onRequestSignIn && (
                      <div className="rounded-xl bg-[var(--app-surface-soft)] border border-dashed border-[var(--app-border)] px-3 py-2.5 flex items-center justify-between gap-2.5">
                        <div className="flex items-center gap-2 min-w-0">
                          <Camera className="w-4 h-4 text-slate-400 dark:text-zinc-400 shrink-0" />
                          <span className="text-xs text-slate-500 dark:text-zinc-400 truncate">
                            Mekân fotoğrafı eklenmemiş
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={onRequestSignIn}
                          className="min-h-[34px] shrink-0 px-2.5 py-1 rounded-lg text-xs font-semibold text-slate-600 dark:text-zinc-300 hover:text-emerald-700 dark:hover:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-500/15"
                        >
                          Eklemek için giriş yap
                        </button>
                      </div>
                    )
                  )}

                  {allPhotos.length === 0 && !canManageCoverPhoto && (actor || isLocalPlace) && (
                    <p className="text-xs text-slate-500 dark:text-zinc-400 py-3 text-center rounded-xl bg-[var(--app-surface-soft)] border border-[var(--app-border)]">
                      Henüz fotoğraf eklenmemiş. Yorum ekleyerek fotoğraf paylaşabilirsiniz.
                    </p>
                  )}
                </div>

                <div className="pt-4 border-t border-[var(--app-border)] space-y-2.5">
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                    Adisyon / Fiş / Fiyat Bilgileri ({receiptReviews.length})
                  </h3>
                  {receiptReviews.length === 0 ? (
                    <p className="text-xs text-slate-500 dark:text-zinc-400 py-3 text-center rounded-xl bg-[var(--app-surface-soft)] border border-[var(--app-border)]">
                      Henüz adisyon, fiş veya fiyat notu eklenmemiş.
                    </p>
                  ) : (
                    <div className="space-y-2.5">
                      {receiptReviews.map((rev) => (
                        <div
                          key={`receipt-${rev.id}`}
                          className="rounded-xl bg-[var(--app-surface-soft)] border border-[var(--app-border)] p-3 flex items-center gap-3"
                        >
                          {rev.receiptImage && (
                            <button
                              type="button"
                              onClick={() => setLightboxImage(rev.receiptImage || null)}
                              className="w-20 aspect-[4/3] rounded-lg overflow-hidden border border-[var(--app-border)] bg-[var(--app-surface)] shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600"
                            >
                              <ResilientImage
                                src={rev.receiptImage}
                                alt="Adisyon veya ödeme belgesi"
                                referrerPolicy="no-referrer"
                                loading="lazy"
                                decoding="async"
                                showRetryFallback
                                className="w-full h-full object-cover"
                              />
                            </button>
                          )}
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex items-center justify-between gap-2">
                              <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-800 dark:text-emerald-300">
                                <Receipt className="w-3.5 h-3.5 shrink-0" />
                                <span>{maskAuthorName(rev.authorName)}</span>
                              </span>
                              <span className="text-[11px] text-slate-500 dark:text-zinc-400">
                                {formatDate(rev.createdAt)}
                              </span>
                            </div>
                            {rev.receiptNote && (
                              <p className="text-xs text-slate-700 dark:text-zinc-200 break-words">
                                {rev.receiptNote}
                              </p>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}

            {detailTab === 'overview' && (
              <>
                {allPhotos.length > 0 ? (
                  <div className="space-y-2">
                    <div className="grid grid-cols-3 gap-2">
                      {allPhotos.slice(0, 3).map((src, idx) => (
                        <button
                          key={idx}
                          type="button"
                          onClick={() => setLightboxImage(src)}
                          className="aspect-[4/3] rounded-xl overflow-hidden bg-[var(--app-surface-subtle)] border border-[var(--app-border)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600"
                        >
                          <ResilientImage
                            src={src}
                            alt={`${place.name} fotoğraf ${idx + 1}`}
                            referrerPolicy="no-referrer"
                            loading="lazy"
                            decoding="async"
                            showRetryFallback
                            className="w-full h-full object-cover"
                          />
                        </button>
                      ))}
                    </div>
                    {(allPhotos.length > 3 || receiptReviews.length > 0) && (
                      <div className="flex justify-end">
                        <button
                          type="button"
                          onClick={() => setDetailTab('media')}
                          className="text-xs font-semibold text-emerald-700 dark:text-emerald-400 hover:underline"
                        >
                          {`Tüm fotoğraflar (${allPhotos.length})${receiptReviews.length > 0 ? ` ve ${receiptReviews.length} fiş` : ''} →`}
                        </button>
                      </div>
                    )}
                  </div>
                ) : canManageCoverPhoto ? (
                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={() => {
                        setCoverPhotoError(null);
                        setCoverPhotoDraft(place.coverImage || '');
                        setEditingCoverPhoto(true);
                        setDetailTab('media');
                      }}
                      className="min-h-[34px] inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-[var(--app-surface-soft)] border border-[var(--app-border)] text-xs font-semibold text-emerald-700 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-500/15"
                    >
                      <Camera className="w-3.5 h-3.5" />
                      <span>Fotoğraf Ekle</span>
                    </button>
                  </div>
                ) : null}

            {isUnreviewed && (
              actor ? (
                <div
                  className={`rounded-2xl border p-4 space-y-2.5 ${
                    isInUserWishlist
                      ? 'bg-amber-50/70 dark:bg-orange-500/12 border-amber-200 dark:border-orange-400/35'
                      : 'bg-stone-100/80 dark:bg-zinc-900/85 theme-gray:bg-white/[0.06] border-[var(--app-border)]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div
                      className={`flex items-center gap-2 text-xs font-semibold ${
                        isInUserWishlist
                          ? 'text-amber-900 dark:text-orange-200'
                          : 'text-slate-700 dark:text-zinc-200'
                      }`}
                    >
                      <Bookmark
                        className={`w-4 h-4 shrink-0 ${
                          isInUserWishlist
                            ? 'text-amber-600 dark:text-orange-300'
                            : 'text-slate-500 dark:text-zinc-400'
                        }`}
                      />
                      <span>
                        {isInUserWishlist
                          ? 'Kişisel Gitmek İstiyorum Listenizde · Henüz puanlanmadı'
                          : 'Keşfet kaydı · Henüz değerlendirme paylaşılmadı'}
                      </span>
                    </div>
                  </div>
                  {place.latestComment && (
                    <p
                      className={`text-xs leading-relaxed ${
                        isInUserWishlist
                          ? 'text-amber-950 dark:text-orange-100'
                          : 'text-slate-700 dark:text-zinc-300'
                      }`}
                    >
                      {place.latestComment}
                    </p>
                  )}
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    {onToggleUserWishlist && (
                      <button
                        type="button"
                        onClick={() => {
                          void onToggleUserWishlist(place);
                        }}
                        className={`min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold border transition-colors active:scale-[0.98] ${
                          isInUserWishlist
                            ? 'bg-amber-100 dark:bg-orange-500/25 border-amber-300 dark:border-orange-400/45 text-amber-950 dark:text-orange-100 hover:bg-amber-200/70 dark:hover:bg-orange-500/35'
                            : 'bg-[var(--app-surface)] border-amber-300 dark:border-orange-400/40 text-amber-900 dark:text-orange-200 hover:bg-amber-100/70 dark:hover:bg-orange-500/15'
                        }`}
                      >
                        {isInUserWishlist ? (
                          <BookmarkCheck className="w-3.5 h-3.5 text-amber-700 dark:text-orange-300" />
                        ) : (
                          <BookmarkPlus className="w-3.5 h-3.5 text-amber-700 dark:text-orange-300" />
                        )}
                        <span>{isInUserWishlist ? 'Listemde (Çıkar)' : 'Kişisel Listeme Ekle'}</span>
                      </button>
                    )}

                    <button
                      type="button"
                      aria-expanded={showReviewForm}
                      aria-controls="place-review-form"
                      onClick={() => {
                        if (showReviewForm) {
                          setShowReviewForm(false);
                        } else {
                          openReviewForm(true);
                        }
                      }}
                      className={`min-h-[38px] inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-white text-xs font-semibold transition-colors ${
                        showReviewForm
                          ? 'bg-emerald-900 hover:bg-emerald-950 ring-2 ring-emerald-500/40'
                          : 'bg-emerald-700 hover:bg-emerald-800'
                      }`}
                    >
                      <CheckCircle2 className="w-4 h-4" />
                      <span>
                        {showReviewForm ? 'Formu Gizle' : 'Gidildi Olarak İşaretle & Puanla'}
                      </span>
                    </button>
                  </div>
                </div>
              ) : (
                <div className="rounded-2xl bg-stone-100/80 dark:bg-zinc-900/85 theme-gray:bg-white/[0.06] border border-[var(--app-border)] p-4 space-y-2">
                  <p className="text-xs font-semibold text-slate-700 dark:text-zinc-200">
                    Bu mekân için henüz kullanıcı değerlendirmesi eklenmemiş.
                  </p>
                  {place.latestComment && (
                    <p className="text-xs text-slate-600 dark:text-zinc-300 leading-relaxed">
                      {place.latestComment}
                    </p>
                  )}
                </div>
              )
            )}

            {isUnreviewed && showReviewForm && renderReviewFormPanel()}

            <div className="space-y-3 pb-4 border-b border-[var(--app-border)]">
              <div className="flex flex-wrap items-center justify-between gap-3">
                {isUnreviewed ? (
                  <span className="text-xs font-medium text-slate-500 dark:text-zinc-400">
                    {actor && isInUserWishlist
                      ? 'Henüz gidilmedi'
                      : 'Henüz değerlendirme paylaşılmadı'}
                  </span>
                ) : (
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
                    <StarRatingDisplay rating={place.avgRating} reviewCount={place.reviewCount} size="md" />
                    <PriceRatingDisplay
                      rating={place.avgPriceRating}
                      count={place.priceRatingCount}
                      size="md"
                    />
                  </div>
                )}
                {place.cuisineTypes.length > 0 && (
                  <span className="text-xs text-slate-600 dark:text-zinc-300 truncate max-w-full">
                    {place.cuisineTypes.join(' · ')}
                  </span>
                )}
              </div>

              {!isUnreviewed && visitorCount > 0 && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-sky-50/75 dark:bg-sky-500/12 border border-sky-200/80 dark:border-sky-400/35 px-3 py-2">
                  <div className="inline-flex items-center gap-2 text-xs font-medium text-sky-950 dark:text-sky-100">
                    <Users className="w-4 h-4 text-sky-700 dark:text-sky-300 shrink-0" />
                    <span>
                      Bu mekân{' '}
                      <span className="font-semibold tabular-nums">{visitorCount}</span>{' '}
                      kullanıcı tarafından tercih edildi.
                    </span>
                  </div>
                  {hasAnyReceipt && (
                    <button
                      type="button"
                      onClick={() => setDetailTab('media')}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-500/12 text-emerald-800 dark:text-emerald-200 border border-emerald-300/60 dark:border-emerald-400/35 text-[11px] font-semibold hover:bg-emerald-500/20"
                    >
                      <Receipt className="w-3 h-3 shrink-0" />
                      <span>Adisyon / Fiş / Fiyat →</span>
                    </button>
                  )}
                </div>
              )}

              {actor && !isUnreviewed && !hasUserVisited && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-amber-50/60 dark:bg-orange-500/12 border border-amber-200/80 dark:border-orange-400/35 px-3 py-2">
                  <span className="text-xs text-amber-950 dark:text-orange-100">
                    {isInUserWishlist
                      ? 'Bu mekan kişisel Gitmek İstiyorum listenizde.'
                      : 'Henüz gitmediniz mi? Kişisel listenize ekleyebilirsiniz.'}
                  </span>
                  {onToggleUserWishlist && (
                    <button
                      type="button"
                      onClick={() => {
                        void onToggleUserWishlist(place);
                      }}
                      className={`min-h-[36px] shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors active:scale-[0.98] ${
                        isInUserWishlist
                          ? 'bg-amber-100 dark:bg-orange-500/25 border-amber-300 dark:border-orange-400/45 text-amber-950 dark:text-orange-100 hover:bg-amber-200/70 dark:hover:bg-orange-500/35'
                          : 'bg-[var(--app-surface)] border-amber-300 dark:border-orange-400/40 text-amber-900 dark:text-orange-200 hover:bg-amber-100/70 dark:hover:bg-orange-500/15'
                      }`}
                    >
                      {isInUserWishlist ? (
                        <BookmarkCheck className="w-3.5 h-3.5 text-amber-700 dark:text-orange-300" />
                      ) : (
                        <BookmarkPlus className="w-3.5 h-3.5 text-amber-700 dark:text-orange-300" />
                      )}
                      <span>{isInUserWishlist ? 'Gitmek İstiyorum Listemde' : 'Gitmek İstiyorum'}</span>
                    </button>
                  )}
                </div>
              )}

              {isValidCoordinatePair(place.lat, place.lng) &&
                (!isWithinTurkeyBounds(place.lat as number, place.lng as number) ||
                  isKnownBogusGoogleCenter(place.lat as number, place.lng as number)) && (
                  <div className="rounded-xl bg-amber-50/85 dark:bg-amber-500/12 border border-amber-200 dark:border-amber-400/35 px-3 py-2 flex flex-wrap items-center justify-between gap-2">
                    <div className="inline-flex items-center gap-2 text-xs text-amber-900 dark:text-amber-100 min-w-0">
                      <AlertTriangle className="w-4 h-4 text-amber-700 dark:text-amber-300 shrink-0" />
                      <span className="leading-snug">
                        Kayıtlı harita koordinatı Türkiye dışında görünüyor.
                      </span>
                    </div>
                    {(canManageMapsUrl || isAdmin) && (
                      <button
                        type="button"
                        onClick={() => {
                          if (canManageMapsUrl) {
                            setLinkDraft(place.mapsUrl || '');
                            setCoordsDraft(formatCoordsDraft(place.lat, place.lng));
                            setCoordsHint(null);
                            setLinkError(null);
                            setEditingLink(true);
                          } else {
                            setAdminCoordsDraft(formatCoordsDraft(place.lat, place.lng));
                            setAdminCoordsHint(null);
                            setEditingAdminPlace(true);
                          }
                          setDetailTab('manage');
                        }}
                        className="min-h-[32px] px-2.5 py-1 rounded-lg bg-[var(--app-surface)] border border-amber-300 dark:border-amber-400/45 text-xs font-semibold text-amber-900 dark:text-amber-100 hover:bg-amber-100/70 dark:hover:bg-amber-500/20 shrink-0"
                      >
                        Konumu Düzelt
                      </button>
                    )}
                  </div>
                )}
            </div>
            </>
            )}

            {detailTab === 'manage' && (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                    Konum &amp; Bağlantılar
                  </h3>
                  {hasSavedMapsUrl ? (
                    <a
                      href={place.mapsUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-700 text-white text-xs font-semibold hover:bg-emerald-800 transition-colors"
                    >
                      <MapPin className="w-3.5 h-3.5 shrink-0" />
                      <span>Haritada Aç</span>
                      <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                    </a>
                  ) : (
                    <a
                      href={fallbackSearchUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-[var(--app-border)] bg-[var(--app-surface-soft)] text-slate-700 dark:text-zinc-200 text-xs font-semibold hover:bg-[var(--app-surface-subtle)] transition-colors"
                    >
                      <span>Google&apos;da Ara</span>
                      <ExternalLink className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400" />
                    </a>
                  )}
                </div>

                {canRevertToWishlist && (
                  <div className="rounded-xl bg-[var(--app-surface-soft)] border border-[var(--app-border)] px-3 py-2 flex flex-wrap items-center justify-between gap-2">
                    {!confirmRevertWishlist ? (
                      <>
                        <span className="text-xs text-slate-600 dark:text-zinc-300">
                          Bu mekânı tekrar planladığınız yerlere mi taşımak istiyorsunuz?
                        </span>
                        <button
                          type="button"
                          onClick={() => setConfirmRevertWishlist(true)}
                          className="min-h-[34px] inline-flex items-center gap-1.5 px-3 py-1 rounded-lg border border-amber-300 dark:border-orange-400/45 bg-amber-50/75 dark:bg-orange-500/15 text-amber-900 dark:text-orange-200 text-xs font-semibold hover:bg-amber-100 dark:hover:bg-orange-500/25 transition-colors shrink-0"
                        >
                          <RotateCcw className="w-3.5 h-3.5 shrink-0" />
                          <span>Gidilecek Olarak Güncelle</span>
                        </button>
                      </>
                    ) : (
                      <div className="w-full space-y-2">
                        <p className="text-xs text-slate-700 dark:text-zinc-200 leading-relaxed">
                          {actor && reviews.some((r) => r.ownerId !== actor.uid)
                            ? 'Kendi değerlendirmeniz kaldırılacak ve bu mekân kişisel Gitmek İstiyorum listenize taşınacaktır.'
                            : 'Ziyaret kaydı Gitmek İstiyorum durumuna güncellenecektir.'}
                        </p>
                        <div className="flex items-center justify-end gap-2">
                          <button
                            type="button"
                            disabled={revertingToWishlist}
                            onClick={() => setConfirmRevertWishlist(false)}
                            className="min-h-[34px] px-3 py-1 rounded-lg border border-[var(--app-border)] bg-[var(--app-surface)] text-xs font-medium text-slate-600 dark:text-zinc-300"
                          >
                            Vazgeç
                          </button>
                          <button
                            type="button"
                            disabled={revertingToWishlist}
                            onClick={() => void handleRevertToWishlist()}
                            className="min-h-[34px] inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-orange-600 text-white text-xs font-semibold hover:bg-orange-700 disabled:opacity-50"
                          >
                            {revertingToWishlist && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                            <span>Evet, Gidilecek Yap</span>
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}

              {hasSavedMapsUrl && !editingLink ? (
                <div className="rounded-xl bg-[var(--app-surface-soft)] border border-[var(--app-border)] px-3 py-2 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <Link2 className="w-4 h-4 text-emerald-700 dark:text-emerald-400 shrink-0" />
                    <span className="font-mono text-xs text-slate-600 dark:text-zinc-300 truncate">
                      {place.mapsUrl}
                    </span>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => void handleCopyMapsUrl()}
                      aria-label="Linki kopyala"
                      className="min-h-[34px] inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[var(--app-surface)] border border-[var(--app-border)] text-xs font-medium text-slate-700 dark:text-zinc-200 hover:bg-[var(--app-surface-subtle)]"
                    >
                      {copiedLink ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400" />
                          <span>Kopyalandı</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" />
                          <span>Kopyala</span>
                        </>
                      )}
                    </button>
                    {canManageMapsUrl && (
                      <button
                        type="button"
                        onClick={() => {
                          setLinkDraft(place.mapsUrl || '');
                          setCoordsDraft(formatCoordsDraft(place.lat, place.lng));
                          setCoordsHint(null);
                          setLinkError(null);
                          setEditingLink(true);
                        }}
                        className="min-h-[34px] px-2.5 py-1 rounded-lg text-xs font-medium text-slate-600 dark:text-zinc-300 hover:bg-[var(--app-surface-subtle)]"
                      >
                        Değiştir
                      </button>
                    )}
                  </div>
                </div>
              ) : editingLink && canManageMapsUrl ? (
                <form
                  onSubmit={(e) => void handleSaveLink(e)}
                  className="rounded-xl bg-[var(--app-surface-soft)] border border-[var(--app-border)] p-2.5 space-y-2"
                >
                  <div className="flex flex-wrap sm:flex-nowrap gap-2">
                    <input
                      type="text"
                      value={linkDraft}
                      onChange={(e) => setLinkDraft(e.target.value)}
                      placeholder="https://maps.app.goo.gl/..."
                      className="flex-1 min-w-0 min-h-[42px] px-3 py-1.5 rounded-xl border border-[var(--app-border-strong)] bg-[var(--app-surface)] text-base sm:text-xs text-slate-900 dark:text-zinc-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-emerald-600"
                    />
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="submit"
                        disabled={savingLink || resolvingCoords}
                        className="min-h-[40px] px-3.5 rounded-xl bg-emerald-700 text-white text-xs font-semibold hover:bg-emerald-800 disabled:opacity-50 inline-flex items-center gap-1"
                      >
                        {savingLink && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                        <span>Kaydet</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingLink(false);
                          setLinkDraft(place.mapsUrl || '');
                          setCoordsDraft(formatCoordsDraft(place.lat, place.lng));
                          setCoordsHint(null);
                          setLinkError(null);
                        }}
                        className="min-h-[40px] px-3 rounded-xl border border-[var(--app-border)] bg-[var(--app-surface)] text-xs font-medium text-slate-600 dark:text-zinc-300"
                      >
                        İptal
                      </button>
                    </div>
                  </div>
                  <div className="space-y-1">
                    <label
                      htmlFor="detail-maps-coords"
                      className="block text-[11px] font-medium text-slate-600 dark:text-zinc-300"
                    >
                      Harita Koordinatı (Enlem, Boylam — isteğe bağlı)
                    </label>
                    <div className="flex flex-wrap sm:flex-nowrap gap-1.5">
                      <input
                        id="detail-maps-coords"
                        type="text"
                        value={coordsDraft}
                        onChange={(e) => {
                          setCoordsDraft(e.target.value);
                          setCoordsHint(null);
                        }}
                        placeholder="Örn: 38.465934, 27.223154 veya @lat,lng linki"
                        className="flex-1 min-w-0 min-h-[36px] px-2.5 py-1 rounded-xl border border-[var(--app-border-strong)] bg-[var(--app-surface)] font-mono text-xs text-slate-900 dark:text-zinc-100 placeholder:font-sans placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-emerald-600"
                      />
                      <button
                        type="button"
                        disabled={resolvingCoords || savingLink || !linkDraft.trim()}
                        onClick={() => void handleRefreshLinkCoords()}
                        className="min-h-[36px] inline-flex items-center gap-1 px-2.5 py-1 rounded-xl border border-[var(--app-border)] bg-[var(--app-surface)] text-[11px] font-semibold text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-500/15 disabled:opacity-45 shrink-0"
                      >
                        {resolvingCoords ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <RefreshCw className="w-3.5 h-3.5" />
                        )}
                        <span>Linkten Yenile</span>
                      </button>
                      {coordsDraft.trim() && (
                        <button
                          type="button"
                          disabled={resolvingCoords || savingLink}
                          onClick={() => {
                            setCoordsDraft('');
                            setCoordsHint('Kaydettiğinizde harita koordinatı temizlenecektir.');
                          }}
                          className="min-h-[36px] px-2.5 py-1 rounded-xl border border-[var(--app-border)] bg-[var(--app-surface)] text-[11px] font-medium text-slate-600 dark:text-zinc-300 hover:bg-[var(--app-surface-subtle)] shrink-0"
                        >
                          Temizle
                        </button>
                      )}
                    </div>
                  </div>
                  {coordsHint && (
                    <p className="text-[11px] text-amber-800 dark:text-amber-200 leading-relaxed">
                      {coordsHint}
                    </p>
                  )}
                  {linkError && <p className="text-xs text-rose-600 dark:text-rose-400">{linkError}</p>}
                </form>
              ) : (
                <div className="rounded-xl bg-[var(--app-surface-soft)] border border-dashed border-[var(--app-border)] px-3 py-2 flex items-center justify-between gap-2">
                  <span className="text-xs text-slate-500 dark:text-zinc-400">Lokasyon linki eklenmemiş</span>
                  {canManageMapsUrl ? (
                    <button
                      type="button"
                      onClick={() => {
                        setLinkDraft('');
                        setCoordsDraft(formatCoordsDraft(place.lat, place.lng));
                        setCoordsHint(null);
                        setLinkError(null);
                        setEditingLink(true);
                      }}
                      className="min-h-[34px] inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[var(--app-surface)] border border-[var(--app-border)] text-xs font-semibold text-emerald-700 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-500/15"
                    >
                      <Link2 className="w-3.5 h-3.5" />
                      <span>Link Ekle</span>
                    </button>
                  ) : (
                    onRequestSignIn && (
                      <button
                        type="button"
                        onClick={onRequestSignIn}
                        className="min-h-[34px] shrink-0 px-2.5 py-1 rounded-lg text-xs font-semibold text-slate-600 dark:text-zinc-300 hover:text-emerald-700 dark:hover:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-500/15"
                      >
                        Eklemek için giriş yap
                      </button>
                    )
                  )}
                </div>
              )}

              {!editingLink &&
                isValidCoordinatePair(place.lat, place.lng) &&
                (!isWithinTurkeyBounds(place.lat as number, place.lng as number) ||
                  isKnownBogusGoogleCenter(place.lat as number, place.lng as number)) && (
                  <div className="rounded-xl bg-amber-50/85 dark:bg-amber-500/12 border border-amber-200 dark:border-amber-400/35 px-3 py-2 flex flex-wrap items-center justify-between gap-2">
                    <div className="inline-flex items-center gap-2 text-xs text-amber-900 dark:text-amber-100 min-w-0">
                      <AlertTriangle className="w-4 h-4 text-amber-700 dark:text-amber-300 shrink-0" />
                      <span className="leading-snug">
                        Kayıtlı harita koordinatı Türkiye dışında görünüyor (
                        <span className="font-mono tabular-nums">
                          {place.lat!.toFixed(4)}, {place.lng!.toFixed(4)}
                        </span>
                        ).
                      </span>
                    </div>
                    {(canManageMapsUrl || isAdmin) && (
                      <button
                        type="button"
                        onClick={() => {
                          if (canManageMapsUrl) {
                            setLinkDraft(place.mapsUrl || '');
                            setCoordsDraft(formatCoordsDraft(place.lat, place.lng));
                            setCoordsHint(null);
                            setLinkError(null);
                            setEditingLink(true);
                          } else {
                            setAdminCoordsDraft(formatCoordsDraft(place.lat, place.lng));
                            setAdminCoordsHint(null);
                            setEditingAdminPlace(true);
                          }
                        }}
                        className="min-h-[32px] px-2.5 py-1 rounded-lg bg-[var(--app-surface)] border border-amber-300 dark:border-amber-400/45 text-xs font-semibold text-amber-900 dark:text-amber-100 hover:bg-amber-100/70 dark:hover:bg-amber-500/20 shrink-0"
                      >
                        Konumu Düzelt
                      </button>
                    )}
                  </div>
                )}

              {/* Telefon Numarası */}
              {hasSavedPhone && !editingPhone ? (
                <div className="rounded-xl bg-[var(--app-surface-soft)] border border-[var(--app-border)] px-3 py-2 flex items-center justify-between gap-2">
                  <a
                    href={telHref}
                    className="inline-flex items-center gap-2 min-w-0 text-teal-700 dark:text-teal-300 hover:underline font-medium text-xs tabular-nums"
                  >
                    <Phone className="w-4 h-4 shrink-0" />
                    <span className="truncate">{place.phone}</span>
                  </a>
                  <div className="flex items-center gap-1 shrink-0">
                    <a
                      href={telHref}
                      className="min-h-[34px] inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-teal-600 text-white text-xs font-semibold hover:bg-teal-700 transition-colors"
                    >
                      <Phone className="w-3.5 h-3.5 shrink-0" />
                      <span>Ara</span>
                    </a>
                    {canManagePhone && (
                      <button
                        type="button"
                        onClick={() => {
                          setPhoneDraft(place.phone || '');
                          setPhoneError(null);
                          setEditingPhone(true);
                        }}
                        className="min-h-[34px] px-2.5 py-1 rounded-lg text-xs font-medium text-slate-600 dark:text-zinc-300 hover:bg-[var(--app-surface-subtle)]"
                      >
                        Değiştir
                      </button>
                    )}
                  </div>
                </div>
              ) : editingPhone && canManagePhone ? (
                <form
                  onSubmit={(e) => void handleSavePhone(e)}
                  className="rounded-xl bg-[var(--app-surface-soft)] border border-[var(--app-border)] p-2.5 space-y-2"
                >
                  <div className="flex flex-wrap sm:flex-nowrap gap-2">
                    <input
                      type="tel"
                      inputMode="tel"
                      maxLength={STORAGE_LIMITS.PHONE_MAX}
                      value={phoneDraft}
                      onChange={(e) => {
                        setPhoneDraft(e.target.value);
                        setPhoneError(null);
                      }}
                      placeholder="Örn: 0212 555 00 00"
                      className="flex-1 min-w-0 min-h-[40px] px-3 py-1.5 rounded-xl border border-[var(--app-border-strong)] bg-[var(--app-surface)] text-base sm:text-xs text-slate-900 dark:text-zinc-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-emerald-600 tabular-nums"
                    />
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="submit"
                        disabled={savingPhone}
                        className="min-h-[38px] px-3 rounded-xl bg-emerald-700 text-white text-xs font-semibold hover:bg-emerald-800 disabled:opacity-50 inline-flex items-center gap-1"
                      >
                        {savingPhone && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                        <span>Kaydet</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingPhone(false);
                          setPhoneDraft(place.phone || '');
                          setPhoneError(null);
                        }}
                        className="min-h-[38px] px-3 rounded-xl border border-[var(--app-border)] bg-[var(--app-surface)] text-xs font-medium text-slate-600 dark:text-zinc-300"
                      >
                        İptal
                      </button>
                    </div>
                  </div>
                  {phoneError && (
                    <p role="alert" className="text-[11px] font-medium text-rose-600 dark:text-rose-400">
                      {phoneError}
                    </p>
                  )}
                </form>
              ) : canManagePhone ? (
                <button
                  type="button"
                  onClick={() => {
                    setPhoneDraft('');
                    setPhoneError(null);
                    setEditingPhone(true);
                  }}
                  className="w-full min-h-[38px] rounded-xl border border-dashed border-[var(--app-border-strong)] bg-[var(--app-surface-soft)] px-3 py-2 flex items-center justify-center gap-1.5 text-xs font-medium text-slate-600 dark:text-zinc-300 hover:text-teal-700 dark:hover:text-teal-300 hover:border-teal-400/60 transition-colors cursor-pointer"
                >
                  <Phone className="w-3.5 h-3.5 shrink-0" />
                  <span>Telefon Numarası Ekle (İsteğe Bağlı)</span>
                </button>
              ) : null}

              {/* Sosyal Medya Linkleri */}
              <div className="space-y-2">
                {socialLinks.map((link) => {
                  const linkPlatform = getPromoPlatformLabel(link.url);
                  const canManageThisLink = canManageSingleSocialLink(link);
                  const isOwnLink = Boolean(
                    (actor && (link.ownerId || place.ownerId) === actor.uid) ||
                      (!actor && isLocalPlace)
                  );

                  if (editingPromoLinkId === link.id && canManageThisLink) {
                    return (
                      <form
                        key={link.id}
                        onSubmit={(e) => void handleSaveExistingPromoLink(e, link)}
                        className="rounded-xl bg-[var(--app-surface-soft)] border border-[var(--app-border)] p-2.5 space-y-2"
                      >
                        <div className="flex flex-wrap sm:flex-nowrap gap-2">
                          <input
                            type="text"
                            inputMode="url"
                            maxLength={STORAGE_LIMITS.PROMO_URL_MAX}
                            value={promoDraft}
                            onChange={(e) => setPromoDraft(e.target.value)}
                            placeholder="https://... (Instagram, YouTube, Facebook veya web)"
                            className="flex-1 min-w-0 min-h-[42px] px-3 py-1.5 rounded-xl border border-[var(--app-border-strong)] bg-[var(--app-surface)] text-base sm:text-xs text-slate-900 dark:text-zinc-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-emerald-600"
                          />
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="submit"
                              disabled={savingPromo}
                              className="min-h-[38px] px-3 rounded-xl bg-emerald-700 text-white text-xs font-semibold hover:bg-emerald-800 disabled:opacity-50 inline-flex items-center gap-1"
                            >
                              {savingPromo && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                              <span>Kaydet</span>
                            </button>
                            <button
                              type="button"
                              disabled={savingPromo}
                              onClick={() => void handleDeleteExistingPromoLink(link)}
                              aria-label="Sosyal medya linkini kaldır"
                              title="Linki Kaldır"
                              className="min-h-[38px] px-2.5 rounded-xl border border-rose-200 dark:border-rose-400/35 bg-rose-50/70 dark:bg-rose-500/15 text-rose-700 dark:text-rose-300 text-xs font-medium hover:bg-rose-100 dark:hover:bg-rose-500/25 disabled:opacity-50 inline-flex items-center gap-1"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={savingPromo}
                              onClick={() => {
                                setEditingPromoLinkId(null);
                                setPromoDraft('');
                                setPromoError(null);
                              }}
                              className="min-h-[38px] px-3 rounded-xl border border-[var(--app-border)] bg-[var(--app-surface)] text-xs font-medium text-slate-600 dark:text-zinc-300"
                            >
                              İptal
                            </button>
                          </div>
                        </div>
                        {promoError && (
                          <p className="text-xs text-rose-600 dark:text-rose-400">{promoError}</p>
                        )}
                      </form>
                    );
                  }

                  return (
                    <div
                      key={link.id}
                      className="rounded-xl bg-[var(--app-surface-soft)] border border-[var(--app-border)] px-3 py-2 flex items-center justify-between gap-2"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <a
                          href={link.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          title={linkPlatform ? `${linkPlatform} bağlantısını aç` : 'Web bağlantısını aç'}
                          aria-label={
                            linkPlatform ? `${linkPlatform} bağlantısını aç` : 'Web bağlantısını aç'
                          }
                          className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg bg-[var(--app-surface)] border border-[var(--app-border)] hover:bg-[var(--app-surface-subtle)] shadow-xs shrink-0 transition-transform hover:scale-105"
                        >
                          <PromoPlatformIcon url={link.url} className="w-5 h-5" />
                        </a>
                        <div className="min-w-0">
                          <p className="text-[11px] font-semibold text-slate-800 dark:text-zinc-100 truncate">
                            {linkPlatform ? `Sosyal Medya · ${linkPlatform}` : 'Web Bağlantısı'}
                            {(isOwnLink || link.authorName || place.authorName) && (
                              <span className="font-normal text-slate-500 dark:text-zinc-400">
                                {' · '}
                                {maskAuthorName(link.authorName || place.authorName)}
                                {isOwnLink ? ' (Siz)' : ''}
                              </span>
                            )}
                          </p>
                          <a
                            href={link.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="font-mono text-[11px] text-slate-600 dark:text-zinc-300 hover:text-emerald-700 dark:hover:text-emerald-300 hover:underline truncate block"
                          >
                            {link.url}
                          </a>
                        </div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => void handleCopyPromoUrl(link.id, link.url)}
                          aria-label="Sosyal medya linkini kopyala"
                          className="min-h-[34px] inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-[var(--app-surface)] border border-[var(--app-border)] text-xs font-medium text-slate-700 dark:text-zinc-200 hover:bg-[var(--app-surface-subtle)]"
                        >
                          {copiedPromoLinkId === link.id ? (
                            <Check className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                        </button>
                        {canManageThisLink && (
                          <button
                            type="button"
                            onClick={() => {
                              setAddingPromoLink(false);
                              setEditingPromoLinkId(link.id);
                              setPromoDraft(link.url);
                              setPromoError(null);
                            }}
                            className="min-h-[34px] px-2 py-1 rounded-lg text-xs font-medium text-slate-600 dark:text-zinc-300 hover:bg-[var(--app-surface-subtle)]"
                          >
                            Değiştir
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}

                {addingPromoLink && canAddSocialLink ? (
                  <form
                    onSubmit={(e) => void handleSaveNewPromoLink(e)}
                    className="rounded-xl bg-[var(--app-surface-soft)] border border-[var(--app-border)] p-2.5 space-y-2"
                  >
                    <div className="flex flex-wrap sm:flex-nowrap gap-2">
                      <input
                        type="text"
                        inputMode="url"
                        maxLength={STORAGE_LIMITS.PROMO_URL_MAX}
                        value={promoDraft}
                        onChange={(e) => setPromoDraft(e.target.value)}
                        placeholder="https://... (Instagram, YouTube, Facebook veya web)"
                        className="flex-1 min-w-0 min-h-[42px] px-3 py-1.5 rounded-xl border border-[var(--app-border-strong)] bg-[var(--app-surface)] text-base sm:text-xs text-slate-900 dark:text-zinc-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-emerald-600"
                      />
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="submit"
                          disabled={savingPromo}
                          className="min-h-[38px] px-3.5 rounded-xl bg-emerald-700 text-white text-xs font-semibold hover:bg-emerald-800 disabled:opacity-50 inline-flex items-center gap-1"
                        >
                          {savingPromo && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                          <span>Kaydet</span>
                        </button>
                        <button
                          type="button"
                          disabled={savingPromo}
                          onClick={() => {
                            setAddingPromoLink(false);
                            setPromoDraft('');
                            setPromoError(null);
                          }}
                          className="min-h-[38px] px-3 rounded-xl border border-[var(--app-border)] bg-[var(--app-surface)] text-xs font-medium text-slate-600 dark:text-zinc-300"
                        >
                          İptal
                        </button>
                      </div>
                    </div>
                    {promoError && (
                      <p className="text-xs text-rose-600 dark:text-rose-400">{promoError}</p>
                    )}
                  </form>
                ) : socialLinks.length === 0 && canAddSocialLink ? (
                  <div className="rounded-xl bg-[var(--app-surface-soft)] border border-dashed border-[var(--app-border)] px-3 py-2 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <Globe className="w-4 h-4 text-slate-400 dark:text-zinc-400 shrink-0" />
                      <span className="text-xs text-slate-500 dark:text-zinc-400 truncate">
                        Kart ana sosyal medya linki eklenmemiş
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingPromoLinkId(null);
                        setPromoDraft('');
                        setPromoError(null);
                        setAddingPromoLink(true);
                      }}
                      className="min-h-[34px] shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[var(--app-surface)] border border-[var(--app-border)] text-xs font-semibold text-slate-700 dark:text-zinc-200 hover:bg-[var(--app-surface-subtle)]"
                    >
                      <Globe className="w-3.5 h-3.5 text-slate-500 dark:text-zinc-400" />
                      <span>Sosyal Medya Ekle</span>
                    </button>
                  </div>
                ) : null}

                {communitySocialEntries.length > 0 && (
                  <div className="rounded-xl bg-[var(--app-surface-soft)] border border-[var(--app-border)] p-2.5 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold text-slate-700 dark:text-zinc-200">
                        Topluluktan Paylaşılan Linkler ({communitySocialEntries.length})
                      </span>
                      {communitySocialEntries.length > 3 && (
                        <button
                          type="button"
                          onClick={() => setShowAllCommunityLinks((prev) => !prev)}
                          className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-300 hover:underline"
                        >
                          {showAllCommunityLinks
                            ? 'Daha az göster'
                            : `Tümünü gör (${communitySocialEntries.length})`}
                        </button>
                      )}
                    </div>
                    <div className="space-y-1.5">
                      {(showAllCommunityLinks
                        ? communitySocialEntries
                        : communitySocialEntries.slice(0, 3)
                      ).map((entry) => {
                        const revSocialUrl = entry.url;
                        const revPlatform = getPromoPlatformLabel(revSocialUrl);
                        const copyId = `community-${entry.id}`;
                        const isOwn = Boolean(
                          (actor && entry.ownerId === actor.uid) ||
                            (!actor && isLocalDeviceRecord(entry.ownerId))
                        );

                        return (
                          <div
                            key={entry.id}
                            className="rounded-lg bg-[var(--app-surface)] border border-[var(--app-border)] px-2.5 py-1.5 flex items-center justify-between gap-2"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <a
                                href={revSocialUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                title={
                                  revPlatform
                                    ? `${revPlatform} bağlantısını aç`
                                    : 'Web bağlantısını aç'
                                }
                                aria-label={
                                  revPlatform
                                    ? `${revPlatform} bağlantısını aç`
                                    : 'Web bağlantısını aç'
                                }
                                className="min-h-[30px] min-w-[30px] inline-flex items-center justify-center rounded-md bg-[var(--app-surface-soft)] border border-[var(--app-border)] hover:bg-[var(--app-surface-subtle)] shrink-0"
                              >
                                <PromoPlatformIcon url={revSocialUrl} className="w-4 h-4" />
                              </a>
                              <div className="min-w-0">
                                <p className="text-[11px] font-medium text-slate-800 dark:text-zinc-100 truncate">
                                  {revPlatform || 'Web Bağlantısı'}
                                  <span className="text-slate-500 dark:text-zinc-400">
                                    {' · '}
                                    {maskAuthorName(entry.authorName)}
                                    {isOwn ? ' (Siz)' : ''}
                                  </span>
                                </p>
                                <a
                                  href={revSocialUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="font-mono text-[10px] text-slate-600 dark:text-zinc-300 hover:text-emerald-700 dark:hover:text-emerald-300 hover:underline truncate block"
                                >
                                  {revSocialUrl}
                                </a>
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() => void handleCopyPromoUrl(copyId, revSocialUrl)}
                              aria-label="Paylaşılan sosyal medya linkini kopyala"
                              className="min-h-[30px] min-w-[30px] inline-flex items-center justify-center rounded-md bg-[var(--app-surface-soft)] border border-[var(--app-border)] text-slate-600 dark:text-zinc-300 hover:bg-[var(--app-surface-subtle)] shrink-0"
                            >
                              {copiedPromoLinkId === copyId ? (
                                <Check className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400" />
                              ) : (
                                <Copy className="w-3.5 h-3.5" />
                              )}
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              {/* Ürün Çeşidi (Çoklu), Bölge ve Mekan Türü Güncelleme */}
              {!editingMeta ? (
                <div className="rounded-xl bg-[var(--app-surface-soft)] border border-[var(--app-border)] px-3 py-2.5 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <UtensilsCrossed className="w-4 h-4 text-emerald-700 dark:text-emerald-400 shrink-0" />
                      <span className="text-xs text-slate-700 dark:text-zinc-300 truncate">
                        Ürün çeşidi:{' '}
                        <span className="font-semibold text-slate-900 dark:text-zinc-100">
                          {place.cuisineTypes.length > 0
                            ? place.cuisineTypes.join(', ')
                            : 'Belirtilmedi'}
                        </span>
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {canEditAnyMeta && (
                        <button
                          type="button"
                          onClick={() => {
                            setSuggestOpen(false);
                            setEditingMeta(true);
                          }}
                          className="min-h-[34px] px-2.5 py-1 rounded-lg text-xs font-semibold text-emerald-700 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-500/15 shrink-0"
                        >
                          {canOnlyFillMissingMeta ? 'Eksik Bilgiyi Ekle' : 'Güncelle'}
                        </button>
                      )}
                      {canSuggestLockedFields && (
                        <button
                          type="button"
                          onClick={() => {
                            if (suggestOpen) {
                              setSuggestOpen(false);
                            } else {
                              openSuggestEditForm();
                            }
                          }}
                          className="min-h-[34px] inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold border border-amber-300/80 dark:border-amber-500/40 bg-amber-50/80 dark:bg-amber-500/10 text-amber-800 dark:text-amber-200 hover:bg-amber-100 dark:hover:bg-amber-500/20 shrink-0 cursor-pointer"
                        >
                          <Pencil className="w-3 h-3 shrink-0" />
                          <span>{myPendingSuggestion ? 'Öneriyi Güncelle' : 'Düzenleme Öner'}</span>
                        </button>
                      )}
                      {!canEditAnyMeta && !canSuggestLockedFields && canWritePlaceOrReview && (
                        <span
                          title="Yalnızca kaydı oluşturan veya admin düzenleyebilir"
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium text-slate-500 dark:text-zinc-400 shrink-0"
                        >
                          <Lock className="w-3 h-3 shrink-0" />
                          <span>Kilitli</span>
                        </span>
                      )}
                      {!canEditAnyMeta && !canWritePlaceOrReview && onRequestSignIn && (
                        <button
                          type="button"
                          onClick={onRequestSignIn}
                          className="min-h-[34px] px-2.5 py-1 rounded-lg text-xs font-semibold text-slate-600 dark:text-zinc-300 hover:text-emerald-700 dark:hover:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-500/15 shrink-0"
                        >
                          Düzenlemek için giriş yap
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center justify-between gap-2 text-xs text-slate-600 dark:text-zinc-300">
                    <div className="flex items-center gap-2 min-w-0">
                      <MapPin className="w-4 h-4 text-emerald-700 dark:text-emerald-400 shrink-0" />
                      <span className="truncate">
                        Bölge:{' '}
                        <span className="font-semibold text-slate-900 dark:text-zinc-100">
                          {place.locationArea || 'Belirtilmedi'}
                        </span>
                      </span>
                    </div>
                  </div>
                  {canWritePlaceOrReview && !canEditAnyMeta && (
                    <p className="text-[11px] text-slate-500 dark:text-zinc-400 flex items-center gap-1 pt-0.5">
                      <Lock className="w-3 h-3 shrink-0" />
                      <span>Mekân türü ve ürün çeşidi kilitli; değişiklik için admin onayına öneri gönderebilirsiniz.</span>
                    </p>
                  )}
                  {suggestionFeedback && !suggestOpen && (
                    <p className="text-[11px] font-medium text-emerald-700 dark:text-emerald-400 flex items-center gap-1 pt-0.5">
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                      <span>{suggestionFeedback}</span>
                    </p>
                  )}
                  {myPendingSuggestion && !suggestOpen && !suggestionFeedback && (
                    <p className="text-[11px] font-medium text-amber-800 dark:text-amber-200 flex items-center gap-1 pt-0.5">
                      <Clock className="w-3 h-3 shrink-0" />
                      <span>Bu kayıt için bekleyen bir düzenleme öneriniz admin onayında.</span>
                    </p>
                  )}
                  {suggestOpen && canSuggestLockedFields && (
                    <div className="mt-2 pt-3 border-t border-[var(--app-border)] space-y-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-slate-800 dark:text-zinc-100">
                          Düzenleme Öner (Admin Onayına Düşer)
                        </span>
                      </div>

                      {!canEditCategory && (
                        <div className="space-y-1.5">
                          <span className="block text-[11px] font-semibold text-slate-600 dark:text-zinc-300">
                            Önerilen Mekân Türü
                          </span>
                          <div className="flex flex-wrap gap-1.5">
                            {BUILT_IN_CATEGORY_KEYS.map((cat) => (
                              <button
                                key={cat}
                                type="button"
                                onClick={() => {
                                  setSuggestCategoryDraft(cat);
                                  setSuggestCustomCategory('');
                                }}
                                className={`min-h-[32px] px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors whitespace-nowrap ${
                                  getCategoryLabel(suggestCategoryDraft) === getCategoryLabel(cat) &&
                                  !suggestCustomCategory.trim()
                                    ? 'bg-slate-900 dark:bg-emerald-700 text-white border-slate-900 dark:border-emerald-700'
                                    : 'bg-[var(--app-surface)] text-slate-700 dark:text-zinc-200 border-[var(--app-border)] hover:bg-[var(--app-surface-subtle)]'
                                }`}
                              >
                                {getCategoryLabel(cat)}
                              </button>
                            ))}
                          </div>
                          <input
                            type="text"
                            maxLength={STORAGE_LIMITS.CATEGORY_MAX}
                            value={suggestCustomCategory}
                            onChange={(e) => setSuggestCustomCategory(e.target.value)}
                            placeholder="Veya farklı bir mekân türü yazın..."
                            className="w-full min-h-[36px] px-3 py-1 rounded-xl border border-[var(--app-border-strong)] bg-[var(--app-surface)] text-xs text-slate-900 dark:text-zinc-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-emerald-600"
                          />
                        </div>
                      )}

                      {!canEditCuisines && (
                        <div className="space-y-1.5">
                          <span className="block text-[11px] font-semibold text-slate-600 dark:text-zinc-300">
                            Önerilen Ürün Çeşidi ({suggestCuisinesDraft.length}/{STORAGE_LIMITS.MAX_CUISINE_TYPES})
                          </span>
                          <div className="flex flex-wrap gap-1.5">
                            {PRODUCT_TYPE_PRESETS.map((preset) => {
                              const active = suggestCuisinesDraft.some(
                                (c) => c.toLocaleLowerCase('tr') === preset.toLocaleLowerCase('tr')
                              );
                              return (
                                <button
                                  key={preset}
                                  type="button"
                                  disabled={submittingSuggestion}
                                  onClick={() => toggleSuggestCuisineTag(preset)}
                                  className={`min-h-[32px] px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors whitespace-nowrap ${
                                    active
                                      ? 'bg-emerald-700 text-white border-emerald-700'
                                      : 'bg-[var(--app-surface)] text-slate-700 dark:text-zinc-200 border-[var(--app-border)] hover:bg-[var(--app-surface-subtle)]'
                                  }`}
                                >
                                  {preset}
                                </button>
                              );
                            })}
                            {suggestCuisinesDraft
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
                                  onClick={() => toggleSuggestCuisineTag(custom)}
                                  className="min-h-[32px] inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium bg-emerald-700 text-white border border-emerald-700 whitespace-nowrap"
                                >
                                  <span>{custom}</span>
                                  <X className="w-3 h-3" />
                                </button>
                              ))}
                          </div>
                          <div className="flex gap-2">
                            <input
                              type="text"
                              maxLength={STORAGE_LIMITS.CUISINE_TYPE_MAX}
                              value={suggestCustomCuisine}
                              onChange={(e) => setSuggestCustomCuisine(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  handleAddSuggestCustomCuisine();
                                }
                              }}
                              placeholder="Özel ürün ekle..."
                              className="flex-1 min-w-0 min-h-[36px] px-3 py-1 rounded-xl border border-[var(--app-border-strong)] bg-[var(--app-surface)] text-xs text-slate-900 dark:text-zinc-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-emerald-600"
                            />
                            <button
                              type="button"
                              onClick={handleAddSuggestCustomCuisine}
                              disabled={
                                !suggestCustomCuisine.trim() ||
                                suggestCuisinesDraft.length >= STORAGE_LIMITS.MAX_CUISINE_TYPES
                              }
                              className="min-h-[36px] inline-flex items-center gap-1 px-3 rounded-xl border border-[var(--app-border)] bg-[var(--app-surface)] text-xs font-semibold text-slate-700 dark:text-zinc-200 hover:bg-[var(--app-surface-subtle)] disabled:opacity-40"
                            >
                              <Plus className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400" />
                              <span>Ekle</span>
                            </button>
                          </div>
                        </div>
                      )}

                      <div className="space-y-1">
                        <label
                          htmlFor="suggest-edit-note"
                          className="block text-[11px] font-semibold text-slate-600 dark:text-zinc-300"
                        >
                          Kısa Not (Opsiyonel)
                        </label>
                        <input
                          id="suggest-edit-note"
                          type="text"
                          maxLength={300}
                          value={suggestNoteDraft}
                          onChange={(e) => setSuggestNoteDraft(e.target.value)}
                          placeholder="Örn: Menüde artık sadece pide ve lahmacun var"
                          className="w-full min-h-[36px] px-3 py-1 rounded-xl border border-[var(--app-border-strong)] bg-[var(--app-surface)] text-xs text-slate-900 dark:text-zinc-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-emerald-600"
                        />
                      </div>

                      {suggestionError && (
                        <p className="text-[11px] font-medium text-rose-700 dark:text-rose-300">
                          {suggestionError}
                        </p>
                      )}

                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          disabled={submittingSuggestion}
                          onClick={() => {
                            setSuggestOpen(false);
                            setSuggestionError(null);
                          }}
                          className="min-h-[36px] px-3 rounded-xl border border-[var(--app-border)] bg-[var(--app-surface)] text-xs font-medium text-slate-600 dark:text-zinc-300 cursor-pointer"
                        >
                          İptal
                        </button>
                        <button
                          type="button"
                          disabled={submittingSuggestion}
                          onClick={() => void handleSubmitSuggestion()}
                          className="min-h-[36px] px-3.5 rounded-xl bg-amber-600 text-white text-xs font-semibold hover:bg-amber-700 disabled:opacity-50 inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          {submittingSuggestion ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Send className="w-3.5 h-3.5" />
                          )}
                          <span>Öneriyi Gönder</span>
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <div className="rounded-xl bg-[var(--app-surface-soft)] border border-[var(--app-border)] p-3.5 space-y-3">
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="block text-xs font-semibold text-slate-700 dark:text-zinc-200">Mekân Türü</span>
                      {!canEditCategory && (
                        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 dark:text-zinc-400">
                          <Lock className="w-3 h-3" />
                          <span>Yalnızca kaydı oluşturan veya admin düzenleyebilir</span>
                        </span>
                      )}
                    </div>
                    {canEditCategory ? (
                      <>
                        <div className="flex flex-wrap gap-1.5">
                          {BUILT_IN_CATEGORY_KEYS.map((cat) => (
                            <button
                              key={cat}
                              type="button"
                              onClick={() => setCategoryDraft(cat)}
                              className={`min-h-[34px] px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors whitespace-nowrap ${
                                getCategoryLabel(categoryDraft) === getCategoryLabel(cat)
                                  ? 'bg-slate-900 dark:bg-emerald-700 text-white border-slate-900 dark:border-emerald-700'
                                  : 'bg-[var(--app-surface)] text-slate-700 dark:text-zinc-200 border-[var(--app-border)] hover:bg-[var(--app-surface-subtle)]'
                              }`}
                            >
                              {getCategoryLabel(cat)}
                            </button>
                          ))}
                          {!BUILT_IN_CATEGORY_KEYS.some(
                            (k) =>
                              k.toLocaleLowerCase('tr') === categoryDraft.toLocaleLowerCase('tr') ||
                              getCategoryLabel(k).toLocaleLowerCase('tr') ===
                                getCategoryLabel(categoryDraft).toLocaleLowerCase('tr')
                          ) && (
                            <button
                              type="button"
                              onClick={() => setCategoryDraft(categoryDraft)}
                              className="min-h-[34px] px-2.5 py-1 rounded-lg text-xs font-medium border bg-slate-900 dark:bg-emerald-700 text-white border-slate-900 dark:border-emerald-700 whitespace-nowrap"
                            >
                              {getCategoryLabel(categoryDraft)}
                            </button>
                          )}
                        </div>
                        <div className="flex gap-2 pt-1">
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
                            placeholder="Yeni mekân türü ekle..."
                            className="flex-1 min-w-0 min-h-[38px] px-3 py-1 rounded-xl border border-[var(--app-border-strong)] bg-[var(--app-surface)] text-sm sm:text-xs text-slate-900 dark:text-zinc-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-emerald-600"
                          />
                          <button
                            type="button"
                            onClick={handleAddCustomCategory}
                            disabled={!customCategoryInput.trim()}
                            className="min-h-[38px] inline-flex items-center gap-1 px-3 rounded-xl border border-[var(--app-border)] bg-[var(--app-surface)] text-xs font-semibold text-slate-700 dark:text-zinc-200 hover:bg-[var(--app-surface-subtle)] disabled:opacity-40"
                          >
                            <Plus className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400" />
                            <span>Ekle</span>
                          </button>
                        </div>
                      </>
                    ) : (
                      <div className="min-h-[34px] inline-flex items-center px-2.5 py-1 rounded-lg text-xs font-medium bg-[var(--app-surface)] text-slate-600 dark:text-zinc-300 border border-[var(--app-border)] opacity-85">
                        {getCategoryLabel(place.category)}
                      </div>
                    )}
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <label
                        htmlFor="detail-location-area"
                        className="block text-xs font-semibold text-slate-700 dark:text-zinc-200"
                      >
                        Bölge / Semt / İlçe
                      </label>
                      {!canEditLocationArea && (
                        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 dark:text-zinc-400">
                          <Lock className="w-3 h-3" />
                          <span>Kilitli</span>
                        </span>
                      )}
                    </div>
                    <input
                      id="detail-location-area"
                      type="text"
                      disabled={!canEditLocationArea}
                      maxLength={STORAGE_LIMITS.LOCATION_AREA_MAX}
                      value={canEditLocationArea ? locationDraft : place.locationArea || ''}
                      onChange={(e) => setLocationDraft(e.target.value)}
                      placeholder="Örn: Buca, İzmir veya Kemeraltı"
                      className="w-full min-h-[40px] px-3 py-1.5 rounded-xl border border-[var(--app-border-strong)] bg-[var(--app-surface)] text-base sm:text-xs text-slate-900 dark:text-zinc-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-emerald-600 disabled:opacity-65 disabled:cursor-not-allowed"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="block text-xs font-semibold text-slate-700 dark:text-zinc-200">
                        Ürün Çeşidi (Birden fazla seçilebilir · {selectedCuisines.length}/
                        {STORAGE_LIMITS.MAX_CUISINE_TYPES})
                      </span>
                      {!canEditCuisines && (
                        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 dark:text-zinc-400">
                          <Lock className="w-3 h-3" />
                          <span>Kilitli</span>
                        </span>
                      )}
                    </div>
                    {canEditCuisines ? (
                      <>
                        <div className="flex flex-wrap gap-1.5">
                          {PRODUCT_TYPE_PRESETS.map((preset) => {
                            const active = selectedCuisines.some(
                              (c) => c.toLocaleLowerCase('tr') === preset.toLocaleLowerCase('tr')
                            );
                            return (
                              <button
                                key={preset}
                                type="button"
                                disabled={savingMeta}
                                onClick={() => toggleCuisineTag(preset)}
                                className={`min-h-[34px] px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors whitespace-nowrap ${
                                  active
                                    ? 'bg-emerald-700 text-white border-emerald-700'
                                    : 'bg-[var(--app-surface)] text-slate-700 dark:text-zinc-200 border-[var(--app-border)] hover:bg-[var(--app-surface-subtle)]'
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
                                className="min-h-[34px] inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium bg-emerald-700 text-white border border-emerald-700 whitespace-nowrap"
                              >
                                <span>{custom}</span>
                                <X className="w-3 h-3" />
                              </button>
                            ))}
                        </div>

                        <div className="flex gap-2">
                          <input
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
                            placeholder="Özel ürün ekle..."
                            className="flex-1 min-w-0 min-h-[40px] px-3 py-1.5 rounded-xl border border-[var(--app-border-strong)] bg-[var(--app-surface)] text-base sm:text-xs text-slate-900 dark:text-zinc-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-emerald-600"
                          />
                          <button
                            type="button"
                            onClick={handleAddCustomCuisine}
                            disabled={
                              !customCuisineInput.trim() ||
                              selectedCuisines.length >= STORAGE_LIMITS.MAX_CUISINE_TYPES
                            }
                            className="min-h-[40px] inline-flex items-center gap-1 px-3 rounded-xl border border-[var(--app-border)] bg-[var(--app-surface)] text-xs font-semibold text-slate-700 dark:text-zinc-200 hover:bg-[var(--app-surface-subtle)] disabled:opacity-40"
                          >
                            <Plus className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400" />
                            <span>Ekle</span>
                          </button>
                        </div>
                      </>
                    ) : (
                      <div className="flex flex-wrap gap-1.5">
                        {place.cuisineTypes.length > 0 ? (
                          place.cuisineTypes.map((tag) => (
                            <span
                              key={tag}
                              className="min-h-[32px] inline-flex items-center px-2.5 py-1 rounded-lg text-xs font-medium bg-[var(--app-surface)] text-slate-600 dark:text-zinc-300 border border-[var(--app-border)] opacity-85"
                            >
                              {tag}
                            </span>
                          ))
                        ) : (
                          <span className="text-xs text-slate-500 dark:text-zinc-400">Belirtilmedi</span>
                        )}
                      </div>
                    )}
                  </div>

                  <div className="flex justify-end gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => {
                        setEditingMeta(false);
                        setSelectedCuisines(place.cuisineTypes || []);
                        setLocationDraft(place.locationArea || '');
                        setCategoryDraft(place.category);
                        setCustomCuisineInput('');
                        setCustomCategoryInput('');
                      }}
                      className="min-h-[40px] px-3 rounded-xl border border-[var(--app-border)] bg-[var(--app-surface)] text-xs font-medium text-slate-600 dark:text-zinc-300"
                    >
                      İptal
                    </button>
                    <button
                      type="button"
                      disabled={savingMeta}
                      onClick={() => void handleSaveMeta()}
                      className="min-h-[40px] px-4 rounded-xl bg-emerald-700 text-white text-xs font-semibold hover:bg-emerald-800 disabled:opacity-50 inline-flex items-center gap-1.5"
                    >
                      {savingMeta && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      <span>Değişiklikleri Kaydet</span>
                    </button>
                  </div>
                </div>
              )}

              {isAdmin && (
                <div className="rounded-xl bg-emerald-50/70 dark:bg-emerald-950/25 border border-emerald-200 dark:border-emerald-500/30 p-3 space-y-3">
                  {adminPlaceSuggestions.length > 0 && (
                    <div className="rounded-xl bg-amber-50/90 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/30 p-2.5 space-y-2">
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-900 dark:text-amber-200">
                        <Clock className="w-3.5 h-3.5 shrink-0" />
                        <span>Bekleyen Düzenleme Önerileri ({adminPlaceSuggestions.length})</span>
                      </div>
                      <div className="space-y-2">
                        {adminPlaceSuggestions.map((sug) => {
                          const busySug = actingSuggestionId === sug.id;
                          return (
                            <div
                              key={sug.id}
                              className="rounded-lg bg-[var(--app-surface)] border border-[var(--app-border)] p-2.5 space-y-1.5 text-xs"
                            >
                              <p className="text-[11px] text-slate-500 dark:text-zinc-400">
                                Öneren:{' '}
                                <span className="font-semibold text-slate-800 dark:text-zinc-200">
                                  {sug.requesterName}
                                </span>
                              </p>
                              {sug.suggestedCategory && (
                                <div className="flex flex-wrap items-center gap-1">
                                  <span className="font-semibold text-slate-600 dark:text-zinc-300">Mekân Türü:</span>
                                  <span className="text-slate-500 line-through">{getCategoryLabel(sug.currentCategory)}</span>
                                  <ArrowRight className="w-3 h-3 text-emerald-700 dark:text-emerald-400" />
                                  <span className="font-semibold text-emerald-800 dark:text-emerald-300">
                                    {getCategoryLabel(sug.suggestedCategory)}
                                  </span>
                                </div>
                              )}
                              {sug.suggestedCuisineTypes !== null && (
                                <div className="flex flex-wrap items-center gap-1">
                                  <span className="font-semibold text-slate-600 dark:text-zinc-300">Ürün Çeşidi:</span>
                                  <span className="text-slate-500 line-through">
                                    {sug.currentCuisineTypes.length > 0 ? sug.currentCuisineTypes.join(', ') : 'Belirtilmedi'}
                                  </span>
                                  <ArrowRight className="w-3 h-3 text-emerald-700 dark:text-emerald-400" />
                                  <span className="font-semibold text-emerald-800 dark:text-emerald-300">
                                    {sug.suggestedCuisineTypes.length > 0 ? sug.suggestedCuisineTypes.join(', ') : 'Temizle'}
                                  </span>
                                </div>
                              )}
                              {sug.note && (
                                <p className="text-[11px] text-slate-600 dark:text-zinc-300 italic">“{sug.note}”</p>
                              )}
                              <div className="flex justify-end gap-1.5 pt-0.5">
                                <button
                                  type="button"
                                  disabled={Boolean(actingSuggestionId)}
                                  onClick={() => void handleAdminSuggestionDecision(sug, 'reject')}
                                  className="min-h-[30px] px-2.5 rounded-lg border border-[var(--app-border)] text-[11px] font-semibold text-slate-600 dark:text-zinc-300 hover:bg-rose-50 hover:text-rose-700 disabled:opacity-50 cursor-pointer"
                                >
                                  Reddet
                                </button>
                                <button
                                  type="button"
                                  disabled={Boolean(actingSuggestionId)}
                                  onClick={() => void handleAdminSuggestionDecision(sug, 'approve')}
                                  className="min-h-[30px] inline-flex items-center gap-1 px-2.5 rounded-lg bg-emerald-700 text-white text-[11px] font-semibold hover:bg-emerald-800 disabled:opacity-50 cursor-pointer"
                                >
                                  {busySug && <Loader2 className="w-3 h-3 animate-spin" />}
                                  <span>Onayla</span>
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-900 dark:text-emerald-200">
                      <ShieldCheck className="w-4 h-4 text-emerald-700 dark:text-emerald-400 shrink-0" />
                      <span>Yönetici Araçları</span>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setMergingPlaceOpen(false);
                          setConfirmClearFavoritesOpen(false);
                          setMergeError(null);
                          setAdminPlaceError(null);
                          setClearFavoritesError(null);
                          setEditingAdminPlace((prev) => !prev);
                        }}
                        className={`min-h-[34px] inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs font-semibold transition-colors ${
                          editingAdminPlace
                            ? 'bg-emerald-700 text-white border-emerald-700'
                            : 'bg-[var(--app-surface)] border-emerald-300 dark:border-emerald-500/40 text-emerald-800 dark:text-emerald-200 hover:bg-emerald-100/70 dark:hover:bg-emerald-500/20'
                        }`}
                      >
                        <Pencil className="w-3.5 h-3.5 shrink-0" />
                        <span>{editingAdminPlace ? 'Formu Kapat' : 'Kaydı Düzenle'}</span>
                      </button>
                      {allPlaces.some((p) => p.id !== place.id) && (
                        <button
                          type="button"
                          onClick={() => {
                            setEditingAdminPlace(false);
                            setConfirmClearFavoritesOpen(false);
                            setAdminPlaceError(null);
                            setMergeError(null);
                            setClearFavoritesError(null);
                            setMergingPlaceOpen((prev) => !prev);
                          }}
                          className={`min-h-[34px] inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs font-semibold transition-colors ${
                            mergingPlaceOpen
                              ? 'bg-slate-900 dark:bg-emerald-700 text-white border-slate-900 dark:border-emerald-700'
                              : 'bg-[var(--app-surface)] border-[var(--app-border-strong)] text-slate-700 dark:text-zinc-200 hover:bg-[var(--app-surface-subtle)]'
                          }`}
                        >
                          <GitMerge className="w-3.5 h-3.5 shrink-0" />
                          <span>{mergingPlaceOpen ? 'Kapat' : 'Çift Kaydı Birleştir'}</span>
                        </button>
                      )}
                      {!isUnreviewed && (place.favoriteCount ?? 0) > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            setEditingAdminPlace(false);
                            setMergingPlaceOpen(false);
                            setAdminPlaceError(null);
                            setMergeError(null);
                            setClearFavoritesError(null);
                            setConfirmClearFavoritesOpen((prev) => !prev);
                          }}
                          className={`min-h-[34px] inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs font-semibold transition-colors ${
                            confirmClearFavoritesOpen
                              ? 'bg-rose-600 text-white border-rose-600'
                              : 'bg-[var(--app-surface)] border-rose-300 dark:border-rose-500/40 text-rose-700 dark:text-rose-200 hover:bg-rose-50 dark:hover:bg-rose-500/15'
                          }`}
                        >
                          <HeartOff className="w-3.5 h-3.5 shrink-0" />
                          <span>Favoriyi Kaldır ({place.favoriteCount})</span>
                        </button>
                      )}
                    </div>
                  </div>

                  {editingAdminPlace && (
                    <form onSubmit={(e) => void handleSaveAdminPlace(e)} className="space-y-3 pt-1 border-t border-emerald-200/80 dark:border-emerald-500/25">
                      <div className="space-y-1">
                        <label
                          htmlFor="admin-place-name"
                          className="block text-xs font-semibold text-slate-700 dark:text-zinc-200"
                        >
                          Mekân İşletme Adı (Title Case)
                        </label>
                        <input
                          id="admin-place-name"
                          type="text"
                          required
                          maxLength={STORAGE_LIMITS.NAME_MAX}
                          value={adminNameDraft}
                          onChange={(e) => setAdminNameDraft(e.target.value)}
                          onBlur={() =>
                            setAdminNameDraft((prev) =>
                              prev.trim() ? toTurkishTitleCase(prev) : prev
                            )
                          }
                          className="w-full min-h-[40px] px-3 py-1.5 rounded-xl border border-[var(--app-border-strong)] bg-[var(--app-surface)] text-sm text-slate-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-emerald-600"
                        />
                      </div>

                      <div className="space-y-1.5">
                        <span className="block text-xs font-semibold text-slate-700 dark:text-zinc-200">
                          Mekân Türü
                        </span>
                        <div className="flex flex-wrap gap-1.5">
                          {BUILT_IN_CATEGORY_KEYS.map((cat) => (
                            <button
                              key={cat}
                              type="button"
                              onClick={() => setAdminCategoryDraft(cat)}
                              className={`min-h-[32px] px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors whitespace-nowrap ${
                                getCategoryLabel(adminCategoryDraft) === getCategoryLabel(cat)
                                  ? 'bg-slate-900 dark:bg-emerald-700 text-white border-slate-900 dark:border-emerald-700'
                                  : 'bg-[var(--app-surface)] text-slate-700 dark:text-zinc-200 border-[var(--app-border)] hover:bg-[var(--app-surface-subtle)]'
                              }`}
                            >
                              {getCategoryLabel(cat)}
                            </button>
                          ))}
                        </div>
                        <input
                          type="text"
                          maxLength={STORAGE_LIMITS.CATEGORY_MAX}
                          value={adminCustomCategory}
                          onChange={(e) => setAdminCustomCategory(e.target.value)}
                          placeholder="Veya özel mekân türü yazın..."
                          className="w-full min-h-[36px] px-3 py-1 rounded-xl border border-[var(--app-border-strong)] bg-[var(--app-surface)] text-xs text-slate-900 dark:text-zinc-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-emerald-600"
                        />
                      </div>

                      <div className="space-y-1">
                        <label
                          htmlFor="admin-place-area"
                          className="block text-xs font-semibold text-slate-700 dark:text-zinc-200"
                        >
                          Bölge / Semt / İlçe
                        </label>
                        <input
                          id="admin-place-area"
                          type="text"
                          maxLength={STORAGE_LIMITS.LOCATION_AREA_MAX}
                          value={adminLocationDraft}
                          onChange={(e) => setAdminLocationDraft(e.target.value)}
                          placeholder="Örn: Bostanlı, Karşıyaka, İzmir"
                          className="w-full min-h-[38px] px-3 py-1.5 rounded-xl border border-[var(--app-border-strong)] bg-[var(--app-surface)] text-xs text-slate-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-emerald-600"
                        />
                      </div>

                      <div className="space-y-1.5">
                        <span className="block text-xs font-semibold text-slate-700 dark:text-zinc-200">
                          Ürün Çeşidi ({adminCuisinesDraft.length}/{STORAGE_LIMITS.MAX_CUISINE_TYPES})
                        </span>
                        <div className="flex flex-wrap gap-1.5">
                          {PRODUCT_TYPE_PRESETS.map((preset) => {
                            const active = adminCuisinesDraft.some(
                              (c) => c.toLocaleLowerCase('tr') === preset.toLocaleLowerCase('tr')
                            );
                            return (
                              <button
                                key={preset}
                                type="button"
                                onClick={() => toggleAdminCuisineTag(preset)}
                                className={`min-h-[32px] px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors whitespace-nowrap ${
                                  active
                                    ? 'bg-emerald-700 text-white border-emerald-700'
                                    : 'bg-[var(--app-surface)] text-slate-700 dark:text-zinc-200 border-[var(--app-border)] hover:bg-[var(--app-surface-subtle)]'
                                }`}
                              >
                                {preset}
                              </button>
                            );
                          })}
                          {adminCuisinesDraft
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
                                onClick={() => toggleAdminCuisineTag(custom)}
                                className="min-h-[32px] inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium bg-emerald-700 text-white border border-emerald-700 whitespace-nowrap"
                              >
                                <span>{custom}</span>
                                <X className="w-3 h-3" />
                              </button>
                            ))}
                        </div>
                        <div className="flex gap-2">
                          <input
                            type="text"
                            maxLength={STORAGE_LIMITS.CUISINE_TYPE_MAX}
                            value={adminCustomCuisine}
                            onChange={(e) => setAdminCustomCuisine(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                handleAddAdminCustomCuisine();
                              }
                            }}
                            placeholder="Özel ürün ekle..."
                            className="flex-1 min-w-0 min-h-[36px] px-3 py-1 rounded-xl border border-[var(--app-border-strong)] bg-[var(--app-surface)] text-xs text-slate-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-emerald-600"
                          />
                          <button
                            type="button"
                            onClick={handleAddAdminCustomCuisine}
                            disabled={
                              !adminCustomCuisine.trim() ||
                              adminCuisinesDraft.length >= STORAGE_LIMITS.MAX_CUISINE_TYPES
                            }
                            className="min-h-[36px] inline-flex items-center gap-1 px-3 rounded-xl border border-[var(--app-border)] bg-[var(--app-surface)] text-xs font-semibold text-slate-700 dark:text-zinc-200 disabled:opacity-40"
                          >
                            <Plus className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400" />
                            <span>Ekle</span>
                          </button>
                        </div>
                      </div>

                      <div className="space-y-1">
                        <label
                          htmlFor="admin-place-maps"
                          className="block text-xs font-semibold text-slate-700 dark:text-zinc-200"
                        >
                          Google Haritalar Linki
                        </label>
                        <input
                          id="admin-place-maps"
                          type="text"
                          maxLength={STORAGE_LIMITS.MAPS_URL_MAX}
                          value={adminMapsUrlDraft}
                          onChange={(e) => setAdminMapsUrlDraft(e.target.value)}
                          placeholder="https://maps.app.goo.gl/..."
                          className="w-full min-h-[38px] px-3 py-1.5 rounded-xl border border-[var(--app-border-strong)] bg-[var(--app-surface)] text-xs text-slate-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-emerald-600"
                        />
                      </div>

                      <div className="space-y-1">
                        <label
                          htmlFor="admin-place-coords"
                          className="block text-xs font-semibold text-slate-700 dark:text-zinc-200"
                        >
                          Harita Koordinatı (Enlem, Boylam — isteğe bağlı)
                        </label>
                        <div className="flex flex-wrap sm:flex-nowrap gap-1.5">
                          <input
                            id="admin-place-coords"
                            type="text"
                            value={adminCoordsDraft}
                            onChange={(e) => {
                              setAdminCoordsDraft(e.target.value);
                              setAdminCoordsHint(null);
                            }}
                            placeholder="Örn: 38.465934, 27.223154"
                            className="flex-1 min-w-0 min-h-[36px] px-3 py-1 rounded-xl border border-[var(--app-border-strong)] bg-[var(--app-surface)] font-mono text-xs text-slate-900 dark:text-zinc-100 placeholder:font-sans focus:outline-none focus:ring-2 focus:ring-emerald-600"
                          />
                          <button
                            type="button"
                            disabled={resolvingAdminCoords || savingAdminPlace || !adminMapsUrlDraft.trim()}
                            onClick={() => void handleRefreshAdminCoords()}
                            className="min-h-[36px] inline-flex items-center gap-1 px-2.5 py-1 rounded-xl border border-[var(--app-border)] bg-[var(--app-surface)] text-[11px] font-semibold text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-500/15 disabled:opacity-45 shrink-0"
                          >
                            {resolvingAdminCoords ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <RefreshCw className="w-3.5 h-3.5" />
                            )}
                            <span>Linkten Yenile</span>
                          </button>
                          {adminCoordsDraft.trim() && (
                            <button
                              type="button"
                              disabled={resolvingAdminCoords || savingAdminPlace}
                              onClick={() => {
                                setAdminCoordsDraft('');
                                setAdminCoordsHint('Kaydettiğinizde koordinat temizlenecektir.');
                              }}
                              className="min-h-[36px] px-2.5 py-1 rounded-xl border border-[var(--app-border)] bg-[var(--app-surface)] text-[11px] font-medium text-slate-600 dark:text-zinc-300 hover:bg-[var(--app-surface-subtle)] shrink-0"
                            >
                              Temizle
                            </button>
                          )}
                        </div>
                        {adminCoordsHint && (
                          <p className="text-[11px] text-amber-800 dark:text-amber-200 leading-relaxed">
                            {adminCoordsHint}
                          </p>
                        )}
                      </div>

                      <div className="space-y-1">
                        <label
                          htmlFor="admin-place-promo"
                          className="block text-xs font-semibold text-slate-700 dark:text-zinc-200"
                        >
                          Ana Sosyal Medya / Web Linki
                        </label>
                        <input
                          id="admin-place-promo"
                          type="text"
                          maxLength={STORAGE_LIMITS.PROMO_URL_MAX}
                          value={adminPromoUrlDraft}
                          onChange={(e) => setAdminPromoUrlDraft(e.target.value)}
                          placeholder="https://www.instagram.com/..."
                          className="w-full min-h-[38px] px-3 py-1.5 rounded-xl border border-[var(--app-border-strong)] bg-[var(--app-surface)] text-xs text-slate-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-emerald-600"
                        />
                      </div>

                      <div className="space-y-1">
                        <label
                          htmlFor="admin-place-phone"
                          className="block text-xs font-semibold text-slate-700 dark:text-zinc-200"
                        >
                          Telefon Numarası
                        </label>
                        <input
                          id="admin-place-phone"
                          type="tel"
                          inputMode="tel"
                          maxLength={STORAGE_LIMITS.PHONE_MAX}
                          value={adminPhoneDraft}
                          onChange={(e) => setAdminPhoneDraft(e.target.value)}
                          placeholder="Örn: 0212 555 00 00"
                          className="w-full min-h-[38px] px-3 py-1.5 rounded-xl border border-[var(--app-border-strong)] bg-[var(--app-surface)] text-xs text-slate-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-emerald-600 tabular-nums"
                        />
                      </div>

                      {adminPlaceError && (
                        <p role="alert" className="text-xs text-rose-600 dark:text-rose-400 font-medium break-words">
                          {adminPlaceError}
                        </p>
                      )}

                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          disabled={savingAdminPlace}
                          onClick={() => {
                            setEditingAdminPlace(false);
                            setAdminPlaceError(null);
                          }}
                          className="min-h-[38px] px-3 rounded-xl border border-[var(--app-border)] bg-[var(--app-surface)] text-xs font-medium text-slate-600 dark:text-zinc-300"
                        >
                          İptal
                        </button>
                        <button
                          type="submit"
                          disabled={savingAdminPlace}
                          className="min-h-[38px] px-4 rounded-xl bg-emerald-700 text-white text-xs font-semibold hover:bg-emerald-800 disabled:opacity-50 inline-flex items-center gap-1.5"
                        >
                          {savingAdminPlace && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                          <span>Admin Güncellemesini Kaydet</span>
                        </button>
                      </div>
                    </form>
                  )}

                  {mergingPlaceOpen && (
                    <div className="space-y-2.5 pt-1 border-t border-emerald-200/80 dark:border-emerald-500/25">
                      <p className="text-xs text-slate-700 dark:text-zinc-200 leading-relaxed">
                        <span className="font-semibold">{place.name}</span> kaydındaki tüm yorumlar, beğeniler ve favoriler seçeceğiniz ana mekâna aktarılır ve bu mükerrer kart silinir.
                      </p>
                      <input
                        type="text"
                        value={mergeSearchQuery}
                        onChange={(e) => setMergeSearchQuery(e.target.value)}
                        placeholder="Birleştirilecek ana mekânı ara..."
                        className="w-full min-h-[38px] px-3 py-1.5 rounded-xl border border-[var(--app-border-strong)] bg-[var(--app-surface)] text-xs text-slate-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-emerald-600"
                      />
                      <div className="max-h-48 overflow-y-auto space-y-1.5 pr-0.5">
                        {mergeCandidatePlaces.length === 0 ? (
                          <p className="text-xs text-slate-500 dark:text-zinc-400 py-2 text-center">
                            Eşleşen hedef mekân bulunamadı.
                          </p>
                        ) : (
                          mergeCandidatePlaces.map((candidate) => {
                            const selected = selectedMergeTargetId === candidate.id;
                            return (
                              <button
                                key={candidate.id}
                                type="button"
                                onClick={() => {
                                  setSelectedMergeTargetId(candidate.id);
                                  setMergeError(null);
                                }}
                                className={`w-full text-left px-3 py-2 rounded-xl border transition-colors flex items-center justify-between gap-2 ${
                                  selected
                                    ? 'bg-emerald-700 text-white border-emerald-700'
                                    : 'bg-[var(--app-surface)] border-[var(--app-border)] text-slate-800 dark:text-zinc-100 hover:bg-[var(--app-surface-subtle)]'
                                }`}
                              >
                                <div className="min-w-0">
                                  <p className="text-xs font-semibold truncate">{candidate.name}</p>
                                  <p
                                    className={`text-[11px] truncate ${
                                      selected ? 'text-emerald-100' : 'text-slate-500 dark:text-zinc-400'
                                    }`}
                                  >
                                    {getCategoryLabel(candidate.category)}
                                    {candidate.locationArea ? ` · ${candidate.locationArea}` : ''}
                                    {` · ${candidate.reviewCount} yorum`}
                                  </p>
                                </div>
                                {selected && <Check className="w-4 h-4 shrink-0" />}
                              </button>
                            );
                          })
                        )}
                      </div>
                      {mergeError && (
                        <p role="alert" className="text-xs text-rose-600 dark:text-rose-400 font-medium break-words">
                          {mergeError}
                        </p>
                      )}
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          disabled={mergingPlace}
                          onClick={() => {
                            setMergingPlaceOpen(false);
                            setSelectedMergeTargetId('');
                            setMergeError(null);
                          }}
                          className="min-h-[38px] px-3 rounded-xl border border-[var(--app-border)] bg-[var(--app-surface)] text-xs font-medium text-slate-600 dark:text-zinc-300"
                        >
                          Vazgeç
                        </button>
                        <button
                          type="button"
                          disabled={!selectedMergeTargetId || mergingPlace}
                          onClick={() => void handleConfirmMergePlace()}
                          className="min-h-[38px] px-4 rounded-xl bg-amber-600 text-white text-xs font-semibold hover:bg-amber-700 disabled:opacity-50 inline-flex items-center gap-1.5"
                        >
                          {mergingPlace && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                          <span>Birleştirmeyi Onayla</span>
                        </button>
                      </div>
                    </div>
                  )}

                  {confirmClearFavoritesOpen && !isUnreviewed && (place.favoriteCount ?? 0) > 0 && (
                    <div className="space-y-2.5 pt-2 border-t border-emerald-200/80 dark:border-emerald-500/25">
                      <p className="text-xs text-slate-700 dark:text-zinc-200 leading-relaxed">
                        <span className="font-semibold">{place.name}</span> kaydında görünen{' '}
                        <span className="font-semibold">{place.favoriteCount}</span> adet favori işareti
                        tüm kullanıcılardan (varsa eski/sahipsiz kayıtlar dahil) kalıcı olarak kaldırılsın mı?
                      </p>
                      {clearFavoritesError && (
                        <p role="alert" className="text-xs text-rose-600 dark:text-rose-400 font-medium break-words">
                          {clearFavoritesError}
                        </p>
                      )}
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          disabled={clearingFavorites}
                          onClick={() => {
                            setConfirmClearFavoritesOpen(false);
                            setClearFavoritesError(null);
                          }}
                          className="min-h-[36px] px-3 rounded-xl border border-[var(--app-border)] bg-[var(--app-surface)] text-xs font-medium text-slate-600 dark:text-zinc-300"
                        >
                          Vazgeç
                        </button>
                        <button
                          type="button"
                          disabled={clearingFavorites}
                          onClick={() => void handleConfirmClearFavorites()}
                          className="min-h-[36px] px-3.5 rounded-xl bg-rose-600 text-white text-xs font-semibold hover:bg-rose-700 disabled:opacity-50 inline-flex items-center gap-1.5"
                        >
                          {clearingFavorites && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                          <span>Favorileri Kaldır</span>
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
              {canManagePlace && (
                <div className="pt-2 border-t border-[var(--app-border)] flex justify-end">
                  <button
                    type="button"
                    onClick={() => {
                      setDeletePlaceError(null);
                      setConfirmDeletePlaceOpen(true);
                    }}
                    className="min-h-[44px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-500/15 transition-colors"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Mekanı Listeden Sil</span>
                  </button>
                </div>
              )}
            </div>
            )}

            {detailTab === 'overview' && (
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2 min-w-0">
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
                    Yorumlar ({place.reviewCount})
                  </h3>
                  {!isUnreviewed && actor && onToggleFavorite && (
                    <button
                      type="button"
                      aria-pressed={isFavorited}
                      onClick={() => void onToggleFavorite(place)}
                      className={`min-h-[34px] inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl border text-xs font-semibold transition-colors active:scale-95 cursor-pointer ${
                        isFavorited
                          ? 'bg-rose-500/12 dark:bg-rose-500/20 border-rose-300/90 dark:border-rose-400/50 text-rose-700 dark:text-rose-200 hover:bg-rose-500/20 dark:hover:bg-rose-500/30'
                          : 'bg-[var(--app-surface)] border-[var(--app-border)] text-slate-700 dark:text-zinc-200 hover:border-rose-300 hover:text-rose-600 dark:hover:text-rose-300'
                      }`}
                    >
                      <Heart
                        className={`w-3.5 h-3.5 shrink-0 transition-transform duration-150 ${
                          isFavorited ? 'fill-rose-500 text-rose-500 scale-110' : ''
                        }`}
                      />
                      <span>{isFavorited ? 'Favorimde' : 'Favoriye Ekle'}</span>
                    </button>
                  )}
                  {!isUnreviewed && actor && isMyVisited && onIncrementVisit && (() => {
                    const visitCount = Math.max(1, visitEntry?.count ?? 1);
                    const nowForCooldown = cooldownNowMs ?? Date.now();
                    const remainingMs =
                      visitEntry && visitEntry.lastVisitedAt > 0
                        ? Math.max(0, visitEntry.lastVisitedAt + VISIT_COOLDOWN_MS - nowForCooldown)
                        : 0;
                    const isOnCooldown = remainingMs > 0;
                    const cooldownLabel = isOnCooldown ? formatVisitCooldownRemaining(remainingMs) : '';
                    return (
                      <button
                        type="button"
                        onClick={() => void onIncrementVisit(place)}
                        title={
                          isOnCooldown
                            ? `${visitCount} kez gidildi · ${cooldownLabel} sonra tekrar artırılabilir`
                            : `${visitCount} kez gidildi · +1 eklemek için dokunun`
                        }
                        aria-label={
                          isOnCooldown
                            ? `${place.name} gidilme sayısı ${visitCount}. ${cooldownLabel} sonra tekrar artırılabilir.`
                            : `${place.name} gidilme sayısını artır (şu an ${visitCount})`
                        }
                        aria-disabled={isOnCooldown}
                        className={`min-h-[34px] inline-flex items-center gap-1 px-2.5 py-1 rounded-xl border text-xs font-semibold tabular-nums transition-colors cursor-pointer ${
                          isOnCooldown
                            ? 'bg-sky-500/5 dark:bg-sky-500/10 border-sky-300/45 dark:border-sky-400/25 text-sky-700/65 dark:text-sky-300/65'
                            : 'bg-sky-500/10 dark:bg-sky-500/15 border-sky-300/80 dark:border-sky-400/40 text-sky-700 dark:text-sky-200 hover:bg-sky-500/20 active:scale-95'
                        }`}
                      >
                        <span className="font-mono">{visitCount}×</span>
                        <span>gidildi</span>
                        {!isOnCooldown && <Plus className="w-3.5 h-3.5 shrink-0" />}
                      </button>
                    );
                  })()}
                  {!isUnreviewed && (place.favoriteCount ?? 0) > 0 && (
                    isAdmin ? (
                      <button
                        type="button"
                        onClick={() => {
                          setDetailTab('manage');
                          setEditingAdminPlace(false);
                          setMergingPlaceOpen(false);
                          setClearFavoritesError(null);
                          setConfirmClearFavoritesOpen(true);
                        }}
                        title={`Toplam ${place.favoriteCount} kullanıcı bu mekânı favorilerine ekledi. Yönetici olarak kaldırmak için tıklayın.`}
                        className="min-h-[28px] inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-rose-500/10 dark:bg-rose-500/20 border border-rose-200/80 dark:border-rose-400/35 text-rose-700 dark:text-rose-200 text-xs font-semibold tabular-nums hover:bg-rose-500/20 transition-colors cursor-pointer"
                      >
                        <Heart className="w-3 h-3 fill-rose-500 text-rose-500 shrink-0" />
                        <span>{place.favoriteCount} favori</span>
                      </button>
                    ) : (
                      <span
                        title={`Toplam ${place.favoriteCount} kullanıcı bu mekânı favorilerine ekledi.`}
                        className="min-h-[28px] inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-rose-500/10 dark:bg-rose-500/20 border border-rose-200/80 dark:border-rose-400/35 text-rose-700 dark:text-rose-200 text-xs font-semibold tabular-nums"
                      >
                        <Heart className="w-3 h-3 fill-rose-500 text-rose-500 shrink-0" />
                        <span>{place.favoriteCount} favori</span>
                      </span>
                    )
                  )}
                </div>
                {canAddReview ? (
                  <button
                    type="button"
                    onClick={() => {
                      if (showReviewForm) {
                        setShowReviewForm(false);
                      } else {
                        openReviewForm(true);
                      }
                    }}
                    className="min-h-[40px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-700 text-white text-xs font-semibold hover:bg-emerald-800 shadow-xs transition-colors"
                  >
                    <MessageSquarePlus className="w-4 h-4 shrink-0" />
                    <span>{showReviewForm ? 'Gizle' : 'Yorum / Foto Ekle'}</span>
                  </button>
                ) : (
                  onRequestSignIn && (
                    <button
                      type="button"
                      onClick={onRequestSignIn}
                      className="min-h-[40px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-700 text-white text-xs font-semibold hover:bg-emerald-800 shadow-xs transition-colors"
                    >
                      <Users className="w-4 h-4 shrink-0" />
                      <span>{unverifiedEmail ? 'Yorum için Doğrula' : 'Yorum için Giriş Yap'}</span>
                    </button>
                  )
                )}
              </div>

              {!isUnreviewed && showReviewForm && renderReviewFormPanel()}

              {loadingReviews ? (
                <div className="py-6 flex justify-center text-slate-400 dark:text-zinc-400">
                  <Loader2 className="w-5 h-5 animate-spin" />
                </div>
              ) : reviews.length === 0 ? (
                <p className="text-sm text-slate-500 dark:text-zinc-400 py-4 text-center">Henüz yorum yok.</p>
              ) : (
                <div className="divide-y divide-[var(--app-border)]">
                  {reviews.map((rev) => {
                    const isOwnReview = actor
                      ? rev.ownerId === actor.uid
                      : isLocalDeviceRecord(rev.ownerId);
                    const canModerateReview = isOwnReview || isAdmin;
                    const isEditingThis = editingReviewId === rev.id;

                    if (isEditingThis && canModerateReview) {
                      return (
                        <form
                          key={rev.id}
                          onSubmit={(e) => void handleSaveReviewEdit(e, rev)}
                          className="py-3 first:pt-0 space-y-3"
                        >
                          <div className="rounded-2xl bg-[var(--app-surface-soft)] border border-[var(--app-border)] p-3.5 space-y-3">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-xs font-semibold text-slate-800 dark:text-zinc-100">
                                {isOwnReview ? 'Yorumunuzu Düzenleyin' : 'Yorumu Düzenle (Admin)'}
                              </span>
                              <button
                                type="button"
                                onClick={() => setEditingReviewId(null)}
                                className="text-xs font-medium text-slate-500 dark:text-zinc-400 hover:text-slate-800 dark:hover:text-zinc-200"
                              >
                                Vazgeç
                              </button>
                            </div>
                            <div className="space-y-2">
                              <div
                                role="tablist"
                                aria-label="Düzenlenen yorum puanlama türü"
                                className="grid grid-cols-2 gap-1.5 p-1 bg-[var(--app-surface-subtle)] rounded-xl"
                              >
                                <button
                                  type="button"
                                  role="tab"
                                  aria-selected={editReviewRatingTab === 'venue'}
                                  onClick={() => setEditReviewRatingTab('venue')}
                                  className={`min-h-[36px] inline-flex items-center justify-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                                    editReviewRatingTab === 'venue'
                                      ? 'bg-[var(--app-surface)] text-slate-900 dark:text-zinc-100 shadow-xs'
                                      : 'text-slate-600 dark:text-zinc-300 hover:text-slate-900 dark:hover:text-zinc-100'
                                  }`}
                                >
                                  <Star className="w-3.5 h-3.5 fill-amber-500 text-amber-500 shrink-0" />
                                  <span>Lokanta · {editReviewRating}/5</span>
                                </button>
                                <button
                                  type="button"
                                  role="tab"
                                  aria-selected={editReviewRatingTab === 'price'}
                                  onClick={() => setEditReviewRatingTab('price')}
                                  className={`min-h-[36px] inline-flex items-center justify-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                                    editReviewRatingTab === 'price'
                                      ? 'bg-[var(--app-surface)] text-slate-900 dark:text-zinc-100 shadow-xs'
                                      : 'text-slate-600 dark:text-zinc-300 hover:text-slate-900 dark:hover:text-zinc-100'
                                  }`}
                                >
                                  <BadgeTurkishLira className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400 shrink-0" />
                                  <span>
                                    Fiyat {editReviewPriceRating ? `· ${editReviewPriceRating}/5` : ''}
                                  </span>
                                </button>
                              </div>
                              {editReviewRatingTab === 'venue' ? (
                                <StarRatingInput value={editReviewRating} onChange={setEditReviewRating} />
                              ) : (
                                <PriceRatingInput
                                  value={editReviewPriceRating}
                                  onChange={setEditReviewPriceRating}
                                />
                              )}
                            </div>
                            <div className="space-y-1">
                              <textarea
                                required
                                rows={3}
                                maxLength={STORAGE_LIMITS.COMMENT_MAX}
                                value={editReviewComment}
                                onChange={(e) => setEditReviewComment(e.target.value)}
                                placeholder="Yorumunuzu ve varsa tıklanabilir linkleri yazın..."
                                className="w-full px-3 py-2 rounded-xl border border-[var(--app-border-strong)] bg-[var(--app-surface)] text-base sm:text-sm text-slate-900 dark:text-zinc-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-emerald-600"
                              />
                              <p className="text-[11px] text-slate-500 dark:text-zinc-400">
                                Metin içerisine yazdığınız linkler otomatik olarak tıklanabilir olur.
                              </p>
                            </div>
                            <PhotoUploader
                              photos={editReviewPhotos}
                              onChange={setEditReviewPhotos}
                              onProcessingChange={setUploadingEditPhoto}
                              enableGlobalPaste={!editingCoverPhoto}
                            />
                            <ReceiptUploader
                              receiptImage={editReviewReceiptImage}
                              receiptNote={editReviewReceiptNote}
                              onImageChange={setEditReviewReceiptImage}
                              onNoteChange={setEditReviewReceiptNote}
                              onProcessingChange={setUploadingEditReceipt}
                            />
                            {editReviewError && (
                              <p role="alert" className="text-xs text-rose-600 dark:text-rose-400 font-medium break-words">
                                {editReviewError}
                              </p>
                            )}
                            <div className="flex justify-end gap-2">
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingReviewId(null);
                                  setEditReviewError(null);
                                }}
                                className="min-h-[40px] px-3 rounded-xl border border-[var(--app-border)] bg-[var(--app-surface)] text-xs font-medium text-slate-600 dark:text-zinc-300"
                              >
                                İptal
                              </button>
                              <button
                                type="submit"
                                disabled={savingReviewEdit || uploadingEditMedia}
                                className="min-h-[40px] px-4 rounded-xl bg-emerald-700 text-white text-xs font-semibold hover:bg-emerald-800 disabled:opacity-50 inline-flex items-center gap-1.5"
                              >
                                {(savingReviewEdit || uploadingEditMedia) && (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                )}
                                <span>{uploadingEditMedia ? 'Görsel yükleniyor...' : 'Güncelle'}</span>
                              </button>
                            </div>
                          </div>
                        </form>
                      );
                    }

                    return (
                      <div key={rev.id} className="py-3 first:pt-0 space-y-2">
                        <div className="flex items-center justify-between gap-3">
                          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                            <span className="inline-flex items-center gap-1 font-mono text-xs font-semibold text-slate-900 dark:text-zinc-100 tabular-nums">
                              <Star className="w-3.5 h-3.5 fill-amber-500 text-amber-500" />
                              {rev.rating}.0
                            </span>
                            {rev.priceRating && (
                              <>
                                <span className="text-xs text-slate-400 dark:text-zinc-500">·</span>
                                <span
                                  title={`Fiyat Puanı: ${PRICE_RATING_LABELS[rev.priceRating]}`}
                                  className="inline-flex items-center gap-1 font-mono text-xs font-semibold text-emerald-800 dark:text-emerald-300 tabular-nums"
                                >
                                  <BadgeTurkishLira className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400" />
                                  {rev.priceRating}.0
                                </span>
                              </>
                            )}
                            <span className="text-xs text-slate-400 dark:text-zinc-500">·</span>
                            <span className="text-xs font-semibold text-slate-800 dark:text-zinc-100 truncate">
                              {maskAuthorName(rev.authorName)}
                              {actor && rev.ownerId === actor.uid ? ' (Siz)' : ''}
                            </span>
                            <span className="text-xs text-slate-400 dark:text-zinc-500">·</span>
                            <span className="text-xs text-slate-500 dark:text-zinc-400">{formatDate(rev.createdAt)}</span>
                          </div>

                          <div className="flex items-center gap-1 shrink-0">

                            {canModerateReview && (
                              <>
                                <button
                                  type="button"
                                  aria-label="Yorumu düzenle"
                                  onClick={() => startEditingReview(rev)}
                                  className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-400 dark:text-zinc-400 hover:text-emerald-700 dark:hover:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-500/15"
                                >
                                  <Pencil className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  aria-label="Yorumu sil"
                                  onClick={() => {
                                    setDeleteReviewError(null);
                                    setPendingDeleteReview(rev);
                                  }}
                                  className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-400 dark:text-zinc-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-500/15"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </>
                            )}
                          </div>
                        </div>

                        <LinkifiedText
                          text={rev.comment}
                          className="text-sm text-slate-700 dark:text-zinc-200 leading-relaxed whitespace-pre-line break-words"
                        />

                        {getReviewSocialUrls(rev).length > 0 && (
                          <div className="space-y-1.5">
                            {getReviewSocialUrls(rev).map((revSocialUrl, linkIdx) => {
                              const linkCopyId = `review-${rev.id}-${linkIdx}`;
                              const platformLabel = getPromoPlatformLabel(revSocialUrl);
                              return (
                                <div
                                  key={linkCopyId}
                                  className="rounded-xl bg-[var(--app-surface-soft)] border border-[var(--app-border)] px-3 py-2 flex items-center justify-between gap-2"
                                >
                                  <div className="flex items-center gap-2 min-w-0">
                                    <a
                                      href={revSocialUrl}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      title={
                                        platformLabel
                                          ? `${platformLabel} bağlantısını aç`
                                          : 'Web bağlantısını aç'
                                      }
                                      aria-label={
                                        platformLabel
                                          ? `${platformLabel} bağlantısını aç`
                                          : 'Web bağlantısını aç'
                                      }
                                      className="min-h-[32px] min-w-[32px] inline-flex items-center justify-center rounded-lg bg-[var(--app-surface)] border border-[var(--app-border)] hover:bg-[var(--app-surface-subtle)] shrink-0"
                                    >
                                      <PromoPlatformIcon url={revSocialUrl} className="w-4 h-4" />
                                    </a>
                                    <div className="min-w-0">
                                      <p className="text-[11px] font-semibold text-slate-800 dark:text-zinc-100 truncate">
                                        {platformLabel || 'Web Bağlantısı'}
                                      </p>
                                      <a
                                        href={revSocialUrl}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="inline-flex items-center gap-1 font-mono text-[11px] text-slate-600 dark:text-zinc-300 hover:text-emerald-700 dark:hover:text-emerald-300 hover:underline max-w-full truncate"
                                      >
                                        <span className="truncate">{revSocialUrl}</span>
                                        <ExternalLink className="w-3 h-3 shrink-0 opacity-70" />
                                      </a>
                                    </div>
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() => void handleCopyPromoUrl(linkCopyId, revSocialUrl)}
                                    aria-label="Yorum sosyal medya linkini kopyala"
                                    className="min-h-[32px] min-w-[32px] inline-flex items-center justify-center rounded-lg bg-[var(--app-surface)] border border-[var(--app-border)] text-slate-600 dark:text-zinc-300 hover:bg-[var(--app-surface-subtle)] shrink-0"
                                  >
                                    {copiedPromoLinkId === linkCopyId ? (
                                      <Check className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400" />
                                    ) : (
                                      <Copy className="w-3.5 h-3.5" />
                                    )}
                                  </button>
                                </div>
                              );
                            })}
                          </div>
                        )}

                        {(rev.receiptImage || rev.receiptNote) && (
                          <div className="rounded-xl bg-[var(--app-surface-soft)] border border-[var(--app-border)] p-2.5 flex items-center gap-3">
                            {rev.receiptImage && (
                              <button
                                type="button"
                                onClick={() => setLightboxImage(rev.receiptImage || null)}
                                className="w-16 aspect-[4/3] rounded-lg overflow-hidden border border-[var(--app-border)] bg-[var(--app-surface)] shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600"
                              >
                                <ResilientImage
                                  src={rev.receiptImage}
                                  alt="Adisyon veya ödeme belgesi"
                                  referrerPolicy="no-referrer"
                                  loading="lazy"
                                  decoding="async"
                                  showRetryFallback
                                  className="w-full h-full object-cover"
                                />
                              </button>
                            )}
                            <div className="min-w-0 flex-1 space-y-0.5">
                              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-800 dark:text-emerald-300">
                                <Receipt className="w-3.5 h-3.5 shrink-0" />
                                <span>Adisyon / Fiş / Fiyat Bilgisi</span>
                              </span>
                              {rev.receiptNote && (
                                <p className="text-xs text-slate-600 dark:text-zinc-300 break-words">
                                  {rev.receiptNote}
                                </p>
                              )}
                            </div>
                          </div>
                        )}

                        {rev.photos && rev.photos.length > 0 && (
                          <div className="grid grid-cols-3 gap-2 pt-1">
                            {rev.photos.map((photo, pIdx) => (
                              <button
                                key={pIdx}
                                type="button"
                                onClick={() => setLightboxImage(photo)}
                                className="aspect-[4/3] rounded-xl overflow-hidden border border-[var(--app-border)] bg-[var(--app-surface-subtle)]"
                              >
                                <ResilientImage
                                  src={photo}
                                  alt={`Yorum fotoğrafı ${pIdx + 1}`}
                                  referrerPolicy="no-referrer"
                                  loading="lazy"
                                  decoding="async"
                                  showRetryFallback
                                  className="w-full h-full object-cover"
                                />
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
            )}
          </div>

          <div className="shrink-0 border-t border-[var(--app-border)] bg-[var(--app-surface)] px-4 sm:px-5 py-2.5 pb-safe flex items-center gap-2">
            <a
              href={hasSavedMapsUrl ? place.mapsUrl : fallbackSearchUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="min-h-[44px] inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl border border-[var(--app-border)] bg-[var(--app-surface-soft)] text-xs font-semibold text-slate-700 dark:text-zinc-200 hover:bg-[var(--app-surface-subtle)] shrink-0"
            >
              <MapPin className="w-4 h-4 text-emerald-700 dark:text-emerald-400 shrink-0" />
              <span className="hidden sm:inline">
                {hasSavedMapsUrl ? 'Haritada Aç' : "Google'da Ara"}
              </span>
              <span className="sm:hidden">Harita</span>
              <ExternalLink className="w-3 h-3 opacity-70 shrink-0" />
            </a>

            {telHref && (
              <a
                href={telHref}
                title={`Ara: ${place.phone}`}
                aria-label={`${place.name} - Ara (${place.phone})`}
                className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl border border-teal-300/80 dark:border-teal-400/40 bg-teal-50/80 dark:bg-teal-500/15 text-xs font-semibold text-teal-800 dark:text-teal-200 hover:bg-teal-100 dark:hover:bg-teal-500/25 shrink-0 transition-colors"
              >
                <Phone className="w-4 h-4 shrink-0" />
                <span className="hidden sm:inline">Ara</span>
              </a>
            )}

            {actor && !isUnreviewed && onToggleFavorite && (
              <button
                type="button"
                aria-pressed={isFavorited}
                onClick={() => void onToggleFavorite(place)}
                className={`min-h-[44px] inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl border text-xs font-semibold transition-colors active:scale-95 shrink-0 ${
                  isFavorited
                    ? 'bg-rose-500/12 dark:bg-rose-500/20 border-rose-300/90 dark:border-rose-400/50 text-rose-700 dark:text-rose-200'
                    : 'bg-[var(--app-surface-soft)] border-[var(--app-border)] text-slate-700 dark:text-zinc-200 hover:border-rose-300 hover:text-rose-600'
                }`}
              >
                <Heart
                  className={`w-4 h-4 shrink-0 ${
                    isFavorited ? 'fill-rose-500 text-rose-500' : ''
                  }`}
                />
                <span>{isFavorited ? 'Favorimde' : 'Favori'}</span>
              </button>
            )}

            {actor && (isUnreviewed || !hasUserVisited) && onToggleUserWishlist && (
              <button
                type="button"
                aria-pressed={isInUserWishlist}
                onClick={() => void onToggleUserWishlist(place)}
                className={`min-h-[44px] inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl border text-xs font-semibold transition-colors active:scale-95 shrink-0 ${
                  isInUserWishlist
                    ? 'bg-amber-100 dark:bg-orange-500/25 border-amber-300 dark:border-orange-400/45 text-amber-950 dark:text-orange-100'
                    : 'bg-[var(--app-surface-soft)] border-[var(--app-border)] text-slate-700 dark:text-zinc-200 hover:bg-amber-50/70'
                }`}
              >
                {isInUserWishlist ? (
                  <BookmarkCheck className="w-4 h-4 text-amber-700 dark:text-orange-300 shrink-0" />
                ) : (
                  <BookmarkPlus className="w-4 h-4 text-amber-700 dark:text-orange-300 shrink-0" />
                )}
                <span className="hidden sm:inline">{isInUserWishlist ? 'Listemde' : 'Gideceğim'}</span>
              </button>
            )}

            {canAddReview ? (
              <button
                type="button"
                onClick={() => openReviewForm(true)}
                className="flex-1 min-w-0 min-h-[44px] inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-700 text-white text-xs sm:text-sm font-semibold hover:bg-emerald-800 shadow-xs transition-colors"
              >
                <MessageSquarePlus className="w-4 h-4 shrink-0" />
                <span className="truncate">
                  {isUnreviewed ? 'Gittim & Puanla' : 'Puanla / Yorum'}
                </span>
              </button>
            ) : onRequestSignIn ? (
              <button
                type="button"
                onClick={onRequestSignIn}
                className="flex-1 min-w-0 min-h-[44px] inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-700 text-white text-xs sm:text-sm font-semibold hover:bg-emerald-800 shadow-xs transition-colors"
              >
                <Users className="w-4 h-4 shrink-0" />
                <span className="truncate">{unverifiedEmail ? 'Doğrula' : 'Yorum için Giriş Yap'}</span>
              </button>
            ) : null}
          </div>
        </div>
      </div>

      {lightboxImage && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/90 flex items-center justify-center p-4"
          onClick={() => setLightboxImage(null)}
        >
          <button
            type="button"
            onClick={() => setLightboxImage(null)}
            aria-label="Görseli kapat"
            className="absolute top-[max(1rem,env(safe-area-inset-top))] right-4 min-h-[44px] min-w-[44px] rounded-full bg-white/10 text-white flex items-center justify-center hover:bg-white/20"
          >
            <X className="w-6 h-6" />
          </button>
          <ResilientImage
            src={lightboxImage}
            alt="Büyütülmüş mekan fotoğrafı"
            referrerPolicy="no-referrer"
            showRetryFallback
            className="max-w-full max-h-[88dvh] rounded-xl object-contain"
          />
        </div>
      )}

      <ConfirmDeleteModal
        open={confirmDeletePlaceOpen}
        title={`${place.name} silinsin mi?`}
        description={
          isAdmin && place.ownerId !== actor?.uid
            ? 'Bu mekân kaydı ve ilgili tüm değerlendirmeler ortak listeden kalıcı olarak silinecektir. Bu işlem geri alınamaz.'
            : 'Bu mekân kaydı ve size ait değerlendirmeler kalıcı olarak silinecektir. Bu işlem geri alınamaz.'
        }
        confirmLabel="Mekânı Sil"
        deleting={deletingPlace}
        error={deletePlaceError}
        onCancel={() => {
          if (!deletingPlace) {
            setConfirmDeletePlaceOpen(false);
            setDeletePlaceError(null);
          }
        }}
        onConfirm={handleConfirmDeletePlace}
      />

      <ConfirmDeleteModal
        open={Boolean(pendingDeleteReview)}
        title={
          pendingDeleteReview && isAdmin && pendingDeleteReview.ownerId !== actor?.uid
            ? 'Yorum silinsin mi?'
            : 'Yorumunuz silinsin mi?'
        }
        description={
          pendingDeleteReview && isAdmin && pendingDeleteReview.ownerId !== actor?.uid
            ? 'Seçilen kullanıcı değerlendirmesi, fotoğrafları ve varsa fiş/fiyat bilgisi kalıcı olarak kaldırılacaktır.'
            : 'Bu mekân için bıraktığınız puan, yorum ve varsa eklediğiniz fotoğraflar/fiş kalıcı olarak kaldırılacaktır.'
        }
        confirmLabel="Yorumu Sil"
        deleting={deletingReview}
        error={deleteReviewError}
        onCancel={() => {
          if (!deletingReview) {
            setPendingDeleteReview(null);
            setDeleteReviewError(null);
          }
        }}
        onConfirm={handleConfirmDeleteReview}
      />
    </>
  );
};
