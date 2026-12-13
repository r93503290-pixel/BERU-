import React, { useEffect, useRef, useState } from 'react';

export type WaveformPaletteId =
  | 'indigo-emerald'
  | 'violet-blue'
  | 'amber-crimson'
  | 'cyan-teal'
  | 'monochrome'
  | 'custom';

export interface WaveformPaletteSpec {
  id: WaveformPaletteId;
  label: string;
  darkStops: [string, string, string];
  lightStops: [string, string, string];
  darkBarFill: string;
  lightBarFill: string;
}

export const WAVEFORM_PALETTES: WaveformPaletteSpec[] = [
  {
    id: 'indigo-emerald',
    label: 'Indigo Emerald',
    darkStops: ['#6366F1', '#34D399', '#818CF8'],
    lightStops: ['#4F46E5', '#059669', '#4F46E5'],
    darkBarFill: 'rgba(99, 102, 241, 0.22)',
    lightBarFill: 'rgba(79, 70, 229, 0.14)',
  },
  {
    id: 'violet-blue',
    label: 'Violet Blue',
    darkStops: ['#A855F7', '#38BDF8', '#6366F1'],
    lightStops: ['#7E22CE', '#0284C7', '#4F46E5'],
    darkBarFill: 'rgba(168, 85, 247, 0.22)',
    lightBarFill: 'rgba(126, 34, 206, 0.14)',
  },
  {
    id: 'amber-crimson',
    label: 'Amber Crimson',
    darkStops: ['#F59E0B', '#F43F5E', '#FB7185'],
    lightStops: ['#D97706', '#E11D48', '#BE123C'],
    darkBarFill: 'rgba(244, 63, 94, 0.20)',
    lightBarFill: 'rgba(225, 29, 72, 0.14)',
  },
  {
    id: 'cyan-teal',
    label: 'Cyan Mint',
    darkStops: ['#06B6D4', '#2DD4BF', '#22D3EE'],
    lightStops: ['#0891B2', '#0D9488', '#0284C7'],
    darkBarFill: 'rgba(6, 182, 212, 0.22)',
    lightBarFill: 'rgba(8, 145, 178, 0.14)',
  },
  {
    id: 'monochrome',
    label: 'Silver Slate',
    darkStops: ['#E2E8F0', '#94A3B8', '#F8FAFC'],
    lightStops: ['#0F172A', '#475569', '#1E293B'],
    darkBarFill: 'rgba(226, 232, 240, 0.18)',
    lightBarFill: 'rgba(15, 23, 42, 0.12)',
  },
];

interface AudioWaveformCanvasProps {
  analyser: AnalyserNode | null;
  isActive: boolean;
  voiceState: 'ready' | 'listening' | 'thinking' | 'speaking';
  sensitivity?: number;
  smoothing?: number;
  palette?: WaveformPaletteId;
  customStops?: [string, string, string];
  fallbackAmplitudeRef?: React.RefObject<number>;
  sourceLabel?: string;
}

