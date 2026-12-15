import React, { useId } from 'react';

export type StampVariant = 'visited' | 'wishlist' | 'explore';

interface StatusStampProps {
  variant: StampVariant;
  className?: string;
}

const STAMP_META: Record<StampVariant, { label: string; colorClass: string }> = {
  visited: {
    label: 'GİTTİM',
    colorClass: 'text-blue-700 dark:text-sky-400 opacity-[0.28] dark:opacity-[0.36]',
  },
  wishlist: {
    label: 'GİDİLECEK',
    colorClass: 'text-orange-600 dark:text-orange-400 opacity-[0.30] dark:opacity-[0.36]',
  },
  explore: {
    label: 'KEŞFET',
    colorClass: 'text-slate-700 dark:text-zinc-300 opacity-[0.24] dark:opacity-[0.30]',
  },
};

function starPoints(cx: number, cy: number, outerR: number, innerR: number): string {
  const pts: string[] = [];
  for (let i = 0; i < 10; i++) {
    const angle = -Math.PI / 2 + (i * Math.PI) / 5;
    const r = i % 2 === 0 ? outerR : innerR;
    pts.push(`${(cx + r * Math.cos(angle)).toFixed(2)},${(cy + r * Math.sin(angle)).toFixed(2)}`);
  }
  return pts.join(' ');
}

export const StatusStamp: React.FC<StatusStampProps> = ({ variant, className = '' }) => {
  const uid = useId().replace(/:/g, '');
  const topArcId = `stamp-top-${uid}`;
  const bottomArcId = `stamp-btm-${uid}`;
  const grungeMaskId = `stamp-mask-${uid}`;
  const ringsCutoutMaskId = `stamp-rings-${uid}`;

  const { label, colorClass } = STAMP_META[variant];
  const isLong = label.length > 7;

  return (
    <svg
      viewBox="0 0 120 120"
      aria-hidden="true"
      className={`select-none pointer-events-none ${colorClass} ${className}`}
    >
      <defs>
        <path id={topArcId} d="M 24,60 A 36,36 0 1,1 96,60" />
        <path id={bottomArcId} d="M 16.5,60 A 43.5,43.5 0 1,0 103.5,60" />
        <mask id={grungeMaskId}>
          <rect x="0" y="0" width="120" height="120" fill="white" />
          <g fill="black" opacity="0.55">
            <circle cx="19" cy="36" r="1.1" />
            <circle cx="31" cy="18" r="0.9" />
            <circle cx="48" cy="11" r="1.2" />
            <circle cx="72" cy="13" r="0.8" />
            <circle cx="94" cy="24" r="1.1" />
            <circle cx="106" cy="43" r="1.0" />
            <circle cx="107" cy="76" r="1.2" />
            <circle cx="93" cy="96" r="0.9" />
            <circle cx="67" cy="108" r="1.1" />
            <circle cx="39" cy="105" r="1.0" />
            <circle cx="20" cy="87" r="1.2" />
            <circle cx="12" cy="64" r="0.9" />
            <rect x="26" y="54" width="3" height="1.2" rx="0.5" transform="rotate(-14 26 54)" />
            <rect x="57" y="49" width="3.5" height="1.1" rx="0.5" transform="rotate(18 57 49)" />
            <rect x="85" y="61" width="3" height="1.2" rx="0.5" transform="rotate(-10 85 61)" />
            <rect x="42" y="69" width="2.8" height="1.1" rx="0.5" transform="rotate(12 42 69)" />
          </g>
        </mask>
        <mask id={ringsCutoutMaskId}>
          <rect x="0" y="0" width="120" height="120" fill="white" />
          <rect x="4" y="45.5" width="112" height="29" rx="2.5" fill="black" />
        </mask>
      </defs>

      <g mask={`url(#${grungeMaskId})`} transform="rotate(-14 60 60)">
        {/* Rings masked out behind the center stamp bar so background stays transparent */}
        <g mask={`url(#${ringsCutoutMaskId})`}>
          <circle cx="60" cy="60" r="53" fill="none" stroke="currentColor" strokeWidth="3.6" />
          <circle cx="60" cy="60" r="48" fill="none" stroke="currentColor" strokeWidth="1.4" />
          <circle cx="60" cy="60" r="29" fill="none" stroke="currentColor" strokeWidth="1.8" />
          <circle cx="60" cy="60" r="25.5" fill="none" stroke="currentColor" strokeWidth="1.0" />
        </g>

        {/* Top & bottom curved labels */}
        <text
          fill="currentColor"
          fontSize="11"
          fontWeight="800"
          letterSpacing={isLong ? '1.0' : '2.2'}
          fontFamily="ui-sans-serif, system-ui, -apple-system, sans-serif"
        >
          <textPath href={`#${topArcId}`} startOffset="50%" textAnchor="middle">
            {label}
          </textPath>
        </text>
        <text
          fill="currentColor"
          fontSize="11"
          fontWeight="800"
          letterSpacing={isLong ? '1.0' : '2.2'}
          fontFamily="ui-sans-serif, system-ui, -apple-system, sans-serif"
        >
          <textPath href={`#${bottomArcId}`} startOffset="50%" textAnchor="middle">
            {label}
          </textPath>
        </text>

        {/* Upper & lower 3 stars */}
        <polygon points={starPoints(47, 40.5, 2.3, 1.0)} fill="currentColor" />
        <polygon points={starPoints(60, 38, 3.3, 1.45)} fill="currentColor" />
        <polygon points={starPoints(73, 40.5, 2.3, 1.0)} fill="currentColor" />

        <polygon points={starPoints(47, 79.5, 2.3, 1.0)} fill="currentColor" />
        <polygon points={starPoints(60, 82, 3.3, 1.45)} fill="currentColor" />
        <polygon points={starPoints(73, 79.5, 2.3, 1.0)} fill="currentColor" />

        {/* Center horizontal stamp bar */}
        <rect
          x="5"
          y="46.5"
          width="110"
          height="27"
          rx="2.5"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.8"
        />
        <rect
          x="8"
          y="49.5"
          width="104"
          height="21"
          rx="1.2"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.0"
        />
        <text
          x="60"
          y="60.5"
          fill="currentColor"
          fontSize={isLong ? '13.5' : '16.5'}
          fontWeight="900"
          letterSpacing={isLong ? '0.6' : '1.4'}
          textAnchor="middle"
          dominantBaseline="central"
          fontFamily="ui-sans-serif, system-ui, -apple-system, sans-serif"
        >
          {label}
        </text>
      </g>
    </svg>
  );
};
