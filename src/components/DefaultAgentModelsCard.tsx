import React, { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, ArrowUpRight } from 'lucide-react';
import { apiFetch } from '../utils/api';

interface Slot {
  vendor: string;
  configured: boolean;
  source?: 'config' | 'env' | 'api_manager' | 'missing';
  model: string;
}

interface ModelsStatus {
  primary: Slot;
  backup: Slot;
  routing: Record<string, string[]>;
  allowProviderPool: boolean;
}

const LABEL: Record<string, string> = { google: 'Gemini', openai: 'OpenAI' };

function SlotStatus({ ok, source }: { ok: boolean; source?: Slot['source'] }) {
  if (!ok) {
    return (
      <span className="inline-flex items-center gap-1 font-mono text-[11px] font-medium text-amber-600 dark:text-amber-400">
        <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
        <span>Key needed</span>
      </span>
    );
  }
  const sourceLabel =
    source === 'env'
      ? 'Built-in Env'
      : source === 'api_manager'
        ? 'API Manager'
        : source === 'config'
          ? 'Config'
          : 'Configured';
  return (
    <span className="inline-flex items-center gap-1 font-mono text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
      <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
      <span>Ready · {sourceLabel}</span>
    </span>
  );
}

/** Read-only status for the default agent's dedicated models. Never shows or accepts keys. */
export function DefaultAgentModelsCard({ onOpenApiManager }: { onOpenApiManager?: () => void }) {
  const [status, setStatus] = useState<ModelsStatus | null>(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let alive = true;
    apiFetch<ModelsStatus>('/api/agent/models-status')
      .then((s) => alive && setStatus(s))
      .catch((e) => alive && setError(e instanceof Error ? e.message : 'Could not load model status.'));
    return () => {
      alive = false;
    };
  }, []);

  const togglePool = async (next: boolean) => {
    if (!status) return;
    setSaving(true);
    setError('');
    try {
      await apiFetch('/api/agent/default-settings', {
        method: 'PATCH',
        body: JSON.stringify({ allowProviderPool: next }),
      });
      setStatus({ ...status, allowProviderPool: next });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save the setting.');
    } finally {
      setSaving(false);
    }
  };

  if (error && !status) {
    return <p className="rounded-xl border border-rose-200 p-3 text-xs text-rose-600 dark:border-rose-900/60 dark:text-rose-400">{error}</p>;
  }
  if (!status) return null;

  const rows: Array<{ role: string; slot: Slot }> = [
    { role: 'Primary', slot: status.primary },
    { role: 'Backup', slot: status.backup },
  ];
  const needsSetup = !status.primary.configured || !status.backup.configured;

  return (
    <div className="space-y-4 rounded-xl border border-slate-200/90 bg-slate-50/70 p-4 dark:border-white/[0.08] dark:bg-white/[0.025]">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h5 className="text-sm font-semibold text-slate-900 dark:text-white">Default Model Failover</h5>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            Resolves credentials automatically from the built-in Gemini environment key or encrypted keys in API Manager.
          </p>
        </div>
        {needsSetup && onOpenApiManager && (
          <button
            type="button"
            onClick={onOpenApiManager}
            className="inline-flex min-h-[36px] shrink-0 items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 transition-colors hover:bg-slate-100 dark:border-white/15 dark:bg-white/[0.06] dark:text-slate-100 dark:hover:bg-white/10 whitespace-nowrap"
          >
            <span>Configure in API Manager</span>
            <ArrowUpRight className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      <div className="grid grid-cols-1 gap-3 border-t border-slate-200/70 pt-3 sm:grid-cols-2 dark:border-white/[0.07]">
        {rows.map(({ role, slot }) => (
          <div key={role} className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="min-w-0">
              <span className="text-slate-500 dark:text-slate-400">{role} · </span>
              <span className="font-semibold text-slate-900 dark:text-white">{LABEL[slot.vendor] || slot.vendor}</span>
              {slot.configured && (
                <span className="ml-1.5 font-mono text-[11px] text-slate-500 dark:text-slate-400">
                  {slot.model}
                </span>
              )}
            </div>
            <SlotStatus ok={slot.configured} source={slot.source} />
          </div>
        ))}
      </div>

      <div className="space-y-3 border-t border-slate-200/70 pt-3 dark:border-white/[0.07]">
        <label className="flex min-h-[28px] cursor-pointer items-center gap-2 text-xs text-slate-700 dark:text-slate-200">
          <input
            type="checkbox"
            className="h-4 w-4 rounded accent-slate-900 dark:accent-white"
            checked={status.allowProviderPool}
            disabled={saving}
            onChange={(e) => void togglePool(e.target.checked)}
          />
          <span>Also allow providers from API Manager as failover helpers</span>
        </label>

        <div className="text-xs text-slate-500 dark:text-slate-400">
          <p className="mb-1.5 font-medium text-slate-600 dark:text-slate-300">Intent routing priority</p>
          <ul className="grid grid-cols-1 gap-x-6 gap-y-1 font-mono text-[11px] tabular-nums sm:grid-cols-2 lg:grid-cols-4">
            {Object.entries(status.routing).map(([intent, order]) => (
              <li key={intent} className="truncate">
                <span className="text-slate-400 dark:text-slate-500">{intent}:</span>{' '}
                <span className="text-slate-700 dark:text-slate-200">
                  {order.map((f) => LABEL[f] || f).join(' → ')}
                </span>
              </li>
            ))}
          </ul>
        </div>
      </div>

      {error && <p className="text-xs text-rose-600 dark:text-rose-400">{error}</p>}
    </div>
  );
}