export const AudioWaveformCanvas: React.FC<AudioWaveformCanvasProps> = ({
  analyser,
  isActive,
  voiceState,
  sensitivity = 1.4,
  smoothing = 0.75,
  palette = 'indigo-emerald',
  customStops = ['#6366F1', '#EC4899', '#22D3EE'],
  fallbackAmplitudeRef,
  sourceLabel,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const sizeRef = useRef<{ width: number; height: number; dpr: number }>({
    width: 320,
    height: 112,
    dpr: 1,
  });
  const [isDark, setIsDark] = useState<boolean>(() =>
    typeof document !== 'undefined' ? document.documentElement.classList.contains('dark') : true
  );
  const [metrics, setMetrics] = useState<{ peakPct: number; dbLabel: string }>({
    peakPct: 0,
    dbLabel: '-∞ dB',
  });

  const smoothLevelRef = useRef(0);
  const lastTelemetryRef = useRef(0);
  const phaseRef = useRef(0);
  const prevWaveRef = useRef<Float32Array | null>(null);
  const sensitivityRef = useRef(sensitivity);
  const smoothingRef = useRef(smoothing);

  useEffect(() => {
    sensitivityRef.current = Math.min(3, Math.max(0.5, sensitivity));
  }, [sensitivity]);

  useEffect(() => {
    const clamped = Math.min(0.95, Math.max(0, smoothing));
    smoothingRef.current = clamped;
    if (analyser) {
      try {
        analyser.smoothingTimeConstant = clamped;
      } catch {
        // ignore if context already closed
      }
    }
  }, [smoothing, analyser]);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const syncTheme = () => setIsDark(document.documentElement.classList.contains('dark'));
    syncTheme();
    const obs = new MutationObserver(syncTheme);
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    return () => obs.disconnect();
  }, []);

  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;

    const updateCanvasResolution = () => {
      const rect = container.getBoundingClientRect();
      const width = Math.max(160, Math.round(rect.width));
      const height = Math.max(88, Math.round(rect.height));
      const dpr = Math.min(3, Math.max(1, window.devicePixelRatio || 1));
      sizeRef.current = { width, height, dpr };
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
    };

    updateCanvasResolution();
    const ro = new ResizeObserver(updateCanvasResolution);
    ro.observe(container);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;

    const timeBuf = analyser ? new Float32Array(analyser.fftSize) : null;
    const freqBuf = analyser ? new Uint8Array(analyser.frequencyBinCount) : null;

    let rafId = 0;
    let running = true;
    let settleFrames = 0;

    const drawFrame = (now: number) => {
      if (!running) return;

      const { width, height, dpr } = sizeRef.current;
      const midY = height / 2;
      const sens = sensitivityRef.current;
      const smooth = smoothingRef.current;
      const levelDecay = 0.25 + smooth * 0.65; // 0.25 .. 0.87

      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);

      // Studio scope backdrop & calibrated amplitude hairlines
      ctx.fillStyle = isDark ? '#080B12' : '#F8FAFC';
      ctx.fillRect(0, 0, width, height);

      ctx.strokeStyle = isDark ? 'rgba(148, 163, 184, 0.12)' : 'rgba(15, 23, 42, 0.08)';
      ctx.lineWidth = 1;
      for (const ratio of [0.25, 0.5, 0.75]) {
        const y = Math.round(height * ratio) + 0.5;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(width, y);
        ctx.stroke();
      }

      let peak = 0;
      let rms = 0;

      if (analyser && timeBuf && freqBuf) {
        analyser.getFloatTimeDomainData(timeBuf);
        analyser.getByteFrequencyData(freqBuf);

        let sumSq = 0;
        for (let i = 0; i < timeBuf.length; i++) {
          const sample = timeBuf[i];
          const abs = Math.abs(sample);
          if (abs > peak) peak = abs;
          sumSq += sample * sample;
        }
        rms = Math.sqrt(sumSq / Math.max(1, timeBuf.length));
        const scaledPeak = Math.min(1, peak * sens);
        smoothLevelRef.current =
          smoothLevelRef.current * levelDecay + scaledPeak * (1 - levelDecay);

        // Mirrored harmonic spectrum bars from frequency bins
        const barCount = Math.min(48, Math.max(24, Math.floor(width / 8)));
        const step = width / barCount;
        const barWidth = Math.max(2, step * 0.48);
        const usableBins = Math.max(16, Math.floor(freqBuf.length * 0.65));
        const barGain = 0.55 + sens * 0.45;

        const activePalette =
          WAVEFORM_PALETTES.find((p) => p.id === palette) || WAVEFORM_PALETTES[0];
        const stops: [string, string, string] =
          palette === 'custom'
            ? customStops
            : isDark
              ? activePalette.darkStops
              : activePalette.lightStops;

        ctx.fillStyle =
          palette === 'custom'
            ? `${customStops[0]}33`
            : isDark
              ? activePalette.darkBarFill
              : activePalette.lightBarFill;
        for (let b = 0; b < barCount; b++) {
          const binIdx = Math.min(usableBins - 1, Math.floor((b / barCount) * usableBins));
          const mag = Math.min(1, (freqBuf[binIdx] / 255) * barGain);
          const barHalfH = Math.max(1, mag * (height * 0.38));
          const x = b * step + (step - barWidth) / 2;
          ctx.fillRect(x, midY - barHalfH, barWidth, barHalfH * 2);
        }

        // Real-time continuous time-domain oscilloscope curve
        const strokeGrad = ctx.createLinearGradient(0, 0, width, 0);
        strokeGrad.addColorStop(0, stops[0]);
        strokeGrad.addColorStop(0.5, stops[1]);
        strokeGrad.addColorStop(1, stops[2]);
        if (!isActive) {
          ctx.globalAlpha = 0.5;
        }

        const sampleCount = Math.min(128, Math.max(48, Math.floor(width / 3)));
        if (!prevWaveRef.current || prevWaveRef.current.length !== sampleCount) {
          prevWaveRef.current = new Float32Array(sampleCount);
        }
        const waveBlend = reducedMotion ? Math.max(0.5, smooth * 0.72) : smooth * 0.72;
        const points: Array<{ x: number; y: number }> = [];

        for (let s = 0; s < sampleCount; s++) {
          const t = s / (sampleCount - 1);
          const rawIdx = Math.min(timeBuf.length - 1, Math.round(t * (timeBuf.length - 1)));
          const amp = reducedMotion ? timeBuf[rawIdx] * 0.65 : timeBuf[rawIdx];
          const clamped = Math.max(-1, Math.min(1, amp * sens));
          const smoothedSample = prevWaveRef.current[s] * waveBlend + clamped * (1 - waveBlend);
          prevWaveRef.current[s] = smoothedSample;
          points.push({
            x: t * width,
            y: midY + smoothedSample * (height * 0.42),
          });
        }
        if (points.length > 1) {
          ctx.beginPath();
          ctx.moveTo(points[0].x, points[0].y);
          for (let i = 1; i < points.length - 1; i++) {
            const xc = (points[i].x + points[i + 1].x) / 2;
            const yc = (points[i].y + points[i + 1].y) / 2;
            ctx.quadraticCurveTo(points[i].x, points[i].y, xc, yc);
          }
          const last = points[points.length - 1];
          ctx.lineTo(last.x, last.y);
          ctx.strokeStyle = strokeGrad;
          ctx.lineWidth = 2;
          ctx.lineJoin = 'round';
          ctx.lineCap = 'round';
          ctx.stroke();
        }
      } else {
        // Fallback envelope mode (e.g. Device Web Speech boundary pulses or standby baseline)
        const rawTarget = isActive ? Math.max(0.08, fallbackAmplitudeRef?.current ?? 0) : 0;
        const target = Math.min(1, rawTarget * (sens / 1.4));
        if (fallbackAmplitudeRef && fallbackAmplitudeRef.current > 0.01) {
          fallbackAmplitudeRef.current *= 0.88 + smooth * 0.08;
        }
        smoothLevelRef.current =
          smoothLevelRef.current * levelDecay + target * (1 - levelDecay);
        peak = smoothLevelRef.current;
        rms = peak * 0.707;
        phaseRef.current += reducedMotion ? 0.04 : 0.14;

        const activePalette =
          WAVEFORM_PALETTES.find((p) => p.id === palette) || WAVEFORM_PALETTES[0];
        const stops: [string, string, string] =
          palette === 'custom'
            ? customStops
            : isDark
              ? activePalette.darkStops
              : activePalette.lightStops;

        const ampPx = smoothLevelRef.current * (height * 0.38);
        const strokeGrad = ctx.createLinearGradient(0, 0, width, 0);
        if (isActive && smoothLevelRef.current > 0.02) {
          strokeGrad.addColorStop(0, stops[0]);
          strokeGrad.addColorStop(0.5, stops[1]);
          strokeGrad.addColorStop(1, stops[2]);
        } else {
          strokeGrad.addColorStop(0, stops[0]);
          strokeGrad.addColorStop(0.5, stops[1]);
          strokeGrad.addColorStop(1, stops[2]);
          ctx.globalAlpha = 0.45;
        }

        if (reducedMotion || smoothLevelRef.current <= 0.015) {
          ctx.beginPath();
          ctx.moveTo(0, midY);
          ctx.lineTo(width, midY);
          ctx.strokeStyle = strokeGrad;
          ctx.lineWidth = 1.75;
          ctx.stroke();
        } else {
          ctx.beginPath();
          const steps = 96;
          for (let i = 0; i <= steps; i++) {
            const x = (i / steps) * width;
            const norm = i / steps;
            const windowGain = Math.sin(norm * Math.PI);
            const wave =
              Math.sin(norm * 14 + phaseRef.current) * 0.65 +
              Math.sin(norm * 29 - phaseRef.current * 1.4) * 0.35;
            const y = midY + wave * ampPx * windowGain;
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          ctx.strokeStyle = strokeGrad;
          ctx.lineWidth = 2;
          ctx.lineJoin = 'round';
          ctx.stroke();
        }
      }

      ctx.restore();

      if (now - lastTelemetryRef.current > 85) {
        lastTelemetryRef.current = now;
        const displayPeak = Math.min(100, Math.round(Math.max(peak, smoothLevelRef.current) * 100));
        const db = rms > 0.0008 ? Math.max(-60, Math.round(20 * Math.log10(rms) * 10) / 10) : null;
        setMetrics({
          peakPct: displayPeak,
          dbLabel: db !== null ? `${db.toFixed(1)} dB` : '-∞ dB',
        });
      }

      const stillSettling = smoothLevelRef.current > 0.01 && settleFrames < 24;
      if (isActive || analyser) {
        settleFrames = 0;
        rafId = requestAnimationFrame(drawFrame);
      } else if (stillSettling) {
        settleFrames += 1;
        rafId = requestAnimationFrame(drawFrame);
      } else {
        setMetrics({ peakPct: 0, dbLabel: '-∞ dB' });
      }
    };

    rafId = requestAnimationFrame(drawFrame);
    return () => {
      running = false;
      if (rafId) cancelAnimationFrame(rafId);
      prevWaveRef.current?.fill(0);
    };
  }, [analyser, isActive, isDark, palette, customStops, fallbackAmplitudeRef]);

  const resolvedSource =
    sourceLabel ||
    (analyser
      ? 'Web Audio Analyser'
      : isActive
        ? 'Speech Synthesis'
        : voiceState === 'listening'
          ? 'Microphone Input'
          : 'Standby');

  return (
    <div className="w-full space-y-2">
      <div className="flex items-center justify-between gap-3 text-xs text-slate-500 dark:text-slate-400">
        <span className="font-medium text-slate-700 dark:text-slate-200 whitespace-nowrap">
          TTS Waveform
        </span>
        <div className="flex items-center gap-2 font-mono tabular-nums text-[11px]">
          <span className="truncate max-w-[140px]">{resolvedSource}</span>
          <span aria-hidden="true">·</span>
          <span>{metrics.peakPct}%</span>
          <span aria-hidden="true">·</span>
          <span>{metrics.dbLabel}</span>
        </div>
      </div>

      <div
        ref={containerRef}
        className="relative h-28 w-full overflow-hidden rounded-xl border border-slate-200 bg-slate-50 dark:border-slate-800 dark:bg-[#080B12]"
      >
        <canvas
          ref={canvasRef}
          role="img"
          aria-label="Real-time text-to-speech audio amplitude waveform visualizer"
          className="block h-full w-full"
        />
      </div>
    </div>
  );
};
