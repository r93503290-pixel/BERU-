import React, { useEffect, useRef, useState } from 'react';
import { Mic, Square, Trash2, Volume2 } from 'lucide-react';
import { VOICE_LANGUAGES } from '../i18n';
import { apiFetch, getInMemoryAuthToken } from '../utils/api';
import { formatMediaPermissionError, requestAudioStream } from '../utils/mediaPermissions';
import {
  isCapacitorSpeechAvailable,
  startCapacitorSpeechRecognition,
  stopCapacitorSpeechRecognition,
} from '../utils/androidBridge';
import {
  appendLiveTranscriptChunk,
  encodePcm24kChunksToWavDataUrl,
  mergeLiveTranscript,
  PcmStreamPlayer,
  pickBestRecorderMimeType,
  speakTextUnified,
  startPcm16Capture,
  unlockAudioPlayback,
  type CapturedSpeechAudio,
  type PcmCaptureHandle,
} from '../utils/voiceAudio';
import { AudioWaveformCanvas, WAVEFORM_PALETTES, type WaveformPaletteId } from './AudioWaveformCanvas';
import type { UserSettings, VoiceHistoryItem, VoiceHistorySource } from '../types';

interface VoiceStudioWorkspaceProps {
  settings: UserSettings;
  selectedProviderId: string;
  activeConversationId?: string | null;
  incognito?: boolean;
  onConversationSaved?: (id: string) => void;
  onRefreshData?: () => void;
  onUpdateSettings: (patch: Partial<UserSettings>) => Promise<void>;
  onToast: (msg: string, type?: 'ok' | 'err') => void;
  onNavigateTab?: (tab: 'voice' | 'voice-history') => void;
  onVoiceOutputSaved?: (item: VoiceHistoryItem) => void;
  voiceHistoryCount?: number;
}

