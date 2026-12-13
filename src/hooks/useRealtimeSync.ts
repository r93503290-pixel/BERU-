import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch, getInMemoryAuthToken, SYNC_CLIENT_ID } from '../utils/api';
import type { RealtimeDevicePresence, RealtimeSyncState, SyncTelemetryStatus } from '../types';

export interface RealtimeEventPayload {
  type: string;
  sourceClientId?: string | null;
  ts?: string;
  clientTs?: number;
  [key: string]: unknown;
}

interface UseRealtimeSyncOptions {
  userId: string | null;
  onEvent: (event: RealtimeEventPayload) => void;
  onReconnectResync: () => void;
}

export function useRealtimeSync({ userId, onEvent, onReconnectResync }: UseRealtimeSyncOptions) {
  const [syncState, setSyncState] = useState<RealtimeSyncState>('connecting');
  const [connectedDevices, setConnectedDevices] = useState<RealtimeDevicePresence[]>([]);
  const [currentSessionId, setCurrentSessionId] = useState<string>('');
  const [lastEventAt, setLastEventAt] = useState<string | null>(null);
  const [currentLatencyMs, setCurrentLatencyMs] = useState<number | null>(null);
  const [telemetryVersion, setTelemetryVersion] = useState<number>(0);

  const onEventRef = useRef(onEvent);
  const onResyncRef = useRef(onReconnectResync);
  const wsRef = useRef<WebSocket | null>(null);
  const probeWaitersRef = useRef<Map<number, (latencyMs: number | null) => void>>(new Map());
  onEventRef.current = onEvent;
  onResyncRef.current = onReconnectResync;

  const persistSample = useCallback(async (status: SyncTelemetryStatus, latencyMs: number | null) => {
    try {
      await apiFetch('/api/sync/telemetry', {
        method: 'POST',
        body: JSON.stringify({
          clientId: SYNC_CLIENT_ID,
          status,
          latencyMs,
        }),
      });
      setTelemetryVersion((v) => v + 1);
    } catch {
      // ignore transient telemetry write errors
    }
  }, []);

  const probeSync = useCallback(async (): Promise<number | null> => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
      await persistSample(offline ? 'offline' : 'reconnecting', null);
      return null;
    }

    const pingTs = Date.now();
    return new Promise<number | null>((resolve) => {
      const timer = setTimeout(() => {
        probeWaitersRef.current.delete(pingTs);
        resolve(null);
      }, 4000);

      probeWaitersRef.current.set(pingTs, (latencyMs) => {
        clearTimeout(timer);
        resolve(latencyMs);
      });

      try {
        ws.send(JSON.stringify({ type: 'ping', ts: pingTs }));
      } catch {
        clearTimeout(timer);
        probeWaitersRef.current.delete(pingTs);
        resolve(null);
      }
    });
  }, [persistSample]);

  useEffect(() => {
    if (!userId) {
      setSyncState('offline');
      setConnectedDevices([]);
      setCurrentSessionId('');
      setCurrentLatencyMs(null);
      return;
    }

    let disposed = false;
    let ws: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let pingTimer: ReturnType<typeof setInterval> | null = null;
    let attempt = 0;
    let hadConnectedOnce = false;
    let revoked = false;
    let pingSeq = 0;

    const clearTimers = () => {
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (pingTimer) {
        clearInterval(pingTimer);
        pingTimer = null;
      }
    };

    const sendPing = () => {
      if (ws?.readyState !== WebSocket.OPEN) return;
      try {
        ws.send(JSON.stringify({ type: 'ping', ts: Date.now() }));
      } catch {
        // ignore
      }
    };

    const scheduleReconnect = () => {
      if (disposed || revoked) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        setSyncState('offline');
        void persistSample('offline', null);
        return;
      }
      setSyncState('reconnecting');
      void persistSample('reconnecting', null);
      const base = Math.min(20_000, 1000 * Math.pow(1.6, attempt));
      const jitter = Math.round(Math.random() * 400);
      attempt += 1;
      clearTimers();
      reconnectTimer = setTimeout(() => {
        connect();
      }, base + jitter);
    };

    const connect = () => {
      if (disposed || revoked) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        setSyncState('offline');
        return;
      }
      if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
        return;
      }

      setSyncState(hadConnectedOnce ? 'reconnecting' : 'connecting');

      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const token = getInMemoryAuthToken();
      const qs = new URLSearchParams({ clientId: SYNC_CLIENT_ID });
      if (token) qs.set('token', token);
      const url = `${proto}//${window.location.host}/ws/sync?${qs.toString()}`;

      try {
        ws = new WebSocket(url);
        wsRef.current = ws;
      } catch {
        scheduleReconnect();
        return;
      }

      ws.onopen = () => {
        if (disposed) {
          ws?.close();
          return;
        }
        const isReconnect = hadConnectedOnce;
        hadConnectedOnce = true;
        attempt = 0;
        pingSeq = 0;
        setSyncState('connected');
        if (isReconnect) {
          onResyncRef.current();
        }
        // Measure RTT immediately upon connection, then every 15 seconds
        sendPing();
        if (pingTimer) clearInterval(pingTimer);
        pingTimer = setInterval(sendPing, 15_000);
      };

      ws.onmessage = (msg) => {
        if (disposed) return;
        try {
          const data = JSON.parse(String(msg.data)) as RealtimeEventPayload;
          if (!data || typeof data.type !== 'string') return;

          if (data.type === 'pong') {
            if (typeof data.clientTs === 'number' && Number.isFinite(data.clientTs)) {
              const rttMs = Math.min(60_000, Math.max(1, Math.round(Date.now() - data.clientTs)));
              setCurrentLatencyMs(rttMs);

              const probeWaiter = probeWaitersRef.current.get(data.clientTs);
              if (probeWaiter) {
                probeWaitersRef.current.delete(data.clientTs);
                probeWaiter(rttMs);
                void persistSample('probe', rttMs);
              } else {
                // Persist initial connect sample and every 4th periodic heartbeat (~60s)
                if (pingSeq === 0 || pingSeq % 4 === 0) {
                  void persistSample('connected', rttMs);
                }
                pingSeq += 1;
              }
            }
            return;
          }

          setLastEventAt(data.ts || new Date().toISOString());

          if (data.type === 'sync:hello') {
            if (Array.isArray(data.devices)) {
              setConnectedDevices(data.devices as RealtimeDevicePresence[]);
            }
            if (typeof data.sessionId === 'string') {
              setCurrentSessionId(data.sessionId);
            }
            return;
          }

          if (data.type === 'presence:update') {
            if (Array.isArray(data.devices)) {
              setConnectedDevices(data.devices as RealtimeDevicePresence[]);
            }
            return;
          }

          if (data.type === 'auth:revoked') {
            revoked = true;
          }

          onEventRef.current(data);
        } catch {
          // ignore malformed messages
        }
      };

      ws.onclose = (ev) => {
        clearTimers();
        if (wsRef.current === ws) wsRef.current = null;
        ws = null;
        for (const [ts, resolve] of probeWaitersRef.current.entries()) {
          probeWaitersRef.current.delete(ts);
          resolve(null);
        }
        if (disposed) return;
        if (ev.code === 4001) {
          revoked = true;
          setSyncState('offline');
          onEventRef.current({ type: 'auth:revoked', reason: ev.reason || 'Session revoked' });
          return;
        }
        scheduleReconnect();
      };

      ws.onerror = () => {
        // close listener handles reconnect
      };
    };

    const handleOnline = () => {
      if (!disposed && !revoked) {
        attempt = 0;
        connect();
      }
    };

    const handleOffline = () => {
      clearTimers();
      setSyncState('offline');
      void persistSample('offline', null);
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    connect();

    return () => {
      disposed = true;
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      clearTimers();
      for (const [ts, resolve] of probeWaitersRef.current.entries()) {
        probeWaitersRef.current.delete(ts);
        resolve(null);
      }
      if (ws) {
        try {
          ws.close(1000, 'Component unmounted');
        } catch {
          // ignore
        }
        ws = null;
      }
      wsRef.current = null;
    };
  }, [userId, persistSample]);

  return {
    syncState,
    connectedDevices,
    currentSessionId,
    lastEventAt,
    currentLatencyMs,
    telemetryVersion,
    probeSync,
    clientId: SYNC_CLIENT_ID,
  };
}
