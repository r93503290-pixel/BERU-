import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Bot,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Download,
  FileJson,
  History,
  KeyRound,
  Layers,
  Play,
  Plug,
  Plus,
  RefreshCw,
  Save,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  Webhook,
  X,
  Zap,
} from 'lucide-react';
import { apiFetch } from '../utils/api';
import {
  getInMemoryWorkspaceAccessToken,
  getWorkspaceUser,
  googleWorkspaceSignIn,
  googleWorkspaceSignOut,
  initWorkspaceAuth,
} from '../utils/googleWorkspaceAuth';
import type {
  BilingualLabel,
  ConnectorItem,
  PendingWorkflowApproval,
  ProviderItem,
  WorkflowAgentAllowedTool,
  WorkflowDefinition,
  WorkflowItem,
  WorkflowRunItem,
  WorkflowStepAction,
  WorkflowStepLogItem,
} from '../types';

const COPY = {
  en: {
    title: 'Workflow Automation Engine',
    subtitle: 'Trigger → AI Agent → Actions · Pluggable connectors, strict data grounding & human approvals',
    tabBuilder: 'Workflow Builder',
    tabConnectors: 'App Connectors',
    tabRuns: 'Runs & Approvals',
    loadExample: 'Example: Shop Order Assistant',
    importJson: 'Import JSON',
    exportJson: 'Export JSON',
    newWorkflow: 'New Workflow',
    savedWorkflows: 'Saved Workflows',
    noWorkflows: 'No workflows yet. Load the Shop Order Assistant example or create a blank workflow.',
    workflowName: 'Workflow Name',
    workflowDesc: 'Description',
    saveWorkflow: 'Save Workflow',
    saving: 'Saving…',
    testRun: 'Test Run with Sample Data',
    running: 'Running…',
    step1Trigger: '1. Trigger (What Starts the Workflow)',
    step2Agent: '2. AI Agent (Middle Intelligence)',
    step3Actions: '3. Actions (Sequential Output Steps)',
    step4Reliability: '4. Reliability & Safety Guardrails',
    connector: 'App Connector',
    triggerEvent: 'Trigger Event',
    samplePayload: 'Sample Test Payload (JSON)',
    agentEnabled: 'Enable AI Agent Step',
    agentName: 'Agent Name',
    agentProvider: 'AI Provider',
    agentInstructions: 'Agent Instructions',
    strictGrounding: 'Strict Data Grounding (Never invent prices or stock)',
    handoffOnUncertain: 'Hand off to human instead of guessing when unsure',
    allowedTools: 'Allowed Tools (Agent receives ONLY selected tools)',
    addAction: 'Add Action Step',
    noActions: 'No post-agent actions added yet.',
    requireApproval: 'Require human approval before running',
    maxRetries: 'Max Retries',
    backoffMs: 'Retry Backoff (ms)',
    timeoutMs: 'Step Timeout (ms)',
    rateLimitRpm: 'Rate Limit (runs/min)',
    dedupeSec: 'Dedupe Window (sec)',
    notifyFailure: 'Notify user when retries fail',
    connectGoogleTitle: 'Google Workspace (Sheets, Drive & Gmail)',
    connectGoogleDesc: 'Sign in with Google so workflows can read catalog sheets, save orders, manage Drive files, and send emails.',
    googleConnectedAs: 'Connected in browser session as',
    googleDisconnect: 'Sign out Google',
    saveCreds: 'Save Encrypted Credentials',
    disconnect: 'Disconnect',
    pendingApprovals: 'Pending Human Approvals',
    noPendingApprovals: 'No workflow steps waiting for approval.',
    reviewApprove: 'Review & Approve',
    reject: 'Reject',
    confirmActionTitle: 'Confirm Protected Workflow Action',
    confirmDeleteTitle: 'Delete Workflow?',
    confirmProceed: 'Approve & Execute',
    cancel: 'Cancel',
    runHistory: 'Execution History & Step Logs',
    noRuns: 'Select a workflow and run a test to inspect step-by-step logs.',
    webhookEndpoint: 'Webhook Endpoint',
    copySecret: 'Copy Secret',
    enabledLabel: 'Enabled',
    pausedLabel: 'Paused',
    dataMapHint: 'Click variable to append into selected text:',
    runWorkspaceTest: 'Quick Workspace Test (List Spreadsheets)',
  },
  bn: {
    title: 'ওয়ার্কফ্লো অটোমেশন ইঞ্জিন',
    subtitle: 'ট্রিগার → AI এজেন্ট → অ্যাকশন · প্লাগেবল কানেক্টর, আসল ডেটা যাচাই এবং অনুমোদন নিয়ন্ত্রণ',
    tabBuilder: 'ওয়ার্কফ্লো বিল্ডার',
    tabConnectors: 'অ্যাপ কানেক্টর',
    tabRuns: 'রান ও অনুমোদন',
    loadExample: 'উদাহরণ: শপ অর্ডার অ্যাসিস্ট্যান্ট',
    importJson: 'JSON ইম্পোর্ট',
    exportJson: 'JSON এক্সপোর্ট',
    newWorkflow: 'নতুন ওয়ার্কফ্লো',
    savedWorkflows: 'সংরক্ষিত ওয়ার্কফ্লো',
    noWorkflows: 'এখনো কোনো ওয়ার্কফ্লো নেই। উদাহরণ লোড করুন অথবা নতুন তৈরি করুন।',
    workflowName: 'ওয়ার্কফ্লোর নাম',
    workflowDesc: 'বিবরণ',
    saveWorkflow: 'ওয়ার্কফ্লো সেভ করুন',
    saving: 'সেভ হচ্ছে…',
    testRun: 'স্যাম্পল ডেটা দিয়ে টেস্ট রান',
    running: 'চলছে…',
    step1Trigger: '১. ট্রিগার (যা ওয়ার্কফ্লো শুরু করে)',
    step2Agent: '২. AI এজেন্ট (মাঝখানের বুদ্ধিমত্তা)',
    step3Actions: '৩. অ্যাকশন (ধারাবাহিক আউটপুট ধাপ)',
    step4Reliability: '৪. নির্ভরযোগ্যতা ও নিরাপত্তা নীতি',
    connector: 'অ্যাপ কানেক্টর',
    triggerEvent: 'ট্রিগার ইভেন্ট',
    samplePayload: 'স্যাম্পল টেস্ট পেলোড (JSON)',
    agentEnabled: 'AI এজেন্ট ধাপ চালু রাখুন',
    agentName: 'এজেন্টের নাম',
    agentProvider: 'AI প্রোভাইডার',
    agentInstructions: 'এজেন্ট নির্দেশনা',
    strictGrounding: 'কঠোর ডেটা গ্রাউন্ডিং (কখনোই দাম বা স্টক অনুমান করবে না)',
    handoffOnUncertain: 'অনিশ্চিত হলে অনুমান না করে মানুষের কাছে হস্তান্তর করুন',
    allowedTools: 'অনুমোদিত টুল (এজেন্ট কেবল নির্বাচিত টুল ব্যবহার করতে পারবে)',
    addAction: 'অ্যাকশন ধাপ যোগ করুন',
    noActions: 'এখনো কোনো অ্যাকশন ধাপ যোগ করা হয়নি।',
    requireApproval: 'চালানোর আগে ব্যবহারকারীর অনুমোদন নিন',
    maxRetries: 'সর্বোচ্চ রিট্রাই',
    backoffMs: 'ব্যাকঅফ (ms)',
    timeoutMs: 'টাইমআউট (ms)',
    rateLimitRpm: 'রেট লিমিট (রান/মিনিট)',
    dedupeSec: 'ডুপ্লিকেট সুরক্ষা (সেকেন্ড)',
    notifyFailure: 'ব্যর্থ হলে ব্যবহারকারীকে জানান',
    connectGoogleTitle: 'গুগল ওয়ার্কস্পেস (শিটস, ড্রাইভ ও জিমেইল)',
    connectGoogleDesc: 'গুগল দিয়ে সাইন-ইন করুন যাতে ওয়ার্কফ্লো ক্যাটালগ শিট পড়তে, অর্ডার সেভ করতে এবং ড্রাইভ/ইমেইল চালাতে পারে।',
    googleConnectedAs: 'সংযুক্ত গুগল অ্যাকাউন্ট:',
    googleDisconnect: 'গুগল সাইন-আউট',
    saveCreds: 'এনক্রিপ্টেড তথ্য সেভ করুন',
    disconnect: 'সংযোগ বিচ্ছিন্ন',
    pendingApprovals: 'অনুমোদনের অপেক্ষায় থাকা কাজ',
    noPendingApprovals: 'কোনো ধাপ অনুমোদনের অপেক্ষায় নেই।',
    reviewApprove: 'পর্যালোচনা ও অনুমোদন',
    reject: 'বাতিল করুন',
    confirmActionTitle: 'নিরাপদ ওয়ার্কফ্লো অ্যাকশন নিশ্চিত করুন',
    confirmDeleteTitle: 'ওয়ার্কফ্লো ডিলিট করবেন?',
    confirmProceed: 'অনুমোদন দিয়ে চালান',
    cancel: 'বাতিল',
    runHistory: 'রান ইতিহাস ও ধাপভিত্তিক লগ',
    noRuns: 'লগ দেখতে একটি ওয়ার্কফ্লো সিলেক্ট করে টেস্ট রান চালান।',
    webhookEndpoint: 'ওয়েবহুক এন্ডপয়েন্ট',
    copySecret: 'সিক্রেট কপি',
    enabledLabel: 'চালু',
    pausedLabel: 'বিরতি',
    dataMapHint: 'ইনপুটে ভেরিয়েবল যোগ করতে ক্লিক করুন:',
    runWorkspaceTest: 'দ্রুত ওয়ার্কস্পেস টেস্ট (স্প্রেডশিট তালিকা)',
  },
} as const;

