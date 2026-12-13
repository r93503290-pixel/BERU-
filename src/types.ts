export type WorkspaceView =
  | 'chat'
  | 'agents'
  | 'history'
  | 'code'
  | 'voice'
  | 'voice-history'
  | 'research'
  | 'translate'
  | 'images'
  | 'automations'
  | 'insights'
  | 'api'
  | 'privacy'
  | 'settings';

export type ChatIntent = 'general' | 'coding' | 'search' | 'analysis' | 'creative' | 'tool_call' | 'vision' | 'translation';

export type AutomationIntegration =
  | 'none'
  | 'whatsapp'
  | 'google_calendar'
  | 'gmail'
  | 'slack'
  | 'notion'
  | 'webhook'
  | 'sms_android';

export interface AgentDataSource {
  id: string;
  label: string;
  kind: 'rest_api' | 'rss_feed' | 'webhook' | 'docs';
  url: string;
  description?: string;
}

export interface AgentToolSpec {
  id: string;
  label: string;
  description: string;
  risky: boolean;
}

export interface AgentItem {
  id: string;
  user_id?: string;
  name: string;
  role: string;
  system_prompt: string;
  provider_id: string;
  model: string;
  temperature: number;
  max_steps: number;
  tools: string[];
  approvalTools: string[];
  dataSources?: AgentDataSource[];
  folder_id?: string | null;
  isDefault?: boolean;
  enabled: boolean;
  created_at: string;
  updated_at: string;
}

export interface AgentRunStep {
  step: number;
  kind: 'thought' | 'tool_call' | 'tool_result' | 'tool_error' | 'routing' | 'failover';
  text?: string;
  tool?: string;
  args?: Record<string, unknown>;
  output?: string;
  error?: string;
  durationMs?: number;
  timestamp?: string;
  clientDeviceAction?: { tool: string; args: Record<string, unknown> };
  clientAppAction?: { action: string; payload: Record<string, unknown> };
}

export interface AgentRunItem {
  id: string;
  agent_id: string;
  user_id?: string;
  goal: string;
  status: 'running' | 'awaiting_approval' | 'completed' | 'error';
  answer: string;
  steps: AgentRunStep[];
  provider_name: string;
  model: string;
  latency_ms: number;
  error: string;
  created_at: string;
  finished_at: string;
}

export interface UserProfile {
  id: string;
  email: string;
  name: string;
  avatar_url: string;
  auth_provider: string;
  role: string;
  created_at: string;
}

export type ThemeAccentColor = 'violet' | 'emerald' | 'blue' | 'amber' | 'custom';

export interface UserSettings {
  language: string;
  theme: 'dark' | 'light';
  accentColor: ThemeAccentColor;
  customAccentHex: string;
  voiceGender: 'female' | 'male';
  voiceLang: string;
  voiceName: string;
  voiceRate: number;
  voicePitch: number;
  autoSpeakReplies: boolean;
  voiceAutoListen: boolean;
  ttsEngine: 'auto' | 'device' | 'cloud';
  sttEngine: 'auto' | 'device' | 'server';
  autoRouter: boolean;
  safetyLevel: 'strict' | 'standard' | 'relaxed' | 'uncensored';
  rawMode: boolean;
  directMode: boolean;
  memoryEnabled: boolean;
  defaultProviderId: string;
  responseLanguage: string;
  maxTokens: number;
  temperature: number;
  agentStyle: 'balanced' | 'self_correcting';
  systemPrompt: string;
  autoScroll: boolean;
  researchTimeoutSec: number;
  researchMaxCostUsd: number;
  researchMaxSources: number;
}

export interface ProviderItem {
  id: string;
  name: string;
  vendor: string;
  baseUrl: string;
  hasApiKey: boolean;
  maskedKey: string;
  defaultModel: string;
  models: string[];
  capabilities: string[];
  priority: number;
  allowLocal: boolean;
  enabled: boolean;
  isSystem?: boolean;
  lastTestStatus: string;
  lastTestMessage: string;
  lastTestLatencyMs: number;
}

export type RotationStrategy = 'priority_failover' | 'round_robin' | 'least_failures';

