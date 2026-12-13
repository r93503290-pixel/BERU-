import { generateVAPIDKeys, sendNotification, setVapidDetails } from 'web-push';
import { getDb, nowIso, safeJsonParse, uid } from './db.ts';
import { broadcastToUser } from './realtime.ts';

export type NotificationCategory =
  | 'automations'
  | 'agent_approvals'
  | 'agent_runs'
  | 'chat_replies'
  | 'security_auth'
  | 'realtime_sync';

export interface CategoryNotificationSetting {
  enabled: boolean;
  push: boolean;
  inApp: boolean;
}

export interface NotificationPreferences {
  enabled: boolean;
  desktopPush: boolean;
  inAppToast: boolean;
  soundEnabled: boolean;
  quietHoursEnabled: boolean;
  quietStart: string;
  quietEnd: string;
  timezoneOffsetMin: number;
  categories: Record<NotificationCategory, CategoryNotificationSetting>;
}

export interface NotificationRecord {
  id: string;
  user_id: string;
  category: NotificationCategory;
  title: string;
  body: string;
  url: string;
  priority: 'low' | 'normal' | 'high';
  read: boolean;
  delivered_push: boolean;
  created_at: string;
}

export interface PushSubscriptionRecord {
  id: string;
  endpoint: string;
  device_label: string;
  created_at: string;
}

export const NOTIFICATION_CATEGORIES: NotificationCategory[] = [
  'automations',
  'agent_approvals',
  'agent_runs',
  'chat_replies',
  'security_auth',
  'realtime_sync',
];

export const DEFAULT_NOTIFICATION_PREFERENCES: NotificationPreferences = {
  enabled: true,
  desktopPush: true,
  inAppToast: true,
  soundEnabled: true,
  quietHoursEnabled: false,
  quietStart: '22:00',
  quietEnd: '07:00',
  timezoneOffsetMin: 0,
  categories: {
    automations: { enabled: true, push: true, inApp: true },
    agent_approvals: { enabled: true, push: true, inApp: true },
    agent_runs: { enabled: true, push: true, inApp: true },
    chat_replies: { enabled: false, push: false, inApp: true },
    security_auth: { enabled: true, push: true, inApp: true },
    realtime_sync: { enabled: false, push: false, inApp: false },
  },
};

let vapidCache: { publicKey: string; privateKey: string; subject: string } | null = null;

function getOrCreateVapidKeys(): { publicKey: string; privateKey: string; subject: string } {
  if (vapidCache) return vapidCache;

  const subject = process.env.VAPID_SUBJECT?.trim() || 'mailto:notifications@beru.local';
  const envPub = process.env.VAPID_PUBLIC_KEY?.trim();
  const envPriv = process.env.VAPID_PRIVATE_KEY?.trim();
  if (envPub && envPriv) {
    vapidCache = { publicKey: envPub, privateKey: envPriv, subject };
    setVapidDetails(subject, envPub, envPriv);
    return vapidCache;
  }

  const d = getDb();
  const pubRow = d.prepare("SELECT value FROM server_meta WHERE key = 'vapid_public_key'").get() as { value: string } | undefined;
  const privRow = d.prepare("SELECT value FROM server_meta WHERE key = 'vapid_private_key'").get() as { value: string } | undefined;
  if (pubRow?.value && privRow?.value) {
    vapidCache = { publicKey: pubRow.value, privateKey: privRow.value, subject };
    setVapidDetails(subject, pubRow.value, privRow.value);
    return vapidCache;
  }

  const keys = generateVAPIDKeys();
  const ts = nowIso();
  d.prepare(
    `INSERT INTO server_meta (key, value, updated_at) VALUES ('vapid_public_key', ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  ).run(keys.publicKey, ts);
  d.prepare(
    `INSERT INTO server_meta (key, value, updated_at) VALUES ('vapid_private_key', ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  ).run(keys.privateKey, ts);

  vapidCache = { publicKey: keys.publicKey, privateKey: keys.privateKey, subject };
  setVapidDetails(subject, keys.publicKey, keys.privateKey);
  return vapidCache;
}

export function resetVapidCacheForTests(): void {
  vapidCache = null;
}

export function getPublicVapidKey(): string {
  return getOrCreateVapidKeys().publicKey;
}

function normalizeTimeString(raw: unknown, fallback: string): string {
  const s = String(raw || '').trim();
  const m = s.match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
  if (!m) return fallback;
  return `${m[1].padStart(2, '0')}:${m[2]}`;
}

function parseMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0);
}

