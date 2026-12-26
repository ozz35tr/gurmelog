import React, { useEffect, useRef, useState } from 'react';
import { Camera, ImagePlus, Loader2, Receipt, X } from 'lucide-react';
import { auth } from '../lib/firebase';
import {
  compressAndUploadImageFile,
  compressImageFile,
} from '../lib/imageUtils';
import { ResilientImage } from './ResilientImage';
import { STORAGE_LIMITS } from '../types/place';

interface ReceiptUploaderProps {
  receiptImage: string;
  receiptNote: string;
  onImageChange: (nextImage: string) => void;
  onNoteChange: (nextNote: string) => void;
  onProcessingChange?: (processing: boolean) => void;
}

export const ReceiptUploader: React.FC<ReceiptUploaderProps> = ({
  receiptImage,
  receiptNote,
  onImageChange,
  onNoteChange,
  onProcessingChange,
}) => {
  const galleryInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    onProcessingChange?.(isProcessing);
  }, [isProcessing, onProcessingChange]);

  const handleFile = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setError(null);
    setIsProcessing(true);

    try {
      const isVerifiedSignedIn = Boolean(auth.currentUser && auth.currentUser.emailVerified);
      const nextImage = isVerifiedSignedIn
        ? await compressAndUploadImageFile(files[0])
        : await compressImageFile(files[0]);
      onImageChange(nextImage);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Belge yüklenirken hata oluştu.');
    } finally {
      setIsProcessing(false);
      if (galleryInputRef.current) galleryInputRef.current.value = '';
      if (cameraInputRef.current) cameraInputRef.current.value = '';
    }
  };

  return (
    <div className="rounded-xl bg-[var(--app-surface-soft)] border border-[var(--app-border)] p-3.5 space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-zinc-200">
          <Receipt className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400 shrink-0" />
          <span>
            Adisyon / Fiş / Fiyat Bilgisi{' '}
            <span className="font-normal text-slate-500 dark:text-zinc-400">(İsteğe Bağlı)</span>
          </span>
        </span>
        {receiptImage && (
          <button
            type="button"
            onClick={() => onImageChange('')}
            className="text-[11px] font-medium text-rose-600 dark:text-rose-400 hover:underline"
          >
            Belgeyi Kaldır
          </button>
        )}
      </div>

      {receiptImage ? (
        <div className="relative w-32 aspect-[4/3] rounded-xl overflow-hidden border border-[var(--app-border)] bg-[var(--app-surface)]">
          <ResilientImage
            src={receiptImage}
            alt="Adisyon veya ödeme belgesi"
            referrerPolicy="no-referrer"
            showRetryFallback
            className="w-full h-full object-cover"
          />
          <button
            type="button"
            onClick={() => onImageChange('')}
            aria-label="Belgeyi kaldır"
            className="absolute top-1.5 right-1.5 w-7 h-7 rounded-full bg-slate-900/75 text-white flex items-center justify-center hover:bg-slate-900 transition-colors"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-2">
          <input
            ref={galleryInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(e) => void handleFile(e.target.files)}
          />
          <input
            ref={cameraInputRef}
            type="file"
            accept="image/*"
            capture="environment"
            className="hidden"
            onChange={(e) => void handleFile(e.target.files)}
          />

          <button
            type="button"
            disabled={isProcessing}
            onClick={() => galleryInputRef.current?.click()}
            className="min-h-[42px] flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl border border-emerald-400/80 dark:border-emerald-400/50 bg-emerald-50 dark:bg-emerald-500/15 text-emerald-900 dark:text-emerald-100 text-xs font-semibold hover:bg-emerald-100 dark:hover:bg-emerald-500/25 shadow-xs transition-colors disabled:opacity-50"
          >
            {isProcessing ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-700 dark:text-emerald-300" />
            ) : (
              <ImagePlus className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-300" />
            )}
            <span>Fiş / Fatura Seç</span>
          </button>

          <button
            type="button"
            disabled={isProcessing}
            onClick={() => cameraInputRef.current?.click()}
            className="min-h-[42px] flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl border border-sky-400/80 dark:border-sky-400/50 bg-sky-50 dark:bg-sky-500/15 text-sky-900 dark:text-sky-100 text-xs font-semibold hover:bg-sky-100 dark:hover:bg-sky-500/25 shadow-xs transition-colors disabled:opacity-50"
          >
            <Camera className="w-3.5 h-3.5 text-sky-700 dark:text-sky-300" />
            <span>Kamera ile Çek</span>
          </button>
        </div>
      )}

      <div>
        <input
          type="text"
          maxLength={STORAGE_LIMITS.RECEIPT_NOTE_MAX}
          value={receiptNote}
          onChange={(e) => onNoteChange(e.target.value)}
          placeholder="Ödeme/tutar notu (Örn: 2 kişi 950 TL, kart)"
          className="w-full min-h-[40px] px-3 py-1.5 rounded-xl border border-[var(--app-border-strong)] bg-[var(--app-surface)] text-sm sm:text-xs text-slate-900 dark:text-zinc-100 placeholder:text-slate-400 dark:placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-emerald-600"
        />
      </div>

      {error && (
        <p className="text-xs text-rose-600 dark:text-rose-400 font-medium" role="alert">
          {error}
        </p>
      )}
    </div>
  );
};
