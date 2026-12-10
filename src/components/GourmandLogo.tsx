import React, { useId } from 'react';

interface GourmandLogoProps {
  className?: string;
}

export const GourmandLogo: React.FC<GourmandLogoProps> = ({ className = 'w-8 h-8' }) => {
  const rawId = useId().replace(/:/g, '');
  const flameYellowId = `glFlameYellow-${rawId}`;
  const flameRedId = `glFlameRed-${rawId}`;
  const bgGradId = `glBgGrad-${rawId}`;

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 512 512"
      aria-hidden="true"
      className={`shrink-0 rounded-lg shadow-xs ${className}`}
    >
      <defs>
        <linearGradient id={bgGradId} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#52525B" />
          <stop offset="28%" stopColor="#27272A" />
          <stop offset="56%" stopColor="#09090B" />
          <stop offset="82%" stopColor="#7C2D12" />
          <stop offset="100%" stopColor="#EA580C" />
        </linearGradient>
        <linearGradient id={flameYellowId} x1="15%" y1="10%" x2="85%" y2="90%">
          <stop offset="0%" stopColor="#FFF066" />
          <stop offset="50%" stopColor="#FACC15" />
          <stop offset="100%" stopColor="#F59E0B" />
        </linearGradient>
        <linearGradient id={flameRedId} x1="20%" y1="0%" x2="80%" y2="100%">
          <stop offset="0%" stopColor="#FF3B30" />
          <stop offset="65%" stopColor="#DC2626" />
          <stop offset="100%" stopColor="#991B1B" />
        </linearGradient>
      </defs>

      {/* Gray-Black-Orange Gradient Background */}
      <rect width="512" height="512" rx="108" fill={`url(#${bgGradId})`} />
      <rect
        x="6"
        y="6"
        width="500"
        height="500"
        rx="102"
        fill="none"
        stroke="#ffffff"
        strokeOpacity="0.22"
        strokeWidth="4"
      />

      {/* Centered Flame + Pin Composition */}
      <g transform="translate(8, 12)">
        {/* Outer Flame (Vibrant Yellow) */}
        <path
          d="M156 426c-76-52-96-146-48-226 20-34 46-60 58-98 10 30 28 48 48 58-12-52 14-120 72-160-18 48-4 94 30 132 28 32 64 66 76 116 16 68-18 140-84 180-16-42-34-74-72-96-36 22-60 52-80 94z"
          fill={`url(#${flameYellowId})`}
          stroke="#111318"
          strokeWidth="10"
          strokeLinejoin="round"
        />

        {/* Mid Flame (Bold Red) */}
        <path
          d="M178 424c-56-42-68-114-32-176 16-26 36-46 46-74 8 24 22 38 38 46-8-42 14-96 60-128-14 40-4 80 24 114 24 28 54 58 62 100 10 54-16 110-64 138-12-32-28-56-58-74-30 18-54 44-76 54z"
          fill={`url(#${flameRedId})`}
        />

        {/* Inner Flame Core (Deep Black with Yellow Spark) */}
        <path
          d="M204 422c-38-32-44-86-18-132 10-18 24-32 32-52 6 16 16 26 28 32-6-32 12-72 44-96-10 32-2 62 18 88 18 22 36 44 40 76 6 40-14 82-46 104-10-24-22-42-44-56-22 14-38 24-54 36z"
          fill="#09090B"
        />
        <path
          d="M254 204c12 24 20 46 38 68 14 18 22 34 24 54-18-10-34-18-50-24-12-30-18-62-12-98z"
          fill={`url(#${flameYellowId})`}
        />

        {/* Crisp White Map Pin with Bold Red Border */}
        <g>
          <path
            d="M248 256c-46 0-82 36-82 82 0 58 68 122 82 134 14-12 82-76 82-134 0-46-36-82-82-82z"
            fill="#FFFFFF"
            stroke="#DC2626"
            strokeWidth="18"
            strokeLinejoin="round"
          />
          <circle
            cx="248"
            cy="336"
            r="28"
            fill="#000000"
            stroke="#DC2626"
            strokeWidth="14"
          />
        </g>
      </g>
    </svg>
  );
};

export const ChefHatWordmark: React.FC<GourmandLogoProps> = ({ className = 'w-5 h-4' }) => {
  const rawId = useId().replace(/:/g, '');
  const chefCyanId = `glWordmarkChefCyan-${rawId}`;

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 210 175"
      aria-hidden="true"
      className={className}
    >
      <defs>
        <linearGradient id={chefCyanId} x1="15%" y1="0%" x2="85%" y2="100%">
          <stop offset="0%" stopColor="#A5F3FC" />
          <stop offset="45%" stopColor="#22D3EE" />
          <stop offset="100%" stopColor="#06B6D4" />
        </linearGradient>
      </defs>
      {/* Horizontal Vibrant Chef Hat */}
      <g transform="translate(105, 92)">
        <path
          d="M-66 10 C-88 2 -96 -26 -80 -46 C-68 -62 -46 -64 -32 -52 C-24 -76 4 -86 28 -74 C44 -66 52 -48 50 -32 C68 -36 86 -24 88 -4 C90 16 74 32 54 32 L46 72 L-54 72 L-60 22 Z"
          fill={`url(#${chefCyanId})`}
          stroke="#0B1324"
          strokeWidth="14"
          strokeLinejoin="round"
        />
        <path
          d="M-54 44 L48 44 L45 72 L-51 72 Z"
          fill="#0891B2"
          stroke="#0B1324"
          strokeWidth="12"
          strokeLinejoin="round"
        />
        <path
          d="M-38 -28 C-28 -44 -10 -46 0 -36 M12 -46 C24 -52 38 -42 38 -28"
          fill="none"
          stroke="#ECFEFF"
          strokeWidth="8"
          strokeLinecap="round"
        />
        <path
          d="M-24 14 L-22 34 M0 10 L0 34 M24 14 L22 34"
          fill="none"
          stroke="#0B1324"
          strokeWidth="8"
          strokeLinecap="round"
        />
      </g>
    </svg>
  );
};
