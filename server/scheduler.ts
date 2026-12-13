import { getDb, nowIso, logAudit, recordUsage, ensureUserSettings, safeJsonParse, uid } from './db.ts';
import { invokeProviderChat, resolveProviderChainForUser } from './ai.ts';
import { validateProviderUrl } from './security.ts';
import { broadcastToUser } from './realtime.ts';
import { dispatchUserNotification } from './notifications.ts';

const CRON_MONTH_MAP: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};

const CRON_DOW_MAP: Record<string, number> = {
  sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6,
};

interface ParsedCron {
  minutes: Set<number>;
  hours: Set<number>;
  dom: Set<number>;
  months: Set<number>;
  dow: Set<number>;
  domAny: boolean;
  dowAny: boolean;
}

function parseCronTokenValue(raw: string, min: number, max: number, aliases?: Record<string, number>, map7To0 = false): number | null {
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
  if (map7To0 && val === 7) return 0;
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
      const single = parseCronTokenValue(base, min, max, aliases, false);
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
      const start = parseCronTokenValue(rangeParts[0], min, max, aliases, false);
      const end = parseCronTokenValue(rangeParts[1], min, max, aliases, false);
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

export function parseCronExpression(rawExpr: string): ParsedCron | null {
  const cleaned = String(rawExpr || '').trim().replace(/^cron\s+/i, '').trim();
  const fields = cleaned.split(/\s+/);
  if (fields.length !== 5) return null;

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

export function computeNextRun(schedule: string, fromDate = new Date()): string {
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
    const days: Record<string, number> = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
    const targetDay = days[weeklyMatch[1]];
    const hh = Number(weeklyMatch[2]);
    const mm = Number(weeklyMatch[3]);
    if (hh > 23 || mm > 59) return '';
    next.setHours(hh, mm, 0, 0);
    let diff = (targetDay - next.getDay() + 7) % 7;
    if (diff === 0 && next.getTime() <= fromDate.getTime()) diff = 7;
    next.setDate(next.getDate() + diff);
    return next.toISOString();
  }

  const cronNext = computeNextCronRun(schedule, fromDate);
  if (cronNext) return cronNext;

  return '';
}

export interface AutomationPipelineConfig {
  sourceType?: 'manual_or_cron' | 'webhook_inbound' | 'gmail_webhook' | 'https_json';
  sourceUrl?: string;
  dataMappingHint?: string;
  targetChannel?: string;
}

export interface AutomationRow {
  id: string;
  user_id: string;
  name: string;
  schedule: string;
  prompt: string;
  provider_id: string;
  integration?: string;
  integration_config_json?: string;
  pipeline_json?: string;
  webhook_token?: string;
  folder_id?: string | null;
  enabled: number;
  next_run_at: string;
  last_run_at: string;
  last_status: string;
  last_output: string;
  last_error: string;
  created_at: string;
  updated_at: string;
}

export function parseNaturalLanguageAutomation(input: string): {
  name: string;
  schedule: string;
  prompt: string;
  integration: string;
  target: string;
} {
  const raw = String(input || '').trim();
  const low = raw.toLowerCase();

  let integration = 'none';
  if (low.includes('whatsapp')) integration = 'whatsapp';
  else if (low.includes('calendar') || low.includes('meeting') || low.includes('event')) integration = 'google_calendar';
  else if (low.includes('gmail') || low.includes('email')) integration = 'gmail';
  else if (low.includes('slack')) integration = 'slack';
  else if (low.includes('notion')) integration = 'notion';
  else if (low.includes('webhook')) integration = 'webhook';
  else if (low.includes('sms') || low.includes('text message')) integration = 'sms_android';

  let schedule = 'Daily 09:00';
  const timeMatch = low.match(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/);
  let hh = 9;
  let mm = 0;
  if (timeMatch) {
    hh = Number(timeMatch[1]);
    mm = Number(timeMatch[2] || 0);
    const mer = timeMatch[3];
    if (mer === 'pm' && hh < 12) hh += 12;
    if (mer === 'am' && hh === 12) hh = 0;
    hh = Math.min(23, Math.max(0, hh));
    mm = Math.min(59, Math.max(0, mm));
  }
  const hhmm = `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;

  const rawCronMatch = raw.match(/(?:^|\s)((?:\*\/\d+|\d+(?:[-,]\d+)*|\*)\s+(?:\*\/\d+|\d+(?:[-,]\d+)*|\*)\s+(?:\*\/\d+|\d+(?:[-,]\d+)*|\*)\s+(?:\*\/\d+|\d+(?:[-,]\d+)*|\*)\s+(?:\*\/\d+|\d+(?:[-,]\d+)*|\*))(?:\s|$)/);
  const everyMatch = low.match(/every\s+(\d+)\s*(min|minute|minutes|hour|hours)/);
  const weekMatch = low.match(/\b(sun|mon|tue|wed|thu|fri|sat)(?:day|nesday|rsday|urday|sday)?\b/);
  if (rawCronMatch && parseCronExpression(rawCronMatch[1])) {
    schedule = rawCronMatch[1].trim();
  } else if (low.includes('manual')) {
    schedule = 'Manual';
  } else if (low.includes('weekday')) {
    schedule = `${mm} ${hh} * * 1-5`;
  } else if (low.includes('weekend')) {
    schedule = `${mm} ${hh} * * 0,6`;
  } else if (everyMatch) {
    const unit = everyMatch[2].startsWith('hour') ? 'hours' : 'minutes';
    schedule = `Every ${everyMatch[1]} ${unit}`;
  } else if (low.includes('hourly') || low.includes('every hour')) {
    schedule = 'Hourly';
  } else if (low.includes('weekly') && weekMatch) {
    schedule = `Weekly ${weekMatch[1]} ${hhmm}`;
  } else if (low.includes('daily') || low.includes('every day') || timeMatch) {
    schedule = `Daily ${hhmm}`;
  }

  const phoneMatch = raw.match(/(\+?\d[\d\s\-()]{6,18}\d)/);
  const target = phoneMatch ? phoneMatch[1].trim() : '';
  const name = raw.split(/[.!?\n]/)[0].trim().slice(0, 56) || 'Scheduled Automation';
  return { name, schedule, prompt: raw, integration, target };
}

export interface ExecuteAutomationOptions {
  triggerType?: 'manual' | 'schedule' | 'webhook';
  inboundPayload?: unknown;
}

export async function executeAutomation(
  auto: AutomationRow,
  opts: ExecuteAutomationOptions = {}
): Promise<AutomationRow> {
  const d = getDb();
  const startedAt = nowIso();
  const startedMs = Date.now();
  const triggerType = opts.triggerType || 'manual';
  const nextRun = auto.enabled ? computeNextRun(auto.schedule) : '';
  const integration = auto.integration || 'none';
  const cfg = safeJsonParse<Record<string, string>>(auto.integration_config_json, {});
  const pipeline = safeJsonParse<AutomationPipelineConfig>(auto.pipeline_json, {});

  let sourceSummary = triggerType === 'webhook' ? 'Inbound webhook event' : `Triggered (${triggerType})`;
  let dispatchTarget = cfg.webhookUrl || cfg.target || integration;
  let dispatchStatus = 'ok';
  let outputForRun = '';

  try {
    const settings = ensureUserSettings(auto.user_id);
    const chain = resolveProviderChainForUser(
      auto.user_id,
      auto.provider_id || 'auto',
      'chat',
      settings.defaultProviderId,
      'tool_call'
    );

    // Stage 1: Collect incoming event payload and/or live HTTPS JSON source
    const contextSections: string[] = [];

    if (opts.inboundPayload !== undefined && opts.inboundPayload !== null) {
      let serialized = '';
      if (typeof opts.inboundPayload === 'string') {
        serialized = opts.inboundPayload;
      } else {
        try {
          serialized = JSON.stringify(opts.inboundPayload, null, 2);
        } catch {
          serialized = String(opts.inboundPayload);
        }
      }
      const trimmedPayload = serialized.trim().slice(0, 14_000);
      if (trimmedPayload && trimmedPayload !== '{}') {
        contextSections.push(`[INBOUND EVENT PAYLOAD (${pipeline.sourceType || 'webhook'})]\n${trimmedPayload}`);
        sourceSummary = `Payload (${trimmedPayload.length} chars) via ${pipeline.sourceType || triggerType}`;
      }
    }

    if (pipeline.sourceUrl && pipeline.sourceUrl.trim()) {
      const safeSourceUrl = await validateProviderUrl(pipeline.sourceUrl.trim(), false);
      const sourceRes = await fetch(safeSourceUrl, {
        method: 'GET',
        headers: { Accept: 'application/json, text/plain, */*' },
        signal: AbortSignal.timeout(8000),
      });
      const sourceBody = (await sourceRes.text()).slice(0, 16_000);
      if (!sourceRes.ok) {
        throw new Error(`Data source returned HTTP ${sourceRes.status}`);
      }
      contextSections.push(`[LIVE DATA SOURCE SNAPSHOT (${safeSourceUrl})]\n${sourceBody}`);
      sourceSummary = `HTTP ${sourceRes.status} from ${new URL(safeSourceUrl).hostname}`;
    }

    if (pipeline.dataMappingHint && pipeline.dataMappingHint.trim()) {
      contextSections.push(`[EXTRACTION & MAPPING HINT]\n${pipeline.dataMappingHint.trim()}`);
    }

    const integrationNote =
      integration !== 'none'
        ? `\nTarget Platform: ${integration}${cfg.target ? ` (Target: ${cfg.target})` : ''}. Format the final message concisely and ready for ${integration} dispatch.`
        : '';

    const fullPrompt = contextSections.length
      ? `${auto.prompt}\n\n${contextSections.join('\n\n')}`
      : auto.prompt;

    // Stage 2: AI processing with multi-provider rotation & failover
    let res;
    let lastErr: unknown;
    for (const candidate of chain) {
      try {
        res = await invokeProviderChat({
          provider: candidate.provider,
          rawKey: candidate.rawKey,
          modelOverride: candidate.chosenModel,
          systemPrompt: `You are running an event-driven AI pipeline named "${auto.name}". Analyze the provided source data and instructions cleanly, and output the final formatted message ready for dispatch.${integrationNote}`,
          history: [],
          prompt: fullPrompt,
          maxTokens: settings.maxTokens,
          temperature: settings.temperature,
        });
        break;
      } catch (err) {
        lastErr = err;
      }
    }
    if (!res) throw lastErr || new Error('All providers failed');

    // Stage 3: Target dispatch (Webhook / WhatsApp / Slack / etc.)
    let finalOutput = res.reply;
    if (cfg.webhookUrl) {
      const safeWebhook = await validateProviderUrl(cfg.webhookUrl, false);
      const webhookBody =
        integration === 'whatsapp'
          ? {
              automationId: auto.id,
              name: auto.name,
              channel: 'whatsapp',
              to: cfg.target || '',
              triggerType,
              executedAt: startedAt,
              messaging_product: 'whatsapp',
              type: 'text',
              text: { body: res.reply.slice(0, 4096) },
              output: res.reply,
            }
          : {
              automationId: auto.id,
              name: auto.name,
              channel: integration,
              target: cfg.target || '',
              triggerType,
              executedAt: startedAt,
              output: res.reply,
            };
      const hookRes = await fetch(safeWebhook, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(webhookBody),
        signal: AbortSignal.timeout(8000),
      });
      dispatchStatus = hookRes.ok ? `http_${hookRes.status}` : `http_err_${hookRes.status}`;
      dispatchTarget = safeWebhook;
      finalOutput += `\n\n---\nTarget dispatch (${integration}): HTTP ${hookRes.status}`;
    } else if (integration === 'whatsapp' && cfg.target) {
      const digits = cfg.target.replace(/[^\d]/g, '');
      const waLink = `https://wa.me/${digits}?text=${encodeURIComponent(res.reply.slice(0, 1000))}`;
      dispatchTarget = `whatsapp:${cfg.target}`;
      dispatchStatus = 'ready_link';
      finalOutput += `\n\n---\nWhatsApp Ready Link: [Open WhatsApp Dispatch](${waLink})`;
    }

    outputForRun = finalOutput;

    d.prepare(
      `UPDATE automations
       SET last_run_at = ?, next_run_at = ?, last_status = 'ok', last_output = ?, last_error = '', updated_at = ?
       WHERE id = ? AND user_id = ?`
    ).run(startedAt, nextRun, finalOutput, startedAt, auto.id, auto.user_id);

    d.prepare(
      `INSERT INTO automation_runs (id, automation_id, user_id, trigger_type, source_summary, output_text, dispatch_target, dispatch_status, latency_ms, error, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?)`
    ).run(
      uid('run'),
      auto.id,
      auto.user_id,
      triggerType,
      sourceSummary.slice(0, 300),
      finalOutput.slice(0, 16_000),
      String(dispatchTarget || integration).slice(0, 300),
      dispatchStatus,
      Math.max(1, Date.now() - startedMs),
      startedAt
    );

    recordUsage(auto.user_id, {
      providerName: res.providerName,
      model: res.model,
      action: 'automation',
      latencyMs: res.latencyMs,
      tokensIn: res.tokensIn,
      tokensOut: res.tokensOut,
      status: 'ok',
    });
    logAudit(auto.user_id, 'info', 'Automation executed', `${auto.name} · ${triggerType} · ${integration} · ${res.providerName}`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Execution failed';
    dispatchStatus = 'error';
    d.prepare(
      `UPDATE automations
       SET last_run_at = ?, next_run_at = ?, last_status = 'error', last_error = ?, updated_at = ?
       WHERE id = ? AND user_id = ?`
    ).run(startedAt, nextRun, msg, startedAt, auto.id, auto.user_id);

    d.prepare(
      `INSERT INTO automation_runs (id, automation_id, user_id, trigger_type, source_summary, output_text, dispatch_target, dispatch_status, latency_ms, error, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'error', ?, ?, ?)`
    ).run(
      uid('run'),
      auto.id,
      auto.user_id,
      triggerType,
      sourceSummary.slice(0, 300),
      outputForRun.slice(0, 4000),
      String(dispatchTarget || integration).slice(0, 300),
      Math.max(1, Date.now() - startedMs),
      msg.slice(0, 500),
      startedAt
    );
    logAudit(auto.user_id, 'error', 'Automation failed', `${auto.name}: ${msg}`);
  }

  const updated = d
    .prepare('SELECT * FROM automations WHERE id = ? AND user_id = ?')
    .get(auto.id, auto.user_id) as unknown as AutomationRow;

  if (updated) {
    broadcastToUser(auto.user_id, { type: 'automation:upsert', automation: updated });
    await dispatchUserNotification(auto.user_id, {
      category: 'automations',
      title: updated.last_status === 'ok' ? `Pipeline completed: ${updated.name}` : `Pipeline failed: ${updated.name}`,
      body:
        updated.last_status === 'ok'
          ? updated.last_output.replace(/\s+/g, ' ').slice(0, 180)
          : updated.last_error || 'Pipeline run encountered an error.',
      url: '/?view=automations',
      priority: updated.last_status === 'error' ? 'high' : 'normal',
    });
  }

  return updated;
}

let schedulerTimer: ReturnType<typeof setInterval> | null = null;
let schedulerRunning = false;

export function startAutomationScheduler(): void {
  if (schedulerTimer) return;
  schedulerTimer = setInterval(async () => {
    if (schedulerRunning) return;
    schedulerRunning = true;
    try {
      const due = getDb()
        .prepare(
          `SELECT * FROM automations
           WHERE enabled = 1 AND next_run_at != '' AND next_run_at <= ?
           LIMIT 5`
        )
        .all(nowIso()) as unknown as AutomationRow[];
      for (const row of due) {
        await executeAutomation(row);
      }
    } catch {
      // ignore background tick error
    } finally {
      schedulerRunning = false;
    }
  }, 30_000);
  if (typeof schedulerTimer.unref === 'function') schedulerTimer.unref();
}

export function stopAutomationScheduler(): void {
  if (schedulerTimer) {
    clearInterval(schedulerTimer);
    schedulerTimer = null;
  }
}
