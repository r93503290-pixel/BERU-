/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  Activity,
  AudioLines,
  Bot,
  ChevronDown,
  Clock,
  Code2,
  Command,
  Cpu,
  Flame,
  History,
  Image as ImageIcon,
  Languages,
  LogOut,
  Menu,
  Mic,
  Plug,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Shield,
  VenetianMask,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { translate } from './i18n';
import { apiFetch, setInMemoryAuthToken, SYNC_CLIENT_ID } from './utils/api';
import { buildCustomAccentCssVars, CUSTOM_ACCENT_CSS_VAR_KEYS } from './utils/contrast';
import {
  resolvePostSetupView,
  sanitizePostSetupWorkspaceStorage,
  VALID_WORKSPACE_VIEWS,
} from './utils/navigationState';
import { ariseWakeWordService } from './utils/ariseWakeWord';
import { speakTextUnified, unlockAudioPlayback } from './utils/voiceAudio';
import { useRealtimeSync, type RealtimeEventPayload } from './hooks/useRealtimeSync';
import { playNotificationChime, usePushNotifications } from './hooks/usePushNotifications';
import type {
  AgentItem,
  AgentToolSpec,
  AssetItem,
  AuditLogItem,
  AutomationItem,
  ChatMessage,
  ConversationSummary,
  FolderItem,
  KeyRotationPolicy,
  MemoryItem,
  NotificationItem,
  NotificationPreferences,
  ProviderItem,
  ServerInfo,
  UsageStats,
  UserProfile,
  UserSettings,
  VoiceHistoryItem,
  WorkspaceView,
} from './types';
import { AuthScreen } from './components/AuthScreen';
import { FirstRunApiSetup } from './components/FirstRunApiSetup';
import { ChatWorkspace } from './components/ChatWorkspace';
import { AgentStudioWorkspace } from './components/AgentStudioWorkspace';
import { HistoryWorkspace } from './components/HistoryWorkspace';
import { CodeStudioWorkspace } from './components/CodeStudioWorkspace';
import { VoiceStudioWorkspace } from './components/VoiceStudioWorkspace';
import { VoiceHistoryWorkspace } from './components/VoiceHistoryWorkspace';
import {
  ImageStudioWorkspace,
  ResearchWorkspace,
  TranslateWorkspace,
} from './components/ResearchTranslateImageWorkspaces';
import { ApiManagerWorkspace, AutomationsWorkspace, SettingsHub } from './components/OpsWorkspaces';
import { NotificationCenter } from './components/NotificationCenter';
import { SidebarChats } from './components/SidebarSections';
import { BeruBrandLogo } from './components/GeminiShell';
import { CinematicStartup } from './components/CinematicStartup';

const DEFAULT_SETTINGS: UserSettings = {
  language: 'en',
  theme: 'dark',
  accentColor: 'violet',
  customAccentHex: '#8b5cf6',
  voiceGender: 'female',
  voiceLang: 'en-US',
  voiceName: '',
  voiceRate: 1.0,
  voicePitch: 1.0,
  autoSpeakReplies: false,
  voiceAutoListen: true,
  ttsEngine: 'auto',
  sttEngine: 'auto',
  autoRouter: true,
  safetyLevel: 'standard',
  rawMode: false,
  directMode: false,
  memoryEnabled: true,
  defaultProviderId: '',
  responseLanguage: 'auto',
  maxTokens: 2048,
  temperature: 0.7,
  agentStyle: 'self_correcting',
  systemPrompt: '',
  autoScroll: true,
  researchTimeoutSec: 120,
  researchMaxCostUsd: 0.5,
  researchMaxSources: 12,
};

const EMPTY_STATS: UsageStats = {
  messageCount: 0,
  tokensIn: 0,
  tokensOut: 0,
  avgLatencyMs: 0,
  conversations: 0,
  assets: 0,
  memories: 0,
  automations: 0,
  byProvider: [],
  daily: [],
};

const DEFAULT_SERVER_INFO: ServerInfo = {
  version: '2.0.0',
  encryption: 'AES-256-GCM',
  storage: 'node:sqlite',
  geminiSystemReady: false,
  googleClientIdConfigured: false,
};

const DEFAULT_ROTATION_POLICY: KeyRotationPolicy = {
  enabled: true,
  strategy: 'priority_failover',
  cooldownSeconds: 60,
  maxCyclesPerRequest: 4,
  rotateOnHttp429: true,
  rotateOnQuotaExhausted: true,
  rotateOnTransient5xx: true,
  rotateOnAuthFailure: true,
  backupProviderIds: [],
  notifyOnRotation: true,
};

const STARTER_CODE = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <style>
    body {
      margin: 0;
      min-height: 100vh;
      display: grid;
      place-items: center;
      font-family: system-ui, -apple-system, sans-serif;
      background: #0f172a;
      color: #f8fafc;
    }
    .card {
      padding: 24px 28px;
      border-radius: 16px;
      border: 1px solid #1e293b;
      background: #111827;
      text-align: center;
      max-width: 340px;
    }
    button {
      margin-top: 14px;
      padding: 8px 16px;
      border-radius: 8px;
      border: 0;
      background: #4f46e5;
      color: white;
      font-weight: 600;
      cursor: pointer;
    }
  </style>
</head>
<body>
  <div class="card">
    <h2 style="margin:0 0 8px">Beru Code Studio</h2>
    <p id="status" style="margin:0;color:#94a3b8;font-size:14px">Sandboxed live HTML preview ready.</p>
    <button onclick="tick()">Clicks: <span id="count">0</span></button>
  </div>
  <script>
    let n = 0;
    function tick() {
      n += 1;
      document.getElementById('count').textContent = String(n);
    }
  </script>
