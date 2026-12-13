import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express, { type Express, type Response } from 'express';
import {
  createSessionToken,
  encryptSecret,
  hashPassword,
  hashToken,
  maskApiKey,
  tryDecryptSecret,
  verifyPassword,
} from './server/crypto.ts';
import {
  computeLocalEmbedding,
  createSession,
  createUser,
  deleteSessionByHash,
  ensureDefaultAgentForUser,
  ensureDefaultProvidersForUser,
  ensureRotationPolicy,
  ensureUserSettings,
  generateWebhookToken,
  getDb,
  getSyncTelemetry24h,
  getUserByEmail,
  getUserByGoogleSub,
  getUserById,
  getUserCount,
  getUserStats,
  listUserSessions,
  logAudit,
  nowIso,
  recordSyncTelemetry,
  recordUsage,
  revokeOtherUserSessions,
  revokeUserSession,
  safeJsonParse,
  uid,
  updateRotationPolicy,
  updateUserPassword,
  updateUserProfile,
  updateUserSettings,
  upsertUserProviderQuota,
} from './server/db.ts';
import {
  clearSessionCookie,
  getClientIp,
  parseDeviceLabel,
  requireAuth,
  setSessionCookie,
  validateProviderUrl,
  type AuthedRequest,
} from './server/security.ts';
import {
  attachWebSocketServer,
  broadcastToUser,
  disconnectSessionSockets,
  getUserPresence,
} from './server/realtime.ts';
import { attachLiveVoiceWebSocket } from './server/live-voice.ts';
import {
  clearUserNotifications,
  dispatchUserNotification,
  getNotificationPreferences,
  getPublicVapidKey,
  listPushSubscriptions,
  listUserNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  removePushSubscription,
  savePushSubscription,
  updateNotificationPreferences,
} from './server/notifications.ts';
import {
  AGENT_SYSTEM_PROMPT,
  AGENT_TOOL_CATALOG,
  buildAgentSystemPrompt,
  cleanApiKeyValue,
  validateAgentCall,
  AGENT_CONFIDENCE_THRESHOLD,
  buildSystemPrompt,
  classifyUserIntent,
  clearPendingApproval,
  clearProviderHealth,
  clearUserProviderCooldowns,
  containsSensitiveSecret,
  deduplicateAndRankCitations,
  executeAgentTool,
  formatAiError,
  generateConversationSummary,
  generateProviderImage,
  getPendingApproval,
  getRecentRotationEvents,
  getSystemGeminiProvider,
  getUserProviderHealthSnapshots,
  getUserProviderQuotaOverview,
  getVoiceCapabilities,
  invokeProviderChat,
  listUserProviders,
  normalizeGeminiModel,
  normalizeProviderRow,
  parseAgentJson,
  recordProviderFailure,
  recordRotationEvent,
  resolveDefaultAgentChain,
  getDedicatedAgentStatus,
  isProviderHealthy,
  type AgentChainEntry,
  resolveProviderChainForUser,
  resolveProviderForUser,
  RISKY_TOOLS,
  runDeepResearchSearch,
  saveVectorMemory,
  searchRelevantMemories,
  searchWebSources,
  shouldRotateOnError,
  storePendingApproval,
  streamProviderChat,
  streamWithFailover,
  synthesizeSpeech,
  testProviderConnection,
  transcribeAudioBuffer,
  type ChatAttachment,
  type ChatHistoryTurn,
  type ChatIntent,
  type NormalizedProvider,
  type ProviderRecord,
} from './server/ai.ts';
import {
  computeNextRun,
  executeAutomation,
  parseNaturalLanguageAutomation,
  startAutomationScheduler,
  type AutomationRow,
} from './server/scheduler.ts';
import {
  getUserAccessibilitySnapshot,
  heuristicPlanFromTree,
  setUserAccessibilitySnapshot,
  validateGestureCommand,
} from './server/accessibility.ts';
import { extractTextFromDataUrl } from './server/docparse.ts';
import { getConnector, listConnectorDescriptors } from './server/connectors/registry.ts';
import {
  deleteConnectorConnection,
  getValidConnectorCredentials,
  listUserConnectorConnections,
  saveConnectorConnection,
} from './server/connectors/token-vault.ts';
import type { ConnectorCredentials } from './server/connectors/types.ts';
import {
  approveWorkflowRun,
  buildOrderAssistantWorkflowTemplate,
  computeWorkflowNextRun,
  EnqueueError,
  enqueueWorkflowRun,
  generateWorkflowWebhookSecret,
  normalizeWorkflowDefinition,
  processWorkflowRun,
  rejectWorkflowRun,
  startWorkflowWorker,
  type WorkflowRow,
  type WorkflowRunRow,
} from './server/workflow-engine.ts';
import {
  askResearchFollowUp,
  getResearchRunView,
  listResearchRunViews,
  planResearchQuery,
  saveResearchReportToFolder,
  setResearchRunBackground,
  startDeepResearchJob,
  stopDeepResearchRun,
  subscribeResearchRun,
  type ResearchSubQuestion,
} from './server/deep-research.ts';
import {
  executeAgentReachChannel,
  extractUrlsFromText,
  fetchPublicLiveData,
  PUBLIC_API_CATALOG,
} from './server/agent-reach.ts';

function sseWrite(res: Response, data: unknown): void {
  res.write(`data: ${JSON.stringify(data)}\n\n`);
}

function getSyncClientId(req: AuthedRequest): string | undefined {
  const raw = req.headers['x-sync-client-id'];
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim().slice(0, 80);
  return trimmed || undefined;
}

function getRelevantMemories(userId: string, query: string, folderId?: string | null): string[] {
  const settings = ensureUserSettings(userId);
  if (settings.memoryEnabled === false) return [];
  return searchRelevantMemories(userId, query, { folderId, limit: 8 }).map((m) => m.content);
}

function sanitizeHistory(raw: unknown): ChatHistoryTurn[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (item): item is { role: string; content: string } =>
        Boolean(item && typeof item === 'object' && typeof (item as { content?: unknown }).content === 'string')
    )
    .slice(-20)
    .map((item) => ({
      role: item.role === 'assistant' ? 'assistant' : 'user',
      content: item.content.slice(0, 12000),
    }));
}

function sanitizeAttachments(raw: unknown, singleDataUrl?: unknown): ChatAttachment[] {
  const list: ChatAttachment[] = [];
  if (Array.isArray(raw)) {
    for (const item of raw.slice(0, 4)) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      list.push({
        name: String(obj.name || 'attachment').slice(0, 120),
        mimeType: String(obj.mimeType || 'application/octet-stream').slice(0, 80),
        dataUrl: typeof obj.dataUrl === 'string' && obj.dataUrl.startsWith('data:') ? obj.dataUrl : undefined,
        textContent: typeof obj.textContent === 'string' ? obj.textContent.slice(0, 40000) : undefined,
      });
    }
  }
  if (typeof singleDataUrl === 'string' && singleDataUrl.startsWith('data:') && !list.length) {
    const mimeMatch = singleDataUrl.match(/^data:([^;]+);base64,/);
    list.push({
      name: 'attachment',
      mimeType: mimeMatch?.[1] || 'image/png',
      dataUrl: singleDataUrl,
    });
  }
  return list;
}

const PDF_MIME_TYPE = 'application/pdf';
const DOCX_MIME_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

/**
 * Same as sanitizeAttachments, but extracts real text from binary documents
 * (PDF/DOCX) so every AI provider can read them, not just vision-capable ones.
 * The original dataUrl is preserved for providers with native document/vision support.
 */
async function sanitizeAttachmentsAsync(raw: unknown, singleDataUrl?: unknown): Promise<ChatAttachment[]> {
  const list = sanitizeAttachments(raw, singleDataUrl);
  await Promise.all(
    list.map(async (item) => {
      if (item.textContent && item.textContent.trim()) return;
      const mime = (item.mimeType || '').toLowerCase();
      const name = item.name.toLowerCase();
      const isPdf = mime === PDF_MIME_TYPE || name.endsWith('.pdf');
      const isDocx = mime === DOCX_MIME_TYPE || name.endsWith('.docx');
      if ((!isPdf && !isDocx) || !item.dataUrl) return;
      const extracted = await extractTextFromDataUrl(item.dataUrl, item.mimeType);
      if (!extracted) return;
      if (extracted.textContent) {
        item.textContent = extracted.textContent;
      } else if (extracted.warning) {
        item.textContent = `[Document "${item.name}": ${extracted.warning}]`;
      }
    })
  );
  return list;
}

