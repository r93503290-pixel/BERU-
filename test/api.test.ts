process.env.BERU_DB_PATH = ':memory:';
process.env.MASTER_KEY = 'beru-test-master-key-minimum-32-bytes!!';

import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { createApp } from '../server.ts';
import { closeDb, getDb, recordUsage } from '../server/db.ts';
import { decryptSecret, encryptSecret } from '../server/crypto.ts';
import {
  buildGeminiModelCandidates,
  classifyUserIntent,
  cleanApiKeyValue,
  clearProviderHealth,
  clearUserProviderCooldowns,
  evaluateSafeMath,
  formatAiError,
  getSystemGeminiLiteProvider,
  getSystemOpenAiProvider,
  isProviderHealthy,
  listUserProviders,
  normalizeGeminiModel,
  normalizeOneSentenceSummary,
  pickModelForIntent,
  recordProviderFailure,
  resolveProviderChainForUser,
  runIsolatedJsSandbox,
  shouldRotateOnError,
} from '../server/ai.ts';
import { attachLiveVoiceWebSocket } from '../server/live-voice.ts';
import { validateProviderUrl } from '../server/security.ts';
import { computeNextRun, parseCronExpression, parseNaturalLanguageAutomation } from '../server/scheduler.ts';
import { formatCountdown, getNextTriggerFromExpression } from '../src/utils/cron.ts';
import { getDistanceFromBottom, isNearBottom, stepSmoothScroll } from '../src/utils/smoothScroll.ts';
import { encodePcm24kChunksToWavDataUrl, formatVoiceDuration } from '../src/utils/voiceFormats.ts';

let server: http.Server;
let baseUrl = '';
let userAToken = '';
let userBToken = '';
let userAProviderId = '';
let userAMemoryId = '';
let userAAutomationId = '';

