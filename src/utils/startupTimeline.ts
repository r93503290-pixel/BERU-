export const STARTUP_TOTAL_DURATION_MS = 11_800;
export const STARTUP_REDUCED_DURATION_MS = 2_200;

export function clamp01(value: number): number {
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 === edge0) return x >= edge1 ? 1 : 0;
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

export function easeOutCubic(t: number): number {
  const c = clamp01(t);
  return 1 - Math.pow(1 - c, 3);
}

export function easeInOutCubic(t: number): number {
  const c = clamp01(t);
  return c < 0.5 ? 4 * c * c * c : 1 - Math.pow(-2 * c + 2, 3) / 2;
}

export function easeInQuart(t: number): number {
  const c = clamp01(t);
  return c * c * c * c;
}

export type StartupSceneId =
  | 'awakening'
  | 'activation'
  | 'formation'
  | 'collapse'
  | 'logo_reveal'
  | 'developer_credit';

export interface StartupFrameState {
  tSec: number;
  scene: StartupSceneId;
  coreIntensity: number;
  beamSpread: number;
  beamIntensity: number;
  lensFlareAlpha: number;
  sideRingsOpacity: number;
  sideRingsOffsetFactor: number;
  sideRingsScale: number;
  particleActivation: number;
  orbitalMaturity: number;
  ringRadiusScale: number;
  ringVerticalFlatten: number;
  ringsOpacity: number;
  angularVelocityFactor: number;
  collapseProgress: number;
  whiteLineOpacity: number;
  whiteLineWidthFactor: number;
  logoOpacity: number;
  logoScale: number;
  logoGlowIntensity: number;
  featherSweepProgress: number;
  creditOpacity: number;
  creditOffsetY: number;
  containerOpacity: number;
}

export function getStartupScene(tSec: number): StartupSceneId {
  if (tSec < 2.0) return 'awakening';
  if (tSec < 5.0) return 'activation';
  if (tSec < 8.0) return 'formation';
  if (tSec < 9.0) return 'collapse';
  if (tSec < 10.0) return 'logo_reveal';
  return 'developer_credit';
}

export function computeStartupFrameState(elapsedMs: number): StartupFrameState {
  const tSec = Math.max(0, elapsedMs / 1000);
  const scene = getStartupScene(tSec);

  // Scene 1 (0-2s): Central core & horizontal anamorphic light beams + symmetric side circular outlines
  const coreAwaken = easeOutCubic(clamp01(tSec / 0.85));
  const coreCalmForLogo = 1 - smoothstep(8.95, 9.85, tSec) * 0.82;
  const coreIntensity = coreAwaken * coreCalmForLogo;

  const beamExtend = easeOutCubic(clamp01((tSec - 0.2) / 1.55));
  const beamHold = 1 - smoothstep(2.4, 5.2, tSec) * 0.42;
  const beamLineSurge = smoothstep(8.4, 8.88, tSec) * 0.55;
  const beamFadeOut = 1 - smoothstep(8.98, 9.6, tSec);
  const beamSpread = clamp01(beamExtend * (1 - smoothstep(9.05, 9.65, tSec) * 0.35));
  const beamIntensity = clamp01((beamExtend * beamHold + beamLineSurge) * beamFadeOut);

  const lensFlareAlpha =
    smoothstep(0.25, 1.1, tSec) * (1 - smoothstep(8.85, 9.45, tSec)) * (0.65 + 0.35 * smoothstep(4.5, 7.2, tSec));

  // Side circular outlines appear on both sides (0.6-2.0s), expand & converge cleanly toward center (2.0-3.4s)
  const sideAppear = smoothstep(0.55, 1.45, tSec);
  const sideConverge = easeInOutCubic(clamp01((tSec - 2.0) / 1.45));
  const sideRingsOpacity = sideAppear * (1 - smoothstep(2.7, 3.65, tSec));
  const sideRingsOffsetFactor = 1 - sideConverge;
  const sideRingsScale = 0.72 + 0.28 * sideAppear + 2.35 * sideConverge;

  // Scene 2-3 (2-8s): Particle activation & multi-ring circular formation
  const particleActivation = easeInOutCubic(clamp01((tSec - 2.0) / 2.65));
  const orbitalMaturity = smoothstep(2.35, 5.2, tSec);

  // Scene 4 (8-9s): Collapse into center and flatten into horizontal white light line
  const collapseProgress = easeInOutCubic(clamp01((tSec - 8.0) / 0.88));
  const flattenProgress = smoothstep(8.42, 8.88, tSec);

  const ringExpand = 0.32 + 0.68 * easeOutCubic(clamp01((tSec - 2.0) / 2.6));
  const ringRadiusScale = Math.max(0.015, ringExpand * (1 - collapseProgress * 0.96));
  const ringVerticalFlatten = 1 - flattenProgress * 0.985;

  const ringsAppear = smoothstep(2.15, 3.2, tSec);
  const ringsFadeOut = 1 - smoothstep(8.72, 9.02, tSec);
  const ringsOpacity = ringsAppear * ringsFadeOut;

  // Angular velocity rises cleanly in Scene 2-3 and accelerates subtly during angular-momentum collapse
  const angularVelocityFactor =
    0.35 +
    0.65 * easeInOutCubic(clamp01((tSec - 2.0) / 3.0)) +
    collapseProgress * 1.65;

  // White horizontal transition line (8.55-9.55s)
  const whiteLineIn = smoothstep(8.52, 8.88, tSec);
  const whiteLineOut = 1 - smoothstep(9.05, 9.52, tSec);
  const whiteLineOpacity = clamp01(whiteLineIn * whiteLineOut);
  const whiteLineWidthFactor =
    0.25 + 0.75 * easeOutCubic(clamp01((tSec - 8.5) / 0.4)) - 0.55 * smoothstep(9.05, 9.52, tSec);

  // Scene 5 (9-10s): Original BERU AI logo reveal with white glow & feather-edge lighting
  const logoOpacity = smoothstep(9.0, 9.75, tSec);
  const logoScale = 0.94 + 0.06 * easeOutCubic(clamp01((tSec - 9.0) / 0.92));
  const logoGlowIntensity =
    smoothstep(9.05, 9.85, tSec) * (0.85 + 0.15 * Math.sin(Math.max(0, tSec - 9.2) * 2.2));
  const featherSweepProgress = clamp01((tSec - 9.2) / 1.45);

  // Scene 6 (10-12s): "Developed by Rahat" subtle fade-in & seamless exit dissolve
  const creditOpacity = smoothstep(10.0, 10.72, tSec);
  const creditOffsetY = 8 * (1 - easeOutCubic(clamp01((tSec - 10.0) / 0.78)));

  const containerOpacity = 1 - smoothstep(11.35, 11.8, tSec);

  return {
    tSec,
    scene,
    coreIntensity,
    beamSpread,
    beamIntensity,
    lensFlareAlpha,
    sideRingsOpacity,
    sideRingsOffsetFactor,
    sideRingsScale,
    particleActivation,
    orbitalMaturity,
    ringRadiusScale,
    ringVerticalFlatten,
    ringsOpacity,
    angularVelocityFactor,
    collapseProgress,
    whiteLineOpacity,
    whiteLineWidthFactor,
    logoOpacity,
    logoScale,
    logoGlowIntensity,
    featherSweepProgress,
    creditOpacity,
    creditOffsetY,
    containerOpacity,
  };
}
