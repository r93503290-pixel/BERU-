export interface BilingualText {
  en: string;
  bn: string;
}

export type ConnectorAuthType = 'google_oauth' | 'api_key' | 'webhook' | 'none';
export type TriggerKind = 'app_event' | 'webhook' | 'schedule' | 'manual';
export type RiskCategory = 'financial' | 'destructive' | 'mass_communication' | 'workspace_mutation';

export interface ConnectorFieldSpec {
  key: string;
  label: BilingualText;
  type: 'string' | 'number' | 'boolean' | 'json' | 'select';
  required?: boolean;
  placeholder?: string;
  description?: BilingualText;
  options?: Array<{ value: string; label: string }>;
  defaultValue?: unknown;
}

export interface ConnectorTriggerDef {
  id: string;
  kind: TriggerKind;
  label: BilingualText;
  description: BilingualText;
  configFields: ConnectorFieldSpec[];
  samplePayload: Record<string, unknown>;
}

export interface ConnectorActionDef {
  id: string;
  label: BilingualText;
  description: BilingualText;
  risky?: boolean;
  riskCategory?: RiskCategory;
  inputFields: ConnectorFieldSpec[];
  outputFields: string[];
}

export interface ConnectorCredentials {
  accessToken?: string;
  refreshToken?: string;
  tokenUrl?: string;
  clientId?: string;
  clientSecret?: string;
  expiresAt?: string;
  apiKey?: string;
  webhookUrl?: string;
  botToken?: string;
  phoneNumberId?: string;
  extra?: Record<string, string>;
}

export interface ConnectorExecutionContext {
  userId: string;
  workflowId: string;
  runId: string;
  language: 'en' | 'bn';
  credentials: ConnectorCredentials;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /** Optional in-memory Google Sheet / Store override or live token passed from request */
  runtimeGoogleAccessToken?: string;
}

export interface ConnectorActionResult {
  ok: boolean;
  data: Record<string, unknown>;
  summary?: string;
}

export interface TriggerPollEvent {
  eventId: string;
  payload: Record<string, unknown>;
}

export interface AppConnector {
  id: string;
  name: BilingualText;
  description: BilingualText;
  authType: ConnectorAuthType;
  requiredScopes?: string[];
  credentialFields: ConnectorFieldSpec[];
  triggers: ConnectorTriggerDef[];
  actions: ConnectorActionDef[];
  executeAction(
    actionId: string,
    params: Record<string, unknown>,
    ctx: ConnectorExecutionContext
  ): Promise<ConnectorActionResult>;
  checkTrigger?(
    triggerId: string,
    config: Record<string, unknown>,
    cursor: string,
    ctx: ConnectorExecutionContext
  ): Promise<{ events: TriggerPollEvent[]; nextCursor: string }>;
}

export interface ConnectorDescriptor {
  id: string;
  name: BilingualText;
  description: BilingualText;
  authType: ConnectorAuthType;
  requiredScopes?: string[];
  credentialFields: ConnectorFieldSpec[];
  triggers: ConnectorTriggerDef[];
  actions: ConnectorActionDef[];
}

/**
 * Safely resolve dotted/indexed path like `trigger.from` or `steps.agent.reply` or `steps.step_1.rows.0.price`
 */
export function getPathValue(source: unknown, pathExpr: string): unknown {
  const clean = String(pathExpr || '').trim();
  if (!clean) return undefined;
  const parts = clean
    .replace(/\[(\d+)\]/g, '.$1')
    .split('.')
    .filter((p) => p.length > 0);
  let cur: unknown = source;
  for (const part of parts) {
    if (part === '__proto__' || part === 'constructor' || part === 'prototype') {
      return undefined;
    }
    if (cur === null || cur === undefined) return undefined;
    if (Array.isArray(cur)) {
      const idx = Number(part);
      if (!Number.isInteger(idx) || idx < 0 || idx >= cur.length) return undefined;
      cur = cur[idx];
    } else if (typeof cur === 'object') {
      const rec = cur as Record<string, unknown>;
      if (!Object.prototype.hasOwnProperty.call(rec, part)) return undefined;
      cur = rec[part];
    } else {
      return undefined;
    }
  }
  return cur;
}

const FULL_EXPR_RE = /^\{\{\s*([^{}]+?)\s*\}\}$/;
const INTERP_RE = /\{\{\s*([^{}]+?)\s*\}\}/g;

export function resolveTemplateString(template: string, scope: Record<string, unknown>): unknown {
  const exact = template.match(FULL_EXPR_RE);
  if (exact) {
    const val = getPathValue(scope, exact[1]);
    return val === undefined ? '' : val;
  }
  return template.replace(INTERP_RE, (_m, expr: string) => {
    const val = getPathValue(scope, expr);
    if (val === undefined || val === null) return '';
    if (typeof val === 'object') {
      try {
        return JSON.stringify(val);
      } catch {
        return String(val);
      }
    }
    return String(val);
  });
}

export function resolveTemplateValue(value: unknown, scope: Record<string, unknown>): unknown {
  if (typeof value === 'string') {
    return resolveTemplateString(value, scope);
  }
  if (Array.isArray(value)) {
    return value.map((item) => resolveTemplateValue(item, scope));
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      out[k] = resolveTemplateValue(v, scope);
    }
    return out;
  }
  return value;
}

export function pickGoogleAccessToken(ctx: ConnectorExecutionContext): string {
  return String(ctx.runtimeGoogleAccessToken || ctx.credentials.accessToken || '').trim();
}
