process.env.BERU_DB_PATH = ':memory:';
process.env.MASTER_KEY = 'beru-test-master-key-minimum-32-bytes!!';

import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { WebSocket } from 'ws';
import { createApp } from '../server.ts';
import { closeDb, getDb } from '../server/db.ts';
import { attachWebSocketServer, closeRealtimeServers } from '../server/realtime.ts';
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  dispatchUserNotification,
  isWithinQuietHours,
  resetVapidCacheForTests,
} from '../server/notifications.ts';

let server: http.Server;
let baseUrl = '';
let wsBaseUrl = '';

async function apiJson(
  path: string,
  opts: { method?: string; token?: string; cookie?: string; clientId?: string; origin?: string; body?: unknown } = {}
): Promise<{ status: number; data: Record<string, any>; setCookie?: string }> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  if (opts.cookie) headers.Cookie = opts.cookie;
  if (opts.clientId) headers['X-Sync-Client-Id'] = opts.clientId;
  if (opts.origin) headers.Origin = opts.origin;
  const res = await fetch(`${baseUrl}${path}`, {
    method: opts.method || 'GET',
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, any>;
  return {
    status: res.status,
    data,
    setCookie: res.headers.get('set-cookie') || undefined,
  };
}

function connectWs(
  token: string,
  clientId: string,
  opts: { origin?: string } = {}
): Promise<{ ws: WebSocket; events: Array<Record<string, any>>; waitFor: (pred: (ev: Record<string, any>) => boolean, ms?: number) => Promise<Record<string, any>> }> {
  return new Promise((resolve, reject) => {
    const url = `${wsBaseUrl}/ws/sync?clientId=${encodeURIComponent(clientId)}`;
    const ws = new WebSocket(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        ...(opts.origin ? { Origin: opts.origin } : {}),
      },
    });
    const events: Array<Record<string, any>> = [];
    const waiters: Array<{ pred: (ev: Record<string, any>) => boolean; done: (ev: Record<string, any>) => void }> = [];

    ws.on('message', (raw) => {
      try {
        const parsed = JSON.parse(String(raw)) as Record<string, any>;
        events.push(parsed);
        for (let i = waiters.length - 1; i >= 0; i--) {
          if (waiters[i].pred(parsed)) {
            const w = waiters[i];
            waiters.splice(i, 1);
            w.done(parsed);
          }
        }
      } catch {
        // ignore
      }
    });

    const waitFor = (pred: (ev: Record<string, any>) => boolean, ms = 3000) => {
      const existing = events.find(pred);
      if (existing) return Promise.resolve(existing);
      return new Promise<Record<string, any>>((res, rej) => {
        const timer = setTimeout(() => {
          rej(new Error(`Timed out waiting for WebSocket event (received: ${events.map((e) => e.type).join(', ')})`));
        }, ms);
        waiters.push({
          pred,
          done: (ev) => {
            clearTimeout(timer);
            res(ev);
          },
        });
      });
    };

    ws.once('open', () => resolve({ ws, events, waitFor }));
    ws.once('error', reject);
  });
}