export interface KeyRotationPolicy {
  enabled: boolean;
  strategy: RotationStrategy;
  cooldownSeconds: number;
  maxCyclesPerRequest: number;
  rotateOnHttp429: boolean;
  rotateOnQuotaExhausted: boolean;
  rotateOnTransient5xx: boolean;
  rotateOnAuthFailure: boolean;
  backupProviderIds: string[];
  notifyOnRotation: boolean;
  updated_at?: string;
}

export interface ProviderHealthSnapshotItem {
  providerId: string;
  failures: number;
  cooldownRemainingSec: number;
  cooldownUntil: number;
  lastError: string;
}

export interface RotationEventItem {
  id: string;
  fromProviderId: string;
  fromProviderName: string;
  toProviderId: string;
  toProviderName: string;
  reason: string;
  strategy: RotationStrategy;
  createdAt: string;
}

export type ProviderQuotaStatus = 'nominal' | 'near_limit' | 'rate_limited' | 'cooldown' | 'disabled';

export interface ProviderQuotaSnapshot {
  providerId: string;
  providerName: string;
  vendor: string;
  defaultModel: string;
  enabled: boolean;
  isSystem: boolean;
  isConfigured: boolean;
  priority: number;
  rpmUsed: number;
  rpmLimit: number;
  rpmPct: number;
  tpmUsed: number;
  tpmLimit: number;
  tpmPct: number;
  dailyRequests: number;
  dailyTokensIn: number;
  dailyTokensOut: number;
  dailyTokensUsed: number;
  dailyTokenLimit: number;
  dailyPct: number;
  errorCount24h: number;
  avgLatencyMs24h: number;
  lastUsedAt: string;
  cooldownRemainingSec: number;
  failures: number;
  lastError: string;
  quotaStatus: ProviderQuotaStatus;
  customConfigured: boolean;
}

export interface ProviderQuotasSummary {
  totalProviders: number;
  activeProviders: number;
  cooldownCount: number;
  nearLimitCount: number;
  rateLimitedCount: number;
  totalRpmUsed: number;
  totalRpmCapacity: number;
  totalTpmUsed: number;
  totalTpmCapacity: number;
  totalDailyTokensUsed: number;
  totalDailyTokenCapacity: number;
  totalRequests24h: number;
  totalErrors24h: number;
  window1mSince: string;
  window24hSince: string;
  generatedAt: string;
}

export interface ProviderQuotasResponse {
  quotas: ProviderQuotaSnapshot[];
  summary: ProviderQuotasSummary;
}

export interface Citation {
  title: string;
  url: string;
  snippet?: string;
  source?: string;
  domain?: string;
  reliability?: 'high' | 'medium' | 'low';
  excerpt?: string;
  publishedAt?: string;
  retrievedAt?: string;
}

export interface ChatAttachment {
  name: string;
  mimeType: string;
  dataUrl?: string;
  textContent?: string;
}

export interface VoiceMeta {
  voiceGender?: 'female' | 'male';
  voiceLang?: string;
  voiceId?: string;
  voiceLabel?: string;
  providerName?: string;
  engine?: string;
  interrupted?: boolean;
}

export interface VoiceProviderCatalogEntry {
  id: string;
  label: string;
  kind: 'tts' | 'live';
  configured: boolean;
  voices: Record<'female' | 'male', { voiceId: string; label: string }>;
}

export interface ResolvedVoiceSpec {
  providerId: string;
  providerLabel: string;
  voiceId: string;
  voiceLabel: string;
  gender: 'female' | 'male';
  language: string;
  fallbackUsed: boolean;
  fallbackReason?: string;
}

export interface VoiceCapabilitiesResponse {
  geminiLive: boolean;
  cloudTts: boolean;
  cloudStt: boolean;
  providers?: VoiceProviderCatalogEntry[];
  activeTts?: ResolvedVoiceSpec | null;
  activeLive?: ResolvedVoiceSpec | null;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  input_mode?: 'text' | 'voice';
  client_turn_id?: string;
  voice_meta?: VoiceMeta;
  provider_name?: string;
  model?: string;
  reasoning?: string;
  citations?: Citation[];
  attachments?: Array<{ name: string; mimeType: string }>;
  latency_ms?: number;
  tokens_in?: number;
  tokens_out?: number;
  created_at?: string;
  intent?: ChatIntent;
  fallbackNote?: string;
  /** Live thinking progress (client-only, not persisted). */
  steps?: ThinkStep[];
  /** Time from send to first token, in ms (client-only). */
  thoughtMs?: number;
}

