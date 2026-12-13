import { getAuthHeaders } from './api';
import {
  arrayBufferToAudioDataUrl,
  encodePcm24kChunksToWavDataUrl,
  formatVoiceDuration,
  uint8ArrayToBase64,
} from './voiceFormats';
import type { UserSettings } from '../types';

export {
  arrayBufferToAudioDataUrl,
  encodePcm24kChunksToWavDataUrl,
  formatVoiceDuration,
  uint8ArrayToBase64,
};

type AudioCtxCtor = typeof AudioContext;

let sharedPlaybackCtx: AudioContext | null = null;
let sharedPlaybackAnalyser: AnalyserNode | null = null;
let sharedLiveCaptureCtx: AudioContext | null = null;
let sharedLivePlaybackCtx: AudioContext | null = null;
const workletLoadedContexts = new WeakSet<AudioContext>();

function getAudioContextCtor(): AudioCtxCtor | null {
  if (typeof window === 'undefined') return null;
  return (
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: AudioCtxCtor }).webkitAudioContext ||
    null
  );
}

function ensureSharedLiveCaptureContext(): AudioContext | null {
  const Ctor = getAudioContextCtor();
  if (!Ctor) return null;
  if (!sharedLiveCaptureCtx || sharedLiveCaptureCtx.state === 'closed') {
    try {
      sharedLiveCaptureCtx = new Ctor({ sampleRate: 16000, latencyHint: 'interactive' });
    } catch {
      sharedLiveCaptureCtx = new Ctor();
    }
  }
  return sharedLiveCaptureCtx;
}

function ensureSharedLivePlaybackContext(): AudioContext | null {
  const Ctor = getAudioContextCtor();
  if (!Ctor) return null;
  if (!sharedLivePlaybackCtx || sharedLivePlaybackCtx.state === 'closed') {
    try {
      sharedLivePlaybackCtx = new Ctor({ sampleRate: 24000, latencyHint: 'interactive' });
    } catch {
      sharedLivePlaybackCtx = new Ctor();
    }
  }
  return sharedLivePlaybackCtx;
}

function playSilentUnlockPulse(ctx: AudioContext): void {
  try {
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }
    const buf = ctx.createBuffer(1, 1, ctx.sampleRate);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(ctx.destination);
    src.start(0);
  } catch {
    // non-fatal
  }
}

export function warmLiveAudioContexts(): void {
  try {
    const capCtx = ensureSharedLiveCaptureContext();
    if (capCtx && capCtx.state === 'suspended') {
      void capCtx.resume().catch(() => {});
    }
    const liveOutCtx = ensureSharedLivePlaybackContext();
    if (liveOutCtx) {
      playSilentUnlockPulse(liveOutCtx);
    }
  } catch {
    // non-fatal
  }
}

function ensureSharedPlaybackGraph(): { ctx: AudioContext; analyser: AnalyserNode } | null {
  const Ctor = getAudioContextCtor();
  if (!Ctor) return null;
  if (!sharedPlaybackCtx || sharedPlaybackCtx.state === 'closed') {
    sharedPlaybackCtx = new Ctor();
    sharedPlaybackAnalyser = null;
  }
  if (!sharedPlaybackAnalyser || sharedPlaybackAnalyser.context !== sharedPlaybackCtx) {
    sharedPlaybackAnalyser = sharedPlaybackCtx.createAnalyser();
    sharedPlaybackAnalyser.fftSize = 512;
    sharedPlaybackAnalyser.smoothingTimeConstant = 0.78;
    sharedPlaybackAnalyser.connect(sharedPlaybackCtx.destination);
  }
  return { ctx: sharedPlaybackCtx, analyser: sharedPlaybackAnalyser };
}

export function getSharedPlaybackAnalyser(): AnalyserNode | null {
  return sharedPlaybackAnalyser;
}

export function getSharedAudioPlaybackGraph(): { ctx: AudioContext; analyser: AnalyserNode } | null {
  return ensureSharedPlaybackGraph();
}

/**
 * Call synchronously inside user click/tap handlers so mobile Safari / Chrome / WebViews
 * allow subsequent async AudioContext or TTS playback after network calls.
 */
export function unlockAudioPlayback(): void {
  try {
    const graph = ensureSharedPlaybackGraph();
    if (graph) {
      playSilentUnlockPulse(graph.ctx);
    }
    warmLiveAudioContexts();
  } catch {
    // non-fatal
  }
}

