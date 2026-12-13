import React, { useEffect, useState } from 'react';
import { Accessibility, Play, RefreshCw, Send, Settings, Smartphone, X } from 'lucide-react';
import { apiFetch } from '../utils/api';
import {
  captureAccessibilityScreen,
  dispatchAccessibilityGesture,
  getAccessibilityServiceStatus,
  openAndroidAccessibilitySettings,
} from '../utils/androidBridge';
import type { AccessibilitySnapshot, GestureCommand, ParsedScreenElement } from '../types';

interface AccessibilityInspectorModalProps {
  open: boolean;
  onClose: () => void;
  selectedProviderId: string;
  selectedModel: string;
  onToast: (msg: string, type?: 'ok' | 'err') => void;
}

export const AccessibilityInspectorModal: React.FC<AccessibilityInspectorModalProps> = ({
  open,
  onClose,
  selectedProviderId,
  selectedModel,
  onToast,
}) => {
  const [nativeStatus, setNativeStatus] = useState<{ nativeAvailable: boolean; enabled: boolean }>({
    nativeAvailable: false,
    enabled: false,
  });
  const [bridgeMode, setBridgeMode] = useState<'native' | 'web_bridge'>('web_bridge');
  const [snapshot, setSnapshot] = useState<AccessibilitySnapshot | null>(null);
  const [elements, setElements] = useState<ParsedScreenElement[]>([]);
  const [goal, setGoal] = useState('Type "Running 5 min late" into message box and tap Send');
  const [planSummary, setPlanSummary] = useState('');
  const [commands, setCommands] = useState<GestureCommand[]>([]);
  const [executionLog, setExecutionLog] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  const syncCapture = async () => {
    setBusy(true);
    try {
      const status = await getAccessibilityServiceStatus();
      setNativeStatus(status);
      const captured = await captureAccessibilityScreen();
      setBridgeMode(captured.mode);
      const res = await apiFetch<{
        snapshot: AccessibilitySnapshot;
        elements: ParsedScreenElement[];
      }>('/api/accessibility/snapshot', {
        method: 'POST',
        body: JSON.stringify({ snapshot: captured.snapshot }),
      });
      setSnapshot(res.snapshot);
      setElements(res.elements || []);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to capture UI hierarchy.', 'err');
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (open) {
      syncCapture().catch(() => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  if (!open) return null;

  const handlePlanAndRun = async (executeImmediately: boolean) => {
    const clean = goal.trim();
    if (!clean || busy) return;
    setBusy(true);
    setPlanSummary('');
    try {
      const res = await apiFetch<{
        summary: string;
        commands: GestureCommand[];
        elements: ParsedScreenElement[];
      }>('/api/accessibility/plan', {
        method: 'POST',
        body: JSON.stringify({
          prompt: clean,
          snapshot,
          providerId: selectedProviderId,
          model: selectedModel || undefined,
        }),
      });
      setPlanSummary(res.summary);
      setCommands(res.commands || []);
      if (res.elements?.length) setElements(res.elements);

      if (executeImmediately && res.commands?.length) {
        const logs: string[] = [];
        for (const cmd of res.commands) {
          const execRes = await dispatchAccessibilityGesture(cmd);
          await apiFetch('/api/accessibility/execute', {
            method: 'POST',
            body: JSON.stringify({ command: cmd }),
          }).catch(() => {});
          logs.push(execRes.detail);
        }
        setExecutionLog((prev) => [...logs, ...prev].slice(0, 16));
        onToast(`Executed ${res.commands.length} gesture step(s).`);
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Accessibility planning failed.', 'err');
    } finally {
      setBusy(false);
    }
  };

  const runSingleCommand = async (cmd: GestureCommand) => {
    try {
      const execRes = await dispatchAccessibilityGesture(cmd);
      await apiFetch('/api/accessibility/execute', {
        method: 'POST',
        body: JSON.stringify({ command: cmd }),
      }).catch(() => {});
      setExecutionLog((prev) => [execRes.detail, ...prev].slice(0, 16));
      onToast(execRes.detail);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Gesture failed.', 'err');
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-label="Android Accessibility Inspector"
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[88dvh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white text-slate-900 shadow-2xl dark:border-white/10 dark:bg-[#12141A] dark:text-slate-100"
      >
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5 dark:border-white/10">
          <div className="flex items-center gap-2.5">
            <Accessibility className="h-4.5 w-4.5 text-slate-700 dark:text-slate-200" />
            <h2 className="font-display text-sm font-semibold">
              Accessibility UI Hierarchy & Autonomous Control
            </h2>
          </div>
          <div className="flex items-center gap-2">
            {nativeStatus.nativeAvailable && !nativeStatus.enabled && (
              <button
                type="button"
                onClick={() => openAndroidAccessibilitySettings().catch(() => {})}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-2.5 py-1 text-xs font-medium hover:bg-slate-100 dark:border-white/15 dark:hover:bg-white/10"
              >
                <Settings className="h-3.5 w-3.5" />
                Enable Service
              </button>
            )}
            <button
              type="button"
              onClick={() => syncCapture()}
              disabled={busy}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium hover:bg-slate-100 disabled:opacity-50 dark:border-white/10 dark:hover:bg-white/10"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} />
              Capture Tree
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close inspector"
              className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-800 dark:hover:bg-white/10 dark:hover:text-white"
            >
              <X className="h-4.5 w-4.5" />
            </button>
          </div>
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5 text-xs">
          {/* Runtime Mode Summary */}
          <div className="flex flex-wrap items-center gap-2 text-slate-500 dark:text-slate-400">
            <Smartphone className="h-3.5 w-3.5" />
            <span>
              {bridgeMode === 'native'
                ? 'Native Android AccessibilityService connected'
                : 'Live Web Bridge (native BeruAccessibilityService activates inside Android build)'}
            </span>
            {snapshot && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">
                  {snapshot.packageName} ({snapshot.screenWidth}x{snapshot.screenHeight})
                </span>
                <span aria-hidden="true">·</span>
                <span className="tabular-nums">{elements.length} nodes</span>
              </>
            )}
          </div>

          {/* Goal Runner */}
          <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3 dark:border-white/10 dark:bg-[#181A22]">
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Autonomous Screen Command (Voice / Text Prompt)
            </label>
            <div className="flex flex-col gap-2 sm:flex-row">
              <input
                value={goal}
                onChange={(e) => setGoal(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handlePlanAndRun(true);
                }}
                placeholder="e.g. Type hello into the reply field and tap Send"
                className="flex-1 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 outline-none focus:border-slate-400 dark:border-white/10 dark:bg-[#101218] dark:text-slate-100"
              />
              <div className="flex gap-1.5">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => handlePlanAndRun(false)}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50 dark:border-white/15 dark:bg-[#1E2028] dark:text-slate-200 dark:hover:bg-white/10 whitespace-nowrap"
                >
                  Plan
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => handlePlanAndRun(true)}
                  className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-white dark:text-slate-950 dark:hover:bg-slate-200 whitespace-nowrap"
                >
                  <Send className="h-3.5 w-3.5" />
                  Plan & Execute
                </button>
              </div>
            </div>
            {planSummary && (
              <p className="text-slate-600 dark:text-slate-300">{planSummary}</p>
            )}
          </div>

          {/* Planned Gesture Commands */}
          {commands.length > 0 && (
            <div className="space-y-1.5">
              <div className="font-medium text-slate-700 dark:text-slate-300">Dispatched Gesture Sequence</div>
              <div className="divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white dark:divide-white/10 dark:border-white/10 dark:bg-[#16181F]">
                {commands.map((cmd, idx) => (
                  <div key={idx} className="flex items-center justify-between gap-3 px-3 py-2">
                    <div className="min-w-0">
                      <div className="font-mono text-[11px] font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
                        {idx + 1}. {cmd.action}
                        {cmd.x !== undefined && cmd.y !== undefined ? ` (${cmd.x}, ${cmd.y})` : ''}
                        {cmd.text ? ` "${cmd.text}"` : ''}
                      </div>
                      <div className="truncate text-slate-500 dark:text-slate-400">{cmd.reason}</div>
                    </div>
                    <button
                      type="button"
                      onClick={() => runSingleCommand(cmd)}
                      className="inline-flex shrink-0 items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-[11px] font-medium hover:bg-slate-100 dark:border-white/10 dark:hover:bg-white/10"
                    >
                      <Play className="h-3 w-3" />
                      Run
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Parsed UI Node Hierarchy */}
          <div className="space-y-1.5">
            <div className="font-medium text-slate-700 dark:text-slate-300">Active UI Hierarchy Nodes</div>
            <div className="divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white dark:divide-white/10 dark:border-white/10 dark:bg-[#16181F]">
              {elements.length === 0 ? (
                <div className="p-4 text-center text-slate-400">No UI nodes captured yet.</div>
              ) : (
                elements.map((el) => (
                  <div key={el.nodeId} className="flex items-center justify-between gap-3 px-3 py-2">
                    <div className="min-w-0">
                      <div className="truncate font-medium text-slate-800 dark:text-slate-200">
                        [{el.index}] {el.role} · {el.label}
                      </div>
                      <div className="truncate font-mono text-[11px] text-slate-400 tabular-nums">
                        {el.nodeId} · ({el.bounds.centerX}, {el.bounds.centerY})
                        {el.resourceId ? ` · ${el.resourceId}` : ''}
                      </div>
                    </div>
                    {el.clickable && (
                      <button
                        type="button"
                        onClick={() =>
                          runSingleCommand({
                            action: 'tap',
                            targetNodeId: el.nodeId,
                            x: el.bounds.centerX,
                            y: el.bounds.centerY,
                            reason: `Tap "${el.label}"`,
                          })
                        }
                        className="shrink-0 rounded-md border border-slate-200 px-2 py-1 text-[11px] font-medium hover:bg-slate-100 dark:border-white/10 dark:hover:bg-white/10"
                      >
                        Tap Node
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>

          {executionLog.length > 0 && (
            <div className="space-y-1">
              <div className="font-medium text-slate-700 dark:text-slate-300">Gesture Execution Log</div>
              <div className="space-y-1 rounded-xl border border-slate-200 bg-slate-50 p-2.5 font-mono text-[11px] text-slate-600 dark:border-white/10 dark:bg-[#16181F] dark:text-slate-300">
                {executionLog.map((line, i) => (
                  <div key={i}>{line}</div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
