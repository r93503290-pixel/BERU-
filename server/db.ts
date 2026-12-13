import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export interface DbUser {
  id: string;
  email: string;
  name: string;
  avatar_url: string;
  auth_provider: string;
  google_sub: string | null;
  role: string;
  created_at: string;
}

export interface UserSessionRow {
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

export type ThemeAccentColor = 'violet' | 'emerald' | 'blue' | 'amber' | 'custom';

const VALID_ACCENT_COLORS = new Set<ThemeAccentColor>(['violet', 'emerald', 'blue', 'amber', 'custom']);

export function normalizeAccentColor(value: unknown, fallback: ThemeAccentColor = 'violet'): ThemeAccentColor {
  const normalized = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return VALID_ACCENT_COLORS.has(normalized as ThemeAccentColor) ? (normalized as ThemeAccentColor) : fallback;
}

export function normalizeCustomAccentHex(value: unknown, fallback = '#8b5cf6'): string {
  if (typeof value !== 'string') return fallback;
  const raw = value.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{6}$/.test(raw)) {
    return `#${raw.toLowerCase()}`;
  }
  if (/^[0-9a-fA-F]{3}$/.test(raw)) {
    return `#${raw
      .split('')
      .map((ch) => ch + ch)
      .join('')
      .toLowerCase()}`;
  }
  return fallback;
}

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
  defaultProviderId: string;
  responseLanguage: string;
  maxTokens: number;
  temperature: number;
  agentStyle: 'balanced' | 'self_correcting';
  systemPrompt: string;
  autoScroll: boolean;
  memoryEnabled: boolean;
  directMode: boolean;
  researchTimeoutSec: number;
  researchMaxCostUsd: number;
  researchMaxSources: number;
}

export const DEFAULT_SETTINGS: UserSettings = {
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
  defaultProviderId: '',
  responseLanguage: 'auto',
  maxTokens: 2048,
  temperature: 0.7,
  agentStyle: 'self_correcting',
  systemPrompt: '',
  autoScroll: true,
  memoryEnabled: true,
  directMode: false,
  researchTimeoutSec: 120,
  researchMaxCostUsd: 0.5,
  researchMaxSources: 12,
};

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

