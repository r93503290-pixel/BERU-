import React, { useEffect, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { Check, ChevronRight } from 'lucide-react';
import type { ThinkStep } from '../types';

/** Four-point sparkle in the violet palette, matching the shape of the app's SparkleLogo. */
export const VioletSparkle: React.FC<{ size?: number; animated?: boolean }> = ({ size = 18, animated = false }) => (
  <span className="relative inline-flex shrink-0 items-center justify-center" style={{ width: size, height: size }}>
    {animated && (
      <span
        aria-hidden="true"
        className="absolute -inset-1 rounded-full bg-violet-500/30 blur-md"
        style={{ animation: 'beru-glow 1.8s ease-in-out infinite' }}
      />
    )}
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden="true"
      className="relative"
      style={animated ? { animation: 'beru-sparkle-spin 2.4s ease-in-out infinite' } : undefined}
    >
      <defs>
        <linearGradient id="beruVioletSpark" x1="2" y1="2" x2="22" y2="22" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#c4b5fd" />
          <stop offset="0.5" stopColor="#8b5cf6" />
          <stop offset="1" stopColor="#c026d3" />
        </linearGradient>
      </defs>
      <path
        d="M12 2C12.8 7.5 16.5 11.2 22 12C16.5 12.8 12.8 16.5 12 22C11.2 16.5 7.5 12.8 2 12C7.5 11.2 11.2 7.5 12 2Z"
        fill="url(#beruVioletSpark)"
      />
    </svg>
  </span>
);

/**
 * Step-by-step progress shown while a reply is being generated.
 * Live: sparkle + shimmering "Thinking" + elapsed timer + the steps as they happen.
 * Finished: collapses to "Thought for X.Xs" (tap to re-open the steps).
 */
export const ThinkingProgress: React.FC<{ steps: ThinkStep[]; thoughtMs?: number }> = ({ steps, thoughtMs }) => {
  const reduceMotion = useReducedMotion();
  const live = steps.some((s) => s.state === 'active');
  const [open, setOpen] = useState(false);
  const [elapsed, setElapsed] = useState(0);

  useEffect(() => {
    if (!live) return;
    const t0 = Date.now();
    setElapsed(0);
    const id = setInterval(() => setElapsed(Date.now() - t0), 200);
    return () => clearInterval(id);
  }, [live]);

  useEffect(() => {
    if (!live) setOpen(false);
  }, [live]);

  const showList = live || open;
  const doneLabel = thoughtMs ? `Thought for ${(thoughtMs / 1000).toFixed(1)}s` : 'Show steps';

  return (
    <div className="my-1">
      <button
        type="button"
        disabled={live}
        onClick={() => setOpen((v) => !v)}
        aria-expanded={showList}
        className="flex items-center gap-2 text-left disabled:cursor-default"
      >
        <VioletSparkle animated={live} />
        {live ? (
          <>
            <span role="status" aria-live="polite" className="beru-shimmer-text text-sm font-medium">
              Thinking
            </span>
            <span className="font-mono text-[11px] tabular-nums text-violet-500/80 dark:text-violet-300/80">
              {(elapsed / 1000).toFixed(1)}s
            </span>
          </>
        ) : (
          <>
            <span className="text-sm text-slate-500 dark:text-slate-400">{doneLabel}</span>
            <ChevronRight
              className={`h-3.5 w-3.5 text-slate-400 transition-transform ${open ? 'rotate-90' : ''}`}
              aria-hidden="true"
            />
          </>
        )}
      </button>

      {live && (
        <div aria-hidden="true" className="mt-2 h-0.5 w-40 overflow-hidden rounded-full bg-violet-500/15">
          <div
            className="h-full w-1/3 rounded-full bg-gradient-to-r from-violet-500 to-fuchsia-500"
            style={{ animation: 'beru-slide 1.4s ease-in-out infinite' }}
          />
        </div>
      )}

      {showList && (
        <ol className="mt-3 space-y-0 pl-0.5">
          {steps.map((s, i) => {
            const done = s.state === 'done';
            const last = i === steps.length - 1;
            return (
              <motion.li
                key={s.id}
                initial={reduceMotion ? false : { opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.25 }}
                className="relative flex items-start gap-2.5 pb-2.5 last:pb-0"
              >
                {!last && (
                  <span aria-hidden="true" className="absolute left-[7.5px] top-5 h-[calc(100%-12px)] w-px bg-violet-500/25" />
                )}
                <span className="relative z-10 mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center">
                  {done ? (
                    <span className="flex h-4 w-4 items-center justify-center rounded-full bg-violet-500/20 text-violet-600 dark:text-violet-300">
                      <Check className="h-2.5 w-2.5" strokeWidth={3} aria-hidden="true" />
                    </span>
                  ) : (
                    <span className="relative flex h-4 w-4 items-center justify-center">
                      <span className="absolute inset-0 animate-ping rounded-full bg-violet-500/40" />
                      <span className="h-2 w-2 rounded-full bg-violet-500" />
                    </span>
                  )}
                </span>
                <span
                  className={
                    done
                      ? 'text-[13px] leading-5 text-slate-500 dark:text-slate-400'
                      : 'beru-shimmer-text text-[13px] font-medium leading-5'
                  }
                >
                  {s.label}
                </span>
              </motion.li>
            );
          })}
        </ol>
      )}
    </div>
  );
};

/**
 * Minimalist loading indicator consisting of three aligned circular dots
 * with a continuous synchronized wave / scale and opacity animation loop
 * matching the futuristic color palette of Beru.
 */
export const FuturisticLoader: React.FC<{ size?: 'sm' | 'md' | 'lg'; text?: string }> = ({ size = 'md', text }) => {
  const dotSize = size === 'sm' ? 'h-2 w-2' : size === 'lg' ? 'h-3.5 w-3.5' : 'h-2.5 w-2.5';
  const gap = size === 'sm' ? 'gap-1.5' : size === 'lg' ? 'gap-3' : 'gap-2';
  return (
    <div className="inline-flex items-center gap-3">
      <div className={`flex items-center ${gap}`} role="status" aria-label={text || 'Loading'}>
        <div
          className={`${dotSize} rounded-full bg-gradient-to-r from-violet-500 to-indigo-500`}
          style={{ animation: 'beru-dot-wave 1.4s ease-in-out infinite' }}
        />
        <div
          className={`${dotSize} rounded-full bg-gradient-to-r from-indigo-500 to-fuchsia-500`}
          style={{ animation: 'beru-dot-wave 1.4s ease-in-out 0.2s infinite' }}
        />
        <div
          className={`${dotSize} rounded-full bg-gradient-to-r from-fuchsia-500 to-pink-500`}
          style={{ animation: 'beru-dot-wave 1.4s ease-in-out 0.4s infinite' }}
        />
      </div>
      {text && <span className="beru-shimmer-text text-sm font-medium">{text}</span>}
    </div>
  );
};