before(async () => {
  getDb();
  const app = createApp();
  server = http.createServer(app);
  attachWebSocketServer(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Failed to bind test server');
  baseUrl = `http://127.0.0.1:${addr.port}`;
  wsBaseUrl = `ws://127.0.0.1:${addr.port}`;
});

after(async () => {
  closeRealtimeServers();
  resetVapidCacheForTests();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  closeDb();
});

describe('Auth sessions, real-time WebSocket sync & customizable push notifications', () => {
  it('supports profile edits, password updates, CSRF origin enforcement, and remote session revocation', async () => {
    const reg = await apiJson('/api/auth/register', {
      method: 'POST',
      body: { email: 'sync-alice@example.com', password: 'initial-password-1', name: 'Alice' },
    });
    assert.equal(reg.status, 201);
    const token1 = reg.data.token as string;
    const session1Id = reg.data.sessionId as string;
    assert.ok(session1Id);

    // Second login creates a second session
    const login2 = await apiJson('/api/auth/login', {
      method: 'POST',
      body: { email: 'sync-alice@example.com', password: 'initial-password-1' },
    });
    assert.equal(login2.status, 200);
    const token2 = login2.data.token as string;
    const session2Id = login2.data.sessionId as string;
    assert.notEqual(session1Id, session2Id);

    // Rejects cross-origin cookie mutation without Bearer token
    const cookieVal = `beru_session=${token1}`;
    const csrfBlocked = await apiJson('/api/auth/profile', {
      method: 'PATCH',
      cookie: cookieVal,
      origin: 'https://evil.example.com',
      body: { name: 'Attacker' },
    });
    assert.equal(csrfBlocked.status, 403);

    // Valid profile update
    const badAvatar = await apiJson('/api/auth/profile', {
      method: 'PATCH',
      token: token1,
      body: { name: 'Alice Updated', avatar_url: 'javascript:alert(1)' },
    });
    assert.equal(badAvatar.status, 400);

    const profOk = await apiJson('/api/auth/profile', {
      method: 'PATCH',
      token: token1,
      body: { name: 'Alice Updated', avatar_url: 'https://example.com/alice.png' },
    });
    assert.equal(profOk.status, 200);
    assert.equal(profOk.data.user.name, 'Alice Updated');

    // Sessions list shows both sessions and marks current
    const sessionsRes = await apiJson('/api/auth/sessions', { token: token1 });
    assert.equal(sessionsRes.status, 200);
    assert.equal(sessionsRes.data.sessions.length, 2);
    assert.equal(sessionsRes.data.sessions.find((s: any) => s.id === session1Id)?.current, true);

    // Cannot revoke current session via DELETE /:id
    const selfDelete = await apiJson(`/api/auth/sessions/${session1Id}`, {
      method: 'DELETE',
      token: token1,
    });
    assert.equal(selfDelete.status, 400);

    // Connect WebSocket for session2 so we can verify real-time revocation closes it
    const s2Sock = await connectWs(token2, 'tab_s2');
    await s2Sock.waitFor((e) => e.type === 'sync:hello');

    let closeCode = 0;
    const closedPromise = new Promise<void>((res) => {
      s2Sock.ws.once('close', (code) => {
        closeCode = code;
        res();
      });
    });

    const revoked = await apiJson(`/api/auth/sessions/${session2Id}`, {
      method: 'DELETE',
      token: token1,
    });
    assert.equal(revoked.status, 200);
    await s2Sock.waitFor((e) => e.type === 'auth:revoked');
    await closedPromise;
    assert.equal(closeCode, 4001);

    // Session 2 token is now unauthorized
    const staleRes = await apiJson('/api/bootstrap', { token: token2 });
    assert.equal(staleRes.status, 401);

    // Log in a third session, then change password with revokeOthers: true
    const login3 = await apiJson('/api/auth/login', {
      method: 'POST',
      body: { email: 'sync-alice@example.com', password: 'initial-password-1' },
    });
    assert.equal(login3.status, 200);
    const token3 = login3.data.token as string;

    const wrongPw = await apiJson('/api/auth/change-password', {
      method: 'POST',
      token: token1,
      body: { currentPassword: 'wrong-password', newPassword: 'new-strong-password-2', revokeOthers: true },
    });
    assert.equal(wrongPw.status, 401);

    const changed = await apiJson('/api/auth/change-password', {
      method: 'POST',
      token: token1,
      body: { currentPassword: 'initial-password-1', newPassword: 'new-strong-password-2', revokeOthers: true },
    });
    assert.equal(changed.status, 200);
    assert.equal(changed.data.revokedCount, 1);

    // token3 revoked, old password fails, new password works
    assert.equal((await apiJson('/api/bootstrap', { token: token3 })).status, 401);
    assert.equal(
      (await apiJson('/api/auth/login', {
        method: 'POST',
        body: { email: 'sync-alice@example.com', password: 'initial-password-1' },
      })).status,
      401
    );
    const newLogin = await apiJson('/api/auth/login', {
      method: 'POST',
      body: { email: 'sync-alice@example.com', password: 'new-strong-password-2' },
    });
    assert.equal(newLogin.status, 200);
  });

  it('rejects unauthorized WebSocket upgrades and syncs user mutations only to same-user tabs', async () => {
    await assert.rejects(() => connectWs('', 'no_auth'));
    await assert.rejects(() => connectWs('invalid-token-value', 'bad_auth'));

    const regA = await apiJson('/api/auth/register', {
      method: 'POST',
      body: { email: 'ws-a@example.com', password: 'ws-password-1', name: 'WS User A' },
    });
    const regB = await apiJson('/api/auth/register', {
      method: 'POST',
      body: { email: 'ws-b@example.com', password: 'ws-password-2', name: 'WS User B' },
    });
    const tokenA = regA.data.token as string;
    const tokenB = regB.data.token as string;

    const sockA1 = await connectWs(tokenA, 'client_a1');
    const sockA2 = await connectWs(tokenA, 'client_a2');
    const sockB1 = await connectWs(tokenB, 'client_b1');

    const helloA1 = await sockA1.waitFor((e) => e.type === 'sync:hello');
    const helloA2 = await sockA2.waitFor((e) => e.type === 'sync:hello');
    await sockB1.waitFor((e) => e.type === 'sync:hello');

    assert.equal(helloA1.clientId, 'client_a1');
    assert.equal(helloA2.connectedDevices, 2);

    // Cross-origin WS upgrade blocked
    await assert.rejects(() => connectWs(tokenA, 'evil_tab', { origin: 'https://evil.example.com' }));

    // Mutate folder from client_a1 -> client_a2 gets folder:upsert, client_a1 is excluded, user B gets nothing
    const folderRes = await apiJson('/api/folders', {
      method: 'POST',
      token: tokenA,
      clientId: 'client_a1',
      body: { name: 'Synced Research' },
    });
    assert.equal(folderRes.status, 201);

    const syncedFolderEv = await sockA2.waitFor(
      (e) => e.type === 'folder:upsert' && e.folder?.id === folderRes.data.folder.id
    );
    assert.equal(syncedFolderEv.folder.name, 'Synced Research');
    assert.equal(
      sockA1.events.some((e) => e.type === 'folder:upsert' && e.folder?.id === folderRes.data.folder.id),
      false
    );

    // Mutate memory & settings from client_a1 -> synced to client_a2
    const memRes = await apiJson('/api/memories', {
      method: 'POST',
      token: tokenA,
      clientId: 'client_a1',
      body: { content: 'Sync check across devices', pinned: true },
    });
    assert.equal(memRes.status, 201);
    const syncedMemEv = await sockA2.waitFor(
      (e) => e.type === 'memory:upsert' && e.memory?.id === memRes.data.memory.id
    );
    assert.equal(syncedMemEv.memory.content, 'Sync check across devices');

    const setRes = await apiJson('/api/settings', {
      method: 'PUT',
      token: tokenA,
      clientId: 'client_a1',
      body: { theme: 'light' },
    });
    assert.equal(setRes.status, 200);
    const syncedSetEv = await sockA2.waitFor((e) => e.type === 'settings:updated');
    assert.equal(syncedSetEv.settings.theme, 'light');

    // User B must never receive User A's data deltas
    assert.equal(
      sockB1.events.some((e) => e.type === 'folder:upsert' || e.type === 'memory:upsert' || e.type === 'settings:updated'),
      false
    );

    sockA1.ws.close();
    sockA2.ws.close();
    sockB1.ws.close();
  });

  it('evaluates quiet hours accurately and manages customizable push preferences, subscriptions, and inbox notifications', async () => {
    // Quiet hours unit checks (overnight & daytime with timezone offset)
    const overnightPrefs = {
      ...DEFAULT_NOTIFICATION_PREFERENCES,
      quietHoursEnabled: true,
      quietStart: '22:00',
      quietEnd: '07:00',
      timezoneOffsetMin: 0,
    };
    assert.equal(isWithinQuietHours(overnightPrefs, new Date('2026-12-06T23:30:00.000Z')), true);
    assert.equal(isWithinQuietHours(overnightPrefs, new Date('2026-12-06T03:15:00.000Z')), true);
    assert.equal(isWithinQuietHours(overnightPrefs, new Date('2026-12-06T12:00:00.000Z')), false);

    // UTC-5 (getTimezoneOffset = +300) at 15:00 UTC is 10:00 AM local -> inside daytime 09:00..12:00
    const daytimeEstPrefs = {
      ...DEFAULT_NOTIFICATION_PREFERENCES,
      quietHoursEnabled: true,
      quietStart: '09:00',
      quietEnd: '12:00',
      timezoneOffsetMin: 300,
    };
    assert.equal(isWithinQuietHours(daytimeEstPrefs, new Date('2026-12-06T15:00:00.000Z')), true);
    assert.equal(isWithinQuietHours(daytimeEstPrefs, new Date('2026-12-06T18:00:00.000Z')), false);

    const reg = await apiJson('/api/auth/register', {
      method: 'POST',
      body: { email: 'notif-user@example.com', password: 'notif-password-1', name: 'Notif User' },
    });
    assert.equal(reg.status, 201);
    const token = reg.data.token as string;
    const userId = reg.data.user.id as string;

    const sock = await connectWs(token, 'notif_tab');
    await sock.waitFor((e) => e.type === 'sync:hello');

    // VAPID public key & push subscription lifecycle
    const vapidRes = await apiJson('/api/notifications/vapid-public-key', { token });
    assert.equal(vapidRes.status, 200);
    assert.ok(typeof vapidRes.data.publicKey === 'string' && vapidRes.data.publicKey.length > 20);

    const badSub = await apiJson('/api/notifications/subscribe', {
      method: 'POST',
      token,
      body: { subscription: { endpoint: 'ftp://invalid-endpoint', keys: { p256dh: 'abc', auth: 'def' } } },
    });
    assert.equal(badSub.status, 400);

    const subRes = await apiJson('/api/notifications/subscribe', {
      method: 'POST',
      token,
      body: {
        deviceLabel: 'Chrome on Linux',
        subscription: {
          endpoint: 'https://fcm.googleapis.com/fcm/send/example-test-sub-1',
          keys: { p256dh: 'test-p256dh-key', auth: 'test-auth-secret' },
        },
      },
    });
    assert.equal(subRes.status, 201);
    assert.equal(subRes.data.subscriptions.length, 1);

    // Customize preferences: disable chat_replies, enable always-active quiet window 00:00-23:59 except force/test
    const prefsRes = await apiJson('/api/notifications/preferences', {
      method: 'PUT',
      token,
      body: {
        soundEnabled: false,
        categories: {
          chat_replies: { enabled: false, push: false, inApp: false },
          automations: { enabled: true, push: true, inApp: true },
        },
      },
    });
    assert.equal(prefsRes.status, 200);
    assert.equal(prefsRes.data.preferences.soundEnabled, false);
    assert.equal(prefsRes.data.preferences.categories.chat_replies.enabled, false);

    // Disabled category should not record or dispatch
    const skipped = await dispatchUserNotification(userId, {
      category: 'chat_replies',
      title: 'Ignored reply',
      body: 'Should be skipped because chat_replies is disabled',
    });
    assert.equal(skipped.recorded, false);

    // Test notification endpoint broadcasts over WS and records unread notification
    const testRes = await apiJson('/api/notifications/test', {
      method: 'POST',
      token,
      body: { category: 'automations', title: 'Pipeline Alert', body: 'Nightly report finished' },
    });
    assert.equal(testRes.status, 200);
    assert.equal(testRes.data.recorded, true);

    const notifWs = await sock.waitFor((e) => e.type === 'notification:created');
    assert.equal(notifWs.notification.title, 'Pipeline Alert');
    assert.equal(notifWs.playSound, false);

    const inbox = await apiJson('/api/notifications', { token });
    assert.equal(inbox.status, 200);
    assert.ok(inbox.data.unreadCount >= 1);
    const createdNotifId = testRes.data.notification.id as string;

    const markOne = await apiJson(`/api/notifications/${createdNotifId}/read`, {
      method: 'PATCH',
      token,
    });
    assert.equal(markOne.status, 200);

    const markAll = await apiJson('/api/notifications/read-all', { method: 'POST', token });
    assert.equal(markAll.status, 200);

    const afterReadAll = await apiJson('/api/notifications', { token });
    assert.equal(afterReadAll.data.unreadCount, 0);

    const cleared = await apiJson('/api/notifications', { method: 'DELETE', token });
    assert.equal(cleared.status, 200);
    assert.equal((await apiJson('/api/notifications', { token })).data.notifications.length, 0);

    const unsub = await apiJson('/api/notifications/subscribe', {
      method: 'DELETE',
      token,
      body: { endpoint: 'https://fcm.googleapis.com/fcm/send/example-test-sub-1' },
    });
    assert.equal(unsub.status, 200);
    assert.equal(unsub.data.subscriptions.length, 0);

    sock.ws.close();
  });

  it('echoes ping clientTs over WebSocket and aggregates 24-hour sync latency & stability telemetry per user', async () => {
    const regA = await apiJson('/api/auth/register', {
      method: 'POST',
      body: { email: 'telemetry-a@example.com', password: 'telemetry-pass-1', name: 'Telemetry A' },
    });
    const regB = await apiJson('/api/auth/register', {
      method: 'POST',
      body: { email: 'telemetry-b@example.com', password: 'telemetry-pass-2', name: 'Telemetry B' },
    });
    assert.equal(regA.status, 201);
    assert.equal(regB.status, 201);
    const tokenA = regA.data.token as string;
    const tokenB = regB.data.token as string;

    const sockA = await connectWs(tokenA, 'telemetry_tab_a');
    await sockA.waitFor((e) => e.type === 'sync:hello');

    // WebSocket ping should echo clientTs back in pong for exact client RTT computation
    const pingTs = 1765160000123;
    sockA.ws.send(JSON.stringify({ type: 'ping', ts: pingTs }));
    const pongEv = await sockA.waitFor((e) => e.type === 'pong' && e.clientTs === pingTs);
    assert.equal(pongEv.clientTs, pingTs);

    // Input validation
    const badStatus = await apiJson('/api/sync/telemetry', {
      method: 'POST',
      token: tokenA,
      body: { status: 'invalid_state', latencyMs: 12 },
    });
    assert.equal(badStatus.status, 400);

    const badLatency = await apiJson('/api/sync/telemetry', {
      method: 'POST',
      token: tokenA,
      body: { status: 'probe', latencyMs: 999_999 },
    });
    assert.equal(badLatency.status, 400);

    // Record valid samples: 2 probes + 1 reconnecting event -> 4 total samples (including WS sync:hello 'connected')
    const p1 = await apiJson('/api/sync/telemetry', {
      method: 'POST',
      token: tokenA,
      clientId: 'telemetry_tab_a',
      body: { status: 'probe', latencyMs: 18 },
    });
    const p2 = await apiJson('/api/sync/telemetry', {
      method: 'POST',
      token: tokenA,
      clientId: 'telemetry_tab_a',
      body: { status: 'probe', latencyMs: 42 },
    });
    const p3 = await apiJson('/api/sync/telemetry', {
      method: 'POST',
      token: tokenA,
      clientId: 'telemetry_tab_a',
      body: { status: 'reconnecting', latencyMs: null },
    });
    assert.equal(p1.status, 201);
    assert.equal(p2.status, 201);
    assert.equal(p3.status, 201);

    const reportA = await apiJson('/api/sync/telemetry', { token: tokenA });
    assert.equal(reportA.status, 200);
    const telA = reportA.data.telemetry;
    assert.equal(telA.windowHours, 24);
    assert.equal(telA.hourly.length, 24);
    assert.equal(telA.avgLatencyMs, 30);
    assert.equal(telA.currentLatencyMs, 42);
    assert.equal(telA.reconnectCount, 1);
    assert.equal(telA.totalSamples, 4);
    assert.equal(telA.stabilityPct, 75);

    // User B must not see User A's sync telemetry
    const reportB = await apiJson('/api/sync/telemetry', { token: tokenB });
    assert.equal(reportB.status, 200);
    assert.equal(reportB.data.telemetry.totalSamples, 0);

    sockA.ws.close();
  });
});

