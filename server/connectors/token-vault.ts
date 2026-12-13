import { decryptSecret, encryptSecret, tryDecryptSecret } from '../crypto.ts';
import { getDb, nowIso, safeJsonParse, uid } from '../db.ts';
import type { ConnectorAuthType, ConnectorCredentials } from './types.ts';

export interface StoredConnectorConnection {
  id: string;
  user_id: string;
  connector_id: string;
  account_label: string;
  account_email: string;
  auth_type: ConnectorAuthType;
  scopes: string[];
  expires_at: string;
  status: 'connected' | 'expired' | 'error' | 'disconnected';
  last_error: string;
  last_refreshed_at: string;
  has_credentials: boolean;
  has_refresh_token: boolean;
  created_at: string;
  updated_at: string;
}

interface ConnectionRow {
  id: string;
  user_id: string;
  connector_id: string;
  account_label: string;
  account_email: string;
  auth_type: string;
  encrypted_credentials: string;
  scopes_json: string;
  expires_at: string;
  status: string;
  last_error: string;
  last_refreshed_at: string;
  created_at: string;
  updated_at: string;
}

function rowToSummary(row: ConnectionRow): StoredConnectorConnection {
  const credsResult = row.encrypted_credentials
    ? tryDecryptSecret(row.encrypted_credentials)
    : ({ ok: true, value: '' } as const);
  const parsedCreds =
    credsResult.ok && credsResult.value
      ? safeJsonParse<ConnectorCredentials>(credsResult.value, {})
      : {};
  const decryptFailed = Boolean(row.encrypted_credentials) && !credsResult.ok;

  return {
    id: row.id,
    user_id: row.user_id,
    connector_id: row.connector_id,
    account_label: row.account_label,
    account_email: row.account_email,
    auth_type: (row.auth_type || 'oauth2') as ConnectorAuthType,
    scopes: safeJsonParse<string[]>(row.scopes_json, []),
    expires_at: row.expires_at,
    status: decryptFailed
      ? 'error'
      : ((row.status || 'connected') as StoredConnectorConnection['status']),
    last_error: decryptFailed
      ? 'Stored connector credentials could not be decrypted. Please reconnect.'
      : row.last_error,
    last_refreshed_at: row.last_refreshed_at,
    has_credentials: Boolean(row.encrypted_credentials) && credsResult.ok,
    has_refresh_token: Boolean(parsedCreds.refreshToken),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function saveConnectorConnection(
  userId: string,
  input: {
    connectorId: string;
    authType: ConnectorAuthType;
    accountLabel?: string;
    accountEmail?: string;
    scopes?: string[];
    expiresAt?: string;
    credentials: ConnectorCredentials;
  }
): StoredConnectorConnection {
  const d = getDb();
  const ts = nowIso();
  const existing = d
    .prepare('SELECT id, encrypted_credentials FROM connector_connections WHERE user_id = ? AND connector_id = ?')
    .get(userId, input.connectorId) as { id: string; encrypted_credentials: string } | undefined;

  let mergedCreds: ConnectorCredentials = { ...input.credentials };
  if (existing?.encrypted_credentials) {
    const prevDec = tryDecryptSecret(existing.encrypted_credentials);
    if (prevDec.ok && prevDec.value) {
      const prev = safeJsonParse<ConnectorCredentials>(prevDec.value, {});
      mergedCreds = {
        ...prev,
        ...Object.fromEntries(
          Object.entries(input.credentials).filter(([, v]) => v !== undefined && v !== '')
        ),
      };
    }
  }

  const encrypted = encryptSecret(JSON.stringify(mergedCreds));
  const id = existing?.id || uid('con');
  const label = (input.accountLabel || input.accountEmail || input.connectorId).trim().slice(0, 140);
  const email = (input.accountEmail || '').trim().slice(0, 180);
  const scopesJson = JSON.stringify(Array.isArray(input.scopes) ? input.scopes : []);
  const expiresAt = (input.expiresAt || mergedCreds.expiresAt || '').trim();

  d.prepare(
    `INSERT INTO connector_connections (
       id, user_id, connector_id, account_label, account_email, auth_type,
       encrypted_credentials, scopes_json, expires_at, status, last_error, last_refreshed_at, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'connected', '', ?, ?, ?)
     ON CONFLICT(user_id, connector_id) DO UPDATE SET
       account_label = excluded.account_label,
       account_email = excluded.account_email,
       auth_type = excluded.auth_type,
       encrypted_credentials = excluded.encrypted_credentials,
       scopes_json = excluded.scopes_json,
       expires_at = excluded.expires_at,
       status = 'connected',
       last_error = '',
       last_refreshed_at = excluded.last_refreshed_at,
       updated_at = excluded.updated_at`
  ).run(id, userId, input.connectorId, label, email, input.authType, encrypted, scopesJson, expiresAt, ts, ts, ts);

  const row = d
    .prepare('SELECT * FROM connector_connections WHERE user_id = ? AND connector_id = ?')
    .get(userId, input.connectorId) as unknown as ConnectionRow;
  return rowToSummary(row);
}

export function listUserConnectorConnections(userId: string): StoredConnectorConnection[] {
  const rows = getDb()
    .prepare('SELECT * FROM connector_connections WHERE user_id = ? ORDER BY updated_at DESC')
    .all(userId) as unknown as ConnectionRow[];
  return rows.map(rowToSummary);
}

export function getConnectorConnection(userId: string, connectorId: string): StoredConnectorConnection | null {
  const row = getDb()
    .prepare('SELECT * FROM connector_connections WHERE user_id = ? AND connector_id = ?')
    .get(userId, connectorId) as unknown as ConnectionRow | undefined;
  return row ? rowToSummary(row) : null;
}

export function deleteConnectorConnection(userId: string, connectorId: string): boolean {
  const res = getDb()
    .prepare('DELETE FROM connector_connections WHERE user_id = ? AND connector_id = ?')
    .run(userId, connectorId);
  return Number(res.changes || 0) > 0;
}

/**
 * Resolve decrypted credentials for a connector, automatically refreshing OAuth2 tokens
 * when `expires_at` is near/past and `refreshToken` + `tokenUrl` + `clientId` are configured.
 */
export async function getValidConnectorCredentials(
  userId: string,
  connectorId: string,
  opts?: { fetchImpl?: typeof fetch; runtimeGoogleAccessToken?: string }
): Promise<ConnectorCredentials> {
  const d = getDb();
  const candidateIds =
    connectorId === 'google_sheets' || connectorId === 'google_drive'
      ? [connectorId, 'google_workspace']
      : [connectorId];

  let matchedRow: ConnectionRow | undefined;
  for (const cid of candidateIds) {
    const row = d
      .prepare('SELECT * FROM connector_connections WHERE user_id = ? AND connector_id = ?')
      .get(userId, cid) as unknown as ConnectionRow | undefined;
    if (row) {
      matchedRow = row;
      break;
    }
  }

  let creds: ConnectorCredentials = {};
  if (matchedRow?.encrypted_credentials) {
    const dec = tryDecryptSecret(matchedRow.encrypted_credentials);
    if (!dec.ok) {
      throw new Error(`Connector "${connectorId}" credentials could not be decrypted. Please reconnect.`);
    }
    creds = safeJsonParse<ConnectorCredentials>(dec.value, {});
  }

  if (opts?.runtimeGoogleAccessToken) {
    creds = { ...creds, accessToken: opts.runtimeGoogleAccessToken };
  }

  // Auto-refresh OAuth2 token when expiring within 90s and refresh metadata is available
  const expiresMs = matchedRow?.expires_at ? new Date(matchedRow.expires_at).getTime() : 0;
  const nearExpiry = expiresMs > 0 && Date.now() >= expiresMs - 90_000;
  if (
    matchedRow &&
    nearExpiry &&
    !opts?.runtimeGoogleAccessToken &&
    creds.refreshToken &&
    creds.tokenUrl
  ) {
    const fetcher = opts?.fetchImpl || fetch;
    try {
      const form = new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: creds.refreshToken,
      });
      if (creds.clientId) form.set('client_id', creds.clientId);
      if (creds.clientSecret) form.set('client_secret', creds.clientSecret);

      const res = await fetcher(creds.tokenUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form.toString(),
        signal: AbortSignal.timeout(10_000),
      });
      const json = (await res.json().catch(() => ({}))) as {
        access_token?: string;
        refresh_token?: string;
        expires_in?: number;
        error?: string;
      };
      if (!res.ok || !json.access_token) {
        const errMsg = json.error || `OAuth refresh failed (HTTP ${res.status})`;
        d.prepare("UPDATE connector_connections SET status = 'expired', last_error = ?, updated_at = ? WHERE id = ?").run(
          errMsg,
          nowIso(),
          matchedRow.id
        );
        throw new Error(errMsg);
      }

      const nextExpiresAt = json.expires_in
        ? new Date(Date.now() + Number(json.expires_in) * 1000).toISOString()
        : '';
      const updatedCreds: ConnectorCredentials = {
        ...creds,
        accessToken: json.access_token,
        refreshToken: json.refresh_token || creds.refreshToken,
        expiresAt: nextExpiresAt,
      };
      const ts = nowIso();
      d.prepare(
        `UPDATE connector_connections
         SET encrypted_credentials = ?, expires_at = ?, status = 'connected', last_error = '', last_refreshed_at = ?, updated_at = ?
         WHERE id = ?`
      ).run(encryptSecret(JSON.stringify(updatedCreds)), nextExpiresAt, ts, ts, matchedRow.id);
      return updatedCreds;
    } catch (err) {
      if (err instanceof Error) throw err;
      throw new Error('Failed to refresh OAuth token.');
    }
  }

  return creds;
}

export { decryptSecret };