export function createApp(): Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use((_req, res, next) => {
    res.setHeader('Permissions-Policy', 'microphone=(self), camera=(self), display-capture=(self)');
    next();
  });
  app.use(express.json({ limit: '16mb' }));

  /* ---------------- HEALTH & AUTH ---------------- */
  app.get('/api/health', (req: AuthedRequest, res) => {
    const sys = getSystemGeminiProvider();
    let firebaseConfigured = false;
    try {
      const cfgPath = path.join(process.cwd(), 'firebase-applet-config.json');
      if (fs.existsSync(cfgPath)) {
        const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as Record<string, unknown>;
        firebaseConfigured = Boolean(
          parsed.projectId && parsed.appId && parsed.apiKey && parsed.authDomain
        );
      }
    } catch {
      firebaseConfigured = false;
    }
    res.json({
      ok: true,
      version: '2.0.0',
      encryption: 'AES-256-GCM',
      storage: 'node:sqlite',
      authRequired: true,
      firebaseConfigured,
      googleClientIdConfigured: Boolean(process.env.GOOGLE_CLIENT_ID?.trim()),
      geminiSystemReady: Boolean(sys),
      uptimeSeconds: Math.round(process.uptime()),
      totalUsers: getUserCount(),
    });
  });

  app.get('/api/auth/config', (_req, res) => {
    res.json({
      googleClientId: process.env.GOOGLE_CLIENT_ID?.trim() || '',
      hasUsers: getUserCount() > 0,
    });
  });

  app.get('/api/auth/me', requireAuth, (req: AuthedRequest, res) => {
    res.json({ user: req.user, sessionId: req.sessionId });
  });

  app.post('/api/auth/register', (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const name = String(req.body?.name || '').trim();
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      res.status(400).json({ error: 'Valid email address is required.' });
      return;
    }
    if (password.length < 8) {
      res.status(400).json({ error: 'Password must be at least 8 characters.' });
      return;
    }
    if (getUserByEmail(email)) {
      res.status(409).json({ error: 'An account with this email already exists.' });
      return;
    }
    const user = createUser({
      email,
      name: name || email.split('@')[0],
      authProvider: 'local',
      passwordHash: hashPassword(password),
    });
    const token = createSessionToken();
    const userAgent = String(req.headers['user-agent'] || '');
    const deviceLabel = parseDeviceLabel(userAgent);
    const sessionId = createSession(user.id, hashToken(token), {
      userAgent,
      deviceLabel,
      ipAddress: getClientIp(req),
    });
    setSessionCookie(req, res, token);
    res.status(201).json({ user, token, sessionId });
  });

  app.post('/api/auth/login', async (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    if (!email || !password) {
      res.status(400).json({ error: 'Email and password are required.' });
      return;
    }
    const found = getUserByEmail(email);
    if (!found || !found.password_hash || !verifyPassword(password, found.password_hash)) {
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }
    const token = createSessionToken();
    const userAgent = String(req.headers['user-agent'] || '');
    const deviceLabel = parseDeviceLabel(userAgent);
    const sessionId = createSession(found.id, hashToken(token), {
      userAgent,
      deviceLabel,
      ipAddress: getClientIp(req),
    });
    setSessionCookie(req, res, token);
    logAudit(found.id, 'info', 'Signed in', `Local password · ${deviceLabel}`);
    broadcastToUser(found.id, { type: 'sessions:updated' });
    await dispatchUserNotification(found.id, {
      category: 'security_auth',
      title: 'New sign-in to Beru AI',
      body: `Signed in from ${deviceLabel}`,
      url: '/?view=settings',
      priority: 'normal',
    }).catch(() => {});
    const { password_hash: _ph, ...user } = found;
    res.json({ user, token, sessionId });
  });

  app.post('/api/auth/google', async (req, res) => {
    const idToken = String(req.body?.credential || req.body?.idToken || '').trim();
    const expectedAud = process.env.GOOGLE_CLIENT_ID?.trim();
    if (!expectedAud) {
      res.status(400).json({ error: 'GOOGLE_CLIENT_ID is not configured on the server.' });
      return;
    }
    if (!idToken) {
      res.status(400).json({ error: 'Google ID token credential is required.' });
      return;
    }
    try {
      const verifyRes = await fetch(
        `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`,
        { signal: AbortSignal.timeout(8000) }
      );
      const info = (await verifyRes.json().catch(() => ({}))) as {
        aud?: string;
        sub?: string;
        email?: string;
        email_verified?: string;
        name?: string;
        picture?: string;
        error_description?: string;
      };
      if (!verifyRes.ok || info.aud !== expectedAud || info.email_verified !== 'true' || !info.sub || !info.email) {
        res.status(401).json({ error: info.error_description || 'Invalid Google ID token.' });
        return;
      }
      let user = getUserByGoogleSub(info.sub) || getUserByEmail(info.email);
      if (!user) {
        user = createUser({
          email: info.email,
          name: info.name || info.email.split('@')[0],
          avatarUrl: info.picture || '',
          authProvider: 'google',
          googleSub: info.sub,
        });
      }
      const token = createSessionToken();
      const userAgent = String(req.headers['user-agent'] || '');
      const deviceLabel = parseDeviceLabel(userAgent);
      const sessionId = createSession(user.id, hashToken(token), {
        userAgent,
        deviceLabel,
        ipAddress: getClientIp(req),
      });
      setSessionCookie(req, res, token);
      logAudit(user.id, 'info', 'Signed in', `Google OAuth 2.0 · ${deviceLabel}`);
      broadcastToUser(user.id, { type: 'sessions:updated' });
      await dispatchUserNotification(user.id, {
        category: 'security_auth',
        title: 'Google sign-in detected',
        body: `Signed in from ${deviceLabel}`,
        url: '/?view=settings',
        priority: 'normal',
      }).catch(() => {});
      res.json({ user, token, sessionId });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Google verification failed.' });
    }
  });

  app.post('/api/auth/logout', requireAuth, (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const revokedId = req.sessionId;
    if (req.sessionToken) deleteSessionByHash(hashToken(req.sessionToken));
    clearSessionCookie(req, res);
    if (revokedId) {
      disconnectSessionSockets(userId, [revokedId], 'Signed out');
      broadcastToUser(userId, { type: 'sessions:updated' });
    }
    res.json({ ok: true });
  });

  app.patch('/api/auth/profile', requireAuth, (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : undefined;
    const avatarUrl = typeof req.body?.avatar_url === 'string' ? req.body.avatar_url.trim() : undefined;
    if (name !== undefined && !name) {
      res.status(400).json({ error: 'Display name cannot be empty.' });
      return;
    }
    if (avatarUrl) {
      try {
        const parsed = new URL(avatarUrl);
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
          res.status(400).json({ error: 'Avatar URL must use http or https.' });
          return;
        }
      } catch {
        res.status(400).json({ error: 'Invalid avatar URL.' });
        return;
      }
    }
    const updated = updateUserProfile(userId, { name, avatar_url: avatarUrl });
    if (!updated) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }
    logAudit(userId, 'info', 'Profile updated', updated.name);
    broadcastToUser(userId, { type: 'user:updated', user: updated }, { excludeClientId: getSyncClientId(req) });
    res.json({ user: updated });
  });

  app.post('/api/auth/change-password', requireAuth, async (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const currentPassword = String(req.body?.currentPassword || '');
    const newPassword = String(req.body?.newPassword || '');
    const revokeOthers = Boolean(req.body?.revokeOthers);
    if (newPassword.length < 8) {
      res.status(400).json({ error: 'New password must be at least 8 characters.' });
      return;
    }
    const existing = getUserById(userId);
    if (!existing) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }
    if (existing.password_hash) {
      if (!currentPassword || !verifyPassword(currentPassword, existing.password_hash)) {
        res.status(401).json({ error: 'Current password is incorrect.' });
        return;
      }
    }
    updateUserPassword(userId, hashPassword(newPassword));
    let revokedCount = 0;
    if (revokeOthers && req.sessionId) {
      const revokedIds = revokeOtherUserSessions(userId, req.sessionId);
      revokedCount = revokedIds.length;
      disconnectSessionSockets(userId, revokedIds, 'Password changed');
      broadcastToUser(userId, { type: 'sessions:updated' });
    }
    logAudit(userId, 'info', 'Password updated', revokeOthers ? `Revoked ${revokedCount} other session(s)` : 'Kept sessions');
    await dispatchUserNotification(userId, {
      category: 'security_auth',
      title: 'Account password updated',
      body: revokeOthers ? `Password changed and ${revokedCount} other session(s) signed out.` : 'Your Beru AI password was updated.',
      url: '/?view=settings',
      priority: 'high',
    }).catch(() => {});
    res.json({ ok: true, revokedCount });
  });

  app.get('/api/auth/sessions', requireAuth, (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const sessions = listUserSessions(userId, req.sessionId);
    const liveDevices = getUserPresence(userId);
    res.json({ sessions, currentSessionId: req.sessionId, liveDevices });
  });

  app.delete('/api/auth/sessions/:id', requireAuth, async (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const targetId = String(req.params.id);
    if (req.sessionId && targetId === req.sessionId) {
      res.status(400).json({ error: 'Use Sign out to end your current session.' });
      return;
    }
    const ok = revokeUserSession(userId, targetId);
    if (!ok) {
      res.status(404).json({ error: 'Session not found.' });
      return;
    }
    disconnectSessionSockets(userId, [targetId], 'Session revoked from another device');
    broadcastToUser(userId, { type: 'sessions:updated' });
    logAudit(userId, 'warn', 'Session revoked', targetId);
    await dispatchUserNotification(userId, {
      category: 'security_auth',
      title: 'Device session revoked',
      body: 'An active session was signed out remotely.',
      url: '/?view=settings',
      priority: 'high',
    }).catch(() => {});
    res.json({ ok: true });
  });

  app.post('/api/auth/sessions/revoke-others', requireAuth, async (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const currentId = req.sessionId || '';
    const revokedIds = revokeOtherUserSessions(userId, currentId);
    disconnectSessionSockets(userId, revokedIds, 'Signed out from another device');
    broadcastToUser(userId, { type: 'sessions:updated' });
    logAudit(userId, 'warn', 'Other sessions revoked', `${revokedIds.length} session(s) ended`);
    if (revokedIds.length > 0) {
      await dispatchUserNotification(userId, {
        category: 'security_auth',
        title: 'All other devices signed out',
        body: `Ended ${revokedIds.length} other session(s).`,
        url: '/?view=settings',
        priority: 'high',
      }).catch(() => {});
    }
    res.json({ ok: true, revokedCount: revokedIds.length });
  });

  /* ---------------- BOOTSTRAP & SETTINGS ---------------- */
  app.get('/api/bootstrap', requireAuth, (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const d = getDb();
    ensureDefaultProvidersForUser(userId);
    ensureDefaultAgentForUser(userId);
    const settings = ensureUserSettings(userId);
    const providers = listUserProviders(userId);
    const conversations = d
      .prepare('SELECT id, title, summary, summary_updated_at, starred, folder_id, created_at, updated_at FROM conversations WHERE user_id = ? ORDER BY updated_at DESC LIMIT 120')
      .all(userId);
    const memories = d
      .prepare('SELECT id, user_id, content, category, pinned, folder_id, source, created_at, updated_at FROM memories WHERE user_id = ? ORDER BY pinned DESC, updated_at DESC LIMIT 100')
      .all(userId);
    const automations = d
      .prepare('SELECT * FROM automations WHERE user_id = ? ORDER BY created_at DESC LIMIT 60')
      .all(userId);
    const assets = d
      .prepare('SELECT id, kind, prompt, provider_name, model, mime_type, data_url as url, created_at FROM assets WHERE user_id = ? ORDER BY created_at DESC LIMIT 40')
      .all(userId);
    const auditLogs = d
      .prepare('SELECT * FROM audit_logs WHERE user_id = ? ORDER BY created_at DESC LIMIT 80')
      .all(userId);
    const rawAgents = d
      .prepare('SELECT * FROM agents WHERE user_id = ? ORDER BY is_default DESC, updated_at DESC LIMIT 60')
      .all(userId) as Array<Record<string, unknown>>;
    const agents = rawAgents.map((a) => ({
      ...a,
      enabled: Boolean(a.enabled),
      isDefault: Boolean(a.is_default),
      folder_id: a.folder_id ? String(a.folder_id) : null,
      tools: safeJsonParse<string[]>(String(a.tools_json || '[]'), ['web_search', 'calculator']),
      approvalTools: safeJsonParse<string[]>(String(a.approval_tools_json || '[]'), Array.from(RISKY_TOOLS)),
      dataSources: safeJsonParse<Array<{ label: string; kind: string; url: string; description?: string }>>(
        String(a.data_sources_json || '[]'),
        []
      ),
    }));
    const stats = getUserStats(userId);
    const folders = d
      .prepare('SELECT id, name, created_at, updated_at FROM folders WHERE user_id = ? ORDER BY created_at ASC LIMIT 100')
      .all(userId);
    const notifData = listUserNotifications(userId, 50);
    const notificationPreferences = getNotificationPreferences(userId);
    const voiceHistory = (
      d
        .prepare(
          `SELECT id, text, prompt_text, source, engine, voice_gender, voice_lang, voice_rate,
                  duration_ms, mime_type,
                  CASE WHEN length(audio_data_url) > 0 THEN 1 ELSE 0 END as has_audio,
                  interrupted, created_at
           FROM voice_history
           WHERE user_id = ?
           ORDER BY created_at DESC
           LIMIT 80`
        )
        .all(userId) as Array<Record<string, unknown>>
    ).map((row) => ({
      id: String(row.id),
      text: String(row.text || ''),
      prompt_text: String(row.prompt_text || ''),
      source: String(row.source || 'preview'),
      engine: String(row.engine || 'device'),
      voice_gender: row.voice_gender === 'male' ? 'male' : 'female',
      voice_lang: String(row.voice_lang || 'en-US'),
      voice_rate: Number(row.voice_rate || 1),
      duration_ms: Number(row.duration_ms || 0),
      mime_type: String(row.mime_type || ''),
      has_audio: Boolean(row.has_audio),
      interrupted: Boolean(row.interrupted),
      created_at: String(row.created_at || ''),
    }));
    res.json({
      user: req.user,
      sessionId: req.sessionId,
      settings,
      providers,
      rotationPolicy: ensureRotationPolicy(userId),
      conversations,
      folders,
      memories,
      automations,
      assets,
      voiceHistory,
      auditLogs,
      agents,
      agentToolCatalog: AGENT_TOOL_CATALOG,
      stats,
      notifications: notifData.notifications,
      unreadNotificationCount: notifData.unreadCount,
      notificationPreferences,
      liveDevices: getUserPresence(userId),
      server: {
        version: '2.0.0',
        encryption: 'AES-256-GCM',
        storage: 'node:sqlite',
        geminiSystemReady: Boolean(getSystemGeminiProvider()),
        googleClientIdConfigured: Boolean(process.env.GOOGLE_CLIENT_ID?.trim()),
      },
    });
  });

  app.put('/api/settings', requireAuth, (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const updated = updateUserSettings(userId, req.body || {});
    broadcastToUser(userId, { type: 'settings:updated', settings: updated }, { excludeClientId: getSyncClientId(req) });
    res.json({ settings: updated });
  });

  /* ---------------- PROVIDERS ---------------- */
  app.get('/api/providers', requireAuth, (req: AuthedRequest, res) => {
    res.json({ providers: listUserProviders(req.user!.id) });
  });

  app.get('/api/providers/rotation-policy', requireAuth, (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    res.json({
      policy: ensureRotationPolicy(userId),
      healthSnapshots: getUserProviderHealthSnapshots(userId),
      recentRotations: getRecentRotationEvents(userId),
    });
  });

  app.put('/api/providers/rotation-policy', requireAuth, (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const validProviderIds = new Set(listUserProviders(userId).map((p) => p.id));
    const filteredBody = { ...body };
    if (Array.isArray(filteredBody.backupProviderIds)) {
      filteredBody.backupProviderIds = filteredBody.backupProviderIds.filter(
        (id: unknown) => typeof id === 'string' && validProviderIds.has(id)
      );
    }
    const policy = updateRotationPolicy(userId, filteredBody);
    logAudit(
      userId,
      'info',
      'API rotation policy updated',
      `${policy.enabled ? 'Enabled' : 'Paused'} · ${policy.strategy} · ${policy.cooldownSeconds}s cooldown`
    );
    broadcastToUser(
      userId,
      { type: 'rotation_policy:updated', policy },
      { excludeClientId: getSyncClientId(req) }
    );
    res.json({
      policy,
      healthSnapshots: getUserProviderHealthSnapshots(userId),
      recentRotations: getRecentRotationEvents(userId),
    });
  });

  app.post('/api/providers/rotation-policy/reset-cooldowns', requireAuth, (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    clearUserProviderCooldowns(userId);
    logAudit(userId, 'info', 'Provider cooldowns cleared', 'All active rate-limit cooldowns reset');
    res.json({
      ok: true,
      healthSnapshots: getUserProviderHealthSnapshots(userId),
      recentRotations: getRecentRotationEvents(userId),
    });
  });

  app.get('/api/providers/quotas', requireAuth, (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    res.json(getUserProviderQuotaOverview(userId));
  });

  app.put('/api/providers/:id/quotas', requireAuth, (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const providerId = String(req.params.id || '').trim();
    const target = listUserProviders(userId).find((p) => p.id === providerId);
    if (!target) {
      res.status(404).json({ error: 'Provider not found.' });
      return;
    }
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const rpmLimit = Number(body.rpmLimit);
    const tpmLimit = Number(body.tpmLimit);
    const dailyTokenLimit = Number(body.dailyTokenLimit);

    if (
      !Number.isFinite(rpmLimit) ||
      rpmLimit < 1 ||
      rpmLimit > 100_000 ||
      !Number.isFinite(tpmLimit) ||
      tpmLimit < 100 ||
      tpmLimit > 100_000_000 ||
      !Number.isFinite(dailyTokenLimit) ||
      dailyTokenLimit < 1_000 ||
      dailyTokenLimit > 2_000_000_000
    ) {
      res.status(400).json({
        error:
          'Invalid quota limits. RPM must be 1–100,000, TPM must be 100–100,000,000, and daily limit must be 1,000–2,000,000,000.',
      });
      return;
    }

    const saved = upsertUserProviderQuota(userId, providerId, {
      rpmLimit,
      tpmLimit,
      dailyTokenLimit,
    });
    logAudit(
      userId,
      'info',
      'Provider quota limits updated',
      `${target.name} · ${saved.rpmLimit} RPM · ${saved.tpmLimit} TPM · ${saved.dailyTokenLimit} daily`
    );
    broadcastToUser(
      userId,
      { type: 'provider_quotas:updated', providerId },
      { excludeClientId: getSyncClientId(req) }
    );
    const overview = getUserProviderQuotaOverview(userId);
    res.json({
      ok: true,
      limits: saved,
      ...overview,
    });
  });

  app.post('/api/providers', requireAuth, async (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    try {
      const name = String(req.body?.name || '').trim();
      const vendor = String(req.body?.vendor || 'openai').trim();
      const rawDefaultModel = String(req.body?.defaultModel || '').trim();
      const defaultModel = vendor === 'google' ? normalizeGeminiModel(rawDefaultModel) : rawDefaultModel;
      const allowLocal = Boolean(req.body?.allowLocal);
      const baseUrl = (await validateProviderUrl(String(req.body?.baseUrl || ''), allowLocal)).replace(/\/+$/, '');
      if (!name || !defaultModel) {
        res.status(400).json({ error: 'Name and defaultModel are required.' });
        return;
      }
      const apiKey = cleanApiKeyValue(req.body?.apiKey);
      const encryptedKey = apiKey ? encryptSecret(apiKey) : '';
      const maskedKey = apiKey ? maskApiKey(apiKey) : '';
      const rawModels: string[] = Array.isArray(req.body?.models)
        ? req.body.models.map((m: unknown) => String(m)).filter(Boolean)
        : [];
      const models: string[] = vendor === 'google'
        ? Array.from(new Set(rawModels.map((m) => normalizeGeminiModel(m)).filter(Boolean)))
        : rawModels;
      const capabilities = Array.isArray(req.body?.capabilities) && req.body.capabilities.length
        ? req.body.capabilities.map(String)
        : ['chat'];
      const priority = Number(req.body?.priority) || 50;
      const shouldActivate = Boolean(apiKey || (vendor === 'ollama' && baseUrl));
      const enabled = req.body?.enabled !== undefined ? (req.body.enabled ? 1 : 0) : shouldActivate ? 1 : 0;
      const id = uid('prv');
      const now = nowIso();

      getDb()
        .prepare(
          `INSERT INTO providers (id, user_id, name, vendor, base_url, encrypted_key, masked_key, default_model, models_json, capabilities_json, priority, allow_local, enabled, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          id,
          userId,
          name.slice(0, 80),
          vendor.slice(0, 40),
          baseUrl,
          encryptedKey,
          maskedKey,
          defaultModel.slice(0, 120),
          JSON.stringify(models),
          JSON.stringify(capabilities),
          priority,
          allowLocal ? 1 : 0,
          enabled,
          now,
          now
        );
      logAudit(userId, 'info', 'Provider added', `${name} (${vendor})`);
      const row = getDb().prepare('SELECT * FROM providers WHERE id = ?').get(id) as unknown as ProviderRecord;
      const provider = normalizeProviderRow(row);
      broadcastToUser(userId, { type: 'provider:upsert', provider }, { excludeClientId: getSyncClientId(req) });
      res.status(201).json({ provider });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid provider.' });
    }
  });

  app.patch('/api/providers/:id', requireAuth, async (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const id = String(req.params.id);
    if (id === 'gemini-system' || id === 'gemini-lite-system') {
      res.status(400).json({ error: 'Built-in Gemini provider is managed by server environment.' });
      return;
    }
    const existing = getDb()
      .prepare('SELECT * FROM providers WHERE id = ? AND user_id = ?')
      .get(id, userId) as unknown as ProviderRecord | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Provider not found.' });
      return;
    }

    try {
      const vendor = req.body?.vendor !== undefined ? String(req.body.vendor).trim() : existing.vendor;
      const allowLocal = req.body?.allowLocal !== undefined ? Boolean(req.body.allowLocal) : Boolean(existing.allow_local);
      const baseUrl = (
        req.body?.baseUrl !== undefined
          ? await validateProviderUrl(String(req.body.baseUrl), allowLocal)
          : existing.base_url
      ).replace(/\/+$/, '');
      const name = req.body?.name !== undefined ? String(req.body.name).trim() : existing.name;
      const rawDefaultModel = req.body?.defaultModel !== undefined ? String(req.body.defaultModel).trim() : existing.default_model;
      const defaultModel = vendor === 'google' ? normalizeGeminiModel(rawDefaultModel) : rawDefaultModel;
      const modelsJson = Array.isArray(req.body?.models)
        ? JSON.stringify(
            vendor === 'google'
              ? Array.from(new Set(req.body.models.map((m: unknown) => normalizeGeminiModel(String(m))).filter(Boolean)))
              : req.body.models.map(String).filter(Boolean)
          )
        : existing.models_json;
      const capsJson = Array.isArray(req.body?.capabilities)
        ? JSON.stringify(req.body.capabilities.map(String))
        : existing.capabilities_json;
      const priority = req.body?.priority !== undefined ? Number(req.body.priority) || 50 : existing.priority;

      let encryptedKey = existing.encrypted_key;
      let maskedKey = existing.masked_key;
      const cleanedIncomingKey = typeof req.body?.apiKey === 'string' ? cleanApiKeyValue(req.body.apiKey) : '';
      const keyProvided = cleanedIncomingKey.length > 0;
      if (keyProvided) {
        encryptedKey = encryptSecret(cleanedIncomingKey);
        maskedKey = maskApiKey(cleanedIncomingKey);
      }

      const ollamaActivated = vendor === 'ollama' && req.body?.baseUrl !== undefined && Boolean(baseUrl);
      const enabled =
        req.body?.enabled !== undefined
          ? req.body.enabled
            ? 1
            : 0
          : keyProvided || ollamaActivated
            ? 1
            : existing.enabled;

      const statusMsg =
        keyProvided || ollamaActivated ? 'Activated & ready' : existing.last_test_message;

      getDb()
        .prepare(
          `UPDATE providers
           SET name = ?, vendor = ?, base_url = ?, encrypted_key = ?, masked_key = ?, default_model = ?, models_json = ?, capabilities_json = ?, priority = ?, allow_local = ?, enabled = ?, last_test_message = ?, updated_at = ?
           WHERE id = ? AND user_id = ?`
        )
        .run(
          name,
          vendor,
          baseUrl,
          encryptedKey,
          maskedKey,
          defaultModel,
          modelsJson,
          capsJson,
          priority,
          allowLocal ? 1 : 0,
          enabled,
          statusMsg,
          nowIso(),
          id,
          userId
        );
      clearProviderHealth(id);
      logAudit(userId, 'info', 'Provider updated', name);
      const updated = getDb().prepare('SELECT * FROM providers WHERE id = ?').get(id) as unknown as ProviderRecord;
      const provider = normalizeProviderRow(updated);
      broadcastToUser(userId, { type: 'provider:upsert', provider }, { excludeClientId: getSyncClientId(req) });
      res.json({ provider });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to update provider.' });
    }
  });

  app.delete('/api/providers/:id', requireAuth, (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const provId = String(req.params.id);
    const result = getDb().prepare('DELETE FROM providers WHERE id = ? AND user_id = ?').run(provId, userId);
    if (!result.changes) {
      res.status(404).json({ error: 'Provider not found.' });
      return;
    }
    logAudit(userId, 'warn', 'Provider deleted', provId);
    broadcastToUser(userId, { type: 'provider:delete', id: provId }, { excludeClientId: getSyncClientId(req) });
    res.json({ ok: true });
  });

  app.post('/api/providers/test-draft', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const allowLocal = Boolean(req.body?.allowLocal);
      const baseUrl = (await validateProviderUrl(String(req.body?.baseUrl || ''), allowLocal)).replace(/\/+$/, '');
      const cleanedDraftKey = cleanApiKeyValue(req.body?.apiKey);
      const result = await testProviderConnection(
        {
          id: 'draft',
          name: String(req.body?.name || 'Draft'),
          vendor: String(req.body?.vendor || 'openai'),
          baseUrl,
          hasApiKey: Boolean(cleanedDraftKey),
          maskedKey: '',
          defaultModel: String(req.body?.defaultModel || ''),
          models: [],
          capabilities: ['chat'],
          priority: 50,
          allowLocal,
          enabled: true,
          lastTestStatus: '',
          lastTestMessage: '',
          lastTestLatencyMs: 0,
        },
        cleanedDraftKey
      );
      res.json({ result });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Draft test failed.' });
    }
  });

  app.post('/api/providers/:id/test', requireAuth, async (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const all = listUserProviders(userId);
    const provider = all.find((p) => p.id === req.params.id);
    if (!provider) {
      res.status(404).json({ error: 'Provider not found.' });
      return;
    }
    let rawKey = '';
    let decryptError = '';
    if (!provider.isSystem) {
      const row = getDb()
        .prepare('SELECT encrypted_key FROM providers WHERE id = ? AND user_id = ?')
        .get(provider.id, userId) as { encrypted_key: string } | undefined;
      if (row?.encrypted_key) {
        const dec = tryDecryptSecret(row.encrypted_key);
        if (dec.ok) rawKey = dec.value;
        else decryptError = 'Stored API key could not be decrypted with the current server key. Re-enter and save your API key in API Manager.';
      }
    }
    const result = decryptError
      ? { ok: false, message: decryptError, latencyMs: 0 }
      : await testProviderConnection(provider, rawKey);
    if (!provider.isSystem) {
      const nextDefaultModel =
        result.ok && result.resolvedModel && provider.vendor === 'google'
          ? result.resolvedModel
          : provider.defaultModel;
      getDb()
        .prepare(
          'UPDATE providers SET default_model = ?, last_test_status = ?, last_test_message = ?, last_test_latency_ms = ?, updated_at = ? WHERE id = ? AND user_id = ?'
        )
        .run(nextDefaultModel, result.ok ? 'ok' : 'error', result.message, result.latencyMs, nowIso(), provider.id, userId);
    }
    logAudit(userId, result.ok ? 'info' : 'error', 'Provider tested', `${provider.name}: ${result.message}`);
    res.json({ result });
  });

  app.post('/api/providers/test-all', requireAuth, async (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const providers = listUserProviders(userId);
    const results = [];
    for (const provider of providers) {
      let rawKey = '';
      let decryptError = '';
      if (!provider.isSystem) {
        const row = getDb()
          .prepare('SELECT encrypted_key FROM providers WHERE id = ? AND user_id = ?')
          .get(provider.id, userId) as { encrypted_key: string } | undefined;
        if (row?.encrypted_key) {
          const dec = tryDecryptSecret(row.encrypted_key);
          if (dec.ok) rawKey = dec.value;
          else decryptError = 'Stored API key could not be decrypted with the current server key. Re-enter and save your API key in API Manager.';
        }
      }
      const r = decryptError
        ? { ok: false, message: decryptError, latencyMs: 0 }
        : await testProviderConnection(provider, rawKey);
      if (!provider.isSystem) {
        const nextDefaultModel =
          r.ok && r.resolvedModel && provider.vendor === 'google'
            ? r.resolvedModel
            : provider.defaultModel;
        getDb()
          .prepare(
            'UPDATE providers SET default_model = ?, last_test_status = ?, last_test_message = ?, last_test_latency_ms = ?, updated_at = ? WHERE id = ? AND user_id = ?'
          )
          .run(nextDefaultModel, r.ok ? 'ok' : 'error', r.message, r.latencyMs, nowIso(), provider.id, userId);
      }
      results.push({ id: provider.id, name: provider.name, ...r });
    }
    res.json({ results, providers: listUserProviders(userId) });
  });

  /* ---------------- CONVERSATIONS & HISTORY SEARCH ---------------- */
  const CONVERSATION_LIST_COLS = 'id, title, summary, summary_updated_at, starred, folder_id, created_at, updated_at';
  const summarizingConversations = new Set<string>();

  async function summarizeConversationAndBroadcast(
    userId: string,
    convId: string,
    opts?: { excludeClientId?: string }
  ): Promise<Record<string, unknown> | null> {
    const d = getDb();
    const conv = d
      .prepare('SELECT id, title FROM conversations WHERE id = ? AND user_id = ?')
      .get(convId, userId) as { id: string; title: string } | undefined;
    if (!conv) return null;

    const rows = d
      .prepare('SELECT role, content FROM messages WHERE conversation_id = ? AND user_id = ? ORDER BY created_at ASC, rowid ASC LIMIT 24')
      .all(convId, userId) as Array<{ role: string; content: string }>;

    if (rows.length === 0) {
      d.prepare("UPDATE conversations SET summary = '', summary_updated_at = ? WHERE id = ? AND user_id = ?").run(
        nowIso(),
        convId,
        userId
      );
      const emptyConv = d
        .prepare(`SELECT ${CONVERSATION_LIST_COLS} FROM conversations WHERE id = ? AND user_id = ?`)
        .get(convId, userId) as Record<string, unknown> | undefined;
      if (emptyConv) {
        broadcastToUser(userId, { type: 'conversation:upsert', conversation: emptyConv }, opts);
      }
      return emptyConv || null;
    }

    const summary = await generateConversationSummary({
      userId,
      messages: rows,
      title: conv.title,
    });
    if (summary) {
      d.prepare('UPDATE conversations SET summary = ?, summary_updated_at = ? WHERE id = ? AND user_id = ?').run(
        summary,
        nowIso(),
        convId,
        userId
      );
    }

    const updatedConv = d
      .prepare(`SELECT ${CONVERSATION_LIST_COLS} FROM conversations WHERE id = ? AND user_id = ?`)
      .get(convId, userId) as Record<string, unknown> | undefined;
    if (updatedConv) {
      broadcastToUser(userId, { type: 'conversation:upsert', conversation: updatedConv }, opts);
    }
    return updatedConv || null;
  }

  function scheduleConversationSummary(userId: string, convId: string): void {
    const key = `${userId}:${convId}`;
    if (summarizingConversations.has(key)) return;
    summarizingConversations.add(key);
    setImmediate(() => {
      void summarizeConversationAndBroadcast(userId, convId)
        .catch(() => {
          // background summarization must never interrupt chat turns
        })
        .finally(() => {
          summarizingConversations.delete(key);
        });
    });
  }

  app.get('/api/conversations', requireAuth, (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const q = String(req.query.q || '').trim().toLowerCase();
    if (!q) {
      const conversations = getDb()
        .prepare(`SELECT ${CONVERSATION_LIST_COLS} FROM conversations WHERE user_id = ? ORDER BY updated_at DESC LIMIT 100`)
        .all(userId);
      res.json({ conversations });
      return;
    }
    const like = `%${q}%`;
    const conversations = getDb()
      .prepare(
        `SELECT DISTINCT c.id, c.title, c.summary, c.summary_updated_at, c.starred, c.folder_id, c.created_at, c.updated_at
         FROM conversations c
         LEFT JOIN messages m ON m.conversation_id = c.id
         WHERE c.user_id = ? AND (LOWER(c.title) LIKE ? OR LOWER(c.summary) LIKE ? OR LOWER(m.content) LIKE ?)
         ORDER BY c.updated_at DESC LIMIT 100`
      )
      .all(userId, like, like, like);
    res.json({ conversations });
  });

  app.post('/api/conversations/summarize-missing', requireAuth, async (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const d = getDb();
    const requestedIds = Array.isArray(req.body?.ids)
      ? (req.body.ids as unknown[]).map((x) => String(x || '').trim()).filter(Boolean).slice(0, 8)
      : [];

    const candidates = (
      d
        .prepare(
          `SELECT c.id
           FROM conversations c
           WHERE c.user_id = ?
             AND TRIM(c.summary) = ''
             AND EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id AND m.user_id = c.user_id)
           ORDER BY c.updated_at DESC
           LIMIT 12`
        )
        .all(userId) as Array<{ id: string }>
    )
      .map((r) => r.id)
      .filter((id) => requestedIds.length === 0 || requestedIds.includes(id))
      .slice(0, 5);

    const updated: Array<Record<string, unknown>> = [];
    let failed = 0;
    let lastError = '';

    for (const cid of candidates) {
      const key = `${userId}:${cid}`;
      if (summarizingConversations.has(key)) continue;
      summarizingConversations.add(key);
      try {
        const conv = await summarizeConversationAndBroadcast(userId, cid);
        if (conv) updated.push(conv);
      } catch (err) {
        failed++;
        lastError = err instanceof Error ? err.message : 'Summarization failed.';
        // Stop early on first provider/auth error rather than hammering upstream
        if (/api key|configured|quota|rate limit|401|403|429/i.test(lastError)) {
          break;
        }
      } finally {
        summarizingConversations.delete(key);
      }
    }

    res.json({ updated, failed, ...(lastError ? { lastError } : {}) });
  });

  app.post('/api/conversations/:id/summarize', requireAuth, async (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const convId = String(req.params.id);
    const d = getDb();
    const conv = d
      .prepare('SELECT id FROM conversations WHERE id = ? AND user_id = ?')
      .get(convId, userId) as { id: string } | undefined;
    if (!conv) {
      res.status(404).json({ error: 'Conversation not found.' });
      return;
    }
    const msgCount = (
      d.prepare('SELECT COUNT(*) AS n FROM messages WHERE conversation_id = ? AND user_id = ?').get(convId, userId) as {
        n: number;
      }
    ).n;
    if (msgCount === 0) {
      res.status(400).json({ error: 'Conversation has no messages to summarize yet.' });
      return;
    }

    const key = `${userId}:${convId}`;
    summarizingConversations.add(key);
    try {
      const updatedConv = await summarizeConversationAndBroadcast(userId, convId, {
        excludeClientId: getSyncClientId(req),
      });
      res.json({ conversation: updatedConv });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Failed to summarize conversation.' });
    } finally {
      summarizingConversations.delete(key);
    }
  });

  app.get('/api/conversations/:id', requireAuth, (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const convId = String(req.params.id);
    const conv = getDb()
      .prepare('SELECT * FROM conversations WHERE id = ? AND user_id = ?')
      .get(convId, userId) as { id: string; title: string; created_at: string; updated_at: string } | undefined;
    if (!conv) {
      res.status(404).json({ error: 'Conversation not found.' });
      return;
    }
    const rawMsgs = getDb()
      .prepare('SELECT * FROM messages WHERE conversation_id = ? AND user_id = ? ORDER BY created_at ASC, rowid ASC')
      .all(conv.id, userId) as Array<Record<string, unknown>>;
    const messages = rawMsgs.map((m) => ({
      ...m,
      input_mode: m.input_mode === 'voice' ? 'voice' : 'text',
      client_turn_id: typeof m.client_turn_id === 'string' ? m.client_turn_id : '',
      voice_meta: safeJsonParse(String(m.voice_meta_json || '{}'), {}),
      citations: safeJsonParse(String(m.citations_json || '[]'), []),
      attachments: safeJsonParse(String(m.attachments_json || '[]'), []),
    }));
    res.json({ conversation: { ...conv, messages } });
  });

  app.delete('/api/conversations/:id', requireAuth, (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const convId = String(req.params.id);
    const result = getDb()
      .prepare('DELETE FROM conversations WHERE id = ? AND user_id = ?')
      .run(convId, userId);
    if (!result.changes) {
      res.status(404).json({ error: 'Conversation not found.' });
      return;
    }
    logAudit(userId, 'info', 'Conversation deleted', convId);
    broadcastToUser(userId, { type: 'conversation:delete', id: convId }, { excludeClientId: getSyncClientId(req) });
    res.json({ ok: true });
  });

  app.patch('/api/conversations/:id/messages/:messageId', requireAuth, (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const convId = String(req.params.id);
    const messageId = String(req.params.messageId);
    const content = String(req.body?.content || '').trim();
    if (!content) {
      res.status(400).json({ error: 'Message content cannot be empty.' });
      return;
    }
    const d = getDb();
    const existing = d
      .prepare('SELECT id FROM messages WHERE id = ? AND conversation_id = ? AND user_id = ?')
      .get(messageId, convId, userId) as { id: string } | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Message not found.' });
      return;
    }
    const trimmedContent = content.slice(0, 40000);
    d.prepare('UPDATE messages SET content = ? WHERE id = ? AND conversation_id = ? AND user_id = ?').run(
      trimmedContent,
      messageId,
      convId,
      userId
    );
    d.prepare('UPDATE conversations SET updated_at = ? WHERE id = ? AND user_id = ?').run(nowIso(), convId, userId);
    broadcastToUser(
      userId,
      { type: 'message:updated', conversationId: convId, messageId, content: trimmedContent },
      { excludeClientId: getSyncClientId(req) }
    );
    scheduleConversationSummary(userId, convId);
    res.json({ ok: true, id: messageId, content: trimmedContent });
  });

  app.delete('/api/conversations/:id/messages/:messageId/from', requireAuth, (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const convId = String(req.params.id);
    const messageId = String(req.params.messageId);
    const inclusive = req.query.inclusive !== 'false';
    const d = getDb();
    const rows = d
      .prepare('SELECT id FROM messages WHERE conversation_id = ? AND user_id = ? ORDER BY created_at ASC, rowid ASC')
      .all(convId, userId) as Array<{ id: string }>;
    const idx = rows.findIndex((r) => r.id === messageId);
    if (idx < 0) {
      res.status(404).json({ error: 'Message not found.' });
      return;
    }
    const toDelete = rows.slice(inclusive ? idx : idx + 1).map((r) => r.id);
    if (toDelete.length > 0) {
      const delStmt = d.prepare('DELETE FROM messages WHERE id = ? AND conversation_id = ? AND user_id = ?');
      d.exec('BEGIN');
      try {
        for (const id of toDelete) delStmt.run(id, convId, userId);
        d.prepare('UPDATE conversations SET updated_at = ? WHERE id = ? AND user_id = ?').run(nowIso(), convId, userId);
        d.exec('COMMIT');
      } catch (err) {
        try {
          d.exec('ROLLBACK');
        } catch {
          // ignore rollback error
        }
        throw err;
      }
      broadcastToUser(
        userId,
        { type: 'messages:truncated', conversationId: convId, deletedIds: toDelete },
        { excludeClientId: getSyncClientId(req) }
      );
      scheduleConversationSummary(userId, convId);
    }
    res.json({ ok: true, deletedCount: toDelete.length });
  });

  /* ---------------- STARRED CHATS + PROJECT FOLDERS ---------------- */
  const FOLDER_NAME_MAX = 60;
  const FOLDER_LIMIT_PER_USER = 50;
  function cleanFolderName(raw: unknown): string {
    return String(raw ?? '').replace(/\s+/g, ' ').trim().slice(0, FOLDER_NAME_MAX);
  }

  app.patch('/api/conversations/:id', requireAuth, (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const d = getDb();
    const convId = String(req.params.id);
    const conv = d.prepare('SELECT id FROM conversations WHERE id = ? AND user_id = ?').get(convId, userId);
    if (!conv) {
      res.status(404).json({ error: 'Conversation not found.' });
      return;
    }
    const body = (req.body || {}) as Record<string, unknown>;

    let folderId: string | null | undefined;
    if (body.folderId !== undefined) {
      if (body.folderId === null || body.folderId === '') {
        folderId = null;
      } else {
        const folder = d.prepare('SELECT id FROM folders WHERE id = ? AND user_id = ?').get(String(body.folderId), userId);
        if (!folder) {
          res.status(404).json({ error: 'Project not found.' });
          return;
        }
        folderId = String(body.folderId);
      }
    }

    if (body.starred !== undefined) {
      d.prepare('UPDATE conversations SET starred = ? WHERE id = ? AND user_id = ?').run(body.starred ? 1 : 0, convId, userId);
    }
    if (folderId !== undefined) {
      d.prepare('UPDATE conversations SET folder_id = ? WHERE id = ? AND user_id = ?').run(folderId, convId, userId);
    }
    if (typeof body.title === 'string' && body.title.trim()) {
      d.prepare('UPDATE conversations SET title = ? WHERE id = ? AND user_id = ?').run(body.title.trim().slice(0, 120), convId, userId);
    }
    const conversation = d
      .prepare(`SELECT ${CONVERSATION_LIST_COLS} FROM conversations WHERE id = ? AND user_id = ?`)
      .get(convId, userId);
    broadcastToUser(userId, { type: 'conversation:upsert', conversation }, { excludeClientId: getSyncClientId(req) });
    res.json({ conversation });
  });

  app.get('/api/folders', requireAuth, (req: AuthedRequest, res) => {
    const folders = getDb()
      .prepare('SELECT id, name, created_at, updated_at FROM folders WHERE user_id = ? ORDER BY created_at ASC LIMIT 100')
      .all(req.user!.id);
    res.json({ folders });
  });

  app.post('/api/folders', requireAuth, (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const d = getDb();
    const name = cleanFolderName((req.body || {}).name);
    if (!name) {
      res.status(400).json({ error: 'Project name is required.' });
      return;
    }
    const count = (d.prepare('SELECT COUNT(*) AS n FROM folders WHERE user_id = ?').get(userId) as { n: number }).n;
    if (count >= FOLDER_LIMIT_PER_USER) {
      res.status(400).json({ error: `You can have up to ${FOLDER_LIMIT_PER_USER} projects.` });
      return;
    }
    const dup = d.prepare('SELECT id FROM folders WHERE user_id = ? AND LOWER(name) = LOWER(?)').get(userId, name);
    if (dup) {
      res.status(409).json({ error: 'A project with that name already exists.' });
      return;
    }
    const id = uid('fld');
    const ts = nowIso();
    d.prepare('INSERT INTO folders (id, user_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run(id, userId, name, ts, ts);
    const folder = { id, name, created_at: ts, updated_at: ts };
    broadcastToUser(userId, { type: 'folder:upsert', folder }, { excludeClientId: getSyncClientId(req) });
    res.status(201).json({ folder });
  });

  app.patch('/api/folders/:id', requireAuth, (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const d = getDb();
    const folderId = String(req.params.id);
    const existing = d.prepare('SELECT id FROM folders WHERE id = ? AND user_id = ?').get(folderId, userId);
    if (!existing) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }
    const name = cleanFolderName((req.body || {}).name);
    if (!name) {
      res.status(400).json({ error: 'Project name is required.' });
      return;
    }
    const dup = d
      .prepare('SELECT id FROM folders WHERE user_id = ? AND LOWER(name) = LOWER(?) AND id <> ?')
      .get(userId, name, folderId);
    if (dup) {
      res.status(409).json({ error: 'A project with that name already exists.' });
      return;
    }
    const ts = nowIso();
    d.prepare('UPDATE folders SET name = ?, updated_at = ? WHERE id = ? AND user_id = ?').run(name, ts, folderId, userId);
    const folder = d.prepare('SELECT id, name, created_at, updated_at FROM folders WHERE id = ? AND user_id = ?').get(folderId, userId);
    broadcastToUser(userId, { type: 'folder:upsert', folder }, { excludeClientId: getSyncClientId(req) });
    res.json({ folder });
  });

  app.delete('/api/folders/:id', requireAuth, (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const d = getDb();
    const folderId = String(req.params.id);
    const existing = d.prepare('SELECT id FROM folders WHERE id = ? AND user_id = ?').get(folderId, userId);
    if (!existing) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }
    d.prepare('UPDATE conversations SET folder_id = NULL WHERE folder_id = ? AND user_id = ?').run(folderId, userId);
    d.prepare('UPDATE agents SET folder_id = NULL WHERE folder_id = ? AND user_id = ?').run(folderId, userId);
    d.prepare('UPDATE automations SET folder_id = NULL WHERE folder_id = ? AND user_id = ?').run(folderId, userId);
    d.prepare('UPDATE memories SET folder_id = NULL WHERE folder_id = ? AND user_id = ?').run(folderId, userId);
    d.prepare('DELETE FROM folders WHERE id = ? AND user_id = ?').run(folderId, userId);
    logAudit(userId, 'info', 'Project deleted', folderId);
    broadcastToUser(userId, { type: 'folder:delete', id: folderId }, { excludeClientId: getSyncClientId(req) });
    res.json({ ok: true });
  });

  /* ---------------- CHAT (STREAM + UNARY + INTENT ROUTING + FAILOVER + COMPARE) ---------------- */
  async function prepareChatContext(userId: string, body: Record<string, unknown>) {
    const prompt = String(body.prompt || '').trim();
    if (!prompt) throw new Error('Prompt is required.');
    const incognito = Boolean(body.incognito);
    const directMode = Boolean(body.directMode ?? body.uncensored);
    const uncensored = directMode;
    const webSearch = Boolean(body.webSearch);
    const reasoning = body.reasoning !== false;
    const codeMode = Boolean(body.codeMode);
    const agenticMode = body.agenticMode !== false;
    const conversationId = typeof body.conversationId === 'string' ? body.conversationId : null;
    const folderId = typeof body.folderId === 'string' && body.folderId.trim() ? body.folderId.trim() : null;
    const attachments = await sanitizeAttachmentsAsync(body.attachments, body.attachmentDataUrl);
    const settings = ensureUserSettings(userId);

    let history: ChatHistoryTurn[] = [];
    let resolvedFolderId = folderId;
    if (incognito) {
      history = sanitizeHistory(body.ephemeralHistory);
    } else if (conversationId) {
      const conv = getDb()
        .prepare('SELECT id, folder_id FROM conversations WHERE id = ? AND user_id = ?')
        .get(conversationId, userId) as { id: string; folder_id: string | null } | undefined;
      if (conv) {
        if (!resolvedFolderId && conv.folder_id) resolvedFolderId = conv.folder_id;
        const rows = getDb()
          .prepare('SELECT role, content FROM messages WHERE conversation_id = ? AND user_id = ? ORDER BY created_at ASC LIMIT 24')
          .all(conversationId, userId) as Array<{ role: string; content: string }>;
        history = rows.map((r) => ({ role: r.role === 'assistant' ? 'assistant' : 'user', content: r.content }));
      }
    }

    if (body.screenSnapshot && typeof body.screenSnapshot === 'object') {
      setUserAccessibilitySnapshot(userId, body.screenSnapshot);
    }

    const intent: ChatIntent = agenticMode ? classifyUserIntent(prompt, attachments, { codeMode, webSearch }) : 'general';
    const memories = incognito ? [] : getRelevantMemories(userId, prompt, resolvedFolderId);
    if (agenticMode) {
      const screen = getUserAccessibilitySnapshot(userId);
      if (screen.snapshot && screen.elements.length > 0) {
        memories.push(`Active Android Accessibility screen context:\n${screen.summary.slice(0, 1500)}`);
      }
    }
    const hasExplicitUrls = extractUrlsFromText(prompt, 1).length > 0;
    const effectiveWebSearch = webSearch || (agenticMode && (intent === 'search' || hasExplicitUrls));
    const deepResearch = Boolean(body.deepResearch) || (effectiveWebSearch && (intent === 'search' || intent === 'analysis'));
    const systemPrompt = buildSystemPrompt(settings, memories, {
      uncensored,
      directMode,
      incognito,
      memoryEnabled: settings.memoryEnabled,
      codeMode,
      reasoning,
      webSearch: effectiveWebSearch,
      deepResearch,
      intent,
    });
    const reqCap = attachments.some((a) => a.mimeType.startsWith('image/')) ? 'vision' : 'chat';
    const requestedModel = typeof body.model === 'string' ? body.model.trim() : '';
    const chain = resolveProviderChainForUser(
      userId,
      typeof body.providerId === 'string' ? body.providerId : 'auto',
      reqCap,
      settings.defaultProviderId,
      intent,
      requestedModel || undefined
    );
    return {
      prompt,
      incognito,
      webSearch: effectiveWebSearch,
      reasoning,
      agenticMode,
      intent,
      conversationId,
      folderId: resolvedFolderId,
      attachments,
      settings,
      history,
      systemPrompt,
      chain,
      provider: chain[0].provider,
      rawKey: chain[0].rawKey,
    };
  }

  function formatDbMessageRow(row: Record<string, unknown>) {
    return {
      ...row,
      input_mode: row.input_mode === 'voice' ? 'voice' : 'text',
      client_turn_id: typeof row.client_turn_id === 'string' ? row.client_turn_id : '',
      voice_meta: safeJsonParse(String(row.voice_meta_json || '{}'), {}),
      citations: safeJsonParse(String(row.citations_json || '[]'), []),
      attachments: safeJsonParse(String(row.attachments_json || '[]'), []),
    };
  }

  function persistConversationTurn(opts: {
    userId: string;
    conversationId: string | null;
    folderId: string | null;
    userText: string;
    assistantText: string;
    userInputMode?: 'text' | 'voice';
    assistantInputMode?: 'text' | 'voice';
    clientTurnId?: string;
    voiceMeta?: Record<string, unknown>;
    attachments?: ChatAttachment[];
    providerName?: string;
    model?: string;
    reasoning?: string;
    citations?: unknown[];
    latencyMs?: number;
    tokensIn?: number;
    tokensOut?: number;
    userTimestamp?: string;
    assistantTimestamp?: string;
    excludeClientId?: string;
    defaultTitle?: string;
  }): {
    conversationId: string;
    conversation: Record<string, unknown> | undefined;
    userMessageId: string;
    assistantMessageId: string;
    userMessage: Record<string, unknown> | null;
    assistantMessage: Record<string, unknown> | null;
    deduplicated: boolean;
  } {
    const d = getDb();
    const { userId } = opts;
    const cleanUserText = String(opts.userText || '').trim();
    const cleanAssistantText = String(opts.assistantText || '').trim();
    const cleanTurnId = String(opts.clientTurnId || '').trim().slice(0, 120);
    const userMode = opts.userInputMode === 'voice' ? 'voice' : 'text';
    const assistantMode = opts.assistantInputMode === 'voice' ? 'voice' : 'text';
    const voiceMetaJson = JSON.stringify(opts.voiceMeta || {});
    const lightAttachments = (opts.attachments || []).map((a) => ({ name: a.name, mimeType: a.mimeType }));

    let existingUserRow: Record<string, unknown> | undefined;
    let existingAssistantRow: Record<string, unknown> | undefined;
    if (cleanTurnId) {
      const existingRows = d
        .prepare(
          'SELECT * FROM messages WHERE user_id = ? AND client_turn_id = ? ORDER BY created_at ASC, rowid ASC'
        )
        .all(userId, cleanTurnId) as Array<Record<string, unknown>>;
      existingUserRow = existingRows.find((r) => r.role === 'user');
      existingAssistantRow = existingRows.find((r) => r.role === 'assistant');

      const alreadyHasUser = !cleanUserText || Boolean(existingUserRow);
      const alreadyHasAssistant = !cleanAssistantText || Boolean(existingAssistantRow);
      if ((existingUserRow || existingAssistantRow) && alreadyHasUser && alreadyHasAssistant) {
        const existingCid = String(
          existingUserRow?.conversation_id || existingAssistantRow?.conversation_id || opts.conversationId || ''
        );
        const existingConv = existingCid
          ? (d
              .prepare(`SELECT ${CONVERSATION_LIST_COLS} FROM conversations WHERE id = ? AND user_id = ?`)
              .get(existingCid, userId) as Record<string, unknown> | undefined)
          : undefined;
        return {
          conversationId: existingCid,
          conversation: existingConv,
          userMessageId: String(existingUserRow?.id || ''),
          assistantMessageId: String(existingAssistantRow?.id || ''),
          userMessage: existingUserRow ? formatDbMessageRow(existingUserRow) : null,
          assistantMessage: existingAssistantRow ? formatDbMessageRow(existingAssistantRow) : null,
          deduplicated: true,
        };
      }
    }

    const baseTimeMs = Date.now();
    const userAt =
      opts.userTimestamp && !Number.isNaN(Date.parse(opts.userTimestamp))
        ? new Date(opts.userTimestamp).toISOString()
        : new Date(baseTimeMs).toISOString();
    const minAssistantMs = Math.max(
      Date.parse(userAt) + 1,
      opts.assistantTimestamp && !Number.isNaN(Date.parse(opts.assistantTimestamp))
        ? Date.parse(opts.assistantTimestamp)
        : baseTimeMs + 1
    );
    const assistantAt = new Date(minAssistantMs).toISOString();

    let cid =
      (existingUserRow?.conversation_id ? String(existingUserRow.conversation_id) : '') ||
      (existingAssistantRow?.conversation_id ? String(existingAssistantRow.conversation_id) : '') ||
      opts.conversationId ||
      '';

    if (!cid || !d.prepare('SELECT id FROM conversations WHERE id = ? AND user_id = ?').get(cid, userId)) {
      cid = uid('cnv');
      const titleSource = cleanUserText || cleanAssistantText || opts.defaultTitle || 'New chat';
      const title = titleSource.replace(/\s+/g, ' ').slice(0, 64);
      const validFolder = opts.folderId
        ? Boolean(d.prepare('SELECT id FROM folders WHERE id = ? AND user_id = ?').get(opts.folderId, userId))
        : false;
      d.prepare(
        'INSERT INTO conversations (id, user_id, title, folder_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
      ).run(cid, userId, title || 'New chat', validFolder ? opts.folderId : null, userAt, assistantAt);
    } else {
      d.prepare('UPDATE conversations SET updated_at = ? WHERE id = ? AND user_id = ?').run(assistantAt, cid, userId);
    }

    const insertedMessages: Array<Record<string, unknown>> = [];
    let userMessageId = String(existingUserRow?.id || '');
    let assistantMessageId = String(existingAssistantRow?.id || '');
    let userMessageFormatted = existingUserRow ? formatDbMessageRow(existingUserRow) : null;
    let assistantMessageFormatted = existingAssistantRow ? formatDbMessageRow(existingAssistantRow) : null;

    if (cleanUserText && !existingUserRow) {
      userMessageId = uid('msg');
      d.prepare(
        `INSERT INTO messages (id, conversation_id, user_id, role, content, attachments_json, input_mode, client_turn_id, voice_meta_json, created_at)
         VALUES (?, ?, ?, 'user', ?, ?, ?, ?, ?, ?)`
      ).run(
        userMessageId,
        cid,
        userId,
        cleanUserText,
        JSON.stringify(lightAttachments),
        userMode,
        cleanTurnId,
        voiceMetaJson,
        userAt
      );
      const row = d.prepare('SELECT * FROM messages WHERE id = ?').get(userMessageId) as
        | Record<string, unknown>
        | undefined;
      if (row) {
        userMessageFormatted = formatDbMessageRow(row);
        insertedMessages.push(userMessageFormatted);
      }
    }

    if (cleanAssistantText && !existingAssistantRow) {
      assistantMessageId = uid('msg');
      d.prepare(
        `INSERT INTO messages (id, conversation_id, user_id, role, content, provider_name, model, reasoning, citations_json, latency_ms, tokens_in, tokens_out, input_mode, client_turn_id, voice_meta_json, created_at)
         VALUES (?, ?, ?, 'assistant', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        assistantMessageId,
        cid,
        userId,
        cleanAssistantText,
        opts.providerName || '',
        opts.model || '',
        opts.reasoning || '',
        JSON.stringify(opts.citations || []),
        Math.max(0, Math.round(opts.latencyMs || 0)),
        Math.max(0, Math.round(opts.tokensIn || 0)),
        Math.max(0, Math.round(opts.tokensOut || 0)),
        assistantMode,
        cleanTurnId,
        voiceMetaJson,
        assistantAt
      );
      const row = d.prepare('SELECT * FROM messages WHERE id = ?').get(assistantMessageId) as
        | Record<string, unknown>
        | undefined;
      if (row) {
        assistantMessageFormatted = formatDbMessageRow(row);
        insertedMessages.push(assistantMessageFormatted);
      }
    }

    const conversation = d
      .prepare(`SELECT ${CONVERSATION_LIST_COLS} FROM conversations WHERE id = ? AND user_id = ?`)
      .get(cid, userId) as Record<string, unknown> | undefined;

    if (conversation) {
      broadcastToUser(userId, {
        type: 'conversation:upsert',
        conversation,
      });
      if (insertedMessages.length > 0) {
        broadcastToUser(
          userId,
          {
            type: 'message:batch',
            conversationId: cid,
            messages: insertedMessages,
          },
          { excludeClientId: opts.excludeClientId }
        );
      }
      scheduleConversationSummary(userId, cid);
    }

    return {
      conversationId: cid,
      conversation,
      userMessageId,
      assistantMessageId,
      userMessage: userMessageFormatted,
      assistantMessage: assistantMessageFormatted,
      deduplicated: false,
    };
  }

  function persistChatTurn(
    userId: string,
    conversationId: string | null,
    folderId: string | null,
    prompt: string,
    attachments: ChatAttachment[],
    result: {
      reply: string;
      reasoning: string;
      providerName: string;
      model: string;
      citations: unknown[];
      latencyMs: number;
      tokensIn: number;
      tokensOut: number;
    },
    excludeClientId?: string,
    extra?: {
      userInputMode?: 'text' | 'voice';
      assistantInputMode?: 'text' | 'voice';
      clientTurnId?: string;
      voiceMeta?: Record<string, unknown>;
    }
  ): { conversationId: string; userMessageId: string; assistantMessageId: string } {
    const persisted = persistConversationTurn({
      userId,
      conversationId,
      folderId,
      userText: prompt,
      assistantText: result.reply,
      userInputMode: extra?.userInputMode ?? 'text',
      assistantInputMode: extra?.assistantInputMode ?? 'text',
      clientTurnId: extra?.clientTurnId,
      voiceMeta: extra?.voiceMeta,
      attachments,
      providerName: result.providerName,
      model: result.model,
      reasoning: result.reasoning,
      citations: result.citations,
      latencyMs: result.latencyMs,
      tokensIn: result.tokensIn,
      tokensOut: result.tokensOut,
      excludeClientId,
    });
    return {
      conversationId: persisted.conversationId,
      userMessageId: persisted.userMessageId,
      assistantMessageId: persisted.assistantMessageId,
    };
  }

  app.post('/api/chat/stream', requireAuth, async (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    let ctx: Awaited<ReturnType<typeof prepareChatContext>>;
    try {
      ctx = await prepareChatContext(userId, req.body || {});
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Bad request.' });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const ac = new AbortController();
    req.on('close', () => ac.abort());

    sseWrite(res, {
      type: 'meta',
      providerName: ctx.chain[0].provider.name,
      model: ctx.chain[0].chosenModel,
      intent: ctx.intent,
    });

    try {
      const result = await streamWithFailover({
        chain: ctx.chain,
        systemPrompt: ctx.systemPrompt,
        history: ctx.history,
        prompt: ctx.prompt,
        attachments: ctx.attachments,
        reasoning: ctx.reasoning,
        webSearch: ctx.webSearch,
        userId,
        maxTokens: ctx.settings.maxTokens,
        temperature: ctx.settings.temperature,
        signal: ac.signal,
        onAttempt: (candidate, attemptIndex, previousError) => {
          sseWrite(res, {
            type: 'routing',
            intent: ctx.intent,
            providerName: candidate.provider.name,
            model: candidate.chosenModel,
            attempt: attemptIndex + 1,
            failoverNote: attemptIndex > 0 ? `Failover triggered after: ${previousError || 'rate limit/error'}` : undefined,
          });
        },
        onDelta: (text) => sseWrite(res, { type: 'delta', text }),
        onReasoning: (text) => sseWrite(res, { type: 'reasoning', text }),
        onCitations: (citations) => sseWrite(res, { type: 'citations', citations }),
      });

      let savedConvId = ctx.conversationId;
      let userMessageId: string | undefined;
      let assistantMessageId: string | undefined;
      if (!ctx.incognito && result.reply.trim()) {
        const persisted = persistChatTurn(
          userId,
          ctx.conversationId,
          ctx.folderId,
          ctx.prompt,
          ctx.attachments,
          result,
          getSyncClientId(req)
        );
        savedConvId = persisted.conversationId;
        userMessageId = persisted.userMessageId;
        assistantMessageId = persisted.assistantMessageId;
      }
      recordUsage(userId, {
        providerName: result.providerName,
        model: result.model,
        action: 'chat',
        latencyMs: result.latencyMs,
        tokensIn: result.tokensIn,
        tokensOut: result.tokensOut,
      });

      if (result.reply.trim()) {
        void dispatchUserNotification(userId, {
          category: 'chat_replies',
          title: `Reply from ${result.providerName}`,
          body: result.reply.replace(/\s+/g, ' ').slice(0, 160),
          url: '/?view=chat',
          priority: 'low',
        }).catch(() => {});
      }

      sseWrite(res, {
        type: 'done',
        conversationId: savedConvId,
        userMessageId,
        assistantMessageId,
        reply: result.reply,
        reasoning: result.reasoning,
        citations: result.citations,
        providerName: result.providerName,
        model: result.model,
        intent: ctx.intent,
        failoverFrom: result.failoverFrom,
        latencyMs: result.latencyMs,
        tokensIn: result.tokensIn,
        tokensOut: result.tokensOut,
      });
      res.end();
    } catch (err) {
      if (!ac.signal.aborted) {
        sseWrite(res, { type: 'error', error: formatAiError(err) });
      }
      res.end();
    }
  });

  app.post('/api/chat', requireAuth, async (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    try {
      const ctx = await prepareChatContext(userId, req.body || {});
      const policy = ensureRotationPolicy(userId);
      let result: Awaited<ReturnType<typeof invokeProviderChat>> | null = null;
      let lastErr: unknown;
      let firstFailed = '';
      let firstFailedProvider: NormalizedProvider | null = null;
      for (let i = 0; i < ctx.chain.length; i++) {
        const candidate = ctx.chain[i];
        try {
          result = await invokeProviderChat({
            provider: candidate.provider,
            rawKey: candidate.rawKey,
            modelOverride: candidate.chosenModel,
            systemPrompt: ctx.systemPrompt,
            history: ctx.history,
            prompt: ctx.prompt,
            attachments: ctx.attachments,
            reasoning: ctx.reasoning,
            webSearch: ctx.webSearch,
            maxTokens: ctx.settings.maxTokens,
            temperature: ctx.settings.temperature,
          });
          if (i > 0 && firstFailedProvider) {
            recordRotationEvent(
              userId,
              {
                fromProviderId: firstFailedProvider.id,
                fromProviderName: firstFailedProvider.name,
                toProviderId: candidate.provider.id,
                toProviderName: candidate.provider.name,
                reason: formatAiError(lastErr),
                strategy: policy.strategy,
              },
              policy.notifyOnRotation
            );
          }
          break;
        } catch (err) {
          lastErr = err;
          recordProviderFailure(candidate.provider.id, err, { cooldownSeconds: policy.cooldownSeconds, userId });
          if (!firstFailed) {
            firstFailed = candidate.provider.name;
            firstFailedProvider = candidate.provider;
          }
          if (!shouldRotateOnError(err, policy)) break;
        }
      }
      if (!result) throw lastErr || new Error('Chat failed across all providers.');
      let savedConvId = ctx.conversationId;
      let userMessageId: string | undefined;
      let assistantMessageId: string | undefined;
      if (!ctx.incognito && result.reply.trim()) {
        const persisted = persistChatTurn(
          userId,
          ctx.conversationId,
          ctx.folderId,
          ctx.prompt,
          ctx.attachments,
          result,
          getSyncClientId(req)
        );
        savedConvId = persisted.conversationId;
        userMessageId = persisted.userMessageId;
        assistantMessageId = persisted.assistantMessageId;
      }
      recordUsage(userId, {
        providerName: result.providerName,
        model: result.model,
        action: 'chat',
        latencyMs: result.latencyMs,
        tokensIn: result.tokensIn,
        tokensOut: result.tokensOut,
      });
      res.json({
        ...result,
        intent: ctx.intent,
        failoverFrom: firstFailed || undefined,
        conversationId: savedConvId,
        userMessageId,
        assistantMessageId,
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Chat failed.' });
    }
  });

  /* ---------------- LIVE CONVERSATION IDEMPOTENT TURN PERSISTENCE ---------------- */
  app.post('/api/live/messages', requireAuth, (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const body = (req.body || {}) as Record<string, unknown>;
    const incognito = Boolean(body.incognito);
    if (incognito) {
      res.json({ ok: true, saved: false, incognito: true });
      return;
    }

    const userText = String(body.userText || '').trim().slice(0, 40000);
    const assistantText = String(body.assistantText || '').trim().slice(0, 40000);
    if (!userText && !assistantText) {
      res.status(400).json({ error: 'userText or assistantText is required.' });
      return;
    }

    const conversationId =
      typeof body.conversationId === 'string' && body.conversationId.trim() ? body.conversationId.trim() : null;
    const folderId = typeof body.folderId === 'string' && body.folderId.trim() ? body.folderId.trim() : null;
    const clientTurnId =
      typeof body.clientTurnId === 'string' && body.clientTurnId.trim() ? body.clientTurnId.trim().slice(0, 120) : '';
    const userInputMode =
      body.userInputMode === 'text' || body.inputMode === 'text' ? 'text' : 'voice';
    const assistantInputMode = body.assistantInputMode === 'text' ? 'text' : 'voice';
    const settings = ensureUserSettings(userId);

    const voiceMeta = {
      voiceGender: body.voiceGender === 'male' ? 'male' : body.voiceGender === 'female' ? 'female' : settings.voiceGender,
      voiceLang: typeof body.voiceLang === 'string' && body.voiceLang.trim() ? body.voiceLang.trim() : settings.voiceLang,
      voiceId: typeof body.voiceId === 'string' ? body.voiceId.trim() : '',
      voiceLabel: typeof body.voiceLabel === 'string' ? body.voiceLabel.trim() : '',
      providerName: typeof body.providerName === 'string' ? body.providerName.trim() : 'Gemini Live',
      engine: typeof body.engine === 'string' ? body.engine.trim() : 'gemini-live',
      interrupted: Boolean(body.interrupted),
    };

    try {
      const persisted = persistConversationTurn({
        userId,
        conversationId,
        folderId,
        userText,
        assistantText,
        userInputMode,
        assistantInputMode,
        clientTurnId,
        voiceMeta,
        providerName: voiceMeta.providerName,
        model: typeof body.model === 'string' ? body.model.trim() : 'gemini-4-live',
        userTimestamp: typeof body.userTimestamp === 'string' ? body.userTimestamp : undefined,
        assistantTimestamp: typeof body.assistantTimestamp === 'string' ? body.assistantTimestamp : undefined,
        excludeClientId: getSyncClientId(req),
        defaultTitle: 'Live Voice Conversation',
      });

      res.json({
        ok: true,
        saved: true,
        deduplicated: persisted.deduplicated,
        conversationId: persisted.conversationId,
        conversation: persisted.conversation,
        userMessageId: persisted.userMessageId,
        assistantMessageId: persisted.assistantMessageId,
        userMessage: persisted.userMessage,
        assistantMessage: persisted.assistantMessage,
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to save live turn.' });
    }
  });

  /* ---------------- REAL-TIME LIVE MODE MULTIMODAL TURN ---------------- */
  app.post('/api/live/turn', requireAuth, async (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const prompt = String(req.body?.prompt || '').trim();
    const imageDataUrl = typeof req.body?.imageDataUrl === 'string' && req.body.imageDataUrl.startsWith('data:')
      ? req.body.imageDataUrl
      : undefined;
    const uiContext = String(req.body?.uiContext || '').trim().slice(0, 600);
    const conversationId =
      typeof req.body?.conversationId === 'string' && req.body.conversationId.trim()
        ? req.body.conversationId.trim()
        : null;
    const clientTurnId =
      typeof req.body?.clientTurnId === 'string' && req.body.clientTurnId.trim()
        ? req.body.clientTurnId.trim().slice(0, 120)
        : '';
    const inputMode = req.body?.inputMode === 'text' ? 'text' : 'voice';
    const folderId = typeof req.body?.folderId === 'string' && req.body.folderId.trim() ? req.body.folderId.trim() : null;

    if (!prompt && !imageDataUrl) {
      res.status(400).json({ error: 'Voice prompt or visual context frame is required.' });
      return;
    }

    try {
      const settings = ensureUserSettings(userId);
      const incognito = Boolean(req.body?.incognito);
      const directMode = Boolean(req.body?.directMode ?? req.body?.uncensored ?? settings.directMode ?? settings.rawMode);
      const attachments = sanitizeAttachments(undefined, imageDataUrl);
      const effectivePrompt = prompt || 'Analyze the current screen or camera frame and tell me concisely what you notice or how to help.';
      const intent = classifyUserIntent(effectivePrompt, attachments, {});
      const chain = resolveProviderChainForUser(
        userId,
        typeof req.body?.providerId === 'string' ? req.body.providerId : 'auto',
        imageDataUrl ? 'vision' : 'chat',
        settings.defaultProviderId,
        intent,
        typeof req.body?.model === 'string' ? req.body.model.trim() : undefined
      );
      const memories = incognito ? [] : getRelevantMemories(userId, effectivePrompt, folderId);
      let history = sanitizeHistory(req.body?.history);
      if (history.length === 0 && !incognito && conversationId) {
        const dbRows = getDb()
          .prepare('SELECT role, content FROM messages WHERE conversation_id = ? AND user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 12')
          .all(conversationId, userId) as Array<{ role: string; content: string }>;
        history = dbRows.reverse().map((r) => ({ role: r.role === 'assistant' ? 'assistant' : 'user', content: r.content }));
      }
      const systemPrompt = [
        buildSystemPrompt(settings, memories, {
          voiceMode: true,
          incognito,
          memoryEnabled: settings.memoryEnabled,
          directMode,
          reasoning: false,
          intent,
        }),
        'You are in Real-Time Interactive Live Mode. Keep responses short, direct, and spoken-natural (no markdown, bullets, emojis, symbols, or code read aloud).',
        uiContext ? `Current live UI & device context: ${uiContext}` : '',
        'If the user explicitly asks to switch screens inside Beru (code, images, agents, automations, providers, settings, chat), append [VIEW:screen_name] at the very end using one of: chat, code, images, agents, automations, providers, settings.',
      ]
        .filter(Boolean)
        .join('\n\n');

      const policy = ensureRotationPolicy(userId);
      let result: Awaited<ReturnType<typeof invokeProviderChat>> | null = null;
      let lastErr: unknown;
      let firstFailed = '';
      let firstFailedProvider: NormalizedProvider | null = null;
      for (let i = 0; i < chain.length; i++) {
        const candidate = chain[i];
        try {
          result = await invokeProviderChat({
            provider: candidate.provider,
            rawKey: candidate.rawKey,
            modelOverride: candidate.chosenModel,
            systemPrompt,
            history,
            prompt: effectivePrompt,
            attachments,
            reasoning: false,
            maxTokens: Math.min(800, settings.maxTokens),
            temperature: 0.5,
          });
          if (i > 0 && firstFailedProvider) {
            recordRotationEvent(
              userId,
              {
                fromProviderId: firstFailedProvider.id,
                fromProviderName: firstFailedProvider.name,
                toProviderId: candidate.provider.id,
                toProviderName: candidate.provider.name,
                reason: formatAiError(lastErr),
                strategy: policy.strategy,
              },
              policy.notifyOnRotation
            );
          }
          break;
        } catch (err) {
          lastErr = err;
          recordProviderFailure(candidate.provider.id, err, { cooldownSeconds: policy.cooldownSeconds, userId });
          if (!firstFailed) {
            firstFailed = candidate.provider.name;
            firstFailedProvider = candidate.provider;
          }
          if (!shouldRotateOnError(err, policy)) break;
        }
      }
      if (!result) throw lastErr || new Error('All live providers failed.');

      let cleanReply = result.reply.trim();
      let clientAppAction: { action: string; payload: Record<string, unknown> } | undefined;
      const viewMatch = cleanReply.match(/\[VIEW:(chat|code|images|agents|automations|providers|settings)\]/i);
      if (viewMatch) {
        clientAppAction = { action: 'switch_view', payload: { view: viewMatch[1].toLowerCase() } };
        cleanReply = cleanReply.replace(viewMatch[0], '').trim();
      }

      let persistedMeta: ReturnType<typeof persistConversationTurn> | null = null;
      if (!incognito && cleanReply && req.body?.persist !== false) {
        persistedMeta = persistConversationTurn({
          userId,
          conversationId,
          folderId,
          userText: prompt || '[Screen/Camera frame]',
          assistantText: cleanReply,
          userInputMode: inputMode,
          assistantInputMode: 'voice',
          clientTurnId,
          voiceMeta: {
            voiceGender: settings.voiceGender,
            voiceLang: settings.voiceLang,
            engine: typeof req.body?.engine === 'string' ? req.body.engine : 'turn',
            providerName: result.providerName,
          },
          attachments,
          providerName: result.providerName,
          model: result.model,
          latencyMs: result.latencyMs,
          tokensIn: result.tokensIn,
          tokensOut: result.tokensOut,
          excludeClientId: getSyncClientId(req),
          defaultTitle: 'Live Voice Conversation',
        });
      }

      recordUsage(userId, {
        providerName: result.providerName,
        model: result.model,
        action: 'live_turn',
        latencyMs: result.latencyMs,
        tokensIn: result.tokensIn,
        tokensOut: result.tokensOut,
      });

      res.json({
        reply: cleanReply,
        intent,
        providerName: result.providerName,
        model: result.model,
        failoverFrom: firstFailed || undefined,
        latencyMs: result.latencyMs,
        clientAppAction,
        conversationId: persistedMeta?.conversationId || conversationId || undefined,
        conversation: persistedMeta?.conversation,
        userMessageId: persistedMeta?.userMessageId,
        assistantMessageId: persistedMeta?.assistantMessageId,
        userMessage: persistedMeta?.userMessage,
        assistantMessage: persistedMeta?.assistantMessage,
        deduplicated: persistedMeta?.deduplicated,
      });
    } catch (err) {
      res.status(400).json({ error: formatAiError(err) });
    }
  });

  app.post('/api/chat/compare', requireAuth, async (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const prompt = String(req.body?.prompt || '').trim();
    const providerAId = String(req.body?.providerAId || 'auto');
    const providerBId = String(req.body?.providerBId || 'auto');
    if (!prompt) {
      res.status(400).json({ error: 'Prompt is required.' });
      return;
    }
    const settings = ensureUserSettings(userId);
    const memories = getRelevantMemories(userId, prompt);
    const systemPrompt = buildSystemPrompt(settings, memories, { reasoning: true });

    const runOne = async (pid: string, modelOverride?: string) => {
      try {
        const { provider, rawKey } = resolveProviderForUser(userId, pid, 'chat', settings.defaultProviderId);
        const r = await invokeProviderChat({
          provider,
          rawKey,
          modelOverride,
          systemPrompt,
          history: [],
          prompt,
          reasoning: false,
          maxTokens: settings.maxTokens,
          temperature: settings.temperature,
        });
        recordUsage(userId, {
          providerName: r.providerName,
          model: r.model,
          action: 'compare',
          latencyMs: r.latencyMs,
          tokensIn: r.tokensIn,
          tokensOut: r.tokensOut,
        });
        return { ok: true, ...r };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : 'Failed', latencyMs: 0 };
      }
    };

    const [left, right] = await Promise.all([
      runOne(providerAId, typeof req.body?.modelA === 'string' ? req.body.modelA : undefined),
      runOne(providerBId, typeof req.body?.modelB === 'string' ? req.body.modelB : undefined),
    ]);
    res.json({ left, right });
  });

  /* ---------------- AGENT TOOL LOOP + AGENT STUDIO ---------------- */
  function saveAgentRunState(
    userId: string,
    runId: string | undefined,
    patch: {
      status: 'running' | 'awaiting_approval' | 'completed' | 'error';
      answer?: string;
      steps?: unknown[];
      providerName?: string;
      model?: string;
      latencyMs?: number;
      error?: string;
    }
  ) {
    if (!runId) return;
    const finished = patch.status === 'completed' || patch.status === 'error' ? nowIso() : '';
    getDb()
      .prepare(
        `UPDATE agent_runs
         SET status = ?, answer = COALESCE(?, answer), steps_json = COALESCE(?, steps_json),
             provider_name = COALESCE(?, provider_name), model = COALESCE(?, model),
             latency_ms = COALESCE(?, latency_ms), error = COALESCE(?, error),
             finished_at = CASE WHEN ? != '' THEN ? ELSE finished_at END
         WHERE id = ? AND user_id = ?`
      )
      .run(
        patch.status,
        patch.answer ?? null,
        patch.steps ? JSON.stringify(patch.steps) : null,
        patch.providerName ?? null,
        patch.model ?? null,
        patch.latencyMs ?? null,
        patch.error ?? null,
        finished,
        finished,
        runId,
        userId
      );
  }

  async function continueAgentLoop(opts: {
    res: Response;
    userId: string;
    provider: NormalizedProvider;
    rawKey: string;
    providerChain?: AgentChainEntry[];
    intent?: ChatIntent;
    modelOverride?: string;
    goal: string;
    transcript: string;
    startStep: number;
    systemPrompt?: string;
    allowedTools?: string[];
    approvalTools?: string[];
    maxSteps?: number;
    temperature?: number;
    agentId?: string;
    runId?: string;
    stepLog?: unknown[];
    startedAtMs?: number;
  }) {
    const { res, userId, goal } = opts;
    let activeProvider = opts.provider;
    let activeKey = opts.rawKey;
    let activeModelOverride = opts.modelOverride;
    const chain = opts.providerChain?.length
      ? opts.providerChain
      : [{ provider: activeProvider, rawKey: activeKey, chosenModel: activeModelOverride || activeProvider.defaultModel }];

    let transcript = opts.transcript;
    const stepLog: unknown[] = [...(opts.stepLog || [])];
    const maxSteps = Math.min(8, Math.max(1, Number(opts.maxSteps || 6)));
    const allowedSet = opts.allowedTools?.length ? new Set(opts.allowedTools) : null;
    const approvalSet = opts.approvalTools?.length ? new Set(opts.approvalTools) : RISKY_TOOLS;
    const effectiveSystemPrompt = opts.systemPrompt || AGENT_SYSTEM_PROMPT;
    const startedAtMs = opts.startedAtMs || Date.now();

    for (let step = opts.startStep; step <= maxSteps; step++) {
      const stepStartMs = Date.now();
      const failures = stepLog
        .filter((x) => (x as { kind?: string }).kind === 'tool_error')
        .map((x) => `${(x as { tool?: string }).tool}: ${(x as { error?: string }).error}`)
        .slice(-4);

      const policy = ensureRotationPolicy(userId);
      let result: Awaited<ReturnType<typeof invokeProviderChat>> | null = null;
      let lastErr: unknown;
      for (let cIdx = 0; cIdx < chain.length; cIdx++) {
        const candidate = chain[cIdx];
        // Skip a candidate that is cooling down after a failure, unless it is the last one left.
        if (cIdx < chain.length - 1 && !isProviderHealthy(candidate.provider.id)) continue;
        try {
          result = await invokeProviderChat({
            provider: candidate.provider,
            rawKey: candidate.rawKey,
            // The route-level model override only applies to the first candidate;
            // other providers must never receive another provider's model name.
            modelOverride: cIdx === 0 && opts.modelOverride ? opts.modelOverride : candidate.chosenModel,
            systemPrompt: effectiveSystemPrompt,
            history: [],
            prompt: `User goal: ${goal}\n\nExecution trace so far:\n${transcript || '(none)'}${failures.length ? `\n\nFailures so far (change strategy, do not repeat unchanged):\n- ${failures.join('\n- ')}` : ''}\n\nDecide next tool call or final answer in strict JSON.`,
            reasoning: false,
            maxTokens: 1600,
            temperature: opts.temperature ?? 0.2,
          });
          if (candidate.provider.id !== activeProvider.id) {
            const failNote = {
              step,
              kind: 'thought',
              text: `Failover routed step ${step} from ${activeProvider.name} to ${candidate.provider.name} (${candidate.chosenModel})${
                lastErr ? ` because: ${formatAiError(lastErr).slice(0, 220)}` : ''
              }.`,
              timestamp: nowIso(),
              durationMs: Date.now() - stepStartMs,
            };
            stepLog.push(failNote);
            sseWrite(res, { type: 'step', ...failNote });
            recordRotationEvent(
              userId,
              {
                fromProviderId: activeProvider.id,
                fromProviderName: activeProvider.name,
                toProviderId: candidate.provider.id,
                toProviderName: candidate.provider.name,
                reason: lastErr ? formatAiError(lastErr) : 'Coordinated agent failover',
                strategy: policy.strategy,
              },
              policy.notifyOnRotation
            );
          }
          activeProvider = candidate.provider;
          activeKey = candidate.rawKey;
          activeModelOverride = cIdx === 0 && opts.modelOverride ? opts.modelOverride : candidate.chosenModel;
          break;
        } catch (err) {
          lastErr = err;
          recordProviderFailure(candidate.provider.id, err, { cooldownSeconds: policy.cooldownSeconds, userId });
          if (!shouldRotateOnError(err, policy)) break;
        }
      }
      if (!result) throw lastErr || new Error('All configured providers failed during agent step.');

      let parsed = parseAgentJson(result.reply);
      const conf = Number((parsed as { confidence?: unknown }).confidence);
      if (parsed.type !== 'final' && Number.isFinite(conf) && conf < AGENT_CONFIDENCE_THRESHOLD) {
        const confStep = {
          step,
          kind: 'thought',
          text: `Low confidence (${conf.toFixed(2)}). Rerouting to a deeper reasoning pass.`,
          timestamp: nowIso(),
        };
        stepLog.push(confStep);
        sseWrite(res, { type: 'step', ...confStep });
        try {
          const second = await invokeProviderChat({
            provider: activeProvider,
            rawKey: activeKey,
            modelOverride: activeModelOverride,
            systemPrompt: effectiveSystemPrompt,
            history: [],
            prompt: `User goal: ${goal}\n\nExecution trace so far:\n${transcript || '(none)'}\n\nA low-confidence decision was proposed:\n${String(result.reply).slice(0, 1500)}\n\nRe-verify it against the goal and trace, correct any mistake, and answer in the same strict JSON shape.`,
            reasoning: true,
            maxTokens: 2400,
            temperature: 0.1,
          });
          parsed = parseAgentJson(second.reply);
        } catch {
          /* keep original decision */
        }
      }
      if (parsed.thought) {
        const stepObj = {
          step,
          kind: 'thought',
          text: parsed.thought,
          timestamp: nowIso(),
          durationMs: Date.now() - stepStartMs,
        };
        stepLog.push(stepObj);
        sseWrite(res, { type: 'step', ...stepObj });
      }

      if (parsed.type === 'final' || !parsed.tool) {
        const finalAnswer = parsed.answer || result.reply;
        const totalLatency = Date.now() - startedAtMs;
        recordUsage(userId, {
          providerName: result.providerName,
          model: result.model,
          action: opts.agentId ? 'agent_studio' : 'agent',
          latencyMs: totalLatency,
          tokensIn: result.tokensIn,
          tokensOut: result.tokensOut,
        });
        saveAgentRunState(userId, opts.runId, {
          status: 'completed',
          answer: finalAnswer,
          steps: stepLog,
          providerName: result.providerName,
          model: result.model,
          latencyMs: totalLatency,
          error: '',
        });
        void dispatchUserNotification(userId, {
          category: 'agent_runs',
          title: 'Agent task completed',
          body: finalAnswer.replace(/\s+/g, ' ').slice(0, 180) || `Completed goal: ${goal.slice(0, 100)}`,
          url: '/?view=agents',
          priority: 'normal',
        }).catch(() => {});
        sseWrite(res, {
          type: 'done',
          runId: opts.runId,
          answer: finalAnswer,
          providerName: result.providerName,
          model: result.model,
          latencyMs: totalLatency,
        });
        res.end();
        return;
      }

      const tool = parsed.tool;
      const args = parsed.args || {};

      const invalid = validateAgentCall(tool, args);
      if (invalid) {
        const rejected = {
          step,
          kind: 'tool_error',
          tool,
          error: `Rejected before execution: ${invalid}`,
          timestamp: nowIso(),
          durationMs: Date.now() - stepStartMs,
        };
        stepLog.push(rejected);
        sseWrite(res, { type: 'step', ...rejected });
        transcript += `\nStep ${step} (${tool}) ERROR => Rejected before execution: ${invalid}`;
        continue;
      }

      if (allowedSet && !allowedSet.has(tool)) {
        const deniedMsg = `Tool "${tool}" is not enabled on this agent.`;
        const errStep = {
          step,
          kind: 'tool_error',
          tool,
          error: deniedMsg,
          timestamp: nowIso(),
          durationMs: Date.now() - stepStartMs,
        };
        stepLog.push(errStep);
        sseWrite(res, { type: 'step', ...errStep });
        transcript += `\nStep ${step} (${tool}) ERROR => ${deniedMsg}`;
        continue;
      }

      if (approvalSet.has(tool) || RISKY_TOOLS.has(tool)) {
        const approvalId = uid('apr');
        storePendingApproval({
          approvalId,
          userId,
          provider: activeProvider,
          rawKey: activeKey,
          tool,
          args,
          reason: parsed.reason || `Tool "${tool}" requires your approval before executing.`,
          transcriptSoFar: transcript,
          originalGoal: goal,
          systemPrompt: effectiveSystemPrompt,
          allowedTools: opts.allowedTools,
          approvalTools: Array.from(approvalSet),
          maxSteps,
          temperature: opts.temperature,
          agentId: opts.agentId,
          runId: opts.runId,
          stepLog,
          providerChain: opts.providerChain,
          intent: opts.intent,
          createdAt: Date.now(),
        });
        saveAgentRunState(userId, opts.runId, {
          status: 'awaiting_approval',
          steps: stepLog,
          providerName: result.providerName,
          model: result.model,
        });
        void dispatchUserNotification(userId, {
          category: 'agent_approvals',
          title: `Approval required: ${tool}`,
          body: parsed.reason || `Agent paused and awaits permission to run "${tool}".`,
          url: '/?view=agents',
          priority: 'high',
        }).catch(() => {});
        sseWrite(res, {
          type: 'approval_required',
          runId: opts.runId,
          approvalId,
          step,
          tool,
          args,
          reason: parsed.reason || `Approve executing ${tool}?`,
        });
        res.end();
        return;
      }

      const callStep = { step, kind: 'tool_call', tool, args, timestamp: nowIso() };
      stepLog.push(callStep);
      sseWrite(res, { type: 'step', ...callStep });
      const toolStart = Date.now();
      try {
        const toolOut = await executeAgentTool(userId, tool, args);
        const resStep = {
          step,
          kind: 'tool_result',
          tool,
          output: toolOut.output,
          clientDeviceAction: toolOut.clientDeviceAction,
          clientAppAction: toolOut.clientAppAction,
          timestamp: nowIso(),
          durationMs: Date.now() - toolStart,
        };
        stepLog.push(resStep);
        sseWrite(res, { type: 'step', ...resStep });
        transcript += `\nStep ${step} (${tool} ${JSON.stringify(args)}) => ${toolOut.output}`;
      } catch (err) {
        const errMsg = formatAiError(err);
        const errStep = {
          step,
          kind: 'tool_error',
          tool,
          error: errMsg,
          timestamp: nowIso(),
          durationMs: Date.now() - toolStart,
        };
        stepLog.push(errStep);
        sseWrite(res, { type: 'step', ...errStep });
        transcript += `\nStep ${step} (${tool}) ERROR => ${errMsg}`;
      }
    }

    const fallbackSummary = `Reached maximum ${maxSteps} agent steps. Summary of progress:\n${transcript}`;
    const totalLatency = Date.now() - startedAtMs;
    saveAgentRunState(userId, opts.runId, {
      status: 'completed',
      answer: fallbackSummary,
      steps: stepLog,
      providerName: activeProvider.name,
      model: activeModelOverride || activeProvider.defaultModel,
      latencyMs: totalLatency,
    });
    sseWrite(res, {
      type: 'done',
      runId: opts.runId,
      answer: fallbackSummary,
      providerName: activeProvider.name,
      model: activeModelOverride || activeProvider.defaultModel,
      latencyMs: totalLatency,
    });
    res.end();
  }

  function getDefaultAgentPoolFlag(userId: string): boolean {
    ensureDefaultAgentForUser(userId);
    const row = getDb()
      .prepare('SELECT allow_provider_pool FROM agents WHERE user_id = ? AND is_default = 1 LIMIT 1')
      .get(userId) as { allow_provider_pool?: number } | undefined;
    return row?.allow_provider_pool === undefined ? true : Boolean(row.allow_provider_pool);
  }

  app.get('/api/agent/models-status', requireAuth, (req: AuthedRequest, res) => {
    res.json({ ...getDedicatedAgentStatus(req.user!.id), allowProviderPool: getDefaultAgentPoolFlag(req.user!.id) });
  });

  app.patch('/api/agent/default-settings', requireAuth, (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    if (typeof req.body?.allowProviderPool !== 'boolean') {
      res.status(400).json({ error: 'allowProviderPool must be true or false.' });
      return;
    }
    ensureDefaultAgentForUser(userId);
    getDb()
      .prepare('UPDATE agents SET allow_provider_pool = ?, updated_at = ? WHERE user_id = ? AND is_default = 1')
      .run(req.body.allowProviderPool ? 1 : 0, nowIso(), userId);
    res.json({ ok: true, allowProviderPool: req.body.allowProviderPool });
  });

  app.post('/api/agent/stream', requireAuth, async (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const goal = String(req.body?.prompt || '').trim();
    if (!goal) {
      res.status(400).json({ error: 'Goal prompt is required.' });
      return;
    }
    const folderId = typeof req.body?.folderId === 'string' && req.body.folderId.trim() ? req.body.folderId.trim() : null;
    const intent = classifyUserIntent(goal, [], {});
    const requestedModel = typeof req.body?.model === 'string' ? req.body.model.trim() : '';
    let chain: ReturnType<typeof resolveProviderChainForUser>;
    try {
      const settings = ensureUserSettings(userId);
      chain = resolveDefaultAgentChain(
        userId,
        typeof req.body?.providerId === 'string' ? req.body.providerId : 'auto',
        settings.defaultProviderId,
        intent,
        requestedModel || undefined,
        { allowProviderPool: getDefaultAgentPoolFlag(userId) }
      );
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'No provider available.' });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    sseWrite(res, {
      type: 'meta',
      providerName: chain[0].provider.name,
      model: requestedModel || chain[0].chosenModel,
      intent,
      reason: (chain[0] as { reason?: string }).reason || '',
    });

    const memories = getRelevantMemories(userId, goal, folderId);
    const introTranscript = memories.length ? `User memories: ${memories.join(' | ')}` : '';
    try {
      await continueAgentLoop({
        res,
        userId,
        provider: chain[0].provider,
        rawKey: chain[0].rawKey,
        providerChain: chain,
        intent,
        modelOverride: requestedModel || undefined,
        goal,
        transcript: introTranscript,
        startStep: 1,
      });
    } catch (err) {
      sseWrite(res, { type: 'error', error: formatAiError(err) });
      res.end();
    }
  });

  app.post('/api/agent/approve', requireAuth, async (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const approvalId = String(req.body?.approvalId || '').trim();
    const approved = Boolean(req.body?.approved);
    const pending = getPendingApproval(approvalId, userId);
    if (!pending) {
      res.status(404).json({ error: 'Pending approval not found or expired.' });
      return;
    }
    clearPendingApproval(approvalId);

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const stepLog = [...(pending.stepLog || [])];
    let nextTranscript = pending.transcriptSoFar;
    if (approved) {
      try {
        const out = await executeAgentTool(userId, pending.tool, pending.args);
        const s = {
          step: 0,
          kind: 'tool_result',
          tool: pending.tool,
          output: out.output,
          clientDeviceAction: out.clientDeviceAction,
          clientAppAction: out.clientAppAction,
          timestamp: nowIso(),
        };
        stepLog.push(s);
        sseWrite(res, { type: 'step', ...s });
        nextTranscript += `\nApproved action (${pending.tool} ${JSON.stringify(pending.args)}) => ${out.output}`;
      } catch (err) {
        const msg = formatAiError(err);
        const s = { step: 0, kind: 'tool_error', tool: pending.tool, error: msg, timestamp: nowIso() };
        stepLog.push(s);
        sseWrite(res, { type: 'step', ...s });
        nextTranscript += `\nApproved action (${pending.tool}) ERROR => ${msg}`;
      }
    } else {
      logAudit(userId, 'info', 'Agent action denied', pending.tool);
      const s = {
        step: 0,
        kind: 'tool_error',
        tool: pending.tool,
        error: 'User denied permission for this action.',
        timestamp: nowIso(),
      };
      stepLog.push(s);
      sseWrite(res, { type: 'step', ...s });
      nextTranscript += `\nAction (${pending.tool}) DENIED by user.`;
    }

    try {
      await continueAgentLoop({
        res,
        userId,
        provider: pending.provider,
        rawKey: pending.rawKey,
        providerChain: pending.providerChain,
        intent: pending.intent,
        goal: pending.originalGoal,
        transcript: nextTranscript,
        startStep: 2,
        systemPrompt: pending.systemPrompt,
        allowedTools: pending.allowedTools,
        approvalTools: pending.approvalTools,
        maxSteps: pending.maxSteps,
        temperature: pending.temperature,
        agentId: pending.agentId,
        runId: pending.runId,
        stepLog,
        startedAtMs: pending.createdAt,
      });
    } catch (err) {
      const msg = formatAiError(err);
      saveAgentRunState(userId, pending.runId, { status: 'error', error: msg, steps: stepLog });
      sseWrite(res, { type: 'error', error: msg });
      res.end();
    }
  });

  /* ---------------- ANDROID ACCESSIBILITY SERVICE ENGINE ---------------- */
  app.get('/api/accessibility/snapshot', requireAuth, (req: AuthedRequest, res) => {
    const state = getUserAccessibilitySnapshot(req.user!.id);
    res.json(state);
  });

  app.post('/api/accessibility/snapshot', requireAuth, (req: AuthedRequest, res) => {
    const state = setUserAccessibilitySnapshot(req.user!.id, req.body?.snapshot ?? req.body);
    logAudit(
      req.user!.id,
      'info',
      'Accessibility snapshot',
      `${state.snapshot.packageName} (${state.elements.length} nodes)`
    );
    res.json(state);
  });

  app.post('/api/accessibility/plan', requireAuth, async (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const prompt = String(req.body?.prompt || '').trim();
    if (!prompt) {
      res.status(400).json({ error: 'Command prompt is required.' });
      return;
    }

    const state = req.body?.snapshot
      ? setUserAccessibilitySnapshot(userId, req.body.snapshot)
      : getUserAccessibilitySnapshot(userId);

    if (!state.snapshot) {
      res.status(400).json({ error: 'No screen hierarchy snapshot is loaded yet.' });
      return;
    }

    let commands: ReturnType<typeof validateGestureCommand>[] = [];
    let summary = '';
    const requestedModel = typeof req.body?.model === 'string' ? req.body.model.trim() : '';

    try {
      const settings = ensureUserSettings(userId);
      const chain = resolveProviderChainForUser(
        userId,
        typeof req.body?.providerId === 'string' ? req.body.providerId : 'auto',
        'chat',
        settings.defaultProviderId,
        'tool_call',
        requestedModel || undefined
      );
      const sysPrompt = `You control an Android device via AccessibilityService gestures.
Analyze the screen UI nodes below and turn the user's request into a JSON gesture plan.
Allowed actions: "tap", "long_press", "swipe", "scroll", "type_text", "back", "home".
Output STRICTLY JSON:
{"summary":"one concise sentence","commands":[{"action":"tap"|"long_press"|"swipe"|"scroll"|"type_text"|"back"|"home","targetNodeId":"n_0","x":540,"y":1200,"endX":540,"endY":400,"text":"...","reason":"why"}]}`;
      const userPrompt = `Screen hierarchy:\n${state.summary}\n\nUser goal: ${prompt}`;

      let rawJson = '';
      for (const candidate of chain) {
        try {
          const out = await invokeProviderChat({
            provider: candidate.provider,
            rawKey: candidate.rawKey,
            modelOverride: candidate.chosenModel,
            systemPrompt: sysPrompt,
            history: [],
            prompt: userPrompt,
            maxTokens: 700,
            temperature: 0.1,
          });
          rawJson = out.reply;
          break;
        } catch (err) {
          recordProviderFailure(candidate.provider.id, err);
        }
      }

      if (rawJson) {
        const cleaned = rawJson
          .trim()
          .replace(/^```json\s*/i, '')
          .replace(/^```\s*/i, '')
          .replace(/```\s*$/i, '')
          .trim();
        const parsed = JSON.parse(cleaned) as { summary?: string; commands?: unknown[] };
        if (Array.isArray(parsed.commands)) {
          commands = parsed.commands
            .map((c) => validateGestureCommand(c, state.snapshot))
            .filter((c): c is NonNullable<typeof c> => Boolean(c));
          summary = String(parsed.summary || '').trim();
        }
      }
    } catch {
      // Fall back to deterministic node-tree planner below when offline or unconfigured
    }

    if (!commands.length) {
      const fallback = heuristicPlanFromTree(prompt, state.elements, state.snapshot);
      commands = fallback.commands;
      summary = fallback.summary;
    }

    res.json({
      summary: summary || `Planned ${commands.length} gesture step(s).`,
      commands,
      elements: state.elements,
      packageName: state.snapshot.packageName,
    });
  });

  app.post('/api/accessibility/execute', requireAuth, (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const state = getUserAccessibilitySnapshot(userId);
    const cmd = validateGestureCommand(req.body?.command ?? req.body, state.snapshot);
    if (!cmd) {
      res.status(400).json({ error: 'Invalid accessibility gesture command.' });
      return;
    }
    logAudit(userId, 'info', `Accessibility gesture: ${cmd.action}`, cmd.reason);
    res.json({ ok: true, executed: cmd, executedAt: nowIso() });
  });

  /* ---------------- AI AGENT STUDIO ---------------- */
  function formatAgentRow(row: Record<string, unknown>) {
    return {
      id: String(row.id),
      user_id: String(row.user_id),
      name: String(row.name),
      role: String(row.role || ''),
      system_prompt: String(row.system_prompt || ''),
      provider_id: String(row.provider_id || 'auto'),
      model: String(row.model || ''),
      temperature: Number(row.temperature ?? 0.3),
      max_steps: Number(row.max_steps ?? 6),
      tools: safeJsonParse<string[]>(String(row.tools_json || '[]'), ['web_search', 'calculator']),
      approvalTools: safeJsonParse<string[]>(String(row.approval_tools_json || '[]'), Array.from(RISKY_TOOLS)),
      dataSources: safeJsonParse<Array<{ label: string; kind: string; url: string; description?: string }>>(
        String(row.data_sources_json || '[]'),
        []
      ),
      folder_id: row.folder_id ? String(row.folder_id) : null,
      isDefault: Boolean(row.is_default),
      allowProviderPool: row.allow_provider_pool === undefined ? true : Boolean(row.allow_provider_pool),
      enabled: Boolean(row.enabled),
      created_at: String(row.created_at),
      updated_at: String(row.updated_at),
    };
  }

  function sanitizeToolList(raw: unknown, fallback: string[]): string[] {
    const validIds = new Set(AGENT_TOOL_CATALOG.map((t) => t.id));
    if (!Array.isArray(raw)) return fallback;
    return Array.from(new Set(raw.map(String).filter((id) => validIds.has(id))));
  }

  async function sanitizeDataSources(
    raw: unknown
  ): Promise<Array<{ label: string; kind: string; url: string; description?: string }>> {
    if (!Array.isArray(raw)) return [];
    const out: Array<{ label: string; kind: string; url: string; description?: string }> = [];
    for (const item of raw.slice(0, 10)) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      const label = String(obj.label || '').trim().slice(0, 80);
      const urlRaw = String(obj.url || '').trim();
      if (!label || !urlRaw) continue;
      const url = await validateProviderUrl(urlRaw, false);
      const kind = ['rest_api', 'webhook', 'rss_feed', 'docs'].includes(String(obj.kind))
        ? String(obj.kind)
        : 'rest_api';
      const description = String(obj.description || '').trim().slice(0, 200);
      out.push({ label, kind, url, description });
    }
    return out;
  }

  app.get('/api/agents', requireAuth, (req: AuthedRequest, res) => {
    ensureDefaultAgentForUser(req.user!.id);
    const rows = getDb()
      .prepare('SELECT * FROM agents WHERE user_id = ? ORDER BY is_default DESC, updated_at DESC')
      .all(req.user!.id) as Array<Record<string, unknown>>;
    res.json({ agents: rows.map(formatAgentRow), toolCatalog: AGENT_TOOL_CATALOG });
  });

  app.post('/api/agent-reach/execute', requireAuth, async (req: AuthedRequest, res) => {
    const channel = String(req.body?.channel || 'web').trim().toLowerCase();
    const action = String(req.body?.action || 'search').trim().toLowerCase();
    const rawArgs = req.body?.args && typeof req.body.args === 'object' ? (req.body.args as Record<string, unknown>) : {};
    const strArgs: Record<string, string> = {};
    for (const [k, v] of Object.entries(rawArgs)) {
      if (v !== undefined && v !== null) strArgs[k] = String(v);
    }
    try {
      const result = await executeAgentReachChannel(channel, action, strArgs, req.user!.id);
      res.status(result.ok ? 200 : 502).json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Agent Reach execution failed.' });
    }
  });

  app.get('/api/public-apis', requireAuth, (_req: AuthedRequest, res) => {
    res.json({ apis: PUBLIC_API_CATALOG });
  });

  app.post('/api/public-apis/:id/fetch', requireAuth, async (req: AuthedRequest, res) => {
    const apiId = String(req.params.id || '').trim();
    const rawParams = req.body?.params && typeof req.body.params === 'object' ? (req.body.params as Record<string, unknown>) : {};
    const strParams: Record<string, string> = {};
    for (const [k, v] of Object.entries(rawParams)) {
      if (v !== undefined && v !== null) strParams[k] = String(v);
    }
    const result = await fetchPublicLiveData(apiId, strParams);
    res.status(result.ok ? 200 : 400).json(result);
  });

  app.post('/api/agents', requireAuth, async (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const name = String(req.body?.name || '').trim();
    if (!name) {
      res.status(400).json({ error: 'Agent name is required.' });
      return;
    }
    try {
      const role = String(req.body?.role || '').trim().slice(0, 240);
      const systemPrompt = String(req.body?.system_prompt || '').trim().slice(0, 8000);
      const providerId = String(req.body?.provider_id || 'auto').trim().slice(0, 80);
      const model = String(req.body?.model || '').trim().slice(0, 120);
      const temperature = Math.min(1.5, Math.max(0, Number(req.body?.temperature ?? 0.3)));
      const maxSteps = Math.min(8, Math.max(1, Math.round(Number(req.body?.max_steps ?? 6))));
      const tools = sanitizeToolList(req.body?.tools, ['web_search', 'calculator', 'code_sandbox', 'save_memory']);
      const approvalTools = sanitizeToolList(req.body?.approvalTools, Array.from(RISKY_TOOLS));
      const dataSources = await sanitizeDataSources(req.body?.dataSources);
      const folderIdRaw = req.body?.folder_id ?? req.body?.folderId;
      let folderId: string | null = null;
      if (typeof folderIdRaw === 'string' && folderIdRaw.trim()) {
        const ownsFolder = getDb().prepare('SELECT id FROM folders WHERE id = ? AND user_id = ?').get(folderIdRaw.trim(), userId);
        if (ownsFolder) folderId = folderIdRaw.trim();
      }
      const enabled = req.body?.enabled !== false ? 1 : 0;

      const id = uid('agt');
      const now = nowIso();
      getDb()
        .prepare(
          `INSERT INTO agents (id, user_id, name, role, system_prompt, provider_id, model, temperature, max_steps, tools_json, approval_tools_json, data_sources_json, folder_id, is_default, enabled, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`
        )
        .run(
          id,
          userId,
          name.slice(0, 80),
          role,
          systemPrompt,
          providerId,
          model,
          temperature,
          maxSteps,
          JSON.stringify(tools),
          JSON.stringify(approvalTools),
          JSON.stringify(dataSources),
          folderId,
          enabled,
          now,
          now
        );
      logAudit(userId, 'info', 'Agent created', name.slice(0, 80));
      const row = getDb().prepare('SELECT * FROM agents WHERE id = ?').get(id) as Record<string, unknown>;
      const agent = formatAgentRow(row);
      broadcastToUser(userId, { type: 'agent:upsert', agent }, { excludeClientId: getSyncClientId(req) });
      res.status(201).json({ agent });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid agent configuration.' });
    }
  });

  app.patch('/api/agents/:id', requireAuth, async (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const agentId = String(req.params.id);
    const existing = getDb()
      .prepare('SELECT * FROM agents WHERE id = ? AND user_id = ?')
      .get(agentId, userId) as Record<string, unknown> | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Agent not found.' });
      return;
    }
    const isDefault = Boolean(existing.is_default);
    const name = isDefault
      ? 'Agentic AI'
      : req.body?.name !== undefined
        ? String(req.body.name).trim()
        : String(existing.name);
    if (!name) {
      res.status(400).json({ error: 'Agent name cannot be empty.' });
      return;
    }
    try {
      const role = req.body?.role !== undefined ? String(req.body.role).trim().slice(0, 240) : String(existing.role || '');
      const systemPrompt =
        req.body?.system_prompt !== undefined
          ? String(req.body.system_prompt).trim().slice(0, 8000)
          : String(existing.system_prompt || '');
      const providerId =
        req.body?.provider_id !== undefined ? String(req.body.provider_id).trim().slice(0, 80) : String(existing.provider_id || 'auto');
      const model =
        req.body?.model !== undefined ? String(req.body.model).trim().slice(0, 120) : String(existing.model || '');
      const temperature =
        req.body?.temperature !== undefined
          ? Math.min(1.5, Math.max(0, Number(req.body.temperature)))
          : Number(existing.temperature ?? 0.3);
      const maxSteps =
        req.body?.max_steps !== undefined
          ? Math.min(8, Math.max(1, Math.round(Number(req.body.max_steps))))
          : Number(existing.max_steps ?? 6);
      const toolsJson =
        req.body?.tools !== undefined
          ? JSON.stringify(sanitizeToolList(req.body.tools, []))
          : String(existing.tools_json || '[]');
      const approvalJson =
        req.body?.approvalTools !== undefined
          ? JSON.stringify(sanitizeToolList(req.body.approvalTools, Array.from(RISKY_TOOLS)))
          : String(existing.approval_tools_json || '[]');
      const dataSourcesJson =
        req.body?.dataSources !== undefined
          ? JSON.stringify(await sanitizeDataSources(req.body.dataSources))
          : String(existing.data_sources_json || '[]');
      let folderId = existing.folder_id ? String(existing.folder_id) : null;
      const folderArg = req.body?.folder_id !== undefined ? req.body.folder_id : req.body?.folderId;
      if (folderArg !== undefined) {
        if (!folderArg) {
          folderId = null;
        } else {
          const ownsFolder = getDb().prepare('SELECT id FROM folders WHERE id = ? AND user_id = ?').get(String(folderArg), userId);
          if (ownsFolder) folderId = String(folderArg);
        }
      }
      const enabled = isDefault ? 1 : req.body?.enabled !== undefined ? (req.body.enabled ? 1 : 0) : Number(existing.enabled ?? 1);

      getDb()
        .prepare(
          `UPDATE agents
           SET name = ?, role = ?, system_prompt = ?, provider_id = ?, model = ?, temperature = ?, max_steps = ?, tools_json = ?, approval_tools_json = ?, data_sources_json = ?, folder_id = ?, enabled = ?, updated_at = ?
           WHERE id = ? AND user_id = ?`
        )
        .run(
          name.slice(0, 80),
          role,
          systemPrompt,
          providerId,
          model,
          temperature,
          maxSteps,
          toolsJson,
          approvalJson,
          dataSourcesJson,
          folderId,
          enabled,
          nowIso(),
          agentId,
          userId
        );

      const row = getDb().prepare('SELECT * FROM agents WHERE id = ?').get(agentId) as Record<string, unknown>;
      const agent = formatAgentRow(row);
      broadcastToUser(userId, { type: 'agent:upsert', agent }, { excludeClientId: getSyncClientId(req) });
      res.json({ agent });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to update agent.' });
    }
  });

  app.delete('/api/agents/:id', requireAuth, (req: AuthedRequest, res) => {
    const agentId = String(req.params.id);
    const existing = getDb()
      .prepare('SELECT id, is_default FROM agents WHERE id = ? AND user_id = ?')
      .get(agentId, req.user!.id) as { id: string; is_default: number } | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Agent not found.' });
      return;
    }
    if (existing.is_default) {
      res.status(403).json({ error: 'Agentic AI is the locked default mode and cannot be removed.' });
      return;
    }
    getDb().prepare('DELETE FROM agents WHERE id = ? AND user_id = ?').run(agentId, req.user!.id);
    logAudit(req.user!.id, 'info', 'Agent deleted', agentId);
    broadcastToUser(req.user!.id, { type: 'agent:delete', id: agentId }, { excludeClientId: getSyncClientId(req) });
    res.json({ ok: true });
  });

  app.get('/api/agents/:id/runs', requireAuth, (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const agentId = String(req.params.id);
    const owns = getDb().prepare('SELECT id FROM agents WHERE id = ? AND user_id = ?').get(agentId, userId);
    if (!owns) {
      res.status(404).json({ error: 'Agent not found.' });
      return;
    }
    const rawRuns = getDb()
      .prepare('SELECT * FROM agent_runs WHERE agent_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT 30')
      .all(agentId, userId) as Array<Record<string, unknown>>;
    const runs = rawRuns.map((r) => ({
      ...r,
      steps: safeJsonParse<unknown[]>(String(r.steps_json || '[]'), []),
    }));
    res.json({ runs });
  });

  app.delete('/api/agents/:id/runs/:runId', requireAuth, (req: AuthedRequest, res) => {
    const result = getDb()
      .prepare('DELETE FROM agent_runs WHERE id = ? AND agent_id = ? AND user_id = ?')
      .run(String(req.params.runId), String(req.params.id), req.user!.id);
    if (!result.changes) {
      res.status(404).json({ error: 'Agent run not found.' });
      return;
    }
    res.json({ ok: true });
  });

  app.post('/api/agents/test-source', requireAuth, async (req: AuthedRequest, res) => {
    const rawUrl = String(req.body?.url || '').trim();
    if (!rawUrl) {
      res.status(400).json({ error: 'Data-source URL is required.' });
      return;
    }
    const started = Date.now();
    try {
      const safeUrl = await validateProviderUrl(rawUrl, false);
      const upstream = await fetch(safeUrl, {
        method: 'GET',
        headers: { Accept: 'application/json, application/xml, text/plain, text/html' },
        signal: AbortSignal.timeout(8000),
      });
      const latencyMs = Date.now() - started;
      const contentType = upstream.headers.get('content-type') || 'unknown';
      const bodyText = (await upstream.text()).slice(0, 1200);
      res.json({
        ok: upstream.ok,
        status: upstream.status,
        statusText: upstream.statusText,
        latencyMs,
        contentType,
        preview: bodyText,
      });
    } catch (err) {
      res.status(400).json({
        ok: false,
        latencyMs: Date.now() - started,
        error: err instanceof Error ? err.message : 'Endpoint check failed.',
      });
    }
  });

  app.post('/api/agents/:id/run', requireAuth, async (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const agentId = String(req.params.id);
    const rawAgent = getDb()
      .prepare('SELECT * FROM agents WHERE id = ? AND user_id = ?')
      .get(agentId, userId) as Record<string, unknown> | undefined;
    if (!rawAgent) {
      res.status(404).json({ error: 'Agent not found.' });
      return;
    }
    const agent = formatAgentRow(rawAgent);
    const goal = String(req.body?.goal || req.body?.prompt || '').trim();
    if (!goal) {
      res.status(400).json({ error: 'Task goal prompt is required.' });
      return;
    }

    const intent = classifyUserIntent(goal, [], {});
    let chain: ReturnType<typeof resolveProviderChainForUser>;
    try {
      const settings = ensureUserSettings(userId);
      const pid = typeof req.body?.providerId === 'string' ? req.body.providerId : agent.provider_id;
      chain = agent.isDefault
        ? resolveDefaultAgentChain(userId, pid || 'auto', settings.defaultProviderId, intent, agent.model || undefined, {
            allowProviderPool: agent.allowProviderPool,
          })
        : resolveProviderChainForUser(userId, pid || 'auto', 'chat', settings.defaultProviderId, intent);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'No provider available.' });
      return;
    }

    const runId = uid('run');
    const now = nowIso();
    const first = chain[0];
    getDb()
      .prepare(
        `INSERT INTO agent_runs (id, agent_id, user_id, goal, status, provider_name, model, created_at)
         VALUES (?, ?, ?, ?, 'running', ?, ?, ?)`
      )
      .run(runId, agent.id, userId, goal.slice(0, 4000), first.provider.name, agent.model || first.chosenModel, now);

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();
    sseWrite(res, {
      type: 'run_started',
      runId,
      agentId: agent.id,
      providerName: first.provider.name,
      model: agent.model || first.chosenModel,
      intent,
      reason: (first as AgentChainEntry).reason || '',
    });

    const memories = getRelevantMemories(userId, goal, agent.folder_id);
    const introTranscript = memories.length ? `User memories: ${memories.join(' | ')}` : '';
    const customSystem = buildAgentSystemPrompt(
      [agent.role ? `Role: ${agent.role}` : '', agent.system_prompt].filter(Boolean).join('\n\n'),
      agent.tools,
      agent.dataSources
    );

    try {
      await continueAgentLoop({
        res,
        userId,
        provider: first.provider,
        rawKey: first.rawKey,
        providerChain: chain,
        intent,
        modelOverride: agent.model || undefined,
        goal,
        transcript: introTranscript,
        startStep: 1,
        systemPrompt: customSystem,
        allowedTools: agent.tools,
        approvalTools: agent.approvalTools,
        maxSteps: agent.max_steps,
        temperature: agent.temperature,
        agentId: agent.id,
        runId,
        stepLog: [],
        startedAtMs: Date.now(),
      });
    } catch (err) {
      const msg = formatAiError(err);
      saveAgentRunState(userId, runId, { status: 'error', error: msg });
      sseWrite(res, { type: 'error', runId, error: msg });
      res.end();
    }
  });

  /* ---------------- CODE STUDIO REVIEW & FIX ---------------- */
  app.post('/api/code/review', requireAuth, async (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const code = String(req.body?.code || '');
    const language = String(req.body?.language || 'html').slice(0, 40);
    const instruction = String(req.body?.instruction || 'Review for bugs, accessibility, security, and edge cases, then fix them.').slice(0, 500);
    if (!code.trim()) {
      res.status(400).json({ error: 'Code cannot be empty.' });
      return;
    }
    try {
      const settings = ensureUserSettings(userId);
      const { provider, rawKey } = resolveProviderForUser(
        userId,
        typeof req.body?.providerId === 'string' ? req.body.providerId : 'auto',
        'chat',
        settings.defaultProviderId
      );
      const r = await invokeProviderChat({
        provider,
        rawKey,
        systemPrompt:
          'You are a senior code reviewer. Return STRICT JSON only with fields: {"summary": string, "issues": string[], "fixedCode": string}. Preserve working behavior while fixing bugs and improving clarity.',
        history: [],
        prompt: `Language: ${language}\nTask: ${instruction}\n\nCode:\n\`\`\`${language}\n${code.slice(0, 30000)}\n\`\`\``,
        reasoning: false,
        maxTokens: 4096,
        temperature: 0.2,
      });
      const cleaned = r.reply
        .trim()
        .replace(/^```json\s*/i, '')
        .replace(/^```\s*/i, '')
        .replace(/```\s*$/i, '')
        .trim();
      let parsed: { summary?: string; issues?: string[]; fixedCode?: string };
      try {
        parsed = JSON.parse(cleaned) as { summary?: string; issues?: string[]; fixedCode?: string };
      } catch {
        parsed = { summary: 'Review completed.', issues: [], fixedCode: code };
      }
      recordUsage(userId, {
        providerName: r.providerName,
        model: r.model,
        action: 'code_review',
        latencyMs: r.latencyMs,
        tokensIn: r.tokensIn,
        tokensOut: r.tokensOut,
      });
      res.json({
        summary: parsed.summary || 'Review completed.',
        issues: Array.isArray(parsed.issues) ? parsed.issues : [],
        fixedCode: typeof parsed.fixedCode === 'string' ? parsed.fixedCode : code,
        providerName: r.providerName,
        model: r.model,
        latencyMs: r.latencyMs,
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Code review failed.' });
    }
  });

  /* ---------------- RESEARCH ---------------- */
  app.post('/api/research/plan', requireAuth, async (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const query = String(req.body?.query || '').trim();
    const language = String(req.body?.language || 'auto');
    if (!query) {
      res.status(400).json({ error: 'Research query is required.' });
      return;
    }
    try {
      const plan = await planResearchQuery({
        userId,
        query,
        language,
        providerId: typeof req.body?.providerId === 'string' ? req.body.providerId : 'auto',
      });
      res.json({ plan });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Could not plan research.' });
    }
  });

  app.post('/api/research/runs', requireAuth, async (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const query = String(req.body?.query || '').trim();
    const language = String(req.body?.language || 'auto');
    if (!query) {
      res.status(400).json({ error: 'Research query is required.' });
      return;
    }
    const rawSubs = Array.isArray(req.body?.subQuestions) ? req.body.subQuestions : [];
    const subQuestions: ResearchSubQuestion[] = rawSubs
      .map((s: unknown, idx: number) => {
        if (typeof s === 'string') return { id: `sq_${idx + 1}`, question: s.trim() };
        if (s && typeof s === 'object') {
          const obj = s as { id?: unknown; question?: unknown; angle?: unknown };
          return {
            id: typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : `sq_${idx + 1}`,
            question: String(obj.question || '').trim(),
            angle: typeof obj.angle === 'string' ? obj.angle.trim() : undefined,
          };
        }
        return { id: `sq_${idx + 1}`, question: '' };
      })
      .filter((s: ResearchSubQuestion) => s.question.length > 0)
      .slice(0, 8);

    try {
      const run = await startDeepResearchJob({
        userId,
        query,
        language,
        subQuestions: subQuestions.length ? subQuestions : undefined,
        providerId: typeof req.body?.providerId === 'string' ? req.body.providerId : 'auto',
        background: Boolean(req.body?.background),
        folderId: typeof req.body?.folderId === 'string' && req.body.folderId.trim() ? req.body.folderId.trim() : null,
        waitForCompletion: false,
      });
      res.status(201).json({ run });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Could not start research.' });
    }
  });

  app.get('/api/research/runs', requireAuth, (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const limit = Number(req.query?.limit) || 25;
    res.json({ runs: listResearchRunViews(userId, limit) });
  });

  app.get('/api/research/runs/:id', requireAuth, (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const run = getResearchRunView(userId, String(req.params.id || ''));
    if (!run) {
      res.status(404).json({ error: 'Research run not found.' });
      return;
    }
    res.json({ run });
  });

  app.get('/api/research/runs/:id/stream', requireAuth, (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const runId = String(req.params.id || '');
    const initial = getResearchRunView(userId, runId);
    if (!initial) {
      res.status(404).json({ error: 'Research run not found.' });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    sseWrite(res, { type: 'snapshot', run: initial });
    if (initial.status !== 'running') {
      sseWrite(res, {
        type: initial.status === 'stopped' ? 'stopped' : initial.status === 'error' ? 'error' : 'done',
        run: initial,
        ...(initial.status === 'error' ? { error: initial.error || 'Research failed.' } : {}),
      });
      res.end();
      return;
    }

    const unsubscribe = subscribeResearchRun(runId, (ev) => {
      try {
        sseWrite(res, ev);
        if (ev.type === 'done' || ev.type === 'stopped' || ev.type === 'error') {
          unsubscribe();
          res.end();
        }
      } catch {
        unsubscribe();
      }
    });

    req.on('close', () => {
      unsubscribe();
    });
  });

  app.post('/api/research/runs/:id/stop', requireAuth, (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const run = stopDeepResearchRun(userId, String(req.params.id || ''));
    if (!run) {
      res.status(404).json({ error: 'Research run not found.' });
      return;
    }
    res.json({ run });
  });

  app.patch('/api/research/runs/:id/background', requireAuth, (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const run = setResearchRunBackground(userId, String(req.params.id || ''), req.body?.background !== false);
    if (!run) {
      res.status(404).json({ error: 'Research run not found.' });
      return;
    }
    res.json({ run });
  });

  app.patch('/api/research/runs/:id/folder', requireAuth, (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const folderId = typeof req.body?.folderId === 'string' && req.body.folderId.trim() ? req.body.folderId.trim() : null;
    try {
      const saved = saveResearchReportToFolder(userId, String(req.params.id || ''), folderId);
      res.json(saved);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Could not save report to folder.' });
    }
  });

  app.post('/api/research/runs/:id/follow-up', requireAuth, async (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const question = String(req.body?.question || '').trim();
    if (!question) {
      res.status(400).json({ error: 'Follow-up question is required.' });
      return;
    }
    try {
      const out = await askResearchFollowUp({
        userId,
        runId: String(req.params.id || ''),
        question,
        providerId: typeof req.body?.providerId === 'string' ? req.body.providerId : 'auto',
      });
      res.json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Follow-up failed.' });
    }
  });

  app.post('/api/research', requireAuth, async (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const query = String(req.body?.query || '').trim();
    const language = String(req.body?.language || 'auto');
    if (!query) {
      res.status(400).json({ error: 'Research query is required.' });
      return;
    }
    try {
      const run = await startDeepResearchJob({
        userId,
        query,
        language,
        providerId: typeof req.body?.providerId === 'string' ? req.body.providerId : 'auto',
        waitForCompletion: true,
      });
      if (run.status === 'error' && !run.reportMarkdown) {
        res.status(400).json({ error: run.error || 'Research failed.' });
        return;
      }
      res.json({
        runId: run.id,
        summary: run.reportMarkdown,
        sources: run.sources,
        subQuestions: run.subQuestions.map((s) => s.question),
        findings: run.findings,
        unreadableSources: run.unreadableSources,
        citationAudit: run.citationAudit,
        providerName: run.providerName,
        model: run.model,
        latencyMs: run.elapsedMs,
        estimatedCostUsd: run.estimatedCostUsd,
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Research failed.' });
    }
  });

  /* ---------------- TRANSLATION ---------------- */
  app.post('/api/translate', requireAuth, async (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const text = String(req.body?.text || '').trim();
    const sourceLang = String(req.body?.sourceLang || 'auto');
    const targetLang = String(req.body?.targetLang || 'en');
    if (!text) {
      res.status(400).json({ error: 'Text to translate is required.' });
      return;
    }
    try {
      const settings = ensureUserSettings(userId);
      const { provider, rawKey } = resolveProviderForUser(
        userId,
        typeof req.body?.providerId === 'string' ? req.body.providerId : 'auto',
        'translate',
        settings.defaultProviderId
      );
      const result = await invokeProviderChat({
        provider,
        rawKey,
        systemPrompt:
          'You are a professional translator. Return ONLY the translated text preserving meaning, tone, and formatting. No commentary.',
        history: [],
        prompt: `Translate from ${sourceLang === 'auto' ? 'auto-detected language' : sourceLang} to ${targetLang}:\n\n${text}`,
        reasoning: false,
        maxTokens: settings.maxTokens,
        temperature: 0.2,
      });
      recordUsage(userId, {
        providerName: result.providerName,
        model: result.model,
        action: 'translate',
        latencyMs: result.latencyMs,
        tokensIn: result.tokensIn,
        tokensOut: result.tokensOut,
      });
      res.json({
        translatedText: result.reply.trim(),
        providerName: result.providerName,
        latencyMs: result.latencyMs,
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Translation failed.' });
    }
  });

  /* ---------------- IMAGES ---------------- */
  app.post('/api/images/generate', requireAuth, async (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const prompt = String(req.body?.prompt || '').trim();
    const size = String(req.body?.size || '1024x1024');
    const providerId = typeof req.body?.providerId === 'string' ? req.body.providerId : 'auto';
    if (!prompt) {
      res.status(400).json({ error: 'Image prompt is required.' });
      return;
    }
    try {
      const generated = await generateProviderImage({ userId, prompt, size, providerId });
      const id = uid('ast');
      const createdAt = nowIso();
      getDb()
        .prepare(
          `INSERT INTO assets (id, user_id, kind, prompt, provider_name, model, mime_type, data_url, created_at)
           VALUES (?, ?, 'image', ?, ?, ?, ?, ?, ?)`
        )
        .run(
          id,
          userId,
          prompt.slice(0, 1000),
          generated.providerName,
          generated.model,
          generated.mimeType,
          generated.dataUrl,
          createdAt
        );
      recordUsage(userId, {
        providerName: generated.providerName,
        model: generated.model,
        action: 'image',
        latencyMs: 0,
        tokensIn: estimateTokensStatic(prompt),
        tokensOut: 0,
      });
      const asset = {
        id,
        kind: 'image',
        prompt,
        provider_name: generated.providerName,
        model: generated.model,
        mime_type: generated.mimeType,
        url: generated.dataUrl,
        created_at: createdAt,
      };
      broadcastToUser(userId, { type: 'asset:upsert', asset }, { excludeClientId: getSyncClientId(req) });
      res.status(201).json({ asset });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Image generation failed.' });
    }
  });

  app.delete('/api/assets/:id', requireAuth, (req: AuthedRequest, res) => {
    const assetId = String(req.params.id);
    const result = getDb()
      .prepare('DELETE FROM assets WHERE id = ? AND user_id = ?')
      .run(assetId, req.user!.id);
    if (!result.changes) {
      res.status(404).json({ error: 'Asset not found.' });
      return;
    }
    broadcastToUser(req.user!.id, { type: 'asset:delete', id: assetId }, { excludeClientId: getSyncClientId(req) });
    res.json({ ok: true });
  });

  /* ---------------- VOICE TTS / STT / LIVE STATUS ---------------- */
  app.get('/api/voice/status', requireAuth, (req: AuthedRequest, res) => {
    res.json(getVoiceCapabilities(req.user!.id));
  });

  app.post('/api/voice/tts', requireAuth, async (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const text = String(req.body?.text || '').trim();
    const settings = ensureUserSettings(userId);
    const gender = req.body?.gender === 'male' ? 'male' : req.body?.gender === 'female' ? 'female' : settings.voiceGender;
    const lang = typeof req.body?.lang === 'string' && req.body.lang.trim() ? req.body.lang.trim() : settings.voiceLang;
    const preferredProvider =
      req.body?.preferredProvider === 'gemini-tts' || req.body?.preferredProvider === 'openai-tts'
        ? req.body.preferredProvider
        : 'auto';
    const speed = Number(req.body?.speed || settings.voiceRate || 1);
    try {
      const audio = await synthesizeSpeech({ userId, text, gender, lang, speed, preferredProvider });
      res.setHeader('Content-Type', audio.mimeType);
      res.setHeader('X-Voice-Provider', encodeURIComponent(audio.providerName));
      res.setHeader('X-Voice-Id', encodeURIComponent(audio.voiceId));
      res.setHeader('X-Voice-Gender', audio.voiceGender);
      res.setHeader('X-Voice-Label', encodeURIComponent(audio.voiceLabel));
      res.setHeader('X-Voice-Fallback', audio.fallbackUsed ? '1' : '0');
      if (audio.fallbackReason) {
        res.setHeader('X-Voice-Fallback-Reason', encodeURIComponent(audio.fallbackReason));
      }
      res.send(audio.buffer);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'TTS failed.' });
    }
  });

  app.post('/api/voice/stt', requireAuth, async (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const audioBase64 = String(req.body?.audioBase64 || '').trim();
    const mimeType = String(req.body?.mimeType || 'audio/webm').trim();
    const language = typeof req.body?.language === 'string' ? req.body.language : undefined;
    if (!audioBase64) {
      res.status(400).json({ error: 'audioBase64 is required.' });
      return;
    }
    try {
      const out = await transcribeAudioBuffer({ userId, audioBase64, mimeType, language });
      res.json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Transcription failed.' });
    }
  });

  app.get('/api/voice/history', requireAuth, (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const d = getDb();
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const source = typeof req.query.source === 'string' ? req.query.source.trim() : '';
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 100));

    const where: string[] = ['user_id = ?'];
    const params: Array<string | number> = [userId];

    if (source && ['preview', 'turn', 'gemini_live'].includes(source)) {
      where.push('source = ?');
      params.push(source);
    }
    if (q) {
      where.push('(text LIKE ? OR prompt_text LIKE ? OR engine LIKE ? OR voice_lang LIKE ?)');
      const like = `%${q}%`;
      params.push(like, like, like, like);
    }
    params.push(limit);

    const rows = d
      .prepare(
        `SELECT id, text, prompt_text, source, engine, voice_gender, voice_lang, voice_rate,
                duration_ms, mime_type,
                CASE WHEN length(audio_data_url) > 0 THEN 1 ELSE 0 END as has_audio,
                interrupted, created_at
         FROM voice_history
         WHERE ${where.join(' AND ')}
         ORDER BY created_at DESC
         LIMIT ?`
      )
      .all(...params) as Array<Record<string, unknown>>;

    const items = rows.map((row) => ({
      id: String(row.id),
      text: String(row.text || ''),
      prompt_text: String(row.prompt_text || ''),
      source: String(row.source || 'preview'),
      engine: String(row.engine || 'device'),
      voice_gender: row.voice_gender === 'male' ? 'male' : 'female',
      voice_lang: String(row.voice_lang || 'en-US'),
      voice_rate: Number(row.voice_rate || 1),
      duration_ms: Number(row.duration_ms || 0),
      mime_type: String(row.mime_type || ''),
      has_audio: Boolean(row.has_audio),
      interrupted: Boolean(row.interrupted),
      created_at: String(row.created_at || ''),
    }));

    res.json({ items });
  });

  app.post('/api/voice/history', requireAuth, (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const text = String(req.body?.text || '').trim().slice(0, 4000);
    if (!text) {
      res.status(400).json({ error: 'text is required.' });
      return;
    }

    const promptText = String(req.body?.promptText || '').trim().slice(0, 1200);
    const rawSource = String(req.body?.source || 'preview').trim();
    const source = ['preview', 'turn', 'gemini_live'].includes(rawSource) ? rawSource : 'preview';
    const rawEngine = String(req.body?.engine || 'device').trim();
    const engine = ['gemini-tts', 'openai-tts', 'gemini-live', 'device'].includes(rawEngine)
      ? rawEngine
      : 'device';
    const voiceGender = req.body?.voiceGender === 'male' ? 'male' : 'female';
    const voiceLang = String(req.body?.voiceLang || 'en-US').trim().slice(0, 32) || 'en-US';
    const rawRate = Number(req.body?.voiceRate ?? 1);
    const voiceRate = Number.isFinite(rawRate) ? Math.min(2, Math.max(0.5, Math.round(rawRate * 100) / 100)) : 1;
    const rawDuration = Number(req.body?.durationMs ?? 0);
    if (!Number.isFinite(rawDuration) || rawDuration < 0 || rawDuration > 600_000) {
      res.status(400).json({ error: 'durationMs must be a finite number between 0 and 600000.' });
      return;
    }
    const durationMs = Math.round(rawDuration);
    const interrupted = Boolean(req.body?.interrupted);

    let audioDataUrl = typeof req.body?.audioDataUrl === 'string' ? req.body.audioDataUrl.trim() : '';
    let mimeType = typeof req.body?.mimeType === 'string' ? req.body.mimeType.trim().slice(0, 80) : '';

    if (audioDataUrl) {
      if (audioDataUrl.length > 12_000_000) {
        res.status(400).json({ error: 'Audio recording exceeds maximum size limit.' });
        return;
      }
      const match = /^data:(audio\/[a-zA-Z0-9.+_-]+(?:;[a-zA-Z0-9=._-]+)*);base64,([A-Za-z0-9+/=]+)$/.exec(
        audioDataUrl
      );
      if (!match) {
        res.status(400).json({ error: 'Invalid audioDataUrl format.' });
        return;
      }
      if (!mimeType) mimeType = match[1];
    } else {
      audioDataUrl = '';
      mimeType = '';
    }

    const id = uid('vh');
    const createdAt = nowIso();

    getDb()
      .prepare(
        `INSERT INTO voice_history
          (id, user_id, text, prompt_text, source, engine, voice_gender, voice_lang, voice_rate, duration_ms, mime_type, audio_data_url, interrupted, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        userId,
        text,
        promptText,
        source,
        engine,
        voiceGender,
        voiceLang,
        voiceRate,
        durationMs,
        mimeType,
        audioDataUrl,
        interrupted ? 1 : 0,
        createdAt
      );

    const item = {
      id,
      text,
      prompt_text: promptText,
      source,
      engine,
      voice_gender: voiceGender,
      voice_lang: voiceLang,
      voice_rate: voiceRate,
      duration_ms: durationMs,
      mime_type: mimeType,
      has_audio: Boolean(audioDataUrl),
      interrupted,
      created_at: createdAt,
    };

    broadcastToUser(
      userId,
      { type: 'voice_history:upsert', item },
      { excludeClientId: getSyncClientId(req) }
    );
    res.status(201).json({ item });
  });

  app.get('/api/voice/history/:id/audio', requireAuth, (req: AuthedRequest, res) => {
    const row = getDb()
      .prepare('SELECT mime_type, audio_data_url FROM voice_history WHERE id = ? AND user_id = ?')
      .get(String(req.params.id), req.user!.id) as
      | { mime_type: string; audio_data_url: string }
      | undefined;

    if (!row || !row.audio_data_url) {
      res.status(404).json({ error: 'Audio recording not found.' });
      return;
    }

    const commaIdx = row.audio_data_url.indexOf(',');
    if (commaIdx === -1) {
      res.status(404).json({ error: 'Audio data unavailable.' });
      return;
    }
    const b64 = row.audio_data_url.slice(commaIdx + 1);
    const buffer = Buffer.from(b64, 'base64');
    res.setHeader('Content-Type', row.mime_type || 'audio/wav');
    res.setHeader('Content-Length', String(buffer.length));
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.send(buffer);
  });

  app.delete('/api/voice/history/:id', requireAuth, (req: AuthedRequest, res) => {
    const id = String(req.params.id);
    const result = getDb()
      .prepare('DELETE FROM voice_history WHERE id = ? AND user_id = ?')
      .run(id, req.user!.id);
    if (!result.changes) {
      res.status(404).json({ error: 'Voice history entry not found.' });
      return;
    }
    broadcastToUser(
      req.user!.id,
      { type: 'voice_history:delete', id },
      { excludeClientId: getSyncClientId(req) }
    );
    res.json({ ok: true });
  });

  app.delete('/api/voice/history', requireAuth, (req: AuthedRequest, res) => {
    getDb().prepare('DELETE FROM voice_history WHERE user_id = ?').run(req.user!.id);
    broadcastToUser(
      req.user!.id,
      { type: 'voice_history:cleared' },
      { excludeClientId: getSyncClientId(req) }
    );
    res.json({ ok: true });
  });

  /* ---------------- AUTOMATIONS ---------------- */
  app.get('/api/automations', requireAuth, (req: AuthedRequest, res) => {
    const automations = getDb()
      .prepare('SELECT * FROM automations WHERE user_id = ? ORDER BY created_at DESC')
      .all(req.user!.id);
    res.json({ automations });
  });

  app.post('/api/automations/parse', requireAuth, async (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const input = String(req.body?.input || '').trim();
    if (!input) {
      res.status(400).json({ error: 'Describe the automation you want to create.' });
      return;
    }
    const heuristic = parseNaturalLanguageAutomation(input);
    try {
      const settings = ensureUserSettings(userId);
      const { provider, rawKey } = resolveProviderForUser(
        userId,
        typeof req.body?.providerId === 'string' ? req.body.providerId : 'auto',
        'chat',
        settings.defaultProviderId
      );
      const aiRes = await invokeProviderChat({
        provider,
        rawKey,
        systemPrompt:
          'Convert a natural-language automation request into STRICT JSON only: {"name": string, "schedule": string, "prompt": string, "integration": "none"|"whatsapp"|"google_calendar"|"gmail"|"slack"|"notion"|"webhook"|"sms_android", "target": string}. Allowed schedule values MUST match one of: "Manual", "Hourly", "Every N minutes", "Daily HH:MM" (24h), "Weekly Mon HH:MM", or a standard 5-field cron expression like "0 9 * * 1-5" or "*/15 * * * *".',
        history: [],
        prompt: input,
        reasoning: false,
        maxTokens: 400,
        temperature: 0.1,
      });
      const cleaned = aiRes.reply
        .trim()
        .replace(/^```json\s*/i, '')
        .replace(/^```\s*/i, '')
        .replace(/```\s*$/i, '')
        .trim();
      const parsed = JSON.parse(cleaned) as Partial<typeof heuristic>;
      const validSchedule =
        parsed.schedule && (parsed.schedule.toLowerCase() === 'manual' || computeNextRun(parsed.schedule))
          ? parsed.schedule
          : heuristic.schedule;
      res.json({
        parsed: {
          name: String(parsed.name || heuristic.name).slice(0, 80),
          schedule: validSchedule,
          prompt: String(parsed.prompt || heuristic.prompt).slice(0, 2000),
          integration: String(parsed.integration || heuristic.integration),
          target: String(parsed.target || heuristic.target),
        },
      });
    } catch {
      res.json({ parsed: heuristic });
    }
  });

  async function sanitizePipelineConfig(
    rawPipeline: unknown,
    fallbackTargetChannel: string
  ): Promise<string> {
    const src =
      rawPipeline && typeof rawPipeline === 'object' ? (rawPipeline as Record<string, unknown>) : {};
    const rawType = String(src.sourceType || 'manual_or_cron');
    const sourceType =
      rawType === 'webhook_inbound' || rawType === 'gmail_webhook' || rawType === 'https_json'
        ? rawType
        : 'manual_or_cron';
    const out: Record<string, string> = {
      sourceType,
      targetChannel: String(src.targetChannel || fallbackTargetChannel || 'none').slice(0, 40),
    };
    if (typeof src.sourceUrl === 'string' && src.sourceUrl.trim()) {
      out.sourceUrl = await validateProviderUrl(src.sourceUrl.trim(), false);
    }
    if (typeof src.dataMappingHint === 'string' && src.dataMappingHint.trim()) {
      out.dataMappingHint = src.dataMappingHint.trim().slice(0, 800);
    }
    return JSON.stringify(out);
  }

  function verifyWebhookToken(provided: string, stored: string): boolean {
    if (!provided || !stored) return false;
    const h1 = crypto.createHash('sha256').update(provided).digest();
    const h2 = crypto.createHash('sha256').update(stored).digest();
    return crypto.timingSafeEqual(h1, h2);
  }

  app.post('/api/automations', requireAuth, async (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const name = String(req.body?.name || '').trim();
    const schedule = String(req.body?.schedule || 'Manual').trim();
    const prompt = String(req.body?.prompt || '').trim();
    const providerId = String(req.body?.providerId || '');
    const integration = String(req.body?.integration || 'none').trim().slice(0, 40);
    const enabled = req.body?.enabled !== false ? 1 : 0;
    const rawConfig =
      req.body?.integrationConfig && typeof req.body.integrationConfig === 'object'
        ? (req.body.integrationConfig as Record<string, unknown>)
        : {};
    const cfg: Record<string, string> = {};
    if (typeof rawConfig.target === 'string' && rawConfig.target.trim()) {
      cfg.target = rawConfig.target.trim().slice(0, 120);
    }
    if (typeof rawConfig.webhookUrl === 'string' && rawConfig.webhookUrl.trim()) {
      try {
        cfg.webhookUrl = await validateProviderUrl(rawConfig.webhookUrl.trim(), false);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid webhook URL.' });
        return;
      }
    }
    let pipelineJson = '{}';
    try {
      pipelineJson = await sanitizePipelineConfig(req.body?.pipeline, integration);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid pipeline data source URL.' });
      return;
    }

    let folderId: string | null = null;
    const folderArg = req.body?.folderId ?? req.body?.folder_id;
    if (typeof folderArg === 'string' && folderArg.trim()) {
      const owns = getDb().prepare('SELECT id FROM folders WHERE id = ? AND user_id = ?').get(folderArg.trim(), userId);
      if (owns) folderId = folderArg.trim();
    }

    if (!name || !prompt) {
      res.status(400).json({ error: 'Automation name and prompt are required.' });
      return;
    }
    if (schedule.toLowerCase() !== 'manual' && !computeNextRun(schedule)) {
      res.status(400).json({ error: 'Unsupported schedule. Use Manual, Hourly, Every N min/hour, Daily HH:MM, Weekly DAY HH:MM, or a 5-field cron expression (e.g. "0 9 * * 1-5").' });
      return;
    }
    const id = uid('aut');
    const now = nowIso();
    const webhookToken = generateWebhookToken();
    const nextRun = enabled && schedule.toLowerCase() !== 'manual' ? computeNextRun(schedule) : '';
    getDb()
      .prepare(
        `INSERT INTO automations (id, user_id, name, schedule, prompt, provider_id, integration, integration_config_json, pipeline_json, webhook_token, folder_id, enabled, next_run_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        userId,
        name.slice(0, 120),
        schedule.slice(0, 80),
        prompt.slice(0, 4000),
        providerId,
        integration,
        JSON.stringify(cfg),
        pipelineJson,
        webhookToken,
        folderId,
        enabled,
        nextRun,
        now,
        now
      );
    const automation = getDb().prepare('SELECT * FROM automations WHERE id = ?').get(id);
    logAudit(userId, 'info', 'Automation created', `${name} (${schedule}) · ${integration}`);
    broadcastToUser(userId, { type: 'automation:upsert', automation }, { excludeClientId: getSyncClientId(req) });
    res.status(201).json({ automation });
  });

  app.patch('/api/automations/:id', requireAuth, async (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const existing = getDb()
      .prepare('SELECT * FROM automations WHERE id = ? AND user_id = ?')
      .get(String(req.params.id), userId) as unknown as AutomationRow | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Automation not found.' });
      return;
    }
    const name = req.body?.name !== undefined ? String(req.body.name).trim() : existing.name;
    const prompt = req.body?.prompt !== undefined ? String(req.body.prompt).trim() : existing.prompt;
    const providerId = req.body?.providerId !== undefined ? String(req.body.providerId) : existing.provider_id;
    const integration =
      req.body?.integration !== undefined
        ? String(req.body.integration).trim().slice(0, 40)
        : String(existing.integration || 'none');
    const enabled = req.body?.enabled !== undefined ? (req.body.enabled ? 1 : 0) : existing.enabled;
    const schedule = req.body?.schedule !== undefined ? String(req.body.schedule).trim() : existing.schedule;
    if (!name || !prompt) {
      res.status(400).json({ error: 'Automation name and prompt cannot be empty.' });
      return;
    }
    if (enabled && schedule.toLowerCase() !== 'manual' && !computeNextRun(schedule)) {
      res.status(400).json({ error: 'Unsupported schedule. Use Manual, Hourly, Every N min/hour, Daily HH:MM, Weekly DAY HH:MM, or a 5-field cron expression (e.g. "0 9 * * 1-5").' });
      return;
    }
    let integrationConfigJson = String(existing.integration_config_json || '{}');
    if (req.body?.integrationConfig && typeof req.body.integrationConfig === 'object') {
      const rawCfg = req.body.integrationConfig as Record<string, unknown>;
      const nextCfg: Record<string, string> = {};
      if (typeof rawCfg.target === 'string' && rawCfg.target.trim()) {
        nextCfg.target = rawCfg.target.trim().slice(0, 120);
      }
      if (typeof rawCfg.webhookUrl === 'string' && rawCfg.webhookUrl.trim()) {
        try {
          nextCfg.webhookUrl = await validateProviderUrl(rawCfg.webhookUrl.trim(), false);
        } catch (err) {
          res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid webhook URL.' });
          return;
        }
      }
      integrationConfigJson = JSON.stringify(nextCfg);
    }
    let pipelineJson = String(existing.pipeline_json || '{}');
    if (req.body?.pipeline && typeof req.body.pipeline === 'object') {
      try {
        pipelineJson = await sanitizePipelineConfig(req.body.pipeline, integration);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid pipeline data source URL.' });
        return;
      }
    }
    let folderId = existing.folder_id ?? null;
    const folderArg = req.body?.folderId !== undefined ? req.body.folderId : req.body?.folder_id;
    if (folderArg !== undefined) {
      if (!folderArg) {
        folderId = null;
      } else {
        const owns = getDb().prepare('SELECT id FROM folders WHERE id = ? AND user_id = ?').get(String(folderArg), userId);
        if (owns) folderId = String(folderArg);
      }
    }

    const nextRun = enabled && schedule.toLowerCase() !== 'manual' ? computeNextRun(schedule) : '';
    const webhookToken = existing.webhook_token || generateWebhookToken();
    getDb()
      .prepare(
        `UPDATE automations
         SET name = ?, prompt = ?, provider_id = ?, integration = ?, integration_config_json = ?, pipeline_json = ?, webhook_token = ?, folder_id = ?, enabled = ?, schedule = ?, next_run_at = ?, updated_at = ?
         WHERE id = ? AND user_id = ?`
      )
      .run(
        name.slice(0, 120),
        prompt.slice(0, 4000),
        providerId,
        integration,
        integrationConfigJson,
        pipelineJson,
        webhookToken,
        folderId,
        enabled,
        schedule.slice(0, 80),
        nextRun,
        nowIso(),
        existing.id,
        userId
      );
    const automation = getDb().prepare('SELECT * FROM automations WHERE id = ?').get(existing.id);
    broadcastToUser(userId, { type: 'automation:upsert', automation }, { excludeClientId: getSyncClientId(req) });
    res.json({ automation });
  });

  app.post('/api/automations/:id/run', requireAuth, async (req: AuthedRequest, res) => {
    const existing = getDb()
      .prepare('SELECT * FROM automations WHERE id = ? AND user_id = ?')
      .get(String(req.params.id), req.user!.id) as unknown as AutomationRow | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Automation not found.' });
      return;
    }
    const inboundPayload = req.body && typeof req.body === 'object' ? req.body.payload : undefined;
    const updated = await executeAutomation(existing, {
      triggerType: inboundPayload !== undefined ? 'webhook' : 'manual',
      inboundPayload,
    });
    if (updated.last_status === 'error') {
      res.status(400).json({ error: updated.last_error || 'Automation failed.', automation: updated });
      return;
    }
    res.json({ automation: updated });
  });

  app.post('/api/automations/:id/webhook-token', requireAuth, (req: AuthedRequest, res) => {
    const existing = getDb()
      .prepare('SELECT * FROM automations WHERE id = ? AND user_id = ?')
      .get(String(req.params.id), req.user!.id) as unknown as AutomationRow | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Automation not found.' });
      return;
    }
    const nextToken = generateWebhookToken();
    getDb()
      .prepare('UPDATE automations SET webhook_token = ?, updated_at = ? WHERE id = ? AND user_id = ?')
      .run(nextToken, nowIso(), existing.id, req.user!.id);
    const automation = getDb().prepare('SELECT * FROM automations WHERE id = ?').get(existing.id);
    logAudit(req.user!.id, 'info', 'Webhook secret rotated', existing.name);
    broadcastToUser(req.user!.id, { type: 'automation:upsert', automation }, { excludeClientId: getSyncClientId(req) });
    res.json({ automation, webhook_token: nextToken });
  });

  app.get('/api/automations/:id/runs', requireAuth, (req: AuthedRequest, res) => {
    const existing = getDb()
      .prepare('SELECT id FROM automations WHERE id = ? AND user_id = ?')
      .get(String(req.params.id), req.user!.id);
    if (!existing) {
      res.status(404).json({ error: 'Automation not found.' });
      return;
    }
    const runs = getDb()
      .prepare(
        `SELECT id, automation_id, trigger_type, source_summary, output_text, dispatch_target, dispatch_status, latency_ms, error, created_at
         FROM automation_runs
         WHERE automation_id = ? AND user_id = ?
         ORDER BY created_at DESC
         LIMIT 25`
      )
      .all(String(req.params.id), req.user!.id);
    res.json({ runs });
  });

  // Public event-driven webhook trigger endpoint authenticated by per-pipeline secret token
  app.post('/api/webhooks/automations/:id', async (req, res) => {
    const autoId = String(req.params.id || '').trim();
    if (!autoId) {
      res.status(400).json({ error: 'Missing automation ID.' });
      return;
    }
    const existing = getDb()
      .prepare('SELECT * FROM automations WHERE id = ?')
      .get(autoId) as unknown as AutomationRow | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Pipeline not found.' });
      return;
    }
    const headerSecret =
      typeof req.headers['x-webhook-secret'] === 'string' ? req.headers['x-webhook-secret'].trim() : '';
    const authHeader =
      typeof req.headers.authorization === 'string' && req.headers.authorization.startsWith('Bearer ')
        ? req.headers.authorization.slice(7).trim()
        : '';
    const queryToken = typeof req.query.token === 'string' ? req.query.token.trim() : '';
    const supplied = headerSecret || authHeader || queryToken;
    if (!supplied) {
      res.status(401).json({ error: 'Missing webhook secret token (x-webhook-secret or Bearer).' });
      return;
    }
    if (!verifyWebhookToken(supplied, String(existing.webhook_token || ''))) {
      res.status(403).json({ error: 'Invalid webhook secret token.' });
      return;
    }
    if (!existing.enabled) {
      res.status(409).json({ error: 'Pipeline is currently paused.' });
      return;
    }

    const updated = await executeAutomation(existing, {
      triggerType: 'webhook',
      inboundPayload: req.body,
    });

    if (updated.last_status === 'error') {
      res.status(502).json({
        ok: false,
        automationId: updated.id,
        status: 'error',
        error: updated.last_error || 'Pipeline execution failed.',
      });
      return;
    }

    res.json({
      ok: true,
      automationId: updated.id,
      status: updated.last_status,
      executedAt: updated.last_run_at,
      output: updated.last_output,
    });
  });

  app.delete('/api/automations/:id', requireAuth, (req: AuthedRequest, res) => {
    const autoId = String(req.params.id);
    const result = getDb()
      .prepare('DELETE FROM automations WHERE id = ? AND user_id = ?')
      .run(autoId, req.user!.id);
    if (!result.changes) {
      res.status(404).json({ error: 'Automation not found.' });
      return;
    }
    broadcastToUser(req.user!.id, { type: 'automation:delete', id: autoId }, { excludeClientId: getSyncClientId(req) });
    res.json({ ok: true });
  });

  /* ---------------- PLUGGABLE CONNECTORS & WORKFLOW ENGINE ---------------- */
  function readRuntimeGoogleAccessToken(req: express.Request): string {
    const hdr = req.headers['x-google-access-token'];
    if (typeof hdr === 'string' && hdr.trim()) return hdr.trim();
    return '';
  }

  function serializeWorkflowRow(row: WorkflowRow) {
    return {
      id: row.id,
      name: row.name,
      description: row.description,
      language: row.language === 'bn' ? 'bn' : 'en',
      enabled: row.enabled,
      definition: normalizeWorkflowDefinition(safeJsonParse(row.definition_json, {})),
      webhook_secret: row.webhook_secret,
      next_run_at: row.next_run_at,
      last_run_at: row.last_run_at,
      last_status: row.last_status,
      last_error: row.last_error,
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  }

  function serializeWorkflowRunRow(row: WorkflowRunRow) {
    return {
      ...row,
      pending_approval: row.pending_approval_json ? safeJsonParse(row.pending_approval_json, null) : null,
    };
  }

  app.get('/api/connectors', requireAuth, (req: AuthedRequest, res) => {
    const descriptors = listConnectorDescriptors();
    const connections = listUserConnectorConnections(req.user!.id);
    const connMap = new Map(connections.map((c) => [c.connector_id, c]));
    const workspaceFallback = connMap.get('google_workspace') || null;
    const connectors = descriptors.map((desc) => ({
      ...desc,
      connection:
        connMap.get(desc.id) ||
        (desc.authType === 'google_oauth' ? workspaceFallback : null),
    }));
    res.json({ connectors });
  });

  app.post('/api/connectors/:connectorId/connect', requireAuth, async (req: AuthedRequest, res) => {
    const connectorId = String(req.params.connectorId || '').trim();
    const isGoogleBundle = connectorId === 'google_workspace';
    const descriptor = getConnector(connectorId);
    if (!descriptor && !isGoogleBundle) {
      res.status(404).json({ error: `Connector "${connectorId}" not found.` });
      return;
    }

    const rawCreds =
      req.body?.credentials && typeof req.body.credentials === 'object'
        ? (req.body.credentials as Record<string, unknown>)
        : {};
    const creds: ConnectorCredentials = {};
    if (typeof rawCreds.accessToken === 'string' && rawCreds.accessToken.trim()) {
      creds.accessToken = rawCreds.accessToken.trim();
    }
    if (typeof rawCreds.refreshToken === 'string' && rawCreds.refreshToken.trim()) {
      creds.refreshToken = rawCreds.refreshToken.trim();
    }
    if (typeof rawCreds.tokenUrl === 'string' && rawCreds.tokenUrl.trim()) {
      try {
        creds.tokenUrl = await validateProviderUrl(rawCreds.tokenUrl.trim(), false);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid tokenUrl.' });
        return;
      }
    }
    if (typeof rawCreds.clientId === 'string' && rawCreds.clientId.trim()) {
      creds.clientId = rawCreds.clientId.trim();
    }
    if (typeof rawCreds.clientSecret === 'string' && rawCreds.clientSecret.trim()) {
      creds.clientSecret = rawCreds.clientSecret.trim();
    }
    if (typeof rawCreds.apiKey === 'string' && rawCreds.apiKey.trim()) {
      creds.apiKey = rawCreds.apiKey.trim();
    }
    if (typeof rawCreds.botToken === 'string' && rawCreds.botToken.trim()) {
      creds.botToken = rawCreds.botToken.trim();
    }
    if (typeof rawCreds.phoneNumberId === 'string' && rawCreds.phoneNumberId.trim()) {
      creds.phoneNumberId = rawCreds.phoneNumberId.trim();
    }
    if (typeof rawCreds.webhookUrl === 'string' && rawCreds.webhookUrl.trim()) {
      try {
        creds.webhookUrl = await validateProviderUrl(rawCreds.webhookUrl.trim(), false);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid webhookUrl.' });
        return;
      }
    }

    const saved = saveConnectorConnection(req.user!.id, {
      connectorId,
      authType: isGoogleBundle ? 'google_oauth' : descriptor!.authType,
      accountLabel: typeof req.body?.accountLabel === 'string' ? req.body.accountLabel : undefined,
      accountEmail: typeof req.body?.accountEmail === 'string' ? req.body.accountEmail : undefined,
      scopes: Array.isArray(req.body?.scopes) ? req.body.scopes.map(String) : descriptor?.requiredScopes,
      expiresAt: typeof req.body?.expiresAt === 'string' ? req.body.expiresAt : undefined,
      credentials: creds,
    });
    logAudit(req.user!.id, 'info', 'Connector connected', `${connectorId} (${saved.account_label})`);
    res.json({ connection: saved });
  });

  app.delete('/api/connectors/:connectorId/disconnect', requireAuth, (req: AuthedRequest, res) => {
    const connectorId = String(req.params.connectorId || '').trim();
    const removed = deleteConnectorConnection(req.user!.id, connectorId);
    if (connectorId === 'google_workspace') {
      deleteConnectorConnection(req.user!.id, 'google_sheets');
      deleteConnectorConnection(req.user!.id, 'google_drive');
    }
    logAudit(req.user!.id, 'info', 'Connector disconnected', connectorId);
    res.json({ ok: removed });
  });

  app.post('/api/connectors/:connectorId/actions/:actionId', requireAuth, async (req: AuthedRequest, res) => {
    const connectorId = String(req.params.connectorId || '').trim();
    const actionId = String(req.params.actionId || '').trim();
    const connector = getConnector(connectorId);
    if (!connector) {
      res.status(404).json({ error: `Connector "${connectorId}" not found.` });
      return;
    }
    const actionDef = connector.actions.find((a) => a.id === actionId);
    if (!actionDef) {
      res.status(404).json({ error: `Action "${actionId}" not found on connector "${connectorId}".` });
      return;
    }
    try {
      const runtimeToken = readRuntimeGoogleAccessToken(req);
      const creds = await getValidConnectorCredentials(req.user!.id, connectorId, {
        runtimeGoogleAccessToken: runtimeToken,
      });
      const result = await connector.executeAction(
        actionId,
        req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {},
        {
          userId: req.user!.id,
          workflowId: 'direct',
          runId: uid('act'),
          language: ensureUserSettings(req.user!.id).language === 'bn' ? 'bn' : 'en',
          credentials: creds,
          runtimeGoogleAccessToken: runtimeToken,
        }
      );
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Connector action failed.' });
    }
  });

  app.get('/api/workflows/template/order-assistant', requireAuth, (req: AuthedRequest, res) => {
    const lang = req.query.lang === 'bn' || ensureUserSettings(req.user!.id).language === 'bn' ? 'bn' : 'en';
    const template = buildOrderAssistantWorkflowTemplate({
      catalogSheetId: typeof req.query.catalogSheetId === 'string' ? req.query.catalogSheetId : undefined,
      ordersSheetId: typeof req.query.ordersSheetId === 'string' ? req.query.ordersSheetId : undefined,
      language: lang,
    });
    res.json({ template });
  });

  app.get('/api/workflows', requireAuth, (req: AuthedRequest, res) => {
    const rows = getDb()
      .prepare('SELECT * FROM workflows WHERE user_id = ? ORDER BY updated_at DESC')
      .all(req.user!.id) as unknown as WorkflowRow[];
    const pendingRows = getDb()
      .prepare(
        `SELECT r.*, w.name as workflow_name
         FROM workflow_runs r
         JOIN workflows w ON w.id = r.workflow_id
         WHERE r.user_id = ? AND r.status = 'waiting_approval'
         ORDER BY r.created_at DESC LIMIT 20`
      )
      .all(req.user!.id) as unknown as Array<WorkflowRunRow & { workflow_name: string }>;

    res.json({
      workflows: rows.map(serializeWorkflowRow),
      pendingApprovals: pendingRows.map((r) => serializeWorkflowRunRow(r)),
    });
  });

  app.post('/api/workflows', requireAuth, (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const name = String(req.body?.name || '').trim().slice(0, 120);
    if (!name) {
      res.status(400).json({ error: 'Workflow name is required.' });
      return;
    }
    const description = String(req.body?.description || '').trim().slice(0, 600);
    const language = req.body?.language === 'bn' ? 'bn' : 'en';
    const enabled = req.body?.enabled !== false ? 1 : 0;
    const def = normalizeWorkflowDefinition(req.body?.definition || {});
    if (
      def.trigger.connectorId === 'core' &&
      def.trigger.triggerId === 'schedule' &&
      !computeWorkflowNextRun(def)
    ) {
      res.status(400).json({ error: 'Invalid schedule expression in schedule trigger.' });
      return;
    }
    const id = uid('wfl');
    const now = nowIso();
    const webhookSecret = generateWorkflowWebhookSecret();
    const nextRun = enabled ? computeWorkflowNextRun(def) : '';
    getDb()
      .prepare(
        `INSERT INTO workflows (
           id, user_id, name, description, language, enabled, definition_json, webhook_secret,
           trigger_cursor, next_run_at, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?)`
      )
      .run(id, userId, name, description, language, enabled, JSON.stringify(def), webhookSecret, nextRun, now, now);

    const row = getDb().prepare('SELECT * FROM workflows WHERE id = ?').get(id) as unknown as WorkflowRow;
    const serialized = serializeWorkflowRow(row);
    logAudit(userId, 'info', 'Workflow created', name);
    broadcastToUser(userId, { type: 'workflow:upsert', workflow: serialized }, { excludeClientId: getSyncClientId(req) });
    res.status(201).json({ workflow: serialized });
  });

  app.post('/api/workflows/import', requireAuth, (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const raw = req.body?.workflow && typeof req.body.workflow === 'object' ? req.body.workflow : req.body;
    const name = String(raw?.name || 'Imported Workflow').trim().slice(0, 120);
    const description = String(raw?.description || '').trim().slice(0, 600);
    const language = raw?.language === 'bn' ? 'bn' : 'en';
    const def = normalizeWorkflowDefinition(raw?.definition || raw);
    const id = uid('wfl');
    const now = nowIso();
    const webhookSecret = generateWorkflowWebhookSecret();
    const nextRun = computeWorkflowNextRun(def);
    getDb()
      .prepare(
        `INSERT INTO workflows (
           id, user_id, name, description, language, enabled, definition_json, webhook_secret,
           trigger_cursor, next_run_at, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, 1, ?, ?, '', ?, ?, ?)`
      )
      .run(id, userId, name, description, language, JSON.stringify(def), webhookSecret, nextRun, now, now);
    const row = getDb().prepare('SELECT * FROM workflows WHERE id = ?').get(id) as unknown as WorkflowRow;
    const serialized = serializeWorkflowRow(row);
    logAudit(userId, 'info', 'Workflow imported', name);
    res.status(201).json({ workflow: serialized });
  });

  app.get('/api/workflows/:id/export', requireAuth, (req: AuthedRequest, res) => {
    const row = getDb()
      .prepare('SELECT * FROM workflows WHERE id = ? AND user_id = ?')
      .get(String(req.params.id), req.user!.id) as unknown as WorkflowRow | undefined;
    if (!row) {
      res.status(404).json({ error: 'Workflow not found.' });
      return;
    }
    const serialized = serializeWorkflowRow(row);
    res.json({
      exportedAt: nowIso(),
      workflow: {
        name: serialized.name,
        description: serialized.description,
        language: serialized.language,
        definition: serialized.definition,
      },
    });
  });

  app.patch('/api/workflows/:id', requireAuth, (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const existing = getDb()
      .prepare('SELECT * FROM workflows WHERE id = ? AND user_id = ?')
      .get(String(req.params.id), userId) as unknown as WorkflowRow | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Workflow not found.' });
      return;
    }
    const name = req.body?.name !== undefined ? String(req.body.name).trim().slice(0, 120) : existing.name;
    if (!name) {
      res.status(400).json({ error: 'Workflow name cannot be empty.' });
      return;
    }
    const description =
      req.body?.description !== undefined ? String(req.body.description).trim().slice(0, 600) : existing.description;
    const language =
      req.body?.language === 'bn' || req.body?.language === 'en' ? req.body.language : existing.language;
    const enabled = req.body?.enabled !== undefined ? (req.body.enabled ? 1 : 0) : existing.enabled;
    const def =
      req.body?.definition !== undefined
        ? normalizeWorkflowDefinition(req.body.definition)
        : normalizeWorkflowDefinition(safeJsonParse(existing.definition_json, {}));
    if (
      enabled &&
      def.trigger.connectorId === 'core' &&
      def.trigger.triggerId === 'schedule' &&
      !computeWorkflowNextRun(def)
    ) {
      res.status(400).json({ error: 'Invalid schedule expression in schedule trigger.' });
      return;
    }
    const nextRun = enabled ? computeWorkflowNextRun(def) : '';
    getDb()
      .prepare(
        `UPDATE workflows
         SET name = ?, description = ?, language = ?, enabled = ?, definition_json = ?, next_run_at = ?, updated_at = ?
         WHERE id = ? AND user_id = ?`
      )
      .run(name, description, language, enabled, JSON.stringify(def), nextRun, nowIso(), existing.id, userId);

    const row = getDb().prepare('SELECT * FROM workflows WHERE id = ?').get(existing.id) as unknown as WorkflowRow;
    const serialized = serializeWorkflowRow(row);
    broadcastToUser(userId, { type: 'workflow:upsert', workflow: serialized }, { excludeClientId: getSyncClientId(req) });
    res.json({ workflow: serialized });
  });

  app.post('/api/workflows/:id/webhook-secret', requireAuth, (req: AuthedRequest, res) => {
    const existing = getDb()
      .prepare('SELECT * FROM workflows WHERE id = ? AND user_id = ?')
      .get(String(req.params.id), req.user!.id) as unknown as WorkflowRow | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Workflow not found.' });
      return;
    }
    const nextSecret = generateWorkflowWebhookSecret();
    getDb()
      .prepare('UPDATE workflows SET webhook_secret = ?, updated_at = ? WHERE id = ? AND user_id = ?')
      .run(nextSecret, nowIso(), existing.id, req.user!.id);
    const row = getDb().prepare('SELECT * FROM workflows WHERE id = ?').get(existing.id) as unknown as WorkflowRow;
    res.json({ workflow: serializeWorkflowRow(row), webhook_secret: nextSecret });
  });

  app.delete('/api/workflows/:id', requireAuth, (req: AuthedRequest, res) => {
    const wfId = String(req.params.id);
    const result = getDb()
      .prepare('DELETE FROM workflows WHERE id = ? AND user_id = ?')
      .run(wfId, req.user!.id);
    if (!result.changes) {
      res.status(404).json({ error: 'Workflow not found.' });
      return;
    }
    broadcastToUser(req.user!.id, { type: 'workflow:delete', id: wfId }, { excludeClientId: getSyncClientId(req) });
    res.json({ ok: true });
  });

  app.post('/api/workflows/:id/run', requireAuth, async (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const wfId = String(req.params.id);
    try {
      const enqueued = enqueueWorkflowRun(userId, wfId, {
        triggerType: req.body?.triggerType || (req.body?.payload ? 'test' : 'manual'),
        payload: req.body?.payload,
        idempotencyKey: typeof req.body?.idempotencyKey === 'string' ? req.body.idempotencyKey : undefined,
      });

      if (req.body?.async === true || enqueued.deduplicated) {
        const steps = getDb()
          .prepare('SELECT * FROM workflow_step_logs WHERE run_id = ? ORDER BY step_index ASC')
          .all(enqueued.run.id);
        res.status(enqueued.deduplicated ? 200 : 202).json({
          deduplicated: enqueued.deduplicated,
          run: serializeWorkflowRunRow(enqueued.run),
          steps,
        });
        return;
      }

      const processed = await processWorkflowRun(enqueued.run.id, {
        runtimeGoogleAccessToken: readRuntimeGoogleAccessToken(req),
      });
      res.json({
        deduplicated: false,
        retryScheduled: processed.retryScheduled,
        run: serializeWorkflowRunRow(processed.run),
        steps: processed.steps,
      });
    } catch (err) {
      if (err instanceof EnqueueError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      res.status(500).json({ error: err instanceof Error ? err.message : 'Workflow run failed.' });
    }
  });

  app.get('/api/workflows/:id/runs', requireAuth, (req: AuthedRequest, res) => {
    const wf = getDb()
      .prepare('SELECT id FROM workflows WHERE id = ? AND user_id = ?')
      .get(String(req.params.id), req.user!.id);
    if (!wf) {
      res.status(404).json({ error: 'Workflow not found.' });
      return;
    }
    const runs = getDb()
      .prepare('SELECT * FROM workflow_runs WHERE workflow_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT 30')
      .all(String(req.params.id), req.user!.id) as unknown as WorkflowRunRow[];
    res.json({ runs: runs.map(serializeWorkflowRunRow) });
  });

  app.get('/api/workflow-runs/:runId/logs', requireAuth, (req: AuthedRequest, res) => {
    const run = getDb()
      .prepare('SELECT * FROM workflow_runs WHERE id = ? AND user_id = ?')
      .get(String(req.params.runId), req.user!.id) as unknown as WorkflowRunRow | undefined;
    if (!run) {
      res.status(404).json({ error: 'Workflow run not found.' });
      return;
    }
    const steps = getDb()
      .prepare('SELECT * FROM workflow_step_logs WHERE run_id = ? AND user_id = ? ORDER BY step_index ASC, started_at ASC')
      .all(run.id, req.user!.id);
    res.json({ run: serializeWorkflowRunRow(run), steps });
  });

  app.get('/api/workflow-approvals', requireAuth, (req: AuthedRequest, res) => {
    const pendingRows = getDb()
      .prepare(
        `SELECT r.*, w.name as workflow_name
         FROM workflow_runs r
         JOIN workflows w ON w.id = r.workflow_id
         WHERE r.user_id = ? AND r.status = 'waiting_approval'
         ORDER BY r.created_at DESC LIMIT 30`
      )
      .all(req.user!.id) as unknown as Array<WorkflowRunRow & { workflow_name: string }>;
    res.json({ approvals: pendingRows.map((r) => serializeWorkflowRunRow(r)) });
  });

  app.post('/api/workflow-runs/:runId/approve', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const processed = await approveWorkflowRun(req.user!.id, String(req.params.runId), {
        runtimeGoogleAccessToken: readRuntimeGoogleAccessToken(req),
      });
      res.json({
        retryScheduled: processed.retryScheduled,
        run: serializeWorkflowRunRow(processed.run),
        steps: processed.steps,
      });
    } catch (err) {
      if (err instanceof EnqueueError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      res.status(500).json({ error: err instanceof Error ? err.message : 'Approval failed.' });
    }
  });

  app.post('/api/workflow-runs/:runId/reject', requireAuth, (req: AuthedRequest, res) => {
    try {
      const reason = typeof req.body?.reason === 'string' && req.body.reason.trim() ? req.body.reason.trim() : 'Rejected by user';
      const run = rejectWorkflowRun(req.user!.id, String(req.params.runId), reason);
      res.json({ run: serializeWorkflowRunRow(run) });
    } catch (err) {
      if (err instanceof EnqueueError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      res.status(500).json({ error: err instanceof Error ? err.message : 'Rejection failed.' });
    }
  });

  // Public generic workflow webhook ingress (HMAC/secret authenticated, dedupe + rate limited)
  app.post('/api/webhooks/workflows/:id', async (req, res) => {
    const wfId = String(req.params.id || '').trim();
    const existing = getDb()
      .prepare('SELECT * FROM workflows WHERE id = ?')
      .get(wfId) as unknown as WorkflowRow | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Workflow not found.' });
      return;
    }
    const headerSecret =
      typeof req.headers['x-webhook-secret'] === 'string' ? req.headers['x-webhook-secret'].trim() : '';
    const authHeader =
      typeof req.headers.authorization === 'string' && req.headers.authorization.startsWith('Bearer ')
        ? req.headers.authorization.slice(7).trim()
        : '';
    const queryToken = typeof req.query.token === 'string' ? req.query.token.trim() : '';
    const supplied = headerSecret || authHeader || queryToken;
    if (!supplied) {
      res.status(401).json({ error: 'Missing webhook secret token.' });
      return;
    }
    if (!verifyWebhookToken(supplied, String(existing.webhook_secret || ''))) {
      res.status(403).json({ error: 'Invalid webhook secret token.' });
      return;
    }
    if (!existing.enabled) {
      res.status(409).json({ error: 'Workflow is currently disabled.' });
      return;
    }
    const idemHeader =
      typeof req.headers['x-idempotency-key'] === 'string' ? req.headers['x-idempotency-key'].trim() : undefined;
    try {
      const enqueued = enqueueWorkflowRun(existing.user_id, existing.id, {
        triggerType: 'webhook',
        payload: req.body,
        idempotencyKey: idemHeader,
      });
      if (enqueued.deduplicated || req.query.async === '1') {
        res.status(enqueued.deduplicated ? 200 : 202).json({
          ok: true,
          deduplicated: enqueued.deduplicated,
          queued: !enqueued.deduplicated,
          runId: enqueued.run.id,
          status: enqueued.run.status,
        });
        return;
      }
      const processed = await processWorkflowRun(enqueued.run.id);
      res.json({
        ok: processed.run.status !== 'failed',
        deduplicated: false,
        retryScheduled: processed.retryScheduled,
        runId: processed.run.id,
        status: processed.run.status,
        output: safeJsonParse(processed.run.final_output_json, {}),
        error: processed.run.error || undefined,
      });
    } catch (err) {
      if (err instanceof EnqueueError) {
        res.status(err.statusCode).json({ ok: false, error: err.message, code: err.code });
        return;
      }
      res.status(502).json({ ok: false, error: err instanceof Error ? err.message : 'Workflow webhook failed.' });
    }
  });

  /* ---------------- PERSISTENT VECTOR MEMORIES ---------------- */
  app.get('/api/memories', requireAuth, (req: AuthedRequest, res) => {
    const folderId = typeof req.query.folderId === 'string' && req.query.folderId.trim() ? req.query.folderId.trim() : null;
    const memories = folderId
      ? getDb()
          .prepare('SELECT id, user_id, content, category, pinned, folder_id, source, created_at, updated_at FROM memories WHERE user_id = ? AND folder_id = ? ORDER BY pinned DESC, updated_at DESC')
          .all(req.user!.id, folderId)
      : getDb()
          .prepare('SELECT id, user_id, content, category, pinned, folder_id, source, created_at, updated_at FROM memories WHERE user_id = ? ORDER BY pinned DESC, updated_at DESC')
          .all(req.user!.id);
    res.json({ memories });
  });

  app.post('/api/memories/search', requireAuth, (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const query = String(req.body?.query || '').trim();
    const folderId = typeof req.body?.folderId === 'string' && req.body.folderId.trim() ? req.body.folderId.trim() : null;
    const limit = Math.min(25, Math.max(1, Number(req.body?.limit || 10)));
    if (!query) {
      const memories = getDb()
        .prepare('SELECT id, user_id, content, category, pinned, folder_id, source, created_at, updated_at FROM memories WHERE user_id = ? ORDER BY pinned DESC, updated_at DESC LIMIT ?')
        .all(userId, limit);
      res.json({ results: memories });
      return;
    }
    const results = searchRelevantMemories(userId, query, { folderId, limit });
    res.json({ results });
  });

  app.post('/api/memories', requireAuth, (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const content = String(req.body?.content || '').trim();
    const category = String(req.body?.category || 'general').trim().slice(0, 40);
    const pinned = Boolean(req.body?.pinned);
    const folderArg = req.body?.folderId ?? req.body?.folder_id;
    let folderId: string | null = null;
    if (typeof folderArg === 'string' && folderArg.trim()) {
      const owns = getDb().prepare('SELECT id FROM folders WHERE id = ? AND user_id = ?').get(folderArg.trim(), userId);
      if (owns) folderId = folderArg.trim();
    }
    if (!content) {
      res.status(400).json({ error: 'Memory content is required.' });
      return;
    }
    try {
      const memory = saveVectorMemory(userId, content, { category, pinned, folderId, source: 'manual' });
      broadcastToUser(userId, { type: 'memory:upsert', memory }, { excludeClientId: getSyncClientId(req) });
      res.status(201).json({ memory });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to save memory.' });
    }
  });

  app.patch('/api/memories/:id', requireAuth, (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const existing = getDb()
      .prepare('SELECT * FROM memories WHERE id = ? AND user_id = ?')
      .get(String(req.params.id), userId) as
      | { id: string; content: string; category: string; pinned: number; folder_id: string | null; embedding_json: string }
      | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Memory not found.' });
      return;
    }
    const content = req.body?.content !== undefined ? String(req.body.content).trim() : existing.content;
    const category = req.body?.category !== undefined ? String(req.body.category).trim() : existing.category;
    const pinned = req.body?.pinned !== undefined ? (req.body.pinned ? 1 : 0) : existing.pinned;
    let folderId = existing.folder_id ?? null;
    const folderArg = req.body?.folderId !== undefined ? req.body.folderId : req.body?.folder_id;
    if (folderArg !== undefined) {
      if (!folderArg) {
        folderId = null;
      } else {
        const owns = getDb().prepare('SELECT id FROM folders WHERE id = ? AND user_id = ?').get(String(folderArg), userId);
        if (owns) folderId = String(folderArg);
      }
    }
    if (!content) {
      res.status(400).json({ error: 'Memory content cannot be empty.' });
      return;
    }
    if (req.body?.content !== undefined) {
      const secretKind = containsSensitiveSecret(content);
      if (secretKind) {
        res.status(400).json({ error: `Refused to save sensitive ${secretKind} in memory.` });
        return;
      }
    }
    const embeddingJson =
      req.body?.content !== undefined ? JSON.stringify(computeLocalEmbedding(content)) : existing.embedding_json;
    getDb()
      .prepare('UPDATE memories SET content = ?, category = ?, pinned = ?, folder_id = ?, embedding_json = ?, updated_at = ? WHERE id = ? AND user_id = ?')
      .run(content.slice(0, 1200), category.slice(0, 40), pinned, folderId, embeddingJson, nowIso(), existing.id, userId);
    const memory = getDb()
      .prepare('SELECT id, user_id, content, category, pinned, folder_id, source, created_at, updated_at FROM memories WHERE id = ?')
      .get(existing.id);
    broadcastToUser(userId, { type: 'memory:upsert', memory }, { excludeClientId: getSyncClientId(req) });
    res.json({ memory });
  });

  app.delete('/api/memories/:id', requireAuth, (req: AuthedRequest, res) => {
    const memId = String(req.params.id);
    const result = getDb()
      .prepare('DELETE FROM memories WHERE id = ? AND user_id = ?')
      .run(memId, req.user!.id);
    if (!result.changes) {
      res.status(404).json({ error: 'Memory not found.' });
      return;
    }
    broadcastToUser(req.user!.id, { type: 'memory:delete', id: memId }, { excludeClientId: getSyncClientId(req) });
    res.json({ ok: true });
  });

  app.post('/api/memories/wipe', requireAuth, (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    getDb().prepare('DELETE FROM memories WHERE user_id = ?').run(userId);
    logAudit(userId, 'warn', 'All memories wiped', '');
    broadcastToUser(userId, { type: 'memories:wiped' }, { excludeClientId: getSyncClientId(req) });
    res.json({ ok: true });
  });

  /* ---------------- PUSH NOTIFICATIONS & PREFERENCES ---------------- */
  app.get('/api/notifications', requireAuth, (req: AuthedRequest, res) => {
    const limit = Math.min(100, Math.max(1, Number(req.query.limit || 50)));
    res.json(listUserNotifications(req.user!.id, limit));
  });

  app.get('/api/notifications/preferences', requireAuth, (req: AuthedRequest, res) => {
    res.json({ preferences: getNotificationPreferences(req.user!.id) });
  });

  app.put('/api/notifications/preferences', requireAuth, (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const preferences = updateNotificationPreferences(userId, req.body || {});
    broadcastToUser(
      userId,
      { type: 'notification_prefs:updated', preferences },
      { excludeClientId: getSyncClientId(req) }
    );
    res.json({ preferences });
  });

  app.get('/api/notifications/vapid-public-key', requireAuth, (_req: AuthedRequest, res) => {
    res.json({ publicKey: getPublicVapidKey() });
  });

  app.get('/api/notifications/subscriptions', requireAuth, (req: AuthedRequest, res) => {
    res.json({ subscriptions: listPushSubscriptions(req.user!.id) });
  });

  app.post('/api/notifications/subscribe', requireAuth, (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const sub = req.body?.subscription ?? req.body;
    const endpoint = typeof sub?.endpoint === 'string' ? sub.endpoint.trim() : '';
    const p256dh = typeof sub?.keys?.p256dh === 'string' ? sub.keys.p256dh.trim() : '';
    const auth = typeof sub?.keys?.auth === 'string' ? sub.keys.auth.trim() : '';
    if (!endpoint || !p256dh || !auth) {
      res.status(400).json({ error: 'Valid PushSubscription with endpoint and keys is required.' });
      return;
    }
    try {
      const parsedUrl = new URL(endpoint);
      if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
        res.status(400).json({ error: 'Invalid push subscription endpoint protocol.' });
        return;
      }
    } catch {
      res.status(400).json({ error: 'Invalid push subscription endpoint URL.' });
      return;
    }
    const ua = String(req.headers['user-agent'] || '');
    const label = typeof req.body?.deviceLabel === 'string' && req.body.deviceLabel.trim()
      ? req.body.deviceLabel.trim()
      : parseDeviceLabel(ua);
    const saved = savePushSubscription(userId, { endpoint, keys: { p256dh, auth } }, ua, label);
    logAudit(userId, 'info', 'Push notifications enabled', saved.device_label);
    res.status(201).json({ subscription: saved, subscriptions: listPushSubscriptions(userId) });
  });

  app.delete('/api/notifications/subscribe', requireAuth, (req: AuthedRequest, res) => {
    const endpoint = typeof req.body?.endpoint === 'string' ? req.body.endpoint.trim() : undefined;
    const removed = removePushSubscription(req.user!.id, endpoint);
    res.json({ ok: true, removed, subscriptions: listPushSubscriptions(req.user!.id) });
  });

  app.post('/api/notifications/test', requireAuth, async (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const category = typeof req.body?.category === 'string' ? req.body.category : 'automations';
    const allowedCat = ['automations', 'agent_approvals', 'agent_runs', 'chat_replies', 'security_auth', 'realtime_sync'].includes(category)
      ? (category as 'automations' | 'agent_approvals' | 'agent_runs' | 'chat_replies' | 'security_auth' | 'realtime_sync')
      : 'automations';
    const result = await dispatchUserNotification(userId, {
      category: allowedCat,
      title: String(req.body?.title || 'Beru AI Test Notification').slice(0, 120),
      body: String(req.body?.body || 'Real-time sync and customizable push delivery are working across your signed-in devices.').slice(0, 300),
      url: '/?view=settings',
      priority: 'normal',
      ignoreQuietHours: true,
      forceRecord: true,
    });
    res.json(result);
  });

  app.patch('/api/notifications/:id/read', requireAuth, (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const notifId = String(req.params.id);
    const ok = markNotificationRead(userId, notifId);
    if (!ok) {
      res.status(404).json({ error: 'Notification not found.' });
      return;
    }
    broadcastToUser(
      userId,
      { type: 'notification:read', id: notifId },
      { excludeClientId: getSyncClientId(req) }
    );
    res.json({ ok: true });
  });

  app.post('/api/notifications/read-all', requireAuth, (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    markAllNotificationsRead(userId);
    broadcastToUser(
      userId,
      { type: 'notifications:read_all' },
      { excludeClientId: getSyncClientId(req) }
    );
    res.json({ ok: true });
  });

  app.delete('/api/notifications', requireAuth, (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    clearUserNotifications(userId);
    broadcastToUser(
      userId,
      { type: 'notifications:cleared' },
      { excludeClientId: getSyncClientId(req) }
    );
    res.json({ ok: true });
  });

  /* ---------------- STATS, SYNC TELEMETRY, AUDIT, EXPORT ---------------- */
  app.get('/api/stats', requireAuth, (req: AuthedRequest, res) => {
    res.json({ stats: getUserStats(req.user!.id) });
  });

  app.get('/api/sync/telemetry', requireAuth, (req: AuthedRequest, res) => {
    res.json({ telemetry: getSyncTelemetry24h(req.user!.id) });
  });

  app.post('/api/sync/telemetry', requireAuth, (req: AuthedRequest, res) => {
    const rawStatus = String(req.body?.status || 'connected').trim();
    if (!['connected', 'reconnecting', 'offline', 'probe'].includes(rawStatus)) {
      res.status(400).json({ error: 'Invalid sync status.' });
      return;
    }
    const rawLatency = req.body?.latencyMs;
    let latencyMs: number | null = null;
    if (rawLatency !== null && rawLatency !== undefined) {
      if (typeof rawLatency !== 'number' || !Number.isFinite(rawLatency) || rawLatency < 0 || rawLatency > 60_000) {
        res.status(400).json({ error: 'latencyMs must be a finite number between 0 and 60000.' });
        return;
      }
      latencyMs = Math.round(rawLatency);
    }
    const clientId = String(req.body?.clientId || getSyncClientId(req) || '').trim().slice(0, 80);
    const sample = recordSyncTelemetry(req.user!.id, {
      clientId,
      latencyMs,
      status: rawStatus as 'connected' | 'reconnecting' | 'offline' | 'probe',
    });
    if (!sample) {
      res.status(500).json({ error: 'Failed to record sync telemetry.' });
      return;
    }
    res.status(201).json({ sample });
  });

  app.get('/api/audit', requireAuth, (req: AuthedRequest, res) => {
    const limit = Math.min(200, Math.max(10, Number(req.query.limit) || 80));
    const auditLogs = getDb()
      .prepare('SELECT * FROM audit_logs WHERE user_id = ? ORDER BY created_at DESC LIMIT ?')
      .all(req.user!.id, limit);
    res.json({ auditLogs });
  });

  app.get('/api/export', requireAuth, (req: AuthedRequest, res) => {
    const userId = req.user!.id;
    const d = getDb();
    const payload = {
      exportedAt: nowIso(),
      user: req.user,
      settings: ensureUserSettings(userId),
      providers: listUserProviders(userId),
      conversations: d.prepare('SELECT * FROM conversations WHERE user_id = ? ORDER BY updated_at DESC').all(userId),
      messages: d.prepare('SELECT * FROM messages WHERE user_id = ? ORDER BY created_at ASC').all(userId),
      memories: d.prepare('SELECT * FROM memories WHERE user_id = ? ORDER BY created_at DESC').all(userId),
      automations: d.prepare('SELECT * FROM automations WHERE user_id = ? ORDER BY created_at DESC').all(userId),
      agents: d.prepare('SELECT * FROM agents WHERE user_id = ? ORDER BY created_at DESC').all(userId),
    };
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="beru-workspace-export.json"');
    res.send(JSON.stringify(payload, null, 2));
  });

  return app;
}

function estimateTokensStatic(text: string): number {
  return Math.max(1, Math.ceil(String(text || '').length / 4));
}

async function startServer() {
  getDb();
  startAutomationScheduler();
  startWorkflowWorker();
  const app = createApp();
  const port = Number(
    process.env.BERU_PORT ||
      (process.env.NODE_ENV === 'production' ? process.env.PORT : undefined) ||
      3000
  );

  app.use('/sw.js', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    next();
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexHtml = path.join(distDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('Build output not found.');
      }
    });
  }

  const httpServer = http.createServer(app);
  attachWebSocketServer(httpServer);
  attachLiveVoiceWebSocket(httpServer);
  httpServer.listen(port, '0.0.0.0', () => {
    console.log(`Beru AI server listening on http://0.0.0.0:${port}`);
  });
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]).endsWith('server.ts');
if (isDirectRun) {
  startServer().catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
}
