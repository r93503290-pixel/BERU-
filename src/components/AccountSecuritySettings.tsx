import React, { useCallback, useEffect, useState } from 'react';
import {
  Check,
  Eye,
  EyeOff,
  KeyRound,
  Laptop,
  LogOut,
  MonitorSmartphone,
  RefreshCw,
  ShieldCheck,
  Trash2,
  User,
} from 'lucide-react';
import { apiFetch } from '../utils/api';
import { evaluatePasswordStrength } from './AuthScreen';
import type { RealtimeDevicePresence, RealtimeSyncState, UserProfile, UserSessionItem } from '../types';

interface AccountSecuritySettingsProps {
  user: UserProfile;
  onUserUpdated: (user: UserProfile) => void;
  connectedDevices: RealtimeDevicePresence[];
  syncState: RealtimeSyncState;
  currentClientId: string;
  sessionsRefreshNonce: number;
  onToast: (msg: string, type?: 'ok' | 'err') => void;
}

export const AccountSecuritySettings: React.FC<AccountSecuritySettingsProps> = ({
  user,
  onUserUpdated,
  connectedDevices,
  syncState,
  currentClientId,
  sessionsRefreshNonce,
  onToast,
}) => {
  const [name, setName] = useState(user.name);
  const [avatarUrl, setAvatarUrl] = useState(user.avatar_url || '');
  const [savingProfile, setSavingProfile] = useState(false);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPasswords, setShowPasswords] = useState(false);
  const [revokeOthersOnChange, setRevokeOthersOnChange] = useState(true);
  const [savingPassword, setSavingPassword] = useState(false);

  const [sessions, setSessions] = useState<UserSessionItem[]>([]);
  const [loadingSessions, setLoadingSessions] = useState(true);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [revokingOthers, setRevokingOthers] = useState(false);

  useEffect(() => {
    setName(user.name);
    setAvatarUrl(user.avatar_url || '');
  }, [user.name, user.avatar_url]);

  const loadSessions = useCallback(async () => {
    setLoadingSessions(true);
    try {
      const data = await apiFetch<{ sessions: UserSessionItem[] }>('/api/auth/sessions');
      setSessions(data.sessions || []);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to load active sessions.', 'err');
    } finally {
      setLoadingSessions(false);
    }
  }, [onToast]);

  useEffect(() => {
    loadSessions();
  }, [loadSessions, sessionsRefreshNonce]);

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      onToast('Display name cannot be empty.', 'err');
      return;
    }
    setSavingProfile(true);
    try {
      const data = await apiFetch<{ user: UserProfile }>('/api/auth/profile', {
        method: 'PATCH',
        body: JSON.stringify({ name: name.trim(), avatar_url: avatarUrl.trim() }),
      });
      onUserUpdated(data.user);
      onToast('Profile updated.');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not update profile.', 'err');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newPassword.length < 8) {
      onToast('New password must be at least 8 characters.', 'err');
      return;
    }
    if (newPassword !== confirmPassword) {
      onToast('New passwords do not match.', 'err');
      return;
    }
    setSavingPassword(true);
    try {
      const res = await apiFetch<{ ok: boolean; revokedCount: number }>('/api/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({
          currentPassword,
          newPassword,
          revokeOthers: revokeOthersOnChange,
        }),
      });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      onToast(
        res.revokedCount > 0
          ? `Password updated and ${res.revokedCount} other session(s) signed out.`
          : 'Password updated.'
      );
      await loadSessions();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to update password.', 'err');
    } finally {
      setSavingPassword(false);
    }
  };

  const handleRevokeSession = async (sessionId: string) => {
    setRevokingId(sessionId);
    try {
      await apiFetch(`/api/auth/sessions/${encodeURIComponent(sessionId)}`, { method: 'DELETE' });
      setSessions((prev) => prev.filter((s) => s.id !== sessionId));
      onToast('Session signed out.');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to revoke session.', 'err');
    } finally {
      setRevokingId(null);
    }
  };

  const handleRevokeOthers = async () => {
    setRevokingOthers(true);
    try {
      const res = await apiFetch<{ ok: boolean; revokedCount: number }>('/api/auth/sessions/revoke-others', {
        method: 'POST',
      });
      onToast(
        res.revokedCount > 0
          ? `Signed out ${res.revokedCount} other device session(s).`
          : 'No other active sessions found.'
      );
      await loadSessions();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to sign out other sessions.', 'err');
    } finally {
      setRevokingOthers(false);
    }
  };

  const pwStrength = evaluatePasswordStrength(newPassword);
  const otherSessionCount = sessions.filter((s) => !s.current).length;

  return (
    <div className="h-full overflow-y-auto px-4 py-6 sm:px-6">
      <div className="mx-auto max-w-5xl space-y-5">
        <div>
          <h2 className="font-display text-2xl font-bold text-slate-900 dark:text-white">Account & Security</h2>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Manage your profile, password credentials, and real-time signed-in sessions across devices.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {/* Profile Card */}
          <form
            onSubmit={handleSaveProfile}
            className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#121620]"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <User className="h-4 w-4 text-indigo-500" />
                <h3 className="text-sm font-semibold text-slate-900 dark:text-white">Profile Details</h3>
              </div>
              <span className="font-mono text-xs text-slate-500 dark:text-slate-400">
                {user.auth_provider === 'google' ? 'Google Account' : 'Local Account'}
              </span>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">Email</label>
              <input
                type="email"
                readOnly
                value={user.email}
                className="w-full rounded-lg border border-slate-200 bg-slate-100 px-3 py-2 text-sm text-slate-500 dark:border-slate-800 dark:bg-slate-900/70 dark:text-slate-400"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">Display Name</label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                Avatar Image URL (optional)
              </label>
              <input
                type="url"
                value={avatarUrl}
                onChange={(e) => setAvatarUrl(e.target.value)}
                placeholder="https://example.com/avatar.png"
                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
              />
            </div>

            <div className="flex items-center justify-between pt-1">
              <span className="font-mono text-xs text-slate-500 tabular-nums dark:text-slate-400">
                Joined {new Date(user.created_at).toLocaleDateString()}
              </span>
              <button
                type="submit"
                disabled={savingProfile}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-40 whitespace-nowrap"
              >
                <Check className="h-3.5 w-3.5" />
                {savingProfile ? 'Saving…' : 'Save Profile'}
              </button>
            </div>
          </form>

          {/* Change Password Card */}
          <form
            onSubmit={handleChangePassword}
            className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#121620]"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <KeyRound className="h-4 w-4 text-indigo-500" />
                <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                  {user.auth_provider === 'google' ? 'Set or Update Backup Password' : 'Change Password'}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setShowPasswords((v) => !v)}
                className="inline-flex shrink-0 items-center gap-1 text-xs text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white whitespace-nowrap"
              >
                {showPasswords ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                {showPasswords ? 'Hide' : 'Show'}
              </button>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                {user.auth_provider === 'google' ? 'Current Password (if already set)' : 'Current Password'}
              </label>
              <input
                type={showPasswords ? 'text' : 'password'}
                required={user.auth_provider === 'local'}
                autoComplete="current-password"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                placeholder="Enter current password"
                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                  New Password
                </label>
                <input
                  type={showPasswords ? 'text' : 'password'}
                  required
                  minLength={8}
                  autoComplete="new-password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="8+ characters"
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                  Confirm New Password
                </label>
                <input
                  type={showPasswords ? 'text' : 'password'}
                  required
                  minLength={8}
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Repeat password"
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                />
              </div>
            </div>

            {newPassword.length > 0 && (
              <div className="space-y-1">
                <div className="grid grid-cols-4 gap-1">
                  {[1, 2, 3, 4].map((step) => (
                    <div
                      key={step}
                      className={`h-1 rounded-full ${
                        pwStrength.score >= step ? pwStrength.barClass : 'bg-slate-200 dark:bg-slate-800'
                      }`}
                    />
                  ))}
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  Strength: {pwStrength.label}
                </div>
              </div>
            )}

            <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
              <input
                type="checkbox"
                checked={revokeOthersOnChange}
                onChange={(e) => setRevokeOthersOnChange(e.target.checked)}
              />
              <span>Sign out all other active sessions after updating password</span>
            </label>

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={savingPassword}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-40 dark:bg-white dark:text-slate-950 dark:hover:bg-slate-200 whitespace-nowrap"
              >
                <ShieldCheck className="h-3.5 w-3.5" />
                {savingPassword ? 'Updating…' : 'Update Password'}
              </button>
            </div>
          </form>
        </div>

        {/* Active Sessions & Real-time Connected Tabs */}
        <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#121620]">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <MonitorSmartphone className="h-4 w-4 text-indigo-500" />
                <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                  Active Sessions & Connected Devices
                </h3>
              </div>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                Real-time sync status:{' '}
                <span className="font-mono font-medium text-slate-700 dark:text-slate-200">{syncState}</span>
                {' · '}
                <span className="font-mono tabular-nums">{connectedDevices.length}</span> live tab(s) connected
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={loadSessions}
                disabled={loadingSessions}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 whitespace-nowrap"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Refresh
              </button>
              {otherSessionCount > 0 && (
                <button
                  type="button"
                  disabled={revokingOthers}
                  onClick={handleRevokeOthers}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-100 disabled:opacity-40 dark:border-rose-900/60 dark:bg-rose-950/30 dark:text-rose-300 dark:hover:bg-rose-950/60 whitespace-nowrap"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  {revokingOthers ? 'Signing out…' : 'Sign Out Other Devices'}
                </button>
              )}
            </div>
          </div>

          {loadingSessions ? (
            <div className="py-6 text-center text-xs text-slate-500 dark:text-slate-400">Loading active sessions…</div>
          ) : sessions.length === 0 ? (
            <div className="py-6 text-center text-xs text-slate-500 dark:text-slate-400">No active sessions found.</div>
          ) : (
            <div className="divide-y divide-slate-200 dark:divide-slate-800">
              {sessions.map((s) => {
                const liveMatches = connectedDevices.filter((d) => d.sessionId === s.id);
                return (
                  <div key={s.id} className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0">
                    <div className="flex min-w-0 items-start gap-3">
                      <div className="mt-0.5 rounded-lg bg-slate-100 p-2 text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                        <Laptop className="h-4 w-4" />
                      </div>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-x-2 text-sm font-medium text-slate-900 dark:text-white">
                          <span>{s.device_label || 'Browser Session'}</span>
                          {s.current && (
                            <span className="font-mono text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                              (Current session)
                            </span>
                          )}
                          {liveMatches.length > 0 && (
                            <span className="font-mono text-xs text-indigo-600 tabular-nums dark:text-indigo-400">
                              · {liveMatches.length} live sync {liveMatches.length === 1 ? 'tab' : 'tabs'}
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 font-mono text-xs text-slate-500 tabular-nums dark:text-slate-400">
                          <span>IP: {s.ip_address || 'Local'}</span>
                          <span aria-hidden="true">·</span>
                          <span>Last active: {new Date(s.last_seen_at || s.created_at).toLocaleString()}</span>
                          <span aria-hidden="true">·</span>
                          <span>Expires: {new Date(s.expires_at).toLocaleDateString()}</span>
                        </div>
                      </div>
                    </div>

                    {!s.current && (
                      <button
                        type="button"
                        disabled={revokingId === s.id}
                        onClick={() => handleRevokeSession(s.id)}
                        className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-rose-200 px-3 py-1.5 text-xs font-medium text-rose-600 hover:bg-rose-50 disabled:opacity-40 dark:border-rose-900/60 dark:text-rose-400 dark:hover:bg-rose-950/30 whitespace-nowrap"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        {revokingId === s.id ? 'Revoking…' : 'Revoke'}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {connectedDevices.length > 0 && (
            <div className="mt-4 border-t border-slate-200 pt-4 dark:border-slate-800">
              <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                Live WebSocket Sync Channels
              </h4>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {connectedDevices.map((d) => (
                  <div
                    key={d.clientId}
                    className="flex items-center justify-between rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs dark:border-slate-800 dark:bg-slate-900/50"
                  >
                    <div className="min-w-0">
                      <div className="truncate font-medium text-slate-900 dark:text-white">
                        {d.deviceLabel}
                        {d.clientId === currentClientId ? ' (This tab)' : ''}
                      </div>
                      <div className="truncate font-mono text-[11px] text-slate-500 tabular-nums dark:text-slate-400">
                        {d.clientId}
                      </div>
                    </div>
                    <span className="ml-2 shrink-0 font-mono text-[11px] text-slate-500 tabular-nums dark:text-slate-400">
                      {new Date(d.connectedAt).toLocaleTimeString()}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
