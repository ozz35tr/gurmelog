import React from 'react';

interface GourmandLogoProps {
  className?: string;
}

export const GourmandLogo: React.FC<GourmandLogoProps> = ({ className = 'w-8 h-8' }) => {
  return (
    <svg
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      className={`shrink-0 text-[#1A2B42] dark:text-white ${className}`}
    >
      {/* Map pin main loop (left tip meets coral bottom V; right side opens cleanly for the fork handle) */}
      <path
        d="M 25.4 49.8 L 16.4 38.5 A 20 20 0 1 1 47.6 38.5 L 46.3 40.1"
        stroke="currentColor"
        strokeWidth="4.3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />

      {/* Coral-orange bottom pin tip */}
      <path
        d="M 25.4 49.8 L 32 58 L 38.6 49.8"
        stroke="#FF5A36"
        strokeWidth="4.3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />

      {/* Concentric coral-orange plate/aroma arcs in upper-right */}
      <path
        d="M 27.3 13.0 A 13.8 13.8 0 0 1 45.6 28.4"
        stroke="#FF5A36"
        strokeWidth="3.2"
        strokeLinecap="round"
      />
      <path
        d="M 31.3 17.6 A 8.4 8.4 0 0 1 40.4 25.3"
        stroke="#FF5A36"
        strokeWidth="3.0"
        strokeLinecap="round"
      />

      {/* Diagonal fork entering through the lower-right notch */}
      <g transform="translate(29.5 32.5) rotate(-45)">
        {/* Handle + rounded shoulder cup */}
        <path
          d="M -1.9 17.5 L -1.9 4.5 C -1.9 1.6, -5.8 0.4, -5.8 -3.0 L -5.8 -5.0 L 5.8 -5.0 L 5.8 -3.0 C 5.8 0.4, 1.9 1.6, 1.9 4.5 L 1.9 17.5 Z"
          fill="currentColor"
        />
        {/* Left tine */}
        <path
          d="M -5.8 -4.5 L -5.8 -12.6 A 1.35 1.35 0 0 1 -3.1 -12.6 L -3.1 -4.5 Z"
          fill="currentColor"
        />
        {/* Center tine */}
        <path
          d="M -1.35 -4.5 L -1.35 -12.9 A 1.35 1.35 0 0 1 1.35 -12.9 L 1.35 -4.5 Z"
          fill="currentColor"
        />
        {/* Right tine */}
        <path
          d="M 3.1 -4.5 L 3.1 -12.6 A 1.35 1.35 0 0 1 5.8 -12.6 L 5.8 -4.5 Z"
          fill="currentColor"
        />
      </g>
    </svg>
  );
};
