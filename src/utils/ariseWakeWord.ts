/* ============================================================
   BERU VOICE WAKE-WORD "ARISE" LISTENER & ANDROID DEVICE WAKE SERVICE
   Implements low-power background wake-word detection for "Arise",
   word-boundary matching & cooldown debouncing, foreground app launch,
   and Android accessibility/overlay permission orchestration.
   ============================================================ */

export interface WakeWordConfig {
  wakeWord: string;
  sensitivity: number; // 0.0 to 1.0
  lowPowerMode: boolean;
  enabled: boolean;
}

export interface WakeWordMatchResult {
  matched: boolean;
  command: string;
  rawTranscript: string;
}

export interface AriseTriggerDetail {
  transcript: string;
  command: string;
  timestamp: number;
}

const STORAGE_KEY = 'beru_arise_wake_config';
const TRIGGER_COOLDOWN_MS = 2500;
const FATAL_SPEECH_ERRORS = new Set(['not-allowed', 'service-not-allowed', 'audio-capture']);

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Checks whether a transcript contains the standalone wake word (e.g. "arise"),
 * avoiding false positives on words like "arisen", "sunrise", or "paris",
 * and extracts any trailing spoken command.
 */
export function parseWakeWordTrigger(transcript: string, wakeWord = 'arise'): WakeWordMatchResult {
  const raw = String(transcript || '').trim();
  const cleanWake = String(wakeWord || 'arise').trim().toLowerCase();
  if (!raw || !cleanWake) {
    return { matched: false, command: '', rawTranscript: raw };
  }
  const regex = new RegExp(`\\b${escapeRegExp(cleanWake)}\\b`, 'i');
  const match = regex.exec(raw);
  if (!match) {
    return { matched: false, command: '', rawTranscript: raw };
  }
  const after = raw.slice(match.index + match[0].length).replace(/^[,.:;!?\s-]+/, '').trim();
  return {
    matched: true,
    command: after,
    rawTranscript: raw,
  };
}

interface SpeechRecLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: (event: { results: ArrayLike<ArrayLike<{ transcript: string; confidence?: number }> & { isFinal?: boolean }> }) => void;
  onerror: (event?: { error?: string }) => void;
  onend: () => void;
  start: () => void;
  stop: () => void;
}

class AriseWakeWordService {
  private config: WakeWordConfig = {
    wakeWord: 'arise',
    sensitivity: 0.85,
    lowPowerMode: true,
    enabled: false,
  };

  private isListening = false;
  private activeLang = 'en-US';
  private pauseReasons = new Set<string>();
  private lastTriggerAt = 0;
  private restartTimer: ReturnType<typeof setTimeout> | null = null;
  private recognitionInstance: SpeechRecLike | null = null;
  private listeners: Array<(detail: AriseTriggerDetail) => void> = [];
  private statusListeners: Array<(listening: boolean, error?: string) => void> = [];
  private configListeners: Array<(config: WakeWordConfig) => void> = [];

  constructor() {
    this.loadStoredConfig();
  }

