import React from 'react';

interface GurmeLogLogoProps {
  /** 'desktop' renders 640x192 full lockup with subtitle; 'mobile' renders 320x96 compact lockup without subtitle */
  variant?: 'desktop' | 'mobile';
  /** 'solid' renders on #2E3239 slate background; 'transparent' omits background for seamless header blending */
  surface?: 'solid' | 'transparent';
  className?: string;
}

/**
 * Responsive crisp vector GurmeLog brand mark.
 * - Pin icon: #FFFFFF teardrop loop + #FF451A seamless V polygon + 2 concentric #FF451A signal arcs + 3-prong diagonal #FFFFFF fork.
 * - Divider: Crisp vertical #FFFFFF bar.
 * - Wordmark: Geometric bold lowercase "gurme" (#FFFFFF) + "log" (#FF451A) with a pixel-locked pin tip under 'o'.
 * - Subtitle (desktop only): SemiBold "Lezzet Rehberi & Günlüğü" (#FFFFFF).
 */
export const GurmeLogPinIcon: React.FC<{ className?: string }> = ({ className = 'w-10 h-10' }) => (
  <svg
    viewBox="8 8 140 176"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
    className={`shrink-0 ${className}`}
  >
    <path
      d="M 54.22 134.00 L 33.57 107.09 A 56.00 56.00 0 1 1 122.43 107.09 L 101.78 134.00"
      fill="none"
      stroke="#FFFFFF"
      strokeWidth="12.2"
      strokeLinecap="butt"
      strokeLinejoin="round"
    />
    <path
      d="M 49.38 137.71 L 78.00 175.02 L 106.62 137.71 L 96.94 130.29 L 78.00 154.98 L 59.06 130.29 Z"
      fill="#FF451A"
    />
    <path
      d="M 72.96 41.64 A 36.40 36.40 0 0 1 109.27 80.58"
      fill="none"
      stroke="#FF451A"
      strokeWidth="10"
      strokeLinecap="round"
    />
    <path
      d="M 72.96 55.08 A 22.96 22.96 0 0 1 95.86 79.64"
      fill="none"
      stroke="#FF451A"
      strokeWidth="9.2"
      strokeLinecap="round"
    />
    <g transform="translate(72.96 83.08) rotate(-45) scale(0.9333)">
      <path
        d="M -5.2 34 L -5.2 8 C -5.2 0 -17.0 -2.5 -17.0 -14.0 L -17.0 -18.0 L 17.0 -18.0 L 17.0 -14.0 C 17.0 -2.5 5.2 0 5.2 8 L 5.2 34 A 5.2 5.2 0 0 1 -5.2 34 Z"
        fill="#FFFFFF"
      />
      <rect x="-17" y="-41" width="7.4" height="27.5" rx="3.7" fill="#FFFFFF" />
      <rect x="-3.7" y="-42.5" width="7.4" height="29" rx="3.7" fill="#FFFFFF" />
      <rect x="9.6" y="-41" width="7.4" height="27.5" rx="3.7" fill="#FFFFFF" />
    </g>
  </svg>
);

export const GurmeLogLogo: React.FC<GurmeLogLogoProps> = ({
  variant = 'desktop',
  surface = 'solid',
  className = '',
}) => {
  const isMobile = variant === 'mobile';
  const bgClass = surface === 'solid' ? 'bg-[#2E3239]' : 'bg-transparent';

  return (
    <span
      className={`inline-flex items-center justify-center rounded-xl select-none shrink-0 ${bgClass} ${
        isMobile ? 'h-[38px] px-2 gap-1.5' : 'h-[44px] md:h-[46px] px-2.5 gap-2'
      } ${className}`}
    >
      <GurmeLogPinIcon className={isMobile ? 'h-[30px] w-[24px]' : 'h-[38px] w-[30px] md:h-[40px] md:w-[32px]'} />
      <span
        aria-hidden="true"
        className={`w-[1.5px] rounded-full bg-white shrink-0 ${isMobile ? 'h-[24px]' : 'h-[32px] md:h-[34px]'}`}
      />
      <span className="inline-flex flex-col items-start justify-center leading-none">
        <span
          className={`font-sans font-bold tracking-[-0.03em] whitespace-nowrap inline-flex items-baseline leading-none ${
            isMobile ? 'text-[17px]' : 'text-[20px] md:text-[21px]'
          }`}
        >
          <span className="text-white">gurme</span>
          <span className="text-[#FF451A] inline-flex items-baseline">
            <span>l</span>
            <span className="relative inline-block leading-none">
              o
              <svg
                viewBox="0 0 12 8"
                aria-hidden="true"
                className="w-[0.38em] h-[0.25em] fill-[#FF451A] absolute left-1/2 -translate-x-1/2 bottom-[0.04em] pointer-events-none"
              >
                <path d="M1 0 H11 L6 7.4 Z" stroke="#FF451A" strokeWidth="1" strokeLinejoin="round" />
              </svg>
            </span>
            <span>g</span>
          </span>
        </span>
        {!isMobile && (
          <span className="mt-[4px] font-sans text-[7.6px] md:text-[8px] font-semibold tracking-[0.005em] text-white whitespace-nowrap leading-none">
            Lezzet Rehberi &amp; Günlüğü
          </span>
        )}
      </span>
    </span>
  );
};
