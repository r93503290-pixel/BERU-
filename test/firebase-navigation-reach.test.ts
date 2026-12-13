process.env.BERU_DB_PATH = ':memory:';
process.env.MASTER_KEY = 'beru-test-master-key-minimum-32-bytes!!';

import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createApp } from '../server.ts';
import { executeAgentReachChannel, PUBLIC_API_CATALOG } from '../server/agent-reach.ts';
import { AGENT_TOOL_CATALOG, validateAgentCall } from '../server/ai.ts';
import { closeDb, getDb } from '../server/db.ts';
import { ariseWakeWordService, parseWakeWordTrigger } from '../src/utils/ariseWakeWord.ts';
import {
  getFirebaseConfigStatus,
  validateFirebaseConfig,
} from '../src/utils/firebase.ts';
import {
  resolvePostSetupView,
  sanitizePostSetupWorkspaceStorage,
} from '../src/utils/navigationState.ts';

let server: http.Server;
let baseUrl = '';
let userToken = '';

async function apiJson(
  urlPath: string,
  opts: { method?: string; token?: string; body?: unknown } = {}
): Promise<{ status: number; data: Record<string, any> }> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  const res = await fetch(`${baseUrl}${urlPath}`, {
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
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Failed to bind test server');
  baseUrl = `http://127.0.0.1:${addr.port}`;

  const reg = await apiJson('/api/auth/register', {
    method: 'POST',
    body: {
      email: 'qa-verify@beru.test',
      name: 'QA Tester',
      password: 'BeruStrongPassword123!',
    },
  });
  assert.equal(reg.status, 201);
  userToken = reg.data.token;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  closeDb();
});