</body>
</html>`;

const DEFAULT_NOTIFICATION_PREFS: NotificationPreferences = {
  enabled: true,
  desktopPush: true,
  inAppToast: true,
  soundEnabled: true,
  quietHoursEnabled: false,
  quietStart: '22:00',
  quietEnd: '07:00',
  timezoneOffsetMin: 0,
  categories: {
    automations: { enabled: true, push: true, inApp: true },
    agent_approvals: { enabled: true, push: true, inApp: true },
    agent_runs: { enabled: true, push: true, inApp: true },
    chat_replies: { enabled: false, push: false, inApp: true },
    security_auth: { enabled: true, push: true, inApp: true },
    realtime_sync: { enabled: false, push: false, inApp: false },
  },
};

interface BootstrapResponse {
  user: UserProfile;
  sessionId?: string;
  settings: UserSettings;
  providers: ProviderItem[];
  rotationPolicy?: KeyRotationPolicy;
  conversations: ConversationSummary[];
  folders?: FolderItem[];
  memories: MemoryItem[];
  automations: AutomationItem[];
  assets: AssetItem[];
  voiceHistory?: VoiceHistoryItem[];
  auditLogs: AuditLogItem[];
  agents?: AgentItem[];
  agentToolCatalog?: AgentToolSpec[];
  stats: UsageStats;
  notifications?: NotificationItem[];
  unreadNotificationCount?: number;
  notificationPreferences?: NotificationPreferences;
  server: ServerInfo;
}

export default function App() {
  const [booting, setBooting] = useState(true);
  const [splashComplete, setSplashComplete] = useState(false);
  const [googleClientId, setGoogleClientId] = useState('');
  const [hasUsers, setHasUsers] = useState(true);

  const handleStartupComplete = useCallback(() => {
    setSplashComplete(true);
  }, []);

  const [user, setUser] = useState<UserProfile | null>(null);
  const [settings, setSettings] = useState<UserSettings>(DEFAULT_SETTINGS);
  const [providers, setProviders] = useState<ProviderItem[]>([]);
  const [rotationPolicy, setRotationPolicy] = useState<KeyRotationPolicy>(DEFAULT_ROTATION_POLICY);
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [folders, setFolders] = useState<FolderItem[]>([]);
  const [memories, setMemories] = useState<MemoryItem[]>([]);
  const [automations, setAutomations] = useState<AutomationItem[]>([]);
  const [assets, setAssets] = useState<AssetItem[]>([]);
  const [voiceHistory, setVoiceHistory] = useState<VoiceHistoryItem[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogItem[]>([]);
  const [agents, setAgents] = useState<AgentItem[]>([]);
  const [agentToolCatalog, setAgentToolCatalog] = useState<AgentToolSpec[]>([]);
  const [stats, setStats] = useState<UsageStats>(EMPTY_STATS);
  const [serverInfo, setServerInfo] = useState<ServerInfo>(DEFAULT_SERVER_INFO);

  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [unreadNotificationCount, setUnreadNotificationCount] = useState(0);
  const [notificationPreferences, setNotificationPreferences] = useState<NotificationPreferences>(
    DEFAULT_NOTIFICATION_PREFS
  );
  const [settingsSubTab, setSettingsSubTab] = useState<'general' | 'account' | 'notifications'>('general');
  const [sessionsRefreshNonce, setSessionsRefreshNonce] = useState(0);
  const [researchInitialRunId, setResearchInitialRunId] = useState<string | null>(null);
  const [researchSyncNonce, setResearchSyncNonce] = useState(0);

  const [view, setView] = useState<WorkspaceView>('chat');
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(min-width: 1024px)').matches
      : true
  );
  const prefersReducedMotion = useReducedMotion();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteQuery, setPaletteQuery] = useState('');

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(min-width: 1024px)');
    const sync = () => setIsDesktop(mq.matches);
    sync();
    mq.addEventListener?.('change', sync);
    return () => mq.removeEventListener?.('change', sync);
  }, []);

  useEffect(() => {
    if (isDesktop || !sidebarOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSidebarOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isDesktop, sidebarOpen]);

  const [selectedProviderId, setSelectedProviderId] = useState('auto');
  const [selectedModel, setSelectedModel] = useState('');
  const [agenticMode, setAgenticMode] = useState(true);
  const [chatSubMode, setChatSubMode] = useState<'chat' | 'agent' | 'compare'>('chat');
  const [inspectorNonce, setInspectorNonce] = useState(0);
  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(null);
  const [activeConversationId, setActiveConversationId] = useState<string | null>(null);
  const [activeConversationTitle, setActiveConversationTitle] = useState('Beru Chat');
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [incognito, setIncognito] = useState(false);
  const [uncensored, setUncensored] = useState(false);

  const [codeStudioCode, setCodeStudioCode] = useState(STARTER_CODE);
  const [codeStudioLang, setCodeStudioLang] = useState('html');

  const [toast, setToast] = useState<{ msg: string; type: 'ok' | 'err' } | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeStopSpeechRef = useRef<(() => void) | null>(null);
  const sidebarTouchStartRef = useRef<{ x: number; y: number } | null>(null);
  const wsHydratedForUserRef = useRef<string | null>(null);
  const postSetupForcedChatRef = useRef(false);
  const initialUrlHandledRef = useRef(false);
  const [wakeConfig, setWakeConfig] = useState(() => ariseWakeWordService.getConfig());
  const summarizedBackfillUserRef = useRef<string | null>(null);
  const activeConversationIdRef = useRef<string | null>(null);
  activeConversationIdRef.current = activeConversationId;
  const notificationsRef = useRef<NotificationItem[]>([]);
  notificationsRef.current = notifications;

  const showToast = useCallback((msg: string, type: 'ok' | 'err' = 'ok') => {
    setToast({ msg, type });
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), 3600);
  }, []);

  const loadBootstrap = useCallback(async (opts?: { forceChatView?: boolean }) => {
    const data = await apiFetch<BootstrapResponse>('/api/bootstrap');
    setUser(data.user);
    setSettings({ ...DEFAULT_SETTINGS, ...data.settings });
    setProviders(data.providers || []);
    if (data.rotationPolicy) {
      setRotationPolicy({ ...DEFAULT_ROTATION_POLICY, ...data.rotationPolicy });
    }
    setConversations(data.conversations || []);
    setFolders(data.folders || []);
    setMemories(data.memories || []);
    setAutomations(data.automations || []);
    setAssets(data.assets || []);
    setVoiceHistory(data.voiceHistory || []);
    setAuditLogs(data.auditLogs || []);
    setAgents(data.agents || []);
    setAgentToolCatalog(data.agentToolCatalog || []);
    setStats(data.stats || EMPTY_STATS);
    setServerInfo(data.server || DEFAULT_SERVER_INFO);
    setNotifications(data.notifications || []);
    setUnreadNotificationCount(Number(data.unreadNotificationCount || 0));
    if (data.notificationPreferences) {
      setNotificationPreferences(data.notificationPreferences);
    }
    setUncensored(Boolean(data.settings?.directMode ?? data.settings?.rawMode));

    const hasPersonalKey = (data.providers || []).some(
      (p) => p.vendor === 'google' && !p.isSystem && p.enabled && p.hasApiKey
    );

    // Hydrate saved project, conversation, model, and Agentic Mode once per signed-in user session
    const userId = data.user?.id;
    if (opts?.forceChatView) {
      postSetupForcedChatRef.current = true;
      setView('chat');
      setSettingsSubTab('general');
      if (typeof window !== 'undefined') {
        if (userId) sanitizePostSetupWorkspaceStorage(window.localStorage, userId);
        if (window.location.search.includes('view=') || window.location.search.includes('tab=')) {
          const cleanUrl = new URL(window.location.href);
          cleanUrl.searchParams.delete('view');
          cleanUrl.searchParams.delete('tab');
          window.history.replaceState({}, '', cleanUrl.pathname + cleanUrl.search + cleanUrl.hash);
        }
      }
    }

    if (userId && wsHydratedForUserRef.current !== userId) {
      wsHydratedForUserRef.current = userId;
      let restoredProvider = data.settings?.defaultProviderId || 'auto';
      let restoredModel = '';
      try {
        const raw = window.localStorage.getItem(`beru_ws_${userId}`);
        if (raw) {
          const saved = JSON.parse(raw) as Partial<{
            view: WorkspaceView;
            selectedFolderId: string | null;
            activeConversationId: string | null;
            selectedProviderId: string;
            selectedModel: string;
            agenticMode: boolean;
          }>;
          const nextView = resolvePostSetupView({
            savedView: saved.view,
            forceChatView: opts?.forceChatView,
            hasPersonalGeminiKey: hasPersonalKey,
          });
          setView(nextView);
          if (typeof saved.agenticMode === 'boolean') {
            setAgenticMode(saved.agenticMode);
          }
          if (saved.selectedFolderId && (data.folders || []).some((f) => f.id === saved.selectedFolderId)) {
            setSelectedFolderId(saved.selectedFolderId);
          } else {
            setSelectedFolderId(null);
          }
          if (
            saved.selectedProviderId &&
            (saved.selectedProviderId === 'auto' ||
              (data.providers || []).some((p) => p.id === saved.selectedProviderId && p.enabled))
          ) {
            restoredProvider = saved.selectedProviderId;
            if (typeof saved.selectedModel === 'string') {
              restoredModel = saved.selectedModel;
            }
          }
          if (
            saved.activeConversationId &&
            (data.conversations || []).some((c) => c.id === saved.activeConversationId)
          ) {
            try {
              const convRes = await apiFetch<{
                conversation: { id: string; title: string; messages: ChatMessage[] };
              }>(`/api/conversations/${encodeURIComponent(saved.activeConversationId)}`);
              setActiveConversationId(convRes.conversation.id);
              setActiveConversationTitle(convRes.conversation.title || 'Conversation');
              setMessages(convRes.conversation.messages || []);
            } catch {
              // ignore stale conversation restore
            }
          }
        }
      } catch {
        // ignore storage parse failure
      }
      setSelectedProviderId(restoredProvider);
      setSelectedModel(restoredModel);
    }

    if (userId && summarizedBackfillUserRef.current !== userId) {
      summarizedBackfillUserRef.current = userId;
      const missingIds = (data.conversations || [])
        .filter((c) => !c.summary || !c.summary.trim())
        .slice(0, 5)
        .map((c) => c.id);
      if (missingIds.length > 0) {
        void apiFetch<{ updated?: ConversationSummary[] }>('/api/conversations/summarize-missing', {
          method: 'POST',
          body: JSON.stringify({ ids: missingIds }),
        })
          .then((res) => {
            if (res.updated && res.updated.length > 0) {
              const map = new Map(res.updated.map((u) => [u.id, u]));
              setConversations((prev) => prev.map((c) => map.get(c.id) || c));
            }
          })
          .catch(() => {
            // background backfill should not interrupt workspace startup
          });
      }
    }
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const cfg = await apiFetch<{ googleClientId: string; hasUsers: boolean }>('/api/auth/config');
        if (active) {
          setGoogleClientId(cfg.googleClientId || '');
          setHasUsers(Boolean(cfg.hasUsers));
        }
      } catch {
        // ignore config probe error
      }
      try {
        await loadBootstrap();
      } catch {
        if (active) setUser(null);
      } finally {
        if (active) setBooting(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [loadBootstrap]);

  // Persist workspace selection (active Project, Conversation, Model, Agentic Mode, View) per user
  useEffect(() => {
    if (!user?.id || wsHydratedForUserRef.current !== user.id) return;
    try {
      const payload = {
        view,
        selectedFolderId,
        activeConversationId: incognito ? null : activeConversationId,
        selectedProviderId,
        selectedModel,
        agenticMode,
      };
      window.localStorage.setItem(`beru_ws_${user.id}`, JSON.stringify(payload));
    } catch {
      // ignore storage quota errors
    }
  }, [user?.id, view, selectedFolderId, activeConversationId, selectedProviderId, selectedModel, agenticMode, incognito]);

  // Sync dark/light theme, accent color (preset or custom hex), & RTL language direction cleanly
  useEffect(() => {
    const root = document.documentElement;
    const accent = settings.accentColor || 'violet';
    root.classList.toggle('dark', settings.theme === 'dark');
    root.dataset.accent = accent;
    if (accent === 'custom') {
      const vars = buildCustomAccentCssVars(settings.customAccentHex);
      for (const [key, val] of Object.entries(vars)) {
        root.style.setProperty(key, val);
      }
    } else {
      for (const key of CUSTOM_ACCENT_CSS_VAR_KEYS) {
        root.style.removeProperty(key);
      }
    }
    root.dir = translate(settings.language, 'dir') === 'rtl' ? 'rtl' : 'ltr';
    root.lang = settings.language || 'en';
  }, [settings.theme, settings.accentColor, settings.customAccentHex, settings.language]);

  // Only align selectedProviderId to settings.defaultProviderId when settings change after hydration
  const prevDefaultProviderRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (prevDefaultProviderRef.current === undefined) {
      prevDefaultProviderRef.current = settings.defaultProviderId;
      return;
    }
    if (prevDefaultProviderRef.current !== settings.defaultProviderId) {
      prevDefaultProviderRef.current = settings.defaultProviderId;
      setSelectedProviderId(settings.defaultProviderId || 'auto');
      setSelectedModel('');
    }
  }, [settings.defaultProviderId]);

  // Global Cmd+K / Ctrl+K command palette shortcut
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
        setPaletteQuery('');
      } else if (e.key === 'Escape') {
        setPaletteOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const refreshData = useCallback(async () => {
    try {
      await loadBootstrap();
    } catch {
      // ignore transient refresh failure
    }
  }, [loadBootstrap]);

  const refreshProviders = useCallback(async () => {
    try {
      const res = await apiFetch<{ providers: ProviderItem[] }>('/api/providers');
      setProviders(res.providers || []);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to refresh providers.', 'err');
    }
  }, [showToast]);

  const refreshStatsAndAudit = useCallback(async () => {
    try {
      const [sRes, aRes] = await Promise.all([
        apiFetch<{ stats: UsageStats }>('/api/stats'),
        apiFetch<{ auditLogs: AuditLogItem[] }>('/api/audit'),
      ]);
      setStats(sRes.stats);
      setAuditLogs(aRes.auditLogs);
    } catch {
      // ignore
    }
  }, []);

  const refreshHealth = useCallback(async () => {
    try {
      const res = await apiFetch<{
        version: string;
        encryption: string;
        storage: string;
        geminiSystemReady: boolean;
        googleClientIdConfigured: boolean;
      }>('/api/health');
      setServerInfo({
        version: res.version,
        encryption: res.encryption,
        storage: res.storage,
        geminiSystemReady: res.geminiSystemReady,
        googleClientIdConfigured: res.googleClientIdConfigured,
      });
      showToast('Server health refreshed.');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Health check failed.', 'err');
    }
  }, [showToast]);

  const handleUpdateSettings = useCallback(async (patch: Partial<UserSettings>) => {
    const res = await apiFetch<{ settings: UserSettings }>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(patch),
    });
    setSettings(res.settings);
    if (patch.directMode !== undefined || patch.rawMode !== undefined) {
      setUncensored(Boolean(res.settings.directMode ?? res.settings.rawMode));
    }
  }, []);

  const handleNewChat = useCallback(() => {
    setActiveConversationId(null);
    setActiveConversationTitle('Beru Chat');
    setMessages([]);
    setChatSubMode('chat');
    setView('chat');
    setSidebarOpen(false);
  }, []);

  const handleOpenConversation = useCallback(
    async (id: string) => {
      try {
        const res = await apiFetch<{ conversation: { id: string; title: string; messages: ChatMessage[] } }>(
          `/api/conversations/${encodeURIComponent(id)}`
        );
        setActiveConversationId(res.conversation.id);
        setActiveConversationTitle(res.conversation.title || 'Conversation');
        setMessages(res.conversation.messages || []);
        setIncognito(false);
        setChatSubMode('chat');
        setView('chat');
        setSidebarOpen(false);
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Could not open conversation.', 'err');
      }
    },
    [showToast]
  );

  const handleDeleteConversation = useCallback(
    async (id: string) => {
      try {
        await apiFetch(`/api/conversations/${encodeURIComponent(id)}`, { method: 'DELETE' });
        if (activeConversationId === id) {
          setActiveConversationId(null);
          setActiveConversationTitle('Beru Chat');
          setMessages([]);
        }
        await refreshData();
        showToast('Conversation deleted.');
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Delete failed.', 'err');
      }
    },
    [activeConversationId, refreshData, showToast]
  );

  const handleCreateFolder = useCallback(
    async (name: string) => {
      try {
        const res = await apiFetch<{ folder: FolderItem }>('/api/folders', {
          method: 'POST',
          body: JSON.stringify({ name }),
        });
        if (res.folder?.id) {
          setFolders((prev) =>
            prev.some((f) => f.id === res.folder.id) ? prev : [...prev, res.folder]
          );
          setSelectedFolderId(res.folder.id);
          showToast(`Created folder "${res.folder.name}".`);
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Could not create folder.', 'err');
        throw err;
      }
    },
    [showToast]
  );

  const handleRenameFolder = useCallback(
    async (id: string, name: string) => {
      try {
        const res = await apiFetch<{ folder: FolderItem }>(`/api/folders/${encodeURIComponent(id)}`, {
          method: 'PATCH',
          body: JSON.stringify({ name }),
        });
        if (res.folder?.id) {
          setFolders((prev) => prev.map((f) => (f.id === id ? res.folder : f)));
          showToast(`Renamed folder to "${res.folder.name}".`);
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Could not rename folder.', 'err');
        throw err;
      }
    },
    [showToast]
  );

  const handleDeleteFolder = useCallback(
    async (id: string) => {
      try {
        await apiFetch(`/api/folders/${encodeURIComponent(id)}`, { method: 'DELETE' });
        setFolders((prev) => prev.filter((f) => f.id !== id));
        setConversations((prev) =>
          prev.map((c) => (c.folder_id === id ? { ...c, folder_id: null } : c))
        );
        setSelectedFolderId((cur) => (cur === id ? null : cur));
        showToast('Folder deleted; conversations moved to Recent Chats.');
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Could not delete folder.', 'err');
      }
    },
    [showToast]
  );

  const handleMoveConversation = useCallback(
    async (conversationId: string, folderId: string | null) => {
      const previous = conversations.find((c) => c.id === conversationId);
      const prevFolderId = previous?.folder_id ?? null;
      if (prevFolderId === folderId) return;

      setConversations((prev) =>
        prev.map((c) => (c.id === conversationId ? { ...c, folder_id: folderId } : c))
      );

      try {
        const res = await apiFetch<{ conversation: ConversationSummary }>(
          `/api/conversations/${encodeURIComponent(conversationId)}`,
          {
            method: 'PATCH',
            body: JSON.stringify({ folderId }),
          }
        );
        if (res.conversation?.id) {
          setConversations((prev) =>
            prev.map((c) => (c.id === conversationId ? res.conversation : c))
          );
        }
        const targetName = folderId ? folders.find((f) => f.id === folderId)?.name : null;
        showToast(targetName ? `Moved to "${targetName}".` : 'Removed from folder.');
      } catch (err) {
        setConversations((prev) =>
          prev.map((c) => (c.id === conversationId ? { ...c, folder_id: prevFolderId } : c))
        );
        showToast(err instanceof Error ? err.message : 'Could not move conversation.', 'err');
      }
    },
    [conversations, folders, showToast]
  );

  const handleSummarizeConversation = useCallback(
    async (id: string) => {
      try {
        const res = await apiFetch<{ conversation: ConversationSummary | null }>(
          `/api/conversations/${encodeURIComponent(id)}/summarize`,
          { method: 'POST' }
        );
        if (res.conversation) {
          setConversations((prev) =>
            prev.map((c) => (c.id === id ? res.conversation! : c))
          );
          showToast('Summary updated.');
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Could not summarize conversation.', 'err');
      }
    },
    [showToast]
  );

  const handleAgentAppAction = useCallback(
    (act: { action: string; payload: Record<string, unknown> }) => {
      const validViews = new Set<WorkspaceView>([
        'chat',
        'agents',
        'history',
        'code',
        'voice',
        'voice-history',
        'research',
        'translate',
        'images',
        'automations',
        'insights',
        'api',
        'privacy',
        'settings',
      ]);
      if (act.action === 'switch_view') {
        const raw = String(act.payload?.view || '').toLowerCase();
        const mapped = (raw === 'providers' ? 'api' : raw) as WorkspaceView;
        if (validViews.has(mapped)) {
          setView(mapped);
          setSidebarOpen(false);
        }
      } else if (act.action === 'open_code_studio') {
        const code = String(act.payload?.code || '');
        const language = String(act.payload?.language || 'html');
        if (code) setCodeStudioCode(code);
        setCodeStudioLang(language);
        setView('code');
        setSidebarOpen(false);
      } else if (act.action === 'refresh_data') {
        refreshData();
      }
    },
    [refreshData]
  );

  const handleSpeakText = useCallback(
    async (text: string, langOverride?: string) => {
      const clean = text.replace(/```[\s\S]*?```/g, ' Code block omitted. ').trim().slice(0, 3000);
      if (!clean) return;
      unlockAudioPlayback();
      activeStopSpeechRef.current?.();
      activeStopSpeechRef.current = null;
      if (window.speechSynthesis) window.speechSynthesis.cancel();

      try {
        await speakTextUnified({
          text: clean,
          settings,
          langOverride,
          onStopHandle: (stopFn) => {
            activeStopSpeechRef.current = stopFn;
          },
          onVoiceResolved: (info) => {
            if (info.fallbackUsed && info.fallbackReason) {
              showToast(info.fallbackReason, 'err');
            }
          },
        });
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Speech playback failed.', 'err');
      } finally {
        activeStopSpeechRef.current = null;
      }
    },
    [settings, showToast]
  );

  const handleLogout = useCallback(async () => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // clear local state regardless
    }
    setInMemoryAuthToken('');
    wsHydratedForUserRef.current = null;
    setUser(null);
    setView('chat');
    setSettingsSubTab('general');
    setNotificationsOpen(false);
    setRotationPolicy(DEFAULT_ROTATION_POLICY);
    setMessages([]);
    setVoiceHistory([]);
    setNotifications([]);
    setUnreadNotificationCount(0);
    setActiveConversationId(null);
    setSelectedFolderId(null);
  }, []);

  const navigateFromNotificationUrl = useCallback((rawUrl: string) => {
    try {
      const parsed = new URL(rawUrl, window.location.origin);
      const targetView = (parsed.searchParams.get('view') || '').toLowerCase() as WorkspaceView;
      const targetTab = (parsed.searchParams.get('tab') || '').toLowerCase();
      const targetRunId = (parsed.searchParams.get('runId') || '').trim();
      if (targetView && VALID_WORKSPACE_VIEWS.has(targetView)) {
        setView(targetView);
        if (targetView === 'settings' && (targetTab === 'account' || targetTab === 'notifications' || targetTab === 'general')) {
          setSettingsSubTab(targetTab);
        }
        if (targetView === 'research' && targetRunId) {
          setResearchInitialRunId(targetRunId);
        }
        setSidebarOpen(false);
      }
    } catch {
      // ignore invalid URL
    }
  }, []);

  useEffect(() => {
    return ariseWakeWordService.addConfigListener((nextCfg) => {
      setWakeConfig(nextCfg);
    });
  }, []);

  const hasPersonalGeminiKey = providers.some(
    (p) => p.vendor === 'google' && !p.isSystem && p.enabled && p.hasApiKey
  );

  useEffect(() => {
    if (typeof window === 'undefined' || initialUrlHandledRef.current) return;
    if (booting || !user || !hasPersonalGeminiKey) return;
    initialUrlHandledRef.current = true;
    if (postSetupForcedChatRef.current) {
      setView('chat');
      return;
    }
    if (window.location.search) {
      navigateFromNotificationUrl(window.location.href);
    }
  }, [booting, user, hasPersonalGeminiKey, navigateFromNotificationUrl]);

  useEffect(() => {
    if (!user || !hasPersonalGeminiKey || !wakeConfig.enabled) {
      if (ariseWakeWordService.getIsListening()) {
        ariseWakeWordService.stopListening();
      }
      return;
    }
    if (!ariseWakeWordService.isPaused()) {
      ariseWakeWordService.startListening(settings.voiceLang || 'en-US');
    }
  }, [user, hasPersonalGeminiKey, wakeConfig.enabled, settings.voiceLang]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onArise = () => {
      setView('chat');
      setNotificationsOpen(false);
      setSidebarOpen(false);
    };
    window.addEventListener('beru-arise-triggered', onArise);
    return () => window.removeEventListener('beru-arise-triggered', onArise);
  }, []);

  const push = usePushNotifications({
    userId: user?.id ?? null,
    onNavigateUrl: navigateFromNotificationUrl,
  });

  const handleRealtimeEvent = useCallback(
    (event: RealtimeEventPayload) => {
      switch (event.type) {
        case 'auth:revoked': {
          setInMemoryAuthToken('');
          wsHydratedForUserRef.current = null;
          setUser(null);
          setView('chat');
          setSettingsSubTab('general');
          setNotificationsOpen(false);
          setMessages([]);
          setVoiceHistory([]);
          setNotifications([]);
          setUnreadNotificationCount(0);
          setActiveConversationId(null);
          setSelectedFolderId(null);
          showToast(typeof event.reason === 'string' ? event.reason : 'Your session was signed out.', 'err');
          break;
        }
        case 'user:updated': {
          if (event.user) setUser(event.user as UserProfile);
          break;
        }
        case 'sessions:updated': {
          setSessionsRefreshNonce((n) => n + 1);
          break;
        }
        case 'settings:updated': {
          if (event.settings) {
            const next = event.settings as UserSettings;
            setSettings((prev) => ({ ...prev, ...next }));
            setUncensored(Boolean(next.directMode ?? next.rawMode));
          }
          break;
        }
        case 'provider:upsert': {
          const item = event.provider as ProviderItem | undefined;
          if (!item?.id) break;
          setProviders((prev) => {
            const exists = prev.some((p) => p.id === item.id);
            const next = exists ? prev.map((p) => (p.id === item.id ? item : p)) : [...prev, item];
            return [...next].sort((a, b) => a.priority - b.priority);
          });
          break;
        }
        case 'provider:delete': {
          const id = String(event.id || '');
          if (id) setProviders((prev) => prev.filter((p) => p.id !== id));
          break;
        }
        case 'rotation_policy:updated': {
          if (event.policy) {
            setRotationPolicy((prev) => ({ ...prev, ...(event.policy as KeyRotationPolicy) }));
          }
          break;
        }
        case 'conversation:upsert': {
          const conv = event.conversation as ConversationSummary | undefined;
          if (!conv?.id) break;
          setConversations((prev) => {
            const rest = prev.filter((c) => c.id !== conv.id);
            return [conv, ...rest].sort((a, b) => b.updated_at.localeCompare(a.updated_at));
          });
          if (conv.id === activeConversationIdRef.current && conv.title) {
            setActiveConversationTitle(conv.title);
          }
          break;
        }
        case 'conversation:delete': {
          const id = String(event.id || '');
          if (!id) break;
          setConversations((prev) => prev.filter((c) => c.id !== id));
          if (activeConversationIdRef.current === id) {
            setActiveConversationId(null);
            setActiveConversationTitle('Beru Chat');
            setMessages([]);
          }
          break;
        }
        case 'message:batch': {
          const cid = String(event.conversationId || '');
          const incoming = Array.isArray(event.messages) ? (event.messages as ChatMessage[]) : [];
          if (!cid || cid !== activeConversationIdRef.current || incoming.length === 0) break;
          setMessages((prev) => {
            const seen = new Set(prev.map((m) => m.id));
            const seenTurnRoles = new Set(
              prev.filter((m) => m.client_turn_id).map((m) => `${m.client_turn_id}:${m.role}`)
            );
            const merged = [...prev];
            for (const m of incoming) {
              const turnRole = m.client_turn_id ? `${m.client_turn_id}:${m.role}` : '';
              if (!m.id || seen.has(m.id) || (turnRole && seenTurnRoles.has(turnRole))) continue;
              seen.add(m.id);
              if (turnRole) seenTurnRoles.add(turnRole);
              merged.push(m);
            }
            return merged;
          });
          break;
        }
        case 'message:updated': {
          const cid = String(event.conversationId || '');
          const mid = String(event.messageId || '');
          const content = typeof event.content === 'string' ? event.content : '';
          if (!cid || cid !== activeConversationIdRef.current || !mid) break;
          setMessages((prev) => prev.map((m) => (m.id === mid ? { ...m, content } : m)));
          break;
        }
        case 'messages:truncated': {
          const cid = String(event.conversationId || '');
          const deletedIds = new Set(
            Array.isArray(event.deletedIds) ? (event.deletedIds as string[]).map(String) : []
          );
          if (!cid || cid !== activeConversationIdRef.current || deletedIds.size === 0) break;
          setMessages((prev) => prev.filter((m) => !deletedIds.has(m.id)));
          break;
        }
        case 'folder:upsert': {
          const folder = event.folder as FolderItem | undefined;
          if (!folder?.id) break;
          setFolders((prev) =>
            prev.some((f) => f.id === folder.id) ? prev.map((f) => (f.id === folder.id ? folder : f)) : [...prev, folder]
          );
          break;
        }
        case 'folder:delete': {
          const id = String(event.id || '');
          if (!id) break;
          setFolders((prev) => prev.filter((f) => f.id !== id));
          setConversations((prev) =>
            prev.map((c) => (c.folder_id === id ? { ...c, folder_id: null } : c))
          );
          setSelectedFolderId((cur) => (cur === id ? null : cur));
          break;
        }
        case 'agent:upsert': {
          const agent = event.agent as AgentItem | undefined;
          if (!agent?.id) break;
          setAgents((prev) =>
            prev.some((a) => a.id === agent.id) ? prev.map((a) => (a.id === agent.id ? agent : a)) : [agent, ...prev]
          );
          break;
        }
        case 'agent:delete': {
          const id = String(event.id || '');
          if (id) setAgents((prev) => prev.filter((a) => a.id !== id));
          break;
        }
        case 'asset:upsert': {
          const asset = event.asset as AssetItem | undefined;
          if (!asset?.id) break;
          setAssets((prev) =>
            prev.some((a) => a.id === asset.id) ? prev.map((a) => (a.id === asset.id ? asset : a)) : [asset, ...prev]
          );
          break;
        }
        case 'asset:delete': {
          const id = String(event.id || '');
          if (id) setAssets((prev) => prev.filter((a) => a.id !== id));
          break;
        }
        case 'voice_history:upsert': {
          const entry = event.item as VoiceHistoryItem | undefined;
          if (!entry?.id) break;
          setVoiceHistory((prev) =>
            prev.some((v) => v.id === entry.id)
              ? prev.map((v) => (v.id === entry.id ? entry : v))
              : [entry, ...prev]
          );
          break;
        }
        case 'voice_history:delete': {
          const id = String(event.id || '');
          if (id) setVoiceHistory((prev) => prev.filter((v) => v.id !== id));
          break;
        }
        case 'voice_history:cleared': {
          setVoiceHistory([]);
          break;
        }
        case 'automation:upsert': {
          const automation = event.automation as AutomationItem | undefined;
          if (!automation?.id) break;
          setAutomations((prev) =>
            prev.some((a) => a.id === automation.id)
              ? prev.map((a) => (a.id === automation.id ? automation : a))
              : [automation, ...prev]
          );
          break;
        }
        case 'automation:delete': {
          const id = String(event.id || '');
          if (id) setAutomations((prev) => prev.filter((a) => a.id !== id));
          break;
        }
        case 'memory:upsert': {
          const memory = event.memory as MemoryItem | undefined;
          if (!memory?.id) break;
          setMemories((prev) =>
            prev.some((m) => m.id === memory.id)
              ? prev.map((m) => (m.id === memory.id ? memory : m))
              : [memory, ...prev]
          );
          break;
        }
        case 'memory:delete': {
          const id = String(event.id || '');
          if (id) setMemories((prev) => prev.filter((m) => m.id !== id));
          break;
        }
        case 'memories:wiped': {
          setMemories([]);
          break;
        }
        case 'notification:created': {
          const notif = event.notification as NotificationItem | undefined;
          if (!notif?.id) break;
          if (!notificationsRef.current.some((n) => n.id === notif.id)) {
            const next = [notif, ...notificationsRef.current].slice(0, 60);
            setNotifications(next);
            setUnreadNotificationCount(next.filter((n) => !n.read).length);
          }
          if (event.playSound) {
            playNotificationChime();
          }
          if (event.deliverInApp) {
            showToast(notif.body ? `${notif.title}: ${notif.body}` : notif.title);
          }
          if (event.deliverDesktop) {
            push.displayDesktopNotification(notif);
          }
          break;
        }
        case 'notification:read': {
          const id = String(event.id || '');
          if (!id) break;
          const next = notificationsRef.current.map((n) => (n.id === id ? { ...n, read: true } : n));
          setNotifications(next);
          setUnreadNotificationCount(next.filter((n) => !n.read).length);
          break;
        }
        case 'notifications:read_all': {
          setNotifications((prev) => prev.map((n) => ({ ...n, read: true })));
          setUnreadNotificationCount(0);
          break;
        }
        case 'notifications:cleared': {
          setNotifications([]);
          setUnreadNotificationCount(0);
          break;
        }
        case 'notification_prefs:updated': {
          if (event.preferences) {
            setNotificationPreferences(event.preferences as NotificationPreferences);
          }
          break;
        }
        case 'research:event': {
          setResearchSyncNonce((n) => n + 1);
          break;
        }
      }
    },
    [push, showToast]
  );

  const handleReconnectResync = useCallback(async () => {
    try {
      await loadBootstrap();
      const cid = activeConversationIdRef.current;
      if (cid) {
        const res = await apiFetch<{ conversation: { id: string; title: string; messages: ChatMessage[] } }>(
          `/api/conversations/${encodeURIComponent(cid)}`
        );
        setActiveConversationTitle(res.conversation.title || 'Conversation');
        setMessages(res.conversation.messages || []);
      }
    } catch {
      // ignore transient reconnect resync error
    }
  }, [loadBootstrap]);

  const realtime = useRealtimeSync({
    userId: user?.id ?? null,
    onEvent: handleRealtimeEvent,
    onReconnectResync: handleReconnectResync,
  });

  const handleMarkNotificationRead = useCallback(async (id: string) => {
    const next = notificationsRef.current.map((n) => (n.id === id ? { ...n, read: true } : n));
    setNotifications(next);
    setUnreadNotificationCount(next.filter((n) => !n.read).length);
    try {
      await apiFetch(`/api/notifications/${encodeURIComponent(id)}/read`, { method: 'PATCH' });
    } catch {
      // ignore
    }
  }, []);

  const handleMarkAllNotificationsRead = useCallback(async () => {
    setNotifications((prev) => prev.map((n) => ({ ...n, read: true })));
    setUnreadNotificationCount(0);
    try {
      await apiFetch('/api/notifications/read-all', { method: 'POST' });
    } catch {
      // ignore
    }
  }, []);

  const handleClearNotifications = useCallback(async () => {
    setNotifications([]);
    setUnreadNotificationCount(0);
    try {
      await apiFetch('/api/notifications', { method: 'DELETE' });
    } catch {
      // ignore
    }
  }, []);

  const handleUpdateNotificationPreferences = useCallback(async (patch: Partial<NotificationPreferences>) => {
    const res = await apiFetch<{ preferences: NotificationPreferences }>('/api/notifications/preferences', {
      method: 'PUT',
      body: JSON.stringify(patch),
    });
    setNotificationPreferences(res.preferences);
  }, []);

  const navItems: Array<{ id: WorkspaceView; label: string; icon: React.ReactNode }> = useMemo(
    () => [
      { id: 'chat', label: translate(settings.language, 'navChat'), icon: <Bot className="h-4 w-4" /> },
      { id: 'agents', label: translate(settings.language, 'navAgents'), icon: <Cpu className="h-4 w-4" /> },
      { id: 'history', label: translate(settings.language, 'navHistory'), icon: <History className="h-4 w-4" /> },
      { id: 'code', label: translate(settings.language, 'navCode'), icon: <Code2 className="h-4 w-4" /> },
      { id: 'voice', label: translate(settings.language, 'navVoice'), icon: <Mic className="h-4 w-4" /> },
      { id: 'voice-history', label: translate(settings.language, 'navVoiceHistory'), icon: <AudioLines className="h-4 w-4" /> },
      { id: 'research', label: translate(settings.language, 'navResearch'), icon: <Search className="h-4 w-4" /> },
      { id: 'translate', label: translate(settings.language, 'navTranslate'), icon: <Languages className="h-4 w-4" /> },
      { id: 'images', label: translate(settings.language, 'navImages'), icon: <ImageIcon className="h-4 w-4" /> },
      { id: 'automations', label: translate(settings.language, 'navAutomations'), icon: <Clock className="h-4 w-4" /> },
      { id: 'insights', label: translate(settings.language, 'navInsights'), icon: <Activity className="h-4 w-4" /> },
      { id: 'api', label: translate(settings.language, 'navApi'), icon: <Plug className="h-4 w-4" /> },
      { id: 'privacy', label: translate(settings.language, 'navPrivacy'), icon: <Shield className="h-4 w-4" /> },
      { id: 'settings', label: translate(settings.language, 'navSettings'), icon: <Settings className="h-4 w-4" /> },
    ],
    [settings.language]
  );

  // Sidebar workspace links remain visible while Voice Studio & Voice History are explicitly hidden via CSS overrides.
  const sidebarNavItems = useMemo(
    () =>
      navItems.filter(
        (n) =>
          n.id === 'research' ||
          n.id === 'agents' ||
          n.id === 'voice' ||
          n.id === 'voice-history' ||
          n.id === 'automations' ||
          n.id === 'api' ||
          n.id === 'settings'
      ),
    [navItems]
  );

  const enterpriseTopNavItems = useMemo(
    () =>
      navItems.filter(
        (n) =>
          n.id === 'chat' ||
          n.id === 'research' ||
          n.id === 'agents' ||
          n.id === 'automations' ||
          n.id === 'api' ||
          n.id === 'settings'
      ),
    [navItems]
  );

  const headerModelOptions = useMemo(() => {
    const opts: Array<{ value: string; label: string; group: string }> = [
      { value: 'auto', label: 'Auto · Smart Router', group: 'Routing' },
    ];
    for (const p of providers) {
      if (!p.enabled) continue;
      const seen = new Set<string>();
      const list = [p.defaultModel, ...(p.models || [])].filter((m): m is string => Boolean(m && m.trim()));
      for (const m of list) {
        if (seen.has(m)) continue;
        seen.add(m);
        opts.push({ value: `${p.id}::${m}`, label: m, group: p.name });
      }
    }
    return opts;
  }, [providers]);

  const headerModelGroups = useMemo(() => {
    const map = new Map<string, Array<{ value: string; label: string; group: string }>>();
    for (const opt of headerModelOptions) {
      if (!map.has(opt.group)) map.set(opt.group, []);
      map.get(opt.group)!.push(opt);
    }
    return Array.from(map.entries());
  }, [headerModelOptions]);

  const headerModelValue = useMemo(() => {
    if (!selectedProviderId || selectedProviderId === 'auto') return 'auto';
    const prov = providers.find((p) => p.id === selectedProviderId && p.enabled);
    if (!prov) return 'auto';
    const candidate = `${prov.id}::${selectedModel || prov.defaultModel}`;
    return headerModelOptions.some((o) => o.value === candidate) ? candidate : 'auto';
  }, [selectedProviderId, selectedModel, providers, headerModelOptions]);

  const handleHeaderModelChange = useCallback((val: string) => {
    if (val === 'auto') {
      setSelectedProviderId('auto');
      setSelectedModel('');
      return;
    }
    const sep = val.indexOf('::');
    if (sep > 0) {
      setSelectedProviderId(val.slice(0, sep));
      setSelectedModel(val.slice(sep + 2));
    }
  }, []);

  const paletteCommands = useMemo(() => {
    const q = paletteQuery.trim().toLowerCase();
    const list = [
      {
        id: 'cmd-new-chat',
        label: 'New Chat',
        hint: 'Reset current thread',
        run: () => handleNewChat(),
      },
      {
        id: 'cmd-compare-models',
        label: 'Compare Models',
        hint: 'Side-by-side comparison',
        run: () => {
          setView('chat');
          setChatSubMode('compare');
        },
      },
      {
        id: 'cmd-tool-loop',
        label: 'Agent Tool Loop',
        hint: 'Autonomous step execution',
        run: () => {
          setView('chat');
          setChatSubMode('agent');
        },
      },
      {
        id: 'cmd-accessibility-inspector',
        label: 'Screen Accessibility Inspector',
        hint: 'Android UI hierarchy & gestures',
        run: () => {
          setView('chat');
          setInspectorNonce((n) => n + 1);
        },
      },
      {
        id: 'cmd-theme',
        label: `Switch to ${settings.theme === 'dark' ? 'Light' : 'Dark'} Theme`,
        hint: 'Appearance',
        run: () => handleUpdateSettings({ theme: settings.theme === 'dark' ? 'light' : 'dark' }),
      },
      {
        id: 'cmd-incognito',
        label: incognito ? 'Disable Incognito Mode' : 'Enable Incognito Mode',
        hint: 'Ephemeral session',
        run: () => setIncognito((v) => !v),
      },
      {
        id: 'cmd-account-security',
        label: translate(settings.language, 'navAccountSecurity'),
        hint: 'Settings',
        run: () => {
          setView('settings');
          setSettingsSubTab('account');
        },
      },
      {
        id: 'cmd-notifications-prefs',
        label: translate(settings.language, 'navNotifications'),
        hint: 'Settings',
        run: () => {
          setView('settings');
          setSettingsSubTab('notifications');
        },
      },
      ...navItems
        .filter((n) => n.id !== 'voice' && n.id !== 'voice-history')
        .map((n) => ({
          id: `nav-${n.id}`,
          label: n.label,
          hint: n.id === 'privacy' || n.id === 'insights' ? 'Settings' : 'Workspace',
          run: () => {
            if (n.id === 'settings') setSettingsSubTab('general');
            setView(n.id);
          },
        })),
      ...conversations.slice(0, 12).map((c) => ({
        id: `conv-${c.id}`,
        label: c.title,
        hint: 'Open conversation',
        run: () => handleOpenConversation(c.id),
      })),
    ];
    if (!q) return list;
    return list.filter((item) => item.label.toLowerCase().includes(q) || item.hint.toLowerCase().includes(q));
  }, [paletteQuery, settings.theme, settings.language, incognito, navItems, conversations, handleNewChat, handleUpdateSettings, handleOpenConversation]);

  if (!splashComplete) {
    return <CinematicStartup onComplete={handleStartupComplete} />;
  }

  if (booting) {
    return (
      <div className="flex h-screen items-center justify-center bg-[#090B10] text-sm text-slate-300">
        Loading Beru AI…
      </div>
    );
  }

  if (!user) {
    return (
      <AuthScreen
        googleClientId={googleClientId}
        hasUsers={hasUsers}
        onAuthenticated={() => {
          setView('chat');
          setSettingsSubTab('general');
          loadBootstrap({ forceChatView: true }).catch((err) =>
            showToast(err instanceof Error ? err.message : 'Load failed', 'err')
          );
        }}
      />
    );
  }

  if (!hasPersonalGeminiKey) {
    return (
      <FirstRunApiSetup
        providers={providers}
        onComplete={async () => {
          await loadBootstrap({ forceChatView: true });
          if (typeof window !== 'undefined' && window.location.search.includes('view=')) {
            const url = new URL(window.location.href);
            url.searchParams.delete('view');
            url.searchParams.delete('tab');
            window.history.replaceState({}, '', url.pathname + url.search + url.hash);
          }
          setView('chat');
          setActiveConversationId(null);
          setActiveConversationTitle('Beru Chat');
          setMessages([]);
          setSettingsSubTab('general');
          showToast('Setup complete! Welcome to Beru AI.');
        }}
      />
    );
  }

  const activeNav = navItems.find((n) => n.id === (view === 'privacy' || view === 'insights' ? 'settings' : view));
  const activeFolder = folders.find((f) => f.id === selectedFolderId) || null;

  return (
    <div className="beru-app-shell flex h-[100dvh] w-screen min-h-0 overflow-hidden bg-[#F8FAFC] text-slate-900 dark:bg-[#090B10] dark:text-slate-100">
      {/* Mobile Sidebar Backdrop */}
      <AnimatePresence>
        {!isDesktop && sidebarOpen && (
          <motion.div
            key="mobile-sidebar-backdrop"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={
              prefersReducedMotion
                ? { duration: 0.01 }
                : { duration: 0.24, ease: [0.22, 1, 0.36, 1] }
            }
            className="fixed inset-0 z-30 bg-black/60 backdrop-blur-[2px] lg:hidden"
            onClick={() => setSidebarOpen(false)}
            aria-hidden="true"
          />
        )}
      </AnimatePresence>

      {/* Sidebar */}
      <motion.aside
        initial={false}
        animate={
          isDesktop
            ? { x: 0, opacity: 1 }
            : sidebarOpen
              ? { x: 0, opacity: 1 }
              : { x: '-100%', opacity: 0.94 }
        }
        transition={
          isDesktop
            ? { duration: 0 }
            : prefersReducedMotion
              ? { duration: 0.01 }
              : { type: 'spring', stiffness: 380, damping: 36, mass: 0.85 }
        }
        aria-hidden={!isDesktop && !sidebarOpen}
        inert={!isDesktop && !sidebarOpen ? true : undefined}
        onTouchStart={(e) => {
          const t = e.touches[0];
          if (t) sidebarTouchStartRef.current = { x: t.clientX, y: t.clientY };
        }}
        onTouchEnd={(e) => {
          const start = sidebarTouchStartRef.current;
          const end = e.changedTouches[0];
          sidebarTouchStartRef.current = null;
          if (!start || !end) return;
          const dx = end.clientX - start.x;
          const dy = Math.abs(end.clientY - start.y);
          if (dx < -56 && dy < 48) {
            setSidebarOpen(false);
          }
        }}
        className={`fixed inset-y-0 left-0 z-40 flex w-72 max-w-[85vw] flex-col border-r border-slate-200/80 bg-white will-change-transform lg:static lg:w-68 dark:border-white/[0.07] dark:bg-[#0C0F16] ${
          sidebarOpen ? 'shadow-2xl shadow-black/45 lg:shadow-none' : 'pointer-events-none lg:pointer-events-auto'
        }`}
      >
        <div className="flex min-h-[68px] items-center justify-between border-b border-white/10 bg-black px-4 py-3 text-white">
          <div className="flex min-w-0 items-center gap-3 p-0.5" data-brand-asset-slot="beru">
            <BeruBrandLogo size="md" seamless />
            <span className="font-display text-base font-bold tracking-tight text-white">
              {translate(settings.language, 'appName')}
            </span>
          </div>
          <button
            type="button"
            onClick={() => setSidebarOpen(false)}
            className="rounded-lg p-1 text-slate-400 hover:text-white lg:hidden"
            aria-label="Close sidebar"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="space-y-2 border-b border-slate-200/80 p-3 dark:border-white/[0.07]">
          <button
            type="button"
            onClick={handleNewChat}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-slate-900 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800 dark:bg-white dark:text-slate-950 dark:hover:bg-slate-200"
          >
            <Plus className="h-4 w-4" />
            {translate(settings.language, 'newChat')}
          </button>
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={() => {
                setIncognito((v) => !v);
                if (!incognito) {
                  setActiveConversationId(null);
                  setMessages([]);
                }
              }}
              className={`flex items-center justify-center gap-1.5 rounded-lg border px-2 py-1.5 text-[11px] font-medium transition-colors ${
                incognito
                  ? 'border-slate-900 bg-slate-900 text-white dark:border-white dark:bg-white dark:text-slate-950'
                  : 'border-slate-200 text-slate-600 hover:bg-slate-50 dark:border-white/10 dark:text-slate-400 dark:hover:bg-white/5'
              }`}
            >
              <VenetianMask className="h-3.5 w-3.5" />
              {translate(settings.language, 'incognitoMode')}
            </button>
            <button
              type="button"
              onClick={() => {
                const next = !uncensored;
                setUncensored(next);
                handleUpdateSettings({ directMode: next, rawMode: next }).catch(() => {});
              }}
              className={`flex items-center justify-center gap-1.5 rounded-lg border px-2 py-1.5 text-[11px] font-medium transition-colors ${
                uncensored
                  ? 'border-slate-900 bg-slate-900 text-white dark:border-white dark:bg-white dark:text-slate-950'
                  : 'border-slate-200 text-slate-600 hover:bg-slate-50 dark:border-white/10 dark:text-slate-400 dark:hover:bg-white/5'
              }`}
            >
              <Flame className="h-3.5 w-3.5" />
              {translate(settings.language, 'directMode')}
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto px-2.5 py-3">
          <nav
            className="beru-sidebar-nav space-y-0.5 border-b border-slate-200/80 pb-3 dark:border-white/[0.07]"
            aria-label="Workspaces"
          >
            {sidebarNavItems.map((item) => {
              const isActive =
                item.id === 'settings' ? view === 'settings' || view === 'privacy' || view === 'insights' : view === item.id;
              return (
                <button
                  key={item.id}
                  data-nav-id={item.id}
                  type="button"
                  onClick={() => {
                    setView(item.id);
                    setSidebarOpen(false);
                  }}
                  className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-xs font-medium transition-colors ${
                    isActive
                      ? 'bg-slate-100 text-slate-950 dark:bg-white/[0.08] dark:text-white'
                      : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-white/[0.04] dark:hover:text-white'
                  }`}
                >
                  {item.icon}
                  <span className="truncate">{item.label}</span>
                </button>
              );
            })}
          </nav>

          <SidebarChats
            language={settings.language}
            conversations={conversations}
            folders={folders}
            selectedFolderId={selectedFolderId}
            activeId={view === 'chat' ? activeConversationId : null}
            onSelectFolder={setSelectedFolderId}
            onCreateFolder={handleCreateFolder}
            onRenameFolder={handleRenameFolder}
            onDeleteFolder={handleDeleteFolder}
            onMoveConversation={handleMoveConversation}
            onSummarize={handleSummarizeConversation}
            onOpen={handleOpenConversation}
            onDelete={handleDeleteConversation}
          />
        </div>

        {/* User Footer */}
        <div className="flex items-center justify-between gap-2 border-t border-slate-200/80 px-3 py-2.5 dark:border-white/[0.07]">
          <div className="min-w-0">
            <div className="truncate text-xs font-semibold text-slate-900 dark:text-white">{user.name}</div>
            <div className="truncate text-[11px] text-slate-500 dark:text-slate-400">{user.email}</div>
          </div>
          <button
            type="button"
            onClick={handleLogout}
            title={translate(settings.language, 'signOut')}
            className="rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:border-white/10 dark:text-slate-400 dark:hover:bg-white/10 dark:hover:text-white"
          >
            <LogOut className="h-4 w-4" />
          </button>
        </div>
      </motion.aside>

      {/* Main Content */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <header className="relative z-40 flex h-12 shrink-0 items-center justify-between gap-3 border-b border-slate-200/80 bg-white/95 px-3 backdrop-blur-md sm:px-4 dark:border-white/[0.07] dark:bg-[#090B10]/95">
          {/* Header Zone 1: Compact Model Selector & Integrated Agentic Indicators */}
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              onClick={() => setSidebarOpen(true)}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 lg:hidden dark:text-slate-300 dark:hover:bg-white/10"
              aria-label="Open menu"
            >
              <Menu className="h-4.5 w-4.5" />
            </button>

            <div className="relative flex min-w-0 items-center">
              <select
                value={headerModelValue}
                onChange={(e) => handleHeaderModelChange(e.target.value)}
                aria-label="Select AI model"
                className="h-7 max-w-[155px] sm:max-w-[190px] cursor-pointer appearance-none truncate rounded-md border border-slate-200/90 bg-slate-50 pl-2.5 pr-6 text-[11px] font-medium text-slate-800 outline-none transition-colors hover:border-slate-300 hover:bg-slate-100 focus-visible:ring-2 focus-visible:ring-indigo-500 dark:border-white/10 dark:bg-[#141720] dark:text-slate-100 dark:hover:border-white/20 dark:hover:bg-[#191d28]"
              >
                {headerModelGroups.map(([group, opts]) =>
                  group === 'Routing' ? (
                    opts.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))
                  ) : (
                    <optgroup key={group} label={group}>
                      {opts.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </optgroup>
                  )
                )}
              </select>
              <ChevronDown className="pointer-events-none absolute right-1.5 h-3 w-3 text-slate-400" />
            </div>

            <button
              type="button"
              role="switch"
              aria-checked={agenticMode}
              onClick={() => {
                const next = !agenticMode;
                setAgenticMode(next);
                if (chatSubMode !== 'chat') setChatSubMode('chat');
              }}
              title={
                agenticMode
                  ? 'Agentic Routing & Tools Active — click to switch to Direct mode'
                  : 'Direct Model Reply — click to enable Agentic Routing & Tools'
              }
              className={`inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border px-2 text-[11px] font-medium transition-colors whitespace-nowrap ${
                agenticMode
                  ? 'border-indigo-500/40 bg-indigo-50 text-indigo-700 dark:border-indigo-400/30 dark:bg-indigo-500/15 dark:text-indigo-200'
                  : 'border-slate-200 bg-slate-50 text-slate-600 hover:text-slate-900 dark:border-white/10 dark:bg-[#141720] dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              <Cpu className="h-3 w-3 shrink-0" />
              <span>Agentic</span>
              <span className="hidden sm:inline text-[10px] opacity-75">
                {agenticMode ? '· On' : '· Off'}
              </span>
            </button>
          </div>

          {/* Header Zone 2: Sleek Enterprise Workspace Links */}
          <nav
            className="hidden md:flex min-w-0 items-center gap-1"
            aria-label="Enterprise workspaces"
          >
            {enterpriseTopNavItems.map((item) => {
              const isActive =
                item.id === 'settings' ? view === 'settings' || view === 'privacy' || view === 'insights' : view === item.id;
              return (
                <button
                  key={item.id}
                  data-nav-id={item.id}
                  type="button"
                  onClick={() => {
                    if (item.id === 'settings') setSettingsSubTab('general');
                    setView(item.id);
                  }}
                  className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors whitespace-nowrap ${
                    isActive
                      ? 'bg-slate-100 text-slate-950 dark:bg-white/10 dark:text-white'
                      : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-white/[0.05] dark:hover:text-slate-100'
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </nav>

          {/* Header Zone 3: Sync, Notifications & Command Palette */}
          <div className="flex shrink-0 items-center gap-1.5">
            {view !== 'chat' && (
              <span className="hidden lg:inline truncate max-w-[140px] text-xs font-medium text-slate-500 dark:text-slate-400 mr-1">
                {activeNav?.label}
              </span>
            )}
            <button
              type="button"
              onClick={() => {
                setView('settings');
                setSettingsSubTab('account');
              }}
              title={`Sync: ${realtime.syncState} (${realtime.connectedDevices.length} connected)`}
              className="hidden h-7 items-center gap-1.5 rounded-md border border-slate-200 bg-slate-50 px-2 text-[11px] font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900 sm:inline-flex dark:border-white/10 dark:bg-[#141720] dark:text-slate-300 dark:hover:bg-white/10 dark:hover:text-white"
            >
              {!push.isOnline || realtime.syncState === 'offline' ? (
                <WifiOff className="h-3 w-3 text-rose-500" />
              ) : realtime.syncState === 'reconnecting' || realtime.syncState === 'connecting' ? (
                <RefreshCw className="h-3 w-3 animate-spin text-amber-500" />
              ) : (
                <Wifi className="h-3 w-3 text-emerald-500" />
              )}
              <span className="font-mono tabular-nums">
                {!push.isOnline || realtime.syncState === 'offline'
                  ? translate(settings.language, 'syncOffline')
                  : realtime.syncState === 'reconnecting' || realtime.syncState === 'connecting'
                    ? translate(settings.language, 'syncReconnecting')
                    : `${translate(settings.language, 'syncLive')} · ${Math.max(1, realtime.connectedDevices.length)}`}
              </span>
            </button>

            <NotificationCenter
              notifications={notifications}
              unreadCount={unreadNotificationCount}
              onMarkRead={handleMarkNotificationRead}
              onMarkAllRead={handleMarkAllNotificationsRead}
              onClearAll={handleClearNotifications}
              onNavigate={navigateFromNotificationUrl}
              onOpenChange={setNotificationsOpen}
              onOpenPreferences={() => {
                setView('settings');
                setSettingsSubTab('notifications');
              }}
            />

            <button
              type="button"
              onClick={() => {
                setPaletteOpen(true);
                setPaletteQuery('');
              }}
              className="hidden h-7 items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 text-[11px] text-slate-500 hover:text-slate-900 sm:inline-flex dark:border-white/10 dark:bg-[#141720] dark:text-slate-400 dark:hover:text-white"
            >
              <Command className="h-3 w-3" />
              <span className="font-mono text-[10px]">⌘K</span>
            </button>
          </div>
        </header>

        <main className="relative z-0 min-h-0 flex-1 overflow-hidden">
          {view === 'chat' && (
            <ChatWorkspace
              providers={providers}
              selectedProviderId={selectedProviderId}
              selectedModel={selectedModel}
              agenticMode={agenticMode}
              onToggleAgenticMode={setAgenticMode}
              subMode={chatSubMode}
              onChangeSubMode={setChatSubMode}
              openInspectorSignal={inspectorNonce}
              notificationsOpen={notificationsOpen}
              onSelectProviderAndModel={(pid, mdl) => {
                setSelectedProviderId(pid);
                setSelectedModel(mdl);
              }}
              selectedFolderId={selectedFolderId}
              activeFolderName={activeFolder?.name || null}
              activeConversationId={activeConversationId}
              activeConversationTitle={activeConversationTitle}
              messages={messages}
              setMessages={setMessages}
              incognito={incognito}
              uncensored={uncensored}
              settings={settings}
              onUpdateSettings={handleUpdateSettings}
              currentView={view}
              onConversationSaved={(id) => {
                setActiveConversationId(id);
              }}
              onRefreshData={refreshData}
              onClearIncognito={() => setMessages([])}
              onOpenInCodeStudio={(code, lang) => {
                setCodeStudioCode(code);
                setCodeStudioLang(lang || 'html');
                setView('code');
              }}
              onAppAction={handleAgentAppAction}
              onSpeakText={(txt) => handleSpeakText(txt)}
              onToast={showToast}
              userName={user?.name?.split(' ')[0]}
            />
          )}

          {view === 'agents' && (
            <AgentStudioWorkspace
              agents={agents}
              setAgents={setAgents}
              toolCatalog={agentToolCatalog}
              providers={providers}
              folders={folders}
              selectedFolderId={selectedFolderId}
              selectedProviderId={selectedProviderId}
              setAutomations={setAutomations}
              onOpenInCodeStudio={(code, lang) => {
                setCodeStudioCode(code);
                setCodeStudioLang(lang || 'html');
                setView('code');
              }}
              onAppAction={handleAgentAppAction}
              onRefreshStats={refreshStatsAndAudit}
              onToast={showToast}
            />
          )}

          {view === 'history' && (
            <HistoryWorkspace
              conversations={conversations}
              onOpenConversation={handleOpenConversation}
              onRefresh={refreshData}
              onToast={showToast}
            />
          )}

          {view === 'code' && (
            <CodeStudioWorkspace
              code={codeStudioCode}
              setCode={setCodeStudioCode}
              language={codeStudioLang}
              setLanguage={setCodeStudioLang}
              selectedProviderId={selectedProviderId}
              onToast={showToast}
            />
          )}

          {view === 'voice' && (
            <VoiceStudioWorkspace
              settings={settings}
              selectedProviderId={selectedProviderId}
              activeConversationId={activeConversationId}
              incognito={incognito}
              onConversationSaved={(id) => {
                setActiveConversationId(id);
              }}
              onRefreshData={refreshData}
              onUpdateSettings={handleUpdateSettings}
              onToast={showToast}
              onNavigateTab={(tab) => setView(tab)}
              voiceHistoryCount={voiceHistory.length}
              onVoiceOutputSaved={(item) =>
                setVoiceHistory((prev) =>
                  prev.some((v) => v.id === item.id)
                    ? prev.map((v) => (v.id === item.id ? item : v))
                    : [item, ...prev]
                )
              }
            />
          )}

          {view === 'voice-history' && (
            <VoiceHistoryWorkspace
              items={voiceHistory}
              setItems={setVoiceHistory}
              settings={settings}
              onNavigateTab={(tab) => setView(tab)}
              onToast={showToast}
            />
          )}

          {view === 'research' && (
            <ResearchWorkspace
              selectedProviderId={selectedProviderId}
              language={settings.language}
              folders={folders}
              settings={settings}
              initialRunId={researchInitialRunId}
              syncNonce={researchSyncNonce}
              onClearInitialRunId={() => setResearchInitialRunId(null)}
              onRefreshData={refreshData}
              onRefreshStats={refreshStatsAndAudit}
              onOpenConversation={handleOpenConversation}
              onToast={showToast}
            />
          )}

          {view === 'translate' && (
            <TranslateWorkspace
              selectedProviderId={selectedProviderId}
              onSpeak={(txt, lang) => handleSpeakText(txt, lang)}
              onRefreshStats={refreshStatsAndAudit}
              onToast={showToast}
            />
          )}

          {view === 'images' && (
            <ImageStudioWorkspace
              providers={providers}
              assets={assets}
              setAssets={setAssets}
              onRefreshStats={refreshStatsAndAudit}
              onOpenApiManager={() => setView('api')}
              onToast={showToast}
            />
          )}

          {view === 'automations' && (
            <AutomationsWorkspace
              automations={automations}
              setAutomations={setAutomations}
              providers={providers}
              folders={folders}
              selectedFolderId={selectedFolderId}
              language={settings.language}
              onRefreshStats={refreshStatsAndAudit}
              onToast={showToast}
            />
          )}

          {view === 'api' && (
            <ApiManagerWorkspace
              providers={providers}
              rotationPolicy={rotationPolicy}
              onRotationPolicyChange={setRotationPolicy}
              onRefreshProviders={refreshProviders}
              onToast={showToast}
            />
          )}

          {(view === 'settings' || view === 'privacy' || view === 'insights') && (
            <SettingsHub
              tab={view === 'privacy' ? 'privacy' : view === 'insights' ? 'insights' : settingsSubTab}
              onTabChange={(t) => {
                if (t === 'privacy' || t === 'insights') {
                  setView(t);
                } else {
                  setSettingsSubTab(t);
                  setView('settings');
                }
              }}
              labels={{
                general: translate(settings.language, 'navSettings'),
                account: translate(settings.language, 'navAccountSecurity'),
                notifications: translate(settings.language, 'navNotifications'),
                privacy: translate(settings.language, 'navPrivacy'),
                insights: translate(settings.language, 'navInsights'),
              }}
              user={user}
              onUserUpdated={(u) => setUser(u)}
              connectedDevices={realtime.connectedDevices}
              syncState={realtime.syncState}
              currentLatencyMs={realtime.currentLatencyMs}
              telemetryVersion={realtime.telemetryVersion}
              onProbeSync={realtime.probeSync}
              currentClientId={SYNC_CLIENT_ID}
              sessionsRefreshNonce={sessionsRefreshNonce}
              notificationPreferences={notificationPreferences}
              onUpdateNotificationPreferences={handleUpdateNotificationPreferences}
              pushPermission={push.permission}
              pushSupported={push.pushSupported}
              isPushSubscribed={push.isSubscribed}
              pushSubscribing={push.subscribing}
              pushSubscriptions={push.subscriptions}
              canInstallApp={push.canInstall}
              onEnablePush={push.enablePush}
              onDisablePush={push.disablePush}
              onRemovePushSubscription={push.removeDeviceSubscription}
              onPromptInstallApp={push.promptInstall}
              settings={settings}
              providers={providers}
              serverInfo={serverInfo}
              onUpdateSettings={handleUpdateSettings}
              onRefreshHealth={refreshHealth}
              memories={memories}
              setMemories={setMemories}
              folders={folders}
              selectedFolderId={selectedFolderId}
              auditLogs={auditLogs}
              stats={stats}
              onToast={showToast}
            />
          )}
        </main>
      </div>

      {/* Command Palette */}
      {paletteOpen && (
        <div
          className="fixed inset-0 z-50 flex items-start justify-center bg-black/65 px-4 pt-20"
          onClick={() => setPaletteOpen(false)}
        >
          <div
            className="w-full max-w-lg overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-[#121620]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-2 border-b border-slate-200 px-4 py-3 dark:border-slate-800">
              <Search className="h-4 w-4 text-slate-400" />
              <input
                autoFocus
                value={paletteQuery}
                onChange={(e) => setPaletteQuery(e.target.value)}
                placeholder="Jump to workspace, action, or conversation…"
                className="w-full bg-transparent text-sm text-slate-900 outline-none placeholder:text-slate-400 dark:text-white"
              />
            </div>
            <div className="max-h-72 overflow-y-auto p-2">
              {paletteCommands.length === 0 ? (
                <div className="p-4 text-center text-xs text-slate-500">No matching commands.</div>
              ) : (
                paletteCommands.map((cmd) => (
                  <button
                    key={cmd.id}
                    data-cmd-id={cmd.id}
                    type="button"
                    onClick={() => {
                      setPaletteOpen(false);
                      cmd.run();
                    }}
                    className="flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-xs text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
                  >
                    <span className="truncate font-medium">{cmd.label}</span>
                    <span className="ml-3 shrink-0 text-[11px] text-slate-400">{cmd.hint}</span>
                  </button>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* Toast */}
      {toast && (
        <div
          role="status"
          className={`fixed bottom-5 right-5 z-50 rounded-xl border px-4 py-2.5 text-xs font-medium shadow-lg ${
            toast.type === 'err'
              ? 'border-rose-300 bg-rose-600 text-white dark:border-rose-800'
              : 'border-slate-200 bg-slate-900 text-white dark:border-slate-700 dark:bg-white dark:text-slate-950'
          }`}
        >
          {toast.msg}
        </div>
      )}
    </div>
  );
}
