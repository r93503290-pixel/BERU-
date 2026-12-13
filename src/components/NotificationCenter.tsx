import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Bell, CheckCheck, Settings2, Trash2 } from 'lucide-react';
import type { NotificationCategory, NotificationItem } from '../types';

const CATEGORY_LABELS: Record<NotificationCategory, string> = {
  automations: 'Automation',
  agent_approvals: 'Approval Required',
  agent_runs: 'Agent Run',
  chat_replies: 'Chat Reply',
  security_auth: 'Security',
  realtime_sync: 'Sync',
};

interface NotificationCenterProps {
  notifications: NotificationItem[];
  unreadCount: number;
  onMarkRead: (id: string) => void;
  onMarkAllRead: () => void;
  onClearAll: () => void;
  onNavigate: (url: string) => void;
  onOpenPreferences: () => void;
  onOpenChange?: (open: boolean) => void;
}

export const NotificationCenter: React.FC<NotificationCenterProps> = ({
  notifications,
  unreadCount,
  onMarkRead,
  onMarkAllRead,
  onClearAll,
  onNavigate,
  onOpenPreferences,
  onOpenChange,
}) => {
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState<'all' | 'unread' | 'security_auth' | 'automations' | 'agents'>('all');
  const containerRef = useRef<HTMLDivElement>(null);
  const onOpenChangeRef = useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;
  const prevOpenRef = useRef(open);

  useEffect(() => {
    if (prevOpenRef.current !== open) {
      prevOpenRef.current = open;
      onOpenChangeRef.current?.(open);
    }
  }, [open]);

  const setOpenState = (next: boolean | ((prev: boolean) => boolean)) => {
    setOpen(next);
  };

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpenState(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenState(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const filtered = useMemo(() => {
    return notifications.filter((n) => {
      if (filter === 'unread') return !n.read;
      if (filter === 'security_auth') return n.category === 'security_auth';
      if (filter === 'automations') return n.category === 'automations';
      if (filter === 'agents') return n.category === 'agent_runs' || n.category === 'agent_approvals';
      return true;
    });
  }, [notifications, filter]);

  return (
    <div ref={containerRef} className="relative z-50">
      <button
        type="button"
        onClick={() => setOpenState((v) => !v)}
        aria-label={`Notifications (${unreadCount} unread)`}
        aria-expanded={open}
        className="relative flex h-8 items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 text-xs text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:border-white/10 dark:bg-[#16181F] dark:text-slate-300 dark:hover:bg-white/10 dark:hover:text-white"
      >
        <Bell className="h-3.5 w-3.5" />
        {unreadCount > 0 && (
          <span className="font-mono text-[11px] font-semibold text-indigo-600 tabular-nums dark:text-indigo-400">
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Notification center"
          className="fixed inset-x-3 top-12 z-[100] overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl sm:absolute sm:inset-x-auto sm:right-0 sm:top-10 sm:w-96 dark:border-slate-800 dark:bg-[#121620]"
        >
          <div className="flex items-center justify-between gap-2 border-b border-slate-200 px-4 py-3 dark:border-slate-800">
            <div className="flex items-center gap-2">
              <span className="text-xs font-semibold text-slate-900 dark:text-white">Notifications</span>
              {unreadCount > 0 && (
                <span className="font-mono text-[11px] text-slate-500 tabular-nums dark:text-slate-400">
                  {unreadCount} unread
                </span>
              )}
            </div>
            <div className="flex items-center gap-1">
              {unreadCount > 0 && (
                <button
                  type="button"
                  onClick={onMarkAllRead}
                  title="Mark all read"
                  className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white whitespace-nowrap"
                >
                  <CheckCheck className="h-3.5 w-3.5" />
                  Read all
                </button>
              )}
              {notifications.length > 0 && (
                <button
                  type="button"
                  onClick={onClearAll}
                  title="Clear notifications"
                  className="rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-rose-600 dark:hover:bg-slate-800 dark:hover:text-rose-400"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setOpenState(false);
                  onOpenPreferences();
                }}
                title="Notification preferences"
                className="rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-900 dark:hover:bg-slate-800 dark:hover:text-white"
              >
                <Settings2 className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          <div className="flex gap-1 overflow-x-auto border-b border-slate-200 px-3 py-1.5 text-[11px] [scrollbar-width:none] dark:border-slate-800">
            {(
              [
                { id: 'all', label: 'All' },
                { id: 'unread', label: 'Unread' },
                { id: 'automations', label: 'Automations' },
                { id: 'agents', label: 'Agents' },
                { id: 'security_auth', label: 'Security' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilter(tab.id)}
                className={`shrink-0 rounded-md px-2.5 py-1 font-medium whitespace-nowrap ${
                  filter === tab.id
                    ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-950'
                    : 'text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-white'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="max-h-80 overflow-y-auto divide-y divide-slate-200 dark:divide-slate-800">
            {filtered.length === 0 ? (
              <div className="px-4 py-8 text-center text-xs text-slate-500 dark:text-slate-400">
                No notifications in this filter.
              </div>
            ) : (
              filtered.map((n) => (
                <button
                  key={n.id}
                  type="button"
                  onClick={() => {
                    if (!n.read) onMarkRead(n.id);
                    setOpenState(false);
                    if (n.url) onNavigate(n.url);
                  }}
                  className={`flex w-full items-start gap-2.5 px-4 py-3 text-left transition-colors hover:bg-slate-50 dark:hover:bg-slate-900/60 ${
                    n.read ? 'opacity-75' : 'bg-indigo-50/40 dark:bg-indigo-950/15'
                  }`}
                >
                  <span
                    className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${
                      n.read
                        ? 'bg-transparent'
                        : n.priority === 'high'
                          ? 'bg-amber-500'
                          : 'bg-indigo-500'
                    }`}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                      <span className="font-mono uppercase tracking-wide">{CATEGORY_LABELS[n.category]}</span>
                      <span className="font-mono tabular-nums">
                        {new Date(n.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                      </span>
                    </div>
                    <div className="mt-0.5 truncate text-xs font-semibold text-slate-900 dark:text-white">
                      {n.title}
                    </div>
                    {n.body && (
                      <div className="mt-0.5 line-clamp-2 text-xs text-slate-600 dark:text-slate-300">{n.body}</div>
                    )}
                  </div>
                </button>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
};