export interface ThinkStep {
  id: string;
  label: string;
  state: 'active' | 'done';
}

export interface ConversationSummary {
  id: string;
  title: string;
  summary?: string;
  summary_updated_at?: string;
  starred?: number;
  folder_id?: string | null;
  created_at: string;
  updated_at: string;
}

export interface FolderItem {
  id: string;
  name: string;
  created_at: string;
  updated_at: string;
}

export interface MemoryItem {
  id: string;
  content: string;
  category: string;
  pinned: number;
  folder_id?: string | null;
  source?: string;
  score?: number;
  created_at: string;
  updated_at: string;
}

export type AutomationSourceType = 'manual_or_cron' | 'webhook_inbound' | 'gmail_webhook' | 'https_json';

export interface AutomationPipelineConfig {
  sourceType: AutomationSourceType;
  sourceUrl?: string;
  dataMappingHint?: string;
  targetChannel?: AutomationIntegration;
}

export interface AutomationRunItem {
  id: string;
  automation_id: string;
  trigger_type: 'manual' | 'schedule' | 'webhook';
  source_summary: string;
  output_text: string;
  dispatch_target: string;
  dispatch_status: string;
  latency_ms: number;
  error: string;
  created_at: string;
}

export interface AutomationItem {
  id: string;
  name: string;
  schedule: string;
  prompt: string;
  provider_id: string;
  integration?: AutomationIntegration;
  integration_config_json?: string;
  pipeline_json?: string;
  webhook_token?: string;
  folder_id?: string | null;
  enabled: number;
  next_run_at: string;
  last_run_at: string;
  last_status: string;
  last_output: string;
  last_error: string;
  created_at: string;
  updated_at: string;
}

export interface AssetItem {
  id: string;
  kind: string;
  prompt: string;
  provider_name: string;
  model: string;
  mime_type: string;
  url: string;
  created_at: string;
}

export interface AuditLogItem {
  id: string;
  level: 'info' | 'warn' | 'error';
  action: string;
  detail: string;
  created_at: string;
}

export interface UsageStats {
  messageCount: number;
  tokensIn: number;
  tokensOut: number;
  avgLatencyMs: number;
  conversations: number;
  assets: number;
  memories: number;
  automations: number;
  byProvider: Array<{ provider: string; count: number; tokens: number; avgLatencyMs: number }>;
  daily: Array<{ day: string; requests: number; tokens: number; avgLatencyMs: number }>;
}

export interface ServerInfo {
  version: string;
  encryption: string;
  storage: string;
  geminiSystemReady: boolean;
  googleClientIdConfigured: boolean;
}

export interface AccessibilityBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
  centerX: number;
  centerY: number;
}

export interface AccessibilityNode {
  nodeId: string;
  className: string;
  text: string;
  contentDesc: string;
  resourceId: string;
  bounds: AccessibilityBounds;
  clickable: boolean;
  editable: boolean;
  scrollable: boolean;
  focused: boolean;
  enabled: boolean;
  depth?: number;
}

export interface AccessibilitySnapshot {
  packageName: string;
  source: string;
  capturedAt: number;
  screenWidth: number;
  screenHeight: number;
  nodes: AccessibilityNode[];
}

export interface ParsedScreenElement {
  index: number;
  nodeId: string;
  role: 'input' | 'button' | 'scrollable' | 'text';
  label: string;
  resourceId: string;
  bounds: AccessibilityBounds;
  clickable: boolean;
  editable: boolean;
  scrollable: boolean;
  focused: boolean;
}

export interface GestureCommand {
  action: 'tap' | 'long_press' | 'swipe' | 'scroll' | 'type_text' | 'back' | 'home';
  targetNodeId?: string;
  resourceId?: string;
  x?: number;
  y?: number;
  endX?: number;
  endY?: number;
  text?: string;
  reason: string;
}

