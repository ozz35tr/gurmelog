import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Contrast, Moon, Sun } from 'lucide-react';
import { THEME_OPTIONS, type AppTheme } from '../lib/theme';

interface ThemeSwitcherProps {
  theme: AppTheme;
  onChange: (theme: AppTheme) => void;
}

function ThemeIcon({ theme, className }: { theme: AppTheme; className?: string }) {
  switch (theme) {
    case 'black':
      return <Moon className={className} />;
    case 'gray':
      return <Contrast className={className} />;
    case 'light':
      return <Sun className={className} />;
  }
}

export const ThemeSwitcher: React.FC<ThemeSwitcherProps> = ({ theme, onChange }) => {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [menuPos, setMenuPos] = useState<{ top: number; left: number; width: number }>({
    top: 64,
    left: 12,
    width: 272,
  });
  const currentMeta = THEME_OPTIONS.find((opt) => opt.id === theme) ?? THEME_OPTIONS[0];

  const updateMenuPosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger || typeof window === 'undefined') return;
    const rect = trigger.getBoundingClientRect();
    const margin = 12;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const width = Math.min(280, Math.max(220, vw - margin * 2));
    // Align right edge with trigger on wider screens, but clamp safely inside viewport on narrow mobile screens
    const desiredLeft = rect.right - width;
    const clampedLeft = Math.max(margin, Math.min(desiredLeft, vw - width - margin));
    const estimatedMenuHeight = 236;
    const top = Math.max(margin, Math.min(rect.bottom + 8, vh - estimatedMenuHeight - margin));
    setMenuPos({ top, left: clampedLeft, width });
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    updateMenuPosition();
  }, [open, updateMenuPosition]);

  useEffect(() => {
    if (!open) return;

    const handlePointerDown = (e: MouseEvent | TouchEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target)) return;
      if (menuRef.current?.contains(target)) return;
      setOpen(false);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
      }
    };

    const handleViewportChange = () => {
      updateMenuPosition();
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('touchstart', handlePointerDown, { passive: true });
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', handleViewportChange);
    window.addEventListener('scroll', handleViewportChange, { passive: true });
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('touchstart', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', handleViewportChange);
      window.removeEventListener('scroll', handleViewportChange);
    };
  }, [open, updateMenuPosition]);

  return (
    <div className="relative shrink-0">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Görünüm teması: ${currentMeta.label}`}
        title={`Tema: ${currentMeta.label} (Değiştir)`}
        className="h-[38px] sm:h-[40px] inline-flex items-center gap-1.5 px-2 sm:px-2.5 rounded-xl border border-[var(--app-border)] bg-[var(--app-surface)] text-slate-700 dark:text-zinc-200 hover:bg-[var(--app-surface-subtle)] active:scale-95 text-xs font-semibold transition-all whitespace-nowrap shrink-0 cursor-pointer"
      >
        <ThemeIcon theme={theme} className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400 shrink-0" />
        <span className="hidden sm:inline">{currentMeta.label}</span>
        <span
          aria-hidden="true"
          className="w-2.5 h-2.5 rounded-full border shrink-0"
          style={{
            backgroundColor: currentMeta.swatchHex,
            borderColor: currentMeta.ringHex,
          }}
        />
      </button>

      {open &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            onClick={() => setOpen(false)}
            className="fixed inset-0 z-[70] flex items-end justify-center bg-slate-900/55 dark:bg-black/70 backdrop-blur-sm sm:bg-transparent sm:dark:bg-transparent sm:backdrop-blur-none sm:pointer-events-none animate-ios-backdrop sm:animate-none"
          >
            <div
              ref={menuRef}
              role="menu"
              aria-label="Görünüm teması seçimi"
              onClick={(e) => e.stopPropagation()}
              style={
                {
                  '--menu-top': `${menuPos.top}px`,
                  '--menu-left': `${menuPos.left}px`,
                  '--menu-width': `${menuPos.width}px`,
                } as React.CSSProperties
              }
              className="w-full sm:pointer-events-auto sm:fixed sm:top-[var(--menu-top)] sm:left-[var(--menu-left)] sm:w-[var(--menu-width)] rounded-t-3xl sm:rounded-2xl border-t border-x sm:border border-[var(--app-border)] bg-[var(--app-surface)] shadow-2xl sm:shadow-xl px-4 pt-3 pb-safe sm:p-1.5 animate-ios-sheet sm:animate-none"
            >
              <div className="sm:hidden pb-3 flex justify-center">
                <div className="w-11 h-1.5 rounded-full bg-slate-300 dark:bg-zinc-600" />
              </div>
              <div className="px-2 sm:px-2.5 pb-2 sm:py-1.5 border-b border-[var(--app-border)] mb-1.5 sm:mb-1">
                <p className="text-xs sm:text-[11px] font-semibold text-slate-600 dark:text-zinc-300">
                  Görünüm Rengi
                </p>
              </div>
              <div className="space-y-1 sm:space-y-0.5">
                {THEME_OPTIONS.map((option) => {
                  const selected = option.id === theme;
                  return (
                    <button
                      key={option.id}
                      type="button"
                      role="menuitemradio"
                      aria-checked={selected}
                      onClick={() => {
                        onChange(option.id);
                        setOpen(false);
                      }}
                      className={`w-full min-h-[48px] sm:min-h-[44px] flex items-center justify-between gap-2.5 px-3 sm:px-2.5 py-2 rounded-2xl sm:rounded-xl text-left active:scale-95 transition-all cursor-pointer ${
                        selected
                          ? 'bg-emerald-50 text-emerald-900 dark:bg-emerald-500/15 dark:text-emerald-300'
                          : 'text-slate-700 dark:text-zinc-200 hover:bg-[var(--app-surface-subtle)]'
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span
                          aria-hidden="true"
                          className="w-5 h-5 rounded-lg border shrink-0 shadow-2xs flex items-center justify-center"
                          style={{
                            backgroundColor: option.swatchHex,
                            borderColor: option.ringHex,
                          }}
                        >
                          <ThemeIcon
                            theme={option.id}
                            className={`w-3 h-3 ${
                              option.id === 'light' ? 'text-slate-700' : 'text-zinc-200'
                            }`}
                          />
                        </span>
                        <div className="min-w-0">
                          <p className="text-xs font-semibold leading-tight">{option.label}</p>
                          <p className="text-[11px] text-slate-500 dark:text-zinc-400 leading-snug mt-0.5">
                            {option.description}
                          </p>
                        </div>
                      </div>
                      {selected && (
                        <Check className="w-4 h-4 text-emerald-700 dark:text-emerald-400 shrink-0" />
                      )}
                    </button>
                  );
                })}
              </div>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="sm:hidden mt-3 w-full min-h-[46px] rounded-2xl bg-[var(--app-surface-subtle)] text-sm font-semibold text-slate-700 dark:text-zinc-200 active:scale-95 transition-all"
              >
                Vazgeç
              </button>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
};
