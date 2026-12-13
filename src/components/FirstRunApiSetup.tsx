import React, { useMemo, useState } from 'react';
import { ArrowRight, ExternalLink, KeyRound, ShieldCheck } from 'lucide-react';
import { apiFetch } from '../utils/api';
import { BeruBrandLogo } from './GeminiShell';
import type { ProviderItem } from '../types';

export const FirstRunApiSetup: React.FC<{
  providers: ProviderItem[];
  onComplete: () => Promise<void>;
}> = ({ providers, onComplete }) => {
  const gemini = useMemo(() => providers.find(p => p.vendor === 'google' && !p.isSystem), [providers]);
  const openai = useMemo(() => providers.find(p => p.vendor === 'openai' && !p.isSystem), [providers]);
  const [geminiKey, setGeminiKey] = useState('');
  const [openaiKey, setOpenaiKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const saveProvider = async (vendor: 'google' | 'openai', key: string, resolvedModel?: string) => {
    const existing = vendor === 'google' ? gemini : openai;
    const activeGeminiModels = ['gemini-4-hydrogen', 'gemini-3.1-flash-lite', 'gemini-3.5-flash-lite', 'gemini-4-neon'];
    const googleDefault = resolvedModel?.trim() || 'gemini-4-hydrogen';
    const googleModels = Array.from(new Set([googleDefault, ...activeGeminiModels]));
    const payload = vendor === 'google'
      ? { name: 'Google Gemini', vendor, baseUrl: 'https://generativelanguage.googleapis.com/v1beta', defaultModel: googleDefault, models: googleModels, capabilities: ['chat','vision','research','translate'], priority: 1, enabled: true, apiKey: key }
      : { name: 'OpenAI Backup', vendor, baseUrl: 'https://api.openai.com/v1', defaultModel: 'gpt-4o-mini', models: ['gpt-4o-mini','gpt-4o'], capabilities: ['chat','vision','research','translate'], priority: 2, enabled: true, apiKey: key };
    if (existing) {
      await apiFetch(`/api/providers/${encodeURIComponent(existing.id)}`, { method: 'PATCH', body: JSON.stringify(payload) });
      return existing.id;
    }
    const result = await apiFetch<{ provider: ProviderItem }>('/api/providers', { method: 'POST', body: JSON.stringify(payload) });
    return result.provider?.id;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!geminiKey.trim()) { setError('A Gemini API key is required to activate Beru AI.'); return; }
    setBusy(true); setError('');
    try {
      const geminiCheck = await apiFetch<{result:{ok:boolean;message?:string;resolvedModel?:string}}>('/api/providers/test-draft', {
        method: 'POST',
        body: JSON.stringify({ name: 'Google Gemini', vendor: 'google', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', defaultModel: 'gemini-4-hydrogen', apiKey: geminiKey.trim() })
      });
      if (!geminiCheck.result?.ok) throw new Error(geminiCheck.result?.message || 'Gemini API verification failed.');
      if (openaiKey.trim()) {
        const openaiCheck = await apiFetch<{result:{ok:boolean;message?:string}}>('/api/providers/test-draft', {
          method: 'POST',
          body: JSON.stringify({ name: 'OpenAI Backup', vendor: 'openai', baseUrl: 'https://api.openai.com/v1', defaultModel: 'gpt-4o-mini', apiKey: openaiKey.trim() })
        });
        if (!openaiCheck.result?.ok) throw new Error(openaiCheck.result?.message || 'OpenAI API verification failed.');
      }
      await saveProvider('google', geminiKey.trim(), geminiCheck.result?.resolvedModel);
      if (openaiKey.trim()) await saveProvider('openai', openaiKey.trim());
      await onComplete();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save or verify your API configuration.');
    } finally { setBusy(false); }
  };

  return <main className="h-[100dvh] w-full overflow-y-auto overscroll-contain bg-slate-50 px-4 py-6 dark:bg-[#090B10] sm:py-8">
    <div className="mx-auto flex min-h-full w-full max-w-xl flex-col">
      <form onSubmit={handleSubmit} className="my-auto w-full space-y-5 rounded-3xl border border-slate-200 bg-white p-5 shadow-xl dark:border-slate-800 dark:bg-[#121620] sm:p-8">
        <div className="flex items-center gap-3"><BeruBrandLogo size="md" /><div className="min-w-0"><p className="text-xs font-semibold uppercase tracking-[.2em] text-indigo-500">BERU AI · First-run setup</p><h1 className="text-xl font-bold text-slate-900 dark:text-white sm:text-2xl">Connect your AI brain</h1></div></div>
        <p className="text-sm text-slate-500 dark:text-slate-400">Gemini is required and will be the Default Agent's primary model. OpenAI is optional and can be used as automatic backup when Gemini hits a quota or provider error.</p>
        <section className="space-y-3 rounded-2xl border border-blue-300 p-4 dark:border-blue-900">
          <div className="flex items-center justify-between gap-2"><h2 className="font-semibold text-slate-900 dark:text-white">Google Gemini</h2><span className="shrink-0 whitespace-nowrap rounded-full bg-blue-100 px-2.5 py-1 text-[11px] font-semibold text-blue-700 dark:bg-blue-950 dark:text-blue-300">Required · Primary</span></div>
          <input type="password" autoComplete="off" required value={geminiKey} onChange={e=>setGeminiKey(e.target.value)} placeholder="Paste Gemini API key" className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2.5 text-sm outline-none focus:border-blue-500 dark:border-slate-700 dark:text-white"/>
          <a href="https://aistudio.google.com/app/apikey" target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-sm text-blue-600 hover:underline dark:text-blue-400">Get Gemini API key <ExternalLink className="h-3.5 w-3.5"/></a>
        </section>
        <section className="space-y-3 rounded-2xl border border-slate-200 p-4 dark:border-slate-700">
          <div className="flex items-center justify-between gap-2"><h2 className="font-semibold text-slate-900 dark:text-white">OpenAI</h2><span className="shrink-0 whitespace-nowrap rounded-full bg-slate-100 px-2.5 py-1 text-[11px] font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300">Optional · Backup</span></div>
          <input type="password" autoComplete="off" value={openaiKey} onChange={e=>setOpenaiKey(e.target.value)} placeholder="Paste OpenAI API key (optional)" className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2.5 text-sm outline-none focus:border-indigo-500 dark:border-slate-700 dark:text-white"/>
          <a href="https://platform.openai.com/api-keys" target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-sm text-indigo-600 hover:underline dark:text-indigo-400">Get OpenAI API key <ExternalLink className="h-3.5 w-3.5"/></a>
        </section>
        {error && <p role="alert" className="rounded-xl border border-rose-300 bg-rose-50 p-3 text-sm text-rose-700 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-300">{error}</p>}
        <button disabled={busy || !geminiKey.trim()} className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-3 font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"><KeyRound className="h-4 w-4"/>{busy ? 'Verifying and saving…' : 'Verify & Continue'}<ArrowRight className="h-4 w-4"/></button>
        <p className="flex items-start gap-2 text-xs text-slate-500 dark:text-slate-400"><ShieldCheck className="h-4 w-4 shrink-0 text-emerald-600"/> Keys are sent to the authenticated backend and stored using the app's encrypted provider storage. They are not placed in browser local storage.</p>
      </form>
    </div>
  </main>;
};
