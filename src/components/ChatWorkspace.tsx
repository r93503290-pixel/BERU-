import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  Check,
  Copy,
  Flame,
  Image as ImageIcon,
  Mic,
  Pencil,
  RotateCcw,
  ShieldAlert,
  VenetianMask,
  Volume2,
  X,
} from 'lucide-react';
import { apiFetch, getInMemoryAuthToken, streamSse } from '../utils/api';
import {
  createSmoothScrollFollower,
  getDistanceFromBottom,
  isNearBottom,
  type SmoothScrollFollower,
} from '../utils/smoothScroll';
import {
  captureAccessibilityScreen,
  executeDeviceActionOnAndroid,
  isNativeAccessibilityAvailable,
} from '../utils/androidBridge';
import { ariseWakeWordService, type AriseTriggerDetail } from '../utils/ariseWakeWord';
import {
  formatMediaPermissionError,
  requestAudioStream,
  requestVideoStream,
} from '../utils/mediaPermissions';
import {
  appendLiveTranscriptChunk,
  mergeLiveTranscript,
  PcmStreamPlayer,
  pickBestRecorderMimeType,
  startPcm16Capture,
  unlockAudioPlayback,
  type PcmCaptureHandle,
} from '../utils/voiceAudio';
import type {
  ChatAttachment,
  ChatMessage,
  Citation,
  ProviderItem,
  ThinkStep,
  UserSettings,
  VoiceCapabilitiesResponse,
  WorkspaceView,
} from '../types';
import { AccessibilityInspectorModal } from './AccessibilityInspectorModal';
import { MarkdownView } from './MarkdownView';
import { ThinkingProgress, FuturisticLoader } from './ThinkingProgress';
import { SourceTable } from './SourceTable';
import {
  HomeHero,
  LiveMode,
  PlusSheet,
  PromptBar,
  sheetIcon,
  type LiveConversationTurn,
  type LiveTurnSyncStatus,
  type SheetItem,
} from './GeminiShell';

interface AgentStep {
  step: number;
  kind: 'thought' | 'tool_call' | 'tool_result' | 'tool_error' | 'routing' | 'failover';
  text?: string;
  tool?: string;
  args?: Record<string, unknown>;
  output?: string;
  error?: string;
  durationMs?: number;
  timestamp?: string;
}

interface PendingApproval {
  approvalId: string;
  tool: string;
  args: Record<string, unknown>;
  reason: string;
}

interface CompareResult {
  left: {
    ok: boolean;
    reply?: string;
    providerName?: string;
    model?: string;
    latencyMs: number;
    tokensOut?: number;
    error?: string;
  };
  right: {
    ok: boolean;
    reply?: string;
    providerName?: string;
    model?: string;
    latencyMs: number;
    tokensOut?: number;
    error?: string;
  };
}

interface ChatWorkspaceProps {
  providers: ProviderItem[];
  selectedProviderId: string;
  selectedModel: string;
  agenticMode: boolean;
  onToggleAgenticMode: (next: boolean) => void;
  subMode: 'chat' | 'agent' | 'compare';
  onChangeSubMode: (mode: 'chat' | 'agent' | 'compare') => void;
  openInspectorSignal?: number;
  onSelectProviderAndModel: (providerId: string, model: string) => void;
  selectedFolderId: string | null;
  activeFolderName: string | null;
  activeConversationId: string | null;
  activeConversationTitle: string;
  messages: ChatMessage[];
  setMessages: React.Dispatch<React.SetStateAction<ChatMessage[]>>;
  incognito: boolean;
  uncensored: boolean;
  settings: UserSettings;
  onUpdateSettings?: (patch: Partial<UserSettings>) => Promise<void>;
  currentView: WorkspaceView;
  onConversationSaved: (id: string) => void;
  onRefreshData: () => void;
  onClearIncognito: () => void;
  onOpenInCodeStudio: (code: string, lang: string) => void;
  onAppAction: (act: { action: string; payload: Record<string, unknown> }) => void;
  onSpeakText: (text: string) => void;
  onToast: (msg: string, type?: 'ok' | 'err') => void;
  userName?: string;
  notificationsOpen?: boolean;
}

