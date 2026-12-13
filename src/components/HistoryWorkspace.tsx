import React, { useEffect, useState } from 'react';
import { FileText, MessageSquare, Search, Trash2 } from 'lucide-react';
import { apiFetch } from '../utils/api';
import { exportChatAsDocx, exportChatAsPdf, exportChatAsTxt } from '../utils/exportChat';
import type { ChatMessage, ConversationSummary } from '../types';

interface HistoryWorkspaceProps {
  conversations: ConversationSummary[];
  onOpenConversation: (id: string) => void;
  onRefresh: () => void;
  onToast: (msg: string, type?: 'ok' | 'err') => void;
}

export const HistoryWorkspace: React.FC<HistoryWorkspaceProps> = ({
  conversations,
  onOpenConversation,
  onRefresh,
  onToast,
}) => {
  const [query, setQuery] = useState('');
  const [filtered, setFiltered] = useState<ConversationSummary[]>(conversations);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!query.trim()) {
      setFiltered(conversations);
      return;
    }
    const timer = setTimeout(async () => {
      setLoading(true);
      try {
        const data = await apiFetch<{ conversations: ConversationSummary[] }>(
          `/api/conversations?q=${encodeURIComponent(query.trim())}`
        );
        setFiltered(data.conversations);
      } catch (err) {
        onToast(err instanceof Error ? err.message : 'Search failed.', 'err');
      } finally {
        setLoading(false);
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [query, conversations, onToast]);

  const handleDelete = async (id: string, title: string) => {
    try {
      await apiFetch(`/api/conversations/${encodeURIComponent(id)}`, { method: 'DELETE' });
      onToast(`Deleted "${title}"`);
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Delete failed.', 'err');
    }
  };

  const handleExport = async (id: string, fmt: 'pdf' | 'docx' | 'txt') => {
    try {
      const data = await apiFetch<{ conversation: { title: string; messages: ChatMessage[] } }>(
        `/api/conversations/${encodeURIComponent(id)}`
      );
      const { title, messages } = data.conversation;
      if (fmt === 'pdf') exportChatAsPdf(title, messages);
      else if (fmt === 'docx') await exportChatAsDocx(title, messages);
      else exportChatAsTxt(title, messages);
      onToast(`Exported ${fmt.toUpperCase()}`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Export failed.', 'err');
    }
  };

  return (
    <div className="h-full overflow-y-auto px-6 py-6">
      <div className="mx-auto max-w-4xl space-y-5">
        <div>
          <h2 className="font-display text-2xl font-bold text-slate-900 dark:text-white">
            Conversation History
          </h2>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Search across all saved conversation titles and message contents, export as PDF/DOCX/TXT, or delete.
          </p>
        </div>

        <div className="relative">
          <Search className="pointer-events-none absolute left-3.5 top-3 h-4 w-4 text-slate-400" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search conversations or message content…"
            className="w-full rounded-xl border border-slate-200 bg-white py-2.5 pl-10 pr-4 text-sm text-slate-900 outline-none focus:border-indigo-500 dark:border-slate-800 dark:bg-[#121620] dark:text-white"
          />
        </div>

        {loading && <div className="text-xs text-slate-500">Searching…</div>}

        {filtered.length === 0 ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500 dark:border-slate-800 dark:bg-[#121620] dark:text-slate-400">
            {query ? 'No conversations match your search.' : 'No saved conversations yet.'}
          </div>
        ) : (
          <div className="divide-y divide-slate-200 overflow-hidden rounded-2xl border border-slate-200 bg-white dark:divide-slate-800 dark:border-slate-800 dark:bg-[#121620]">
            {filtered.map((c) => (
              <div
                key={c.id}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 hover:bg-slate-50 dark:hover:bg-slate-900/40"
              >
                <button
                  type="button"
                  onClick={() => onOpenConversation(c.id)}
                  className="flex min-w-0 flex-1 items-center gap-3 text-left"
                >
                  <MessageSquare className="h-4 w-4 shrink-0 text-slate-400" />
                  <div className="min-w-0">
                    <div className="truncate text-sm font-medium text-slate-900 dark:text-white">{c.title}</div>
                    {c.summary && (
                      <div className="mt-0.5 line-clamp-2 text-xs text-slate-600 dark:text-slate-300">
                        {c.summary}
                      </div>
                    )}
                    <div className="mt-0.5 font-mono text-[11px] text-slate-500 tabular-nums dark:text-slate-400">
                      Updated {new Date(c.updated_at).toLocaleString()}
                    </div>
                  </div>
                </button>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => handleExport(c.id, 'pdf')}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                  >
                    <FileText className="h-3.5 w-3.5" />
                    PDF
                  </button>
                  <button
                    type="button"
                    onClick={() => handleExport(c.id, 'docx')}
                    className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                  >
                    DOCX
                  </button>
                  <button
                    type="button"
                    onClick={() => handleExport(c.id, 'txt')}
                    className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                  >
                    TXT
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDelete(c.id, c.title)}
                    aria-label="Delete conversation"
                    className="rounded-lg border border-rose-200 p-1.5 text-rose-600 hover:bg-rose-50 dark:border-rose-900/60 dark:text-rose-400 dark:hover:bg-rose-950/40"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