function pickLabel(b: BilingualLabel, lang: 'en' | 'bn'): string {
  return lang === 'bn' ? b.bn || b.en : b.en;
}

function emptyWorkflowDefinition(): WorkflowDefinition {
  return {
    version: 1,
    trigger: {
      connectorId: 'messaging',
      triggerId: 'new_message',
      config: { channel: 'any' },
      samplePayload: {
        messageId: 'msg_test_1',
        channel: 'email',
        from: 'customer@example.com',
        subject: 'Product Inquiry',
        text: 'What is the price and stock for Denim Jacket?',
      },
    },
    agent: {
      enabled: true,
      name: 'Workflow AI Agent',
      providerId: 'auto',
      instructions:
        'Look up facts strictly from connected tools (e.g. Google Sheets catalog). Never invent prices or stock counts. Call handoff_to_human if unsure.',
      language: 'auto',
      allowedTools: [
        {
          toolName: 'google_sheets__read_range',
          connectorId: 'google_sheets',
          actionId: 'read_range',
          description: 'Read rows from Google Sheets',
        },
      ],
      groundingMode: 'strict_data_only',
      handoffOnUncertainty: true,
      handoffTarget: 'operator',
      maxToolCalls: 5,
      temperature: 0.1,
      timeoutMs: 25_000,
    },
    actions: [
      {
        id: 'step_1',
        name: 'Send Reply Message',
        connectorId: 'messaging',
        actionId: 'send_message',
        inputTemplate: {
          channel: '{{trigger.channel}}',
          to: '{{trigger.from}}',
          subject: 'Re: {{trigger.subject}}',
          text: '{{steps.agent.reply}}',
        },
        requireApproval: false,
      },
    ],
    reliability: {
      maxRetries: 2,
      retryBackoffMs: 1500,
      stepTimeoutMs: 25_000,
      rateLimitRpm: 30,
      dedupeWindowSec: 60,
      notifyOnFailure: true,
    },
  };
}

