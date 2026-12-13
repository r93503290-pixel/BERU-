export interface SmoothScrollStepInput {
  currentTop: number;
  targetTop: number;
  dtSeconds: number;
  speed?: number;
}

export interface SmoothScrollStepResult {
  nextTop: number;
  done: boolean;
}

/**
 * Computes the next scrollTop using frame-rate-independent exponential damping.
 * Unlike repeated CSS `behavior: 'smooth'` calls, this preserves velocity and
 * eases seamlessly even when targetTop grows on every streaming token.
 */
export function stepSmoothScroll({
  currentTop,
  targetTop,
  dtSeconds,
  speed = 12,
}: SmoothScrollStepInput): SmoothScrollStepResult {
  const safeTarget = Math.max(0, targetTop);
  const diff = safeTarget - currentTop;
  if (Math.abs(diff) <= 0.75) {
    return { nextTop: safeTarget, done: true };
  }

  const clampedDt = Math.min(0.05, Math.max(0.001, dtSeconds));
  const absDiff = Math.abs(diff);
  const effectiveSpeed = absDiff > 420 ? speed * 1.45 : speed;
  const alpha = 1 - Math.exp(-effectiveSpeed * clampedDt);
  const nextTop = currentTop + diff * alpha;

  if (Math.abs(safeTarget - nextTop) <= 0.5) {
    return { nextTop: safeTarget, done: true };
  }
  return { nextTop, done: false };
}

export function getDistanceFromBottom(
  scrollTop: number,
  clientHeight: number,
  scrollHeight: number
): number {
  return Math.max(0, scrollHeight - clientHeight - scrollTop);
}

export function isNearBottom(
  scrollTop: number,
  clientHeight: number,
  scrollHeight: number,
  thresholdPx = 48
): boolean {
  return getDistanceFromBottom(scrollTop, clientHeight, scrollHeight) <= thresholdPx;
}

export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export interface SmoothScrollFollower {
  schedule: (opts?: { speed?: number; onFrame?: () => void }) => void;
  snapToBottom: (onFrame?: () => void) => void;
  cancel: () => void;
  isActive: () => boolean;
  isProgrammaticScroll: () => boolean;
}

export function createSmoothScrollFollower(
  getElement: () => HTMLElement | null
): SmoothScrollFollower {
  let rafId = 0;
  let lastTs = 0;
  let activeSpeed = 12;
  let frameCallback: (() => void) | undefined;
  let programmaticScroll = false;

  const cancel = () => {
    if (rafId && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafId);
    }
    rafId = 0;
    lastTs = 0;
  };

  const applyScrollTop = (el: HTMLElement, value: number) => {
    programmaticScroll = true;
    el.scrollTop = value;
    frameCallback?.();
    if (typeof queueMicrotask === 'function') {
      queueMicrotask(() => {
        programmaticScroll = false;
      });
    } else {
      programmaticScroll = false;
    }
  };

  const snapToBottom = (onFrame?: () => void) => {
    cancel();
    if (onFrame) frameCallback = onFrame;
    const el = getElement();
    if (!el) return;
    const targetTop = Math.max(0, el.scrollHeight - el.clientHeight);
    applyScrollTop(el, targetTop);
  };

  const tick = (now: number) => {
    const el = getElement();
    if (!el) {
      cancel();
      return;
    }

    const dtSeconds = lastTs > 0 ? (now - lastTs) / 1000 : 1 / 60;
    lastTs = now;

    const targetTop = Math.max(0, el.scrollHeight - el.clientHeight);
    const { nextTop, done } = stepSmoothScroll({
      currentTop: el.scrollTop,
      targetTop,
      dtSeconds,
      speed: activeSpeed,
    });

    applyScrollTop(el, nextTop);

    if (done) {
      rafId = 0;
      lastTs = 0;
      return;
    }

    rafId = requestAnimationFrame(tick);
  };

  const schedule = (opts?: { speed?: number; onFrame?: () => void }) => {
    if (opts?.speed) activeSpeed = opts.speed;
    if (opts?.onFrame) frameCallback = opts.onFrame;

    const el = getElement();
    if (!el) return;

    if (prefersReducedMotion()) {
      snapToBottom(frameCallback);
      return;
    }

    const targetTop = Math.max(0, el.scrollHeight - el.clientHeight);
    if (Math.abs(targetTop - el.scrollTop) <= 0.75) {
      return;
    }

    if (!rafId && typeof requestAnimationFrame === 'function') {
      lastTs = 0;
      rafId = requestAnimationFrame(tick);
    }
  };

  return {
    schedule,
    snapToBottom,
    cancel,
    isActive: () => rafId !== 0,
    isProgrammaticScroll: () => programmaticScroll,
  };
}