export interface UserSessionItem {
  id: string;
  user_id: string;
  user_agent: string;
  device_label: string;
  ip_address: string;
  created_at: string;
  last_seen_at: string;
  expires_at: string;
  current?: boolean;
}

export interface RealtimeDevicePresence {
  clientId: string;
  sessionId: string;
  deviceLabel: string;
  connectedAt: string;
}

export type RealtimeSyncState = 'connecting' | 'connected' | 'reconnecting' | 'offline';

export type SyncTelemetryStatus = 'connected' | 'reconnecting' | 'offline' | 'probe';

export interface SyncTelemetrySample {
  id: string;
  clientId: string;
  latencyMs: number | null;
  status: SyncTelemetryStatus;
  isStable: boolean;
  createdAt: string;
}

export interface SyncTelemetryHourlyBucket {
  hourKey: string;
  avgLatencyMs: number | null;
  maxLatencyMs: number | null;
  minLatencyMs: number | null;
  stabilityPct: number | null;
  sampleCount: number;
  stableCount: number;
}

export interface SyncTelemetryReport {
  windowHours: number;
  currentLatencyMs: number | null;
  avgLatencyMs: number | null;
  p95LatencyMs: number | null;
  stabilityPct: number | null;
  totalSamples: number;
  reconnectCount: number;
  offlineCount: number;
  hourly: SyncTelemetryHourlyBucket[];
  recent: SyncTelemetrySample[];
}

export type NotificationCategory =
  | 'automations'
  | 'agent_approvals'
  | 'agent_runs'
  | 'chat_replies'
  | 'security_auth'
  | 'realtime_sync';

export interface CategoryNotificationSetting {
  enabled: boolean;
  push: boolean;
  inApp: boolean;
}

export interface NotificationPreferences {
  enabled: boolean;
  desktopPush: boolean;
  inAppToast: boolean;
  soundEnabled: boolean;
  quietHoursEnabled: boolean;
  quietStart: string;
  quietEnd: string;
  timezoneOffsetMin: number;
  categories: Record<NotificationCategory, CategoryNotificationSetting>;
}

export interface NotificationItem {
  id: string;
  user_id: string;
  category: NotificationCategory;
  title: string;
  body: string;
  url: string;
  priority: 'low' | 'normal' | 'high';
  read: boolean;
  delivered_push: boolean;
  created_at: string;
}

export interface PushSubscriptionItem {
  id: string;
  endpoint: string;
  device_label: string;
  created_at: string;
}

export type VoiceHistorySource = 'preview' | 'turn' | 'gemini_live';
export type VoiceHistoryEngine = 'gemini-tts' | 'openai-tts' | 'gemini-live' | 'device';

export interface VoiceHistoryItem {
  id: string;
  text: string;
  prompt_text: string;
  source: VoiceHistorySource;
  engine: VoiceHistoryEngine;
  voice_gender: 'female' | 'male';
  voice_lang: string;
  voice_rate: number;
  duration_ms: number;
  mime_type: string;
  has_audio: boolean;
  interrupted: boolean;
  created_at: string;
}

export interface BilingualLabel {
  en: string;
  bn: string;
}

export interface ConnectorFieldSpec {
  key: string;
  label: BilingualLabel;
  type: 'string' | 'number' | 'boolean' | 'json' | 'select';
  required?: boolean;
  placeholder?: string;
  description?: BilingualLabel;
  options?: Array<{ value: string; label: string }>;
  defaultValue?: unknown;
}

export interface ConnectorTriggerDescriptor {
  id: string;
  kind: 'app_event' | 'webhook' | 'schedule' | 'manual';
  label: BilingualLabel;
  description: BilingualLabel;
  configFields: ConnectorFieldSpec[];
  samplePayload: Record<string, unknown>;
}

export interface ConnectorActionDescriptor {
  id: string;
  label: BilingualLabel;
  description: BilingualLabel;
  risky?: boolean;
  riskCategory?: 'financial' | 'destructive' | 'mass_communication' | 'workspace_mutation';
  inputFields: ConnectorFieldSpec[];
  outputFields: string[];
}

