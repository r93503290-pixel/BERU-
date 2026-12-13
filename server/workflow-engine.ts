import crypto from 'node:crypto';
import { GoogleGenAI, Type, type Content, type FunctionDeclaration } from '@google/genai';
import {
  cleanApiKeyValue,
  formatAiError,
  invokeProviderChat,
  normalizeGeminiModel,
  resolveProviderChainForUser,
} from './ai.ts';
import { findActionDef, findTriggerDef, getConnector } from './connectors/registry.ts';
import { getValidConnectorCredentials } from './connectors/token-vault.ts';
import {
  resolveTemplateValue,
  type RiskCategory,
} from './connectors/types.ts';
import {
  ensureUserSettings,
  getDb,
  logAudit,
  nowIso,
  recordUsage,
  safeJsonParse,
  uid,
} from './db.ts';
import { dispatchUserNotification } from './notifications.ts';
import { broadcastToUser } from './realtime.ts';
import { computeNextRun } from './scheduler.ts';

export interface WorkflowTriggerConfig {
  connectorId: string;
  triggerId: string;
  config: Record<string, unknown>;
  samplePayload?: Record<string, unknown>;
}

export interface WorkflowAgentAllowedTool {
  toolName: string;
  connectorId: string;
  actionId: string;
  description?: string;
  requireApproval?: boolean;
  defaultParams?: Record<string, unknown>;
}

export interface WorkflowAgentConfig {
  enabled: boolean;
  name: string;
  providerId: string;
  model?: string;
  instructions: string;
  language: 'auto' | 'en' | 'bn';
  allowedTools: WorkflowAgentAllowedTool[];
  groundingMode: 'strict_data_only' | 'standard';
  handoffOnUncertainty: boolean;
  handoffTarget?: string;
  maxToolCalls: number;
  temperature?: number;
  timeoutMs?: number;
}

export interface WorkflowStepAction {
  id: string;
  name: string;
  connectorId: string;
  actionId: string;
  inputTemplate: Record<string, unknown>;
  requireApproval?: boolean;
  timeoutMs?: number;
  continueOnError?: boolean;
}

export interface WorkflowReliabilityConfig {
  maxRetries: number;
  retryBackoffMs: number;
  stepTimeoutMs: number;
  rateLimitRpm: number;
  dedupeWindowSec: number;
  notifyOnFailure: boolean;
}

export interface WorkflowDefinition {
  version: number;
  trigger: WorkflowTriggerConfig;
  agent?: WorkflowAgentConfig;
  actions: WorkflowStepAction[];
  reliability: WorkflowReliabilityConfig;
}

export interface WorkflowRow {
  id: string;
  user_id: string;
  name: string;
  description: string;
  language: 'en' | 'bn';
  enabled: number;
  definition_json: string;
  webhook_secret: string;
  trigger_cursor: string;
  next_run_at: string;
  last_run_at: string;
  last_status: string;
  last_error: string;
  created_at: string;
  updated_at: string;
}

export interface PendingWorkflowApproval {
  stepIndex: number;
  stepId: string;
  stepName: string;
  connectorId: string;
  actionId: string;
  riskCategory: RiskCategory | 'manual_gate';
  reason: string;
  affectedSummary: string;
  resolvedInput: Record<string, unknown>;
  requestedAt: string;
}

export interface WorkflowRunRow {
  id: string;
  workflow_id: string;
  user_id: string;
  trigger_type: string;
  idempotency_key: string;
  status: string;
  trigger_payload_json: string;
  context_json: string;
  final_output_json: string;
  pending_approval_json: string;
  resume_step_index: number;
  attempt: number;
  max_attempts: number;
  latency_ms: number;
  error: string;
  started_at: string;
  finished_at: string;
  created_at: string;
  updated_at: string;
}

export interface WorkflowStepLogRow {
  id: string;
  run_id: string;
  workflow_id: string;
  user_id: string;
  step_index: number;
  step_id: string;
  step_name: string;
  step_type: string;
  connector_id: string;
  action_id: string;
  status: string;
  attempt: number;
  input_json: string;
  output_json: string;
  error: string;
  latency_ms: number;
  started_at: string;
  finished_at: string;
}

export interface WorkflowJobRow {
  id: string;
  run_id: string;
  workflow_id: string;
  user_id: string;
  status: string;
  attempt: number;
  max_attempts: number;
  next_run_at: string;
  locked_at: string;
  last_error: string;
  created_at: string;
  updated_at: string;
}

export interface AgentTurnDecision {
  text?: string;
  functionCalls?: Array<{ id?: string; name: string; args: Record<string, unknown> }>;
  tokensIn?: number;
  tokensOut?: number;
  model?: string;
  providerName?: string;
}

export type CustomAgentTurnRunner = (params: {
  systemPrompt: string;
  messages: Array<{ role: 'user' | 'model' | 'tool'; text?: string; toolName?: string; toolCallId?: string; toolResult?: unknown }>;
  declarations: FunctionDeclaration[];
}) => Promise<AgentTurnDecision>;

export interface EngineRuntimeHooks {
  fetchImpl?: typeof fetch;
  runtimeGoogleAccessToken?: string;
  customAgentTurn?: CustomAgentTurnRunner;
}

export const DEFAULT_RELIABILITY: WorkflowReliabilityConfig = {
  maxRetries: 2,
  retryBackoffMs: 1500,
  stepTimeoutMs: 25_000,
  rateLimitRpm: 30,
  dedupeWindowSec: 60,
  notifyOnFailure: true,
};

export function generateWorkflowWebhookSecret(): string {
  return `wfsec_${crypto.randomBytes(24).toString('hex')}`;
}