export const VoiceStudioWorkspace: React.FC<VoiceStudioWorkspaceProps> = ({
  settings,
  selectedProviderId,
  activeConversationId = null,
  incognito = false,
  onConversationSaved,
  onRefreshData,
  onUpdateSettings,
  onToast,
  onNavigateTab,
  onVoiceOutputSaved,
  voiceHistoryCount = 0,
}) => {
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [voiceState, setVoiceState] = useState<'ready' | 'listening' | 'thinking' | 'speaking'>('ready');
  const [interimText, setInterimText] = useState('Tap start and speak in your chosen language.');
  const [liveActive, setLiveActive] = useState(false);
  const [liveModeChoice, setLiveModeChoice] = useState<'auto' | 'gemini-live' | 'turn'>('auto');
  const [activeLiveEngine, setActiveLiveEngine] = useState<'gemini-live' | 'turn'>('turn');
  const [voiceCaps, setVoiceCaps] = useState<{ geminiLive: boolean; cloudTts: boolean; cloudStt: boolean }>({
    geminiLive: false,
    cloudTts: false,
    cloudStt: false,
  });
  const [transcriptLog, setTranscriptLog] = useState<Array<{ who: 'You' | 'Beru'; text: string; interrupted?: boolean }>>([]);
  const [liveUserStream, setLiveUserStream] = useState('');
  const [liveAgentStream, setLiveAgentStream] = useState('');
  const [liveMicLevel, setLiveMicLevel] = useState(0);
  const [liveRttMs, setLiveRttMs] = useState<number | null>(null);
  const [ttsAnalyser, setTtsAnalyser] = useState<AnalyserNode | null>(null);
  const [ttsSampleText, setTtsSampleText] = useState('');
  const [waveformSensitivity, setWaveformSensitivity] = useState<number>(() => {
    try {
      const raw = Number(localStorage.getItem('beru_waveform_sensitivity'));
      return Number.isFinite(raw) && raw >= 0.5 && raw <= 3 ? raw : 1.4;
    } catch {
      return 1.4;
    }
  });
  const [waveformSmoothing, setWaveformSmoothing] = useState<number>(() => {
    try {
      const raw = Number(localStorage.getItem('beru_waveform_smoothing'));
      return Number.isFinite(raw) && raw >= 0 && raw <= 0.95 ? raw : 0.75;
    } catch {
      return 0.75;
    }
  });
  const [waveformPalette, setWaveformPalette] = useState<WaveformPaletteId>(() => {
    try {
      const raw = localStorage.getItem('beru_waveform_palette') as WaveformPaletteId | null;
      return raw === 'custom' || (raw && WAVEFORM_PALETTES.some((p) => p.id === raw))
        ? raw
        : 'indigo-emerald';
    } catch {
      return 'indigo-emerald';
    }
  });
  const [customWaveformStops, setCustomWaveformStops] = useState<[string, string, string]>(() => {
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

  const liveActiveRef = useRef(false);
  const stopSpeechRef = useRef<(() => void) | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const speechRecRef = useRef<{ stop: () => void; abort: () => void } | null>(null);
  const emptyRetriesRef = useRef(0);
  const speechAmplitudeRef = useRef(0);

  // Gemini Live WS refs
  const liveWsRef = useRef<WebSocket | null>(null);
  const pcmPlayerRef = useRef<PcmStreamPlayer | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const liveCaptureRef = useRef<PcmCaptureHandle | null>(null);
  const livePingTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const liveInputAccRef = useRef('');
  const liveInterimInputRef = useRef('');
  const liveOutputAccRef = useRef('');
  const liveAudioChunksRef = useRef<string[]>([]);
  const liveTurnEndedRef = useRef(false);
  const lastMicMeterRef = useRef(0);
  const activeConvIdRef = useRef<string | null>(activeConversationId);

  useEffect(() => {
    activeConvIdRef.current = activeConversationId;
  }, [activeConversationId]);

  useEffect(() => {
    const loadVoices = () => {
      if (window.speechSynthesis?.getVoices) {
        setVoices(window.speechSynthesis.getVoices());
      }
    };
    loadVoices();
    if (window.speechSynthesis) {
      window.speechSynthesis.onvoiceschanged = loadVoices;
    }

    apiFetch<{ geminiLive: boolean; cloudTts: boolean; cloudStt: boolean }>('/api/voice/status')
      .then((caps) => setVoiceCaps(caps))
      .catch(() => {});

    return () => {
      liveActiveRef.current = false;
      stopAllAudio();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const teardownGeminiLivePipeline = () => {
    if (livePingTimerRef.current) {
      clearInterval(livePingTimerRef.current);
      livePingTimerRef.current = null;
    }
    liveCaptureRef.current?.stop();
    liveCaptureRef.current = null;
    try {
      liveWsRef.current?.close();
    } catch {
      // ignore
    }
    liveWsRef.current = null;
    pcmPlayerRef.current?.close();
    pcmPlayerRef.current = null;
    micStreamRef.current?.getTracks().forEach((t) => t.stop());
    micStreamRef.current = null;
    setLiveMicLevel(0);
    setLiveRttMs(null);
    setLiveUserStream('');
    setLiveAgentStream('');
    setTtsAnalyser(null);
    speechAmplitudeRef.current = 0;
  };

  const stopAllAudio = () => {
    stopSpeechRef.current?.();
    stopSpeechRef.current = null;
    if (window.speechSynthesis) window.speechSynthesis.cancel();
    speechRecRef.current?.abort();
    speechRecRef.current = null;
    stopCapacitorSpeechRecognition();
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      try {
        recorderRef.current.stop();
      } catch {
        // ignore
      }
    }
    teardownGeminiLivePipeline();
    setTtsAnalyser(null);
    speechAmplitudeRef.current = 0;
    setActiveLiveEngine('turn');
    setVoiceState('ready');
  };

  const persistVoiceHistoryEntry = async (payload: {
    text: string;
    promptText?: string;
    source: VoiceHistorySource;
    engine: 'gemini-tts' | 'openai-tts' | 'gemini-live' | 'device';
    durationMs: number;
    mimeType: string;
    audioDataUrl: string;
    interrupted?: boolean;
  }) => {
    try {
      const res = await apiFetch<{ item: VoiceHistoryItem }>('/api/voice/history', {
        method: 'POST',
        body: JSON.stringify({
          text: payload.text,
          promptText: payload.promptText || '',
          source: payload.source,
          engine: payload.engine,
          voiceGender: settings.voiceGender,
          voiceLang: settings.voiceLang,
          voiceRate: settings.voiceRate,
          durationMs: payload.durationMs,
          mimeType: payload.mimeType,
          audioDataUrl: payload.audioDataUrl,
          interrupted: Boolean(payload.interrupted),
        }),
      });
      if (res?.item) {
        onVoiceOutputSaved?.(res.item);
      }
    } catch {
      // non-fatal if history save fails transiently
    }
  };

  const speakResponse = async (
    text: string,
    meta: { source: VoiceHistorySource; promptText?: string } = { source: 'preview' }
  ) => {
    const clean = text.replace(/```[\s\S]*?```/g, ' Code block omitted. ').trim().slice(0, 3000);
    if (!clean) return;
    setVoiceState('speaking');
    stopSpeechRef.current?.();
    stopSpeechRef.current = null;
    speechAmplitudeRef.current = 0;

    try {
      await speakTextUnified({
        text: clean,
        settings,
        preferCloud: voiceCaps.cloudTts,
        onAnalyserNode: (node) => {
          setTtsAnalyser(node);
        },
        onSpeechBoundary: (pulse) => {
          speechAmplitudeRef.current = pulse;
        },
        onStopHandle: (stopFn) => {
          stopSpeechRef.current = stopFn;
        },
        onVoiceResolved: (info) => {
          if (info.fallbackUsed && info.fallbackReason) {
            onToast(info.fallbackReason, 'err');
          }
        },
        onAudioCaptured: (captured: CapturedSpeechAudio) => {
          void persistVoiceHistoryEntry({
            text: clean,
            promptText: meta.promptText,
            source: meta.source,
            engine: captured.engine,
            durationMs: captured.durationMs,
            mimeType: captured.mimeType,
            audioDataUrl: captured.audioDataUrl,
          });
        },
      });
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'TTS failed.', 'err');
    } finally {
      stopSpeechRef.current = null;
      setTtsAnalyser(null);
      speechAmplitudeRef.current = 0;
      setVoiceState('ready');
      if (liveActiveRef.current && settings.voiceAutoListen) {
        setTimeout(() => {
          if (liveActiveRef.current) void startListeningTurn();
        }, 300);
      }
    }
  };

  const handleRecognizedText = async (transcript: string) => {
    const clean = transcript.trim();
    if (!clean) {
      emptyRetriesRef.current += 1;
      if (liveActiveRef.current && emptyRetriesRef.current <= 2) {
        setTimeout(() => void startListeningTurn(), 400);
      } else {
        if (liveActiveRef.current) {
          setInterimText('No speech detected — tap Start Live Conversation to speak again.');
          liveActiveRef.current = false;
          setLiveActive(false);
        }
        setVoiceState('ready');
      }
      return;
    }
    emptyRetriesRef.current = 0;
    setInterimText(clean);
    setTranscriptLog((prev) => [...prev, { who: 'You', text: clean }]);
    setVoiceState('thinking');
    try {
      const clientTurnId = `vt_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const res = await apiFetch<{ reply: string; conversationId?: string | null }>('/api/live/turn', {
        method: 'POST',
        body: JSON.stringify({
          prompt: clean,
          conversationId: incognito ? null : activeConvIdRef.current,
          clientTurnId,
          inputMode: 'voice',
          engine: 'turn',
          voiceGender: settings.voiceGender,
          voiceLang: settings.voiceLang,
          providerId: selectedProviderId,
          incognito: Boolean(incognito),
        }),
      });
      if (!incognito && res.conversationId) {
        activeConvIdRef.current = res.conversationId;
        onConversationSaved?.(res.conversationId);
        onRefreshData?.();
      }
      setTranscriptLog((prev) => [...prev, { who: 'Beru', text: res.reply }]);
      setInterimText(res.reply.slice(0, 180));
      await speakResponse(res.reply, { source: 'turn', promptText: clean });
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Voice turn failed.', 'err');
      liveActiveRef.current = false;
      setLiveActive(false);
      setVoiceState('ready');
    }
  };

  const startRecorderTurn = async () => {
    try {
      const stream = await requestAudioStream();
      const mimeType = pickBestRecorderMimeType();
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      const chunks: BlobPart[] = [];
      recorderRef.current = recorder;
      setVoiceState('listening');
      setInterimText(`Recording (${settings.voiceLang})…`);

      // RMS silence detection
      const AudioCtx =
        window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      let ctx: AudioContext | undefined;
      let raf = 0;
      if (AudioCtx) {
        try {
          ctx = new AudioCtx();
          const src = ctx.createMediaStreamSource(stream);
          const analyser = ctx.createAnalyser();
          analyser.fftSize = 1024;
          src.connect(analyser);
          const buf = new Uint8Array(analyser.fftSize);
          let sawSpeech = false;
          let quietSince = 0;
          const startedAt = performance.now();
          const tick = () => {
            if (recorder.state !== 'recording') return;
            analyser.getByteTimeDomainData(buf);
            let sum = 0;
            for (let i = 0; i < buf.length; i++) {
              const v = (buf[i] - 128) / 128;
              sum += v * v;
            }
            const rms = Math.sqrt(sum / buf.length);
            const now = performance.now();
            if (rms > 0.025) {
              sawSpeech = true;
              quietSince = 0;
            } else if (sawSpeech) {
              if (!quietSince) quietSince = now;
              if (now - quietSince > 1500) {
                recorder.stop();
                return;
              }
            } else if (now - startedAt > 12000) {
              recorder.stop();
              return;
            }
            raf = requestAnimationFrame(tick);
          };
          raf = requestAnimationFrame(tick);
        } catch {
          // RMS silence detection is best-effort
        }
      }

      const maxTimer = setTimeout(() => {
        if (recorder.state === 'recording') recorder.stop();
      }, 20000);

      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunks.push(ev.data);
      };
      recorder.onstop = async () => {
        clearTimeout(maxTimer);
        if (raf) cancelAnimationFrame(raf);
        stream.getTracks().forEach((t) => t.stop());
        ctx?.close().catch(() => {});
        const blob = new Blob(chunks, { type: recorder.mimeType || mimeType || 'audio/webm' });
        if (blob.size < 100 || !liveActiveRef.current) {
          if (liveActiveRef.current && blob.size < 100) {
            onToast('No audio captured. Hold mic closer and try again.', 'err');
            liveActiveRef.current = false;
            setLiveActive(false);
          }
          setVoiceState('ready');
          return;
        }
        setVoiceState('thinking');
        setInterimText('Transcribing audio…');
        try {
          const b64 = await new Promise<string>((resolve) => {
            const reader = new FileReader();
            reader.onload = () => {
              const s = String(reader.result || '');
              resolve(s.includes(',') ? s.slice(s.indexOf(',') + 1) : s);
            };
            reader.readAsDataURL(blob);
          });
          const data = await apiFetch<{ text: string }>('/api/voice/stt', {
            method: 'POST',
            body: JSON.stringify({ audioBase64: b64, mimeType: blob.type, language: settings.voiceLang }),
          });
          await handleRecognizedText(data.text || '');
        } catch (err) {
          onToast(err instanceof Error ? err.message : 'Transcription failed.', 'err');
          liveActiveRef.current = false;
          setLiveActive(false);
          setVoiceState('ready');
        }
      };
      recorder.start(250);
    } catch (err) {
      onToast(err instanceof Error ? err.message : formatMediaPermissionError(err, 'microphone'), 'err');
      liveActiveRef.current = false;
      setLiveActive(false);
      setVoiceState('ready');
    }
  };

  const startListeningTurn = async () => {
    if (!liveActiveRef.current) return;

    if (settings.sttEngine !== 'server' && isCapacitorSpeechAvailable()) {
      setVoiceState('listening');
      try {
        const text = await startCapacitorSpeechRecognition(settings.voiceLang, (partial) => setInterimText(partial));
        await handleRecognizedText(text);
        return;
      } catch (err) {
        if (settings.sttEngine === 'device') {
          onToast(err instanceof Error ? err.message : 'Capacitor speech failed.', 'err');
          liveActiveRef.current = false;
          setLiveActive(false);
          setVoiceState('ready');
          return;
        }
      }
    }

    const SpeechRec =
      (window as unknown as { SpeechRecognition?: new () => unknown; webkitSpeechRecognition?: new () => unknown })
        .SpeechRecognition ||
      (window as unknown as { webkitSpeechRecognition?: new () => unknown }).webkitSpeechRecognition;

    if (SpeechRec && settings.sttEngine !== 'server') {
      const rec = new SpeechRec() as {
        lang: string;
        interimResults: boolean;
        onstart: () => void;
        onresult: (ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
        onerror: (ev: { error: string }) => void;
        onend: () => void;
        start: () => void;
        stop: () => void;
        abort: () => void;
      };
      rec.lang = settings.voiceLang || 'en-US';
      rec.interimResults = true;
      let latest = '';
      let fallbackTriggered = false;

      rec.onstart = () => {
        setVoiceState('listening');
        setInterimText(`Listening (${rec.lang})…`);
      };
      rec.onresult = (ev) => {
        latest = Array.from(ev.results)
          .map((r) => r[0].transcript)
          .join(' ');
        setInterimText(latest);
      };
      rec.onerror = (ev) => {
        const errCode = ev.error || '';
        if (
          settings.sttEngine === 'auto' &&
          !latest.trim() &&
          (errCode === 'network' ||
            errCode === 'no-speech' ||
            errCode === 'audio-capture' ||
            errCode === 'service-not-allowed' ||
            errCode === 'aborted' ||
            errCode === 'language-not-supported')
        ) {
          fallbackTriggered = true;
          void startRecorderTurn();
          return;
        }
        if (errCode === 'not-allowed' || errCode === 'service-not-allowed') {
          onToast(formatMediaPermissionError({ name: 'NotAllowedError' }, 'microphone'), 'err');
        }
        liveActiveRef.current = false;
        setLiveActive(false);
        setVoiceState('ready');
      };
      rec.onend = () => {
        if (fallbackTriggered) return;
        if (liveActiveRef.current && latest.trim()) {
          void handleRecognizedText(latest);
        } else if (liveActiveRef.current) {
          emptyRetriesRef.current += 1;
          if (emptyRetriesRef.current <= 2) {
            setTimeout(() => void startListeningTurn(), 400);
          } else {
            setInterimText('No speech heard — tap Start Live Conversation again or switch STT to Server.');
            liveActiveRef.current = false;
            setLiveActive(false);
            setVoiceState('ready');
          }
        }
      };
      speechRecRef.current = rec;
      try {
        rec.start();
        return;
      } catch {
        // Fall back to MediaRecorder
      }
    }

    await startRecorderTurn();
  };

  const startGeminiLiveSession = async (): Promise<boolean> => {
    try {
      const player = new PcmStreamPlayer({
        onPlaybackChange: (playing) => {
          if (!liveActiveRef.current) return;
          setTtsAnalyser(playing ? pcmPlayerRef.current?.getAnalyserNode() ?? null : null);
          setVoiceState(playing ? 'speaking' : 'listening');
        },
      });
      player.warmUp();
      pcmPlayerRef.current = player;

      const stream = await requestAudioStream();
      if (!liveActiveRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        player.close();
        pcmPlayerRef.current = null;
        return false;
      }
      micStreamRef.current = stream;

      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const token = getInMemoryAuthToken();
      const qs = new URLSearchParams({
        gender: settings.voiceGender,
        lang: settings.voiceLang || 'en-US',
      });
      if (activeConvIdRef.current) qs.set('conversationId', activeConvIdRef.current);
      if (incognito) qs.set('incognito', '1');
      if (token) qs.set('token', token);
      const ws = new WebSocket(`${proto}//${window.location.host}/ws/live?${qs.toString()}`);
      liveWsRef.current = ws;
      liveInputAccRef.current = '';
      liveInterimInputRef.current = '';
      liveOutputAccRef.current = '';
      liveAudioChunksRef.current = [];
      liveTurnEndedRef.current = false;
      setLiveUserStream('');
      setLiveAgentStream('');
      setVoiceState('thinking');
      setInterimText('Connecting to Gemini Live audio stream…');

      const commitStudioTurn = (interrupted = false) => {
        const u = mergeLiveTranscript(liveInputAccRef.current, liveInterimInputRef.current).trim();
        const b = liveOutputAccRef.current.trim();
        const chunks = liveAudioChunksRef.current.splice(0);
        if (u || b) {
          setTranscriptLog((prev) => [
            ...prev,
            ...(u ? [{ who: 'You' as const, text: u }] : []),
            ...(b ? [{ who: 'Beru' as const, text: b, interrupted: interrupted || undefined }] : []),
          ]);
          if (!incognito) {
            const clientTurnId = `vt_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
            void apiFetch<{ conversationId?: string }>('/api/live/messages', {
              method: 'POST',
              body: JSON.stringify({
                conversationId: activeConvIdRef.current,
                clientTurnId,
                userText: u,
                assistantText: b,
                inputMode: 'voice',
                providerId: selectedProviderId,
                engine: 'gemini-live',
                voiceGender: settings.voiceGender,
                voiceLang: settings.voiceLang,
                interrupted,
              }),
            })
              .then((saved) => {
                if (saved?.conversationId) {
                  activeConvIdRef.current = saved.conversationId;
                  onConversationSaved?.(saved.conversationId);
                  onRefreshData?.();
                }
              })
              .catch(() => {});
          }
        }
        if (chunks.length > 0 || b) {
          const encoded = encodePcm24kChunksToWavDataUrl(chunks);
          if (encoded || b) {
            void persistVoiceHistoryEntry({
              text: b || 'Gemini Live audio response',
              promptText: u,
              source: 'gemini_live',
              engine: 'gemini-live',
              durationMs: encoded?.durationMs ?? Math.max(400, b.length * 60),
              mimeType: encoded?.mimeType || '',
              audioDataUrl: encoded?.dataUrl || '',
              interrupted,
            });
          }
        }
        liveInputAccRef.current = '';
        liveInterimInputRef.current = '';
        liveOutputAccRef.current = '';
        liveTurnEndedRef.current = false;
      };

      return await new Promise<boolean>((resolve) => {
        let settled = false;
        const failToTurn = () => {
          if (settled) return;
          settled = true;
          teardownGeminiLivePipeline();
          resolve(false);
        };

        const timeout = setTimeout(failToTurn, 7000);

        ws.onmessage = (ev) => {
          if (!liveActiveRef.current) return;
          try {
            const msg = JSON.parse(String(ev.data)) as {
              type?: string;
              data?: string;
              text?: string;
              ts?: number;
              error?: string;
              fallbackRecommended?: boolean;
            };
            if (msg.type === 'ready') {
              clearTimeout(timeout);
              if (!settled) {
                settled = true;
                resolve(true);
              }
              setActiveLiveEngine('gemini-live');
              setVoiceState('listening');
              setInterimText('Gemini Live connected · Speak naturally anytime');

              if (micStreamRef.current) {
                void startPcm16Capture(micStreamRef.current, {
                  isMuted: () => !liveActiveRef.current || ws.readyState !== WebSocket.OPEN,
                  onFrame: (pcmB64, rms) => {
                    if (!liveActiveRef.current || ws.readyState !== WebSocket.OPEN) return;
                    const now = performance.now();
                    if (now - lastMicMeterRef.current > 80) {
                      lastMicMeterRef.current = now;
                      setLiveMicLevel(rms);
                    }
                    try {
                      ws.send(JSON.stringify({ type: 'audio', data: pcmB64 }));
                    } catch {
                      // ignore
                    }
                  },
                }).then((handle) => {
                  if (!liveActiveRef.current) {
                    handle?.stop();
                    return;
                  }
                  liveCaptureRef.current = handle;
                });
              }

              try {
                ws.send(JSON.stringify({ type: 'ping', ts: performance.now() }));
              } catch {
                // ignore
              }
              livePingTimerRef.current = setInterval(() => {
                if (ws.readyState === WebSocket.OPEN) {
                  try {
                    ws.send(JSON.stringify({ type: 'ping', ts: performance.now() }));
                  } catch {
                    // ignore
                  }
                }
              }, 2500);
            } else if (msg.type === 'pong' && typeof msg.ts === 'number') {
              setLiveRttMs(Math.max(1, Math.round(performance.now() - msg.ts)));
            } else if (msg.type === 'audio' && msg.data) {
              setVoiceState('speaking');
              liveAudioChunksRef.current.push(msg.data);
              pcmPlayerRef.current?.enqueueBase64Pcm24k(msg.data);
              const liveNode = pcmPlayerRef.current?.getAnalyserNode() ?? null;
              if (liveNode) setTtsAnalyser(liveNode);
            } else if (msg.type === 'interim_input_transcript' && msg.text) {
              if (liveTurnEndedRef.current && (liveInputAccRef.current || liveOutputAccRef.current || liveAudioChunksRef.current.length > 0)) {
                commitStudioTurn(false);
                setLiveAgentStream('');
              }
              liveInterimInputRef.current = msg.text;
              const combined = mergeLiveTranscript(liveInputAccRef.current, liveInterimInputRef.current);
              setLiveUserStream(combined);
              setInterimText(combined);
            } else if (msg.type === 'input_transcript') {
              if (liveTurnEndedRef.current && (liveInputAccRef.current || liveOutputAccRef.current || liveAudioChunksRef.current.length > 0)) {
                commitStudioTurn(false);
                setLiveAgentStream('');
              }
              if (msg.text) {
                liveInputAccRef.current = appendLiveTranscriptChunk(liveInputAccRef.current, msg.text);
                liveInterimInputRef.current = '';
              }
              const combined = mergeLiveTranscript(liveInputAccRef.current, liveInterimInputRef.current);
              setLiveUserStream(combined);
              setInterimText(combined);
            } else if ((msg.type === 'output_transcript' || msg.type === 'text') && msg.text) {
              liveTurnEndedRef.current = false;
              liveOutputAccRef.current = appendLiveTranscriptChunk(liveOutputAccRef.current, msg.text);
              setLiveAgentStream(liveOutputAccRef.current);
              setInterimText(liveOutputAccRef.current);
            } else if (msg.type === 'interrupted') {
              pcmPlayerRef.current?.interrupt();
              if (liveInputAccRef.current || liveOutputAccRef.current || liveAudioChunksRef.current.length > 0) {
                commitStudioTurn(true);
                setLiveUserStream('');
                setLiveAgentStream('');
              }
              setVoiceState('listening');
            } else if (msg.type === 'turn_complete') {
              liveTurnEndedRef.current = true;
              if (liveOutputAccRef.current || liveAudioChunksRef.current.length > 0) {
                commitStudioTurn(false);
              }
              if (!pcmPlayerRef.current?.isPlaying()) {
                setVoiceState('listening');
              }
            } else if (msg.type === 'error') {
              if (msg.error) {
                onToast(msg.error, 'err');
              }
              if (!settled || msg.fallbackRecommended) {
                clearTimeout(timeout);
                failToTurn();
              }
            }
          } catch {
            // ignore malformed frames
          }
        };

        ws.onerror = () => {
          clearTimeout(timeout);
          failToTurn();
        };
        ws.onclose = () => {
          clearTimeout(timeout);
          if (liveOutputAccRef.current || liveAudioChunksRef.current.length > 0) {
            commitStudioTurn(false);
          }
          if (livePingTimerRef.current) {
            clearInterval(livePingTimerRef.current);
            livePingTimerRef.current = null;
          }
          if (!settled) {
            failToTurn();
          } else if (liveActiveRef.current) {
            liveActiveRef.current = false;
            setLiveActive(false);
            setActiveLiveEngine('turn');
            setVoiceState('ready');
          }
        };
      });
    } catch (err) {
      onToast(err instanceof Error ? err.message : formatMediaPermissionError(err, 'microphone'), 'err');
      return false;
    }
  };

  const toggleLiveVoice = async () => {
    unlockAudioPlayback();
    const next = !liveActive;
    liveActiveRef.current = next;
    setLiveActive(next);
    emptyRetriesRef.current = 0;

    if (!next) {
      stopAllAudio();
      return;
    }

    let caps = voiceCaps;
    if (liveModeChoice === 'auto' && !caps.geminiLive) {
      try {
        caps = await apiFetch<{ geminiLive: boolean; cloudTts: boolean; cloudStt: boolean }>('/api/voice/status');
        setVoiceCaps(caps);
      } catch {
        // non-fatal
      }
    }

    const wantGeminiLive =
      liveModeChoice === 'gemini-live' || (liveModeChoice === 'auto' && caps.geminiLive);

    if (wantGeminiLive) {
      const ok = await startGeminiLiveSession();
      if (ok || !liveActiveRef.current) return;
      if (liveModeChoice === 'gemini-live') {
        onToast('Gemini Live audio stream unavailable; switching to turn-based voice.', 'err');
      }
    }

    setActiveLiveEngine('turn');
    await startListeningTurn();
  };

  const handleInterrupt = () => {
    unlockAudioPlayback();
    if (activeLiveEngine === 'gemini-live') {
      pcmPlayerRef.current?.interrupt();
      setVoiceState('listening');
      return;
    }
    stopAllAudio();
    if (liveActiveRef.current) {
      setTimeout(() => void startListeningTurn(), 250);
    }
  };

  return (
    <div className="h-full overflow-y-auto px-6 py-6">
      <div className="mx-auto max-w-5xl space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-2xl font-bold text-slate-900 dark:text-white">
              Voice Studio & Live Conversation
            </h2>
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
              Real-time Gemini Live audio streaming, device speech, OpenAI Whisper/TTS, and server transcription.
            </p>
          </div>
          {onNavigateTab && (
            <div
              role="tablist"
              aria-label="Voice workspace views"
              className="inline-flex rounded-xl border border-slate-200 bg-slate-100 p-1 dark:border-slate-800 dark:bg-[#121620]"
            >
              <button
                type="button"
                role="tab"
                aria-selected={true}
                onClick={() => onNavigateTab('voice')}
                className="rounded-lg bg-white px-3.5 py-1.5 text-xs font-semibold text-slate-900 shadow-sm dark:bg-slate-800 dark:text-white whitespace-nowrap"
              >
                Voice Studio
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={false}
                onClick={() => onNavigateTab('voice-history')}
                className="inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white whitespace-nowrap"
              >
                <span>Voice History</span>
                {voiceHistoryCount > 0 && (
                  <span className="rounded-md bg-slate-200/80 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-slate-700 dark:bg-slate-700 dark:text-slate-200">
                    {voiceHistoryCount}
                  </span>
                )}
              </button>
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#121620]">
            <div>
              <label className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-slate-300">
                Conversation Engine
              </label>
              <select
                value={liveModeChoice}
                onChange={(e) => setLiveModeChoice(e.target.value as 'auto' | 'gemini-live' | 'turn')}
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
              >
                <option value="auto">
                  {voiceCaps.geminiLive ? 'Auto (Gemini Live Streaming)' : 'Auto (Turn-Based Voice)'}
                </option>
                <option value="gemini-live">Gemini Live (Real-Time Audio Stream)</option>
                <option value="turn">Turn-Based Voice (Any Selected Model / OpenAI)</option>
              </select>
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-slate-300">
                Voice Gender
              </label>
              <div className="grid grid-cols-2 rounded-lg bg-slate-100 p-1 dark:bg-slate-900">
                {(['female', 'male'] as const).map((g) => (
                  <button
                    key={g}
                    type="button"
                    onClick={() => onUpdateSettings({ voiceGender: g })}
                    className={`rounded-md py-2 text-xs font-medium capitalize transition-colors ${
                      settings.voiceGender === g
                        ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-800 dark:text-white'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    {g}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-slate-300">
                Voice & Speech Language
              </label>
              <select
                value={settings.voiceLang}
                onChange={(e) => onUpdateSettings({ voiceLang: e.target.value })}
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
              >
                {VOICE_LANGUAGES.map((l) => (
                  <option key={l.code} value={l.code}>
                    {l.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-slate-300">
                  TTS Engine
                </label>
                <select
                  value={settings.ttsEngine}
                  onChange={(e) => onUpdateSettings({ ttsEngine: e.target.value as UserSettings['ttsEngine'] })}
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                >
                  <option value="auto">Auto (Device / Cloud)</option>
                  <option value="device">Device Web Speech</option>
                  <option value="cloud">Cloud TTS (Gemini / OpenAI)</option>
                </select>
              </div>
              <div>
                <label className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-slate-300">
                  STT Engine
                </label>
                <select
                  value={settings.sttEngine}
                  onChange={(e) => onUpdateSettings({ sttEngine: e.target.value as UserSettings['sttEngine'] })}
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                >
                  <option value="auto">Auto (Device / Server)</option>
                  <option value="device">Device Recognizer</option>
                  <option value="server">Server Transcription</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-xs text-slate-600 dark:text-slate-300">
                  Speed ({settings.voiceRate.toFixed(1)}x)
                </label>
                <input
                  type="range"
                  min={0.6}
                  max={1.6}
                  step={0.1}
                  value={settings.voiceRate}
                  onChange={(e) => onUpdateSettings({ voiceRate: Number(e.target.value) })}
                  className="w-full"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-slate-600 dark:text-slate-300">
                  Pitch ({settings.voicePitch.toFixed(2)})
                </label>
                <input
                  type="range"
                  min={0.6}
                  max={1.5}
                  step={0.05}
                  value={settings.voicePitch}
                  onChange={(e) => onUpdateSettings({ voicePitch: Number(e.target.value) })}
                  className="w-full"
                />
              </div>
            </div>

            <label className="flex items-center justify-between text-xs text-slate-700 dark:text-slate-300">
              <span>Speak chat replies automatically</span>
              <input
                type="checkbox"
                checked={settings.autoSpeakReplies}
                onChange={(e) => onUpdateSettings({ autoSpeakReplies: e.target.checked })}
              />
            </label>

            <div className="space-y-2">
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">
                Synthesis Preview Phrase
              </label>
              <input
                type="text"
                value={ttsSampleText}
                onChange={(e) => setTtsSampleText(e.target.value)}
                placeholder={`Hello, I am Beru speaking in ${settings.voiceGender} voice.`}
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
              />
              <button
                type="button"
                onClick={() => {
                  unlockAudioPlayback();
                  const phrase =
                    ttsSampleText.trim() ||
                    `Hello, I am Beru speaking in ${settings.voiceGender} voice. How can I help you today?`;
                  void speakResponse(phrase, { source: 'preview' });
                }}
                className="inline-flex min-h-[40px] w-full items-center justify-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap"
              >
                <Volume2 className="h-4 w-4 shrink-0" />
                Test Voice Output
              </button>
            </div>
          </div>

          <div className="flex flex-col items-center justify-between gap-5 rounded-2xl border border-slate-200 bg-white p-6 text-center dark:border-slate-800 dark:bg-[#121620]">
            <div className="mt-2 flex flex-col items-center">
              <div
                style={{
                  transform:
                    voiceState === 'listening' && activeLiveEngine === 'gemini-live'
                      ? `scale(${1 + liveMicLevel * 0.16})`
                      : undefined,
                }}
                className={`flex h-24 w-24 items-center justify-center rounded-full border-2 transition-transform ${
                  voiceState === 'listening'
                    ? 'scale-105 border-indigo-500 bg-indigo-500/15'
                    : voiceState === 'speaking'
                      ? 'scale-105 border-emerald-500 bg-emerald-500/15'
                      : 'border-slate-300 bg-slate-100 dark:border-slate-700 dark:bg-slate-900'
                }`}
              >
                <Mic className="h-8 w-8 text-slate-800 dark:text-slate-100" />
              </div>
              <div className="mt-3 font-display text-lg font-semibold capitalize text-slate-900 dark:text-white">
                {voiceState}
              </div>
              {liveActive && (
                <div className="mt-0.5 font-mono text-[11px] tabular-nums text-indigo-500 dark:text-indigo-400">
                  {activeLiveEngine === 'gemini-live' ? 'Gemini Live Bi-Di Stream' : 'Turn-Based Pipeline'}
                  {liveRttMs !== null ? ` · ${liveRttMs}ms` : ''}
                </div>
              )}
              <p className="mt-1 max-w-xs text-xs text-slate-500 dark:text-slate-400">{interimText}</p>
            </div>

            <div className="w-full space-y-3">
              <AudioWaveformCanvas
                analyser={ttsAnalyser}
                isActive={voiceState === 'speaking'}
                voiceState={voiceState}
                sensitivity={waveformSensitivity}
                smoothing={waveformSmoothing}
                palette={waveformPalette}
                customStops={customWaveformStops}
                fallbackAmplitudeRef={speechAmplitudeRef}
                sourceLabel={
                  ttsAnalyser
                    ? activeLiveEngine === 'gemini-live'
                      ? 'Gemini Live Audio'
                      : 'Web Audio Analyser'
                    : voiceState === 'speaking'
                      ? 'Device Speech'
                      : undefined
                }
              />

              <div className="grid grid-cols-1 gap-3 text-left sm:grid-cols-2">
                <div>
                  <div className="mb-1 flex items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-300">
                    <label htmlFor="waveform-sensitivity" className="whitespace-nowrap">
                      Sensitivity
                    </label>
                    <span className="font-mono tabular-nums text-[11px] text-slate-500 dark:text-slate-400">
                      {waveformSensitivity.toFixed(1)}x
                    </span>
                  </div>
                  <input
                    id="waveform-sensitivity"
                    type="range"
                    min={0.5}
                    max={3.0}
                    step={0.1}
                    value={waveformSensitivity}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      setWaveformSensitivity(val);
                      try {
                        localStorage.setItem('beru_waveform_sensitivity', String(val));
                      } catch {
                        // ignore
                      }
                    }}
                    className="h-6 w-full cursor-pointer accent-indigo-600 dark:accent-indigo-400"
                  />
                </div>

                <div>
                  <div className="mb-1 flex items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-300">
                    <label htmlFor="waveform-smoothing" className="whitespace-nowrap">
                      Smoothing
                    </label>
                    <span className="font-mono tabular-nums text-[11px] text-slate-500 dark:text-slate-400">
                      {waveformSmoothing.toFixed(2)}
                    </span>
                  </div>
                  <input
                    id="waveform-smoothing"
                    type="range"
                    min={0}
                    max={0.95}
                    step={0.05}
                    value={waveformSmoothing}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      setWaveformSmoothing(val);
                      try {
                        localStorage.setItem('beru_waveform_smoothing', String(val));
                      } catch {
                        // ignore
                      }
                    }}
                    className="h-6 w-full cursor-pointer accent-indigo-600 dark:accent-indigo-400"
                  />
                </div>
              </div>

              <div className="text-left">
                <div className="mb-1.5 flex items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-300">
                  <span id="waveform-palette-label" className="whitespace-nowrap">
                    Waveform Palette
                  </span>
                  <span className="text-[11px] text-slate-500 dark:text-slate-400">
                    {waveformPalette === 'custom'
                      ? 'Custom Gradient'
                      : WAVEFORM_PALETTES.find((p) => p.id === waveformPalette)?.label}
                  </span>
                </div>
                <div
                  role="radiogroup"
                  aria-labelledby="waveform-palette-label"
                  className="grid grid-cols-6 gap-1.5"
                >
                  {WAVEFORM_PALETTES.map((pal) => {
                    const selected = waveformPalette === pal.id;
                    return (
                      <button
                        key={pal.id}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        aria-label={pal.label}
                        title={pal.label}
                        onClick={() => {
                          setWaveformPalette(pal.id);
                          try {
                            localStorage.setItem('beru_waveform_palette', pal.id);
                          } catch {
                            // ignore
                          }
                        }}
                        className={`flex h-10 items-center justify-center rounded-lg border px-1.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
                          selected
                            ? 'border-indigo-500 bg-indigo-50/70 dark:border-indigo-400 dark:bg-indigo-500/15'
                            : 'border-slate-200 bg-slate-50 hover:border-slate-300 dark:border-white/10 dark:bg-slate-900/70 dark:hover:border-white/25'
                        }`}
                      >
                        <span
                          aria-hidden="true"
                          className="h-2.5 w-full rounded-full"
                          style={{
                            background: `linear-gradient(90deg, ${pal.darkStops[0]} 0%, ${pal.darkStops[1]} 50%, ${pal.darkStops[2]} 100%)`,
                          }}
                        />
                      </button>
                    );
                  })}

                  <button
                    type="button"
                    role="radio"
                    aria-checked={waveformPalette === 'custom'}
                    aria-label="Custom Gradient"
                    title="Custom Gradient"
                    onClick={() => {
                      setWaveformPalette('custom');
                      try {
                        localStorage.setItem('beru_waveform_palette', 'custom');
                      } catch {
                        // ignore
                      }
                    }}
                    className={`flex h-10 items-center justify-center rounded-lg border px-1.5 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 whitespace-nowrap ${
                      waveformPalette === 'custom'
                        ? 'border-indigo-500 bg-indigo-50/70 text-indigo-700 dark:border-indigo-400 dark:bg-indigo-500/15 dark:text-indigo-200'
                        : 'border-slate-200 bg-slate-50 text-slate-600 hover:border-slate-300 dark:border-white/10 dark:bg-slate-900/70 dark:text-slate-300 dark:hover:border-white/25'
                    }`}
                  >
                    Custom
                  </button>
                </div>

                {waveformPalette === 'custom' && (
                  <div className="mt-2 grid grid-cols-3 gap-2">
                    {(['Start', 'Mid', 'End'] as const).map((stopLabel, idx) => (
                      <label
                        key={stopLabel}
                        className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[11px] text-slate-600 dark:border-white/10 dark:bg-slate-900/70 dark:text-slate-300"
                      >
                        <span>{stopLabel}</span>
                        <input
                          type="color"
                          aria-label={`Custom waveform ${stopLabel.toLowerCase()} color`}
                          value={customWaveformStops[idx]}
                          onChange={(e) => {
                            const next: [string, string, string] = [...customWaveformStops] as [
                              string,
                              string,
                              string,
                            ];
                            next[idx] = e.target.value;
                            setCustomWaveformStops(next);
                            try {
                              localStorage.setItem('beru_waveform_custom_stops', JSON.stringify(next));
                            } catch {
                              // ignore
                            }
                          }}
                          className="h-5 w-7 cursor-pointer rounded border-0 bg-transparent p-0"
                        />
                      </label>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <div className="flex w-full gap-2">
              <button
                type="button"
                onClick={() => void toggleLiveVoice()}
                className={`inline-flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-medium text-white whitespace-nowrap ${
                  liveActive ? 'bg-slate-700 hover:bg-slate-600' : 'bg-indigo-600 hover:bg-indigo-500'
                }`}
              >
                <Mic className="h-4 w-4 shrink-0" />
                {liveActive ? 'Stop Live Conversation' : 'Start Live Conversation'}
              </button>
              <button
                type="button"
                onClick={handleInterrupt}
                title="Stop / Interrupt speaking"
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-rose-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-rose-500 whitespace-nowrap shrink-0"
              >
                <Square className="h-4 w-4 shrink-0" />
                Interrupt
              </button>
            </div>
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#121620]">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
              Simultaneous Live Transcript
            </h3>
            <button
              type="button"
              onClick={() => {
                setTranscriptLog([]);
                setLiveUserStream('');
                setLiveAgentStream('');
              }}
              className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-900 dark:hover:text-white"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Clear
            </button>
          </div>

          {(liveActive || liveUserStream || liveAgentStream) && (
            <div className="mb-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/5 px-3 py-2.5">
                <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-emerald-600 dark:text-emerald-300">
                  You · Live Speech
                </div>
                <p className="text-xs text-slate-700 dark:text-slate-200">
                  {liveUserStream || (voiceState === 'listening' ? 'Listening…' : 'Idle')}
                </p>
              </div>
              <div className="rounded-xl border border-indigo-500/25 bg-indigo-500/5 px-3 py-2.5">
                <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-indigo-600 dark:text-indigo-300">
                  Beru · Live Stream
                </div>
                <p className="text-xs text-slate-700 dark:text-slate-200">
                  {liveAgentStream || (voiceState === 'speaking' ? 'Speaking…' : 'Ready')}
                </p>
              </div>
            </div>
          )}

          {transcriptLog.length === 0 ? (
            <p className="text-xs text-slate-500 dark:text-slate-400">No completed voice turns yet.</p>
          ) : (
            <div className="max-h-60 space-y-2 overflow-y-auto text-sm">
              {transcriptLog.map((item, idx) => (
                <div key={idx}>
                  <span className="font-semibold text-slate-900 dark:text-white">{item.who}: </span>
                  <span className="text-slate-700 dark:text-slate-300">{item.text}</span>
                  {item.interrupted && (
                    <span className="ml-1.5 rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-medium text-amber-500">
                      interrupted
                    </span>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
