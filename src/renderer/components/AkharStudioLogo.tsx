/**
 * AkharStudioLogo.tsx - Official Branding & Identity Logo for AkharStudio
 *
 * Renders deterministic static language-based branding:
 * - pa-Guru: ਅੱਖਰ Studio
 * - hi-Deva: अक्षर Studio
 * - en: Akhar Studio
 */

import React from 'react';
import iconPng from '../../../assets/icon.png';
import { ProjectLanguage } from '../../types/screenplay';
import { DEFAULT_PROJECT_LANGUAGE, normalizeProjectLanguage } from '../../core/model/ProjectModel';

interface AkharStudioLogoProps {
  className?: string;
  language?: ProjectLanguage;
  mode?: ProjectLanguage | 'en' | 'pa' | 'hi';
  size?: 'sm' | 'md' | 'lg' | 'xl' | 'hero'; // Sizing variant
}

export const AkharStudioLogo: React.FC<AkharStudioLogoProps> = ({
  className = '',
  language,
  mode,
  size = 'md',
}) => {
  const resolvedLanguage = normalizeProjectLanguage(
    language ?? mode,
    DEFAULT_PROJECT_LANGUAGE
  );
  const brandPrefix =
    resolvedLanguage === 'hi-Deva'
      ? 'अक्षर'
      : resolvedLanguage === 'en'
      ? 'Akhar'
      : 'ਅੱਖਰ';

  const isHero = size === 'hero' || size === 'xl';
  const isLg = size === 'lg';
  const isSm = size === 'sm';

  const containerWidthClass = isHero
    ? 'w-[320px]'
    : isLg
    ? 'w-[240px]'
    : isSm
    ? 'w-[130px]'
    : 'w-[160px]';

  return (
    <div
      className={`flex items-center gap-3 select-none group transition-all duration-300 shrink-0 ${containerWidthClass} ${className}`}
      data-brand-language={resolvedLanguage}
    >
      {/* Official AkharStudio Icon Mark: Gurmukhi 'ਅ' + Film Strip + Script Red Margin */}
      <div
        className={`relative ${
          isHero
            ? 'w-14 h-14 rounded-2xl'
            : isLg
            ? 'w-10 h-10 rounded-xl'
            : isSm
            ? 'w-6 h-6 rounded-md'
            : 'w-7 h-7 rounded-lg'
        } bg-[#141416] border border-white/10 shadow-md flex items-center justify-center overflow-hidden group-hover:border-rose-500/50 group-hover:shadow-[0_0_12px_rgba(244,63,94,0.3)] transition-all duration-300 shrink-0`}
      >
        <img
          src={iconPng}
          alt="AkharStudio"
          className="w-full h-full object-contain pointer-events-none select-none rounded-[inherit]"
        />
      </div>

      {/* Typography: Smoothly transitions between AkharStudio and ਅੱਖਰStudio with zero layout shift */}
      <div
        className={`flex items-center ${
          isHero
            ? 'text-3xl font-bold'
            : isLg
            ? 'text-2xl font-bold'
            : isSm
            ? 'text-xs font-semibold'
            : 'text-sm font-semibold'
        } tracking-tight transition-transform duration-300 shrink-0`}
      >
        <div className="akhar-logo-prefix relative inline-flex items-center justify-start shrink-0">
          <span
            key={resolvedLanguage}
            className={`akhar-logo-prefix-enter leading-none ${
              resolvedLanguage === 'pa-Guru'
                ? `${
                    isHero
                      ? 'font-bold text-3xl text-white tracking-normal font-sans gurmukhi'
                      : isLg
                      ? 'font-bold text-2xl text-white tracking-normal font-sans gurmukhi'
                      : isSm
                      ? 'font-bold text-xs text-white tracking-normal font-sans gurmukhi'
                      : 'font-bold text-sm text-white tracking-normal font-sans gurmukhi'
                  }`
                : resolvedLanguage === 'hi-Deva'
                ? `${
                    isHero
                      ? 'font-bold text-3xl text-white tracking-normal font-sans devanagari'
                      : isLg
                      ? 'font-bold text-2xl text-white tracking-normal font-sans devanagari'
                      : isSm
                      ? 'font-bold text-xs text-white tracking-normal font-sans devanagari'
                      : 'font-bold text-sm text-white tracking-normal font-sans devanagari'
                  }`
                : `${
                    isHero
                      ? 'font-bold text-3xl text-white tracking-tight'
                      : isLg
                      ? 'font-bold text-2xl text-white tracking-tight'
                      : isSm
                      ? 'font-bold text-xs text-white tracking-tight'
                      : 'font-bold text-sm text-white tracking-tight'
                  }`
            }`}
          >
            {brandPrefix}
          </span>
        </div>
        <span
          className={`text-zinc-400 font-medium ${
            isHero ? 'ml-2 text-3xl' : isLg ? 'ml-1.5 text-2xl' : 'ml-1'
          } tracking-normal leading-none shrink-0`}
        >
          Studio
        </span>
        <span
          className={`${
            isHero
              ? 'ml-3 px-2 py-0.5 text-[11px]'
              : isLg
              ? 'ml-2 px-1.5 py-0.5 text-[10px]'
              : 'ml-1.5 px-1 py-0.2 text-[9px]'
          } font-semibold uppercase tracking-wider text-rose-400/90 bg-rose-500/10 border border-rose-500/20 rounded leading-none shrink-0`}
        >
          Go
        </span>
      </div>
    </div>
  );
};
