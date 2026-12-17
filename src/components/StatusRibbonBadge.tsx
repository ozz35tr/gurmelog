import React, { useId } from 'react';

export type StatusRibbonVariant = 'visited' | 'wishlist' | 'explore';
export type StatusRibbonPosition = 'top-right' | 'bottom-right';

interface StatusRibbonBadgeProps {
  variant: StatusRibbonVariant;
  position?: StatusRibbonPosition;
  compact?: boolean;
  className?: string;
}

interface RibbonPalette {
  label: string;
  surfaceColor: string;
  foldColor: string;
  strokeColor: string;
  textColor: string;
}

const RIBBON_PALETTES: Record<StatusRibbonVariant, RibbonPalette> = {
  visited: {
    label: 'GİTTİM',
    surfaceColor: '#93c5fd',
    foldColor: '#3b82f6',
    strokeColor: 'rgba(30, 64, 175, 0.28)',
    textColor: '#041322',
  },
  wishlist: {
    label: 'GİDİLECEK',
    surfaceColor: '#fdba74',
    foldColor: '#ea580c',
    strokeColor: 'rgba(154, 52, 18, 0.28)',
    textColor: '#1a0902',
  },
  explore: {
    label: 'KEŞFET',
    surfaceColor: '#bef264',
    foldColor: '#65a30d',
    strokeColor: 'rgba(63, 98, 18, 0.30)',
    textColor: '#071802',
  },
};

export const StatusRibbonBadge: React.FC<StatusRibbonBadgeProps> = ({
  variant,
  position = 'top-right',
  compact = false,
  className = '',
}) => {
  const rawId = useId();
  const safeId = rawId.replace(/[^a-zA-Z0-9_-]/g, '');
  const palette = RIBBON_PALETTES[variant];
  const isLongLabel = palette.label.length > 7;
  const isBottomRight = position === 'bottom-right';

  // 104x104 vector coordinate system where the card's corner sits 8 units inside
  // the top/bottom & right edge so both ends arch smoothly over and curl behind.
  const boxSize = compact ? 80 : isBottomRight ? 86 : 94;
  const overhang = compact || isBottomRight ? 6 : 7;
  const shadowFilterId = `ribbon-shadow-${safeId}`;

  const positionStyle: React.CSSProperties = isBottomRight
    ? { bottom: -overhang, right: -overhang, width: boxSize, height: boxSize }
    : { top: -overhang, right: -overhang, width: boxSize, height: boxSize };

  return (
    <div
      aria-label={`Durum: ${palette.label}`}
      title={palette.label}
      style={positionStyle}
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
          <filter id={shadowFilterId} x="-15%" y="-15%" width="130%" height="130%">
            <feDropShadow
              dx="-1.2"
              dy={isBottomRight ? '-1.8' : '2.4'}
              stdDeviation="2.1"
              floodColor="#020617"
              floodOpacity="0.32"
            />
          </filter>
        </defs>

        {isBottomRight ? (
          <>
            {/* Bottom-left curved fold-under flap tucked behind card's bottom border */}
            <path
              d="M 11.5 95.5 C 12 100.4, 15.5 102.8, 20 102.8 L 26.5 102.8 L 23.5 95.5 Z"
              fill={palette.foldColor}
            />

            {/* Top-right curved fold-under flap tucked behind card's right border */}
            <path
              d="M 95.5 11.5 C 100.4 12, 102.8 15.5, 102.8 20 L 102.8 26.5 L 95.5 23.5 Z"
              fill={palette.foldColor}
            />

            {/* Front 3D curved diagonal ribbon band (bottom-right symmetry) */}
            <g filter={`url(#${shadowFilterId})`}>
              <path
                d="M 22 96
                   L 17 101
                   C 15.5 102.5, 17 102.8, 20.5 102.8
                   L 44.5 102.8
                   C 48 102.8, 50.5 101.5, 56 96
                   L 96 56
                   C 101.5 50.5, 102.8 48, 102.8 44.5
                   L 102.8 20.5
                   C 102.8 17, 102.5 15.5, 101 17
                   L 96 22
                   Z"
                fill={palette.surfaceColor}
                stroke={palette.strokeColor}
                strokeWidth="0.65"
              />
              {/* Subtle highlight along upper-facing edge */}
              <path
                d="M 22.6 95.4 L 95.4 22.6"
                stroke="rgba(255, 255, 255, 0.44)"
                strokeWidth="0.75"
                strokeLinecap="round"
              />
            </g>

            {/* High-contrast dark label centered cleanly along the -45° bottom-right band */}
            <text
              x="67.5"
              y="67.5"
              transform="rotate(-45 67.5 67.5)"
              textAnchor="middle"
              dy="0.35em"
              fill={palette.textColor}
              style={{
                fontFamily: 'var(--font-display, ui-sans-serif, system-ui, -apple-system, sans-serif)',
                fontSize: isLongLabel
                  ? compact
                    ? '9.3px'
                    : '9.6px'
                  : compact
                    ? '10.6px'
                    : '11.2px',
                fontWeight: 800,
                letterSpacing: isLongLabel ? '0.045em' : '0.075em',
              }}
            >
              {palette.label}
            </text>
          </>
        ) : (
          <>
            {/* Top-left curved fold-under flap tucked behind card's top border */}
            <path
              d="M 11.5 8.5 C 12 3.6, 15.5 1.2, 20 1.2 L 26.5 1.2 L 23.5 8.5 Z"
              fill={palette.foldColor}
            />

            {/* Bottom-right curved fold-under flap tucked behind card's right border */}
            <path
              d="M 95.5 92.5 C 100.4 92, 102.8 88.5, 102.8 84 L 102.8 77.5 L 95.5 80.5 Z"
              fill={palette.foldColor}
            />

            {/* Front 3D curved diagonal ribbon band (solid pastel fill + subtle specular edge) */}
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
                fill={palette.surfaceColor}
                stroke={palette.strokeColor}
                strokeWidth="0.65"
              />
              <path
                d="M 19.5 2 L 44.5 2 C 47.6 2, 50 3.2, 55.2 8.4 L 95.6 48.8 C 100.8 54, 102 56.4, 102 59.5 L 102 82.5"
                stroke="rgba(255, 255, 255, 0.48)"
                strokeWidth="0.75"
                strokeLinecap="round"
              />
            </g>

            {/* High-contrast dark label centered cleanly along the 45° top-right band */}
            <text
              x="67.5"
              y="36.5"
              transform="rotate(45 67.5 36.5)"
              textAnchor="middle"
              dy="0.35em"
              fill={palette.textColor}
              style={{
                fontFamily: 'var(--font-display, ui-sans-serif, system-ui, -apple-system, sans-serif)',
                fontSize: isLongLabel
                  ? compact
                    ? '9.3px'
                    : '9.6px'
                  : compact
                    ? '10.6px'
                    : '11.2px',
                fontWeight: 800,
                letterSpacing: isLongLabel ? '0.045em' : '0.075em',
              }}
            >
              {palette.label}
            </text>
          </>
        )}
      </svg>
    </div>
  );
};