export function isWithinQuietHours(prefs: NotificationPreferences, now = new Date()): boolean {
  if (!prefs.quietHoursEnabled) return false;
  const start = parseMinutes(prefs.quietStart);
  const end = parseMinutes(prefs.quietEnd);
  if (start === end) return false;

  const utcMin = now.getUTCHours() * 60 + now.getUTCMinutes();
  const localMin = ((utcMin - prefs.timezoneOffsetMin) % 1440 + 1440) % 1440;

  if (start < end) {
    return localMin >= start && localMin < end;
  }
  return localMin >= start || localMin < end;
}

export function getNotificationPreferences(userId: string): NotificationPreferences {
  const d = getDb();
  const row = d
    .prepare('SELECT prefs_json FROM notification_preferences WHERE user_id = ?')
    .get(userId) as { prefs_json: string } | undefined;

  if (!row) {
    return structuredClone(DEFAULT_NOTIFICATION_PREFERENCES);
  }
  const parsed = safeJsonParse<Partial<NotificationPreferences>>(row.prefs_json, {});
  const categories = { ...DEFAULT_NOTIFICATION_PREFERENCES.categories };
  for (const cat of NOTIFICATION_CATEGORIES) {
    if (parsed.categories && parsed.categories[cat]) {
      categories[cat] = {
        enabled: Boolean(parsed.categories[cat].enabled),
        push: Boolean(parsed.categories[cat].push),
        inApp: Boolean(parsed.categories[cat].inApp),
      };
    }
  }
  return {
    enabled: parsed.enabled ?? DEFAULT_NOTIFICATION_PREFERENCES.enabled,
    desktopPush: parsed.desktopPush ?? DEFAULT_NOTIFICATION_PREFERENCES.desktopPush,
    inAppToast: parsed.inAppToast ?? DEFAULT_NOTIFICATION_PREFERENCES.inAppToast,
    soundEnabled: parsed.soundEnabled ?? DEFAULT_NOTIFICATION_PREFERENCES.soundEnabled,
    quietHoursEnabled: parsed.quietHoursEnabled ?? DEFAULT_NOTIFICATION_PREFERENCES.quietHoursEnabled,
    quietStart: normalizeTimeString(parsed.quietStart, DEFAULT_NOTIFICATION_PREFERENCES.quietStart),
    quietEnd: normalizeTimeString(parsed.quietEnd, DEFAULT_NOTIFICATION_PREFERENCES.quietEnd),
    timezoneOffsetMin: Math.min(840, Math.max(-840, Math.round(Number(parsed.timezoneOffsetMin ?? 0)))),
    categories,
  };
}

