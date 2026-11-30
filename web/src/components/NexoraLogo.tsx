import React, { useId } from 'react';

interface LogoProps {
  size?: 'sm' | 'md' | 'lg';
  showSubtitle?: boolean;
  active?: boolean;
}

export const NexoraIcon: React.FC<{
  size?: number;
  className?: string;
  active?: boolean;
  title?: string;
}> = ({ size = 24, className = '', active = false, title }) => {
  const uid = useId().replace(/:/g, '');
  const g1 = `nxG1_${uid}`;
  const g2 = `nxG2_${uid}`;
  const gActive = `nxGA_${uid}`;

  return (
    <div
      className={`nx-icon-wrap relative inline-flex items-center justify-center flex-shrink-0 ${active ? 'nx-icon-active' : ''} ${className}`}
      style={{ width: size, height: size }}
      title={title}
      aria-busy={active || undefined}
    >
      <svg viewBox="0 0 56 56" fill="none" className="w-full h-full drop-shadow-md">
        <defs>
          <linearGradient id={g1} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#38BDF8" />
            <stop offset="50%" stopColor="#6366F1" />
            <stop offset="100%" stopColor="#A855F7" />
          </linearGradient>
          <linearGradient id={g2} x1="100%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="#06B6D4" />
            <stop offset="100%" stopColor="#3B82F6" />
          </linearGradient>
          <linearGradient id={gActive} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#34D399" />
            <stop offset="55%" stopColor="#38BDF8" />
            <stop offset="100%" stopColor="#818CF8" />
          </linearGradient>
        </defs>

        <rect
          width="56"
          height="56"
          rx="14"
          fill="#0F172A"
          stroke={active ? 'rgba(52, 211, 153, 0.55)' : '#1E293B'}
          strokeWidth="1.5"
        />

        {/* Base Hexagon Frame */}
        <path
          d="M28 5L48 16V40L28 51L8 40V16L28 5Z"
          stroke={`url(#${g1})`}
          strokeWidth="2"
          strokeLinejoin="round"
          fill="none"
          opacity={active ? '0.35' : '0.6'}
        />

        {/* Active Luminous Perimeter Trace (GPU stroke-dashoffset, zero layout shift) */}
        {active && (
          <path
            d="M28 5L48 16V40L28 51L8 40V16L28 5Z"
            stroke={`url(#${gActive})`}
            strokeWidth="2.6"
            strokeLinecap="round"
            strokeLinejoin="round"
            fill="none"
            className="nx-hex-trace"
          />
        )}

        {/* Active Rotating Micro-Orbital Ring */}
        {active && (
          <g className="nx-orbit-ring">
            <circle
              cx="28"
              cy="28"
              r="14.5"
              stroke={`url(#${gActive})`}
              strokeWidth="1.4"
              strokeDasharray="10 12"
              strokeLinecap="round"
              opacity="0.7"
            />
          </g>
        )}

        {/* Geometric N Wings */}
        <path
          d="M17 38V18L28 32V46L17 38Z"
          fill={`url(#${g2})`}
          className={active ? 'nx-wing-left' : undefined}
        />
        <path
          d="M28 18L39 32V46L28 32V18Z"
          fill={`url(#${g1})`}
          className={active ? 'nx-wing-right' : undefined}
        />

        {/* Active Breathing Energy Halo */}
        {active && (
          <circle
            cx="28"
            cy="28"
            r="6"
            fill="none"
            stroke="#34D399"
            strokeWidth="1.8"
            className="nx-core-halo"
          />
        )}

        {/* Center Core Node */}
        <circle
          cx="28"
          cy="28"
          r="4.5"
          fill={active ? '#34D399' : '#38BDF8'}
          className={active ? 'nx-core-pulse' : undefined}
        />
        <circle cx="28" cy="28" r="2" fill="#FFFFFF" />
      </svg>
    </div>
  );
};

export const NexoraLogo: React.FC<LogoProps> = ({ size = 'md', showSubtitle = true, active = false }) => {
  const iconSize = size === 'sm' ? 28 : size === 'md' ? 36 : 48;
  const textSize = size === 'sm' ? 'text-lg' : size === 'md' ? 'text-2xl' : 'text-3xl';

  return (
    <div className="flex items-center gap-3 select-none">
      <NexoraIcon size={iconSize} active={active} />

      <div className="flex flex-col">
        <div className="flex items-center gap-1.5">
          <span className={`font-black tracking-widest text-white ${textSize} leading-none`}>
            NEXORA
          </span>
          <span className="bg-gradient-to-r from-cyan-400 via-indigo-500 to-purple-500 text-white font-black text-xs px-1.5 py-0.5 rounded shadow-sm">
            AI
          </span>
        </div>
        {showSubtitle && (
          <span className="text-[9px] font-semibold tracking-wider text-slate-400 uppercase mt-0.5">
            Autonomous Workforce
          </span>
        )}
      </div>
    </div>
  );
};