export function pickBestRecorderMimeType(): string | undefined {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return undefined;
  }
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
    'audio/ogg',
  ];
  for (const c of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(c)) return c;
    } catch {
      // continue
    }
  }
  return undefined;
}

/**
 * Resample Float32 mic audio from arbitrary hardware sampleRate (e.g. 44.1kHz / 48kHz)
 * to 16,000 Hz 16-bit little-endian PCM base64 required by Gemini Live API.
 */
export function float32ToPcm16Base64(input: Float32Array, sourceSampleRate: number): string {
  const targetRate = 16000;
  let samples: Float32Array;
  if (!sourceSampleRate || sourceSampleRate === targetRate) {
    samples = input;
  } else {
    const ratio = sourceSampleRate / targetRate;
    const outLen = Math.max(1, Math.floor(input.length / ratio));
    samples = new Float32Array(outLen);
    for (let i = 0; i < outLen; i++) {
      const pos = i * ratio;
      const idx = Math.floor(pos);
      const frac = pos - idx;
      const a = input[idx] ?? 0;
      const b = input[Math.min(idx + 1, input.length - 1)] ?? a;
      samples[i] = a + (b - a) * frac;
    }
  }

  const pcm = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    pcm[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }

  return uint8ArrayToBase64(new Uint8Array(pcm.buffer));
}

/**
 * Smartly concatenate incremental live STT / TTS transcript chunks without splitting
 * sub-words or adding orphaned spaces before punctuation.
 */
export function appendLiveTranscriptChunk(existing: string, chunk: string): string {
  if (!chunk) return existing;
  if (!existing) return chunk.replace(/^\s+/, '');
  if (/^\s/.test(chunk) || /\s$/.test(existing)) return existing + chunk;
  if (/^[,.;:!?\])}'"\u2019]/.test(chunk) || /^(n't|'s|'re|'ve|'ll|'d|'m)\b/i.test(chunk)) {
    return existing + chunk;
  }
  if (/[.!?]$/.test(existing)) {
    return `${existing} ${chunk}`;
  }
  return existing + chunk;
}

export function mergeLiveTranscript(committed: string, interim: string): string {
  const c = committed.trim();
  const i = interim.trim();
  if (!c) return i;
  if (!i) return c;
  if (c.endsWith(i)) return c;
  return `${c} ${i}`;
}

export interface PcmCaptureHandle {
  stop: () => void;
  sampleRate: number;
}

const PCM_WORKLET_CODE = `
class BeruPcmCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._buf = new Float32Array(1024);
    this._idx = 0;
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      this._buf[this._idx++] = ch[i];
      if (this._idx >= this._buf.length) {
        this.port.postMessage(this._buf.slice(0));
        this._idx = 0;
      }
    }
    return true;
  }
}
registerProcessor('beru-pcm-capture', BeruPcmCaptureProcessor);
`;

function computeRmsLevel(samples: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i];
    sum += v * v;
  }
  const rms = Math.sqrt(sum / Math.max(1, samples.length));
  return Math.min(1, rms * 4.2);
}

/**
 * Start continuous low-latency 16kHz PCM16 microphone capture (~64ms frames).
 * Prefers off-thread AudioWorkletNode and falls back cleanly to 1024-sample ScriptProcessorNode.
 */
