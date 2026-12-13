process.env.BERU_DB_PATH = ':memory:';
process.env.MASTER_KEY = 'beru-test-master-key-minimum-32-bytes!!';

import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { WebSocket } from 'ws';
import { createApp } from '../server.ts';
import { closeDb, getDb } from '../server/db.ts';
import { attachLiveVoiceWebSocket } from '../server/live-voice.ts';
import { isAllowedWebSocketOrigin } from '../server/security.ts';

let server: http.Server;
let baseUrl = '';
let wsBaseUrl = '';
let port = 0;
let userToken = '';

function makeReq(headers: Record<string, string | undefined>): http.IncomingMessage {
  return { headers } as unknown as http.IncomingMessage;
}

describe('Live voice WebSocket origin handling, status, and upgrade flow', () => {
  before(async () => {
    getDb();
    const app = createApp();
    server = http.createServer(app);
    attachLiveVoiceWebSocket(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Failed to bind test server');
    port = addr.port;
    baseUrl = `http://127.0.0.1:${port}`;
    wsBaseUrl = `ws://127.0.0.1:${port}`;

    const regRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Voice Tester',
        email: 'voicetester@beru.local',
        password: 'TestPassword123!',
      }),
    });
    const regData = (await regRes.json()) as { token?: string };
    assert.equal(regRes.status, 201);
    assert.ok(regData.token);
    userToken = regData.token;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    closeDb();
  });

  it('validates WebSocket origins for Cloud Run APP_URL, X-Forwarded-Host, Capacitor WebViews, and cross-origin attacks', () => {
    const prevAppUrl = process.env.APP_URL;
    try {
      process.env.APP_URL = 'https://ais-dev-ejd63huottxy6xccxj6an6-457537689571.asia-northeast1.run.app';

      assert.equal(isAllowedWebSocketOrigin(makeReq({ host: '127.0.0.1:3000' })), true);

      assert.equal(
        isAllowedWebSocketOrigin(
          makeReq({
            host: '127.0.0.1:3000',
            origin: 'https://ais-dev-ejd63huottxy6xccxj6an6-457537689571.asia-northeast1.run.app',
          })
        ),
        true
      );

      assert.equal(
        isAllowedWebSocketOrigin(
          makeReq({
            host: '127.0.0.1:3000',
            origin: 'https://ais-pre-ejd63huottxy6xccxj6an6-457537689571.asia-northeast1.run.app',
          })
        ),
        true
      );

      assert.equal(
        isAllowedWebSocketOrigin(
          makeReq({
            host: '127.0.0.1:3000',
            origin: 'https://evil.example',
          })
        ),
        false
      );

      assert.equal(
        isAllowedWebSocketOrigin(
          makeReq({
            host: '127.0.0.1:3000',
            origin: 'capacitor://localhost',
          })
        ),
        true
      );

      assert.equal(
        isAllowedWebSocketOrigin(
          makeReq({
            host: '127.0.0.1:3000',
            origin: 'ionic://localhost',
          })
        ),
        true
      );

      assert.equal(
        isAllowedWebSocketOrigin(
          makeReq({
            host: 'internal-backend:3000',
            'x-forwarded-host': 'proxy.internal, app.beru.dev',
            origin: 'https://app.beru.dev',
          })
        ),
        true
      );

      assert.equal(
        isAllowedWebSocketOrigin(
          makeReq({
            host: 'app.beru.dev',
            origin: 'https://evil.example',
          })
        ),
        false
      );

      assert.equal(
        isAllowedWebSocketOrigin(
          makeReq({
            host: '127.0.0.1:3000',
            origin: 'not-a-valid-url',
          })
        ),
        false
      );
    } finally {
      if (prevAppUrl === undefined) delete process.env.APP_URL;
      else process.env.APP_URL = prevAppUrl;
    }
  });

  it('returns voice capability booleans from /api/voice/status', async () => {
    const res = await fetch(`${baseUrl}/api/voice/status`, {
      headers: { Authorization: `Bearer ${userToken}` },
    });
    assert.equal(res.status, 200);
    const data = (await res.json()) as Record<string, unknown>;
    assert.equal(typeof data.geminiLive, 'boolean');
    assert.equal(typeof data.cloudTts, 'boolean');
    assert.equal(typeof data.cloudStt, 'boolean');
  });

  it('rejects unauthenticated /ws/live upgrades with 401 and unauthorized cross-origin upgrades with 403', async () => {
    const unauthStatus = await new Promise<number>((resolve, reject) => {
      const ws = new WebSocket(`${wsBaseUrl}/ws/live`, {
        headers: {
          Origin: 'http://localhost:3000',
        },
      });
      ws.once('unexpected-response', (_req, res) => {
        res.resume();
        resolve(res.statusCode || 0);
      });
      ws.once('open', () => {
        ws.close();
        reject(new Error('Expected 401 rejection for unauthenticated /ws/live'));
      });
      ws.once('error', () => {
        // handled by unexpected-response
      });
    });
    assert.equal(unauthStatus, 401);

    const forbiddenStatus = await new Promise<number>((resolve, reject) => {
      const ws = new WebSocket(`${wsBaseUrl}/ws/live?token=${encodeURIComponent(userToken)}`, {
        headers: {
          Host: `127.0.0.1:${port}`,
          Origin: 'https://evil.example',
        },
      });
      ws.once('unexpected-response', (_req, res) => {
        res.resume();
        resolve(res.statusCode || 0);
      });
      ws.once('open', () => {
        ws.close();
        reject(new Error('Expected 403 rejection for mismatched origin'));
      });
      ws.once('error', () => {
        // handled by unexpected-response
      });
    });
    assert.equal(forbiddenStatus, 403);
  });

  it('accepts authenticated /ws/live upgrades behind Cloud Run proxy headers', async () => {
    const prevAppUrl = process.env.APP_URL;
    process.env.APP_URL = 'https://ais-dev-ejd63huottxy6xccxj6an6-457537689571.asia-northeast1.run.app';
    try {
      const firstMsg = await new Promise<Record<string, unknown>>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Timed out waiting for /ws/live response')), 5000);
        const ws = new WebSocket(`${wsBaseUrl}/ws/live?token=${encodeURIComponent(userToken)}`, {
          headers: {
            Host: `127.0.0.1:${port}`,
            Origin: 'https://ais-dev-ejd63huottxy6xccxj6an6-457537689571.asia-northeast1.run.app',
          },
        });
        ws.once('unexpected-response', (_req, res) => {
          clearTimeout(timer);
          reject(new Error(`Unexpected HTTP status ${res.statusCode} on /ws/live`));
        });
        ws.once('message', (raw) => {
          clearTimeout(timer);
          const parsed = JSON.parse(String(raw)) as Record<string, unknown>;
          try {
            ws.close();
          } catch {
            // ignore
          }
          resolve(parsed);
        });
        ws.once('error', (err) => {
          clearTimeout(timer);
          reject(err);
        });
      });

      assert.ok(firstMsg.type === 'ready' || firstMsg.type === 'error');
      if (firstMsg.type === 'error') {
        assert.equal(firstMsg.fallbackRecommended, true);
      }
    } finally {
      if (prevAppUrl === undefined) delete process.env.APP_URL;
      else process.env.APP_URL = prevAppUrl;
    }
  });
});
