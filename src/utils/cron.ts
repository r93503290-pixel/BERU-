const CRON_MONTH_MAP: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};

const CRON_DOW_MAP: Record<string, number> = {
  sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6,
};

const DOW_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH_NAMES = ['', 'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export interface ParsedCron {
  minutes: Set<number>;
  hours: Set<number>;
  dom: Set<number>;
  months: Set<number>;
  dow: Set<number>;
  domAny: boolean;
  dowAny: boolean;
}

export interface CronPreset {
  label: string;
  expr: string;
  note: string;
}

export const CRON_PRESETS: CronPreset[] = [
  { label: 'Every 5 min', expr: '*/5 * * * *', note: 'High-frequency polling' },
  { label: 'Every 15 min', expr: '*/15 * * * *', note: 'Quarter-hour sync' },
  { label: 'Every 30 min', expr: '*/30 * * * *', note: 'Half-hour check-in' },
  { label: 'Hourly (:00)', expr: '0 * * * *', note: 'Top of every hour' },
  { label: 'Daily 09:00', expr: '0 9 * * *', note: 'Morning briefing' },
  { label: 'Weekdays 09:00', expr: '0 9 * * 1-5', note: 'Mon–Fri work start' },
  { label: 'Weekends 10:00', expr: '0 10 * * 0,6', note: 'Sat & Sun morning' },
  { label: 'Weekly Mon 09:00', expr: '0 9 * * 1', note: 'Weekly kickoff' },
  { label: 'Monthly 1st 09:00', expr: '0 9 1 * *', note: 'First day of month' },
  { label: 'Manual', expr: 'Manual', note: 'Run on demand only' },
];

function parseCronTokenValue(
  raw: string,
  min: number,
  max: number,
  aliases?: Record<string, number>
): number | null {
  const cleaned = raw.trim().toLowerCase();
  if (!cleaned) return null;
  let val: number;
  if (aliases && Object.prototype.hasOwnProperty.call(aliases, cleaned)) {
    val = aliases[cleaned];
  } else if (/^\d+$/.test(cleaned)) {
    val = Number(cleaned);
  } else {
    return null;
  }
  if (!Number.isSafeInteger(val) || val < min || val > max) return null;
  return val;
}

function parseCronField(
  expr: string,
  min: number,
  max: number,
  aliases?: Record<string, number>,
  map7To0 = false
): { values: Set<number>; any: boolean } | null {
  const trimmed = expr.trim();
  if (!trimmed) return null;
  const any = trimmed === '*';
  const values = new Set<number>();

  for (const part of trimmed.split(',')) {
    const seg = part.trim();
    if (!seg) return null;
    const slashParts = seg.split('/');
    if (slashParts.length > 2) return null;

    let step = 1;
    if (slashParts.length === 2) {
      if (!/^\d+$/.test(slashParts[1])) return null;
      step = Number(slashParts[1]);
      if (!Number.isSafeInteger(step) || step < 1 || step > max - min + 1) return null;
    }

    const base = slashParts[0];
    if (base === '*') {
      for (let v = min; v <= max; v += step) {
        values.add(map7To0 && v === 7 ? 0 : v);
      }
      continue;
    }

    const rangeParts = base.split('-');
    if (rangeParts.length === 1) {
      const single = parseCronTokenValue(base, min, max, aliases);
      if (single === null) return null;
      if (slashParts.length === 2) {
        for (let v = single; v <= max; v += step) {
          values.add(map7To0 && v === 7 ? 0 : v);
        }
      } else {
        values.add(map7To0 && single === 7 ? 0 : single);
      }
      continue;
    }

    if (rangeParts.length === 2) {
      const start = parseCronTokenValue(rangeParts[0], min, max, aliases);
      const end = parseCronTokenValue(rangeParts[1], min, max, aliases);
      if (start === null || end === null || start > end) return null;
      for (let v = start; v <= end; v += step) {
        values.add(map7To0 && v === 7 ? 0 : v);
      }
      continue;
    }

    return null;
  }

  return values.size > 0 ? { values, any } : null;
}

export function splitCronFields(rawExpr: string): [string, string, string, string, string] | null {
  const cleaned = String(rawExpr || '').trim().replace(/^cron\s+/i, '').trim();
  const fields = cleaned.split(/\s+/);
  if (fields.length !== 5) return null;
  return [fields[0], fields[1], fields[2], fields[3], fields[4]];
}

export function parseCronExpression(rawExpr: string): ParsedCron | null {
  const fields = splitCronFields(rawExpr);
  if (!fields) return null;

  const minF = parseCronField(fields[0], 0, 59);
  const hourF = parseCronField(fields[1], 0, 23);
  const domF = parseCronField(fields[2], 1, 31);
  const monF = parseCronField(fields[3], 1, 12, CRON_MONTH_MAP);
  const dowF = parseCronField(fields[4], 0, 7, CRON_DOW_MAP, true);

  if (!minF || !hourF || !domF || !monF || !dowF) return null;
  return {
    minutes: minF.values,
    hours: hourF.values,
    dom: domF.values,
    months: monF.values,
    dow: dowF.values,
    domAny: domF.any,
    dowAny: dowF.any,
  };
}