export function updateNotificationPreferences(
  userId: string,
  patch: Partial<NotificationPreferences>
): NotificationPreferences {
  const cur = getNotificationPreferences(userId);
  const nextCategories = { ...cur.categories };
  if (patch.categories && typeof patch.categories === 'object') {
    for (const cat of NOTIFICATION_CATEGORIES) {
      const inc = patch.categories[cat];
      if (inc && typeof inc === 'object') {
        nextCategories[cat] = {
          enabled: inc.enabled !== undefined ? Boolean(inc.enabled) : cur.categories[cat].enabled,
          push: inc.push !== undefined ? Boolean(inc.push) : cur.categories[cat].push,
          inApp: inc.inApp !== undefined ? Boolean(inc.inApp) : cur.categories[cat].inApp,
        };
      }
    }
  }

  const next: NotificationPreferences = {
    enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : cur.enabled,
    desktopPush: patch.desktopPush !== undefined ? Boolean(patch.desktopPush) : cur.desktopPush,
    inAppToast: patch.inAppToast !== undefined ? Boolean(patch.inAppToast) : cur.inAppToast,
    soundEnabled: patch.soundEnabled !== undefined ? Boolean(patch.soundEnabled) : cur.soundEnabled,
    quietHoursEnabled: patch.quietHoursEnabled !== undefined ? Boolean(patch.quietHoursEnabled) : cur.quietHoursEnabled,
    quietStart: normalizeTimeString(patch.quietStart ?? cur.quietStart, cur.quietStart),
    quietEnd: normalizeTimeString(patch.quietEnd ?? cur.quietEnd, cur.quietEnd),
    timezoneOffsetMin:
      patch.timezoneOffsetMin !== undefined
        ? Math.min(840, Math.max(-840, Math.round(Number(patch.timezoneOffsetMin) || 0)))
        : cur.timezoneOffsetMin,
    categories: nextCategories,
  };

  getDb()
    .prepare(
      `INSERT INTO notification_preferences (user_id, prefs_json, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET prefs_json = excluded.prefs_json, updated_at = excluded.updated_at`
    )
    .run(userId, JSON.stringify(next), nowIso());

  return next;
}

export function savePushSubscription(
  userId: string,
  sub: { endpoint: string; keys: { p256dh: string; auth: string } },
  userAgent = '',
  deviceLabel = 'Browser'
): PushSubscriptionRecord {
  const id = uid('psh');
  const ts = nowIso();
  const d = getDb();
  d.prepare(
    `INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth, user_agent, device_label, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id, endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth, user_agent = excluded.user_agent, device_label = excluded.device_label`
  ).run(
    id,
    userId,
    sub.endpoint,
    sub.keys.p256dh,
    sub.keys.auth,
    userAgent.slice(0, 300),
    deviceLabel.slice(0, 120),
    ts
  );
  const row = d
    .prepare('SELECT id, endpoint, device_label, created_at FROM push_subscriptions WHERE user_id = ? AND endpoint = ?')
    .get(userId, sub.endpoint) as unknown as PushSubscriptionRecord;
  return row;
}

export function removePushSubscription(userId: string, endpoint?: string): number {
  const d = getDb();
  if (endpoint) {
    const res = d.prepare('DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?').run(userId, endpoint);
    return Number(res.changes || 0);
  }
  const res = d.prepare('DELETE FROM push_subscriptions WHERE user_id = ?').run(userId);
  return Number(res.changes || 0);
}

export function listPushSubscriptions(userId: string): PushSubscriptionRecord[] {
  return getDb()
    .prepare('SELECT id, endpoint, device_label, created_at FROM push_subscriptions WHERE user_id = ? ORDER BY created_at DESC LIMIT 20')
    .all(userId) as unknown as PushSubscriptionRecord[];
}

function formatNotificationRow(row: Record<string, unknown>): NotificationRecord {
  return {
    id: String(row.id),
    user_id: String(row.user_id),
    category: (NOTIFICATION_CATEGORIES.includes(row.category as NotificationCategory)
      ? row.category
      : 'automations') as NotificationCategory,
    title: String(row.title),
    body: String(row.body),
    url: String(row.url || '/'),
    priority: (row.priority === 'high' || row.priority === 'low' ? row.priority : 'normal') as 'low' | 'normal' | 'high',
    read: Boolean(row.read),
    delivered_push: Boolean(row.delivered_push),
    created_at: String(row.created_at),
  };
}

export function listUserNotifications(userId: string, limit = 50): {
  notifications: NotificationRecord[];
  unreadCount: number;
} {
  const d = getDb();
  const rows = d
    .prepare('SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT ?')
    .all(userId, Math.min(100, Math.max(1, limit))) as Array<Record<string, unknown>>;
  const unreadRow = d
    .prepare('SELECT COUNT(*) as c FROM notifications WHERE user_id = ? AND read = 0')
    .get(userId) as { c: number };
  return {
    notifications: rows.map(formatNotificationRow),
    unreadCount: Number(unreadRow?.c || 0),
  };
}

