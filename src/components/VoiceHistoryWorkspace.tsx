import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Clock,
  Copy,
  Download,
  Mic,
  Pause,
  Play,
  Search,
  Square,
  Trash2,
  Volume2,
} from 'lucide-react';
import { apiFetch, getAuthHeaders } from '../utils/api';
import {
  formatVoiceDuration,
  getSharedAudioPlaybackGraph,
  speakTextUnified,
  unlockAudioPlayback,
} from '../utils/voiceAudio';
import {
  AudioWaveformCanvas,
  WAVEFORM_PALETTES,
  type WaveformPaletteId,
} from './AudioWaveformCanvas';
import type { UserSettings, VoiceHistoryItem, VoiceHistorySource } from '../types';

interface VoiceHistoryWorkspaceProps {
  items: VoiceHistoryItem[];
  setItems: React.Dispatch<React.SetStateAction<VoiceHistoryItem[]>>;
  settings: UserSettings;
  onNavigateTab: (tab: 'voice' | 'voice-history') => void;
  onToast: (msg: string, type?: 'ok' | 'err') => void;
}

function formatSourceLabel(source: VoiceHistorySource | string): string {
  if (source === 'gemini_live') return 'Gemini Live';
  if (source === 'turn') return 'Conversation Turn';
  return 'Voice Preview';
}

function formatEngineLabel(engine: string): string {
  if (engine === 'gemini-tts') return 'Gemini TTS';
  if (engine === 'openai-tts') return 'OpenAI TTS';
  if (engine === 'gemini-live') return 'Gemini Live Stream';
  return 'Device Speech';
}

function formatRelativeTime(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const diffSec = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (diffSec < 45) return 'Just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86_400) return `${Math.floor(diffSec / 3600)}h ago`;
  return `${Math.floor(diffSec / 86_400)}d ago`;
}

