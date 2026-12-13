import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Bell,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  ExternalLink,
  FileText,
  FolderOpen,
  Globe,
  Languages,
  Loader2,
  Pencil,
  Plus,
  Search,
  Send,
  Share2,
  Sparkles,
  Square,
  Trash2,
  Volume2,
  X,
} from 'lucide-react';
import { TRANSLATE_LANGUAGES } from '../i18n';
import { apiFetch, getAuthHeaders, setInMemoryAuthToken } from '../utils/api';
import { buildResearchMarkdownDocument, exportResearchAsMarkdown, exportResearchAsPdf } from '../utils/exportResearch';
import type {
  AssetItem,
  FolderItem,
  ProviderItem,
  ResearchPlan,
  ResearchReportRun,
  ResearchSourceItem,
  ResearchStage,
  ResearchSubQuestion,
  UserSettings,
} from '../types';
import { MarkdownView } from './MarkdownView';

const RESEARCH_STAGES: Array<{ id: ResearchStage; label: string; bnLabel: string }> = [
  { id: 'planning', label: 'Planning', bnLabel: 'পরিকল্পনা' },
  { id: 'searching', label: 'Searching', bnLabel: 'সার্চ' },
  { id: 'reading', label: 'Reading', bnLabel: 'রিডিং' },
  { id: 'analyzing', label: 'Analyzing', bnLabel: 'বিশ্লেষণ' },
  { id: 'writing', label: 'Writing', bnLabel: 'রিপোর্ট লেখা' },
];

function getStageOrder(stage: ResearchStage): number {
  const idx = RESEARCH_STAGES.findIndex((s) => s.id === stage);
  if (idx >= 0) return idx;
  if (stage === 'completed') return RESEARCH_STAGES.length;
  return 0;
}

function formatDuration(ms: number): string {
  const sec = Math.max(0, ms) / 1000;
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const mins = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  return `${mins}m ${rem}s`;
}

/* ============================================================
   RESEARCH WORKSPACE
   ============================================================ */
