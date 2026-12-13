import React, { useMemo, useState } from 'react';
import { AlertCircle, Calendar, Check, Clock, Sliders, Sparkles, Terminal } from 'lucide-react';
import {
  CRON_PRESETS,
  compactNumberList,
  describeSchedule,
  getNextTriggerTimes,
  isValidSchedule,
  parseCronExpression,
  scheduleToCronFields,
  splitCronFields,
} from '../utils/cron';

type SchedulerTab = 'visual' | 'presets' | 'expression';
type CadenceKind = 'minutes' | 'hourly' | 'daily' | 'weekly' | 'monthly';

const WEEKDAYS = [
  { val: 1, short: 'Mon' },
  { val: 2, short: 'Tue' },
  { val: 3, short: 'Wed' },
  { val: 4, short: 'Thu' },
  { val: 5, short: 'Fri' },
  { val: 6, short: 'Sat' },
  { val: 0, short: 'Sun' },
];

const MONTHS = [
  { val: 1, short: 'Jan' },
  { val: 2, short: 'Feb' },
  { val: 3, short: 'Mar' },
  { val: 4, short: 'Apr' },
  { val: 5, short: 'May' },
  { val: 6, short: 'Jun' },
  { val: 7, short: 'Jul' },
  { val: 8, short: 'Aug' },
  { val: 9, short: 'Sep' },
  { val: 10, short: 'Oct' },
  { val: 11, short: 'Nov' },
  { val: 12, short: 'Dec' },
];

const MINUTE_INTERVALS = [1, 2, 5, 10, 15, 20, 30, 45];

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function inferCadenceFromValue(value: string): CadenceKind {
  const fields = scheduleToCronFields(value);
  if (!fields) return 'daily';
  const [mF, hF, domF, , dowF] = fields;
  if (mF.startsWith('*/') || mF === '*') return 'minutes';
  if (hF === '*' || hF.startsWith('*/')) return 'hourly';
  if (domF !== '*') return 'monthly';
  if (dowF !== '*') return 'weekly';
  return 'daily';
}