export async function startPcm16Capture(
  stream: MediaStream,
  opts: {
    onFrame: (pcm16Base64: string, rmsLevel: number) => void;
    isMuted?: () => boolean;
  }
): Promise<PcmCaptureHandle | null> {
  const ctx = ensureSharedLiveCaptureContext();
  if (!ctx) return null;

  if (ctx.state === 'suspended') {
    await ctx.resume().catch(() => {});
  }

  let stopped = false;
  const source = ctx.createMediaStreamSource(stream);
  const silentGain = ctx.createGain();
  silentGain.gain.value = 0;
  silentGain.connect(ctx.destination);

  let workletNode: AudioWorkletNode | null = null;
  let scriptProc: ScriptProcessorNode | null = null;
  let blobUrl: string | null = null;

  const handleSamples = (samples: Float32Array) => {
    if (stopped || opts.isMuted?.()) return;
    const rms = computeRmsLevel(samples);
    const b64 = float32ToPcm16Base64(samples, ctx.sampleRate);
    opts.onFrame(b64, rms);
  };

  let usedWorklet = false;
  if (typeof AudioWorkletNode !== 'undefined' && ctx.audioWorklet && typeof URL.createObjectURL === 'function') {
    try {
      if (!workletLoadedContexts.has(ctx)) {
        const blob = new Blob([PCM_WORKLET_CODE], { type: 'application/javascript' });
        blobUrl = URL.createObjectURL(blob);
        await ctx.audioWorklet.addModule(blobUrl);
        workletLoadedContexts.add(ctx);
      }
      if (!stopped) {
        workletNode = new AudioWorkletNode(ctx, 'beru-pcm-capture', {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          channelCount: 1,
        });
        workletNode.port.onmessage = (ev: MessageEvent<Float32Array>) => {
          if (ev.data) handleSamples(ev.data);
        };
        source.connect(workletNode);
        workletNode.connect(silentGain);
        usedWorklet = true;
      }
    } catch {
      usedWorklet = false;
    } finally {
      if (blobUrl) {
        URL.revokeObjectURL(blobUrl);
        blobUrl = null;
      }
    }
  }

  if (!usedWorklet && !stopped) {
    scriptProc = ctx.createScriptProcessor(1024, 1, 1);
    scriptProc.onaudioprocess = (ev) => {
      handleSamples(ev.inputBuffer.getChannelData(0));
    };
    source.connect(scriptProc);
    scriptProc.connect(silentGain);
  }

  return {
    sampleRate: ctx.sampleRate,
    stop: () => {
      if (stopped) return;
      stopped = true;
      try {
        workletNode?.port.close();
        workletNode?.disconnect();
      } catch {
        // ignore
      }
      try {
        scriptProc?.disconnect();
      } catch {
        // ignore
      }
      try {
        source.disconnect();
        silentGain.disconnect();
      } catch {
        // ignore
      }
    },
  };
}

/**
 * Gapless 24kHz PCM player for Gemini Live API audio chunks (`audio/pcm;rate=24000`),
 * with active playback state callbacks and real-time AnalyserNode level metering.
 */
export class PcmStreamPlayer {
  private ctx: AudioContext | null = null;
  private gainNode: GainNode | null = null;
  private analyser: AnalyserNode | null = null;
  private freqBuf: Uint8Array<ArrayBuffer> | null = null;
  private nextStartTime = 0;
  private activeSources = new Set<AudioBufferSourceNode>();
  private muted = false;
  private playing = false;
  private drainTimer: ReturnType<typeof setTimeout> | null = null;
  private onPlaybackChange?: (playing: boolean) => void;

  constructor(opts?: { onPlaybackChange?: (playing: boolean) => void }) {
    this.onPlaybackChange = opts?.onPlaybackChange;
  }

  private emitPlayback(next: boolean): void {
    if (this.playing === next) return;
    this.playing = next;
    this.onPlaybackChange?.(next);
  }

  isPlaying(): boolean {
    return this.playing;
  }

  getAnalyserNode(): AnalyserNode | null {
    return this.analyser;
  }

  getOutputLevel(): number {
    if (!this.analyser || !this.freqBuf || !this.playing || this.muted) return 0;
    this.analyser.getByteFrequencyData(this.freqBuf);
    let sum = 0;
    for (let i = 0; i < this.freqBuf.length; i++) sum += this.freqBuf[i];
    return Math.min(1, sum / (this.freqBuf.length * 140));
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (muted) this.interrupt();
  }

