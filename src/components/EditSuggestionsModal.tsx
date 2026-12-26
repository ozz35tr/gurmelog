import React, { useEffect, useState } from 'react';
import {
  ArrowRight,
  Check,
  Clock,
  ExternalLink,
  Loader2,
  MessageSquareText,
  Phone,
  RefreshCw,
  ShieldCheck,
  X,
} from 'lucide-react';
import { formatFriendlyFirestoreError } from '../lib/firebase';
import { fetchEditSuggestions, reviewPlaceEditSuggestion } from '../lib/tursoService';
import { getCategoryLabel, type PlaceEditSuggestion } from '../types/place';
import { MissingPhonesPanel } from './MissingPhonesPanel';

interface EditSuggestionsModalProps {
  open: boolean;
  onClose: () => void;
  onOpenPlace?: (placeId: string) => void;
  onChanged?: (pendingCount: number) => void;
  onPhonesUpdated?: (updates: Array<{ placeId: string; phone: string }>) => void;
}

function formatSuggestionTime(ts: number): string {
  if (!ts) return '';
  const diffMs = Math.max(0, Date.now() - ts);
  const mins = Math.floor(diffMs / 60000);
  if (mins < 1) return 'az önce';
  if (mins < 60) return `${mins} dk önce`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} sa önce`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days} gün önce`;
  return new Date(ts).toLocaleDateString('tr-TR', {
    day: 'numeric',
    month: 'short',
  });
}