export const CronScheduler: React.FC<{
  value: string;
  onChange: (nextSchedule: string) => void;
}> = ({ value, onChange }) => {
  const [activeTab, setActiveTab] = useState<SchedulerTab>('visual');
  const [cadenceOverride, setCadenceOverride] = useState<CadenceKind | null>(null);

  const isManual = value.trim().toLowerCase() === 'manual';
  const valid = useMemo(() => isValidSchedule(value), [value]);
  const summary = useMemo(() => describeSchedule(value), [value]);
  const nextTriggers = useMemo(() => (valid && !isManual ? getNextTriggerTimes(value, 4) : []), [value, valid, isManual]);

  const activeFields = useMemo<[string, string, string, string, string]>(() => {
    return scheduleToCronFields(value) || ['0', '9', '*', '*', '*'];
  }, [value]);

  const parsedCron = useMemo(() => parseCronExpression(activeFields.join(' ')), [activeFields]);
  const activeCadence = cadenceOverride ?? inferCadenceFromValue(value);

  const selectedMinute = parsedCron ? Array.from(parsedCron.minutes).sort((a, b) => a - b)[0] ?? 0 : 0;
  const selectedHours = useMemo(
    () => (parsedCron ? Array.from(parsedCron.hours).sort((a, b) => a - b) : [9]),
    [parsedCron]
  );
  const primaryHour = selectedHours[0] ?? 9;
  const selectedDoms = useMemo(
    () => (parsedCron && !parsedCron.domAny ? Array.from(parsedCron.dom).sort((a, b) => a - b) : [1]),
    [parsedCron]
  );
  const selectedMonths = useMemo(
    () => (parsedCron ? Array.from(parsedCron.months).sort((a, b) => a - b) : Array.from({ length: 12 }, (_, i) => i + 1)),
    [parsedCron]
  );
  const selectedDows = useMemo(
    () => (parsedCron && !parsedCron.dowAny ? Array.from(parsedCron.dow).sort((a, b) => a - b) : [1, 2, 3, 4, 5]),
    [parsedCron]
  );

  const minuteStepMatch = activeFields[0].match(/^\*\/(\d+)$/);
  const activeMinuteStep = activeFields[0] === '*' ? 1 : minuteStepMatch ? Number(minuteStepMatch[1]) : 15;

  const commitCronFields = (next: [string, string, string, string, string]) => {
    onChange(next.join(' '));
  };

  const handleSelectCadence = (kind: CadenceKind) => {
    setCadenceOverride(kind);
    const minStr = String(selectedMinute);
    const hrStr = selectedHours.length < 24 ? compactNumberList(selectedHours) : '9';

    if (kind === 'minutes') {
      const step = activeMinuteStep >= 1 && activeMinuteStep <= 59 ? activeMinuteStep : 15;
      commitCronFields([step === 1 ? '*' : `*/${step}`, '*', '*', '*', '*']);
    } else if (kind === 'hourly') {
      commitCronFields([minStr, '*', '*', '*', '*']);
    } else if (kind === 'daily') {
      commitCronFields([minStr, hrStr, '*', '*', '*']);
    } else if (kind === 'weekly') {
      const dowStr = selectedDows.length > 0 && selectedDows.length < 7 ? compactNumberList(selectedDows) : '1-5';
      commitCronFields([minStr, String(primaryHour), '*', '*', dowStr]);
    } else if (kind === 'monthly') {
      const domStr = selectedDoms.length > 0 && selectedDoms.length < 31 ? compactNumberList(selectedDoms) : '1';
      const monStr = selectedMonths.length === 12 ? '*' : compactNumberList(selectedMonths);
      commitCronFields([minStr, String(primaryHour), domStr, monStr, '*']);
    }
  };

  const handleTimeChange = (timeStr: string) => {
    const m = timeStr.match(/^(\d{2}):(\d{2})$/);
    if (!m) return;
    const hh = Number(m[1]);
    const mm = Number(m[2]);
    if (hh > 23 || mm > 59) return;
    const [, , domF, monF, dowF] = activeFields;
    if (activeCadence === 'daily') {
      commitCronFields([String(mm), String(hh), '*', '*', '*']);
    } else if (activeCadence === 'weekly') {
      commitCronFields([String(mm), String(hh), '*', '*', dowF === '*' ? '1-5' : dowF]);
    } else if (activeCadence === 'monthly') {
      commitCronFields([String(mm), String(hh), domF === '*' ? '1' : domF, monF, '*']);
    } else {
      commitCronFields([String(mm), String(hh), domF, monF, dowF]);
    }
  };

  const toggleHour = (hr: number) => {
    const base = activeFields[1] === '*' ? [] : [...selectedHours];
    const next = base.includes(hr) ? base.filter((h) => h !== hr) : [...base, hr];
    const nextHrField = next.length === 0 || next.length === 24 ? '*' : compactNumberList(next);
    commitCronFields([activeFields[0], nextHrField, activeFields[2], activeFields[3], activeFields[4]]);
  };

  const toggleDow = (dow: number) => {
    const cur = activeFields[4] === '*' ? [] : [...selectedDows];
    const next = cur.includes(dow) ? cur.filter((d) => d !== dow) : [...cur, dow];
    if (next.length === 0) return;
    const nextDow = next.length === 7 ? '*' : compactNumberList(next);
    commitCronFields([String(selectedMinute), String(primaryHour), '*', '*', nextDow]);
  };

  const toggleDom = (day: number) => {
    const cur = activeFields[2] === '*' ? [] : [...selectedDoms];
    const next = cur.includes(day) ? cur.filter((d) => d !== day) : [...cur, day];
    if (next.length === 0) return;
    const nextDom = next.length === 31 ? '*' : compactNumberList(next);
    commitCronFields([String(selectedMinute), String(primaryHour), nextDom, activeFields[3], '*']);
  };

  const toggleMonth = (mon: number) => {
    const cur = activeFields[3] === '*' ? [] : [...selectedMonths];
    const next = cur.includes(mon) ? cur.filter((m) => m !== mon) : [...cur, mon];
    const nextMon = next.length === 0 || next.length === 12 ? '*' : compactNumberList(next);
    commitCronFields([String(selectedMinute), String(primaryHour), activeFields[2] === '*' ? '1' : activeFields[2], nextMon, '*']);
  };

  const updateRawField = (index: number, nextFieldVal: string) => {
    const existing = splitCronFields(value) || [...activeFields];
    const updated: [string, string, string, string, string] = [
      existing[0],
      existing[1],
      existing[2],
      existing[3],
      existing[4],
    ];
    updated[index] = nextFieldVal.trim() || '*';
    setCadenceOverride(null);
    onChange(updated.join(' '));
  };

  const timeValue = `${pad2(primaryHour)}:${pad2(selectedMinute)}`;
  const rawFields = splitCronFields(value) || activeFields;

  return (
    <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/80 p-3.5 dark:border-slate-800 dark:bg-slate-900/50">
      {/* Header & Mode Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <div className="flex h-6 w-6 items-center justify-center rounded-md bg-indigo-500/15 text-indigo-600 dark:text-indigo-400">
            <Clock className="h-3.5 w-3.5" />
          </div>
          <span className="text-xs font-semibold text-slate-800 dark:text-slate-100">Cron Scheduler</span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <div className="flex items-center gap-0.5 rounded-lg bg-slate-200/70 p-0.5 dark:bg-slate-800">
            {(
              [
                { id: 'visual', label: 'Visual Builder', icon: Sliders },
                { id: 'presets', label: 'Presets', icon: Sparkles },
                { id: 'expression', label: 'Cron Syntax', icon: Terminal },
              ] as const
            ).map((tab) => {
              const Icon = tab.icon;
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-medium transition ${
                    active
                      ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-900 dark:text-white'
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
                  }`}
                >
                  <Icon className="h-3 w-3" />
                  {tab.label}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() => {
              setCadenceOverride(null);
              onChange(isManual ? '0 9 * * *' : 'Manual');
            }}
            className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
              isManual
                ? 'border-amber-500/40 bg-amber-500/15 text-amber-700 dark:text-amber-300'
                : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300'
            }`}
          >
            {isManual ? 'Manual Active' : 'Set Manual'}
          </button>
        </div>
      </div>

      {/* Tab 1: Visual Builder */}
      {activeTab === 'visual' && (
        <div className="space-y-3">
          {/* Cadence Switcher */}
          <div className="flex flex-wrap items-center gap-1.5">
            {(['minutes', 'hourly', 'daily', 'weekly', 'monthly'] as const).map((kind) => (
              <button
                key={kind}
                type="button"
                onClick={() => handleSelectCadence(kind)}
                className={`rounded-lg border px-3 py-1.5 text-xs font-medium capitalize transition ${
                  !isManual && activeCadence === kind
                    ? 'border-indigo-500 bg-indigo-600 text-white shadow-sm'
                    : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300'
                }`}
              >
                {kind}
              </button>
            ))}
          </div>

          {/* Minutes Cadence Controls */}
          {activeCadence === 'minutes' && (
            <div className="space-y-2.5 rounded-lg border border-slate-200/80 bg-white p-3 dark:border-slate-800 dark:bg-slate-950/60">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-slate-700 dark:text-slate-300">Run interval (minutes)</span>
                <div className="flex items-center gap-1.5">
                  <span className="text-[11px] text-slate-500 dark:text-slate-400">Custom:</span>
                  <input
                    type="number"
                    min={1}
                    max={59}
                    value={activeMinuteStep}
                    onChange={(e) => {
                      const n = Math.min(59, Math.max(1, Number(e.target.value) || 1));
                      commitCronFields([n === 1 ? '*' : `*/${n}`, activeFields[1], '*', '*', '*']);
                    }}
                    className="w-16 rounded-md border border-slate-200 bg-slate-50 px-2 py-1 font-mono text-xs text-slate-900 outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                  />
                </div>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {MINUTE_INTERVALS.map((step) => {
                  const selected = !isManual && activeMinuteStep === step;
                  return (
                    <button
                      key={step}
                      type="button"
                      onClick={() => commitCronFields([step === 1 ? '*' : `*/${step}`, activeFields[1], '*', '*', '*'])}
                      className={`rounded-md border px-2.5 py-1 font-mono text-xs transition ${
                        selected
                          ? 'border-indigo-500 bg-indigo-500/15 font-semibold text-indigo-700 dark:text-indigo-300'
                          : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400'
                      }`}
                    >
                      Every {step}m
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Hourly Cadence Controls */}
          {activeCadence === 'hourly' && (
            <div className="space-y-3 rounded-lg border border-slate-200/80 bg-white p-3 dark:border-slate-800 dark:bg-slate-950/60">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-slate-700 dark:text-slate-300">Trigger minute past the hour</span>
                <div className="flex flex-wrap items-center gap-1.5">
                  {[0, 15, 30, 45].map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => commitCronFields([String(m), activeFields[1], '*', '*', '*'])}
                      className={`rounded-md border px-2.5 py-1 font-mono text-xs ${
                        !isManual && selectedMinute === m
                          ? 'border-indigo-500 bg-indigo-500/15 font-semibold text-indigo-700 dark:text-indigo-300'
                          : 'border-slate-200 bg-slate-50 text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400'
                      }`}
                    >
                      :{pad2(m)}
                    </button>
                  ))}
                  <input
                    type="number"
                    min={0}
                    max={59}
                    value={selectedMinute}
                    onChange={(e) => {
                      const n = Math.min(59, Math.max(0, Number(e.target.value) || 0));
                      commitCronFields([String(n), activeFields[1], '*', '*', '*']);
                    }}
                    aria-label="Minute past the hour"
                    className="w-16 rounded-md border border-slate-200 bg-slate-50 px-2 py-1 font-mono text-xs text-slate-900 outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                  />
                </div>
              </div>

              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                    Active hours ({activeFields[1] === '*' ? 'All 24 hours' : `${selectedHours.length} selected`})
                  </span>
                  <button
                    type="button"
                    onClick={() => commitCronFields([String(selectedMinute), '*', '*', '*', '*'])}
                    className="text-[11px] font-medium text-indigo-600 hover:underline dark:text-indigo-400"
                  >
                    All Hours
                  </button>
                </div>
                <div className="grid grid-cols-8 gap-1 sm:grid-cols-12">
                  {Array.from({ length: 24 }, (_, h) => {
                    const active = activeFields[1] !== '*' && selectedHours.includes(h);
                    return (
                      <button
                        key={h}
                        type="button"
                        onClick={() => toggleHour(h)}
                        className={`rounded py-1 font-mono text-[11px] transition ${
                          active
                            ? 'bg-indigo-600 font-semibold text-white'
                            : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-900 dark:text-slate-400 dark:hover:bg-slate-800'
                        }`}
                      >
                        {pad2(h)}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {/* Daily Cadence Controls */}
          {activeCadence === 'daily' && (
            <div className="space-y-3 rounded-lg border border-slate-200/80 bg-white p-3 dark:border-slate-800 dark:bg-slate-950/60">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-xs font-medium text-slate-700 dark:text-slate-200">Exact trigger time</div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    Pick a primary time or select multiple hours below
                  </div>
                </div>
                <input
                  type="time"
                  value={timeValue}
                  onChange={(e) => handleTimeChange(e.target.value)}
                  className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 font-mono text-sm font-semibold text-slate-900 outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                />
              </div>

              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                    Trigger hours at :{pad2(selectedMinute)} (multi-select)
                  </span>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => commitCronFields([String(selectedMinute), '9,17', '*', '*', '*'])}
                      className="text-[11px] text-indigo-600 hover:underline dark:text-indigo-400"
                    >
                      9am & 5pm
                    </button>
                    <button
                      type="button"
                      onClick={() => commitCronFields([String(selectedMinute), '8,12,18', '*', '*', '*'])}
                      className="text-[11px] text-indigo-600 hover:underline dark:text-indigo-400"
                    >
                      3x Daily
                    </button>
                  </div>
                </div>
                <div className="grid grid-cols-8 gap-1 sm:grid-cols-12">
                  {Array.from({ length: 24 }, (_, h) => {
                    const active = selectedHours.includes(h) && activeFields[1] !== '*';
                    return (
                      <button
                        key={h}
                        type="button"
                        onClick={() => toggleHour(h)}
                        className={`rounded py-1 font-mono text-[11px] transition ${
                          active
                            ? 'bg-indigo-600 font-semibold text-white'
                            : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-900 dark:text-slate-400 dark:hover:bg-slate-800'
                        }`}
                      >
                        {pad2(h)}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {/* Weekly Cadence Controls */}
          {activeCadence === 'weekly' && (
            <div className="space-y-3 rounded-lg border border-slate-200/80 bg-white p-3 dark:border-slate-800 dark:bg-slate-950/60">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-slate-700 dark:text-slate-200">Days of the week</span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => commitCronFields([String(selectedMinute), String(primaryHour), '*', '*', '1-5'])}
                    className="text-[11px] font-medium text-indigo-600 hover:underline dark:text-indigo-400"
                  >
                    Weekdays
                  </button>
                  <button
                    type="button"
                    onClick={() => commitCronFields([String(selectedMinute), String(primaryHour), '*', '*', '0,6'])}
                    className="text-[11px] font-medium text-indigo-600 hover:underline dark:text-indigo-400"
                  >
                    Weekends
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap gap-1.5">
                {WEEKDAYS.map((d) => {
                  const active = !isManual && activeFields[4] !== '*' && selectedDows.includes(d.val);
                  return (
                    <button
                      key={d.val}
                      type="button"
                      onClick={() => toggleDow(d.val)}
                      className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
                        active
                          ? 'border-indigo-500 bg-indigo-600 text-white'
                          : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300'
                      }`}
                    >
                      {d.short}
                    </button>
                  );
                })}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-2.5 dark:border-slate-800/80">
                <span className="text-xs font-medium text-slate-700 dark:text-slate-200">Trigger time</span>
                <input
                  type="time"
                  value={timeValue}
                  onChange={(e) => handleTimeChange(e.target.value)}
                  className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 font-mono text-sm font-semibold text-slate-900 outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                />
              </div>
            </div>
          )}

          {/* Monthly Cadence Controls */}
          {activeCadence === 'monthly' && (
            <div className="space-y-3 rounded-lg border border-slate-200/80 bg-white p-3 dark:border-slate-800 dark:bg-slate-950/60">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-slate-700 dark:text-slate-200">Day(s) of month</span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => commitCronFields([String(selectedMinute), String(primaryHour), '1', activeFields[3], '*'])}
                    className="text-[11px] font-medium text-indigo-600 hover:underline dark:text-indigo-400"
                  >
                    1st
                  </button>
                  <button
                    type="button"
                    onClick={() => commitCronFields([String(selectedMinute), String(primaryHour), '1,15', activeFields[3], '*'])}
                    className="text-[11px] font-medium text-indigo-600 hover:underline dark:text-indigo-400"
                  >
                    1st & 15th
                  </button>
                  <input
                    type="time"
                    value={timeValue}
                    onChange={(e) => handleTimeChange(e.target.value)}
                    className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 font-mono text-xs font-semibold text-slate-900 outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                  />
                </div>
              </div>

              <div className="grid grid-cols-8 gap-1 sm:grid-cols-11">
                {Array.from({ length: 31 }, (_, i) => i + 1).map((day) => {
                  const active = activeFields[2] !== '*' && selectedDoms.includes(day);
                  return (
                    <button
                      key={day}
                      type="button"
                      onClick={() => toggleDom(day)}
                      className={`rounded py-1 font-mono text-[11px] transition ${
                        active
                          ? 'bg-indigo-600 font-semibold text-white'
                          : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-900 dark:text-slate-400 dark:hover:bg-slate-800'
                      }`}
                    >
                      {day}
                    </button>
                  );
                })}
              </div>

              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                    Months ({activeFields[3] === '*' ? 'All months' : `${selectedMonths.length} selected`})
                  </span>
                  <button
                    type="button"
                    onClick={() => commitCronFields([String(selectedMinute), String(primaryHour), activeFields[2] === '*' ? '1' : activeFields[2], '*', '*'])}
                    className="text-[11px] font-medium text-indigo-600 hover:underline dark:text-indigo-400"
                  >
                    All Months
                  </button>
                </div>
                <div className="grid grid-cols-6 gap-1 sm:grid-cols-12">
                  {MONTHS.map((m) => {
                    const active = activeFields[3] !== '*' && selectedMonths.includes(m.val);
                    return (
                      <button
                        key={m.val}
                        type="button"
                        onClick={() => toggleMonth(m.val)}
                        className={`rounded py-1 text-[11px] font-medium transition ${
                          active
                            ? 'bg-indigo-600 text-white'
                            : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-900 dark:text-slate-400 dark:hover:bg-slate-800'
                        }`}
                      >
                        {m.short}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Tab 2: Quick Presets */}
      {activeTab === 'presets' && (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {CRON_PRESETS.map((preset) => {
            const active = value.trim().toLowerCase() === preset.expr.toLowerCase();
            return (
              <button
                key={preset.expr}
                type="button"
                onClick={() => {
                  setCadenceOverride(null);
                  onChange(preset.expr);
                }}
                className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left transition ${
                  active
                    ? 'border-indigo-500 bg-indigo-500/10 text-indigo-700 dark:text-indigo-300'
                    : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-300'
                }`}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 text-xs font-semibold">
                    {active && <Check className="h-3 w-3 shrink-0 text-indigo-500" />}
                    <span className="truncate">{preset.label}</span>
                  </div>
                  <div className="truncate text-[11px] text-slate-500 dark:text-slate-400">{preset.note}</div>
                </div>
                <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                  {preset.expr}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {/* Tab 3: Raw 5-Field Cron Expression */}
      {activeTab === 'expression' && (
        <div className="space-y-3 rounded-lg border border-slate-200/80 bg-white p-3 dark:border-slate-800 dark:bg-slate-950/60">
          <div className="grid grid-cols-5 gap-2">
            {[
              { label: 'Minute', hint: '0–59', idx: 0 },
              { label: 'Hour', hint: '0–23', idx: 1 },
              { label: 'Day (Mo)', hint: '1–31', idx: 2 },
              { label: 'Month', hint: '1–12', idx: 3 },
              { label: 'Weekday', hint: '0–6', idx: 4 },
            ].map((field) => (
              <div key={field.label}>
                <label className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-300">
                  {field.label}
                </label>
                <input
                  value={isManual ? '*' : rawFields[field.idx]}
                  onChange={(e) => updateRawField(field.idx, e.target.value)}
                  placeholder="*"
                  className="w-full rounded-md border border-slate-200 bg-slate-50 px-2 py-1.5 text-center font-mono text-xs text-slate-900 outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                />
                <div className="mt-0.5 text-center text-[10px] text-slate-400">{field.hint}</div>
              </div>
            ))}
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-300">
              Full Schedule String (5-field Cron, Daily HH:MM, Every N min, or Manual)
            </label>
            <input
              required
              value={value}
              onChange={(e) => {
                setCadenceOverride(null);
                onChange(e.target.value);
              }}
              placeholder="0 9 * * 1-5"
              className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs text-slate-900 outline-none focus:border-indigo-500 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
            />
            <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
              Syntax: <code className="font-mono">*</code> any · <code className="font-mono">*/15</code> every 15 ·{' '}
              <code className="font-mono">1-5</code> Mon–Fri · <code className="font-mono">1,15</code> multiple values
            </div>
          </div>
        </div>
      )}

      {/* Live Human-Readable Summary & Upcoming Trigger Times */}
      <div
        className={`rounded-lg border px-3 py-2.5 ${
          valid
            ? 'border-indigo-200/80 bg-indigo-50/50 dark:border-indigo-900/50 dark:bg-indigo-950/20'
            : 'border-rose-300 bg-rose-50/70 dark:border-rose-900/60 dark:bg-rose-950/30'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs">
            {valid ? (
              <Calendar className="h-3.5 w-3.5 shrink-0 text-indigo-600 dark:text-indigo-400" />
            ) : (
              <AlertCircle className="h-3.5 w-3.5 shrink-0 text-rose-600 dark:text-rose-400" />
            )}
            <span className={valid ? 'font-medium text-slate-800 dark:text-slate-100' : 'font-medium text-rose-700 dark:text-rose-300'}>
              {summary}
            </span>
          </div>
          <code className="rounded bg-white/90 px-2 py-0.5 font-mono text-[11px] text-slate-700 ring-1 ring-slate-200 dark:bg-slate-900 dark:text-slate-200 dark:ring-slate-700">
            {value.trim() || 'empty'}
          </code>
        </div>

        {nextTriggers.length > 0 && (
          <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-indigo-200/60 pt-2 dark:border-indigo-900/40">
            <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Next triggers:</span>
            {nextTriggers.map((dt, idx) => (
              <span
                key={`${dt.toISOString()}_${idx}`}
                className="rounded-md bg-white/90 px-2 py-0.5 font-mono text-[11px] text-slate-700 ring-1 ring-slate-200/80 dark:bg-slate-900/90 dark:text-slate-300 dark:ring-slate-700/80"
              >
                {dt.toLocaleString(undefined, {
                  weekday: 'short',
                  month: 'short',
                  day: 'numeric',
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