  private ensureContext(): AudioContext | null {
    const ctx = this.ctx && this.ctx.state !== 'closed' ? this.ctx : ensureSharedLivePlaybackContext();
    if (!ctx) return null;
    this.ctx = ctx;
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }
    if (!this.gainNode || !this.analyser || this.gainNode.context !== ctx) {
      this.gainNode = ctx.createGain();
      this.analyser = ctx.createAnalyser();
      this.analyser.fftSize = 512;
      this.analyser.smoothingTimeConstant = 0.78;
      this.freqBuf = new Uint8Array(new ArrayBuffer(this.analyser.frequencyBinCount));
      this.gainNode.connect(this.analyser);
      this.analyser.connect(ctx.destination);
    }
    return ctx;
  }

  warmUp(): void {
    const ctx = this.ensureContext();
    if (ctx) {
      playSilentUnlockPulse(ctx);
    }
  }

  enqueueBase64Pcm24k(base64: string): void {
    if (this.muted || !base64) return;
    const ctx = this.ensureContext();
    if (!ctx || !this.gainNode) return;

    if (this.drainTimer) {
      clearTimeout(this.drainTimer);
      this.drainTimer = null;
    }

    const binary = atob(base64);
    const len = binary.length;
    if (len < 2) return;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) bytes[i] = binary.charCodeAt(i);
    const int16 = new Int16Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.byteLength / 2));
    if (!int16.length) return;

    const float32 = new Float32Array(int16.length);
    for (let i = 0; i < int16.length; i++) {
      float32[i] = int16[i] / 32768;
    }

    const buffer = ctx.createBuffer(1, float32.length, 24000);
    buffer.getChannelData(0).set(float32);

    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(this.gainNode);

    const now = ctx.currentTime;
    if (this.nextStartTime < now + 0.015) {
      this.nextStartTime = now + 0.015;
    }
    src.start(this.nextStartTime);
    this.nextStartTime += buffer.duration;

    this.activeSources.add(src);
    this.emitPlayback(true);
    src.onended = () => {
      this.activeSources.delete(src);
      if (this.activeSources.size === 0) {
        this.drainTimer = setTimeout(() => {
          this.drainTimer = null;
          if (this.activeSources.size === 0) {
            this.emitPlayback(false);
          }
        }, 70);
      }
    };
  }

  interrupt(): void {
    if (this.drainTimer) {
      clearTimeout(this.drainTimer);
      this.drainTimer = null;
    }
    for (const src of Array.from(this.activeSources)) {
      try {
        src.stop();
      } catch {
        // ignore
      }
      this.activeSources.delete(src);
    }
    this.nextStartTime = this.ctx ? this.ctx.currentTime : 0;
    this.emitPlayback(false);
  }

  close(): void {
    this.interrupt();
    try {
      this.gainNode?.disconnect();
      this.analyser?.disconnect();
    } catch {
      // ignore
    }
    this.gainNode = null;
    this.analyser = null;
    this.freqBuf = null;
    this.ctx = null;
  }
}

export interface PlaybackHandle {
  stop: () => void;
}

async function playBufferViaAudioContext(arrayBuffer: ArrayBuffer): Promise<PlaybackHandle | null> {
  const Ctor = getAudioContextCtor();
  if (!Ctor) return null;
  if (!sharedPlaybackCtx || sharedPlaybackCtx.state === 'closed') {
    sharedPlaybackCtx = new Ctor();
  }
  if (sharedPlaybackCtx.state === 'suspended') {
    await sharedPlaybackCtx.resume().catch(() => {});
  }
  const ctx = sharedPlaybackCtx;
  const decoded = await ctx.decodeAudioData(arrayBuffer.slice(0));
  const src = ctx.createBufferSource();
  src.buffer = decoded;
  src.connect(ctx.destination);
  return await new Promise<PlaybackHandle>((resolve) => {
    let settled = false;
    const stop = () => {
      try {
        src.stop();
      } catch {
        // ignore
      }
    };
    src.onended = () => {
      if (!settled) {
        settled = true;
        resolve({ stop });
      }
    };
    src.start(0);
    // Return control handle only after playback finishes (caller awaits this wrapper)
    setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve({ stop });
      }
    }, Math.ceil(decoded.duration * 1000) + 250);
  });
}

export interface CapturedSpeechAudio {
  engine: 'gemini-tts' | 'openai-tts' | 'device';
  durationMs: number;
  mimeType: string;
  audioDataUrl: string;
}

export interface ResolvedPlaybackVoiceInfo {
  provider: string;
  voiceId: string;
  voiceLabel: string;
  gender: 'female' | 'male';
  fallbackUsed: boolean;
  fallbackReason?: string;
}

const MALE_VOICE_TOKENS = [
  'male', 'man', 'fenrir', 'onyx', 'david', 'mark', 'guy', 'ryan', 'andrew', 'brian',
  'christopher', 'eric', 'steffan', 'daniel', 'alex', 'fred', 'arthur', 'oliver', 'george',
  'liam', 'ravi', 'rishi', 'hemant', 'madhur', 'prabhat', 'pradeep', 'bashkar', 'tanmoy',
  'aaron', 'albert', 'thomas', 'jorge', 'diego', 'henrik', 'hans', 'luca', 'karl',
];

