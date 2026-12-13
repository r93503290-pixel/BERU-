import React, { useMemo, useState } from 'react';
import { Check, Play, Sparkles, Undo2 } from 'lucide-react';
import { apiFetch } from '../utils/api';

interface CodeStudioWorkspaceProps {
  code: string;
  setCode: React.Dispatch<React.SetStateAction<string>>;
  language: string;
  setLanguage: React.Dispatch<React.SetStateAction<string>>;
  selectedProviderId: string;
  onToast: (msg: string, type?: 'ok' | 'err') => void;
}

interface ReviewResponse {
  summary: string;
  issues: string[];
  fixedCode: string;
  providerName: string;
  model: string;
  latencyMs: number;
}

export const CodeStudioWorkspace: React.FC<CodeStudioWorkspaceProps> = ({
  code,
  setCode,
  language,
  setLanguage,
  selectedProviderId,
  onToast,
}) => {
  const [instruction, setInstruction] = useState('Review for bugs, security issues, and UI polish, then fix them.');
  const [undoStack, setUndoStack] = useState<string[]>([]);
  const [reviewing, setReviewing] = useState(false);
  const [reviewResult, setReviewResult] = useState<ReviewResponse | null>(null);
  const [previewNonce, setPreviewNonce] = useState(0);

  const previewHtml = useMemo(() => {
    const trimmed = code.trim();
    if (language === 'html' || trimmed.startsWith('<!doctype') || trimmed.startsWith('<html') || trimmed.startsWith('<div')) {
      return code;
    }
    if (language === 'svg' || trimmed.startsWith('<svg')) {
      return `<!doctype html><html><body style="margin:0;display:flex;align-items:center;justify-content:center;min-height:100vh;background:#0f172a;color:#f8fafc">${code}</body></html>`;
    }
    return `<!doctype html>
<html>
<head><meta charset="utf-8"><style>body{font-family:system-ui,sans-serif;padding:16px;background:#0f172a;color:#e2e8f0;margin:0}pre{background:#1e293b;padding:12px;border-radius:8px;overflow:auto}</style></head>
<body>
<div id="app"></div>
<pre id="console"></pre>
<script>
const out = document.getElementById('console');
const log = (...args) => { out.textContent += args.map(a => typeof a === 'object' ? JSON.stringify(a, null, 2) : String(a)).join(' ') + '\\n'; };
console.log = log; console.error = log; console.warn = log;
try {
${code}
} catch (err) {
  log('Runtime Error:', err.message);
}
</script>
</body>
</html>`;
  }, [code, language, previewNonce]);

  const handleReviewAndFix = async () => {
    setReviewing(true);
    setReviewResult(null);
    try {
      const data = await apiFetch<ReviewResponse>('/api/code/review', {
        method: 'POST',
        body: JSON.stringify({ code, language, instruction, providerId: selectedProviderId }),
      });
      setReviewResult(data);
      onToast(`Review completed (${data.latencyMs}ms)`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Code review failed.', 'err');
    } finally {
      setReviewing(false);
    }
  };

  const handleApplyFix = () => {
    if (!reviewResult?.fixedCode) return;
    setUndoStack((prev) => [...prev, code]);
    setCode(reviewResult.fixedCode);
    setReviewResult(null);
    onToast('Applied AI fix (Undo available).');
  };

  const handleUndo = () => {
    if (!undoStack.length) return;
    const prev = undoStack[undoStack.length - 1];
    setUndoStack((s) => s.slice(0, -1));
    setCode(prev);
    onToast('Reverted to previous code.');
  };

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-2.5 dark:border-slate-800">
        <div className="flex items-center gap-2">
          <h2 className="font-display text-base font-bold text-slate-900 dark:text-white">Code Studio</h2>
          <select
            value={language}
            onChange={(e) => setLanguage(e.target.value)}
            className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
          >
            <option value="html">HTML / CSS / JS</option>
            <option value="javascript">JavaScript</option>
            <option value="svg">SVG</option>
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setPreviewNonce((n) => n + 1)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 whitespace-nowrap"
          >
            <Play className="h-3.5 w-3.5" />
            Run Preview
          </button>
          <button
            type="button"
            disabled={!undoStack.length}
            onClick={handleUndo}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 whitespace-nowrap"
          >
            <Undo2 className="h-3.5 w-3.5" />
            Undo ({undoStack.length})
          </button>
          <button
            type="button"
            disabled={reviewing || !code.trim()}
            onClick={handleReviewAndFix}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-40 whitespace-nowrap"
          >
            <Sparkles className="h-3.5 w-3.5" />
            {reviewing ? 'Reviewing…' : 'AI Review & Fix'}
          </button>
        </div>
      </div>

      <div className="flex items-center gap-2 border-b border-slate-200 bg-slate-50 px-4 py-2 dark:border-slate-800 dark:bg-slate-900/40">
        <input
          type="text"
          value={instruction}
          onChange={(e) => setInstruction(e.target.value)}
          placeholder="Optional review instruction…"
          className="flex-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-900 outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
        />
      </div>

      {reviewResult && (
        <div className="border-b border-indigo-200 bg-indigo-50/70 px-4 py-3 dark:border-indigo-900/50 dark:bg-indigo-950/30">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1 text-xs">
              <div className="font-semibold text-indigo-950 dark:text-indigo-100">
                {reviewResult.summary} · {reviewResult.providerName}
              </div>
              {reviewResult.issues.length > 0 && (
                <ul className="list-disc space-y-0.5 pl-4 text-indigo-900 dark:text-indigo-200">
                  {reviewResult.issues.map((iss, idx) => (
                    <li key={idx}>{iss}</li>
                  ))}
                </ul>
              )}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleApplyFix}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500 whitespace-nowrap"
              >
                <Check className="h-3.5 w-3.5" />
                Apply Fix
              </button>
              <button
                type="button"
                onClick={() => setReviewResult(null)}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
              >
                Dismiss
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="grid flex-1 grid-cols-1 overflow-hidden lg:grid-cols-2">
        <div className="flex flex-col border-b border-slate-200 lg:border-b-0 lg:border-r dark:border-slate-800">
          <textarea
            value={code}
            onChange={(e) => setCode(e.target.value)}
            spellCheck={false}
            className="h-full w-full flex-1 resize-none bg-slate-950 p-4 font-mono text-[13px] leading-relaxed text-slate-100 outline-none"
          />
        </div>
        <div className="flex flex-col bg-white dark:bg-slate-950">
          <div className="border-b border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-500 dark:border-slate-800 dark:text-slate-400">
            Live Sandboxed Preview
          </div>
          <iframe
            key={previewNonce}
            title="Live Code Preview"
            sandbox="allow-scripts"
            srcDoc={previewHtml}
            className="h-full w-full flex-1 border-0 bg-white"
          />
        </div>
      </div>
    </div>
  );
};