export const VoiceHistoryWorkspace: React.FC<VoiceHistoryWorkspaceProps> = ({
  items,
  setItems,
  settings,
  onNavigateTab,
  onToast,
}) => {
  const [query, setQuery] = useState('');
  const [sourceFilter, setSourceFilter] = useState<'all' | VoiceHistorySource>('all');
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [loadingList, setLoadingList] = useState(false);

  // Playback state
  const [activeId, setActiveId] = useState<string | null>(null);
  const [playerStatus, setPlayerStatus] = useState<'idle' | 'loading' | 'playing' | 'paused'>('idle');
  const [positionSec, setPositionSec] = useState(0);
  const [durationSec, setDurationSec] = useState(0);
  const [playbackRate, setPlaybackRate] = useState<number>(1);
  const [activeAnalyser, setActiveAnalyser] = useState<AnalyserNode | null>(null);
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});

  // Cached decoded buffers per history entry so repeat replays & seeks are instantaneous
  const decodedCacheRef = useRef<Map<string, AudioBuffer>>(new Map());
  const sourceNodeRef = useRef<AudioBufferSourceNode | null>(null);
  const stopDeviceRef = useRef<(() => void) | null>(null);
  const speechPulseRef = useRef(0);
  const playStartCtxTimeRef = useRef(0);
  const playStartOffsetRef = useRef(0);
  const playbackRateRef = useRef(playbackRate);
  const activeIdRef = useRef<string | null>(activeId);
  const playerStatusRef = useRef(playerStatus);
  const rafRef = useRef(0);

  playbackRateRef.current = playbackRate;
  activeIdRef.current = activeId;
  playerStatusRef.current = playerStatus;

  const [waveformSensitivity] = useState<number>(() => {
    try {
      const raw = Number(localStorage.getItem('beru_waveform_sensitivity'));
      return Number.isFinite(raw) && raw >= 0.5 && raw <= 3 ? raw : 1.4;
    } catch {
      return 1.4;
    }
  });
  const [waveformSmoothing] = useState<number>(() => {
    try {
      const raw = Number(localStorage.getItem('beru_waveform_smoothing'));
      return Number.isFinite(raw) && raw >= 0 && raw <= 0.95 ? raw : 0.75;
    } catch {
      return 0.75;
    }
  });
  const [waveformPalette] = useState<WaveformPaletteId>(() => {
    try {
      const raw = localStorage.getItem('beru_waveform_palette') as WaveformPaletteId | null;
      return raw === 'custom' || (raw && WAVEFORM_PALETTES.some((p) => p.id === raw))
        ? raw
        : 'indigo-emerald';
    } catch {
      return 'indigo-emerald';
    }
  });
  const [customWaveformStops] = useState<[string, string, string]>(() => {
    try {
      const parsed = JSON.parse(localStorage.getItem('beru_waveform_custom_stops') || '[]');
      if (
        Array.isArray(parsed) &&
        parsed.length === 3 &&
        parsed.every((c) => typeof c === 'string' && /^#[0-9a-fA-F]{6}$/.test(c))
      ) {
        return parsed as [string, string, string];
      }
    } catch {
      // ignore
    }
    return ['#6366F1', '#EC4899', '#22D3EE'];
  });

  const refreshHistory = useCallback(async () => {
    setLoadingList(true);
    try {
      const res = await apiFetch<{ items: VoiceHistoryItem[] }>('/api/voice/history?limit=150');
      setItems(res.items || []);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to load voice history.', 'err');
    } finally {
      setLoadingList(false);
    }
  }, [setItems, onToast]);

  useEffect(() => {
    void refreshHistory();
  }, [refreshHistory]);

  const stopPlayback = useCallback((clearActive = true) => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
    if (sourceNodeRef.current) {
      sourceNodeRef.current.onended = null;
      try {
        sourceNodeRef.current.stop();
        sourceNodeRef.current.disconnect();
      } catch {
        // ignore
      }
      sourceNodeRef.current = null;
    }
    stopDeviceRef.current?.();
    stopDeviceRef.current = null;
    if (typeof window !== 'undefined' && window.speechSynthesis) {
      window.speechSynthesis.cancel();
    }
    speechPulseRef.current = 0;
    setActiveAnalyser(null);
    setPlayerStatus('idle');
    setPositionSec(0);
    if (clearActive) {
      setActiveId(null);
      setDurationSec(0);
    }
  }, []);

  useEffect(() => {
    return () => {
      stopPlayback(true);
    };
  }, [stopPlayback]);

  const startBufferPlayback = useCallback(
    (itemId: string, buffer: AudioBuffer, offsetSec: number, rate: number) => {
      const graph = getSharedAudioPlaybackGraph();
      if (!graph) {
        onToast('Web Audio playback is not supported in this browser.', 'err');
        stopPlayback(true);
        return;
      }
      const { ctx, analyser } = graph;
      if (ctx.state === 'suspended') {
        void ctx.resume().catch(() => {});
      }

      if (sourceNodeRef.current) {
        sourceNodeRef.current.onended = null;
        try {
          sourceNodeRef.current.stop();
          sourceNodeRef.current.disconnect();
        } catch {
          // ignore
        }
        sourceNodeRef.current = null;
      }

      const clampedOffset = Math.max(0, Math.min(buffer.duration, offsetSec));
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.playbackRate.value = rate;
      src.connect(analyser);
      sourceNodeRef.current = src;

      playStartCtxTimeRef.current = ctx.currentTime;
      playStartOffsetRef.current = clampedOffset;
      setActiveId(itemId);
      setDurationSec(buffer.duration);
      setPositionSec(clampedOffset);
      setActiveAnalyser(analyser);
      setPlayerStatus('playing');

      src.onended = () => {
        if (sourceNodeRef.current !== src) return;
        sourceNodeRef.current = null;
        if (rafRef.current) {
          cancelAnimationFrame(rafRef.current);
          rafRef.current = 0;
        }
        setActiveAnalyser(null);
        setPlayerStatus('idle');
        setPositionSec(0);
      };

      const updateProgress = () => {
        if (sourceNodeRef.current !== src || playerStatusRef.current !== 'playing') return;
        const elapsed = (ctx.currentTime - playStartCtxTimeRef.current) * playbackRateRef.current;
        const nextPos = Math.min(buffer.duration, playStartOffsetRef.current + elapsed);
        setPositionSec(nextPos);
        if (nextPos < buffer.duration) {
          rafRef.current = requestAnimationFrame(updateProgress);
        }
      };

      src.start(0, clampedOffset);
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      rafRef.current = requestAnimationFrame(updateProgress);
    },
    [onToast, stopPlayback]
  );

  const handlePlayItem = useCallback(
    async (item: VoiceHistoryItem) => {
      unlockAudioPlayback();

      // Toggle pause/resume if clicking the currently active buffered item
      if (activeId === item.id && item.has_audio) {
        const cached = decodedCacheRef.current.get(item.id);
        if (playerStatus === 'playing' && cached) {
          const graph = getSharedAudioPlaybackGraph();
          const currentPos = graph
            ? Math.min(
                cached.duration,
                playStartOffsetRef.current +
                  (graph.ctx.currentTime - playStartCtxTimeRef.current) * playbackRateRef.current
              )
            : positionSec;
          if (sourceNodeRef.current) {
            sourceNodeRef.current.onended = null;
            try {
              sourceNodeRef.current.stop();
              sourceNodeRef.current.disconnect();
            } catch {
              // ignore
            }
            sourceNodeRef.current = null;
          }
          if (rafRef.current) {
            cancelAnimationFrame(rafRef.current);
            rafRef.current = 0;
          }
          setActiveAnalyser(null);
          setPositionSec(currentPos);
          setPlayerStatus('paused');
          return;
        }
        if (playerStatus === 'paused' && cached) {
          startBufferPlayback(item.id, cached, positionSec, playbackRateRef.current);
          return;
        }
      }

      if (activeId === item.id && playerStatus === 'playing' && !item.has_audio) {
        stopPlayback(true);
        return;
      }

      stopPlayback(false);
      setActiveId(item.id);
      setDurationSec(Math.max(0.1, item.duration_ms / 1000));
      setPositionSec(0);

      if (item.has_audio) {
        const cached = decodedCacheRef.current.get(item.id);
        if (cached) {
          startBufferPlayback(item.id, cached, 0, playbackRateRef.current);
          return;
        }
        setPlayerStatus('loading');
        try {
          const res = await fetch(`/api/voice/history/${encodeURIComponent(item.id)}/audio`, {
            method: 'GET',
            credentials: 'include',
            headers: { ...getAuthHeaders() },
          });
          if (!res.ok) {
            throw new Error('Could not load saved audio recording.');
          }
          const ab = await res.arrayBuffer();
          if (activeIdRef.current !== item.id) return;
          const graph = getSharedAudioPlaybackGraph();
          if (!graph) throw new Error('Web Audio API unavailable.');
          const decoded = await graph.ctx.decodeAudioData(ab.slice(0));
          decodedCacheRef.current.set(item.id, decoded);
          if (activeIdRef.current !== item.id) return;
          startBufferPlayback(item.id, decoded, 0, playbackRateRef.current);
        } catch (err) {
          onToast(err instanceof Error ? err.message : 'Replay failed.', 'err');
          stopPlayback(true);
        }
        return;
      }

      // Replay entries recorded under Device Web Speech via device/unified TTS
      setPlayerStatus('playing');
      const startTime = performance.now();
      const estDurationSec = Math.max(0.5, item.duration_ms / 1000);
      const tick = () => {
        if (activeIdRef.current !== item.id || playerStatusRef.current !== 'playing') return;
        const elapsed = ((performance.now() - startTime) / 1000) * playbackRateRef.current;
        setPositionSec(Math.min(estDurationSec, elapsed));
        rafRef.current = requestAnimationFrame(tick);
      };
      rafRef.current = requestAnimationFrame(tick);

      try {
        await speakTextUnified({
          text: item.text,
          settings: {
            ...settings,
            ttsEngine: 'device',
            voiceGender: item.voice_gender,
            voiceLang: item.voice_lang || settings.voiceLang,
            voiceRate: playbackRateRef.current,
          },
          onSpeechBoundary: (pulse) => {
            speechPulseRef.current = pulse;
          },
          onStopHandle: (fn) => {
            stopDeviceRef.current = fn;
          },
        });
      } catch (err) {
        if (activeIdRef.current === item.id) {
          onToast(err instanceof Error ? err.message : 'Speech replay failed.', 'err');
        }
      } finally {
        if (activeIdRef.current === item.id) {
          stopPlayback(false);
        }
      }
    },
    [activeId, onToast, playerStatus, positionSec, settings, startBufferPlayback, stopPlayback]
  );

  const handleSeek = (nextSec: number) => {
    if (!activeId) return;
    const cached = decodedCacheRef.current.get(activeId);
    if (!cached) return;
    const clamped = Math.max(0, Math.min(cached.duration, nextSec));
    setPositionSec(clamped);
    if (playerStatus === 'playing') {
      startBufferPlayback(activeId, cached, clamped, playbackRateRef.current);
    }
  };

  const handleRateChange = (nextRate: number) => {
    setPlaybackRate(nextRate);
    playbackRateRef.current = nextRate;
    if (sourceNodeRef.current && playerStatus === 'playing' && activeId) {
      const cached = decodedCacheRef.current.get(activeId);
      const graph = getSharedAudioPlaybackGraph();
      if (cached && graph) {
        const currentPos = Math.min(
          cached.duration,
          playStartOffsetRef.current +
            (graph.ctx.currentTime - playStartCtxTimeRef.current) * playbackRate
        );
        startBufferPlayback(activeId, cached, currentPos, nextRate);
      } else {
        sourceNodeRef.current.playbackRate.value = nextRate;
      }
    }
  };

  const handleDownload = async (item: VoiceHistoryItem) => {
    if (!item.has_audio) {
      onToast('No audio file stored for device speech entries.', 'err');
      return;
    }
    try {
      const res = await fetch(`/api/voice/history/${encodeURIComponent(item.id)}/audio`, {
        method: 'GET',
        credentials: 'include',
        headers: { ...getAuthHeaders() },
      });
      if (!res.ok) throw new Error('Audio download failed.');
      const blob = await res.blob();
      const ext = item.mime_type.includes('mpeg') || item.mime_type.includes('mp3') ? 'mp3' : 'wav';
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `beru-voice-${item.id}.${ext}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Download failed.', 'err');
    }
  };

  const handleDeleteItem = async (id: string) => {
    try {
      await apiFetch(`/api/voice/history/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (activeId === id) {
        stopPlayback(true);
      }
      decodedCacheRef.current.delete(id);
      setItems((prev) => prev.filter((item) => item.id !== id));
      onToast('Removed recording from Voice History.');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to delete entry.', 'err');
    }
  };

  const handleClearAll = async () => {
    try {
      await apiFetch('/api/voice/history', { method: 'DELETE' });
      stopPlayback(true);
      decodedCacheRef.current.clear();
      setItems([]);
      setConfirmClearAll(false);
      onToast('Cleared all Voice History.');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to clear Voice History.', 'err');
    }
  };

  const filteredItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter((item) => {
      if (sourceFilter !== 'all' && item.source !== sourceFilter) return false;
      if (!q) return true;
      return (
        item.text.toLowerCase().includes(q) ||
        item.prompt_text.toLowerCase().includes(q) ||
        item.engine.toLowerCase().includes(q) ||
        item.voice_lang.toLowerCase().includes(q)
      );
    });
  }, [items, query, sourceFilter]);

  const totalDurationMs = useMemo(
    () => filteredItems.reduce((acc, item) => acc + Math.max(0, Number(item.duration_ms || 0)), 0),
    [filteredItems]
  );

  const activeItem = useMemo(
    () => items.find((i) => i.id === activeId) || null,
    [items, activeId]
  );

  return (
    <div className="h-full overflow-y-auto px-6 py-6">
      <div className="mx-auto max-w-5xl space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-2xl font-bold text-slate-900 dark:text-white">
              Voice History
            </h2>
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
              Browse and replay previous audio outputs generated in Voice Studio with timestamps and duration.
            </p>
          </div>

          <div
            role="tablist"
            aria-label="Voice workspace views"
            className="inline-flex rounded-xl border border-slate-200 bg-slate-100 p-1 dark:border-slate-800 dark:bg-[#121620]"
          >
            <button
              type="button"
              role="tab"
              aria-selected={false}
              onClick={() => {
                stopPlayback(true);
                onNavigateTab('voice');
              }}
              className="rounded-lg px-3.5 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white whitespace-nowrap"
            >
              Voice Studio
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={true}
              onClick={() => onNavigateTab('voice-history')}
              className="inline-flex items-center gap-1.5 rounded-lg bg-white px-3.5 py-1.5 text-xs font-semibold text-slate-900 shadow-sm dark:bg-slate-800 dark:text-white whitespace-nowrap"
            >
              <span>Voice History</span>
              <span className="rounded-md bg-slate-200/80 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-slate-700 dark:bg-slate-700 dark:text-slate-200">
                {items.length}
              </span>
            </button>
          </div>
        </div>

        {/* Active Replay Deck */}
        <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#121620]">
          <AudioWaveformCanvas
            analyser={activeAnalyser}
            isActive={playerStatus === 'playing'}
            voiceState={playerStatus === 'playing' ? 'speaking' : 'ready'}
            sensitivity={waveformSensitivity}
            smoothing={waveformSmoothing}
            palette={waveformPalette}
            customStops={customWaveformStops}
            fallbackAmplitudeRef={speechPulseRef}
            sourceLabel={
              activeItem
                ? playerStatus === 'loading'
                  ? 'Loading audio…'
                  : playerStatus === 'playing'
                    ? formatEngineLabel(activeItem.engine)
                    : playerStatus === 'paused'
                      ? 'Paused'
                      : 'Ready to replay'
                : 'Select an output to replay'
            }
          />

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={!activeItem && filteredItems.length === 0}
                onClick={() => {
                  const target = activeItem || filteredItems[0];
                  if (target) void handlePlayItem(target);
                }}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-40 whitespace-nowrap"
              >
                {playerStatus === 'playing' ? (
                  <>
                    <Pause className="h-3.5 w-3.5" />
                    Pause
                  </>
                ) : (
                  <>
                    <Play className="h-3.5 w-3.5" />
                    {playerStatus === 'paused' ? 'Resume' : 'Play'}
                  </>
                )}
              </button>

              <button
                type="button"
                disabled={playerStatus === 'idle'}
                onClick={() => stopPlayback(false)}
                aria-label="Stop playback"
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-slate-200 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap"
              >
                <Square className="h-3.5 w-3.5" />
                Stop
              </button>
            </div>

            <div className="flex min-w-[180px] flex-1 items-center gap-3">
              <input
                type="range"
                aria-label="Seek audio position"
                min={0}
                max={Math.max(0.1, durationSec || (activeItem ? activeItem.duration_ms / 1000 : 1))}
                step={0.05}
                value={positionSec}
                disabled={!activeItem || !activeItem.has_audio}
                onChange={(e) => handleSeek(Number(e.target.value))}
                className="h-5 w-full cursor-pointer accent-indigo-600 disabled:cursor-default disabled:opacity-40 dark:accent-indigo-400"
              />
              <span className="shrink-0 font-mono text-xs tabular-nums text-slate-600 dark:text-slate-300">
                {formatVoiceDuration(positionSec * 1000)} /{' '}
                {formatVoiceDuration(
                  durationSec > 0 ? durationSec * 1000 : activeItem?.duration_ms || 0
                )}
              </span>
            </div>

            <div className="flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 p-0.5 dark:border-slate-700 dark:bg-slate-900">
              {[0.75, 1, 1.25, 1.5].map((rate) => (
                <button
                  key={rate}
                  type="button"
                  onClick={() => handleRateChange(rate)}
                  className={`rounded-md px-2 py-1 font-mono text-[11px] tabular-nums transition-colors ${
                    playbackRate === rate
                      ? 'bg-white font-semibold text-slate-900 shadow-sm dark:bg-slate-800 dark:text-white'
                      : 'text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
                  }`}
                >
                  {rate}x
                </button>
              ))}
            </div>
          </div>

          {activeItem && (
            <div className="rounded-xl border border-slate-200/80 bg-slate-50/80 px-3.5 py-2.5 text-xs text-slate-700 dark:border-white/[0.06] dark:bg-slate-900/60 dark:text-slate-300">
              <span className="font-semibold text-slate-900 dark:text-white">Now playing: </span>
              <span className="line-clamp-2">{activeItem.text}</span>
            </div>
          )}
        </div>

        {/* Search & Filters */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="relative min-w-[220px] flex-1">
            <Search className="pointer-events-none absolute left-3.5 top-2.5 h-4 w-4 text-slate-400" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search spoken output, prompt, language, or engine…"
              className="w-full rounded-xl border border-slate-200 bg-white py-2 pl-10 pr-4 text-sm text-slate-900 outline-none focus:border-indigo-500 dark:border-slate-800 dark:bg-[#121620] dark:text-white"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-xl border border-slate-200 bg-white p-1 dark:border-slate-800 dark:bg-[#121620]">
              {(
                [
                  { id: 'all', label: 'All' },
                  { id: 'preview', label: 'Preview' },
                  { id: 'turn', label: 'Turn Voice' },
                  { id: 'gemini_live', label: 'Gemini Live' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setSourceFilter(tab.id)}
                  className={`rounded-lg px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                    sourceFilter === tab.id
                      ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-950'
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {items.length > 0 &&
              (!confirmClearAll ? (
                <button
                  type="button"
                  onClick={() => setConfirmClearAll(true)}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 px-3 py-1.5 text-xs font-medium text-rose-600 hover:bg-rose-50 dark:border-rose-900/60 dark:text-rose-400 dark:hover:bg-rose-950/40 whitespace-nowrap"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Clear All
                </button>
              ) : (
                <div className="inline-flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleClearAll()}
                    className="rounded-xl bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-500 whitespace-nowrap"
                  >
                    Confirm Clear
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmClearAll(false)}
                    className="rounded-xl border border-slate-200 px-2.5 py-1.5 text-xs text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800 whitespace-nowrap"
                  >
                    Cancel
                  </button>
                </div>
              ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
          <span className="font-mono tabular-nums">
            Showing {filteredItems.length} {filteredItems.length === 1 ? 'recording' : 'recordings'} · Total{' '}
            {formatVoiceDuration(totalDurationMs)}
          </span>
          {loadingList && <span>Refreshing…</span>}
        </div>

        {/* History List */}
        {filteredItems.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-2xl border border-slate-200 bg-white px-6 py-12 text-center dark:border-slate-800 dark:bg-[#121620]">
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-indigo-500/10 text-indigo-500">
              <Volume2 className="h-6 w-6" />
            </div>
            <h3 className="mt-3 font-display text-base font-semibold text-slate-900 dark:text-white">
              {query || sourceFilter !== 'all'
                ? 'No matching voice outputs'
                : 'No voice outputs recorded yet'}
            </h3>
            <p className="mt-1 max-w-md text-xs text-slate-500 dark:text-slate-400">
              {query || sourceFilter !== 'all'
                ? 'Try clearing your search filter or switching to All sources.'
                : 'Generate a voice preview or start a live voice conversation in Voice Studio to build your replay library.'}
            </p>
            {!query && sourceFilter === 'all' && (
              <button
                type="button"
                onClick={() => onNavigateTab('voice')}
                className="mt-4 inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500"
              >
                <Mic className="h-3.5 w-3.5" />
                Open Voice Studio
              </button>
            )}
          </div>
        ) : (
          <div className="divide-y divide-slate-200 overflow-hidden rounded-2xl border border-slate-200 bg-white dark:divide-slate-800 dark:border-slate-800 dark:bg-[#121620]">
            {filteredItems.map((item) => {
              const isCurrent = activeId === item.id;
              const isCurrentPlaying = isCurrent && playerStatus === 'playing';
              const isCurrentPaused = isCurrent && playerStatus === 'paused';
              const isCurrentLoading = isCurrent && playerStatus === 'loading';
              const isExpanded = Boolean(expandedIds[item.id]);
              const isLongText = item.text.length > 220;

              return (
                <div
                  key={item.id}
                  className={`flex flex-col gap-3 px-4 py-4 transition-colors sm:flex-row sm:items-start sm:justify-between ${
                    isCurrent
                      ? 'bg-indigo-50/60 dark:bg-indigo-500/[0.08]'
                      : 'hover:bg-slate-50/80 dark:hover:bg-slate-900/40'
                  }`}
                >
                  <div className="min-w-0 flex-1 space-y-1.5">
                    {item.prompt_text && (
                      <div className="truncate text-[11px] text-slate-500 dark:text-slate-400">
                        <span className="font-medium text-slate-600 dark:text-slate-300">Prompt: </span>
                        {item.prompt_text}
                      </div>
                    )}

                    <p
                      className={`text-sm leading-relaxed text-slate-900 dark:text-slate-100 ${
                        isExpanded ? '' : 'line-clamp-3'
                      }`}
                    >
                      {item.text}
                    </p>

                    {isLongText && (
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedIds((prev) => ({ ...prev, [item.id]: !prev[item.id] }))
                        }
                        className="text-[11px] font-medium text-indigo-600 hover:underline dark:text-indigo-400"
                      >
                        {isExpanded ? 'Show less' : 'Show full transcript'}
                      </button>
                    )}

                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                      <span
                        className="inline-flex items-center gap-1 font-mono tabular-nums text-slate-700 dark:text-slate-200"
                        title="Audio duration"
                      >
                        <Clock className="h-3 w-3 text-indigo-500 dark:text-indigo-400" />
                        {formatVoiceDuration(item.duration_ms)}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span
                        className="font-mono tabular-nums"
                        title={new Date(item.created_at).toLocaleString()}
                      >
                        {new Date(item.created_at).toLocaleString()}
                        {formatRelativeTime(item.created_at)
                          ? ` (${formatRelativeTime(item.created_at)})`
                          : ''}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{formatSourceLabel(item.source)}</span>
                      <span aria-hidden="true">·</span>
                      <span>{formatEngineLabel(item.engine)}</span>
                      <span aria-hidden="true">·</span>
                      <span className="capitalize">
                        {item.voice_gender} ({item.voice_lang})
                      </span>
                      {item.interrupted && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-medium text-amber-600 dark:text-amber-400">
                            Interrupted
                          </span>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="flex shrink-0 flex-wrap items-center gap-1.5 sm:pt-0.5">
                    <button
                      type="button"
                      disabled={isCurrentLoading}
                      onClick={() => void handlePlayItem(item)}
                      className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                        isCurrentPlaying
                          ? 'bg-indigo-600 text-white hover:bg-indigo-500'
                          : 'border border-slate-200 bg-white text-slate-800 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800'
                      }`}
                    >
                      {isCurrentLoading ? (
                        'Loading…'
                      ) : isCurrentPlaying ? (
                        <>
                          <Pause className="h-3.5 w-3.5" />
                          Pause
                        </>
                      ) : isCurrentPaused ? (
                        <>
                          <Play className="h-3.5 w-3.5" />
                          Resume
                        </>
                      ) : (
                        <>
                          <Play className="h-3.5 w-3.5" />
                          Replay
                        </>
                      )}
                    </button>

                    {item.has_audio && (
                      <button
                        type="button"
                        onClick={() => void handleDownload(item)}
                        aria-label="Download audio recording"
                        title="Download audio"
                        className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                      >
                        <Download className="h-3.5 w-3.5" />
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard?.writeText(item.text).catch(() => {});
                        onToast('Copied transcript');
                      }}
                      aria-label="Copy transcript"
                      title="Copy transcript"
                      className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                    >
                      <Copy className="h-3.5 w-3.5" />
                    </button>

                    <button
                      type="button"
                      onClick={() => void handleDeleteItem(item.id)}
                      aria-label="Delete voice history entry"
                      title="Delete recording"
                      className="inline-flex min-h-[36px] items-center rounded-lg border border-rose-200 p-2 text-rose-600 hover:bg-rose-50 dark:border-rose-900/60 dark:text-rose-400 dark:hover:bg-rose-950/40"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
