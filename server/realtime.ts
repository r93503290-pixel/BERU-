import type http from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import { hashToken } from './crypto.ts';
import { getSessionAuth, nowIso, recordSyncTelemetry } from './db.ts';
import { isAllowedWebSocketOrigin, parseCookies, parseDeviceLabel } from './security.ts';

export interface RealtimeDevicePresence {
  clientId: string;
  sessionId: string;
  deviceLabel: string;
  connectedAt: string;
}

export interface SyncEvent {
  type: string;
  [key: string]: unknown;
}

interface RealtimeClient {
  clientId: string;
  sessionId: string;
  userId: string;
  deviceLabel: string;
  connectedAt: string;
  ws: WebSocket;
  isAlive: boolean;
}

const clientsByUser = new Map<string, Set<RealtimeClient>>();
const activeWss = new Set<WebSocketServer>();
let heartbeatTimer: ReturnType<typeof setInterval> | null = null;

function ensureHeartbeat(): void {
  if (heartbeatTimer) return;
  heartbeatTimer = setInterval(() => {
    for (const set of clientsByUser.values()) {
      for (const client of set) {
        if (!client.isAlive) {
          try {
            client.ws.terminate();
          } catch {
            // ignore
          }
          continue;
        }
        client.isAlive = false;
        try {
          client.ws.ping();
        } catch {
          // ignore
        }
      }
    }
  }, 25_000);
  if (typeof heartbeatTimer.unref === 'function') heartbeatTimer.unref();
}

export function getUserPresence(userId: string): RealtimeDevicePresence[] {
  const set = clientsByUser.get(userId);
  if (!set) return [];
  const list: RealtimeDevicePresence[] = [];
  for (const c of set) {
    if (c.ws.readyState === WebSocket.OPEN) {
      list.push({
        clientId: c.clientId,
        sessionId: c.sessionId,
        deviceLabel: c.deviceLabel,
        connectedAt: c.connectedAt,
      });
    }
  }
  return list;
}

export function broadcastToUser(
  userId: string,
  event: SyncEvent,
  opts?: { excludeClientId?: string }
): number {
  const set = clientsByUser.get(userId);
  if (!set || set.size === 0) return 0;
  const payload = JSON.stringify({
    ...event,
    ts: nowIso(),
    sourceClientId: opts?.excludeClientId || null,
  });
  let sent = 0;
  for (const client of set) {
    if (opts?.excludeClientId && client.clientId === opts.excludeClientId) continue;
    if (client.ws.readyState === WebSocket.OPEN) {
      try {
        client.ws.send(payload);
        sent++;
      } catch {
        // ignore broken socket write
      }
    }
  }
  return sent;
}

export function disconnectSessionSockets(userId: string, sessionIds: string[], reason = 'Session revoked'): void {
  if (!sessionIds.length) return;
  const target = new Set(sessionIds);
  const set = clientsByUser.get(userId);
  if (!set) return;
  for (const client of Array.from(set)) {
    if (!target.has(client.sessionId)) continue;
    try {
      if (client.ws.readyState === WebSocket.OPEN) {
        client.ws.send(JSON.stringify({ type: 'auth:revoked', reason, ts: nowIso() }));
      }
      client.ws.close(4001, reason);
    } catch {
      // ignore
    }
  }
}

export function attachWebSocketServer(httpServer: http.Server): WebSocketServer {
  const wss = new WebSocketServer({ noServer: true });
  activeWss.add(wss);
  ensureHeartbeat();

  httpServer.on('upgrade', (req, socket, head) => {
    let url: URL;
    try {
      url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    } catch {
      socket.destroy();
      return;
    }

    if (url.pathname !== '/ws/sync') {
      return;
    }

    if (!isAllowedWebSocketOrigin(req)) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }

    const cookies = parseCookies(typeof req.headers.cookie === 'string' ? req.headers.cookie : undefined);
    const authHeader = typeof req.headers.authorization === 'string' ? req.headers.authorization : '';
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const queryToken = url.searchParams.get('token')?.trim() || '';
    const token = bearer || cookies.beru_session || queryToken;

    if (!token) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }

    const auth = getSessionAuth(hashToken(token));
    if (!auth) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }

    const clientId = url.searchParams.get('clientId')?.trim().slice(0, 80) || `tab_${Date.now().toString(36)}`;
    const deviceLabel = parseDeviceLabel(typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : '');

    wss.handleUpgrade(req, socket, head, (ws) => {
      const client: RealtimeClient = {
        clientId,
        sessionId: auth.sessionId,
        userId: auth.user.id,
        deviceLabel,
        connectedAt: nowIso(),
        ws,
        isAlive: true,
      };

      let userSet = clientsByUser.get(auth.user.id);
      if (!userSet) {
        userSet = new Set();
        clientsByUser.set(auth.user.id, userSet);
      }
      userSet.add(client);

      const presence = getUserPresence(auth.user.id);
      ws.send(
        JSON.stringify({
          type: 'sync:hello',
          clientId,
          sessionId: auth.sessionId,
          connectedDevices: presence.length,
          devices: presence,
          ts: nowIso(),
        })
      );

      broadcastToUser(
        auth.user.id,
        {
          type: 'presence:update',
          connectedDevices: presence.length,
          devices: presence,
        },
        { excludeClientId: clientId }
      );

      recordSyncTelemetry(auth.user.id, {
        clientId,
        status: 'connected',
      });

      ws.on('pong', () => {
        client.isAlive = true;
      });

      ws.on('message', (raw) => {
        client.isAlive = true;
        try {
          const msg = JSON.parse(String(raw)) as { type?: string; ts?: unknown };
          if (msg.type === 'ping') {
            const clientTs = typeof msg.ts === 'number' && Number.isFinite(msg.ts) ? msg.ts : undefined;
            ws.send(
              JSON.stringify({
                type: 'pong',
                ts: nowIso(),
                ...(clientTs !== undefined ? { clientTs } : {}),
              })
            );
          }
        } catch {
          // ignore non-JSON frames
        }
      });

      ws.on('close', (code) => {
        const set = clientsByUser.get(auth.user.id);
        if (set) {
          set.delete(client);
          if (set.size === 0) clientsByUser.delete(auth.user.id);
        }
        if (code !== 1000 && code !== 1001 && code !== 4001) {
          recordSyncTelemetry(auth.user.id, {
            clientId,
            status: 'reconnecting',
          });
        }
        const nextPresence = getUserPresence(auth.user.id);
        broadcastToUser(auth.user.id, {
          type: 'presence:update',
          connectedDevices: nextPresence.length,
          devices: nextPresence,
        });
      });

      ws.on('error', () => {
        // handled via close
      });
    });
  });

  httpServer.once('close', () => {
    activeWss.delete(wss);
    try {
      wss.close();
    } catch {
      // ignore
    }
  });

  return wss;
}

export function closeRealtimeServers(): void {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
  for (const set of clientsByUser.values()) {
    for (const c of set) {
      try {
        c.ws.terminate();
      } catch {
        // ignore
      }
    }
  }
  clientsByUser.clear();
  for (const wss of activeWss) {
    try {
      wss.close();
    } catch {
      // ignore
    }
  }
  activeWss.clear();
}
