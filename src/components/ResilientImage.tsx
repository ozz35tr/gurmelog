import React, { useEffect, useRef, useState } from 'react';
import { ImageOff, RefreshCw } from 'lucide-react';
import { resolveDisplayImageUrl } from '../lib/imageUtils';

interface ResilientImageProps
  extends Omit<React.ImgHTMLAttributes<HTMLImageElement>, 'src' | 'onError'> {
  src: string;
  onPermanentError?: () => void;
  maxRetries?: number;
  showRetryFallback?: boolean;
}

function sanitizeImageSrc(raw: string): string {
  const trimmed = resolveDisplayImageUrl(raw);
  if (!trimmed) return '';
  if (
    trimmed.startsWith('https://') ||
    trimmed.startsWith('http://') ||
    trimmed.startsWith('/api/image?') ||
    trimmed.startsWith('/assets/') ||
    /^data:image\/(?:jpeg|jpg|png|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i.test(trimmed)
  ) {
    return trimmed;
  }
  return '';
}

function appendRetryParam(src: string, attempt: number): string {
  const sanitized = sanitizeImageSrc(src);
  if (!sanitized || attempt <= 0 || !sanitized.startsWith('/api/image?')) {
    return sanitized;
  }
  const sep = sanitized.includes('?') ? '&' : '?';
  return `${sanitized}${sep}retry=${attempt}`;
}

export const ResilientImage: React.FC<ResilientImageProps> = ({
  src,
  onPermanentError,
  maxRetries = 2,
  showRetryFallback = false,
  className,
  alt,
  ...rest
}) => {
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    setAttempt(0);
    setFailed(false);
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [src]);

  const resolvedSrc = sanitizeImageSrc(src);

  const handleError = () => {
    if (resolvedSrc.startsWith('/api/image?') && attempt < maxRetries) {
      const nextAttempt = attempt + 1;
      const delayMs = nextAttempt === 1 ? 600 : 1500;
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        setAttempt(nextAttempt);
      }, delayMs);
      return;
    }

    setFailed(true);
    onPermanentError?.();
  };

  if (failed && showRetryFallback) {
    return (
      <div
        role="button"
        tabIndex={0}
        onClick={(e) => {
          e.stopPropagation();
          setFailed(false);
          setAttempt((prev) => prev + 1);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            e.stopPropagation();
            setFailed(false);
            setAttempt((prev) => prev + 1);
          }
        }}
        title="Fotoğrafı yeniden yükle"
        className="w-full h-full flex flex-col items-center justify-center gap-1 bg-[var(--app-surface-subtle)] text-slate-500 dark:text-zinc-400 p-2 text-center cursor-pointer"
      >
        <ImageOff className="w-5 h-5 opacity-70" />
        <span className="inline-flex items-center gap-1 text-[10px] font-medium">
          <RefreshCw className="w-3 h-3" />
          Yenile
        </span>
      </div>
    );
  }

  return (
    <img
      {...rest}
      src={appendRetryParam(src, attempt)}
      alt={alt}
      onError={handleError}
      className={className}
    />
  );
};