export const EditSuggestionsModal: React.FC<EditSuggestionsModalProps> = ({
  open,
  onClose,
  onOpenPlace,
  onChanged,
  onPhonesUpdated,
}) => {
  const [tab, setTab] = useState<'suggestions' | 'phones'>('suggestions');
  const [items, setItems] = useState<PlaceEditSuggestion[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actingId, setActingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [missingPhoneCount, setMissingPhoneCount] = useState<number | null>(null);
  const [phonesBusy, setPhonesBusy] = useState(false);

  const loadSuggestions = async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchEditSuggestions();
      setItems(data.suggestions);
      onChanged?.(data.pendingCount);
    } catch (err) {
      setError(formatFriendlyFirestoreError(err, 'Bekleyen öneriler yüklenemedi.'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    setFeedback(null);
    void loadSuggestions();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !actingId && !phonesBusy) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose, actingId, phonesBusy]);

  if (!open) return null;

  const isAnyBusy = Boolean(actingId) || phonesBusy;

  const handleDecision = async (suggestion: PlaceEditSuggestion, decision: 'approve' | 'reject') => {
    if (actingId) return;
    setActingId(suggestion.id);
    setError(null);
    setFeedback(null);
    try {
      await reviewPlaceEditSuggestion(suggestion.id, decision);
      const nextItems = items.filter((it) => it.id !== suggestion.id);
      setItems(nextItems);
      onChanged?.(nextItems.length);
      setFeedback(
        decision === 'approve'
          ? `"${suggestion.placeName}" için öneri onaylandı ve uygulandı.`
          : `"${suggestion.placeName}" için öneri reddedildi.`
      );
    } catch (err) {
      setError(formatFriendlyFirestoreError(err, 'İşlem tamamlanamadı.'));
    } finally {
      setActingId(null);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="edit-suggestions-title"
      className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center bg-black/55 backdrop-blur-xs p-0 sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget && !isAnyBusy) onClose();
      }}
    >
      <div className="w-full sm:max-w-xl max-h-[86dvh] flex flex-col rounded-t-3xl sm:rounded-2xl bg-[var(--app-surface)] border border-[var(--app-border)] shadow-2xl overflow-hidden pb-[env(safe-area-inset-bottom,0px)]">
        <div className="flex items-center justify-between gap-3 px-4 py-3.5 border-b border-[var(--app-border)] shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <ShieldCheck className="w-4.5 h-4.5 text-emerald-700 dark:text-emerald-400 shrink-0" />
            <div className="min-w-0">
              <h2
                id="edit-suggestions-title"
                className="text-sm font-semibold text-slate-900 dark:text-zinc-100 truncate"
              >
                Yönetim Paneli
              </h2>
              <p className="text-[11px] text-slate-500 dark:text-zinc-400 truncate">
                {tab === 'suggestions'
                  ? 'Kilitli mekân türü ve ürün çeşidi değişiklik talepleri'
                  : 'Eksik telefon numaralarını tara, doğrula ve kaydet'}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            {tab === 'suggestions' && (
              <button
                type="button"
                onClick={() => void loadSuggestions()}
                disabled={loading || Boolean(actingId)}
                aria-label="Yenile"
                className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-xl text-slate-500 dark:text-zinc-400 hover:bg-[var(--app-surface-subtle)] disabled:opacity-40 cursor-pointer"
              >
                <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Kapat"
              className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-xl text-slate-500 dark:text-zinc-400 hover:bg-[var(--app-surface-subtle)] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-1.5 px-4 py-2 border-b border-[var(--app-border)] bg-[var(--app-surface-soft)] shrink-0">
          <button
            type="button"
            onClick={() => setTab('suggestions')}
            className={`min-h-[34px] inline-flex items-center justify-center gap-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
              tab === 'suggestions'
                ? 'bg-[var(--app-surface)] text-slate-900 dark:text-zinc-100 border border-[var(--app-border)] shadow-2xs'
                : 'text-slate-500 dark:text-zinc-400 hover:text-slate-800 dark:hover:text-zinc-200'
            }`}
          >
            <Clock className="w-3.5 h-3.5" />
            <span>Öneriler</span>
            {items.length > 0 && (
              <span className="inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded-full bg-amber-500/15 text-amber-800 dark:text-amber-300 text-[10px] font-bold">
                {items.length}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setTab('phones')}
            className={`min-h-[34px] inline-flex items-center justify-center gap-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
              tab === 'phones'
                ? 'bg-[var(--app-surface)] text-slate-900 dark:text-zinc-100 border border-[var(--app-border)] shadow-2xs'
                : 'text-slate-500 dark:text-zinc-400 hover:text-slate-800 dark:hover:text-zinc-200'
            }`}
          >
            <Phone className="w-3.5 h-3.5" />
            <span>Eksik Telefonlar</span>
            {missingPhoneCount !== null && (
              <span
                className={`inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded-full text-[10px] font-bold ${
                  missingPhoneCount > 0
                    ? 'bg-emerald-600/15 text-emerald-800 dark:text-emerald-300'
                    : 'bg-slate-200 dark:bg-zinc-700 text-slate-600 dark:text-zinc-300'
                }`}
              >
                {missingPhoneCount}
              </span>
            )}
          </button>
        </div>

        <MissingPhonesPanel
          active={tab === 'phones'}
          onClose={onClose}
          onOpenPlace={onOpenPlace}
          onCountChange={setMissingPhoneCount}
          onPhonesUpdated={onPhonesUpdated}
          onBusyChange={setPhonesBusy}
        />

        {tab === 'suggestions' && (
        <div className="flex-1 overflow-y-auto p-4 space-y-3">
          {error && (
            <div className="rounded-xl bg-rose-50 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-500/30 px-3 py-2 text-xs text-rose-800 dark:text-rose-200">
              {error}
            </div>
          )}
          {feedback && (
            <div className="rounded-xl bg-emerald-50 dark:bg-emerald-500/15 border border-emerald-200 dark:border-emerald-500/30 px-3 py-2 text-xs text-emerald-800 dark:text-emerald-200">
              {feedback}
            </div>
          )}

          {loading && items.length === 0 ? (
            <div className="py-10 flex items-center justify-center gap-2 text-xs text-slate-500 dark:text-zinc-400">
              <Loader2 className="w-4 h-4 animate-spin text-emerald-700 dark:text-emerald-400" />
              <span>Öneriler yükleniyor...</span>
            </div>
          ) : items.length === 0 ? (
            <div className="py-10 text-center space-y-1.5">
              <Clock className="w-6 h-6 mx-auto text-slate-400 dark:text-zinc-500" />
              <p className="text-sm font-semibold text-slate-700 dark:text-zinc-200">
                Bekleyen öneri yok
              </p>
              <p className="text-xs text-slate-500 dark:text-zinc-400">
                Kullanıcılar kilitli alanlarda değişiklik önerdiğinde burada listelenir.
              </p>
            </div>
          ) : (
            items.map((item) => {
              const isBusy = actingId === item.id;
              return (
                <div
                  key={item.id}
                  className="rounded-xl bg-[var(--app-surface-soft)] border border-[var(--app-border)] p-3 space-y-2.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <button
                        type="button"
                        onClick={() => {
                          onClose();
                          onOpenPlace?.(item.placeId);
                        }}
                        className="inline-flex items-center gap-1 text-sm font-semibold text-slate-900 dark:text-zinc-100 hover:text-emerald-700 dark:hover:text-emerald-400 text-left cursor-pointer"
                      >
                        <span className="truncate">{item.placeName}</span>
                        <ExternalLink className="w-3 h-3 shrink-0 opacity-70" />
                      </button>
                      <p className="text-[11px] text-slate-500 dark:text-zinc-400">
                        Öneren: <span className="font-medium text-slate-700 dark:text-zinc-300">{item.requesterName}</span>
                        {item.updatedAt ? ` · ${formatSuggestionTime(item.updatedAt)}` : ''}
                      </p>
                    </div>
                  </div>

                  <div className="space-y-1.5 text-xs">
                    {item.suggestedCategory && (
                      <div className="flex flex-wrap items-center gap-1.5 rounded-lg bg-[var(--app-surface)] border border-[var(--app-border)] px-2.5 py-1.5">
                        <span className="font-semibold text-slate-600 dark:text-zinc-300">Mekân Türü:</span>
                        <span className="text-slate-500 dark:text-zinc-400 line-through">
                          {getCategoryLabel(item.currentCategory)}
                        </span>
                        <ArrowRight className="w-3 h-3 text-emerald-700 dark:text-emerald-400 shrink-0" />
                        <span className="font-semibold text-emerald-800 dark:text-emerald-300">
                          {getCategoryLabel(item.suggestedCategory)}
                        </span>
                      </div>
                    )}

                    {item.suggestedCuisineTypes !== null && (
                      <div className="flex flex-col gap-1 rounded-lg bg-[var(--app-surface)] border border-[var(--app-border)] px-2.5 py-1.5">
                        <span className="font-semibold text-slate-600 dark:text-zinc-300">Ürün Çeşidi:</span>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-slate-500 dark:text-zinc-400 line-through">
                            {item.currentCuisineTypes.length > 0
                              ? item.currentCuisineTypes.join(', ')
                              : 'Belirtilmedi'}
                          </span>
                          <ArrowRight className="w-3 h-3 text-emerald-700 dark:text-emerald-400 shrink-0" />
                          <span className="font-semibold text-emerald-800 dark:text-emerald-300">
                            {item.suggestedCuisineTypes.length > 0
                              ? item.suggestedCuisineTypes.join(', ')
                              : 'Temizle'}
                          </span>
                        </div>
                      </div>
                    )}

                    {item.note && (
                      <div className="flex items-start gap-1.5 text-[11px] text-slate-600 dark:text-zinc-300 pt-0.5">
                        <MessageSquareText className="w-3.5 h-3.5 text-slate-400 dark:text-zinc-500 shrink-0 mt-0.5" />
                        <span className="leading-relaxed">{item.note}</span>
                      </div>
                    )}
                  </div>

                  <div className="flex items-center justify-end gap-2 pt-0.5">
                    <button
                      type="button"
                      disabled={Boolean(actingId)}
                      onClick={() => void handleDecision(item, 'reject')}
                      className="min-h-[34px] inline-flex items-center gap-1 px-3 rounded-lg border border-[var(--app-border)] bg-[var(--app-surface)] text-xs font-semibold text-slate-600 dark:text-zinc-300 hover:bg-rose-50 hover:text-rose-700 hover:border-rose-200 dark:hover:bg-rose-500/15 dark:hover:text-rose-300 disabled:opacity-50 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                      <span>Reddet</span>
                    </button>
                    <button
                      type="button"
                      disabled={Boolean(actingId)}
                      onClick={() => void handleDecision(item, 'approve')}
                      className="min-h-[34px] inline-flex items-center gap-1 px-3.5 rounded-lg bg-emerald-700 text-white text-xs font-semibold hover:bg-emerald-800 disabled:opacity-50 cursor-pointer"
                    >
                      {isBusy ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Check className="w-3.5 h-3.5" />
                      )}
                      <span>Onayla</span>
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
        )}
      </div>
    </div>
  );
};
