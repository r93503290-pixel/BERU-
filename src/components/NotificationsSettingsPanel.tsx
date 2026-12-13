import React, { useEffect, useState } from 'react';
import {
  Bell,
  BellOff,
  Check,
  Clock,
  Download,
  Send,
  Smartphone,
  Trash2,
  Volume2,
} from 'lucide-react';
import { apiFetch } from '../utils/api';
import type {
  NotificationCategory,
  NotificationPreferences,
  PushSubscriptionItem,
} from '../types';
import type { PushPermissionStatus } from '../hooks/usePushNotifications';

const CATEGORY_META: Array<{
  id: NotificationCategory;
  label: string;
  description: string;
}> = [
  {
    id: 'automations',
    label: 'Scheduled Automations',
    description: 'Completion digests and failure alerts from scheduled workflows.',
  },
  {
    id: 'agent_approvals',
    label: 'Agent Approval Gates',
    description: 'High-priority alerts when an autonomous agent requests approval for a risky tool.',
  },
  {
    id: 'agent_runs',
    label: 'Agent Run Outcomes',
    description: 'Completed or errored background agent executions.',
  },
  {
    id: 'chat_replies',
    label: 'Assistant Replies',
    description: 'Notifications when new AI chat responses finish generating.',
  },
  {
    id: 'security_auth',
    label: 'Account & Security',
    description: 'New sign-ins, password changes, and remote session revocations.',
  },
  {
    id: 'realtime_sync',
    label: 'Real-Time Sync Events',
    description: 'Workspace sync alerts across linked tabs and devices.',
  },
];

interface NotificationsSettingsPanelProps {
  preferences: NotificationPreferences;
  onUpdatePreferences: (patch: Partial<NotificationPreferences>) => Promise<void>;
  permission: PushPermissionStatus;
  pushSupported: boolean;
  isSubscribed: boolean;
  subscribing: boolean;
  subscriptions: PushSubscriptionItem[];
  canInstall: boolean;
  onEnablePush: () => Promise<{ ok: boolean; message: string }>;
  onDisablePush: () => Promise<{ ok: boolean; message: string }>;
  onRemoveSubscription: (endpoint: string) => Promise<void>;
  onPromptInstall: () => Promise<boolean>;
  onToast: (msg: string, type?: 'ok' | 'err') => void;
}

function formatOffsetLabel(offsetMin: number): string {
  // JS getTimezoneOffset returns minutes west of UTC (e.g., PST = +480 means UTC-8)
  const totalMinutesEast = -offsetMin;
  const sign = totalMinutesEast >= 0 ? '+' : '-';
  const abs = Math.abs(totalMinutesEast);
  const hh = String(Math.floor(abs / 60)).padStart(2, '0');
  const mm = String(abs % 60).padStart(2, '0');
  return `UTC${sign}${hh}:${mm}`;
}

