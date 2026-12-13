import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  Activity,
  AlertTriangle,
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Check,
  Clock,
  Copy,
  Download,
  Edit3,
  ExternalLink,
  Eye,
  EyeOff,
  Gauge,
  History,
  KeyRound,
  Mic,
  Pin,
  Plug,
  Plus,
  Radio,
  RefreshCw,
  RotateCw,
  Search,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Square,
  Timer,
  Trash2,
  Volume2,
  Wand2,
  Webhook,
  X,
} from 'lucide-react';
import { APP_LANGUAGES, TRANSLATE_LANGUAGES, VOICE_LANGUAGES } from '../i18n';
import { apiFetch, getAuthHeaders } from '../utils/api';
import { evaluateAccentAccessibility, normalizeHexColor } from '../utils/contrast';
import { describeSchedule, formatCountdown, getNextTriggerFromExpression, isValidSchedule } from '../utils/cron';
import {
  ariseWakeWordService,
  checkAndRequestAndroidDevicePermissions,
} from '../utils/ariseWakeWord';
import {
  speakTextUnified,
  unlockAudioPlayback,
  type ResolvedPlaybackVoiceInfo,
} from '../utils/voiceAudio';
import { CronScheduler } from './CronScheduler';
import type {
  AuditLogItem,
  AutomationIntegration,
  AutomationItem,
  AutomationPipelineConfig,
  AutomationRunItem,
  AutomationSourceType,
  FolderItem,
  KeyRotationPolicy,
  MemoryItem,
  ProviderHealthSnapshotItem,
  ProviderItem,
  ProviderQuotaSnapshot,
  ProviderQuotasResponse,
  ProviderQuotasSummary,
  RotationEventItem,
  RotationStrategy,
  ServerInfo,
  ThemeAccentColor,
  UsageStats,
  UserSettings,
  VoiceCapabilitiesResponse,
} from '../types';
import { MarkdownView } from './MarkdownView';
import { AccountSecuritySettings } from './AccountSecuritySettings';
import { BeruBrandLogo } from './GeminiShell';
import { NotificationsSettingsPanel } from './NotificationsSettingsPanel';
import { SyncLatencyChart } from './SyncLatencyChart';
import { WorkflowBuilderWorkspace } from './WorkflowBuilderWorkspace';
import type { NotificationPreferences, PushSubscriptionItem, RealtimeDevicePresence, RealtimeSyncState, UserProfile } from '../types';
import type { PushPermissionStatus } from '../hooks/usePushNotifications';

const SOURCE_TYPES: Array<{ id: AutomationSourceType; label: string; hint: string }> = [
  {
    id: 'gmail_webhook',
    label: 'Gmail Inbound Webhook (Emails / Inventory)',
    hint: 'Forward Gmail Apps Script or Pub/Sub JSON alerts directly into this pipeline webhook URL.',
  },
  {
    id: 'webhook_inbound',
    label: 'Generic Event Webhook (JSON Payload)',
    hint: 'Receive events from POS, e-commerce, CRM, or custom HTTPS POST callers.',
  },
  {
    id: 'https_json',
    label: 'HTTPS JSON Feed / Inventory Endpoint',
    hint: 'Fetch live JSON inventory or pricing from an HTTPS URL on webhook/schedule trigger.',
  },
  {
    id: 'manual_or_cron',
    label: 'Scheduled Cron / Manual Trigger',
    hint: 'Run on a recurring cron expression or on demand with prompt instructions.',
  },
];

const INTEGRATIONS: Array<{ id: AutomationIntegration; label: string; targetHint: string }> = [
  { id: 'none', label: 'None (Workspace Digest)', targetHint: '' },
  { id: 'whatsapp', label: 'WhatsApp', targetHint: 'Phone number (E.164) or Cloud Webhook URL' },
  { id: 'google_calendar', label: 'Google Calendar', targetHint: 'Calendar name or email' },
  { id: 'gmail', label: 'Gmail / Email', targetHint: 'Recipient email address' },
  { id: 'slack', label: 'Slack', targetHint: '#channel or Incoming Webhook URL' },
  { id: 'notion', label: 'Notion', targetHint: 'Database ID or page name' },
  { id: 'webhook', label: 'HTTPS Webhook', targetHint: 'https://hooks.example.com/...' },
  { id: 'sms_android', label: 'Android SMS', targetHint: 'Mobile phone number' },
];

/* ============================================================
   AUTOMATIONS DASHBOARD
   ============================================================ */
