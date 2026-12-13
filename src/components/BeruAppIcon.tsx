import React from 'react';

export const BERU_APP_ICON_ASSET = '/assets/aistudio/3e1898a7f4ff4231fcc30a71ab0e2104_27a388ab.jpg';

export type BeruIconSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl' | 'hero';

export interface BeruAppIconProps {
  size?: BeruIconSize | number;
  className?: string;
  glow?: boolean;
  alt?: string;
}

const SIZE_CLASSES: Record<BeruIconSize, string> = {
  xs: 'h-6 w-6 rounded-md',
  sm: 'h-8 w-8 rounded-lg',
  md: 'h-10 w-10 rounded-xl',
  lg: 'h-16 w-16 rounded-2xl',
  xl: 'h-24 w-24 rounded-2xl',
  hero: 'h-40 w-40 sm:h-48 sm:w-48 rounded-full',
};

export const BeruAppIcon: React.FC<BeruAppIconProps> = ({
  size = 'md',
  className = '',
  glow = true,
  alt = 'Beru AI App Icon',
}) => {
  const isCustomNumber = typeof size === 'number';
  const sizeClass = isCustomNumber ? '' : SIZE_CLASSES[size];
  const customStyle: React.CSSProperties = isCustomNumber
    ? { width: size, height: size, borderRadius: Math.max(8, Math.round(size * 0.22)) }
    : {};

  return (
    <div
      style={customStyle}
      className={`relative inline-flex shrink-0 items-center justify-center overflow-hidden bg-black ring-1 ring-purple-500/20 select-none ${
        glow ? 'shadow-[0_0_18px_rgba(168,85,247,0.3)]' : ''
      } ${sizeClass} ${className}`}
    >
      <img
        src={BERU_APP_ICON_ASSET}
        alt={alt}
        referrerPolicy="no-referrer"
        loading="eager"
        className="h-full w-full object-cover object-center contrast-110 brightness-105"
      />
      {/* Subtle outer neon ring border accent */}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 rounded-[inherit] ring-1 ring-inset ring-white/10"
      />
    </div>
  );
};