export interface ConnectorConnectionSummary {
  id: string;
  connector_id: string;
  account_label: string;
  account_email: string;
  auth_type: string;
  scopes: string[];
  expires_at: string;
  status: 'connected' | 'expired' | 'error' | 'disconnected';
  last_error: string;
  last_refreshed_at: string;
  has_credentials: boolean;
  has_refresh_token: boolean;
  updated_at: string;
}

export interface ConnectorItem {
  id: string;
  name: BilingualLabel;
  description: BilingualLabel;
  authType: 'google_oauth' | 'api_key' | 'webhook' | 'none';
  requiredScopes?: string[];
  credentialFields: ConnectorFieldSpec[];
  triggers: ConnectorTriggerDescriptor[];
  actions: ConnectorActionDescriptor[];
  connection: ConnectorConnectionSummary | null;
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
  trigger: {
    connectorId: string;
    triggerId: string;
    config: Record<string, unknown>;
    samplePayload?: Record<string, unknown>;
  };
  agent?: WorkflowAgentConfig;
  actions: WorkflowStepAction[];
  reliability: WorkflowReliabilityConfig;
}

export interface WorkflowItem {
  id: string;
  name: string;
  description: string;
  language: 'en' | 'bn';
  enabled: number;
  definition: WorkflowDefinition;
  webhook_secret: string;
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
  riskCategory: string;
  reason: string;
  affectedSummary: string;
  resolvedInput: Record<string, unknown>;
  requestedAt: string;
}

export interface WorkflowRunItem {
  id: string;
  workflow_id: string;
  workflow_name?: string;
  trigger_type: string;
  idempotency_key: string;
  status: string;
  trigger_payload_json: string;
  context_json: string;
  final_output_json: string;
  pending_approval: PendingWorkflowApproval | null;
  resume_step_index: number;
  attempt: number;
  max_attempts: number;
  latency_ms: number;
  error: string;
  started_at: string;
  finished_at: string;
  created_at: string;
}

export interface WorkflowStepLogItem {
  id: string;
  run_id: string;
  step_index: number;
  step_id: string;
  step_name: string;
  step_type: 'trigger' | 'agent' | 'action';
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

export type ResearchStage = 'planning' | 'searching' | 'reading' | 'analyzing' | 'writing' | 'completed' | 'stopped' | 'error';

export interface ResearchSubQuestion {
  id: string;
  question: string;
  angle?: string;
}

export interface ResearchPlan {
  query: string;
  language: string;
  subQuestions: ResearchSubQuestion[];
  estimatedCostUsd: number;
  maxTimeoutSec: number;
  maxSources: number;
  providerName?: string;
  model?: string;
}

export interface ResearchSourceItem extends Citation {
  id: string;
  subQuestionId?: string;
  readStatus: 'queued' | 'reading' | 'read' | 'failed' | 'skipped';
  readError?: string;
  contentType?: 'html' | 'pdf' | 'snippet';
  textLength?: number;
}

export interface ResearchFindingItem {
  subQuestionId: string;
  subQuestion: string;
  claim: string;
  status: 'confirmed' | 'uncertain' | 'opinion';
  citationIndices: number[];
  conflictNote?: string;
  recencyNote?: string;
}

export interface ResearchCitationAudit {
  totalClaimsChecked: number;
  citedClaims: number;
  uncitedClaims: number;
  brokenCitationRefs: number[];
  validUrls: number;
  passed: boolean;
  warnings: string[];
}

export interface ResearchFollowUpMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
  providerName?: string;
  model?: string;
}

export interface ResearchReportRun {
  id: string;
  user_id?: string;
  folder_id: string | null;
  conversation_id: string | null;
  query: string;
  language: string;
  stage: ResearchStage;
  status: 'running' | 'completed' | 'stopped' | 'error';
  background: boolean;
  subQuestions: ResearchSubQuestion[];
  sources: ResearchSourceItem[];
  findings: ResearchFindingItem[];
  unreadableSources: Array<{ url: string; title: string; reason: string }>;
  reportMarkdown: string;
  citationAudit: ResearchCitationAudit | null;
  followUps: ResearchFollowUpMessage[];
  providerName: string;
  model: string;
  fallbackUsed?: boolean;
  estimatedCostUsd: number;
  elapsedMs: number;
  error: string;
  createdAt: string;
  updatedAt: string;
}
