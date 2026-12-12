import React from 'react';

interface GourmandLogoProps {
  className?: string;
}

export const GourmandLogo: React.FC<GourmandLogoProps> = ({ className = 'w-8 h-8' }) => {
  return (
    <img
      src={`${import.meta.env.BASE_URL}gurme-icon-solid.png?v=7`}
      alt=""
      aria-hidden="true"
      decoding="async"
      className={`shrink-0 rounded-[22%] object-cover shadow-xs ${className}`}
    />
  );
};