export function computeNextCronRun(rawExpr: string, fromDate = new Date()): string {
  if (Number.isNaN(fromDate.getTime())) return '';
  const parsed = parseCronExpression(rawExpr);
  if (!parsed) return '';

  const cur = new Date(fromDate.getTime());
  cur.setSeconds(0, 0);
  cur.setTime(cur.getTime() + 60_000);

  const limitMs = fromDate.getTime() + 732 * 24 * 60 * 60 * 1000;
  let guard = 0;

  while (cur.getTime() <= limitMs && guard < 120_000) {
    guard++;
    const month = cur.getMonth() + 1;
    if (!parsed.months.has(month)) {
      cur.setMonth(cur.getMonth() + 1, 1);
      cur.setHours(0, 0, 0, 0);
      continue;
    }

    const dom = cur.getDate();
    const dow = cur.getDay();
    const dayMatch =
      !parsed.domAny && !parsed.dowAny
        ? parsed.dom.has(dom) || parsed.dow.has(dow)
        : parsed.dom.has(dom) && parsed.dow.has(dow);

    if (!dayMatch) {
      cur.setDate(cur.getDate() + 1);
      cur.setHours(0, 0, 0, 0);
      continue;
    }

    const hour = cur.getHours();
    if (!parsed.hours.has(hour)) {
      cur.setHours(hour + 1, 0, 0, 0);
      continue;
    }

    const minute = cur.getMinutes();
    if (!parsed.minutes.has(minute)) {
      cur.setMinutes(minute + 1, 0, 0);
      continue;
    }

    return cur.toISOString();
  }

  return '';
}

export function computeNextScheduleRun(schedule: string, fromDate = new Date()): string {
  const s = String(schedule || '').trim().toLowerCase();
  if (!s || s === 'manual' || Number.isNaN(fromDate.getTime())) return '';

  const next = new Date(fromDate.getTime());
  if (s === 'hourly') {
    next.setTime(next.getTime() + 60 * 60 * 1000);
    return next.toISOString();
  }

  const intervalMatch = s.match(/^every\s+(\d{1,6})\s+(min|mins|minute|minutes|hour|hours)$/);
  if (intervalMatch) {
    const amount = Number(intervalMatch[1]);
    if (!Number.isSafeInteger(amount) || amount < 1 || amount > 525600) return '';
    const unit = intervalMatch[2];
    const multiplier = unit.startsWith('min') ? 60_000 : 3_600_000;
    next.setTime(next.getTime() + amount * multiplier);
    return next.toISOString();
  }

  const dailyMatch = s.match(/^daily\s+(\d{1,2}):(\d{2})$/);
  if (dailyMatch) {
    const hh = Number(dailyMatch[1]);
    const mm = Number(dailyMatch[2]);
    if (hh > 23 || mm > 59) return '';
    next.setHours(hh, mm, 0, 0);
    if (next.getTime() <= fromDate.getTime()) next.setDate(next.getDate() + 1);
    return next.toISOString();
  }

  const weeklyMatch = s.match(/^weekly\s+(sun|mon|tue|wed|thu|fri|sat)\s+(\d{1,2}):(\d{2})$/);
  if (weeklyMatch) {
    const targetDay = CRON_DOW_MAP[weeklyMatch[1]];
    const hh = Number(weeklyMatch[2]);
    const mm = Number(weeklyMatch[3]);
    if (hh > 23 || mm > 59) return '';
    next.setHours(hh, mm, 0, 0);
    let diff = (targetDay - next.getDay() + 7) % 7;
    if (diff === 0 && next.getTime() <= fromDate.getTime()) diff = 7;
    next.setDate(next.getDate() + diff);
    return next.toISOString();
  }

  return computeNextCronRun(schedule, fromDate);
}

export function isValidSchedule(schedule: string): boolean {
  const s = String(schedule || '').trim().toLowerCase();
  if (!s) return false;
  if (s === 'manual') return true;
  return Boolean(computeNextScheduleRun(schedule));
}

export function getNextTriggerTimes(schedule: string, count = 4, fromDate = new Date()): Date[] {
  const results: Date[] = [];
  let cursor = new Date(fromDate.getTime());
  for (let i = 0; i < count; i++) {
    const iso = computeNextScheduleRun(schedule, cursor);
    if (!iso) break;
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) break;
    results.push(d);
    cursor = d;
  }
  return results;
}