export const NotificationsSettingsPanel: React.FC<NotificationsSettingsPanelProps> = ({
  preferences,
  onUpdatePreferences,
  permission,
  pushSupported,
  isSubscribed,
  subscribing,
  subscriptions,
  canInstall,
  onEnablePush,
  onDisablePush,
  onRemoveSubscription,
  onPromptInstall,
  onToast,
}) => {
  const [draft, setDraft] = useState<NotificationPreferences>(preferences);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);

  useEffect(() => {
    setDraft(preferences);
  }, [preferences]);

  const commitPreferences = async (next: NotificationPreferences, toastMsg?: string) => {
    setDraft(next);
    setSaving(true);
    try {
      await onUpdatePreferences(next);
      if (toastMsg) onToast(toastMsg);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to save notification preferences.', 'err');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleCategory = (
    cat: NotificationCategory,
    field: 'enabled' | 'push' | 'inApp',
    value: boolean
  ) => {
    const next: NotificationPreferences = {
      ...draft,
      categories: {
        ...draft.categories,
        [cat]: {
          ...draft.categories[cat],
          [field]: value,
        },
      },
    };
    commitPreferences(next);
  };

  const handleEnableOrDisablePush = async () => {
    const res = isSubscribed ? await onDisablePush() : await onEnablePush();
    onToast(res.message, res.ok ? 'ok' : 'err');
  };

  const handleSendTest = async () => {
    setTesting(true);
    try {
      const res = await apiFetch<{ pushSentCount: number; quietSuppressed: boolean }>('/api/notifications/test', {
        method: 'POST',
        body: JSON.stringify({
          category: 'automations',
          title: 'Beru AI Test Notification',
          body: 'Custom push and real-time notification routing is active.',
        }),
      });
      onToast(
        res.pushSentCount > 0
          ? `Test sent to ${res.pushSentCount} registered push device(s).`
          : 'Test notification dispatched to your inbox & active tabs.'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Test push failed.', 'err');
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="h-full overflow-y-auto px-4 py-6 sm:px-6">
      <div className="mx-auto max-w-5xl space-y-5">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="font-display text-2xl font-bold text-slate-900 dark:text-white">
              Customizable Push Notifications
            </h2>
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
              Control Web Push device subscriptions, per-event delivery rules, notification sounds, and quiet hours.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {canInstall && (
              <button
                type="button"
                onClick={async () => {
                  const ok = await onPromptInstall();
                  if (ok) onToast('Beru AI installed as an app.');
                }}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 whitespace-nowrap"
              >
                <Download className="h-3.5 w-3.5" />
                Install App
              </button>
            )}
            <button
              type="button"
              disabled={testing}
              onClick={handleSendTest}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-40 whitespace-nowrap"
            >
              <Send className="h-3.5 w-3.5" />
              {testing ? 'Sending…' : 'Send Test Notification'}
            </button>
          </div>
        </div>

        {/* Device Web Push & Global Controls */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#121620]">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2">
                <Smartphone className="h-4 w-4 text-indigo-500" />
                <h3 className="text-sm font-semibold text-slate-900 dark:text-white">Browser Web Push Delivery</h3>
              </div>
              <span className="font-mono text-xs text-slate-500 dark:text-slate-400">
                Permission: {permission}
              </span>
            </div>

            <p className="text-xs text-slate-600 dark:text-slate-300">
              {pushSupported
                ? isSubscribed
                  ? 'This browser is registered to receive encrypted VAPID Web Push alerts even when tabs are backgrounded.'
                  : 'Enable Web Push on this device to receive real-time alerts for automations, approvals, and security activity.'
                : 'Push API is unavailable in this embedded preview or browser. In-app real-time alerts remain active.'}
            </p>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={!pushSupported || subscribing}
                onClick={handleEnableOrDisablePush}
                className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-medium transition-colors disabled:opacity-40 whitespace-nowrap ${
                  isSubscribed
                    ? 'border border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100 dark:border-rose-900/60 dark:bg-rose-950/30 dark:text-rose-300'
                    : 'bg-slate-900 text-white hover:bg-slate-800 dark:bg-white dark:text-slate-950 dark:hover:bg-slate-200'
                }`}
              >
                {isSubscribed ? <BellOff className="h-3.5 w-3.5" /> : <Bell className="h-3.5 w-3.5" />}
                {subscribing
                  ? 'Updating…'
                  : isSubscribed
                    ? 'Disable Push on This Device'
                    : 'Enable Push Notifications'}
              </button>
            </div>

            {subscriptions.length > 0 && (
              <div className="border-t border-slate-200 pt-3 dark:border-slate-800">
                <div className="mb-2 text-xs font-medium text-slate-600 dark:text-slate-300">
                  Registered Push Devices ({subscriptions.length})
                </div>
                <div className="space-y-1.5">
                  {subscriptions.map((sub) => (
                    <div
                      key={sub.id}
                      className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs dark:border-slate-800 dark:bg-slate-900/50"
                    >
                      <div className="min-w-0">
                        <div className="truncate font-medium text-slate-900 dark:text-white">{sub.device_label}</div>
                        <div className="truncate font-mono text-[11px] text-slate-500 tabular-nums dark:text-slate-400">
                          Added {new Date(sub.created_at).toLocaleDateString()}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => onRemoveSubscription(sub.endpoint)}
                        aria-label="Remove push subscription"
                        className="rounded-md p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/40 dark:hover:text-rose-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Delivery Channels & Quiet Hours */}
          <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#121620]">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Clock className="h-4 w-4 text-indigo-500" />
                <h3 className="text-sm font-semibold text-slate-900 dark:text-white">Channels & Quiet Hours</h3>
              </div>
              {saving && <span className="font-mono text-[11px] text-slate-400">Saving…</span>}
            </div>

            <div className="space-y-2.5 text-xs">
              <label className="flex cursor-pointer items-center justify-between gap-3 rounded-lg border border-slate-200 px-3 py-2.5 dark:border-slate-800">
                <span className="font-medium text-slate-800 dark:text-slate-200">Master Notifications Enabled</span>
                <input
                  type="checkbox"
                  checked={draft.enabled}
                  onChange={(e) => commitPreferences({ ...draft, enabled: e.target.checked })}
                />
              </label>

              <label className="flex cursor-pointer items-center justify-between gap-3 rounded-lg border border-slate-200 px-3 py-2.5 dark:border-slate-800">
                <span className="font-medium text-slate-800 dark:text-slate-200">Desktop & Web Push Alerts</span>
                <input
                  type="checkbox"
                  checked={draft.desktopPush}
                  onChange={(e) => commitPreferences({ ...draft, desktopPush: e.target.checked })}
                />
              </label>

              <label className="flex cursor-pointer items-center justify-between gap-3 rounded-lg border border-slate-200 px-3 py-2.5 dark:border-slate-800">
                <span className="font-medium text-slate-800 dark:text-slate-200">In-App Live Banner Alerts</span>
                <input
                  type="checkbox"
                  checked={draft.inAppToast}
                  onChange={(e) => commitPreferences({ ...draft, inAppToast: e.target.checked })}
                />
              </label>

              <label className="flex cursor-pointer items-center justify-between gap-3 rounded-lg border border-slate-200 px-3 py-2.5 dark:border-slate-800">
                <span className="flex items-center gap-1.5 font-medium text-slate-800 dark:text-slate-200">
                  <Volume2 className="h-3.5 w-3.5 text-slate-400" />
                  Notification Sound Chime
                </span>
                <input
                  type="checkbox"
                  checked={draft.soundEnabled}
                  onChange={(e) => commitPreferences({ ...draft, soundEnabled: e.target.checked })}
                />
              </label>
            </div>

            <div className="space-y-3 border-t border-slate-200 pt-3 dark:border-slate-800">
              <label className="flex cursor-pointer items-center justify-between gap-3 text-xs">
                <span className="font-semibold text-slate-800 dark:text-slate-200">Enable Quiet Hours</span>
                <input
                  type="checkbox"
                  checked={draft.quietHoursEnabled}
                  onChange={(e) => commitPreferences({ ...draft, quietHoursEnabled: e.target.checked })}
                />
              </label>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">Start</label>
                  <input
                    type="time"
                    disabled={!draft.quietHoursEnabled}
                    value={draft.quietStart}
                    onChange={(e) => setDraft({ ...draft, quietStart: e.target.value })}
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs text-slate-900 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">End</label>
                  <input
                    type="time"
                    disabled={!draft.quietHoursEnabled}
                    value={draft.quietEnd}
                    onChange={(e) => setDraft({ ...draft, quietEnd: e.target.value })}
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs text-slate-900 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <button
                  type="button"
                  onClick={() =>
                    commitPreferences(
                      { ...draft, timezoneOffsetMin: new Date().getTimezoneOffset() },
                      'Synced quiet hours with local device timezone.'
                    )
                  }
                  className="text-indigo-600 hover:underline dark:text-indigo-400"
                >
                  Use local timezone ({formatOffsetLabel(draft.timezoneOffsetMin)})
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => commitPreferences(draft, 'Quiet hours saved.')}
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-40 whitespace-nowrap"
                >
                  <Check className="h-3.5 w-3.5" />
                  Save Schedule
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* Category Preferences Matrix */}
        <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#121620]">
          <h3 className="mb-1 text-sm font-semibold text-slate-900 dark:text-white">Category Delivery Rules</h3>
          <p className="mb-4 text-xs text-slate-500 dark:text-slate-400">
            Fine-tune which workspace events record into your inbox, trigger Web Push, or display live in-app banners.
          </p>

          <div className="divide-y divide-slate-200 dark:divide-slate-800">
            {CATEGORY_META.map((cat) => {
              const cfg = draft.categories[cat.id] || { enabled: true, push: true, inApp: true };
              return (
                <div
                  key={cat.id}
                  className="flex flex-wrap items-center justify-between gap-4 py-3 first:pt-0 last:pb-0"
                >
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-medium text-slate-900 dark:text-white">{cat.label}</div>
                    <div className="text-xs text-slate-500 dark:text-slate-400">{cat.description}</div>
                  </div>
                  <div className="flex shrink-0 items-center gap-4 text-xs text-slate-700 dark:text-slate-300">
                    <label className="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap">
                      <input
                        type="checkbox"
                        checked={cfg.enabled}
                        onChange={(e) => handleToggleCategory(cat.id, 'enabled', e.target.checked)}
                      />
                      <span>Active</span>
                    </label>
                    <label className="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap">
                      <input
                        type="checkbox"
                        disabled={!cfg.enabled}
                        checked={cfg.push}
                        onChange={(e) => handleToggleCategory(cat.id, 'push', e.target.checked)}
                      />
                      <span>Web Push</span>
                    </label>
                    <label className="inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap">
                      <input
                        type="checkbox"
                        disabled={!cfg.enabled}
                        checked={cfg.inApp}
                        onChange={(e) => handleToggleCategory(cat.id, 'inApp', e.target.checked)}
                      />
                      <span>In-App</span>
                    </label>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
};