export const ResearchWorkspace: React.FC<{
  selectedProviderId: string;
  language: string;
  folders: FolderItem[];
  settings: UserSettings;
  initialRunId?: string | null;
  syncNonce?: number;
  onClearInitialRunId?: () => void;
  onRefreshData: () => void;
  onRefreshStats: () => void;
  onOpenConversation?: (id: string) => void;
  onToast: (msg: string, type?: 'ok' | 'err') => void;
}> = ({
  selectedProviderId,
  language,
  folders,
  settings,
  initialRunId,
  syncNonce,
  onClearInitialRunId,
  onRefreshData,
  onRefreshStats,
  onOpenConversation,
  onToast,
}) => {
  const [query, setQuery] = useState('');
  const [targetLang, setTargetLang] = useState(language === 'bn' ? 'bn' : 'auto');
  const [planning, setPlanning] = useState(false);
  const [plan, setPlan] = useState<ResearchPlan | null>(null);
  const [editableSubs, setEditableSubs] = useState<ResearchSubQuestion[]>([]);
  const [editingPlan, setEditingPlan] = useState(false);

  const [activeRun, setActiveRun] = useState<ResearchReportRun | null>(null);
  const [stageMessage, setStageMessage] = useState('');
  const [recentRuns, setRecentRuns] = useState<ResearchReportRun[]>([]);
  const [loadingRuns, setLoadingRuns] = useState(false);
  const [error, setError] = useState('');

  const [showFindingsDetail, setShowFindingsDetail] = useState(false);
  const [selectedFolderId, setSelectedFolderId] = useState('');
  const [savingFolder, setSavingFolder] = useState(false);
  const [copied, setCopied] = useState(false);

  const [followUpInput, setFollowUpInput] = useState('');
  const [askingFollowUp, setAskingFollowUp] = useState(false);

  const streamAbortRef = useRef<AbortController | null>(null);
  const activeRunIdRef = useRef<string | null>(null);
  activeRunIdRef.current = activeRun?.id ?? null;

  const isBn = useMemo(() => {
    const lang = activeRun?.language || targetLang || language;
    return lang === 'bn' || /[\u0980-\u09FF]/.test(query);
  }, [activeRun?.language, targetLang, language, query]);

  const loadRuns = useCallback(async () => {
    setLoadingRuns(true);
    try {
      const data = await apiFetch<{ runs: ResearchReportRun[] }>('/api/research/runs?limit=20');
      setRecentRuns(data.runs || []);
    } catch {
      // ignore transient history error
    } finally {
      setLoadingRuns(false);
    }
  }, []);

  const connectRunStream = useCallback(
    async (runId: string) => {
      streamAbortRef.current?.abort();
      const controller = new AbortController();
      streamAbortRef.current = controller;

      try {
        const res = await fetch(`/api/research/runs/${encodeURIComponent(runId)}/stream`, {
          method: 'GET',
          credentials: 'include',
          headers: {
            ...getAuthHeaders(),
          },
          signal: controller.signal,
        });
        if (!res.ok) {
          if (res.status === 401) setInMemoryAuthToken('');
          throw new Error(`Stream failed (HTTP ${res.status})`);
        }
        if (!res.body) return;

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        const handleEvent = (ev: Record<string, unknown>) => {
          const type = String(ev.type || '');
          if (type === 'snapshot' && ev.run) {
            const snap = ev.run as ResearchReportRun;
            setActiveRun(snap);
            if (snap.folder_id) setSelectedFolderId(snap.folder_id);
            return;
          }
          if (type === 'stage') {
            const stage = ev.stage as ResearchStage;
            setStageMessage(String(ev.message || ''));
            setActiveRun((prev) =>
              prev
                ? {
                    ...prev,
                    stage,
                    elapsedMs: Number(ev.elapsedMs ?? prev.elapsedMs),
                    estimatedCostUsd: Number(ev.estimatedCostUsd ?? prev.estimatedCostUsd),
                  }
                : prev
            );
            return;
          }
          if (type === 'plan' && Array.isArray(ev.subQuestions)) {
            setActiveRun((prev) =>
              prev ? { ...prev, subQuestions: ev.subQuestions as ResearchSubQuestion[] } : prev
            );
            return;
          }
          if (type === 'source_found' && ev.source) {
            const src = ev.source as ResearchSourceItem;
            setActiveRun((prev) => {
              if (!prev) return prev;
              if (prev.sources.some((s) => s.id === src.id || s.url === src.url)) return prev;
              return { ...prev, sources: [...prev.sources, src] };
            });
            return;
          }
          if (type === 'source_update' && ev.source) {
            const src = ev.source as ResearchSourceItem;
            setActiveRun((prev) => {
              if (!prev) return prev;
              const exists = prev.sources.some((s) => s.id === src.id);
              return {
                ...prev,
                sources: exists
                  ? prev.sources.map((s) => (s.id === src.id ? src : s))
                  : [...prev.sources, src],
              };
            });
            return;
          }
          if (type === 'findings' && Array.isArray(ev.findings)) {
            setActiveRun((prev) =>
              prev ? { ...prev, findings: ev.findings as ResearchReportRun['findings'] } : prev
            );
            return;
          }
          if (type === 'report_delta' && typeof ev.text === 'string') {
            setActiveRun((prev) =>
              prev ? { ...prev, reportMarkdown: (prev.reportMarkdown || '') + ev.text } : prev
            );
            return;
          }
          if ((type === 'done' || type === 'stopped' || type === 'error') && ev.run) {
            const finalRun = ev.run as ResearchReportRun;
            setActiveRun(finalRun);
            if (finalRun.folder_id) setSelectedFolderId(finalRun.folder_id);
            setRecentRuns((prev) => [finalRun, ...prev.filter((r) => r.id !== finalRun.id)].slice(0, 20));
            onRefreshStats();
            if (type === 'error' && ev.error) {
              setError(String(ev.error));
            }
          }
        };

        const flushFrame = (frame: string) => {
          const lines = frame.split('\n').filter((l) => l.startsWith('data:'));
          for (const line of lines) {
            const payload = line.slice(5).trim();
            if (!payload) continue;
            try {
              handleEvent(JSON.parse(payload) as Record<string, unknown>);
            } catch {
              // ignore malformed SSE chunk
            }
          }
        };

        while (true) {
          const { value, done } = await reader.read();
          if (done) {
            buffer += decoder.decode();
            if (buffer.trim()) flushFrame(buffer.replace(/\r\n/g, '\n'));
            break;
          }
          buffer = (buffer + decoder.decode(value, { stream: true })).replace(/\r\n/g, '\n');
          let idx: number;
          while ((idx = buffer.indexOf('\n\n')) !== -1) {
            const frame = buffer.slice(0, idx);
            buffer = buffer.slice(idx + 2);
            flushFrame(frame);
          }
        }
      } catch (err) {
        if ((err as Error)?.name !== 'AbortError') {
          try {
            const fresh = await apiFetch<{ run: ResearchReportRun }>(`/api/research/runs/${encodeURIComponent(runId)}`);
            setActiveRun(fresh.run);
          } catch {
            // ignore
          }
        }
      }
    },
    [onRefreshStats]
  );

  useEffect(() => {
    void loadRuns();
    return () => {
      streamAbortRef.current?.abort();
    };
  }, [loadRuns]);

  useEffect(() => {
    if (!initialRunId) return;
    apiFetch<{ run: ResearchReportRun }>(`/api/research/runs/${encodeURIComponent(initialRunId)}`)
      .then((res) => {
        setActiveRun(res.run);
        setPlan(null);
        setSelectedFolderId(res.run.folder_id || '');
        if (res.run.status === 'running') {
          void connectRunStream(res.run.id);
        }
      })
      .catch(() => {})
      .finally(() => {
        onClearInitialRunId?.();
      });
  }, [initialRunId, connectRunStream, onClearInitialRunId]);

  useEffect(() => {
    if (!syncNonce) return;
    void loadRuns();
    if (activeRunIdRef.current && activeRun?.status === 'running') {
      apiFetch<{ run: ResearchReportRun }>(`/api/research/runs/${encodeURIComponent(activeRunIdRef.current)}`)
        .then((res) => setActiveRun(res.run))
        .catch(() => {});
    }
  }, [syncNonce, loadRuns, activeRun?.status]);

  const handleCreatePlan = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!query.trim()) return;
    setPlanning(true);
    setError('');
    setPlan(null);
    setActiveRun(null);
    setStageMessage('');
    try {
      const data = await apiFetch<{ plan: ResearchPlan }>('/api/research/plan', {
        method: 'POST',
        body: JSON.stringify({
          query: query.trim(),
          language: targetLang,
          providerId: selectedProviderId,
        }),
      });
      setPlan(data.plan);
      setEditableSubs(data.plan.subQuestions);
      setEditingPlan(false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not build research plan.';
      setError(msg);
      onToast(msg, 'err');
    } finally {
      setPlanning(false);
    }
  };

  const handleStartResearch = async (overrideSubQuestions?: ResearchSubQuestion[]) => {
    const cleanQuery = (plan?.query || query).trim();
    if (!cleanQuery) return;
    const subQuestions = (overrideSubQuestions ?? editableSubs)
      .map((s, idx) => ({ id: s.id || `sq_${idx + 1}`, question: s.question.trim(), angle: s.angle }))
      .filter((s) => s.question.length > 0)
      .slice(0, 8);

    setError('');
    setStageMessage(isBn ? 'গবেষণা শুরু হচ্ছে…' : 'Starting research…');
    try {
      const res = await apiFetch<{ run: ResearchReportRun }>('/api/research/runs', {
        method: 'POST',
        body: JSON.stringify({
          query: cleanQuery,
          language: plan?.language || targetLang,
          subQuestions: subQuestions.length ? subQuestions : undefined,
          providerId: selectedProviderId,
        }),
      });
      setPlan(null);
      setEditingPlan(false);
      setActiveRun(res.run);
      setSelectedFolderId(res.run.folder_id || '');
      setRecentRuns((prev) => [res.run, ...prev.filter((r) => r.id !== res.run.id)].slice(0, 20));
      void connectRunStream(res.run.id);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Research failed to start.';
      setError(msg);
      onToast(msg, 'err');
    }
  };

  const handleStopRun = async () => {
    if (!activeRun) return;
    try {
      const res = await apiFetch<{ run: ResearchReportRun }>(
        `/api/research/runs/${encodeURIComponent(activeRun.id)}/stop`,
        { method: 'POST' }
      );
      setActiveRun(res.run);
      setRecentRuns((prev) => [res.run, ...prev.filter((r) => r.id !== res.run.id)].slice(0, 20));
      onToast(isBn ? 'গবেষণা থামানো হয়েছে।' : 'Research stopped.');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not stop research.', 'err');
    }
  };

  const handleMoveToBackground = async () => {
    if (!activeRun) return;
    try {
      const res = await apiFetch<{ run: ResearchReportRun }>(
        `/api/research/runs/${encodeURIComponent(activeRun.id)}/background`,
        {
          method: 'PATCH',
          body: JSON.stringify({ background: true }),
        }
      );
      setActiveRun(res.run);
      setRecentRuns((prev) => [res.run, ...prev.filter((r) => r.id !== res.run.id)].slice(0, 20));
      onToast(
        isBn
          ? 'ব্যাকগ্রাউন্ডে চলছে — রিপোর্ট তৈরি হলে নোটিফিকেশন পাবেন।'
          : 'Running in background — you will receive a notification when ready.'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not switch to background mode.', 'err');
    }
  };

  const handleOpenRun = async (run: ResearchReportRun) => {
    setPlan(null);
    setError('');
    setQuery(run.query);
    setActiveRun(run);
    setSelectedFolderId(run.folder_id || '');
    if (run.status === 'running') {
      void connectRunStream(run.id);
    } else {
      try {
        const fresh = await apiFetch<{ run: ResearchReportRun }>(`/api/research/runs/${encodeURIComponent(run.id)}`);
        setActiveRun(fresh.run);
        setSelectedFolderId(fresh.run.folder_id || '');
      } catch {
        // keep cached run
      }
    }
  };

  const handleCopyReport = () => {
    if (!activeRun) return;
    const text = buildResearchMarkdownDocument(activeRun);
    navigator.clipboard?.writeText(text).catch(() => {});
    setCopied(true);
    onToast(isBn ? 'রিপোর্ট কপি করা হয়েছে' : 'Copied research report');
    setTimeout(() => setCopied(false), 1600);
  };

  const handleShareReport = async () => {
    if (!activeRun) return;
    const text = buildResearchMarkdownDocument(activeRun);
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: activeRun.query,
          text: text.slice(0, 6000),
        });
        return;
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') return;
      }
    }
    navigator.clipboard?.writeText(text).catch(() => {});
    onToast(isBn ? 'শেয়ার করার জন্য রিপোর্ট ক্লিপবোর্ডে কপি করা হয়েছে' : 'Report copied to clipboard for sharing.');
  };

  const handleSaveToFolder = async (folderId: string) => {
    if (!activeRun) return;
    setSelectedFolderId(folderId);
    setSavingFolder(true);
    try {
      const res = await apiFetch<{ run: ResearchReportRun; conversationId: string }>(
        `/api/research/runs/${encodeURIComponent(activeRun.id)}/folder`,
        {
          method: 'PATCH',
          body: JSON.stringify({ folderId: folderId || null }),
        }
      );
      setActiveRun(res.run);
      setRecentRuns((prev) => [res.run, ...prev.filter((r) => r.id !== res.run.id)].slice(0, 20));
      onRefreshData();
      onToast(
        folderId
          ? isBn
            ? 'রিপোর্ট প্রজেক্ট ফোল্ডারে সেভ হয়েছে।'
            : 'Saved report to project folder.'
          : isBn
            ? 'রিসেন্ট চ্যাটে সংরক্ষিত হয়েছে।'
            : 'Saved report to workspace conversations.'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not save to folder.', 'err');
    } finally {
      setSavingFolder(false);
    }
  };

  const handleAskFollowUp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeRun || !followUpInput.trim() || askingFollowUp) return;
    const q = followUpInput.trim();
    setAskingFollowUp(true);
    try {
      const res = await apiFetch<{ run: ResearchReportRun }>(
        `/api/research/runs/${encodeURIComponent(activeRun.id)}/follow-up`,
        {
          method: 'POST',
          body: JSON.stringify({ question: q, providerId: selectedProviderId }),
        }
      );
      setActiveRun(res.run);
      setFollowUpInput('');
      onRefreshStats();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Follow-up failed.', 'err');
    } finally {
      setAskingFollowUp(false);
    }
  };

  const currentStageIdx = activeRun ? getStageOrder(activeRun.stage) : 0;

  return (
    <div className="h-full overflow-y-auto px-4 py-5 sm:px-6 sm:py-6">
      <div className="mx-auto max-w-5xl space-y-5">
        {/* Header */}
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="font-display text-2xl font-bold text-slate-900 dark:text-white">
              Deep Research
            </h2>
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
              Plans sub-questions, searches live web sources, reads HTML & PDFs, cross-checks claims, and writes a cited report.
            </p>
          </div>
          <div className="font-mono text-xs text-slate-500 tabular-nums dark:text-slate-400">
            Limit {settings.researchTimeoutSec || 120}s · {settings.researchMaxSources || 12} sources · $
            {Number(settings.researchMaxCostUsd ?? 0.5).toFixed(2)} cap
          </div>
        </div>

        {/* Query Form */}
        <form
          onSubmit={handleCreatePlan}
          className="space-y-3 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#121620]"
        >
          <textarea
            rows={2}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Ask a complex question in বাংলা or English — e.g. বাংলাদেশের নবায়নযোগ্য জ্বালানি লক্ষ্যমাত্রা ২০২৫–২০৩০ বা Solid-state battery timeline..."
            className="w-full resize-y rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm text-slate-900 outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
          />
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <select
                value={targetLang}
                onChange={(e) => setTargetLang(e.target.value)}
                aria-label="Report language"
                className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
              >
                <option value="auto">Auto (Match Query Language)</option>
                {TRANSLATE_LANGUAGES.filter((l) => l.code !== 'auto').map((l) => (
                  <option key={l.code} value={l.code}>
                    {l.label}
                  </option>
                ))}
              </select>

              <button
                type="submit"
                disabled={planning || activeRun?.status === 'running' || !query.trim()}
                className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-40 whitespace-nowrap shrink-0"
              >
                {planning ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />}
                {planning ? 'Planning…' : 'Create Research Plan'}
              </button>
            </div>

            {activeRun && activeRun.status !== 'running' && (
              <button
                type="button"
                onClick={() => {
                  setActiveRun(null);
                  setPlan(null);
                  setError('');
                }}
                className="text-xs font-medium text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200 whitespace-nowrap"
              >
                New Research
              </button>
            )}
          </div>
        </form>

        {error && (
          <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/30 dark:text-rose-300">
            {error}
          </div>
        )}

        {/* Editable Plan Review Card */}
        {plan && (
          <div className="space-y-4 rounded-2xl border border-indigo-200 bg-white p-5 dark:border-indigo-500/30 dark:bg-[#121620]">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                  {isBn ? 'গবেষণার পরিকল্পনা (সাব-প্রশ্ন)' : 'Research Plan'}
                </h3>
                <div className="mt-0.5 font-mono text-xs text-slate-500 tabular-nums dark:text-slate-400">
                  {editableSubs.length} sub-questions · up to {plan.maxSources} sources · ~${plan.estimatedCostUsd.toFixed(2)} est.
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setEditingPlan((v) => !v)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
                >
                  <Pencil className="h-3.5 w-3.5" />
                  {editingPlan ? 'Done Editing' : 'Edit'}
                </button>
                <button
                  type="button"
                  onClick={() => handleStartResearch()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 whitespace-nowrap shrink-0"
                >
                  <span>Start Research</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            <ol className="space-y-2">
              {editableSubs.map((sub, idx) => (
                <li
                  key={sub.id || idx}
                  className="flex items-start gap-2.5 rounded-xl border border-slate-200/80 bg-slate-50/70 px-3 py-2.5 dark:border-slate-800 dark:bg-slate-900/50"
                >
                  <span className="mt-0.5 font-mono text-xs font-semibold text-indigo-600 tabular-nums dark:text-indigo-400">
                    {idx + 1}.
                  </span>
                  {editingPlan ? (
                    <div className="flex flex-1 items-center gap-2">
                      <input
                        type="text"
                        value={sub.question}
                        onChange={(e) => {
                          const val = e.target.value;
                          setEditableSubs((prev) =>
                            prev.map((item, i) => (i === idx ? { ...item, question: val } : item))
                          );
                        }}
                        className="flex-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                      />
                      {editableSubs.length > 1 && (
                        <button
                          type="button"
                          onClick={() => setEditableSubs((prev) => prev.filter((_, i) => i !== idx))}
                          aria-label="Remove sub-question"
                          className="rounded-md p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/40"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  ) : (
                    <div className="min-w-0 flex-1 text-sm text-slate-800 dark:text-slate-200">
                      <span>{sub.question}</span>
                      {sub.angle && (
                        <span className="ml-2 font-mono text-[11px] text-slate-400">· {sub.angle}</span>
                      )}
                    </div>
                  )}
                </li>
              ))}
            </ol>

            {editingPlan && editableSubs.length < 8 && (
              <button
                type="button"
                onClick={() =>
                  setEditableSubs((prev) => [
                    ...prev,
                    { id: `sq_${Date.now()}`, question: '', angle: 'Custom angle' },
                  ])
                }
                className="inline-flex items-center gap-1.5 text-xs font-medium text-indigo-600 hover:text-indigo-500 dark:text-indigo-400"
              >
                <Plus className="h-3.5 w-3.5" />
                Add sub-question ({editableSubs.length}/8)
              </button>
            )}
          </div>
        )}

        {/* Active / Live Progress View */}
        {activeRun && (
          <div className="space-y-4">
            <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#121620]">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-semibold text-slate-900 dark:text-white">
                    {activeRun.query}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-2 font-mono text-xs text-slate-500 tabular-nums dark:text-slate-400">
                    <span>
                      {activeRun.status === 'running'
                        ? stageMessage || `Stage: ${activeRun.stage}`
                        : `Status: ${activeRun.status}`}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{formatDuration(activeRun.elapsedMs)}</span>
                    <span aria-hidden="true">·</span>
                    <span>${Number(activeRun.estimatedCostUsd || 0).toFixed(4)}</span>
                    <span aria-hidden="true">·</span>
                    <span>{activeRun.sources.length} sources</span>
                    {activeRun.fallbackUsed && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="text-amber-600 dark:text-amber-400">backup model used</span>
                      </>
                    )}
                  </div>
                </div>

                {activeRun.status === 'running' && (
                  <div className="flex items-center gap-2 shrink-0">
                    {!activeRun.background ? (
                      <button
                        type="button"
                        onClick={handleMoveToBackground}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-medium text-indigo-700 hover:bg-indigo-100 dark:border-indigo-500/30 dark:bg-indigo-500/15 dark:text-indigo-200 whitespace-nowrap"
                      >
                        <Bell className="h-3.5 w-3.5" />
                        Run in Background
                      </button>
                    ) : (
                      <span className="font-mono text-xs text-indigo-600 dark:text-indigo-400 whitespace-nowrap">
                        Background active
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={handleStopRun}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-100 dark:border-rose-900/60 dark:bg-rose-950/30 dark:text-rose-300 whitespace-nowrap"
                    >
                      <Square className="h-3 w-3 fill-current" />
                      Stop
                    </button>
                  </div>
                )}
              </div>

              {/* 5-step Violet Progress Stepper */}
              <div className="grid grid-cols-5 gap-2">
                {RESEARCH_STAGES.map((st, idx) => {
                  const isDone =
                    activeRun.status === 'completed' ||
                    (activeRun.status === 'running' && idx < currentStageIdx) ||
                    (activeRun.status !== 'running' && idx < currentStageIdx);
                  const isCurrent = activeRun.status === 'running' && activeRun.stage === st.id;
                  return (
                    <div
                      key={st.id}
                      className={`rounded-xl border px-2.5 py-2 transition-colors ${
                        isCurrent
                          ? 'border-indigo-500 bg-indigo-50 text-indigo-700 dark:border-indigo-400/60 dark:bg-indigo-500/15 dark:text-indigo-200'
                          : isDone
                            ? 'border-indigo-200 bg-indigo-50/40 text-slate-800 dark:border-indigo-500/20 dark:bg-indigo-950/20 dark:text-slate-200'
                            : 'border-slate-200 bg-slate-50/50 text-slate-400 dark:border-slate-800 dark:bg-slate-900/40 dark:text-slate-500'
                      }`}
                    >
                      <div className="flex items-center gap-1.5 text-xs font-medium">
                        {isCurrent ? (
                          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-indigo-600 dark:text-indigo-400" />
                        ) : isDone ? (
                          <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-indigo-600 dark:text-indigo-400" />
                        ) : (
                          <span className="h-2 w-2 shrink-0 rounded-full bg-current opacity-40" />
                        )}
                        <span className="truncate">{isBn ? st.bnLabel : st.label}</span>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Live Sources Discovered */}
              {activeRun.sources.length > 0 && (
                <div className="space-y-2 border-t border-slate-200 pt-3 dark:border-slate-800">
                  <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                    Sources ({activeRun.sources.length})
                  </div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {activeRun.sources.map((src, idx) => (
                      <a
                        key={src.id || idx}
                        href={src.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex items-start justify-between gap-2 rounded-xl border border-slate-200/80 bg-slate-50/70 px-3 py-2 text-xs hover:border-indigo-300 dark:border-slate-800 dark:bg-slate-900/60 dark:hover:border-indigo-500/40"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="truncate font-medium text-slate-800 dark:text-slate-200">
                            [{idx + 1}] {src.title || src.domain || src.url}
                          </div>
                          <div className="mt-0.5 truncate font-mono text-[11px] text-slate-500 dark:text-slate-400">
                            {src.domain || src.source || 'web'} · {src.contentType || 'html'} · {src.readStatus}
                            {src.publishedAt ? ` · ${src.publishedAt}` : ''}
                          </div>
                          {src.readError && (
                            <div className="mt-0.5 truncate text-[11px] text-amber-600 dark:text-amber-400">
                              {src.readError}
                            </div>
                          )}
                        </div>
                        <ExternalLink className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" />
                      </a>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Unreadable Sources Warning */}
            {activeRun.unreadableSources && activeRun.unreadableSources.length > 0 && (
              <div className="rounded-xl border border-amber-200 bg-amber-50/80 px-4 py-3 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200">
                <div className="flex items-center gap-1.5 font-semibold">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                  <span>
                    {activeRun.unreadableSources.length} source(s) could not be read cleanly (continuing with remaining verified sources):
                  </span>
                </div>
                <ul className="mt-1.5 list-disc space-y-0.5 pl-5">
                  {activeRun.unreadableSources.slice(0, 6).map((u, i) => (
                    <li key={i} className="truncate">
                      {u.title || u.url} — {u.reason}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {/* Final / Streaming Report Card */}
            {activeRun.reportMarkdown && (
              <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-[#121620]">
                {/* Toolbar & Metadata */}
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-4 dark:border-slate-800">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                    <span className="font-medium text-slate-800 dark:text-slate-200">
                      {activeRun.providerName || 'AI'}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono">{activeRun.model || 'auto'}</span>
                    {activeRun.citationAudit && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">
                          {activeRun.citationAudit.validUrls} cited links ·{' '}
                          {activeRun.citationAudit.passed ? 'audit passed' : 'partial citations'}
                        </span>
                      </>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={handleCopyReport}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
                    >
                      {copied ? <Check className="h-3.5 w-3.5 text-emerald-500" /> : <Copy className="h-3.5 w-3.5" />}
                      {copied ? 'Copied' : 'Copy'}
                    </button>
                    <button
                      type="button"
                      onClick={handleShareReport}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
                    >
                      <Share2 className="h-3.5 w-3.5" />
                      Share
                    </button>
                    <button
                      type="button"
                      onClick={() => exportResearchAsPdf(activeRun)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
                    >
                      <FileText className="h-3.5 w-3.5" />
                      PDF
                    </button>
                    <button
                      type="button"
                      onClick={() => exportResearchAsMarkdown(activeRun)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
                    >
                      <Download className="h-3.5 w-3.5" />
                      Markdown
                    </button>
                  </div>
                </div>

                {/* Save to Project Folder Row */}
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200/80 bg-slate-50/70 px-3.5 py-2.5 text-xs dark:border-slate-800 dark:bg-slate-900/50">
                  <div className="flex items-center gap-2 text-slate-600 dark:text-slate-300">
                    <FolderOpen className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400" />
                    <span>Save to project folder:</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      value={selectedFolderId}
                      disabled={savingFolder}
                      onChange={(e) => handleSaveToFolder(e.target.value)}
                      aria-label="Select project folder"
                      className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
                    >
                      <option value="">Recent Chats (No Folder)</option>
                      {folders.map((f) => (
                        <option key={f.id} value={f.id}>
                          {f.name}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={savingFolder}
                      onClick={() => handleSaveToFolder(selectedFolderId)}
                      className="rounded-lg bg-indigo-600 px-3 py-1 font-medium text-white hover:bg-indigo-500 disabled:opacity-40 whitespace-nowrap"
                    >
                      {savingFolder ? 'Saving…' : activeRun.conversation_id ? 'Update Saved' : 'Save'}
                    </button>
                    {activeRun.conversation_id && onOpenConversation && (
                      <button
                        type="button"
                        onClick={() => onOpenConversation(activeRun.conversation_id!)}
                        className="text-indigo-600 hover:underline dark:text-indigo-400 whitespace-nowrap"
                      >
                        Open Thread
                      </button>
                    )}
                  </div>
                </div>

                {/* Markdown Report Body */}
                <MarkdownView
                  content={activeRun.reportMarkdown}
                  citations={activeRun.sources}
                  onToast={(m) => onToast(m)}
                />

                {/* Cross-check & Conflict Analysis Accordion */}
                {activeRun.findings && activeRun.findings.length > 0 && (
                  <div className="border-t border-slate-200 pt-3 dark:border-slate-800">
                    <button
                      type="button"
                      onClick={() => setShowFindingsDetail((v) => !v)}
                      className="flex w-full items-center justify-between text-xs font-semibold text-slate-700 hover:text-indigo-600 dark:text-slate-300 dark:hover:text-indigo-400"
                    >
                      <span>Source Cross-check & Verification ({activeRun.findings.length} findings)</span>
                      {showFindingsDetail ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                    </button>
                    {showFindingsDetail && (
                      <div className="mt-3 space-y-2">
                        {activeRun.findings.map((f, idx) => (
                          <div
                            key={idx}
                            className="rounded-xl border border-slate-200/80 bg-slate-50/60 p-3 text-xs dark:border-slate-800 dark:bg-slate-900/50"
                          >
                            <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-slate-500 dark:text-slate-400">
                              <span
                                className={
                                  f.status === 'confirmed'
                                    ? 'font-semibold text-emerald-600 dark:text-emerald-400'
                                    : f.status === 'uncertain'
                                      ? 'font-semibold text-amber-600 dark:text-amber-400'
                                      : 'font-semibold text-indigo-600 dark:text-indigo-400'
                                }
                              >
                                {f.status}
                              </span>
                              {f.citationIndices.length > 0 && (
                                <span>· Sources {f.citationIndices.map((n) => `[${n}]`).join(', ')}</span>
                              )}
                              {f.recencyNote && <span>· {f.recencyNote}</span>}
                            </div>
                            <p className="mt-1 text-slate-800 dark:text-slate-200">{f.claim}</p>
                            {f.conflictNote && (
                              <p className="mt-1 text-amber-700 dark:text-amber-300">
                                Conflict: {f.conflictNote}
                              </p>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* Follow-Up Q&A Grounded in Report */}
                {activeRun.status !== 'running' && (
                  <div className="space-y-3 border-t border-slate-200 pt-4 dark:border-slate-800">
                    <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                      {isBn ? 'এই রিপোর্ট নিয়ে ফলো-আপ প্রশ্ন করুন' : 'Ask follow-up questions on this report'}
                    </div>

                    {activeRun.followUps && activeRun.followUps.length > 0 && (
                      <div className="space-y-2.5">
                        {activeRun.followUps.map((msg) => (
                          <div
                            key={msg.id}
                            className={`rounded-xl border px-3.5 py-2.5 text-sm ${
                              msg.role === 'user'
                                ? 'border-indigo-200 bg-indigo-50/60 text-slate-900 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-white'
                                : 'border-slate-200 bg-slate-50/60 text-slate-800 dark:border-slate-800 dark:bg-slate-900/50 dark:text-slate-200'
                            }`}
                          >
                            <div className="mb-1 font-mono text-[11px] text-slate-500 dark:text-slate-400">
                              {msg.role === 'user' ? 'You' : `Beru · ${msg.providerName || activeRun.providerName}`}
                            </div>
                            {msg.role === 'user' ? (
                              <p>{msg.content}</p>
                            ) : (
                              <MarkdownView
                                content={msg.content}
                                citations={activeRun.sources}
                                onToast={(m) => onToast(m)}
                              />
                            )}
                          </div>
                        ))}
                      </div>
                    )}

                    <form onSubmit={handleAskFollowUp} className="flex items-center gap-2">
                      <input
                        type="text"
                        value={followUpInput}
                        onChange={(e) => setFollowUpInput(e.target.value)}
                        placeholder={
                          isBn
                            ? 'উদ্ধৃত তথ্যের ওপর ভিত্তি করে আরও প্রশ্ন করুন…'
                            : 'Ask a follow-up grounded in these sources…'
                        }
                        className="flex-1 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs text-slate-900 outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                      />
                      <button
                        type="submit"
                        disabled={askingFollowUp || !followUpInput.trim()}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-40 whitespace-nowrap shrink-0"
                      >
                        {askingFollowUp ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
                        Ask
                      </button>
                    </form>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* Recent & Background Research Runs */}
        {(recentRuns.length > 0 || loadingRuns) && (
          <div className="space-y-2.5 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#121620]">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-300">
                <Globe className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400" />
                <span>Recent & Background Research</span>
              </div>
              {loadingRuns && <Loader2 className="h-3.5 w-3.5 animate-spin text-slate-400" />}
            </div>
            <div className="divide-y divide-slate-200/70 dark:divide-slate-800/80">
              {recentRuns.slice(0, 8).map((r) => (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => handleOpenRun(r)}
                  className={`flex w-full items-center justify-between gap-3 py-2.5 text-left transition-colors hover:text-indigo-600 dark:hover:text-indigo-400 ${
                    activeRun?.id === r.id ? 'text-indigo-600 dark:text-indigo-400' : 'text-slate-800 dark:text-slate-200'
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs font-medium">{r.query}</div>
                    <div className="mt-0.5 font-mono text-[11px] text-slate-500 tabular-nums dark:text-slate-400">
                      {r.status} · {r.sources.length} sources · {formatDuration(r.elapsedMs)} · $
                      {Number(r.estimatedCostUsd || 0).toFixed(4)}
                    </div>
                  </div>
                  <span className="font-mono text-[11px] text-slate-400 shrink-0">
                    {r.status === 'running' ? 'Live' : 'Open'}
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

/* ============================================================
   TRANSLATE WORKSPACE
   ============================================================ */
export const TranslateWorkspace: React.FC<{
  selectedProviderId: string;
  onSpeak: (text: string, lang: string) => void;
  onRefreshStats: () => void;
  onToast: (msg: string, type?: 'ok' | 'err') => void;
}> = ({ selectedProviderId, onSpeak, onRefreshStats, onToast }) => {
  const [sourceLang, setSourceLang] = useState('auto');
  const [targetLang, setTargetLang] = useState('es');
  const [input, setInput] = useState('');
  const [output, setOutput] = useState('');
  const [meta, setMeta] = useState('');
  const [loading, setLoading] = useState(false);

  const handleTranslate = async () => {
    if (!input.trim()) return;
    setLoading(true);
    try {
      const data = await apiFetch<{ translatedText: string; providerName: string; latencyMs: number }>(
        '/api/translate',
        {
          method: 'POST',
          body: JSON.stringify({ text: input.trim(), sourceLang, targetLang, providerId: selectedProviderId }),
        }
      );
      setOutput(data.translatedText);
      setMeta(`${data.providerName} · ${data.latencyMs}ms`);
      onRefreshStats();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Translation failed.', 'err');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="h-full overflow-y-auto px-6 py-6">
      <div className="mx-auto max-w-5xl space-y-5">
        <div>
          <h2 className="font-display text-2xl font-bold text-slate-900 dark:text-white">AI Translator</h2>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Context-aware translation across 20+ languages with instant speech playback.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#121620]">
            <select
              value={sourceLang}
              onChange={(e) => setSourceLang(e.target.value)}
              className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            >
              {TRANSLATE_LANGUAGES.map((l) => (
                <option key={l.code} value={l.code}>
                  {l.label}
                </option>
              ))}
            </select>
            <textarea
              rows={8}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Enter text to translate…"
              className="w-full rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm text-slate-900 outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
            />
            <button
              type="button"
              disabled={loading || !input.trim()}
              onClick={handleTranslate}
              className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-indigo-600 px-4 py-2.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-40"
            >
              <Languages className="h-4 w-4" />
              {loading ? 'Translating…' : 'Translate'}
            </button>
          </div>

          <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#121620]">
            <select
              value={targetLang}
              onChange={(e) => setTargetLang(e.target.value)}
              className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            >
              {TRANSLATE_LANGUAGES.filter((l) => l.code !== 'auto').map((l) => (
                <option key={l.code} value={l.code}>
                  {l.label}
                </option>
              ))}
            </select>
            <textarea
              rows={8}
              readOnly
              value={output}
              placeholder="Translation appears here…"
              className="w-full rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm text-slate-900 outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-white"
            />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={!output}
                  onClick={() => onSpeak(output, targetLang)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs text-slate-700 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:text-slate-200"
                >
                  <Volume2 className="h-3.5 w-3.5" />
                  Speak
                </button>
                <button
                  type="button"
                  disabled={!output}
                  onClick={() => {
                    navigator.clipboard?.writeText(output).catch(() => {});
                    onToast('Copied translation');
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs text-slate-700 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:text-slate-200"
                >
                  <Copy className="h-3.5 w-3.5" />
                  Copy
                </button>
              </div>
              {meta && <span className="font-mono text-xs text-slate-500 tabular-nums">{meta}</span>}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

/* ============================================================
   IMAGE STUDIO WORKSPACE
   ============================================================ */
export const ImageStudioWorkspace: React.FC<{
  providers: ProviderItem[];
  assets: AssetItem[];
  setAssets: React.Dispatch<React.SetStateAction<AssetItem[]>>;
  onRefreshStats: () => void;
  onOpenApiManager?: () => void;
  onToast: (msg: string, type?: 'ok' | 'err') => void;
}> = ({ providers, assets, setAssets, onRefreshStats, onOpenApiManager, onToast }) => {
  const [prompt, setPrompt] = useState('');
  const [size, setSize] = useState('1024x1024');
  const [providerId, setProviderId] = useState('auto');
  const [loading, setLoading] = useState(false);

  const imageProviders = providers.filter((p) => !p.isSystem && p.enabled && p.capabilities.includes('image'));

  const handleGenerate = async () => {
    if (!prompt.trim()) return;
    setLoading(true);
    try {
      const data = await apiFetch<{ asset: AssetItem }>('/api/images/generate', {
        method: 'POST',
        body: JSON.stringify({ prompt: prompt.trim(), size, providerId }),
      });
      setAssets((prev) => [data.asset, ...prev]);
      setPrompt('');
      onToast('Image generated and saved.');
      onRefreshStats();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Image generation failed.', 'err');
    } finally {
      setLoading(false);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await apiFetch(`/api/assets/${encodeURIComponent(id)}`, { method: 'DELETE' });
      setAssets((prev) => prev.filter((a) => a.id !== id));
      onToast('Deleted image.');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Delete failed.', 'err');
    }
  };

  return (
    <div className="h-full overflow-y-auto px-6 py-6">
      <div className="mx-auto max-w-5xl space-y-5">
        <div>
          <h2 className="font-display text-2xl font-bold text-slate-900 dark:text-white">Image Generation Studio</h2>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Generate images via your configured OpenAI (DALL·E / gpt-image-1) or Google Imagen provider in API Manager.
          </p>
        </div>

        {imageProviders.length === 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200">
            <span>
              No external image generation provider is configured yet. Add an OpenAI or Google Imagen key with the image capability to generate images.
            </span>
            {onOpenApiManager && (
              <button
                type="button"
                onClick={onOpenApiManager}
                className="rounded-lg bg-amber-600 px-3 py-1.5 font-medium text-white hover:bg-amber-500 whitespace-nowrap"
              >
                Open API Manager
              </button>
            )}
          </div>
        )}

        <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#121620]">
          <textarea
            rows={3}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="Describe the image you want to generate…"
            className="w-full rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm text-slate-900 outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
          />
          <div className="flex flex-wrap items-center gap-3">
            <select
              value={size}
              onChange={(e) => setSize(e.target.value)}
              className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            >
              <option value="1024x1024">1024 × 1024 Square</option>
              <option value="1792x1024">1792 × 1024 Landscape</option>
              <option value="1024x1792">1024 × 1792 Portrait</option>
            </select>
            <select
              value={providerId}
              onChange={(e) => setProviderId(e.target.value)}
              className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            >
              <option value="auto">Auto image provider ({imageProviders.length} configured)</option>
              {imageProviders.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={loading || !prompt.trim()}
              onClick={handleGenerate}
              className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-40"
            >
              <Sparkles className="h-3.5 w-3.5" />
              {loading ? 'Generating…' : 'Generate Image'}
            </button>
          </div>
        </div>

        {assets.length === 0 ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500 dark:border-slate-800 dark:bg-[#121620] dark:text-slate-400">
            No generated images yet.
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {assets.map((a) => (
              <div
                key={a.id}
                className="overflow-hidden rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-[#121620]"
              >
                <img src={a.url} alt={a.prompt} className="aspect-square w-full object-cover" referrerPolicy="no-referrer" />
                <div className="space-y-2 p-3.5">
                  <p className="line-clamp-2 text-xs text-slate-800 dark:text-slate-200">{a.prompt}</p>
                  <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                    {a.provider_name} · {a.model}
                  </div>
                  <div className="flex items-center gap-2 pt-1">
                    <a
                      href={a.url}
                      download={`beru-${a.id}.png`}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200"
                    >
                      <Download className="h-3.5 w-3.5" />
                      Download
                    </a>
                    <button
                      type="button"
                      onClick={() => handleDelete(a.id)}
                      aria-label="Delete image"
                      className="rounded-lg border border-rose-200 p-1.5 text-rose-600 hover:bg-rose-50 dark:border-rose-900/60 dark:text-rose-400"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