export const DEFAULT_ROTATION_POLICY: KeyRotationPolicy = {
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

let db: DatabaseSync | null = null;

export function getDb(): DatabaseSync {
  if (db) return db;
  const dbPath = process.env.BERU_DB_PATH?.trim() || path.resolve(process.cwd(), 'data', 'beru.sqlite');
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      avatar_url TEXT NOT NULL DEFAULT '',
      auth_provider TEXT NOT NULL DEFAULT 'local',
      google_sub TEXT UNIQUE,
      password_hash TEXT NOT NULL DEFAULT '',
      role TEXT NOT NULL DEFAULT 'user',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      user_agent TEXT NOT NULL DEFAULT '',
      device_label TEXT NOT NULL DEFAULT '',
      ip_address TEXT NOT NULL DEFAULT '',
      last_seen_at TEXT NOT NULL DEFAULT '',
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS user_settings (
      user_id TEXT PRIMARY KEY,
      settings_json TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS providers (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      vendor TEXT NOT NULL,
      base_url TEXT NOT NULL,
      encrypted_key TEXT NOT NULL DEFAULT '',
      masked_key TEXT NOT NULL DEFAULT '',
      default_model TEXT NOT NULL,
      models_json TEXT NOT NULL DEFAULT '[]',
      capabilities_json TEXT NOT NULL DEFAULT '["chat"]',
      priority INTEGER NOT NULL DEFAULT 50,
      allow_local INTEGER NOT NULL DEFAULT 0,
      enabled INTEGER NOT NULL DEFAULT 1,
      last_test_status TEXT NOT NULL DEFAULT '',
      last_test_message TEXT NOT NULL DEFAULT '',
      last_test_latency_ms INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS conversations (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      title TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      summary_updated_at TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      provider_name TEXT NOT NULL DEFAULT '',
      model TEXT NOT NULL DEFAULT '',
      reasoning TEXT NOT NULL DEFAULT '',
      citations_json TEXT NOT NULL DEFAULT '[]',
      attachments_json TEXT NOT NULL DEFAULT '[]',
      latency_ms INTEGER NOT NULL DEFAULT 0,
      tokens_in INTEGER NOT NULL DEFAULT 0,
      tokens_out INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS memories (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      content TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'general',
      pinned INTEGER NOT NULL DEFAULT 0,
      embedding_json TEXT NOT NULL DEFAULT '[]',
      folder_id TEXT DEFAULT NULL,
      source TEXT NOT NULL DEFAULT 'manual',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS automations (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      schedule TEXT NOT NULL,
      prompt TEXT NOT NULL,
      provider_id TEXT NOT NULL DEFAULT '',
      integration TEXT NOT NULL DEFAULT 'none',
      integration_config_json TEXT NOT NULL DEFAULT '{}',
      folder_id TEXT DEFAULT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      next_run_at TEXT NOT NULL DEFAULT '',
      last_run_at TEXT NOT NULL DEFAULT '',
      last_status TEXT NOT NULL DEFAULT '',
      last_output TEXT NOT NULL DEFAULT '',
      last_error TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS assets (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'image',
      prompt TEXT NOT NULL,
      provider_name TEXT NOT NULL DEFAULT '',
      model TEXT NOT NULL DEFAULT '',
      mime_type TEXT NOT NULL DEFAULT 'image/png',
      data_url TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS usage_logs (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      provider_name TEXT NOT NULL,
      model TEXT NOT NULL,
      action TEXT NOT NULL,
      latency_ms INTEGER NOT NULL DEFAULT 0,
      tokens_in INTEGER NOT NULL DEFAULT 0,
      tokens_out INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'ok',
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      level TEXT NOT NULL DEFAULT 'info',
      action TEXT NOT NULL,
      detail TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS agents (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT '',
      system_prompt TEXT NOT NULL DEFAULT '',
      provider_id TEXT NOT NULL DEFAULT 'auto',
      model TEXT NOT NULL DEFAULT '',
      temperature REAL NOT NULL DEFAULT 0.3,
      max_steps INTEGER NOT NULL DEFAULT 6,
      tools_json TEXT NOT NULL DEFAULT '["web_search","calculator","code_sandbox","save_memory"]',
      approval_tools_json TEXT NOT NULL DEFAULT '["send_message","delete_memory","delete_conversation","device_alarm","device_call","device_message"]',
      data_sources_json TEXT NOT NULL DEFAULT '[]',
      folder_id TEXT DEFAULT NULL,
      is_default INTEGER NOT NULL DEFAULT 0,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS agent_runs (
      id TEXT PRIMARY KEY,
      agent_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      goal TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'running',
      answer TEXT NOT NULL DEFAULT '',
      steps_json TEXT NOT NULL DEFAULT '[]',
      provider_name TEXT NOT NULL DEFAULT '',
      model TEXT NOT NULL DEFAULT '',
      latency_ms INTEGER NOT NULL DEFAULT 0,
      error TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      finished_at TEXT NOT NULL DEFAULT '',
      FOREIGN KEY (agent_id) REFERENCES agents(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS folders (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS notification_preferences (
      user_id TEXT PRIMARY KEY,
      prefs_json TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS push_subscriptions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      endpoint TEXT NOT NULL,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      user_agent TEXT NOT NULL DEFAULT '',
      device_label TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      UNIQUE(user_id, endpoint),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'automations',
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      url TEXT NOT NULL DEFAULT '/',
      priority TEXT NOT NULL DEFAULT 'normal',
      read INTEGER NOT NULL DEFAULT 0,
      delivered_push INTEGER NOT NULL DEFAULT 0,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS server_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sync_telemetry (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      client_id TEXT NOT NULL DEFAULT '',
      latency_ms INTEGER DEFAULT NULL,
      status TEXT NOT NULL DEFAULT 'connected',
      is_stable INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS voice_history (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      text TEXT NOT NULL,
      prompt_text TEXT NOT NULL DEFAULT '',
      source TEXT NOT NULL DEFAULT 'preview',
      engine TEXT NOT NULL DEFAULT 'device',
      voice_gender TEXT NOT NULL DEFAULT 'female',
      voice_lang TEXT NOT NULL DEFAULT 'en-US',
      voice_rate REAL NOT NULL DEFAULT 1.0,
      duration_ms INTEGER NOT NULL DEFAULT 0,
      mime_type TEXT NOT NULL DEFAULT '',
      audio_data_url TEXT NOT NULL DEFAULT '',
      interrupted INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS key_rotation_policies (
      user_id TEXT PRIMARY KEY,
      policy_json TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS automation_runs (
      id TEXT PRIMARY KEY,
      automation_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      trigger_type TEXT NOT NULL DEFAULT 'manual',
      source_summary TEXT NOT NULL DEFAULT '',
      output_text TEXT NOT NULL DEFAULT '',
      dispatch_target TEXT NOT NULL DEFAULT '',
      dispatch_status TEXT NOT NULL DEFAULT 'ok',
      latency_ms INTEGER NOT NULL DEFAULT 0,
      error TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      FOREIGN KEY (automation_id) REFERENCES automations(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS provider_quotas (
      user_id TEXT NOT NULL,
      provider_id TEXT NOT NULL,
      rpm_limit INTEGER NOT NULL,
      tpm_limit INTEGER NOT NULL,
      daily_token_limit INTEGER NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_id, provider_id),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS connector_connections (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      connector_id TEXT NOT NULL,
      account_label TEXT NOT NULL DEFAULT '',
      account_email TEXT NOT NULL DEFAULT '',
      auth_type TEXT NOT NULL DEFAULT 'oauth2',
      encrypted_credentials TEXT NOT NULL DEFAULT '',
      scopes_json TEXT NOT NULL DEFAULT '[]',
      expires_at TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'connected',
      last_error TEXT NOT NULL DEFAULT '',
      last_refreshed_at TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(user_id, connector_id),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS workflows (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      language TEXT NOT NULL DEFAULT 'en',
      enabled INTEGER NOT NULL DEFAULT 1,
      definition_json TEXT NOT NULL,
      webhook_secret TEXT NOT NULL DEFAULT '',
      trigger_cursor TEXT NOT NULL DEFAULT '',
      next_run_at TEXT NOT NULL DEFAULT '',
      last_run_at TEXT NOT NULL DEFAULT '',
      last_status TEXT NOT NULL DEFAULT '',
      last_error TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS workflow_runs (
      id TEXT PRIMARY KEY,
      workflow_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      trigger_type TEXT NOT NULL DEFAULT 'manual',
      idempotency_key TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'queued',
      trigger_payload_json TEXT NOT NULL DEFAULT '{}',
      context_json TEXT NOT NULL DEFAULT '{}',
      final_output_json TEXT NOT NULL DEFAULT '{}',
      pending_approval_json TEXT NOT NULL DEFAULT '',
      resume_step_index INTEGER NOT NULL DEFAULT 0,
      attempt INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 3,
      latency_ms INTEGER NOT NULL DEFAULT 0,
      error TEXT NOT NULL DEFAULT '',
      started_at TEXT NOT NULL DEFAULT '',
      finished_at TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (workflow_id) REFERENCES workflows(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS workflow_step_logs (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL,
      workflow_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      step_index INTEGER NOT NULL DEFAULT 0,
      step_id TEXT NOT NULL,
      step_name TEXT NOT NULL,
      step_type TEXT NOT NULL,
      connector_id TEXT NOT NULL DEFAULT '',
      action_id TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'running',
      attempt INTEGER NOT NULL DEFAULT 1,
      input_json TEXT NOT NULL DEFAULT '{}',
      output_json TEXT NOT NULL DEFAULT '{}',
      error TEXT NOT NULL DEFAULT '',
      latency_ms INTEGER NOT NULL DEFAULT 0,
      started_at TEXT NOT NULL,
      finished_at TEXT NOT NULL DEFAULT '',
      FOREIGN KEY (run_id) REFERENCES workflow_runs(id) ON DELETE CASCADE,
      FOREIGN KEY (workflow_id) REFERENCES workflows(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS workflow_jobs (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL UNIQUE,
      workflow_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'queued',
      attempt INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 3,
      next_run_at TEXT NOT NULL,
      locked_at TEXT NOT NULL DEFAULT '',
      last_error TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (run_id) REFERENCES workflow_runs(id) ON DELETE CASCADE,
      FOREIGN KEY (workflow_id) REFERENCES workflows(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS research_reports (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      folder_id TEXT DEFAULT NULL,
      conversation_id TEXT DEFAULT NULL,
      query TEXT NOT NULL,
      language TEXT NOT NULL DEFAULT 'en',
      stage TEXT NOT NULL DEFAULT 'planning',
      status TEXT NOT NULL DEFAULT 'running',
      background INTEGER NOT NULL DEFAULT 0,
      sub_questions_json TEXT NOT NULL DEFAULT '[]',
      sources_json TEXT NOT NULL DEFAULT '[]',
      findings_json TEXT NOT NULL DEFAULT '[]',
      unreadable_sources_json TEXT NOT NULL DEFAULT '[]',
      report_markdown TEXT NOT NULL DEFAULT '',
      citation_audit_json TEXT NOT NULL DEFAULT 'null',
      follow_ups_json TEXT NOT NULL DEFAULT '[]',
      provider_name TEXT NOT NULL DEFAULT '',
      model TEXT NOT NULL DEFAULT '',
      fallback_used INTEGER NOT NULL DEFAULT 0,
      estimated_cost_usd REAL NOT NULL DEFAULT 0,
      elapsed_ms INTEGER NOT NULL DEFAULT 0,
      error TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_sessions_token ON sessions(token_hash);
    CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_folders_user ON folders(user_id, created_at ASC);
    CREATE INDEX IF NOT EXISTS idx_conv_user_updated ON conversations(user_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_msg_conv_created ON messages(conversation_id, created_at ASC);
    CREATE INDEX IF NOT EXISTS idx_prov_user_prio ON providers(user_id, priority ASC);
    CREATE INDEX IF NOT EXISTS idx_usage_user_created ON usage_logs(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_audit_user_created ON audit_logs(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_agents_user_updated ON agents(user_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_agent_runs_agent_created ON agent_runs(agent_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_push_subs_user ON push_subscriptions(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_notifications_user_created ON notifications(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_sync_telemetry_user_created ON sync_telemetry(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_voice_history_user_created ON voice_history(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_auto_runs_auto_created ON automation_runs(automation_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_conn_user_id ON connector_connections(user_id, connector_id);
    CREATE INDEX IF NOT EXISTS idx_workflows_user_updated ON workflows(user_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_workflow_runs_wf_created ON workflow_runs(workflow_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_workflow_runs_dedupe ON workflow_runs(workflow_id, idempotency_key, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_workflow_step_logs_run ON workflow_step_logs(run_id, step_index ASC);
    CREATE INDEX IF NOT EXISTS idx_workflow_jobs_due ON workflow_jobs(status, next_run_at ASC);
    CREATE INDEX IF NOT EXISTS idx_research_reports_user_updated ON research_reports(user_id, updated_at DESC);
  `);

  const sessCols = (db.prepare('PRAGMA table_info(sessions)').all() as Array<{ name: string }>).map((c) => c.name);
  if (!sessCols.includes('user_agent')) {
    db.exec("ALTER TABLE sessions ADD COLUMN user_agent TEXT NOT NULL DEFAULT ''");
  }
  if (!sessCols.includes('device_label')) {
    db.exec("ALTER TABLE sessions ADD COLUMN device_label TEXT NOT NULL DEFAULT ''");
  }
  if (!sessCols.includes('ip_address')) {
    db.exec("ALTER TABLE sessions ADD COLUMN ip_address TEXT NOT NULL DEFAULT ''");
  }
  if (!sessCols.includes('last_seen_at')) {
    db.exec("ALTER TABLE sessions ADD COLUMN last_seen_at TEXT NOT NULL DEFAULT ''");
  }

  const convCols = (db.prepare('PRAGMA table_info(conversations)').all() as Array<{ name: string }>).map((c) => c.name);
  if (!convCols.includes('starred')) {
    db.exec('ALTER TABLE conversations ADD COLUMN starred INTEGER NOT NULL DEFAULT 0');
  }
  if (!convCols.includes('folder_id')) {
    db.exec('ALTER TABLE conversations ADD COLUMN folder_id TEXT DEFAULT NULL');
  }
  if (!convCols.includes('summary')) {
    db.exec("ALTER TABLE conversations ADD COLUMN summary TEXT NOT NULL DEFAULT ''");
  }
  if (!convCols.includes('summary_updated_at')) {
    db.exec("ALTER TABLE conversations ADD COLUMN summary_updated_at TEXT NOT NULL DEFAULT ''");
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_conv_user_folder ON conversations(user_id, folder_id)');

  const msgCols = (db.prepare('PRAGMA table_info(messages)').all() as Array<{ name: string }>).map((c) => c.name);
  if (!msgCols.includes('input_mode')) {
    db.exec("ALTER TABLE messages ADD COLUMN input_mode TEXT NOT NULL DEFAULT 'text'");
  }
  if (!msgCols.includes('client_turn_id')) {
    db.exec("ALTER TABLE messages ADD COLUMN client_turn_id TEXT NOT NULL DEFAULT ''");
  }
  if (!msgCols.includes('voice_meta_json')) {
    db.exec("ALTER TABLE messages ADD COLUMN voice_meta_json TEXT NOT NULL DEFAULT '{}'");
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_messages_client_turn ON messages(user_id, client_turn_id, role)');
  db.exec(
    "CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_user_turn_role_uniq ON messages(user_id, client_turn_id, role) WHERE client_turn_id <> ''"
  );

  const memCols = (db.prepare('PRAGMA table_info(memories)').all() as Array<{ name: string }>).map((c) => c.name);
  if (!memCols.includes('embedding_json')) {
    db.exec("ALTER TABLE memories ADD COLUMN embedding_json TEXT NOT NULL DEFAULT '[]'");
  }
  if (!memCols.includes('folder_id')) {
    db.exec('ALTER TABLE memories ADD COLUMN folder_id TEXT DEFAULT NULL');
  }
  if (!memCols.includes('source')) {
    db.exec("ALTER TABLE memories ADD COLUMN source TEXT NOT NULL DEFAULT 'manual'");
  }

  const agtCols = (db.prepare('PRAGMA table_info(agents)').all() as Array<{ name: string }>).map((c) => c.name);
  if (!agtCols.includes('data_sources_json')) {
    db.exec("ALTER TABLE agents ADD COLUMN data_sources_json TEXT NOT NULL DEFAULT '[]'");
  }
  if (!agtCols.includes('folder_id')) {
    db.exec('ALTER TABLE agents ADD COLUMN folder_id TEXT DEFAULT NULL');
  }
  if (!agtCols.includes('is_default')) {
    db.exec('ALTER TABLE agents ADD COLUMN is_default INTEGER NOT NULL DEFAULT 0');
  }
  if (!agtCols.includes('allow_provider_pool')) {
    db.exec('ALTER TABLE agents ADD COLUMN allow_provider_pool INTEGER NOT NULL DEFAULT 1');
  }

  const autoCols = (db.prepare('PRAGMA table_info(automations)').all() as Array<{ name: string }>).map((c) => c.name);
  if (!autoCols.includes('integration')) {
    db.exec("ALTER TABLE automations ADD COLUMN integration TEXT NOT NULL DEFAULT 'none'");
  }
  if (!autoCols.includes('integration_config_json')) {
    db.exec("ALTER TABLE automations ADD COLUMN integration_config_json TEXT NOT NULL DEFAULT '{}'");
  }
  if (!autoCols.includes('folder_id')) {
    db.exec('ALTER TABLE automations ADD COLUMN folder_id TEXT DEFAULT NULL');
  }
  if (!autoCols.includes('webhook_token')) {
    db.exec("ALTER TABLE automations ADD COLUMN webhook_token TEXT NOT NULL DEFAULT ''");
  }
  if (!autoCols.includes('pipeline_json')) {
    db.exec("ALTER TABLE automations ADD COLUMN pipeline_json TEXT NOT NULL DEFAULT '{}'");
  }

  // Backfill webhook tokens for any existing automations
  const missingTokens = db
    .prepare("SELECT id FROM automations WHERE webhook_token = ''")
    .all() as Array<{ id: string }>;
  if (missingTokens.length > 0) {
    const updToken = db.prepare('UPDATE automations SET webhook_token = ? WHERE id = ?');
    for (const row of missingTokens) {
      updToken.run(generateWebhookToken(), row.id);
    }
  }

  return db;
}

export function closeDb(): void {
  if (db) {
    db.close();
    db = null;
  }
}

export function uid(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
}

export function generateWebhookToken(): string {
  return `whsec_${crypto.randomBytes(24).toString('hex')}`;
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/* ============================================================
   VECTOR MEMORY STORE HELPERS (Normalized 128-dim Hashing + Cosine)
   ============================================================ */
const VECTOR_DIM = 128;

export function computeLocalEmbedding(text: string): number[] {
  const vec = new Float64Array(VECTOR_DIM);
  const clean = String(text || '').toLowerCase().trim();
  if (!clean) return Array.from(vec);

  const tokens = clean.split(/[^a-z0-9\u00c0-\u024f\u0980-\u09ff\u0600-\u06ff]+/).filter(Boolean);
  const addFeature = (feat: string, weight: number) => {
    let h = 2166136261;
    for (let i = 0; i < feat.length; i++) {
      h ^= feat.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    const idx = Math.abs(h) % VECTOR_DIM;
    const sign = (h & 1) === 0 ? 1 : -1;
    vec[idx] += sign * weight;
  };

  for (const tok of tokens) {
    addFeature(`w:${tok}`, 2.0);
    if (tok.length >= 3) {
      for (let i = 0; i <= tok.length - 3; i++) {
        addFeature(`g:${tok.slice(i, i + 3)}`, 0.7);
      }
    }
  }

  let norm = 0;
  for (let i = 0; i < VECTOR_DIM; i++) norm += vec[i] * vec[i];
  norm = Math.sqrt(norm);
  if (norm > 0) {
    for (let i = 0; i < VECTOR_DIM; i++) vec[i] = Number((vec[i] / norm).toFixed(5));
  }
  return Array.from(vec);
}

export function cosineSimilarity(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  if (!len) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < len; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom > 0 ? dot / denom : 0;
}

/* ============================================================
   DEFAULT PROVIDER & DEFAULT PRIMARY AGENTIC AI SEEDING
   ============================================================ */
const DEFAULT_PROVIDER_TEMPLATES: Array<{
  name: string;
  vendor: string;
  baseUrl: string;
  defaultModel: string;
  models: string[];
  capabilities: string[];
  priority: number;
  allowLocal: number;
}> = [
  {
    name: 'Gemini',
    vendor: 'google',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    defaultModel: 'gemini-4-hydrogen',
    models: ['gemini-4-hydrogen', 'gemini-3.1-flash-lite', 'gemini-4-neon', 'gemini-3.1-flash-lite-image'],
    capabilities: ['chat', 'vision', 'image', 'translate', 'research'],
    priority: 20,
    allowLocal: 0,
  },
  {
    name: 'OpenAI',
    vendor: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
    models: ['gpt-4o-mini', 'gpt-4o', 'o3-mini', 'dall-e-3', 'tts-1', 'whisper-1'],
    capabilities: ['chat', 'vision', 'image', 'audio', 'translate', 'research'],
    priority: 25,
    allowLocal: 0,
  },
  {
    name: 'Anthropic',
    vendor: 'anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    defaultModel: 'claude-sonnet-4-20250514',
    models: ['claude-sonnet-4-20250514', 'claude-3-5-haiku-latest'],
    capabilities: ['chat', 'vision', 'translate', 'research'],
    priority: 30,
    allowLocal: 0,
  },
  {
    name: 'DeepSeek',
    vendor: 'deepseek',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    models: ['deepseek-chat', 'deepseek-reasoner'],
    capabilities: ['chat', 'translate', 'research'],
    priority: 35,
    allowLocal: 0,
  },
  {
    name: 'Grok',
    vendor: 'grok',
    baseUrl: 'https://api.x.ai/v1',
    defaultModel: 'grok-3-mini',
    models: ['grok-3-mini', 'grok-3', 'grok-2-vision-1212'],
    capabilities: ['chat', 'vision', 'translate', 'research'],
    priority: 40,
    allowLocal: 0,
  },
  {
    name: 'OpenRouter',
    vendor: 'openrouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'openai/gpt-4o-mini',
    models: ['openai/gpt-4o-mini', 'anthropic/claude-3.5-sonnet', 'meta-llama/llama-3.3-70b-instruct'],
    capabilities: ['chat', 'vision', 'translate', 'research'],
    priority: 45,
    allowLocal: 0,
  },
  {
    name: 'Tavily',
    vendor: 'tavily',
    baseUrl: 'https://api.tavily.com',
    defaultModel: 'tavily-search',
    models: ['tavily-search'],
    capabilities: ['research'],
    priority: 50,
    allowLocal: 0,
  },
  {
    name: 'Ollama',
    vendor: 'ollama',
    baseUrl: 'http://127.0.0.1:11434/v1',
    defaultModel: 'llama3.1',
    models: ['llama3.1', 'qwen2.5-coder', 'deepseek-r1', 'mistral'],
    capabilities: ['chat', 'translate', 'research'],
    priority: 55,
    allowLocal: 1,
  },
];

export function ensureDefaultProvidersForUser(userId: string): void {
  const d = getDb();
  const existing = d
    .prepare('SELECT vendor, name FROM providers WHERE user_id = ?')
    .all(userId) as Array<{ vendor: string; name: string }>;
  const existingKeys = new Set(existing.map((e) => `${e.vendor.toLowerCase()}:${e.name.toLowerCase()}`));
  if (existing.length > 0 && existingKeys.has('grok:grok')) {
    return;
  }
  const now = nowIso();
  const insert = d.prepare(
    `INSERT INTO providers (id, user_id, name, vendor, base_url, encrypted_key, masked_key, default_model, models_json, capabilities_json, priority, allow_local, enabled, last_test_message, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, '', '', ?, ?, ?, ?, ?, 0, ?, ?, ?)`
  );
  for (const tpl of DEFAULT_PROVIDER_TEMPLATES) {
    const key = `${tpl.vendor.toLowerCase()}:${tpl.name.toLowerCase()}`;
    if (existingKeys.has(key)) continue;
    insert.run(
      uid('prv'),
      userId,
      tpl.name,
      tpl.vendor,
      tpl.baseUrl,
      tpl.defaultModel,
      JSON.stringify(tpl.models),
      JSON.stringify(tpl.capabilities),
      tpl.priority,
      tpl.allowLocal,
      tpl.vendor === 'ollama' ? 'Save local endpoint URL to activate' : 'Add API key to activate immediately',
      now,
      now
    );
  }
}

export function ensureDefaultAgentForUser(userId: string): void {
  const d = getDb();
  const existing = d
    .prepare('SELECT id, name, tools_json FROM agents WHERE user_id = ? AND is_default = 1 LIMIT 1')
    .get(userId) as { id: string; name?: string; tools_json?: string } | undefined;
  if (existing) {
    if (existing.name === 'Agentic AI' && existing.tools_json) {
      const currentTools = safeJsonParse<string[]>(existing.tools_json, []);
      if (
        Array.isArray(currentTools) &&
        !currentTools.includes('agent_reach') &&
        !currentTools.includes('live_data')
      ) {
        const merged = Array.from(new Set([...currentTools, 'agent_reach', 'live_data']));
        d.prepare('UPDATE agents SET tools_json = ?, updated_at = ? WHERE id = ?').run(
          JSON.stringify(merged),
          nowIso(),
          existing.id
        );
      }
    }
    return;
  }

  const now = nowIso();
  const defaultTools = [
    'web_search',
    'agent_reach',
    'live_data',
    'calculator',
    'code_sandbox',
    'save_memory',
    'search_memory',
    'create_automation',
    'set_reminder',
    'manage_project',
    'fetch_url',
    'app_workflow',
  ];
  const approvalTools = ['send_message', 'delete_memory', 'delete_conversation', 'device_alarm', 'device_call', 'device_message'];
  d.prepare(
    `INSERT INTO agents (id, user_id, name, role, system_prompt, provider_id, model, temperature, max_steps, tools_json, approval_tools_json, data_sources_json, is_default, enabled, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'auto', '', 0.25, 6, ?, ?, '[]', 1, 1, ?, ?)`
  ).run(
    uid('agt'),
    userId,
    'Agentic AI',
    'Primary Autonomous Agent — Direct workflow, routing & tool orchestration',
    'You are the primary Agentic AI core inside Beru. Manage app workflows, project state, persistent memory, and tool execution directly without spawning external sub-agents. Route tasks cleanly, verify arguments before executing, and clearly diagnose any errors.',
    JSON.stringify(defaultTools),
    JSON.stringify(approvalTools),
    now,
    now
  );
}

export function getUserCount(): number {
  const row = getDb().prepare('SELECT COUNT(*) as cnt FROM users').get() as { cnt: number };
  return Number(row?.cnt || 0);
}

export function getUserById(userId: string): (DbUser & { password_hash: string }) | null {
  const row = getDb()
    .prepare('SELECT id, email, name, avatar_url, auth_provider, google_sub, password_hash, role, created_at FROM users WHERE id = ?')
    .get(userId) as unknown as (DbUser & { password_hash: string }) | undefined;
  return row || null;
}

export function getUserByEmail(email: string): (DbUser & { password_hash: string }) | null {
  const row = getDb()
    .prepare('SELECT id, email, name, avatar_url, auth_provider, google_sub, password_hash, role, created_at FROM users WHERE email = ?')
    .get(email.toLowerCase().trim()) as unknown as (DbUser & { password_hash: string }) | undefined;
  return row || null;
}

export function getUserByGoogleSub(sub: string): DbUser | null {
  const row = getDb()
    .prepare('SELECT id, email, name, avatar_url, auth_provider, google_sub, role, created_at FROM users WHERE google_sub = ?')
    .get(sub) as unknown as DbUser | undefined;
  return row || null;
}

export function createUser(input: {
  email: string;
  name: string;
  avatarUrl?: string;
  authProvider: 'local' | 'google';
  googleSub?: string | null;
  passwordHash?: string;
  role?: string;
}): DbUser {
  const d = getDb();
  const id = uid('usr');
  const createdAt = nowIso();
  const role = input.role || (getUserCount() === 0 ? 'admin' : 'user');
  d.prepare(
    `INSERT INTO users (id, email, name, avatar_url, auth_provider, google_sub, password_hash, role, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    input.email.toLowerCase().trim(),
    input.name.trim() || input.email.split('@')[0],
    input.avatarUrl || '',
    input.authProvider,
    input.googleSub || null,
    input.passwordHash || '',
    role,
    createdAt
  );
  ensureUserSettings(id);
  ensureDefaultProvidersForUser(id);
  ensureDefaultAgentForUser(id);
  logAudit(id, 'info', 'Account created', `${input.authProvider} · ${input.email.toLowerCase().trim()}`);
  return {
    id,
    email: input.email.toLowerCase().trim(),
    name: input.name.trim() || input.email.split('@')[0],
    avatar_url: input.avatarUrl || '',
    auth_provider: input.authProvider,
    google_sub: input.googleSub || null,
    role,
    created_at: createdAt,
  };
}

export function updateUserProfile(userId: string, patch: { name?: string; avatar_url?: string }): DbUser | null {
  const d = getDb();
  const existing = getUserById(userId);
  if (!existing) return null;
  const nextName = patch.name !== undefined ? patch.name.trim().slice(0, 80) : existing.name;
  const nextAvatar = patch.avatar_url !== undefined ? patch.avatar_url.trim().slice(0, 500) : existing.avatar_url;
  d.prepare('UPDATE users SET name = ?, avatar_url = ? WHERE id = ?').run(nextName || existing.name, nextAvatar, userId);
  const updated = getUserById(userId);
  if (!updated) return null;
  const { password_hash: _ph, ...user } = updated;
  return user;
}

export function updateUserPassword(userId: string, passwordHash: string): void {
  getDb().prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(passwordHash, userId);
}

export function createSession(
  userId: string,
  tokenHash: string,
  meta?: { userAgent?: string; deviceLabel?: string; ipAddress?: string }
): string {
  const id = uid('ses');
  const now = nowIso();
  const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
  getDb()
    .prepare(
      `INSERT INTO sessions (id, user_id, token_hash, user_agent, device_label, ip_address, last_seen_at, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      id,
      userId,
      tokenHash,
      (meta?.userAgent || '').slice(0, 300),
      (meta?.deviceLabel || 'Browser session').slice(0, 120),
      (meta?.ipAddress || '').slice(0, 80),
      now,
      expiresAt,
      now
    );
  return id;
}

export function deleteSessionByHash(tokenHash: string): void {
  getDb().prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
}

export function getSessionAuth(tokenHash: string): { user: DbUser; sessionId: string } | null {
  const d = getDb();
  const row = d
    .prepare(
      `SELECT u.id, u.email, u.name, u.avatar_url, u.auth_provider, u.google_sub, u.role, u.created_at,
              s.id as session_id, s.expires_at, s.last_seen_at
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ?`
    )
    .get(tokenHash) as unknown as (DbUser & { session_id: string; expires_at: string; last_seen_at?: string }) | undefined;
  if (!row) return null;
  if (new Date(row.expires_at).getTime() <= Date.now()) {
    deleteSessionByHash(tokenHash);
    return null;
  }
  const lastSeenMs = row.last_seen_at ? new Date(row.last_seen_at).getTime() : 0;
  if (!lastSeenMs || Date.now() - lastSeenMs > 60_000) {
    try {
      d.prepare('UPDATE sessions SET last_seen_at = ? WHERE id = ?').run(nowIso(), row.session_id);
    } catch {
      // non-fatal touch failure
    }
  }
  const { session_id: sessionId, expires_at: _exp, last_seen_at: _ls, ...user } = row;
  return { user, sessionId };
}

export function getSessionUser(tokenHash: string): DbUser | null {
  return getSessionAuth(tokenHash)?.user ?? null;
}

export function listUserSessions(userId: string, currentSessionId?: string): UserSessionRow[] {
  const rows = getDb()
    .prepare(
      `SELECT id, user_id, user_agent, device_label, ip_address, created_at, last_seen_at, expires_at
       FROM sessions
       WHERE user_id = ? AND expires_at > ?
       ORDER BY COALESCE(NULLIF(last_seen_at, ''), created_at) DESC
       LIMIT 30`
    )
    .all(userId, nowIso()) as unknown as UserSessionRow[];
  return rows.map((r) => ({
    ...r,
    current: Boolean(currentSessionId && r.id === currentSessionId),
  }));
}

export function revokeUserSession(userId: string, sessionId: string): boolean {
  const res = getDb().prepare('DELETE FROM sessions WHERE id = ? AND user_id = ?').run(sessionId, userId);
  return Number(res.changes || 0) > 0;
}

export function revokeOtherUserSessions(userId: string, keepSessionId: string): string[] {
  const d = getDb();
  const rows = d
    .prepare('SELECT id FROM sessions WHERE user_id = ? AND id != ?')
    .all(userId, keepSessionId) as Array<{ id: string }>;
  if (rows.length > 0) {
    d.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').run(userId, keepSessionId);
  }
  return rows.map((r) => r.id);
}

export function ensureUserSettings(userId: string): UserSettings {
  const d = getDb();
  const row = d.prepare('SELECT settings_json FROM user_settings WHERE user_id = ?').get(userId) as
    | { settings_json: string }
    | undefined;
  if (row) {
    const parsed = safeJsonParse<Partial<UserSettings>>(row.settings_json, {});
    const directMode =
      parsed.directMode !== undefined ? Boolean(parsed.directMode) : Boolean(parsed.rawMode);
    return {
      ...DEFAULT_SETTINGS,
      ...parsed,
      theme: parsed.theme === 'light' ? 'light' : 'dark',
      accentColor: normalizeAccentColor(parsed.accentColor, DEFAULT_SETTINGS.accentColor),
      customAccentHex: normalizeCustomAccentHex(parsed.customAccentHex, DEFAULT_SETTINGS.customAccentHex),
      autoScroll: parsed.autoScroll !== false,
      memoryEnabled: parsed.memoryEnabled !== false,
      directMode,
      rawMode: parsed.rawMode !== undefined ? Boolean(parsed.rawMode) : directMode,
      researchTimeoutSec: Math.min(600, Math.max(30, Number(parsed.researchTimeoutSec) || DEFAULT_SETTINGS.researchTimeoutSec)),
      researchMaxCostUsd: Math.min(20, Math.max(0.05, Number(parsed.researchMaxCostUsd) || DEFAULT_SETTINGS.researchMaxCostUsd)),
      researchMaxSources: Math.min(30, Math.max(4, Number(parsed.researchMaxSources) || DEFAULT_SETTINGS.researchMaxSources)),
    };
  }
  d.prepare('INSERT INTO user_settings (user_id, settings_json, updated_at) VALUES (?, ?, ?)').run(
    userId,
    JSON.stringify(DEFAULT_SETTINGS),
    nowIso()
  );
  return { ...DEFAULT_SETTINGS };
}

export function updateUserSettings(userId: string, patch: Partial<UserSettings>): UserSettings {
  const current = ensureUserSettings(userId);
  const directFlag =
    patch.directMode !== undefined
      ? Boolean(patch.directMode)
      : patch.rawMode !== undefined
        ? Boolean(patch.rawMode)
        : Boolean(current.directMode ?? current.rawMode);
  const next: UserSettings = {
    ...current,
    ...patch,
    theme: patch.theme !== undefined ? (patch.theme === 'light' ? 'light' : 'dark') : current.theme,
    accentColor: normalizeAccentColor(patch.accentColor, normalizeAccentColor(current.accentColor)),
    customAccentHex: normalizeCustomAccentHex(
      patch.customAccentHex,
      normalizeCustomAccentHex(current.customAccentHex, DEFAULT_SETTINGS.customAccentHex)
    ),
    autoScroll: patch.autoScroll !== undefined ? Boolean(patch.autoScroll) : current.autoScroll !== false,
    memoryEnabled: patch.memoryEnabled !== undefined ? Boolean(patch.memoryEnabled) : current.memoryEnabled !== false,
    directMode: directFlag,
    rawMode: directFlag,
    maxTokens: Math.min(16384, Math.max(64, Number(patch.maxTokens ?? current.maxTokens) || 2048)),
    temperature: Math.min(2, Math.max(0, Number(patch.temperature ?? current.temperature) ?? 0.7)),
    voiceRate: Math.min(2, Math.max(0.5, Number(patch.voiceRate ?? current.voiceRate) || 1)),
    voicePitch: Math.min(2, Math.max(0.5, Number(patch.voicePitch ?? current.voicePitch) || 1)),
    researchTimeoutSec: Math.min(
      600,
      Math.max(30, Math.round(Number(patch.researchTimeoutSec ?? current.researchTimeoutSec) || DEFAULT_SETTINGS.researchTimeoutSec))
    ),
    researchMaxCostUsd: Math.min(
      20,
      Math.max(0.05, Number((Number(patch.researchMaxCostUsd ?? current.researchMaxCostUsd) || DEFAULT_SETTINGS.researchMaxCostUsd).toFixed(2)))
    ),
    researchMaxSources: Math.min(
      30,
      Math.max(4, Math.round(Number(patch.researchMaxSources ?? current.researchMaxSources) || DEFAULT_SETTINGS.researchMaxSources))
    ),
  };
  getDb()
    .prepare(
      `INSERT INTO user_settings (user_id, settings_json, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET settings_json = excluded.settings_json, updated_at = excluded.updated_at`
    )
    .run(userId, JSON.stringify(next), nowIso());
  return next;
}

export function logAudit(userId: string, level: 'info' | 'warn' | 'error', action: string, detail = ''): void {
  try {
    getDb()
      .prepare('INSERT INTO audit_logs (id, user_id, level, action, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(uid('aud'), userId, level, action.slice(0, 120), detail.slice(0, 500), nowIso());
  } catch {
    // ignore logging failure
  }
}

export function recordUsage(
  userId: string,
  entry: {
    providerName: string;
    model: string;
    action: string;
    latencyMs: number;
    tokensIn: number;
    tokensOut: number;
    status?: 'ok' | 'error';
  }
): void {
  try {
    getDb()
      .prepare(
        `INSERT INTO usage_logs (id, user_id, provider_name, model, action, latency_ms, tokens_in, tokens_out, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        uid('usg'),
        userId,
        entry.providerName,
        entry.model,
        entry.action,
        Math.max(0, Math.round(entry.latencyMs || 0)),
        Math.max(0, Math.round(entry.tokensIn || 0)),
        Math.max(0, Math.round(entry.tokensOut || 0)),
        entry.status || 'ok',
        nowIso()
      );
  } catch {
    // ignore
  }
}

export function getUserStats(userId: string) {
  const d = getDb();
  const msgAgg = d
    .prepare(
      `SELECT COUNT(*) as messageCount,
              COALESCE(SUM(tokens_in), 0) as tokensIn,
              COALESCE(SUM(tokens_out), 0) as tokensOut,
              COALESCE(AVG(NULLIF(latency_ms, 0)), 0) as avgLatencyMs
       FROM usage_logs WHERE user_id = ? AND status = 'ok'`
    )
    .get(userId) as { messageCount: number; tokensIn: number; tokensOut: number; avgLatencyMs: number };

  const convCnt = (d.prepare('SELECT COUNT(*) as c FROM conversations WHERE user_id = ?').get(userId) as { c: number }).c;
  const assetCnt = (d.prepare('SELECT COUNT(*) as c FROM assets WHERE user_id = ?').get(userId) as { c: number }).c;
  const memCnt = (d.prepare('SELECT COUNT(*) as c FROM memories WHERE user_id = ?').get(userId) as { c: number }).c;
  const autoCnt = (d.prepare('SELECT COUNT(*) as c FROM automations WHERE user_id = ?').get(userId) as { c: number }).c;

  const byProvider = d
    .prepare(
      `SELECT provider_name as provider,
              COUNT(*) as count,
              COALESCE(SUM(tokens_in + tokens_out), 0) as tokens,
              COALESCE(ROUND(AVG(NULLIF(latency_ms, 0))), 0) as avgLatencyMs
       FROM usage_logs
       WHERE user_id = ? AND status = 'ok'
       GROUP BY provider_name
       ORDER BY count DESC
       LIMIT 10`
    )
    .all(userId);

  const daily = d
    .prepare(
      `SELECT substr(created_at, 1, 10) as day,
              COUNT(*) as requests,
              COALESCE(SUM(tokens_in + tokens_out), 0) as tokens,
              COALESCE(ROUND(AVG(NULLIF(latency_ms, 0))), 0) as avgLatencyMs
       FROM usage_logs
       WHERE user_id = ? AND status = 'ok' AND created_at >= date('now', '-13 days')
       GROUP BY substr(created_at, 1, 10)
       ORDER BY day ASC`
    )
    .all(userId);

  return {
    messageCount: Number(msgAgg?.messageCount || 0),
    tokensIn: Number(msgAgg?.tokensIn || 0),
    tokensOut: Number(msgAgg?.tokensOut || 0),
    avgLatencyMs: Math.round(Number(msgAgg?.avgLatencyMs || 0)),
    conversations: Number(convCnt || 0),
    assets: Number(assetCnt || 0),
    memories: Number(memCnt || 0),
    automations: Number(autoCnt || 0),
    byProvider,
    daily,
  };
}

export type SyncTelemetryStatusDb = 'connected' | 'reconnecting' | 'offline' | 'probe';

export function recordSyncTelemetry(
  userId: string,
  entry: {
    clientId?: string;
    latencyMs?: number | null;
    status?: SyncTelemetryStatusDb;
    createdAt?: string;
  }
): {
  id: string;
  clientId: string;
  latencyMs: number | null;
  status: SyncTelemetryStatusDb;
  isStable: boolean;
  createdAt: string;
} | null {
  try {
    const d = getDb();
    const id = uid('syn');
    const status: SyncTelemetryStatusDb =
      entry.status === 'reconnecting' || entry.status === 'offline' || entry.status === 'probe'
        ? entry.status
        : 'connected';
    const isStable = status === 'connected' || status === 'probe';
    const rawLatency = entry.latencyMs;
    const latencyMs =
      typeof rawLatency === 'number' && Number.isFinite(rawLatency)
        ? Math.min(60_000, Math.max(0, Math.round(rawLatency)))
        : null;
    const clientId = String(entry.clientId || '').trim().slice(0, 80);
    const createdAt = entry.createdAt || nowIso();

    d.prepare(
      `INSERT INTO sync_telemetry (id, user_id, client_id, latency_ms, status, is_stable, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(id, userId, clientId, latencyMs, status, isStable ? 1 : 0, createdAt);

    // Opportunistic retention cleanup (>7 days old) ~1% of writes
    if (Math.random() < 0.02) {
      const pruneCutoff = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
      d.prepare('DELETE FROM sync_telemetry WHERE user_id = ? AND created_at < ?').run(userId, pruneCutoff);
    }

    return {
      id,
      clientId,
      latencyMs,
      status,
      isStable,
      createdAt,
    };
  } catch {
    return null;
  }
}

export function getSyncTelemetry24h(userId: string) {
  const d = getDb();
  const nowMs = Date.now();
  const cutoffIso = new Date(nowMs - 24 * 60 * 60 * 1000).toISOString();

  const rows = d
    .prepare(
      `SELECT id, client_id, latency_ms, status, is_stable, created_at
       FROM sync_telemetry
       WHERE user_id = ? AND created_at >= ?
       ORDER BY created_at ASC`
    )
    .all(userId, cutoffIso) as Array<{
    id: string;
    client_id: string;
    latency_ms: number | null;
    status: string;
    is_stable: number;
    created_at: string;
  }>;

  // Build 24 continuous UTC hour slots ending at the current hour
  const currentHourDate = new Date(nowMs);
  currentHourDate.setUTCMinutes(0, 0, 0);
  const startHourMs = currentHourDate.getTime() - 23 * 60 * 60 * 1000;

  const bucketMap = new Map<
    string,
    {
      latencies: number[];
      sampleCount: number;
      stableCount: number;
    }
  >();

  for (let i = 0; i < 24; i++) {
    const key = new Date(startHourMs + i * 60 * 60 * 1000).toISOString().slice(0, 13) + ':00:00.000Z';
    bucketMap.set(key, { latencies: [], sampleCount: 0, stableCount: 0 });
  }

  const allLatencies: number[] = [];
  let stableTotal = 0;
  let reconnectCount = 0;
  let offlineCount = 0;
  let currentLatencyMs: number | null = null;

  for (const r of rows) {
    const hourKey = r.created_at.slice(0, 13) + ':00:00.000Z';
    const bucket = bucketMap.get(hourKey);
    const stable = r.is_stable === 1;
    if (stable) stableTotal += 1;
    if (r.status === 'reconnecting') reconnectCount += 1;
    if (r.status === 'offline') offlineCount += 1;
    if (typeof r.latency_ms === 'number' && Number.isFinite(r.latency_ms)) {
      allLatencies.push(r.latency_ms);
      currentLatencyMs = r.latency_ms;
      if (bucket) bucket.latencies.push(r.latency_ms);
    }
    if (bucket) {
      bucket.sampleCount += 1;
      if (stable) bucket.stableCount += 1;
    }
  }

  const hourly = Array.from(bucketMap.entries()).map(([hourKey, b]) => {
    const hasLat = b.latencies.length > 0;
    const avgLatencyMs = hasLat
      ? Math.round(b.latencies.reduce((acc, v) => acc + v, 0) / b.latencies.length)
      : null;
    const maxLatencyMs = hasLat ? Math.max(...b.latencies) : null;
    const minLatencyMs = hasLat ? Math.min(...b.latencies) : null;
    const stabilityPct =
      b.sampleCount > 0 ? Math.round((b.stableCount / b.sampleCount) * 1000) / 10 : null;
    return {
      hourKey,
      avgLatencyMs,
      maxLatencyMs,
      minLatencyMs,
      stabilityPct,
      sampleCount: b.sampleCount,
      stableCount: b.stableCount,
    };
  });

  let avgLatencyMs: number | null = null;
  let p95LatencyMs: number | null = null;
  if (allLatencies.length > 0) {
    avgLatencyMs = Math.round(allLatencies.reduce((a, b) => a + b, 0) / allLatencies.length);
    const sorted = [...allLatencies].sort((a, b) => a - b);
    const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * 0.95) - 1));
    p95LatencyMs = sorted[idx];
  }

  const stabilityPct =
    rows.length > 0 ? Math.round((stableTotal / rows.length) * 1000) / 10 : null;

  const recent = rows.slice(-120).map((r) => ({
    id: r.id,
    clientId: r.client_id,
    latencyMs: r.latency_ms,
    status: (r.status === 'reconnecting' || r.status === 'offline' || r.status === 'probe'
      ? r.status
      : 'connected') as SyncTelemetryStatusDb,
    isStable: r.is_stable === 1,
    createdAt: r.created_at,
  }));

  return {
    windowHours: 24,
    currentLatencyMs,
    avgLatencyMs,
    p95LatencyMs,
    stabilityPct,
    totalSamples: rows.length,
    reconnectCount,
    offlineCount,
    hourly,
    recent,
  };
}

function normalizeRotationStrategy(val: unknown): RotationStrategy {
  if (val === 'round_robin' || val === 'least_failures') return val;
  return 'priority_failover';
}

function sanitizeBackupProviderIds(val: unknown): string[] {
  if (!Array.isArray(val)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of val) {
    const id = typeof raw === 'string' ? raw.trim() : '';
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= 30) break;
  }
  return out;
}

function normalizeRotationPolicy(raw: Partial<KeyRotationPolicy>, updatedAt?: string): KeyRotationPolicy {
  const cooldownNum = Number(raw.cooldownSeconds);
  const cyclesNum = Number(raw.maxCyclesPerRequest);
  return {
    enabled: raw.enabled !== false,
    strategy: normalizeRotationStrategy(raw.strategy),
    cooldownSeconds: Number.isFinite(cooldownNum)
      ? Math.min(3600, Math.max(10, Math.round(cooldownNum)))
      : DEFAULT_ROTATION_POLICY.cooldownSeconds,
    maxCyclesPerRequest: Number.isFinite(cyclesNum)
      ? Math.min(10, Math.max(1, Math.round(cyclesNum)))
      : DEFAULT_ROTATION_POLICY.maxCyclesPerRequest,
    rotateOnHttp429: raw.rotateOnHttp429 !== false,
    rotateOnQuotaExhausted: raw.rotateOnQuotaExhausted !== false,
    rotateOnTransient5xx: raw.rotateOnTransient5xx !== false,
    rotateOnAuthFailure: raw.rotateOnAuthFailure !== false,
    backupProviderIds: Array.isArray(raw.backupProviderIds)
      ? sanitizeBackupProviderIds(raw.backupProviderIds)
      : [...DEFAULT_ROTATION_POLICY.backupProviderIds],
    notifyOnRotation: raw.notifyOnRotation !== false,
    updated_at: updatedAt || raw.updated_at,
  };
}

export function ensureRotationPolicy(userId: string): KeyRotationPolicy {
  const d = getDb();
  const row = d
    .prepare('SELECT policy_json, updated_at FROM key_rotation_policies WHERE user_id = ?')
    .get(userId) as { policy_json: string; updated_at: string } | undefined;
  if (row) {
    const parsed = safeJsonParse<Partial<KeyRotationPolicy>>(row.policy_json, {});
    return normalizeRotationPolicy(parsed, row.updated_at);
  }
  const ts = nowIso();
  d.prepare('INSERT INTO key_rotation_policies (user_id, policy_json, updated_at) VALUES (?, ?, ?)').run(
    userId,
    JSON.stringify(DEFAULT_ROTATION_POLICY),
    ts
  );
  return { ...DEFAULT_ROTATION_POLICY, updated_at: ts };
}

export function updateRotationPolicy(userId: string, patch: Partial<KeyRotationPolicy>): KeyRotationPolicy {
  const current = ensureRotationPolicy(userId);
  const merged = normalizeRotationPolicy({
    ...current,
    ...patch,
    backupProviderIds:
      patch.backupProviderIds !== undefined ? patch.backupProviderIds : current.backupProviderIds,
  });
  const ts = nowIso();
  merged.updated_at = ts;
  const { updated_at: _omit, ...toStore } = merged;
  getDb()
    .prepare(
      `INSERT INTO key_rotation_policies (user_id, policy_json, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET policy_json = excluded.policy_json, updated_at = excluded.updated_at`
    )
    .run(userId, JSON.stringify(toStore), ts);
  return merged;
}

export interface ProviderQuotaLimits {
  rpmLimit: number;
  tpmLimit: number;
  dailyTokenLimit: number;
  updatedAt?: string;
}

export function getDefaultProviderQuotaLimits(vendor: string, providerId = ''): ProviderQuotaLimits {
  const v = String(vendor || '').toLowerCase();
  if (providerId === 'gemini-lite-system') {
    return { rpmLimit: 120, tpmLimit: 2_000_000, dailyTokenLimit: 10_000_000 };
  }
  if (v === 'google' || v === 'gemini-system') {
    return { rpmLimit: 60, tpmLimit: 1_000_000, dailyTokenLimit: 5_000_000 };
  }
  if (v === 'openai' || v === 'openai-system') {
    return { rpmLimit: 60, tpmLimit: 200_000, dailyTokenLimit: 2_000_000 };
  }
  if (v === 'anthropic') {
    return { rpmLimit: 50, tpmLimit: 100_000, dailyTokenLimit: 1_500_000 };
  }
  if (v === 'deepseek') {
    return { rpmLimit: 60, tpmLimit: 300_000, dailyTokenLimit: 3_000_000 };
  }
  if (v === 'grok') {
    return { rpmLimit: 60, tpmLimit: 200_000, dailyTokenLimit: 2_000_000 };
  }
  if (v === 'openrouter') {
    return { rpmLimit: 60, tpmLimit: 250_000, dailyTokenLimit: 2_500_000 };
  }
  if (v === 'tavily') {
    return { rpmLimit: 100, tpmLimit: 100_000, dailyTokenLimit: 1_000_000 };
  }
  if (v === 'ollama') {
    return { rpmLimit: 1000, tpmLimit: 10_000_000, dailyTokenLimit: 100_000_000 };
  }
  return { rpmLimit: 60, tpmLimit: 200_000, dailyTokenLimit: 2_000_000 };
}

export function listUserProviderQuotaConfigs(userId: string): Map<string, ProviderQuotaLimits> {
  const rows = getDb()
    .prepare('SELECT provider_id, rpm_limit, tpm_limit, daily_token_limit, updated_at FROM provider_quotas WHERE user_id = ?')
    .all(userId) as Array<{
    provider_id: string;
    rpm_limit: number;
    tpm_limit: number;
    daily_token_limit: number;
    updated_at: string;
  }>;
  const map = new Map<string, ProviderQuotaLimits>();
  for (const r of rows) {
    map.set(r.provider_id, {
      rpmLimit: Math.max(1, Number(r.rpm_limit) || 60),
      tpmLimit: Math.max(100, Number(r.tpm_limit) || 200_000),
      dailyTokenLimit: Math.max(1000, Number(r.daily_token_limit) || 2_000_000),
      updatedAt: r.updated_at,
    });
  }
  return map;
}

export function upsertUserProviderQuota(
  userId: string,
  providerId: string,
  limits: { rpmLimit: number; tpmLimit: number; dailyTokenLimit: number }
): ProviderQuotaLimits {
  const ts = nowIso();
  const rpmLimit = Math.min(100_000, Math.max(1, Math.round(limits.rpmLimit)));
  const tpmLimit = Math.min(100_000_000, Math.max(100, Math.round(limits.tpmLimit)));
  const dailyTokenLimit = Math.min(2_000_000_000, Math.max(1_000, Math.round(limits.dailyTokenLimit)));
  getDb()
    .prepare(
      `INSERT INTO provider_quotas (user_id, provider_id, rpm_limit, tpm_limit, daily_token_limit, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id, provider_id) DO UPDATE SET
         rpm_limit = excluded.rpm_limit,
         tpm_limit = excluded.tpm_limit,
         daily_token_limit = excluded.daily_token_limit,
         updated_at = excluded.updated_at`
    )
    .run(userId, providerId, rpmLimit, tpmLimit, dailyTokenLimit, ts);
  return { rpmLimit, tpmLimit, dailyTokenLimit, updatedAt: ts };
}

export interface ResearchReportRow {
  id: string;
  user_id: string;
  folder_id: string | null;
  conversation_id: string | null;
  query: string;
  language: string;
  stage: string;
  status: string;
  background: number;
  sub_questions_json: string;
  sources_json: string;
  findings_json: string;
  unreadable_sources_json: string;
  report_markdown: string;
  citation_audit_json: string;
  follow_ups_json: string;
  provider_name: string;
  model: string;
  fallback_used: number;
  estimated_cost_usd: number;
  elapsed_ms: number;
  error: string;
  created_at: string;
  updated_at: string;
}

export function createResearchReportRecord(input: {
  id?: string;
  userId: string;
  query: string;
  language: string;
  subQuestions: unknown[];
  background?: boolean;
  folderId?: string | null;
}): ResearchReportRow {
  const id = input.id || uid('res');
  const ts = nowIso();
  getDb()
    .prepare(
      `INSERT INTO research_reports (
        id, user_id, folder_id, conversation_id, query, language, stage, status, background,
        sub_questions_json, sources_json, findings_json, unreadable_sources_json, report_markdown,
        citation_audit_json, follow_ups_json, provider_name, model, fallback_used, estimated_cost_usd,
        elapsed_ms, error, created_at, updated_at
      ) VALUES (?, ?, ?, NULL, ?, ?, 'planning', 'running', ?, ?, '[]', '[]', '[]', '', 'null', '[]', '', '', 0, 0, 0, '', ?, ?)`
    )
    .run(
      id,
      input.userId,
      input.folderId || null,
      input.query,
      input.language || 'en',
      input.background ? 1 : 0,
      JSON.stringify(input.subQuestions || []),
      ts,
      ts
    );
  return getResearchReportRecord(input.userId, id)!;
}

export function getResearchReportRecord(userId: string, id: string): ResearchReportRow | null {
  const row = getDb()
    .prepare('SELECT * FROM research_reports WHERE id = ? AND user_id = ?')
    .get(id, userId) as unknown as ResearchReportRow | undefined;
  return row || null;
}

export function listResearchReportRecords(userId: string, limit = 25): ResearchReportRow[] {
  return getDb()
    .prepare('SELECT * FROM research_reports WHERE user_id = ? ORDER BY updated_at DESC LIMIT ?')
    .all(userId, Math.min(100, Math.max(1, limit))) as unknown as ResearchReportRow[];
}

export function updateResearchReportRecord(
  userId: string,
  id: string,
  patch: Partial<{
    folder_id: string | null;
    conversation_id: string | null;
    stage: string;
    status: string;
    background: boolean;
    sub_questions_json: string;
    sources_json: string;
    findings_json: string;
    unreadable_sources_json: string;
    report_markdown: string;
    citation_audit_json: string;
    follow_ups_json: string;
    provider_name: string;
    model: string;
    fallback_used: boolean;
    estimated_cost_usd: number;
    elapsed_ms: number;
    error: string;
  }>
): ResearchReportRow | null {
  const current = getResearchReportRecord(userId, id);
  if (!current) return null;
  const ts = nowIso();
  getDb()
    .prepare(
      `UPDATE research_reports SET
        folder_id = ?,
        conversation_id = ?,
        stage = ?,
        status = ?,
        background = ?,
        sub_questions_json = ?,
        sources_json = ?,
        findings_json = ?,
        unreadable_sources_json = ?,
        report_markdown = ?,
        citation_audit_json = ?,
        follow_ups_json = ?,
        provider_name = ?,
        model = ?,
        fallback_used = ?,
        estimated_cost_usd = ?,
        elapsed_ms = ?,
        error = ?,
        updated_at = ?
      WHERE id = ? AND user_id = ?`
    )
    .run(
      patch.folder_id !== undefined ? patch.folder_id : current.folder_id,
      patch.conversation_id !== undefined ? patch.conversation_id : current.conversation_id,
      patch.stage ?? current.stage,
      patch.status ?? current.status,
      patch.background !== undefined ? (patch.background ? 1 : 0) : current.background,
      patch.sub_questions_json ?? current.sub_questions_json,
      patch.sources_json ?? current.sources_json,
      patch.findings_json ?? current.findings_json,
      patch.unreadable_sources_json ?? current.unreadable_sources_json,
      patch.report_markdown ?? current.report_markdown,
      patch.citation_audit_json ?? current.citation_audit_json,
      patch.follow_ups_json ?? current.follow_ups_json,
      patch.provider_name ?? current.provider_name,
      patch.model ?? current.model,
      patch.fallback_used !== undefined ? (patch.fallback_used ? 1 : 0) : current.fallback_used,
      patch.estimated_cost_usd ?? current.estimated_cost_usd,
      patch.elapsed_ms ?? current.elapsed_ms,
      patch.error ?? current.error,
      ts,
      id,
      userId
    );
  return getResearchReportRecord(userId, id);
}


