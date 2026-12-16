import React from 'react';
import gidilecekStamp from '../assets/stamps/gidilecek.webp';
import gittimStamp from '../assets/stamps/gittim.webp';
import kesfetStamp from '../assets/stamps/kesfet.webp';

export type StampVariant = 'visited' | 'wishlist' | 'explore';

interface StatusStampProps {
  variant: StampVariant;
  surface?: 'watermark' | 'badge';
  className?: string;
}

const STAMP_ASSETS: Record<
  StampVariant,
  { src: string; watermarkTone: string; badgeTone: string }
> = {
  visited: {
    src: gittimStamp,
    watermarkTone: 'opacity-[0.30] dark:opacity-[0.40] dark:brightness-110',
    badgeTone: 'opacity-[0.90] dark:opacity-[0.95] dark:brightness-110',
  },
  wishlist: {
    src: gidilecekStamp,
    watermarkTone: 'opacity-[0.30] dark:opacity-[0.40] dark:brightness-105',
    badgeTone: 'opacity-[0.90] dark:opacity-[0.95] dark:brightness-105',
  },
  explore: {
    src: kesfetStamp,
    watermarkTone: 'opacity-[0.28] dark:opacity-[0.36]',
    badgeTone: 'opacity-[0.88] dark:opacity-[0.92]',
  },
};

export const StatusStamp: React.FC<StatusStampProps> = ({
  variant,
  surface = 'watermark',
  className = '',
}) => {
  const asset = STAMP_ASSETS[variant];
  const toneClass = surface === 'badge' ? asset.badgeTone : asset.watermarkTone;

  return (
    <img
      src={asset.src}
      alt=""
      aria-hidden="true"
      width={64}
      height={64}
      draggable={false}
      className={`select-none pointer-events-none object-contain ${toneClass} ${className}`}
    />
  );
};
