import React from 'react';
import {
  ArrowUp,
  AudioLines,
  Camera,
  Eye,
  FileText,
  Image as ImageIcon,
  Mic,
  MicOff,
  Monitor,
  MonitorOff,
  Plus,
  RefreshCw,
  ScanEye,
  Square,
  SwitchCamera,
  Video,
  VideoOff,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { WingsOfFreedomEmblem, type EmblemSize } from './WingsOfFreedomEmblem';
import { createSmoothScrollFollower, type SmoothScrollFollower } from '../utils/smoothScroll';

export interface PromptModelOption {
  value: string;
  label: string;
  group?: string;
}

export const BeruBrandLogo: React.FC<{
  size?: EmblemSize;
  className?: string;
  seamless?: boolean;
}> = ({ size = 'md', className = '', seamless = false }) => (
  <div
    className={`beru-aura shrink-0 ${
      size === 'hero' ? 'w-full max-w-[360px] sm:max-w-[400px]' : ''
    }`}
  >
    <WingsOfFreedomEmblem size={size} className={className} seamless={seamless} />
  </div>
);

export const SparkleLogo: React.FC<{ size?: number }> = ({ size = 44 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
    <defs>
      <linearGradient id="beruSpark" x1="2" y1="2" x2="22" y2="22" gradientUnits="userSpaceOnUse">
        <stop offset="0" stopColor="#4F46E5" />
        <stop offset="0.5" stopColor="#8B5CF6" />
        <stop offset="1" stopColor="#06B6D4" />
      </linearGradient>
    </defs>
    <path
      d="M12 2C12.8 7.5 16.5 11.2 22 12C16.5 12.8 12.8 16.5 12 22C11.2 16.5 7.5 12.8 2 12C7.5 11.2 11.2 7.5 12 2Z"
      fill="url(#beruSpark)"
    />
  </svg>
);

export const HomeHero: React.FC<{ name?: string; notificationsOpen?: boolean }> = ({
  name,
  notificationsOpen = false,
}) => (
  <div
    className={`relative z-0 isolate flex flex-col items-center justify-center px-4 py-6 text-center transition-all duration-200 sm:py-10 ${
      notificationsOpen ? 'invisible pointer-events-none opacity-0' : 'visible opacity-100'
    }`}
  >
    <div className="relative z-0 flex items-center justify-center">
      {/* Ambient floating particle drift accents */}
      <span
        aria-hidden="true"
        className="beru-hero-particle -left-6 top-6 h-1.5 w-1.5 bg-purple-400/80 shadow-[0_0_8px_rgba(168,85,247,0.85)] [animation-delay:0s]"
      />
      <span
        aria-hidden="true"
        className="beru-hero-particle -right-5 top-10 h-1.5 w-1.5 bg-orange-400/80 shadow-[0_0_8px_rgba(249,115,22,0.85)] [animation-delay:1.4s]"
      />
      <span
        aria-hidden="true"
        className="beru-hero-particle left-6 -bottom-3 h-1 w-1 bg-orange-300/75 shadow-[0_0_6px_rgba(251,146,60,0.8)] [animation-delay:2.6s]"
      />
      <span
        aria-hidden="true"
        className="beru-hero-particle right-8 -bottom-2 h-1 w-1 bg-purple-300/80 shadow-[0_0_6px_rgba(192,132,252,0.85)] [animation-delay:3.8s]"
      />
      <BeruBrandLogo
        size="hero"
        className="shadow-[0_18px_54px_rgba(0,0,0,0.65)] ring-1 ring-white/10"
      />
    </div>
    <h2 className="mt-6 font-display text-2xl font-semibold tracking-tight text-slate-900 sm:text-3xl dark:text-slate-100">
      {name ? `Ready when you are, ${name}` : 'Ready when you are'}
    </h2>
    <p className="mt-1.5 max-w-md text-xs text-slate-500 dark:text-slate-400">
      Select your model and agentic routing in the top bar, or start speaking directly into the prompt.
    </p>
  </div>
);

export const PromptBar: React.FC<{
  value: string;
  onChange: (v: string) => void;
  onSend: () => void;
  onPlus: () => void;
  onMic: () => void;
  onLive: () => void;
  onStop: () => void;
  streaming: boolean;
  dictating?: boolean;
  transcribing?: boolean;
  placeholder: string;
  modelValue?: string;
  modelOptions?: PromptModelOption[];
  onModelChange?: (v: string) => void;
  agenticMode?: boolean;
  onToggleAgenticMode?: (next: boolean) => void;
  rightControls?: React.ReactNode;
}> = ({
  value,
  onChange,
  onSend,
  onPlus,
  onMic,
  onLive,
  onStop,
  streaming,
  dictating = false,
  transcribing = false,
  placeholder,
  rightControls,
}) => {
  const hasText = value.trim().length > 0;

  return (
    <div
      className={`rounded-2xl border bg-white p-2 shadow-sm transition-colors dark:bg-[#16181F] dark:shadow-[0_8px_28px_rgba(0,0,0,0.45)] ${
        dictating
          ? 'border-purple-500/60 ring-1 ring-purple-500/30 dark:border-purple-400/50'
          : 'border-slate-200 focus-within:border-slate-400 dark:border-white/10 dark:focus-within:border-white/25'
      }`}
    >
      {(dictating || transcribing) && (
        <div
          className="mb-1.5 flex items-center justify-between gap-2 px-2 pt-0.5 text-[11px] font-medium text-purple-600 dark:text-purple-300"
          aria-live="polite"
        >
          <span className="inline-flex items-center gap-1.5">
            <span className="h-1.5 w-1.5 rounded-full bg-orange-500 animate-pulse" />
            {dictating ? 'Listening live — transcribed text updates below as you speak' : 'Finalizing voice transcript…'}
          </span>
          <span className="font-mono text-[10px] text-slate-400">Click mic to stop</span>
        </div>
      )}

      <div className="flex items-end gap-1.5">
        <button
          type="button"
          onClick={onPlus}
          aria-label="Add to prompt"
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-white/10 dark:hover:text-white"
        >
          <Plus className="h-5 w-5" />
        </button>
        <textarea
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              onSend();
            }
          }}
          rows={1}
          aria-label="Message"
          placeholder={dictating ? 'Speak now… words appear here in real time' : placeholder}
          className="max-h-36 min-h-[42px] flex-1 resize-none bg-transparent py-2.5 text-[15px] text-slate-900 outline-none placeholder:text-slate-400 dark:text-slate-100 dark:placeholder:text-slate-500"
        />
        <button
          type="button"
          onClick={onMic}
          aria-label={dictating ? 'Stop dictation' : 'Dictate'}
          aria-pressed={dictating}
          title={dictating ? 'Stop voice dictation (keeps text in input)' : 'Start live voice dictation'}
          className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl transition-colors ${
            dictating
              ? 'bg-orange-500/15 text-orange-500 ring-1 ring-orange-500/40 hover:bg-orange-500/25 dark:text-orange-400'
              : 'text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-white/10 dark:hover:text-white'
          }`}
        >
          {dictating ? <Square className="h-4 w-4 fill-current" /> : <Mic className="h-4.5 w-4.5" />}
        </button>
        {streaming ? (
          <button
            type="button"
            onClick={onStop}
            aria-label="Stop"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900"
          >
            <Square className="h-4 w-4 fill-current" />
          </button>
        ) : hasText ? (
          <button
            type="button"
            onClick={onSend}
            aria-label="Send"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-slate-900 text-white hover:bg-slate-800 dark:bg-white dark:text-slate-950 dark:hover:bg-slate-200"
          >
            <ArrowUp className="h-5 w-5" />
          </button>
        ) : (
          <button
            type="button"
            onClick={onLive}
            aria-label="Start Live conversation"
            title="Start Live Voice & Vision"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-white/10 dark:text-slate-100 dark:hover:bg-white/20"
          >
            <AudioLines className="h-4.5 w-4.5" />
          </button>
        )}
      </div>

      {/* Typing bar toggle region (hidden cleanly via CSS override .beru-typing-bar-toggle) */}
      {rightControls && (
        <div className="beru-typing-bar-toggle mt-1.5 flex items-center justify-end gap-2 border-t border-slate-200/70 px-1 pt-1.5 dark:border-white/5">
          {rightControls}
        </div>
      )}
    </div>
  );
};

export const VoiceBar: React.FC<{
  listening: boolean;
  onPlus: () => void;
  onStop: () => void;
  onSend: () => void;
}> = ({ listening, onPlus, onStop, onSend }) => (
  <div>
    <p className="mb-2 text-center text-xs text-slate-500 dark:text-slate-400" aria-live="polite">
      {listening ? 'When you’re done speaking, tap Stop or Send' : 'Transcribing…'}
    </p>
    <div className="flex items-center gap-1.5 rounded-2xl border border-slate-200 bg-white p-2 shadow-sm dark:border-white/10 dark:bg-[#171920]">
      <button
        type="button"
        onClick={onPlus}
        aria-label="Add to prompt"
        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-white/10"
      >
        <Plus className="h-5 w-5" />
      </button>
      <div className="flex flex-1 items-center justify-center gap-1.5" aria-hidden="true">
        {[0, 1, 2, 3, 4, 5, 6].map((i) => (
          <span
            key={i}
            className={`h-2 w-2 rounded-full bg-indigo-500 ${listening ? 'animate-bounce' : 'opacity-40'}`}
            style={{ animationDelay: `${i * 90}ms` }}
          />
        ))}
      </div>
      <button
        type="button"
        onClick={onStop}
        disabled={!listening}
        aria-label="Stop"
        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-slate-700 disabled:opacity-40 dark:bg-white/10 dark:text-slate-100"
      >
        <Square className="h-4 w-4 fill-current" />
      </button>
      <button
        type="button"
        onClick={onSend}
        disabled={!listening}
        aria-label="Send"
        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-indigo-600 text-white disabled:opacity-40"
      >
        <ArrowUp className="h-5 w-5" />
      </button>
    </div>
  </div>
);

export interface SheetItem {
  id: string;
  label: string;
  icon: React.ReactNode;
  onClick: () => void;
}

export const PlusSheet: React.FC<{ open: boolean; onClose: () => void; items: SheetItem[]; z?: string }> = ({
  open,
  onClose,
  items,
  z = 'z-50',
}) => {
  const [dragY, setDragY] = React.useState(0);
  const touchStartYRef = React.useRef<number | null>(null);

  React.useEffect(() => {
    if (!open) setDragY(0);
  }, [open]);

  const onTouchStart = (e: React.TouchEvent) => {
    touchStartYRef.current = e.touches[0]?.clientY ?? null;
  };
  const onTouchMove = (e: React.TouchEvent) => {
    if (touchStartYRef.current === null) return;
    const dy = (e.touches[0]?.clientY ?? 0) - touchStartYRef.current;
    if (dy > 0) setDragY(Math.min(dy, 220));
  };
  const onTouchEnd = () => {
    if (dragY > 64) {
      setDragY(0);
      onClose();
    } else {
      setDragY(0);
    }
    touchStartYRef.current = null;
  };

  return (
    <div className={`fixed inset-0 ${z} ${open ? '' : 'pointer-events-none'}`} aria-hidden={!open}>
      <div
        onClick={onClose}
        className={`absolute inset-0 bg-black/60 transition-opacity duration-300 ${open ? 'opacity-100' : 'opacity-0'}`}
      />
      <div
        role="dialog"
        aria-label="Add to prompt"
        onClick={(e) => e.stopPropagation()}
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
        style={open && dragY > 0 ? { transform: `translateY(${dragY}px)` } : undefined}
        className={`absolute inset-x-0 bottom-0 overscroll-contain rounded-t-[28px] bg-[#1E1F24] px-4 pb-[calc(1.75rem+env(safe-area-inset-bottom,0px))] pt-3 shadow-2xl transition-transform duration-300 ease-out ${
          open ? 'translate-y-0' : 'translate-y-full'
        }`}
      >
        <div className="mx-auto mb-4 h-1.5 w-11 rounded-full bg-white/25" />
        <div className="flex touch-pan-x gap-3 overflow-x-auto pb-1 [scrollbar-width:none]">
          {items.map((it) => (
            <button
              key={it.id}
              type="button"
              tabIndex={open ? 0 : -1}
              onClick={it.onClick}
              className="flex h-24 w-24 shrink-0 flex-col items-center justify-center gap-2.5 rounded-3xl bg-[#141518] px-2 text-center text-[13px] text-slate-100 ring-1 ring-white/5 hover:bg-[#23252c] active:scale-[0.98] active:bg-[#25262c]"
            >
              {it.icon}
              <span className="truncate">{it.label}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};

export const sheetIcon = {
  photos: <ImageIcon className="h-6 w-6" />,
  camera: <Camera className="h-6 w-6" />,
  files: <FileText className="h-6 w-6" />,
  screen: <Monitor className="h-6 w-6" />,
};

export interface LiveConversationTurn {
  id: string;
  user: string;
  assistant: string;
  inputMode?: 'voice' | 'text';
  syncStatus?: 'saving' | 'saved' | 'failed';
  timestamp?: string;
  interrupted?: boolean;
}

export type LiveTurnSyncStatus =
  | 'idle'
  | 'listening'
  | 'transcribing'
  | 'processing'
  | 'responding'
  | 'saved'
  | 'failed';

export const LiveMode: React.FC<{
  open: boolean;
  onClose: () => void;
  state: 'idle' | 'listening' | 'thinking' | 'speaking';
  liveEngine?: 'gemini-live' | 'turn';
  voiceGender?: 'female' | 'male';
  voiceLabel?: string;
  onChangeVoiceGender?: (gender: 'female' | 'male') => void;
  syncStatus?: LiveTurnSyncStatus;
  savedTurnCount?: number;
  muted: boolean;
  onToggleMute: () => void;
  videoOn: boolean;
  onToggleVideo: () => void;
  screenOn: boolean;
  onToggleScreen: () => void;
  onFlip: () => void;
  videoRef: React.RefObject<HTMLVideoElement | null>;
  speakerOn: boolean;
  onToggleSpeaker: () => void;
  onPill: () => void;
  onSendLiveText?: (text: string) => void;
  onAnalyzeFrame: () => void;
  autoWatch: boolean;
  onToggleAutoWatch: () => void;
  onPlus: () => void;
  plusOpen: boolean;
  onPlusClose: () => void;
  plusItems: SheetItem[];
  rtcState: string;
  rtcRttMs: number | null;
  liveTranscript: string;
  liveReply: string;
  liveTurns?: LiveConversationTurn[];
  liveInterrupted?: boolean;
  micLevel?: number;
  outputLevel?: number;
  permissionError: string;
  onRetryMedia?: () => void;
}> = (p) => {
  const [liveInput, setLiveInput] = React.useState('');
  const transcriptBoxRef = React.useRef<HTMLDivElement | null>(null);
  const transcriptEndRef = React.useRef<HTMLDivElement | null>(null);
  const transcriptFollowerRef = React.useRef<SmoothScrollFollower | null>(null);

  React.useEffect(() => {
    if (!transcriptFollowerRef.current) {
      transcriptFollowerRef.current = createSmoothScrollFollower(() => transcriptBoxRef.current);
    }
    return () => {
      transcriptFollowerRef.current?.cancel();
    };
  }, []);

  React.useEffect(() => {
    if (!p.open) return;
    if (!transcriptFollowerRef.current) {
      transcriptFollowerRef.current = createSmoothScrollFollower(() => transcriptBoxRef.current);
    }
    transcriptFollowerRef.current.schedule({ speed: 14 });
  }, [p.open, p.liveTranscript, p.liveReply, p.liveTurns?.length, p.state]);

  if (!p.open) return null;
  const hasVisual = p.videoOn || p.screenOn;
  const isGeminiLive = p.liveEngine === 'gemini-live';
  const activeLevel =
    p.state === 'speaking'
      ? Math.max(0.18, p.outputLevel ?? 0)
      : p.state === 'listening' && !p.muted
        ? Math.max(0.08, p.micLevel ?? 0)
        : 0.05;

  const caption =
    p.state === 'speaking'
      ? isGeminiLive
        ? 'Beru speaking · Speak anytime to interrupt'
        : 'Speaking response…'
      : p.state === 'listening'
        ? isGeminiLive
          ? 'Listening live · Speak naturally'
          : 'Listening… tap Send Voice when finished'
        : p.state === 'thinking'
          ? isGeminiLive
            ? 'Thinking…'
            : 'Thinking & speaking…'
          : p.muted
            ? 'Microphone muted'
            : isGeminiLive
              ? 'Gemini Live connected · Speak anytime'
              : p.screenOn
                ? 'Screen live · Tap to talk or inspect screen'
                : p.videoOn
                  ? 'Camera live · Tap to talk'
                  : 'Live voice ready · Tap bar to talk';

  const round =
    'flex h-12 w-12 sm:h-14 sm:w-14 shrink-0 items-center justify-center rounded-full bg-[#1E1F24] text-slate-100 ring-1 ring-white/10 active:scale-95';

  const submitLiveText = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = liveInput.trim();
    if (!clean || !p.onSendLiveText) return;
    setLiveInput('');
    p.onSendLiveText(clean);
  };

  const turns = p.liveTurns ?? [];
  const hasAnyTranscript = Boolean(turns.length || p.liveTranscript || p.liveReply);

  return (
    <div className="fixed inset-0 z-50 flex h-[100dvh] w-screen flex-col overflow-hidden bg-black text-slate-100 [background-image:radial-gradient(120%_55%_at_50%_115%,rgba(79,70,229,0.28),transparent_70%)]">
      {/* Top Bar */}
      <div className="relative z-10 flex flex-wrap items-center justify-between gap-2 border-b border-white/10 bg-black/60 px-4 py-3 backdrop-blur-md">
        <div className="flex min-w-0 items-center gap-2 text-xs">
          <span
            className={`inline-block h-2 w-2 shrink-0 rounded-full transition-colors ${
              p.state === 'speaking'
                ? 'bg-cyan-400 shadow-[0_0_8px_rgba(34,211,238,0.8)]'
                : p.state === 'listening' && !p.muted
                  ? 'bg-emerald-400 animate-pulse'
                  : p.state === 'thinking'
                    ? 'bg-indigo-400 animate-pulse'
                    : p.rtcState === 'failed'
                      ? 'bg-rose-400'
                      : 'bg-amber-400'
            }`}
          />
          <span className="font-mono text-slate-200 tabular-nums">
            {isGeminiLive ? 'Gemini Live · Bi-Di Stream' : `Turn Voice · ${p.rtcState || 'ready'}`}
            {p.rtcRttMs !== null ? ` · ${p.rtcRttMs}ms` : ''}
          </span>
          {p.voiceLabel && (
            <span className="hidden sm:inline font-mono text-[11px] text-slate-400">· {p.voiceLabel}</span>
          )}
          {p.syncStatus && p.syncStatus !== 'idle' && (
            <span
              data-testid="live-sync-status"
              className={`rounded-md px-2 py-0.5 text-[10px] font-medium capitalize ${
                p.syncStatus === 'saved'
                  ? 'bg-emerald-500/20 text-emerald-300'
                  : p.syncStatus === 'failed'
                    ? 'bg-rose-500/20 text-rose-300'
                    : 'bg-indigo-500/20 text-indigo-200'
              }`}
            >
              {p.syncStatus === 'saved' && typeof p.savedTurnCount === 'number' && p.savedTurnCount > 0
                ? `Saved (${p.savedTurnCount})`
                : p.syncStatus}
            </span>
          )}
          {p.screenOn && <span className="font-mono text-indigo-300">· Screen Live</span>}
          {p.videoOn && !p.screenOn && <span className="font-mono text-indigo-300">· Camera Live</span>}
        </div>

        <div className="flex items-center gap-1.5">
          {p.onChangeVoiceGender && (
            <div
              role="group"
              aria-label="Live voice gender"
              className="inline-flex rounded-full border border-white/15 bg-white/5 p-0.5 text-[11px]"
            >
              {(['female', 'male'] as const).map((g) => (
                <button
                  key={g}
                  type="button"
                  onClick={() => p.onChangeVoiceGender?.(g)}
                  aria-pressed={p.voiceGender === g}
                  className={`rounded-full px-2.5 py-1 font-medium capitalize transition-colors ${
                    p.voiceGender === g ? 'bg-indigo-600 text-white' : 'text-slate-300 hover:text-white'
                  }`}
                >
                  {g}
                </button>
              ))}
            </div>
          )}
          {p.videoOn && !p.screenOn && (
            <button
              type="button"
              onClick={p.onFlip}
              aria-label="Flip camera"
              className="flex h-10 w-10 items-center justify-center rounded-full hover:bg-white/10"
            >
              <SwitchCamera className="h-5 w-5" />
            </button>
          )}
          {hasVisual && (
            <button
              type="button"
              onClick={p.onToggleAutoWatch}
              className={`inline-flex h-10 items-center gap-1.5 rounded-full px-3 text-xs font-medium whitespace-nowrap ${
                p.autoWatch ? 'bg-indigo-600 text-white' : 'bg-white/10 text-slate-200 hover:bg-white/15'
              }`}
            >
              <Eye className="h-4 w-4" />
              {p.autoWatch ? 'Auto-Watch On' : 'Auto-Watch'}
            </button>
          )}
          <button
            type="button"
            onClick={p.onToggleSpeaker}
            aria-label={p.speakerOn ? 'Mute speaker' : 'Unmute speaker'}
            className="flex h-10 w-10 items-center justify-center rounded-full hover:bg-white/10"
          >
            {p.speakerOn ? <Volume2 className="h-5 w-5" /> : <VolumeX className="h-5 w-5" />}
          </button>
          <button
            type="button"
            onClick={p.onClose}
            aria-label="End Live session"
            className="flex h-10 w-10 items-center justify-center rounded-full hover:bg-white/10"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
      </div>

      {/* Main Visual & Simultaneous Dual-Stream Transcript Region */}
      <div className="relative flex min-h-0 flex-1 flex-col items-center justify-start gap-4 overflow-y-auto px-4 py-4 text-center sm:justify-center">
        {hasVisual ? (
          <div className="relative w-full max-w-3xl shrink-0 overflow-hidden rounded-2xl border border-white/15 bg-black/80 shadow-2xl">
            <video
              ref={p.videoRef}
              autoPlay
              playsInline
              muted
              className={`max-h-[40dvh] w-full bg-black ${p.screenOn ? 'object-contain' : 'object-cover'}`}
            />
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 bg-[#141518]/90 px-3 py-2 text-xs">
              <span className="font-mono text-slate-300">
                {p.screenOn ? 'Screen stream attached to Live Agent' : 'Camera stream attached to Live Agent'}
              </span>
              <button
                type="button"
                disabled={p.state === 'thinking'}
                onClick={p.onAnalyzeFrame}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-40 whitespace-nowrap"
              >
                <ScanEye className="h-3.5 w-3.5" />
                Inspect Screen Now
              </button>
            </div>
          </div>
        ) : (
          <div className="flex shrink-0 flex-col items-center gap-3 pt-2">
            <div
              className={`relative flex h-24 w-24 items-center justify-center rounded-full border transition-all duration-200 ${
                p.state === 'speaking'
                  ? 'border-cyan-400/60 bg-cyan-500/10 shadow-[0_0_36px_rgba(34,211,238,0.28)]'
                  : p.state === 'listening' && !p.muted
                    ? 'border-emerald-400/50 bg-emerald-500/10 shadow-[0_0_28px_rgba(52,211,153,0.2)]'
                    : p.state === 'thinking'
                      ? 'border-indigo-400/60 bg-indigo-500/15 shadow-[0_0_28px_rgba(var(--beru-accent-rgb),0.3)]'
                      : 'border-white/10 bg-white/5'
              }`}
              style={{
                transform: `scale(${1 + activeLevel * 0.14})`,
              }}
            >
              <SparkleLogo size={46} />
            </div>

            {/* Live Reactive Equalizer Bars */}
            <div className="flex h-5 items-center justify-center gap-1" aria-hidden="true">
              {[0.55, 0.9, 1.0, 0.78, 0.95, 0.65].map((weight, idx) => {
                const heightPct = Math.max(18, Math.min(100, Math.round(18 + activeLevel * weight * 82)));
                return (
                  <span
                    key={idx}
                    className={`w-1 rounded-full transition-all duration-100 ${
                      p.state === 'speaking'
                        ? 'bg-cyan-400'
                        : p.state === 'listening' && !p.muted
                          ? 'bg-emerald-400'
                          : p.state === 'thinking'
                            ? 'bg-indigo-400 animate-pulse'
                            : 'bg-slate-600'
                    }`}
                    style={{ height: `${heightPct}%` }}
                  />
                );
              })}
            </div>
          </div>
        )}

        <div className="w-full max-w-3xl space-y-3">
          <p className="text-sm font-medium text-slate-200 sm:text-base" aria-live="polite">
            {caption}
          </p>

          {p.permissionError && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/40 bg-amber-950/50 px-3.5 py-2.5 text-left text-xs text-amber-200">
              <span className="min-w-0 flex-1">{p.permissionError}</span>
              {p.onRetryMedia && (
                <button
                  type="button"
                  onClick={p.onRetryMedia}
                  className="inline-flex items-center gap-1 rounded-lg bg-amber-500/20 px-2.5 py-1 text-xs font-medium text-amber-100 hover:bg-amber-500/30 whitespace-nowrap"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Retry Access
                </button>
              )}
            </div>
          )}

          {/* Completed Multi-Turn Context + Simultaneous Active Dual-Stream Transcription */}
          {hasAnyTranscript && (
            <div
              ref={transcriptBoxRef}
              onWheel={(e) => {
                if (e.deltaY < -1) transcriptFollowerRef.current?.cancel();
              }}
              className="max-h-[34dvh] space-y-2.5 overflow-y-auto overscroll-y-contain rounded-2xl border border-white/10 bg-[#0D1018]/80 p-3 text-left backdrop-blur-md [overflow-anchor:none]"
            >
              {turns.slice(-6).map((t) => (
                <div key={t.id} className="space-y-1.5 border-b border-white/5 pb-2.5 text-xs last:border-b-0 last:pb-0">
                  {t.user && (
                    <div className="text-slate-300">
                      <span className="font-semibold text-emerald-300/90">
                        You {t.inputMode === 'text' ? '(Typed)' : '(Spoken)'}:{' '}
                      </span>
                      <span>{t.user}</span>
                    </div>
                  )}
                  {t.assistant && (
                    <div className="text-slate-100">
                      <span className="font-semibold text-indigo-300">Beru (Voice): </span>
                      <span>{t.assistant}</span>
                      {t.interrupted && (
                        <span className="ml-1.5 rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                          interrupted
                        </span>
                      )}
                      {t.syncStatus === 'saved' && (
                        <span className="ml-1.5 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300">
                          saved
                        </span>
                      )}
                      {t.syncStatus === 'failed' && (
                        <span className="ml-1.5 rounded bg-rose-500/15 px-1.5 py-0.5 text-[10px] font-medium text-rose-300">
                          sync failed
                        </span>
                      )}
                    </div>
                  )}
                </div>
              ))}

              {/* Active Simultaneous Dual-Stream Transcription Panels */}
              {(p.liveTranscript || p.liveReply) && (
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <div className="rounded-xl border border-emerald-500/25 bg-emerald-950/20 px-3 py-2.5">
                    <div className="mb-1 flex items-center justify-between gap-2 text-[11px] font-semibold uppercase tracking-wider text-emerald-300">
                      <span>You · Live Speech</span>
                      {p.state === 'listening' && !p.muted && (
                        <span className="inline-flex items-center gap-1 text-[10px] font-normal text-emerald-300/90">
                          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />
                          Listening
                        </span>
                      )}
                    </div>
                    <p className="min-h-[1.25rem] text-xs leading-relaxed text-slate-200">
                      {p.liveTranscript || (p.muted ? 'Muted' : 'Waiting for speech…')}
                    </p>
                  </div>

                  <div className="rounded-xl border border-indigo-500/30 bg-indigo-950/30 px-3 py-2.5">
                    <div className="mb-1 flex items-center justify-between gap-2 text-[11px] font-semibold uppercase tracking-wider text-indigo-300">
                      <span>Beru · Live Stream</span>
                      {p.state === 'speaking' ? (
                        <span className="inline-flex items-center gap-1 text-[10px] font-normal text-cyan-300">
                          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-cyan-400" />
                          Speaking
                        </span>
                      ) : p.liveInterrupted ? (
                        <span className="text-[10px] font-normal text-amber-300">Interrupted</span>
                      ) : null}
                    </div>
                    <p className="min-h-[1.25rem] text-xs leading-relaxed text-slate-100">
                      {p.liveReply || (p.state === 'thinking' ? 'Composing response…' : 'Ready to reply')}
                    </p>
                  </div>
                </div>
              )}
              <div ref={transcriptEndRef} />
            </div>
          )}
        </div>
      </div>

      {/* Optional text prompt fallback inside Live Mode */}
      {p.onSendLiveText && (
        <form onSubmit={submitLiveText} className="relative z-10 mx-auto w-full max-w-3xl px-3 pb-2 sm:px-5">
          <div className="flex items-center gap-2 rounded-xl border border-white/15 bg-white/5 px-3 py-1.5 backdrop-blur-sm">
            <input
              type="text"
              value={liveInput}
              onChange={(e) => setLiveInput(e.target.value)}
              placeholder="Or type a message in Live Mode…"
              className="min-w-0 flex-1 bg-transparent text-xs text-slate-100 outline-none placeholder:text-slate-400"
            />
            <button
              type="submit"
              disabled={!liveInput.trim() || p.state === 'thinking'}
              aria-label="Send text in Live Mode"
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-indigo-600 text-white disabled:opacity-40"
            >
              <ArrowUp className="h-3.5 w-3.5" />
            </button>
          </div>
        </form>
      )}

      {/* Bottom Interactive Controls */}
      <div className="relative z-10 flex items-center gap-2 px-3 pb-[calc(1.25rem+env(safe-area-inset-bottom,0px))] pt-2 sm:gap-2.5 sm:px-5">
        <button type="button" onClick={p.onPlus} aria-label="Attach context" className={round}>
          <Plus className="h-5 w-5 sm:h-6 sm:w-6" />
        </button>
        <button
          type="button"
          onClick={p.onToggleScreen}
          aria-label={p.screenOn ? 'Stop screen share' : 'Share screen'}
          className={`${round} ${p.screenOn ? 'bg-indigo-600 text-white ring-indigo-400/50' : ''}`}
        >
          {p.screenOn ? <MonitorOff className="h-5 w-5" /> : <Monitor className="h-5 w-5" />}
        </button>
        <button
          type="button"
          onClick={p.onToggleVideo}
          aria-label={p.videoOn ? 'Turn camera off' : 'Turn camera on'}
          className={`${round} ${p.videoOn ? 'bg-indigo-600 text-white ring-indigo-400/50' : ''}`}
        >
          {p.videoOn ? <Video className="h-5 w-5" /> : <VideoOff className="h-5 w-5" />}
        </button>
        <button
          type="button"
          onClick={p.onPill}
          aria-label="Tap to talk"
          className={`flex h-12 sm:h-14 min-w-0 flex-1 items-center justify-center rounded-full bg-gradient-to-b from-black via-[#0c1230] to-indigo-600 px-3 text-xs font-medium text-white shadow-[0_0_28px_rgba(var(--beru-accent-rgb),0.42)] ring-1 ring-indigo-400/30 ${
            p.state === 'speaking'
              ? 'ring-2 ring-cyan-300'
              : p.state === 'listening'
                ? 'ring-2 ring-emerald-300/80'
                : ''
          }`}
        >
          <span className="truncate">
            {isGeminiLive
              ? p.muted
                ? 'Unmute Mic'
                : p.state === 'speaking' || p.state === 'thinking'
                  ? 'Interrupt & Listen'
                  : 'Gemini Live Active'
              : p.state === 'listening'
                ? 'Send Voice'
                : p.state === 'thinking'
                  ? 'Working…'
                  : 'Tap to Talk'}
          </span>
        </button>
        <button
          type="button"
          onClick={p.onToggleMute}
          aria-label={p.muted ? 'Unmute microphone' : 'Mute microphone'}
          className={`${round} ${p.muted ? 'text-rose-400' : ''}`}
        >
          {p.muted ? <MicOff className="h-5 w-5" /> : <Mic className="h-5 w-5" />}
        </button>
        <button
          type="button"
          onClick={p.onClose}
          aria-label="Close Live"
          className="flex h-12 w-12 sm:h-14 sm:w-14 shrink-0 items-center justify-center rounded-full bg-[#2a2b31] text-slate-100"
        >
          <X className="h-5 w-5 sm:h-6 sm:w-6" />
        </button>
      </div>
      <PlusSheet open={p.plusOpen} onClose={p.onPlusClose} items={p.plusItems} z="z-[60]" />
    </div>
  );
};
