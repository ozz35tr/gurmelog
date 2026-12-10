export type AppTheme = 'black' | 'gray' | 'light';

export const DEFAULT_THEME: AppTheme = 'black';
export const THEME_STORAGE_KEY = 'gourmand_theme_v1';

export interface ThemeOptionMeta {
  id: AppTheme;
  label: string;
  description: string;
  swatchHex: string;
  ringHex: string;
  themeColorMeta: string;
}

export const THEME_OPTIONS: ThemeOptionMeta[] = [
  {
    id: 'black',
    label: 'Siyah',
    description: 'Göz yormayan koyu siyah (Varsayılan)',
    swatchHex: '#09090b',
    ringHex: '#3f3f46',
    themeColorMeta: '#09090b',
  },
  {
    id: 'gray',
    label: 'Gri',
    description: 'Yumuşak koyu gri ton',
    swatchHex: '#262930',
    ringHex: '#64748b',
    themeColorMeta: '#262930',
  },
  {
    id: 'light',
    label: 'Açık',
    description: 'Klasik aydınlık görünüm',
    swatchHex: '#f8fafc',
    ringHex: '#cbd5e1',
    themeColorMeta: '#047857',
  },
];

export function isValidTheme(value: unknown): value is AppTheme {
  return value === 'black' || value === 'gray' || value === 'light';
}

export function getStoredTheme(): AppTheme {
  if (typeof window === 'undefined') return DEFAULT_THEME;
  try {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (isValidTheme(saved)) {
      return saved;
    }
  } catch {
    // Ignore storage read errors in restricted contexts
  }
  return DEFAULT_THEME;
}

export function applyTheme(theme: AppTheme, persist = true): void {
  if (typeof document !== 'undefined') {
    const root = document.documentElement;
    root.dataset.theme = theme;
    root.classList.toggle('dark', theme === 'black' || theme === 'gray');
    root.classList.toggle('theme-black', theme === 'black');
    root.classList.toggle('theme-gray', theme === 'gray');

    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      const option = THEME_OPTIONS.find((item) => item.id === theme);
      metaTheme.setAttribute('content', option?.themeColorMeta || '#09090b');
    }
  }

  if (persist && typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Ignore storage write errors
    }
  }
}
