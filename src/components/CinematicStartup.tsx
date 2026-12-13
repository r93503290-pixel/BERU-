import React, { useEffect, useRef, useState } from 'react';
import {
  clamp01,
  computeStartupFrameState,
  STARTUP_REDUCED_DURATION_MS,
  STARTUP_TOTAL_DURATION_MS,
} from '../utils/startupTimeline';

const ORIGINAL_BERU_LOGO_SRC = '/assets/aistudio/59cb3a7c86f67e5f29dba6d9f2ace624_12495e91.jpg';

interface Particle {
  band: 'inner' | 'ring' | 'outer';
  angle: number;
  baseRadiusFactor: number;
  angularSpeed: number;
  tilt: number;
  depthZ: number;
  size: number;
  cyanMix: number;
  twinklePhase: number;
  twinkleSpeed: number;
  harmonicAmp: number;
  harmonicFreq: number;
  spark: boolean;
}

interface AmbientDust {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  alpha: number;
  phase: number;
}

function createMulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function createGlowSprite(innerColor: string, midColor: string, outerColor: string): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  const sprite = document.createElement('canvas');
  sprite.width = 64;
  sprite.height = 64;
  const sctx = sprite.getContext('2d');
  if (!sctx) return null;
  const g = sctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, innerColor);
  g.addColorStop(0.28, midColor);
  g.addColorStop(0.65, outerColor);
  g.addColorStop(1, 'rgba(0, 0, 0, 0)');
  sctx.fillStyle = g;
  sctx.fillRect(0, 0, 64, 64);
  return sprite;
}

function buildParticles(count: number): Particle[] {
  const rand = createMulberry32(20261210);
  const particles: Particle[] = [];
  for (let i = 0; i < count; i++) {
    const rBand = rand();
    let band: Particle['band'] = 'ring';
    let baseRadiusFactor = 0.78;
    let angularSpeed = 0.48;
    let size = 1.1;

    if (rBand < 0.2) {
      band = 'inner';
      baseRadiusFactor = 0.14 + rand() * 0.36;
      angularSpeed = (0.58 + rand() * 0.55) * (rand() > 0.15 ? 1 : -1);
      size = 0.75 + rand() * 1.15;
    } else if (rBand < 0.76) {
      band = 'ring';
      // Tight gaussian-like cluster around the main energy ring radius (0.76..0.98)
      const spread = (rand() + rand() - 1) * 0.14;
      baseRadiusFactor = 0.86 + spread;
      angularSpeed = 0.34 + rand() * 0.34;
      size = 0.8 + rand() * 1.45;
    } else {
      band = 'outer';
      baseRadiusFactor = 0.98 + rand() * 0.52;
      angularSpeed = (0.14 + rand() * 0.22) * (rand() > 0.2 ? 1 : -1);
      size = 0.65 + rand() * 1.25;
    }

    particles.push({
      band,
      angle: rand() * Math.PI * 2,
      baseRadiusFactor,
      angularSpeed,
      tilt: (rand() - 0.5) * 0.38,
      depthZ: rand() * 2 - 1,
      size,
      cyanMix: rand(),
      twinklePhase: rand() * Math.PI * 2,
      twinkleSpeed: 1.8 + rand() * 3.4,
      harmonicAmp: 0.015 + rand() * 0.04,
      harmonicFreq: 2 + Math.floor(rand() * 4),
      spark: rand() > 0.955,
    });
  }
  return particles;
}

function buildAmbientDust(count: number): AmbientDust[] {
  const rand = createMulberry32(99173);
  return Array.from({ length: count }, () => ({
    x: rand(),
    y: rand(),
    vx: (rand() - 0.5) * 0.012,
    vy: -0.006 - rand() * 0.012,
    radius: 0.6 + rand() * 1.1,
    alpha: 0.14 + rand() * 0.32,
    phase: rand() * Math.PI * 2,
  }));
}