export function normalizeWorkflowDefinition(raw: unknown): WorkflowDefinition {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const rawTrig = obj.trigger && typeof obj.trigger === 'object' ? (obj.trigger as Record<string, unknown>) : {};
  const connectorId = String(rawTrig.connectorId || 'core').trim();
  const triggerId = String(rawTrig.triggerId || 'manual').trim();
  const triggerConfig =
    rawTrig.config && typeof rawTrig.config === 'object' && !Array.isArray(rawTrig.config)
      ? (rawTrig.config as Record<string, unknown>)
      : {};
  const samplePayload =
    rawTrig.samplePayload && typeof rawTrig.samplePayload === 'object' && !Array.isArray(rawTrig.samplePayload)
      ? (rawTrig.samplePayload as Record<string, unknown>)
      : undefined;

  let agent: WorkflowAgentConfig | undefined;
  if (obj.agent && typeof obj.agent === 'object') {
    const a = obj.agent as Record<string, unknown>;
    const rawTools = Array.isArray(a.allowedTools) ? a.allowedTools : [];
    const allowedTools: WorkflowAgentAllowedTool[] = [];
    for (const item of rawTools) {
      if (!item || typeof item !== 'object') continue;
      const t = item as Record<string, unknown>;
      const cid = String(t.connectorId || '').trim();
      const aid = String(t.actionId || '').trim();
      if (!cid || !aid) continue;
      const toolName = String(t.toolName || `${cid}__${aid}`).replace(/[^a-zA-Z0-9_]/g, '_');
      allowedTools.push({
        toolName,
        connectorId: cid,
        actionId: aid,
        description: typeof t.description === 'string' ? t.description.slice(0, 300) : undefined,
        requireApproval: t.requireApproval === true,
        defaultParams:
          t.defaultParams && typeof t.defaultParams === 'object' && !Array.isArray(t.defaultParams)
            ? (t.defaultParams as Record<string, unknown>)
            : undefined,
      });
    }
    const langVal = a.language === 'bn' || a.language === 'en' ? a.language : 'auto';
    agent = {
      enabled: a.enabled !== false,
      name: String(a.name || 'AI Workflow Agent').trim().slice(0, 80),
      providerId: String(a.providerId || 'auto').trim(),
      model: typeof a.model === 'string' ? a.model.trim() : undefined,
      instructions: String(a.instructions || '').trim().slice(0, 4000),
      language: langVal,
      allowedTools,
      groundingMode: a.groundingMode === 'standard' ? 'standard' : 'strict_data_only',
      handoffOnUncertainty: a.handoffOnUncertainty !== false,
      handoffTarget: typeof a.handoffTarget === 'string' ? a.handoffTarget.trim().slice(0, 120) : '',
      maxToolCalls: Math.min(10, Math.max(1, Number(a.maxToolCalls) || 5)),
      temperature:
        typeof a.temperature === 'number' && Number.isFinite(a.temperature)
          ? Math.min(1, Math.max(0, a.temperature))
          : 0.1,
      timeoutMs: Math.min(60_000, Math.max(2000, Number(a.timeoutMs) || 25_000)),
    };
  }

  const rawActions = Array.isArray(obj.actions) ? obj.actions : [];
  const actions: WorkflowStepAction[] = [];
  rawActions.forEach((rawAct, idx) => {
    if (!rawAct || typeof rawAct !== 'object') return;
    const act = rawAct as Record<string, unknown>;
    const cid = String(act.connectorId || '').trim();
    const aid = String(act.actionId || '').trim();
    if (!cid || !aid) return;
    actions.push({
      id: String(act.id || `step_${idx + 1}`).replace(/[^a-zA-Z0-9_]/g, '_'),
      name: String(act.name || `${cid}.${aid}`).trim().slice(0, 100),
      connectorId: cid,
      actionId: aid,
      inputTemplate:
        act.inputTemplate && typeof act.inputTemplate === 'object' && !Array.isArray(act.inputTemplate)
          ? (act.inputTemplate as Record<string, unknown>)
          : {},
      requireApproval: typeof act.requireApproval === 'boolean' ? act.requireApproval : undefined,
      timeoutMs:
        typeof act.timeoutMs === 'number' && Number.isFinite(act.timeoutMs)
          ? Math.min(60_000, Math.max(1000, Math.round(act.timeoutMs)))
          : undefined,
      continueOnError: act.continueOnError === true,
    });
  });

  const rawRel = obj.reliability && typeof obj.reliability === 'object' ? (obj.reliability as Record<string, unknown>) : {};
  const reliability: WorkflowReliabilityConfig = {
    maxRetries: Math.min(5, Math.max(0, Math.round(Number(rawRel.maxRetries ?? DEFAULT_RELIABILITY.maxRetries)))),
    retryBackoffMs: Math.min(60_000, Math.max(10, Math.round(Number(rawRel.retryBackoffMs ?? DEFAULT_RELIABILITY.retryBackoffMs)))),
    stepTimeoutMs: Math.min(60_000, Math.max(200, Math.round(Number(rawRel.stepTimeoutMs ?? DEFAULT_RELIABILITY.stepTimeoutMs)))),
    rateLimitRpm: Math.min(600, Math.max(1, Math.round(Number(rawRel.rateLimitRpm ?? DEFAULT_RELIABILITY.rateLimitRpm)))),
    dedupeWindowSec: Math.min(86_400, Math.max(0, Math.round(Number(rawRel.dedupeWindowSec ?? DEFAULT_RELIABILITY.dedupeWindowSec)))),
    notifyOnFailure: rawRel.notifyOnFailure !== false,
  };

  return {
    version: 1,
    trigger: {
      connectorId,
      triggerId,
      config: triggerConfig,
      samplePayload,
    },
    agent,
    actions,
    reliability,
  };
}

