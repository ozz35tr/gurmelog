import { STORAGE_LIMITS } from '../types/place';

let cachedWebpSupport: boolean | null = null;

function supportsWebpEncoding(): boolean {
  if (cachedWebpSupport !== null) return cachedWebpSupport;
  if (typeof document === 'undefined') {
    cachedWebpSupport = false;
    return false;
  }
  try {
    const probe = document.createElement('canvas');
    probe.width = 1;
    probe.height = 1;
    cachedWebpSupport = probe.toDataURL('image/webp', 0.8).startsWith('data:image/webp');
  } catch {
    cachedWebpSupport = false;
  }
  return cachedWebpSupport;
}

function encodeCanvasImage(
  canvas: HTMLCanvasElement,
  quality: number,
  preferWebp: boolean
): string {
  if (preferWebp) {
    const webp = canvas.toDataURL('image/webp', quality);
    if (webp.startsWith('data:image/webp')) {
      return webp;
    }
  }
  return canvas.toDataURL('image/jpeg', quality);
}

function compressLoadedImage(
  img: HTMLImageElement,
  maxDimension: number,
  maxChars: number
): string {
  const hardLimit = Math.max(maxChars, STORAGE_LIMITS.MAX_IMAGE_CHARS);
  const scale = Math.min(1, maxDimension / Math.max(img.width, img.height));
  const width = Math.max(1, Math.round(img.width * scale));
  const height = Math.max(1, Math.round(img.height * scale));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Görsel işleme bağlamı oluşturulamadı.');
  }
  ctx.drawImage(img, 0, 0, width, height);

  const preferWebp = supportsWebpEncoding();
  let quality = 0.74;
  let result = encodeCanvasImage(canvas, quality, preferWebp);

  while (result.length > maxChars && quality > 0.36) {
    quality = Math.max(0.36, Number((quality - 0.08).toFixed(2)));
    result = encodeCanvasImage(canvas, quality, preferWebp);
    if (quality <= 0.36) break;
  }

  if (result.length > maxChars) {
    const smallCanvas = document.createElement('canvas');
    smallCanvas.width = Math.max(1, Math.round(width * 0.7));
    smallCanvas.height = Math.max(1, Math.round(height * 0.7));
    const sCtx = smallCanvas.getContext('2d');
    if (sCtx) {
      sCtx.drawImage(canvas, 0, 0, smallCanvas.width, smallCanvas.height);
      result = encodeCanvasImage(smallCanvas, 0.62, preferWebp);
      if (result.length > maxChars) {
        result = encodeCanvasImage(smallCanvas, 0.48, preferWebp);
      }
    }
  }

  if (result.length > hardLimit) {
    throw new Error('Görsel boyutu sıkıştırma sonrası bile çok büyük.');
  }

  return result;
}

/**
 * Compresses an uploaded image file to a WebP (or JPEG fallback) Data URL safely below storage limits.
 */
export async function compressImageFile(
  file: File,
  maxDimension = 640,
  maxChars = 55000
): Promise<string> {
  const isImageByType = file.type.startsWith('image/');
  const isImageByExt = /\.(jpe?g|png|webp|gif|heic|heif)$/i.test(file.name);
  if (!isImageByType && !isImageByExt) {
    throw new Error('Lütfen yalnızca görsel dosyası (JPG, PNG, WebP) seçin.');
  }

  const bitmapUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image();
      element.onload = () => resolve(element);
      element.onerror = () =>
        reject(
          new Error(
            'Görsel okunamadı. iPhone’da farklı bir fotoğraf seçmeyi veya Kamera ayarlarından "En Uyumlu" (JPG) formatını deneyin.'
          )
        );
      element.src = bitmapUrl;
    });

    return compressLoadedImage(img, maxDimension, maxChars);
  } finally {
    URL.revokeObjectURL(bitmapUrl);
  }
}

export async function compressImageDataUrl(
  dataUrl: string,
  maxDimension = 640,
  maxChars = 55000
): Promise<string> {
  const trimmed = dataUrl.trim();
  if (!trimmed.startsWith('data:image/')) {
    throw new Error('Geçersiz görsel verisi.');
  }

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const element = new Image();
    element.onload = () => resolve(element);
    element.onerror = () => reject(new Error('Otomatik getirilen fotoğraf yüklenemedi.'));
    element.src = trimmed;
  });

  return compressLoadedImage(img, maxDimension, maxChars);
}

