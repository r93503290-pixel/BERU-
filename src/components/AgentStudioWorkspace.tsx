import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Bot,
  CalendarClock,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Database,
  Download,
  ExternalLink,
  History,
  Lock,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Square,
  Trash2,
  Upload,
  X,
  XCircle,
} from 'lucide-react';
import { apiFetch, streamSse } from '../utils/api';
import { executeDeviceActionOnAndroid } from '../utils/androidBridge';
import type {
  AgentDataSource,
  AgentItem,
  AgentRunItem,
  AgentRunStep,
  AgentToolSpec,
  AutomationIntegration,
  AutomationItem,
  FolderItem,
  ProviderItem,
} from '../types';
import { MarkdownView } from './MarkdownView';
import { DefaultAgentModelsCard } from './DefaultAgentModelsCard';

interface PendingApproval {
  approvalId: string;
  tool: string;
  args: Record<string, unknown>;
  reason: string;
}

interface AgentDraft {
  name: string;
  role: string;
  system_prompt: string;
  provider_id: string;
  model: string;
  temperature: number;
  max_steps: number;
  tools: string[];
  approvalTools: string[];
  dataSources: AgentDataSource[];
  folder_id: string | null;
  isDefault: boolean;
  enabled: boolean;
}

interface SourceTestResult {
  testing: boolean;
  ok?: boolean;
  status?: number;
  statusText?: string;
  latencyMs?: number;
  contentType?: string;
  preview?: string;
  error?: string;
}

const RISKY_TOOL_IDS = new Set([
  'send_message',
  'delete_memory',
  'delete_conversation',
  'device_alarm',
  'device_call',
  'device_message',
]);

type ToolCategory = 'all' | 'web_code' | 'memory_projects' | 'automation_app' | 'gated';

const TOOL_CATEGORY_MAP: Record<string, Exclude<ToolCategory, 'all'>> = {
  web_search: 'web_code',
  fetch_url: 'web_code',
  calculator: 'web_code',
  code_sandbox: 'web_code',
  save_memory: 'memory_projects',
  search_memory: 'memory_projects',
  manage_project: 'memory_projects',
  create_automation: 'automation_app',
  set_reminder: 'automation_app',
  app_workflow: 'automation_app',
  send_message: 'gated',
  delete_memory: 'gated',
  delete_conversation: 'gated',
  device_alarm: 'gated',
  device_call: 'gated',
  device_message: 'gated',
};

const PROMPT_SNIPPETS: Array<{ label: string; text: string }> = [
  {
    label: 'Cite sources',
    text: 'Cite every external fact or data-source result with its source name and URL.',
  },
  {
    label: 'Verify math & code',
    text: 'Never guess calculations or code behavior—validate numbers with calculator and algorithms with code_sandbox.',
  },
  {
    label: 'Query bound APIs first',
    text: 'Inspect configured Bound APIs & Data Sources with fetch_url before forming conclusions.',
  },
  {
    label: 'Structured Markdown',
    text: 'Structure the final answer with concise Markdown headings, bullet action items, and tabular metrics.',
  },
];

const STARTER_TEMPLATES: Array<{
  key: string;
  name: string;
  role: string;
  system_prompt: string;
  temperature: number;
  max_steps: number;
  tools: string[];
  approvalTools: string[];
  sampleGoal: string;
}> = [
  {
    key: 'research-analyst',
    name: 'Research Analyst',
    role: 'Evidence-driven web researcher and concise brief writer',
    system_prompt:
      'Verify claims with web_search and search_memory before drawing conclusions. Synthesize findings with clear sections, factual metrics, and source URLs.',
    temperature: 0.25,
    max_steps: 6,
    tools: ['web_search', 'search_memory', 'save_memory', 'fetch_url'],
    approvalTools: Array.from(RISKY_TOOL_IDS),
    sampleGoal: 'Compare open-weight small language models released recently and summarize strengths.',
  },
  {
    key: 'code-reviewer',
    name: 'Code Reviewer',
    role: 'Security-focused JavaScript/TypeScript verification engineer',
    system_prompt:
      'Analyze algorithms carefully, verify edge cases using code_sandbox where helpful, and return concrete fixes without fluff.',
    temperature: 0.15,
    max_steps: 5,
    tools: ['code_sandbox', 'calculator', 'app_workflow'],
    approvalTools: Array.from(RISKY_TOOL_IDS),
    sampleGoal: 'Write and test a JavaScript function that safely parses CSV lines with quoted commas.',
  },
  {
    key: 'math-solver',
    name: 'Math & Logic Solver',
    role: 'Step-by-step quantitative problem solver',
    system_prompt:
      'Never guess mental arithmetic. Always compute numeric substeps with calculator or code_sandbox and present a clean verified derivation.',
    temperature: 0.1,
    max_steps: 5,
    tools: ['calculator', 'code_sandbox'],
    approvalTools: Array.from(RISKY_TOOL_IDS),
    sampleGoal: 'Calculate compound interest on $12,500 at 6.4% APR compounded monthly over 7 years.',
  },
  {
    key: 'automation-planner',
    name: 'Automation Planner',
    role: 'Workflow designer for recurring reminders and scheduled digests',
    system_prompt:
      'Break user routines into clear schedules and concise prompts. Use create_automation or set_reminder when asked to persist recurring tasks.',
    temperature: 0.3,
    max_steps: 5,
    tools: ['web_search', 'create_automation', 'set_reminder', 'save_memory', 'manage_project'],
    approvalTools: Array.from(RISKY_TOOL_IDS),
    sampleGoal: 'Set a daily weekday reminder at 08:30 to review project milestones.',
  },
  {
    key: 'incident-debugger',
    name: 'Incident Debugger',
    role: 'Root-cause triage specialist inspecting logs, APIs, and payloads',
    system_prompt:
      'Reproduce errors deterministically with code_sandbox or fetch_url, inspect data sources, check memory for past incidents, and return a concrete remediation checklist.',
    temperature: 0.2,
    max_steps: 7,
    tools: ['fetch_url', 'code_sandbox', 'search_memory', 'save_memory', 'app_workflow'],
    approvalTools: Array.from(RISKY_TOOL_IDS),
    sampleGoal: 'Diagnose why JSON webhook payloads fail schema validation and draft a parser fix.',
  },
  {
    key: 'api-integrator',
    name: 'API & Data Syncer',
    role: 'Connects live HTTP/JSON endpoints and normalizes responses',
    system_prompt:
      'Query configured dataSources or fetch_url endpoints safely, transform structured responses via code_sandbox, and summarize anomalies clearly.',
    temperature: 0.2,
    max_steps: 6,
    tools: ['fetch_url', 'code_sandbox', 'save_memory', 'create_automation'],
    approvalTools: Array.from(RISKY_TOOL_IDS),
    sampleGoal: 'Fetch status from bound API endpoints and summarize latency and schema health.',
  },
  {
    key: 'project-coordinator',
    name: 'Project Coordinator',
    role: 'Organizes workspace folders, context memories, and follow-up schedules',
    system_prompt:
      'Use manage_project, search_memory, save_memory, and create_automation to structure deliverables cleanly inside the active Project Workspace.',
    temperature: 0.3,
    max_steps: 6,
    tools: ['manage_project', 'search_memory', 'save_memory', 'create_automation', 'app_workflow'],
    approvalTools: Array.from(RISKY_TOOL_IDS),
    sampleGoal: 'List active projects, summarize saved context, and propose 3 next action items.',
  },
  {
    key: 'daily-briefer',
    name: 'Morning Briefer',
    role: 'Executive digest compiler across web updates and saved project goals',
    system_prompt:
      'Search project memory and live web updates to compile a scannable morning digest with priorities and deadlines.',
    temperature: 0.3,
    max_steps: 5,
    tools: ['web_search', 'search_memory', 'create_automation'],
    approvalTools: Array.from(RISKY_TOOL_IDS),
    sampleGoal: "Compile today's key developer ecosystem updates and prioritized action checklist.",
  },
];

function createEmptyDraft(defaultProviderId = 'auto', folderId: string | null = null): AgentDraft {
  return {
    name: '',
    role: '',
    system_prompt: '',
    provider_id: defaultProviderId || 'auto',
    model: '',
    temperature: 0.3,
    max_steps: 6,
    tools: ['web_search', 'calculator', 'code_sandbox', 'search_memory', 'save_memory', 'fetch_url', 'app_workflow'],
    approvalTools: Array.from(RISKY_TOOL_IDS),
    dataSources: [],
    folder_id: folderId,
    isDefault: false,
    enabled: true,
  };
}

function agentToDraft(agent: AgentItem): AgentDraft {
  return {
    name: agent.name,
    role: agent.role || '',
    system_prompt: agent.system_prompt || '',
    provider_id: agent.provider_id || 'auto',
    model: agent.model || '',
    temperature: Number(agent.temperature ?? 0.3),
    max_steps: Number(agent.max_steps ?? 6),
    tools: Array.isArray(agent.tools) ? agent.tools : [],
    approvalTools: Array.from(
      new Set([...(Array.isArray(agent.approvalTools) ? agent.approvalTools : []), ...RISKY_TOOL_IDS])
    ),
    dataSources: Array.isArray(agent.dataSources)
      ? agent.dataSources.map((d, idx) => ({
          id: d.id || `ds_${idx}`,
          label: d.label || '',
          kind: (['rest_api', 'webhook', 'rss_feed', 'docs'].includes(String(d.kind))
            ? d.kind
            : 'rest_api') as AgentDataSource['kind'],
          url: d.url || '',
          description: d.description || '',
        }))
      : [],
    folder_id: agent.folder_id ?? null,
    isDefault: Boolean(agent.isDefault),
    enabled: agent.isDefault ? true : Boolean(agent.enabled),
  };
}

function normalizeDraftComparable(d: AgentDraft): string {
  return JSON.stringify({
    name: d.name.trim(),
    role: d.role.trim(),
    system_prompt: d.system_prompt.trim(),
    provider_id: d.provider_id || 'auto',
    model: d.model.trim(),
    temperature: Number(d.temperature.toFixed(2)),
    max_steps: Number(d.max_steps),
    tools: [...d.tools].sort(),
    approvalTools: [...d.approvalTools].sort(),
    dataSources: d.dataSources.map((s) => ({
      label: s.label.trim(),
      kind: s.kind,
      url: s.url.trim(),
      description: (s.description || '').trim(),
    })),
    folder_id: d.folder_id || null,
    enabled: d.isDefault ? true : Boolean(d.enabled),
  });
}