export interface CinematicStartupProps {
  onComplete: () => void;
}

export const CinematicStartup: React.FC<CinematicStartupProps> = ({ onComplete }) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const logoWrapRef = useRef<HTMLDivElement | null>(null);
  const logoGlowRef = useRef<HTMLDivElement | null>(null);
  const featherSweepRef = useRef<HTMLDivElement | null>(null);
  const creditRef = useRef<HTMLParagraphElement | null>(null);
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;

  const [logoImgFailed, setLogoImgFailed] = useState(false);

  // Preload official BERU AI logo asset immediately on startup mount
  useEffect(() => {
    const preload = new Image();
    preload.src = ORIGINAL_BERU_LOGO_SRC;
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) {
      onCompleteRef.current();
      return;
    }

    const motionQuery =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : null;
    const reducedMotion = Boolean(motionQuery?.matches);

    let width = window.innerWidth || 1280;
    let height = window.innerHeight || 720;
    let dpr = 1;

    const syncDimensions = () => {
      const rect = canvas.getBoundingClientRect();
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = Math.max(320, rect.width || window.innerWidth || 1280);
      height = Math.max(240, rect.height || window.innerHeight || 720);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
    };

    syncDimensions();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(syncDimensions) : null;
    ro?.observe(container);

    const whiteSprite = createGlowSprite(
      'rgba(255, 255, 255, 1)',
      'rgba(235, 248, 255, 0.55)',
      'rgba(186, 230, 253, 0.14)'
    );
    const cyanSprite = createGlowSprite(
      'rgba(240, 249, 255, 0.95)',
      'rgba(125, 211, 252, 0.52)',
      'rgba(56, 189, 248, 0.14)'
    );

    const isCompactViewport = Math.min(width, height) < 600;
    const particles = buildParticles(isCompactViewport ? 680 : 1150);
    const ambientDust = buildAmbientDust(isCompactViewport ? 36 : 64);

    let rafId = 0;
    let completed = false;
    let currentSceneTag = '';
    const startTime = performance.now();
    let lastTime = startTime;

    const finish = () => {
      if (completed) return;
      completed = true;
      onCompleteRef.current();
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        finish();
      }
    };
    window.addEventListener('keydown', onKeyDown);

    const drawEnergyRing = (
      cx: number,
      cy: number,
      rx: number,
      ry: number,
      rotation: number,
      alpha: number,
      lineWidth: number,
      cyanTone: boolean,
      specularAngle: number
    ) => {
      if (alpha <= 0.005 || rx <= 1 || ry <= 0.4) return;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(rotation);

      // Soft outer volumetric glow pass
      ctx.beginPath();
      ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
      ctx.lineWidth = lineWidth * 3.8;
      ctx.strokeStyle = cyanTone
        ? `rgba(125, 211, 252, ${alpha * 0.16})`
        : `rgba(224, 242, 254, ${alpha * 0.14})`;
      ctx.stroke();

      // Crisp inner core ring
      ctx.beginPath();
      ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
      ctx.lineWidth = lineWidth;
      ctx.strokeStyle = cyanTone
        ? `rgba(186, 230, 253, ${alpha * 0.72})`
        : `rgba(255, 255, 255, ${alpha * 0.82})`;
      ctx.stroke();

      // Moving specular light reflection arcs along circumference
      for (let arcIdx = 0; arcIdx < 2; arcIdx++) {
        const arcStart = specularAngle + arcIdx * Math.PI;
        const arcSpan = 0.85;
        ctx.beginPath();
        ctx.ellipse(0, 0, rx, ry, 0, arcStart, arcStart + arcSpan);
        ctx.lineWidth = lineWidth * 1.9;
        ctx.strokeStyle = `rgba(255, 255, 255, ${alpha * 0.85})`;
        ctx.stroke();
      }

      ctx.restore();
    };

    const drawLensFlareGhost = (x: number, y: number, radius: number, alpha: number, tintCyan: boolean) => {
      if (alpha <= 0.003 || radius <= 1) return;
      const g = ctx.createRadialGradient(x, y, radius * 0.25, x, y, radius);
      if (tintCyan) {
        g.addColorStop(0, `rgba(186, 230, 253, ${alpha * 0.18})`);
        g.addColorStop(0.75, `rgba(125, 211, 252, ${alpha * 0.55})`);
        g.addColorStop(0.92, `rgba(224, 242, 254, ${alpha * 0.8})`);
        g.addColorStop(1, 'rgba(0, 0, 0, 0)');
      } else {
        g.addColorStop(0, `rgba(255, 255, 255, ${alpha * 0.22})`);
        g.addColorStop(0.78, `rgba(224, 242, 254, ${alpha * 0.45})`);
        g.addColorStop(1, 'rgba(0, 0, 0, 0)');
      }
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.fill();
    };

    const renderReducedMotionFrame = (elapsedMs: number) => {
      const pFadeIn = clamp01(elapsedMs / 450);
      const pFadeOut = 1 - clamp01((elapsedMs - (STARTUP_REDUCED_DURATION_MS - 350)) / 350);
      const alpha = pFadeIn * pFadeOut;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, width, height);

      if (logoWrapRef.current) {
        logoWrapRef.current.style.opacity = String(alpha);
        logoWrapRef.current.style.transform = 'scale(1)';
      }
      if (logoGlowRef.current) {
        logoGlowRef.current.style.opacity = String(0.75 * alpha);
      }
      if (creditRef.current) {
        creditRef.current.style.opacity = String(alpha);
        creditRef.current.style.transform = 'translateY(0px)';
      }
      container.style.opacity = String(pFadeOut);

      if (elapsedMs >= STARTUP_REDUCED_DURATION_MS) {
        finish();
        return;
      }
      rafId = window.requestAnimationFrame((now) => renderReducedMotionFrame(now - startTime));
    };

    if (reducedMotion) {
      container.dataset.startupScene = 'logo_reveal';
      rafId = window.requestAnimationFrame((now) => renderReducedMotionFrame(now - startTime));
      return () => {
        if (rafId) window.cancelAnimationFrame(rafId);
        ro?.disconnect();
        window.removeEventListener('keydown', onKeyDown);
      };
    }

    const renderFrame = (now: number) => {
      const elapsedMs = now - startTime;
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
      lastTime = now;

      const state = computeStartupFrameState(elapsedMs);
      if (currentSceneTag !== state.scene) {
        currentSceneTag = state.scene;
        container.dataset.startupScene = state.scene;
      }

      // Sync DOM overlay layers smoothly with zero React re-renders
      container.style.opacity = state.containerOpacity.toFixed(4);
      if (logoWrapRef.current) {
        logoWrapRef.current.style.opacity = state.logoOpacity.toFixed(4);
        logoWrapRef.current.style.transform = `scale(${state.logoScale.toFixed(4)})`;
      }
      if (logoGlowRef.current) {
        logoGlowRef.current.style.opacity = state.logoGlowIntensity.toFixed(4);
      }
      if (featherSweepRef.current) {
        const sweepActive = state.featherSweepProgress > 0 && state.featherSweepProgress < 1;
        const sweepAlpha = sweepActive
          ? Math.sin(Math.PI * state.featherSweepProgress) * 0.42
          : 0;
        const sweepPos = -60 + state.featherSweepProgress * 220;
        featherSweepRef.current.style.opacity = sweepAlpha.toFixed(4);
        featherSweepRef.current.style.backgroundPosition = `${sweepPos.toFixed(1)}% 50%`;
      }
      if (creditRef.current) {
        creditRef.current.style.opacity = state.creditOpacity.toFixed(4);
        creditRef.current.style.transform = `translate3d(0, ${state.creditOffsetY.toFixed(2)}px, 0)`;
      }

      // 1. Pure black cinematic canvas base
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, width, height);

      const cx = width * 0.5;
      const cy = height * 0.5;
      const minDim = Math.min(width, height);
      const baseRingRadius = minDim * 0.285;

      // Subtle atmospheric deep-space depth gradient centered during energy formation
      const atmosphereAlpha = (state.orbitalMaturity * 0.26 * (1 - state.collapseProgress * 0.85)) + state.coreIntensity * 0.08;
      if (atmosphereAlpha > 0.005) {
        const atmo = ctx.createRadialGradient(cx, cy, 0, cx, cy, minDim * 0.58);
        atmo.addColorStop(0, `rgba(186, 230, 253, ${atmosphereAlpha * 0.35})`);
        atmo.addColorStop(0.35, `rgba(56, 189, 248, ${atmosphereAlpha * 0.14})`);
        atmo.addColorStop(0.7, `rgba(12, 32, 54, ${atmosphereAlpha * 0.08})`);
        atmo.addColorStop(1, 'rgba(0, 0, 0, 0)');
        ctx.fillStyle = atmo;
        ctx.fillRect(0, 0, width, height);
      }

      ctx.globalCompositeOperation = 'lighter';

      // 2. Ambient background dust motes (persist softly around Scene 5 & 6)
      const dustGlobalAlpha = 0.25 + state.orbitalMaturity * 0.45 + state.logoOpacity * 0.35;
      for (let i = 0; i < ambientDust.length; i++) {
        const d = ambientDust[i];
        d.x = (d.x + d.vx * dt + 1) % 1;
        d.y = (d.y + d.vy * dt + 1) % 1;
        const twinkle = 0.55 + 0.45 * Math.sin(state.tSec * 1.4 + d.phase);
        const px = d.x * width;
        const py = d.y * height;
        const a = d.alpha * twinkle * dustGlobalAlpha;
        ctx.fillStyle = `rgba(224, 242, 254, ${a.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(px, py, d.radius, 0, Math.PI * 2);
        ctx.fill();
      }

      // 3. Horizontal Anamorphic Light Beams & Lens Flares (Scene 1 -> Scene 4)
      if (state.beamIntensity > 0.004) {
        const maxBeamHalfW = Math.min(width * 0.46, minDim * 0.68);
        const halfW = maxBeamHalfW * state.beamSpread;
        if (halfW > 4) {
          // Volumetric vertical light diffusion sheath
          const diffGrad = ctx.createLinearGradient(cx - halfW, cy, cx + halfW, cy);
          diffGrad.addColorStop(0, 'rgba(125, 211, 252, 0)');
          diffGrad.addColorStop(0.25, `rgba(125, 211, 252, ${0.09 * state.beamIntensity})`);
          diffGrad.addColorStop(0.5, `rgba(224, 242, 254, ${0.22 * state.beamIntensity})`);
          diffGrad.addColorStop(0.75, `rgba(125, 211, 252, ${0.09 * state.beamIntensity})`);
          diffGrad.addColorStop(1, 'rgba(125, 211, 252, 0)');
          ctx.fillStyle = diffGrad;
          ctx.fillRect(cx - halfW, cy - 16, halfW * 2, 32);

          // Medium cyan-white glow beam
          const midGrad = ctx.createLinearGradient(cx - halfW, cy, cx + halfW, cy);
          midGrad.addColorStop(0, 'rgba(255, 255, 255, 0)');
          midGrad.addColorStop(0.2, `rgba(186, 230, 253, ${0.32 * state.beamIntensity})`);
          midGrad.addColorStop(0.5, `rgba(255, 255, 255, ${0.72 * state.beamIntensity})`);
          midGrad.addColorStop(0.8, `rgba(186, 230, 253, ${0.32 * state.beamIntensity})`);
          midGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
          ctx.fillStyle = midGrad;
          ctx.fillRect(cx - halfW, cy - 2.5, halfW * 2, 5);

          // Crisp horizontal white beam spine
          const coreGrad = ctx.createLinearGradient(cx - halfW, cy, cx + halfW, cy);
          coreGrad.addColorStop(0, 'rgba(255, 255, 255, 0)');
          coreGrad.addColorStop(0.18, `rgba(255, 255, 255, ${0.45 * state.beamIntensity})`);
          coreGrad.addColorStop(0.5, `rgba(255, 255, 255, ${0.98 * state.beamIntensity})`);
          coreGrad.addColorStop(0.82, `rgba(255, 255, 255, ${0.45 * state.beamIntensity})`);
          coreGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
          ctx.fillStyle = coreGrad;
          ctx.fillRect(cx - halfW, cy - 0.75, halfW * 2, 1.5);
        }
      }

      if (state.lensFlareAlpha > 0.01) {
        const flareSpan = minDim * 0.38 * Math.max(0.25, state.beamSpread);
        drawLensFlareGhost(cx - flareSpan * 0.42, cy, minDim * 0.032, 0.14 * state.lensFlareAlpha, true);
        drawLensFlareGhost(cx + flareSpan * 0.42, cy, minDim * 0.032, 0.14 * state.lensFlareAlpha, true);
        drawLensFlareGhost(cx - flareSpan * 0.85, cy, minDim * 0.055, 0.09 * state.lensFlareAlpha, false);
        drawLensFlareGhost(cx + flareSpan * 0.85, cy, minDim * 0.055, 0.09 * state.lensFlareAlpha, false);
      }

      // 4. Scene 1 Symmetric Side Circular Outlines (0.55s - 3.6s)
      if (state.sideRingsOpacity > 0.005) {
        const sideOffset = minDim * 0.175 * state.sideRingsOffsetFactor;
        const sideR = minDim * 0.052 * state.sideRingsScale;
        const specAngle = state.tSec * 1.45;
        drawEnergyRing(
          cx - sideOffset,
          cy,
          sideR,
          sideR,
          state.tSec * 0.35,
          state.sideRingsOpacity * 0.85,
          1.25,
          true,
          specAngle
        );
        drawEnergyRing(
          cx + sideOffset,
          cy,
          sideR,
          sideR,
          -state.tSec * 0.35,
          state.sideRingsOpacity * 0.85,
          1.25,
          true,
          specAngle + Math.PI
        );
      }

      // 5. Multiple Luminous Energy Rings (Scene 2 - Scene 4)
      if (state.ringsOpacity > 0.005) {
        const rMain = baseRingRadius * state.ringRadiusScale;
        const flatY = state.ringVerticalFlatten;
        const t = state.tSec;

        // Primary crisp ring
        drawEnergyRing(cx, cy, rMain, rMain * flatY, t * 0.32, state.ringsOpacity * 0.9, 1.5, false, t * 1.2);
        // Inner counter-rotating ring
        drawEnergyRing(
          cx,
          cy,
          rMain * 0.78,
          rMain * 0.78 * flatY,
          -t * 0.48,
          state.ringsOpacity * 0.68,
          1.15,
          true,
          -t * 1.5
        );
        // Outer atmospheric ring
        drawEnergyRing(
          cx,
          cy,
          rMain * 1.15,
          rMain * 1.15 * flatY,
          t * 0.18,
          state.ringsOpacity * 0.42,
          1.0,
          true,
          t * 0.85 + 1.2
        );
        // Tilted 3D orbital rings with subtle depth & reflection
        drawEnergyRing(
          cx,
          cy,
          rMain * 0.96,
          rMain * 0.42 * flatY,
          0.42 + t * 0.28,
          state.ringsOpacity * 0.52,
          1.05,
          true,
          t * 1.65
        );
        drawEnergyRing(
          cx,
          cy,
          rMain * 0.96,
          rMain * 0.42 * flatY,
          -0.42 - t * 0.24,
          state.ringsOpacity * 0.48,
          1.05,
          false,
          -t * 1.45 + 2.1
        );
      }

      // 6. Luminous Particle System (Scene 2 - Scene 4)
      const activeCount = Math.floor(particles.length * state.particleActivation);
      const particleGlobalAlpha = (1 - smoothstepAlpha(state.tSec, 8.68, 9.04));
      if (activeCount > 0 && particleGlobalAlpha > 0.005) {
        const ringSpin = state.ringRadiusScale;
        const flatY = state.ringVerticalFlatten;

        for (let i = 0; i < activeCount; i++) {
          const pt = particles[i];
          const angularVel = pt.angularSpeed * state.angularVelocityFactor;
          pt.angle += angularVel * dt;

          // Birth fade-in per particle index for staggered Scene 2 activation
          const indexFraction = i / particles.length;
          const spawnFade = clamp01((state.particleActivation - indexFraction * 0.82) / 0.18);
          if (spawnFade <= 0.01) continue;

          const harmonic =
            1 + pt.harmonicAmp * Math.sin(pt.angle * pt.harmonicFreq + state.tSec * 1.1 + pt.twinklePhase);
          const effectiveRadius = baseRingRadius * pt.baseRadiusFactor * harmonic * ringSpin;

          // Subtle 3D orbital tilt projection
          const cosA = Math.cos(pt.angle);
          const sinA = Math.sin(pt.angle);
          const px = cx + cosA * effectiveRadius;
          const depthScale = 1 + pt.depthZ * 0.08 * (1 - state.collapseProgress);
          const py = cy + sinA * effectiveRadius * (1 - Math.abs(pt.tilt) * 0.35) * flatY * depthScale;

          const twinkle = 0.58 + 0.42 * Math.sin(state.tSec * pt.twinkleSpeed + pt.twinklePhase);
          const depthAlpha = 0.45 + (pt.depthZ + 1) * 0.275;
          const alpha = Math.min(0.96, spawnFade * twinkle * depthAlpha * particleGlobalAlpha);

          // Tangential motion-blur energy trail (stronger in Scene 3-4)
          if ((state.orbitalMaturity > 0.15 || state.collapseProgress > 0.05) && pt.band !== 'outer') {
            const trailLen =
              Math.min(18, effectiveRadius * Math.abs(angularVel) * (0.045 + state.collapseProgress * 0.09)) *
              (0.4 + state.orbitalMaturity * 0.6);
            if (trailLen > 1.2) {
              const dirSign = angularVel >= 0 ? 1 : -1;
              const tx = -sinA * dirSign;
              const ty = cosA * dirSign * flatY;
              const tailX = px - tx * trailLen + (cx - px) * state.collapseProgress * 0.12;
              const tailY = py - ty * trailLen + (cy - py) * state.collapseProgress * 0.12;

              ctx.strokeStyle =
                pt.cyanMix > 0.45
                  ? `rgba(186, 230, 253, ${(alpha * 0.45).toFixed(3)})`
                  : `rgba(255, 255, 255, ${(alpha * 0.48).toFixed(3)})`;
              ctx.lineWidth = Math.max(0.6, pt.size * 0.68);
              ctx.beginPath();
              ctx.moveTo(tailX, tailY);
              ctx.lineTo(px, py);
              ctx.stroke();
            }
          }

          // Cached volumetric glow sprite stamp
          const sprite = pt.cyanMix > 0.48 ? cyanSprite : whiteSprite;
          const glowRadius = pt.size * (pt.spark ? 4.4 : 2.8) * (1 + (pt.depthZ > 0.4 ? 0.3 : 0));
          if (sprite) {
            ctx.globalAlpha = alpha * (pt.spark ? 0.95 : 0.72);
            ctx.drawImage(sprite, px - glowRadius, py - glowRadius, glowRadius * 2, glowRadius * 2);
          }

          // Crisp luminous particle pinpoint
          ctx.globalAlpha = 1;
          ctx.fillStyle =
            pt.cyanMix > 0.55
              ? `rgba(224, 242, 254, ${alpha.toFixed(3)})`
              : `rgba(255, 255, 255, ${alpha.toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(px, py, pt.size * (pt.spark ? 1.2 : 0.75), 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.globalAlpha = 1;
      }

      // 7. Central Bright White Energy Core + Volumetric Bloom
      if (state.coreIntensity > 0.005) {
        const coreScale = 1 + 0.18 * state.orbitalMaturity - 0.35 * state.collapseProgress * 0.25;
        const outerR = minDim * 0.16 * state.coreIntensity * coreScale;
        const coreGrad = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.max(4, outerR));
        coreGrad.addColorStop(0, `rgba(255, 255, 255, ${0.98 * state.coreIntensity})`);
        coreGrad.addColorStop(0.1, `rgba(255, 255, 255, ${0.85 * state.coreIntensity})`);
        coreGrad.addColorStop(0.28, `rgba(210, 242, 255, ${0.42 * state.coreIntensity})`);
        coreGrad.addColorStop(0.62, `rgba(56, 189, 248, ${0.12 * state.coreIntensity})`);
        coreGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
        ctx.fillStyle = coreGrad;
        ctx.beginPath();
        ctx.arc(cx, cy, Math.max(4, outerR), 0, Math.PI * 2);
        ctx.fill();

        // Sharp white pinpoint singularity
        const pinpointR = Math.max(1.5, minDim * 0.006 * state.coreIntensity);
        ctx.fillStyle = `rgba(255, 255, 255, ${Math.min(1, state.coreIntensity * 1.1)})`;
        ctx.beginPath();
        ctx.arc(cx, cy, pinpointR, 0, Math.PI * 2);
        ctx.fill();
      }

      // 8. Scene 4 -> 5 White Horizontal Line Collapse Transition (8.52s - 9.52s)
      if (state.whiteLineOpacity > 0.005) {
        const lineHalfW = Math.min(width * 0.44, minDim * 0.56) * state.whiteLineWidthFactor;
        const a = state.whiteLineOpacity;

        const softBloom = ctx.createLinearGradient(cx - lineHalfW, cy, cx + lineHalfW, cy);
        softBloom.addColorStop(0, 'rgba(224, 242, 254, 0)');
        softBloom.addColorStop(0.25, `rgba(186, 230, 253, ${0.38 * a})`);
        softBloom.addColorStop(0.5, `rgba(255, 255, 255, ${0.75 * a})`);
        softBloom.addColorStop(0.75, `rgba(186, 230, 253, ${0.38 * a})`);
        softBloom.addColorStop(1, 'rgba(224, 242, 254, 0)');
        ctx.fillStyle = softBloom;
        ctx.fillRect(cx - lineHalfW, cy - 8, lineHalfW * 2, 16);

        const sharpLine = ctx.createLinearGradient(cx - lineHalfW, cy, cx + lineHalfW, cy);
        sharpLine.addColorStop(0, 'rgba(255, 255, 255, 0)');
        sharpLine.addColorStop(0.15, `rgba(255, 255, 255, ${0.72 * a})`);
        sharpLine.addColorStop(0.5, `rgba(255, 255, 255, ${a})`);
        sharpLine.addColorStop(0.85, `rgba(255, 255, 255, ${0.72 * a})`);
        sharpLine.addColorStop(1, 'rgba(255, 255, 255, 0)');
        ctx.fillStyle = sharpLine;
        ctx.fillRect(cx - lineHalfW, cy - 1, lineHalfW * 2, 2);
      }

      ctx.globalCompositeOperation = 'source-over';

      if (elapsedMs >= STARTUP_TOTAL_DURATION_MS) {
        finish();
        return;
      }
      rafId = window.requestAnimationFrame(renderFrame);
    };

    rafId = window.requestAnimationFrame(renderFrame);

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      ro?.disconnect();
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  return (
    <div
      ref={containerRef}
      data-testid="beru-cinematic-startup"
      data-startup-scene="awakening"
      className="fixed inset-0 z-50 flex min-h-[100dvh] w-full items-center justify-center overflow-hidden bg-black text-white select-none"
      role="region"
      aria-label="BERU AI Startup"
    >
      {/* 60 FPS Volumetric Energy & Particle Canvas */}
      <canvas
        ref={canvasRef}
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 h-full w-full"
      />

      {/* Subtle Vignette for Cinematic Depth */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_center,transparent_48%,rgba(0,0,0,0.68)_90%,#000000_100%)]"
      />

      {/* Scene 5 & 6: Original BERU AI Logo Reveal + "Developed by Rahat" */}
      <div className="pointer-events-none relative z-10 flex items-center justify-center px-6">
        <div className="relative flex items-center justify-center">
          <div
            ref={logoWrapRef}
            style={{ opacity: 0, transform: 'scale(0.94)' }}
            className="relative flex h-44 w-44 items-center justify-center sm:h-56 sm:w-56"
          >
            {/* Subtle White Volumetric Backlight Halo */}
            <div
              ref={logoGlowRef}
              aria-hidden="true"
              style={{
                opacity: 0,
                background:
                  'radial-gradient(circle at center, rgba(255,255,255,0.28) 0%, rgba(186,230,253,0.11) 38%, rgba(0,0,0,0) 70%)',
              }}
              className="pointer-events-none absolute -inset-12 rounded-full blur-2xl"
            />

            {/* Delicate Inner Feather-Edge White Aura */}
            <div
              aria-hidden="true"
              style={{
                background:
                  'radial-gradient(circle at center, rgba(255,255,255,0.14) 0%, rgba(224,242,254,0.06) 46%, rgba(0,0,0,0) 72%)',
              }}
              className="pointer-events-none absolute inset-2 rounded-full blur-md"
            />

            {/* Original Unaltered BERU AI Logo Asset */}
            {!logoImgFailed ? (
              <img
                src={ORIGINAL_BERU_LOGO_SRC}
                alt="BERU AI"
                referrerPolicy="no-referrer"
                onError={() => setLogoImgFailed(true)}
                className="relative z-10 h-full w-full object-contain select-none mix-blend-screen"
                style={{
                  filter: 'contrast(1.24) brightness(1.06)',
                  WebkitMaskImage: 'radial-gradient(circle at center, #000000 54%, transparent 88%)',
                  maskImage: 'radial-gradient(circle at center, #000000 54%, transparent 88%)',
                }}
              />
            ) : (
              <div className="relative z-10 flex h-full w-full items-center justify-center font-display text-2xl font-bold tracking-[0.26em] text-white">
                BERU AI
              </div>
            )}

            {/* Delicate Feather-Edge Rim Light Sweep */}
            <div
              ref={featherSweepRef}
              aria-hidden="true"
              style={{
                opacity: 0,
                backgroundImage:
                  'linear-gradient(112deg, transparent 22%, rgba(255,255,255,0.52) 48%, rgba(186,230,253,0.34) 53%, transparent 74%)',
                backgroundSize: '220% 100%',
              }}
              className="pointer-events-none absolute inset-4 z-20 rounded-full mix-blend-screen blur-[6px]"
            />
          </div>

          {/* Scene 6: Exact Developer Credit */}
          <p
            ref={creditRef}
            style={{
              opacity: 0,
              transform: 'translate3d(0, 8px, 0)',
              textShadow: '0 0 12px rgba(255, 255, 255, 0.42), 0 0 26px rgba(186, 230, 253, 0.2)',
            }}
            className="absolute inset-x-0 top-full mt-5 whitespace-nowrap text-center font-display text-xs font-normal tracking-[0.26em] text-white sm:mt-6 sm:text-[13px]"
          >
            Developed by Rahat
          </p>
        </div>
      </div>
    </div>
  );
};

function smoothstepAlpha(x: number, edge0: number, edge1: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}
