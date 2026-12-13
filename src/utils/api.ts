import { getInMemoryWorkspaceAccessToken } from './googleWorkspaceAuth';

const LEGACY_TOKEN_STORAGE_KEY = 'beru_session_token_v1';

// Purge any legacy client-stored bearer tokens so session secrets never persist in Web Storage.
try {
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.removeItem(LEGACY_TOKEN_STORAGE_KEY);
  }
} catch {
  // ignore storage restriction errors
}

function createSyncClientId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return `tab_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
    }
  } catch {
    // fallback below
  }
  return `tab_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export const SYNC_CLIENT_ID = createSyncClientId();

let inMemoryBearerToken = '';

export function setInMemoryAuthToken(token: string) {
  inMemoryBearerToken = token || '';
}

export function getInMemoryAuthToken(): string {
  return inMemoryBearerToken;
}

export function getAuthHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    'X-Sync-Client-Id': SYNC_CLIENT_ID,
    'X-Requested-With': 'BeruFetch',
  };
  if (inMemoryBearerToken) {
    headers.Authorization = `Bearer ${inMemoryBearerToken}`;
  }
  const googleToken = getInMemoryWorkspaceAccessToken();
  if (googleToken) {
    headers['X-Google-Access-Token'] = googleToken;
  }
  return headers;
}

export async function apiFetch<T = unknown>(endpoint: string, opts: RequestInit = {}): Promise<T> {
  const res = await fetch(endpoint, {
    credentials: 'include',
    ...opts,
    headers: {
      'Content-Type': 'application/json',
      ...getAuthHeaders(),
      ...(opts.headers || {}),
    },
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) {
    if (res.status === 401 && !endpoint.startsWith('/api/auth/')) {
      setInMemoryAuthToken('');
    }
    const err = new Error(data.error || `Request failed (HTTP ${res.status})`) as Error & {
      status?: number;
      data?: unknown;
    };
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

export async function streamSse(
  endpoint: string,
  body: unknown,
  onEvent: (ev: Record<string, unknown>) => void,
  signal?: AbortSignal
): Promise<void> {
  const res = await fetch(endpoint, {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...getAuthHeaders(),
    },
    body: JSON.stringify(body),
    signal,
  });

  if (!res.ok) {
    if (res.status === 401) {
      setInMemoryAuthToken('');
    }
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  if (!res.body) {
    throw new Error('Streaming is unavailable in this browser.');
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const flushFrame = (frame: string) => {
    const lines = frame.split('\n').filter((l) => l.startsWith('data:'));
    for (const line of lines) {
      const payload = line.slice(5).trim();
      if (!payload) continue;
      try {
        const parsed = JSON.parse(payload) as Record<string, unknown>;
        onEvent(parsed);
      } catch {
        // ignore malformed chunk
      }
    }
  };

  while (true) {
    const { value, done } = await reader.read();
    if (done) {
      buffer += decoder.decode();
      if (buffer.trim()) {
        flushFrame(buffer.replace(/\r\n/g, '\n'));
      }
      break;
    }
    buffer = (buffer + decoder.decode(value, { stream: true })).replace(/\r\n/g, '\n');
    let idx: number;
    while ((idx = buffer.indexOf('\n\n')) !== -1) {
      const frame = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      flushFrame(frame);
    }
  }
}
