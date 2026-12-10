import type { PlaceItem } from '../types/place';
import { haversineDistanceKm, normalizeTurkishSearchText } from './mapsLink';

export type DuplicateMatchStrength = 'exact' | 'strong' | 'branch_or_similar';

export interface DuplicatePlaceCandidate {
  place: PlaceItem;
  strength: DuplicateMatchStrength;
  reason: string;
}

const GENERIC_PLACE_WORDS = new Set([
  // Mekân / işletme türleri ve sıfatları
  'restoran',
  'restorani',
  'restaurant',
  'lokanta',
  'lokantasi',
  'cafe',
  'kafe',
  'bistro',
  'pastane',
  'pastanesi',
  'firin',
  'firini',
  'bufe',
  'bufesi',
  'bar',
  'pub',
  'mekan',
  'mekani',
  'usta',
  'ustasi',
  'yeri',
  'evi',
  'mutfak',
  'mutfagi',
  'isletme',
  'isletmesi',
  'salonu',
  'dunyasi',
  'sarayi',
  'diyari',
  'merkezi',
  'bahcesi',
  'kosesi',
  'duragi',
  'fabrikasi',
  'kulubu',
  'atolyesi',
  'house',
  'kitchen',
  'corner',
  'express',
  'meshur',
  'tarihi',
  'yoresel',
  'meshur',
  'yemek',
  'yemekleri',
  'sofra',
  'sofrasi',
  'ocakbasi',
  'mangal',
  'izgara',
  'kasap',
  'kasabi',
  'sarkuteri',
  'gida',
  'ticaret',
  'sube',
  'subesi',
  // Yemek / ürün / mutfak tanımlayıcıları (aynı semtte birden fazla bağımsız işletme paylaşabilir)
  'cig',
  'kofte',
  'kofteci',
  'koftecisi',
  'doner',
  'donerci',
  'donercisi',
  'iskender',
  'kebap',
  'kebapci',
  'kebapcisi',
  'pide',
  'pideci',
  'pidecisi',
  'lahmacun',
  'kokorec',
  'kokorecci',
  'kokoreccisi',
  'tantuni',
  'midye',
  'midyeci',
  'kumpir',
  'borek',
  'borekci',
  'borekcisi',
  'corba',
  'corbaci',
  'corbacisi',
  'pilav',
  'pilavci',
  'tost',
  'tostcu',
  'burger',
  'hamburger',
  'pizza',
  'pizzaci',
  'balik',
  'balikci',
  'balikcisi',
  'tavuk',
  'tavukcu',
  'tatli',
  'tatlici',
  'tatlicisi',
  'baklava',
  'baklavaci',
  'kunefe',
  'kadayif',
  'dondurma',
  'dondurmaci',
  'kahve',
  'kahveci',
  'kahvecisi',
  'kahvalti',
  'simit',
  'simitci',
  'durum',
  'durumcu',
  'sucuk',
  'mantı',
  'manti',
  'steak',
  'sushi',
]);

