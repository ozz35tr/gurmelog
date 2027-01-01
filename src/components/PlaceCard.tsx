import React, { useEffect, useState } from 'react';
import {
  BookmarkCheck,
  BookmarkPlus,
  Camera,
  CheckCircle2,
  ChevronRight,
  Coffee,
  Croissant,
  Flame,
  Heart,
  MapPin,
  Phone,
  Plus,
  Receipt,
  Share2,
  Star,
  Store,
  Trash2,
  Users,
  Utensils,
  Wine,
} from 'lucide-react';
import { PriceRatingDisplay } from './PriceRating';
import { PromoPlatformIcon } from './PromoPlatformIcon';
import { ResilientImage } from './ResilientImage';
import { StatusRibbonBadge, type StatusRibbonVariant } from './StatusRibbonBadge';
import { formatDistanceLabel, getPromoPlatformLabel, maskAuthorName } from '../lib/mapsLink';
import {
  formatVisitCooldownRemaining,
  isLocalDeviceRecord,
  VISIT_COOLDOWN_MS,
  type CloudActor,
  type PlaceVisitEntry,
} from '../lib/placeRepository';
import {
  getCategoryLabel,
  getTelHref,
  isUnreviewedPlace,
  type PlaceCategory,
  type PlaceItem,
} from '../types/place';

export interface PlaceCardProps {
  place: PlaceItem;
  distanceKm: number | null;
  actor: CloudActor | null;
  activeFilter: 'all' | 'wishlist' | 'visited' | 'favorites' | 'explore' | 'mine';
  isMyReviewed: boolean;
  isMarkedWishlist: boolean;
  isFavorited: boolean;
  visitEntry?: PlaceVisitEntry;
  cooldownNowMs?: number;
  compact?: boolean;
  prioritizeImage?: boolean;
  onOpenDetail: (place: PlaceItem, options?: { openReviewForm?: boolean }) => void;
  onToggleWishlist: (place: PlaceItem) => void;
  onToggleFavorite: (place: PlaceItem) => void;
  onIncrementVisit?: (place: PlaceItem) => void;
  onShare: (place: PlaceItem) => void;
  onDelete: (placeId: string, isWishlist: boolean) => void;
}

function renderCardStars(avgRating: number) {
  const rounded = Math.round(avgRating);
  return (
    <div className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0">
      <span
        className="inline-flex items-center gap-0.5 shrink-0"
        aria-label={`${avgRating.toFixed(1)} yıldız`}
      >
        {[1, 2, 3, 4, 5].map((n) => (
          <Star
            key={n}
            className={`w-3.5 h-3.5 shrink-0 ${
              n <= rounded
                ? 'fill-amber-500 text-amber-500 dark:fill-amber-400 dark:text-amber-400'
                : 'text-slate-300 dark:text-zinc-600'
            }`}
          />
        ))}
      </span>
      <span className="font-mono text-xs font-semibold text-slate-900 dark:text-zinc-100 tabular-nums shrink-0">
        {avgRating.toFixed(1)}
      </span>
    </div>
  );
}

function CategoryIllustration({
  category,
  className,
}: {
  category: PlaceCategory;
  className?: string;
}) {
  const lower = (category || '').toLocaleLowerCase('tr');
  if (lower === 'cafe') {
    return <Coffee className={className} />;
  }
  if (lower === 'pastane' || lower === 'bakery') {
    return <Croissant className={className} />;
  }
  if (lower === 'bar') {
    return <Wine className={className} />;
  }
  if (lower === 'bufe' || lower === 'hamburger' || lower.includes('hamburger')) {
    return <Flame className={className} />;
  }
  if (
    lower === 'esnaf' ||
    lower === 'kasap' ||
    lower === 'sarkuteri' ||
    lower === 'şarküteri' ||
    lower === 'isletme' ||
    lower === 'işletme'
  ) {
    return <Store className={className} />;
  }
  return <Utensils className={className} />;
}