export const ChatWorkspace: React.FC<ChatWorkspaceProps> = ({
  providers,
  selectedProviderId,
  selectedModel,
  agenticMode,
  subMode,
  onChangeSubMode,
  openInspectorSignal,
  notificationsOpen,
  selectedFolderId,
  activeFolderName,
  activeConversationId,
  messages,
  setMessages,
  incognito,
  uncensored,
  settings,
  onUpdateSettings,
  currentView,
  onConversationSaved,
  onRefreshData,
  onClearIncognito,
  onOpenInCodeStudio,
  onAppAction,
  onSpeakText,
  onToast,
  userName,
}) => {
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');

  // Compare state
  const [compareProviderA, setCompareProviderA] = useState('auto');
  const [compareProviderB, setCompareProviderB] = useState('auto');
  const [compareResult, setCompareResult] = useState<CompareResult | null>(null);

  // Primary agent tool-loop state
  const [agentSteps, setAgentSteps] = useState<AgentStep[]>([]);
  const [agentAnswer, setAgentAnswer] = useState('');
  const [pendingApproval, setPendingApproval] = useState<PendingApproval | null>(null);

  // Camera capture modal
  const [cameraOpen, setCameraOpen] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const cameraStreamRef = useRef<MediaStream | null>(null);

  // Dictation
  const [dictating, setDictating] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [plusOpen, setPlusOpen] = useState(false);
  const [livePlusOpen, setLivePlusOpen] = useState(false);

  // Real-time Gemini Live WS + WebRTC + Screen Share Live Mode state
  const [liveOpen, setLiveOpen] = useState(false);
  const [liveEngine, setLiveEngine] = useState<'gemini-live' | 'turn'>('turn');
  const [liveMuted, setLiveMuted] = useState(false);
  const [liveVideo, setLiveVideo] = useState(false);
  const [liveScreen, setLiveScreen] = useState(false);
  const [liveFacing, setLiveFacing] = useState<'user' | 'environment'>('user');
  const [liveSpeaker, setLiveSpeaker] = useState(true);
  const [liveAutoWatch, setLiveAutoWatch] = useState(false);
  const [liveBusy, setLiveBusy] = useState(false);
  const [liveSpeaking, setLiveSpeaking] = useState(false);
  const [liveTranscript, setLiveTranscript] = useState('');
  const [liveReply, setLiveReply] = useState('');
  const [liveTurns, setLiveTurns] = useState<LiveConversationTurn[]>([]);
  const [liveInterrupted, setLiveInterrupted] = useState(false);
  const [liveMicLevel, setLiveMicLevel] = useState(0);
  const [liveOutputLevel, setLiveOutputLevel] = useState(0);
  const [livePermissionError, setLivePermissionError] = useState('');
  const [liveMediaNonce, setLiveMediaNonce] = useState(0);
  const [rtcState, setRtcState] = useState('disconnected');
  const [rtcRttMs, setRtcRttMs] = useState<number | null>(null);
  const [liveSyncStatus, setLiveSyncStatus] = useState<LiveTurnSyncStatus>('idle');
  const [liveSavedTurnCount, setLiveSavedTurnCount] = useState(0);
  const [voiceCaps, setVoiceCaps] = useState<VoiceCapabilitiesResponse | null>(null);
  const [liveResolvedVoiceLabel, setLiveResolvedVoiceLabel] = useState('');

  const liveVideoRef = useRef<HTMLVideoElement | null>(null);
  const liveCameraStreamRef = useRef<MediaStream | null>(null);
  const liveScreenStreamRef = useRef<MediaStream | null>(null);
  const liveAudioStreamRef = useRef<MediaStream | null>(null);
  const liveHistoryRef = useRef<Array<{ role: 'user' | 'assistant'; content: string }>>([]);
  const liveWsRef = useRef<WebSocket | null>(null);
  const pcmPlayerRef = useRef<PcmStreamPlayer | null>(null);
  const liveCaptureRef = useRef<PcmCaptureHandle | null>(null);
  const liveInputAccRef = useRef('');
  const liveInterimInputRef = useRef('');
  const liveOutputAccRef = useRef('');
  const liveTurnEndedRef = useRef(false);
  const liveLastMicMeterRef = useRef(0);
  const activeLiveConvIdRef = useRef<string | null>(activeConversationId);
  const liveTurnIdRef = useRef('');
  const liveTurnInputModeRef = useRef<'voice' | 'text'>('voice');
  const persistLiveTurnRef = useRef<(opts: {
    clientTurnId: string;
    userText: string;
    assistantText: string;
    inputMode: 'voice' | 'text';
    engine: string;
    interrupted?: boolean;
    voiceLabel?: string;
    liveTurnUiId: string;
  }) => Promise<void>>(async () => {});

  const liveOpenRef = useRef(liveOpen);
  liveOpenRef.current = liveOpen;
  const liveMutedRef = useRef(liveMuted);
  liveMutedRef.current = liveMuted;
  const liveSpeakerRef = useRef(liveSpeaker);
  liveSpeakerRef.current = liveSpeaker;
  const dictatingRef = useRef(dictating);
  dictatingRef.current = dictating;
  const inputRef = useRef(input);
  inputRef.current = input;
  const dictationBaseInputRef = useRef('');
  const latestDictationTextRef = useRef('');
  const pendingAutoSendRef = useRef(false);

  const photoInputRef = useRef<HTMLInputElement>(null);
  const mediaRecRef = useRef<MediaRecorder | null>(null);
  const speechRecRef = useRef<{ stop: () => void; abort: () => void } | null>(null);
  const sendPromptTextRef = useRef<(text: string) => void>(() => {});
  const sendLiveTurnRef = useRef<(prompt: string, includeVisualFrame?: boolean) => Promise<void>>(async () => {});
  const toggleDictationRef = useRef<(forceAutoSend?: boolean) => Promise<void>>(async () => {});

  const abortRef = useRef<AbortController | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const scrollContentRef = useRef<HTMLDivElement>(null);
  const scrollRafRef = useRef<number>(0);
  const smoothFollowerRef = useRef<SmoothScrollFollower | null>(null);
  const stickToBottomRef = useRef<boolean>(true);
  const lastScrollTopRef = useRef<number>(0);
  const touchStartYRef = useRef<number | null>(null);
  const prevConversationIdRef = useRef<string | null>(activeConversationId);
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);
  const [optimisticAutoScroll, setOptimisticAutoScroll] = useState<boolean | null>(null);
  const scrollEndRef = useRef<HTMLDivElement>(null);

  const rtcPc1Ref = useRef<RTCPeerConnection | null>(null);
  const rtcPc2Ref = useRef<RTCPeerConnection | null>(null);

  useEffect(() => {
    activeLiveConvIdRef.current = activeConversationId;
  }, [activeConversationId]);

  useEffect(() => {
    let cancelled = false;
    apiFetch<VoiceCapabilitiesResponse>('/api/voice/status')
      .then((caps) => {
        if (!cancelled) setVoiceCaps(caps);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [liveOpen, settings.voiceGender, settings.voiceLang]);

  useEffect(() => {
    setOptimisticAutoScroll(null);
  }, [settings.autoScroll]);

  useEffect(() => {
    const lang = settings.voiceLang || 'en-US';
    ariseWakeWordService.setPaused('chat_live', liveOpen, lang);
    ariseWakeWordService.setPaused('chat_dictation', dictating, lang);
  }, [liveOpen, dictating, settings.voiceLang]);

  useEffect(() => {
    return () => {
      const lang = settings.voiceLang || 'en-US';
      ariseWakeWordService.setPaused('chat_live', false, lang);
      ariseWakeWordService.setPaused('chat_dictation', false, lang);
    };
  }, [settings.voiceLang]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onAriseTriggered = (ev: Event) => {
      const customEv = ev as CustomEvent<AriseTriggerDetail>;
      const command = customEv.detail?.command?.trim() || '';
      if (command) {
        setInput(command);
        onToast(`Arise triggered: "${command}"`);
        sendPromptTextRef.current(command);
      } else {
        onToast('Arise wake word detected — listening for your command.');
        if (!liveOpenRef.current && !dictatingRef.current) {
          ariseWakeWordService.setPaused('chat_dictation', true, settings.voiceLang || 'en-US');
          void toggleDictationRef.current(true);
        }
      }
    };
    window.addEventListener('beru-arise-triggered', onAriseTriggered);
    return () => window.removeEventListener('beru-arise-triggered', onAriseTriggered);
  }, [onToast, settings.voiceLang]);

  const autoScrollEnabled = optimisticAutoScroll ?? (settings.autoScroll !== false);

  const getSmoothFollower = useCallback(() => {
    if (!smoothFollowerRef.current) {
      smoothFollowerRef.current = createSmoothScrollFollower(() => scrollContainerRef.current);
    }
    return smoothFollowerRef.current;
  }, []);

  useEffect(() => {
    return () => {
      smoothFollowerRef.current?.cancel();
    };
  }, []);

  const handleToggleAutoScroll = useCallback(async () => {
    const next = !autoScrollEnabled;
    setOptimisticAutoScroll(next);
    if (!onUpdateSettings) return;
    try {
      await onUpdateSettings({ autoScroll: next });
    } catch (err) {
      setOptimisticAutoScroll(null);
      onToast(err instanceof Error ? err.message : 'Could not update auto-scroll setting.', 'err');
    }
  }, [autoScrollEnabled, onToast, onUpdateSettings]);

  const syncScrollProgress = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const maxScroll = el.scrollHeight - el.clientHeight;
    if (maxScroll <= 8) {
      setShowScrollToBottom((prev) => (prev ? false : prev));
      return;
    }
    const distFromBottom = getDistanceFromBottom(el.scrollTop, el.clientHeight, el.scrollHeight);
    setShowScrollToBottom((prev) => {
      const next = distFromBottom > 120;
      return prev === next ? prev : next;
    });
  }, []);

  const followIfPinned = useCallback(
    (speed = 13) => {
      if (!autoScrollEnabled || !stickToBottomRef.current) return;
      getSmoothFollower().schedule({ speed, onFrame: syncScrollProgress });
    },
    [autoScrollEnabled, getSmoothFollower, syncScrollProgress]
  );

  const handleChatScroll = useCallback(() => {
    const el = scrollContainerRef.current;
    if (el) {
      const follower = getSmoothFollower();
      const prevTop = lastScrollTopRef.current;
      const currTop = el.scrollTop;
      const nearBottom = isNearBottom(currTop, el.clientHeight, el.scrollHeight, 36);

      if (!follower.isProgrammaticScroll()) {
        if (currTop < prevTop - 2 && !nearBottom) {
          follower.cancel();
          stickToBottomRef.current = false;
        } else if (nearBottom && autoScrollEnabled) {
          stickToBottomRef.current = true;
        }
      }
      lastScrollTopRef.current = currTop;
    }

    if (scrollRafRef.current) cancelAnimationFrame(scrollRafRef.current);
    scrollRafRef.current = requestAnimationFrame(syncScrollProgress);
  }, [autoScrollEnabled, getSmoothFollower, syncScrollProgress]);

  const handleChatWheel = useCallback(
    (e: React.WheelEvent<HTMLDivElement>) => {
      if (e.deltaY < -1) {
        getSmoothFollower().cancel();
        stickToBottomRef.current = false;
      }
    },
    [getSmoothFollower]
  );

  const handleChatTouchStart = useCallback((e: React.TouchEvent<HTMLDivElement>) => {
    touchStartYRef.current = e.touches[0]?.clientY ?? null;
  }, []);

  const handleChatTouchMove = useCallback(
    (e: React.TouchEvent<HTMLDivElement>) => {
      if (touchStartYRef.current === null) return;
      const y = e.touches[0]?.clientY ?? touchStartYRef.current;
      if (y - touchStartYRef.current > 4) {
        getSmoothFollower().cancel();
        stickToBottomRef.current = false;
      }
      touchStartYRef.current = y;
    },
    [getSmoothFollower]
  );

  const handleJumpToBottom = useCallback(() => {
    if (autoScrollEnabled) {
      stickToBottomRef.current = true;
    }
    getSmoothFollower().schedule({ speed: 15, onFrame: syncScrollProgress });
  }, [autoScrollEnabled, getSmoothFollower, syncScrollProgress]);

  useEffect(() => {
    syncScrollProgress();
    const container = scrollContainerRef.current;
    const content = scrollContentRef.current;
    if (!container || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      syncScrollProgress();
      followIfPinned(13);
    });
    ro.observe(container);
    if (content) ro.observe(content);
    return () => {
      ro.disconnect();
      if (scrollRafRef.current) cancelAnimationFrame(scrollRafRef.current);
    };
  }, [followIfPinned, syncScrollProgress, messages.length, agentSteps.length, agentAnswer, compareResult, subMode]);

  useEffect(() => {
    if (prevConversationIdRef.current !== activeConversationId) {
      prevConversationIdRef.current = activeConversationId;
      if (autoScrollEnabled) {
        stickToBottomRef.current = true;
        requestAnimationFrame(() => {
          getSmoothFollower().snapToBottom(syncScrollProgress);
        });
      }
    }
  }, [activeConversationId, autoScrollEnabled, getSmoothFollower, syncScrollProgress]);

  const prevAutoScrollRef = useRef(autoScrollEnabled);
  useEffect(() => {
    const wasEnabled = prevAutoScrollRef.current;
    prevAutoScrollRef.current = autoScrollEnabled;
    if (!autoScrollEnabled) {
      stickToBottomRef.current = false;
      getSmoothFollower().cancel();
      return;
    }
    if (!wasEnabled && autoScrollEnabled) {
      stickToBottomRef.current = true;
      getSmoothFollower().schedule({ speed: 14, onFrame: syncScrollProgress });
    }
  }, [autoScrollEnabled, getSmoothFollower, syncScrollProgress]);

  useEffect(() => {
    followIfPinned(13);
  }, [followIfPinned, messages, agentSteps, agentAnswer, compareResult]);

  useEffect(() => {
    if (openInspectorSignal && openInspectorSignal > 0) {
      setInspectorOpen(true);
    }
  }, [openInspectorSignal]);

  useEffect(() => {
    const enabled = providers.filter((p) => p.enabled);
    if (enabled.length >= 2) {
      setCompareProviderA(enabled[0].id);
      setCompareProviderB(enabled[1].id);
    } else if (enabled.length === 1) {
      setCompareProviderA(enabled[0].id);
      setCompareProviderB(enabled[0].id);
    } else {
      setCompareProviderA('auto');
      setCompareProviderB('auto');
    }
  }, [providers]);

  const stopCamera = () => {
    cameraStreamRef.current?.getTracks().forEach((t) => t.stop());
    cameraStreamRef.current = null;
    setCameraOpen(false);
  };

  const openCamera = async () => {
    try {
      const stream = await requestVideoStream('environment');
      cameraStreamRef.current = stream;
      setCameraOpen(true);
      setTimeout(() => {
        if (videoRef.current) videoRef.current.srcObject = stream;
      }, 60);
    } catch (err) {
      onToast(err instanceof Error ? err.message : formatMediaPermissionError(err, 'camera'), 'err');
    }
  };

  const captureCameraFrame = () => {
    const video = videoRef.current;
    if (!video) return;
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth || 1280;
    canvas.height = video.videoHeight || 720;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.88);
    setAttachments((prev) => [...prev, { name: `camera-${Date.now()}.jpg`, mimeType: 'image/jpeg', dataUrl }]);
    stopCamera();
    onToast('Camera photo attached.');
  };

  const captureScreenFrame = async () => {
    if (!navigator.mediaDevices?.getDisplayMedia) {
      onToast('Screen capture is not supported in this browser. Use Camera or Photos instead.', 'err');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({ video: true });
      const track = stream.getVideoTracks()[0];
      const video = document.createElement('video');
      video.srcObject = stream;
      await video.play();
      const canvas = document.createElement('canvas');
      canvas.width = video.videoWidth || 1280;
      canvas.height = video.videoHeight || 720;
      canvas.getContext('2d')?.drawImage(video, 0, 0, canvas.width, canvas.height);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
      track.stop();
      setAttachments((prev) => [...prev, { name: `screen-${Date.now()}.jpg`, mimeType: 'image/jpeg', dataUrl }]);
      onToast('Screen capture attached.');
    } catch (err) {
      onToast(formatMediaPermissionError(err, 'screen'), 'err');
    }
  };

  const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    for (const file of files) {
      if (file.size > 12 * 1024 * 1024) {
        onToast(`${file.name} exceeds 12 MB limit.`, 'err');
        continue;
      }
      if (file.type.startsWith('image/') || file.type === 'application/pdf') {
        const dataUrl = await new Promise<string>((resolve) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || ''));
          reader.readAsDataURL(file);
        });
        setAttachments((prev) => [...prev, { name: file.name, mimeType: file.type, dataUrl }]);
      } else {
        const textContent = await file.text();
        setAttachments((prev) => [
          ...prev,
          { name: file.name, mimeType: file.type || 'text/plain', textContent: textContent.slice(0, 40000) },
        ]);
      }
    }
  };

  const captureActiveLiveFrame = useCallback((): string | undefined => {
    const v = liveVideoRef.current;
    if (!liveOpen || (!liveVideo && !liveScreen) || !v || !v.videoWidth) return undefined;
    const maxW = 1280;
    const scale = v.videoWidth > maxW ? maxW / v.videoWidth : 1;
    const c = document.createElement('canvas');
    c.width = Math.round(v.videoWidth * scale);
    c.height = Math.round(v.videoHeight * scale);
    c.getContext('2d')?.drawImage(v, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.8);
  }, [liveOpen, liveVideo, liveScreen]);

  const mergePersistedLiveMessages = useCallback(
    (userMsg?: ChatMessage | null, assistantMsg?: ChatMessage | null) => {
      const incoming = [userMsg, assistantMsg].filter((x): x is ChatMessage => Boolean(x && x.id));
      if (!incoming.length) return;
      setMessages((prev) => {
        const seenIds = new Set(prev.map((m) => m.id));
        const seenTurnRoles = new Set(
          prev.filter((m) => m.client_turn_id).map((m) => `${m.client_turn_id}:${m.role}`)
        );
        const merged = [...prev];
        for (const m of incoming) {
          const turnRole = m.client_turn_id ? `${m.client_turn_id}:${m.role}` : '';
          if (seenIds.has(m.id) || (turnRole && seenTurnRoles.has(turnRole))) continue;
          seenIds.add(m.id);
          if (turnRole) seenTurnRoles.add(turnRole);
          merged.push(m);
        }
        return merged;
      });
    },
    [setMessages]
  );

  const persistLiveTurn = useCallback(
    async (opts: {
      clientTurnId: string;
      userText: string;
      assistantText: string;
      inputMode: 'voice' | 'text';
      engine: string;
      interrupted?: boolean;
      voiceLabel?: string;
      liveTurnUiId: string;
    }) => {
      const userText = opts.userText.trim();
      const assistantText = opts.assistantText.trim();
      if (!userText && !assistantText) return;

      if (incognito) {
        const nowIso = new Date().toISOString();
        const memMsgs: ChatMessage[] = [];
        if (userText) {
          memMsgs.push({
            id: `u_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            role: 'user',
            content: userText,
            input_mode: opts.inputMode,
            client_turn_id: opts.clientTurnId,
            created_at: nowIso,
          });
        }
        if (assistantText) {
          memMsgs.push({
            id: `a_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            role: 'assistant',
            content: assistantText,
            input_mode: 'voice',
            client_turn_id: opts.clientTurnId,
            created_at: nowIso,
            voice_meta: {
              voiceGender: settings.voiceGender,
              voiceLang: settings.voiceLang,
              voiceLabel: opts.voiceLabel,
              engine: opts.engine,
              interrupted: opts.interrupted,
            },
          });
        }
        mergePersistedLiveMessages(memMsgs[0] || null, memMsgs[1] || null);
        setLiveTurns((prev) =>
          prev.map((t) => (t.id === opts.liveTurnUiId ? { ...t, syncStatus: undefined } : t))
        );
        setLiveSyncStatus('idle');
        return;
      }

      setLiveSyncStatus('processing');
      try {
        const saved = await apiFetch<{
          conversationId: string;
          userMessage: ChatMessage | null;
          assistantMessage: ChatMessage | null;
        }>('/api/live/messages', {
          method: 'POST',
          body: JSON.stringify({
            conversationId: activeLiveConvIdRef.current,
            folderId: selectedFolderId,
            clientTurnId: opts.clientTurnId,
            userText,
            assistantText,
            inputMode: opts.inputMode,
            providerId: selectedProviderId,
            model: selectedModel || undefined,
            engine: opts.engine,
            voiceGender: settings.voiceGender,
            voiceLang: settings.voiceLang,
            voiceLabel: opts.voiceLabel,
            interrupted: Boolean(opts.interrupted),
          }),
        });
        if (saved.conversationId) {
          activeLiveConvIdRef.current = saved.conversationId;
          onConversationSaved(saved.conversationId);
        }
        mergePersistedLiveMessages(saved.userMessage, saved.assistantMessage);
        setLiveTurns((prev) =>
          prev.map((t) => (t.id === opts.liveTurnUiId ? { ...t, syncStatus: 'saved' } : t))
        );
        setLiveSavedTurnCount((c) => c + 1);
        setLiveSyncStatus('saved');
        onRefreshData();
      } catch (err) {
        setLiveTurns((prev) =>
          prev.map((t) => (t.id === opts.liveTurnUiId ? { ...t, syncStatus: 'failed' } : t))
        );
        setLiveSyncStatus('failed');
        onToast(err instanceof Error ? err.message : 'Could not save live conversation turn.', 'err');
      }
    },
    [
      incognito,
      mergePersistedLiveMessages,
      onConversationSaved,
      onRefreshData,
      onToast,
      selectedFolderId,
      selectedModel,
      selectedProviderId,
      settings.voiceGender,
      settings.voiceLang,
    ]
  );

  persistLiveTurnRef.current = persistLiveTurn;

  const sendLiveTurn = useCallback(
    async (spokenPrompt: string, includeVisualFrame = true, explicitInputMode?: 'voice' | 'text') => {
      if (liveBusy) return;
      const imageDataUrl = includeVisualFrame ? captureActiveLiveFrame() : undefined;
      const cleanPrompt = spokenPrompt.trim();
      if (!cleanPrompt && !imageDataUrl) return;

      const inputMode = explicitInputMode || liveTurnInputModeRef.current || 'voice';
      const clientTurnId =
        liveTurnIdRef.current || `lt_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      liveTurnIdRef.current = '';
      liveTurnInputModeRef.current = 'voice';

      setLiveBusy(true);
      setLiveSyncStatus('processing');
      setLiveTranscript(cleanPrompt || '[Live visual inspection]');
      try {
        const uiContext = [
          `view=${currentView}`,
          activeFolderName ? `project=${activeFolderName}` : 'project=all',
          `rtc=${rtcState}`,
          liveScreen ? 'screen_sharing=active' : liveVideo ? 'camera=active' : 'voice_only',
        ].join(', ');

        const res = await apiFetch<{
          reply: string;
          conversationId?: string | null;
          userMessage?: ChatMessage | null;
          assistantMessage?: ChatMessage | null;
          clientAppAction?: { action: string; payload: Record<string, unknown> };
        }>('/api/live/turn', {
          method: 'POST',
          body: JSON.stringify({
            prompt: cleanPrompt,
            imageDataUrl,
            uiContext,
            conversationId: incognito ? null : activeLiveConvIdRef.current,
            clientTurnId,
            inputMode,
            engine: 'turn',
            voiceGender: settings.voiceGender,
            voiceLang: settings.voiceLang,
            folderId: selectedFolderId,
            providerId: selectedProviderId,
            model: selectedModel || undefined,
            incognito,
            directMode: uncensored,
            history: liveHistoryRef.current.slice(-6),
          }),
        });

        liveHistoryRef.current = [
          ...liveHistoryRef.current,
          { role: 'user' as const, content: cleanPrompt || '[Screen/Camera frame]' },
          { role: 'assistant' as const, content: res.reply },
        ].slice(-10);

        const uiTurnId = `turn_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        setLiveReply(res.reply);
        setLiveTurns((prev) => [
          ...prev.slice(-11),
          {
            id: uiTurnId,
            user: cleanPrompt || '[Screen/Camera frame]',
            assistant: res.reply,
            inputMode,
            syncStatus: incognito ? undefined : res.conversationId ? 'saved' : 'failed',
            timestamp: new Date().toISOString(),
          },
        ]);

        if (!incognito && res.conversationId) {
          activeLiveConvIdRef.current = res.conversationId;
          onConversationSaved(res.conversationId);
          mergePersistedLiveMessages(res.userMessage, res.assistantMessage);
          setLiveSavedTurnCount((c) => c + 1);
          setLiveSyncStatus('saved');
          onRefreshData();
        } else if (incognito) {
          const nowIso = new Date().toISOString();
          mergePersistedLiveMessages(
            {
              id: `u_${Date.now()}`,
              role: 'user',
              content: cleanPrompt || '[Screen/Camera frame]',
              input_mode: inputMode,
              created_at: nowIso,
            },
            {
              id: `a_${Date.now() + 1}`,
              role: 'assistant',
              content: res.reply,
              input_mode: 'voice',
              created_at: nowIso,
            }
          );
          setLiveSyncStatus('idle');
        }

        if (liveSpeaker && res.reply) {
          onSpeakText(res.reply);
        }
        if (res.clientAppAction) {
          onAppAction(res.clientAppAction);
          onToast(`Live Agent navigated to ${String(res.clientAppAction.payload?.view || 'workspace')}`);
        }
      } catch (err) {
        setLiveSyncStatus('failed');
        onToast(err instanceof Error ? err.message : 'Live turn failed.', 'err');
      } finally {
        setLiveBusy(false);
      }
    },
    [
      activeFolderName,
      captureActiveLiveFrame,
      currentView,
      incognito,
      liveBusy,
      liveScreen,
      liveSpeaker,
      liveVideo,
      mergePersistedLiveMessages,
      onAppAction,
      onConversationSaved,
      onRefreshData,
      onSpeakText,
      onToast,
      rtcState,
      selectedFolderId,
      selectedModel,
      selectedProviderId,
      settings.voiceGender,
      settings.voiceLang,
      uncensored,
    ]
  );

  sendLiveTurnRef.current = sendLiveTurn;

  const startRecorderFallback = async () => {
    try {
      const existingLive = liveOpenRef.current ? liveAudioStreamRef.current : null;
      const hasLiveTrack = Boolean(existingLive?.getAudioTracks().some((t) => t.readyState === 'live'));
      const ownedByRecorder = !hasLiveTrack;
      const stream = hasLiveTrack && existingLive ? existingLive : await requestAudioStream();
      stream.getAudioTracks().forEach((t) => {
        t.enabled = true;
      });
      if (liveOpenRef.current && ownedByRecorder) {
        liveAudioStreamRef.current = stream;
      }

      const mimeType = pickBestRecorderMimeType();
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      const chunks: BlobPart[] = [];

      // RMS silence detection so Turn Live Mode auto-submits cleanly when user finishes speaking
      const AudioCtx =
        window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      let rmsCtx: AudioContext | undefined;
      let rmsRaf = 0;
      if (AudioCtx && (liveOpenRef.current || pendingAutoSendRef.current)) {
        try {
          rmsCtx = new AudioCtx();
          const src = rmsCtx.createMediaStreamSource(stream);
          const analyser = rmsCtx.createAnalyser();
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
                pendingAutoSendRef.current = true;
                recorder.stop();
                return;
              }
            } else if (now - startedAt > 12000) {
              recorder.stop();
              return;
            }
            rmsRaf = requestAnimationFrame(tick);
          };
          rmsRaf = requestAnimationFrame(tick);
        } catch {
          // RMS silence detection is best-effort
        }
      }

      const maxTimer = setTimeout(() => {
        if (recorder.state === 'recording') {
          pendingAutoSendRef.current = true;
          recorder.stop();
        }
      }, 22000);

      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunks.push(ev.data);
      };
      recorder.onstop = async () => {
        clearTimeout(maxTimer);
        if (rmsRaf) cancelAnimationFrame(rmsRaf);
        stream.getTracks().forEach((t) => t.stop());
        rmsCtx?.close().catch(() => {});
        if (ownedByRecorder && !liveOpenRef.current) {
          stream.getTracks().forEach((t) => t.stop());
        }
        setDictating(false);

        const blob = new Blob(chunks, { type: recorder.mimeType || mimeType || 'audio/webm' });
        if (blob.size < 100) {
          setTranscribing(false);
          pendingAutoSendRef.current = false;
          if (liveOpenRef.current) setLiveSyncStatus('idle');
          onToast('No audio captured. Hold mic closer or type below.', 'err');
          return;
        }
        setTranscribing(true);
        if (liveOpenRef.current) setLiveSyncStatus('transcribing');
        try {
          const b64 = await new Promise<string>((resolve) => {
            const r = new FileReader();
            r.onload = () => {
              const s = String(r.result || '');
              resolve(s.includes(',') ? s.slice(s.indexOf(',') + 1) : s);
            };
            r.readAsDataURL(blob);
          });
          const data = await apiFetch<{ text: string }>('/api/voice/stt', {
            method: 'POST',
            body: JSON.stringify({ audioBase64: b64, mimeType: blob.type, language: settings.voiceLang }),
          });
          const transcript = (data.text || '').trim();
          const shouldSend = pendingAutoSendRef.current;
          pendingAutoSendRef.current = false;
          if (transcript) {
            if (liveOpenRef.current) {
              liveTurnInputModeRef.current = 'voice';
              setLiveTranscript(transcript);
              if (shouldSend) {
                void sendLiveTurnRef.current(transcript, true);
              } else {
                setLiveSyncStatus('idle');
              }
            } else {
              const base = dictationBaseInputRef.current.trimEnd();
              const combined = base ? `${base} ${transcript}` : transcript;
              if (shouldSend) {
                dictationBaseInputRef.current = '';
                setInput('');
                sendPromptTextRef.current(combined);
              } else {
                dictationBaseInputRef.current = combined;
                setInput(combined);
              }
            }
          } else {
            if (liveOpenRef.current) setLiveSyncStatus('idle');
            onToast('Could not hear clear speech. Please try again.', 'err');
          }
        } catch (err) {
          pendingAutoSendRef.current = false;
          if (liveOpenRef.current) setLiveSyncStatus('failed');
          onToast(err instanceof Error ? err.message : 'Transcription failed.', 'err');
        } finally {
          setTranscribing(false);
        }
      };

      mediaRecRef.current = recorder;
      recorder.start(250);
      setDictating(true);
      if (liveOpenRef.current) setLiveSyncStatus('listening');
      setLivePermissionError('');
    } catch (err) {
      pendingAutoSendRef.current = false;
      setDictating(false);
      const msg = err instanceof Error ? err.message : formatMediaPermissionError(err, 'microphone');
      if (liveOpenRef.current) setLivePermissionError(msg);
      else onToast(msg, 'err');
    }
  };

  const toggleDictation = async (forceAutoSend = false) => {
    unlockAudioPlayback();

    if (dictatingRef.current) {
      pendingAutoSendRef.current = forceAutoSend;
      if (speechRecRef.current) {
        try {
          speechRecRef.current.stop();
        } catch {
          // already stopped
        }
      }
      if (mediaRecRef.current && mediaRecRef.current.state !== 'inactive') {
        setTranscribing(true);
        mediaRecRef.current.stop();
      }
      setDictating(false);
      return;
    }

    pendingAutoSendRef.current = forceAutoSend;
    const baseText = liveOpenRef.current ? '' : inputRef.current.trimEnd();
    dictationBaseInputRef.current = baseText;
    latestDictationTextRef.current = baseText;

    const SpeechRec =
      (window as unknown as { SpeechRecognition?: new () => unknown; webkitSpeechRecognition?: new () => unknown })
        .SpeechRecognition ||
      (window as unknown as { webkitSpeechRecognition?: new () => unknown }).webkitSpeechRecognition;

    if (SpeechRec && settings.sttEngine !== 'server') {
      try {
        const plugin = (
          window as { Capacitor?: { Plugins?: { SpeechRecognition?: { requestPermissions?: () => Promise<unknown> } } } }
        ).Capacitor?.Plugins?.SpeechRecognition;
        if (plugin?.requestPermissions) {
          await plugin.requestPermissions();
        }
      } catch {
        // non-fatal
      }

      const rec = new SpeechRec() as {
        lang: string;
        continuous: boolean;
        interimResults: boolean;
        onresult: (ev: { results: ArrayLike<{ isFinal?: boolean; 0: { transcript: string } }> }) => void;
        onerror: (ev?: { error?: string }) => void;
        onend: () => void;
        start: () => void;
        stop: () => void;
        abort: () => void;
      };
      rec.lang = settings.voiceLang || 'en-US';
      rec.continuous = true;
      rec.interimResults = true;
      let fallbackTriggered = false;

      rec.onresult = (ev) => {
        const parts: string[] = [];
        for (let i = 0; i < ev.results.length; i += 1) {
          const chunk = ev.results[i]?.[0]?.transcript || '';
          if (chunk) parts.push(chunk);
        }
        const spoken = parts.join(' ').replace(/\s+/g, ' ').trim();
        const base = dictationBaseInputRef.current;
        const nextText = base ? (spoken ? `${base} ${spoken}` : base) : spoken;
        latestDictationTextRef.current = nextText;
        if (liveOpenRef.current) {
          setLiveTranscript(spoken);
        } else {
          setInput(nextText);
        }
      };
      rec.onerror = (ev) => {
        const code = ev?.error || '';
        setDictating(false);
        const hadNewSpeech = latestDictationTextRef.current.trim().length > dictationBaseInputRef.current.trim().length;
        if (
          settings.sttEngine === 'auto' &&
          !hadNewSpeech &&
          (code === 'network' ||
            code === 'no-speech' ||
            code === 'audio-capture' ||
            code === 'service-not-allowed' ||
            code === 'aborted' ||
            code === 'language-not-supported')
        ) {
          fallbackTriggered = true;
          void startRecorderFallback();
          return;
        }
        if (code === 'not-allowed' || code === 'service-not-allowed') {
          const msg = formatMediaPermissionError({ name: 'NotAllowedError' }, 'microphone');
          if (liveOpenRef.current) setLivePermissionError(msg);
          else onToast(msg, 'err');
        }
      };
      rec.onend = () => {
        if (speechRecRef.current === rec) {
          speechRecRef.current = null;
        }
        if (fallbackTriggered) return;
        setDictating(false);
        const finalTxt = (latestDictationTextRef.current || inputRef.current).trim();
        const shouldSend = pendingAutoSendRef.current;
        pendingAutoSendRef.current = false;
        if (shouldSend && finalTxt) {
          if (liveOpenRef.current) {
            void sendLiveTurnRef.current(finalTxt, true);
          } else {
            dictationBaseInputRef.current = '';
            setInput('');
            sendPromptTextRef.current(finalTxt);
          }
        }
      };
      speechRecRef.current = rec;
      setDictating(true);
      try {
        rec.start();
        return;
      } catch {
        setDictating(false);
      }
    }

    await startRecorderFallback();
  };
  toggleDictationRef.current = toggleDictation;

  const runChatStream = async (
    prompt: string,
    turnAttachments: ChatAttachment[],
    baseMessages: ChatMessage[],
    convIdOverride: string | null = activeConversationId
  ) => {
    const userMsgId = `u_${Date.now()}`;
    const aiMsgId = `a_${Date.now() + 1}`;
    const ephemeralSnapshot = incognito
      ? baseMessages.map((m) => ({ role: m.role, content: m.content }))
      : [];

    setMessages([
      ...baseMessages,
      {
        id: userMsgId,
        role: 'user',
        content: prompt,
        attachments: turnAttachments.map((a) => ({ name: a.name, mimeType: a.mimeType })),
      },
      {
        id: aiMsgId,
        role: 'assistant',
        content: '',
        reasoning: '',
        citations: [],
        steps: [
          {
            id: 'route',
            label: agenticMode
              ? turnAttachments.length
                ? 'Inspecting intent and attachments'
                : 'Routing to best model'
              : 'Preparing response',
            state: 'active',
          },
        ],
      },
    ]);

    if (autoScrollEnabled) {
      stickToBottomRef.current = true;
      getSmoothFollower().schedule({ speed: 14, onFrame: syncScrollProgress });
    }
    setStreaming(true);
    const ac = new AbortController();
    abortRef.current = ac;

    let accText = '';
    let accReasoning = '';
    let accCitations: Citation[] = [];

    const startedAt = Date.now();
    let steps: ThinkStep[] = [
      {
        id: 'route',
        label: agenticMode
          ? turnAttachments.length
            ? 'Inspecting intent and attachments'
            : 'Routing to best model'
          : 'Preparing response',
        state: 'active',
      },
    ];
    const sync = (extra: Partial<ChatMessage> = {}) =>
      setMessages((prev) => prev.map((m) => (m.id === aiMsgId ? { ...m, steps, ...extra } : m)));
    const pushStep = (id: string, label: string) => {
      if (steps.some((s) => s.id === id)) return;
      steps = [...steps.map((s) => ({ ...s, state: 'done' as const })), { id, label, state: 'active' as const }];
      sync();
    };
    const finishSteps = () => {
      steps = steps.map((s) => ({ ...s, state: 'done' as const }));
      sync();
    };

    try {
      let screenSnapshot: unknown;
      if (agenticMode && isNativeAccessibilityAvailable()) {
        try {
          const cap = await captureAccessibilityScreen();
          screenSnapshot = cap.snapshot;
        } catch {
          // non-fatal
        }
      }

      await streamSse(
        '/api/chat/stream',
        {
          prompt,
          conversationId: incognito ? null : convIdOverride,
          folderId: selectedFolderId,
          ephemeralHistory: ephemeralSnapshot,
          providerId: selectedProviderId,
          model: selectedModel || undefined,
          incognito,
          uncensored,
          directMode: uncensored,
          agenticMode,
          attachments: turnAttachments,
          screenSnapshot,
        },
        (ev) => {
          if (ev.type === 'meta') {
            pushStep('think', agenticMode ? 'Thinking it through' : 'Generating response');
          } else if (ev.type === 'routing') {
            if (ev.failoverNote) {
              pushStep(`failover-${ev.attempt || 2}`, 'Switching to backup model');
            }
          } else if (ev.type === 'delta') {
            if (!accText) {
              pushStep('write', 'Generating response');
              sync({ thoughtMs: Date.now() - startedAt });
            }
            accText += String(ev.text || '');
            setMessages((prev) => prev.map((m) => (m.id === aiMsgId ? { ...m, content: accText } : m)));
          } else if (ev.type === 'reasoning') {
            pushStep('reason', 'Reasoning trace');
            accReasoning += String(ev.text || '');
            setMessages((prev) => prev.map((m) => (m.id === aiMsgId ? { ...m, reasoning: accReasoning } : m)));
          } else if (ev.type === 'citations') {
            accCitations = (ev.citations || []) as Citation[];
            setMessages((prev) => prev.map((m) => (m.id === aiMsgId ? { ...m, citations: accCitations } : m)));
          } else if (ev.type === 'done') {
            finishSteps();
            const rawReply = String(ev.reply || accText || '').trim();
            if (!rawReply) {
              throw new Error('The model returned an empty reply. Check the provider, model name and API key in API Manager.');
            }
            const finalText = rawReply;
            const persistedUserId = ev.userMessageId ? String(ev.userMessageId) : userMsgId;
            const persistedAiId = ev.assistantMessageId ? String(ev.assistantMessageId) : aiMsgId;
            setMessages((prev) => {
              const mapped = prev.map((m) => {
                if (m.id === userMsgId) return { ...m, id: persistedUserId };
                if (m.id === aiMsgId) {
                  return {
                    ...m,
                    id: persistedAiId,
                    content: finalText,
                    reasoning: String(ev.reasoning || accReasoning),
                    citations: (ev.citations || accCitations) as Citation[],
                    latency_ms: Number(ev.latencyMs || 0),
                  };
                }
                return m;
              });
              const seen = new Set<string>();
              return mapped.filter((m) => {
                if (!m.id || seen.has(m.id)) return false;
                seen.add(m.id);
                return true;
              });
            });
            if (!incognito && ev.conversationId) {
              onConversationSaved(String(ev.conversationId));
            }
            if (settings.autoSpeakReplies && finalText) {
              onSpeakText(finalText);
            }
            onRefreshData();
          } else if (ev.type === 'error') {
            throw new Error(String(ev.error || 'Stream error'));
          }
        },
        ac.signal
      );
    } catch (err) {
      if ((err as Error).name === 'AbortError') {
        setMessages((prev) =>
          prev.map((m) => (m.id === aiMsgId ? { ...m, content: accText || '_Stopped by user._' } : m))
        );
      } else {
        const msg = err instanceof Error ? err.message : 'Failed to generate response.';
        onToast(msg, 'err');
        setMessages((prev) =>
          prev.map((m) => (m.id === aiMsgId ? { ...m, content: `**Error:** ${msg}` } : m))
        );
      }
    } finally {
      finishSteps();
      setStreaming(false);
      abortRef.current = null;
    }
  };

  const handleCopyMessage = async (id: string, content: string) => {
    try {
      await navigator.clipboard.writeText(content);
      setCopiedId(id);
      setTimeout(() => setCopiedId((curr) => (curr === id ? null : curr)), 1800);
      onToast('Copied to clipboard.');
    } catch {
      onToast('Clipboard access failed.', 'err');
    }
  };

  const handleReloadMessage = async (msgIndex: number) => {
    if (streaming) return;
    const target = messages[msgIndex];
    if (!target) return;
    let userIdx = msgIndex;
    if (target.role !== 'user') {
      userIdx = -1;
      for (let i = msgIndex - 1; i >= 0; i -= 1) {
        if (messages[i].role === 'user') {
          userIdx = i;
          break;
        }
      }
    }
    if (userIdx < 0) {
      onToast('No preceding prompt found to reload.', 'err');
      return;
    }
    const userMsg = messages[userIdx];
    const prompt = userMsg.content.trim();
    if (!prompt) return;

    if (!incognito && activeConversationId && !userMsg.id.startsWith('u_')) {
      try {
        await apiFetch(
          `/api/conversations/${encodeURIComponent(activeConversationId)}/messages/${encodeURIComponent(userMsg.id)}/from?inclusive=true`,
          { method: 'DELETE' }
        );
      } catch (err) {
        onToast(err instanceof Error ? err.message : 'Could not reset turn for reload.', 'err');
        return;
      }
    }

    const baseMessages = messages.slice(0, userIdx);
    await runChatStream(prompt, [], baseMessages, activeConversationId);
  };

  const handleSaveEdit = async (msgIndex: number, resendAfter: boolean) => {
    const msg = messages[msgIndex];
    if (!msg || streaming) return;
    const nextText = editDraft.trim();
    if (!nextText) {
      onToast('Message cannot be empty.', 'err');
      return;
    }
    setEditingId(null);
    setEditDraft('');

    const isServerId = !incognito && activeConversationId && !msg.id.startsWith('u_') && !msg.id.startsWith('a_');

    if (resendAfter && msg.role === 'user') {
      if (isServerId && activeConversationId) {
        try {
          await apiFetch(
            `/api/conversations/${encodeURIComponent(activeConversationId)}/messages/${encodeURIComponent(msg.id)}/from?inclusive=true`,
            { method: 'DELETE' }
          );
        } catch (err) {
          onToast(err instanceof Error ? err.message : 'Failed to update conversation history.', 'err');
          return;
        }
      }
      const baseMessages = messages.slice(0, msgIndex);
      await runChatStream(nextText, [], baseMessages, activeConversationId);
      return;
    }

    if (isServerId && activeConversationId) {
      try {
        await apiFetch(
          `/api/conversations/${encodeURIComponent(activeConversationId)}/messages/${encodeURIComponent(msg.id)}`,
          {
            method: 'PATCH',
            body: JSON.stringify({ content: nextText }),
          }
        );
      } catch (err) {
        onToast(err instanceof Error ? err.message : 'Failed to save message edit.', 'err');
        return;
      }
    }

    setMessages((prev) => prev.map((m, idx) => (idx === msgIndex ? { ...m, content: nextText } : m)));
    onToast('Message updated.');
  };

  const sendPromptText = async (rawPrompt: string) => {
    const prompt = rawPrompt.trim();
    if (!prompt || streaming) return;

    if (subMode === 'compare') {
      if (autoScrollEnabled) {
        stickToBottomRef.current = true;
        getSmoothFollower().schedule({ speed: 14, onFrame: syncScrollProgress });
      }
      setStreaming(true);
      setCompareResult(null);
      try {
        const res = await apiFetch<CompareResult>('/api/chat/compare', {
          method: 'POST',
          body: JSON.stringify({
            prompt,
            providerAId: compareProviderA,
            providerBId: compareProviderB,
          }),
        });
        setCompareResult(res);
        onRefreshData();
      } catch (err) {
        onToast(err instanceof Error ? err.message : 'Comparison failed.', 'err');
      } finally {
        setStreaming(false);
      }
      return;
    }

    if (subMode === 'agent') {
      if (autoScrollEnabled) {
        stickToBottomRef.current = true;
        getSmoothFollower().schedule({ speed: 14, onFrame: syncScrollProgress });
      }
      setStreaming(true);
      setAgentSteps([]);
      setAgentAnswer('');
      setPendingApproval(null);
      const ac = new AbortController();
      abortRef.current = ac;
      try {
        await streamSse(
          '/api/agent/stream',
          { prompt, providerId: selectedProviderId, model: selectedModel || undefined, folderId: selectedFolderId },
          async (ev) => {
            if (ev.type === 'step') {
              setAgentSteps((prev) => [...prev, ev as unknown as AgentStep]);
              if (ev.clientDeviceAction) {
                const action = ev.clientDeviceAction as { tool: string; args: Record<string, unknown> };
                const msg = await executeDeviceActionOnAndroid(action.tool, action.args);
                onToast(msg);
              }
              if (ev.clientAppAction) {
                onAppAction(ev.clientAppAction as { action: string; payload: Record<string, unknown> });
              }
            } else if (ev.type === 'approval_required') {
              setPendingApproval({
                approvalId: String(ev.approvalId),
                tool: String(ev.tool),
                args: (ev.args || {}) as Record<string, unknown>,
                reason: String(ev.reason || ''),
              });
            } else if (ev.type === 'done') {
              setAgentAnswer(String(ev.answer || ''));
              onRefreshData();
            } else if (ev.type === 'error') {
              onToast(String(ev.error || 'Agent error'), 'err');
            }
          },
          ac.signal
        );
      } catch (err) {
        if ((err as Error).name !== 'AbortError') {
          onToast(err instanceof Error ? err.message : 'Agent failed.', 'err');
        }
      } finally {
        setStreaming(false);
        abortRef.current = null;
      }
      return;
    }

    if (dictatingRef.current) {
      pendingAutoSendRef.current = false;
      try {
        speechRecRef.current?.stop();
      } catch {
        // ignore
      }
      setDictating(false);
    }

    const currentAttachments = [...attachments];
    dictationBaseInputRef.current = '';
    setAttachments([]);
    setInput('');
    await runChatStream(prompt, currentAttachments, messages, activeConversationId);
  };

  sendPromptTextRef.current = (txt: string) => {
    void sendPromptText(txt);
  };

  const handleSend = () => sendPromptText(input);

  const handleApprovalDecision = async (approved: boolean) => {
    if (!pendingApproval) return;
    const approvalId = pendingApproval.approvalId;
    setPendingApproval(null);
    setStreaming(true);
    try {
      await streamSse('/api/agent/approve', { approvalId, approved }, async (ev) => {
        if (ev.type === 'step') {
          setAgentSteps((prev) => [...prev, ev as unknown as AgentStep]);
          if (ev.clientDeviceAction) {
            const action = ev.clientDeviceAction as { tool: string; args: Record<string, unknown> };
            const msg = await executeDeviceActionOnAndroid(action.tool, action.args);
            onToast(msg);
          }
          if (ev.clientAppAction) {
            onAppAction(ev.clientAppAction as { action: string; payload: Record<string, unknown> });
          }
        } else if (ev.type === 'approval_required') {
          setPendingApproval({
            approvalId: String(ev.approvalId),
            tool: String(ev.tool),
            args: (ev.args || {}) as Record<string, unknown>,
            reason: String(ev.reason || ''),
          });
        } else if (ev.type === 'done') {
          setAgentAnswer(String(ev.answer || ''));
          onRefreshData();
        } else if (ev.type === 'error') {
          onToast(String(ev.error || 'Approval step failed'), 'err');
        }
      });
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Approval resume failed.', 'err');
    } finally {
      setStreaming(false);
    }
  };

  // ---- Real-Time Gemini Live WS + Low-Latency PCM Capture + RTT Sync for Live Mode ----
  useEffect(() => {
    const teardownAudioPipeline = () => {
      liveCaptureRef.current?.stop();
      liveCaptureRef.current = null;
      setLiveMicLevel(0);
    };

    if (!liveOpen) {
      teardownAudioPipeline();
      try {
        liveWsRef.current?.close();
      } catch {
        // ignore
      }
      liveWsRef.current = null;
      pcmPlayerRef.current?.close();
      pcmPlayerRef.current = null;
      rtcPc1Ref.current?.close();
      rtcPc2Ref.current?.close();
      rtcPc1Ref.current = null;
      rtcPc2Ref.current = null;
      liveAudioStreamRef.current?.getTracks().forEach((t) => t.stop());
      liveAudioStreamRef.current = null;
      setLiveEngine('turn');
      setLiveSpeaking(false);
      setLiveOutputLevel(0);
      setRtcState('disconnected');
      setRtcRttMs(null);
      return;
    }

    let cancelled = false;
    let statsTimer: ReturnType<typeof setInterval> | null = null;
    let pingTimer: ReturnType<typeof setInterval> | null = null;
    let outputMeterTimer: ReturnType<typeof setInterval> | null = null;
    let geminiLiveReady = false;
    let sessionVoiceLabel = '';
    liveInputAccRef.current = '';
    liveInterimInputRef.current = '';
    liveOutputAccRef.current = '';
    liveTurnEndedRef.current = false;
    liveTurnIdRef.current = '';
    liveTurnInputModeRef.current = 'voice';
    setLiveInterrupted(false);
    setLiveSpeaking(false);
    setLiveEngine('turn');
    setLiveSyncStatus('listening');

    const commitCurrentLiveTurn = (wasInterrupted = false) => {
      const u = mergeLiveTranscript(liveInputAccRef.current, liveInterimInputRef.current).trim();
      const b = liveOutputAccRef.current.trim();
      const inputMode = liveTurnInputModeRef.current || 'voice';
      const clientTurnId =
        liveTurnIdRef.current || `lt_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      liveInputAccRef.current = '';
      liveInterimInputRef.current = '';
      liveOutputAccRef.current = '';
      liveTurnEndedRef.current = false;
      liveTurnIdRef.current = '';
      liveTurnInputModeRef.current = 'voice';

      if (u || b) {
        const uiTurnId = `live_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        setLiveTurns((prev) => [
          ...prev.slice(-11),
          {
            id: uiTurnId,
            user: u,
            assistant: b,
            inputMode,
            syncStatus: incognito ? undefined : 'saving',
            timestamp: new Date().toISOString(),
            interrupted: wasInterrupted || undefined,
          },
        ]);
        liveHistoryRef.current = [
          ...liveHistoryRef.current,
          ...(u ? [{ role: 'user' as const, content: u }] : []),
          ...(b ? [{ role: 'assistant' as const, content: b }] : []),
        ].slice(-12);

        void persistLiveTurnRef.current({
          clientTurnId,
          userText: u,
          assistantText: b,
          inputMode,
          engine: 'gemini-live',
          interrupted: wasInterrupted,
          voiceLabel: sessionVoiceLabel || undefined,
          liveTurnUiId: uiTurnId,
        });
      }
    };

    const pcmPlayer = new PcmStreamPlayer({
      onPlaybackChange: (playing) => {
        if (!cancelled) {
          setLiveSpeaking(playing);
          if (!playing) setLiveOutputLevel(0);
        }
      },
    });
    pcmPlayer.setMuted(!liveSpeakerRef.current);
    pcmPlayer.warmUp();
    pcmPlayerRef.current = pcmPlayer;

    outputMeterTimer = setInterval(() => {
      if (cancelled || !pcmPlayerRef.current) return;
      if (pcmPlayerRef.current.isPlaying()) {
        setLiveOutputLevel(pcmPlayerRef.current.getOutputLevel());
      }
    }, 85);

    const attachMicToLiveWs = async (stream: MediaStream, ws: WebSocket) => {
      teardownAudioPipeline();
      const handle = await startPcm16Capture(stream, {
        isMuted: () => cancelled || liveMutedRef.current,
        onFrame: (pcmB64, rms) => {
          if (cancelled || liveMutedRef.current || ws.readyState !== WebSocket.OPEN) return;
          const now = performance.now();
          if (now - liveLastMicMeterRef.current > 80) {
            liveLastMicMeterRef.current = now;
            setLiveMicLevel(rms);
          }
          try {
            ws.send(JSON.stringify({ type: 'audio', data: pcmB64 }));
          } catch {
            // ignore closed write
          }
        },
      });
      if (cancelled) {
        handle?.stop();
        return;
      }
      liveCaptureRef.current = handle;
    };

    const initLive = async () => {
      setRtcState('connecting');

      // 1. Acquire single shared microphone stream cleanly
      try {
        const existing = liveAudioStreamRef.current;
        const hasLiveTrack = Boolean(existing?.getAudioTracks().some((t) => t.readyState === 'live'));
        const audioStream = hasLiveTrack && existing ? existing : await requestAudioStream();
        if (cancelled) {
          audioStream.getTracks().forEach((t) => t.stop());
          return;
        }
        audioStream.getAudioTracks().forEach((t) => {
          t.enabled = !liveMutedRef.current;
        });
        liveAudioStreamRef.current = audioStream;
      } catch (err) {
        if (!cancelled) {
          setLivePermissionError(err instanceof Error ? err.message : formatMediaPermissionError(err, 'microphone'));
        }
      }

      if (cancelled) return;

      // 2. Connect real-time Gemini Live WebSocket when Gemini is configured (falls back cleanly to turn mode)
      const selectedVendor = providers.find((p) => p.id === selectedProviderId)?.vendor;
      const shouldTryGeminiLive =
        !selectedProviderId ||
        selectedProviderId === 'auto' ||
        selectedVendor === 'google' ||
        selectedVendor === 'gemini-system';

      if (shouldTryGeminiLive && typeof WebSocket !== 'undefined') {
        const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const token = getInMemoryAuthToken();
        const qs = new URLSearchParams({
          gender: settings.voiceGender,
          lang: settings.voiceLang || 'en-US',
        });
        if (activeLiveConvIdRef.current) qs.set('conversationId', activeLiveConvIdRef.current);
        if (incognito) qs.set('incognito', '1');
        if (token) qs.set('token', token);
        const ws = new WebSocket(`${proto}//${window.location.host}/ws/live?${qs.toString()}`);
        liveWsRef.current = ws;

        let connectTimeout: ReturnType<typeof setTimeout> | null = setTimeout(() => {
          connectTimeout = null;
          if (!cancelled && !geminiLiveReady) {
            teardownAudioPipeline();
            setLiveEngine('turn');
            setRtcState('ready');
            try {
              ws.close();
            } catch {
              // ignore
            }
          }
        }, 8000);

        const clearConnectTimeout = () => {
          if (connectTimeout) {
            clearTimeout(connectTimeout);
            connectTimeout = null;
          }
        };

        ws.onmessage = (ev) => {
          if (cancelled) return;
          try {
            const msg = JSON.parse(String(ev.data)) as {
              type?: string;
              data?: string;
              text?: string;
              ts?: number;
              voice?: string;
              voiceName?: string;
              voiceLabel?: string;
              finished?: boolean;
              error?: string;
              fallbackRecommended?: boolean;
            };
            if (msg.type === 'ready') {
              clearConnectTimeout();
              geminiLiveReady = true;
              sessionVoiceLabel =
                msg.voiceLabel ||
                (msg.voiceName || msg.voice ? `Gemini Live ${msg.voiceName || msg.voice}` : '');
              if (sessionVoiceLabel) setLiveResolvedVoiceLabel(sessionVoiceLabel);
              setLiveEngine('gemini-live');
              setRtcState('connected');
              setLivePermissionError('');
              setLiveSyncStatus('listening');
              if (liveAudioStreamRef.current) {
                void attachMicToLiveWs(liveAudioStreamRef.current, ws);
              }
              try {
                ws.send(JSON.stringify({ type: 'ping', ts: performance.now() }));
              } catch {
                // ignore
              }
              pingTimer = setInterval(() => {
                if (ws.readyState === WebSocket.OPEN) {
                  try {
                    ws.send(JSON.stringify({ type: 'ping', ts: performance.now() }));
                  } catch {
                    // ignore
                  }
                }
              }, 2500);
            } else if (msg.type === 'pong' && typeof msg.ts === 'number') {
              setRtcRttMs(Math.max(1, Math.round(performance.now() - msg.ts)));
            } else if (msg.type === 'audio' && msg.data) {
              setLiveBusy(false);
              setLiveInterrupted(false);
              setLiveSyncStatus('responding');
              pcmPlayerRef.current?.enqueueBase64Pcm24k(msg.data);
            } else if (msg.type === 'interim_input_transcript' && msg.text) {
              if (liveTurnEndedRef.current && (liveInputAccRef.current || liveOutputAccRef.current)) {
                commitCurrentLiveTurn(false);
                setLiveReply('');
              }
              if (!liveTurnIdRef.current) {
                liveTurnIdRef.current = `lt_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
                liveTurnInputModeRef.current = 'voice';
              }
              setLiveSyncStatus('transcribing');
              liveInterimInputRef.current = msg.text;
              setLiveTranscript(mergeLiveTranscript(liveInputAccRef.current, liveInterimInputRef.current));
            } else if (msg.type === 'input_transcript') {
              if (liveTurnEndedRef.current && (liveInputAccRef.current || liveOutputAccRef.current)) {
                commitCurrentLiveTurn(false);
                setLiveReply('');
              }
              if (!liveTurnIdRef.current) {
                liveTurnIdRef.current = `lt_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
                liveTurnInputModeRef.current = 'voice';
              }
              setLiveSyncStatus('transcribing');
              if (msg.text) {
                liveInputAccRef.current = appendLiveTranscriptChunk(liveInputAccRef.current, msg.text);
                liveInterimInputRef.current = '';
              }
              setLiveTranscript(mergeLiveTranscript(liveInputAccRef.current, liveInterimInputRef.current));
            } else if ((msg.type === 'output_transcript' || msg.type === 'text') && msg.text) {
              liveTurnEndedRef.current = false;
              setLiveInterrupted(false);
              setLiveSyncStatus('responding');
              liveOutputAccRef.current = appendLiveTranscriptChunk(liveOutputAccRef.current, msg.text);
              setLiveReply(liveOutputAccRef.current);
            } else if (msg.type === 'interrupted') {
              pcmPlayerRef.current?.interrupt();
              setLiveSpeaking(false);
              setLiveBusy(false);
              setLiveInterrupted(true);
              if (liveInputAccRef.current || liveInterimInputRef.current || liveOutputAccRef.current) {
                commitCurrentLiveTurn(true);
                setLiveTranscript('');
                setLiveReply('');
              }
            } else if (msg.type === 'turn_complete') {
              setLiveBusy(false);
              liveTurnEndedRef.current = true;
              if (liveInputAccRef.current || liveInterimInputRef.current || liveOutputAccRef.current) {
                commitCurrentLiveTurn(false);
              }
            } else if (msg.type === 'error') {
              clearConnectTimeout();
              if (msg.fallbackRecommended || !geminiLiveReady) {
                teardownAudioPipeline();
                setLiveEngine('turn');
                setRtcState('ready');
                if (msg.error) onToast(msg.error, 'err');
                try {
                  ws.close();
                } catch {
                  // ignore
                }
              } else if (msg.error) {
                setLiveSyncStatus('failed');
                onToast(msg.error, 'err');
              }
            }
          } catch {
            // ignore malformed frames
          }
        };

        ws.onerror = () => {
          clearConnectTimeout();
          if (cancelled) return;
          teardownAudioPipeline();
          if (!geminiLiveReady) {
            setLiveEngine('turn');
            setRtcState('ready');
          }
        };

        ws.onclose = () => {
          clearConnectTimeout();
          if (liveInputAccRef.current || liveInterimInputRef.current || liveOutputAccRef.current) {
            commitCurrentLiveTurn(false);
          }
          if (cancelled) return;
          if (pingTimer) {
            clearInterval(pingTimer);
            pingTimer = null;
          }
          teardownAudioPipeline();
          if (liveWsRef.current === ws) liveWsRef.current = null;
          if (!geminiLiveReady) {
            setLiveEngine('turn');
            setRtcState('ready');
          } else {
            setLiveEngine('turn');
          }
        };
      }

      // 3. WebRTC telemetry fallback when Gemini Live WS isn't used
      if (typeof RTCPeerConnection === 'undefined') {
        if (!geminiLiveReady) setRtcState('ready');
        return;
      }
      const pc1 = new RTCPeerConnection({ iceServers: [] });
      const pc2 = new RTCPeerConnection({ iceServers: [] });
      rtcPc1Ref.current = pc1;
      rtcPc2Ref.current = pc2;

      pc1.onicecandidate = (e) => {
        if (e.candidate) pc2.addIceCandidate(e.candidate).catch(() => {});
      };
      pc2.onicecandidate = (e) => {
        if (e.candidate) pc1.addIceCandidate(e.candidate).catch(() => {});
      };
      pc1.onconnectionstatechange = () => {
        if (!cancelled && !geminiLiveReady) setRtcState(pc1.connectionState || 'connected');
      };

      pc1.createDataChannel('beru-live-control');
      pc2.ondatachannel = () => {};

      if (liveAudioStreamRef.current) {
        liveAudioStreamRef.current.getAudioTracks().forEach((track) => pc1.addTrack(track, liveAudioStreamRef.current!));
      }

      try {
        const offer = await pc1.createOffer({ offerToReceiveAudio: true, offerToReceiveVideo: true });
        await pc1.setLocalDescription(offer);
        await pc2.setRemoteDescription(offer);
        const answer = await pc2.createAnswer();
        await pc2.setLocalDescription(answer);
        await pc1.setRemoteDescription(answer);
        if (!cancelled && pc1.connectionState !== 'connected') {
          setRtcState('connected');
        }
      } catch {
        if (!cancelled && !geminiLiveReady) setRtcState('ready');
      }

      statsTimer = setInterval(async () => {
        if (!rtcPc1Ref.current || geminiLiveReady) return;
        try {
          const report = await rtcPc1Ref.current.getStats();
          let foundRtt: number | null = null;
          report.forEach((stat) => {
            if (stat.type === 'candidate-pair' && typeof stat.currentRoundTripTime === 'number') {
              foundRtt = Math.max(1, Math.round(stat.currentRoundTripTime * 1000));
            }
          });
          if (!cancelled && foundRtt !== null) setRtcRttMs(foundRtt);
        } catch {
          // ignore stats errors
        }
      }, 2500);
    };

    void initLive();
    return () => {
      if (liveInputAccRef.current || liveInterimInputRef.current || liveOutputAccRef.current) {
        commitCurrentLiveTurn(false);
      }
      cancelled = true;
      if (statsTimer) clearInterval(statsTimer);
      if (pingTimer) clearInterval(pingTimer);
      if (outputMeterTimer) clearInterval(outputMeterTimer);
      teardownAudioPipeline();
      try {
        liveWsRef.current?.close();
      } catch {
        // ignore
      }
      liveWsRef.current = null;
      pcmPlayerRef.current?.close();
      pcmPlayerRef.current = null;
      rtcPc1Ref.current?.close();
      rtcPc2Ref.current?.close();
      rtcPc1Ref.current = null;
      rtcPc2Ref.current = null;
      liveAudioStreamRef.current?.getTracks().forEach((t) => t.stop());
      liveAudioStreamRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liveOpen, liveMediaNonce, selectedProviderId, settings.voiceGender, settings.voiceLang]);

  // Camera stream inside Live Mode (yields to Screen Share if screen is active)
  useEffect(() => {
    if (!liveOpen || !liveVideo || liveScreen) {
      liveCameraStreamRef.current?.getTracks().forEach((t) => t.stop());
      liveCameraStreamRef.current = null;
      return;
    }
    let cancelled = false;
    setLivePermissionError('');
    requestVideoStream(liveFacing)
      .then((stream) => {
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        liveCameraStreamRef.current = stream;
        if (liveVideoRef.current) liveVideoRef.current.srcObject = stream;
        if (rtcPc1Ref.current) {
          stream.getVideoTracks().forEach((track) => rtcPc1Ref.current?.addTrack(track, stream));
        }
      })
      .catch((err) => {
        setLivePermissionError(err instanceof Error ? err.message : formatMediaPermissionError(err, 'camera'));
        setLiveVideo(false);
      });
    return () => {
      cancelled = true;
      liveCameraStreamRef.current?.getTracks().forEach((t) => t.stop());
      liveCameraStreamRef.current = null;
    };
  }, [liveOpen, liveVideo, liveScreen, liveFacing, liveMediaNonce]);

  // Bind active visual stream (Screen takes precedence cleanly)
  useEffect(() => {
    if (!liveOpen || !liveVideoRef.current) return;
    if (liveScreen && liveScreenStreamRef.current) {
      liveVideoRef.current.srcObject = liveScreenStreamRef.current;
    } else if (liveVideo && liveCameraStreamRef.current) {
      liveVideoRef.current.srcObject = liveCameraStreamRef.current;
    }
  }, [liveOpen, liveScreen, liveVideo]);

  // Auto-Watch periodic visual inspection: 1 FPS video frames over Gemini Live WS, or 8s turn fallback
  useEffect(() => {
    if (!liveOpen || (!liveScreen && !liveVideo)) return;
    if (liveEngine === 'gemini-live') {
      const timer = setInterval(() => {
        const ws = liveWsRef.current;
        if (!ws || ws.readyState !== WebSocket.OPEN) return;
        const dataUrl = captureActiveLiveFrame();
        if (!dataUrl) return;
        const b64 = dataUrl.includes(',') ? dataUrl.slice(dataUrl.indexOf(',') + 1) : dataUrl;
        try {
          ws.send(JSON.stringify({ type: 'video', data: b64, mimeType: 'image/jpeg' }));
        } catch {
          // ignore
        }
      }, 1000);
      return () => clearInterval(timer);
    }

    if (!liveAutoWatch) return;
    const timer = setInterval(() => {
      if (!liveBusy) {
        sendLiveTurn(
          'Briefly monitor the current screen/camera state and only note if there is a visible error, UI change, or next helpful tip.',
          true
        );
      }
    }, 8000);
    return () => clearInterval(timer);
  }, [liveOpen, liveEngine, liveAutoWatch, liveScreen, liveVideo, liveBusy, sendLiveTurn, captureActiveLiveFrame]);

  const toggleLiveScreenShare = async () => {
    setLivePermissionError('');
    if (liveScreen) {
      liveScreenStreamRef.current?.getTracks().forEach((t) => t.stop());
      liveScreenStreamRef.current = null;
      setLiveScreen(false);
      return;
    }
    if (!navigator.mediaDevices?.getDisplayMedia) {
      setLivePermissionError(
        'Live Screen Share API (getDisplayMedia) is unavailable in this mobile webview. Enable Camera instead so Beru can inspect visually.'
      );
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: { ideal: 15, max: 30 } },
        audio: false,
      });
      const vTrack = stream.getVideoTracks()[0];
      if (vTrack) {
        vTrack.onended = () => {
          setLiveScreen(false);
          liveScreenStreamRef.current = null;
        };
        if (rtcPc1Ref.current) {
          rtcPc1Ref.current.addTrack(vTrack, stream);
        }
      }
      liveScreenStreamRef.current = stream;
      setLiveScreen(true);
      setTimeout(() => {
        if (liveVideoRef.current) liveVideoRef.current.srcObject = stream;
      }, 50);
    } catch (err) {
      setLivePermissionError(formatMediaPermissionError(err, 'screen'));
      setLiveScreen(false);
    }
  };

  const retryLiveMedia = useCallback(() => {
    setLivePermissionError('');
    setLiveMediaNonce((n) => n + 1);
  }, []);

  const act = (fn: () => void) => () => {
    setPlusOpen(false);
    setLivePlusOpen(false);
    fn();
  };

  const closeLive = () => {
    if (dictatingRef.current) void toggleDictation(false);
    try {
      liveWsRef.current?.close();
    } catch {
      // ignore
    }
    liveWsRef.current = null;
    pcmPlayerRef.current?.close();
    pcmPlayerRef.current = null;
    liveScreenStreamRef.current?.getTracks().forEach((t) => t.stop());
    liveScreenStreamRef.current = null;
    liveCameraStreamRef.current?.getTracks().forEach((t) => t.stop());
    liveCameraStreamRef.current = null;
    setLiveOpen(false);
    setLiveEngine('turn');
    setLiveSpeaking(false);
    setLiveVideo(false);
    setLiveScreen(false);
    setLiveAutoWatch(false);
    setLivePermissionError('');
    setLiveTranscript('');
    setLiveReply('');
    setLiveTurns([]);
    setLiveInterrupted(false);
    setLiveMicLevel(0);
    setLiveOutputLevel(0);
    setLiveSyncStatus('idle');
    setLiveSavedTurnCount(0);
    setLiveResolvedVoiceLabel('');
    window.speechSynthesis?.cancel();
  };

  const handleToggleLiveMute = () => {
    unlockAudioPlayback();
    const nextMuted = !liveMuted;
    setLiveMuted(nextMuted);
    if (nextMuted) setLiveMicLevel(0);
    liveAudioStreamRef.current?.getAudioTracks().forEach((t) => {
      t.enabled = !nextMuted;
    });
    if (nextMuted && dictatingRef.current) {
      void toggleDictation(false);
    }
  };

  const handleSendLiveText = (text: string) => {
    unlockAudioPlayback();
    const clean = text.trim();
    if (!clean) return;
    if (liveEngine === 'gemini-live' && liveWsRef.current?.readyState === WebSocket.OPEN) {
      pcmPlayerRef.current?.interrupt();
      if (liveInputAccRef.current || liveInterimInputRef.current || liveOutputAccRef.current) {
        const u = mergeLiveTranscript(liveInputAccRef.current, liveInterimInputRef.current).trim();
        const b = liveOutputAccRef.current.trim();
        const prevTurnId =
          liveTurnIdRef.current || `lt_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        const prevInputMode = liveTurnInputModeRef.current || 'voice';
        if (u || b) {
          const uiId = `live_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
          setLiveTurns((prev) => [
            ...prev.slice(-11),
            {
              id: uiId,
              user: u,
              assistant: b,
              inputMode: prevInputMode,
              syncStatus: incognito ? undefined : 'saving',
              timestamp: new Date().toISOString(),
            },
          ]);
          void persistLiveTurnRef.current({
            clientTurnId: prevTurnId,
            userText: u,
            assistantText: b,
            inputMode: prevInputMode,
            engine: 'gemini-live',
            voiceLabel: liveResolvedVoiceLabel || undefined,
            liveTurnUiId: uiId,
          });
        }
      }
      liveTurnIdRef.current = `lt_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      liveTurnInputModeRef.current = 'text';
      liveInputAccRef.current = clean;
      liveInterimInputRef.current = '';
      liveOutputAccRef.current = '';
      liveTurnEndedRef.current = false;
      setLiveInterrupted(false);
      setLiveSyncStatus('processing');
      setLiveTranscript(clean);
      setLiveReply('');
      setLiveBusy(true);
      try {
        liveWsRef.current.send(JSON.stringify({ type: 'text', text: clean }));
        return;
      } catch {
        setLiveBusy(false);
      }
    }
    void sendLiveTurn(clean, true, 'text');
  };

  const livePill = () => {
    unlockAudioPlayback();
    if (liveMuted) {
      handleToggleLiveMute();
      return;
    }
    if (liveEngine === 'gemini-live') {
      if (pcmPlayerRef.current?.isPlaying() || liveSpeaking) {
        pcmPlayerRef.current?.interrupt();
        setLiveSpeaking(false);
        setLiveBusy(false);
        setLiveInterrupted(true);
        return;
      }
      pcmPlayerRef.current?.interrupt();
      if (liveVideo || liveScreen) {
        handleSendLiveText('Look at my live camera or screen and help me concisely.');
      } else {
        onToast('Gemini Live is listening — speak anytime or type below.');
      }
      return;
    }
    if (liveBusy || transcribing) return;
    void toggleDictation(true);
  };

  // Clean bottom sheet: ONLY real active attachment tools (Search/Reasoning/Code chips and dead stubs removed).
  const plusItems: SheetItem[] = [
    { id: 'photos', label: 'Photos', icon: sheetIcon.photos, onClick: act(() => photoInputRef.current?.click()) },
    { id: 'camera', label: 'Camera', icon: sheetIcon.camera, onClick: act(openCamera) },
    { id: 'screen', label: 'Screen share', icon: sheetIcon.screen, onClick: act(captureScreenFrame) },
    { id: 'files', label: 'Files', icon: sheetIcon.files, onClick: act(() => fileInputRef.current?.click()) },
  ];

  const livePlusItems: SheetItem[] = [
    { id: 'screen', label: 'Screen share', icon: sheetIcon.screen, onClick: act(toggleLiveScreenShare) },
    { id: 'camera', label: 'Camera', icon: sheetIcon.camera, onClick: act(() => setLiveVideo((v) => !v)) },
    { id: 'photos', label: 'Photos', icon: sheetIcon.photos, onClick: act(() => photoInputRef.current?.click()) },
    { id: 'files', label: 'Files', icon: sheetIcon.files, onClick: act(() => fileInputRef.current?.click()) },
  ];

  return (
    <div className="relative flex h-full min-h-0 flex-col">
      {/* Main Scroll Region (bottom/top scrollbar hidden via .beru-chat-scroller) */}
      <div
        ref={scrollContainerRef}
        onScroll={handleChatScroll}
        onWheel={handleChatWheel}
        onTouchStart={handleChatTouchStart}
        onTouchMove={handleChatTouchMove}
        className="beru-chat-scroller min-h-0 flex-1 overflow-y-auto overscroll-y-contain px-4 py-4 [overflow-anchor:none]"
      >
        <div ref={scrollContentRef} className="mx-auto max-w-3xl space-y-5">
          {incognito && (
            <div className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-100 px-4 py-2.5 text-xs text-slate-700 dark:border-white/10 dark:bg-[#16181F] dark:text-slate-300">
              <span className="flex items-center gap-2">
                <VenetianMask className="h-4 w-4 shrink-0" />
                Incognito active — messages stay in memory only and are never saved to SQLite.
              </span>
              <button
                type="button"
                onClick={onClearIncognito}
                className="rounded-md bg-slate-900 px-2.5 py-1 font-medium text-white hover:bg-slate-800 dark:bg-white dark:text-slate-950 dark:hover:bg-slate-200 whitespace-nowrap"
              >
                Clear
              </button>
            </div>
          )}

          {uncensored && (
            <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-100 px-4 py-2.5 text-xs text-slate-700 dark:border-white/10 dark:bg-[#16181F] dark:text-slate-300">
              <Flame className="h-4 w-4 shrink-0" />
              Direct mode enabled — blunt, minimal-caution tone active while remaining honest and safe.
            </div>
          )}

          {/* Compare View */}
          {subMode === 'compare' && (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Compare Models
                </span>
                <button
                  type="button"
                  onClick={() => onChangeSubMode('chat')}
                  className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-white/10 dark:bg-[#16181F] dark:text-slate-200 dark:hover:bg-white/10"
                >
                  Back to Chat
                </button>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="rounded-xl border border-slate-200 bg-white p-3 dark:border-white/10 dark:bg-[#16181F]">
                  <label className="mb-1.5 block text-xs font-medium text-slate-500">Provider A</label>
                  <select
                    value={compareProviderA}
                    onChange={(e) => setCompareProviderA(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                  >
                    <option value="auto">Auto-Router</option>
                    {providers
                      .filter((p) => p.enabled)
                      .map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name} ({p.defaultModel})
                        </option>
                      ))}
                  </select>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-[#121620]">
                  <label className="mb-1.5 block text-xs font-medium text-slate-500">Provider B</label>
                  <select
                    value={compareProviderB}
                    onChange={(e) => setCompareProviderB(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                  >
                    <option value="auto">Auto-Router</option>
                    {providers
                      .filter((p) => p.enabled)
                      .map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name} ({p.defaultModel})
                        </option>
                      ))}
                  </select>
                </div>
              </div>

              {compareResult && (
                <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                  {[compareResult.left, compareResult.right].map((side, idx) => (
                    <div
                      key={idx}
                      className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-[#121620]"
                    >
                      <div className="mb-3 flex items-center justify-between border-b border-slate-100 pb-2 text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
                        <span className="font-medium text-slate-800 dark:text-slate-200">
                          {side.providerName || `Side ${idx === 0 ? 'A' : 'B'}`} · {side.model || ''}
                        </span>
                        <span className="font-mono tabular-nums">{side.latencyMs}ms</span>
                      </div>
                      {side.ok ? (
                        <MarkdownView
                          content={side.reply || ''}
                          onOpenInCodeStudio={onOpenInCodeStudio}
                          onToast={(m) => onToast(m)}
                        />
                      ) : (
                        <p className="text-sm text-rose-600 dark:text-rose-400">{side.error}</p>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Direct Primary Agent Tool Loop View */}
          {subMode === 'agent' && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Agent Tool Loop
                </span>
                <button
                  type="button"
                  onClick={() => onChangeSubMode('chat')}
                  className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-white/10 dark:bg-[#16181F] dark:text-slate-200 dark:hover:bg-white/10"
                >
                  Back to Chat
                </button>
              </div>
              {agentSteps.length === 0 && !agentAnswer && !pendingApproval && (
                <div className="rounded-2xl border border-slate-200 bg-white p-6 text-sm text-slate-600 dark:border-white/10 dark:bg-[#16181F] dark:text-slate-300">
                  <p className="font-display text-base font-semibold text-slate-900 dark:text-white">
                    Primary Agentic Control
                  </p>
                  <p className="mt-1">
                    Beru manages workflows, Android UI hierarchy inspection, touch/gesture execution, vector memory
                    search, live API fetching, and JS execution directly.
                  </p>
                </div>
              )}

              {agentSteps.map((s, idx) => (
                <div
                  key={idx}
                  className="rounded-xl border border-slate-200 bg-white p-3.5 text-xs dark:border-white/10 dark:bg-[#16181F]"
                >
                  <div className="mb-1 flex flex-wrap items-center gap-2 text-slate-500 dark:text-slate-400">
                    <span className="font-mono font-semibold text-slate-700 dark:text-slate-200">
                      Step {s.step || '·'}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{s.kind.replace('_', ' ')}</span>
                    {s.tool && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono text-indigo-600 dark:text-indigo-400">{s.tool}</span>
                      </>
                    )}
                    {typeof s.durationMs === 'number' && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">{s.durationMs}ms</span>
                      </>
                    )}
                  </div>
                  {s.text && <p className="text-slate-700 dark:text-slate-300">{s.text}</p>}
                  {s.args && (
                    <pre className="mt-1.5 overflow-x-auto rounded bg-slate-100 p-2 font-mono text-[11px] text-slate-800 dark:bg-slate-900 dark:text-slate-200">
                      {JSON.stringify(s.args, null, 2)}
                    </pre>
                  )}
                  {s.output && (
                    <pre className="mt-1.5 overflow-x-auto whitespace-pre-wrap rounded bg-emerald-50/70 p-2 font-mono text-[11px] text-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200">
                      {s.output}
                    </pre>
                  )}
                  {s.error && <p className="mt-1 text-rose-600 dark:text-rose-400">{s.error}</p>}
                </div>
              ))}

              {pendingApproval && (
                <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 dark:border-amber-700/70 dark:bg-amber-950/30">
                  <div className="flex items-start gap-3">
                    <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-amber-600 dark:text-amber-400" />
                    <div className="flex-1">
                      <p className="text-sm font-semibold text-amber-900 dark:text-amber-100">
                        Approval required: {pendingApproval.tool}
                      </p>
                      <p className="mt-1 text-xs text-amber-800 dark:text-amber-200">{pendingApproval.reason}</p>
                      <pre className="mt-2 overflow-x-auto rounded-lg bg-white/80 p-2.5 font-mono text-xs text-slate-900 dark:bg-slate-900 dark:text-slate-100">
                        {JSON.stringify(pendingApproval.args, null, 2)}
                      </pre>
                      <div className="mt-3 flex gap-2">
                        <button
                          type="button"
                          onClick={() => handleApprovalDecision(true)}
                          className="rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-emerald-500"
                        >
                          Approve & Execute
                        </button>
                        <button
                          type="button"
                          onClick={() => handleApprovalDecision(false)}
                          className="rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                        >
                          Deny
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {agentAnswer && (
                <div className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#121620]">
                  <MarkdownView
                    content={agentAnswer}
                    onOpenInCodeStudio={onOpenInCodeStudio}
                    onToast={(m) => onToast(m)}
                  />
                </div>
              )}
            </div>
          )}

          {/* Chat Welcome */}
          {subMode === 'chat' && messages.length === 0 && <HomeHero name={userName} notificationsOpen={notificationsOpen} />}

          {/* Neutral Solid Chat Messages + Persistent Interactive Actions */}
          {subMode === 'chat' &&
            messages.map((m, idx) =>
              m.role === 'user' ? (
                <div key={m.id} className="flex flex-col items-end gap-1.5">
                  <div className="max-w-[85%] rounded-2xl border border-slate-300/70 bg-slate-200 px-4 py-3 text-[15px] leading-relaxed text-slate-900 dark:border-white/10 dark:bg-[#1E2028] dark:text-slate-100 sm:max-w-[82%]">
                    {m.input_mode === 'voice' && (
                      <div
                        data-testid="msg-voice-badge"
                        className="mb-1 inline-flex items-center gap-1 rounded-md bg-slate-300/60 px-1.5 py-0.5 text-[10px] font-medium text-slate-700 dark:bg-white/10 dark:text-slate-300"
                      >
                        <Mic className="h-2.5 w-2.5" />
                        <span>Spoken</span>
                        {m.created_at && (
                          <span className="font-mono opacity-75">
                            · {new Date(m.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                          </span>
                        )}
                      </div>
                    )}
                    {m.attachments && m.attachments.length > 0 && (
                      <div className="mb-1.5 flex flex-wrap gap-2 text-xs text-slate-600 dark:text-slate-400">
                        {m.attachments.map((a, aIdx) => (
                          <span key={aIdx} className="underline decoration-slate-400/60">
                            {a.name}
                          </span>
                        ))}
                      </div>
                    )}
                    {editingId === m.id ? (
                      <div className="min-w-[240px] space-y-2 sm:min-w-[360px]">
                        <textarea
                          value={editDraft}
                          onChange={(e) => setEditDraft(e.target.value)}
                          rows={3}
                          aria-label="Edit user message"
                          className="w-full resize-y rounded-xl border border-slate-300 bg-white p-2.5 text-sm text-slate-900 outline-none focus:border-slate-500 dark:border-white/15 dark:bg-[#12141A] dark:text-slate-100"
                        />
                        <div className="flex flex-wrap justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingId(null);
                              setEditDraft('');
                            }}
                            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-white/15 dark:bg-[#16181F] dark:text-slate-300"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            disabled={streaming}
                            onClick={() => handleSaveEdit(idx, false)}
                            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-800 hover:bg-slate-100 disabled:opacity-50 dark:border-white/15 dark:bg-[#16181F] dark:text-slate-200"
                          >
                            Save
                          </button>
                          <button
                            type="button"
                            disabled={streaming}
                            onClick={() => handleSaveEdit(idx, true)}
                            className="rounded-lg bg-slate-900 px-3 py-1 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-white dark:text-slate-950"
                          >
                            Save & Resend
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="whitespace-pre-wrap">{m.content}</div>
                    )}
                  </div>

                  {editingId !== m.id && m.content && (
                    <div className="flex items-center gap-1 pr-1">
                      <button
                        type="button"
                        onClick={() => handleCopyMessage(m.id, m.content)}
                        aria-label="Copy message"
                        className="inline-flex min-h-[30px] items-center gap-1 rounded-lg px-2 py-1 text-xs text-slate-500 transition-colors hover:bg-slate-200/70 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-white/10 dark:hover:text-white"
                      >
                        {copiedId === m.id ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                        <span>{copiedId === m.id ? 'Copied' : 'Copy'}</span>
                      </button>
                      <button
                        type="button"
                        disabled={streaming}
                        onClick={() => {
                          setEditingId(m.id);
                          setEditDraft(m.content);
                        }}
                        aria-label="Edit message"
                        className="inline-flex min-h-[30px] items-center gap-1 rounded-lg px-2 py-1 text-xs text-slate-500 transition-colors hover:bg-slate-200/70 hover:text-slate-900 disabled:opacity-40 dark:text-slate-400 dark:hover:bg-white/10 dark:hover:text-white"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                        <span>Edit</span>
                      </button>
                      <button
                        type="button"
                        disabled={streaming}
                        onClick={() => handleReloadMessage(idx)}
                        aria-label="Reload response"
                        className="inline-flex min-h-[30px] items-center gap-1 rounded-lg px-2 py-1 text-xs text-slate-500 transition-colors hover:bg-slate-200/70 hover:text-slate-900 disabled:opacity-40 dark:text-slate-400 dark:hover:bg-white/10 dark:hover:text-white"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        <span>Reload</span>
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                <div
                  key={m.id}
                  className="space-y-2.5 rounded-2xl border border-slate-200/90 bg-white px-4 py-3.5 text-slate-900 dark:border-white/10 dark:bg-[#16181F] dark:text-slate-100"
                >
                  {m.input_mode === 'voice' && (
                    <div
                      data-testid="msg-voice-badge"
                      className="inline-flex items-center gap-1 rounded-md bg-indigo-500/10 px-2 py-0.5 text-[10px] font-medium text-indigo-600 dark:text-indigo-300"
                    >
                      <Volume2 className="h-2.5 w-2.5" />
                      <span>Voice Reply{m.voice_meta?.voiceLabel ? ` · ${m.voice_meta.voiceLabel}` : ''}</span>
                      {m.created_at && (
                        <span className="font-mono opacity-75">
                          · {new Date(m.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                        </span>
                      )}
                    </div>
                  )}
                  {!m.content && m.steps && m.steps.length > 0 && (
                    <ThinkingProgress steps={m.steps} thoughtMs={m.thoughtMs} />
                  )}

                  {m.reasoning && (
                    <details className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs dark:border-white/10 dark:bg-[#111319]">
                      <summary className="cursor-pointer font-medium text-slate-600 dark:text-slate-300">
                        Reasoning trace
                      </summary>
                      <pre className="mt-2 whitespace-pre-wrap font-mono text-[12px] text-slate-600 dark:text-slate-400">
                        {m.reasoning}
                      </pre>
                    </details>
                  )}

                  {editingId === m.id ? (
                    <div className="space-y-2">
                      <textarea
                        value={editDraft}
                        onChange={(e) => setEditDraft(e.target.value)}
                        rows={5}
                        aria-label="Edit assistant response"
                        className="w-full resize-y rounded-xl border border-slate-300 bg-slate-50 p-3 text-sm text-slate-900 outline-none focus:border-slate-500 dark:border-white/15 dark:bg-[#101218] dark:text-slate-100"
                      />
                      <div className="flex justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingId(null);
                            setEditDraft('');
                          }}
                          className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-white/15 dark:bg-[#1E2028] dark:text-slate-300"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          disabled={streaming}
                          onClick={() => handleSaveEdit(idx, false)}
                          className="rounded-lg bg-slate-900 px-3 py-1 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-white dark:text-slate-950"
                        >
                          Save
                        </button>
                      </div>
                    </div>
                  ) : m.content ? (
                    <MarkdownView
                      content={m.content}
                      onOpenInCodeStudio={onOpenInCodeStudio}
                      onToast={(msg) => onToast(msg)}
                    />
                  ) : m.steps && m.steps.length > 0 ? null : (
                    <FuturisticLoader text="Generating response…" size="sm" />
                  )}

                  {m.citations && m.citations.length > 0 && <SourceTable citations={m.citations} />}

                  {m.content && editingId !== m.id && (
                    <div className="flex flex-wrap items-center gap-1 pt-1">
                      <button
                        type="button"
                        onClick={() => handleCopyMessage(m.id, m.content)}
                        aria-label="Copy response"
                        className="inline-flex min-h-[32px] items-center gap-1 rounded-lg px-2 py-1 text-xs text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-white/10 dark:hover:text-white"
                      >
                        {copiedId === m.id ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                        <span>{copiedId === m.id ? 'Copied' : 'Copy'}</span>
                      </button>
                      <button
                        type="button"
                        disabled={streaming}
                        onClick={() => handleReloadMessage(idx)}
                        aria-label="Reload response"
                        className="inline-flex min-h-[32px] items-center gap-1 rounded-lg px-2 py-1 text-xs text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 disabled:opacity-40 dark:text-slate-400 dark:hover:bg-white/10 dark:hover:text-white"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        <span>Reload</span>
                      </button>
                      <button
                        type="button"
                        disabled={streaming}
                        onClick={() => {
                          setEditingId(m.id);
                          setEditDraft(m.content);
                        }}
                        aria-label="Edit response"
                        className="inline-flex min-h-[32px] items-center gap-1 rounded-lg px-2 py-1 text-xs text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 disabled:opacity-40 dark:text-slate-400 dark:hover:bg-white/10 dark:hover:text-white"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                        <span>Edit</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onSpeakText(m.content)}
                        aria-label="Speak response"
                        className="inline-flex min-h-[32px] items-center gap-1 rounded-lg px-2 py-1 text-xs text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-white/10 dark:hover:text-white"
                      >
                        <Volume2 className="h-3.5 w-3.5" />
                        <span>Speak</span>
                      </button>
                    </div>
                  )}
                </div>
              )
            )}
          <div ref={scrollEndRef} className="h-3 shrink-0" />
        </div>
      </div>

      {/* Sticky Keyboard-Resilient Input Wrapper */}
      <div className="sticky bottom-0 z-20 shrink-0 relative border-t border-slate-200/70 bg-slate-50/95 px-3 pb-[calc(0.75rem+env(safe-area-inset-bottom,0px))] pt-2 backdrop-blur-sm dark:border-white/5 dark:bg-[#0B0D12]/95">
        <div
          className={`pointer-events-none absolute inset-x-0 -top-11 z-20 flex justify-center px-3 transition-all duration-200 ${
            showScrollToBottom ? 'translate-y-0 opacity-100' : 'translate-y-2 opacity-0'
          }`}
          aria-hidden={!showScrollToBottom}
        >
          <button
            type="button"
            tabIndex={showScrollToBottom ? 0 : -1}
            onClick={handleJumpToBottom}
            aria-label="Scroll to latest message"
            className="pointer-events-auto inline-flex items-center gap-1.5 rounded-xl border border-slate-200/90 bg-white/95 px-3 py-1.5 text-xs font-medium text-slate-700 shadow-md backdrop-blur-md transition-colors hover:bg-slate-50 hover:text-slate-900 active:scale-95 dark:border-white/15 dark:bg-[#1B1E28]/95 dark:text-slate-200 dark:hover:bg-[#232735] dark:hover:text-white"
          >
            <ArrowDown className="h-3.5 w-3.5" />
            <span>{streaming ? 'Follow answer' : 'Scroll to latest'}</span>
          </button>
        </div>
        <div className="mx-auto max-w-3xl">
          {attachments.length > 0 && (
            <div className="mb-2 flex flex-wrap gap-2">
              {attachments.map((att, idx) => (
                <div
                  key={idx}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-slate-200 px-3 py-1.5 text-xs text-slate-800 dark:bg-[#1E1F24] dark:text-slate-200 dark:ring-1 dark:ring-white/10"
                >
                  <ImageIcon className="h-3.5 w-3.5" />
                  <span className="max-w-[160px] truncate">{att.name}</span>
                  <button
                    type="button"
                    onClick={() => setAttachments((prev) => prev.filter((_, i) => i !== idx))}
                    aria-label="Remove attachment"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
          <PromptBar
            value={input}
            onChange={(nextVal) => {
              dictationBaseInputRef.current = nextVal;
              setInput(nextVal);
            }}
            onSend={handleSend}
            onPlus={() => setPlusOpen(true)}
            onMic={() => {
              unlockAudioPlayback();
              void toggleDictation(false);
            }}
            onLive={() => {
              unlockAudioPlayback();
              setLiveOpen(true);
            }}
            onStop={() => abortRef.current?.abort()}
            streaming={streaming}
            dictating={dictating}
            transcribing={transcribing}
            rightControls={
              <button
                type="button"
                role="switch"
                aria-checked={autoScrollEnabled}
                aria-label="Toggle auto-scroll to latest message"
                onClick={() => void handleToggleAutoScroll()}
                title={
                  autoScrollEnabled
                    ? 'Auto-scroll on: follows new streaming content'
                    : 'Auto-scroll off: keeps your current scroll position'
                }
                className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-white/10 dark:hover:text-white whitespace-nowrap"
              >
                <span
                  className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors ${
                    autoScrollEnabled ? 'bg-indigo-600' : 'bg-slate-300 dark:bg-slate-700'
                  }`}
                >
                  <span
                    className={`inline-block h-3 w-3 rounded-full bg-white shadow transition-transform ${
                      autoScrollEnabled ? 'translate-x-[14px]' : 'translate-x-[2px]'
                    }`}
                  />
                </span>
                <span className="hidden sm:inline">Auto-scroll</span>
                <span className="sm:hidden">Scroll</span>
              </button>
            }
            placeholder={
              subMode === 'compare'
                ? 'Enter one prompt to compare both providers…'
                : subMode === 'agent'
                  ? 'Give Primary Agent a workflow, screen command, or tool goal…'
                  : activeFolderName
                    ? `Ask Beru in ${activeFolderName}…`
                    : agenticMode
                      ? 'Ask Beru (auto-routes by intent)…'
                      : 'Ask Beru directly…'
            }
          />
        </div>
      </div>

      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept="image/*,.pdf,.txt,.md,.json,.csv,.js,.ts,.tsx,.py,.html,.css"
        onChange={handleFileSelect}
        className="hidden"
      />
      <input ref={photoInputRef} type="file" multiple accept="image/*" onChange={handleFileSelect} className="hidden" />
      <PlusSheet open={plusOpen} onClose={() => setPlusOpen(false)} items={plusItems} />

      <AccessibilityInspectorModal
        open={inspectorOpen}
        onClose={() => setInspectorOpen(false)}
        selectedProviderId={selectedProviderId}
        selectedModel={selectedModel}
        onToast={onToast}
      />

      <LiveMode
        open={liveOpen}
        onClose={closeLive}
        state={
          liveEngine === 'gemini-live'
            ? liveSpeaking
              ? 'speaking'
              : liveBusy
                ? 'thinking'
                : liveMuted
                  ? 'idle'
                  : 'listening'
            : dictating
              ? 'listening'
              : transcribing || liveBusy
                ? 'thinking'
                : 'idle'
        }
        liveEngine={liveEngine}
        voiceGender={settings.voiceGender}
        voiceLabel={
          liveResolvedVoiceLabel ||
          (liveEngine === 'gemini-live'
            ? voiceCaps?.activeLive?.voiceLabel
            : voiceCaps?.activeTts?.voiceLabel) ||
          (settings.voiceGender === 'male' ? 'Male Voice' : 'Female Voice')
        }
        onChangeVoiceGender={
          onUpdateSettings
            ? (g) => {
                void onUpdateSettings({ voiceGender: g });
              }
            : undefined
        }
        syncStatus={liveSyncStatus}
        savedTurnCount={liveSavedTurnCount}
        muted={liveMuted}
        onToggleMute={handleToggleLiveMute}
        videoOn={liveVideo}
        onToggleVideo={() => setLiveVideo((v) => !v)}
        screenOn={liveScreen}
        onToggleScreen={toggleLiveScreenShare}
        onFlip={() => setLiveFacing((f) => (f === 'user' ? 'environment' : 'user'))}
        videoRef={liveVideoRef}
        speakerOn={liveSpeaker}
        onToggleSpeaker={() => {
          unlockAudioPlayback();
          const next = !liveSpeaker;
          setLiveSpeaker(next);
          pcmPlayerRef.current?.setMuted(!next);
          if (!next) {
            setLiveSpeaking(false);
            window.speechSynthesis?.cancel();
          }
        }}
        onPill={livePill}
        onSendLiveText={handleSendLiveText}
        onAnalyzeFrame={() => {
          unlockAudioPlayback();
          if (liveEngine === 'gemini-live') {
            handleSendLiveText(
              'Inspect what is visible on this screen/camera frame right now, troubleshoot any issue you spot, and guide me concisely.'
            );
          } else {
            void sendLiveTurn(
              'Inspect what is visible on this screen/camera frame right now, troubleshoot any issue you spot, and guide me concisely.',
              true,
              'text'
            );
          }
        }}
        autoWatch={liveAutoWatch}
        onToggleAutoWatch={() => setLiveAutoWatch((v) => !v)}
        onPlus={() => setLivePlusOpen(true)}
        plusOpen={livePlusOpen}
        onPlusClose={() => setLivePlusOpen(false)}
        plusItems={livePlusItems}
        rtcState={rtcState}
        rtcRttMs={rtcRttMs}
        liveTranscript={liveTranscript}
        liveReply={liveReply}
        liveTurns={liveTurns}
        liveInterrupted={liveInterrupted}
        micLevel={liveMicLevel}
        outputLevel={liveOutputLevel}
        permissionError={livePermissionError}
        onRetryMedia={retryLiveMedia}
      />

      {/* Camera Modal */}
      {cameraOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
          <div className="w-full max-w-lg rounded-2xl border border-slate-700 bg-slate-900 p-4">
            <div className="mb-3 flex items-center justify-between text-sm font-semibold text-white">
              <span>Camera Capture</span>
              <button type="button" onClick={stopCamera} className="text-slate-400 hover:text-white">
                <X className="h-5 w-5" />
              </button>
            </div>
            <video ref={videoRef} autoPlay playsInline className="w-full rounded-xl bg-black" />
            <div className="mt-3 flex justify-end gap-2">
              <button
                type="button"
                onClick={stopCamera}
                className="rounded-lg border border-slate-700 px-3.5 py-2 text-xs font-medium text-slate-200"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={captureCameraFrame}
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-100 px-4 py-2 text-xs font-medium text-slate-950 hover:bg-white"
              >
                <Check className="h-4 w-4" />
                Capture Photo
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