export function markNotificationRead(userId: string, notificationId: string): boolean {
  const res = getDb()
    .prepare('UPDATE notifications SET read = 1 WHERE id = ? AND user_id = ?')
    .run(notificationId, userId);
  return Number(res.changes || 0) > 0;
}

export function markAllNotificationsRead(userId: string): void {
  getDb().prepare('UPDATE notifications SET read = 1 WHERE user_id = ? AND read = 0').run(userId);
}

export function clearUserNotifications(userId: string): void {
  getDb().prepare('DELETE FROM notifications WHERE user_id = ?').run(userId);
}

export async function dispatchUserNotification(
  userId: string,
  input: {
    category: NotificationCategory;
    title: string;
    body: string;
    url?: string;
    priority?: 'low' | 'normal' | 'high';
    ignoreQuietHours?: boolean;
    forceRecord?: boolean;
  }
): Promise<{
  recorded: boolean;
  notification?: NotificationRecord;
  pushSentCount: number;
  quietSuppressed: boolean;
}> {
  const prefs = getNotificationPreferences(userId);
  const catPrefs = prefs.categories[input.category] || { enabled: true, push: true, inApp: true };

  if (!input.forceRecord && (!prefs.enabled || !catPrefs.enabled)) {
    return { recorded: false, pushSentCount: 0, quietSuppressed: false };
  }

  const quietSuppressed = !input.ignoreQuietHours && isWithinQuietHours(prefs);
  const id = uid('ntf');
  const ts = nowIso();
  const url = String(input.url || '/').slice(0, 300);
  const priority = input.priority || 'normal';
  const title = String(input.title || 'Beru AI').trim().slice(0, 140);
  const body = String(input.body || '').trim().slice(0, 400);

  const d = getDb();
  d.prepare(
    `INSERT INTO notifications (id, user_id, category, title, body, url, priority, read, delivered_push, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?)`
  ).run(id, userId, input.category, title, body, url, priority, ts);

  let pushSentCount = 0;
  const shouldSendPush = !quietSuppressed && prefs.enabled && prefs.desktopPush && catPrefs.enabled && catPrefs.push;

  if (shouldSendPush) {
    const subs = d
      .prepare('SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ?')
      .all(userId) as Array<{ id: string; endpoint: string; p256dh: string; auth: string }>;

    if (subs.length > 0) {
      getOrCreateVapidKeys();
      const payload = JSON.stringify({
        notificationId: id,
        category: input.category,
        title,
        body,
        url,
        priority,
        createdAt: ts,
      });

      await Promise.all(
        subs.map(async (s) => {
          try {
            await sendNotification(
              {
                endpoint: s.endpoint,
                keys: { p256dh: s.p256dh, auth: s.auth },
              },
              payload,
              { TTL: 60 * 60 }
            );
            pushSentCount++;
          } catch (err: unknown) {
            const statusCode = (err as { statusCode?: number })?.statusCode;
            if (statusCode === 404 || statusCode === 410) {
              d.prepare('DELETE FROM push_subscriptions WHERE id = ? AND user_id = ?').run(s.id, userId);
            }
          }
        })
      );

      if (pushSentCount > 0) {
        d.prepare('UPDATE notifications SET delivered_push = 1 WHERE id = ?').run(id);
      }
    }
  }

  const row = d.prepare('SELECT * FROM notifications WHERE id = ?').get(id) as Record<string, unknown>;
  const notification = formatNotificationRow(row);

  broadcastToUser(userId, {
    type: 'notification:created',
    notification,
    deliverInApp: !quietSuppressed && prefs.enabled && prefs.inAppToast && catPrefs.enabled && catPrefs.inApp,
    deliverDesktop: !quietSuppressed && prefs.enabled && prefs.desktopPush && catPrefs.enabled && catPrefs.push && pushSentCount === 0,
    playSound: !quietSuppressed && prefs.enabled && prefs.soundEnabled,
    quietSuppressed,
  });

  return {
    recorded: true,
    notification,
    pushSentCount,
    quietSuppressed,
  };
}