  private loadStoredConfig(): void {
    if (typeof window === 'undefined' || !window.localStorage) return;
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Partial<WakeWordConfig>;
      this.config = {
        wakeWord: typeof parsed.wakeWord === 'string' && parsed.wakeWord.trim() ? parsed.wakeWord.trim().toLowerCase() : 'arise',
        sensitivity: typeof parsed.sensitivity === 'number' ? Math.min(1, Math.max(0.1, parsed.sensitivity)) : 0.85,
        lowPowerMode: typeof parsed.lowPowerMode === 'boolean' ? parsed.lowPowerMode : true,
        enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : false,
      };
    } catch {
      // ignore storage errors
    }
  }

  private saveStoredConfig(): void {
    if (typeof window === 'undefined' || !window.localStorage) return;
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(this.config));
    } catch {
      // ignore storage errors
    }
  }

  private notifyStatus(listening: boolean, error?: string): void {
    for (const cb of this.statusListeners) {
      cb(listening, error);
    }
  }

  private notifyConfig(): void {
    const snapshot = this.getConfig();
    for (const cb of this.configListeners) {
      cb(snapshot);
    }
  }

  public getConfig(): WakeWordConfig {
    return { ...this.config };
  }

  public getIsListening(): boolean {
    return this.isListening;
  }

  public isPaused(): boolean {
    return this.pauseReasons.size > 0;
  }

  public getPauseReasons(): string[] {
    return Array.from(this.pauseReasons);
  }

  public setPaused(reason: string, paused: boolean, lang?: string): boolean {
    const cleanReason = String(reason || '').trim();
    if (!cleanReason) return false;
    if (lang) this.activeLang = lang;
    if (paused) {
      this.pauseReasons.add(cleanReason);
      if (this.isListening) {
        this.stopListening();
      }
      return false;
    }
    this.pauseReasons.delete(cleanReason);
    if (this.pauseReasons.size === 0 && this.config.enabled && !this.isListening) {
      return this.startListening(this.activeLang);
    }
    return this.isListening;
  }

  public updateConfig(newConfig: Partial<WakeWordConfig>): WakeWordConfig {
    this.config = {
      ...this.config,
      ...newConfig,
      wakeWord:
        typeof newConfig.wakeWord === 'string' && newConfig.wakeWord.trim()
          ? newConfig.wakeWord.trim().toLowerCase()
          : this.config.wakeWord,
    };
    this.saveStoredConfig();
    this.notifyConfig();
    if (!this.config.enabled && this.isListening) {
      this.stopListening();
    }
    return this.getConfig();
  }

  public addListener(callback: (detail: AriseTriggerDetail) => void): () => void {
    this.listeners.push(callback);
    return () => {
      this.listeners = this.listeners.filter((cb) => cb !== callback);
    };
  }

  public addStatusListener(callback: (listening: boolean, error?: string) => void): () => void {
    this.statusListeners.push(callback);
    return () => {
      this.statusListeners = this.statusListeners.filter((cb) => cb !== callback);
    };
  }

  public addConfigListener(callback: (config: WakeWordConfig) => void): () => void {
    this.configListeners.push(callback);
    return () => {
      this.configListeners = this.configListeners.filter((cb) => cb !== callback);
    };
  }

  public startListening(lang = 'en-US'): boolean {
    this.activeLang = lang || 'en-US';
    if (this.pauseReasons.size > 0) {
      this.isListening = false;
      return false;
    }
    if (typeof window === 'undefined') {
      this.isListening = false;
      return false;
    }
    if (this.isListening) return true;

    const win = window as unknown as {
      SpeechRecognition?: new () => SpeechRecLike;
      webkitSpeechRecognition?: new () => SpeechRecLike;
    };
    const SpeechRecognitionAPI = win.SpeechRecognition || win.webkitSpeechRecognition;

    if (!SpeechRecognitionAPI) {
      this.isListening = false;
      this.notifyStatus(false, 'SpeechRecognition API is unavailable in this browser.');
      return false;
    }

    try {
      const recognition = new SpeechRecognitionAPI();
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.lang = lang;

      recognition.onresult = (event) => {
        const results = event.results;
        if (!results || results.length === 0) return;
        const latest = results[results.length - 1];
        const firstAlt = latest?.[0];
        if (!firstAlt?.transcript) return;

        if (typeof firstAlt.confidence === 'number' && firstAlt.confidence > 0 && firstAlt.confidence < (1 - this.config.sensitivity) * 0.6) {
          return;
        }

        const parsed = parseWakeWordTrigger(firstAlt.transcript, this.config.wakeWord);
        if (parsed.matched) {
          const now = Date.now();
          if (now - this.lastTriggerAt < TRIGGER_COOLDOWN_MS) return;
          this.lastTriggerAt = now;
          this.triggerAriseEvent(parsed.rawTranscript, parsed.command);
        }
      };

      recognition.onerror = (ev) => {
        const errCode = String(ev?.error || '');
        if (FATAL_SPEECH_ERRORS.has(errCode)) {
          this.isListening = false;
          this.recognitionInstance = null;
          this.notifyStatus(false, `Microphone wake-word stopped (${errCode}).`);
          return;
        }
        if (this.isListening) {
          const delayMs = this.config.lowPowerMode ? 2500 : 800;
          if (this.restartTimer) clearTimeout(this.restartTimer);
          this.restartTimer = setTimeout(() => {
            if (!this.isListening) return;
            try {
              recognition.start();
            } catch {
              // ignore restart error if already active
            }
          }, delayMs);
        }
      };

      recognition.onend = () => {
        if (!this.isListening) {
          this.notifyStatus(false);
          return;
        }
        const delayMs = this.config.lowPowerMode ? 1200 : 350;
        if (this.restartTimer) clearTimeout(this.restartTimer);
        this.restartTimer = setTimeout(() => {
          if (!this.isListening) return;
          try {
            recognition.start();
          } catch {
            // ignore
          }
        }, delayMs);
      };

      recognition.start();
      this.recognitionInstance = recognition;
      this.isListening = true;
      this.notifyStatus(true);
      return true;
    } catch (err) {
      this.isListening = false;
      this.recognitionInstance = null;
      this.notifyStatus(false, err instanceof Error ? err.message : 'Unable to start wake-word listener.');
      return false;
    }
  }

  public stopListening(): void {
    this.isListening = false;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    if (this.recognitionInstance && typeof this.recognitionInstance.stop === 'function') {
      try {
        this.recognitionInstance.stop();
      } catch {
        // ignore stop failure
      }
    }
    this.recognitionInstance = null;
    this.notifyStatus(false);
  }

  private triggerAriseEvent(transcript: string, command = ''): void {
    const detail: AriseTriggerDetail = {
      transcript,
      command,
      timestamp: Date.now(),
    };
    for (const cb of this.listeners) {
      cb(detail);
    }
    if (typeof window !== 'undefined') {
      try {
        window.focus();
      } catch {
        // ignore focus restrictions
      }
      const event = new CustomEvent<AriseTriggerDetail>('beru-arise-triggered', { detail });
      window.dispatchEvent(event);
    }
  }

  public simulateWakeWordTest(command = ''): void {
    const phrase = command.trim() ? `${this.config.wakeWord} ${command.trim()}` : `${this.config.wakeWord}`;
    this.triggerAriseEvent(phrase, command.trim());
  }
}