export const PlaceCard: React.FC<PlaceCardProps> = ({
  place,
  distanceKm,
  actor,
  activeFilter,
  isMyReviewed,
  isMarkedWishlist,
  isFavorited,
  visitEntry,
  cooldownNowMs,
  compact = false,
  prioritizeImage = false,
  onOpenDetail,
  onToggleWishlist,
  onToggleFavorite,
  onIncrementVisit,
  onShare,
  onDelete,
}) => {
  const [imgError, setImgError] = useState(false);

  useEffect(() => {
    setImgError(false);
  }, [place.coverImage]);

  const isWishlistOrigin = place.visitStatus === 'wishlist' && place.reviewCount === 0;
  const isUnreviewed = isUnreviewedPlace(place);
  const visitorCount = !isUnreviewed
    ? place.visitorCount ?? (place.reviewCount > 0 ? 1 : 0)
    : 0;
  const canToggleAsWishlist = Boolean(actor) && !isMyReviewed;
  const canDeletePlace = actor
    ? place.ownerId === actor.uid || Boolean(actor.isAdmin)
    : isLocalDeviceRecord(place.ownerId);

  const hasLink = Boolean(place.mapsUrl && /^https?:\/\//i.test(place.mapsUrl));
  const telHref = getTelHref(place.phone);
  const validPromoUrls = (
    place.promoLinks && place.promoLinks.length > 0
      ? place.promoLinks.map((item) => item.url)
      : place.promoUrl
        ? [place.promoUrl]
        : []
  ).filter((u) => Boolean(u && /^https?:\/\//i.test(u)));
  const primaryPromoUrl = validPromoUrls[0] || '';
  const extraPromoCount = Math.max(0, validPromoUrls.length - 1);
  const hasPromoLink = Boolean(primaryPromoUrl);
  const promoPlatform = primaryPromoUrl ? getPromoPlatformLabel(primaryPromoUrl) : null;

  const hasPhoto = Boolean(place.coverImage && !imgError);
  const categoryLabel = getCategoryLabel(place.category);

  const visualTone: 'neutral' | 'wishlist' | 'visited' = !actor
    ? 'neutral'
    : activeFilter === 'wishlist' || (isMarkedWishlist && !isMyReviewed)
      ? 'wishlist'
      : isMyReviewed
        ? 'visited'
        : 'neutral';

  const cardSurfaceClass =
    visualTone === 'wishlist'
      ? 'bg-[var(--app-surface)] border-orange-300/80 hover:border-orange-400 dark:border-orange-400/35 dark:hover:border-orange-400/60'
      : visualTone === 'visited'
        ? 'bg-[var(--app-surface)] border-sky-300/80 hover:border-sky-400 dark:border-sky-400/35 dark:hover:border-sky-400/60'
        : 'bg-[var(--app-surface)] border-[var(--app-border)] hover:border-[var(--app-border-strong)]';

  const placeholderSurfaceClass =
    visualTone === 'wishlist'
      ? 'from-orange-50/90 via-amber-50/60 to-orange-100/45 text-orange-700 dark:from-orange-950/45 dark:via-amber-950/25 dark:to-zinc-900/60 dark:text-orange-300'
      : visualTone === 'visited'
        ? 'from-sky-50/90 via-cyan-50/60 to-sky-100/45 text-sky-700 dark:from-sky-950/45 dark:via-cyan-950/25 dark:to-zinc-900/60 dark:text-sky-300'
        : 'from-stone-100/90 via-stone-50/75 to-stone-200/45 text-stone-600 dark:from-zinc-800/70 dark:via-zinc-800/45 dark:to-zinc-900/65 dark:text-zinc-300';

  const statusTextClass =
    visualTone === 'wishlist'
      ? 'text-orange-700 dark:text-orange-300'
      : visualTone === 'visited'
        ? 'text-sky-700 dark:text-sky-300'
        : 'text-slate-600 dark:text-zinc-300';

  const statusLabel =
    visualTone === 'wishlist'
      ? 'Gidilecek'
      : visualTone === 'visited'
        ? 'Gidildi'
        : '';

  const visitCount = Math.max(1, visitEntry?.count ?? 1);
  const nowForCooldown = cooldownNowMs ?? Date.now();
  const remainingVisitCooldownMs =
    visitEntry && visitEntry.lastVisitedAt > 0
      ? Math.max(0, visitEntry.lastVisitedAt + VISIT_COOLDOWN_MS - nowForCooldown)
      : 0;
  const isVisitOnCooldown = remainingVisitCooldownMs > 0;
  const visitCooldownLabel = isVisitOnCooldown
    ? formatVisitCooldownRemaining(remainingVisitCooldownMs)
    : '';
  const visitTooltip = isVisitOnCooldown
    ? `${visitCount} kez gidildi · ${visitCooldownLabel} sonra tekrar artırılabilir`
    : `${visitCount} kez gidildi · +1 eklemek için dokunun`;
  const visitAriaLabel = isVisitOnCooldown
    ? `${place.name} gidilme sayısı ${visitCount}. ${visitCooldownLabel} sonra tekrar artırılabilir.`
    : `${place.name} gidilme sayısını artır (şu an ${visitCount})`;

  const stampVariant: StatusRibbonVariant =
    visualTone === 'visited'
      ? 'visited'
      : visualTone === 'wishlist'
        ? 'wishlist'
        : 'explore';

  const hasRecordedVisitDate =
    isMyReviewed && Boolean(actor) && Boolean(visitEntry && visitEntry.lastVisitedAt > 0);
  const displayDateTimestamp = hasRecordedVisitDate
    ? visitEntry!.lastVisitedAt
    : place.createdAt || place.updatedAt;

  const formattedDate = new Date(displayDateTimestamp).toLocaleDateString('tr-TR', {
    day: '2-digit',
    month: '2-digit',
    year: '2-digit',
  });

  if (compact) {
    return (
      <article
        onClick={(e) => {
          if ((e.target as Element).closest('a, button')) return;
          onOpenDetail(place);
        }}
        className={`relative group rounded-2xl border p-2.5 sm:p-3 flex items-stretch gap-3 transition-all duration-200 ease-out shadow-2xs hover:-translate-y-0.5 hover:scale-[1.006] hover:shadow-md dark:hover:shadow-black/35 active:scale-[0.996] cursor-pointer ${cardSurfaceClass}`}
      >
        <StatusRibbonBadge variant={stampVariant} compact />

        <button
          type="button"
          onClick={() => onOpenDetail(place)}
          aria-label={`${place.name} detaylarını aç`}
          className="relative self-center w-[68px] h-[68px] sm:w-[76px] sm:h-[76px] rounded-xl overflow-hidden border border-[var(--app-border)] shrink-0 flex items-center justify-center bg-gradient-to-br cursor-pointer"
        >
          {hasPhoto ? (
            <ResilientImage
              src={place.coverImage}
              alt={place.name}
              referrerPolicy="no-referrer"
              loading={prioritizeImage ? 'eager' : 'lazy'}
              fetchPriority={prioritizeImage ? 'high' : 'auto'}
              decoding="async"
              onPermanentError={() => setImgError(true)}
              className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.04]"
            />
          ) : (
            <div className={`w-full h-full bg-gradient-to-br ${placeholderSurfaceClass} flex items-center justify-center`}>
              <CategoryIllustration category={place.category} className="w-5 h-5" />
            </div>
          )}
        </button>

        <div className="flex-1 min-w-0 flex flex-col justify-between gap-1.5">
          {/* Top row: Title + Rating/Meta with right clearance for top-right folded corner ribbon */}
          <div className="flex items-start justify-between gap-2 min-w-0 pr-[62px]">
            <button
              type="button"
              onClick={() => onOpenDetail(place)}
              className="flex-1 min-w-0 text-left space-y-0.5 cursor-pointer focus-visible:outline-none"
            >
              <div className="flex items-center gap-1.5 min-w-0">
                <h3 className="font-display text-sm sm:text-[15px] font-bold text-slate-900 dark:text-zinc-50 truncate group-hover:text-emerald-700 dark:group-hover:text-emerald-300 transition-colors">
                  {place.name}
                </h3>
                {isFavorited && (
                  <Heart className="w-3.5 h-3.5 fill-rose-500 text-rose-500 shrink-0" aria-label="Favorim" />
                )}
              </div>

              <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-slate-600 dark:text-zinc-300 tabular-nums">
                {!isUnreviewed && place.avgRating > 0 ? (
                  <span className="inline-flex items-center gap-1 font-mono font-semibold text-slate-900 dark:text-zinc-100">
                    <Star className="w-3 h-3 fill-amber-500 text-amber-500 shrink-0" />
                    {place.avgRating.toFixed(1)}
                  </span>
                ) : (
                  <span className={`font-medium ${statusTextClass}`}>
                    {statusLabel || 'Keşfet'}
                  </span>
                )}
                {!isUnreviewed && (place.avgPriceRating ?? 0) > 0 && (
                  <>
                    <span aria-hidden="true" className="text-slate-300 dark:text-zinc-600">·</span>
                    <PriceRatingDisplay rating={place.avgPriceRating || 0} size="sm" />
                  </>
                )}
                {isMyReviewed && actor && onIncrementVisit && (
                  <>
                    <span aria-hidden="true" className="text-slate-300 dark:text-zinc-600">·</span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onIncrementVisit(place);
                      }}
                      title={visitTooltip}
                      aria-label={visitAriaLabel}
                      aria-disabled={isVisitOnCooldown}
                      className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md border text-[10px] font-mono font-semibold tabular-nums leading-none whitespace-nowrap shrink-0 transition-all cursor-pointer ${
                        isVisitOnCooldown
                          ? 'border-sky-300/45 dark:border-sky-400/25 bg-sky-500/5 text-sky-700/65 dark:text-sky-300/65 opacity-75'
                          : 'border-sky-300/70 dark:border-sky-400/35 bg-sky-500/10 hover:bg-sky-500/20 text-sky-700 dark:text-sky-200 active:scale-90'
                      }`}
                    >
                      <span>{visitCount}×</span>
                      {!isVisitOnCooldown && <Plus className="w-2.5 h-2.5 shrink-0 stroke-[2.75]" />}
                    </button>
                  </>
                )}
                {place.cuisineTypes.length > 0 && (
                  <>
                    <span aria-hidden="true" className="text-slate-300 dark:text-zinc-600">·</span>
                    <span className="truncate max-w-[140px]">{place.cuisineTypes[0]}</span>
                  </>
                )}
              </div>
            </button>
          </div>

          {/* Bottom row: Location / Category on left, Action buttons on right */}
          <div className="flex items-center justify-between gap-2 min-w-0 pt-1 border-t border-[var(--app-border)]/65">
            <button
              type="button"
              onClick={() => onOpenDetail(place)}
              className="flex items-center gap-1 text-[11px] text-slate-500 dark:text-zinc-400 min-w-0 text-left cursor-pointer focus-visible:outline-none"
            >
              <MapPin className="w-3 h-3 shrink-0 opacity-75" />
              <span className="truncate">
                {place.locationArea || categoryLabel}
                {distanceKm !== null ? ` · ${formatDistanceLabel(distanceKm)}` : ''}
              </span>
            </button>

            <div className="flex items-center gap-1 shrink-0">
              {Boolean(actor) && !isUnreviewed && (
                <button
                  type="button"
                  aria-pressed={isFavorited}
                  onClick={() => onToggleFavorite(place)}
                  title={isFavorited ? 'Favorilerden çıkar' : 'Favorilere ekle'}
                  aria-label={isFavorited ? 'Favorilerden çıkar' : 'Favorilere ekle'}
                  className={`h-8 w-8 sm:h-9 sm:w-9 rounded-lg border flex items-center justify-center transition-colors cursor-pointer ${
                    isFavorited
                      ? 'border-rose-300 dark:border-rose-400/50 bg-rose-500/10 text-rose-500'
                      : 'border-[var(--app-border)] bg-[var(--app-surface-soft)] text-slate-500 dark:text-zinc-300 hover:text-rose-500'
                  }`}
                >
                  <Heart className={`w-3.5 h-3.5 sm:w-4 sm:h-4 ${isFavorited ? 'fill-rose-500 text-rose-500' : ''}`} />
                </button>
              )}
              {canToggleAsWishlist && (
                <button
                  type="button"
                  aria-pressed={isMarkedWishlist}
                  onClick={() => onToggleWishlist(place)}
                  title={isMarkedWishlist ? 'Listemden çıkar' : 'Gideceklerime ekle'}
                  aria-label={isMarkedWishlist ? 'Listemden çıkar' : 'Gideceklerime ekle'}
                  className={`h-8 w-8 sm:h-9 sm:w-9 rounded-lg border flex items-center justify-center transition-colors cursor-pointer ${
                    isMarkedWishlist
                      ? 'border-orange-300 dark:border-orange-400/50 bg-orange-500/12 text-orange-600 dark:text-orange-300'
                      : 'border-[var(--app-border)] bg-[var(--app-surface-soft)] text-slate-500 dark:text-zinc-300 hover:text-orange-600'
                  }`}
                >
                  {isMarkedWishlist ? (
                    <BookmarkCheck className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-orange-600 dark:text-orange-300" />
                  ) : (
                    <BookmarkPlus className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
                  )}
                </button>
              )}
              {telHref && (
                <a
                  href={telHref}
                  onClick={(e) => e.stopPropagation()}
                  title={`Ara: ${place.phone}`}
                  aria-label={`${place.name} - Ara (${place.phone})`}
                  className="h-8 w-8 sm:h-9 sm:w-9 rounded-lg border border-[var(--app-border)] bg-[var(--app-surface-soft)] text-teal-700 dark:text-teal-300 hover:bg-[var(--app-surface-subtle)] flex items-center justify-center transition-colors"
                >
                  <Phone className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
                </a>
              )}
              {hasLink && (
                <a
                  href={place.mapsUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  title="Haritada Aç"
                  aria-label={`${place.name} - Haritada Aç`}
                  className="h-8 w-8 sm:h-9 sm:w-9 rounded-lg border border-[var(--app-border)] bg-[var(--app-surface-soft)] text-emerald-700 dark:text-emerald-400 hover:bg-[var(--app-surface-subtle)] flex items-center justify-center transition-colors"
                >
                  <MapPin className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
                </a>
              )}
              <button
                type="button"
                onClick={() => onOpenDetail(place)}
                aria-label={`${place.name} detaylarını aç`}
                className="h-8 w-6 sm:h-9 sm:w-7 hidden sm:inline-flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-zinc-200 cursor-pointer"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>
      </article>
    );
  }

  return (
    <article
      onClick={(e) => {
        if ((e.target as Element).closest('a, button')) return;
        onOpenDetail(place);
      }}
      className={`relative group rounded-2xl border flex flex-col transition-all duration-200 ease-out shadow-2xs hover:-translate-y-1 hover:scale-[1.012] hover:shadow-lg dark:hover:shadow-black/40 active:scale-[0.995] cursor-pointer ${cardSurfaceClass}`}
    >
      {/* Photo Showcase / Compact Category Header with Bottom-Right 3D Folded Status Badge */}
      <div className="relative">
        <StatusRibbonBadge
          variant={stampVariant}
          position="bottom-right"
          compact={!hasPhoto}
        />

        {/* Interactive Favorite Button */}
        {!isUnreviewed && Boolean(actor) && (
          <button
            type="button"
            aria-pressed={isFavorited}
            onClick={(e) => {
              e.stopPropagation();
              onToggleFavorite(place);
            }}
            title={
              isFavorited
                ? 'Favorilerimde — kaldırmak için dokunun'
                : 'Beğen — Favorilerime ekle'
            }
            aria-label={
              isFavorited
                ? `${place.name} kaydını favorilerimden çıkar`
                : `${place.name} kaydını favorilerime ekle`
            }
            className={`absolute z-10 w-9 h-9 rounded-xl border shadow-sm backdrop-blur-md flex items-center justify-center transition-transform active:scale-90 cursor-pointer ${
              hasPhoto ? 'top-2.5 right-2.5' : 'top-3 right-[66px]'
            } ${
              isFavorited
                ? 'bg-white/95 dark:bg-zinc-900/90 border-rose-300 dark:border-rose-400/55 text-rose-500 hover:scale-105'
                : 'bg-white/85 dark:bg-zinc-900/75 border-white/75 dark:border-white/25 text-slate-600 dark:text-zinc-200 hover:border-rose-300 hover:text-rose-500'
            }`}
          >
            <Heart
              className={`w-4.5 h-4.5 transition-transform duration-150 ${
                isFavorited ? 'fill-rose-500 text-rose-500 scale-110' : ''
              }`}
            />
          </button>
        )}

        <button
          type="button"
          onClick={() => onOpenDetail(place)}
          aria-label={`${place.name} detaylarını aç`}
          className="relative w-full text-left rounded-t-[15px] overflow-hidden focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-emerald-600 cursor-pointer block"
        >
          {hasPhoto ? (
            <div className="relative aspect-[16/9] w-full bg-slate-900/5 overflow-hidden">
              <ResilientImage
                src={place.coverImage}
                alt={place.name}
                referrerPolicy="no-referrer"
                loading={prioritizeImage ? 'eager' : 'lazy'}
                fetchPriority={prioritizeImage ? 'high' : 'auto'}
                decoding="async"
                onPermanentError={() => setImgError(true)}
                className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
              />
              <div
                className="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-black/75 via-black/25 to-transparent"
                aria-hidden="true"
              />
              <div className="absolute bottom-2.5 left-3 right-[70px] flex items-center justify-between gap-2 text-[11px] font-medium text-white/95">
                <span className="truncate drop-shadow-xs">
                  {place.locationArea || categoryLabel}
                </span>
                {distanceKm !== null && (
                  <span className="font-mono tabular-nums shrink-0 drop-shadow-xs">
                    {formatDistanceLabel(distanceKm)}
                  </span>
                )}
              </div>
            </div>
          ) : (
            <div
              className={`relative min-h-[68px] py-2.5 w-full bg-gradient-to-br ${placeholderSurfaceClass} pl-4 ${
                !isUnreviewed && Boolean(actor) ? 'pr-[112px]' : 'pr-[66px]'
              } flex items-center border-b border-[var(--app-border)]`}
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-9 h-9 rounded-xl bg-white/80 dark:bg-white/10 border border-white/80 dark:border-white/15 shadow-2xs flex items-center justify-center shrink-0">
                  <CategoryIllustration category={place.category} className="w-4.5 h-4.5" />
                </div>
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-slate-800 dark:text-zinc-100 truncate">
                    {categoryLabel}
                  </p>
                  <p className="text-[11px] text-slate-500 dark:text-zinc-400 flex items-center gap-1 mt-0.5 min-w-0">
                    <Camera className="w-3 h-3 shrink-0" />
                    <span className="truncate">
                      {actor || canDeletePlace
                        ? 'Fotoğraf eklemek için dokunun'
                        : 'Fotoğraflar ve detaylar'}
                    </span>
                  </p>
                </div>
              </div>
            </div>
          )}
        </button>
      </div>

      {/* Card Content */}
      <div className="relative pt-4 px-3.5 pb-3.5 flex-1 flex flex-col gap-2 min-w-0">
        {/* Quiet 1-line Status & Category Kicker */}
        <div className="relative z-[1] flex items-center justify-between gap-2 text-xs">
          <div className={`inline-flex items-center gap-1.5 font-semibold min-w-0 ${statusTextClass}`}>
            {visualTone === 'wishlist' ? (
              <BookmarkPlus className="w-3.5 h-3.5 shrink-0" />
            ) : visualTone === 'visited' ? (
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
            ) : (
              <CategoryIllustration category={place.category} className="w-3.5 h-3.5 shrink-0" />
            )}
            {visualTone !== 'neutral' ? (
              <>
                <span className="whitespace-nowrap">{statusLabel}</span>
                {visualTone === 'visited' && actor && onIncrementVisit && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onIncrementVisit(place);
                    }}
                    title={visitTooltip}
                    aria-label={visitAriaLabel}
                    aria-disabled={isVisitOnCooldown}
                    className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md border text-[10px] sm:text-[11px] font-mono font-semibold tabular-nums leading-none whitespace-nowrap shrink-0 transition-all cursor-pointer ${
                      isVisitOnCooldown
                        ? 'border-sky-300/45 dark:border-sky-400/25 bg-sky-500/5 text-sky-700/65 dark:text-sky-300/65 opacity-75'
                        : 'border-sky-300/70 dark:border-sky-400/35 bg-sky-500/10 hover:bg-sky-500/20 text-sky-700 dark:text-sky-200 active:scale-90'
                    }`}
                  >
                    <span>{visitCount}×</span>
                    {!isVisitOnCooldown && <Plus className="w-2.5 h-2.5 shrink-0 stroke-[2.75]" />}
                  </button>
                )}
                {visualTone === 'visited' && isFavorited && (
                  <>
                    <span className="text-slate-400 dark:text-zinc-500 font-normal" aria-hidden="true">
                      ·
                    </span>
                    <span className="inline-flex items-center gap-1 text-rose-600 dark:text-rose-300 whitespace-nowrap shrink-0">
                      <Heart className="w-3 h-3 fill-rose-500 text-rose-500 shrink-0" />
                      <span>Favorim</span>
                    </span>
                  </>
                )}
                <span className="text-slate-400 dark:text-zinc-500 font-normal" aria-hidden="true">
                  ·
                </span>
                <span className="text-slate-500 dark:text-zinc-400 font-medium truncate">
                  {categoryLabel}
                </span>
              </>
            ) : (
              <>
                {!isUnreviewed && isFavorited && (
                  <>
                    <span className="inline-flex items-center gap-1 text-rose-600 dark:text-rose-300 whitespace-nowrap shrink-0">
                      <Heart className="w-3 h-3 fill-rose-500 text-rose-500 shrink-0" />
                      <span>Favorim</span>
                    </span>
                    <span className="text-slate-400 dark:text-zinc-500 font-normal" aria-hidden="true">
                      ·
                    </span>
                  </>
                )}
                <span className="font-medium truncate">
                  {categoryLabel}
                </span>
              </>
            )}
          </div>
          <span
            title={hasRecordedVisitDate ? `Son gidilme: ${formattedDate}` : undefined}
            className="font-mono text-[11px] text-slate-400 dark:text-zinc-400 tabular-nums shrink-0"
          >
            {formattedDate}
          </span>
        </div>

        {/* Place Title */}
        <button
          type="button"
          onClick={() => onOpenDetail(place)}
          className="relative z-[1] text-left focus-visible:outline-none group/title cursor-pointer"
        >
          <h3 className="font-card-title text-base font-bold text-slate-900 dark:text-zinc-50 leading-snug line-clamp-1 group-hover/title:text-emerald-700 dark:group-hover/title:text-emerald-300 transition-colors">
            {place.name}
          </h3>
        </button>

        {/* Rating & Price Row */}
        <div className="relative z-[1] flex items-center justify-between gap-2 min-h-[22px]">
          {isUnreviewed ? (
            actor ? (
              <button
                type="button"
                onClick={() => onOpenDetail(place, { openReviewForm: true })}
                className={`text-xs font-medium hover:underline text-left cursor-pointer ${
                  visualTone === 'wishlist'
                    ? 'text-orange-700 dark:text-orange-300'
                    : 'text-emerald-700 dark:text-emerald-300'
                }`}
              >
                {visualTone === 'wishlist'
                  ? 'Henüz puanlanmadı · Gidildi olarak işaretle'
                  : 'Henüz puanlanmadı · Puanla'}
              </button>
            ) : (
              <span className="text-xs text-slate-500 dark:text-zinc-400">
                Henüz değerlendirme paylaşılmadı
              </span>
            )
          ) : (
            <>
              <div className="inline-flex items-center gap-2 min-w-0">
                {renderCardStars(place.avgRating)}
                {place.reviewCount > 1 && (
                  <span className="text-[11px] text-slate-500 dark:text-zinc-400 tabular-nums whitespace-nowrap shrink-0">
                    ({place.reviewCount} yorum)
                  </span>
                )}
              </div>
              <div className="shrink-0">
                <PriceRatingDisplay rating={place.avgPriceRating} count={place.priceRatingCount} />
              </div>
            </>
          )}
        </div>

        {/* Product & Location Unboxed Metadata */}
        <div className="relative z-[1] space-y-1 text-xs text-slate-700 dark:text-zinc-200">
          {(place.cuisineTypes.length > 0 || actor || canDeletePlace) && (
            <div className="flex items-center gap-1.5 min-w-0">
              {place.cuisineTypes.length > 0 ? (
                <p className="font-medium text-slate-800 dark:text-zinc-100 truncate">
                  {place.cuisineTypes.join(' · ')}
                </p>
              ) : (
                <button
                  type="button"
                  onClick={() => onOpenDetail(place)}
                  className="text-xs font-medium text-emerald-700 dark:text-emerald-400 hover:underline cursor-pointer"
                >
                  + Ürün çeşidi ekle
                </button>
              )}
            </div>
          )}

          {(place.locationArea || distanceKm !== null) && (
            <div className="flex items-center gap-1.5 text-slate-500 dark:text-zinc-400 min-w-0">
              <MapPin className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">
                {place.locationArea || 'Konum'}
                {distanceKm !== null ? ` · ${formatDistanceLabel(distanceKm)}` : ''}
              </span>
            </div>
          )}
        </div>

        {/* Latest Comment Preview */}
        <button
          type="button"
          onClick={() => onOpenDetail(place)}
          className="relative z-[1] text-left focus-visible:outline-none cursor-pointer"
        >
          <p className="text-[13px] text-slate-600 dark:text-zinc-300 leading-relaxed line-clamp-2">
            {place.latestComment ||
              (actor
                ? isUnreviewed
                  ? 'Detayları görmek, puanlamak veya yorum bırakmak için dokunun.'
                  : 'İlk yorumunuzu eklemek için dokunun.'
                : 'Önceki kullanıcı deneyimlerini ve fotoğrafları görmek için dokunun.')}
          </p>
        </button>

        {/* Author, Visitor & Favorite Count */}
        <div className="relative z-[1] flex items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-zinc-400">
          <p className="truncate min-w-0">
            Ekleyen: {maskAuthorName(place.authorName)}
            {actor && place.ownerId === actor.uid ? ' (Siz)' : ''}
            {actor && place.ownerId !== actor.uid && isMyReviewed && (
              <span className="text-emerald-700 dark:text-emerald-400 font-semibold">
                {' '}
                · Değerlendirdiniz
              </span>
            )}
          </p>
          {!isUnreviewed &&
            (visitorCount > 0 || (place.favoriteCount ?? 0) > 0 || place.hasReceipt) && (
              <div className="inline-flex items-center gap-2 shrink-0">
                {visitorCount > 0 && (
                  <span
                    title={`Bu mekân ${visitorCount} kullanıcı tarafından tercih edildi.`}
                    className="inline-flex items-center gap-1 font-medium text-slate-600 dark:text-zinc-300 tabular-nums whitespace-nowrap"
                  >
                    <Users className="w-3 h-3 shrink-0 text-sky-600 dark:text-sky-400" />
                    <span>{visitorCount}</span>
                  </span>
                )}
                {(place.favoriteCount ?? 0) > 0 && (
                  <span
                    title={`Bu mekân ${place.favoriteCount} kullanıcı tarafından favorilere eklendi.`}
                    className="inline-flex items-center gap-1 font-medium text-rose-600 dark:text-rose-300 tabular-nums whitespace-nowrap"
                  >
                    <Heart className="w-3 h-3 shrink-0 fill-rose-500 text-rose-500" />
                    <span>{place.favoriteCount}</span>
                  </span>
                )}
                {place.hasReceipt && (
                  <span
                    title="Adisyon / Fiş / Fiyat bilgisi mevcut"
                    aria-label="Adisyon / Fiş / Fiyat bilgisi mevcut"
                    className="inline-flex items-center justify-center text-emerald-700 dark:text-emerald-400"
                  >
                    <Receipt className="w-3.5 h-3.5 shrink-0" />
                  </span>
                )}
              </div>
            )}
        </div>

        {/* Unified Icon-First Action Bar (single-row aligned across all breakpoints) */}
        <div className="relative mt-auto min-w-0">
          <div className="relative z-[1] pt-2.5 border-t border-[var(--app-border)] flex items-center justify-between gap-1 flex-nowrap min-w-0">
            <div className="flex items-center gap-0.5 sm:gap-1 lg:gap-0.5 flex-nowrap min-w-0">
              {hasLink ? (
                <a
                  href={place.mapsUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  title="Lokasyonu Haritada Aç"
                  aria-label={`${place.name} - Lokasyonu haritada aç`}
                  className="h-8 w-8 sm:h-9 sm:w-9 lg:h-8 lg:w-8 xl:h-[30px] xl:w-[30px] shrink-0 inline-flex items-center justify-center rounded-xl border border-[var(--app-border)] bg-[var(--app-surface-soft)] text-emerald-700 dark:text-emerald-400 hover:bg-[var(--app-surface-subtle)] transition-colors"
                >
                  <MapPin className="w-4 h-4 xl:w-3.5 xl:h-3.5 shrink-0" />
                </a>
              ) : (actor || canDeletePlace) ? (
                <button
                  type="button"
                  onClick={() => onOpenDetail(place)}
                  title="Harita linki ekle"
                  aria-label={`${place.name} - Harita linki ekle`}
                  className="h-8 w-8 sm:h-9 sm:w-9 lg:h-8 lg:w-8 xl:h-[30px] xl:w-[30px] shrink-0 inline-flex items-center justify-center rounded-xl border border-dashed border-[var(--app-border)] bg-[var(--app-surface-soft)] text-slate-400 dark:text-zinc-400 hover:text-emerald-700 dark:hover:text-emerald-300 hover:border-emerald-400/60 transition-colors cursor-pointer"
                >
                  <MapPin className="w-4 h-4 xl:w-3.5 xl:h-3.5 shrink-0" />
                </button>
              ) : null}

              {telHref && (
                <a
                  href={telHref}
                  onClick={(e) => e.stopPropagation()}
                  title={`Ara: ${place.phone}`}
                  aria-label={`${place.name} - Ara (${place.phone})`}
                  className="h-8 w-8 sm:h-9 sm:w-9 lg:h-8 lg:w-8 xl:h-[30px] xl:w-[30px] shrink-0 inline-flex items-center justify-center rounded-xl border border-[var(--app-border)] bg-[var(--app-surface-soft)] text-teal-700 dark:text-teal-300 hover:bg-[var(--app-surface-subtle)] transition-colors"
                >
                  <Phone className="w-4 h-4 xl:w-3.5 xl:h-3.5 shrink-0" />
                </a>
              )}

              {hasPromoLink && primaryPromoUrl && (
                <a
                  href={primaryPromoUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={
                    extraPromoCount > 0
                      ? `${promoPlatform ? promoPlatform : 'Web'} bağlantısını aç (toplam ${validPromoUrls.length} sosyal medya linki)`
                      : promoPlatform
                        ? `${promoPlatform} bağlantısını aç`
                        : 'Web bağlantısını aç'
                  }
                  aria-label={
                    promoPlatform
                      ? `${place.name} - ${promoPlatform} bağlantısını aç`
                      : `${place.name} - bağlantıyı aç`
                  }
                  className={`relative h-8 sm:h-9 lg:h-8 xl:h-[30px] shrink-0 inline-flex items-center justify-center rounded-xl border border-[var(--app-border)] bg-[var(--app-surface-soft)] hover:bg-[var(--app-surface-subtle)] transition-colors ${
                    extraPromoCount > 0
                      ? 'px-1.5 gap-0.5'
                      : 'w-8 sm:w-9 lg:w-8 xl:w-[30px]'
                  }`}
                >
                  <PromoPlatformIcon
                    url={primaryPromoUrl}
                    className="w-4 h-4 xl:w-3.5 xl:h-3.5 shrink-0"
                  />
                  {extraPromoCount > 0 && (
                    <span className="text-[10px] font-semibold tabular-nums text-slate-600 dark:text-zinc-300">
                      +{extraPromoCount}
                    </span>
                  )}
                </a>
              )}

              <button
                type="button"
                onClick={() => onShare(place)}
                title="Paylaş"
                aria-label={`${place.name} mekânını paylaş`}
                className="h-8 w-8 sm:h-9 sm:w-9 lg:h-8 lg:w-8 xl:h-[30px] xl:w-[30px] shrink-0 inline-flex items-center justify-center rounded-xl border border-[var(--app-border)] bg-[var(--app-surface-soft)] text-slate-600 dark:text-zinc-300 hover:text-emerald-700 dark:hover:text-emerald-300 hover:bg-[var(--app-surface-subtle)] transition-colors cursor-pointer"
              >
                <Share2 className="w-4 h-4 xl:w-3.5 xl:h-3.5 shrink-0" />
              </button>

              {canToggleAsWishlist && (
                <button
                  type="button"
                  aria-pressed={isMarkedWishlist}
                  onClick={() => onToggleWishlist(place)}
                  title={
                    isMarkedWishlist
                      ? 'Gitmek İstiyorum listemde — kaldırmak için tıklayın'
                      : 'Gitmek İstiyorum listeme ekle'
                  }
                  aria-label={
                    isMarkedWishlist
                      ? `${place.name} kaydını Gitmek İstiyorum listemden çıkar`
                      : `${place.name} kaydını Gitmek İstiyorum olarak işaretle`
                  }
                  className={`h-8 w-8 sm:h-9 sm:w-9 lg:h-8 lg:w-8 xl:h-[30px] xl:w-[30px] shrink-0 inline-flex items-center justify-center rounded-xl border transition-colors active:scale-[0.96] cursor-pointer ${
                    isMarkedWishlist
                      ? 'bg-orange-500/15 dark:bg-orange-500/20 text-orange-600 dark:text-orange-300 border-orange-300 dark:border-orange-400/45 hover:bg-orange-500/25'
                      : 'bg-[var(--app-surface-soft)] text-slate-600 dark:text-zinc-300 border-[var(--app-border)] hover:text-orange-600 dark:hover:text-orange-300 hover:border-orange-300'
                  }`}
                >
                  {isMarkedWishlist ? (
                    <BookmarkCheck className="w-4 h-4 xl:w-3.5 xl:h-3.5 shrink-0" />
                  ) : (
                    <BookmarkPlus className="w-4 h-4 xl:w-3.5 xl:h-3.5 shrink-0" />
                  )}
                </button>
              )}
            </div>

            <div className="ml-auto flex items-center gap-0.5 sm:gap-1 lg:gap-0.5 shrink-0">
              {canDeletePlace && (
                <button
                  type="button"
                  onClick={() => onDelete(place.id, isWishlistOrigin)}
                  aria-label={`${place.name} kaydını sil`}
                  title="Kaydı Sil"
                  className="h-8 w-7 sm:h-9 sm:w-8 lg:h-8 lg:w-7 xl:h-[30px] xl:w-7 shrink-0 inline-flex items-center justify-center rounded-xl text-slate-400 dark:text-zinc-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-500/10 dark:hover:bg-rose-500/15 transition-colors cursor-pointer"
                >
                  <Trash2 className="w-4 h-4 xl:w-3.5 xl:h-3.5 shrink-0" />
                </button>
              )}

              <button
                type="button"
                onClick={() => onOpenDetail(place)}
                className={`h-8 sm:h-9 lg:h-8 xl:h-[30px] min-w-[66px] sm:min-w-[78px] lg:min-w-[68px] xl:min-w-[68px] shrink-0 px-2 sm:px-2.5 lg:px-2 xl:px-2 inline-flex items-center justify-center gap-0.5 rounded-xl border text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                  actor && isUnreviewed
                    ? 'border-emerald-600/35 bg-emerald-700 text-white hover:bg-emerald-800'
                    : 'border-[var(--app-border)] bg-[var(--app-surface-soft)] text-slate-800 dark:text-zinc-100 hover:bg-[var(--app-surface-subtle)] hover:text-emerald-700 dark:hover:text-emerald-300'
                }`}
              >
                <span>{actor && isUnreviewed ? 'Puanla' : 'Detay'}</span>
                <ChevronRight className="w-3.5 h-3.5 opacity-75 shrink-0" />
              </button>
            </div>
          </div>
        </div>
      </div>
    </article>
  );
};