describe('Firebase verification, navigation fix, Arise wake-word & Agent Reach', () => {
  it('validates local firebase-applet-config.json and src/utils/firebase initialization', () => {
    const status = getFirebaseConfigStatus();
    assert.equal(status.valid, true, `Expected valid Firebase config, got errors: ${status.errors.join(', ')}`);
    assert.equal(status.initialized, true);
    assert.equal(status.projectId, 'gen-lang-client-0521023521');
    assert.equal(status.authDomain, 'gen-lang-client-0521023521.firebaseapp.com');
    assert.equal(status.hasOAuthClientId, true);

    const invalid = validateFirebaseConfig({ projectId: 'demo' });
    assert.equal(invalid.valid, false);
    assert.ok(invalid.errors.some((e) => e.includes('appId')));
    assert.ok(invalid.errors.some((e) => e.includes('apiKey')));

    const workspaceAuthSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/utils/googleWorkspaceAuth.ts'),
      'utf8'
    );
    assert.ok(workspaceAuthSrc.includes("from './firebase'"));
  });

  it('prevents stale settings view redirects post-setup and on auth reset', () => {
    assert.equal(
      resolvePostSetupView({ savedView: 'settings', forceChatView: true, hasPersonalGeminiKey: true }),
      'chat'
    );
    assert.equal(
      resolvePostSetupView({ savedView: 'settings', forceChatView: false, hasPersonalGeminiKey: false }),
      'chat'
    );
    assert.equal(
      resolvePostSetupView({ savedView: 'research', forceChatView: false, hasPersonalGeminiKey: true }),
      'research'
    );

    const backing = new Map<string, string>();
    backing.set('beru_ws_u1', JSON.stringify({ view: 'settings', agenticMode: true }));
    const mockStorage = {
      getItem: (k: string) => backing.get(k) ?? null,
      setItem: (k: string, v: string) => {
        backing.set(k, v);
      },
    };
    sanitizePostSetupWorkspaceStorage(mockStorage, 'u1');
    const sanitized = JSON.parse(backing.get('beru_ws_u1') || '{}') as { view: string; agenticMode: boolean };
    assert.equal(sanitized.view, 'chat');
    assert.equal(sanitized.agenticMode, true);

    const appSrc = fs.readFileSync(path.join(process.cwd(), 'src/App.tsx'), 'utf8');
    assert.ok(appSrc.includes('loadBootstrap({ forceChatView: true })'));
    assert.ok(appSrc.includes('sanitizePostSetupWorkspaceStorage'));
  });

  it('hardens Arise wake-word matching, command extraction, and listener state safety', () => {
    const exact = parseWakeWordTrigger('Arise', 'arise');
    assert.equal(exact.matched, true);
    assert.equal(exact.command, '');

    const withCmd = parseWakeWordTrigger('Hey, Arise check weather in Dhaka', 'arise');
    assert.equal(withCmd.matched, true);
    assert.equal(withCmd.command, 'check weather in Dhaka');

    assert.equal(parseWakeWordTrigger('The sun has arisen over Paris', 'arise').matched, false);
    assert.equal(parseWakeWordTrigger('sunrise alarm', 'arise').matched, false);

    // Must not falsely set isListening=true when SpeechRecognition/window is unavailable
    assert.equal(ariseWakeWordService.startListening(), false);
    assert.equal(ariseWakeWordService.getIsListening(), false);

    let receivedCommand = '';
    const unsub = ariseWakeWordService.addListener((detail) => {
      receivedCommand = detail.command;
    });
    ariseWakeWordService.simulateWakeWordTest('open github');
    unsub();
    assert.equal(receivedCommand, 'open github');
  });

  it('executes Agent Reach ordered fallback chain cleanly and blocks SSRF loopback targets', async () => {
    const chainResult = await executeAgentReachChannel(
      'reddit',
      'search',
      { query: 'beru ai' },
      undefined,
      [
        {
          toolName: 'reddit_public_json',
          execute: async () => {
            throw new Error('HTTP 429 Rate Limit');
          },
        },
        {
          toolName: 'jina_reddit_reader',
          execute: async () => {
            throw new Error('HTTP 403 Anti-Bot');
          },
        },
        {
          toolName: 'web_search_reddit_fallback',
          execute: async (args) => ({
            hits: [{ title: `Reddit discussion on ${args.query}`, url: 'https://www.reddit.com/r/LocalLLaMA/' }],
          }),
        },
      ]
    );

    assert.equal(chainResult.ok, true);
    assert.equal(chainResult.usedTool, 'web_search_reddit_fallback');
    assert.deepEqual(chainResult.fallbackTrace, [
      'reddit_public_json',
      'jina_reddit_reader',
      'web_search_reddit_fallback',
    ]);
    assert.equal(chainResult.errors?.length, 2);

    // SSRF guard must reject loopback URLs across both direct reader and Jina fallback
    const ssrfResult = await executeAgentReachChannel('web', 'read', {
      url: 'http://127.0.0.1:3000/api/health',
    });
    assert.equal(ssrfResult.usedTool !== 'ssrf_direct_page_reader', true);
    assert.equal(ssrfResult.usedTool !== 'jina_reader_antibot_fallback', true);
  });

  it('registers agent_reach and live_data tools and exposes authenticated API routes', async () => {
    assert.ok(AGENT_TOOL_CATALOG.some((t) => t.id === 'agent_reach'));
    assert.ok(AGENT_TOOL_CATALOG.some((t) => t.id === 'live_data'));
    assert.equal(validateAgentCall('agent_reach', { channel: 'github', query: 'react' }), '');
    assert.notEqual(validateAgentCall('agent_reach', {}), '');
    assert.equal(validateAgentCall('live_data', { apiId: 'open_meteo' }), '');

    const health = await apiJson('/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.data.firebaseConfigured, true);
    assert.equal(health.data.storage, 'node:sqlite');

    const agentsRes = await apiJson('/api/agents', { token: userToken });
    assert.equal(agentsRes.status, 200);
    assert.ok(agentsRes.data.toolCatalog.some((t: { id: string }) => t.id === 'agent_reach'));
    assert.ok(agentsRes.data.agents[0].tools.includes('agent_reach'));
    assert.ok(agentsRes.data.agents[0].tools.includes('live_data'));

    const apisRes = await apiJson('/api/public-apis', { token: userToken });
    assert.equal(apisRes.status, 200);
    assert.equal(apisRes.data.apis.length, PUBLIC_API_CATALOG.length);

    const badApiRes = await apiJson('/api/public-apis/nonexistent_api/fetch', {
      method: 'POST',
      token: userToken,
      body: { params: {} },
    });
    assert.equal(badApiRes.status, 400);
    assert.equal(badApiRes.data.ok, false);
  });
});