export const WorkflowBuilderWorkspace: React.FC<{
  providers: ProviderItem[];
  appLanguage?: string;
  onRefreshStats?: () => void;
  onToast: (msg: string, type?: 'ok' | 'err') => void;
}> = ({ providers, appLanguage = 'en', onRefreshStats, onToast }) => {
  const [uiLang, setUiLang] = useState<'en' | 'bn'>(appLanguage === 'bn' ? 'bn' : 'en');
  useEffect(() => {
    if (appLanguage === 'bn' || appLanguage === 'en') {
      setUiLang(appLanguage);
    }
  }, [appLanguage]);
  const t = COPY[uiLang];

  const [subTab, setSubTab] = useState<'builder' | 'connectors' | 'runs'>('builder');
  const [connectors, setConnectors] = useState<ConnectorItem[]>([]);
  const [workflows, setWorkflows] = useState<WorkflowItem[]>([]);
  const [pendingApprovals, setPendingApprovals] = useState<WorkflowRunItem[]>([]);
  const [loading, setLoading] = useState(true);

  // Selected/edited workflow state
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [wfName, setWfName] = useState('Shop Automation Workflow');
  const [wfDesc, setWfDesc] = useState('');
  const [wfEnabled, setWfEnabled] = useState(true);
  const [definition, setDefinition] = useState<WorkflowDefinition>(() => emptyWorkflowDefinition());
  const [sampleJsonText, setSampleJsonText] = useState(() =>
    JSON.stringify(emptyWorkflowDefinition().trigger.samplePayload || {}, null, 2)
  );
  const [saving, setSaving] = useState(false);
  const [running, setRunning] = useState(false);

  // Runs & step logs
  const [runs, setRuns] = useState<WorkflowRunItem[]>([]);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [selectedRunSteps, setSelectedRunSteps] = useState<WorkflowStepLogItem[]>([]);

  // Google Workspace Auth state (token stays in memory in googleWorkspaceAuth.ts)
  const [googleNeedsAuth, setGoogleNeedsAuth] = useState(() => !getInMemoryWorkspaceAccessToken());
  const [googleEmail, setGoogleEmail] = useState(() => getWorkspaceUser()?.email || '');
  const [googleSigningIn, setGoogleSigningIn] = useState(false);
  const [workspaceTestOutput, setWorkspaceTestOutput] = useState<string>('');

  // Custom credential editor per connector
  const [credDrafts, setCredDrafts] = useState<Record<string, Record<string, string>>>({});
  const [connectingId, setConnectingId] = useState<string | null>(null);

  // Custom Confirmation Modals (replaces window.confirm/window.alert)
  const [approvalModal, setApprovalModal] = useState<{
    runId: string;
    workflowName?: string;
    pending: PendingWorkflowApproval;
  } | null>(null);
  const [deleteConfirmWf, setDeleteConfirmWf] = useState<WorkflowItem | null>(null);
  const [approvingId, setApprovingId] = useState<string | null>(null);
  const [showImportModal, setShowImportModal] = useState(false);
  const [importJsonText, setImportJsonText] = useState('');

  // Focused input tracker for template variable chip insertion
  const lastFocusedActionField = useRef<{ actionIdx: number; fieldKey: string } | null>(null);

  useEffect(() => {
    const unsub = initWorkspaceAuth(
      (user) => {
        setGoogleNeedsAuth(false);
        setGoogleEmail(user.email || user.displayName || 'Google Account');
      },
      () => {
        setGoogleNeedsAuth(!getInMemoryWorkspaceAccessToken());
        if (!getInMemoryWorkspaceAccessToken()) setGoogleEmail('');
      }
    );
    return unsub;
  }, []);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [connRes, wfRes] = await Promise.all([
        apiFetch<{ connectors: ConnectorItem[] }>('/api/connectors'),
        apiFetch<{ workflows: WorkflowItem[]; pendingApprovals: WorkflowRunItem[] }>('/api/workflows'),
      ]);
      setConnectors(connRes.connectors || []);
      setWorkflows(wfRes.workflows || []);
      setPendingApprovals(wfRes.pendingApprovals || []);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to load workflows.', 'err');
    } finally {
      setLoading(false);
    }
  }, [onToast]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const loadRunsForWorkflow = useCallback(
    async (wfId: string) => {
      try {
        const res = await apiFetch<{ runs: WorkflowRunItem[] }>(
          `/api/workflows/${encodeURIComponent(wfId)}/runs`
        );
        setRuns(res.runs || []);
        if (res.runs?.length) {
          const latest = res.runs[0];
          setSelectedRunId(latest.id);
          const logsRes = await apiFetch<{ steps: WorkflowStepLogItem[] }>(
            `/api/workflow-runs/${encodeURIComponent(latest.id)}/logs`
          );
          setSelectedRunSteps(logsRes.steps || []);
        } else {
          setSelectedRunId(null);
          setSelectedRunSteps([]);
        }
      } catch (err) {
        onToast(err instanceof Error ? err.message : 'Failed to load runs.', 'err');
      }
    },
    [onToast]
  );

  const selectWorkflow = (wf: WorkflowItem) => {
    setSelectedId(wf.id);
    setWfName(wf.name);
    setWfDesc(wf.description || '');
    setWfEnabled(Boolean(wf.enabled));
    setDefinition(wf.definition);
    setSampleJsonText(JSON.stringify(wf.definition.trigger.samplePayload || {}, null, 2));
    void loadRunsForWorkflow(wf.id);
  };

  const handleNewBlank = () => {
    const fresh = emptyWorkflowDefinition();
    setSelectedId(null);
    setWfName(uiLang === 'bn' ? 'নতুন অটোমেশন ওয়ার্কফ্লো' : 'Custom Workflow');
    setWfDesc('');
    setWfEnabled(true);
    setDefinition(fresh);
    setSampleJsonText(JSON.stringify(fresh.trigger.samplePayload || {}, null, 2));
    setRuns([]);
    setSelectedRunSteps([]);
  };

  const handleLoadOrderExample = async () => {
    try {
      const res = await apiFetch<{
        template: { name: string; description: string; language: 'en' | 'bn'; definition: WorkflowDefinition };
      }>(`/api/workflows/template/order-assistant?lang=${uiLang}`);
      const tpl = res.template;
      setSelectedId(null);
      setWfName(tpl.name);
      setWfDesc(tpl.description);
      setWfEnabled(true);
      setDefinition(tpl.definition);
      setSampleJsonText(JSON.stringify(tpl.definition.trigger.samplePayload || {}, null, 2));
      onToast(
        uiLang === 'bn'
          ? 'শপ অর্ডার অ্যাসিস্ট্যান্ট উদাহরণ লোড হয়েছে! সেভ করে টেস্ট রান চালান।'
          : 'Loaded Shop Order Assistant workflow! Save and click Test Run.'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not load template.', 'err');
    }
  };

  const buildPayloadDefinition = (): WorkflowDefinition | null => {
    let parsedSample: Record<string, unknown> | undefined;
    if (sampleJsonText.trim()) {
      try {
        const obj = JSON.parse(sampleJsonText);
        if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
          parsedSample = obj as Record<string, unknown>;
        }
      } catch {
        onToast('Sample test payload must be valid JSON object.', 'err');
        return null;
      }
    }
    return {
      ...definition,
      trigger: {
        ...definition.trigger,
        samplePayload: parsedSample,
      },
    };
  };

  const handleSave = async (): Promise<WorkflowItem | null> => {
    if (!wfName.trim()) {
      onToast('Workflow name is required.', 'err');
      return null;
    }
    const nextDef = buildPayloadDefinition();
    if (!nextDef) return null;
    setSaving(true);
    try {
      const endpoint = selectedId ? `/api/workflows/${encodeURIComponent(selectedId)}` : '/api/workflows';
      const method = selectedId ? 'PATCH' : 'POST';
      const res = await apiFetch<{ workflow: WorkflowItem }>(endpoint, {
        method,
        body: JSON.stringify({
          name: wfName.trim(),
          description: wfDesc.trim(),
          language: uiLang,
          enabled: wfEnabled,
          definition: nextDef,
        }),
      });
      const saved = res.workflow;
      setWorkflows((prev) =>
        selectedId ? prev.map((w) => (w.id === saved.id ? saved : w)) : [saved, ...prev]
      );
      setSelectedId(saved.id);
      onToast(uiLang === 'bn' ? 'ওয়ার্কফ্লো সেভ হয়েছে।' : 'Workflow saved.');
      return saved;
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to save workflow.', 'err');
      return null;
    } finally {
      setSaving(false);
    }
  };

  const handleTestRun = async () => {
    if (running) return;
    let targetId = selectedId;
    if (!targetId) {
      const saved = await handleSave();
      if (!saved) return;
      targetId = saved.id;
    }
    let samplePayload: Record<string, unknown> | undefined;
    try {
      samplePayload = sampleJsonText.trim() ? (JSON.parse(sampleJsonText) as Record<string, unknown>) : undefined;
    } catch {
      onToast('Sample payload JSON is invalid.', 'err');
      return;
    }
    setRunning(true);
    try {
      const res = await apiFetch<{ run: WorkflowRunItem; steps: WorkflowStepLogItem[]; deduplicated?: boolean }>(
        `/api/workflows/${encodeURIComponent(targetId)}/run`,
        {
          method: 'POST',
          body: JSON.stringify({ triggerType: 'test', payload: samplePayload }),
        }
      );
      setRuns((prev) => [res.run, ...prev.filter((r) => r.id !== res.run.id)]);
      setSelectedRunId(res.run.id);
      setSelectedRunSteps(res.steps || []);
      onRefreshStats?.();
      await loadAll();
      if (res.run.status === 'waiting_approval' && res.run.pending_approval) {
        setApprovalModal({
          runId: res.run.id,
          workflowName: wfName,
          pending: res.run.pending_approval,
        });
      } else {
        setSubTab('runs');
        onToast(`Test run finished: ${res.run.status}`);
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Test run failed.', 'err');
    } finally {
      setRunning(false);
    }
  };

  const handleToggleEnabled = async (wf: WorkflowItem) => {
    try {
      const res = await apiFetch<{ workflow: WorkflowItem }>(`/api/workflows/${encodeURIComponent(wf.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ enabled: !wf.enabled }),
      });
      setWorkflows((prev) => prev.map((w) => (w.id === wf.id ? res.workflow : w)));
      if (selectedId === wf.id) setWfEnabled(Boolean(res.workflow.enabled));
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not update workflow status.', 'err');
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteConfirmWf) return;
    try {
      await apiFetch(`/api/workflows/${encodeURIComponent(deleteConfirmWf.id)}`, { method: 'DELETE' });
      setWorkflows((prev) => prev.filter((w) => w.id !== deleteConfirmWf.id));
      if (selectedId === deleteConfirmWf.id) handleNewBlank();
      setDeleteConfirmWf(null);
      onToast('Workflow deleted.');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Delete failed.', 'err');
    }
  };

  const handleExportJson = async () => {
    if (!selectedId) {
      const payload = { name: wfName, description: wfDesc, language: uiLang, definition };
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${wfName.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'workflow'}.json`;
      a.click();
      URL.revokeObjectURL(url);
      return;
    }
    try {
      const res = await apiFetch<{ workflow: Record<string, unknown> }>(
        `/api/workflows/${encodeURIComponent(selectedId)}/export`
      );
      const blob = new Blob([JSON.stringify(res.workflow, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${wfName.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'workflow'}.json`;
      a.click();
      URL.revokeObjectURL(url);
      onToast('Workflow JSON exported.');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Export failed.', 'err');
    }
  };

  const handleImportSubmit = async () => {
    try {
      const parsed = JSON.parse(importJsonText);
      const res = await apiFetch<{ workflow: WorkflowItem }>('/api/workflows/import', {
        method: 'POST',
        body: JSON.stringify({ workflow: parsed }),
      });
      setWorkflows((prev) => [res.workflow, ...prev]);
      selectWorkflow(res.workflow);
      setShowImportModal(false);
      setImportJsonText('');
      onToast('Workflow JSON imported.');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Invalid workflow JSON.', 'err');
    }
  };

  const handleGoogleSignIn = async () => {
    setGoogleSigningIn(true);
    try {
      const { user } = await googleWorkspaceSignIn();
      setGoogleNeedsAuth(false);
      setGoogleEmail(user.email || user.displayName || 'Google User');
      // Register connected metadata (no browser OAuth secret stored unsafely)
      await apiFetch('/api/connectors/google_workspace/connect', {
        method: 'POST',
        body: JSON.stringify({
          accountLabel: user.displayName || user.email || 'Google Workspace',
          accountEmail: user.email || '',
          credentials: {},
        }),
      });
      await loadAll();
      onToast(`Signed in as ${user.email || user.displayName}`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Google Sign-In failed.', 'err');
    } finally {
      setGoogleSigningIn(false);
    }
  };

  const handleGoogleSignOut = async () => {
    await googleWorkspaceSignOut();
    setGoogleNeedsAuth(true);
    setGoogleEmail('');
    setWorkspaceTestOutput('');
    onToast('Signed out of Google Workspace.');
  };

  const handleQuickSheetsListTest = async () => {
    try {
      const res = await apiFetch<{ data?: { files?: Array<{ id: string; name: string }> } }>(
        '/api/connectors/google_sheets/actions/list_spreadsheets',
        { method: 'POST', body: JSON.stringify({ limit: 10 }) }
      );
      setWorkspaceTestOutput(JSON.stringify(res.data || res, null, 2));
      onToast('Fetched spreadsheets from your Google Drive.');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not list spreadsheets.';
      setWorkspaceTestOutput(`Error: ${msg}`);
      onToast(msg, 'err');
    }
  };

  const handleSaveConnectorCreds = async (connectorId: string) => {
    const draft = credDrafts[connectorId] || {};
    setConnectingId(connectorId);
    try {
      await apiFetch(`/api/connectors/${encodeURIComponent(connectorId)}/connect`, {
        method: 'POST',
        body: JSON.stringify({
          accountLabel: `${connectorId} credentials`,
          credentials: draft,
        }),
      });
      setCredDrafts((prev) => ({ ...prev, [connectorId]: {} }));
      await loadAll();
      onToast(`Connected ${connectorId}.`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to save connector credentials.', 'err');
    } finally {
      setConnectingId(null);
    }
  };

  const handleDisconnectConnector = async (connectorId: string) => {
    try {
      await apiFetch(`/api/connectors/${encodeURIComponent(connectorId)}/disconnect`, { method: 'DELETE' });
      await loadAll();
      onToast(`Disconnected ${connectorId}.`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Disconnect failed.', 'err');
    }
  };

  const handleApproveRun = async (runId: string) => {
    setApprovingId(runId);
    try {
      const res = await apiFetch<{ run: WorkflowRunItem; steps: WorkflowStepLogItem[] }>(
        `/api/workflow-runs/${encodeURIComponent(runId)}/approve`,
        { method: 'POST', body: JSON.stringify({}) }
      );
      setApprovalModal(null);
      setSelectedRunId(res.run.id);
      setSelectedRunSteps(res.steps || []);
      await loadAll();
      if (selectedId) await loadRunsForWorkflow(selectedId);
      onToast(`Approved & resumed (${res.run.status}).`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Approval execution failed.', 'err');
    } finally {
      setApprovingId(null);
    }
  };

  const handleRejectRun = async (runId: string) => {
    setApprovingId(runId);
    try {
      await apiFetch(`/api/workflow-runs/${encodeURIComponent(runId)}/reject`, {
        method: 'POST',
        body: JSON.stringify({ reason: 'Rejected by user in Beru confirmation dialog' }),
      });
      setApprovalModal(null);
      await loadAll();
      if (selectedId) await loadRunsForWorkflow(selectedId);
      onToast('Action rejected and run cancelled.');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Reject failed.', 'err');
    } finally {
      setApprovingId(null);
    }
  };

  const triggerConnector = useMemo(
    () => connectors.find((c) => c.id === definition.trigger.connectorId) || connectors[0],
    [connectors, definition.trigger.connectorId]
  );
  const activeTriggerDef = useMemo(
    () =>
      triggerConnector?.triggers.find((tr) => tr.id === definition.trigger.triggerId) ||
      triggerConnector?.triggers[0],
    [triggerConnector, definition.trigger.triggerId]
  );

  const allAvailableTools = useMemo(() => {
    const out: Array<{ toolName: string; connectorId: string; actionId: string; label: string; risky?: boolean }> = [];
    for (const c of connectors) {
      for (const act of c.actions) {
        out.push({
          toolName: `${c.id}__${act.id}`,
          connectorId: c.id,
          actionId: act.id,
          label: `${pickLabel(c.name, uiLang)}: ${pickLabel(act.label, uiLang)}`,
          risky: act.risky,
        });
      }
    }
    return out;
  }, [connectors, uiLang]);

  const toggleAllowedTool = (tool: { toolName: string; connectorId: string; actionId: string; label: string }) => {
    setDefinition((prev) => {
      const currentAgent = prev.agent || emptyWorkflowDefinition().agent!;
      const exists = currentAgent.allowedTools.some((item) => item.toolName === tool.toolName);
      const nextTools: WorkflowAgentAllowedTool[] = exists
        ? currentAgent.allowedTools.filter((item) => item.toolName !== tool.toolName)
        : [
            ...currentAgent.allowedTools,
            {
              toolName: tool.toolName,
              connectorId: tool.connectorId,
              actionId: tool.actionId,
              description: tool.label,
            },
          ];
      return { ...prev, agent: { ...currentAgent, allowedTools: nextTools } };
    });
  };

  const addActionStep = () => {
    const firstConn = connectors[0];
    const firstAct = firstConn?.actions[0];
    const newStep: WorkflowStepAction = {
      id: `step_${definition.actions.length + 1}`,
      name: firstAct ? pickLabel(firstAct.label, uiLang) : 'Action Step',
      connectorId: firstConn?.id || 'messaging',
      actionId: firstAct?.id || 'send_message',
      inputTemplate: {},
      requireApproval: Boolean(firstAct?.risky),
    };
    setDefinition((prev) => ({ ...prev, actions: [...prev.actions, newStep] }));
  };

  const updateActionStep = (idx: number, patch: Partial<WorkflowStepAction>) => {
    setDefinition((prev) => ({
      ...prev,
      actions: prev.actions.map((step, i) => (i === idx ? { ...step, ...patch } : step)),
    }));
  };

  const moveActionStep = (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= definition.actions.length) return;
    setDefinition((prev) => {
      const copy = [...prev.actions];
      const [item] = copy.splice(idx, 1);
      copy.splice(target, 0, item);
      return { ...prev, actions: copy };
    });
  };

  const removeActionStep = (idx: number) => {
    setDefinition((prev) => ({
      ...prev,
      actions: prev.actions.filter((_, i) => i !== idx),
    }));
  };

  const insertVariableChip = (expr: string) => {
    const ref = lastFocusedActionField.current;
    if (!ref) {
      void navigator.clipboard?.writeText(expr);
      onToast(`Copied ${expr}`);
      return;
    }
    const step = definition.actions[ref.actionIdx];
    if (!step) return;
    const prevVal = String(step.inputTemplate?.[ref.fieldKey] ?? '');
    updateActionStep(ref.actionIdx, {
      inputTemplate: {
        ...step.inputTemplate,
        [ref.fieldKey]: `${prevVal}${expr}`,
      },
    });
  };

  const activeWorkflow = useMemo(
    () => workflows.find((w) => w.id === selectedId) || null,
    [workflows, selectedId]
  );

  const originUrl = typeof window !== 'undefined' ? window.location.origin : '';

  return (
    <div className="space-y-5">
      {/* Engine Header & Navigation Sub-Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-[#121620]">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-violet-600/15 text-violet-600 dark:text-violet-400">
            <Layers className="h-5 w-5" />
          </div>
          <div>
            <h2 className="font-display text-lg font-bold text-slate-900 dark:text-white">{t.title}</h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">{t.subtitle}</p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 dark:border-slate-700 dark:bg-slate-900">
            {(['en', 'bn'] as const).map((lng) => (
              <button
                key={lng}
                type="button"
                onClick={() => setUiLang(lng)}
                className={`rounded-md px-2.5 py-1 text-xs font-medium ${
                  uiLang === lng
                    ? 'bg-violet-600 text-white'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-300'
                }`}
              >
                {lng === 'en' ? 'EN' : 'বাংলা'}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setSubTab('builder')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium ${
              subTab === 'builder'
                ? 'bg-violet-600 text-white'
                : 'border border-slate-200 text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300'
            }`}
          >
            <Zap className="h-3.5 w-3.5" />
            {t.tabBuilder}
          </button>

          <button
            type="button"
            onClick={() => setSubTab('connectors')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium ${
              subTab === 'connectors'
                ? 'bg-violet-600 text-white'
                : 'border border-slate-200 text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300'
            }`}
          >
            <Plug className="h-3.5 w-3.5" />
            {t.tabConnectors}
          </button>

          <button
            type="button"
            onClick={() => setSubTab('runs')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium ${
              subTab === 'runs'
                ? 'bg-violet-600 text-white'
                : 'border border-slate-200 text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300'
            }`}
          >
            <History className="h-3.5 w-3.5" />
            {t.tabRuns}
            {pendingApprovals.length > 0 && (
              <span className="ml-1 rounded-full bg-amber-500 px-1.5 py-0.5 text-[10px] font-bold text-slate-950">
                {pendingApprovals.length}
              </span>
            )}
          </button>
        </div>
      </div>

      {/* ============================================================
          TAB 1: VISUAL WORKFLOW BUILDER
         ============================================================ */}
      {subTab === 'builder' && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          {/* Left column: Saved Workflows & Examples */}
          <div className="space-y-3 lg:col-span-4">
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={handleNewBlank}
                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
              >
                <Plus className="h-3.5 w-3.5" />
                {t.newWorkflow}
              </button>
              <button
                type="button"
                onClick={() => setShowImportModal(true)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
              >
                <Upload className="h-3.5 w-3.5" />
                {t.importJson}
              </button>
            </div>

            <button
              type="button"
              onClick={handleLoadOrderExample}
              className="flex w-full items-center justify-center gap-2 rounded-xl border border-violet-300 bg-violet-50 px-3 py-2.5 text-xs font-semibold text-violet-700 hover:bg-violet-100 dark:border-violet-500/40 dark:bg-violet-950/40 dark:text-violet-300"
            >
              <Sparkles className="h-4 w-4" />
              {t.loadExample}
            </button>

            <div className="rounded-2xl border border-slate-200 bg-white p-3.5 dark:border-slate-800 dark:bg-[#121620]">
              <div className="mb-2.5 flex items-center justify-between">
                <span className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  {t.savedWorkflows} ({workflows.length})
                </span>
                <button
                  type="button"
                  onClick={() => void loadAll()}
                  className="text-slate-400 hover:text-slate-700 dark:hover:text-white"
                  aria-label="Refresh workflows"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
                </button>
              </div>

              {workflows.length === 0 ? (
                <p className="py-4 text-center text-xs text-slate-500 dark:text-slate-400">{t.noWorkflows}</p>
              ) : (
                <div className="space-y-2">
                  {workflows.map((wf) => {
                    const isSel = wf.id === selectedId;
                    return (
                      <div
                        key={wf.id}
                        className={`rounded-xl border p-3 transition-colors ${
                          isSel
                            ? 'border-violet-500 bg-violet-50/60 dark:border-violet-500/70 dark:bg-violet-950/30'
                            : 'border-slate-200 hover:border-slate-300 dark:border-slate-800 dark:hover:border-slate-700'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => selectWorkflow(wf)}
                            className="flex-1 text-left"
                          >
                            <div className="text-xs font-semibold text-slate-900 dark:text-white">{wf.name}</div>
                            <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                              {wf.definition.trigger.connectorId}.{wf.definition.trigger.triggerId} →{' '}
                              {wf.definition.agent?.enabled ? 'AI Agent → ' : ''}
                              {wf.definition.actions.length} action(s)
                            </div>
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleToggleEnabled(wf)}
                            className={`rounded px-2 py-0.5 text-[10px] font-semibold ${
                              wf.enabled
                                ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                : 'bg-slate-200 text-slate-600 dark:bg-slate-800 dark:text-slate-400'
                            }`}
                          >
                            {wf.enabled ? t.enabledLabel : t.pausedLabel}
                          </button>
                        </div>

                        <div className="mt-2 flex items-center justify-between text-[10px] text-slate-400">
                          <span>{wf.last_status ? `Last: ${wf.last_status}` : 'Not run yet'}</span>
                          <button
                            type="button"
                            onClick={() => setDeleteConfirmWf(wf)}
                            className="text-rose-500 hover:text-rose-600"
                            aria-label="Delete workflow"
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

          {/* Right column: Visual Step Pipeline */}
          <div className="space-y-4 lg:col-span-8">
            {/* Workflow Metadata & Toolbar */}
            <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-[#121620]">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                    {t.workflowName}
                  </label>
                  <input
                    value={wfName}
                    onChange={(e) => setWfName(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 outline-none focus:border-violet-500 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                    {t.workflowDesc}
                  </label>
                  <input
                    value={wfDesc}
                    onChange={(e) => setWfDesc(e.target.value)}
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 outline-none focus:border-violet-500 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                  />
                </div>
              </div>

              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3 dark:border-slate-800">
                <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
                  <input
                    type="checkbox"
                    checked={wfEnabled}
                    onChange={(e) => setWfEnabled(e.target.checked)}
                    className="rounded border-slate-300 text-violet-600"
                  />
                  {t.enabledLabel}
                </label>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleExportJson()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300"
                  >
                    <Download className="h-3.5 w-3.5" />
                    {t.exportJson}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSave()}
                    disabled={saving}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-40 dark:bg-slate-100 dark:text-slate-900"
                  >
                    <Save className="h-3.5 w-3.5" />
                    {saving ? t.saving : t.saveWorkflow}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleTestRun()}
                    disabled={running}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-violet-500 disabled:opacity-40"
                  >
                    <Play className="h-3.5 w-3.5" />
                    {running ? t.running : t.testRun}
                  </button>
                </div>
              </div>
            </div>

            {/* STEP 1: TRIGGER CARD */}
            <div className="rounded-2xl border border-indigo-200 bg-white p-4 dark:border-indigo-500/30 dark:bg-[#121620]">
              <div className="mb-3 flex items-center gap-2">
                <Webhook className="h-4 w-4 text-indigo-500" />
                <h3 className="text-xs font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
                  {t.step1Trigger}
                </h3>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                    {t.connector}
                  </label>
                  <select
                    value={definition.trigger.connectorId}
                    onChange={(e) => {
                      const c = connectors.find((item) => item.id === e.target.value);
                      const firstTrig = c?.triggers[0];
                      setDefinition((prev) => ({
                        ...prev,
                        trigger: {
                          connectorId: e.target.value,
                          triggerId: firstTrig?.id || 'manual',
                          config: {},
                          samplePayload: firstTrig?.samplePayload,
                        },
                      }));
                      if (firstTrig?.samplePayload) {
                        setSampleJsonText(JSON.stringify(firstTrig.samplePayload, null, 2));
                      }
                    }}
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                  >
                    {connectors
                      .filter((c) => c.triggers.length > 0)
                      .map((c) => (
                        <option key={c.id} value={c.id}>
                          {pickLabel(c.name, uiLang)}
                        </option>
                      ))}
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                    {t.triggerEvent}
                  </label>
                  <select
                    value={definition.trigger.triggerId}
                    onChange={(e) => {
                      const trig = triggerConnector?.triggers.find((tr) => tr.id === e.target.value);
                      setDefinition((prev) => ({
                        ...prev,
                        trigger: {
                          ...prev.trigger,
                          triggerId: e.target.value,
                          config: {},
                          samplePayload: trig?.samplePayload,
                        },
                      }));
                      if (trig?.samplePayload) {
                        setSampleJsonText(JSON.stringify(trig.samplePayload, null, 2));
                      }
                    }}
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                  >
                    {(triggerConnector?.triggers || []).map((tr) => (
                      <option key={tr.id} value={tr.id}>
                        {pickLabel(tr.label, uiLang)}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {activeTriggerDef && activeTriggerDef.configFields.length > 0 && (
                <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {activeTriggerDef.configFields.map((field) => {
                    const val = String(definition.trigger.config?.[field.key] ?? field.defaultValue ?? '');
                    return (
                      <div key={field.key}>
                        <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                          {pickLabel(field.label, uiLang)}
                        </label>
                        {field.type === 'select' && field.options ? (
                          <select
                            value={val}
                            onChange={(e) =>
                              setDefinition((prev) => ({
                                ...prev,
                                trigger: {
                                  ...prev.trigger,
                                  config: { ...prev.trigger.config, [field.key]: e.target.value },
                                },
                              }))
                            }
                            className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                          >
                            {field.options.map((o) => (
                              <option key={o.value} value={o.value}>
                                {o.label}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <input
                            value={val}
                            placeholder={field.placeholder}
                            onChange={(e) =>
                              setDefinition((prev) => ({
                                ...prev,
                                trigger: {
                                  ...prev.trigger,
                                  config: { ...prev.trigger.config, [field.key]: e.target.value },
                                },
                              }))
                            }
                            className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                          />
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {activeWorkflow && (
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] dark:border-slate-800 dark:bg-slate-900">
                  <div className="truncate font-mono text-slate-600 dark:text-slate-300">
                    {t.webhookEndpoint}: {originUrl}/api/webhooks/workflows/{activeWorkflow.id}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard?.writeText(activeWorkflow.webhook_secret);
                      onToast('Webhook secret copied.');
                    }}
                    className="inline-flex items-center gap-1 text-violet-600 hover:underline dark:text-violet-400"
                  >
                    <Copy className="h-3 w-3" />
                    {t.copySecret}
                  </button>
                </div>
              )}

              <div className="mt-3">
                <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                  {t.samplePayload}
                </label>
                <textarea
                  rows={4}
                  value={sampleJsonText}
                  onChange={(e) => setSampleJsonText(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 p-2.5 font-mono text-xs text-slate-800 outline-none focus:border-violet-500 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                />
              </div>
            </div>

            {/* Connector arrow */}
            <div className="flex justify-center">
              <div className="flex h-6 w-6 items-center justify-center rounded-full border border-slate-200 bg-white text-slate-400 dark:border-slate-700 dark:bg-slate-900">
                <ArrowDown className="h-3.5 w-3.5" />
              </div>
            </div>

            {/* STEP 2: AI AGENT IN THE MIDDLE */}
            <div className="rounded-2xl border border-violet-300 bg-white p-4 dark:border-violet-500/40 dark:bg-[#121620]">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Bot className="h-4 w-4 text-violet-500" />
                  <h3 className="text-xs font-bold uppercase tracking-wider text-violet-600 dark:text-violet-400">
                    {t.step2Agent}
                  </h3>
                </div>
                <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
                  <input
                    type="checkbox"
                    checked={Boolean(definition.agent?.enabled)}
                    onChange={(e) =>
                      setDefinition((prev) => ({
                        ...prev,
                        agent: { ...(prev.agent || emptyWorkflowDefinition().agent!), enabled: e.target.checked },
                      }))
                    }
                    className="rounded border-slate-300 text-violet-600"
                  />
                  {t.agentEnabled}
                </label>
              </div>

              {definition.agent?.enabled && (
                <div className="space-y-3">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                        {t.agentName}
                      </label>
                      <input
                        value={definition.agent.name}
                        onChange={(e) =>
                          setDefinition((prev) => ({
                            ...prev,
                            agent: { ...prev.agent!, name: e.target.value },
                          }))
                        }
                        className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                        {t.agentProvider}
                      </label>
                      <select
                        value={definition.agent.providerId}
                        onChange={(e) =>
                          setDefinition((prev) => ({
                            ...prev,
                            agent: { ...prev.agent!, providerId: e.target.value },
                          }))
                        }
                        className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                      >
                        <option value="auto">Auto (Gemini Primary + Failover)</option>
                        {providers.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name} ({p.defaultModel})
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                      {t.agentInstructions}
                    </label>
                    <textarea
                      rows={3}
                      value={definition.agent.instructions}
                      onChange={(e) =>
                        setDefinition((prev) => ({
                          ...prev,
                          agent: { ...prev.agent!, instructions: e.target.value },
                        }))
                      }
                      className="w-full rounded-lg border border-slate-200 bg-slate-50 p-2.5 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                    />
                  </div>

                  <div className="flex flex-wrap gap-4">
                    <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
                      <input
                        type="checkbox"
                        checked={definition.agent.groundingMode === 'strict_data_only'}
                        onChange={(e) =>
                          setDefinition((prev) => ({
                            ...prev,
                            agent: {
                              ...prev.agent!,
                              groundingMode: e.target.checked ? 'strict_data_only' : 'standard',
                            },
                          }))
                        }
                        className="rounded border-slate-300 text-violet-600"
                      />
                      {t.strictGrounding}
                    </label>

                    <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
                      <input
                        type="checkbox"
                        checked={definition.agent.handoffOnUncertainty}
                        onChange={(e) =>
                          setDefinition((prev) => ({
                            ...prev,
                            agent: { ...prev.agent!, handoffOnUncertainty: e.target.checked },
                          }))
                        }
                        className="rounded border-slate-300 text-violet-600"
                      />
                      {t.handoffOnUncertain}
                    </label>
                  </div>

                  <div>
                    <div className="mb-1.5 text-xs font-medium text-slate-600 dark:text-slate-300">
                      {t.allowedTools}
                    </div>
                    <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                      {allAvailableTools.map((tool) => {
                        const checked = definition.agent!.allowedTools.some(
                          (item) => item.toolName === tool.toolName
                        );
                        return (
                          <label
                            key={tool.toolName}
                            className={`flex cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs ${
                              checked
                                ? 'border-violet-500 bg-violet-50/70 text-violet-900 dark:border-violet-500/60 dark:bg-violet-950/30 dark:text-violet-200'
                                : 'border-slate-200 text-slate-600 dark:border-slate-800 dark:text-slate-400'
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleAllowedTool(tool)}
                              className="rounded border-slate-300 text-violet-600"
                            />
                            <span className="truncate">{tool.label}</span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Connector arrow */}
            <div className="flex justify-center">
              <div className="flex h-6 w-6 items-center justify-center rounded-full border border-slate-200 bg-white text-slate-400 dark:border-slate-700 dark:bg-slate-900">
                <ArrowDown className="h-3.5 w-3.5" />
              </div>
            </div>

            {/* STEP 3: ACTIONS PIPELINE */}
            <div className="rounded-2xl border border-emerald-200 bg-white p-4 dark:border-emerald-500/30 dark:bg-[#121620]">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-bold uppercase tracking-wider text-emerald-600 dark:text-emerald-400">
                  {t.step3Actions}
                </h3>
                <button
                  type="button"
                  onClick={addActionStep}
                  className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500"
                >
                  <Plus className="h-3.5 w-3.5" />
                  {t.addAction}
                </button>
              </div>

              <div className="mb-3 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                <span>{t.dataMapHint}</span>
                {[
                  '{{trigger.text}}',
                  '{{trigger.from}}',
                  '{{trigger.channel}}',
                  '{{steps.agent.reply}}',
                  '{{steps.step_1.rows}}',
                ].map((chip) => (
                  <button
                    key={chip}
                    type="button"
                    onClick={() => insertVariableChip(chip)}
                    className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 font-mono text-[10px] text-slate-700 hover:border-violet-400 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                  >
                    {chip}
                  </button>
                ))}
              </div>

              {definition.actions.length === 0 ? (
                <p className="py-3 text-center text-xs text-slate-500 dark:text-slate-400">{t.noActions}</p>
              ) : (
                <div className="space-y-3">
                  {definition.actions.map((step, idx) => {
                    const stepConn = connectors.find((c) => c.id === step.connectorId);
                    const stepAct = stepConn?.actions.find((a) => a.id === step.actionId);
                    return (
                      <div
                        key={step.id}
                        className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-900/60"
                      >
                        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[10px] font-bold text-emerald-700 dark:text-emerald-300">
                              #{idx + 1} · {step.id}
                            </span>
                            <input
                              value={step.name}
                              onChange={(e) => updateActionStep(idx, { name: e.target.value })}
                              className="rounded border border-slate-200 bg-white px-2 py-1 text-xs font-semibold text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                            />
                          </div>
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => moveActionStep(idx, -1)}
                              disabled={idx === 0}
                              className="rounded p-1 text-slate-500 hover:bg-slate-200 disabled:opacity-30 dark:hover:bg-slate-800"
                              aria-label="Move up"
                            >
                              <ArrowUp className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => moveActionStep(idx, 1)}
                              disabled={idx === definition.actions.length - 1}
                              className="rounded p-1 text-slate-500 hover:bg-slate-200 disabled:opacity-30 dark:hover:bg-slate-800"
                              aria-label="Move down"
                            >
                              <ArrowDown className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => removeActionStep(idx)}
                              className="rounded p-1 text-rose-500 hover:bg-rose-500/10"
                              aria-label="Remove step"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>

                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                          <select
                            value={step.connectorId}
                            onChange={(e) => {
                              const nextConn = connectors.find((c) => c.id === e.target.value);
                              const nextAct = nextConn?.actions[0];
                              updateActionStep(idx, {
                                connectorId: e.target.value,
                                actionId: nextAct?.id || '',
                                name: nextAct ? pickLabel(nextAct.label, uiLang) : step.name,
                                requireApproval: Boolean(nextAct?.risky),
                                inputTemplate: {},
                              });
                            }}
                            className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                          >
                            {connectors
                              .filter((c) => c.actions.length > 0)
                              .map((c) => (
                                <option key={c.id} value={c.id}>
                                  {pickLabel(c.name, uiLang)}
                                </option>
                              ))}
                          </select>

                          <select
                            value={step.actionId}
                            onChange={(e) => {
                              const nextAct = stepConn?.actions.find((a) => a.id === e.target.value);
                              updateActionStep(idx, {
                                actionId: e.target.value,
                                name: nextAct ? pickLabel(nextAct.label, uiLang) : step.name,
                                requireApproval: Boolean(nextAct?.risky),
                              });
                            }}
                            className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                          >
                            {(stepConn?.actions || []).map((a) => (
                              <option key={a.id} value={a.id}>
                                {pickLabel(a.label, uiLang)} {a.risky ? '⚠' : ''}
                              </option>
                            ))}
                          </select>
                        </div>

                        {stepAct && stepAct.inputFields.length > 0 && (
                          <div className="mt-2.5 grid grid-cols-1 gap-2 sm:grid-cols-2">
                            {stepAct.inputFields.map((field) => {
                              const rawVal = step.inputTemplate?.[field.key];
                              const strVal =
                                typeof rawVal === 'object' && rawVal !== null
                                  ? JSON.stringify(rawVal)
                                  : String(rawVal ?? field.defaultValue ?? '');
                              return (
                                <div key={field.key}>
                                  <label className="mb-0.5 block text-[11px] font-medium text-slate-600 dark:text-slate-300">
                                    {pickLabel(field.label, uiLang)}
                                    {field.required ? ' *' : ''}
                                  </label>
                                  {field.type === 'select' && field.options ? (
                                    <select
                                      value={strVal}
                                      onChange={(e) =>
                                        updateActionStep(idx, {
                                          inputTemplate: { ...step.inputTemplate, [field.key]: e.target.value },
                                        })
                                      }
                                      className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                                    >
                                      {field.options.map((o) => (
                                        <option key={o.value} value={o.value}>
                                          {o.label}
                                        </option>
                                      ))}
                                    </select>
                                  ) : field.type === 'boolean' ? (
                                    <label className="inline-flex items-center gap-2 py-1 text-xs text-slate-700 dark:text-slate-300">
                                      <input
                                        type="checkbox"
                                        checked={rawVal === true || rawVal === 'true'}
                                        onChange={(e) =>
                                          updateActionStep(idx, {
                                            inputTemplate: { ...step.inputTemplate, [field.key]: e.target.checked },
                                          })
                                        }
                                      />
                                      {field.key}
                                    </label>
                                  ) : (
                                    <input
                                      value={strVal}
                                      placeholder={field.placeholder}
                                      onFocus={() => {
                                        lastFocusedActionField.current = { actionIdx: idx, fieldKey: field.key };
                                      }}
                                      onChange={(e) =>
                                        updateActionStep(idx, {
                                          inputTemplate: { ...step.inputTemplate, [field.key]: e.target.value },
                                        })
                                      }
                                      className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                                    />
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}

                        <div className="mt-2.5 flex items-center justify-between border-t border-slate-200/80 pt-2 dark:border-slate-800">
                          <label className="inline-flex items-center gap-1.5 text-xs text-amber-700 dark:text-amber-300">
                            <input
                              type="checkbox"
                              checked={Boolean(step.requireApproval)}
                              onChange={(e) => updateActionStep(idx, { requireApproval: e.target.checked })}
                            />
                            <ShieldAlert className="h-3.5 w-3.5" />
                            {t.requireApproval}
                          </label>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* STEP 4: RELIABILITY SETTINGS */}
            <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-[#121620]">
              <h3 className="mb-3 text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-400">
                {t.step4Reliability}
              </h3>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
                {[
                  { key: 'maxRetries', label: t.maxRetries, min: 0, max: 5 },
                  { key: 'retryBackoffMs', label: t.backoffMs, min: 100, max: 60000 },
                  { key: 'stepTimeoutMs', label: t.timeoutMs, min: 1000, max: 60000 },
                  { key: 'rateLimitRpm', label: t.rateLimitRpm, min: 1, max: 600 },
                  { key: 'dedupeWindowSec', label: t.dedupeSec, min: 0, max: 3600 },
                ].map((f) => (
                  <div key={f.key}>
                    <label className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-300">
                      {f.label}
                    </label>
                    <input
                      type="number"
                      min={f.min}
                      max={f.max}
                      value={(definition.reliability as unknown as Record<string, number>)[f.key]}
                      onChange={(e) =>
                        setDefinition((prev) => ({
                          ...prev,
                          reliability: { ...prev.reliability, [f.key]: Number(e.target.value) || 0 },
                        }))
                      }
                      className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                    />
                  </div>
                ))}
              </div>
              <label className="mt-3 inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={definition.reliability.notifyOnFailure}
                  onChange={(e) =>
                    setDefinition((prev) => ({
                      ...prev,
                      reliability: { ...prev.reliability, notifyOnFailure: e.target.checked },
                    }))
                  }
                />
                {t.notifyFailure}
              </label>
            </div>
          </div>
        </div>
      )}

      {/* ============================================================
          TAB 2: PLUGGABLE APP CONNECTORS & GOOGLE SIGN-IN
         ============================================================ */}
      {subTab === 'connectors' && (
        <div className="space-y-4">
          {/* Official Google Workspace Sign-In Card */}
          <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#121620]">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">{t.connectGoogleTitle}</h3>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{t.connectGoogleDesc}</p>
                {!googleNeedsAuth && (
                  <p className="mt-2 inline-flex items-center gap-1.5 text-xs font-medium text-emerald-600 dark:text-emerald-400">
                    <CheckCircle2 className="h-4 w-4" />
                    {t.googleConnectedAs} {googleEmail || 'Google Account'}
                  </p>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {googleNeedsAuth ? (
                  <button
                    type="button"
                    onClick={() => void handleGoogleSignIn()}
                    disabled={googleSigningIn}
                    className="gsi-material-button"
                  >
                    <div className="gsi-material-button-content-wrapper">
                      <div className="gsi-material-button-icon">
                        <svg viewBox="0 0 48 48" style={{ display: 'block' }}>
                          <path
                            fill="#EA4335"
                            d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
                          />
                          <path
                            fill="#4285F4"
                            d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
                          />
                          <path
                            fill="#FBBC05"
                            d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
                          />
                          <path
                            fill="#34A853"
                            d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
                          />
                        </svg>
                      </div>
                      <span>{googleSigningIn ? 'Signing in…' : 'Sign in with Google'}</span>
                    </div>
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => void handleQuickSheetsListTest()}
                      className="rounded-lg border border-violet-300 bg-violet-50 px-3 py-1.5 text-xs font-medium text-violet-700 hover:bg-violet-100 dark:border-violet-500/40 dark:bg-violet-950/40 dark:text-violet-300"
                    >
                      {t.runWorkspaceTest}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleGoogleSignOut()}
                      className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300"
                    >
                      {t.googleDisconnect}
                    </button>
                  </>
                )}
              </div>
            </div>

            {workspaceTestOutput && (
              <pre className="mt-3 max-h-48 overflow-auto rounded-lg border border-slate-200 bg-slate-50 p-3 font-mono text-[11px] text-slate-700 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300">
                {workspaceTestOutput}
              </pre>
            )}
          </div>

          {/* All Registered Connectors Grid */}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {connectors.map((c) => {
              const draft = credDrafts[c.id] || {};
              return (
                <div
                  key={c.id}
                  className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-[#121620]"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h4 className="text-sm font-bold text-slate-900 dark:text-white">{pickLabel(c.name, uiLang)}</h4>
                      <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                        {pickLabel(c.description, uiLang)}
                      </p>
                    </div>
                    <span
                      className={`rounded px-2 py-0.5 text-[10px] font-semibold ${
                        c.connection?.status === 'connected' || (c.authType === 'google_oauth' && !googleNeedsAuth) || c.authType === 'none'
                          ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                          : 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400'
                      }`}
                    >
                      {c.authType === 'none'
                        ? 'Ready'
                        : c.connection?.status === 'connected' || (c.authType === 'google_oauth' && !googleNeedsAuth)
                          ? 'Connected'
                          : 'Not connected'}
                    </span>
                  </div>

                  <div className="mt-3 flex flex-wrap gap-3 text-[11px] text-slate-500 dark:text-slate-400">
                    <span>Triggers: {c.triggers.length}</span>
                    <span>Actions: {c.actions.length}</span>
                  </div>

                  {c.credentialFields.length > 0 && (
                    <div className="mt-3 space-y-2 border-t border-slate-100 pt-3 dark:border-slate-800">
                      {c.credentialFields.map((field) => (
                        <div key={field.key}>
                          <label className="mb-0.5 block text-[11px] font-medium text-slate-600 dark:text-slate-300">
                            {pickLabel(field.label, uiLang)}
                          </label>
                          <input
                            type={field.key.toLowerCase().includes('token') || field.key.toLowerCase().includes('key') ? 'password' : 'text'}
                            value={draft[field.key] || ''}
                            placeholder={field.placeholder || (c.connection?.has_credentials ? '•••••••• (saved encrypted)' : '')}
                            onChange={(e) =>
                              setCredDrafts((prev) => ({
                                ...prev,
                                [c.id]: { ...prev[c.id], [field.key]: e.target.value },
                              }))
                            }
                            className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                          />
                        </div>
                      ))}
                      <div className="flex flex-wrap gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => void handleSaveConnectorCreds(c.id)}
                          disabled={connectingId === c.id}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-violet-500 disabled:opacity-40"
                        >
                          <KeyRound className="h-3.5 w-3.5" />
                          {t.saveCreds}
                        </button>
                        {c.connection?.has_credentials && (
                          <button
                            type="button"
                            onClick={() => void handleDisconnectConnector(c.id)}
                            className="rounded-lg border border-rose-200 px-3 py-1.5 text-xs font-medium text-rose-600 hover:bg-rose-50 dark:border-rose-900/50 dark:text-rose-400"
                          >
                            {t.disconnect}
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* ============================================================
          TAB 3: RUN HISTORY, LOGS & HUMAN APPROVALS
         ============================================================ */}
      {subTab === 'runs' && (
        <div className="space-y-4">
          {/* Pending Human Approvals */}
          <div className="rounded-2xl border border-amber-300 bg-amber-50/40 p-4 dark:border-amber-500/30 dark:bg-amber-950/20">
            <div className="mb-2 flex items-center gap-2">
              <ShieldAlert className="h-4 w-4 text-amber-500" />
              <h3 className="text-xs font-bold uppercase tracking-wider text-amber-700 dark:text-amber-300">
                {t.pendingApprovals} ({pendingApprovals.length})
              </h3>
            </div>
            {pendingApprovals.length === 0 ? (
              <p className="text-xs text-slate-600 dark:text-slate-400">{t.noPendingApprovals}</p>
            ) : (
              <div className="space-y-2">
                {pendingApprovals.map((run) => (
                  <div
                    key={run.id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-white p-3 dark:border-amber-500/30 dark:bg-[#121620]"
                  >
                    <div>
                      <div className="text-xs font-bold text-slate-900 dark:text-white">
                        {run.workflow_name || run.workflow_id} · {run.pending_approval?.stepName}
                      </div>
                      <div className="mt-0.5 text-[11px] text-amber-700 dark:text-amber-300">
                        {run.pending_approval?.reason}
                      </div>
                      <div className="mt-0.5 font-mono text-[11px] text-slate-500">
                        {run.pending_approval?.affectedSummary}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          run.pending_approval &&
                          setApprovalModal({
                            runId: run.id,
                            workflowName: run.workflow_name,
                            pending: run.pending_approval,
                          })
                        }
                        className="rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400"
                      >
                        {t.reviewApprove}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleRejectRun(run.id)}
                        className="rounded-lg border border-rose-300 px-3 py-1.5 text-xs font-medium text-rose-600 hover:bg-rose-50 dark:border-rose-800 dark:text-rose-400"
                      >
                        {t.reject}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Runs & Detailed Step Logs */}
          <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-[#121620]">
            <div className="mb-3 flex items-center justify-between">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-400">
                {t.runHistory} {activeWorkflow ? `· ${activeWorkflow.name}` : ''}
              </h3>
              {selectedId && (
                <button
                  type="button"
                  onClick={() => void loadRunsForWorkflow(selectedId)}
                  className="text-xs font-medium text-violet-600 hover:underline dark:text-violet-400"
                >
                  Refresh
                </button>
              )}
            </div>

            {runs.length === 0 ? (
              <p className="py-4 text-center text-xs text-slate-500 dark:text-slate-400">{t.noRuns}</p>
            ) : (
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
                <div className="space-y-2 lg:col-span-5">
                  {runs.map((r) => (
                    <button
                      key={r.id}
                      type="button"
                      onClick={async () => {
                        setSelectedRunId(r.id);
                        const logsRes = await apiFetch<{ steps: WorkflowStepLogItem[] }>(
                          `/api/workflow-runs/${encodeURIComponent(r.id)}/logs`
                        );
                        setSelectedRunSteps(logsRes.steps || []);
                      }}
                      className={`w-full rounded-xl border p-3 text-left ${
                        selectedRunId === r.id
                          ? 'border-violet-500 bg-violet-50/50 dark:border-violet-500/60 dark:bg-violet-950/30'
                          : 'border-slate-200 dark:border-slate-800'
                      }`}
                    >
                      <div className="flex items-center justify-between font-mono text-[11px]">
                        <span
                          className={`font-bold ${
                            r.status === 'completed'
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : r.status === 'waiting_approval'
                                ? 'text-amber-600 dark:text-amber-400'
                                : 'text-rose-600 dark:text-rose-400'
                          }`}
                        >
                          {r.status.toUpperCase()}
                        </span>
                        <span className="text-slate-400 tabular-nums">{r.latency_ms}ms</span>
                      </div>
                      <div className="mt-1 flex items-center justify-between text-[11px] text-slate-500">
                        <span>
                          {r.trigger_type} · attempt {r.attempt}/{r.max_attempts}
                        </span>
                        <span>{new Date(r.created_at).toLocaleTimeString()}</span>
                      </div>
                      {r.error && <div className="mt-1 truncate text-[11px] text-rose-500">{r.error}</div>}
                    </button>
                  ))}
                </div>

                <div className="space-y-2.5 lg:col-span-7">
                  {selectedRunSteps.map((s) => (
                    <div
                      key={s.id}
                      className="rounded-xl border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-900"
                    >
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-semibold text-slate-900 dark:text-white">
                          [{s.step_type.toUpperCase()}] {s.step_name}
                        </span>
                        <span className="font-mono text-[11px] text-slate-500">
                          {s.status} · {s.latency_ms}ms
                        </span>
                      </div>
                      {s.error && <div className="mt-1 text-xs text-rose-500">{s.error}</div>}
                      <details className="mt-2 text-[11px] text-slate-600 dark:text-slate-300">
                        <summary className="cursor-pointer font-medium">Input / Output JSON</summary>
                        <div className="mt-1.5 space-y-1.5">
                          <pre className="max-h-36 overflow-auto rounded bg-white p-2 font-mono text-[10px] dark:bg-slate-950">
                            IN: {s.input_json}
                          </pre>
                          <pre className="max-h-44 overflow-auto rounded bg-white p-2 font-mono text-[10px] dark:bg-slate-950">
                            OUT: {s.output_json}
                          </pre>
                        </div>
                      </details>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ============================================================
          CUSTOM CONFIRMATION MODAL FOR PROTECTED / RISKY ACTIONS
         ============================================================ */}
      {approvalModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs">
          <div className="w-full max-w-lg rounded-2xl border border-amber-500/40 bg-white p-5 shadow-2xl dark:border-amber-500/30 dark:bg-[#131722]">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-amber-500/15 text-amber-500">
                  <ShieldCheck className="h-5 w-5" />
                </div>
                <div>
                  <h4 className="text-sm font-bold text-slate-900 dark:text-white">{t.confirmActionTitle}</h4>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {approvalModal.workflowName || 'Workflow'} · {approvalModal.pending.stepName}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setApprovalModal(null)}
                className="rounded-lg p-1 text-slate-400 hover:text-slate-700 dark:hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-2.5 text-xs">
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-amber-900 dark:border-amber-500/30 dark:bg-amber-950/30 dark:text-amber-200">
                <div className="font-semibold">{approvalModal.pending.reason}</div>
                <div className="mt-1 font-mono text-[11px]">{approvalModal.pending.affectedSummary}</div>
              </div>
              <div>
                <div className="mb-1 font-medium text-slate-600 dark:text-slate-300">Resolved Parameters:</div>
                <pre className="max-h-40 overflow-auto rounded-lg border border-slate-200 bg-slate-50 p-2.5 font-mono text-[11px] text-slate-800 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-200">
                  {JSON.stringify(approvalModal.pending.resolvedInput, null, 2)}
                </pre>
              </div>
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => void handleRejectRun(approvalModal.runId)}
                disabled={approvingId === approvalModal.runId}
                className="rounded-lg border border-rose-300 px-3.5 py-2 text-xs font-medium text-rose-600 hover:bg-rose-50 dark:border-rose-800 dark:text-rose-400"
              >
                {t.reject}
              </button>
              <button
                type="button"
                onClick={() => void handleApproveRun(approvalModal.runId)}
                disabled={approvingId === approvalModal.runId}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-40"
              >
                <Check className="h-3.5 w-3.5" />
                {t.confirmProceed}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {deleteConfirmWf && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl dark:border-slate-800 dark:bg-[#131722]">
            <div className="flex items-center gap-2.5 text-rose-600 dark:text-rose-400">
              <AlertTriangle className="h-5 w-5" />
              <h4 className="text-sm font-bold">{t.confirmDeleteTitle}</h4>
            </div>
            <p className="mt-2 text-xs text-slate-600 dark:text-slate-300">
              Are you sure you want to delete &ldquo;{deleteConfirmWf.name}&rdquo; and its run history? This cannot be undone.
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteConfirmWf(null)}
                className="rounded-lg border border-slate-200 px-3.5 py-1.5 text-xs font-medium text-slate-700 dark:border-slate-700 dark:text-slate-300"
              >
                {t.cancel}
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmDelete()}
                className="rounded-lg bg-rose-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-rose-500"
              >
                Delete
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Import Workflow JSON Modal */}
      {showImportModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs">
          <div className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl dark:border-slate-800 dark:bg-[#131722]">
            <div className="mb-3 flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white">
                <FileJson className="h-4 w-4 text-violet-500" />
                {t.importJson}
              </div>
              <button
                type="button"
                onClick={() => setShowImportModal(false)}
                className="text-slate-400 hover:text-slate-700 dark:hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <textarea
              rows={10}
              value={importJsonText}
              onChange={(e) => setImportJsonText(e.target.value)}
              placeholder='{"name":"...", "definition": {...}}'
              className="w-full rounded-xl border border-slate-200 bg-slate-50 p-3 font-mono text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
            />
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowImportModal(false)}
                className="rounded-lg border border-slate-200 px-3.5 py-1.5 text-xs font-medium text-slate-700 dark:border-slate-700 dark:text-slate-300"
              >
                {t.cancel}
              </button>
              <button
                type="button"
                onClick={() => void handleImportSubmit()}
                className="rounded-lg bg-violet-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-violet-500"
              >
                {t.importJson}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
