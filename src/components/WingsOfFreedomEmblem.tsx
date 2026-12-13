import React, { useEffect, useId, useRef, useState } from 'react';

export type EmblemSize = 'sm' | 'md' | 'lg' | 'hero';

interface WingsOfFreedomEmblemProps {
  size?: EmblemSize;
  className?: string;
  seamless?: boolean;
  src?: string;
}

const ORIGINAL_BERU_LOGO_ASSET = '/assets/aistudio/59cb3a7c86f67e5f29dba6d9f2ace624_12495e91.jpg';
export const BERU_APP_ICON_ASSET = '/assets/aistudio/3e1898a7f4ff4231fcc30a71ab0e2104_27a388ab.jpg';
const WINGS_OF_FREEDOM_ASSET = ORIGINAL_BERU_LOGO_ASSET;

const RIGHT_OUTER_FEATHERS = [
  'M53.5 31.5 C61.5 20.5 72.5 11.5 83.5 8.5 C79.5 17.5 70.5 26.5 56.5 36.2 Z',
  'M54.5 38.0 C64.5 28.0 76.0 20.5 87.0 17.8 C82.2 26.2 71.8 34.8 56.2 42.6 Z',
  'M53.8 44.6 C64.8 36.2 76.8 30.2 88.2 28.4 C82.5 36.2 71.5 43.2 55.0 49.0 Z',
  'M52.0 51.0 C63.5 44.2 75.8 39.8 87.2 39.0 C80.8 46.2 69.2 51.8 53.2 55.2 Z',
  'M49.8 57.0 C61.2 51.8 73.0 49.0 84.0 49.2 C76.8 55.4 65.5 59.8 50.8 61.2 Z',
  'M47.0 62.6 C58.0 59.0 69.2 57.6 79.2 58.6 C71.2 63.8 60.0 66.8 47.8 66.4 Z',
  'M43.8 67.6 C53.8 65.4 64.0 65.4 72.8 67.4 C64.6 71.4 53.8 72.8 44.2 71.2 Z',
  'M40.0 72.2 C48.8 71.2 57.6 72.4 65.0 74.6 C56.8 77.6 47.2 77.8 39.2 75.6 Z',
];

const RIGHT_INNER_FEATHERS = [
  'M45.2 42.2 C48.4 32.8 54.0 24.4 62.2 19.4 C58.8 28.2 53.6 37.0 47.2 45.2 Z',
  'M44.2 49.2 C47.8 40.6 53.2 33.4 60.0 28.4 C56.6 36.8 51.4 45.2 45.4 52.4 Z',
  'M42.4 56.2 C46.2 48.2 51.4 41.6 57.2 36.8 C54.0 44.8 48.8 52.2 43.0 58.8 Z',
  'M40.2 62.6 C43.8 55.4 48.6 49.4 53.8 45.0 C50.8 52.4 46.2 59.2 40.6 64.8 Z',
  'M37.4 68.4 C41.0 62.0 45.4 56.8 50.2 52.8 C47.2 59.8 42.8 65.4 37.6 70.2 Z',
];

const RIGHT_TAIL = 'M43.6 67.6 C37.2 75.8 28.6 83.2 19.2 88.8 C27.4 85.0 38.2 78.6 48.6 71.8 L53.4 64.8 Z';

interface Tendril {
  angle: number;
  baseRadius: number;
  speed: number;
  life: number;
  maxLife: number;
  length: number;
  width: number;
  curlFreq: number;
  curlAmp: number;
  phase: number;
  spinDir: number;
  kind: 'shadow' | 'wisp';
}

interface LightParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  life: number;
  maxLife: number;
  phase: number;
  twinkleSpeed: number;
}

const SIZE_CONFIG: Record<
  EmblemSize,
  {
    boxClass: string;
    emblemClass: string;
    fallbackScale: string;
    tendrilCount: number;
    particleCount: number;
    isHero: boolean;
  }