const FEMALE_VOICE_TOKENS = [
  'female', 'woman', 'kore', 'zephyr', 'nova', 'zira', 'jenny', 'aria', 'michelle', 'ana',
  'ava', 'emma', 'sonia', 'libby', 'samantha', 'victoria', 'karen', 'tessa', 'fiona',
  'serena', 'susan', 'hazel', 'catherine', 'veena', 'lekha', 'heera', 'kalpana', 'swara',
  'neerja', 'nabanita', 'tanishaa', 'kathy', 'alice', 'amelie', 'monica', 'paulina', 'anna',
];

export function detectDeviceVoiceGender(voice: Pick<SpeechSynthesisVoice, 'name' | 'voiceURI'>): 'male' | 'female' | 'unknown' {
  const hay = `${voice.name || ''} ${voice.voiceURI || ''}`.toLowerCase();
  const hasFemale = FEMALE_VOICE_TOKENS.some((tok) => new RegExp(`(^|[^a-z])${tok}([^a-z]|$)`, 'i').test(hay));
  const hasMale = MALE_VOICE_TOKENS.some((tok) => new RegExp(`(^|[^a-z])${tok}([^a-z]|$)`, 'i').test(hay));
  if (hasFemale && !hasMale) return 'female';
  if (hasMale && !hasFemale) return 'male';
  return 'unknown';
}

export function resolveDeviceVoiceForGender(
  voices: SpeechSynthesisVoice[],
  gender: 'female' | 'male',
  lang = 'en-US',
  preferredVoiceName = ''
): {
  voice: SpeechSynthesisVoice | null;
  matchedGender: boolean;
  matchedLanguage: boolean;
  fallbackReason?: string;
} {
  if (!voices.length) {
    return {
      voice: null,
      matchedGender: false,
      matchedLanguage: false,
      fallbackReason: 'No browser device voices are installed.',
    };
  }

  const targetLang = (lang || 'en-US').toLowerCase();
  const baseLang = targetLang.split('-')[0];
  const langVoices = voices.filter((v) => {
    const vl = (v.lang || '').toLowerCase();
    return vl === targetLang || vl.startsWith(`${baseLang}-`) || vl === baseLang;
  });
  const pool = langVoices.length > 0 ? langVoices : voices;
  const matchedLanguage = langVoices.length > 0;

  if (preferredVoiceName) {
    const explicit = pool.find((v) => v.name === preferredVoiceName) || voices.find((v) => v.name === preferredVoiceName);
    if (explicit) {
      const explicitGender = detectDeviceVoiceGender(explicit);
      const genderOk = explicitGender === gender || explicitGender === 'unknown';
      return {
        voice: explicit,
        matchedGender: explicitGender === gender,
        matchedLanguage: (explicit.lang || '').toLowerCase().startsWith(baseLang),
        fallbackReason: genderOk
          ? undefined
          : `Selected voice "${explicit.name}" appears ${explicitGender} instead of ${gender}.`,
      };
    }
  }

  const exactGenderMatch = pool.find((v) => detectDeviceVoiceGender(v) === gender);
  if (exactGenderMatch) {
    return {
      voice: exactGenderMatch,
      matchedGender: true,
      matchedLanguage,
    };
  }

  // Try all installed voices for gender if language subset didn't have one
  const crossLangGenderMatch = voices.find((v) => detectDeviceVoiceGender(v) === gender);
  if (crossLangGenderMatch && !matchedLanguage) {
    return {
      voice: crossLangGenderMatch,
      matchedGender: true,
      matchedLanguage: false,
      fallbackReason: `No ${lang} voice installed on device; using ${crossLangGenderMatch.name} (${crossLangGenderMatch.lang}).`,
    };
  }

  const fallbackVoice = pool[0] || voices[0];
  return {
    voice: fallbackVoice,
    matchedGender: false,
    matchedLanguage,
    fallbackReason: `No ${gender} device voice available for ${lang}; falling back to "${fallbackVoice.name}". Switch TTS Engine to Auto or Cloud TTS for a dedicated ${gender} voice.`,
  };
}

