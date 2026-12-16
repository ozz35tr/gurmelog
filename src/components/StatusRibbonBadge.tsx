import React, { useId } from 'react';

export type StatusRibbonVariant = 'visited' | 'wishlist' | 'explore';

interface StatusRibbonBadgeProps {
  variant: StatusRibbonVariant;
  compact?: boolean;
  className?: string;
}

interface RibbonPalette {
  label: string;
  edgeStop: string;
  midStop: string;
  crestStop: string;
  foldLight: string;
  foldDark: string;
  strokeColor: string;
  textColor: string;
}

const RIBBON_PALETTES: Record<StatusRibbonVariant, RibbonPalette> = {
  visited: {
    label: 'GİTTİM',
    edgeStop: '#0284c7',
    midStop: '#38bdf8',
    crestStop: '#7dd3fc',
    foldLight: '#075985',
    foldDark: '#0c4a6e',
    strokeColor: 'rgba(7, 89, 133, 0.35)',
    textColor: '#041322',
  },
  wishlist: {
    label: 'GİDİCEM',
    edgeStop: '#ea580c',
    midStop: '#fb923c',
    crestStop: '#fdba74',
    foldLight: '#9a3412',
    foldDark: '#7c2d12',
    strokeColor: 'rgba(154, 52, 18, 0.35)',
    textColor: '#1a0902',
  },
  explore: {
    label: 'KEŞFET',
    edgeStop: '#65a30d',
    midStop: '#a3ff12',
    crestStop: '#d9ff66',
    foldLight: '#3f6212',
    foldDark: '#365314',
    strokeColor: 'rgba(63, 98, 18, 0.38)',
    textColor: '#071802',
  },
};

export const StatusRibbonBadge: React.FC<StatusRibbonBadgeProps> = ({
  variant,
  compact = false,
  className = '',
}) => {
  const rawId = useId();
  const safeId = rawId.replace(/[^a-zA-Z0-9_-]/g, '');
  const palette = RIBBON_PALETTES[variant];

  // 104x104 vector coordinate system where the card's top-right corner sits at (96, 8).
  // The 8-unit overhang lets both ends arch smoothly over and curl behind the card edges.
  const boxSize = compact ? 80 : 94;
  const overhang = compact ? 6 : 7;

  const bandGradId = `ribbon-band-${safeId}`;
  const foldTopGradId = `ribbon-fold-top-${safeId}`;
  const foldRightGradId = `ribbon-fold-right-${safeId}`;
  const shadowFilterId = `ribbon-shadow-${safeId}`;

  return (
    <div
      aria-label={`Durum: ${palette.label}`}
      title={palette.label}
      style={{
        top: -overhang,
        right: -overhang,
        width: boxSize,
        height: boxSize,
      }}
      className={`pointer-events-none select-none absolute z-20 ${className}`}
    >
      <svg
        viewBox="0 0 104 104"
        width={boxSize}
        height={boxSize}
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className="w-full h-full overflow-visible block"
      >
        <defs>
          <linearGradient id={bandGradId} x1="16" y1="2" x2="102" y2="88" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor={palette.edgeStop} />
            <stop offset="22%" stopColor={palette.midStop} />
            <stop offset="50%" stopColor={palette.crestStop} />
            <stop offset="78%" stopColor={palette.midStop} />
            <stop offset="100%" stopColor={palette.edgeStop} />
          </linearGradient>

          <linearGradient id={foldTopGradId} x1="12" y1="1.5" x2="23" y2="8.5" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor={palette.foldLight} />
            <stop offset="100%" stopColor={palette.foldDark} />
          </linearGradient>

          <linearGradient id={foldRightGradId} x1="102.5" y1="81" x2="95.5" y2="92" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor={palette.foldLight} />
            <stop offset="100%" stopColor={palette.foldDark} />
          </linearGradient>

          <filter id={shadowFilterId} x="-15%" y="-15%" width="130%" height="130%">
            <feDropShadow dx="-1.2" dy="2.4" stdDeviation="2.2" floodColor="#020617" floodOpacity="0.34" />
          </filter>
        </defs>

        {/* Top-left curved fold-under flap tucked behind card's top border */}
        <path
          d="M 11.5 8.5 C 12 3.6, 15.5 1.2, 20 1.2 L 26.5 1.2 L 23.5 8.5 Z"
          fill={`url(#${foldTopGradId})`}
        />

        {/* Bottom-right curved fold-under flap tucked behind card's right border */}
        <path
          d="M 95.5 92.5 C 100.4 92, 102.8 88.5, 102.8 84 L 102.8 77.5 L 95.5 80.5 Z"
          fill={`url(#${foldRightGradId})`}
        />

        {/* Front 3D curved diagonal ribbon band with soft crest highlights and drop shadow */}
        <g filter={`url(#${shadowFilterId})`}>
          <path
            d="M 22 8
               L 17 3
               C 15.5 1.5, 17 1.2, 20.5 1.2
               L 44.5 1.2
               C 48 1.2, 50.5 2.5, 56 8
               L 96 48
               C 101.5 53.5, 102.8 56, 102.8 59.5
               L 102.8 83.5
               C 102.8 87, 102.5 88.5, 101 87
               L 96 82
               Z"
            fill={`url(#${bandGradId})`}
            stroke={palette.strokeColor}
            strokeWidth="0.65"
          />
          {/* Subtle top specular ridge highlight for satin/vinyl 3D depth */}
          <path
            d="M 19.5 2 L 44.5 2 C 47.6 2, 50 3.2, 55.2 8.4 L 95.6 48.8 C 100.8 54, 102 56.4, 102 59.5 L 102 82.5"
            stroke="rgba(255, 255, 255, 0.42)"
            strokeWidth="0.75"
            strokeLinecap="round"
          />
        </g>

        {/* High-contrast dark label centered cleanly along the 45° ribbon band */}
        <text
          x="67.5"
          y="36.5"
          transform="rotate(45 67.5 36.5)"
          textAnchor="middle"
          dy="0.35em"
          fill={palette.textColor}
          style={{
            fontFamily: 'var(--font-display, ui-sans-serif, system-ui, -apple-system, sans-serif)',
            fontSize: compact ? '10.8px' : '11.2px',
            fontWeight: 800,
            letterSpacing: '0.075em',
          }}
        >
          {palette.label}
        </text>
      </svg>
    </div>
  );
};