export function buildOrderAssistantWorkflowTemplate(opts?: {
  catalogSheetId?: string;
  ordersSheetId?: string;
  language?: 'en' | 'bn';
}): {
  name: string;
  description: string;
  language: 'en' | 'bn';
  definition: WorkflowDefinition;
} {
  const lang = opts?.language === 'bn' ? 'bn' : 'en';
  const catalogSheetId = (opts?.catalogSheetId || '{{trigger.catalogSheetId}}').trim();
  const ordersSheetId = (opts?.ordersSheetId || '{{trigger.ordersSheetId}}').trim();

  const samplePayload =
    lang === 'bn'
      ? {
          messageId: 'msg_demo_bn_001',
          channel: 'whatsapp',
          from: '+8801711223344',
          fromName: 'নাদিয়া ইসলাম',
          subject: 'অর্ডার জিজ্ঞাসা',
          text: 'আপনাদের কটন পাঞ্জাবি আছে? দাম কত? থাকলে ২টি অর্ডার করতে চাই।',
          catalogSheetId: 'demo-catalog-sheet',
          ordersSheetId: 'demo-orders-sheet',
        }
      : {
          messageId: 'msg_demo_001',
          channel: 'whatsapp',
          from: '+8801711223344',
          fromName: 'Amina Rahman',
          subject: 'Product inquiry & order',
          text: 'Hi! Do you have Cotton Panjabi in stock and what is the price? Please place an order for 2.',
          catalogSheetId: 'demo-catalog-sheet',
          ordersSheetId: 'demo-orders-sheet',
        };

  return {
    name:
      lang === 'bn'
        ? 'শপ অর্ডার অ্যাসিস্ট্যান্ট (ক্যাটালগ শিট → এজেন্ট → অর্ডার শিট)'
        : 'Shop Order Assistant (Catalog Sheet → AI Agent → Order Sheet)',
    description:
      lang === 'bn'
        ? 'নতুন মেসেজ এলে গুগল শিট ক্যাটালগ থেকে আসল দাম ও স্টক যাচাই করে, ক্রেতাকে উত্তর দেয় এবং অর্ডার শিটে সেভ করে।'
        : 'Reads incoming customer messages, verifies stock and price strictly from your Google Sheet catalog (never guesses), saves confirmed orders to Google Sheets, and replies to the customer.',
    language: lang,
    definition: {
      version: 1,
      trigger: {
        connectorId: 'messaging',
        triggerId: 'new_message',
        config: { channel: 'any' },
        samplePayload,
      },
      agent: {
        enabled: true,
        name: lang === 'bn' ? 'সেলস ও ক্যাটালগ এজেন্ট' : 'Catalog & Order AI Agent',
        providerId: 'auto',
        instructions:
          lang === 'bn'
            ? 'প্রথমে google_sheets__read_range টুল দিয়ে ক্যাটালগ শিট থেকে পণ্যের দাম ও স্টক পড়ুন। কেবল শিটে থাকা তথ্য অনুযায়ী উত্তর দিন—কখনোই দাম বা স্টক অনুমান করবেন না। পণ্য না পাওয়া গেলে বা অনিশ্চিত হলে handoff_to_human কল করুন। ক্রেতা অর্ডার নিশ্চিত করলে google_sheets__append_row দিয়ে অর্ডার শিটে সেভ করুন।'
            : '1) Always call google_sheets__read_range first on the user catalog spreadsheet to look up exact SKU, price, and stock.\n2) Answer STRICTLY from the retrieved catalog rows. NEVER invent prices, discounts, or stock counts.\n3) If the item is missing, out of stock, or ambiguous, call handoff_to_human instead of guessing.\n4) When the customer asks to order an available item, call google_sheets__append_row to record [Date, Customer, Channel, Item, Qty, UnitPrice, Total, Status] in the orders spreadsheet.',
        language: 'auto',
        allowedTools: [
          {
            toolName: 'google_sheets__read_range',
            connectorId: 'google_sheets',
            actionId: 'read_range',
            description: 'Read product catalog items, prices, and stock quantities from Google Sheets.',
            defaultParams: {
              spreadsheetId: catalogSheetId,
              range: 'Catalog!A1:F200',
            },
          },
          {
            toolName: 'google_sheets__append_row',
            connectorId: 'google_sheets',
            actionId: 'append_row',
            description: 'Save a confirmed customer order row into the Orders Google Sheet.',
            requireApproval: false,
            defaultParams: {
              spreadsheetId: ordersSheetId,
              range: 'Orders!A:H',
            },
          },
        ],
        groundingMode: 'strict_data_only',
        handoffOnUncertainty: true,
        handoffTarget: 'shop-owner',
        maxToolCalls: 5,
        temperature: 0.1,
        timeoutMs: 25_000,
      },
      actions: [
        {
          id: 'step_reply',
          name: lang === 'bn' ? 'ক্রেতাকে উত্তর পাঠান' : 'Reply to Customer',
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
      reliability: { ...DEFAULT_RELIABILITY },
    },
  };
}

export function computeWorkflowNextRun(definition: WorkflowDefinition, fromDate = new Date()): string {
  if (definition.trigger.connectorId === 'core' && definition.trigger.triggerId === 'schedule') {
    const sched = String(definition.trigger.config?.schedule || '').trim();
    if (!sched || sched.toLowerCase() === 'manual') return '';
    return computeNextRun(sched, fromDate);
  }
  return '';
}

function stableHash(value: unknown): string {
  return crypto.createHash('sha256').update(JSON.stringify(value ?? {})).digest('hex').slice(0, 24);
}

function detectActionRisk(
  step: WorkflowStepAction,
  resolvedInput: Record<string, unknown>
): { requiresApproval: boolean; riskCategory: RiskCategory | 'manual_gate'; reason: string } {
  const def = findActionDef(step.connectorId, step.actionId);
  if (step.requireApproval === true) {
    return {
      requiresApproval: true,
      riskCategory: def?.riskCategory || 'manual_gate',
      reason: `Step "${step.name}" requires explicit user approval before running.`,
    };
  }
  // Explicitly exempt only if step.requireApproval === false and not critical delete/financial/mass
  if (def?.riskCategory === 'financial') {
    return {
      requiresApproval: true,
      riskCategory: 'financial',
      reason: `Financial action "${step.name}" requires confirmation before submitting payment.`,
    };
  }
  if (def?.riskCategory === 'destructive') {
    return {
      requiresApproval: true,
      riskCategory: 'destructive',
      reason: `Destructive action "${step.name}" requires confirmation before deleting data.`,
    };
  }
  if (step.connectorId === 'core' && step.actionId === 'http_request') {
    const method = String(resolvedInput.method || 'GET').toUpperCase();
    if (method === 'DELETE' && step.requireApproval !== false) {
      return {
        requiresApproval: true,
        riskCategory: 'destructive',
        reason: `HTTP DELETE request "${step.name}" requires approval before modifying remote data.`,
      };
    }
  }
  if (step.connectorId === 'messaging' && step.actionId === 'send_message') {
    const to = String(resolvedInput.to || '');
    const parts = to.split(/[,;\s]+/).map((s) => s.trim()).filter(Boolean);
    if (resolvedInput.isBulk === true || resolvedInput.isBulk === 'true' || parts.length > 1) {
      return {
        requiresApproval: true,
        riskCategory: 'mass_communication',
        reason: `Mass message to ${Math.max(parts.length, 2)} recipients requires approval.`,
      };
    }
  }
  if (def?.risky && step.requireApproval !== false) {
    return {
      requiresApproval: true,
      riskCategory: def.riskCategory || 'workspace_mutation',
      reason: `Workspace/external mutation "${step.name}" requires confirmation.`,
    };
  }
  return { requiresApproval: false, riskCategory: 'manual_gate', reason: '' };
}

function summarizeAffectedResource(step: WorkflowStepAction, input: Record<string, unknown>): string {
  if (step.connectorId === 'google_sheets') {
    return `Google Sheet ${String(input.spreadsheetId || '(missing)')} · Range ${String(input.range || 'default')}`;
  }
  if (step.connectorId === 'google_drive') {
    return `Google Drive file "${String(input.name || input.fileId || 'item')}"`;
  }
  if (step.connectorId === 'messaging') {
    return `${String(input.channel || 'message')} -> ${String(input.to || '(recipient)')}`;
  }
  return `${step.connectorId}.${step.actionId}: ${String(input.url || input.targetLabel || input.recipient || '')}`.trim();
}

function buildAgentSystemPrompt(agent: WorkflowAgentConfig, triggerPayload: Record<string, unknown>, workflowLang: 'en' | 'bn'): string {
  const effectiveLang = agent.language === 'auto' ? workflowLang : agent.language;
  const langLine =
    effectiveLang === 'bn'
      ? 'Respond in clear natural Bengali (বাংলা) unless the incoming customer message is clearly in English, in which case match the user language cleanly.'
      : 'Respond in the same language as the incoming message (supports both English and Bengali / বাংলা).';

  const groundingRules =
    agent.groundingMode === 'strict_data_only'
      ? [
          'STRICT GROUNDING RULES:',
          '- Answer ONLY using facts observed from the trigger payload and tool call results (such as Google Sheet catalog rows or Drive files).',
          '- NEVER invent, estimate, or hallucinate prices, discounts, SKU codes, stock counts, or delivery timelines.',
          agent.handoffOnUncertainty
            ? '- If the requested item is missing from the connected data, price/stock is empty, stock is insufficient, or you are unsure, you MUST call `handoff_to_human` instead of guessing.'
            : '- If data is missing, state clearly that the item/information was not found in the connected data.',
        ].join('\n')
      : '';

  const toolNames = agent.allowedTools.map((t) => `- ${t.toolName}: ${t.description || `${t.connectorId}.${t.actionId}`}`).join('\n');

  return [
    `You are "${agent.name}", an AI agent step inside an automated workflow.`,
    langLine,
    groundingRules,
    agent.instructions ? `WORKFLOW INSTRUCTIONS:\n${agent.instructions}` : '',
    toolNames ? `ALLOWED TOOLS (only call tools from this exact list):\n${toolNames}` : 'No external tools are enabled for this agent.',
    `TRIGGER CONTEXT SUMMARY:\n${JSON.stringify(triggerPayload).slice(0, 6000)}`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

function buildFunctionDeclarations(agent: WorkflowAgentConfig): FunctionDeclaration[] {
  const decls: FunctionDeclaration[] = agent.allowedTools.map((tool) => {
    const actionDef = findActionDef(tool.connectorId, tool.actionId);
    const props: Record<string, { type: Type; description: string }> = {};
    const required: string[] = [];
    for (const field of actionDef?.inputFields || []) {
      props[field.key] = {
        type:
          field.type === 'number'
            ? Type.NUMBER
            : field.type === 'boolean'
              ? Type.BOOLEAN
              : Type.STRING,
        description: `${field.label.en}${field.placeholder ? ` (example: ${field.placeholder})` : ''}`,
      };
      if (field.required && !(tool.defaultParams && tool.defaultParams[field.key] !== undefined)) {
        required.push(field.key);
      }
    }
    return {
      name: tool.toolName,
      description: tool.description || actionDef?.description.en || `${tool.connectorId}.${tool.actionId}`,
      parameters: {
        type: Type.OBJECT,
        properties: props,
        required: required.length ? required : undefined,
      },
    };
  });

  if (agent.handoffOnUncertainty) {
    decls.push({
      name: 'handoff_to_human',
      description:
        'Escalate this workflow item to a human operator whenever connected data does not have the answer, stock/price is missing, or uncertainty exists. Never guess.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          reason: { type: Type.STRING, description: 'Clear reason why human review is needed' },
          customerMessage: { type: Type.STRING, description: 'Polite holding reply to send to the customer' },
        },
        required: ['reason'],
      },
    });
  }

  return decls;
}

async function runWithTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs}ms`)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function executeSingleAgentStep(opts: {
  userId: string;
  workflow: WorkflowRow;
  definition: WorkflowDefinition;
  run: WorkflowRunRow;
  scope: Record<string, unknown>;
  hooks: EngineRuntimeHooks;
}): Promise<{
  reply: string;
  handoffRequired: boolean;
  handoffReason: string;
  toolCalls: Array<{ toolName: string; args: Record<string, unknown>; ok: boolean; output?: unknown; error?: string }>;
  blockedTools: string[];
  model: string;
  providerName: string;
}> {
  const agent = opts.definition.agent!;
  const systemPrompt = buildAgentSystemPrompt(
    agent,
    (opts.scope.trigger as Record<string, unknown>) || {},
    opts.workflow.language
  );
  const declarations = buildFunctionDeclarations(agent);
  const allowedMap = new Map(agent.allowedTools.map((t) => [t.toolName, t]));

  const toolCalls: Array<{ toolName: string; args: Record<string, unknown>; ok: boolean; output?: unknown; error?: string }> = [];
  const blockedTools: string[] = [];
  let handoffRequired = false;
  let handoffReason = '';
  let finalReply = '';
  let usedModel = agent.model || 'gemini-4-hydrogen';
  let usedProvider = 'Gemini';

  const triggerText = String(
    (opts.scope.trigger as Record<string, unknown>)?.text ||
      (opts.scope.trigger as Record<string, unknown>)?.message ||
      JSON.stringify(opts.scope.trigger || {})
  );

  // Resolve Gemini client (system env or user's Google provider) or generic provider chain
  const settings = ensureUserSettings(opts.userId);
  let geminiClient: GoogleGenAI | null = null;
  if (!opts.hooks.customAgentTurn) {
    const sysKey = cleanApiKeyValue(process.env.GEMINI_API_KEY);
    if (sysKey) {
      geminiClient = new GoogleGenAI({
        apiKey: sysKey,
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
      });
    } else {
      try {
        const chain = resolveProviderChainForUser(
          opts.userId,
          agent.providerId || 'auto',
          'chat',
          settings.defaultProviderId,
          'tool_call',
          agent.model
        );
        const firstGoogle = chain.find((c) => c.provider.vendor === 'google' || c.provider.vendor === 'gemini-system');
        if (firstGoogle && firstGoogle.rawKey) {
          geminiClient = new GoogleGenAI({
            apiKey: firstGoogle.rawKey,
            httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
          });
          usedModel = normalizeGeminiModel(firstGoogle.chosenModel);
          usedProvider = firstGoogle.provider.name;
        }
      } catch {
        // handled below
      }
    }
  }

  const historyForCustom: Array<{
    role: 'user' | 'model' | 'tool';
    text?: string;
    toolName?: string;
    toolCallId?: string;
    toolResult?: unknown;
  }> = [{ role: 'user', text: `Incoming trigger event:\n${triggerText}` }];

  const geminiContents: Content[] = [
    { role: 'user', parts: [{ text: `Incoming trigger event:\n${triggerText}` }] },
  ];

  const maxIterations = Math.max(1, agent.maxToolCalls + 2);
  for (let iter = 0; iter < maxIterations; iter++) {
    let decision: AgentTurnDecision;

    if (opts.hooks.customAgentTurn) {
      decision = await opts.hooks.customAgentTurn({
        systemPrompt,
        messages: [...historyForCustom],
        declarations,
      });
      usedModel = decision.model || usedModel;
      usedProvider = decision.providerName || 'Workflow Agent';
    } else if (geminiClient) {
      const response = await geminiClient.models.generateContent({
        model: usedModel,
        contents: geminiContents,
        config: {
          systemInstruction: systemPrompt,
          temperature: agent.temperature ?? 0.1,
          tools: declarations.length > 0 ? [{ functionDeclarations: declarations }] : undefined,
        },
      });
      const candidateContent = response.candidates?.[0]?.content;
      if (candidateContent) geminiContents.push(candidateContent);

      const calls = (response.functionCalls || []).map((fc) => ({
        id: fc.id,
        name: fc.name || '',
        args: (fc.args && typeof fc.args === 'object' ? fc.args : {}) as Record<string, unknown>,
      }));
      decision = {
        text: response.text || '',
        functionCalls: calls,
        tokensIn: response.usageMetadata?.promptTokenCount || 0,
        tokensOut: response.usageMetadata?.candidatesTokenCount || 0,
      };
    } else {
      // Fallback JSON tool-call protocol for any configured provider (OpenAI / Anthropic / DeepSeek / Ollama)
      const chain = resolveProviderChainForUser(
        opts.userId,
        agent.providerId || 'auto',
        'chat',
        settings.defaultProviderId,
        'tool_call',
        agent.model
      );
      const toolSchemaPrompt = declarations
        .map((d) => `- ${d.name}: ${d.description || ''}`)
        .join('\n');
      const turnPrompt = historyForCustom
        .map((m) =>
          m.role === 'tool'
            ? `[TOOL RESULT ${m.toolName}]: ${JSON.stringify(m.toolResult)}`
            : `[${m.role.toUpperCase()}]: ${m.text || ''}`
        )
        .join('\n\n');
      const chatRes = await invokeProviderChat({
        provider: chain[0].provider,
        rawKey: chain[0].rawKey,
        modelOverride: chain[0].chosenModel,
        systemPrompt: `${systemPrompt}\n\nWhen you need to call a tool, respond ONLY with JSON: {"tool":"<name>","args":{...}}. Otherwise write the final customer response directly.\nAvailable tools:\n${toolSchemaPrompt}`,
        history: [],
        prompt: turnPrompt,
        maxTokens: 1200,
        temperature: agent.temperature ?? 0.1,
      });
      usedModel = chatRes.model;
      usedProvider = chatRes.providerName;
      const trimmed = chatRes.reply.trim().replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim();
      let parsedCall: { tool?: string; args?: Record<string, unknown> } | null = null;
      if (trimmed.startsWith('{') && trimmed.includes('"tool"')) {
        try {
          parsedCall = JSON.parse(trimmed) as { tool?: string; args?: Record<string, unknown> };
        } catch {
          parsedCall = null;
        }
      }
      decision = parsedCall?.tool
        ? {
            functionCalls: [{ id: `call_${iter}`, name: parsedCall.tool, args: parsedCall.args || {} }],
            tokensIn: chatRes.tokensIn,
            tokensOut: chatRes.tokensOut,
          }
        : {
            text: chatRes.reply,
            tokensIn: chatRes.tokensIn,
            tokensOut: chatRes.tokensOut,
          };
    }

    if (decision.tokensIn || decision.tokensOut) {
      recordUsage(opts.userId, {
        providerName: usedProvider,
        model: usedModel,
        action: 'workflow_agent',
        latencyMs: 1,
        tokensIn: decision.tokensIn || 0,
        tokensOut: decision.tokensOut || 0,
        status: 'ok',
      });
    }

    const calls = decision.functionCalls || [];
    if (calls.length === 0) {
      finalReply = (decision.text || '').trim();
      break;
    }

    const functionResponseParts: Array<{ functionResponse: { id?: string; name: string; response: Record<string, unknown> } }> = [];

    for (const fc of calls) {
      if (fc.name === 'handoff_to_human') {
        handoffRequired = true;
        handoffReason = String(fc.args?.reason || 'Agent escalated to human operator due to missing or uncertain data.');
        const customerMsg = String(
          fc.args?.customerMessage ||
            (opts.workflow.language === 'bn'
              ? 'ধন্যবাদ! আমাদের একজন প্রতিনিধি শীঘ্রই আপনার সাথে যোগাযোগ করে সঠিক তথ্য জানাবেন।'
              : 'Thank you for reaching out! A human team member is reviewing your request and will reply shortly.')
        );
        finalReply = customerMsg;
        toolCalls.push({
          toolName: 'handoff_to_human',
          args: fc.args || {},
          ok: true,
          output: { handoff: true, reason: handoffReason, handoffTarget: agent.handoffTarget || 'operator' },
        });
        functionResponseParts.push({
          functionResponse: {
            id: fc.id,
            name: 'handoff_to_human',
            response: { handoff: true, reason: handoffReason },
          },
        });
        historyForCustom.push({
          role: 'tool',
          toolName: 'handoff_to_human',
          toolCallId: fc.id,
          toolResult: { handoff: true, reason: handoffReason },
        });
        continue;
      }

      const allowedTool = allowedMap.get(fc.name);
      if (!allowedTool) {
        const errMsg = `Blocked unauthorized tool "${fc.name}". Only workflow-allowed tools may run.`;
        blockedTools.push(fc.name);
        toolCalls.push({ toolName: fc.name, args: fc.args || {}, ok: false, error: errMsg });
        functionResponseParts.push({
          functionResponse: { id: fc.id, name: fc.name, response: { error: errMsg } },
        });
        historyForCustom.push({
          role: 'tool',
          toolName: fc.name,
          toolCallId: fc.id,
          toolResult: { error: errMsg },
        });
        continue;
      }

      const connector = getConnector(allowedTool.connectorId);
      if (!connector) {
        const errMsg = `Connector "${allowedTool.connectorId}" is not registered.`;
        toolCalls.push({ toolName: fc.name, args: fc.args || {}, ok: false, error: errMsg });
        functionResponseParts.push({
          functionResponse: { id: fc.id, name: fc.name, response: { error: errMsg } },
        });
        historyForCustom.push({ role: 'tool', toolName: fc.name, toolCallId: fc.id, toolResult: { error: errMsg } });
        continue;
      }

      const resolvedDefaults = resolveTemplateValue(
        allowedTool.defaultParams || {},
        opts.scope
      ) as Record<string, unknown>;
      const mergedArgs = {
        ...resolvedDefaults,
        ...(fc.args || {}),
      };
      // If a default param resolved non-empty for spreadsheetId/range and model left blank or placeholder, preserve resolved
      for (const [k, v] of Object.entries(resolvedDefaults)) {
        if (mergedArgs[k] === undefined || mergedArgs[k] === '') {
          mergedArgs[k] = v;
        }
      }

      try {
        const creds = await getValidConnectorCredentials(opts.userId, allowedTool.connectorId, {
          fetchImpl: opts.hooks.fetchImpl,
          runtimeGoogleAccessToken: opts.hooks.runtimeGoogleAccessToken,
        });
        const actionRes = await connector.executeAction(allowedTool.actionId, mergedArgs, {
          userId: opts.userId,
          workflowId: opts.workflow.id,
          runId: opts.run.id,
          language: opts.workflow.language,
          credentials: creds,
          fetchImpl: opts.hooks.fetchImpl,
          timeoutMs: agent.timeoutMs || 20_000,
          runtimeGoogleAccessToken: opts.hooks.runtimeGoogleAccessToken,
        });
        toolCalls.push({
          toolName: fc.name,
          args: mergedArgs,
          ok: true,
          output: actionRes.data,
        });
        functionResponseParts.push({
          functionResponse: { id: fc.id, name: fc.name, response: actionRes.data },
        });
        historyForCustom.push({
          role: 'tool',
          toolName: fc.name,
          toolCallId: fc.id,
          toolResult: actionRes.data,
        });
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        toolCalls.push({ toolName: fc.name, args: mergedArgs, ok: false, error: errMsg });
        functionResponseParts.push({
          functionResponse: { id: fc.id, name: fc.name, response: { error: errMsg } },
        });
        historyForCustom.push({
          role: 'tool',
          toolName: fc.name,
          toolCallId: fc.id,
          toolResult: { error: errMsg },
        });
      }
    }

    if (handoffRequired) {
      break;
    }

    if (geminiClient && functionResponseParts.length > 0) {
      geminiContents.push({
        role: 'user',
        parts: functionResponseParts,
      });
    }
  }

  return {
    reply: finalReply,
    handoffRequired,
    handoffReason,
    toolCalls,
    blockedTools,
    model: usedModel,
    providerName: usedProvider,
  };
}

function recordStepLog(entry: {
  runId: string;
  workflowId: string;
  userId: string;
  stepIndex: number;
  stepId: string;
  stepName: string;
  stepType: 'trigger' | 'agent' | 'action';
  connectorId: string;
  actionId: string;
  status: string;
  attempt: number;
  input: unknown;
  output: unknown;
  error?: string;
  latencyMs: number;
  startedAt: string;
  finishedAt: string;
}): void {
  getDb()
    .prepare(
      `INSERT INTO workflow_step_logs (
         id, run_id, workflow_id, user_id, step_index, step_id, step_name, step_type,
         connector_id, action_id, status, attempt, input_json, output_json, error, latency_ms, started_at, finished_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      uid('wst'),
      entry.runId,
      entry.workflowId,
      entry.userId,
      entry.stepIndex,
      entry.stepId,
      entry.stepName.slice(0, 140),
      entry.stepType,
      entry.connectorId,
      entry.actionId,
      entry.status,
      entry.attempt,
      JSON.stringify(entry.input ?? {}).slice(0, 32_000),
      JSON.stringify(entry.output ?? {}).slice(0, 32_000),
      String(entry.error || '').slice(0, 1000),
      Math.max(0, Math.round(entry.latencyMs)),
      entry.startedAt,
      entry.finishedAt
    );
}

