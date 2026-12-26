import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Camera, ClipboardPaste, ImagePlus, Loader2, X } from 'lucide-react';
import { auth } from '../lib/firebase';
import { compressAndUploadImageFile, compressImageFile } from '../lib/imageUtils';
import { ResilientImage } from './ResilientImage';
import { STORAGE_LIMITS } from '../types/place';

interface PhotoUploaderProps {
  photos: string[];
  onChange: (photos: string[]) => void;
  maxPhotos?: number;
  label?: string;
  enableGlobalPaste?: boolean;
  onProcessingChange?: (processing: boolean) => void;
}

export const PhotoUploader: React.FC<PhotoUploaderProps> = ({
  photos,
  onChange,
  maxPhotos = STORAGE_LIMITS.MAX_PHOTOS,
  label,
  enableGlobalPaste = true,
  onProcessingChange,
}) => {
  const galleryInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pasteHint, setPasteHint] = useState<string | null>(null);

  const photosRef = useRef(photos);
  photosRef.current = photos;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    onProcessingChange?.(isProcessing);
  }, [isProcessing, onProcessingChange]);

  const canAddMore = photos.length < maxPhotos;

  const processImageFiles = useCallback(
    async (fileList: File[]) => {
      if (fileList.length === 0) return;
      const currentPhotos = photosRef.current;
      const remaining = maxPhotos - currentPhotos.length;
      if (remaining <= 0) return;

      setError(null);
      setPasteHint(null);
      setIsProcessing(true);

      try {
        const selected = fileList.slice(0, remaining);
        const compressed: string[] = [];
        const isVerifiedSignedIn = Boolean(auth.currentUser && auth.currentUser.emailVerified);

        for (const file of selected) {
          const uploadedOrDataUrl = isVerifiedSignedIn
            ? await compressAndUploadImageFile(file)
            : await compressImageFile(file);
          compressed.push(uploadedOrDataUrl);
        }

        if (compressed.length > 0) {
          onChangeRef.current([...photosRef.current, ...compressed].slice(0, maxPhotos));
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Fotoğraf yüklenirken hata oluştu.');
      } finally {
        setIsProcessing(false);
        if (galleryInputRef.current) galleryInputRef.current.value = '';
        if (cameraInputRef.current) cameraInputRef.current.value = '';
      }
    },
    [maxPhotos]
  );

  const handleFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    await processImageFiles(Array.from(files));
  };

  const extractImagesFromClipboardData = (data: DataTransfer | null): File[] => {
    if (!data) return [];
    const files: File[] = [];

    if (data.items) {
      for (const item of Array.from(data.items)) {
        if (item.kind === 'file' && item.type.startsWith('image/')) {
          const file = item.getAsFile();
          if (file) files.push(file);
        }
      }
    }

    if (files.length === 0 && data.files) {
      for (const file of Array.from(data.files)) {
        if (file.type.startsWith('image/') || /\.(jpe?g|png|webp|gif)$/i.test(file.name)) {
          files.push(file);
        }
      }
    }

    return files;
  };

  const handlePasteEvent = (e: React.ClipboardEvent | ClipboardEvent) => {
    if (!canAddMore || isProcessing) return;
    if ('defaultPrevented' in e && e.defaultPrevented) return;
    const files = extractImagesFromClipboardData(e.clipboardData);
    if (files.length === 0) return;
    e.preventDefault();
    void processImageFiles(files);
  };

  useEffect(() => {
    if (!enableGlobalPaste || !canAddMore) return;
    const onDocPaste = (e: ClipboardEvent) => {
      if (e.defaultPrevented) return;
      const files = extractImagesFromClipboardData(e.clipboardData);
      if (files.length === 0) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      void processImageFiles(files);
    };
    document.addEventListener('paste', onDocPaste);
    return () => document.removeEventListener('paste', onDocPaste);
  }, [enableGlobalPaste, canAddMore, processImageFiles]);

  const handlePastePhotoFromClipboard = async () => {
    setError(null);
    setPasteHint(null);

    if (!navigator.clipboard?.read) {
      setPasteHint(
        'Tek dokunuşla görsel okuma bu tarayıcıda desteklenmiyor. Fotoğrafı kopyalayıp doğrudan Ctrl+V (veya bu alana Yapıştır) yapabilirsiniz.'
      );
      containerRef.current?.focus();
      return;
    }

    setIsProcessing(true);
    try {
      const items = await navigator.clipboard.read();
      const imageFiles: File[] = [];

      for (const item of items) {
        const imageType = item.types.find((t) => t.startsWith('image/'));
        if (!imageType) continue;
        const blob = await item.getType(imageType);
        const ext = imageType.split('/')[1]?.split(';')[0] || 'png';
        imageFiles.push(new File([blob], `clipboard-photo.${ext}`, { type: imageType }));
        if (imageFiles.length >= maxPhotos - photosRef.current.length) break;
      }

      if (imageFiles.length === 0) {
        setPasteHint(
          'Panoda kopyalanmış bir fotoğraf bulunamadı. Bir görseli/ekran görüntüsünü kopyalayıp tekrar deneyin veya Ctrl+V ile yapıştırın.'
        );
        return;
      }

      await processImageFiles(imageFiles);
    } catch {
      setPasteHint(
        'Tek tıkla pano erişimi bu tarayıcıda kısıtlı. Fotoğrafı doğrudan Ctrl+V (Mac’te Cmd+V) ile yapıştırabilirsiniz.'
      );
      containerRef.current?.focus();
    } finally {
      setIsProcessing(false);
    }
  };

  const removePhoto = (index: number) => {
    onChange(photos.filter((_, idx) => idx !== index));
  };

  return (
    <div
      ref={containerRef}
      tabIndex={-1}
      onPaste={(e) => handlePasteEvent(e)}
      className="space-y-2.5 outline-none"
    >
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium text-slate-600 dark:text-zinc-300">
          {label || `Fotoğraflar (en fazla ${maxPhotos})`}
        </span>
        <span className="font-mono text-xs text-slate-400 dark:text-zinc-400 tabular-nums">
          {photos.length}/{maxPhotos}
        </span>
      </div>

      {photos.length > 0 && (
        <div className="grid grid-cols-3 gap-2.5">
          {photos.map((src, idx) => (
            <div
              key={idx}
              className="relative aspect-[4/3] rounded-xl overflow-hidden border border-[var(--app-border)] bg-[var(--app-surface-subtle)]"
            >
              <ResilientImage
                src={src}
                alt={`Yüklenen fotoğraf ${idx + 1}`}
                referrerPolicy="no-referrer"
                loading="lazy"
                decoding="async"
                showRetryFallback
                className="w-full h-full object-cover"
              />
              <button
                type="button"
                onClick={() => removePhoto(idx)}
                aria-label="Fotoğrafı kaldır"
                className="absolute top-1.5 right-1.5 w-8 h-8 rounded-full bg-slate-900/75 text-white flex items-center justify-center hover:bg-slate-900 transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          ))}
        </div>
      )}

      {canAddMore && (
        <div className="space-y-1.5">
          <div className="grid grid-cols-3 gap-1.5">
            <input
              ref={galleryInputRef}
              type="file"
              accept="image/*"
              multiple
              className="hidden"
              onChange={(e) => void handleFiles(e.target.files)}
            />
            <input
              ref={cameraInputRef}
              type="file"
              accept="image/*"
              capture="environment"
              className="hidden"
              onChange={(e) => void handleFiles(e.target.files)}
            />

            <button
              type="button"
              disabled={isProcessing}
              title="Galeriden Seç"
              aria-label="Galeriden Seç"
              onClick={() => galleryInputRef.current?.click()}
              className="min-h-[36px] flex items-center justify-center gap-1 px-2 py-1.5 rounded-lg border border-emerald-400/80 dark:border-emerald-400/50 bg-emerald-50 dark:bg-emerald-500/15 text-emerald-900 dark:text-emerald-100 text-[11px] font-semibold hover:bg-emerald-100 dark:hover:bg-emerald-500/25 shadow-xs transition-colors disabled:opacity-50 whitespace-nowrap"
            >
              {isProcessing ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-700 dark:text-emerald-300 shrink-0" />
              ) : (
                <ImagePlus className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-300 shrink-0" />
              )}
              <span>Seç</span>
            </button>

            <button
              type="button"
              disabled={isProcessing}
              title="Kamera ile Çek"
              aria-label="Kamera ile Çek"
              onClick={() => cameraInputRef.current?.click()}
              className="min-h-[36px] flex items-center justify-center gap-1 px-2 py-1.5 rounded-lg border border-sky-400/80 dark:border-sky-400/50 bg-sky-50 dark:bg-sky-500/15 text-sky-900 dark:text-sky-100 text-[11px] font-semibold hover:bg-sky-100 dark:hover:bg-sky-500/25 shadow-xs transition-colors disabled:opacity-50 whitespace-nowrap"
            >
              <Camera className="w-3.5 h-3.5 text-sky-700 dark:text-sky-300 shrink-0" />
              <span>Çek</span>
            </button>

            <button
              type="button"
              disabled={isProcessing}
              title="Panodan Yapıştır"
              aria-label="Panodan Yapıştır"
              onClick={() => void handlePastePhotoFromClipboard()}
              className="min-h-[36px] flex items-center justify-center gap-1 px-2 py-1.5 rounded-lg border border-violet-400/80 dark:border-violet-400/50 bg-violet-50 dark:bg-violet-500/15 text-violet-900 dark:text-violet-100 text-[11px] font-semibold hover:bg-violet-100 dark:hover:bg-violet-500/25 shadow-xs transition-colors disabled:opacity-50 whitespace-nowrap"
            >
              <ClipboardPaste className="w-3.5 h-3.5 text-violet-700 dark:text-violet-300 shrink-0" />
              <span>Yapıştır</span>
            </button>
          </div>
          <p className="text-[11px] text-slate-500 dark:text-zinc-400">
            Kopyaladığınız bir fotoğrafı <strong>Yapıştır</strong> veya <strong>Ctrl+V</strong> ile ekleyebilirsiniz.
          </p>
        </div>
      )}

      {pasteHint && (
        <p className="text-[11px] text-slate-600 dark:text-zinc-300 bg-[var(--app-surface-subtle)] border border-[var(--app-border)] rounded-lg px-2.5 py-1.5">
          {pasteHint}
        </p>
      )}

      {error && (
        <p className="text-xs text-rose-600 dark:text-rose-400 font-medium" role="alert">
          {error}
        </p>
      )}
    </div>
  );
};