export const ariseWakeWordService = new AriseWakeWordService();

export async function checkAndRequestAndroidDevicePermissions(): Promise<{
  overlay: boolean;
  accessibility: boolean;
  call: boolean;
  sms: boolean;
  contacts: boolean;
  nativeBridgeDetected: boolean;
}> {
  if (typeof window === 'undefined') {
    return {
      overlay: false,
      accessibility: false,
      call: false,
      sms: false,
      contacts: false,
      nativeBridgeDetected: false,
    };
  }
  const bridge = (
    window as unknown as {
      AndroidBridge?: { requestPermission?: (p: string) => Promise<boolean> };
    }
  ).AndroidBridge;

  if (bridge && typeof bridge.requestPermission === 'function') {
    try {
      const [overlay, accessibility, call, sms, contacts] = await Promise.all([
        bridge.requestPermission('overlay'),
        bridge.requestPermission('accessibility'),
        bridge.requestPermission('call'),
        bridge.requestPermission('sms'),
        bridge.requestPermission('contacts'),
      ]);
      return {
        overlay: Boolean(overlay),
        accessibility: Boolean(accessibility),
        call: Boolean(call),
        sms: Boolean(sms),
        contacts: Boolean(contacts),
        nativeBridgeDetected: true,
      };
    } catch {
      return {
        overlay: false,
        accessibility: false,
        call: false,
        sms: false,
        contacts: false,
        nativeBridgeDetected: true,
      };
    }
  }

  return {
    overlay: false,
    accessibility: false,
    call: false,
    sms: false,
    contacts: false,
    nativeBridgeDetected: false,
  };
}