export const AutomationsWorkspace: React.FC<{
  automations: AutomationItem[];
  setAutomations: React.Dispatch<React.SetStateAction<AutomationItem[]>>;
  providers: ProviderItem[];
  folders: FolderItem[];
  selectedFolderId: string | null;
  language?: string;
  onRefreshStats: () => void;
  onToast: (msg: string, type?: 'ok' | 'err') => void;
}> = ({ automations, setAutomations, providers, folders, selectedFolderId, language = 'en', onRefreshStats, onToast }) => {
  const [workspaceMode, setWorkspaceMode] = useState<'workflows' | 'quick_webhooks'>('workflows');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [schedule, setSchedule] = useState('Manual');
  const [sourceType, setSourceType] = useState<AutomationSourceType>('gmail_webhook');
  const [sourceUrl, setSourceUrl] = useState('');
  const [dataMappingHint, setDataMappingHint] = useState('');
  const [prompt, setPrompt] = useState('');
  const [integration, setIntegration] = useState<AutomationIntegration>('whatsapp');
  const [integrationTarget, setIntegrationTarget] = useState('');
  const [webhookUrl, setWebhookUrl] = useState('');
  const [providerId, setProviderId] = useState('');
  const [folderId, setFolderId] = useState<string>(selectedFolderId || '');

  const [nlInput, setNlInput] = useState('');
  const [parsingNl, setParsingNl] = useState(false);
  const [statusFilter, setStatusFilter] = useState<'all' | 'enabled' | 'paused'>('all');
  const [saving, setSaving] = useState(false);
  const [runningId, setRunningId] = useState<string | null>(null);
  const [testingWebhookId, setTestingWebhookId] = useState<string | null>(null);
  const [rotatingTokenId, setRotatingTokenId] = useState<string | null>(null);
  const [revealedSecrets, setRevealedSecrets] = useState<Record<string, boolean>>({});
  const [expandedRunsId, setExpandedRunsId] = useState<string | null>(null);
  const [runsByAutoId, setRunsByAutoId] = useState<Record<string, AutomationRunItem[]>>({});
  const [loadingRunsId, setLoadingRunsId] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const formRef = useRef<HTMLFormElement | null>(null);

  useEffect(() => {
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!editingId) setFolderId(selectedFolderId || '');
  }, [selectedFolderId, editingId]);

  const resetForm = () => {
    setEditingId(null);
    setName('');
    setSchedule('Manual');
    setSourceType('gmail_webhook');
    setSourceUrl('');
    setDataMappingHint('');
    setPrompt('');
    setIntegration('whatsapp');
    setIntegrationTarget('');
    setWebhookUrl('');
    setProviderId('');
    setFolderId(selectedFolderId || '');
  };

  const applyShopInventoryTemplate = () => {
    setEditingId(null);
    setName('Gmail Shop Inventory → AI → WhatsApp');
    setSchedule('Manual');
    setSourceType('gmail_webhook');
    setSourceUrl('');
    setDataMappingHint('Extract product SKUs, live stock counts, unit prices, and low-stock alerts from inbound Gmail messages.');
    setPrompt(
      'Parse the incoming Gmail shop inventory and pricing update. Produce a concise WhatsApp-ready alert listing SKU price changes, restocked items, and any items with stock below 5 units.'
    );
    setIntegration('whatsapp');
    setIntegrationTarget('+15550199');
    onToast('Loaded Gmail Inventory → AI → WhatsApp pipeline template.');
  };

  const handleParseNaturalLanguage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!nlInput.trim() || parsingNl) return;
    setParsingNl(true);
    try {
      const data = await apiFetch<{
        parsed: {
          name: string;
          schedule: string;
          prompt: string;
          integration: AutomationIntegration;
          target: string;
        };
      }>('/api/automations/parse', {
        method: 'POST',
        body: JSON.stringify({ input: nlInput.trim() }),
      });
      setEditingId(null);
      setName(data.parsed.name || 'Scheduled Task');
      setSchedule(data.parsed.schedule || 'Daily 10:00');
      setSourceType(
        nlInput.toLowerCase().includes('gmail')
          ? 'gmail_webhook'
          : nlInput.toLowerCase().includes('webhook')
            ? 'webhook_inbound'
            : 'manual_or_cron'
      );
      setPrompt(data.parsed.prompt || nlInput.trim());
      setIntegration(data.parsed.integration || 'none');
      setIntegrationTarget(data.parsed.target || '');
      onToast('Parsed into 3-stage pipeline fields. Review and save.');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not parse automation.', 'err');
    } finally {
      setParsingNl(false);
    }
  };

  const startEdit = (item: AutomationItem) => {
    let parsedCfg: { target?: string; webhookUrl?: string } = {};
    try {
      parsedCfg = JSON.parse(item.integration_config_json || '{}') as { target?: string; webhookUrl?: string };
    } catch {
      parsedCfg = {};
    }
    let parsedPipeline: Partial<AutomationPipelineConfig> = {};
    try {
      parsedPipeline = JSON.parse(item.pipeline_json || '{}') as Partial<AutomationPipelineConfig>;
    } catch {
      parsedPipeline = {};
    }
    setEditingId(item.id);
    setName(item.name);
    setSchedule(item.schedule);
    setSourceType(parsedPipeline.sourceType || 'manual_or_cron');
    setSourceUrl(parsedPipeline.sourceUrl || '');
    setDataMappingHint(parsedPipeline.dataMappingHint || '');
    setPrompt(item.prompt);
    setIntegration((item.integration || 'none') as AutomationIntegration);
    setIntegrationTarget(parsedCfg.target || '');
    setWebhookUrl(parsedCfg.webhookUrl || '');
    setProviderId(item.provider_id || '');
    setFolderId(item.folder_id || '');
    formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !prompt.trim()) return;
    setSaving(true);
    const integrationConfig: Record<string, string> = {};
    if (integrationTarget.trim()) integrationConfig.target = integrationTarget.trim();
    if (webhookUrl.trim()) integrationConfig.webhookUrl = webhookUrl.trim();

    const pipeline: AutomationPipelineConfig = {
      sourceType,
      ...(sourceType === 'https_json' && sourceUrl.trim() ? { sourceUrl: sourceUrl.trim() } : {}),
      ...(dataMappingHint.trim() ? { dataMappingHint: dataMappingHint.trim() } : {}),
    };

    const body = {
      name: name.trim(),
      schedule: schedule.trim() || 'Manual',
      prompt: prompt.trim(),
      providerId,
      integration,
      integrationConfig,
      pipeline,
      folderId: folderId || null,
    };

    try {
      if (editingId) {
        const data = await apiFetch<{ automation: AutomationItem }>(
          `/api/automations/${encodeURIComponent(editingId)}`,
          { method: 'PATCH', body: JSON.stringify(body) }
        );
        setAutomations((prev) => prev.map((a) => (a.id === editingId ? data.automation : a)));
        onToast('Automation pipeline updated.');
      } else {
        const data = await apiFetch<{ automation: AutomationItem }>('/api/automations', {
          method: 'POST',
          body: JSON.stringify(body),
        });
        setAutomations((prev) => [data.automation, ...prev]);
        onToast('Webhook automation pipeline created.');
      }
      resetForm();
      onRefreshStats();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Save failed.', 'err');
    } finally {
      setSaving(false);
    }
  };

  const handleToggle = async (item: AutomationItem) => {
    try {
      const data = await apiFetch<{ automation: AutomationItem }>(
        `/api/automations/${encodeURIComponent(item.id)}`,
        { method: 'PATCH', body: JSON.stringify({ enabled: !item.enabled }) }
      );
      setAutomations((prev) => prev.map((a) => (a.id === item.id ? data.automation : a)));
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Update failed.', 'err');
    }
  };

  const fetchRuns = async (autoId: string) => {
    setLoadingRunsId(autoId);
    try {
      const data = await apiFetch<{ runs: AutomationRunItem[] }>(
        `/api/automations/${encodeURIComponent(autoId)}/runs`
      );
      setRunsByAutoId((prev) => ({ ...prev, [autoId]: data.runs || [] }));
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not load pipeline run logs.', 'err');
    } finally {
      setLoadingRunsId(null);
    }
  };

  const handleRunNow = async (item: AutomationItem, samplePayload?: Record<string, unknown>) => {
    if (samplePayload) setTestingWebhookId(item.id);
    else setRunningId(item.id);

    try {
      const data = await apiFetch<{ automation: AutomationItem }>(
        `/api/automations/${encodeURIComponent(item.id)}/run`,
        {
          method: 'POST',
          body: JSON.stringify(samplePayload ? { payload: samplePayload } : {}),
        }
      );
      setAutomations((prev) => prev.map((a) => (a.id === item.id ? data.automation : a)));
      onToast(samplePayload ? 'Test webhook payload processed through pipeline.' : 'Automation executed.');
      onRefreshStats();
      if (expandedRunsId === item.id) {
        void fetchRuns(item.id);
      }
    } catch (err) {
      const errAutomation = (err as { data?: { automation?: AutomationItem } })?.data?.automation;
      if (errAutomation) {
        setAutomations((prev) => prev.map((a) => (a.id === item.id ? errAutomation : a)));
      }
      onToast(err instanceof Error ? err.message : 'Run failed.', 'err');
    } finally {
      setRunningId(null);
      setTestingWebhookId(null);
    }
  };

  const handleRotateWebhookToken = async (item: AutomationItem) => {
    setRotatingTokenId(item.id);
    try {
      const data = await apiFetch<{ webhook_token: string }>(
        `/api/automations/${encodeURIComponent(item.id)}/webhook-token`,
        { method: 'POST' }
      );
      setAutomations((prev) =>
        prev.map((a) => (a.id === item.id ? { ...a, webhook_token: data.webhook_token } : a))
      );
      setRevealedSecrets((prev) => ({ ...prev, [item.id]: true }));
      onToast('Webhook signing secret rotated.');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Secret rotation failed.', 'err');
    } finally {
      setRotatingTokenId(null);
    }
  };

  const handleCopyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      onToast(`${label} copied to clipboard.`);
    } catch {
      onToast('Clipboard access failed.', 'err');
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await apiFetch(`/api/automations/${encodeURIComponent(id)}`, { method: 'DELETE' });
      setAutomations((prev) => prev.filter((a) => a.id !== id));
      if (editingId === id) resetForm();
      onToast('Automation deleted.');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Delete failed.', 'err');
    }
  };

  const scopedAutomations = useMemo(() => {
    return automations.filter((a) => {
      if (selectedFolderId && a.folder_id !== selectedFolderId) return false;
      if (statusFilter === 'enabled' && !a.enabled) return false;
      if (statusFilter === 'paused' && a.enabled) return false;
      return true;
    });
  }, [automations, selectedFolderId, statusFilter]);

  const enabledCount = automations.filter((a) => Boolean(a.enabled)).length;
  const errorCount = automations.filter((a) => a.last_status === 'error').length;
  const activeIntegrationMeta = INTEGRATIONS.find((i) => i.id === integration);
  const activeSourceMeta = SOURCE_TYPES.find((s) => s.id === sourceType);
  const folderName = (fid?: string | null) => folders.find((f) => f.id === fid)?.name || '';
  const originUrl = typeof window !== 'undefined' ? window.location.origin : '';

  return (
    <div className="h-full overflow-y-auto px-4 py-6 sm:px-6">
      <div className="mx-auto max-w-6xl space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3.5">
            <BeruBrandLogo size="md" />
            <div>
              <h2 className="font-display text-2xl font-bold text-slate-900 dark:text-white">
                {language === 'bn' ? 'অটোমেশন ও ওয়ার্কফ্লো স্টুডিও' : 'Automation & Workflow Studio'}
              </h2>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                {language === 'bn'
                  ? 'ট্রিগার → AI এজেন্ট → অ্যাকশন ওয়ার্কফ্লো এবং দ্রুত ওয়েবহুক'
                  : 'Generic Trigger → AI Agent → Actions workflows plus quick cron & inbound webhooks.'}
              </p>
            </div>
          </div>

          <div className="inline-flex rounded-xl border border-slate-200 bg-slate-100 p-1 dark:border-slate-700 dark:bg-slate-900">
            <button
              type="button"
              onClick={() => setWorkspaceMode('workflows')}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                workspaceMode === 'workflows'
                  ? 'bg-violet-600 text-white'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-300'
              }`}
            >
              {language === 'bn' ? 'ওয়ার্কফ্লো ইঞ্জিন' : 'Workflow Engine'}
            </button>
            <button
              type="button"
              onClick={() => setWorkspaceMode('quick_webhooks')}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                workspaceMode === 'quick_webhooks'
                  ? 'bg-violet-600 text-white'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-300'
              }`}
            >
              {language === 'bn' ? 'দ্রুত ওয়েবহুক' : 'Quick Webhooks & Cron'}
            </button>
          </div>
        </div>

        {workspaceMode === 'workflows' ? (
          <WorkflowBuilderWorkspace
            providers={providers}
            appLanguage={language}
            onRefreshStats={onRefreshStats}
            onToast={onToast}
          />
        ) : (
          <div className="space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <button
                type="button"
                onClick={applyShopInventoryTemplate}
                className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-300 bg-indigo-50 px-3 py-1.5 text-xs font-medium text-indigo-700 hover:bg-indigo-100 dark:border-indigo-500/40 dark:bg-indigo-950/40 dark:text-indigo-300 dark:hover:bg-indigo-900/50 whitespace-nowrap"
              >
                <Webhook className="h-3.5 w-3.5" />
                Preset: Gmail Inventory → WhatsApp
              </button>
              <div className="font-mono text-xs text-slate-500 tabular-nums dark:text-slate-400">
                Total {automations.length} · Enabled {enabledCount} · Paused {automations.length - enabledCount} · Errors{' '}
                {errorCount}
              </div>
            </div>

        {/* Natural Language Automation Builder */}
        <form
          onSubmit={handleParseNaturalLanguage}
          className="flex flex-col gap-2 rounded-2xl border border-indigo-200 bg-indigo-50/40 p-4 sm:flex-row sm:items-center dark:border-indigo-900/50 dark:bg-indigo-950/20"
        >
          <input
            value={nlInput}
            onChange={(e) => setNlInput(e.target.value)}
            placeholder="Describe a pipeline (e.g. When Gmail receives shop inventory emails, summarize price drops and dispatch to WhatsApp)…"
            className="flex-1 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
          />
          <button
            type="submit"
            disabled={parsingNl || !nlInput.trim()}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-40 whitespace-nowrap"
          >
            <Wand2 className="h-3.5 w-3.5" />
            {parsingNl ? 'Parsing…' : 'Parse with Agent'}
          </button>
        </form>

        {/* 3-Stage Event-Driven Pipeline Builder Form */}
        <form
          ref={formRef}
          onSubmit={handleSave}
          className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#121620]"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
              {editingId ? 'Edit Automation Pipeline' : 'New 3-Stage Automation Pipeline'}
            </h3>
            {editingId && (
              <button
                type="button"
                onClick={resetForm}
                className="text-xs text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
              >
                Cancel Edit
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                Pipeline Name
              </label>
              <input
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Gmail Shop Inventory → WhatsApp"
                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-white"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                Project Workspace
              </label>
              <select
                value={folderId}
                onChange={(e) => setFolderId(e.target.value)}
                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-white"
              >
                <option value="">Global (No Project)</option>
                {folders.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Stage 1: Data Source */}
          <div className="space-y-3 rounded-xl border border-slate-200/90 bg-slate-50/70 p-3.5 dark:border-white/10 dark:bg-[#0D1017]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
                1. Data Source &amp; Trigger
              </span>
              <span className="text-[11px] text-slate-500 dark:text-slate-400">{activeSourceMeta?.hint}</span>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                  Inbound Source Type
                </label>
                <select
                  value={sourceType}
                  onChange={(e) => setSourceType(e.target.value as AutomationSourceType)}
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                >
                  {SOURCE_TYPES.map((st) => (
                    <option key={st.id} value={st.id}>
                      {st.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                  Payload Extraction Hint (optional)
                </label>
                <input
                  value={dataMappingHint}
                  onChange={(e) => setDataMappingHint(e.target.value)}
                  placeholder="e.g. Extract SKU, price, stock_qty from JSON body"
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                />
              </div>
            </div>
            {sourceType === 'https_json' && (
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                  Source HTTPS JSON Feed URL
                </label>
                <input
                  value={sourceUrl}
                  onChange={(e) => setSourceUrl(e.target.value)}
                  placeholder="https://api.myshop.com/v1/inventory.json"
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-xs text-slate-900 outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                />
              </div>
            )}
            <CronScheduler value={schedule} onChange={setSchedule} />
          </div>

          {/* Stage 2: AI Processing */}
          <div className="space-y-3 rounded-xl border border-slate-200/90 bg-slate-50/70 p-3.5 dark:border-white/10 dark:bg-[#0D1017]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold uppercase tracking-wider text-purple-600 dark:text-purple-400">
                2. AI Processing &amp; Routing
              </span>
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                Uses your active rotation policy if backup providers are configured
              </span>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                Model Provider (optional)
              </label>
              <select
                value={providerId}
                onChange={(e) => setProviderId(e.target.value)}
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-white"
              >
                <option value="">Auto-Router + Failover</option>
                {providers
                  .filter((p) => p.enabled)
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.defaultModel})
                    </option>
                  ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                AI Transformation Prompt
              </label>
              <textarea
                required
                rows={2}
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder="How should AI transform the inbound webhook or feed data before dispatching?"
                className="w-full rounded-lg border border-slate-200 bg-white p-3 text-sm text-slate-900 outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-white"
              />
            </div>
          </div>

          {/* Stage 3: Target Dispatch */}
          <div className="space-y-3 rounded-xl border border-slate-200/90 bg-slate-50/70 p-3.5 dark:border-white/10 dark:bg-[#0D1017]">
            <span className="block text-xs font-semibold uppercase tracking-wider text-emerald-600 dark:text-emerald-400">
              3. Target Dispatch
            </span>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                  Target Platform
                </label>
                <select
                  value={integration}
                  onChange={(e) => setIntegration(e.target.value as AutomationIntegration)}
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                >
                  {INTEGRATIONS.map((it) => (
                    <option key={it.id} value={it.id}>
                      {it.label}
                    </option>
                  ))}
                </select>
              </div>
              {integration !== 'none' && (
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                    Target ({activeIntegrationMeta?.targetHint || 'Recipient / Channel'})
                  </label>
                  <input
                    value={integrationTarget}
                    onChange={(e) => setIntegrationTarget(e.target.value)}
                    placeholder={activeIntegrationMeta?.targetHint || '+1555... or #general'}
                    className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                  />
                </div>
              )}
            </div>

            {(integration === 'webhook' || integration === 'whatsapp' || integration === 'slack') && (
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                  Delivery Webhook URL (HTTPS required for automatic dispatch)
                </label>
                <input
                  value={webhookUrl}
                  onChange={(e) => setWebhookUrl(e.target.value)}
                  placeholder="https://graph.facebook.com/... or https://hooks.example.com/..."
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-xs text-slate-900 outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                />
              </div>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="submit"
              disabled={saving || !name.trim() || !prompt.trim() || !isValidSchedule(schedule)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-40 whitespace-nowrap"
            >
              {editingId ? <Check className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
              {saving ? 'Saving…' : editingId ? 'Update Pipeline' : 'Create Pipeline'}
            </button>
          </div>
        </form>

        {/* Dashboard Filter Strip */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1 dark:bg-slate-900">
            {(['all', 'enabled', 'paused'] as const).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={`rounded-md px-3 py-1 text-xs font-medium capitalize ${
                  statusFilter === st
                    ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-800 dark:text-white'
                    : 'text-slate-500 hover:text-slate-800 dark:text-slate-400'
                }`}
              >
                {st}
              </button>
            ))}
          </div>
          {selectedFolderId && (
            <span className="font-mono text-xs text-indigo-500 dark:text-indigo-400">
              Filtered by project: {folderName(selectedFolderId)}
            </span>
          )}
        </div>

        {/* Multi-Automation Pipeline Cards */}
        <div className="space-y-3">
          {scopedAutomations.length === 0 ? (
            <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500 dark:border-slate-800 dark:bg-[#121620] dark:text-slate-400">
              No matching automation pipelines yet.
            </div>
          ) : (
            scopedAutomations.map((a) => {
              let cfg: { target?: string; webhookUrl?: string } = {};
              try {
                cfg = JSON.parse(a.integration_config_json || '{}') as { target?: string; webhookUrl?: string };
              } catch {
                cfg = {};
              }
              let pipelineCfg: Partial<AutomationPipelineConfig> = {};
              try {
                pipelineCfg = JSON.parse(a.pipeline_json || '{}') as Partial<AutomationPipelineConfig>;
              } catch {
                pipelineCfg = {};
              }
              const srcMeta = SOURCE_TYPES.find((s) => s.id === (pipelineCfg.sourceType || 'manual_or_cron'));
              const proj = folderName(a.folder_id);
              const integLabel = INTEGRATIONS.find((i) => i.id === a.integration)?.label || a.integration || 'None';
              const nextTriggerDate = getNextTriggerFromExpression(a.schedule, new Date(nowMs), a.next_run_at);
              const countdown = nextTriggerDate ? formatCountdown(nextTriggerDate, nowMs) : null;
              const endpointUrl = `${originUrl}/api/webhooks/automations/${encodeURIComponent(a.id)}`;
              const isSecretVisible = Boolean(revealedSecrets[a.id]);
              const runsOpen = expandedRunsId === a.id;
              const runsList = runsByAutoId[a.id] || [];

              return (
                <div
                  key={a.id}
                  className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-[#121620]"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-semibold text-slate-900 dark:text-white">{a.name}</div>

                      {/* 3-Stage Flow Strip */}
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-300">
                        <span className="rounded-md border border-indigo-200/80 bg-indigo-50/70 px-2 py-0.5 text-[11px] text-indigo-700 dark:border-indigo-500/30 dark:bg-indigo-950/40 dark:text-indigo-300">
                          {srcMeta?.label.split(' (')[0] || 'Event Source'}
                        </span>
                        <ArrowRight className="h-3 w-3 text-slate-400" />
                        <span className="rounded-md border border-purple-200/80 bg-purple-50/70 px-2 py-0.5 text-[11px] text-purple-700 dark:border-purple-500/30 dark:bg-purple-950/40 dark:text-purple-300">
                          AI Process
                        </span>
                        <ArrowRight className="h-3 w-3 text-slate-400" />
                        <span className="rounded-md border border-emerald-200/80 bg-emerald-50/70 px-2 py-0.5 text-[11px] text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-950/40 dark:text-emerald-300">
                          {integLabel}
                          {cfg.target ? ` (${cfg.target})` : ''}
                        </span>
                      </div>

                      <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                        <span className="font-medium text-indigo-600 dark:text-indigo-400">{describeSchedule(a.schedule)}</span>
                        <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                          {a.schedule}
                        </code>
                        {proj && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="text-indigo-500">{proj}</span>
                          </>
                        )}
                      </div>

                      <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
                        {nextTriggerDate && countdown ? (
                          <div
                            title={`Next scheduled trigger: ${nextTriggerDate.toLocaleString()}`}
                            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 font-mono text-[11px] tabular-nums transition-colors ${
                              !a.enabled
                                ? 'border-slate-200 bg-slate-100/80 text-slate-500 dark:border-slate-800 dark:bg-slate-900/70 dark:text-slate-400'
                                : countdown.isImminent
                                  ? 'border-emerald-300/80 bg-emerald-50 text-emerald-700 dark:border-emerald-800/70 dark:bg-emerald-950/40 dark:text-emerald-300'
                                  : 'border-indigo-200/80 bg-indigo-50/70 text-indigo-700 dark:border-indigo-900/60 dark:bg-indigo-950/30 dark:text-indigo-300'
                            }`}
                          >
                            {a.enabled && (
                              <span
                                className={`h-1.5 w-1.5 rounded-full ${
                                  countdown.isImminent ? 'bg-emerald-500 animate-pulse' : 'bg-indigo-500'
                                }`}
                              />
                            )}
                            <Timer className="h-3.5 w-3.5 shrink-0" />
                            <span className="font-sans font-medium">
                              {a.enabled ? 'Next Run:' : 'Paused (next:'}
                            </span>
                            <span className="font-semibold">
                              {countdown.label}
                              {!a.enabled ? ')' : ''}
                            </span>
                          </div>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 font-mono text-[11px] text-slate-500 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">
                            <Webhook className="h-3.5 w-3.5 shrink-0" />
                            Event-Driven Webhook Trigger
                          </span>
                        )}
                      </div>
                    </div>
                    <label className="inline-flex shrink-0 cursor-pointer items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
                      <input type="checkbox" checked={Boolean(a.enabled)} onChange={() => handleToggle(a)} />
                      <span>{a.enabled ? 'Enabled' : 'Paused'}</span>
                    </label>
                  </div>

                  {/* Webhook Inbound URL & Signing Secret Box */}
                  <div className="space-y-2 rounded-xl border border-slate-200/80 bg-slate-50/70 p-3 text-xs dark:border-white/10 dark:bg-[#0D1017]">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium text-slate-600 dark:text-slate-300">Webhook Endpoint</span>
                      <div className="flex min-w-0 flex-1 items-center justify-end gap-1.5">
                        <code className="max-w-full truncate rounded bg-white px-2 py-1 font-mono text-[11px] text-slate-700 ring-1 ring-slate-200 dark:bg-slate-900 dark:text-slate-200 dark:ring-white/10">
                          POST {endpointUrl}
                        </code>
                        <button
                          type="button"
                          onClick={() => void handleCopyText(endpointUrl, 'Webhook URL')}
                          className="inline-flex shrink-0 items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 dark:border-white/10 dark:bg-slate-900 dark:text-slate-200"
                        >
                          <Copy className="h-3 w-3" />
                          Copy URL
                        </button>
                      </div>
                    </div>

                    {a.webhook_token && (
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-medium text-slate-600 dark:text-slate-300">
                          Bearer / <code className="font-mono text-[11px]">x-webhook-secret</code>
                        </span>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <code className="rounded bg-white px-2 py-1 font-mono text-[11px] text-slate-700 ring-1 ring-slate-200 dark:bg-slate-900 dark:text-slate-200 dark:ring-white/10">
                            {isSecretVisible ? a.webhook_token : `${a.webhook_token.slice(0, 10)}••••••••••••`}
                          </code>
                          <button
                            type="button"
                            onClick={() =>
                              setRevealedSecrets((prev) => ({ ...prev, [a.id]: !prev[a.id] }))
                            }
                            aria-label={isSecretVisible ? 'Hide webhook secret' : 'Reveal webhook secret'}
                            className="rounded-md border border-slate-200 bg-white p-1 text-slate-600 hover:bg-slate-100 dark:border-white/10 dark:bg-slate-900 dark:text-slate-300"
                          >
                            {isSecretVisible ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleCopyText(a.webhook_token || '', 'Webhook secret')}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 dark:border-white/10 dark:bg-slate-900 dark:text-slate-200"
                          >
                            <Copy className="h-3 w-3" />
                            Copy
                          </button>
                          <button
                            type="button"
                            disabled={rotatingTokenId === a.id}
                            onClick={() => void handleRotateWebhookToken(a)}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40 dark:border-white/10 dark:bg-slate-900 dark:text-slate-200"
                          >
                            <RotateCw className={`h-3 w-3 ${rotatingTokenId === a.id ? 'animate-spin' : ''}`} />
                            Rotate
                          </button>
                        </div>
                      </div>
                    )}
                  </div>

                  <p className="text-xs text-slate-700 dark:text-slate-300">{a.prompt}</p>

                  {a.last_status && (
                    <div
                      className={`text-xs font-medium ${
                        a.last_status === 'ok'
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-rose-600 dark:text-rose-400'
                      }`}
                    >
                      {a.last_status === 'ok' ? 'Last run succeeded' : `Last run failed: ${a.last_error}`}
                    </div>
                  )}

                  {a.last_output && (
                    <details className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs dark:border-slate-800 dark:bg-slate-900/50">
                      <summary className="cursor-pointer font-medium text-slate-700 dark:text-slate-200">
                        Last output
                      </summary>
                      <div className="mt-2">
                        <MarkdownView content={a.last_output} onToast={(m) => onToast(m)} />
                      </div>
                    </details>
                  )}

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={runningId === a.id || testingWebhookId === a.id}
                      onClick={() => void handleRunNow(a)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:text-slate-200 whitespace-nowrap"
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                      {runningId === a.id ? 'Running…' : 'Run Now'}
                    </button>
                    <button
                      type="button"
                      disabled={runningId === a.id || testingWebhookId === a.id}
                      onClick={() =>
                        void handleRunNow(a, {
                          event: 'gmail.inventory_email',
                          from: 'suppliers@myshop.example',
                          subject: 'Live Shop Inventory & Price Update',
                          receivedAt: new Date().toISOString(),
                          items: [
                            { sku: 'ELC-104', name: 'USB-C Dock Pro', stock: 3, unitPrice: '$49.00' },
                            { sku: 'AUD-219', name: 'Studio Mic Kit', stock: 18, unitPrice: '$89.00' },
                          ],
                        })
                      }
                      className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50/70 px-3 py-1.5 text-xs font-medium text-indigo-700 hover:bg-indigo-100 disabled:opacity-40 dark:border-indigo-500/30 dark:bg-indigo-950/30 dark:text-indigo-300 whitespace-nowrap"
                    >
                      <Webhook className="h-3.5 w-3.5" />
                      {testingWebhookId === a.id ? 'Simulating…' : 'Test Webhook'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (runsOpen) {
                          setExpandedRunsId(null);
                        } else {
                          setExpandedRunsId(a.id);
                          void fetchRuns(a.id);
                        }
                      }}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 whitespace-nowrap"
                    >
                      <History className="h-3.5 w-3.5" />
                      {runsOpen ? 'Hide Logs' : 'Run Logs'}
                    </button>
                    <button
                      type="button"
                      onClick={() => startEdit(a)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 whitespace-nowrap"
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                      Edit
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDelete(a.id)}
                      aria-label="Delete automation"
                      className="rounded-lg border border-rose-200 p-1.5 text-rose-600 hover:bg-rose-50 dark:border-rose-900/60 dark:text-rose-400"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  {runsOpen && (
                    <div className="space-y-2 rounded-xl border border-slate-200/80 bg-slate-50/70 p-3 text-xs dark:border-white/10 dark:bg-[#0D1017]">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-slate-700 dark:text-slate-200">
                          Pipeline Execution History
                        </span>
                        <button
                          type="button"
                          onClick={() => void fetchRuns(a.id)}
                          className="text-[11px] font-medium text-indigo-600 hover:underline dark:text-indigo-400"
                        >
                          {loadingRunsId === a.id ? 'Refreshing…' : 'Refresh'}
                        </button>
                      </div>
                      {runsList.length === 0 ? (
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">
                          {loadingRunsId === a.id ? 'Loading run logs…' : 'No executions recorded yet.'}
                        </p>
                      ) : (
                        <div className="max-h-56 space-y-2 overflow-y-auto">
                          {runsList.map((r) => {
                            const ok = !r.error;
                            return (
                              <div
                                key={r.id}
                                className="rounded-lg border border-slate-200/80 bg-white p-2.5 dark:border-white/10 dark:bg-[#141720]"
                              >
                                <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px]">
                                  <span
                                    className={`font-semibold ${
                                      ok
                                        ? 'text-emerald-600 dark:text-emerald-400'
                                        : 'text-rose-600 dark:text-rose-400'
                                    }`}
                                  >
                                    {ok ? 'OK' : 'ERROR'} · {r.trigger_type} · {r.latency_ms}ms
                                  </span>
                                  <span className="text-slate-400 tabular-nums">
                                    {new Date(r.created_at).toLocaleString()}
                                  </span>
                                </div>
                                {r.source_summary && (
                                  <div className="mt-1 truncate text-[11px] text-slate-500 dark:text-slate-400">
                                    Source: {r.source_summary}
                                  </div>
                                )}
                                {r.dispatch_status && (
                                  <div className="mt-0.5 text-[11px] text-slate-600 dark:text-slate-300">
                                    Dispatch: {r.dispatch_status}
                                    {r.dispatch_target ? ` (${r.dispatch_target})` : ''}
                                  </div>
                                )}
                                {r.error && (
                                  <div className="mt-1 text-[11px] text-rose-600 dark:text-rose-400">{r.error}</div>
                                )}
                                {r.output_text && (
                                  <div className="mt-1 line-clamp-2 text-[11px] text-slate-500 dark:text-slate-400">
                                    {r.output_text}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
          </div>
        )}
      </div>
    </div>
  );
};

/* ============================================================
   INSIGHTS WORKSPACE (Real DB metrics + SVG Chart)
   ============================================================ */
export const InsightsWorkspace: React.FC<{
  stats: UsageStats;
  syncState?: RealtimeSyncState;
  currentLatencyMs?: number | null;
  telemetryVersion?: number;
  connectedDevicesCount?: number;
  onProbeSync?: () => Promise<number | null>;
}> = ({
  stats,
  syncState,
  currentLatencyMs,
  telemetryVersion,
  connectedDevicesCount,
  onProbeSync,
}) => {
  const maxDaily = Math.max(1, ...(stats.daily || []).map((d) => d.requests));
  const maxProv = Math.max(1, ...(stats.byProvider || []).map((p) => p.count));

  return (
    <div className="h-full overflow-y-auto px-4 py-6 sm:px-6 [background-image:radial-gradient(100%_50%_at_50%_0%,rgba(var(--beru-accent-rgb),0.08),transparent_60%)]">
      <div className="mx-auto max-w-5xl space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
              Usage &amp; Latency Insights
            </h2>
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
              Live database metrics, real-time WebSocket sync health, and model latency across provider sessions.
            </p>
          </div>
          <div className="inline-flex items-center gap-2 border-b border-slate-200 pb-1 text-xs font-medium text-slate-600 dark:border-white/10 dark:text-slate-300">
            <span className="h-2 w-2 rounded-full bg-emerald-500" />
            <span>SQLite Active · Encrypted Storage</span>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3.5 sm:grid-cols-3 lg:grid-cols-6">
          {[
            { label: 'Responses', value: stats.messageCount },
            { label: 'Total Tokens', value: (stats.tokensIn || 0) + (stats.tokensOut || 0) },
            { label: 'Avg Latency', value: `${stats.avgLatencyMs || 0}ms` },
            { label: 'Conversations', value: stats.conversations },
            { label: 'Images', value: stats.assets },
            { label: 'Memories', value: stats.memories },
          ].map((c) => (
            <div
              key={c.label}
              className="relative overflow-hidden rounded-2xl border border-slate-200/80 bg-white p-4 transition-colors hover:border-slate-300 dark:border-white/10 dark:bg-[#121620] dark:hover:border-white/20"
            >
              <div className="font-mono text-xl font-bold tracking-tight text-slate-900 tabular-nums dark:text-white">
                {c.value}
              </div>
              <div className="mt-1 text-xs font-medium text-slate-500 dark:text-slate-400">{c.label}</div>
            </div>
          ))}
        </div>

        <SyncLatencyChart
          syncState={syncState}
          currentLatencyMs={currentLatencyMs}
          telemetryVersion={telemetryVersion}
          connectedDevicesCount={connectedDevicesCount}
          onProbeSync={onProbeSync}
        />

        <div className="rounded-2xl border border-slate-200/80 bg-white p-6 shadow-sm dark:border-white/10 dark:bg-[#121620]">
          <div className="mb-4 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-white">14-Day Request Activity</h3>
            <span className="text-xs text-slate-400 font-mono">Daily volume</span>
          </div>
          {!stats.daily?.length ? (
            <div className="flex h-36 items-center justify-center text-xs text-slate-400">
              No recorded usage yet. Start chatting or running automations to populate analytics.
            </div>
          ) : (
            <div className="flex h-44 items-end gap-2 sm:gap-3">
              {stats.daily.map((d) => {
                const hPct = Math.max(10, Math.round((d.requests / maxDaily) * 100));
                return (
                  <div key={d.day} className="flex flex-1 flex-col items-center gap-2">
                    <span className="font-mono text-[10px] font-medium text-slate-500 tabular-nums dark:text-slate-400">
                      {d.requests}
                    </span>
                    <div className="flex h-32 w-full items-end rounded-xl bg-slate-100 p-1.5 dark:bg-slate-900/80">
                      <div
                        className="w-full rounded-lg bg-gradient-to-t from-indigo-600 to-violet-500 shadow-[0_0_12px_rgba(var(--beru-accent-rgb),0.35)] transition-all duration-300 hover:opacity-90"
                        style={{ height: `${hPct}%` }}
                        title={`${d.day}: ${d.requests} requests · ${d.tokens} tokens · avg ${d.avgLatencyMs}ms`}
                      />
                    </div>
                    <span className="font-mono text-[10px] text-slate-500 tabular-nums dark:text-slate-400">
                      {d.day.slice(5)}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="rounded-2xl border border-slate-200/80 bg-white p-6 shadow-sm dark:border-white/10 dark:bg-[#121620]">
          <h3 className="mb-4 text-sm font-semibold text-slate-900 dark:text-white">Provider Performance & Latency</h3>
          {!stats.byProvider?.length ? (
            <div className="flex h-24 items-center justify-center text-xs text-slate-400">
              No provider usage recorded yet.
            </div>
          ) : (
            <div className="space-y-4">
              {stats.byProvider.map((p) => (
                <div key={p.provider} className="grid grid-cols-12 items-center gap-3 text-xs">
                  <span className="col-span-4 truncate font-medium text-slate-800 dark:text-slate-200">
                    {p.provider}
                  </span>
                  <div className="col-span-5 h-3 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-900">
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-teal-400 shadow-sm"
                      style={{ width: `${Math.max(6, Math.round((p.count / maxProv) * 100))}%` }}
                    />
                  </div>
                  <span className="col-span-3 text-right font-mono text-slate-500 tabular-nums dark:text-slate-400">
                    {p.count} req · {p.avgLatencyMs}ms
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

/* ============================================================
   API PROVIDER MANAGER (8 Pre-Populated + Custom + Quick Activate)
   ============================================================ */
const PRESETS: Record<
  string,
  { vendor: string; baseUrl: string; defaultModel: string; models: string; capabilities: string[]; allowLocal?: boolean }
> = {
  openai: {
    vendor: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
    models: 'gpt-4o-mini, gpt-4o, gpt-4.1-mini, o3-mini, o4-mini, dall-e-3, tts-1, whisper-1',
    capabilities: ['chat', 'vision', 'image', 'audio', 'translate', 'research'],
  },
  anthropic: {
    vendor: 'anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    defaultModel: 'claude-sonnet-4-20250514',
    models: 'claude-sonnet-4-20250514, claude-3-5-haiku-latest',
    capabilities: ['chat', 'vision', 'translate', 'research'],
  },
  gemini: {
    vendor: 'google',
    baseUrl: 'https://generativelanguage.googleapis.com',
    defaultModel: 'gemini-4-hydrogen',
    models: 'gemini-4-hydrogen, gemini-4-neon, gemini-3.1-flash-lite',
    capabilities: ['chat', 'vision', 'translate', 'research'],
  },
  deepseek: {
    vendor: 'deepseek',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    models: 'deepseek-chat, deepseek-reasoner',
    capabilities: ['chat', 'translate', 'research'],
  },
  grok: {
    vendor: 'grok',
    baseUrl: 'https://api.x.ai/v1',
    defaultModel: 'grok-3-mini',
    models: 'grok-3-mini, grok-3, grok-2-vision-1212',
    capabilities: ['chat', 'vision', 'translate', 'research'],
  },
  openrouter: {
    vendor: 'openrouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'openai/gpt-4o-mini',
    models: 'openai/gpt-4o-mini, anthropic/claude-3.5-sonnet, meta-llama/llama-3.3-70b-instruct',
    capabilities: ['chat', 'vision', 'translate', 'research'],
  },
  tavily: {
    vendor: 'tavily',
    baseUrl: 'https://api.tavily.com',
    defaultModel: 'tavily-search',
    models: 'tavily-search',
    capabilities: ['research'],
  },
  brave: {
    vendor: 'brave',
    baseUrl: 'https://api.search.brave.com',
    defaultModel: 'brave-search',
    models: 'brave-search',
    capabilities: ['research'],
  },
  serper: {
    vendor: 'serper',
    baseUrl: 'https://google.serper.dev',
    defaultModel: 'serper-search',
    models: 'serper-search',
    capabilities: ['research'],
  },
  ollama: {
    vendor: 'ollama',
    baseUrl: 'http://127.0.0.1:11434/v1',
    defaultModel: 'llama3.1',
    models: 'llama3.1, qwen2.5, mistral',
    capabilities: ['chat', 'translate', 'research'],
    allowLocal: true,
  },
};

const PROVIDER_CONSOLE_META: Record<string, { displayName?: string; consoleUrl: string; keyHint: string }> = {
  google: {
    displayName: 'Google Gemini',
    consoleUrl: 'https://aistudio.google.com/app/apikey',
    keyHint: 'AIza...',
  },
  openai: {
    displayName: 'OpenAI',
    consoleUrl: 'https://platform.openai.com/api-keys',
    keyHint: 'sk-...',
  },
  anthropic: {
    displayName: 'Anthropic Claude',
    consoleUrl: 'https://console.anthropic.com/settings/keys',
    keyHint: 'sk-ant-...',
  },
  deepseek: {
    displayName: 'DeepSeek',
    consoleUrl: 'https://platform.deepseek.com/api_keys',
    keyHint: 'sk-...',
  },
  grok: {
    displayName: 'Grok (xAI)',
    consoleUrl: 'https://console.x.ai/',
    keyHint: 'xai-...',
  },
  openrouter: {
    displayName: 'OpenRouter',
    consoleUrl: 'https://openrouter.ai/keys',
    keyHint: 'sk-or-...',
  },
  tavily: {
    displayName: 'Tavily Search',
    consoleUrl: 'https://app.tavily.com/home',
    keyHint: 'tvly-...',
  },
  brave: {
    displayName: 'Brave Search',
    consoleUrl: 'https://api.search.brave.com/app/keys',
    keyHint: 'BSA...',
  },
  serper: {
    displayName: 'Serper Search',
    consoleUrl: 'https://serper.dev/api-key',
    keyHint: 'serper API key...',
  },
  ollama: {
    displayName: 'Ollama Local',
    consoleUrl: 'https://ollama.com/download',
    keyHint: 'http://127.0.0.1:11434/v1',
  },
};

const FALLBACK_ROTATION_POLICY: KeyRotationPolicy = {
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

const ROTATION_STRATEGIES: Array<{
  id: RotationStrategy;
  title: string;
  description: string;
}> = [
  {
    id: 'priority_failover',
    title: 'Priority Failover',
    description: 'Walk backup providers in configured ring or priority order whenever rate limits hit.',
  },
  {
    id: 'round_robin',
    title: 'Round-Robin Cycle',
    description: 'Advance the rotation cursor on every failure to distribute backup traffic evenly.',
  },
  {
    id: 'least_failures',
    title: 'Least Failures',
    description: 'Prefer healthy backups with the lowest recent rate-limit and error count.',
  },
];

const API_TAB_PANEL_VARIANTS = {
  enter: ({ dir, reduced }: { dir: number; reduced: boolean }) => ({
    opacity: 0,
    x: reduced ? 0 : dir >= 0 ? 12 : -12,
  }),
  center: {
    opacity: 1,
    x: 0,
  },
  exit: ({ dir, reduced }: { dir: number; reduced: boolean }) => ({
    opacity: 0,
    x: reduced ? 0 : dir >= 0 ? -12 : 12,
  }),
};

const API_TAB_ORDER = { providers: 0, rotation: 1, quotas: 2 } as const;
type ApiSubView = keyof typeof API_TAB_ORDER;

function formatCompactCount(n: number): string {
  const num = Number(n) || 0;
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(2).replace(/\.?0+$/, '')}M`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(1).replace(/\.0$/, '')}k`;
  return num.toLocaleString();
}

type QuotaVisualTone = 'nominal' | 'warn' | 'critical' | 'disabled';

const QuotaPercentRing: React.FC<{
  pct: number;
  used: number;
  tone: QuotaVisualTone;
  reduced: boolean;
  sizeClass?: string;
  label: string;
}> = ({ pct, used, tone, reduced, sizeClass = 'h-11 w-11', label }) => {
  const r = 17;
  const circumference = 2 * Math.PI * r;
  const clamped = Math.min(100, Math.max(0, Number.isFinite(pct) ? pct : 0));
  const displayPct = tone !== 'disabled' && used > 0 && clamped < 2 ? 2 : clamped;
  const dashOffset = circumference * (1 - displayPct / 100);

  const strokeCls =
    tone === 'critical'
      ? 'stroke-rose-500 drop-shadow-[0_0_6px_rgba(244,63,94,0.65)]'
      : tone === 'warn'
        ? 'stroke-amber-500 drop-shadow-[0_0_6px_rgba(245,158,11,0.55)]'
        : tone === 'nominal'
          ? 'stroke-emerald-500 drop-shadow-[0_0_5px_rgba(16,185,129,0.5)]'
          : 'stroke-slate-400 dark:stroke-slate-600';

  const textCls =
    tone === 'critical'
      ? 'text-rose-600 dark:text-rose-300'
      : tone === 'warn'
        ? 'text-amber-600 dark:text-amber-300'
        : tone === 'nominal'
          ? 'text-slate-800 dark:text-slate-100'
          : 'text-slate-500 dark:text-slate-400';

  const formattedPct =
    clamped >= 100 ? '100' : clamped >= 10 ? String(Math.round(clamped)) : clamped.toFixed(1).replace(/\.0$/, '');

  return (
    <div
      className={`relative inline-flex shrink-0 items-center justify-center ${sizeClass}`}
      aria-label={`${label} ${clamped.toFixed(1)}%`}
    >
      <svg viewBox="0 0 44 44" className="h-full w-full -rotate-90 overflow-visible">
        <circle
          cx="22"
          cy="22"
          r={r}
          fill="none"
          strokeWidth="3.5"
          className="stroke-slate-100 dark:stroke-slate-800/90"
        />
        <motion.circle
          cx="22"
          cy="22"
          r={r}
          fill="none"
          strokeWidth="3.5"
          strokeLinecap="round"
          strokeDasharray={circumference}
          initial={false}
          animate={{ strokeDashoffset: dashOffset }}
          transition={
            reduced
              ? { duration: 0.01 }
              : { type: 'spring', stiffness: 135, damping: 22, mass: 0.85 }
          }
          className={strokeCls}
        />
      </svg>
      <span className={`pointer-events-none absolute font-mono tabular-nums text-[10px] font-semibold leading-none ${textCls}`}>
        {formattedPct}%
      </span>
    </div>
  );
};

const PulsingRippleBeacon: React.FC<{
  tone: QuotaVisualTone;
  reduced: boolean;
  active?: boolean;
  energetic?: boolean;
}> = ({ tone, reduced, active = true, energetic = false }) => {
  const coreDotCls =
    tone === 'critical'
      ? 'bg-rose-500 shadow-[0_0_9px_rgba(244,63,94,0.95)]'
      : tone === 'warn'
        ? 'bg-amber-500 shadow-[0_0_8px_rgba(245,158,11,0.9)]'
        : tone === 'nominal'
          ? 'bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.9)]'
          : 'bg-slate-400 dark:bg-slate-500';

  const ringBorderCls =
    tone === 'critical'
      ? 'border-rose-400/90 shadow-[0_0_6px_rgba(244,63,94,0.65)]'
      : tone === 'warn'
        ? 'border-amber-400/85 shadow-[0_0_6px_rgba(245,158,11,0.55)]'
        : 'border-emerald-400/85 shadow-[0_0_6px_rgba(16,185,129,0.55)]';

  const auraBgCls =
    tone === 'critical'
      ? 'bg-rose-500/35'
      : tone === 'warn'
        ? 'bg-amber-500/30'
        : 'bg-emerald-500/30';

  const shouldAnimate = active && !reduced && tone !== 'disabled';
  const duration = tone === 'critical' ? 1.35 : tone === 'warn' || energetic ? 1.75 : 2.35;

  return (
    <span className="relative flex h-2.5 w-2.5 shrink-0 items-center justify-center">
      {shouldAnimate && (
        <>
          <motion.span
            aria-hidden="true"
            animate={{ scale: [0.95, 1.45, 0.95], opacity: [0.35, 0.75, 0.35] }}
            transition={{ duration: duration * 0.9, repeat: Infinity, ease: 'easeInOut' }}
            className={`absolute h-2 w-2 rounded-full blur-[1px] ${auraBgCls}`}
          />
          <motion.span
            aria-hidden="true"
            initial={{ scale: 0.75, opacity: 0.9 }}
            animate={{ scale: [0.75, 2.35], opacity: [0.9, 0] }}
            transition={{
              duration,
              repeat: Infinity,
              repeatDelay: 0.18,
              ease: [0.16, 1, 0.3, 1],
            }}
            className={`pointer-events-none absolute inset-0 rounded-full border ${ringBorderCls}`}
          />
          <motion.span
            aria-hidden="true"
            initial={{ scale: 0.75, opacity: 0 }}
            animate={{ scale: [0.75, 2.65], opacity: [0.75, 0] }}
            transition={{
              duration,
              delay: duration * 0.44,
              repeat: Infinity,
              repeatDelay: 0.18,
              ease: [0.16, 1, 0.3, 1],
            }}
            className={`pointer-events-none absolute inset-0 rounded-full border ${ringBorderCls}`}
          />
        </>
      )}
      <span className={`relative h-1.5 w-1.5 rounded-full ${coreDotCls}`} />
    </span>
  );
};

const LiveQuotaGlowBadge: React.FC<{
  tone: QuotaVisualTone;
  label: string;
  reduced: boolean;
  pulse?: boolean;
  energetic?: boolean;
  compact?: boolean;
}> = ({ tone, label, reduced, pulse = true, energetic = false, compact = false }) => {
  const wrapperCls =
    tone === 'critical'
      ? 'border-rose-500/45 bg-rose-500/12 text-rose-700 shadow-[0_0_15px_-3px_rgba(244,63,94,0.68)] dark:text-rose-300'
      : tone === 'warn'
        ? 'border-amber-500/45 bg-amber-500/12 text-amber-700 shadow-[0_0_14px_-3px_rgba(245,158,11,0.58)] dark:text-amber-300'
        : tone === 'nominal'
          ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 shadow-[0_0_13px_-3px_rgba(16,185,129,0.52)] dark:text-emerald-300'
          : 'border-slate-200 bg-slate-100/80 text-slate-500 dark:border-slate-700/80 dark:bg-slate-800/60 dark:text-slate-400';

  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border font-mono tabular-nums font-semibold whitespace-nowrap ${
        compact ? 'px-2 py-0.5 text-[10px]' : 'px-2.5 py-0.5 text-[11px]'
      } ${wrapperCls}`}
    >
      <PulsingRippleBeacon tone={tone} reduced={reduced} active={pulse} energetic={energetic} />
      <span>{label}</span>
    </span>
  );
};

const StrategyRingBadge: React.FC<{
  label: string;
  active?: boolean;
  reduced: boolean;
  compact?: boolean;
}> = ({ label, active = true, reduced, compact = false }) => {
  const shouldPulse = active && !reduced;
  return (
    <span className="relative inline-flex shrink-0 items-center justify-center">
      {shouldPulse && (
        <motion.span
          aria-hidden="true"
          initial={{ scale: 0.96, opacity: 0.55 }}
          animate={{ scale: [1, 1.14, 1.2], opacity: [0.5, 0.22, 0] }}
          transition={{ duration: 2.6, repeat: Infinity, repeatDelay: 0.35, ease: 'easeOut' }}
          className="pointer-events-none absolute -inset-[3px] rounded-full border border-indigo-400/75 dark:border-indigo-400/65"
        />
      )}
      <span
        className={`relative inline-flex items-center gap-1.5 rounded-full border font-mono font-semibold whitespace-nowrap ${
          compact ? 'px-2 py-0.5 text-[10px]' : 'px-2.5 py-0.5 text-[10px]'
        } ${
          active
            ? 'border-indigo-500/45 bg-indigo-500/12 text-indigo-700 shadow-[0_0_12px_-3px_rgba(var(--beru-accent-rgb),0.55)] dark:text-indigo-300'
            : 'border-slate-200 bg-slate-100/80 text-slate-500 dark:border-slate-700/80 dark:bg-slate-800/70 dark:text-slate-400'
        }`}
      >
        <span className="relative flex h-1.5 w-1.5 shrink-0 items-center justify-center">
          {shouldPulse && (
            <motion.span
              aria-hidden="true"
              animate={{ scale: [1, 2.2], opacity: [0.75, 0] }}
              transition={{ duration: 2.2, repeat: Infinity, ease: 'easeOut' }}
              className="absolute inset-0 rounded-full bg-indigo-400"
            />
          )}
          <span
            className={`relative h-1.5 w-1.5 rounded-full ${
              active ? 'bg-indigo-500 shadow-[0_0_6px_rgba(var(--beru-accent-rgb),0.9)]' : 'bg-slate-400 dark:bg-slate-500'
            }`}
          />
        </span>
        <span>{label}</span>
      </span>
    </span>
  );
};

export const ApiManagerWorkspace: React.FC<{
  providers: ProviderItem[];
  rotationPolicy?: KeyRotationPolicy;
  onRotationPolicyChange?: (policy: KeyRotationPolicy) => void;
  onRefreshProviders: () => Promise<void>;
  onToast: (msg: string, type?: 'ok' | 'err') => void;
}> = ({ providers, rotationPolicy, onRotationPolicyChange, onRefreshProviders, onToast }) => {
  const prefersReducedMotion = Boolean(useReducedMotion());
  const [subView, setSubView] = useState<ApiSubView>('providers');
  const [tabDirection, setTabDirection] = useState<1 | -1>(1);
  const switchSubView = useCallback(
    (next: ApiSubView) => {
      if (next === subView) return;
      setTabDirection(API_TAB_ORDER[next] >= API_TAB_ORDER[subView] ? 1 : -1);
      setSubView(next);
    },
    [subView]
  );
  const [modalOpen, setModalOpen] = useState(false);
  const [editId, setEditId] = useState('');
  const [name, setName] = useState('');
  const [vendor, setVendor] = useState('openai');
  const [baseUrl, setBaseUrl] = useState('https://api.openai.com/v1');
  const [apiKey, setApiKey] = useState('');
  const [defaultModel, setDefaultModel] = useState('gpt-4o-mini');
  const [models, setModels] = useState('');
  const [capabilities, setCapabilities] = useState<string[]>(['chat']);
  const [priority, setPriority] = useState(50);
  const [allowLocal, setAllowLocal] = useState(false);
  const [enabled, setEnabled] = useState(true);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Inline Quick Key / Local Endpoint state per provider ID
  const [quickInputs, setQuickInputs] = useState<Record<string, string>>({});
  const [activatingId, setActivatingId] = useState<string | null>(null);

  // Rotation policy state
  const [draftPolicy, setDraftPolicy] = useState<KeyRotationPolicy>(rotationPolicy || FALLBACK_ROTATION_POLICY);
  const [healthSnapshots, setHealthSnapshots] = useState<ProviderHealthSnapshotItem[]>([]);
  const [recentRotations, setRecentRotations] = useState<RotationEventItem[]>([]);
  const [loadingPolicy, setLoadingPolicy] = useState(false);
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [resettingCooldowns, setResettingCooldowns] = useState(false);

  // Rate limits & token quotas monitor state
  const [quotas, setQuotas] = useState<ProviderQuotaSnapshot[]>([]);
  const [quotaSummary, setQuotaSummary] = useState<ProviderQuotasSummary | null>(null);
  const [loadingQuotas, setLoadingQuotas] = useState(false);
  const [livePollingQuotas, setLivePollingQuotas] = useState(true);
  const [quotaFilter, setQuotaFilter] = useState<'all' | 'active' | 'alerts' | 'inactive'>('all');
  const [quotaQuery, setQuotaQuery] = useState('');
  const [editingQuotaId, setEditingQuotaId] = useState<string | null>(null);
  const [editRpmLimit, setEditRpmLimit] = useState('60');
  const [editTpmLimit, setEditTpmLimit] = useState('200000');
  const [editDailyLimit, setEditDailyLimit] = useState('2000000');
  const [savingQuotaId, setSavingQuotaId] = useState<string | null>(null);

  useEffect(() => {
    if (rotationPolicy) {
      setDraftPolicy(rotationPolicy);
    }
  }, [rotationPolicy]);

  const loadRotationStatus = useCallback(async () => {
    setLoadingPolicy(true);
    try {
      const res = await apiFetch<{
        policy: KeyRotationPolicy;
        healthSnapshots: ProviderHealthSnapshotItem[];
        recentRotations: RotationEventItem[];
      }>('/api/providers/rotation-policy');
      if (res.policy) {
        setDraftPolicy(res.policy);
        onRotationPolicyChange?.(res.policy);
      }
      setHealthSnapshots(res.healthSnapshots || []);
      setRecentRotations(res.recentRotations || []);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to load rotation policy.', 'err');
    } finally {
      setLoadingPolicy(false);
    }
  }, [onRotationPolicyChange, onToast]);

  const loadQuotas = useCallback(
    async (silent = false) => {
      if (!silent) setLoadingQuotas(true);
      try {
        const res = await apiFetch<ProviderQuotasResponse>('/api/providers/quotas');
        setQuotas(res.quotas || []);
        setQuotaSummary(res.summary || null);
      } catch (err) {
        if (!silent) {
          onToast(err instanceof Error ? err.message : 'Failed to load rate limits & quotas.', 'err');
        }
      } finally {
        if (!silent) setLoadingQuotas(false);
      }
    },
    [onToast]
  );

  useEffect(() => {
    if (subView === 'rotation') {
      void loadRotationStatus();
    } else if (subView === 'quotas') {
      void loadQuotas(false);
    }
  }, [subView, loadRotationStatus, loadQuotas]);

  useEffect(() => {
    if (subView !== 'quotas' || !livePollingQuotas) return;
    const id = window.setInterval(() => {
      void loadQuotas(true);
    }, 5000);
    return () => window.clearInterval(id);
  }, [subView, livePollingQuotas, loadQuotas]);

  const startEditQuota = (q: ProviderQuotaSnapshot) => {
    setEditingQuotaId(q.providerId);
    setEditRpmLimit(String(q.rpmLimit));
    setEditTpmLimit(String(q.tpmLimit));
    setEditDailyLimit(String(q.dailyTokenLimit));
  };

  const handleSaveQuotaLimits = async (providerId: string) => {
    const rpmLimit = Number(editRpmLimit);
    const tpmLimit = Number(editTpmLimit);
    const dailyTokenLimit = Number(editDailyLimit);
    if (!Number.isFinite(rpmLimit) || !Number.isFinite(tpmLimit) || !Number.isFinite(dailyTokenLimit)) {
      onToast('Enter valid numeric quota limits.', 'err');
      return;
    }
    setSavingQuotaId(providerId);
    try {
      const res = await apiFetch<ProviderQuotasResponse>(`/api/providers/${encodeURIComponent(providerId)}/quotas`, {
        method: 'PUT',
        body: JSON.stringify({ rpmLimit, tpmLimit, dailyTokenLimit }),
      });
      setQuotas(res.quotas || []);
      setQuotaSummary(res.summary || null);
      setEditingQuotaId(null);
      onToast('Provider rate-limit thresholds saved.');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to update quota limits.', 'err');
    } finally {
      setSavingQuotaId(null);
    }
  };

  const filteredQuotas = useMemo(() => {
    const qText = quotaQuery.trim().toLowerCase();
    return [...quotas]
      .sort((a, b) => {
        const rank = (item: ProviderQuotaSnapshot) =>
          item.vendor === 'google' && !item.isSystem ? 0 : item.isConfigured && item.enabled ? 1 : item.isSystem ? 2 : 3;
        const diff = rank(a) - rank(b);
        return diff !== 0 ? diff : a.priority - b.priority;
      })
      .filter((item) => {
        if (quotaFilter === 'active' && item.quotaStatus === 'disabled') return false;
        if (
          quotaFilter === 'alerts' &&
          item.quotaStatus !== 'near_limit' &&
          item.quotaStatus !== 'rate_limited' &&
          item.quotaStatus !== 'cooldown'
        ) {
          return false;
        }
        if (quotaFilter === 'inactive' && item.quotaStatus !== 'disabled') return false;
        if (qText) {
          const hay = `${item.providerName} ${item.vendor} ${item.defaultModel}`.toLowerCase();
          if (!hay.includes(qText)) return false;
        }
        return true;
      });
  }, [quotas, quotaFilter, quotaQuery]);

  const savedBaseline = rotationPolicy || FALLBACK_ROTATION_POLICY;
  const isPolicyDirty = useMemo(() => {
    return (
      draftPolicy.enabled !== savedBaseline.enabled ||
      draftPolicy.strategy !== savedBaseline.strategy ||
      draftPolicy.cooldownSeconds !== savedBaseline.cooldownSeconds ||
      draftPolicy.maxCyclesPerRequest !== savedBaseline.maxCyclesPerRequest ||
      draftPolicy.rotateOnHttp429 !== savedBaseline.rotateOnHttp429 ||
      draftPolicy.rotateOnQuotaExhausted !== savedBaseline.rotateOnQuotaExhausted ||
      draftPolicy.rotateOnTransient5xx !== savedBaseline.rotateOnTransient5xx ||
      draftPolicy.rotateOnAuthFailure !== savedBaseline.rotateOnAuthFailure ||
      draftPolicy.notifyOnRotation !== savedBaseline.notifyOnRotation ||
      JSON.stringify(draftPolicy.backupProviderIds) !== JSON.stringify(savedBaseline.backupProviderIds)
    );
  }, [draftPolicy, savedBaseline]);

  const healthById = useMemo(() => {
    const map = new Map<string, ProviderHealthSnapshotItem>();
    for (const h of healthSnapshots) map.set(h.providerId, h);
    return map;
  }, [healthSnapshots]);

  const orderedRingProviders = useMemo(() => {
    const byId = new Map(providers.map((p) => [p.id, p]));
    const selected = draftPolicy.backupProviderIds
      .map((id) => byId.get(id))
      .filter((p): p is ProviderItem => Boolean(p));
    const selectedSet = new Set(selected.map((p) => p.id));
    const unselected = providers.filter((p) => !selectedSet.has(p.id));
    return [...selected, ...unselected];
  }, [providers, draftPolicy.backupProviderIds]);

  const handleSavePolicy = async () => {
    setSavingPolicy(true);
    try {
      const res = await apiFetch<{
        policy: KeyRotationPolicy;
        healthSnapshots: ProviderHealthSnapshotItem[];
        recentRotations: RotationEventItem[];
      }>('/api/providers/rotation-policy', {
        method: 'PUT',
        body: JSON.stringify(draftPolicy),
      });
      if (res.policy) {
        setDraftPolicy(res.policy);
        onRotationPolicyChange?.(res.policy);
      }
      setHealthSnapshots(res.healthSnapshots || []);
      setRecentRotations(res.recentRotations || []);
      onToast('API key rotation policy saved.');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to save rotation policy.', 'err');
    } finally {
      setSavingPolicy(false);
    }
  };

  const handleResetCooldowns = async () => {
    setResettingCooldowns(true);
    try {
      const res = await apiFetch<{
        ok: boolean;
        healthSnapshots: ProviderHealthSnapshotItem[];
        recentRotations: RotationEventItem[];
      }>('/api/providers/rotation-policy/reset-cooldowns', { method: 'POST' });
      setHealthSnapshots(res.healthSnapshots || []);
      setRecentRotations(res.recentRotations || []);
      if (subView === 'quotas') {
        void loadQuotas(true);
      }
      onToast('All provider rate-limit cooldowns cleared.');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to reset cooldowns.', 'err');
    } finally {
      setResettingCooldowns(false);
    }
  };

  const toggleBackupProvider = (providerId: string) => {
    setDraftPolicy((prev) => {
      const exists = prev.backupProviderIds.includes(providerId);
      return {
        ...prev,
        backupProviderIds: exists
          ? prev.backupProviderIds.filter((id) => id !== providerId)
          : [...prev.backupProviderIds, providerId],
      };
    });
  };

  const moveBackupProvider = (providerId: string, dir: -1 | 1) => {
    setDraftPolicy((prev) => {
      const idx = prev.backupProviderIds.indexOf(providerId);
      if (idx < 0) return prev;
      const nextIdx = idx + dir;
      if (nextIdx < 0 || nextIdx >= prev.backupProviderIds.length) return prev;
      const next = [...prev.backupProviderIds];
      const [moved] = next.splice(idx, 1);
      next.splice(nextIdx, 0, moved);
      return { ...prev, backupProviderIds: next };
    });
  };

  const openModal = (p?: ProviderItem) => {
    setEditId(p?.id || '');
    setName(p?.name || '');
    setVendor(p?.vendor || 'openai');
    setBaseUrl(p?.baseUrl || 'https://api.openai.com/v1');
    setApiKey('');
    setDefaultModel(p?.defaultModel || 'gpt-4o-mini');
    setModels((p?.models || []).join(', '));
    setCapabilities(p?.capabilities || ['chat']);
    setPriority(p?.priority ?? 50);
    setAllowLocal(Boolean(p?.allowLocal));
    setEnabled(p ? p.enabled : true);
    setModalOpen(true);
  };

  const applyPreset = (key: string) => {
    const p = PRESETS[key];
    if (!p) return;
    setVendor(p.vendor);
    setBaseUrl(p.baseUrl);
    setDefaultModel(p.defaultModel);
    setModels(p.models);
    setCapabilities(p.capabilities);
    setAllowLocal(Boolean(p.allowLocal));
    if (!name) setName(key.charAt(0).toUpperCase() + key.slice(1));
  };

  const toggleCap = (cap: string) => {
    setCapabilities((prev) => (prev.includes(cap) ? prev.filter((c) => c !== cap) : [...prev, cap]));
  };

  const handleQuickActivate = async (p: ProviderItem) => {
    const val = (quickInputs[p.id] ?? '').trim();
    const isOllama = p.vendor === 'ollama';
    if (!val && !isOllama) {
      onToast(`Enter an API key for ${p.name} to activate it.`, 'err');
      return;
    }
    setActivatingId(p.id);
    try {
      const payload = isOllama
        ? { baseUrl: val || p.baseUrl || 'http://127.0.0.1:11434/v1', allowLocal: true, enabled: true }
        : { apiKey: val, enabled: true };
      await apiFetch(`/api/providers/${encodeURIComponent(p.id)}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
      setQuickInputs((prev) => ({ ...prev, [p.id]: '' }));
      try {
        const testRes = await apiFetch<{ result: { ok: boolean; message: string; latencyMs: number } }>(
          `/api/providers/${encodeURIComponent(p.id)}/test`,
          { method: 'POST' }
        );
        onToast(
          `${p.name} saved · ${testRes.result.message} (${testRes.result.latencyMs}ms)`,
          testRes.result.ok ? 'ok' : 'err'
        );
      } catch {
        onToast(`${p.name} saved and activated.`);
      }
      await onRefreshProviders();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Activation failed.', 'err');
    } finally {
      setActivatingId(null);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const payload: Record<string, unknown> = {
        name,
        vendor,
        baseUrl,
        defaultModel,
        models: models
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        capabilities: capabilities.length ? capabilities : ['chat'],
        priority,
        allowLocal,
        enabled: apiKey.trim() || vendor === 'ollama' ? true : enabled,
      };
      if (apiKey.trim()) payload.apiKey = apiKey.trim();

      if (editId) {
        await apiFetch(`/api/providers/${encodeURIComponent(editId)}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        onToast('Provider saved and activated.');
      } else {
        await apiFetch('/api/providers', { method: 'POST', body: JSON.stringify(payload) });
        onToast('Provider added and activated immediately.');
      }
      setModalOpen(false);
      await onRefreshProviders();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Save failed.', 'err');
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async (id: string) => {
    setTestingId(id);
    try {
      const data = await apiFetch<{ result: { ok: boolean; message: string; latencyMs: number } }>(
        `/api/providers/${encodeURIComponent(id)}/test`,
        { method: 'POST' }
      );
      onToast(`${data.result.message} (${data.result.latencyMs}ms)`, data.result.ok ? 'ok' : 'err');
      await onRefreshProviders();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Test failed.', 'err');
    } finally {
      setTestingId(null);
    }
  };

  const handleTestDraft = async () => {
    setTestingId('draft');
    try {
      const data = await apiFetch<{ result: { ok: boolean; message: string; latencyMs: number } }>(
        '/api/providers/test-draft',
        {
          method: 'POST',
          body: JSON.stringify({ name, vendor, baseUrl, defaultModel, apiKey, allowLocal }),
        }
      );
      onToast(`${data.result.message} (${data.result.latencyMs}ms)`, data.result.ok ? 'ok' : 'err');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Draft test failed.', 'err');
    } finally {
      setTestingId(null);
    }
  };

  const handleTestAll = async () => {
    setTestingId('all');
    try {
      const data = await apiFetch<{ results: Array<{ ok: boolean }> }>('/api/providers/test-all', {
        method: 'POST',
      });
      const ok = data.results.filter((r) => r.ok).length;
      onToast(`Tested ${data.results.length} providers: ${ok} connected`, ok ? 'ok' : 'err');
      await onRefreshProviders();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Test all failed.', 'err');
    } finally {
      setTestingId(null);
    }
  };

  const handleToggle = async (p: ProviderItem) => {
    if (p.isSystem) return;
    try {
      await apiFetch(`/api/providers/${encodeURIComponent(p.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ enabled: !p.enabled }),
      });
      await onRefreshProviders();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Update failed.', 'err');
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await apiFetch(`/api/providers/${encodeURIComponent(id)}`, { method: 'DELETE' });
      onToast('Provider deleted.');
      await onRefreshProviders();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Delete failed.', 'err');
    }
  };

  return (
    <div className="h-full overflow-y-auto px-4 py-6 sm:px-6">
      <div className="mx-auto max-w-5xl space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-2xl font-bold text-slate-900 dark:text-white">API Provider Manager</h2>
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
              Manage provider credentials and configure automatic key rotation policies when rate limits or upstream errors hit.
            </p>
          </div>
          <AnimatePresence mode="wait" initial={false}>
            {subView === 'providers' ? (
              <motion.div
                key="providers-actions"
                initial={{ opacity: 0, y: prefersReducedMotion ? 0 : -4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: prefersReducedMotion ? 0 : 4 }}
                transition={{ duration: prefersReducedMotion ? 0.01 : 0.15, ease: [0.22, 1, 0.36, 1] }}
                className="flex items-center gap-2"
              >
                <button
                  type="button"
                  disabled={testingId === 'all'}
                  onClick={handleTestAll}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 whitespace-nowrap"
                >
                  <Plug className="h-3.5 w-3.5" />
                  {testingId === 'all' ? 'Testing…' : 'Test All'}
                </button>
                <button
                  type="button"
                  onClick={() => openModal()}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-indigo-500 whitespace-nowrap"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add Custom Provider
                </button>
              </motion.div>
            ) : subView === 'rotation' ? (
              <motion.div
                key="rotation-actions"
                initial={{ opacity: 0, y: prefersReducedMotion ? 0 : -4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: prefersReducedMotion ? 0 : 4 }}
                transition={{ duration: prefersReducedMotion ? 0.01 : 0.15, ease: [0.22, 1, 0.36, 1] }}
                className="flex flex-wrap items-center gap-2"
              >
                <button
                  type="button"
                  disabled={loadingPolicy}
                  onClick={() => void loadRotationStatus()}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 whitespace-nowrap"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${loadingPolicy ? 'animate-spin' : ''}`} />
                  Refresh Status
                </button>
                <button
                  type="button"
                  disabled={resettingCooldowns}
                  onClick={() => void handleResetCooldowns()}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 whitespace-nowrap"
                >
                  <Clock className="h-3.5 w-3.5" />
                  {resettingCooldowns ? 'Clearing…' : 'Clear Cooldowns'}
                </button>
                <button
                  type="button"
                  disabled={savingPolicy || !isPolicyDirty}
                  onClick={() => void handleSavePolicy()}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-45 whitespace-nowrap"
                >
                  <Check className="h-3.5 w-3.5" />
                  {savingPolicy ? 'Saving…' : isPolicyDirty ? 'Save Policy' : 'Policy Saved'}
                </button>
              </motion.div>
            ) : (
              <motion.div
                key="quotas-actions"
                initial={{ opacity: 0, y: prefersReducedMotion ? 0 : -4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: prefersReducedMotion ? 0 : 4 }}
                transition={{ duration: prefersReducedMotion ? 0.01 : 0.15, ease: [0.22, 1, 0.36, 1] }}
                className="flex flex-wrap items-center gap-2"
              >
                <button
                  type="button"
                  onClick={() => setLivePollingQuotas((prev) => !prev)}
                  className={`inline-flex shrink-0 items-center gap-2 rounded-lg border px-3 py-2 text-xs font-medium transition-all whitespace-nowrap ${
                    livePollingQuotas
                      ? 'border-emerald-500/45 bg-emerald-500/10 text-emerald-700 shadow-[0_0_12px_-4px_rgba(16,185,129,0.55)] dark:text-emerald-300'
                      : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300'
                  }`}
                >
                  <PulsingRippleBeacon
                    tone={livePollingQuotas ? 'nominal' : 'disabled'}
                    reduced={prefersReducedMotion}
                    active={livePollingQuotas}
                    energetic
                  />
                  {livePollingQuotas ? 'Live Polling · 5s' : 'Polling Paused'}
                </button>
                <button
                  type="button"
                  disabled={loadingQuotas}
                  onClick={() => void loadQuotas(false)}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 whitespace-nowrap"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${loadingQuotas ? 'animate-spin' : ''}`} />
                  Refresh
                </button>
                {(quotaSummary?.cooldownCount || 0) > 0 && (
                  <button
                    type="button"
                    disabled={resettingCooldowns}
                    onClick={() => void handleResetCooldowns()}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700 hover:bg-rose-100 dark:border-rose-500/40 dark:bg-rose-950/30 dark:text-rose-300 whitespace-nowrap"
                  >
                    <Clock className="h-3.5 w-3.5" />
                    {resettingCooldowns ? 'Clearing…' : 'Clear Cooldowns'}
                  </button>
                )}
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {/* Sub-view Switcher */}
        <div
          role="tablist"
          aria-label="API Manager sections"
          className="inline-flex flex-wrap rounded-xl border border-slate-200 bg-slate-100/80 p-1 dark:border-slate-800 dark:bg-slate-900/70"
        >
          <button
            type="button"
            role="tab"
            id="api-tab-providers"
            aria-controls="api-panel-providers"
            aria-selected={subView === 'providers'}
            onClick={() => switchSubView('providers')}
            className={`relative inline-flex shrink-0 items-center gap-2 rounded-lg px-3.5 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
              subView === 'providers'
                ? 'text-slate-900 dark:text-white'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
            }`}
          >
            {subView === 'providers' && (
              <motion.span
                layoutId="api-manager-tab-pill"
                transition={
                  prefersReducedMotion
                    ? { duration: 0.01 }
                    : { type: 'spring', stiffness: 460, damping: 36 }
                }
                className="absolute inset-0 rounded-lg bg-white shadow-sm dark:bg-[#1a2030]"
              />
            )}
            <span className="relative z-10 inline-flex items-center gap-2">
              <KeyRound className="h-3.5 w-3.5" />
              Providers & Keys
              <span className="font-mono tabular-nums text-[11px] text-slate-500 dark:text-slate-400">
                {providers.filter((p) => p.enabled && (p.isSystem || p.hasApiKey || p.allowLocal)).length}/{providers.length}
              </span>
            </span>
          </button>
          <button
            type="button"
            role="tab"
            id="api-tab-rotation"
            aria-controls="api-panel-rotation"
            aria-selected={subView === 'rotation'}
            onClick={() => switchSubView('rotation')}
            className={`relative inline-flex shrink-0 items-center gap-2 rounded-lg px-3.5 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
              subView === 'rotation'
                ? 'text-slate-900 dark:text-white'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
            }`}
          >
            {subView === 'rotation' && (
              <motion.span
                layoutId="api-manager-tab-pill"
                transition={
                  prefersReducedMotion
                    ? { duration: 0.01 }
                    : { type: 'spring', stiffness: 460, damping: 36 }
                }
                className="absolute inset-0 rounded-lg bg-white shadow-sm dark:bg-[#1a2030]"
              />
            )}
            <span className="relative z-10 inline-flex items-center gap-2">
              <RotateCw className="h-3.5 w-3.5" />
              Rotation Policy
              <span
                className={`text-[11px] font-medium ${
                  draftPolicy.enabled ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                {draftPolicy.enabled ? 'Active' : 'Paused'}
              </span>
              {healthSnapshots.length > 0 && (
                <span className="font-mono tabular-nums text-[11px] text-amber-600 dark:text-amber-400">
                  · {healthSnapshots.length} cooldown
                </span>
              )}
            </span>
          </button>
          <button
            type="button"
            role="tab"
            id="api-tab-quotas"
            aria-controls="api-panel-quotas"
            aria-selected={subView === 'quotas'}
            onClick={() => switchSubView('quotas')}
            className={`relative inline-flex shrink-0 items-center gap-2 rounded-lg px-3.5 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap ${
              subView === 'quotas'
                ? 'text-slate-900 dark:text-white'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
            }`}
          >
            {subView === 'quotas' && (
              <motion.span
                layoutId="api-manager-tab-pill"
                transition={
                  prefersReducedMotion
                    ? { duration: 0.01 }
                    : { type: 'spring', stiffness: 460, damping: 36 }
                }
                className="absolute inset-0 rounded-lg bg-white shadow-sm dark:bg-[#1a2030]"
              />
            )}
            <span className="relative z-10 inline-flex items-center gap-2">
              <Gauge className="h-3.5 w-3.5" />
              Rate Limits & Quotas
              {quotaSummary && (
                <span className="font-mono tabular-nums text-[11px] text-slate-500 dark:text-slate-400">
                  {quotaSummary.totalRpmUsed} RPM
                </span>
              )}
            </span>
          </button>
        </div>

        <AnimatePresence mode="wait" initial={false} custom={{ dir: tabDirection, reduced: prefersReducedMotion }}>
          {subView === 'providers' ? (
            <motion.div
              key="providers"
              id="api-panel-providers"
              role="tabpanel"
              aria-labelledby="api-tab-providers"
              custom={{ dir: tabDirection, reduced: prefersReducedMotion }}
              variants={API_TAB_PANEL_VARIANTS}
              initial="enter"
              animate="center"
              exit="exit"
              transition={{ duration: prefersReducedMotion ? 0.01 : 0.18, ease: [0.22, 1, 0.36, 1] }}
              className="grid grid-cols-1 gap-4 md:grid-cols-2"
            >
            {[...providers]
              .sort((a, b) => {
                const rank = (p: ProviderItem) => (p.vendor === 'google' && !p.isSystem ? 0 : p.isSystem ? 2 : 1);
                return rank(a) - rank(b);
              })
              .map((p) => {
                const isOllama = p.vendor === 'ollama';
                const quickVal = quickInputs[p.id] ?? '';
                const meta = PROVIDER_CONSOLE_META[p.vendor] || {
                  consoleUrl: 'https://aistudio.google.com/app/apikey',
                  keyHint: 'Paste API key…',
                };
                const cardTitle = p.vendor === 'google' && p.name === 'Gemini' ? 'Google Gemini' : p.name;
                return (
                  <div
                    key={p.id}
                    className={`space-y-3 rounded-2xl border bg-white p-4 dark:bg-[#121620] ${
                      p.vendor === 'google' && !p.isSystem
                        ? 'border-indigo-300/90 dark:border-indigo-500/40'
                        : 'border-slate-200 dark:border-slate-800'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="truncate text-sm font-semibold text-slate-900 dark:text-white">
                          {cardTitle}
                        </div>
                        <div className="font-mono text-xs text-slate-500 dark:text-slate-400">
                          {p.vendor} · priority {p.priority} · {p.defaultModel}
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        {!p.isSystem && (
                          <a
                            href={meta.consoleUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50/70 px-2.5 py-1 text-[11px] font-semibold text-indigo-700 transition-colors hover:bg-indigo-100 dark:border-indigo-500/35 dark:bg-indigo-950/40 dark:text-indigo-300 dark:hover:bg-indigo-900/50 whitespace-nowrap"
                          >
                            <span>Get API</span>
                            <ExternalLink className="h-3 w-3" />
                          </a>
                        )}
                        {!p.isSystem && (
                          <label className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300">
                            <input type="checkbox" checked={p.enabled} onChange={() => handleToggle(p)} />
                            <span className={p.enabled ? 'font-semibold text-emerald-600 dark:text-emerald-400' : ''}>
                              {p.enabled ? 'Active' : 'Inactive'}
                            </span>
                          </label>
                        )}
                      </div>
                    </div>

                    <div className="truncate font-mono text-xs text-slate-500 dark:text-slate-400">{p.baseUrl}</div>

                    <div className="flex items-center justify-between text-xs">
                      <span className="font-mono text-slate-700 dark:text-slate-300">
                        {p.hasApiKey ? p.maskedKey : isOllama ? 'Local HTTP endpoint' : 'No key saved'}
                      </span>
                      <span className="text-slate-500 dark:text-slate-400">{p.capabilities.join(' · ')}</span>
                    </div>

                    {/* Inline Save Key / Endpoint & Activate immediately */}
                    {!p.isSystem && (
                      <div className="flex items-center gap-1.5">
                        <input
                          type={isOllama ? 'url' : 'password'}
                          value={quickVal}
                          onChange={(e) => setQuickInputs((prev) => ({ ...prev, [p.id]: e.target.value }))}
                          placeholder={
                            isOllama
                              ? p.baseUrl || 'http://127.0.0.1:11434/v1'
                              : p.hasApiKey
                                ? 'Update API key to re-activate…'
                                : `Paste ${cardTitle} key (${meta.keyHint})`
                          }
                          autoComplete="off"
                          className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs text-slate-900 outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                        />
                        <button
                          type="button"
                          disabled={activatingId === p.id}
                          onClick={() => handleQuickActivate(p)}
                          className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-40 whitespace-nowrap"
                        >
                          <KeyRound className="h-3 w-3" />
                          {activatingId === p.id ? 'Saving…' : 'Save & Activate'}
                        </button>
                      </div>
                    )}

                    {p.lastTestMessage && (
                      <div
                        className={`text-xs ${
                          p.lastTestStatus === 'ok'
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : p.lastTestStatus === 'error'
                              ? 'text-rose-600 dark:text-rose-400'
                              : 'text-slate-500'
                        }`}
                      >
                        {p.lastTestMessage}
                        {p.lastTestLatencyMs ? ` · ${p.lastTestLatencyMs}ms` : ''}
                      </div>
                    )}

                    <div className="flex items-center gap-2 pt-1">
                      <button
                        type="button"
                        disabled={testingId === p.id}
                        onClick={() => handleTest(p.id)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200"
                      >
                        <Plug className="h-3.5 w-3.5" />
                        {testingId === p.id ? 'Testing…' : 'Test'}
                      </button>
                      {!p.isSystem && (
                        <>
                          <button
                            type="button"
                            onClick={() => openModal(p)}
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200"
                          >
                            <Edit3 className="h-3.5 w-3.5" />
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDelete(p.id)}
                            aria-label="Delete provider"
                            className="rounded-lg border border-rose-200 p-1.5 text-rose-600 hover:bg-rose-50 dark:border-rose-900/60 dark:text-rose-400"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </motion.div>
          ) : subView === 'rotation' ? (
            <motion.div
              key="rotation"
              id="api-panel-rotation"
              role="tabpanel"
              aria-labelledby="api-tab-rotation"
              custom={{ dir: tabDirection, reduced: prefersReducedMotion }}
              variants={API_TAB_PANEL_VARIANTS}
              initial="enter"
              animate="center"
              exit="exit"
              transition={{ duration: prefersReducedMotion ? 0.01 : 0.18, ease: [0.22, 1, 0.36, 1] }}
              className="space-y-5"
            >
            {/* Master Rotation Enable Card */}
            <div className="flex flex-col gap-4 rounded-2xl border border-slate-200 bg-white p-5 sm:flex-row sm:items-center sm:justify-between dark:border-slate-800 dark:bg-[#121620]">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <RotateCw className="h-4 w-4 text-indigo-500" />
                  <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                    Automatic API Key & Provider Rotation
                  </h3>
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Automatically cycle to backup providers when rate limits (HTTP 429), quota exhaustion, or upstream timeouts occur.
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-3">
                <button
                  type="button"
                  onClick={() => setDraftPolicy({ ...FALLBACK_ROTATION_POLICY })}
                  className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  Reset Defaults
                </button>
                <button
                  type="button"
                  role="switch"
                  aria-checked={draftPolicy.enabled}
                  aria-label="Enable automatic API key rotation"
                  onClick={() => setDraftPolicy((prev) => ({ ...prev, enabled: !prev.enabled }))}
                  className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full transition-colors ${
                    draftPolicy.enabled ? 'bg-indigo-600' : 'bg-slate-300 dark:bg-slate-700'
                  }`}
                >
                  <span
                    className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                      draftPolicy.enabled ? 'translate-x-6' : 'translate-x-1'
                    }`}
                  />
                </button>
              </div>
            </div>

            {/* Cycling Strategy */}
            <section className="space-y-3 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#121620]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h4 className="text-sm font-semibold text-slate-900 dark:text-white">Cycling Strategy</h4>
                  <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                    Choose how backup providers are selected when the primary provider encounters an error.
                  </p>
                </div>
                <StrategyRingBadge
                  label={
                    ROTATION_STRATEGIES.find((s) => s.id === draftPolicy.strategy)?.title || 'Priority Failover'
                  }
                  active={draftPolicy.enabled}
                  reduced={prefersReducedMotion}
                />
              </div>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                {ROTATION_STRATEGIES.map((item) => {
                  const selected = draftPolicy.strategy === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setDraftPolicy((prev) => ({ ...prev, strategy: item.id }))}
                      className={`rounded-xl border p-3.5 text-left transition ${
                        selected
                          ? 'border-indigo-500 bg-indigo-500/10 ring-1 ring-indigo-500/40'
                          : 'border-slate-200 hover:border-slate-300 dark:border-slate-800 dark:hover:border-slate-700'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-slate-900 dark:text-white">{item.title}</span>
                        {selected ? (
                          <StrategyRingBadge
                            label={draftPolicy.enabled ? 'Active' : 'Selected'}
                            active={draftPolicy.enabled}
                            reduced={prefersReducedMotion}
                            compact
                          />
                        ) : (
                          <span className="font-mono text-[10px] font-medium text-slate-400 dark:text-slate-500">
                            Standby
                          </span>
                        )}
                      </div>
                      <p className="mt-1.5 text-xs leading-relaxed text-slate-500 dark:text-slate-400">
                        {item.description}
                      </p>
                    </button>
                  );
                })}
              </div>
            </section>

            {/* Cooldown & Cycle Bounds */}
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <section className="space-y-3 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#121620]">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h4 className="text-sm font-semibold text-slate-900 dark:text-white">Cooldown Window</h4>
                    <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                      Wait period before retrying a rate-limited provider (10–3600s).
                    </p>
                  </div>
                  <span className="rounded-lg bg-slate-100 px-2 py-1 font-mono text-xs font-semibold text-slate-800 dark:bg-slate-800 dark:text-slate-200">
                    {draftPolicy.cooldownSeconds}s
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {[15, 30, 60, 120, 300].map((sec) => (
                    <button
                      key={sec}
                      type="button"
                      onClick={() => setDraftPolicy((prev) => ({ ...prev, cooldownSeconds: sec }))}
                      className={`rounded-lg border px-2.5 py-1 font-mono text-xs transition ${
                        draftPolicy.cooldownSeconds === sec
                          ? 'border-indigo-500 bg-indigo-500/15 font-semibold text-indigo-700 dark:text-indigo-300'
                          : 'border-slate-200 text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800'
                      }`}
                    >
                      {sec}s
                    </button>
                  ))}
                </div>
                <input
                  type="number"
                  min={10}
                  max={3600}
                  value={draftPolicy.cooldownSeconds}
                  onChange={(e) => {
                    const val = Number(e.target.value);
                    if (!Number.isFinite(val)) return;
                    setDraftPolicy((prev) => ({
                      ...prev,
                      cooldownSeconds: Math.min(3600, Math.max(10, Math.round(val))),
                    }));
                  }}
                  aria-label="Cooldown seconds"
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 font-mono text-xs text-slate-900 outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                />
              </section>

              <section className="space-y-3 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#121620]">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h4 className="text-sm font-semibold text-slate-900 dark:text-white">Max Backup Cycles</h4>
                    <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                      Maximum backup providers tried per request after primary failure (1–10).
                    </p>
                  </div>
                  <span className="rounded-lg bg-slate-100 px-2 py-1 font-mono text-xs font-semibold text-slate-800 dark:bg-slate-800 dark:text-slate-200">
                    {draftPolicy.maxCyclesPerRequest}
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {[1, 2, 4, 6, 10].map((cycles) => (
                    <button
                      key={cycles}
                      type="button"
                      onClick={() => setDraftPolicy((prev) => ({ ...prev, maxCyclesPerRequest: cycles }))}
                      className={`rounded-lg border px-2.5 py-1 font-mono text-xs transition ${
                        draftPolicy.maxCyclesPerRequest === cycles
                          ? 'border-indigo-500 bg-indigo-500/15 font-semibold text-indigo-700 dark:text-indigo-300'
                          : 'border-slate-200 text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800'
                      }`}
                    >
                      {cycles} {cycles === 1 ? 'backup' : 'backups'}
                    </button>
                  ))}
                </div>
                <input
                  type="number"
                  min={1}
                  max={10}
                  value={draftPolicy.maxCyclesPerRequest}
                  onChange={(e) => {
                    const val = Number(e.target.value);
                    if (!Number.isFinite(val)) return;
                    setDraftPolicy((prev) => ({
                      ...prev,
                      maxCyclesPerRequest: Math.min(10, Math.max(1, Math.round(val))),
                    }));
                  }}
                  aria-label="Maximum backup cycles per request"
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 font-mono text-xs text-slate-900 outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                />
              </section>
            </div>

            {/* Trigger Conditions & Audit Logging */}
            <section className="space-y-3 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#121620]">
              <div className="flex items-center gap-2">
                <ShieldAlert className="h-4 w-4 text-amber-500" />
                <h4 className="text-sm font-semibold text-slate-900 dark:text-white">Rotation Triggers & Audit</h4>
              </div>
              <div className="divide-y divide-slate-100 dark:divide-slate-800/80">
                {[
                  {
                    key: 'rotateOnHttp429' as const,
                    label: 'HTTP 429 & Rate Limits',
                    desc: 'Rotate immediately when requests-per-minute or tokens-per-minute limits trigger.',
                  },
                  {
                    key: 'rotateOnQuotaExhausted' as const,
                    label: 'Quota & Billing Exhausted',
                    desc: 'Cycle to a backup provider on insufficient_quota or resource_exhausted errors.',
                  },
                  {
                    key: 'rotateOnTransient5xx' as const,
                    label: 'Transient 5xx & Timeouts',
                    desc: 'Fail over automatically when upstream endpoints return 500/502/503 or time out.',
                  },
                  {
                    key: 'rotateOnAuthFailure' as const,
                    label: 'Authentication Errors (401 / 403)',
                    desc: 'Switch to backup credentials if a key is rejected or revoked.',
                  },
                  {
                    key: 'notifyOnRotation' as const,
                    label: 'Record Rotation Events in Audit Log',
                    desc: 'Log provider switches in Security & Audit history for troubleshooting.',
                  },
                ].map((row) => {
                  const active = draftPolicy[row.key];
                  return (
                    <div key={row.key} className="flex items-center justify-between gap-4 py-3 first:pt-1 last:pb-1">
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-slate-900 dark:text-white">{row.label}</div>
                        <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">{row.desc}</div>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={active}
                        aria-label={row.label}
                        onClick={() => setDraftPolicy((prev) => ({ ...prev, [row.key]: !prev[row.key] }))}
                        className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition-colors ${
                          active ? 'bg-indigo-600' : 'bg-slate-300 dark:bg-slate-700'
                        }`}
                      >
                        <span
                          className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
                            active ? 'translate-x-4.5' : 'translate-x-1'
                          }`}
                        />
                      </button>
                    </div>
                  );
                })}
              </div>
            </section>

            {/* Ordered Backup Rotation Ring */}
            <section className="space-y-3 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#121620]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h4 className="text-sm font-semibold text-slate-900 dark:text-white">Backup Provider Rotation Ring</h4>
                  <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                    {draftPolicy.backupProviderIds.length > 0
                      ? `Custom ring active (${draftPolicy.backupProviderIds.length} selected). Use arrows to set exact failover priority.`
                      : 'No custom ring selected — all ready, enabled providers cycle automatically by priority and strategy.'}
                  </p>
                </div>
                {draftPolicy.backupProviderIds.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setDraftPolicy((prev) => ({ ...prev, backupProviderIds: [] }))}
                    className="rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                  >
                    Use Auto Pool
                  </button>
                )}
              </div>

              <div className="space-y-2">
                {orderedRingProviders.map((p) => {
                  const ringIndex = draftPolicy.backupProviderIds.indexOf(p.id);
                  const inRing = ringIndex >= 0;
                  const ready = p.enabled && (p.isSystem || p.hasApiKey || p.allowLocal);
                  const health = healthById.get(p.id);
                  return (
                    <div
                      key={p.id}
                      className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 transition ${
                        inRing
                          ? 'border-indigo-500/40 bg-indigo-500/5'
                          : 'border-slate-200 bg-slate-50/50 dark:border-slate-800 dark:bg-slate-900/40'
                      }`}
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-3">
                        <input
                          type="checkbox"
                          checked={inRing}
                          onChange={() => toggleBackupProvider(p.id)}
                          aria-label={`Include ${p.name} in backup rotation ring`}
                          className="h-4 w-4 shrink-0 rounded border-slate-300 text-indigo-600"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            {inRing && (
                              <span className="rounded bg-indigo-600 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-white">
                                #{ringIndex + 1}
                              </span>
                            )}
                            <span className="truncate text-xs font-semibold text-slate-900 dark:text-white">{p.name}</span>
                            <span
                              className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                                ready
                                  ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                  : 'bg-slate-200 text-slate-600 dark:bg-slate-800 dark:text-slate-400'
                              }`}
                            >
                              {ready ? 'Ready' : p.enabled ? 'Needs Key' : 'Disabled'}
                            </span>
                            {health && (
                              <span className="inline-flex items-center gap-1 rounded bg-amber-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-amber-700 dark:text-amber-300">
                                <AlertTriangle className="h-3 w-3" />
                                Cooldown {health.cooldownRemainingSec}s ({health.failures} err)
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 truncate font-mono text-[11px] text-slate-500 dark:text-slate-400">
                            {p.vendor} · {p.defaultModel} · priority {p.priority}
                            {health?.lastError ? ` · ${health.lastError}` : ''}
                          </div>
                        </div>
                      </div>

                      {inRing && (
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            disabled={ringIndex === 0}
                            onClick={() => moveBackupProvider(p.id, -1)}
                            aria-label={`Move ${p.name} up`}
                            className="rounded-lg border border-slate-200 p-1 text-slate-600 hover:bg-slate-100 disabled:opacity-30 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                          >
                            <ArrowUp className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={ringIndex === draftPolicy.backupProviderIds.length - 1}
                            onClick={() => moveBackupProvider(p.id, 1)}
                            aria-label={`Move ${p.name} down`}
                            className="rounded-lg border border-slate-200 p-1 text-slate-600 hover:bg-slate-100 disabled:opacity-30 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                          >
                            <ArrowDown className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>

            {/* Recent Live Rotation Events */}
            <section className="space-y-3 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#121620]">
              <div className="flex items-center gap-2">
                <Activity className="h-4 w-4 text-indigo-500" />
                <h4 className="text-sm font-semibold text-slate-900 dark:text-white">Recent Rotation Events</h4>
              </div>
              {recentRotations.length === 0 ? (
                <p className="rounded-xl border border-dashed border-slate-200 px-4 py-5 text-center text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
                  No automatic key or provider rotations triggered in the current session.
                </p>
              ) : (
                <div className="space-y-2">
                  {recentRotations.map((ev, idx) => (
                    <div
                      key={ev.id}
                      className="flex flex-col gap-1 rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 text-xs sm:flex-row sm:items-center sm:justify-between dark:border-slate-800 dark:bg-slate-900/50"
                    >
                      <div className="min-w-0">
                        <div className="font-semibold text-slate-900 dark:text-white">
                          {ev.fromProviderName} → {ev.toProviderName}
                        </div>
                        <div className="truncate text-slate-500 dark:text-slate-400">{ev.reason}</div>
                      </div>
                      <div className="flex shrink-0 items-center gap-2 font-mono text-[11px] text-slate-500 dark:text-slate-400">
                        <StrategyRingBadge
                          label={ev.strategy}
                          active={idx === 0 && draftPolicy.enabled}
                          reduced={prefersReducedMotion}
                          compact
                        />
                        <span>{new Date(ev.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
            </motion.div>
          ) : (
            <motion.div
              key="quotas"
              id="api-panel-quotas"
              role="tabpanel"
              aria-labelledby="api-tab-quotas"
              custom={{ dir: tabDirection, reduced: prefersReducedMotion }}
              variants={API_TAB_PANEL_VARIANTS}
              initial="enter"
              animate="center"
              exit="exit"
              transition={{ duration: prefersReducedMotion ? 0.01 : 0.18, ease: [0.22, 1, 0.36, 1] }}
              className="space-y-5"
            >
              {/* Aggregate Pool KPI Strip (flat hairline grid with live Framer Motion rings) */}
              {(() => {
                const poolRpmUsed = quotaSummary?.totalRpmUsed ?? 0;
                const poolRpmCap = quotaSummary?.totalRpmCapacity ?? 0;
                const poolRpmPct = poolRpmCap > 0 ? Math.min(100, (poolRpmUsed / poolRpmCap) * 100) : 0;
                const poolTpmUsed = quotaSummary?.totalTpmUsed ?? 0;
                const poolTpmCap = quotaSummary?.totalTpmCapacity ?? 0;
                const poolTpmPct = poolTpmCap > 0 ? Math.min(100, (poolTpmUsed / poolTpmCap) * 100) : 0;
                const poolDailyUsed = quotaSummary?.totalDailyTokensUsed ?? 0;
                const poolDailyCap = quotaSummary?.totalDailyTokenCapacity ?? 0;
                const poolDailyPct = poolDailyCap > 0 ? Math.min(100, (poolDailyUsed / poolDailyCap) * 100) : 0;
                const pctToTone = (p: number, cap: number): QuotaVisualTone =>
                  cap <= 0 ? 'disabled' : p >= 95 ? 'critical' : p >= 75 ? 'warn' : 'nominal';
                const poolAlertCount = (quotaSummary?.cooldownCount ?? 0) + (quotaSummary?.rateLimitedCount ?? 0);
                const poolNearCount = quotaSummary?.nearLimitCount ?? 0;
                const poolHealthTone: QuotaVisualTone =
                  (quotaSummary?.activeProviders ?? 0) === 0
                    ? 'disabled'
                    : poolAlertCount > 0
                      ? 'critical'
                      : poolNearCount > 0
                        ? 'warn'
                        : 'nominal';
                const poolHealthLabel =
                  poolHealthTone === 'disabled'
                    ? 'Standby'
                    : poolAlertCount > 0
                      ? `${poolAlertCount} Limited`
                      : poolNearCount > 0
                        ? `${poolNearCount} Elevated`
                        : 'Healthy';

                return (
                  <div className="grid grid-cols-1 divide-y divide-slate-200 rounded-2xl border border-slate-200 bg-white sm:grid-cols-2 sm:divide-y-0 lg:grid-cols-4 lg:divide-x dark:divide-slate-800 dark:border-slate-800 dark:bg-[#121620]">
                    <div className="flex items-center justify-between gap-3 p-4">
                      <div className="min-w-0">
                        <div className="text-[11px] font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
                          Requests / Min (1m)
                        </div>
                        <div className="mt-1.5 flex items-baseline gap-2 font-mono tabular-nums">
                          <span className="text-xl font-bold text-slate-900 dark:text-white">{poolRpmUsed}</span>
                          <span className="text-xs text-slate-500 dark:text-slate-400">
                            / {formatCompactCount(poolRpmCap)} cap
                          </span>
                        </div>
                      </div>
                      <QuotaPercentRing
                        pct={poolRpmPct}
                        used={poolRpmUsed}
                        tone={pctToTone(poolRpmPct, poolRpmCap)}
                        reduced={prefersReducedMotion}
                        sizeClass="h-12 w-12"
                        label="Pool RPM"
                      />
                    </div>
                    <div className="flex items-center justify-between gap-3 p-4">
                      <div className="min-w-0">
                        <div className="text-[11px] font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
                          Tokens / Min (1m)
                        </div>
                        <div className="mt-1.5 flex items-baseline gap-2 font-mono tabular-nums">
                          <span className="text-xl font-bold text-slate-900 dark:text-white">
                            {formatCompactCount(poolTpmUsed)}
                          </span>
                          <span className="text-xs text-slate-500 dark:text-slate-400">
                            / {formatCompactCount(poolTpmCap)} tok/m
                          </span>
                        </div>
                      </div>
                      <QuotaPercentRing
                        pct={poolTpmPct}
                        used={poolTpmUsed}
                        tone={pctToTone(poolTpmPct, poolTpmCap)}
                        reduced={prefersReducedMotion}
                        sizeClass="h-12 w-12"
                        label="Pool TPM"
                      />
                    </div>
                    <div className="flex items-center justify-between gap-3 p-4">
                      <div className="min-w-0">
                        <div className="text-[11px] font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
                          24h Token Quota
                        </div>
                        <div className="mt-1.5 flex items-baseline gap-2 font-mono tabular-nums">
                          <span className="text-xl font-bold text-slate-900 dark:text-white">
                            {formatCompactCount(poolDailyUsed)}
                          </span>
                          <span className="truncate text-xs text-slate-500 dark:text-slate-400">
                            / {formatCompactCount(poolDailyCap)} · {quotaSummary?.totalRequests24h ?? 0} reqs
                          </span>
                        </div>
                      </div>
                      <QuotaPercentRing
                        pct={poolDailyPct}
                        used={poolDailyUsed}
                        tone={pctToTone(poolDailyPct, poolDailyCap)}
                        reduced={prefersReducedMotion}
                        sizeClass="h-12 w-12"
                        label="Pool 24h Quota"
                      />
                    </div>
                    <div className="p-4">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
                          Pool Health
                        </span>
                        <LiveQuotaGlowBadge
                          tone={poolHealthTone}
                          label={poolHealthLabel}
                          reduced={prefersReducedMotion}
                          pulse={livePollingQuotas}
                          compact
                        />
                      </div>
                      <div className="mt-1.5 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 font-mono tabular-nums text-xs">
                        <span className="text-xl font-bold text-emerald-600 dark:text-emerald-400">
                          {quotaSummary?.activeProviders ?? 0}
                        </span>
                        <span className="text-slate-600 dark:text-slate-300">active</span>
                        <span className="text-slate-400">·</span>
                        <span
                          className={
                            (quotaSummary?.totalErrors24h ?? 0) > 0
                              ? 'font-semibold text-amber-600 dark:text-amber-400'
                              : 'text-slate-500 dark:text-slate-400'
                          }
                        >
                          {quotaSummary?.totalErrors24h ?? 0} err/24h
                        </span>
                      </div>
                    </div>
                  </div>
                );
              })()}

              {/* Filter & Search Toolbar */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="inline-flex flex-wrap items-center rounded-xl border border-slate-200 bg-white p-1 dark:border-slate-800 dark:bg-[#121620]">
                  {(
                    [
                      { id: 'all', label: 'All' },
                      { id: 'active', label: 'Active Pool' },
                      { id: 'alerts', label: 'Warnings & Cooldowns' },
                      { id: 'inactive', label: 'Unconfigured' },
                    ] as const
                  ).map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setQuotaFilter(f.id)}
                      className={`shrink-0 rounded-lg px-3 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                        quotaFilter === f.id
                          ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                          : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>

                <div className="flex flex-1 flex-wrap items-center justify-end gap-3">
                  <div className="relative min-w-[200px] max-w-xs flex-1">
                    <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-400" />
                    <input
                      type="search"
                      value={quotaQuery}
                      onChange={(e) => setQuotaQuery(e.target.value)}
                      placeholder="Filter provider or model…"
                      className="w-full rounded-lg border border-slate-200 bg-white py-1.5 pl-8 pr-3 text-xs text-slate-900 outline-none focus:border-indigo-500 dark:border-slate-800 dark:bg-[#121620] dark:text-white"
                    />
                  </div>
                  {quotaSummary?.generatedAt && (
                    <span className="font-mono tabular-nums text-[11px] text-slate-500 dark:text-slate-400 whitespace-nowrap">
                      Synced{' '}
                      {new Date(quotaSummary.generatedAt).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                        second: '2-digit',
                      })}
                    </span>
                  )}
                </div>
              </div>

              {/* Per-Provider Rate Limits & Token Quotas Grid */}
              {loadingQuotas && quotas.length === 0 ? (
                <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-xs text-slate-500 dark:border-slate-800 dark:bg-[#121620] dark:text-slate-400">
                  Loading real-time rate-limit and token quota telemetry…
                </div>
              ) : filteredQuotas.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-slate-200 bg-white p-8 text-center text-xs text-slate-500 dark:border-slate-800 dark:bg-[#121620] dark:text-slate-400">
                  No providers match the current filter.
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                  {filteredQuotas.map((q) => {
                    const displayName =
                      q.vendor === 'google' && q.providerName === 'Gemini' ? 'Google Gemini' : q.providerName;
                    const isEditing = editingQuotaId === q.providerId;
                    const statusTone: QuotaVisualTone =
                      q.quotaStatus === 'cooldown' || q.quotaStatus === 'rate_limited'
                        ? 'critical'
                        : q.quotaStatus === 'near_limit'
                          ? 'warn'
                          : q.quotaStatus === 'disabled'
                            ? 'disabled'
                            : 'nominal';

                    const statusLabel =
                      q.quotaStatus === 'cooldown'
                        ? `Cooldown · ${q.cooldownRemainingSec}s`
                        : q.quotaStatus === 'rate_limited'
                          ? 'Rate-Limited'
                          : q.quotaStatus === 'near_limit'
                            ? 'Near Limit'
                            : q.quotaStatus === 'disabled'
                              ? q.isConfigured
                                ? 'Paused'
                                : 'Needs Key'
                              : 'Nominal';

                    const metricTone = (pct: number): QuotaVisualTone => {
                      if (q.quotaStatus === 'disabled') return 'disabled';
                      if (q.quotaStatus === 'cooldown' || pct >= 95) return 'critical';
                      if (pct >= 75) return 'warn';
                      return 'nominal';
                    };

                    const meterBarClass = (tone: QuotaVisualTone) => {
                      if (tone === 'disabled') return 'bg-slate-400 dark:bg-slate-600';
                      if (tone === 'critical') return 'bg-rose-500 shadow-[0_0_10px_rgba(244,63,94,0.65)]';
                      if (tone === 'warn') return 'bg-amber-500 shadow-[0_0_8px_rgba(245,158,11,0.55)]';
                      return 'bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.5)]';
                    };

                    const meterBadgeText = (pct: number, used: number) => {
                      if (q.quotaStatus === 'disabled') return 'Inactive';
                      if (q.quotaStatus === 'cooldown') return 'Cooldown';
                      if (pct >= 100) return 'At Limit';
                      if (pct >= 75) return 'High';
                      return used > 0 ? 'Live' : 'Ready';
                    };

                    return (
                      <div
                        key={q.providerId}
                        className="flex flex-col justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#121620]"
                      >
                        {/* Header with Live Glowing Indicator Badge */}
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <div className="truncate text-sm font-semibold text-slate-900 dark:text-white">
                              {displayName}
                            </div>
                            <div className="mt-0.5 truncate font-mono tabular-nums text-xs text-slate-500 dark:text-slate-400">
                              {q.vendor} · {q.defaultModel} · priority {q.priority}
                              {q.customConfigured ? ' · custom quota' : ''}
                            </div>
                          </div>
                          <LiveQuotaGlowBadge
                            tone={statusTone}
                            label={statusLabel}
                            reduced={prefersReducedMotion}
                            pulse={q.quotaStatus !== 'disabled' && (livePollingQuotas || statusTone !== 'nominal')}
                          />
                        </div>

                        {/* Three Animated Ring + Bar Utilization Indicators */}
                        <div className="space-y-3.5">
                          {[
                            {
                              id: 'rpm',
                              label: 'Requests / min (1m)',
                              used: q.rpmUsed,
                              limit: q.rpmLimit,
                              pct: q.rpmPct,
                              unit: 'req/m',
                            },
                            {
                              id: 'tpm',
                              label: 'Tokens / min (1m)',
                              used: q.tpmUsed,
                              limit: q.tpmLimit,
                              pct: q.tpmPct,
                              unit: 'tok/m',
                            },
                            {
                              id: 'daily',
                              label: 'Daily Token Quota (24h)',
                              used: q.dailyTokensUsed,
                              limit: q.dailyTokenLimit,
                              pct: q.dailyPct,
                              unit: 'tok',
                            },
                          ].map((m) => {
                            const mTone = metricTone(m.pct);
                            const barWidthPct = Math.min(100, Math.max(m.used > 0 ? 2.5 : 0, m.pct));
                            return (
                              <div key={m.id} className="flex items-center gap-3">
                                <QuotaPercentRing
                                  pct={m.pct}
                                  used={m.used}
                                  tone={mTone}
                                  reduced={prefersReducedMotion}
                                  sizeClass="h-11 w-11"
                                  label={`${displayName} ${m.label}`}
                                />
                                <div className="min-w-0 flex-1 space-y-1.5">
                                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                                    <div className="flex items-center gap-2">
                                      <span className="font-medium text-slate-700 dark:text-slate-200">{m.label}</span>
                                      <LiveQuotaGlowBadge
                                        tone={mTone}
                                        label={meterBadgeText(m.pct, m.used)}
                                        reduced={prefersReducedMotion}
                                        pulse={mTone !== 'disabled'}
                                        energetic={m.used > 0 || mTone !== 'nominal'}
                                        compact
                                      />
                                    </div>
                                    <span
                                      title={`${m.used.toLocaleString()} / ${m.limit.toLocaleString()} ${m.unit}`}
                                      className="font-mono tabular-nums text-slate-700 dark:text-slate-200"
                                    >
                                      {formatCompactCount(m.used)} / {formatCompactCount(m.limit)}
                                    </span>
                                  </div>
                                  <div
                                    role="progressbar"
                                    aria-label={`${displayName} ${m.label}`}
                                    aria-valuenow={Math.min(100, Math.round(m.pct))}
                                    aria-valuemin={0}
                                    aria-valuemax={100}
                                    className="h-2 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800/90"
                                  >
                                    <motion.div
                                      initial={false}
                                      animate={{ width: `${barWidthPct}%` }}
                                      transition={
                                        prefersReducedMotion
                                          ? { duration: 0.01 }
                                          : { type: 'spring', stiffness: 140, damping: 24, mass: 0.8 }
                                      }
                                      className={`h-full rounded-full ${meterBarClass(mTone)}`}
                                    />
                                  </div>
                                </div>
                              </div>
                            );
                          })}
                        </div>

                        {/* Inline Error Detail if present */}
                        {q.lastError && (
                          <div className="truncate font-mono text-[11px] text-rose-600 dark:text-rose-400" title={q.lastError}>
                            Last error ({q.failures} err): {q.lastError}
                          </div>
                        )}

                        {/* Inline Quota Limit Editor */}
                        {isEditing && (
                          <div className="grid grid-cols-1 gap-2.5 border-t border-slate-100 pt-3 sm:grid-cols-3 dark:border-slate-800/80">
                            <label className="block text-[11px] text-slate-500 dark:text-slate-400">
                              RPM Limit
                              <input
                                type="number"
                                min={1}
                                max={100000}
                                value={editRpmLimit}
                                onChange={(e) => setEditRpmLimit(e.target.value)}
                                className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 font-mono tabular-nums text-xs text-slate-900 outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                              />
                            </label>
                            <label className="block text-[11px] text-slate-500 dark:text-slate-400">
                              TPM Limit
                              <input
                                type="number"
                                min={100}
                                max={100000000}
                                value={editTpmLimit}
                                onChange={(e) => setEditTpmLimit(e.target.value)}
                                className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 font-mono tabular-nums text-xs text-slate-900 outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                              />
                            </label>
                            <label className="block text-[11px] text-slate-500 dark:text-slate-400">
                              24h Token Limit
                              <input
                                type="number"
                                min={1000}
                                max={2000000000}
                                value={editDailyLimit}
                                onChange={(e) => setEditDailyLimit(e.target.value)}
                                className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 font-mono tabular-nums text-xs text-slate-900 outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                              />
                            </label>
                          </div>
                        )}

                        {/* Footer Telemetry & Actions */}
                        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3 dark:border-slate-800/80">
                          <div className="font-mono tabular-nums text-[11px] text-slate-500 dark:text-slate-400">
                            24h: {q.dailyRequests} reqs · {formatCompactCount(q.dailyTokensIn)} in /{' '}
                            {formatCompactCount(q.dailyTokensOut)} out · {q.avgLatencyMs24h}ms avg · {q.errorCount24h} err
                          </div>
                          <div className="flex shrink-0 items-center gap-2">
                            {isEditing ? (
                              <>
                                <button
                                  type="button"
                                  onClick={() => setEditingQuotaId(null)}
                                  className="shrink-0 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800 whitespace-nowrap"
                                >
                                  Cancel
                                </button>
                                <button
                                  type="button"
                                  disabled={savingQuotaId === q.providerId}
                                  onClick={() => void handleSaveQuotaLimits(q.providerId)}
                                  className="shrink-0 rounded-lg bg-indigo-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-45 whitespace-nowrap"
                                >
                                  {savingQuotaId === q.providerId ? 'Saving…' : 'Save Limits'}
                                </button>
                              </>
                            ) : (
                              <button
                                type="button"
                                onClick={() => startEditQuota(q)}
                                className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap"
                              >
                                <Edit3 className="h-3 w-3" />
                                Edit Limits
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <form
            onSubmit={handleSave}
            className="max-h-[90dvh] w-full max-w-lg space-y-3.5 overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-[#121620]"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-display text-lg font-bold text-slate-900 dark:text-white">
                {editId ? 'Edit Provider' : 'Add Custom Provider'}
              </h3>
              <button type="button" onClick={() => setModalOpen(false)} className="text-slate-400 hover:text-white">
                <X className="h-5 w-5" />
              </button>
            </div>

            {!editId && (
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">Quick Preset</label>
                <select
                  onChange={(e) => applyPreset(e.target.value)}
                  defaultValue=""
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                >
                  <option value="">— Choose a preset —</option>
                  <option value="gemini">Google Gemini</option>
                  <option value="openai">OpenAI</option>
                  <option value="anthropic">Anthropic Claude</option>
                  <option value="deepseek">DeepSeek</option>
                  <option value="grok">Grok (xAI)</option>
                  <option value="openrouter">OpenRouter</option>
                  <option value="tavily">Tavily Web Search</option>
                  <option value="brave">Brave Web Search</option>
                  <option value="serper">Serper (Google) Web Search</option>
                  <option value="ollama">Ollama (Local HTTP)</option>
                </select>
              </div>
            )}

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">Name</label>
                <input
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="My Custom Model"
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">Vendor</label>
                <select
                  value={vendor}
                  onChange={(e) => setVendor(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                >
                  <option value="openai">OpenAI / Compatible</option>
                  <option value="google">Gemini (Google)</option>
                  <option value="anthropic">Anthropic</option>
                  <option value="deepseek">DeepSeek</option>
                  <option value="grok">Grok (xAI)</option>
                  <option value="openrouter">OpenRouter</option>
                  <option value="tavily">Tavily</option>
                  <option value="brave">Brave Search</option>
                  <option value="serper">Serper (Google)</option>
                  <option value="ollama">Ollama</option>
                  <option value="custom">Custom OpenAI-Compatible</option>
                </select>
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">Base URL</label>
              <input
                required
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs dark:border-slate-700 dark:bg-slate-900 dark:text-white"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                API Key {editId ? '(leave blank to keep existing)' : ''}
              </label>
              <input
                type="password"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder="sk-…"
                autoComplete="off"
                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900 dark:text-white"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">Default Model</label>
                <input
                  required
                  value={defaultModel}
                  onChange={(e) => setDefaultModel(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">Priority</label>
                <input
                  type="number"
                  value={priority}
                  onChange={(e) => setPriority(Number(e.target.value))}
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                />
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">Capabilities</label>
              <div className="flex flex-wrap gap-2 text-xs">
                {['chat', 'vision', 'image', 'audio', 'research', 'translate'].map((cap) => (
                  <label key={cap} className="inline-flex items-center gap-1.5 text-slate-700 dark:text-slate-300">
                    <input type="checkbox" checked={capabilities.includes(cap)} onChange={() => toggleCap(cap)} />
                    {cap}
                  </label>
                ))}
              </div>
            </div>

            <label className="flex items-center justify-between text-xs text-slate-700 dark:text-slate-300">
              <span>Allow local HTTP (Ollama / LAN)</span>
              <input type="checkbox" checked={allowLocal} onChange={(e) => setAllowLocal(e.target.checked)} />
            </label>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={testingId === 'draft'}
                onClick={handleTestDraft}
                className="rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium text-slate-700 dark:border-slate-700 dark:text-slate-200"
              >
                {testingId === 'draft' ? 'Testing…' : 'Test Connection'}
              </button>
              <button
                type="submit"
                disabled={saving}
                className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-40"
              >
                {saving ? 'Saving…' : 'Save & Activate'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};

/* ============================================================
   PRIVACY, PERSISTENT VECTOR MEMORY & AUDIT LOG
   ============================================================ */
export const PrivacyMemoryWorkspace: React.FC<{
  memories: MemoryItem[];
  setMemories: React.Dispatch<React.SetStateAction<MemoryItem[]>>;
  folders: FolderItem[];
  selectedFolderId: string | null;
  auditLogs: AuditLogItem[];
  settings?: UserSettings;
  onUpdateSettings?: (patch: Partial<UserSettings>) => Promise<void>;
  onToast: (msg: string, type?: 'ok' | 'err') => void;
}> = ({ memories, setMemories, folders, selectedFolderId, auditLogs, settings, onUpdateSettings, onToast }) => {
  const [newMemory, setNewMemory] = useState('');
  const [memoryFolderId, setMemoryFolderId] = useState<string>(selectedFolderId || '');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<MemoryItem[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState('');

  useEffect(() => {
    setMemoryFolderId(selectedFolderId || '');
  }, [selectedFolderId]);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newMemory.trim()) return;
    try {
      const data = await apiFetch<{ memory: MemoryItem }>('/api/memories', {
        method: 'POST',
        body: JSON.stringify({
          content: newMemory.trim(),
          folderId: memoryFolderId || null,
        }),
      });
      setMemories((prev) => [data.memory, ...prev]);
      setNewMemory('');
      setSearchResults(null);
      onToast('Persistent vector memory saved.');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Save failed.', 'err');
    }
  };

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!searchQuery.trim()) {
      setSearchResults(null);
      return;
    }
    setSearching(true);
    try {
      const data = await apiFetch<{ results: MemoryItem[] }>('/api/memories/search', {
        method: 'POST',
        body: JSON.stringify({ query: searchQuery.trim(), folderId: selectedFolderId, limit: 15 }),
      });
      setSearchResults(data.results || []);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Memory search failed.', 'err');
    } finally {
      setSearching(false);
    }
  };

  const handleUpdate = async (id: string, patch: Partial<{ content: string; pinned: boolean }>) => {
    try {
      const data = await apiFetch<{ memory: MemoryItem }>(`/api/memories/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
      setMemories((prev) => prev.map((m) => (m.id === id ? data.memory : m)));
      if (searchResults) {
        setSearchResults((prev) => (prev ? prev.map((m) => (m.id === id ? data.memory : m)) : null));
      }
      setEditingId(null);
      onToast('Memory updated.');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Update failed.', 'err');
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await apiFetch(`/api/memories/${encodeURIComponent(id)}`, { method: 'DELETE' });
      setMemories((prev) => prev.filter((m) => m.id !== id));
      if (searchResults) setSearchResults((prev) => (prev ? prev.filter((m) => m.id !== id) : null));
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Delete failed.', 'err');
    }
  };

  const handleWipe = async () => {
    try {
      await apiFetch('/api/memories/wipe', { method: 'POST' });
      setMemories([]);
      setSearchResults(null);
      onToast('All memories cleared.');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Wipe failed.', 'err');
    }
  };

  const handleExportWorkspace = async () => {
    try {
      const res = await fetch('/api/export', { credentials: 'include', headers: getAuthHeaders() });
      if (!res.ok) throw new Error('Export failed.');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'beru-workspace-export.json';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Export failed.', 'err');
    }
  };

  const displayedMemories = useMemo(() => {
    if (searchResults !== null) return searchResults;
    if (!selectedFolderId) return memories;
    return memories.filter((m) => !m.folder_id || m.folder_id === selectedFolderId);
  }, [memories, searchResults, selectedFolderId]);

  const folderLabel = (fid?: string | null) => folders.find((f) => f.id === fid)?.name || null;

  return (
    <div className="h-full overflow-y-auto px-4 py-6 sm:px-6">
      <div className="mx-auto max-w-4xl space-y-5">
        <div>
          <h2 className="font-display text-2xl font-bold text-slate-900 dark:text-white">
            Persistent Vector Memory & Privacy
          </h2>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Indexed with local vector embeddings so Beru recalls relevant user preferences and project knowledge across sessions. Passwords, card numbers, ID numbers, and API secrets are automatically blocked.
          </p>
        </div>

        {onUpdateSettings && (
          <div className="flex items-center justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-[#121620]">
            <div className="min-w-0">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-white">
                <span>Long-Term Memory</span>
                <span
                  className={`rounded-md px-2 py-0.5 text-[11px] font-medium ${
                    settings?.memoryEnabled !== false
                      ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                      : 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
                  }`}
                >
                  {settings?.memoryEnabled !== false ? 'Active' : 'Paused (Off)'}
                </span>
              </div>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                {settings?.memoryEnabled !== false
                  ? 'Beru quietly remembers durable facts you share and updates conflicting facts automatically.'
                  : 'Memory is off — Beru neither reads saved memories nor writes new ones during chat or live voice.'}
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={settings?.memoryEnabled !== false}
              aria-label="Toggle Long-Term Memory"
              onClick={() => {
                const next = !(settings?.memoryEnabled !== false);
                void onUpdateSettings({ memoryEnabled: next }).then(
                  () => onToast(next ? 'Long-term memory enabled.' : 'Long-term memory turned off.'),
                  (err) => onToast(err instanceof Error ? err.message : 'Failed to update memory setting.', 'err')
                );
              }}
              className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${
                settings?.memoryEnabled !== false ? 'bg-indigo-600' : 'bg-slate-300 dark:bg-slate-700'
              }`}
            >
              <span
                className={`inline-block h-4 w-4 rounded-full bg-white shadow transition-transform ${
                  settings?.memoryEnabled !== false ? 'translate-x-[22px]' : 'translate-x-[3px]'
                }`}
              />
            </button>
          </div>
        )}

        <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#121620]">
          {/* Vector Search */}
          <form onSubmit={handleSearch} className="flex flex-wrap gap-2">
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  if (!e.target.value.trim()) setSearchResults(null);
                }}
                placeholder="Semantic vector search across saved memories…"
                className="w-full rounded-lg border border-slate-200 bg-slate-50 py-2 pl-9 pr-3 text-sm text-slate-900 outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
              />
            </div>
            <button
              type="submit"
              disabled={searching}
              className="rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 whitespace-nowrap"
            >
              {searching ? 'Searching…' : 'Vector Search'}
            </button>
            {searchResults !== null && (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setSearchResults(null);
                }}
                className="rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-500 hover:text-slate-900 dark:border-slate-700 dark:text-slate-300"
              >
                Clear
              </button>
            )}
          </form>

          {/* Add Memory */}
          <form onSubmit={handleAdd} className="flex flex-col gap-2 sm:flex-row">
            <input
              value={newMemory}
              onChange={(e) => setNewMemory(e.target.value)}
              placeholder="Add durable preference or project context (e.g. Prefer TypeScript + Express examples)…"
              className="flex-1 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-white"
            />
            <select
              value={memoryFolderId}
              onChange={(e) => setMemoryFolderId(e.target.value)}
              className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
            >
              <option value="">Global Memory</option>
              {folders.map((f) => (
                <option key={f.id} value={f.id}>
                  Project: {f.name}
                </option>
              ))}
            </select>
            <button
              type="submit"
              disabled={!newMemory.trim()}
              className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-40 whitespace-nowrap"
            >
              Save Memory
            </button>
          </form>

          {displayedMemories.length === 0 ? (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {searchResults !== null ? 'No matching semantic memories found.' : 'No memories stored yet.'}
            </p>
          ) : (
            <div className="divide-y divide-slate-200 dark:divide-slate-800">
              {displayedMemories.map((m) => {
                const proj = folderLabel(m.folder_id);
                return (
                  <div key={m.id} className="flex items-center justify-between gap-3 py-2.5">
                    {editingId === m.id ? (
                      <div className="flex flex-1 items-center gap-2">
                        <input
                          value={editingText}
                          onChange={(e) => setEditingText(e.target.value)}
                          className="flex-1 rounded-lg border border-indigo-500 bg-slate-50 px-2.5 py-1.5 text-sm dark:bg-slate-900 dark:text-white"
                        />
                        <button
                          type="button"
                          onClick={() => handleUpdate(m.id, { content: editingText })}
                          className="rounded-lg bg-emerald-600 p-1.5 text-white"
                        >
                          <Check className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingId(null)}
                          className="rounded-lg border border-slate-300 p-1.5 dark:border-slate-700"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ) : (
                      <>
                        <div className="min-w-0 flex-1">
                          <div className="text-sm text-slate-800 dark:text-slate-200">{m.content}</div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-x-2 font-mono text-[11px] text-slate-400 tabular-nums">
                            <span>{m.category || 'general'}</span>
                            {m.source && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>{m.source}</span>
                              </>
                            )}
                            {proj && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="text-indigo-500">{proj}</span>
                              </>
                            )}
                            {typeof m.score === 'number' && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="text-emerald-500">similarity {m.score.toFixed(2)}</span>
                              </>
                            )}
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleUpdate(m.id, { pinned: !m.pinned })}
                            title={m.pinned ? 'Unpin memory' : 'Pin memory'}
                            className={`rounded-lg border p-1.5 ${
                              m.pinned
                                ? 'border-indigo-400 text-indigo-600 dark:text-indigo-400'
                                : 'border-slate-200 text-slate-400 dark:border-slate-700'
                            }`}
                          >
                            <Pin className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingId(m.id);
                              setEditingText(m.content);
                            }}
                            className="rounded-lg border border-slate-200 p-1.5 text-slate-500 dark:border-slate-700 dark:text-slate-300"
                          >
                            <Edit3 className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDelete(m.id)}
                            className="rounded-lg border border-rose-200 p-1.5 text-rose-600 dark:border-rose-900/60 dark:text-rose-400"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          <div className="flex flex-wrap gap-2 pt-2">
            <button
              type="button"
              onClick={handleExportWorkspace}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200"
            >
              <Download className="h-3.5 w-3.5" />
              Export Workspace JSON
            </button>
            <button
              type="button"
              onClick={handleWipe}
              className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 px-3 py-2 text-xs font-medium text-rose-600 hover:bg-rose-50 dark:border-rose-900/60 dark:text-rose-400"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Wipe All Memories
            </button>
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#121620]">
          <div className="mb-3 flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-white">
            <Shield className="h-4 w-4" />
            Security & API Audit Log
          </div>
          {auditLogs.length === 0 ? (
            <p className="text-xs text-slate-500">No audit events recorded yet.</p>
          ) : (
            <div className="max-h-72 divide-y divide-slate-200 overflow-y-auto text-xs dark:divide-slate-800">
              {auditLogs.map((l) => (
                <div key={l.id} className="flex items-center justify-between gap-3 py-2">
                  <div>
                    <span className="font-medium text-slate-900 dark:text-white">{l.action}</span>
                    {l.detail && <span className="ml-2 text-slate-500 dark:text-slate-400">{l.detail}</span>}
                  </div>
                  <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                    {new Date(l.created_at).toLocaleTimeString()}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

/* ============================================================
   SETTINGS WORKSPACE
   ============================================================ */
const PRESET_ACCENT_OPTIONS: Array<{
  id: Exclude<ThemeAccentColor, 'custom'>;
  label: string;
  hex: string;
  swatchClass: string;
}> = [
  { id: 'violet', label: 'Violet', hex: '#8b5cf6', swatchClass: 'bg-[#8b5cf6]' },
  { id: 'emerald', label: 'Emerald', hex: '#10b981', swatchClass: 'bg-[#10b981]' },
  { id: 'blue', label: 'Blue', hex: '#3b82f6', swatchClass: 'bg-[#3b82f6]' },
  { id: 'amber', label: 'Amber', hex: '#f59e0b', swatchClass: 'bg-[#f59e0b]' },
];

function resolveEffectiveAccentHex(accentColor?: ThemeAccentColor, customAccentHex?: string): string {
  if (accentColor === 'custom') {
    return normalizeHexColor(customAccentHex) || '#8b5cf6';
  }
  const preset = PRESET_ACCENT_OPTIONS.find((opt) => opt.id === accentColor);
  return preset ? preset.hex : '#8b5cf6';
}

export const SettingsWorkspace: React.FC<{
  settings: UserSettings;
  providers: ProviderItem[];
  serverInfo: ServerInfo;
  onUpdateSettings: (patch: Partial<UserSettings>) => Promise<void>;
  onRefreshHealth: () => void;
  onToast: (msg: string, type?: 'ok' | 'err') => void;
}> = ({ settings, providers, serverInfo, onUpdateSettings, onRefreshHealth, onToast }) => {
  const [draft, setDraft] = useState(settings);
  const [saving, setSaving] = useState(false);
  const [hexInput, setHexInput] = useState(() =>
    resolveEffectiveAccentHex(settings.accentColor, settings.customAccentHex).toUpperCase()
  );
  const [hexError, setHexError] = useState('');
  const [voiceCaps, setVoiceCaps] = useState<VoiceCapabilitiesResponse | null>(null);
  const [micPermission, setMicPermission] = useState<'granted' | 'denied' | 'prompt' | 'unknown'>('unknown');
  const [previewPlaying, setPreviewPlaying] = useState(false);
  const [voiceFallbackNotice, setVoiceFallbackNotice] = useState<string>('');
  const [lastResolvedPreview, setLastResolvedPreview] = useState<ResolvedPlaybackVoiceInfo | null>(null);
  const [wakeConfig, setWakeConfig] = useState(() => ariseWakeWordService.getConfig());
  const [wakeListening, setWakeListening] = useState(() => ariseWakeWordService.getIsListening());
  const previewStopRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return ariseWakeWordService.addStatusListener((listening, err) => {
      setWakeListening(listening);
      if (err) onToast(err, 'err');
    });
  }, [onToast]);

  useEffect(() => {
    setDraft(settings);
    setHexInput(resolveEffectiveAccentHex(settings.accentColor, settings.customAccentHex).toUpperCase());
    setHexError('');
  }, [settings]);

  useEffect(() => {
    let cancelled = false;
    apiFetch<VoiceCapabilitiesResponse>('/api/voice/status')
      .then((caps) => {
        if (!cancelled) setVoiceCaps(caps);
      })
      .catch(() => {});

    if (typeof navigator !== 'undefined' && navigator.permissions?.query) {
      navigator.permissions
        .query({ name: 'microphone' as PermissionName })
        .then((status) => {
          if (!cancelled) {
            setMicPermission(
              status.state === 'granted' || status.state === 'denied' || status.state === 'prompt'
                ? status.state
                : 'unknown'
            );
          }
        })
        .catch(() => {});
    }

    return () => {
      cancelled = true;
    };
  }, [settings.voiceGender, settings.voiceLang]);

  useEffect(() => {
    return () => {
      previewStopRef.current?.();
      previewStopRef.current = null;
    };
  }, []);

  const handlePreviewVoice = async () => {
    if (previewPlaying) {
      previewStopRef.current?.();
      previewStopRef.current = null;
      if (typeof window !== 'undefined' && window.speechSynthesis) {
        window.speechSynthesis.cancel();
      }
      setPreviewPlaying(false);
      return;
    }

    unlockAudioPlayback();
    setVoiceFallbackNotice('');
    setPreviewPlaying(true);
    const activeGender = draft.voiceGender === 'male' ? 'male' : 'female';
    const lang = draft.voiceLang || 'en-US';
    const samplePhrase = lang.startsWith('bn')
      ? `হ্যালো, আমি বেরু। আমি এখন ${activeGender === 'male' ? 'পুরুষ' : 'নারী'} কণ্ঠে কথা বলছি।`
      : `Hello, I am Beru speaking in the ${activeGender} voice. How can I assist you today?`;

    try {
      const resolved = await speakTextUnified({
        text: samplePhrase,
        settings: draft,
        preferCloud: Boolean(voiceCaps?.cloudTts),
        onStopHandle: (fn) => {
          previewStopRef.current = fn;
        },
        onVoiceResolved: (info) => {
          setLastResolvedPreview(info);
          if (info.fallbackUsed && info.fallbackReason) {
            setVoiceFallbackNotice(info.fallbackReason);
          }
        },
      });
      setLastResolvedPreview(resolved);
      if (resolved.fallbackUsed && resolved.fallbackReason) {
        setVoiceFallbackNotice(resolved.fallbackReason);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Voice preview failed.';
      setVoiceFallbackNotice(msg);
      onToast(msg, 'err');
    } finally {
      previewStopRef.current = null;
      setPreviewPlaying(false);
    }
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      await onUpdateSettings(draft);
      onToast('Settings saved.');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Save failed.', 'err');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="h-full overflow-y-auto px-4 py-6 sm:px-6">
      <div className="mx-auto max-w-5xl space-y-5">
        <h2 className="font-display text-2xl font-bold text-slate-900 dark:text-white">Settings</h2>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#121620]">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-white">Language & Appearance</h3>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">App Language</label>
              <select
                value={settings.language}
                onChange={(e) => {
                  const language = e.target.value;
                  setDraft((d) => ({ ...d, language }));
                  onUpdateSettings({ language });
                }}
                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900 dark:text-white"
              >
                {APP_LANGUAGES.map((l) => (
                  <option key={l.code} value={l.code}>
                    {l.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">Theme</label>
              <select
                value={settings.theme}
                onChange={(e) => {
                  const theme = e.target.value as 'dark' | 'light';
                  setDraft((d) => ({ ...d, theme }));
                  onUpdateSettings({ theme });
                }}
                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900 dark:text-white"
              >
                <option value="dark">Obsidian Dark</option>
                <option value="light">Clean Light</option>
              </select>
            </div>

            <div>
              <span className="mb-1.5 block text-xs font-medium text-slate-600 dark:text-slate-300">
                Accent Color
              </span>
              {(() => {
                const activeAccent = (draft.accentColor || settings.accentColor || 'violet') as ThemeAccentColor;
                const activeTheme = (draft.theme || settings.theme || 'dark') as 'dark' | 'light';
                const effectiveHex = resolveEffectiveAccentHex(
                  activeAccent,
                  draft.customAccentHex || settings.customAccentHex
                );
                const livePreviewHex =
                  activeAccent === 'custom' ? normalizeHexColor(hexInput) || effectiveHex : effectiveHex;
                const report = evaluateAccentAccessibility(activeAccent, activeTheme, livePreviewHex);

                const applyCustomHex = (rawHex: string, commitOnShort = false) => {
                  const trimmed = rawHex.trim();
                  const isFullSix = /^#?[0-9a-fA-F]{6}$/.test(trimmed);
                  const normalized = normalizeHexColor(trimmed);
                  if (normalized && (isFullSix || commitOnShort)) {
                    setHexInput(normalized.toUpperCase());
                    setHexError('');
                    setDraft((d) => ({ ...d, accentColor: 'custom', customAccentHex: normalized }));
                    void onUpdateSettings({ accentColor: 'custom', customAccentHex: normalized });
                    return true;
                  }
                  if (commitOnShort && !normalized) {
                    setHexError('Enter a valid hex code (e.g. #EC4899)');
                  }
                  return false;
                };

                return (
                  <>
                    <div className="flex flex-wrap items-center gap-2">
                      <div
                        role="radiogroup"
                        aria-label="Accent Color"
                        className="flex flex-wrap items-center gap-2"
                      >
                        {PRESET_ACCENT_OPTIONS.map((opt) => {
                          const active = activeAccent === opt.id;
                          return (
                            <button
                              key={opt.id}
                              type="button"
                              role="radio"
                              aria-checked={active}
                              onClick={() => {
                                setHexInput(opt.hex.toUpperCase());
                                setHexError('');
                                setDraft((d) => ({ ...d, accentColor: opt.id }));
                                void onUpdateSettings({ accentColor: opt.id });
                              }}
                              className={`flex min-h-[40px] items-center justify-center gap-1.5 rounded-lg border px-2.5 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${
                                active
                                  ? 'border-indigo-500 bg-indigo-500/12 text-indigo-700 ring-1 ring-indigo-500/40 dark:text-indigo-300'
                                  : 'border-slate-200 bg-slate-50 text-slate-700 hover:border-slate-300 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:border-slate-600'
                              }`}
                            >
                              <span
                                aria-hidden="true"
                                className={`h-3.5 w-3.5 shrink-0 rounded-full ring-1 ring-black/15 dark:ring-white/25 ${opt.swatchClass}`}
                              />
                              <span>{opt.label}</span>
                              {active && <Check className="h-3.5 w-3.5 shrink-0 text-indigo-600 dark:text-indigo-400" />}
                            </button>
                          );
                        })}
                      </div>

                      <div
                        className={`flex min-h-[40px] items-center gap-2 rounded-lg border px-2.5 py-1.5 transition-colors focus-within:ring-2 focus-within:ring-indigo-500 ${
                          activeAccent === 'custom'
                            ? 'border-indigo-500 bg-indigo-500/10 ring-1 ring-indigo-500/40'
                            : 'border-slate-200 bg-slate-50 dark:border-slate-700 dark:bg-slate-900'
                        }`}
                      >
                        <input
                          type="color"
                          aria-label="Pick custom accent color"
                          value={livePreviewHex}
                          onChange={(e) => applyCustomHex(e.target.value, true)}
                          className="h-5 w-5 shrink-0 cursor-pointer rounded border-0 bg-transparent p-0"
                        />
                        <input
                          type="text"
                          inputMode="text"
                          maxLength={7}
                          value={hexInput}
                          aria-label="Custom hex color code"
                          placeholder="#8B5CF6"
                          onChange={(e) => {
                            const nextVal = e.target.value.replace(/[^#0-9a-fA-F]/g, '').slice(0, 7);
                            setHexInput(nextVal);
                            setHexError('');
                            applyCustomHex(nextVal, false);
                          }}
                          onBlur={() => {
                            applyCustomHex(hexInput, true);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              applyCustomHex(hexInput, true);
                            }
                          }}
                          className="w-[74px] bg-transparent font-mono text-xs font-medium text-slate-800 uppercase outline-none tabular-nums placeholder:text-slate-400 dark:text-slate-100"
                        />
                      </div>
                    </div>

                    {hexError && (
                      <p className="mt-1.5 text-[11px] font-medium text-amber-600 dark:text-amber-400" role="alert">
                        {hexError}
                      </p>
                    )}

                    <div
                      data-testid="accent-wcag-badge"
                      aria-live="polite"
                      className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200/90 bg-slate-50/80 px-3 py-2 text-xs dark:border-slate-800 dark:bg-slate-900/60"
                    >
                      <span
                        className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[11px] font-semibold whitespace-nowrap ${
                          report.aaCompliant
                            ? 'border-emerald-500/30 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                            : 'border-amber-500/30 bg-amber-500/12 text-amber-700 dark:text-amber-300'
                        }`}
                      >
                        {report.aaCompliant ? (
                          <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                        ) : (
                          <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                        )}
                        <span>{report.aaCompliant ? 'WCAG AA Verified' : 'Below WCAG AA'}</span>
                      </span>
                      <div className="flex items-center gap-2 font-mono text-[11px] text-slate-600 tabular-nums dark:text-slate-300">
                        <span>Button {report.buttonContrast.toFixed(1)}:1</span>
                        <span aria-hidden="true" className="text-slate-400">·</span>
                        <span>Text {report.textContrast.toFixed(1)}:1</span>
                        <span aria-hidden="true" className="text-slate-400">·</span>
                        <span>Min 4.5:1</span>
                      </div>
                    </div>
                  </>
                );
              })()}
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                AI Response Language
              </label>
              <select
                value={draft.responseLanguage}
                onChange={(e) => setDraft({ ...draft, responseLanguage: e.target.value })}
                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900 dark:text-white"
              >
                <option value="auto">Auto (match user prompt)</option>
                {TRANSLATE_LANGUAGES.filter((l) => l.code !== 'auto').map((l) => (
                  <option key={l.code} value={l.code}>
                    {l.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 dark:border-slate-800 dark:bg-slate-900/60">
              <div className="min-w-0">
                <div className="text-xs font-medium text-slate-800 dark:text-slate-100">Auto-scroll chat</div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  Scroll to the latest message as new content streams in.
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={draft.autoScroll !== false}
                aria-label="Auto-scroll chat while streaming"
                onClick={() => {
                  const autoScroll = !(draft.autoScroll !== false);
                  setDraft((d) => ({ ...d, autoScroll }));
                  void onUpdateSettings({ autoScroll });
                }}
                className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                  draft.autoScroll !== false ? 'bg-indigo-600' : 'bg-slate-300 dark:bg-slate-700'
                }`}
              >
                <span
                  className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow transition-transform ${
                    draft.autoScroll !== false ? 'translate-x-[18px]' : 'translate-x-[3px]'
                  }`}
                />
              </button>
            </div>
          </div>

          <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#121620]">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-white">AI Defaults</h3>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                Default Provider
              </label>
              <select
                value={draft.defaultProviderId}
                onChange={(e) => setDraft({ ...draft, defaultProviderId: e.target.value })}
                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900 dark:text-white"
              >
                <option value="">Auto-Router (by intent & priority)</option>
                {providers.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">Max Tokens</label>
                <input
                  type="number"
                  min={64}
                  max={16384}
                  value={draft.maxTokens}
                  onChange={(e) => setDraft({ ...draft, maxTokens: Number(e.target.value) })}
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                  Temperature
                </label>
                <input
                  type="number"
                  min={0}
                  max={2}
                  step={0.05}
                  value={draft.temperature}
                  onChange={(e) => setDraft({ ...draft, temperature: Number(e.target.value) })}
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                />
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                Agent Behavior
              </label>
              <select
                value={draft.agentStyle}
                onChange={(e) =>
                  setDraft({ ...draft, agentStyle: e.target.value as 'balanced' | 'self_correcting' })
                }
                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900 dark:text-white"
              >
                <option value="self_correcting">Self-correcting, context-aware</option>
                <option value="balanced">Balanced assistant</option>
              </select>
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <div className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 dark:border-slate-800 dark:bg-slate-900/60">
                <div className="min-w-0">
                  <div className="text-xs font-medium text-slate-800 dark:text-slate-100">Long-term memory</div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    Read & save durable user facts across sessions.
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={draft.memoryEnabled !== false}
                  aria-label="Enable long-term memory"
                  onClick={() => {
                    const memoryEnabled = !(draft.memoryEnabled !== false);
                    setDraft((d) => ({ ...d, memoryEnabled }));
                    void onUpdateSettings({ memoryEnabled });
                  }}
                  className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                    draft.memoryEnabled !== false ? 'bg-indigo-600' : 'bg-slate-300 dark:bg-slate-700'
                  }`}
                >
                  <span
                    className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow transition-transform ${
                      draft.memoryEnabled !== false ? 'translate-x-[18px]' : 'translate-x-[3px]'
                    }`}
                  />
                </button>
              </div>

              <div className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 dark:border-slate-800 dark:bg-slate-900/60">
                <div className="min-w-0">
                  <div className="text-xs font-medium text-slate-800 dark:text-slate-100">Direct mode</div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    More blunt, minimal-caution tone while honest and safe.
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={Boolean(draft.directMode ?? draft.rawMode)}
                  aria-label="Enable direct mode"
                  onClick={() => {
                    const directMode = !Boolean(draft.directMode ?? draft.rawMode);
                    setDraft((d) => ({ ...d, directMode, rawMode: directMode }));
                    void onUpdateSettings({ directMode, rawMode: directMode });
                  }}
                  className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                    Boolean(draft.directMode ?? draft.rawMode) ? 'bg-indigo-600' : 'bg-slate-300 dark:bg-slate-700'
                  }`}
                >
                  <span
                    className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow transition-transform ${
                      Boolean(draft.directMode ?? draft.rawMode) ? 'translate-x-[18px]' : 'translate-x-[3px]'
                    }`}
                  />
                </button>
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                Custom System Prompt
              </label>
              <textarea
                rows={2}
                value={draft.systemPrompt}
                onChange={(e) => setDraft({ ...draft, systemPrompt: e.target.value })}
                placeholder="Optional instructions appended to every chat…"
                className="w-full rounded-lg border border-slate-200 bg-slate-50 p-2.5 text-sm dark:border-slate-700 dark:bg-slate-900 dark:text-white"
              />
            </div>

            <div
              data-testid="research-limits-settings"
              className="space-y-2.5 rounded-xl border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-900/60"
            >
              <div>
                <div className="text-xs font-semibold text-slate-800 dark:text-slate-100">Deep Research Limits</div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  Control per-research time budget, cost cap, and source count.
                </div>
              </div>
              <div className="grid grid-cols-3 gap-2.5">
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-300">
                    Time Limit (s)
                  </label>
                  <input
                    type="number"
                    min={30}
                    max={600}
                    step={10}
                    aria-label="Deep Research max time in seconds"
                    value={draft.researchTimeoutSec ?? 120}
                    onChange={(e) => setDraft({ ...draft, researchTimeoutSec: Number(e.target.value) })}
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs tabular-nums dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-300">
                    Cost Cap ($)
                  </label>
                  <input
                    type="number"
                    min={0.05}
                    max={20}
                    step={0.05}
                    aria-label="Deep Research max cost in USD"
                    value={draft.researchMaxCostUsd ?? 0.5}
                    onChange={(e) => setDraft({ ...draft, researchMaxCostUsd: Number(e.target.value) })}
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs tabular-nums dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-300">
                    Max Sources
                  </label>
                  <input
                    type="number"
                    min={4}
                    max={30}
                    step={1}
                    aria-label="Deep Research max sources"
                    value={draft.researchMaxSources ?? 12}
                    onChange={(e) => setDraft({ ...draft, researchMaxSources: Number(e.target.value) })}
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs tabular-nums dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                  />
                </div>
              </div>
            </div>

            <button
              type="button"
              disabled={saving}
              onClick={handleSave}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-40"
            >
              <Check className="h-3.5 w-3.5" />
              {saving ? 'Saving…' : 'Save Settings'}
            </button>
          </div>
        </div>

        <div
          data-testid="voice-settings-section"
          className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#121620]"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-white">Voice & Live Conversation Settings</h3>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                Choose an authentic Male or Female voice across Live Mode and Text-to-Speech responses.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-[11px]">
              <span className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300">
                <Mic className="h-3.5 w-3.5" />
                <span>Mic: {micPermission === 'unknown' ? 'Browser prompt on use' : micPermission}</span>
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300">
                <Radio className="h-3.5 w-3.5" />
                <span>{voiceCaps?.geminiLive ? 'Gemini Live Ready' : voiceCaps?.cloudTts ? 'Cloud TTS Ready' : 'Device Speech'}</span>
              </span>
            </div>
          </div>

          {(() => {
            const activeGender: 'female' | 'male' = draft.voiceGender === 'male' ? 'male' : 'female';
            const ttsProvider = voiceCaps?.providers?.find((p) => p.kind === 'tts' && p.configured) ||
              voiceCaps?.providers?.find((p) => p.id === 'gemini-tts');
            const liveProvider = voiceCaps?.providers?.find((p) => p.kind === 'live' && p.configured) ||
              voiceCaps?.providers?.find((p) => p.id === 'gemini-live');

            const voiceChoices: Array<{
              id: 'female' | 'male';
              title: string;
              subtitle: string;
              voiceTag: string;
            }> = [
              {
                id: 'female',
                title: 'Female Voice',
                subtitle: `${ttsProvider?.voices.female.label || 'Kore (Female)'} · ${liveProvider?.voices.female.label || 'Zephyr (Live)'}`,
                voiceTag: ttsProvider?.voices.female.voiceId || 'Kore',
              },
              {
                id: 'male',
                title: 'Male Voice',
                subtitle: `${ttsProvider?.voices.male.label || 'Fenrir (Male)'} · ${liveProvider?.voices.male.label || 'Fenrir (Live)'}`,
                voiceTag: ttsProvider?.voices.male.voiceId || 'Fenrir',
              },
            ];

            const activeLabel =
              lastResolvedPreview && lastResolvedPreview.gender === activeGender
                ? `${lastResolvedPreview.provider} · ${lastResolvedPreview.voiceLabel}`
                : voiceCaps?.activeTts && voiceCaps.activeTts.gender === activeGender
                  ? `${voiceCaps.activeTts.providerLabel} · ${voiceCaps.activeTts.voiceLabel}`
                  : activeGender === 'male'
                    ? 'Gemini Fenrir / OpenAI Onyx (Male)'
                    : 'Gemini Kore · Zephyr / OpenAI Nova (Female)';

            return (
              <>
                <div
                  role="radiogroup"
                  aria-label="Voice Selection"
                  className="grid grid-cols-1 gap-3 sm:grid-cols-2"
                >
                  {voiceChoices.map((choice) => {
                    const selected = activeGender === choice.id;
                    return (
                      <button
                        key={choice.id}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        data-testid={`voice-option-${choice.id}`}
                        onClick={() => {
                          setVoiceFallbackNotice('');
                          setDraft((d) => ({ ...d, voiceGender: choice.id }));
                          void onUpdateSettings({ voiceGender: choice.id }).catch((err) => {
                            onToast(err instanceof Error ? err.message : 'Failed to save voice setting.', 'err');
                          });
                        }}
                        className={`flex items-start justify-between gap-3 rounded-xl border p-3.5 text-left transition-colors ${
                          selected
                            ? 'border-indigo-500 bg-indigo-500/10 ring-1 ring-indigo-500/40'
                            : 'border-slate-200 bg-slate-50/80 hover:border-slate-300 dark:border-slate-700 dark:bg-slate-900/60 dark:hover:border-slate-600'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="text-sm font-semibold text-slate-900 dark:text-white">
                              {choice.title}
                            </span>
                            <span className="rounded-md border border-slate-200 bg-white px-1.5 py-0.5 font-mono text-[10px] font-medium text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">
                              {choice.voiceTag}
                            </span>
                          </div>
                          <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                            {choice.subtitle}
                          </div>
                        </div>
                        {selected && <Check className="mt-0.5 h-4 w-4 shrink-0 text-indigo-600 dark:text-indigo-400" />}
                      </button>
                    );
                  })}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200/90 bg-slate-50/80 px-3.5 py-2.5 dark:border-slate-800 dark:bg-slate-900/60">
                  <div className="min-w-0">
                    <div className="text-[11px] font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
                      Active Voice
                    </div>
                    <div
                      data-testid="active-voice-indicator"
                      className="truncate text-xs font-semibold text-slate-900 dark:text-white"
                    >
                      {activeLabel}
                    </div>
                  </div>
                  <button
                    type="button"
                    data-testid="voice-preview-btn"
                    onClick={() => void handlePreviewVoice()}
                    className="inline-flex min-h-[36px] shrink-0 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700"
                  >
                    {previewPlaying ? <Square className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
                    <span>{previewPlaying ? 'Stop Preview' : 'Preview Voice'}</span>
                  </button>
                </div>

                {(voiceFallbackNotice || voiceCaps?.activeTts?.fallbackUsed) && (
                  <div
                    role="alert"
                    data-testid="voice-fallback-notice"
                    className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200"
                  >
                    <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>{voiceFallbackNotice || voiceCaps?.activeTts?.fallbackReason}</span>
                  </div>
                )}
              </>
            );
          })()}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                Voice & Speech Language
              </label>
              <select
                aria-label="Voice and speech language"
                value={draft.voiceLang}
                onChange={(e) => {
                  const voiceLang = e.target.value;
                  setDraft((d) => ({ ...d, voiceLang }));
                  void onUpdateSettings({ voiceLang });
                }}
                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
              >
                {VOICE_LANGUAGES.map((l) => (
                  <option key={l.code} value={l.code}>
                    {l.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                TTS Engine
              </label>
              <select
                aria-label="TTS Engine"
                value={draft.ttsEngine}
                onChange={(e) => {
                  const ttsEngine = e.target.value as UserSettings['ttsEngine'];
                  setDraft((d) => ({ ...d, ttsEngine }));
                  void onUpdateSettings({ ttsEngine });
                }}
                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
              >
                <option value="auto">Auto (Matched / Cloud)</option>
                <option value="cloud">Cloud TTS (Gemini / OpenAI)</option>
                <option value="device">Device Web Speech</option>
              </select>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                STT Engine
              </label>
              <select
                aria-label="STT Engine"
                value={draft.sttEngine}
                onChange={(e) => {
                  const sttEngine = e.target.value as UserSettings['sttEngine'];
                  setDraft((d) => ({ ...d, sttEngine }));
                  void onUpdateSettings({ sttEngine });
                }}
                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
              >
                <option value="auto">Auto (Device / Server)</option>
                <option value="server">Server Transcription</option>
                <option value="device">Device Recognizer</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 sm:items-center">
            <div>
              <label className="mb-1 block text-xs text-slate-600 dark:text-slate-300">
                Speech Speed ({(draft.voiceRate || 1).toFixed(1)}x)
              </label>
              <input
                type="range"
                min={0.6}
                max={1.6}
                step={0.1}
                value={draft.voiceRate}
                onChange={(e) => {
                  const voiceRate = Number(e.target.value);
                  setDraft((d) => ({ ...d, voiceRate }));
                  void onUpdateSettings({ voiceRate });
                }}
                className="w-full"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs text-slate-600 dark:text-slate-300">
                Speech Pitch ({(draft.voicePitch || 1).toFixed(2)})
              </label>
              <input
                type="range"
                min={0.6}
                max={1.5}
                step={0.05}
                value={draft.voicePitch}
                onChange={(e) => {
                  const voicePitch = Number(e.target.value);
                  setDraft((d) => ({ ...d, voicePitch }));
                  void onUpdateSettings({ voicePitch });
                }}
                className="w-full"
              />
            </div>

            <div className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 dark:border-slate-800 dark:bg-slate-900/60">
              <div className="min-w-0">
                <div className="text-xs font-medium text-slate-800 dark:text-slate-100">Auto-speak replies</div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">Read chat replies aloud</div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={Boolean(draft.autoSpeakReplies)}
                aria-label="Speak chat replies automatically"
                onClick={() => {
                  const autoSpeakReplies = !Boolean(draft.autoSpeakReplies);
                  setDraft((d) => ({ ...d, autoSpeakReplies }));
                  void onUpdateSettings({ autoSpeakReplies });
                }}
                className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                  draft.autoSpeakReplies ? 'bg-indigo-600' : 'bg-slate-300 dark:bg-slate-700'
                }`}
              >
                <span
                  className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow transition-transform ${
                    draft.autoSpeakReplies ? 'translate-x-[18px]' : 'translate-x-[3px]'
                  }`}
                />
              </button>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-3 dark:border-slate-800 dark:bg-slate-900/50">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-xs font-semibold text-slate-900 dark:text-white">
                  <span>Hands-Free &ldquo;Arise&rdquo; Wake Word</span>
                  {wakeListening && (
                    <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-300">
                      Listening
                    </span>
                  )}
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  Say &ldquo;Arise&rdquo; to focus Beru Chat and capture your voice command automatically.
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const nextLowPower = !wakeConfig.lowPowerMode;
                    setWakeConfig(ariseWakeWordService.updateConfig({ lowPowerMode: nextLowPower }));
                  }}
                  className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium ${
                    wakeConfig.lowPowerMode
                      ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                      : 'border-slate-300 text-slate-600 dark:border-slate-700 dark:text-slate-300'
                  }`}
                >
                  {wakeConfig.lowPowerMode ? 'Low-Power Mode: On' : 'Low-Power Mode: Off'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    ariseWakeWordService.simulateWakeWordTest('Hello Beru');
                  }}
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                >
                  Test &ldquo;Arise&rdquo;
                </button>
                <button
                  type="button"
                  role="switch"
                  aria-checked={wakeConfig.enabled}
                  aria-label="Enable Arise hands-free wake word"
                  onClick={async () => {
                    const nextEnabled = !wakeConfig.enabled;
                    const updated = ariseWakeWordService.updateConfig({ enabled: nextEnabled });
                    setWakeConfig(updated);
                    setDraft((d) => ({ ...d, voiceAutoListen: nextEnabled }));
                    void onUpdateSettings({ voiceAutoListen: nextEnabled });
                    if (nextEnabled) {
                      await checkAndRequestAndroidDevicePermissions();
                      const started = ariseWakeWordService.startListening(draft.voiceLang || 'en-US');
                      if (started) {
                        onToast('Hands-free "Arise" wake-word listener active.');
                      }
                    } else {
                      ariseWakeWordService.stopListening();
                      onToast('Hands-free "Arise" wake-word listener paused.');
                    }
                  }}
                  className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                    wakeConfig.enabled ? 'bg-indigo-600' : 'bg-slate-300 dark:bg-slate-700'
                  }`}
                >
                  <span
                    className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow transition-transform ${
                      wakeConfig.enabled ? 'translate-x-[18px]' : 'translate-x-[3px]'
                    }`}
                  />
                </button>
              </div>
            </div>
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#121620]">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-white">Server & Security Status</h3>
            <button
              type="button"
              onClick={onRefreshHealth}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs text-slate-700 dark:border-slate-700 dark:text-slate-200"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Refresh
            </button>
          </div>
          <div className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
            <div>
              <div className="text-slate-500">Version</div>
              <div className="font-mono font-medium text-slate-900 dark:text-white">{serverInfo.version || '2.0.0'}</div>
            </div>
            <div>
              <div className="text-slate-500">Key Encryption</div>
              <div className="font-mono font-medium text-slate-900 dark:text-white">{serverInfo.encryption || 'AES-256-GCM'}</div>
            </div>
            <div>
              <div className="text-slate-500">Built-in Gemini</div>
              <div className="font-medium text-slate-900 dark:text-white">
                {serverInfo.geminiSystemReady ? 'Connected' : 'Not set'}
              </div>
            </div>
            <div>
              <div className="text-slate-500">Google OAuth</div>
              <div className="font-medium text-slate-900 dark:text-white">
                {serverInfo.googleClientIdConfigured ? 'Configured' : 'Local Auth Mode'}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

type SettingsTab = 'general' | 'account' | 'notifications' | 'privacy' | 'insights';
type SettingsProps = React.ComponentProps<typeof SettingsWorkspace>;
type PrivacyProps = React.ComponentProps<typeof PrivacyMemoryWorkspace>;
type InsightsProps = React.ComponentProps<typeof InsightsWorkspace>;

export const SettingsHub: React.FC<
  {
    tab: SettingsTab;
    onTabChange: (tab: SettingsTab) => void;
    labels: Record<SettingsTab, string>;
    user: UserProfile;
    onUserUpdated: (user: UserProfile) => void;
    connectedDevices: RealtimeDevicePresence[];
    syncState: RealtimeSyncState;
    currentClientId: string;
    sessionsRefreshNonce: number;
    notificationPreferences: NotificationPreferences;
    onUpdateNotificationPreferences: (patch: Partial<NotificationPreferences>) => Promise<void>;
    pushPermission: PushPermissionStatus;
    pushSupported: boolean;
    isPushSubscribed: boolean;
    pushSubscribing: boolean;
    pushSubscriptions: PushSubscriptionItem[];
    canInstallApp: boolean;
    onEnablePush: () => Promise<{ ok: boolean; message: string }>;
    onDisablePush: () => Promise<{ ok: boolean; message: string }>;
    onRemovePushSubscription: (endpoint: string) => Promise<void>;
    onPromptInstallApp: () => Promise<boolean>;
  } & SettingsProps &
    PrivacyProps &
    InsightsProps
> = (p) => {
  const tabs: SettingsTab[] = ['general', 'account', 'notifications', 'privacy', 'insights'];
  return (
    <div className="flex h-full flex-col">
      <div className="border-b border-slate-200 px-4 dark:border-slate-800/80">
        <div role="tablist" aria-label="Settings sections" className="mx-auto flex max-w-5xl gap-1 overflow-x-auto [scrollbar-width:none]">
          {tabs.map((id) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={p.tab === id}
              onClick={() => p.onTabChange(id)}
              className={`shrink-0 whitespace-nowrap border-b-2 px-3 py-2.5 text-xs font-medium transition-colors ${
                p.tab === id
                  ? 'border-indigo-500 text-slate-900 dark:text-white'
                  : 'border-transparent text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-white'
              }`}
            >
              {p.labels[id]}
            </button>
          ))}
        </div>
      </div>
      <div className="min-h-0 flex-1">
        {p.tab === 'general' && (
          <SettingsWorkspace
            settings={p.settings}
            providers={p.providers}
            serverInfo={p.serverInfo}
            onUpdateSettings={p.onUpdateSettings}
            onRefreshHealth={p.onRefreshHealth}
            onToast={p.onToast}
          />
        )}
        {p.tab === 'account' && (
          <AccountSecuritySettings
            user={p.user}
            onUserUpdated={p.onUserUpdated}
            connectedDevices={p.connectedDevices}
            syncState={p.syncState}
            currentClientId={p.currentClientId}
            sessionsRefreshNonce={p.sessionsRefreshNonce}
            onToast={p.onToast}
          />
        )}
        {p.tab === 'notifications' && (
          <NotificationsSettingsPanel
            preferences={p.notificationPreferences}
            onUpdatePreferences={p.onUpdateNotificationPreferences}
            permission={p.pushPermission}
            pushSupported={p.pushSupported}
            isSubscribed={p.isPushSubscribed}
            subscribing={p.pushSubscribing}
            subscriptions={p.pushSubscriptions}
            canInstall={p.canInstallApp}
            onEnablePush={p.onEnablePush}
            onDisablePush={p.onDisablePush}
            onRemoveSubscription={p.onRemovePushSubscription}
            onPromptInstall={p.onPromptInstallApp}
            onToast={p.onToast}
          />
        )}
        {p.tab === 'privacy' && (
          <PrivacyMemoryWorkspace
            memories={p.memories}
            setMemories={p.setMemories}
            folders={p.folders}
            selectedFolderId={p.selectedFolderId}
            auditLogs={p.auditLogs}
            settings={p.settings}
            onUpdateSettings={p.onUpdateSettings}
            onToast={p.onToast}
          />
        )}
        {p.tab === 'insights' && (
          <InsightsWorkspace
            stats={p.stats}
            syncState={p.syncState}
            currentLatencyMs={p.currentLatencyMs}
            telemetryVersion={p.telemetryVersion}
            connectedDevicesCount={p.connectedDevices.length}
            onProbeSync={p.onProbeSync}
          />
        )}
      </div>
    </div>
  );
};
