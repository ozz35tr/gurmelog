import type { PlaceItem } from '../types/place';

export type PinTone = 'favorite' | 'visited' | 'wishlist' | 'neutral';

export interface PlaceMapEntry {
  place: PlaceItem;
  distanceKm: number | null;
}

export interface MappedEntry extends PlaceMapEntry {
  lat: number;
  lng: number;
  tone: PinTone;
  isWishlistPlace: boolean;
  isMyReviewed: boolean;
  isMarkedWishlist: boolean;
  isFavorited: boolean;
}

export interface MapCameraHandle {
  zoomIn: () => void;
  zoomOut: () => void;
  fitAll: (targetEntries: MappedEntry[], userCoords: { lat: number; lng: number } | null) => void;
  panToUser: (userCoords: { lat: number; lng: number }) => void;
  focusEntry: (entry: MappedEntry) => void;
}

export const DEFAULT_CENTER: [number, number] = [39.9255, 32.8662]; // Türkiye merkezi
export const DEFAULT_ZOOM = 6;

export function getPinPalette(tone: PinTone, hasRating: boolean) {
  if (tone === 'favorite') {
    return { bg: '#e11d48', border: '#ffffff', text: '#ffffff' };
  }
  if (tone === 'wishlist') {
    return { bg: '#ea580c', border: '#ffffff', text: '#ffffff' };
  }
  if (tone === 'visited') {
    return { bg: '#0284c7', border: '#ffffff', text: '#ffffff' };
  }
  if (hasRating) {
    return { bg: '#047857', border: '#ffffff', text: '#ffffff' };
  }
  return { bg: '#475569', border: '#ffffff', text: '#ffffff' };
}

export function getClusterColor(items: MappedEntry[]): string {
  const counts: Record<PinTone, number> = {
    favorite: 0,
    visited: 0,
    wishlist: 0,
    neutral: 0,
  };
  for (const item of items) {
    counts[item.tone] += 1;
  }

  if (counts.favorite > 0 && counts.favorite >= items.length / 2) {
    return '#e11d48';
  }
  if (counts.wishlist > 0 && counts.wishlist >= items.length / 2) {
    return '#ea580c';
  }
  if (counts.visited > 0 && counts.visited >= items.length / 2) {
    return '#0284c7';
  }
  return '#047857';
}