function normalizeNameForComparison(value: string): string {
  return normalizeTurkishSearchText(value)
    .replace(/['’"`.,\-–—/&()+]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenizeWords(normalized: string): string[] {
  return normalized
    .split(/\s+/)
    .filter((w) => w.length >= 2);
}

function tokenizeBrandWords(normalized: string, areaTokens: Set<string>): string[] {
  return tokenizeWords(normalized).filter(
    (w) => w.length >= 3 && !GENERIC_PLACE_WORDS.has(w) && !areaTokens.has(w)
  );
}

function normalizeUrlForComparison(rawUrl?: string | null): string {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    const path = parsed.pathname.replace(/\/+$/, '');
    const importantParams = ['q', 'query', 'cid', 'ftid', 'place_id'];
    const kept: string[] = [];
    for (const key of importantParams) {
      const val = parsed.searchParams.get(key);
      if (val) kept.push(`${key}=${val.trim().toLowerCase()}`);
    }
    return `${host}${path}${kept.length ? `?${kept.join('&')}` : ''}`;
  } catch {
    return trimmed.toLowerCase().replace(/\/+$/, '');
  }
}

function tokenizeArea(area?: string | null): string[] {
  return normalizeTurkishSearchText(area || '')
    .split(/[\s,./\-–—()]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);
}

function areasOverlap(areaA?: string | null, areaB?: string | null): 'same' | 'different' | 'unknown' {
  const tokensA = tokenizeArea(areaA);
  const tokensB = tokenizeArea(areaB);
  if (tokensA.length === 0 || tokensB.length === 0) return 'unknown';

  const setB = new Set(tokensB);
  for (const t of tokensA) {
    if (setB.has(t)) return 'same';
  }
  return 'different';
}

function collectNormalizedUrls(primary?: string | null, secondary?: string | null): string[] {
  const list: string[] = [];
  for (const raw of [primary, secondary]) {
    const norm = normalizeUrlForComparison(raw);
    if (norm && !list.includes(norm)) {
      list.push(norm);
    }
  }
  return list;
}

export interface DuplicateCheckInput {
  name: string;
  locationArea?: string;
  mapsUrl?: string;
  resolvedMapsUrl?: string;
  promoUrl?: string;
  lat?: number | null;
  lng?: number | null;
}

const STRENGTH_RANK: Record<DuplicateMatchStrength, number> = {
  exact: 3,
  strong: 2,
  branch_or_similar: 1,
};

export function findPotentialDuplicatePlaces(
  existingPlaces: PlaceItem[],
  input: DuplicateCheckInput,
  maxResults = 3
): DuplicatePlaceCandidate[] {
  const cleanInputName = normalizeNameForComparison(input.name);
  const inputUrls = collectNormalizedUrls(input.mapsUrl, input.resolvedMapsUrl);
  const cleanInputPromoUrl = normalizeUrlForComparison(input.promoUrl);
  const hasInputCoords =
    typeof input.lat === 'number' &&
    typeof input.lng === 'number' &&
    Number.isFinite(input.lat) &&
    Number.isFinite(input.lng);

  if (cleanInputName.length < 3 && inputUrls.length === 0 && !cleanInputPromoUrl && !hasInputCoords) {
    return [];
  }

  const inputAreaTokens = tokenizeArea(input.locationArea);
  const matches: DuplicatePlaceCandidate[] = [];

  for (const place of existingPlaces) {
    let bestStrength: DuplicateMatchStrength | null = null;
    let bestReason = '';

    const setMatch = (strength: DuplicateMatchStrength, reason: string) => {
      if (!bestStrength || STRENGTH_RANK[strength] > STRENGTH_RANK[bestStrength]) {
        bestStrength = strength;
        bestReason = reason;
      }
    };

    // --- Signal 1: Google Maps URL relation ---
    const placeUrlNorm = normalizeUrlForComparison(place.mapsUrl);
    const mapsRelation: 'same' | 'different' | 'unknown' =
      inputUrls.length > 0 && placeUrlNorm
        ? inputUrls.some((u) => u === placeUrlNorm)
          ? 'same'
          : 'different'
        : 'unknown';

    // --- Signal 2: Social / Promo URL relation ---
    const placePromoUrls = Array.from(
      new Set(
        [
          ...(place.promoUrl ? [place.promoUrl] : []),
          ...((place.promoLinks || []).map((item) => item.url) || []),
        ]
          .map((u) => normalizeUrlForComparison(u))
          .filter(Boolean)
      )
    );
    const promoSame =
      Boolean(cleanInputPromoUrl) &&
      placePromoUrls.some((u) => u.toLowerCase() === cleanInputPromoUrl.toLowerCase());

    // --- Signal 3: Coordinate proximity ---
    let distKm: number | null = null;
    if (
      hasInputCoords &&
      typeof place.lat === 'number' &&
      typeof place.lng === 'number' &&
      Number.isFinite(place.lat) &&
      Number.isFinite(place.lng)
    ) {
      distKm = haversineDistanceKm(
        input.lat as number,
        input.lng as number,
        place.lat,
        place.lng
      );
    }

    const coordsFarApart = distKm !== null && distKm > 0.25;
    const coordsSameSpot = distKm !== null && distKm <= 0.08;
    const coordsVeryClose = distKm !== null && distKm > 0.08 && distKm <= 0.2;

    // --- Signal 4: Area relation ---
    const areaRelation = areasOverlap(input.locationArea, place.locationArea);

    // --- Signal 5: Name & distinctive brand comparison ---
    const cleanPlaceName = normalizeNameForComparison(place.name);
    let nameRelation: 'identical' | 'brand_match' | 'none' = 'none';

    if (cleanInputName.length >= 3 && cleanPlaceName.length >= 3) {
      if (cleanInputName === cleanPlaceName) {
        nameRelation = 'identical';
      } else {
        const combinedAreaSet = new Set<string>([
          ...inputAreaTokens,
          ...tokenizeArea(place.locationArea),
        ]);
        const brandInputWords = tokenizeBrandWords(cleanInputName, combinedAreaSet);
        const brandPlaceWords = tokenizeBrandWords(cleanPlaceName, combinedAreaSet);
        const brandShared = brandInputWords.filter((w) => brandPlaceWords.includes(w));

        if (brandInputWords.length > 0 && brandPlaceWords.length > 0) {
          // Both names have distinctive non-generic brand words:
          // They only match if their distinctive brand words actually align.
          const allInputBrandsInPlace = brandInputWords.every((w) => brandPlaceWords.includes(w));
          const allPlaceBrandsInInput = brandPlaceWords.every((w) => brandInputWords.includes(w));
          const hasMultiBrandOverlap = brandShared.length >= 2;
          const hasSingleStrongBrandMatch =
            brandShared.length === 1 &&
            brandShared[0].length >= 4 &&
            (allInputBrandsInPlace || allPlaceBrandsInInput);

          if (hasMultiBrandOverlap || hasSingleStrongBrandMatch) {
            nameRelation = 'brand_match';
          }
        } else if (brandInputWords.length === 0 && brandPlaceWords.length === 0) {
          // Both names consist purely of generic words (e.g. "Çiğ Köfte Evi" vs "Çiğ Köfte"):
          // Compare full normalized tokens only when neither introduces a unique brand word.
          const allInput = tokenizeWords(cleanInputName).filter((w) => !combinedAreaSet.has(w));
          const allPlace = tokenizeWords(cleanPlaceName).filter((w) => !combinedAreaSet.has(w));
          const sharedAll = allInput.filter((w) => allPlace.includes(w));
          if (
            allInput.length > 0 &&
            allPlace.length > 0 &&
            sharedAll.length === Math.min(allInput.length, allPlace.length)
          ) {
            nameRelation = 'brand_match';
          }
        }
      }
    }

    // --- Holistic multi-signal decision ---
    const locationConfirmedDifferent =
      coordsFarApart || (mapsRelation === 'different' && !coordsSameSpot && !coordsVeryClose);

    // 1. Exact Google Maps link
    if (mapsRelation === 'same') {
      setMatch('exact', 'Aynı Google Haritalar bağlantısı');
    }

    // 2. Exact Social / Instagram link (unless coordinates prove they are far apart branches)
    if (promoSame) {
      if (coordsFarApart) {
        setMatch('branch_or_similar', 'Aynı sosyal medya bağlantısı, farklı konum (şube olabilir)');
      } else {
        setMatch('exact', 'Aynı sosyal medya / Instagram bağlantısı');
      }
    }

    // 3. Coordinate proximity cross-checked with name and Maps link
    if (coordsSameSpot) {
      if (mapsRelation === 'different' && nameRelation === 'none') {
        setMatch(
          'branch_or_similar',
          'Çok yakın konum (~80 m içinde) farklı isimli ve farklı linkli bir kayıt var'
        );
      } else {
        setMatch('exact', 'Aynı konum (~80 m içinde)');
      }
    } else if (coordsVeryClose && nameRelation !== 'none') {
      setMatch(
        nameRelation === 'identical' ? 'strong' : 'branch_or_similar',
        'Çok yakın konum (~200 m içinde) ve benzer mekân adı'
      );
    }

    // 4. Name + Area evaluated together with Google Maps / Coordinate signals
    if (nameRelation === 'identical') {
      if (locationConfirmedDifferent) {
        setMatch(
          'branch_or_similar',
          `Aynı mekân adı, ancak farklı harita konumu (${place.locationArea || 'farklı şube olabilir'})`
        );
      } else if (areaRelation === 'same') {
        setMatch('exact', 'Aynı mekân adı ve aynı bölge');
      } else if (areaRelation === 'unknown') {
        setMatch('strong', 'Aynı mekân adı sistemde kayıtlı');
      } else {
        setMatch(
          'branch_or_similar',
          `Aynı isim, farklı bölge (${place.locationArea || 'diğer şube olabilir'})`
        );
      }
    } else if (nameRelation === 'brand_match') {
      if (locationConfirmedDifferent) {
        setMatch(
          'branch_or_similar',
          `Benzer marka adı, ancak farklı harita konumu (${place.locationArea || 'şube olabilir'})`
        );
      } else if (areaRelation === 'same') {
        setMatch('strong', 'Benzer mekân adı ve aynı bölge');
      } else if (areaRelation === 'different') {
        setMatch(
          'branch_or_similar',
          `Benzer isim, farklı bölge (${place.locationArea || 'şube olabilir'})`
        );
      } else {
        setMatch('branch_or_similar', 'Benzer isimde mevcut kayıt');
      }
    }

    if (bestStrength) {
      matches.push({
        place,
        strength: bestStrength,
        reason: bestReason,
      });
    }
  }

  matches.sort((a, b) => {
    const rankDiff = STRENGTH_RANK[b.strength] - STRENGTH_RANK[a.strength];
    if (rankDiff !== 0) return rankDiff;
    return b.place.updatedAt - a.place.updatedAt;
  });

  return matches.slice(0, maxResults);
}