export class EnqueueError extends Error {
  statusCode: number;
  code: string;
  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

export function enqueueWorkflowRun(
  userId: string,
  workflowId: string,
  opts: {
    triggerType?: 'manual' | 'schedule' | 'webhook' | 'app_event' | 'test';
    payload?: unknown;
    idempotencyKey?: string;
  } = {}
): {
  run: WorkflowRunRow;
  job: WorkflowJobRow;
  deduplicated: boolean;
} {
  const d = getDb();
  const workflow = d
    .prepare('SELECT * FROM workflows WHERE id = ? AND user_id = ?')
    .get(workflowId, userId) as unknown as WorkflowRow | undefined;
  if (!workflow) {
    throw new EnqueueError(404, 'not_found', 'Workflow not found.');
  }

  const def = normalizeWorkflowDefinition(safeJsonParse(workflow.definition_json, {}));
  const payloadObj =
    opts.payload && typeof opts.payload === 'object' && !Array.isArray(opts.payload)
      ? (opts.payload as Record<string, unknown>)
      : opts.payload !== undefined
        ? { value: opts.payload }
        : def.trigger.samplePayload || {};

  // 1. Per-workflow RPM rate limiting
  const oneMinuteAgo = new Date(Date.now() - 60_000).toISOString();
  const rateRow = d
    .prepare('SELECT COUNT(*) as cnt FROM workflow_runs WHERE workflow_id = ? AND created_at >= ?')
    .get(workflow.id, oneMinuteAgo) as { cnt: number };
  if (Number(rateRow?.cnt || 0) >= def.reliability.rateLimitRpm) {
    throw new EnqueueError(
      429,
      'rate_limited',
      `Workflow rate limit reached (${def.reliability.rateLimitRpm} runs/min).`
    );
  }

  // 2. Duplicate-event protection (skip for explicit manual/test runs unless idempotencyKey passed)
  const rawIdem =
    (opts.idempotencyKey || '').trim() ||
    String(payloadObj.eventId || payloadObj.messageId || '').trim() ||
    (opts.triggerType === 'webhook' || opts.triggerType === 'app_event' ? stableHash(payloadObj) : '');

  if (rawIdem && def.reliability.dedupeWindowSec > 0) {
    const dedupeSince = new Date(Date.now() - def.reliability.dedupeWindowSec * 1000).toISOString();
    const existingRun = d
      .prepare(
        `SELECT * FROM workflow_runs
         WHERE workflow_id = ? AND idempotency_key = ? AND created_at >= ?
         ORDER BY created_at DESC LIMIT 1`
      )
      .get(workflow.id, rawIdem, dedupeSince) as unknown as WorkflowRunRow | undefined;
    if (existingRun) {
      const existingJob = d
        .prepare('SELECT * FROM workflow_jobs WHERE run_id = ? LIMIT 1')
        .get(existingRun.id) as unknown as WorkflowJobRow;
      return { run: existingRun, job: existingJob, deduplicated: true };
    }
  }

  const now = nowIso();
  const runId = uid('wfr');
  const jobId = uid('wfj');
  const maxAttempts = Math.max(1, def.reliability.maxRetries + 1);
  const triggerType = opts.triggerType || 'manual';

  d.prepare(
    `INSERT INTO workflow_runs (
       id, workflow_id, user_id, trigger_type, idempotency_key, status,
       trigger_payload_json, context_json, final_output_json, pending_approval_json,
       resume_step_index, attempt, max_attempts, latency_ms, error, started_at, finished_at, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, 'queued', ?, ?, '{}', '', 0, 0, ?, 0, '', '', '', ?, ?)`
  ).run(
    runId,
    workflow.id,
    userId,
    triggerType,
    rawIdem,
    JSON.stringify(payloadObj),
    JSON.stringify({ trigger: payloadObj, steps: {} }),
    maxAttempts,
    now,
    now
  );

  d.prepare(
    `INSERT INTO workflow_jobs (
       id, run_id, workflow_id, user_id, status, attempt, max_attempts, next_run_at, locked_at, last_error, created_at, updated_at
     ) VALUES (?, ?, ?, ?, 'queued', 0, ?, ?, '', '', ?, ?)`
  ).run(jobId, runId, workflow.id, userId, maxAttempts, now, now, now);

  const run = d.prepare('SELECT * FROM workflow_runs WHERE id = ?').get(runId) as unknown as WorkflowRunRow;
  const job = d.prepare('SELECT * FROM workflow_jobs WHERE id = ?').get(jobId) as unknown as WorkflowJobRow;

  broadcastToUser(userId, { type: 'workflow:run_updated', run });
  return { run, job, deduplicated: false };
}

export async function processWorkflowRun(
  runId: string,
  hooks: EngineRuntimeHooks = {},
  approvalGrantedForStepIndex?: number
): Promise<{
  run: WorkflowRunRow;
  steps: WorkflowStepLogRow[];
  retryScheduled: boolean;
}> {
  const d = getDb();
  const job = d.prepare('SELECT * FROM workflow_jobs WHERE run_id = ?').get(runId) as unknown as WorkflowJobRow | undefined;
  const run = d.prepare('SELECT * FROM workflow_runs WHERE id = ?').get(runId) as unknown as WorkflowRunRow | undefined;
  if (!job || !run) {
    throw new Error(`Workflow job or run "${runId}" not found.`);
  }
  const workflow = d
    .prepare('SELECT * FROM workflows WHERE id = ? AND user_id = ?')
    .get(run.workflow_id, run.user_id) as unknown as WorkflowRow | undefined;
  if (!workflow) {
    throw new Error(`Workflow "${run.workflow_id}" not found.`);
  }

  const def = normalizeWorkflowDefinition(safeJsonParse(workflow.definition_json, {}));
  const nextAttempt = job.attempt + 1;
  const startedMs = Date.now();
  const startIso = run.started_at || nowIso();

  d.prepare(
    `UPDATE workflow_jobs SET status = 'running', attempt = ?, locked_at = ?, updated_at = ? WHERE id = ?`
  ).run(nextAttempt, nowIso(), nowIso(), job.id);

  d.prepare(
    `UPDATE workflow_runs SET status = 'running', attempt = ?, started_at = ?, error = '', updated_at = ? WHERE id = ?`
  ).run(nextAttempt, startIso, nowIso(), run.id);

  const scope = safeJsonParse<{ trigger: Record<string, unknown>; steps: Record<string, unknown> }>(
    run.context_json,
    {
      trigger: safeJsonParse<Record<string, unknown>>(run.trigger_payload_json, {}),
      steps: {},
    }
  );
  if (!scope.trigger) scope.trigger = safeJsonParse<Record<string, unknown>>(run.trigger_payload_json, {});
  if (!scope.steps) scope.steps = {};

  let stepResumeFrom = Number(run.resume_step_index || 0);

  try {
    // Unified linear step timeline:
    // index 0 = trigger record (only on initial stepResumeFrom === 0)
    // index 1 = agent step (if agent?.enabled)
    // index 2..N = action steps (or 1..N if agent omitted)
    const timeline: Array<
      | { kind: 'trigger'; index: number }
      | { kind: 'agent'; index: number }
      | { kind: 'action'; index: number; action: WorkflowStepAction }
    > = [{ kind: 'trigger', index: 0 }];
    let cursorIdx = 1;
    if (def.agent && def.agent.enabled) {
      timeline.push({ kind: 'agent', index: cursorIdx++ });
    }
    for (const act of def.actions) {
      timeline.push({ kind: 'action', index: cursorIdx++, action: act });
    }

    for (const node of timeline) {
      if (node.index < stepResumeFrom) continue;

      if (node.kind === 'trigger') {
        const ts = nowIso();
        const trigDef = findTriggerDef(def.trigger.connectorId, def.trigger.triggerId);
        recordStepLog({
          runId: run.id,
          workflowId: workflow.id,
          userId: workflow.user_id,
          stepIndex: node.index,
          stepId: 'trigger',
          stepName: trigDef?.label.en || `${def.trigger.connectorId}.${def.trigger.triggerId}`,
          stepType: 'trigger',
          connectorId: def.trigger.connectorId,
          actionId: def.trigger.triggerId,
          status: 'completed',
          attempt: nextAttempt,
          input: { triggerType: run.trigger_type, config: def.trigger.config },
          output: scope.trigger,
          latencyMs: 1,
          startedAt: ts,
          finishedAt: ts,
        });
        stepResumeFrom = node.index + 1;
        continue;
      }

      if (node.kind === 'agent') {
        const sStart = nowIso();
        const sMs = Date.now();
        const timeoutMs = def.agent?.timeoutMs || def.reliability.stepTimeoutMs;
        try {
          const agentOut = await runWithTimeout(
            executeSingleAgentStep({
              userId: workflow.user_id,
              workflow,
              definition: def,
              run,
              scope,
              hooks,
            }),
            timeoutMs,
            `AI Agent "${def.agent!.name}"`
          );
          scope.steps.agent = agentOut;
          scope.steps.agent_reply = agentOut.reply;
          recordStepLog({
            runId: run.id,
            workflowId: workflow.id,
            userId: workflow.user_id,
            stepIndex: node.index,
            stepId: 'agent',
            stepName: def.agent!.name || 'AI Agent',
            stepType: 'agent',
            connectorId: 'ai_agent',
            actionId: def.agent!.groundingMode,
            status: agentOut.handoffRequired ? 'handoff' : 'completed',
            attempt: nextAttempt,
            input: {
              instructions: def.agent!.instructions,
              allowedTools: def.agent!.allowedTools.map((t) => t.toolName),
              trigger: scope.trigger,
            },
            output: agentOut,
            latencyMs: Math.max(1, Date.now() - sMs),
            startedAt: sStart,
            finishedAt: nowIso(),
          });
          stepResumeFrom = node.index + 1;
          d.prepare('UPDATE workflow_runs SET context_json = ?, resume_step_index = ?, updated_at = ? WHERE id = ?').run(
            JSON.stringify(scope),
            stepResumeFrom,
            nowIso(),
            run.id
          );
          if (agentOut.handoffRequired) {
            await dispatchUserNotification(workflow.user_id, {
              category: 'agent_approvals',
              title: `Human handoff needed: ${workflow.name}`,
              body: agentOut.handoffReason.slice(0, 180),
              url: '/?view=automations',
              priority: 'high',
            });
          }
        } catch (err) {
          const msg = formatAiError(err);
          recordStepLog({
            runId: run.id,
            workflowId: workflow.id,
            userId: workflow.user_id,
            stepIndex: node.index,
            stepId: 'agent',
            stepName: def.agent!.name || 'AI Agent',
            stepType: 'agent',
            connectorId: 'ai_agent',
            actionId: def.agent!.groundingMode,
            status: 'failed',
            attempt: nextAttempt,
            input: { trigger: scope.trigger },
            output: {},
            error: msg,
            latencyMs: Math.max(1, Date.now() - sMs),
            startedAt: sStart,
            finishedAt: nowIso(),
          });
          throw new Error(msg);
        }
        continue;
      }

      // Action step
      const act = node.action;
      const resolvedInput = resolveTemplateValue(act.inputTemplate || {}, scope) as Record<string, unknown>;
      const risk = detectActionRisk(act, resolvedInput);
      if (risk.requiresApproval && approvalGrantedForStepIndex !== node.index) {
        const pending: PendingWorkflowApproval = {
          stepIndex: node.index,
          stepId: act.id,
          stepName: act.name,
          connectorId: act.connectorId,
          actionId: act.actionId,
          riskCategory: risk.riskCategory,
          reason: risk.reason,
          affectedSummary: summarizeAffectedResource(act, resolvedInput),
          resolvedInput,
          requestedAt: nowIso(),
        };
        const ts = nowIso();
        recordStepLog({
          runId: run.id,
          workflowId: workflow.id,
          userId: workflow.user_id,
          stepIndex: node.index,
          stepId: act.id,
          stepName: act.name,
          stepType: 'action',
          connectorId: act.connectorId,
          actionId: act.actionId,
          status: 'waiting_approval',
          attempt: nextAttempt,
          input: resolvedInput,
          output: { pendingApproval: pending },
          latencyMs: 0,
          startedAt: ts,
          finishedAt: '',
        });
        d.prepare(
          `UPDATE workflow_runs
           SET status = 'waiting_approval', context_json = ?, pending_approval_json = ?, resume_step_index = ?, updated_at = ?
           WHERE id = ?`
        ).run(JSON.stringify(scope), JSON.stringify(pending), node.index, ts, run.id);
        d.prepare(`UPDATE workflow_jobs SET status = 'waiting_approval', updated_at = ? WHERE id = ?`).run(ts, job.id);
        d.prepare(`UPDATE workflows SET last_status = 'waiting_approval', updated_at = ? WHERE id = ?`).run(ts, workflow.id);

        const pausedRun = d.prepare('SELECT * FROM workflow_runs WHERE id = ?').get(run.id) as unknown as WorkflowRunRow;
        const steps = d
          .prepare('SELECT * FROM workflow_step_logs WHERE run_id = ? ORDER BY step_index ASC, started_at ASC')
          .all(run.id) as unknown as WorkflowStepLogRow[];
        broadcastToUser(workflow.user_id, { type: 'workflow:run_updated', run: pausedRun });
        await dispatchUserNotification(workflow.user_id, {
          category: 'agent_approvals',
          title: `Approval needed: ${workflow.name}`,
          body: `${pending.stepName} (${pending.affectedSummary})`,
          url: '/?view=automations',
          priority: 'high',
        });
        return { run: pausedRun, steps, retryScheduled: false };
      }

      const sStart = nowIso();
      const sMs = Date.now();
      const timeoutMs = act.timeoutMs || def.reliability.stepTimeoutMs;
      try {
        const connector = getConnector(act.connectorId);
        if (!connector) {
          throw new Error(`Unknown connector "${act.connectorId}".`);
        }
        const creds = await getValidConnectorCredentials(workflow.user_id, act.connectorId, {
          fetchImpl: hooks.fetchImpl,
          runtimeGoogleAccessToken: hooks.runtimeGoogleAccessToken,
        });
        const actionResult = await runWithTimeout(
          connector.executeAction(act.actionId, resolvedInput, {
            userId: workflow.user_id,
            workflowId: workflow.id,
            runId: run.id,
            language: workflow.language,
            credentials: creds,
            fetchImpl: hooks.fetchImpl,
            timeoutMs,
            runtimeGoogleAccessToken: hooks.runtimeGoogleAccessToken,
          }),
          timeoutMs,
          `Step "${act.name}"`
        );
        scope.steps[act.id] = actionResult.data;
        recordStepLog({
          runId: run.id,
          workflowId: workflow.id,
          userId: workflow.user_id,
          stepIndex: node.index,
          stepId: act.id,
          stepName: act.name,
          stepType: 'action',
          connectorId: act.connectorId,
          actionId: act.actionId,
          status: 'completed',
          attempt: nextAttempt,
          input: resolvedInput,
          output: actionResult.data,
          latencyMs: Math.max(1, Date.now() - sMs),
          startedAt: sStart,
          finishedAt: nowIso(),
        });
        stepResumeFrom = node.index + 1;
        d.prepare("UPDATE workflow_runs SET context_json = ?, resume_step_index = ?, pending_approval_json = '', updated_at = ? WHERE id = ?").run(
          JSON.stringify(scope),
          stepResumeFrom,
          nowIso(),
          run.id
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        recordStepLog({
          runId: run.id,
          workflowId: workflow.id,
          userId: workflow.user_id,
          stepIndex: node.index,
          stepId: act.id,
          stepName: act.name,
          stepType: 'action',
          connectorId: act.connectorId,
          actionId: act.actionId,
          status: 'failed',
          attempt: nextAttempt,
          input: resolvedInput,
          output: {},
          error: msg,
          latencyMs: Math.max(1, Date.now() - sMs),
          startedAt: sStart,
          finishedAt: nowIso(),
        });
        if (act.continueOnError) {
          scope.steps[act.id] = { error: msg, skipped: true };
          stepResumeFrom = node.index + 1;
        } else {
          throw new Error(msg);
        }
      }
    }

    // All steps completed!
    const finishedAt = nowIso();
    const totalLatency = Math.max(1, Date.now() - startedMs);
    const nextSchedRun = workflow.enabled ? computeWorkflowNextRun(def) : '';

    d.prepare(
      `UPDATE workflow_jobs SET status = 'completed', locked_at = '', last_error = '', updated_at = ? WHERE id = ?`
    ).run(finishedAt, job.id);

    d.prepare(
      `UPDATE workflow_runs
       SET status = 'completed', context_json = ?, final_output_json = ?, pending_approval_json = '', latency_ms = ?, error = '', finished_at = ?, updated_at = ?
       WHERE id = ?`
    ).run(JSON.stringify(scope), JSON.stringify(scope.steps), totalLatency, finishedAt, finishedAt, run.id);

    d.prepare(
      `UPDATE workflows
       SET last_run_at = ?, next_run_at = ?, last_status = 'completed', last_error = '', updated_at = ?
       WHERE id = ?`
    ).run(finishedAt, nextSchedRun, finishedAt, workflow.id);

    logAudit(workflow.user_id, 'info', 'Workflow executed', `${workflow.name} · ${run.trigger_type} · ${totalLatency}ms`);

    const finalRun = d.prepare('SELECT * FROM workflow_runs WHERE id = ?').get(run.id) as unknown as WorkflowRunRow;
    const steps = d
      .prepare('SELECT * FROM workflow_step_logs WHERE run_id = ? ORDER BY step_index ASC, started_at ASC')
      .all(run.id) as unknown as WorkflowStepLogRow[];
    broadcastToUser(workflow.user_id, { type: 'workflow:run_updated', run: finalRun });
    return { run: finalRun, steps, retryScheduled: false };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'Workflow step failed.';
    const ts = nowIso();
    const canRetry = nextAttempt < job.max_attempts;

    if (canRetry) {
      const delayMs = def.reliability.retryBackoffMs * Math.pow(2, Math.max(0, nextAttempt - 1));
      const nextRetryIso = new Date(Date.now() + delayMs).toISOString();
      d.prepare(
        `UPDATE workflow_jobs
         SET status = 'queued', next_run_at = ?, locked_at = '', last_error = ?, updated_at = ?
         WHERE id = ?`
      ).run(nextRetryIso, errMsg.slice(0, 500), ts, job.id);
      d.prepare(
        `UPDATE workflow_runs
         SET status = 'retrying', context_json = ?, resume_step_index = ?, error = ?, updated_at = ?
         WHERE id = ?`
      ).run(JSON.stringify(scope), stepResumeFrom, errMsg.slice(0, 500), ts, run.id);

      const retryRun = d.prepare('SELECT * FROM workflow_runs WHERE id = ?').get(run.id) as unknown as WorkflowRunRow;
      const steps = d
        .prepare('SELECT * FROM workflow_step_logs WHERE run_id = ? ORDER BY step_index ASC, started_at ASC')
        .all(run.id) as unknown as WorkflowStepLogRow[];
      broadcastToUser(workflow.user_id, { type: 'workflow:run_updated', run: retryRun });
      return { run: retryRun, steps, retryScheduled: true };
    }

    // Retries exhausted -> mark failed and notify user
    const totalLatency = Math.max(1, Date.now() - startedMs);
    const nextSchedRun = workflow.enabled ? computeWorkflowNextRun(def) : '';
    d.prepare(
      `UPDATE workflow_jobs SET status = 'failed', locked_at = '', last_error = ?, updated_at = ? WHERE id = ?`
    ).run(errMsg.slice(0, 500), ts, job.id);
    d.prepare(
      `UPDATE workflow_runs
       SET status = 'failed', context_json = ?, error = ?, latency_ms = ?, finished_at = ?, updated_at = ?
       WHERE id = ?`
    ).run(JSON.stringify(scope), errMsg.slice(0, 500), totalLatency, ts, ts, run.id);
    d.prepare(
      `UPDATE workflows
       SET last_run_at = ?, next_run_at = ?, last_status = 'failed', last_error = ?, updated_at = ?
       WHERE id = ?`
    ).run(ts, nextSchedRun, errMsg.slice(0, 500), ts, workflow.id);

    logAudit(workflow.user_id, 'error', 'Workflow failed', `${workflow.name}: ${errMsg.slice(0, 300)}`);
    if (def.reliability.notifyOnFailure) {
      await dispatchUserNotification(workflow.user_id, {
        category: 'automations',
        title: `Workflow failed: ${workflow.name}`,
        body: errMsg.slice(0, 180),
        url: '/?view=automations',
        priority: 'high',
      });
    }

    const failedRun = d.prepare('SELECT * FROM workflow_runs WHERE id = ?').get(run.id) as unknown as WorkflowRunRow;
    const steps = d
      .prepare('SELECT * FROM workflow_step_logs WHERE run_id = ? ORDER BY step_index ASC, started_at ASC')
      .all(run.id) as unknown as WorkflowStepLogRow[];
    broadcastToUser(workflow.user_id, { type: 'workflow:run_updated', run: failedRun });
    return { run: failedRun, steps, retryScheduled: false };
  }
}

export async function approveWorkflowRun(
  userId: string,
  runId: string,
  hooks: EngineRuntimeHooks = {}
): Promise<{ run: WorkflowRunRow; steps: WorkflowStepLogRow[]; retryScheduled: boolean }> {
  const d = getDb();
  const run = d
    .prepare('SELECT * FROM workflow_runs WHERE id = ? AND user_id = ?')
    .get(runId, userId) as unknown as WorkflowRunRow | undefined;
  if (!run) throw new EnqueueError(404, 'not_found', 'Workflow run not found.');
  if (run.status !== 'waiting_approval') {
    throw new EnqueueError(400, 'invalid_state', `Run status is "${run.status}", not waiting_approval.`);
  }
  const pending = safeJsonParse<PendingWorkflowApproval | null>(run.pending_approval_json, null);
  const stepIndex = pending ? pending.stepIndex : run.resume_step_index;
  // Decrement attempt by 1 so the resume approval pass doesn't consume a failure retry slot
  d.prepare('UPDATE workflow_jobs SET status = \'queued\', attempt = MAX(0, attempt - 1), next_run_at = ?, updated_at = ? WHERE run_id = ?').run(
    nowIso(),
    nowIso(),
    runId
  );
  logAudit(userId, 'info', 'Workflow action approved', `${runId} step ${stepIndex}`);
  return processWorkflowRun(runId, hooks, stepIndex);
}

export function rejectWorkflowRun(userId: string, runId: string, reason = 'Rejected by user'): WorkflowRunRow {
  const d = getDb();
  const run = d
    .prepare('SELECT * FROM workflow_runs WHERE id = ? AND user_id = ?')
    .get(runId, userId) as unknown as WorkflowRunRow | undefined;
  if (!run) throw new EnqueueError(404, 'not_found', 'Workflow run not found.');
  if (run.status !== 'waiting_approval') {
    throw new EnqueueError(400, 'invalid_state', `Run status is "${run.status}", not waiting_approval.`);
  }
  const ts = nowIso();
  d.prepare(
    `UPDATE workflow_runs SET status = 'cancelled', error = ?, pending_approval_json = '', finished_at = ?, updated_at = ? WHERE id = ?`
  ).run(reason.slice(0, 300), ts, ts, runId);
  d.prepare(`UPDATE workflow_jobs SET status = 'cancelled', last_error = ?, updated_at = ? WHERE run_id = ?`).run(
    reason.slice(0, 300),
    ts,
    runId
  );
  d.prepare(
    `UPDATE workflow_step_logs SET status = 'rejected', error = ?, finished_at = ? WHERE run_id = ? AND status = 'waiting_approval'`
  ).run(reason.slice(0, 300), ts, runId);
  logAudit(userId, 'warn', 'Workflow action rejected', `${runId}: ${reason}`);
  const updated = d.prepare('SELECT * FROM workflow_runs WHERE id = ?').get(runId) as unknown as WorkflowRunRow;
  broadcastToUser(userId, { type: 'workflow:run_updated', run: updated });
  return updated;
}

export async function processDueWorkflowJobs(limit = 5, hooks: EngineRuntimeHooks = {}): Promise<number> {
  const due = getDb()
    .prepare(
      `SELECT run_id FROM workflow_jobs
       WHERE status = 'queued' AND next_run_at <= ?
       ORDER BY next_run_at ASC
       LIMIT ?`
    )
    .all(nowIso(), limit) as Array<{ run_id: string }>;
  let processed = 0;
  for (const job of due) {
    try {
      await processWorkflowRun(job.run_id, hooks);
      processed++;
    } catch {
      // isolated per-job handling
    }
  }
  return processed;
}

export async function pollWorkflowTriggersAndSchedules(): Promise<void> {
  const d = getDb();
  const now = nowIso();

  // 1. Due cron-scheduled workflows
  const dueScheduled = d
    .prepare(
      `SELECT * FROM workflows
       WHERE enabled = 1 AND next_run_at != '' AND next_run_at <= ?
       LIMIT 5`
    )
    .all(now) as unknown as WorkflowRow[];
  for (const wf of dueScheduled) {
    const def = normalizeWorkflowDefinition(safeJsonParse(wf.definition_json, {}));
    const nextRun = computeWorkflowNextRun(def);
    d.prepare('UPDATE workflows SET next_run_at = ?, updated_at = ? WHERE id = ?').run(nextRun, now, wf.id);
    try {
      enqueueWorkflowRun(wf.user_id, wf.id, {
        triggerType: 'schedule',
        payload: { scheduledAt: now, schedule: def.trigger.config?.schedule || '' },
        idempotencyKey: `sched_${wf.id}_${now.slice(0, 16)}`,
      });
    } catch {
      // skip if rate limited or duplicate
    }
  }

  // 2. App event triggers (Google Sheets new_row / Google Drive new_file) when user has connected credentials
  const pollingWorkflows = d
    .prepare('SELECT * FROM workflows WHERE enabled = 1 LIMIT 20')
    .all() as unknown as WorkflowRow[];
  for (const wf of pollingWorkflows) {
    const def = normalizeWorkflowDefinition(safeJsonParse(wf.definition_json, {}));
    const connector = getConnector(def.trigger.connectorId);
    if (!connector?.checkTrigger) continue;
    try {
      const creds = await getValidConnectorCredentials(wf.user_id, def.trigger.connectorId);
      const pollRes = await connector.checkTrigger(
        def.trigger.triggerId,
        def.trigger.config || {},
        wf.trigger_cursor || '',
        {
          userId: wf.user_id,
          workflowId: wf.id,
          runId: 'poll',
          language: wf.language,
          credentials: creds,
        }
      );
      if (pollRes.nextCursor !== wf.trigger_cursor) {
        d.prepare('UPDATE workflows SET trigger_cursor = ?, updated_at = ? WHERE id = ?').run(
          pollRes.nextCursor,
          nowIso(),
          wf.id
        );
      }
      for (const evt of pollRes.events) {
        enqueueWorkflowRun(wf.user_id, wf.id, {
          triggerType: 'app_event',
          payload: evt.payload,
          idempotencyKey: evt.eventId,
        });
      }
    } catch {
      // ignore background poll errors when user has not connected workspace credentials yet
    }
  }
}

let workerTimer: ReturnType<typeof setInterval> | null = null;
let pollTimer: ReturnType<typeof setInterval> | null = null;
let workerBusy = false;
let pollBusy = false;

export function startWorkflowWorker(): void {
  if (!workerTimer) {
    workerTimer = setInterval(async () => {
      if (workerBusy) return;
      workerBusy = true;
      try {
        await processDueWorkflowJobs(5);
      } finally {
        workerBusy = false;
      }
    }, 3000);
    if (typeof workerTimer.unref === 'function') workerTimer.unref();
  }

  if (!pollTimer) {
    pollTimer = setInterval(async () => {
      if (pollBusy) return;
      pollBusy = true;
      try {
        await pollWorkflowTriggersAndSchedules();
      } finally {
        pollBusy = false;
      }
    }, 30_000);
    if (typeof pollTimer.unref === 'function') pollTimer.unref();
  }
}

export function stopWorkflowWorker(): void {
  if (workerTimer) {
    clearInterval(workerTimer);
    workerTimer = null;
  }
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}