export async function speakTextUnified(opts: {
  text: string;
  settings: Pick<UserSettings, 'ttsEngine' | 'voiceGender' | 'voiceLang' | 'voiceName' | 'voiceRate' | 'voicePitch'>;
  langOverride?: string;
  preferCloud?: boolean;
  onAudioElement?: (el: HTMLAudioElement | null) => void;
  onAnalyserNode?: (analyser: AnalyserNode | null) => void;
  onSpeechBoundary?: (pulse: number) => void;
  onStopHandle?: (stopFn: () => void) => void;
  onAudioCaptured?: (audio: CapturedSpeechAudio) => void;
  onVoiceResolved?: (info: ResolvedPlaybackVoiceInfo) => void;
}): Promise<ResolvedPlaybackVoiceInfo> {
  const clean = opts.text.replace(/```[\s\S]*?```/g, ' Code block omitted. ').trim().slice(0, 3000);
  if (!clean) {
    return {
      provider: 'none',
      voiceId: '',
      voiceLabel: '',
      gender: opts.settings.voiceGender === 'male' ? 'male' : 'female',
      fallbackUsed: false,
    };
  }

  const targetLang = opts.langOverride || opts.settings.voiceLang || 'en-US';
  const targetGender: 'female' | 'male' = opts.settings.voiceGender === 'male' ? 'male' : 'female';
  const hasWebSpeech = typeof window !== 'undefined' && Boolean(window.speechSynthesis);
  const availableVoices = hasWebSpeech ? window.speechSynthesis.getVoices() : [];
  const deviceCandidate = resolveDeviceVoiceForGender(
    availableVoices,
    targetGender,
    targetLang,
    opts.settings.voiceName
  );
  const hasVerifiedDeviceGenderMatch = Boolean(
    deviceCandidate.voice && deviceCandidate.matchedGender && deviceCandidate.matchedLanguage
  );

  // In 'auto' mode, prefer Cloud TTS whenever requested OR when the device lacks a true
  // gender+language matched voice (never silently pass off a female browser voice as male).
  const shouldTryCloudFirst =
    opts.settings.ttsEngine === 'cloud' ||
    !hasWebSpeech ||
    (opts.settings.ttsEngine === 'auto' &&
      (Boolean(opts.preferCloud) || availableVoices.length === 0 || !hasVerifiedDeviceGenderMatch));

  const tryCloudTts = async (): Promise<ResolvedPlaybackVoiceInfo> => {
    const controller = new AbortController();
    opts.onStopHandle?.(() => controller.abort());
    const res = await fetch('/api/voice/tts', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
      body: JSON.stringify({
        text: clean,
        gender: targetGender,
        lang: targetLang,
        speed: opts.settings.voiceRate,
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(err.error || 'Cloud TTS failed');
    }
    const providerHeader = decodeURIComponent(res.headers.get('X-Voice-Provider') || '').trim();
    const voiceIdHeader = decodeURIComponent(res.headers.get('X-Voice-Id') || '').trim();
    const voiceLabelHeader = decodeURIComponent(res.headers.get('X-Voice-Label') || '').trim();
    const fallbackUsed = res.headers.get('X-Voice-Fallback') === '1';
    const fallbackReason = decodeURIComponent(res.headers.get('X-Voice-Fallback-Reason') || '').trim() || undefined;
    const providerLower = providerHeader.toLowerCase();
    const detectedEngine: 'gemini-tts' | 'openai-tts' = providerLower.includes('gemini')
      ? 'gemini-tts'
      : 'openai-tts';
    const voiceInfo: ResolvedPlaybackVoiceInfo = {
      provider: providerHeader || (detectedEngine === 'gemini-tts' ? 'Gemini TTS' : 'OpenAI TTS'),
      voiceId: voiceIdHeader || (targetGender === 'male' ? 'Fenrir' : 'Kore'),
      voiceLabel: voiceLabelHeader || `${providerHeader || 'Cloud TTS'} (${targetGender})`,
      gender: targetGender,
      fallbackUsed,
      fallbackReason,
    };
    opts.onVoiceResolved?.(voiceInfo);

    const mime = (res.headers.get('Content-Type') || 'audio/mpeg').split(';')[0].trim() || 'audio/mpeg';
    const ab = await res.arrayBuffer();
    let captured = false;

    try {
      let stopped = false;
      const graph = ensureSharedPlaybackGraph();
      if (graph) {
        const { ctx, analyser } = graph;
        if (ctx.state === 'suspended') {
          await ctx.resume().catch(() => {});
        }
        const decoded = await ctx.decodeAudioData(ab.slice(0));
        if (!captured) {
          captured = true;
          opts.onAudioCaptured?.({
            engine: detectedEngine,
            durationMs: Math.max(100, Math.round(decoded.duration * 1000)),
            mimeType: mime,
            audioDataUrl: arrayBufferToAudioDataUrl(ab, mime),
          });
        }
        await new Promise<void>((resolve) => {
          const src = ctx.createBufferSource();
          src.buffer = decoded;
          src.connect(analyser);
          opts.onAnalyserNode?.(analyser);
          const finish = () => {
            try {
              src.disconnect();
            } catch {
              // ignore
            }
            opts.onAnalyserNode?.(null);
            resolve();
          };
          const timer = setTimeout(finish, Math.ceil(decoded.duration * 1000) + 400);
          const stopFn = () => {
            if (stopped) return;
            stopped = true;
            clearTimeout(timer);
            try {
              src.stop();
            } catch {
              // ignore
            }
            finish();
          };
          opts.onStopHandle?.(stopFn);
          src.onended = () => {
            clearTimeout(timer);
            finish();
          };
          src.start(0);
        });
        return voiceInfo;
      }
    } catch {
      opts.onAnalyserNode?.(null);
      // Fallback to <audio> element below
    }

    const blob = new Blob([ab], { type: mime });
    const url = URL.createObjectURL(blob);
    const audio = new Audio(url);
    const startedAt = performance.now();
    let mediaSrc: MediaElementAudioSourceNode | null = null;
    try {
      const graph = ensureSharedPlaybackGraph();
      if (graph) {
        if (graph.ctx.state === 'suspended') {
          await graph.ctx.resume().catch(() => {});
        }
        mediaSrc = graph.ctx.createMediaElementSource(audio);
        mediaSrc.connect(graph.analyser);
        opts.onAnalyserNode?.(graph.analyser);
      }
    } catch {
      mediaSrc = null;
    }
    opts.onAudioElement?.(audio);
    await new Promise<void>((resolve, reject) => {
      const reportCaptured = () => {
        if (captured) return;
        captured = true;
        const durMs =
          Number.isFinite(audio.duration) && audio.duration > 0
            ? Math.round(audio.duration * 1000)
            : Math.max(250, Math.round(performance.now() - startedAt));
        opts.onAudioCaptured?.({
          engine: detectedEngine,
          durationMs: durMs,
          mimeType: mime,
          audioDataUrl: arrayBufferToAudioDataUrl(ab, mime),
        });
      };
      const cleanup = () => {
        try {
          mediaSrc?.disconnect();
        } catch {
          // ignore
        }
        opts.onAnalyserNode?.(null);
        URL.revokeObjectURL(url);
        opts.onAudioElement?.(null);
      };
      audio.onloadedmetadata = () => {
        if (Number.isFinite(audio.duration) && audio.duration > 0) {
          reportCaptured();
        }
      };
      opts.onStopHandle?.(() => {
        reportCaptured();
        audio.pause();
        cleanup();
        resolve();
      });
      audio.onended = () => {
        reportCaptured();
        cleanup();
        resolve();
      };
      audio.onerror = () => {
        cleanup();
        reject(new Error('Audio playback failed.'));
      };
      void audio.play().catch((err) => {
        cleanup();
        reject(err);
      });
    });
    return voiceInfo;
  };

  const tryDeviceSpeech = async (fallbackNote?: string): Promise<ResolvedPlaybackVoiceInfo> => {
    if (!hasWebSpeech) throw new Error('Speech synthesis unavailable.');
    window.speechSynthesis.cancel();
    const liveVoices = window.speechSynthesis.getVoices();
    const resolved = resolveDeviceVoiceForGender(
      liveVoices.length ? liveVoices : availableVoices,
      targetGender,
      targetLang,
      opts.settings.voiceName
    );
    const combinedFallbackReason = [fallbackNote, resolved.fallbackReason].filter(Boolean).join(' ') || undefined;
    const voiceInfo: ResolvedPlaybackVoiceInfo = {
      provider: 'Device Web Speech',
      voiceId: resolved.voice?.name || 'default',
      voiceLabel: resolved.voice ? `${resolved.voice.name} (${resolved.voice.lang})` : `Device default (${targetLang})`,
      gender: targetGender,
      fallbackUsed: Boolean(combinedFallbackReason || !resolved.matchedGender),
      fallbackReason: combinedFallbackReason,
    };
    opts.onVoiceResolved?.(voiceInfo);

    await new Promise<void>((resolve, reject) => {
      const utter = new SpeechSynthesisUtterance(clean);
      utter.lang = targetLang;
      utter.rate = opts.settings.voiceRate || 1;
      utter.pitch = Math.min(1.5, Math.max(0.6, opts.settings.voicePitch || 1));
      if (resolved.voice) {
        utter.voice = resolved.voice;
      }

      let settled = false;
      let captured = false;
      let startedAt = 0;
      const reportDeviceCapture = () => {
        if (captured || !startedAt) return;
        captured = true;
        const durationMs = Math.max(250, Math.round(performance.now() - startedAt));
        opts.onAudioCaptured?.({
          engine: 'device',
          durationMs,
          mimeType: '',
          audioDataUrl: '',
        });
      };

      // Watchdog prevents WebView/Android speechSynthesis from hanging voiceState='speaking' forever
      const maxWaitMs = Math.min(45000, Math.max(4500, clean.length * 130));
      const maxTimer = setTimeout(() => {
        if (!settled) {
          settled = true;
          reportDeviceCapture();
          opts.onSpeechBoundary?.(0);
          try {
            window.speechSynthesis.cancel();
          } catch {
            // ignore
          }
          resolve();
        }
      }, maxWaitMs);

      const startWatchdog = setTimeout(() => {
        if (!settled && !window.speechSynthesis.speaking && !window.speechSynthesis.pending) {
          settled = true;
          clearTimeout(maxTimer);
          opts.onSpeechBoundary?.(0);
          reject(new Error('Device speech synthesizer did not start.'));
        }
      }, 1400);

      opts.onStopHandle?.(() => {
        if (!settled) {
          settled = true;
          clearTimeout(maxTimer);
          clearTimeout(startWatchdog);
          reportDeviceCapture();
          opts.onSpeechBoundary?.(0);
          try {
            window.speechSynthesis.cancel();
          } catch {
            // ignore
          }
          resolve();
        }
      });

      utter.onstart = () => {
        startedAt = performance.now();
        clearTimeout(startWatchdog);
        opts.onSpeechBoundary?.(0.65);
      };
      utter.onboundary = (ev) => {
        if (settled) return;
        const wordLen = typeof ev.charLength === 'number' && ev.charLength > 0 ? ev.charLength : 5;
        const intensity = Math.min(0.95, 0.48 + (wordLen % 7) * 0.075);
        opts.onSpeechBoundary?.(intensity);
      };
      utter.onend = () => {
        if (!settled) {
          settled = true;
          clearTimeout(maxTimer);
          clearTimeout(startWatchdog);
          reportDeviceCapture();
          opts.onSpeechBoundary?.(0);
          resolve();
        }
      };
      utter.onerror = (ev) => {
        if (!settled) {
          settled = true;
          clearTimeout(maxTimer);
          clearTimeout(startWatchdog);
          opts.onSpeechBoundary?.(0);
          if (ev.error === 'interrupted' || ev.error === 'canceled') {
            reportDeviceCapture();
            resolve();
          } else reject(new Error(`Device speech error: ${ev.error || 'failed'}`));
        }
      };

      window.speechSynthesis.speak(utter);
    });
    return voiceInfo;
  };

  if (opts.settings.ttsEngine === 'cloud') {
    return await tryCloudTts();
  }
  if (opts.settings.ttsEngine === 'device') {
    return await tryDeviceSpeech();
  }

  if (shouldTryCloudFirst) {
    try {
      return await tryCloudTts();
    } catch (cloudErr) {
      if (hasWebSpeech) {
        const reason = cloudErr instanceof Error ? cloudErr.message : 'Cloud TTS unavailable';
        return await tryDeviceSpeech(`Cloud TTS unavailable (${reason}); using Device Web Speech fallback.`);
      }
      throw new Error('Speech synthesis unavailable.');
    }
  } else {
    try {
      return await tryDeviceSpeech();
    } catch {
      return await tryCloudTts();
    }
  }
}

export { playBufferViaAudioContext };