> = {
  sm: {
    boxClass: 'h-8 w-8 rounded-lg',
    emblemClass: 'h-full w-full',
    fallbackScale: 'w-[80%] h-[80%]',
    tendrilCount: 10,
    particleCount: 12,
    isHero: false,
  },
  md: {
    boxClass: 'h-10 w-10 rounded-xl',
    emblemClass: 'h-full w-full',
    fallbackScale: 'w-[80%] h-[80%]',
    tendrilCount: 14,
    particleCount: 16,
    isHero: false,
  },
  lg: {
    boxClass: 'h-20 w-20 rounded-2xl',
    emblemClass: 'h-full w-full',
    fallbackScale: 'w-[75%] h-[75%]',
    tendrilCount: 20,
    particleCount: 24,
    isHero: false,
  },
  hero: {
    boxClass: 'h-[212px] w-full max-w-[360px] sm:h-[236px] sm:max-w-[400px] rounded-2xl',
    emblemClass: 'h-44 w-44 sm:h-52 sm:w-52 rounded-full overflow-hidden shadow-[0_0_50px_rgba(168,85,247,0.35)] ring-1 ring-purple-500/30',
    fallbackScale: 'h-36 w-36 sm:h-40 sm:w-40',
    tendrilCount: 34,
    particleCount: 42,
    isHero: true,
  },
};