export const AgentStudioWorkspace: React.FC<{
  agents: AgentItem[];
  setAgents: React.Dispatch<React.SetStateAction<AgentItem[]>>;
  toolCatalog: AgentToolSpec[];
  providers: ProviderItem[];
  folders: FolderItem[];
  selectedFolderId: string | null;
  selectedProviderId: string;
  setAutomations: React.Dispatch<React.SetStateAction<AutomationItem[]>>;
  onOpenInCodeStudio: (code: string, lang: string) => void;
  onAppAction: (act: { action: string; payload: Record<string, unknown> }) => void;
  onRefreshStats: () => void;
  onToast: (msg: string, type?: 'ok' | 'err') => void;
}> = ({
  agents,
  setAgents,
  toolCatalog,
  providers,
  folders,
  selectedFolderId,
  selectedProviderId,
  setAutomations,
  onOpenInCodeStudio,
  onAppAction,
  onRefreshStats,
  onToast,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [scopeAllProjects, setScopeAllProjects] = useState(false);
  const [templateFilter, setTemplateFilter] = useState('');
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(agents[0]?.id ?? null);
  const [draft, setDraft] = useState<AgentDraft>(() =>
    agents[0] ? agentToDraft(agents[0]) : createEmptyDraft(selectedProviderId, selectedFolderId)
  );
  const [activeTab, setActiveTab] = useState<'builder' | 'run' | 'history'>('builder');
  const [mobilePane, setMobilePane] = useState<'list' | 'detail'>('detail');
  const [saving, setSaving] = useState(false);

  // Import JSON panel
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState('');
  const importFileRef = useRef<HTMLInputElement | null>(null);

  // Data-source live test state keyed by index or source id
  const [sourceTests, setSourceTests] = useState<Record<string, SourceTestResult>>({});

  // Tool matrix filters
  const [toolSearch, setToolSearch] = useState('');
  const [toolCategory, setToolCategory] = useState<ToolCategory>('all');

  // Promote to Automation inline drawer
  const [promoteOpen, setPromoteOpen] = useState(false);
  const [promoteSchedule, setPromoteSchedule] = useState('Daily 08:00');
  const [promoteIntegration, setPromoteIntegration] = useState<AutomationIntegration>('none');
  const [promotePrompt, setPromotePrompt] = useState('');
  const [promoting, setPromoting] = useState(false);

  // Test & Run state
  const [goalInput, setGoalInput] = useState('');
  const [running, setRunning] = useState(false);
  const [steps, setSteps] = useState<AgentRunStep[]>([]);
  const [stepFilter, setStepFilter] = useState<'all' | 'tools' | 'errors'>('all');
  const [finalAnswer, setFinalAnswer] = useState('');
  const [runError, setRunError] = useState('');
  const [runMeta, setRunMeta] = useState('');
  const [pendingApproval, setPendingApproval] = useState<PendingApproval | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  // Run History state
  const [runs, setRuns] = useState<AgentRunItem[]>([]);
  const [loadingRuns, setLoadingRuns] = useState(false);
  const [historySearch, setHistorySearch] = useState('');
  const [historyStatusFilter, setHistoryStatusFilter] = useState<'all' | 'completed' | 'error'>('all');

  const sortedAgents = useMemo(() => {
    return [...agents].sort((a, b) => Number(Boolean(b.isDefault)) - Number(Boolean(a.isDefault)));
  }, [agents]);

  const selectedAgent = useMemo(
    () => sortedAgents.find((a) => a.id === selectedAgentId) ?? null,
    [sortedAgents, selectedAgentId]
  );

  const hasUnsavedChanges = useMemo(() => {
    if (!selectedAgent) {
      return Boolean(draft.name.trim() || draft.role.trim() || draft.system_prompt.trim() || draft.dataSources.length);
    }
    return normalizeDraftComparable(draft) !== normalizeDraftComparable(agentToDraft(selectedAgent));
  }, [draft, selectedAgent]);

  useEffect(() => {
    if (selectedAgentId && !agents.some((a) => a.id === selectedAgentId)) {
      const next = sortedAgents[0] || null;
      setSelectedAgentId(next?.id ?? null);
      setDraft(next ? agentToDraft(next) : createEmptyDraft(selectedProviderId, selectedFolderId));
    } else if (!selectedAgentId && sortedAgents.length > 0 && !draft.name) {
      setSelectedAgentId(sortedAgents[0].id);
      setDraft(agentToDraft(sortedAgents[0]));
    }
  }, [agents, sortedAgents, selectedAgentId, selectedProviderId, selectedFolderId, draft.name]);

  const filteredAgents = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return sortedAgents.filter((a) => {
      if (selectedFolderId && !scopeAllProjects && !a.isDefault && a.folder_id !== selectedFolderId) {
        return false;
      }
      if (!q) return true;
      return a.name.toLowerCase().includes(q) || (a.role || '').toLowerCase().includes(q);
    });
  }, [sortedAgents, searchQuery, selectedFolderId, scopeAllProjects]);

  const filteredTemplates = useMemo(() => {
    const q = templateFilter.trim().toLowerCase();
    if (!q) return STARTER_TEMPLATES;
    return STARTER_TEMPLATES.filter(
      (t) => t.name.toLowerCase().includes(q) || t.role.toLowerCase().includes(q)
    );
  }, [templateFilter]);

  const activeProviderModels = useMemo(() => {
    if (!draft.provider_id || draft.provider_id === 'auto') {
      return Array.from(
        new Set(
          providers
            .filter((p) => p.enabled)
            .flatMap((p) => (p.models.length ? p.models : [p.defaultModel]))
            .filter(Boolean)
        )
      );
    }
    const found = providers.find((p) => p.id === draft.provider_id);
    if (!found) return [];
    return Array.from(new Set([...(found.models || []), found.defaultModel].filter(Boolean)));
  }, [providers, draft.provider_id]);

  const filteredTools = useMemo(() => {
    const q = toolSearch.trim().toLowerCase();
    return toolCatalog.filter((t) => {
      const cat = TOOL_CATEGORY_MAP[t.id] || 'web_code';
      if (toolCategory !== 'all' && cat !== toolCategory) return false;
      if (!q) return true;
      return (
        t.label.toLowerCase().includes(q) ||
        t.id.toLowerCase().includes(q) ||
        t.description.toLowerCase().includes(q)
      );
    });
  }, [toolCatalog, toolSearch, toolCategory]);

  const fetchRuns = useCallback(
    async (agentId: string) => {
      setLoadingRuns(true);
      try {
        const res = await apiFetch<{ runs: AgentRunItem[] }>(`/api/agents/${encodeURIComponent(agentId)}/runs`);
        setRuns(res.runs || []);
      } catch (err) {
        onToast(err instanceof Error ? err.message : 'Failed to load run history.', 'err');
      } finally {
        setLoadingRuns(false);
      }
    },
    [onToast]
  );

  useEffect(() => {
    if ((activeTab === 'history' || activeTab === 'run') && selectedAgentId) {
      fetchRuns(selectedAgentId);
    } else if (!selectedAgentId) {
      setRuns([]);
    }
  }, [activeTab, selectedAgentId, fetchRuns]);

  const selectAgent = (agent: AgentItem) => {
    setSelectedAgentId(agent.id);
    setDraft(agentToDraft(agent));
    setMobilePane('detail');
    setSourceTests({});
    setPromoteOpen(false);
    setSteps([]);
    setFinalAnswer('');
    setRunError('');
    setRunMeta('');
    setPendingApproval(null);
  };

  const startNewDraft = () => {
    setSelectedAgentId(null);
    setDraft(createEmptyDraft(selectedProviderId, selectedFolderId));
    setMobilePane('detail');
    setSourceTests({});
    setActiveTab('builder');
    setPromoteOpen(false);
    setSteps([]);
    setFinalAnswer('');
    setRunError('');
    setRunMeta('');
    setPendingApproval(null);
  };

  const resetUnsavedChanges = () => {
    if (selectedAgent) {
      setDraft(agentToDraft(selectedAgent));
    } else {
      setDraft(createEmptyDraft(selectedProviderId, selectedFolderId));
    }
    setSourceTests({});
    onToast('Reverted unsaved changes.');
  };

  const handleSaveAgent = async (e?: React.FormEvent): Promise<AgentItem | null> => {
    e?.preventDefault();
    if (!draft.name.trim()) {
      onToast('Agent name is required.', 'err');
      return null;
    }
    setSaving(true);
    try {
      const cleanSources = draft.dataSources
        .filter((s) => s.label.trim() && s.url.trim())
        .map((s) => ({
          label: s.label.trim(),
          kind: s.kind,
          url: s.url.trim(),
          description: (s.description || '').trim(),
        }));
      const payload = {
        ...draft,
        name: draft.isDefault ? 'Agentic AI' : draft.name.trim(),
        role: draft.role.trim(),
        system_prompt: draft.system_prompt.trim(),
        model: draft.model.trim(),
        dataSources: cleanSources,
        folder_id: draft.folder_id || null,
        enabled: draft.isDefault ? true : draft.enabled,
        approvalTools: Array.from(new Set([...draft.approvalTools, ...RISKY_TOOL_IDS])),
      };
      if (selectedAgentId) {
        const res = await apiFetch<{ agent: AgentItem }>(`/api/agents/${encodeURIComponent(selectedAgentId)}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        setAgents((prev) => prev.map((a) => (a.id === selectedAgentId ? res.agent : a)));
        setDraft(agentToDraft(res.agent));
        onToast('Agent updated.');
        return res.agent;
      } else {
        const res = await apiFetch<{ agent: AgentItem }>('/api/agents', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        setAgents((prev) => [...prev, res.agent]);
        setSelectedAgentId(res.agent.id);
        setDraft(agentToDraft(res.agent));
        onToast('Agent created.');
        return res.agent;
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to save agent.', 'err');
      return null;
    } finally {
      setSaving(false);
    }
  };

  const handleLoadTemplateInDraft = (tpl: (typeof STARTER_TEMPLATES)[number]) => {
    setSelectedAgentId(null);
    setDraft({
      name: tpl.name,
      role: tpl.role,
      system_prompt: tpl.system_prompt,
      provider_id: selectedProviderId || 'auto',
      model: '',
      temperature: tpl.temperature,
      max_steps: tpl.max_steps,
      tools: tpl.tools,
      approvalTools: tpl.approvalTools,
      dataSources: [],
      folder_id: selectedFolderId,
      isDefault: false,
      enabled: true,
    });
    setGoalInput(tpl.sampleGoal);
    setSourceTests({});
    setActiveTab('builder');
    setMobilePane('detail');
    onToast(`Loaded "${tpl.name}" into Builder draft.`);
  };

  const handleCreateFromTemplate = async (tpl: (typeof STARTER_TEMPLATES)[number]) => {
    setSaving(true);
    try {
      const res = await apiFetch<{ agent: AgentItem }>('/api/agents', {
        method: 'POST',
        body: JSON.stringify({
          name: tpl.name,
          role: tpl.role,
          system_prompt: tpl.system_prompt,
          provider_id: selectedProviderId || 'auto',
          model: '',
          temperature: tpl.temperature,
          max_steps: tpl.max_steps,
          tools: tpl.tools,
          approvalTools: tpl.approvalTools,
          folder_id: selectedFolderId,
          enabled: true,
        }),
      });
      setAgents((prev) => [...prev, res.agent]);
      selectAgent(res.agent);
      setGoalInput(tpl.sampleGoal);
      setActiveTab('builder');
      setMobilePane('detail');
      onToast(`Created "${tpl.name}" from template.`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not create template agent.', 'err');
    } finally {
      setSaving(false);
    }
  };

  const handleDuplicate = async () => {
    if (!draft.name.trim()) return;
    setSaving(true);
    try {
      const res = await apiFetch<{ agent: AgentItem }>('/api/agents', {
        method: 'POST',
        body: JSON.stringify({
          ...draft,
          isDefault: false,
          name: `${draft.name.trim()} (Copy)`,
        }),
      });
      setAgents((prev) => [...prev, res.agent]);
      selectAgent(res.agent);
      onToast('Agent duplicated.');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Duplicate failed.', 'err');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteAgent = async (agent: AgentItem) => {
    if (agent.isDefault) {
      onToast('Agentic AI is the locked default mode and cannot be removed.', 'err');
      return;
    }
    try {
      await apiFetch(`/api/agents/${encodeURIComponent(agent.id)}`, { method: 'DELETE' });
      setAgents((prev) => prev.filter((a) => a.id !== agent.id));
      if (selectedAgentId === agent.id) {
        const next = sortedAgents.find((a) => a.id !== agent.id) || null;
        setSelectedAgentId(next?.id ?? null);
        setDraft(next ? agentToDraft(next) : createEmptyDraft(selectedProviderId, selectedFolderId));
      }
      onToast('Agent deleted.');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Delete failed.', 'err');
    }
  };

  const handleExportAgentJson = () => {
    const spec = {
      name: draft.name.trim() || 'Custom Agent',
      role: draft.role.trim(),
      system_prompt: draft.system_prompt.trim(),
      provider_id: draft.provider_id,
      model: draft.model.trim(),
      temperature: draft.temperature,
      max_steps: draft.max_steps,
      tools: draft.tools,
      approvalTools: draft.approvalTools,
      dataSources: draft.dataSources.map(({ label, kind, url, description }) => ({
        label,
        kind,
        url,
        description,
      })),
    };
    const json = JSON.stringify(spec, null, 2);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(spec.name || 'agent').toLowerCase().replace(/[^a-z0-9]+/g, '-')}.agent.json`;
    a.click();
    URL.revokeObjectURL(url);
    onToast('Exported agent specification.');
  };

  const handleImportAgentJson = async (rawJson?: string) => {
    const source = (rawJson ?? importText).trim();
    if (!source) {
      onToast('Paste an agent JSON configuration first.', 'err');
      return;
    }
    try {
      const parsed = JSON.parse(source) as Record<string, unknown>;
      const name = String(parsed.name || 'Imported Agent').trim().slice(0, 80);
      setSaving(true);
      const res = await apiFetch<{ agent: AgentItem }>('/api/agents', {
        method: 'POST',
        body: JSON.stringify({
          name,
          role: String(parsed.role || ''),
          system_prompt: String(parsed.system_prompt || ''),
          provider_id: typeof parsed.provider_id === 'string' ? parsed.provider_id : 'auto',
          model: String(parsed.model || ''),
          temperature: Number(parsed.temperature ?? 0.3),
          max_steps: Number(parsed.max_steps ?? 6),
          tools: Array.isArray(parsed.tools) ? parsed.tools : undefined,
          approvalTools: Array.isArray(parsed.approvalTools) ? parsed.approvalTools : undefined,
          dataSources: Array.isArray(parsed.dataSources) ? parsed.dataSources : [],
          folder_id: selectedFolderId,
          enabled: true,
        }),
      });
      setAgents((prev) => [...prev, res.agent]);
      selectAgent(res.agent);
      setImportOpen(false);
      setImportText('');
      setActiveTab('builder');
      setMobilePane('detail');
      onToast(`Imported "${res.agent.name}".`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Invalid agent JSON specification.', 'err');
    } finally {
      setSaving(false);
    }
  };

  const handleTestDataSource = async (idx: number) => {
    const src = draft.dataSources[idx];
    if (!src?.url.trim()) {
      onToast('Enter an HTTPS URL before testing.', 'err');
      return;
    }
    const key = src.id || String(idx);
    setSourceTests((prev) => ({ ...prev, [key]: { testing: true } }));
    try {
      const res = await apiFetch<{
        ok: boolean;
        status: number;
        statusText: string;
        latencyMs: number;
        contentType: string;
        preview: string;
      }>('/api/agents/test-source', {
        method: 'POST',
        body: JSON.stringify({ url: src.url.trim(), kind: src.kind }),
      });
      setSourceTests((prev) => ({
        ...prev,
        [key]: {
          testing: false,
          ok: res.ok,
          status: res.status,
          statusText: res.statusText,
          latencyMs: res.latencyMs,
          contentType: res.contentType,
          preview: res.preview,
        },
      }));
    } catch (err) {
      setSourceTests((prev) => ({
        ...prev,
        [key]: {
          testing: false,
          ok: false,
          error: err instanceof Error ? err.message : 'Endpoint check failed.',
        },
      }));
    }
  };

  const handlePromoteToAutomation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!promotePrompt.trim() || !draft.name.trim()) return;
    setPromoting(true);
    try {
      const combinedPrompt = [
        draft.role ? `Agent Role: ${draft.role}` : '',
        draft.system_prompt ? `Instructions: ${draft.system_prompt}` : '',
        `Task: ${promotePrompt.trim()}`,
      ]
        .filter(Boolean)
        .join('\n\n');

      const res = await apiFetch<{ automation: AutomationItem }>('/api/automations', {
        method: 'POST',
        body: JSON.stringify({
          name: `${draft.name.trim()} Schedule`,
          schedule: promoteSchedule.trim() || 'Daily 08:00',
          integration: promoteIntegration,
          prompt: combinedPrompt,
          providerId: draft.provider_id === 'auto' ? '' : draft.provider_id,
          folderId: draft.folder_id || selectedFolderId,
        }),
      });
      setAutomations((prev) => [res.automation, ...prev]);
      setPromoteOpen(false);
      setPromotePrompt('');
      onToast('Promoted agent to Scheduled Automations.');
      onRefreshStats();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Promotion failed.', 'err');
    } finally {
      setPromoting(false);
    }
  };

  const runAgentGoal = async (goalText: string) => {
    const goal = goalText.trim();
    if (!goal || running) return;

    let targetId = selectedAgentId;
    if (!targetId || hasUnsavedChanges) {
      const saved = await handleSaveAgent();
      if (!saved) return;
      targetId = saved.id;
    }

    setActiveTab('run');
    setRunning(true);
    setSteps([]);
    setFinalAnswer('');
    setRunError('');
    setRunMeta('');
    setPendingApproval(null);

    const ac = new AbortController();
    abortRef.current = ac;

    try {
      await streamSse(
        `/api/agents/${encodeURIComponent(targetId)}/run`,
        { goal, providerId: draft.provider_id },
        async (ev) => {
          if (ev.type === 'run_started') {
            setRunMeta(
              [ev.intent ? `intent:${String(ev.intent)}` : '', String(ev.providerName || 'Running…'), String(ev.model || '')]
                .filter(Boolean)
                .join(' · ')
            );
          } else if (ev.type === 'step') {
            setSteps((prev) => [...prev, ev as unknown as AgentRunStep]);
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
            setFinalAnswer(String(ev.answer || ''));
            const pName = String(ev.providerName || '');
            const mdl = String(ev.model || '');
            const lat = Number(ev.latencyMs || 0);
            setRunMeta([pName, mdl, lat ? `${lat}ms` : ''].filter(Boolean).join(' · '));
            onRefreshStats();
            if (targetId) fetchRuns(targetId);
          } else if (ev.type === 'error') {
            const msg = String(ev.error || 'Agent execution failed.');
            setRunError(msg);
            onToast(msg, 'err');
          }
        },
        ac.signal
      );
    } catch (err) {
      if ((err as Error).name === 'AbortError') {
        setRunError('Run stopped by user.');
      } else {
        const msg = err instanceof Error ? err.message : 'Agent execution failed.';
        setRunError(msg);
        onToast(msg, 'err');
      }
    } finally {
      setRunning(false);
      abortRef.current = null;
    }
  };

  const handleApprovalDecision = async (approved: boolean) => {
    if (!pendingApproval) return;
    const approvalId = pendingApproval.approvalId;
    setPendingApproval(null);
    setRunning(true);
    try {
      await streamSse('/api/agent/approve', { approvalId, approved }, async (ev) => {
        if (ev.type === 'step') {
          setSteps((prev) => [...prev, ev as unknown as AgentRunStep]);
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
          setFinalAnswer(String(ev.answer || ''));
          const pName = String(ev.providerName || '');
          const mdl = String(ev.model || '');
          const lat = Number(ev.latencyMs || 0);
          setRunMeta([pName, mdl, lat ? `${lat}ms` : ''].filter(Boolean).join(' · '));
          onRefreshStats();
          if (selectedAgentId) fetchRuns(selectedAgentId);
        } else if (ev.type === 'error') {
          const msg = String(ev.error || 'Approval execution failed.');
          setRunError(msg);
          onToast(msg, 'err');
        }
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Approval resume failed.';
      setRunError(msg);
      onToast(msg, 'err');
    } finally {
      setRunning(false);
    }
  };

  const handleDeleteRun = async (runId: string) => {
    if (!selectedAgentId) return;
    try {
      await apiFetch(
        `/api/agents/${encodeURIComponent(selectedAgentId)}/runs/${encodeURIComponent(runId)}`,
        { method: 'DELETE' }
      );
      setRuns((prev) => prev.filter((r) => r.id !== runId));
      onToast('Run log deleted.');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Delete failed.', 'err');
    }
  };

  const toggleAllowedTool = (toolId: string) => {
    setDraft((prev) => {
      const has = prev.tools.includes(toolId);
      const nextTools = has ? prev.tools.filter((t) => t !== toolId) : [...prev.tools, toolId];
      return { ...prev, tools: nextTools };
    });
  };

  const toggleApprovalTool = (toolId: string) => {
    if (RISKY_TOOL_IDS.has(toolId)) return;
    setDraft((prev) => {
      const has = prev.approvalTools.includes(toolId);
      const next = has ? prev.approvalTools.filter((t) => t !== toolId) : [...prev.approvalTools, toolId];
      return { ...prev, approvalTools: next };
    });
  };

  const applyToolPreset = (preset: 'recommended' | 'all_safe' | 'minimal') => {
    const safeCatalogIds = toolCatalog.filter((t) => !t.risky && !RISKY_TOOL_IDS.has(t.id)).map((t) => t.id);
    if (preset === 'recommended') {
      setDraft((d) => ({
        ...d,
        tools: ['web_search', 'calculator', 'code_sandbox', 'search_memory', 'save_memory', 'fetch_url', 'app_workflow'].filter(
          (id) => toolCatalog.some((t) => t.id === id)
        ),
      }));
    } else if (preset === 'all_safe') {
      setDraft((d) => ({ ...d, tools: safeCatalogIds }));
    } else {
      setDraft((d) => ({ ...d, tools: ['calculator', 'search_memory'].filter((id) => toolCatalog.some((t) => t.id === id)) }));
    }
  };

  const addDataSourceRow = () => {
    setDraft((prev) => ({
      ...prev,
      dataSources: [
        ...prev.dataSources,
        { id: `ds_${Date.now()}`, label: '', kind: 'rest_api', url: '', description: '' },
      ],
    }));
  };

  const updateDataSource = (idx: number, patch: Partial<AgentDataSource>) => {
    setDraft((prev) => ({
      ...prev,
      dataSources: prev.dataSources.map((item, i) => (i === idx ? { ...item, ...patch } : item)),
    }));
  };

  const removeDataSource = (idx: number) => {
    setDraft((prev) => ({
      ...prev,
      dataSources: prev.dataSources.filter((_, i) => i !== idx),
    }));
  };

  const appendInstructionSnippet = (text: string) => {
    setDraft((prev) => {
      const base = prev.system_prompt.trim();
      if (base.includes(text)) return prev;
      return { ...prev, system_prompt: base ? `${base}\n- ${text}` : `- ${text}` };
    });
  };

  const providerLabel = (pid: string) => {
    if (!pid || pid === 'auto') return 'Auto-Router';
    return providers.find((p) => p.id === pid)?.name || pid;
  };

  const folderName = (fid?: string | null) => folders.find((f) => f.id === fid)?.name || null;

  const quickPrompts = useMemo(() => {
    const list: Array<{ label: string; goal: string }> = [];
    const matchedTemplate = STARTER_TEMPLATES.find((t) => t.name.toLowerCase() === draft.name.toLowerCase());
    if (matchedTemplate) {
      list.push({ label: 'Run starter goal', goal: matchedTemplate.sampleGoal });
    }
    if (draft.dataSources.some((d) => d.label.trim() && d.url.trim())) {
      const names = draft.dataSources
        .filter((d) => d.label.trim() && d.url.trim())
        .map((d) => d.label.trim())
        .join(', ');
      list.push({
        label: 'Test bound APIs',
        goal: `Query bound data sources (${names}) using fetch_url and summarize the live response schema and status.`,
      });
    }
    if (draft.tools.includes('search_memory')) {
      list.push({
        label: 'Recall project memory',
        goal: 'Search persistent memory for active project goals and propose concrete next steps.',
      });
    }
    if (draft.tools.includes('code_sandbox')) {
      list.push({
        label: 'Verify code sandbox',
        goal: 'Write and execute a JavaScript check in code_sandbox to verify JSON schema normalization and edge cases.',
      });
    }
    if (list.length === 0) {
      list.push({
        label: 'Smoke test agent',
        goal: 'Summarize your capabilities, active workspace context, and recommended workflow.',
      });
    }
    return list;
  }, [draft.name, draft.dataSources, draft.tools]);

  const filteredSteps = useMemo(() => {
    if (stepFilter === 'all') return steps;
    if (stepFilter === 'errors') return steps.filter((s) => s.kind === 'tool_error' || s.kind === 'failover' || Boolean(s.error));
    return steps.filter((s) => s.kind === 'tool_call' || s.kind === 'tool_result' || s.kind === 'tool_error');
  }, [steps, stepFilter]);

  const historyStats = useMemo(() => {
    const total = runs.length;
    const completed = runs.filter((r) => r.status === 'completed').length;
    const errors = runs.filter((r) => r.status === 'error').length;
    const latencies = runs.map((r) => Number(r.latency_ms || 0)).filter((ms) => ms > 0);
    const avgLatencyMs = latencies.length ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length) : 0;
    return { total, completed, errors, avgLatencyMs };
  }, [runs]);

  const filteredRuns = useMemo(() => {
    const q = historySearch.trim().toLowerCase();
    return runs.filter((r) => {
      if (historyStatusFilter !== 'all' && r.status !== historyStatusFilter) return false;
      if (!q) return true;
      return (
        r.goal.toLowerCase().includes(q) ||
        (r.provider_name || '').toLowerCase().includes(q) ||
        (r.model || '').toLowerCase().includes(q) ||
        (r.answer || '').toLowerCase().includes(q)
      );
    });
  }, [runs, historySearch, historyStatusFilter]);

  const copyTraceJson = () => {
    if (!steps.length) return;
    navigator.clipboard.writeText(JSON.stringify(steps, null, 2));
    onToast('Execution trace JSON copied.');
  };

  const downloadAnswerMarkdown = () => {
    if (!finalAnswer) return;
    const blob = new Blob([finalAnswer], { type: 'text/markdown' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(draft.name || 'agent').toLowerCase().replace(/[^a-z0-9]+/g, '-')}-output.md`;
    a.click();
    URL.revokeObjectURL(url);
    onToast('Downloaded final result Markdown.');
  };

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-[#F8FAFC] dark:bg-[#090B10] lg:flex-row">
      {/* Left Directory: Saved Agents & Starter Templates */}
      <aside
        className={`w-full shrink-0 flex-col border-b border-slate-200/80 bg-white lg:flex lg:w-80 xl:w-[340px] lg:border-b-0 lg:border-r dark:border-white/[0.07] dark:bg-[#0C0F16] ${
          mobilePane === 'list' ? 'flex min-h-0 flex-1' : 'hidden'
        }`}
      >
        <div className="space-y-3 border-b border-slate-200/80 p-4 dark:border-white/[0.07]">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <h2 className="font-display text-sm font-bold tracking-tight text-slate-900 dark:text-white">
                Agent Directory
              </h2>
              <p className="mt-0.5 text-xs text-slate-500 tabular-nums dark:text-slate-400">
                {agents.length} configured · {STARTER_TEMPLATES.length} templates
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={() => setImportOpen((v) => !v)}
                aria-label="Import agent JSON"
                title="Import agent JSON"
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-200 dark:hover:bg-white/10 whitespace-nowrap shrink-0"
              >
                <Upload className="h-3.5 w-3.5" />
                Import
              </button>
              <button
                type="button"
                onClick={startNewDraft}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-slate-800 dark:bg-white dark:text-slate-950 dark:hover:bg-slate-200 whitespace-nowrap shrink-0"
              >
                <Plus className="h-3.5 w-3.5" />
                New Agent
              </button>
            </div>
          </div>

          {importOpen && (
            <div className="space-y-2.5 border-t border-slate-200/80 pt-3 dark:border-white/[0.07]">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-800 dark:text-slate-200">Import Agent JSON</span>
                <button
                  type="button"
                  onClick={() => setImportOpen(false)}
                  aria-label="Close import panel"
                  className="flex h-7 w-7 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-white/10 dark:hover:text-slate-200"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
              <textarea
                rows={4}
                value={importText}
                onChange={(e) => setImportText(e.target.value)}
                placeholder='{"name":"API Monitor","tools":["fetch_url"],"dataSources":[...]}'
                className="w-full rounded-lg border border-slate-200 bg-slate-50 p-2.5 font-mono text-[11px] text-slate-900 outline-none focus:border-slate-400 dark:border-white/10 dark:bg-[#090B10] dark:text-white dark:focus:border-white/30"
              />
              <input
                ref={importFileRef}
                type="file"
                accept=".json,application/json"
                className="hidden"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  const txt = await file.text();
                  setImportText(txt);
                  await handleImportAgentJson(txt);
                  e.target.value = '';
                }}
              />
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => importFileRef.current?.click()}
                  className="inline-flex min-h-[34px] items-center rounded-lg border border-slate-200 bg-white px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-200 whitespace-nowrap"
                >
                  Choose File
                </button>
                <button
                  type="button"
                  disabled={saving || !importText.trim()}
                  onClick={() => handleImportAgentJson()}
                  className="inline-flex min-h-[34px] items-center rounded-lg bg-slate-900 px-3 py-1 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-40 dark:bg-white dark:text-slate-950 dark:hover:bg-slate-200 whitespace-nowrap"
                >
                  Import Spec
                </button>
              </div>
            </div>
          )}

          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter saved agents…"
              className="w-full rounded-lg border border-slate-200 bg-slate-50/70 py-2 pl-8 pr-3 text-xs text-slate-900 outline-none transition-colors focus:border-slate-400 dark:border-white/10 dark:bg-white/[0.03] dark:text-white dark:focus:border-white/25"
            />
          </div>

          {selectedFolderId && (
            <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1 dark:bg-white/[0.05]">
              <button
                type="button"
                onClick={() => setScopeAllProjects(false)}
                className={`flex-1 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                  !scopeAllProjects
                    ? 'bg-white text-slate-900 shadow-sm dark:bg-[#161B26] dark:text-white'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
                }`}
              >
                {folderName(selectedFolderId) || 'Active Project'}
              </button>
              <button
                type="button"
                onClick={() => setScopeAllProjects(true)}
                className={`flex-1 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                  scopeAllProjects
                    ? 'bg-white text-slate-900 shadow-sm dark:bg-[#161B26] dark:text-white'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
                }`}
              >
                All Agents
              </button>
            </div>
          )}
        </div>

        <div className="flex-1 space-y-6 overflow-y-auto p-4">
          {/* Configured Agents */}
          <div>
            <div className="mb-2 flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">Configured Agents</span>
              <span className="font-mono text-xs text-slate-400 tabular-nums">{filteredAgents.length}</span>
            </div>
            {filteredAgents.length === 0 ? (
              <p className="py-3 text-xs text-slate-500 dark:text-slate-400">
                No agents match the current filter. Create one or customize a starter template below.
              </p>
            ) : (
              <div className="space-y-1">
                {filteredAgents.map((a) => {
                  const proj = folderName(a.folder_id);
                  const active = selectedAgentId === a.id;
                  return (
                    <div
                      key={a.id}
                      className={`group flex items-center justify-between gap-2 rounded-lg border px-3 py-2.5 transition-colors ${
                        active
                          ? 'border-slate-300 bg-slate-100/90 dark:border-white/15 dark:bg-white/[0.07]'
                          : 'border-transparent hover:bg-slate-50 dark:hover:bg-white/[0.03]'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => selectAgent(a)}
                        className="min-w-0 flex-1 text-left"
                      >
                        <div className="flex items-center gap-1.5">
                          {a.isDefault ? (
                            <Lock className="h-3.5 w-3.5 shrink-0 text-slate-700 dark:text-slate-200" />
                          ) : (
                            <Bot className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                          )}
                          <span className="truncate text-xs font-semibold text-slate-900 dark:text-white">
                            {a.name}
                          </span>
                          {!a.enabled && !a.isDefault && (
                            <span className="text-[11px] text-slate-400">· Off</span>
                          )}
                        </div>
                        <div className="mt-0.5 truncate font-mono text-[11px] text-slate-500 tabular-nums dark:text-slate-400">
                          {a.isDefault ? 'Locked default · ' : ''}
                          {providerLabel(a.provider_id)} · {a.tools.length} tools
                          {proj ? ` · ${proj}` : ''}
                        </div>
                      </button>

                      <div className="flex shrink-0 items-center gap-0.5">
                        <button
                          type="button"
                          onClick={() => {
                            selectAgent(a);
                            setActiveTab('run');
                          }}
                          aria-label={`Open ${a.name} test runner`}
                          title="Open Test & Run"
                          className="flex h-8 w-8 items-center justify-center rounded-md text-slate-400 opacity-85 transition-opacity hover:bg-white hover:text-slate-900 dark:hover:bg-white/10 dark:hover:text-white lg:opacity-0 lg:group-hover:opacity-100"
                        >
                          <Play className="h-3.5 w-3.5" />
                        </button>
                        {!a.isDefault && (
                          <button
                            type="button"
                            onClick={() => handleDeleteAgent(a)}
                            aria-label={`Delete ${a.name}`}
                            title="Delete agent"
                            className="flex h-8 w-8 items-center justify-center rounded-md text-slate-400 opacity-85 transition-opacity hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/40 dark:hover:text-rose-400 lg:opacity-0 lg:group-hover:opacity-100"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Starter Templates */}
          <div className="border-t border-slate-200/80 pt-5 dark:border-white/[0.07]">
            <div className="mb-2 flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">Starter Templates</span>
              <span className="font-mono text-xs text-slate-400 tabular-nums">{filteredTemplates.length}</span>
            </div>
            <input
              value={templateFilter}
              onChange={(e) => setTemplateFilter(e.target.value)}
              placeholder="Search templates…"
              className="mb-3 w-full rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2 text-xs text-slate-900 outline-none transition-colors focus:border-slate-400 dark:border-white/10 dark:bg-white/[0.03] dark:text-white dark:focus:border-white/25"
            />
            <div className="divide-y divide-slate-200/70 dark:divide-white/[0.06]">
              {filteredTemplates.map((tpl) => (
                <div key={tpl.key} className="py-3 first:pt-1">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate text-xs font-semibold text-slate-900 dark:text-white">{tpl.name}</div>
                      <p className="mt-0.5 line-clamp-1 text-[11px] text-slate-500 dark:text-slate-400">{tpl.role}</p>
                      <p className="mt-1 font-mono text-[11px] text-slate-400 tabular-nums dark:text-slate-500">
                        {tpl.tools.length} tools · max {tpl.max_steps} steps
                      </p>
                    </div>
                  </div>
                  <div className="mt-2.5 flex items-center gap-2">
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => handleCreateFromTemplate(tpl)}
                      className="inline-flex min-h-[34px] flex-1 items-center justify-center gap-1 rounded-md bg-slate-900 px-3 py-1 text-[11px] font-medium text-white transition-colors hover:bg-slate-800 disabled:opacity-50 dark:bg-white dark:text-slate-950 dark:hover:bg-slate-200 whitespace-nowrap"
                    >
                      <Plus className="h-3 w-3" />
                      Create Agent
                    </button>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => handleLoadTemplateInDraft(tpl)}
                      className="inline-flex min-h-[34px] items-center rounded-md border border-slate-200 bg-white px-3 py-1 text-[11px] font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-200 dark:hover:bg-white/10 whitespace-nowrap"
                    >
                      Customize
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </aside>

      {/* Main Workbench */}
      <div
        className={`min-w-0 flex-1 flex-col overflow-hidden bg-white lg:flex dark:bg-[#090B10] ${
          mobilePane === 'detail' ? 'flex' : 'hidden'
        }`}
      >
        {/* Workbench Top Bar */}
        <div className="flex flex-col gap-3 border-b border-slate-200/80 bg-white px-4 py-3.5 sm:px-6 lg:flex-row lg:flex-wrap lg:items-center lg:justify-between lg:gap-6 dark:border-white/[0.07] dark:bg-[#090B10]">
          <div className="min-w-0 flex-1">
            <div className="mb-2 flex items-center justify-between gap-2 lg:hidden">
              <button
                type="button"
                onClick={() => setMobilePane('list')}
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-200 whitespace-nowrap"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                All Agents ({agents.length})
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {draft.isDefault ? (
                <Lock className="h-4 w-4 shrink-0 text-slate-700 dark:text-slate-200" />
              ) : (
                <Bot className="h-4 w-4 shrink-0 text-slate-700 dark:text-slate-200" />
              )}
              <h3 className="truncate font-display text-lg font-bold tracking-tight text-slate-900 dark:text-white">
                {draft.name.trim() || 'New Custom Agent'}
              </h3>
              {draft.isDefault && (
                <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  · Locked default mode
                </span>
              )}
              {hasUnsavedChanges && (
                <span className="inline-flex items-center gap-1 text-xs font-medium text-amber-600 dark:text-amber-400">
                  <AlertTriangle className="h-3.5 w-3.5" />
                  Unsaved edits
                </span>
              )}
            </div>
            <p className="mt-0.5 truncate font-mono text-xs text-slate-500 tabular-nums dark:text-slate-400">
              {providerLabel(draft.provider_id)} · {draft.model.trim() || 'Intent-routed model'} · {draft.tools.length} tools ·{' '}
              {draft.dataSources.length} data sources
              {folderName(draft.folder_id) ? ` · ${folderName(draft.folder_id)}` : ''}
            </p>
          </div>

          <div className="flex w-full flex-wrap items-center gap-2 lg:w-auto lg:shrink-0">
            <div className="flex max-w-full items-center gap-1 overflow-x-auto rounded-lg bg-slate-100 p-1 [scrollbar-width:none] dark:bg-white/[0.05]">
              <button
                type="button"
                onClick={() => setActiveTab('builder')}
                className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  activeTab === 'builder'
                    ? 'bg-white text-slate-900 shadow-sm dark:bg-[#161B26] dark:text-white'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
                }`}
              >
                <Sliders className="h-3.5 w-3.5" />
                Builder
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('run')}
                className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  activeTab === 'run'
                    ? 'bg-white text-slate-900 shadow-sm dark:bg-[#161B26] dark:text-white'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
                }`}
              >
                <Play className="h-3.5 w-3.5" />
                Test & Run
              </button>
              <button
                type="button"
                disabled={!selectedAgentId}
                onClick={() => setActiveTab('history')}
                className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 disabled:opacity-40 ${
                  activeTab === 'history'
                    ? 'bg-white text-slate-900 shadow-sm dark:bg-[#161B26] dark:text-white'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
                }`}
              >
                <History className="h-3.5 w-3.5" />
                Run History{selectedAgentId && runs.length > 0 ? ` (${runs.length})` : ''}
              </button>
            </div>

            <button
              type="button"
              onClick={handleExportAgentJson}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-200 dark:hover:bg-white/10 whitespace-nowrap shrink-0"
            >
              <Download className="h-3.5 w-3.5" />
              Export JSON
            </button>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-6 sm:px-8 sm:py-8">
          <div className="mx-auto max-w-4xl">
            {/* BUILDER TAB */}
            {activeTab === 'builder' && (
              <form onSubmit={handleSaveAgent} className="divide-y divide-slate-200/80 dark:divide-white/[0.08]">
                {/* 01. Identity, Instructions & Model Routing */}
                <section className="space-y-6 pb-8">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <h4 className="font-display text-base font-semibold tracking-tight text-slate-900 dark:text-white">
                        01. Identity &amp; Model Routing
                      </h4>
                      <p className="mt-1 text-xs leading-relaxed text-slate-500 dark:text-slate-400">
                        {draft.isDefault
                          ? 'Primary Agentic AI orchestrates tools and model failover across every workspace.'
                          : 'Define system behavior, workspace scope, and model failover order.'}
                      </p>
                    </div>
                    {hasUnsavedChanges && selectedAgent && (
                      <button
                        type="button"
                        onClick={resetUnsavedChanges}
                        className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-50 dark:border-white/10 dark:text-slate-300 dark:hover:bg-white/[0.05] whitespace-nowrap"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        Reset Edits
                      </button>
                    )}
                  </div>

                  {draft.isDefault && (
                    <DefaultAgentModelsCard
                      onOpenApiManager={() => onAppAction({ action: 'switch_view', payload: { view: 'api' } })}
                    />
                  )}

                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                    <div>
                      <label className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-slate-300">
                        Agent Name {draft.isDefault ? '(Locked)' : ''}
                      </label>
                      <input
                        required
                        readOnly={draft.isDefault}
                        value={draft.name}
                        onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
                        placeholder="e.g. Technical Research Analyst"
                        className={`w-full rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-900 outline-none focus:border-slate-500 dark:border-white/10 dark:text-white dark:focus:border-white/30 ${
                          draft.isDefault
                            ? 'cursor-not-allowed bg-slate-100/80 dark:bg-white/[0.03]'
                            : 'bg-white dark:bg-white/[0.04]'
                        }`}
                      />
                    </div>
                    <div>
                      <label className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-slate-300">
                        Role Summary
                      </label>
                      <input
                        value={draft.role}
                        onChange={(e) => setDraft((d) => ({ ...d, role: e.target.value }))}
                        placeholder="Short specialization shown to planner"
                        className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-slate-500 dark:border-white/10 dark:bg-white/[0.04] dark:text-white dark:focus:border-white/30"
                      />
                    </div>
                    <div>
                      <label className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-slate-300">
                        Project Workspace
                      </label>
                      <select
                        value={draft.folder_id || ''}
                        onChange={(e) => setDraft((d) => ({ ...d, folder_id: e.target.value || null }))}
                        className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-slate-500 dark:border-white/10 dark:bg-[#10141E] dark:text-white dark:focus:border-white/30"
                      >
                        <option value="">Global (All Workspaces)</option>
                        {folders.map((f) => (
                          <option key={f.id} value={f.id}>
                            {f.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div>
                    <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                      <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                        System Instructions
                      </label>
                      <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                        {draft.system_prompt.length} chars
                      </span>
                    </div>
                    <textarea
                      rows={5}
                      value={draft.system_prompt}
                      onChange={(e) => setDraft((d) => ({ ...d, system_prompt: e.target.value }))}
                      placeholder="Define reasoning discipline, tool usage rules, output format, and domain guardrails…"
                      className="w-full rounded-xl border border-slate-200 bg-white p-3.5 text-sm leading-relaxed text-slate-900 outline-none focus:border-slate-500 dark:border-white/10 dark:bg-white/[0.03] dark:text-white dark:focus:border-white/30"
                    />
                    <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                      <span className="mr-1 text-xs text-slate-400">Append rule:</span>
                      {PROMPT_SNIPPETS.map((snip) => (
                        <button
                          key={snip.label}
                          type="button"
                          onClick={() => appendInstructionSnippet(snip.text)}
                          className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-medium text-slate-700 transition-colors hover:border-slate-400 hover:bg-white dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-300 dark:hover:border-white/25 whitespace-nowrap"
                        >
                          + {snip.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-12">
                    <div className="sm:col-span-5">
                      <label className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-slate-300">
                        Provider Routing
                      </label>
                      <select
                        value={draft.provider_id}
                        onChange={(e) => setDraft((d) => ({ ...d, provider_id: e.target.value, model: '' }))}
                        className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-slate-500 dark:border-white/10 dark:bg-[#10141E] dark:text-white dark:focus:border-white/30"
                      >
                        <option value="auto">Intent-Based Auto-Router + Failover</option>
                        {providers
                          .filter((p) => p.enabled)
                          .map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name} ({p.defaultModel})
                            </option>
                          ))}
                      </select>
                    </div>

                    <div className="sm:col-span-4">
                      <label className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-slate-300">
                        Model Override
                      </label>
                      <div className="flex gap-1.5">
                        <select
                          value={activeProviderModels.includes(draft.model) ? draft.model : ''}
                          onChange={(e) => setDraft((d) => ({ ...d, model: e.target.value }))}
                          aria-label="Choose provider model"
                          className="w-1/2 rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs text-slate-900 outline-none focus:border-slate-500 dark:border-white/10 dark:bg-[#10141E] dark:text-white dark:focus:border-white/30"
                        >
                          <option value="">Auto by intent</option>
                          {activeProviderModels.map((m) => (
                            <option key={m} value={m}>
                              {m}
                            </option>
                          ))}
                        </select>
                        <input
                          value={draft.model}
                          onChange={(e) => setDraft((d) => ({ ...d, model: e.target.value }))}
                          placeholder="Custom model ID"
                          className="w-1/2 rounded-lg border border-slate-200 bg-white px-2.5 py-2 font-mono text-xs text-slate-900 outline-none focus:border-slate-500 dark:border-white/10 dark:bg-white/[0.04] dark:text-white dark:focus:border-white/30"
                        />
                      </div>
                    </div>

                    <div className="sm:col-span-3">
                      <label className="mb-1.5 block text-xs font-medium text-slate-700 dark:text-slate-300">
                        Max Steps (1–8)
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={8}
                        value={draft.max_steps}
                        onChange={(e) => setDraft((d) => ({ ...d, max_steps: Number(e.target.value) }))}
                        className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-sm text-slate-900 tabular-nums outline-none focus:border-slate-500 dark:border-white/10 dark:bg-white/[0.04] dark:text-white dark:focus:border-white/30"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-4 pt-2 sm:grid-cols-2">
                    <div>
                      <div className="mb-1.5 flex items-center justify-between text-xs">
                        <label className="font-medium text-slate-700 dark:text-slate-300">Temperature</label>
                        <span className="font-mono text-slate-700 tabular-nums dark:text-slate-200">
                          {draft.temperature.toFixed(2)}
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={1.2}
                        step={0.05}
                        value={draft.temperature}
                        onChange={(e) => setDraft((d) => ({ ...d, temperature: Number(e.target.value) }))}
                        className="w-full accent-slate-900 dark:accent-white"
                      />
                    </div>
                    <div className="flex items-center sm:justify-end">
                      <label
                        className={`inline-flex min-h-[40px] items-center gap-2 text-xs text-slate-700 dark:text-slate-300 ${
                          draft.isDefault ? 'cursor-not-allowed opacity-75' : 'cursor-pointer'
                        }`}
                      >
                        <input
                          type="checkbox"
                          className="h-4 w-4 rounded accent-slate-900 dark:accent-white"
                          disabled={draft.isDefault}
                          checked={draft.isDefault ? true : draft.enabled}
                          onChange={(e) => setDraft((d) => ({ ...d, enabled: e.target.checked }))}
                        />
                        <span>
                          {draft.isDefault
                            ? 'Permanent primary agent (always enabled)'
                            : 'Enable agent for manual & scheduled runs'}
                        </span>
                      </label>
                    </div>
                  </div>
                </section>

                {/* 02. API & Data-Source Bindings */}
                <section className="space-y-5 py-8">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <h4 className="flex items-center gap-2 font-display text-base font-semibold tracking-tight text-slate-900 dark:text-white">
                        <Database className="h-4 w-4 text-slate-500 dark:text-slate-400" />
                        02. Bound APIs &amp; Data Sources
                      </h4>
                      <p className="mt-1 text-xs leading-relaxed text-slate-500 dark:text-slate-400">
                        Attach live HTTPS endpoints or documentation URLs for <span className="font-mono">fetch_url</span> and verify responses before running.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={addDataSourceRow}
                      className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-200 dark:hover:bg-white/10 whitespace-nowrap"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      Add Data Source
                    </button>
                  </div>

                  {draft.dataSources.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-slate-200 px-4 py-5 text-xs text-slate-500 dark:border-white/10 dark:text-slate-400">
                      No external API or feed bound yet. Add an HTTPS source to inject endpoint specs into the agent prompt and test connectivity live.
                    </div>
                  ) : (
                    <div className="divide-y divide-slate-200/80 rounded-xl border border-slate-200/80 dark:divide-white/[0.07] dark:border-white/[0.08]">
                      {draft.dataSources.map((src, idx) => {
                        const key = src.id || String(idx);
                        const result = sourceTests[key];
                        return (
                          <div key={key} className="space-y-3 p-3.5">
                            <div className="grid grid-cols-1 gap-2 sm:grid-cols-12">
                              <input
                                value={src.label}
                                onChange={(e) => updateDataSource(idx, { label: e.target.value })}
                                placeholder="Label (e.g. Status API)"
                                className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 outline-none focus:border-slate-500 sm:col-span-3 dark:border-white/10 dark:bg-white/[0.04] dark:text-white"
                              />
                              <select
                                value={src.kind}
                                onChange={(e) =>
                                  updateDataSource(idx, { kind: e.target.value as AgentDataSource['kind'] })
                                }
                                className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs text-slate-900 outline-none focus:border-slate-500 sm:col-span-2 dark:border-white/10 dark:bg-[#10141E] dark:text-white"
                              >
                                <option value="rest_api">REST API</option>
                                <option value="webhook">Webhook</option>
                                <option value="rss_feed">RSS / Feed</option>
                                <option value="docs">Docs URL</option>
                              </select>
                              <input
                                value={src.url}
                                onChange={(e) => updateDataSource(idx, { url: e.target.value })}
                                placeholder="https://api.example.com/v1/status"
                                className="rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-xs text-slate-900 outline-none focus:border-slate-500 sm:col-span-4 dark:border-white/10 dark:bg-white/[0.04] dark:text-white"
                              />
                              <input
                                value={src.description || ''}
                                onChange={(e) => updateDataSource(idx, { description: e.target.value })}
                                placeholder="Usage notes"
                                className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 outline-none focus:border-slate-500 sm:col-span-2 dark:border-white/10 dark:bg-white/[0.04] dark:text-white"
                              />
                              <div className="flex items-center gap-1.5 sm:col-span-1 sm:justify-end">
                                <button
                                  type="button"
                                  disabled={result?.testing || !src.url.trim()}
                                  onClick={() => handleTestDataSource(idx)}
                                  aria-label={`Test ${src.label || 'data source'}`}
                                  title="Test HTTPS endpoint"
                                  className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-40 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-200"
                                >
                                  {result?.testing ? (
                                    <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                                  ) : (
                                    <ExternalLink className="h-3.5 w-3.5" />
                                  )}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => removeDataSource(idx)}
                                  aria-label="Remove data source"
                                  title="Remove source"
                                  className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-rose-200 bg-white text-rose-600 hover:bg-rose-50 dark:border-rose-900/50 dark:bg-white/[0.04] dark:text-rose-400"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            </div>

                            {result && !result.testing && (
                              <div
                                className={`rounded-lg border p-3 text-xs ${
                                  result.ok
                                    ? 'border-emerald-200 bg-emerald-50/60 text-emerald-900 dark:border-emerald-900/50 dark:bg-emerald-950/25 dark:text-emerald-200'
                                    : 'border-rose-200 bg-rose-50/60 text-rose-900 dark:border-rose-900/50 dark:bg-rose-950/25 dark:text-rose-200'
                                }`}
                              >
                                <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] tabular-nums">
                                  {result.ok ? (
                                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                                  ) : (
                                    <XCircle className="h-3.5 w-3.5 shrink-0 text-rose-600 dark:text-rose-400" />
                                  )}
                                  <span className="font-semibold">
                                    {result.ok
                                      ? `HTTP ${result.status} ${result.statusText || 'OK'}`
                                      : result.error || `HTTP ${result.status || 'Error'}`}
                                  </span>
                                  {typeof result.latencyMs === 'number' && (
                                    <>
                                      <span aria-hidden="true">·</span>
                                      <span>{result.latencyMs}ms</span>
                                    </>
                                  )}
                                  {result.contentType && (
                                    <>
                                      <span aria-hidden="true">·</span>
                                      <span className="truncate">{result.contentType}</span>
                                    </>
                                  )}
                                </div>
                                {result.preview && (
                                  <pre className="mt-2 max-h-28 overflow-auto whitespace-pre-wrap rounded bg-white/80 p-2 font-mono text-[11px] text-slate-800 dark:bg-[#090B10] dark:text-slate-200">
                                    {result.preview}
                                  </pre>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>

                {/* 03. Tool Permissions & Human Approval Gates */}
                <section className="space-y-4 py-8">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <h4 className="font-display text-base font-semibold tracking-tight text-slate-900 dark:text-white">
                        03. Tool Permissions &amp; Approval Gates
                      </h4>
                      <p className="mt-1 text-xs leading-relaxed text-slate-500 dark:text-slate-400">
                        Control which tools run automatically in-process. Risky device and outbound actions always pause for approval.
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => applyToolPreset('recommended')}
                        className="rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-white/10 dark:text-slate-200 dark:hover:bg-white/[0.05] whitespace-nowrap"
                      >
                        Recommended Safe
                      </button>
                      <button
                        type="button"
                        onClick={() => applyToolPreset('all_safe')}
                        className="rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-white/10 dark:text-slate-200 dark:hover:bg-white/[0.05] whitespace-nowrap"
                      >
                        All Safe
                      </button>
                      <button
                        type="button"
                        onClick={() => applyToolPreset('minimal')}
                        className="rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-white/10 dark:text-slate-200 dark:hover:bg-white/[0.05] whitespace-nowrap"
                      >
                        Minimal
                      </button>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex max-w-full items-center gap-1 overflow-x-auto rounded-lg bg-slate-100 p-1 [scrollbar-width:none] dark:bg-white/[0.05]">
                      {(
                        [
                          ['all', 'All'],
                          ['web_code', 'Web & Code'],
                          ['memory_projects', 'Memory & Projects'],
                          ['automation_app', 'Automation & App'],
                          ['gated', 'Gated Outbound'],
                        ] as const
                      ).map(([cat, label]) => (
                        <button
                          key={cat}
                          type="button"
                          onClick={() => setToolCategory(cat)}
                          className={`rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                            toolCategory === cat
                              ? 'bg-white text-slate-900 shadow-sm dark:bg-[#161B26] dark:text-white'
                              : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>

                    <div className="flex items-center gap-3">
                      <input
                        value={toolSearch}
                        onChange={(e) => setToolSearch(e.target.value)}
                        placeholder="Search tools…"
                        className="w-44 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-900 outline-none focus:border-slate-500 dark:border-white/10 dark:bg-white/[0.04] dark:text-white"
                      />
                      <span className="font-mono text-xs text-slate-500 tabular-nums dark:text-slate-400">
                        {draft.tools.length}/{toolCatalog.length} enabled
                      </span>
                    </div>
                  </div>

                  <div className="divide-y divide-slate-200/80 border-t border-slate-200/80 dark:divide-white/[0.06] dark:border-white/[0.07]">
                    {filteredTools.map((t) => {
                      const isAllowed = draft.tools.includes(t.id);
                      const alwaysRisky = t.risky || RISKY_TOOL_IDS.has(t.id);
                      const isApprovedGated = alwaysRisky || draft.approvalTools.includes(t.id);
                      return (
                        <div key={t.id} className="flex min-h-[48px] flex-wrap items-center justify-between gap-3 py-3 text-xs">
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-semibold text-slate-900 dark:text-white">{t.label}</span>
                              <span className="font-mono text-[11px] text-slate-400">{t.id}</span>
                              {alwaysRisky && (
                                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-600 dark:text-amber-400">
                                  <ShieldAlert className="h-3 w-3" />
                                  Gated
                                </span>
                              )}
                            </div>
                            <p className="mt-0.5 text-slate-500 dark:text-slate-400">{t.description}</p>
                          </div>

                          <div className="flex shrink-0 items-center gap-5">
                            <label className="inline-flex min-h-[36px] cursor-pointer items-center gap-2 text-slate-700 dark:text-slate-200">
                              <input
                                type="checkbox"
                                className="h-4 w-4 rounded accent-slate-900 dark:accent-white"
                                checked={isAllowed}
                                onChange={() => toggleAllowedTool(t.id)}
                              />
                              <span>Allow</span>
                            </label>
                            <label
                              className={`inline-flex min-h-[36px] items-center gap-2 ${
                                alwaysRisky
                                  ? 'cursor-not-allowed text-amber-600 dark:text-amber-400'
                                  : 'cursor-pointer text-slate-600 dark:text-slate-300'
                              }`}
                            >
                              <input
                                type="checkbox"
                                className="h-4 w-4 rounded accent-slate-900 dark:accent-white"
                                checked={isApprovedGated}
                                disabled={alwaysRisky}
                                onChange={() => toggleApprovalTool(t.id)}
                              />
                              <span>Require Approval</span>
                            </label>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>

                {/* Save & Workflow Actions Footer */}
                <section className="space-y-4 pt-6">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="submit"
                        disabled={saving || !draft.name.trim()}
                        className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg bg-slate-900 px-5 py-2 text-xs font-semibold text-white transition-colors hover:bg-slate-800 disabled:opacity-40 dark:bg-white dark:text-slate-950 dark:hover:bg-slate-200 whitespace-nowrap"
                      >
                        <Check className="h-3.5 w-3.5" />
                        {saving ? 'Saving…' : selectedAgentId ? 'Save Changes' : 'Create Agent'}
                      </button>
                      <button
                        type="button"
                        disabled={!draft.name.trim()}
                        onClick={() => setActiveTab('run')}
                        className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-40 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-200 dark:hover:bg-white/10 whitespace-nowrap"
                      >
                        <Play className="h-3.5 w-3.5" />
                        Open Test Runner
                      </button>
                      {selectedAgentId && (
                        <button
                          type="button"
                          disabled={saving}
                          onClick={handleDuplicate}
                          className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-200 dark:hover:bg-white/10 whitespace-nowrap"
                        >
                          <Copy className="h-3.5 w-3.5" />
                          Duplicate
                        </button>
                      )}
                    </div>

                    {selectedAgentId && (
                      <button
                        type="button"
                        onClick={() => setPromoteOpen((v) => !v)}
                        className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg border border-slate-300 bg-slate-50 px-4 py-2 text-xs font-medium text-slate-800 transition-colors hover:bg-slate-100 dark:border-white/15 dark:bg-white/[0.05] dark:text-slate-100 dark:hover:bg-white/10 whitespace-nowrap"
                      >
                        <CalendarClock className="h-3.5 w-3.5" />
                        Promote to Automation
                      </button>
                    )}
                  </div>

                  {promoteOpen && selectedAgentId && (
                    <div className="space-y-3 rounded-xl border border-slate-200/90 bg-slate-50/70 p-4 dark:border-white/[0.08] dark:bg-white/[0.025]">
                      <div className="text-xs font-semibold text-slate-900 dark:text-white">
                        Promote “{draft.name}” to Scheduled Automation
                      </div>
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                        <div>
                          <label className="mb-1 block text-xs text-slate-600 dark:text-slate-300">Schedule</label>
                          <input
                            value={promoteSchedule}
                            onChange={(e) => setPromoteSchedule(e.target.value)}
                            placeholder="Daily 08:00"
                            className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 outline-none dark:border-white/10 dark:bg-[#090B10] dark:text-white"
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-xs text-slate-600 dark:text-slate-300">Connected App</label>
                          <select
                            value={promoteIntegration}
                            onChange={(e) => setPromoteIntegration(e.target.value as AutomationIntegration)}
                            className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 outline-none dark:border-white/10 dark:bg-[#10141E] dark:text-white"
                          >
                            <option value="none">In-App Log Only</option>
                            <option value="whatsapp">WhatsApp</option>
                            <option value="google_calendar">Google Calendar</option>
                            <option value="gmail">Gmail</option>
                            <option value="slack">Slack</option>
                            <option value="notion">Notion</option>
                            <option value="webhook">HTTPS Webhook</option>
                          </select>
                        </div>
                        <div>
                          <label className="mb-1 block text-xs text-slate-600 dark:text-slate-300">
                            Recurring Task Prompt
                          </label>
                          <input
                            value={promotePrompt}
                            onChange={(e) => setPromotePrompt(e.target.value)}
                            placeholder="What should this agent execute?"
                            className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 outline-none dark:border-white/10 dark:bg-[#090B10] dark:text-white"
                          />
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={promoting || !promotePrompt.trim()}
                          onClick={handlePromoteToAutomation}
                          className="inline-flex min-h-[36px] items-center rounded-lg bg-slate-900 px-4 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-40 dark:bg-white dark:text-slate-950 dark:hover:bg-slate-200 whitespace-nowrap"
                        >
                          {promoting ? 'Creating…' : 'Create Automation'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setPromoteOpen(false)}
                          className="inline-flex min-h-[36px] items-center rounded-lg border border-slate-200 bg-white px-3.5 py-1.5 text-xs text-slate-600 dark:border-white/10 dark:bg-transparent dark:text-slate-300 whitespace-nowrap"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}
                </section>
              </form>
            )}

            {/* TEST & RUN TAB */}
            {activeTab === 'run' && (
              <div className="space-y-8">
                <section className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                    <span>
                      Target:{' '}
                      <strong className="text-slate-900 dark:text-white">
                        {draft.name.trim() || 'Unsaved Draft'}
                      </strong>{' '}
                      · Max {draft.max_steps} steps · Temp {draft.temperature.toFixed(2)} · {draft.tools.length} tools
                      {hasUnsavedChanges ? ' · Saves edits automatically on run' : ''}
                    </span>
                    {runMeta && <span className="font-mono tabular-nums">{runMeta}</span>}
                  </div>

                  {/* Quick Context-Aware Sample Goals */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="mr-1 text-xs text-slate-400">Quick tests:</span>
                    {quickPrompts.map((qp) => (
                      <button
                        key={qp.label}
                        type="button"
                        onClick={() => setGoalInput(qp.goal)}
                        className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:border-slate-400 hover:bg-white dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-200 dark:hover:border-white/25 whitespace-nowrap"
                      >
                        {qp.label}
                      </button>
                    ))}
                  </div>

                  <textarea
                    rows={3}
                    value={goalInput}
                    onChange={(e) => setGoalInput(e.target.value)}
                    placeholder="Enter a multi-step goal for this agent to plan and execute directly in-process…"
                    className="w-full rounded-xl border border-slate-200 bg-white p-3.5 text-sm text-slate-900 outline-none focus:border-slate-500 dark:border-white/10 dark:bg-white/[0.03] dark:text-white dark:focus:border-white/30"
                  />

                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <span className="min-w-0 truncate text-xs text-slate-500 dark:text-slate-400">
                      Permitted tools: {draft.tools.length ? draft.tools.join(', ') : 'none (direct answer)'}
                    </span>
                    <div className="flex shrink-0 items-center gap-2">
                      {running ? (
                        <button
                          type="button"
                          onClick={() => abortRef.current?.abort()}
                          className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-500 whitespace-nowrap"
                        >
                          <Square className="h-3.5 w-3.5" />
                          Stop Run
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={!goalInput.trim() || (!selectedAgentId && !draft.name.trim())}
                          onClick={() => runAgentGoal(goalInput)}
                          className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-slate-900 px-5 py-2 text-xs font-semibold text-white transition-colors hover:bg-slate-800 disabled:opacity-40 dark:bg-white dark:text-slate-950 dark:hover:bg-slate-200 whitespace-nowrap"
                        >
                          <Play className="h-3.5 w-3.5" />
                          {hasUnsavedChanges ? 'Save & Run Agent' : 'Run Agent'}
                        </button>
                      )}
                    </div>
                  </div>
                </section>

                {runError && (
                  <div className="space-y-1.5 rounded-xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/30 dark:text-rose-300">
                    <div className="flex items-start gap-2.5 font-semibold">
                      <XCircle className="mt-0.5 h-4 w-4 shrink-0" />
                      <span>Execution Debug Error: {runError}</span>
                    </div>
                    <p className="pl-6 text-[11px] text-rose-600/90 dark:text-rose-300/80">
                      Check API Manager credentials or switch Provider Routing to Intent-Based Auto-Router for automated failover.
                    </p>
                  </div>
                )}

                {/* Execution & Debug Logs */}
                {steps.length > 0 && (
                  <section className="space-y-4 border-t border-slate-200/80 pt-6 dark:border-white/[0.08]">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex flex-wrap items-center gap-3 text-xs">
                        <span className="font-display text-sm font-semibold text-slate-900 dark:text-white">
                          Execution Trace
                        </span>
                        <span className="font-mono text-slate-500 tabular-nums dark:text-slate-400">
                          {steps.length} events · {steps.filter((s) => s.kind === 'tool_error').length} errors
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1 dark:bg-white/[0.05]">
                          {(
                            [
                              ['all', 'All'],
                              ['tools', 'Tools'],
                              ['errors', 'Errors & Failover'],
                            ] as const
                          ).map(([k, label]) => (
                            <button
                              key={k}
                              type="button"
                              onClick={() => setStepFilter(k)}
                              className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                                stepFilter === k
                                  ? 'bg-white text-slate-900 shadow-sm dark:bg-[#161B26] dark:text-white'
                                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400'
                              }`}
                            >
                              {label}
                            </button>
                          ))}
                        </div>
                        <button
                          type="button"
                          onClick={copyTraceJson}
                          className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-white/10 dark:text-slate-200 dark:hover:bg-white/[0.05] whitespace-nowrap"
                        >
                          <Copy className="h-3.5 w-3.5" />
                          Copy Trace
                        </button>
                      </div>
                    </div>

                    <div className="divide-y divide-slate-200/80 rounded-xl border border-slate-200/80 dark:divide-white/[0.07] dark:border-white/[0.08]">
                      {filteredSteps.map((s, idx) => (
                        <div
                          key={idx}
                          className={`p-3.5 text-xs ${
                            s.kind === 'tool_error'
                              ? 'bg-rose-50/40 dark:bg-rose-950/20'
                              : s.kind === 'failover'
                                ? 'bg-amber-50/40 dark:bg-amber-950/20'
                                : 'bg-transparent'
                          }`}
                        >
                          <div className="mb-1 flex flex-wrap items-center gap-2 text-slate-500 dark:text-slate-400">
                            <span className="font-mono font-semibold text-slate-800 tabular-nums dark:text-slate-200">
                              Step {s.step || '·'}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>{s.kind.replace('_', ' ')}</span>
                            {s.tool && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="font-mono text-slate-800 dark:text-slate-200">{s.tool}</span>
                              </>
                            )}
                            {typeof s.durationMs === 'number' && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="font-mono tabular-nums">{s.durationMs}ms</span>
                              </>
                            )}
                            {s.timestamp && (
                              <span className="ml-auto font-mono text-[11px] tabular-nums">
                                {new Date(s.timestamp).toLocaleTimeString()}
                              </span>
                            )}
                          </div>
                          {s.text && <p className="text-slate-700 dark:text-slate-300">{s.text}</p>}
                          {s.args && (
                            <pre className="mt-2 overflow-x-auto rounded-lg bg-slate-50 p-2.5 font-mono text-[11px] text-slate-800 dark:bg-white/[0.04] dark:text-slate-200">
                              {JSON.stringify(s.args, null, 2)}
                            </pre>
                          )}
                          {s.output && (
                            <pre className="mt-2 max-h-60 overflow-auto whitespace-pre-wrap rounded-lg bg-emerald-50/70 p-2.5 font-mono text-[11px] text-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200">
                              {s.output}
                            </pre>
                          )}
                          {s.error && (
                            <div className="mt-2 space-y-1">
                              <p className="font-mono text-rose-600 dark:text-rose-400">{s.error}</p>
                              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                                Debug tip: Verify tool parameters, bound HTTPS data-source URLs, and enabled tools in Builder.
                              </p>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </section>
                )}

                {/* Human-in-the-loop Approval Gate */}
                {pendingApproval && (
                  <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 dark:border-amber-700/70 dark:bg-amber-950/30">
                    <div className="flex items-start gap-3">
                      <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-amber-600 dark:text-amber-400" />
                      <div className="flex-1">
                        <p className="text-sm font-semibold text-amber-900 dark:text-amber-100">
                          Approval required: {pendingApproval.tool}
                        </p>
                        <p className="mt-1 text-xs text-amber-800 dark:text-amber-200">{pendingApproval.reason}</p>
                        <pre className="mt-2 overflow-x-auto rounded-lg bg-white/80 p-2.5 font-mono text-xs text-slate-900 dark:bg-[#090B10] dark:text-slate-100">
                          {JSON.stringify(pendingApproval.args, null, 2)}
                        </pre>
                        <div className="mt-3 flex gap-2">
                          <button
                            type="button"
                            onClick={() => handleApprovalDecision(true)}
                            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-emerald-500 whitespace-nowrap"
                          >
                            <ShieldCheck className="h-3.5 w-3.5" />
                            Approve & Execute
                          </button>
                          <button
                            type="button"
                            onClick={() => handleApprovalDecision(false)}
                            className="inline-flex min-h-[36px] items-center rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-white/15 dark:bg-white/[0.04] dark:text-slate-200 whitespace-nowrap"
                          >
                            Deny
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {/* Final Output */}
                {finalAnswer && (
                  <section className="space-y-4 border-t border-slate-200/80 pt-6 dark:border-white/[0.08]">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                      <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-600 dark:text-emerald-400">
                        <CheckCircle2 className="h-4 w-4" />
                        Final Result
                      </span>
                      <div className="flex flex-wrap items-center gap-2">
                        {runMeta && <span className="font-mono tabular-nums">{runMeta}</span>}
                        <button
                          type="button"
                          onClick={downloadAnswerMarkdown}
                          className="inline-flex min-h-[32px] items-center gap-1.5 rounded-md border border-slate-200 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 dark:border-white/10 dark:text-slate-200 dark:hover:bg-white/[0.05] whitespace-nowrap"
                        >
                          <Download className="h-3 w-3" />
                          Export MD
                        </button>
                      </div>
                    </div>
                    <MarkdownView
                      content={finalAnswer}
                      onOpenInCodeStudio={onOpenInCodeStudio}
                      onToast={(m) => onToast(m)}
                    />
                  </section>
                )}
              </div>
            )}

            {/* RUN HISTORY TAB */}
            {activeTab === 'history' && selectedAgentId && (
              <div className="space-y-6">
                <section className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200/80 pb-5 dark:border-white/[0.08]">
                  <div className="space-y-1">
                    <div className="font-display text-base font-semibold text-slate-900 dark:text-white">
                      Run History · {draft.name}
                    </div>
                    <div className="font-mono text-xs text-slate-500 tabular-nums dark:text-slate-400">
                      {historyStats.total} runs · {historyStats.completed} completed · {historyStats.errors} errors
                      {historyStats.avgLatencyMs ? ` · Avg ${historyStats.avgLatencyMs}ms` : ''}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      value={historySearch}
                      onChange={(e) => setHistorySearch(e.target.value)}
                      placeholder="Filter runs…"
                      className="w-40 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-900 outline-none focus:border-slate-500 dark:border-white/10 dark:bg-white/[0.04] dark:text-white"
                    />
                    <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1 dark:bg-white/[0.05]">
                      {(
                        [
                          ['all', 'All'],
                          ['completed', 'Completed'],
                          ['error', 'Errors'],
                        ] as const
                      ).map(([st, label]) => (
                        <button
                          key={st}
                          type="button"
                          onClick={() => setHistoryStatusFilter(st)}
                          className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                            historyStatusFilter === st
                              ? 'bg-white text-slate-900 shadow-sm dark:bg-[#161B26] dark:text-white'
                              : 'text-slate-600 hover:text-slate-900 dark:text-slate-400'
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                    <button
                      type="button"
                      disabled={loadingRuns}
                      onClick={() => fetchRuns(selectedAgentId)}
                      className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-200 whitespace-nowrap"
                    >
                      <RefreshCw className={`h-3.5 w-3.5 ${loadingRuns ? 'animate-spin' : ''}`} />
                      Refresh
                    </button>
                  </div>
                </section>

                {loadingRuns && runs.length === 0 ? (
                  <div className="py-12 text-center text-xs text-slate-500 dark:text-slate-400">
                    Loading run history…
                  </div>
                ) : filteredRuns.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-slate-200 px-6 py-10 text-center text-xs text-slate-500 dark:border-white/10 dark:text-slate-400">
                    {runs.length === 0
                      ? 'No runs recorded yet. Switch to Test & Run to execute this agent.'
                      : 'No runs match the current search or status filter.'}
                  </div>
                ) : (
                  <div className="divide-y divide-slate-200/80 dark:divide-white/[0.07]">
                    {filteredRuns.map((run) => (
                      <div key={run.id} className="space-y-3 py-4 first:pt-1">
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2 text-xs">
                              {run.status === 'completed' ? (
                                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                              ) : run.status === 'error' ? (
                                <XCircle className="h-3.5 w-3.5 shrink-0 text-rose-500" />
                              ) : (
                                <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-500" />
                              )}
                              <span className="font-semibold text-slate-900 dark:text-white">{run.status}</span>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono text-slate-500 tabular-nums">
                                {run.provider_name || 'Auto'} {run.model ? `· ${run.model}` : ''}
                              </span>
                              {run.latency_ms ? (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span className="font-mono text-slate-500 tabular-nums">{run.latency_ms}ms</span>
                                </>
                              ) : null}
                            </div>
                            <p className="mt-1.5 text-sm font-medium text-slate-800 dark:text-slate-200">{run.goal}</p>
                            <div className="mt-1 flex items-center gap-1.5 font-mono text-[11px] text-slate-400 tabular-nums">
                              <Clock className="h-3 w-3" />
                              {new Date(run.created_at).toLocaleString()}
                            </div>
                          </div>

                          <div className="flex shrink-0 items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                setGoalInput(run.goal);
                                runAgentGoal(run.goal);
                              }}
                              className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-slate-200 px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-white/10 dark:text-slate-200 dark:hover:bg-white/[0.05] whitespace-nowrap"
                            >
                              <Play className="h-3 w-3" />
                              Re-run
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteRun(run.id)}
                              aria-label="Delete run log"
                              className="inline-flex h-[34px] w-[34px] items-center justify-center rounded-lg border border-rose-200 text-rose-600 hover:bg-rose-50 dark:border-rose-900/60 dark:text-rose-400"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>

                        {run.error && (
                          <div className="rounded-lg bg-rose-50 p-3 text-xs text-rose-700 dark:bg-rose-950/30 dark:text-rose-300">
                            {run.error}
                          </div>
                        )}

                        {run.steps && run.steps.length > 0 && (
                          <details className="rounded-lg border border-slate-200/80 bg-slate-50/70 p-3 text-xs dark:border-white/[0.07] dark:bg-white/[0.02]">
                            <summary className="cursor-pointer font-medium text-slate-700 dark:text-slate-200">
                              Execution trace ({run.steps.length} events)
                            </summary>
                            <div className="mt-2 space-y-1.5">
                              {run.steps.map((st, idx) => (
                                <div key={idx} className="font-mono text-[11px] text-slate-600 dark:text-slate-300">
                                  <span className="font-semibold">
                                    Step {st.step || '·'} [{st.kind}]
                                  </span>{' '}
                                  {st.tool ? `(${st.tool}) ` : ''}
                                  {typeof st.durationMs === 'number' ? `[${st.durationMs}ms] ` : ''}
                                  {st.text || st.output || st.error || (st.args ? JSON.stringify(st.args) : '')}
                                </div>
                              ))}
                            </div>
                          </details>
                        )}

                        {run.answer && (
                          <details className="rounded-lg border border-slate-200/80 bg-slate-50/70 p-3 text-xs dark:border-white/[0.07] dark:bg-white/[0.02]">
                            <summary className="cursor-pointer font-medium text-slate-700 dark:text-slate-200">
                              Final answer
                            </summary>
                            <div className="mt-2">
                              <MarkdownView
                                content={run.answer}
                                onOpenInCodeStudio={onOpenInCodeStudio}
                                onToast={(m) => onToast(m)}
                              />
                            </div>
                          </details>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