async function apiJson(
  path: string,
  opts: { method?: string; token?: string; body?: unknown } = {}
): Promise<{ status: number; data: Record<string, any> }> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  const res = await fetch(`${baseUrl}${path}`, {
    method: opts.method || 'GET',
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, any>;
  return { status: res.status, data };
}

before(async () => {
  getDb();
  const app = createApp();
  server = app.listen(0, '127.0.0.1');
  attachLiveVoiceWebSocket(server);
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Failed to bind test server');
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  closeDb();
});

describe('Beru AI security, auth, isolation & API suite', () => {
  it('returns health check, permissions policy header, and auth config', async () => {
    const rawRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(rawRes.status, 200);
    const permHeader = rawRes.headers.get('permissions-policy') || '';
    assert.ok(permHeader.includes('microphone=(self)'));
    assert.ok(permHeader.includes('camera=(self)'));
    assert.ok(permHeader.includes('display-capture=(self)'));

    const healthData = (await rawRes.json()) as Record<string, any>;
    assert.equal(healthData.ok, true);
    assert.equal(healthData.encryption, 'AES-256-GCM');

    const cfg = await apiJson('/api/auth/config');
    assert.equal(cfg.status, 200);
    assert.equal(typeof cfg.data.hasUsers, 'boolean');
  });

  it('rejects unauthenticated requests to protected routes', async () => {
    const res = await apiJson('/api/bootstrap');
    assert.equal(res.status, 401);
  });

  it('registers users, enforces password rules, authenticates and logs out', async () => {
    const weak = await apiJson('/api/auth/register', {
      method: 'POST',
      body: { email: 'short@example.com', password: '123', name: 'Short' },
    });
    assert.equal(weak.status, 400);

    const regA = await apiJson('/api/auth/register', {
      method: 'POST',
      body: { email: 'alice@example.com', password: 'strong-password-1', name: 'Alice' },
    });
    assert.equal(regA.status, 201);
    assert.ok(regA.data.token);
    assert.equal(regA.data.user.email, 'alice@example.com');
    userAToken = regA.data.token;

    const dup = await apiJson('/api/auth/register', {
      method: 'POST',
      body: { email: 'alice@example.com', password: 'strong-password-1' },
    });
    assert.equal(dup.status, 409);

    const badLogin = await apiJson('/api/auth/login', {
      method: 'POST',
      body: { email: 'alice@example.com', password: 'wrong-password' },
    });
    assert.equal(badLogin.status, 401);

    const regB = await apiJson('/api/auth/register', {
      method: 'POST',
      body: { email: 'bob@example.com', password: 'strong-password-2', name: 'Bob' },
    });
    assert.equal(regB.status, 201);
    userBToken = regB.data.token;
  });

  it('encrypts provider keys with AES-256-GCM, masks keys, and blocks SSRF URLs', async () => {
    const cipher = encryptSecret('sk-test-secret-123456');
    assert.ok(cipher.startsWith('v1:'));
    assert.equal(decryptSecret(cipher), 'sk-test-secret-123456');

    await assert.rejects(() => validateProviderUrl('http://169.254.169.254/latest', false));
    await assert.rejects(() => validateProviderUrl('https://127.0.0.1:8080/v1', false));
    await assert.rejects(() => validateProviderUrl('http://api.example.com/v1', false));
    const localAllowed = await validateProviderUrl('http://127.0.0.1:11434/v1', true);
    assert.equal(localAllowed, 'http://127.0.0.1:11434/v1');

    const badProvider = await apiJson('/api/providers', {
      method: 'POST',
      token: userAToken,
      body: {
        name: 'Metadata SSRF',
        vendor: 'openai',
        baseUrl: 'http://169.254.169.254/v1',
        defaultModel: 'gpt-4o-mini',
        allowLocal: false,
      },
    });
    assert.equal(badProvider.status, 400);

    const created = await apiJson('/api/providers', {
      method: 'POST',
      token: userAToken,
      body: {
        name: 'Alice OpenAI',
        vendor: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        apiKey: 'sk-alice-very-secret-9876',
        defaultModel: 'gpt-4o-mini',
        models: ['gpt-4o-mini'],
        capabilities: ['chat'],
      },
    });
    assert.equal(created.status, 201);
    userAProviderId = created.data.provider.id;
    assert.equal(created.data.provider.hasApiKey, true);
    assert.ok(created.data.provider.maskedKey.endsWith('9876'));
    assert.equal(JSON.stringify(created.data).includes('sk-alice-very-secret-9876'), false);
  });

  it('enforces strict per-user isolation on providers, memories, automations, and settings', async () => {
    const memA = await apiJson('/api/memories', {
      method: 'POST',
      token: userAToken,
      body: { content: 'Alice prefers TypeScript examples', pinned: true },
    });
    assert.equal(memA.status, 201);
    userAMemoryId = memA.data.memory.id;

    const autoA = await apiJson('/api/automations', {
      method: 'POST',
      token: userAToken,
      body: { name: 'Daily digest', schedule: 'Daily 08:00', prompt: 'Summarize tech news' },
    });
    assert.equal(autoA.status, 201);
    userAAutomationId = autoA.data.automation.id;

    const bProviders = await apiJson('/api/providers', { token: userBToken });
    assert.equal(bProviders.status, 200);
    assert.equal(bProviders.data.providers.some((p: any) => p.id === userAProviderId), false);

    const bDeleteProv = await apiJson(`/api/providers/${userAProviderId}`, {
      method: 'DELETE',
      token: userBToken,
    });
    assert.equal(bDeleteProv.status, 404);

    const bPatchMem = await apiJson(`/api/memories/${userAMemoryId}`, {
      method: 'PATCH',
      token: userBToken,
      body: { content: 'Tampered' },
    });
    assert.equal(bPatchMem.status, 404);

    const bPatchAuto = await apiJson(`/api/automations/${userAAutomationId}`, {
      method: 'PATCH',
      token: userBToken,
      body: { enabled: false },
    });
    assert.equal(bPatchAuto.status, 404);

    const bootBeforeSettings = await apiJson('/api/bootstrap', { token: userAToken });
    assert.equal(bootBeforeSettings.status, 200);
    assert.equal(bootBeforeSettings.data.settings.autoScroll, true);

    const settingsRes = await apiJson('/api/settings', {
      method: 'PUT',
      token: userAToken,
      body: { theme: 'light', language: 'es', voiceGender: 'male', autoScroll: false },
    });
    assert.equal(settingsRes.status, 200);
    assert.equal(settingsRes.data.settings.theme, 'light');
    assert.equal(settingsRes.data.settings.voiceGender, 'male');
    assert.equal(settingsRes.data.settings.autoScroll, false);

    const bootAfterDisable = await apiJson('/api/bootstrap', { token: userAToken });
    assert.equal(bootAfterDisable.status, 200);
    assert.equal(bootAfterDisable.data.settings.autoScroll, false);

    const settingsReenable = await apiJson('/api/settings', {
      method: 'PUT',
      token: userAToken,
      body: { autoScroll: true },
    });
    assert.equal(settingsReenable.status, 200);
    assert.equal(settingsReenable.data.settings.autoScroll, true);

    const statsB = await apiJson('/api/stats', { token: userBToken });
    assert.equal(statsB.status, 200);
    assert.equal(statsB.data.stats.memories, 0);
    assert.equal(statsB.data.stats.automations, 0);
  });

  it('safely evaluates math and isolates JavaScript sandbox execution', () => {
    assert.equal(evaluateSafeMath('2 + 3 * (4 ^ 2)'), 50);
    assert.throws(() => evaluateSafeMath('process.exit(1)'));

    const out = runIsolatedJsSandbox('const x = [1,2,3].reduce((a,b) => a + b, 0); console.log("sum", x); x * 2;');
    assert.ok(out.includes('sum 6'));
    assert.ok(out.includes('result: 12'));

    assert.throws(() => runIsolatedJsSandbox('while(true){}'));
  });

  it('formats raw AI provider JSON errors cleanly and exposes lite fallback provider when configured', () => {
    const formatted503 = formatAiError(
      new Error('{"error":{"code":503,"message":"This model is currently experiencing high demand.","status":"UNAVAILABLE"}}')
    );
    assert.equal(formatted503, 'This model is currently experiencing high demand. (HTTP 503)');

    const formatted403 = formatAiError(
      new Error('{"error":{"code":403,"message":"API key not valid.","status":"PERMISSION_DENIED"}}')
    );
    assert.ok(formatted403.includes('API key not valid.'));
    assert.ok(formatted403.includes('API Manager'));

    assert.equal(normalizeGeminiModel('gemini-2.5-flash'), 'gemini-4-hydrogen');
    assert.equal(normalizeGeminiModel('models/gemini-2.5-pro'), 'gemini-4-hydrogen');
    assert.equal(normalizeGeminiModel('gemini-3.5-flash-lite'), 'gemini-3.5-flash-lite');
    const candidates = buildGeminiModelCandidates('gemini-2.5-flash');
    assert.equal(candidates[0], 'gemini-4-hydrogen');
    assert.ok(candidates.includes('gemini-3.1-flash-lite'));
    assert.ok(candidates.includes('gemini-3.5-flash-lite'));

    const prevKey = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = 'AIzaTestFakeKeyForProviderListingOnly';
    const lite = getSystemGeminiLiteProvider();
    assert.ok(lite);
    assert.equal(lite.id, 'gemini-lite-system');
    assert.equal(lite.defaultModel, 'gemini-3.1-flash-lite');
    if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevKey;
  });

  it('supports AI Agent Studio CRUD, run history validation, and strict user isolation', async () => {
    const emptyName = await apiJson('/api/agents', {
      method: 'POST',
      token: userAToken,
      body: { name: '   ', role: 'Analyst' },
    });
    assert.equal(emptyName.status, 400);

    const created = await apiJson('/api/agents', {
      method: 'POST',
      token: userAToken,
      body: {
        name: 'Research Analyst',
        role: 'Web evidence synthesizer',
        system_prompt: 'Always verify facts with web_search.',
        tools: ['web_search', 'calculator', 'unknown_tool_ignored'],
        max_steps: 5,
        temperature: 0.25,
      },
    });
    assert.equal(created.status, 201);
    const agentId = created.data.agent.id;
    assert.deepEqual(created.data.agent.tools, ['web_search', 'calculator']);
    assert.equal(created.data.agent.max_steps, 5);

    const listA = await apiJson('/api/agents', { token: userAToken });
    assert.equal(listA.status, 200);
    assert.ok(Array.isArray(listA.data.toolCatalog));
    assert.ok(listA.data.agents.some((a: any) => a.id === agentId));

    const updated = await apiJson(`/api/agents/${agentId}`, {
      method: 'PATCH',
      token: userAToken,
      body: { max_steps: 7, role: 'Senior Analyst' },
    });
    assert.equal(updated.status, 200);
    assert.equal(updated.data.agent.max_steps, 7);
    assert.equal(updated.data.agent.role, 'Senior Analyst');

    const runsA = await apiJson(`/api/agents/${agentId}/runs`, { token: userAToken });
    assert.equal(runsA.status, 200);
    assert.deepEqual(runsA.data.runs, []);

    const emptyGoalRun = await apiJson(`/api/agents/${agentId}/run`, {
      method: 'POST',
      token: userAToken,
      body: { goal: '' },
    });
    assert.equal(emptyGoalRun.status, 400);

    const bList = await apiJson('/api/agents', { token: userBToken });
    assert.equal(bList.status, 200);
    assert.equal(bList.data.agents.some((a: any) => a.id === agentId), false);

    const bPatch = await apiJson(`/api/agents/${agentId}`, {
      method: 'PATCH',
      token: userBToken,
      body: { name: 'Hijacked' },
    });
    assert.equal(bPatch.status, 404);

    const bRuns = await apiJson(`/api/agents/${agentId}/runs`, { token: userBToken });
    assert.equal(bRuns.status, 404);

    const bDelete = await apiJson(`/api/agents/${agentId}`, {
      method: 'DELETE',
      token: userBToken,
    });
    assert.equal(bDelete.status, 404);

    const aDelete = await apiJson(`/api/agents/${agentId}`, {
      method: 'DELETE',
      token: userAToken,
    });
    assert.equal(aDelete.status, 200);
  });

  it('supports project folders with strict per-user isolation and PATCH validation', async () => {
    const empty = await apiJson('/api/folders', { method: 'POST', token: userAToken, body: { name: '   ' } });
    assert.equal(empty.status, 400);

    const created = await apiJson('/api/folders', { method: 'POST', token: userAToken, body: { name: 'Thesis' } });
    assert.equal(created.status, 201);
    const folderId = created.data.folder.id;

    const dup = await apiJson('/api/folders', { method: 'POST', token: userAToken, body: { name: 'thesis' } });
    assert.equal(dup.status, 409);

    const listB = await apiJson('/api/folders', { token: userBToken });
    assert.equal(listB.status, 200);
    assert.equal(listB.data.folders.some((f: any) => f.id === folderId), false);

    const bPatch = await apiJson(`/api/folders/${folderId}`, { method: 'PATCH', token: userBToken, body: { name: 'Hijacked' } });
    assert.equal(bPatch.status, 404);
    const bDelete = await apiJson(`/api/folders/${folderId}`, { method: 'DELETE', token: userBToken });
    assert.equal(bDelete.status, 404);

    const ghostStar = await apiJson('/api/conversations/does-not-exist', {
      method: 'PATCH',
      token: userAToken,
      body: { starred: true },
    });
    assert.equal(ghostStar.status, 404);

    const renamed = await apiJson(`/api/folders/${folderId}`, { method: 'PATCH', token: userAToken, body: { name: 'Thesis 2' } });
    assert.equal(renamed.status, 200);
    assert.equal(renamed.data.folder.name, 'Thesis 2');

    // Create a conversation for User A and move it into Thesis 2, then unfile it
    const bootA = await apiJson('/api/bootstrap', { token: userAToken });
    const ownerAId = String(bootA.data.user.id);
    const convId = `conv_folder_${Date.now()}`;
    const now = new Date().toISOString();
    getDb()
      .prepare('INSERT INTO conversations (id, user_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run(convId, ownerAId, 'Research Notes', now, now);

    const moveIn = await apiJson(`/api/conversations/${convId}`, {
      method: 'PATCH',
      token: userAToken,
      body: { folderId },
    });
    assert.equal(moveIn.status, 200);
    assert.equal(moveIn.data.conversation.folder_id, folderId);

    // User B cannot move User A's conversation or assign User A's folder
    const crossMove = await apiJson(`/api/conversations/${convId}`, {
      method: 'PATCH',
      token: userBToken,
      body: { folderId },
    });
    assert.equal(crossMove.status, 404);

    // Unfile conversation back to null
    const moveOut = await apiJson(`/api/conversations/${convId}`, {
      method: 'PATCH',
      token: userAToken,
      body: { folderId: null },
    });
    assert.equal(moveOut.status, 200);
    assert.equal(moveOut.data.conversation.folder_id, null);

    const removed = await apiJson(`/api/folders/${folderId}`, { method: 'DELETE', token: userAToken });
    assert.equal(removed.status, 200);
  });

  it('validates automation time fields and interval bounds without silently clamping', () => {
    const from = new Date('2026-12-04T10:00:00.000Z');
    assert.equal(computeNextRun('Daily 25:00', from), '');
    assert.equal(computeNextRun('Daily 08:60', from), '');
    assert.equal(computeNextRun('Weekly mon 24:00', from), '');
    assert.equal(computeNextRun('Every 0 minutes', from), '');
    assert.equal(computeNextRun('Every 525601 minutes', from), '');
    assert.equal(computeNextRun('Every 30 minutes extra', from), '');
    assert.equal(computeNextRun('Every 30 minutes', from), '2026-12-04T10:30:00.000Z');
  });

  it('rejects unsupported automation schedules instead of saving inert jobs', async () => {
    const result = await apiJson('/api/automations', {
      method: 'POST',
      token: userAToken,
      body: { name: 'Broken schedule', schedule: 'every someday', prompt: 'Run a task' },
    });
    assert.equal(result.status, 400);
    assert.match(String(result.data.error), /Unsupported schedule/);
  });

  it('invalidates session token after logout', async () => {
    const logout = await apiJson('/api/auth/logout', { method: 'POST', token: userBToken });
    assert.equal(logout.status, 200);

    const afterLogout = await apiJson('/api/bootstrap', { token: userBToken });
    assert.equal(afterLogout.status, 401);
  });

  it('pre-populates 8 default providers and activates immediately when key or Ollama URL is saved', async () => {
    const boot = await apiJson('/api/bootstrap', { token: userAToken });
    assert.equal(boot.status, 200);
    const names = (boot.data.providers as Array<{ name: string }>).map((p) => p.name);
    for (const reqName of ['Gemini', 'OpenAI', 'Anthropic', 'DeepSeek', 'Grok', 'OpenRouter', 'Tavily', 'Ollama']) {
      assert.ok(names.includes(reqName), `Expected pre-populated provider ${reqName}`);
    }

    const anthropic = (boot.data.providers as Array<any>).find((p) => p.vendor === 'anthropic');
    assert.ok(anthropic);
    assert.equal(anthropic.enabled, false);

    const activated = await apiJson(`/api/providers/${anthropic.id}`, {
      method: 'PATCH',
      token: userAToken,
      body: { apiKey: 'sk-ant-test-key-123456' },
    });
    assert.equal(activated.status, 200);
    assert.equal(activated.data.provider.enabled, true);
    assert.equal(activated.data.provider.hasApiKey, true);

    const ollama = (boot.data.providers as Array<any>).find((p) => p.vendor === 'ollama');
    assert.ok(ollama);
    const ollamaAct = await apiJson(`/api/providers/${ollama.id}`, {
      method: 'PATCH',
      token: userAToken,
      body: { baseUrl: 'http://127.0.0.1:11434/v1', allowLocal: true },
    });
    assert.equal(ollamaAct.status, 200);
    assert.equal(ollamaAct.data.provider.enabled, true);
  });

  it('locks permanent Agentic AI default mode, validates dataSources SSRF, and preserves project linkage', async () => {
    const folderRes = await apiJson('/api/folders', {
      method: 'POST',
      token: userAToken,
      body: { name: 'Alpha Workspace' },
    });
    assert.equal(folderRes.status, 201);
    const folderId = folderRes.data.folder.id;

    const list = await apiJson('/api/agents', { token: userAToken });
    assert.equal(list.status, 200);
    const defaultAgent = (list.data.agents as Array<any>).find((a) => a.isDefault);
    assert.ok(defaultAgent);
    assert.equal(defaultAgent.name, 'Agentic AI');
    assert.equal(defaultAgent.enabled, true);

    const delDefault = await apiJson(`/api/agents/${defaultAgent.id}`, {
      method: 'DELETE',
      token: userAToken,
    });
    assert.equal(delDefault.status, 403);

    const ssrfSource = await apiJson('/api/agents', {
      method: 'POST',
      token: userAToken,
      body: {
        name: 'Bad Source Agent',
        dataSources: [{ label: 'Metadata', kind: 'rest_api', url: 'http://169.254.169.254/latest' }],
      },
    });
    assert.equal(ssrfSource.status, 400);

    const boundAgent = await apiJson('/api/agents', {
      method: 'POST',
      token: userAToken,
      body: {
        name: 'Workspace Syncer',
        folder_id: folderId,
        dataSources: [{ label: 'Docs', kind: 'docs', url: 'https://example.com/docs' }],
      },
    });
    assert.equal(boundAgent.status, 201);
    assert.equal(boundAgent.data.agent.folder_id, folderId);
    assert.equal(boundAgent.data.agent.dataSources.length, 1);

    const delFolder = await apiJson(`/api/folders/${folderId}`, { method: 'DELETE', token: userAToken });
    assert.equal(delFolder.status, 200);

    const afterDel = await apiJson('/api/agents', { token: userAToken });
    const cleared = (afterDel.data.agents as Array<any>).find((a) => a.id === boundAgent.data.agent.id);
    assert.equal(cleared.folder_id, null);
  });

  it('classifies user intents, routes models, tracks failover cooldowns, searches vector memories, and parses NL automations', async () => {
    assert.equal(classifyUserIntent('Refactor this TypeScript async function for error handling', []), 'coding');
    assert.equal(classifyUserIntent('What is the latest Bitcoin price today?', []), 'search');
    assert.equal(classifyUserIntent('Translate this paragraph into Spanish', []), 'translation');
    assert.equal(classifyUserIntent('Summarize', [{ name: 'screen.jpg', mimeType: 'image/jpeg' }]), 'vision');

    assert.equal(
      pickModelForIntent(
        {
          id: 'prov-openai-test',
          name: 'OpenAI',
          vendor: 'openai',
          baseUrl: 'https://api.openai.com/v1',
          hasApiKey: true,
          maskedKey: 'sk-...test',
          defaultModel: 'gpt-4o-mini',
          models: ['gpt-4o-mini', 'gpt-4o'],
          capabilities: ['chat', 'vision'],
          priority: 20,
          allowLocal: false,
          enabled: true,
          lastTestStatus: 'ok',
          lastTestMessage: 'OK',
          lastTestLatencyMs: 120,
        },
        'coding'
      ),
      'gpt-4o'
    );

    const pid = 'prov-cooldown-test';
    assert.equal(isProviderHealthy(pid), true);
    recordProviderFailure(pid, new Error('429 rate limit exceeded'));
    assert.equal(isProviderHealthy(pid), false);
    clearProviderHealth(pid);
    assert.equal(isProviderHealthy(pid), true);

    await apiJson('/api/memories', {
      method: 'POST',
      token: userAToken,
      body: { content: 'Deploy Postgres migrations on Kubernetes staging every Thursday', category: 'infra' },
    });
    const memSearch = await apiJson('/api/memories/search', {
      method: 'POST',
      token: userAToken,
      body: { query: 'Kubernetes Postgres migrations' },
    });
    assert.equal(memSearch.status, 200);
    assert.ok(Array.isArray(memSearch.data.results));
    assert.ok(memSearch.data.results.some((r: any) => String(r.content).includes('Kubernetes')));

    const heuristic = parseNaturalLanguageAutomation('Send a daily WhatsApp reminder at 10:00 AM with project updates');
    assert.equal(heuristic.schedule, 'Daily 10:00');
    assert.equal(heuristic.integration, 'whatsapp');

    const parsedApi = await apiJson('/api/automations/parse', {
      method: 'POST',
      token: userAToken,
      body: { input: 'Every day at 10:00 AM send a WhatsApp digest to +15551234567' },
    });
    assert.equal(parsedApi.status, 200);
    assert.equal(parsedApi.data.parsed.integration, 'whatsapp');
  });

  it('validates and SSRF-blocks URLs in /api/agents/test-source', async () => {
    const emptyUrl = await apiJson('/api/agents/test-source', {
      method: 'POST',
      token: userAToken,
      body: { url: '' },
    });
    assert.equal(emptyUrl.status, 400);

    const ssrfUrl = await apiJson('/api/agents/test-source', {
      method: 'POST',
      token: userAToken,
      body: { url: 'http://127.0.0.1:8080/secret' },
    });
    assert.equal(ssrfUrl.status, 400);
    assert.equal(ssrfUrl.data.ok, false);
  });

  it('honors explicit model override in resolveProviderChainForUser while keeping failover', async () => {
    const boot = await apiJson('/api/bootstrap', { token: userAToken });
    const openai = (boot.data.providers as Array<any>).find((p) => p.vendor === 'openai' && p.enabled);
    assert.ok(openai);
    const chain = resolveProviderChainForUser(
      boot.data.user.id,
      openai.id,
      'chat',
      undefined,
      'general',
      'gpt-4o'
    );
    assert.ok(chain.length >= 1);
    assert.equal(chain[0].provider.id, openai.id);
    assert.equal(chain[0].chosenModel, 'gpt-4o');
  });

  it('edits conversation messages, truncates trailing turns for reload, and isolates across users', async () => {
    const bootA = await apiJson('/api/bootstrap', { token: userAToken });
    const userAId = bootA.data.user.id as string;

    const regC = await apiJson('/api/auth/register', {
      method: 'POST',
      body: { email: 'carol@example.com', password: 'strong-password-3', name: 'Carol' },
    });
    assert.equal(regC.status, 201);
    const userCToken = regC.data.token as string;

    const db = getDb();
    const convId = 'cnv-msg-test-1';
    db.prepare(
      'INSERT INTO conversations (id, user_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'
    ).run(convId, userAId, 'Edit Reload Test', '2026-12-04T10:00:00.000Z', '2026-12-04T10:00:00.000Z');
    db.prepare(
      'INSERT INTO messages (id, conversation_id, user_id, role, content, created_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).run('msg-1', convId, userAId, 'user', 'Initial prompt', '2026-12-04T10:00:01.000Z');
    db.prepare(
      'INSERT INTO messages (id, conversation_id, user_id, role, content, created_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).run('msg-2', convId, userAId, 'assistant', 'Initial reply', '2026-12-04T10:00:02.000Z');
    db.prepare(
      'INSERT INTO messages (id, conversation_id, user_id, role, content, created_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).run('msg-3', convId, userAId, 'user', 'Follow up', '2026-12-04T10:00:03.000Z');

    const emptyEdit = await apiJson(`/api/conversations/${convId}/messages/msg-1`, {
      method: 'PATCH',
      token: userAToken,
      body: { content: '   ' },
    });
    assert.equal(emptyEdit.status, 400);

    const otherEdit = await apiJson(`/api/conversations/${convId}/messages/msg-1`, {
      method: 'PATCH',
      token: userCToken,
      body: { content: 'Tampered' },
    });
    assert.equal(otherEdit.status, 404);

    const editOk = await apiJson(`/api/conversations/${convId}/messages/msg-1`, {
      method: 'PATCH',
      token: userAToken,
      body: { content: 'Updated prompt' },
    });
    assert.equal(editOk.status, 200);
    assert.equal(editOk.data.content, 'Updated prompt');

    const otherDel = await apiJson(`/api/conversations/${convId}/messages/msg-2/from?inclusive=true`, {
      method: 'DELETE',
      token: userCToken,
    });
    assert.equal(otherDel.status, 404);

    const truncOk = await apiJson(`/api/conversations/${convId}/messages/msg-2/from?inclusive=true`, {
      method: 'DELETE',
      token: userAToken,
    });
    assert.equal(truncOk.status, 200);
    assert.equal(truncOk.data.deletedCount, 2);

    const convAfter = await apiJson(`/api/conversations/${convId}`, { token: userAToken });
    assert.equal(convAfter.status, 200);
    assert.equal(convAfter.data.conversation.messages.length, 1);
    assert.equal(convAfter.data.conversation.messages[0].content, 'Updated prompt');
  });

  it('captures Android AccessibilityService node snapshots, plans gestures, and logs execution', async () => {
    const snapRes = await apiJson('/api/accessibility/snapshot', {
      method: 'POST',
      token: userAToken,
      body: {
        snapshot: {
          packageName: 'com.whatsapp',
          activityName: 'ConversationActivity',
          screenWidth: 1080,
          screenHeight: 2400,
          capturedAt: '2026-12-04T10:00:00.000Z',
          root: {
            nodeId: 'n_root',
            className: 'android.widget.FrameLayout',
            bounds: { left: 0, top: 0, right: 1080, bottom: 2400, centerX: 540, centerY: 1200 },
            children: [
              {
                nodeId: 'n_input',
                className: 'android.widget.EditText',
                resourceId: 'com.whatsapp:id/entry',
                hint: 'Message',
                editable: true,
                clickable: true,
                bounds: { left: 80, top: 2100, right: 860, bottom: 2220, centerX: 470, centerY: 2160 },
              },
              {
                nodeId: 'n_send',
                className: 'android.widget.ImageButton',
                resourceId: 'com.whatsapp:id/send',
                text: 'Send',
                contentDesc: 'Send',
                clickable: true,
                bounds: { left: 900, top: 2100, right: 1020, bottom: 2220, centerX: 960, centerY: 2160 },
              },
            ],
          },
        },
      },
    });
    assert.equal(snapRes.status, 200);
    assert.equal(snapRes.data.snapshot.packageName, 'com.whatsapp');
    assert.ok(snapRes.data.elements.length >= 2);

    const fetched = await apiJson('/api/accessibility/snapshot', { token: userAToken });
    assert.equal(fetched.status, 200);
    assert.ok(fetched.data.summary.includes('Send'));

    const planRes = await apiJson('/api/accessibility/plan', {
      method: 'POST',
      token: userAToken,
      body: { prompt: 'Type "Hello team" into message box and tap Send' },
    });
    assert.equal(planRes.status, 200);
    assert.ok(Array.isArray(planRes.data.commands));
    assert.ok(planRes.data.commands.length >= 1);
    const hasTapOrType = planRes.data.commands.some(
      (c: any) => c.action === 'type_text' || c.action === 'tap'
    );
    assert.equal(hasTapOrType, true);

    const badExec = await apiJson('/api/accessibility/execute', {
      method: 'POST',
      token: userAToken,
      body: { command: { action: 'invalid_gesture' } },
    });
    assert.equal(badExec.status, 400);

    const execRes = await apiJson('/api/accessibility/execute', {
      method: 'POST',
      token: userAToken,
      body: { command: planRes.data.commands[0] },
    });
    assert.equal(execRes.status, 200);
    assert.equal(execRes.data.ok, true);
  });

  it('resolves default agent models from GEMINI_API_KEY env and user API Manager keys', async () => {
    const prevGemini = process.env.GEMINI_API_KEY;
    const prevAgentGemini = process.env.GEMINI_AGENT_API_KEY;
    const prevAgentOpenAi = process.env.OPENAI_AGENT_API_KEY;
    delete process.env.GEMINI_AGENT_API_KEY;
    delete process.env.OPENAI_AGENT_API_KEY;
    process.env.GEMINI_API_KEY = 'test-system-gemini-key-12345';

    try {
      const openaiProv = await apiJson('/api/providers', {
        method: 'POST',
        token: userAToken,
        body: {
          name: 'OpenAI Agent Backup',
          vendor: 'openai',
          baseUrl: 'https://api.openai.com/v1',
          defaultModel: 'gpt-4o-mini',
          apiKey: 'sk-user-openai-test-99999',
          enabled: true,
        },
      });
      assert.equal(openaiProv.status, 201);

      const statusRes = await apiJson('/api/agent/models-status', { token: userAToken });
      assert.equal(statusRes.status, 200);
      assert.equal(statusRes.data.primary.configured, true);
      assert.equal(statusRes.data.primary.source, 'env');
      assert.equal(statusRes.data.backup.configured, true);
      assert.equal(statusRes.data.backup.source, 'api_manager');
      assert.ok(!JSON.stringify(statusRes.data).includes('test-system-gemini-key-12345'));
      assert.ok(!JSON.stringify(statusRes.data).includes('sk-user-openai-test-99999'));
    } finally {
      if (prevGemini === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = prevGemini;
      if (prevAgentGemini === undefined) delete process.env.GEMINI_AGENT_API_KEY;
      else process.env.GEMINI_AGENT_API_KEY = prevAgentGemini;
      if (prevAgentOpenAi === undefined) delete process.env.OPENAI_AGENT_API_KEY;
      else process.env.OPENAI_AGENT_API_KEY = prevAgentOpenAi;
    }
  });

  it('sanitizes OpenAI keys, exposes system OpenAI fallback, reports /api/voice/status, and rejects unauthenticated /ws/live', async () => {
    assert.equal(cleanApiKeyValue('  Bearer sk-proj-abc123 \n'), 'sk-proj-abc123');
    assert.equal(cleanApiKeyValue('🔑PASTE_OPENAI_API_KEY_HERE'), '');

    const prevOpenAi = process.env.OPENAI_API_KEY;
    const prevGemini = process.env.GEMINI_API_KEY;
    process.env.OPENAI_API_KEY = 'Bearer sk-test-openai-env-12345';
    process.env.GEMINI_API_KEY = 'AIzaTestVoiceCapKey12345';

    try {
      const sysOpenAi = getSystemOpenAiProvider();
      assert.ok(sysOpenAi);
      assert.equal(sysOpenAi.id, 'openai-system');
      assert.equal(sysOpenAi.enabled, true);

      const regD = await apiJson('/api/auth/register', {
        method: 'POST',
        body: { email: 'dave@example.com', password: 'strong-password-4', name: 'Dave' },
      });
      assert.equal(regD.status, 201);
      const daveProviders = listUserProviders(regD.data.user.id);
      assert.ok(daveProviders.some((p) => p.id === 'openai-system'));

      const voiceStatus = await apiJson('/api/voice/status', { token: regD.data.token });
      assert.equal(voiceStatus.status, 200);
      assert.equal(voiceStatus.data.geminiLive, true);
      assert.equal(voiceStatus.data.cloudTts, true);
      assert.equal(voiceStatus.data.cloudStt, true);

      const wsUrl = baseUrl.replace(/^http/, 'ws') + '/ws/live';
      const unauthStatus = await new Promise<number>((resolve, reject) => {
        const wsMod = import('ws');
        void wsMod.then(({ WebSocket: WsClient }) => {
          const client = new WsClient(wsUrl);
          client.on('unexpected-response', (_req, res) => {
            resolve(res.statusCode || 0);
            client.terminate();
          });
          client.on('open', () => {
            client.close();
            resolve(101);
          });
          client.on('error', () => {
            // handled via unexpected-response
          });
          setTimeout(() => reject(new Error('WS timeout')), 3000);
        });
      });
      assert.equal(unauthStatus, 401);
    } finally {
      if (prevOpenAi === undefined) delete process.env.OPENAI_API_KEY;
      else process.env.OPENAI_API_KEY = prevOpenAi;
      if (prevGemini === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = prevGemini;
    }
  });

  it('parses, evaluates, and persists 5-field cron scheduler expressions for automations', async () => {
    const base = new Date(2026, 11, 5, 10, 14, 30, 0); // Saturday Dec 5, 2026 10:14:30 local time

    // Every 15 minutes
    const quarter = computeNextRun('*/15 * * * *', base);
    assert.ok(quarter);
    const quarterDate = new Date(quarter);
    assert.equal(quarterDate.getHours(), 10);
    assert.equal(quarterDate.getMinutes(), 15);

    // Weekdays at 09:30 -> should skip Sunday Dec 6 and land on Monday Dec 7 at 09:30
    const weekday = computeNextRun('30 9 * * 1-5', base);
    assert.ok(weekday);
    const weekdayDate = new Date(weekday);
    assert.equal(weekdayDate.getDay(), 1);
    assert.equal(weekdayDate.getDate(), 7);
    assert.equal(weekdayDate.getHours(), 9);
    assert.equal(weekdayDate.getMinutes(), 30);

    // Month and weekday aliases + OR semantics when both DOM and DOW are restricted
    const parsedAliases = parseCronExpression('15 8,18 15 jan,jun mon,fri');
    assert.ok(parsedAliases);
    assert.equal(parsedAliases.minutes.has(15), true);
    assert.equal(parsedAliases.hours.has(8), true);
    assert.equal(parsedAliases.hours.has(18), true);
    assert.equal(parsedAliases.months.has(1), true);
    assert.equal(parsedAliases.months.has(6), true);
    assert.equal(parsedAliases.dom.has(15), true);
    assert.equal(parsedAliases.dow.has(1), true);
    assert.equal(parsedAliases.dow.has(5), true);

    // Invalid cron expressions must return empty string / null
    assert.equal(computeNextRun('60 9 * * *', base), '');
    assert.equal(computeNextRun('0 25 * * *', base), '');
    assert.equal(computeNextRun('0 9 32 * *', base), '');
    assert.equal(computeNextRun('* * * *', base), '');

    // Natural-language weekday/weekend parsing -> 5-field cron
    const nlWeekday = parseNaturalLanguageAutomation('Send Slack summary every weekday at 8:30 AM');
    assert.equal(nlWeekday.schedule, '30 8 * * 1-5');
    assert.equal(nlWeekday.integration, 'slack');

    // Create & update automation with 5-field cron expression via API
    const createdCron = await apiJson('/api/automations', {
      method: 'POST',
      token: userAToken,
      body: {
        name: 'Weekday Standup Cron',
        schedule: '15 9 * * 1-5',
        prompt: 'Prepare morning standup summary',
      },
    });
    assert.equal(createdCron.status, 201);
    assert.equal(createdCron.data.automation.schedule, '15 9 * * 1-5');
    assert.ok(createdCron.data.automation.next_run_at);

    const patchedCron = await apiJson(`/api/automations/${createdCron.data.automation.id}`, {
      method: 'PATCH',
      token: userAToken,
      body: { schedule: '*/20 * * * *' },
    });
    assert.equal(patchedCron.status, 200);
    assert.equal(patchedCron.data.automation.schedule, '*/20 * * * *');

    const badCronPatch = await apiJson(`/api/automations/${createdCron.data.automation.id}`, {
      method: 'PATCH',
      token: userAToken,
      body: { schedule: '99 99 * * *' },
    });
    assert.equal(badCronPatch.status, 400);
  });

  it('computes dynamic Next Run countdown indicators from cron expressions', () => {
    const now = new Date(2026, 11, 7, 9, 12, 15, 0); // Mon Dec 7 09:12:15
    const nextTrigger = getNextTriggerFromExpression('*/15 * * * *', now);
    assert.ok(nextTrigger);
    assert.equal(nextTrigger.getHours(), 9);
    assert.equal(nextTrigger.getMinutes(), 15);
    assert.equal(nextTrigger.getSeconds(), 0);

    const imminent = formatCountdown(nextTrigger, now.getTime());
    assert.equal(imminent.label, 'in 2m 45s');
    assert.equal(imminent.isImminent, true);
    assert.equal(imminent.isDueNow, false);

    const nextHourTrigger = getNextTriggerFromExpression('0 11 * * *', now);
    assert.ok(nextHourTrigger);
    const later = formatCountdown(nextHourTrigger, now.getTime());
    assert.equal(later.label, 'in 1h 47m 45s');
    assert.equal(later.isImminent, false);

    assert.equal(getNextTriggerFromExpression('Manual', now), null);
  });

  it('normalizes one-sentence conversation summaries, exposes summary fields, and enforces summarize endpoint isolation', async () => {
    assert.equal(
      normalizeOneSentenceSummary('Summary: **Built** a React waveform for `v22.1` audio! More details follow later.'),
      'Built a React waveform for v22.1 audio!'
    );
    assert.equal(
      normalizeOneSentenceSummary('"Planned automated Slack digests for weekday standups"'),
      'Planned automated Slack digests for weekday standups.'
    );
    assert.equal(normalizeOneSentenceSummary(''), '');

    // Bootstrap exposes user ID and existing summaries
    const bootPre = await apiJson('/api/bootstrap', { token: userAToken });
    assert.equal(bootPre.status, 200);
    const userAId = bootPre.data.user.id as string;

    const d = getDb();
    const convId = 'cnv_sum_test_1';
    const ts = new Date().toISOString();
    d.prepare(
      'INSERT INTO conversations (id, user_id, title, summary, summary_updated_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(convId, userAId, 'Websocket Sync Setup', 'Configured 24-hour Recharts sync telemetry and ping monitoring.', ts, ts, ts);

    // Search matches conversation summary
    const searchRes = await apiJson('/api/conversations?q=telemetry', { token: userAToken });
    assert.equal(searchRes.status, 200);
    const matched = (searchRes.data.conversations as Array<Record<string, any>>).find((c) => c.id === convId);
    assert.ok(matched);
    assert.equal(matched.summary, 'Configured 24-hour Recharts sync telemetry and ping monitoring.');

    // Bootstrap includes summary field
    const bootRes = await apiJson('/api/bootstrap', { token: userAToken });
    assert.equal(bootRes.status, 200);
    const bootMatch = (bootRes.data.conversations as Array<Record<string, any>>).find((c) => c.id === convId);
    assert.ok(bootMatch);
    assert.equal(bootMatch.summary, 'Configured 24-hour Recharts sync telemetry and ping monitoring.');

    // Empty conversation returns 400 on explicit summarize
    const emptySum = await apiJson(`/api/conversations/${convId}/summarize`, {
      method: 'POST',
      token: userAToken,
    });
    assert.equal(emptySum.status, 400);

    // Fresh user cannot summarize User A's conversation
    const otherReg = await apiJson('/api/auth/register', {
      method: 'POST',
      body: { email: 'sum-iso@example.com', password: 'strong-password-sum-1', name: 'SumIso' },
    });
    assert.equal(otherReg.status, 201);
    const isoSum = await apiJson(`/api/conversations/${convId}/summarize`, {
      method: 'POST',
      token: otherReg.data.token as string,
    });
    assert.equal(isoSum.status, 404);
  });

  it('persists, searches, replays, isolates, and deletes Voice History outputs with durations and WAV encoding', async () => {
    // 1 second of 24kHz mono 16-bit PCM = 24000 * 2 = 48000 bytes
    const pcmBytes = new Uint8Array(48000);
    const pcmChunkB64 = Buffer.from(pcmBytes).toString('base64');
    const wav = encodePcm24kChunksToWavDataUrl([pcmChunkB64]);
    assert.ok(wav);
    assert.equal(wav.mimeType, 'audio/wav');
    assert.equal(wav.durationMs, 1000);
    assert.ok(wav.dataUrl.startsWith('data:audio/wav;base64,'));

    assert.equal(formatVoiceDuration(650), '0.7s');
    assert.equal(formatVoiceDuration(4200), '0:04');
    assert.equal(formatVoiceDuration(75_000), '1:15');

    // Validation checks
    const emptyTextRes = await apiJson('/api/voice/history', {
      method: 'POST',
      token: userAToken,
      body: { text: '   ', durationMs: 1000 },
    });
    assert.equal(emptyTextRes.status, 400);

    const badAudioUrl = await apiJson('/api/voice/history', {
      method: 'POST',
      token: userAToken,
      body: { text: 'Hello', audioDataUrl: 'data:text/html;base64,PGgxPkJhZDwvaDE+' },
    });
    assert.equal(badAudioUrl.status, 400);

    // Create two voice history outputs (preview with WAV audio + gemini_live turn)
    const createPreview = await apiJson('/api/voice/history', {
      method: 'POST',
      token: userAToken,
      body: {
        text: 'Hello, I am Beru speaking in female voice.',
        source: 'preview',
        engine: 'gemini-tts',
        voiceGender: 'female',
        voiceLang: 'en-US',
        voiceRate: 1.1,
        durationMs: wav.durationMs,
        mimeType: wav.mimeType,
        audioDataUrl: wav.dataUrl,
      },
    });
    assert.equal(createPreview.status, 201);
    const previewItem = createPreview.data.item;
    assert.ok(previewItem.id);
    assert.equal(previewItem.has_audio, true);
    assert.equal(previewItem.duration_ms, 1000);
    assert.ok(previewItem.created_at);

    const createLive = await apiJson('/api/voice/history', {
      method: 'POST',
      token: userAToken,
      body: {
        text: 'Quantum entanglement links states instantaneously.',
        promptText: 'Explain quantum entanglement briefly',
        source: 'gemini_live',
        engine: 'gemini-live',
        voiceGender: 'male',
        voiceLang: 'en-US',
        voiceRate: 1.0,
        durationMs: 4200,
        mimeType: '',
        audioDataUrl: '',
        interrupted: true,
      },
    });
    assert.equal(createLive.status, 201);
    assert.equal(createLive.data.item.has_audio, false);
    assert.equal(createLive.data.item.interrupted, true);

    // Bootstrap & list filters
    const boot = await apiJson('/api/bootstrap', { token: userAToken });
    assert.equal(boot.status, 200);
    assert.ok(Array.isArray(boot.data.voiceHistory));
    assert.ok((boot.data.voiceHistory as Array<Record<string, any>>).some((v) => v.id === previewItem.id));

    const searchRes = await apiJson('/api/voice/history?q=entanglement&source=gemini_live', {
      token: userAToken,
    });
    assert.equal(searchRes.status, 200);
    assert.equal(searchRes.data.items.length, 1);
    assert.equal(searchRes.data.items[0].id, createLive.data.item.id);

    // Binary audio replay endpoint
    const audioRes = await fetch(`${baseUrl}/api/voice/history/${previewItem.id}/audio`, {
      headers: { Authorization: `Bearer ${userAToken}` },
    });
    assert.equal(audioRes.status, 200);
    assert.equal(audioRes.headers.get('content-type'), 'audio/wav');
    const buf = Buffer.from(await audioRes.arrayBuffer());
    assert.equal(buf.subarray(0, 4).toString('ascii'), 'RIFF');
    assert.equal(buf.length, 44 + 48000);

    // Per-user isolation check
    const isoUser = await apiJson('/api/auth/register', {
      method: 'POST',
      body: { email: 'voice-iso@example.com', password: 'strong-password-vh-1', name: 'VoiceIso' },
    });
    assert.equal(isoUser.status, 201);
    const isoToken = isoUser.data.token as string;

    const isoAudio = await fetch(`${baseUrl}/api/voice/history/${previewItem.id}/audio`, {
      headers: { Authorization: `Bearer ${isoToken}` },
    });
    assert.equal(isoAudio.status, 404);

    const isoDel = await apiJson(`/api/voice/history/${previewItem.id}`, {
      method: 'DELETE',
      token: isoToken,
    });
    assert.equal(isoDel.status, 404);

    // Single delete & clear all for User A
    const delOne = await apiJson(`/api/voice/history/${previewItem.id}`, {
      method: 'DELETE',
      token: userAToken,
    });
    assert.equal(delOne.status, 200);

    const clearAll = await apiJson('/api/voice/history', {
      method: 'DELETE',
      token: userAToken,
    });
    assert.equal(clearAll.status, 200);

    const afterClear = await apiJson('/api/voice/history', { token: userAToken });
    assert.equal(afterClear.status, 200);
    assert.equal(afterClear.data.items.length, 0);
  });

  it('computes frame-rate-independent smooth scroll damping and bottom stickiness bounds', () => {
    let pos = 0;
    const target = 600;
    const steps: number[] = [];
    for (let i = 0; i < 60; i += 1) {
      const res = stepSmoothScroll({ currentTop: pos, targetTop: target, dtSeconds: 1 / 60, speed: 13 });
      assert.ok(res.nextTop >= pos, 'should progress monotonically toward target');
      assert.ok(res.nextTop <= target, 'should not overshoot target');
      pos = res.nextTop;
      steps.push(pos);
      if (res.done) break;
    }
    assert.equal(pos, target);
    assert.ok(steps.length > 5 && steps.length <= 60, 'should ease across multiple frames rather than snapping');

    // Large dt clamp prevents jarring jump after background tab pause
    const clamped = stepSmoothScroll({ currentTop: 0, targetTop: 1000, dtSeconds: 2.0, speed: 12 });
    assert.ok(clamped.nextTop < 1000 && clamped.nextTop > 400);
    assert.equal(clamped.done, false);

    assert.equal(getDistanceFromBottom(450, 500, 1000), 50);
    assert.equal(isNearBottom(465, 500, 1000, 48), true);
    assert.equal(isNearBottom(300, 500, 1000, 48), false);
  });

  it('gracefully handles un-decryptable provider secrets without throwing auth-tag errors', async () => {
    const prov = await apiJson('/api/providers', {
      method: 'POST',
      token: userAToken,
      body: {
        name: 'Rotated Key OpenAI',
        vendor: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        apiKey: 'sk-rotated-key-123456',
        defaultModel: 'gpt-4o-mini',
        models: ['gpt-4o-mini'],
        capabilities: ['chat'],
      },
    });
    assert.equal(prov.status, 201);
    const provId = prov.data.provider.id as string;

    // Simulate a rotated/mismatched AES-256-GCM auth tag that triggers "Unsupported state or unable to authenticate data"
    const forgedPayload = `v1:${'aa'.repeat(12)}:${'bb'.repeat(16)}:${'cc'.repeat(24)}`;
    getDb().prepare('UPDATE providers SET encrypted_key = ? WHERE id = ?').run(forgedPayload, provId);

    const listRes = await apiJson('/api/providers', { token: userAToken });
    assert.equal(listRes.status, 200);
    const listed = (listRes.data.providers as Array<Record<string, any>>).find((p) => p.id === provId);
    assert.ok(listed);
    assert.equal(listed.hasApiKey, false);
    assert.equal(listed.lastTestStatus, 'error');
    assert.ok(String(listed.lastTestMessage).includes('could not be decrypted'));

    const testOne = await apiJson(`/api/providers/${provId}/test`, {
      method: 'POST',
      token: userAToken,
    });
    assert.equal(testOne.status, 200);
    assert.equal(testOne.data.result.ok, false);
    assert.ok(String(testOne.data.result.message).includes('could not be decrypted'));

    const testAll = await apiJson('/api/providers/test-all', {
      method: 'POST',
      token: userAToken,
    });
    assert.equal(testAll.status, 200);
    const allEntry = (testAll.data.results as Array<Record<string, any>>).find((r) => r.id === provId);
    assert.ok(allEntry);
    assert.equal(allEntry.ok, false);

    // Clean up test provider
    const delRes = await apiJson(`/api/providers/${provId}`, {
      method: 'DELETE',
      token: userAToken,
    });
    assert.equal(delRes.status, 200);
  });

  it('persists API key rotation policy, enforces cycling strategies, and resets cooldowns', async () => {
    // 1. Check default policy on GET & /api/bootstrap
    const initialPolicyRes = await apiJson('/api/providers/rotation-policy', { token: userAToken });
    assert.equal(initialPolicyRes.status, 200);
    assert.equal(initialPolicyRes.data.policy.enabled, true);
    assert.equal(initialPolicyRes.data.policy.strategy, 'priority_failover');
    assert.equal(initialPolicyRes.data.policy.cooldownSeconds, 60);

    const boot = await apiJson('/api/bootstrap', { token: userAToken });
    assert.equal(boot.status, 200);
    assert.equal(boot.data.rotationPolicy.strategy, 'priority_failover');

    // Create two extra backup providers for User A so we have multiple backups in the ring
    const p1 = await apiJson('/api/providers', {
      method: 'POST',
      token: userAToken,
      body: {
        name: 'Rotation Backup Alpha',
        vendor: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        apiKey: 'sk-rot-alpha-111111',
        defaultModel: 'gpt-4o-mini',
        models: ['gpt-4o-mini'],
        capabilities: ['chat'],
        priority: 30,
      },
    });
    const p2 = await apiJson('/api/providers', {
      method: 'POST',
      token: userAToken,
      body: {
        name: 'Rotation Backup Beta',
        vendor: 'deepseek',
        baseUrl: 'https://api.deepseek.com/v1',
        apiKey: 'sk-rot-beta-222222',
        defaultModel: 'deepseek-chat',
        models: ['deepseek-chat'],
        capabilities: ['chat'],
        priority: 40,
      },
    });
    const p3 = await apiJson('/api/providers', {
      method: 'POST',
      token: userAToken,
      body: {
        name: 'Rotation Backup Gamma',
        vendor: 'grok',
        baseUrl: 'https://api.x.ai/v1',
        apiKey: 'sk-rot-gamma-333333',
        defaultModel: 'grok-2-latest',
        models: ['grok-2-latest'],
        capabilities: ['chat'],
        priority: 50,
      },
    });
    assert.equal(p1.status, 201);
    assert.equal(p2.status, 201);
    assert.equal(p3.status, 201);
    const id1 = p1.data.provider.id as string;
    const id2 = p2.data.provider.id as string;
    const id3 = p3.data.provider.id as string;

    // 2. PUT policy with out-of-range bounds, duplicates, and unknown IDs
    const updateRes = await apiJson('/api/providers/rotation-policy', {
      method: 'PUT',
      token: userAToken,
      body: {
        enabled: true,
        strategy: 'round_robin',
        cooldownSeconds: 99999,
        maxCyclesPerRequest: 0,
        rotateOnHttp429: true,
        rotateOnQuotaExhausted: false,
        rotateOnTransient5xx: true,
        rotateOnAuthFailure: false,
        backupProviderIds: [id3, id2, id3, 'nonexistent-provider-id'],
        notifyOnRotation: true,
      },
    });
    assert.equal(updateRes.status, 200);
    assert.equal(updateRes.data.policy.strategy, 'round_robin');
    assert.equal(updateRes.data.policy.cooldownSeconds, 3600);
    assert.equal(updateRes.data.policy.maxCyclesPerRequest, 1);
    assert.deepEqual(updateRes.data.policy.backupProviderIds, [id3, id2]);

    // Another user stays isolated with default policy
    const isoRotUser = await apiJson('/api/auth/register', {
      method: 'POST',
      body: { email: 'rot-iso@example.com', password: 'strong-password-rot-1', name: 'RotIso' },
    });
    assert.equal(isoRotUser.status, 201);
    const isoRotPolicy = await apiJson('/api/providers/rotation-policy', { token: isoRotUser.data.token });
    assert.equal(isoRotPolicy.status, 200);
    assert.equal(isoRotPolicy.data.policy.strategy, 'priority_failover');
    assert.equal(isoRotPolicy.data.policy.cooldownSeconds, 60);

    // 3. Verify error trigger filtering via shouldRotateOnError
    assert.equal(shouldRotateOnError(new Error('HTTP 429 Too Many Requests'), updateRes.data.policy), true);
    assert.equal(shouldRotateOnError(new Error('insufficient_quota exceeded'), updateRes.data.policy), false);
    assert.equal(shouldRotateOnError(new Error('HTTP 401 Invalid API key'), updateRes.data.policy), false);
    assert.equal(shouldRotateOnError(new Error('HTTP 503 Unavailable'), updateRes.data.policy), true);

    // 4. Verify runtime chain honors maxCyclesPerRequest, custom backupProviderIds, and round_robin rotation
    const aliceRow = getDb().prepare('SELECT id FROM users WHERE email = ?').get('alice@example.com') as { id: string };
    const chainFirst = resolveProviderChainForUser(aliceRow.id, id1, 'chat', '', 'general');
    assert.equal(chainFirst.length, 2); // primary (id1) + max 1 backup
    assert.equal(chainFirst[0].provider.id, id1);
    assert.equal(chainFirst[1].provider.id, id3);

    // Simulate a rate-limit hit on id1 with policy cooldown -> advances cursor and records health snapshot
    recordProviderFailure(id1, new Error('HTTP 429 rate limit'), { cooldownSeconds: 120, userId: aliceRow.id });
    assert.equal(isProviderHealthy(id1), false);

    const statusDuringCooldown = await apiJson('/api/providers/rotation-policy', { token: userAToken });
    assert.equal(statusDuringCooldown.status, 200);
    assert.ok(
      (statusDuringCooldown.data.healthSnapshots as Array<Record<string, any>>).some(
        (h) => h.providerId === id1 && h.cooldownRemainingSec > 0
      )
    );

    const chainRotated = resolveProviderChainForUser(aliceRow.id, id1, 'chat', '', 'general');
    assert.equal(chainRotated.length, 2);
    assert.equal(chainRotated[1].provider.id, id2); // rotated from id3 -> id2 via round_robin cursor

    // 5. Verify disabled rotation restricts chain to primary only
    await apiJson('/api/providers/rotation-policy', {
      method: 'PUT',
      token: userAToken,
      body: { enabled: false },
    });
    const chainDisabled = resolveProviderChainForUser(aliceRow.id, id1, 'chat', '', 'general');
    assert.equal(chainDisabled.length, 1);
    assert.equal(chainDisabled[0].provider.id, id1);

    // 6. Reset cooldowns endpoint clears provider health
    const resetRes = await apiJson('/api/providers/rotation-policy/reset-cooldowns', {
      method: 'POST',
      token: userAToken,
    });
    assert.equal(resetRes.status, 200);
    assert.equal(resetRes.data.ok, true);
    assert.equal(isProviderHealthy(id1), true);
    assert.equal(resetRes.data.healthSnapshots.length, 0);

    // Clean up providers & restore default policy
    await apiJson('/api/providers/rotation-policy', {
      method: 'PUT',
      token: userAToken,
      body: {
        enabled: true,
        strategy: 'priority_failover',
        cooldownSeconds: 60,
        maxCyclesPerRequest: 4,
        backupProviderIds: [],
      },
    });
    for (const pid of [id1, id2, id3]) {
      await apiJson(`/api/providers/${pid}`, { method: 'DELETE', token: userAToken });
    }
  });

  it('32. Universal event-driven webhook automation pipeline enforces auth, SSRF guard, token rotation, and run logging', async () => {
    // 1. SSRF rejection on https_json sourceUrl targeting loopback
    const ssrfRes = await apiJson('/api/automations', {
      method: 'POST',
      token: userAToken,
      body: {
        name: 'Blocked SSRF Source',
        schedule: 'Manual',
        prompt: 'Summarize feed',
        integration: 'whatsapp',
        pipeline: {
          sourceType: 'https_json',
          sourceUrl: 'http://127.0.0.1:9000/private.json',
        },
      },
    });
    assert.equal(ssrfRes.status, 400);

    // 2. Create valid Gmail -> AI -> WhatsApp webhook pipeline
    const createRes = await apiJson('/api/automations', {
      method: 'POST',
      token: userAToken,
      body: {
        name: 'Gmail Shop Inventory -> WhatsApp',
        schedule: 'Manual',
        prompt: 'Extract low stock SKUs and pricing from inbound Gmail payload.',
        integration: 'whatsapp',
        integrationConfig: { target: '+15550199' },
        pipeline: {
          sourceType: 'gmail_webhook',
          dataMappingHint: 'Extract SKU, stock, unitPrice',
        },
      },
    });
    assert.equal(createRes.status, 201);
    const pipe = createRes.data.automation;
    assert.ok(typeof pipe.webhook_token === 'string' && pipe.webhook_token.startsWith('whsec_'));
    const parsedPipe = JSON.parse(pipe.pipeline_json || '{}') as Record<string, unknown>;
    assert.equal(parsedPipe.sourceType, 'gmail_webhook');

    // 3. Public webhook auth enforcement (401 missing, 403 invalid)
    const missingAuthRes = await apiJson(`/api/webhooks/automations/${pipe.id}`, {
      method: 'POST',
      body: { subject: 'Inventory email' },
    });
    assert.equal(missingAuthRes.status, 401);

    const badSecretRes = await fetch(`${baseUrl}/api/webhooks/automations/${pipe.id}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-webhook-secret': 'whsec_invalid_token_1234',
      },
      body: JSON.stringify({ subject: 'Inventory email' }),
    });
    assert.equal(badSecretRes.status, 403);

    // 4. Paused pipeline returns 409 even with valid webhook secret
    const pauseRes = await apiJson(`/api/automations/${pipe.id}`, {
      method: 'PATCH',
      token: userAToken,
      body: { enabled: false },
    });
    assert.equal(pauseRes.status, 200);

    const pausedHookRes = await fetch(`${baseUrl}/api/webhooks/automations/${pipe.id}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-webhook-secret': pipe.webhook_token,
      },
      body: JSON.stringify({ subject: 'Paused test' }),
    });
    assert.equal(pausedHookRes.status, 409);

    // 5. Re-enable and fire webhook with inbound Gmail shop payload -> persists run log
    await apiJson(`/api/automations/${pipe.id}`, {
      method: 'PATCH',
      token: userAToken,
      body: { enabled: true },
    });

    const fireRes = await fetch(`${baseUrl}/api/webhooks/automations/${pipe.id}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-webhook-secret': pipe.webhook_token,
      },
      body: JSON.stringify({
        source: 'gmail',
        subject: 'Daily Shop Inventory & Pricing',
        items: [{ sku: 'SKU-42', stock: 2, price: '$19.99' }],
      }),
    });
    // 200 when a model key is active, 502 in offline test env without live LLM key — either way run log is recorded
    assert.ok(fireRes.status === 200 || fireRes.status === 502);

    const runsRes = await apiJson(`/api/automations/${pipe.id}/runs`, { token: userAToken });
    assert.equal(runsRes.status, 200);
    assert.ok(Array.isArray(runsRes.data.runs) && runsRes.data.runs.length >= 1);
    assert.equal(runsRes.data.runs[0].trigger_type, 'webhook');
    assert.ok(String(runsRes.data.runs[0].source_summary || '').includes('Payload'));
    assert.ok(String(runsRes.data.runs[0].source_summary || '').includes('gmail_webhook'));

    // 6. Cross-user isolation & secret rotation
    const isoPipeUser = await apiJson('/api/auth/register', {
      method: 'POST',
      body: { email: 'pipe-iso@example.com', password: 'strong-password-pipe-1', name: 'PipeIso' },
    });
    assert.equal(isoPipeUser.status, 201);
    const otherUserRunsRes = await apiJson(`/api/automations/${pipe.id}/runs`, { token: isoPipeUser.data.token });
    assert.equal(otherUserRunsRes.status, 404);

    const rotateRes = await apiJson(`/api/automations/${pipe.id}/webhook-token`, {
      method: 'POST',
      token: userAToken,
    });
    assert.equal(rotateRes.status, 200);
    const rotatedToken = String(rotateRes.data.webhook_token || '');
    assert.ok(rotatedToken.startsWith('whsec_') && rotatedToken !== pipe.webhook_token);

    // Old token must now be rejected with 403
    const oldTokenHook = await fetch(`${baseUrl}/api/webhooks/automations/${pipe.id}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-webhook-secret': pipe.webhook_token,
      },
      body: JSON.stringify({ subject: 'Old token replay' }),
    });
    assert.equal(oldTokenHook.status, 403);

    // Clean up
    const delRes = await apiJson(`/api/automations/${pipe.id}`, { method: 'DELETE', token: userAToken });
    assert.equal(delRes.status, 200);
  });

  it('33. Tracks real-time per-provider RPM/TPM/24h token quotas, live cooldowns, custom limits, and isolation', async () => {
    const provRes = await apiJson('/api/providers', {
      method: 'POST',
      token: userAToken,
      body: {
        name: 'Quota Monitor OpenAI',
        vendor: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        apiKey: 'sk-quota-monitor-123456',
        defaultModel: 'gpt-4o-mini',
        models: ['gpt-4o-mini'],
        capabilities: ['chat'],
        priority: 35,
      },
    });
    assert.equal(provRes.status, 201);
    const provId = provRes.data.provider.id as string;

    const aliceRow = getDb().prepare('SELECT id FROM users WHERE email = ?').get('alice@example.com') as { id: string };
    // Insert 2 live logs inside the rolling 1-minute window (1 ok + 1 error) and 1 historical log 2h ago
    recordUsage(aliceRow.id, {
      providerName: 'Quota Monitor OpenAI',
      model: 'gpt-4o-mini',
      action: 'chat',
      latencyMs: 240,
      tokensIn: 400,
      tokensOut: 600,
      status: 'ok',
    });
    recordUsage(aliceRow.id, {
      providerName: 'Quota Monitor OpenAI',
      model: 'gpt-4o-mini',
      action: 'chat',
      latencyMs: 120,
      tokensIn: 0,
      tokensOut: 0,
      status: 'error',
    });
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    getDb()
      .prepare(
        `INSERT INTO usage_logs (id, user_id, provider_name, model, action, latency_ms, tokens_in, tokens_out, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run('usg_hist_quota_1', aliceRow.id, 'Quota Monitor OpenAI', 'gpt-4o-mini', 'chat', 180, 100, 200, 'ok', twoHoursAgo);

    // Simulate active rate-limit cooldown
    recordProviderFailure(provId, new Error('HTTP 429 rate limit exceeded'), { cooldownSeconds: 90, userId: aliceRow.id });

    const qRes = await apiJson('/api/providers/quotas', { token: userAToken });
    assert.equal(qRes.status, 200);
    const entry = (qRes.data.quotas as Array<Record<string, any>>).find((q) => q.providerId === provId);
    assert.ok(entry);
    assert.equal(entry.rpmUsed, 2);
    assert.equal(entry.tpmUsed, 1000);
    assert.equal(entry.dailyRequests, 3);
    assert.equal(entry.dailyTokensUsed, 1300);
    assert.equal(entry.errorCount24h, 1);
    assert.equal(entry.avgLatencyMs24h, 180);
    assert.ok(entry.cooldownRemainingSec > 0);
    assert.equal(entry.quotaStatus, 'cooldown');
    assert.ok(qRes.data.summary.totalRpmUsed >= 2);
    assert.ok(qRes.data.summary.cooldownCount >= 1);

    // Clear cooldown and set custom quota thresholds -> 1000 / 1200 TPM = 83.3% => near_limit
    clearUserProviderCooldowns(aliceRow.id);

    const invalidLimitRes = await apiJson(`/api/providers/${provId}/quotas`, {
      method: 'PUT',
      token: userAToken,
      body: { rpmLimit: 0, tpmLimit: 50, dailyTokenLimit: 100 },
    });
    assert.equal(invalidLimitRes.status, 400);

    const updateLimitRes = await apiJson(`/api/providers/${provId}/quotas`, {
      method: 'PUT',
      token: userAToken,
      body: { rpmLimit: 4, tpmLimit: 1200, dailyTokenLimit: 5000 },
    });
    assert.equal(updateLimitRes.status, 200);
    const updatedEntry = (updateLimitRes.data.quotas as Array<Record<string, any>>).find((q) => q.providerId === provId);
    assert.ok(updatedEntry);
    assert.equal(updatedEntry.rpmLimit, 4);
    assert.equal(updatedEntry.tpmLimit, 1200);
    assert.equal(updatedEntry.dailyTokenLimit, 5000);
    assert.equal(updatedEntry.customConfigured, true);
    assert.equal(updatedEntry.tpmPct, 83.3);
    assert.equal(updatedEntry.quotaStatus, 'near_limit');

    // Cross-user isolation check
    const isoQuotaUser = await apiJson('/api/auth/register', {
      method: 'POST',
      body: { email: 'quota-iso@example.com', password: 'strong-password-quota-1', name: 'QuotaIso' },
    });
    assert.equal(isoQuotaUser.status, 201);
    const isoPutRes = await apiJson(`/api/providers/${provId}/quotas`, {
      method: 'PUT',
      token: isoQuotaUser.data.token as string,
      body: { rpmLimit: 10, tpmLimit: 5000, dailyTokenLimit: 10000 },
    });
    assert.equal(isoPutRes.status, 404);

    // Clean up test provider
    const delRes = await apiJson(`/api/providers/${provId}`, { method: 'DELETE', token: userAToken });
    assert.equal(delRes.status, 200);
  });
});