export function getNextTriggerFromExpression(
  schedule: string,
  nowDate = new Date(),
  storedNextRunAt?: string | null
): Date | null {
  const raw = String(schedule || '').trim();
  if (!raw || raw.toLowerCase() === 'manual') return null;

  // For cron expressions and wall-clock schedules (Daily / Weekly), always compute dynamically from the expression.
  if (parseCronExpression(raw) || /^(daily|weekly)\s+/i.test(raw)) {
    const iso = computeNextScheduleRun(raw, nowDate);
    if (!iso) return null;
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? null : d;
  }

  // For relative interval schedules ("Hourly", "Every N min"), honor a valid future server timestamp if present.
  if (storedNextRunAt) {
    const stored = new Date(storedNextRunAt);
    if (!Number.isNaN(stored.getTime()) && stored.getTime() > nowDate.getTime()) {
      return stored;
    }
  }

  const iso = computeNextScheduleRun(raw, nowDate);
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function formatCountdown(
  targetDate: Date,
  nowMs = Date.now()
): { label: string; isImminent: boolean; isDueNow: boolean } {
  const diffMs = targetDate.getTime() - nowMs;
  if (!Number.isFinite(diffMs) || diffMs <= 0) {
    return { label: 'Due now', isImminent: true, isDueNow: true };
  }

  const totalSeconds = Math.floor(diffMs / 1000);
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  let label = '';
  if (days > 0) {
    label = `in ${days}d ${hours}h ${pad2(minutes)}m`;
  } else if (hours > 0) {
    label = `in ${hours}h ${pad2(minutes)}m ${pad2(seconds)}s`;
  } else if (minutes > 0) {
    label = `in ${minutes}m ${pad2(seconds)}s`;
  } else {
    label = `in ${seconds}s`;
  }

  return {
    label,
    isImminent: totalSeconds <= 300,
    isDueNow: false,
  };
}

export function scheduleToCronFields(schedule: string): [string, string, string, string, string] | null {
  const s = String(schedule || '').trim().toLowerCase();
  if (!s || s === 'manual') return null;

  const cronFields = splitCronFields(schedule);
  if (cronFields && parseCronExpression(schedule)) return cronFields;

  if (s === 'hourly') return ['0', '*', '*', '*', '*'];

  const intervalMatch = s.match(/^every\s+(\d{1,6})\s+(min|mins|minute|minutes|hour|hours)$/);
  if (intervalMatch) {
    const amount = Number(intervalMatch[1]);
    if (intervalMatch[2].startsWith('min') && amount >= 1 && amount <= 59) {
      return [`*/${amount}`, '*', '*', '*', '*'];
    }
    if (intervalMatch[2].startsWith('hour') && amount >= 1 && amount <= 23) {
      return ['0', `*/${amount}`, '*', '*', '*'];
    }
  }

  const dailyMatch = s.match(/^daily\s+(\d{1,2}):(\d{2})$/);
  if (dailyMatch) {
    const hh = Number(dailyMatch[1]);
    const mm = Number(dailyMatch[2]);
    if (hh <= 23 && mm <= 59) return [String(mm), String(hh), '*', '*', '*'];
  }

  const weeklyMatch = s.match(/^weekly\s+(sun|mon|tue|wed|thu|fri|sat)\s+(\d{1,2}):(\d{2})$/);
  if (weeklyMatch) {
    const day = CRON_DOW_MAP[weeklyMatch[1]];
    const hh = Number(weeklyMatch[2]);
    const mm = Number(weeklyMatch[3]);
    if (hh <= 23 && mm <= 59) return [String(mm), String(hh), '*', '*', String(day)];
  }

  return null;
}

export function compactNumberList(nums: number[]): string {
  const sorted = Array.from(new Set(nums)).sort((a, b) => a - b);
  if (!sorted.length) return '*';
  const chunks: string[] = [];
  let start = sorted[0];
  let end = sorted[0];
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i] === end + 1) {
      end = sorted[i];
    } else {
      chunks.push(end - start >= 2 ? `${start}-${end}` : end > start ? `${start},${end}` : `${start}`);
      start = sorted[i];
      end = sorted[i];
    }
  }
  chunks.push(end - start >= 2 ? `${start}-${end}` : end > start ? `${start},${end}` : `${start}`);
  return chunks.join(',');
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function describeSchedule(schedule: string): string {
  const raw = String(schedule || '').trim();
  const low = raw.toLowerCase();
  if (!raw) return 'Enter a schedule or pick a preset';
  if (low === 'manual') return 'Manual trigger only (runs when triggered manually)';
  if (low === 'hourly') return 'Every hour (60-minute interval)';

  const intervalMatch = low.match(/^every\s+(\d{1,6})\s+(min|mins|minute|minutes|hour|hours)$/);
  if (intervalMatch) {
    const amt = Number(intervalMatch[1]);
    if (amt < 1 || amt > 525600) return 'Invalid interval range';
    const unit = intervalMatch[2].startsWith('min') ? (amt === 1 ? 'minute' : 'minutes') : amt === 1 ? 'hour' : 'hours';
    return `Every ${amt} ${unit}`;
  }

  const dailyMatch = low.match(/^daily\s+(\d{1,2}):(\d{2})$/);
  if (dailyMatch) {
    const hh = Number(dailyMatch[1]);
    const mm = Number(dailyMatch[2]);
    if (hh > 23 || mm > 59) return 'Invalid daily time';
    return `Every day at ${pad2(hh)}:${pad2(mm)}`;
  }

  const weeklyMatch = low.match(/^weekly\s+(sun|mon|tue|wed|thu|fri|sat)\s+(\d{1,2}):(\d{2})$/);
  if (weeklyMatch) {
    const hh = Number(weeklyMatch[2]);
    const mm = Number(weeklyMatch[3]);
    if (hh > 23 || mm > 59) return 'Invalid weekly time';
    const dayIdx = CRON_DOW_MAP[weeklyMatch[1]];
    const fullDays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    return `Every ${fullDays[dayIdx]} at ${pad2(hh)}:${pad2(mm)}`;
  }

  const fields = splitCronFields(raw);
  const parsed = parseCronExpression(raw);
  if (!fields || !parsed) {
    return 'Invalid schedule — use 5-field cron (m h dom mon dow), Daily HH:MM, Every N min, or Manual';
  }

  const [mF, hF, domF, monF, dowF] = fields;
  const mins = Array.from(parsed.minutes).sort((a, b) => a - b);
  const hrs = Array.from(parsed.hours).sort((a, b) => a - b);
  const doms = Array.from(parsed.dom).sort((a, b) => a - b);
  const mons = Array.from(parsed.months).sort((a, b) => a - b);
  const dows = Array.from(parsed.dow).sort((a, b) => a - b);

  let timePart = '';
  if (mF === '*' && hF === '*') {
    timePart = 'Every minute';
  } else if (/^\*\/(\d+)$/.test(mF) && hF === '*') {
    const step = Number(mF.slice(2));
    timePart = step === 1 ? 'Every minute' : `Every ${step} minutes`;
  } else if (/^\*\/(\d+)$/.test(mF) && hrs.length < 24) {
    const step = Number(mF.slice(2));
    const hrLabel = hrs.map((h) => `${pad2(h)}:xx`).join(', ');
    timePart = `Every ${step} min during ${hrLabel}`;
  } else if (mins.length === 1 && hrs.length === 24 && hF === '*') {
    timePart = mins[0] === 0 ? 'Every hour on the hour' : `Every hour at :${pad2(mins[0])}`;
  } else if (mins.length === 1 && /^\*\/(\d+)$/.test(hF)) {
    const step = Number(hF.slice(2));
    timePart = `Every ${step} hours at :${pad2(mins[0])}`;
  } else if (mins.length <= 3 && hrs.length <= 4 && mins.length * hrs.length <= 6) {
    const times: string[] = [];
    for (const h of hrs) {
      for (const m of mins) {
        times.push(`${pad2(h)}:${pad2(m)}`);
      }
    }
    timePart = `At ${times.join(', ')}`;
  } else {
    const minLabel = mF === '*' ? 'every min' : `min ${mins.slice(0, 6).join(',')}${mins.length > 6 ? '…' : ''}`;
    const hrLabel = hF === '*' ? 'every hour' : `hr ${hrs.slice(0, 6).map(pad2).join(',')}${hrs.length > 6 ? '…' : ''}`;
    timePart = `At ${minLabel} of ${hrLabel}`;
  }

  const dayParts: string[] = [];
  if (!parsed.dowAny) {
    const dowKey = dows.join(',');
    if (dowKey === '1,2,3,4,5') dayParts.push('weekdays (Mon–Fri)');
    else if (dowKey === '0,6') dayParts.push('weekends (Sat, Sun)');
    else dayParts.push(dows.map((d) => DOW_NAMES[d]).join(', '));
  }
  if (!parsed.domAny) {
    dayParts.push(`day ${doms.join(', ')} of month`);
  }

  const dayDesc =
    dayParts.length === 0
      ? ''
      : !parsed.domAny && !parsed.dowAny
        ? ` on ${dayParts.join(' or ')}`
        : ` on ${dayParts[0]}`;

  const monthDesc =
    monF.trim() === '*' || mons.length === 12
      ? ''
      : ` in ${mons.map((m) => MONTH_NAMES[m]).join(', ')}`;

  if (timePart === 'Every minute' && !dayDesc && !monthDesc) return 'Every minute';
  return `${timePart}${dayDesc}${monthDesc}`;
}