export const WingsOfFreedomEmblem: React.FC<WingsOfFreedomEmblemProps> = ({
  size = 'md',
  className = '',
  seamless = false,
  src = BERU_APP_ICON_ASSET,
}) => {
  const rawId = useId();
  const uid = rawId.replace(/:/g, '');
  const auraCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const particleCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [imgFailed, setImgFailed] = useState(false);
  const cfg = SIZE_CONFIG[size];

  const glowFilterId = `wofGlow-${uid}`;
  const edgePulseFilterId = `wofEdgePulse-${uid}`;

  useEffect(() => {
    const auraCanvas = auraCanvasRef.current;
    const particleCanvas = particleCanvasRef.current;
    if (!auraCanvas || !particleCanvas) return;
    const auraCtx = auraCanvas.getContext('2d');
    const ptCtx = particleCanvas.getContext('2d');
    if (!auraCtx || !ptCtx) return;

    const motionQuery =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : null;

    let reducedMotion = Boolean(motionQuery?.matches);
    const onMotionChange = (e: MediaQueryListEvent) => {
      reducedMotion = e.matches;
    };
    motionQuery?.addEventListener?.('change', onMotionChange);

    let width = 0;
    let height = 0;
    let dpr = 1;

    const syncDimensions = () => {
      const rect = auraCanvas.getBoundingClientRect();
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = Math.max(32, rect.width || auraCanvas.clientWidth || 64);
      height = Math.max(32, rect.height || auraCanvas.clientHeight || 64);
      auraCanvas.width = Math.round(width * dpr);
      auraCanvas.height = Math.round(height * dpr);
      particleCanvas.width = Math.round(width * dpr);
      particleCanvas.height = Math.round(height * dpr);
    };

    syncDimensions();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(syncDimensions) : null;
    ro?.observe(auraCanvas);

    const createTendril = (randomProgress = false): Tendril => {
      const angle = Math.random() * Math.PI * 2;
      const maxLife = 2.4 + Math.random() * 2.5;
      return {
        angle,
        baseRadius: 0.19 + Math.random() * 0.08,
        speed: 0.095 + Math.random() * 0.11,
        life: randomProgress ? Math.random() * maxLife : 0,
        maxLife,
        length: 0.24 + Math.random() * 0.25,
        width: (cfg.isHero ? 7.0 : 2.8) + Math.random() * (cfg.isHero ? 10.5 : 3.2),
        curlFreq: 2.3 + Math.random() * 2.3,
        curlAmp: 0.2 + Math.random() * 0.36,
        phase: Math.random() * Math.PI * 2,
        spinDir: Math.random() > 0.5 ? 1 : -1,
        kind: Math.random() > 0.44 ? 'wisp' : 'shadow',
      };
    };

    const createParticle = (randomLife = false): LightParticle => {
      const angle = Math.random() * Math.PI * 2;
      const r = 0.12 + Math.random() * 0.31;
      const maxLife = 2.4 + Math.random() * 3.0;
      return {
        x: 0.5 + Math.cos(angle) * r,
        y: 0.5 + Math.sin(angle) * r,
        vx: (Math.random() - 0.5) * 0.032,
        vy: -0.028 - Math.random() * 0.048,
        radius: (cfg.isHero ? 0.85 : 0.55) + Math.random() * (cfg.isHero ? 1.45 : 0.75),
        life: randomLife ? Math.random() * maxLife : 0,
        maxLife,
        phase: Math.random() * Math.PI * 2,
        twinkleSpeed: 2.2 + Math.random() * 2.8,
      };
    };

    const tendrils: Tendril[] = Array.from({ length: cfg.tendrilCount }, () => createTendril(true));
    const particles: LightParticle[] = Array.from({ length: cfg.particleCount }, () =>
      createParticle(true)
    );

    let rafId = 0;
    let lastTs = performance.now();

    const drawStaticBackdrop = (timeSec: number) => {
      auraCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      auraCtx.fillStyle = '#000000';
      auraCtx.fillRect(0, 0, width, height);

      const cx = width * 0.5;
      const cy = height * 0.5;
      const minDim = Math.min(width, height);

      // Soft volumetric smoky mist behind the emblem so pitch-black shadow tendrils read crisply
      const breath = 0.94 + Math.sin(timeSec * 1.45) * 0.06;
      const auraGrad = auraCtx.createRadialGradient(cx, cy, minDim * 0.05, cx, cy, minDim * 0.49 * breath);
      auraGrad.addColorStop(0, 'rgba(245, 248, 255, 0.18)');
      auraGrad.addColorStop(0.32, 'rgba(160, 174, 192, 0.11)');
      auraGrad.addColorStop(0.62, 'rgba(71, 85, 105, 0.06)');
      auraGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
      auraCtx.fillStyle = auraGrad;
      auraCtx.fillRect(0, 0, width, height);

      const swirlX = cx + Math.cos(timeSec * 0.65) * minDim * 0.032;
      const swirlY = cy + Math.sin(timeSec * 0.85) * minDim * 0.032;
      const smokeHalo = auraCtx.createRadialGradient(swirlX, swirlY, minDim * 0.12, cx, cy, minDim * 0.47);
      smokeHalo.addColorStop(0, 'rgba(255, 255, 255, 0.08)');
      smokeHalo.addColorStop(0.48, 'rgba(148, 163, 184, 0.05)');
      smokeHalo.addColorStop(1, 'rgba(0, 0, 0, 0)');
      auraCtx.fillStyle = smokeHalo;
      auraCtx.fillRect(0, 0, width, height);
    };

    const drawStaticParticles = () => {
      ptCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ptCtx.clearRect(0, 0, width, height);
      for (let i = 0; i < particles.length; i++) {
        const pt = particles[i];
        ptCtx.beginPath();
        ptCtx.arc(pt.x * width, pt.y * height, pt.radius, 0, Math.PI * 2);
        ptCtx.fillStyle = 'rgba(255, 255, 255, 0.42)';
        ptCtx.fill();
      }
    };

    const renderFrame = (now: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000));
      lastTs = now;
      const t = now * 0.001;

      drawStaticBackdrop(t);
      ptCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ptCtx.clearRect(0, 0, width, height);

      const cx = width * 0.5;
      const cy = height * 0.5;
      const minDim = Math.min(width, height);

      // 1. Swirling smoky wisps & dynamic dark shadow tendrils releasing from the emblem edges
      for (let i = 0; i < tendrils.length; i++) {
        const td = tendrils[i];
        td.life += dt;
        if (td.life >= td.maxLife) {
          tendrils[i] = createTendril(false);
          continue;
        }

        const p = td.life / td.maxLife;
        const fade = Math.pow(Math.sin(Math.PI * p), 1.3);
        const travel = td.baseRadius + p * td.speed * td.maxLife;
        const segments = cfg.isHero ? 14 : 9;

        const pts: Array<{ x: number; y: number }> = [];
        for (let s = 0; s <= segments; s++) {
          const frac = s / segments;
          const r = (travel + frac * td.length * (0.65 + p * 0.55)) * minDim;
          const curl =
            Math.sin(frac * td.curlFreq * Math.PI + t * 2.0 + td.phase) *
              td.curlAmp *
              (0.4 + frac * 0.92) +
            td.spinDir * frac * (0.4 + p * 0.28);
          const upwardDrift = -frac * minDim * 0.068 * p;
          const a = td.angle + curl + p * td.spinDir * 0.36;
          pts.push({
            x: cx + Math.cos(a) * r,
            y: cy + Math.sin(a) * r + upwardDrift,
          });
        }

        if (pts.length < 2) continue;

        if (td.kind === 'wisp') {
          auraCtx.save();
          auraCtx.lineCap = 'round';
          auraCtx.lineJoin = 'round';
          for (let s = 0; s < pts.length - 1; s++) {
            const segFrac = s / (pts.length - 1);
            const taper = Math.sin(Math.PI * segFrac);
            auraCtx.beginPath();
            auraCtx.moveTo(pts[s].x, pts[s].y);
            auraCtx.lineTo(pts[s + 1].x, pts[s + 1].y);
            auraCtx.lineWidth = Math.max(0.8, td.width * taper * (1.15 - p * 0.45));
            auraCtx.strokeStyle = `rgba(226, 232, 240, ${0.14 * fade * (1 - segFrac * 0.42)})`;
            auraCtx.stroke();
          }
          auraCtx.restore();
        } else {
          auraCtx.save();
          auraCtx.lineCap = 'round';
          auraCtx.lineJoin = 'round';
          for (let s = 0; s < pts.length - 1; s++) {
            const segFrac = s / (pts.length - 1);
            const taper = Math.pow(1 - segFrac, 0.72) * Math.sin(Math.PI * (0.15 + segFrac * 0.85));
            auraCtx.beginPath();
            auraCtx.moveTo(pts[s].x, pts[s].y);
            auraCtx.lineTo(pts[s + 1].x, pts[s + 1].y);
            auraCtx.lineWidth = Math.max(1.2, td.width * 1.28 * taper);
            auraCtx.strokeStyle = `rgba(203, 213, 225, ${0.11 * fade})`;
            auraCtx.stroke();
          }
          for (let s = 0; s < pts.length - 1; s++) {
            const segFrac = s / (pts.length - 1);
            const taper = Math.pow(1 - segFrac, 0.8) * Math.sin(Math.PI * (0.15 + segFrac * 0.85));
            auraCtx.beginPath();
            auraCtx.moveTo(pts[s].x, pts[s].y);
            auraCtx.lineTo(pts[s + 1].x, pts[s + 1].y);
            auraCtx.lineWidth = Math.max(0.8, td.width * 0.88 * taper);
            auraCtx.strokeStyle = `rgba(0, 0, 0, ${0.94 * fade})`;
            auraCtx.stroke();
          }
          auraCtx.restore();
        }
      }

      // 2. Subtle floating light particles drifting smoothly across the aura
      for (let i = 0; i < particles.length; i++) {
        const pt = particles[i];
        pt.life += dt;
        if (pt.life >= pt.maxLife) {
          particles[i] = createParticle(false);
          continue;
        }

        const dx = pt.x - 0.5;
        const dy = pt.y - 0.5;
        const dist = Math.hypot(dx, dy) || 0.001;
        const swirlStrength = 0.06;
        pt.x += (pt.vx - (dy / dist) * swirlStrength * 0.35 + Math.sin(t * 1.5 + pt.phase) * 0.012) * dt;
        pt.y += (pt.vy + (dx / dist) * swirlStrength * 0.25) * dt;

        const p = pt.life / pt.maxLife;
        const lifeAlpha = Math.sin(Math.PI * p);
        const twinkle = 0.55 + 0.45 * Math.sin(t * pt.twinkleSpeed + pt.phase);
        const alpha = Math.max(0, Math.min(0.95, lifeAlpha * twinkle * 0.88));

        const px = pt.x * width;
        const py = pt.y * height;
        const tone = i % 3;
        const glowColor =
          tone === 0
            ? `rgba(192, 132, 252, ${alpha * 0.34})`
            : tone === 1
              ? `rgba(251, 146, 60, ${alpha * 0.32})`
              : `rgba(255, 255, 255, ${alpha * 0.24})`;
        const coreColor =
          tone === 0
            ? `rgba(216, 180, 254, ${alpha})`
            : tone === 1
              ? `rgba(253, 186, 116, ${alpha})`
              : `rgba(255, 255, 255, ${alpha})`;

        ptCtx.beginPath();
        ptCtx.arc(px, py, pt.radius * 2.5, 0, Math.PI * 2);
        ptCtx.fillStyle = glowColor;
        ptCtx.fill();

        ptCtx.beginPath();
        ptCtx.arc(px, py, pt.radius, 0, Math.PI * 2);
        ptCtx.fillStyle = coreColor;
        ptCtx.fill();
      }

      if (!reducedMotion) {
        rafId = window.requestAnimationFrame(renderFrame);
      }
    };

    if (reducedMotion) {
      drawStaticBackdrop(0);
      drawStaticParticles();
    } else {
      rafId = window.requestAnimationFrame(renderFrame);
    }

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      ro?.disconnect();
      motionQuery?.removeEventListener?.('change', onMotionChange);
    };
  }, [cfg.isHero, cfg.particleCount, cfg.tendrilCount]);

  return (
    <div
      className={`wof-emblem group relative flex shrink-0 items-center justify-center overflow-hidden bg-black ${
        seamless ? '' : 'ring-1 ring-black/15 dark:ring-white/15'
      } ${cfg.boxClass} ${className}`}
      role="img"
      aria-label="Wings of Freedom emblem"
    >
      {/* Background Live Canvas: Swirling Dark Shadow Tendrils & Smoky Energy Wisps */}
      <canvas
        ref={auraCanvasRef}
        className="pointer-events-none absolute inset-0 h-full w-full"
        aria-hidden="true"
      />

      {/* Edge-Dissolve Radial Vignette */}
      <div
        className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_center,transparent_48%,rgba(0,0,0,0.78)_88%,#000000_100%)]"
        aria-hidden="true"
      />

      {/* Minimalist White Wings of Freedom Emblem Centered on Pitch-Black */}
      {!imgFailed ? (
        <div
          className={`wof-emblem__crest relative z-10 flex items-center justify-center overflow-hidden ${cfg.emblemClass}`}
        >
          <img
            src={src}
            alt="BERU AI"
            referrerPolicy="no-referrer"
            onError={() => setImgFailed(true)}
            className="beru-logo select-none h-full w-full object-cover object-center contrast-125 brightness-110"
          />
        </div>
      ) : (
        <svg
          className={`wof-emblem__svg relative z-10 overflow-visible ${cfg.fallbackScale}`}
          viewBox="0 0 100 100"
          fill="none"
          aria-hidden="true"
        >
          <defs>
            <filter id={glowFilterId} x="-40%" y="-40%" width="180%" height="180%">
              <feGaussianBlur stdDeviation="2.2" result="outerBlur" />
              <feColorMatrix
                in="outerBlur"
                type="matrix"
                values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 0.85 0"
                result="softWhite"
              />
              <feMerge>
                <feMergeNode in="softWhite" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
            <filter id={edgePulseFilterId} x="-50%" y="-50%" width="200%" height="200%">
              <feGaussianBlur stdDeviation="3.4" />
            </filter>
          </defs>

          <g
            className="wof-emblem__outline-pulse"
            filter={`url(#${edgePulseFilterId})`}
            stroke="#FFFFFF"
            strokeWidth="2.4"
            strokeLinejoin="round"
            strokeLinecap="round"
          >
            <path d="M22 22 H78 V64 L50 81.5 L22 64 Z" />
            <path d="M50 22 V81.5" />
            <g transform="translate(100, 0) scale(-1, 1)">
              {RIGHT_OUTER_FEATHERS.map((d, i) => (
                <path key={`pl-${i}`} d={d} />
              ))}
              <path d={RIGHT_TAIL} />
            </g>
            {RIGHT_OUTER_FEATHERS.map((d, i) => (
              <path key={`pr-${i}`} d={d} />
            ))}
            <path d={RIGHT_TAIL} />
          </g>

          <g filter={`url(#${glowFilterId})`}>
            <path
              d="M22 22 H78 V64 L50 81.5 L22 64 Z"
              fill="#000000"
              stroke="#FFFFFF"
              strokeWidth="3.1"
              strokeLinejoin="round"
            />
            <path d="M50 22 V81.5" stroke="#FFFFFF" strokeWidth="2.8" strokeLinecap="round" />
          </g>

          <g
            transform="translate(100, 0) scale(-1, 1)"
            stroke="#FFFFFF"
            strokeWidth="1.55"
            strokeLinejoin="round"
          >
            {RIGHT_OUTER_FEATHERS.map((d, i) => (
              <path key={`lo-${i}`} d={d} fill="#000000" />
            ))}
            {RIGHT_INNER_FEATHERS.map((d, i) => (
              <path key={`li-${i}`} d={d} fill="#000000" />
            ))}
            <path d={RIGHT_TAIL} fill="#000000" />
          </g>

          <g filter={`url(#${glowFilterId})`} stroke="#000000" strokeWidth="1.25" strokeLinejoin="round">
            {RIGHT_OUTER_FEATHERS.map((d, i) => (
              <path key={`ro-${i}`} d={d} fill="#FFFFFF" />
            ))}
            {RIGHT_INNER_FEATHERS.map((d, i) => (
              <path key={`ri-${i}`} d={d} fill="#FFFFFF" />
            ))}
            <path d={RIGHT_TAIL} fill="#FFFFFF" />
          </g>
        </svg>
      )}

      {/* Foreground Live Canvas: Subtle Floating Light Particles */}
      <canvas
        ref={particleCanvasRef}
        className="pointer-events-none absolute inset-0 z-20 h-full w-full mix-blend-screen"
        aria-hidden="true"
      />
    </div>
  );
};

