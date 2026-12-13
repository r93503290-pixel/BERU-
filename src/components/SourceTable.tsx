import React, { useState } from 'react';
import { ExternalLink, Globe, Table as TableIcon, ChevronDown, ChevronUp } from 'lucide-react';
import type { Citation } from '../types';

interface SourceTableProps {
  citations: Citation[];
}

export const SourceTable: React.FC<SourceTableProps> = ({ citations }) => {
  const [collapsed, setCollapsed] = useState(false);

  if (!citations || citations.length === 0) return null;

  const parseDomain = (url: string): string => {
    try {
      const u = new URL(url);
      return u.hostname.replace(/^www\./, '');
    } catch {
      return 'Web Source';
    }
  };

  return (
    <div className="my-3 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm dark:border-white/10 dark:bg-[#12141C]">
      <div className="flex items-center justify-between border-b border-slate-100 bg-slate-50/80 px-4 py-2.5 dark:border-white/10 dark:bg-[#181B24]">
        <div className="flex items-center gap-2">
          <Globe className="h-4 w-4 text-violet-500" />
          <span className="font-display text-xs font-semibold text-slate-800 dark:text-slate-200">
            Sources ({citations.length})
          </span>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setCollapsed((v) => !v)}
            aria-label={collapsed ? 'Expand source table' : 'Collapse source table'}
            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-slate-500 hover:bg-slate-200/60 dark:text-slate-400 dark:hover:bg-white/10"
          >
            <span>{collapsed ? 'Expand' : 'Collapse'}</span>
            {collapsed ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronUp className="h-3.5 w-3.5" />}
          </button>
        </div>
      </div>

      {!collapsed && (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs text-slate-700 dark:text-slate-300">
            <thead className="border-b border-slate-100 bg-slate-50/50 font-mono text-[11px] uppercase tracking-wider text-slate-500 dark:border-white/10 dark:bg-[#151821] dark:text-slate-400">
              <tr>
                <th scope="col" className="px-3.5 py-2.5">Ref</th>
                <th scope="col" className="px-3.5 py-2.5">Publisher</th>
                <th scope="col" className="px-3.5 py-2.5">Reliability</th>
                <th scope="col" className="px-3.5 py-2.5">Source Title</th>
                <th scope="col" className="px-3.5 py-2.5">Relevant Information</th>
                <th scope="col" className="px-3.5 py-2.5">URL</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-white/5">
              {citations.map((c, idx) => {
                const domain = parseDomain(c.url);
                const publisher = c.source || domain;
                return (
                  <tr key={idx} className="hover:bg-slate-50/70 dark:hover:bg-white/[0.02]">
                    <td className="whitespace-nowrap px-3.5 py-2.5 font-mono font-semibold text-violet-600 dark:text-violet-400">
                      [{idx + 1}]
                    </td>
                    <td className="whitespace-nowrap px-3.5 py-2.5 font-medium text-slate-900 dark:text-slate-100">
                      {publisher}
                    </td>
                    <td
                      className="whitespace-nowrap px-3.5 py-2.5 text-[11px] font-medium"
                      title="Heuristic based on the website's domain, not a fact-check"
                    >
                      <span
                        className={
                          c.reliability === 'high'
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : c.reliability === 'low'
                              ? 'text-amber-600 dark:text-amber-400'
                              : 'text-slate-500 dark:text-slate-400'
                        }
                      >
                        {c.reliability ? c.reliability[0].toUpperCase() + c.reliability.slice(1) : '—'}
                      </span>
                    </td>
                    <td className="px-3.5 py-2.5 font-medium text-slate-800 dark:text-slate-200">
                      {c.title || c.url}
                    </td>
                    <td className="max-w-xs px-3.5 py-2.5 text-slate-600 dark:text-slate-400 line-clamp-2">
                      {c.snippet || 'External web grounding reference.'}
                    </td>
                    <td className="whitespace-nowrap px-3.5 py-2.5">
                      <a
                        href={c.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 font-mono text-violet-600 hover:underline dark:text-violet-400"
                      >
                        <span className="max-w-[140px] truncate">{domain}</span>
                        <ExternalLink className="h-3 w-3 shrink-0" />
                      </a>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
