import {
  buildResearchSubQueries,
  buildSystemPrompt,
  formatAiError,
  resolveProviderChainForUser,
  streamWithFailover,
  type ChatHistoryTurn,
  type Citation,
  type NormalizedProvider,
} from './ai.ts';
import {
  createResearchReportRecord,
  ensureUserSettings,
  getDb,
  getResearchReportRecord,
  listResearchReportRecords,
  nowIso,
  recordUsage,
  safeJsonParse,
  uid,
  updateResearchReportRecord,
  type ResearchReportRow,
} from './db.ts';
import { dispatchUserNotification } from './notifications.ts';
import { broadcastToUser } from './realtime.ts';
import {
  canonicalUrlKey,
  readWebPage,
  searchSubQuestionsParallel,
  type SearchHit,
} from './search.ts';

export type ResearchStage =
  | 'planning'
  | 'searching'
  | 'reading'
  | 'analyzing'
  | 'writing'
  | 'completed'
  | 'stopped'
  | 'error';

export interface ResearchSubQuestion {
  id: string;
  question: string;
  angle?: string;
}

export interface ResearchPlan {
  query: string;
  language: string;
  subQuestions: ResearchSubQuestion[];
  estimatedCostUsd: number;
  maxTimeoutSec: number;
  maxSources: number;
  providerName?: string;
  model?: string;
}

export interface ResearchSourceRecord extends Citation {
  id: string;
  subQuestionId?: string;
  readStatus: 'queued' | 'reading' | 'read' | 'failed' | 'skipped';
  readError?: string;
  contentType?: 'html' | 'pdf' | 'snippet';
  textLength?: number;
  extractedText?: string;
}

export interface ResearchFindingRecord {
  subQuestionId: string;
  subQuestion: string;
  claim: string;
  status: 'confirmed' | 'uncertain' | 'opinion';
  citationIndices: number[];
  conflictNote?: string;
  recencyNote?: string;
}

export interface ResearchCitationAudit {
  totalClaimsChecked: number;
  citedClaims: number;
  uncitedClaims: number;
  brokenCitationRefs: number[];
  validUrls: number;
  passed: boolean;
  warnings: string[];
}

export interface ResearchFollowUpMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
  providerName?: string;
  model?: string;
}

export interface ResearchReportRunView {
  id: string;
  user_id: string;
  folder_id: string | null;
  conversation_id: string | null;
  query: string;
  language: string;
  stage: ResearchStage;
  status: 'running' | 'completed' | 'stopped' | 'error';
  background: boolean;
  subQuestions: ResearchSubQuestion[];
  sources: Array<Omit<ResearchSourceRecord, 'extractedText'>>;
  findings: ResearchFindingRecord[];
  unreadableSources: Array<{ url: string; title: string; reason: string }>;
  reportMarkdown: string;
  citationAudit: ResearchCitationAudit | null;
  followUps: ResearchFollowUpMessage[];
  providerName: string;
  model: string;
  fallbackUsed: boolean;
  estimatedCostUsd: number;
  elapsedMs: number;
  error: string;
  createdAt: string;
  updatedAt: string;
}

export type ResearchStreamEvent =
  | { type: 'stage'; stage: ResearchStage; message: string; elapsedMs: number; estimatedCostUsd: number }
  | { type: 'plan'; subQuestions: ResearchSubQuestion[] }
  | { type: 'source_found'; source: Omit<ResearchSourceRecord, 'extractedText'> }
  | { type: 'source_update'; source: Omit<ResearchSourceRecord, 'extractedText'> }
  | { type: 'findings'; findings: ResearchFindingRecord[] }
  | { type: 'report_delta'; text: string }
  | { type: 'done'; run: ResearchReportRunView }
  | { type: 'stopped'; run: ResearchReportRunView }
  | { type: 'error'; error: string; run?: ResearchReportRunView };

export type ResearchLlmRunner = (opts: {
  userId: string;
  providerId?: string;
  systemPrompt: string;
  prompt: string;
  history?: ChatHistoryTurn[];
  maxTokens?: number;
  temperature?: number;
  webSearch?: boolean;
  signal?: AbortSignal;
  onDelta?: (text: string) => void;
}) => Promise<{
  reply: string;
  providerName: string;
  model: string;
  tokensIn: number;
  tokensOut: number;
  failoverFrom?: string;
  citations?: Citation[];
}>;

interface ActiveRunControl {
  controller: AbortController;
  listeners: Set<(ev: ResearchStreamEvent) => void>;
}

const activeResearchRuns = new Map<string, ActiveRunControl>();

export function detectQueryLanguage(query: string, requestedLanguage?: string): 'bn' | 'en' | string {
  const req = String(requestedLanguage || '').trim().toLowerCase();
  if (/[\u0980-\u09FF]/.test(query)) {
    return req && req !== 'auto' && req !== 'en' ? req : 'bn';
  }
  if (req && req !== 'auto') return req;
  return 'en';
}

export function estimateLlmCostUsd(tokensIn: number, tokensOut: number): number {
  // Conservative blended cost estimate (~$0.35 / 1M input, ~$1.40 / 1M output)
  const cost = (Math.max(0, tokensIn) * 0.00000035) + (Math.max(0, tokensOut) * 0.0000014);
  return Number(cost.toFixed(5));
}

function stripJsonFence(raw: string): string {
  return String(raw || '')
    .trim()
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/```$/i, '')
    .trim();
}

function parseJsonSafe<T>(raw: string): T | null {
  const cleaned = stripJsonFence(raw);
  try {
    return JSON.parse(cleaned) as T;
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1)) as T;
      } catch {
        return null;
      }
    }
    return null;
  }
}

async function defaultLlmRunner(opts: {
  userId: string;
  providerId?: string;
  systemPrompt: string;
  prompt: string;
  history?: ChatHistoryTurn[];
  maxTokens?: number;
  temperature?: number;
  webSearch?: boolean;
  signal?: AbortSignal;
  onDelta?: (text: string) => void;
}) {
  const settings = ensureUserSettings(opts.userId);
  const chain = resolveProviderChainForUser(
    opts.userId,
    opts.providerId || 'auto',
    'chat',
    settings.defaultProviderId,
    'analysis'
  );
  const result = await streamWithFailover({
    chain,
    systemPrompt: opts.systemPrompt,
    history: opts.history || [],
    prompt: opts.prompt,
    reasoning: true,
    webSearch: opts.webSearch,
    userId: opts.userId,
    maxTokens: opts.maxTokens || Math.max(2048, settings.maxTokens),
    temperature: opts.temperature ?? 0.25,
    signal: opts.signal,
    onDelta: (t) => opts.onDelta?.(t),
  });
  return {
    reply: result.reply,
    providerName: result.providerName,
    model: result.model,
    tokensIn: result.tokensIn,
    tokensOut: result.tokensOut,
    failoverFrom: result.failoverFrom,
    citations: result.citations,
  };
}

function buildFallbackPlanQuestions(query: string, lang: string): ResearchSubQuestion[] {
  const seed = buildResearchSubQueries(query);
  const clean = query.trim().replace(/[?!.]+$/, '');
  const extras =
    lang === 'bn'
      ? [
          `${clean} সম্পর্কে সাম্প্রতিক তথ্য ও নির্ভরযোগ্য পরিসংখ্যান কী?`,
          `${clean} এর মূল সুবিধা, সীমাবদ্ধতা ও ঝুঁকি কী কী?`,
          `${clean} বিষয়ে বিশেষজ্ঞ বা প্রাইমারি সোর্সগুলোর মতামত ও পার্থক্য কী?`,
        ]
      : [
          `What are the latest verified facts and primary statistics about ${clean}?`,
          `What are the key benefits, limitations, and risks related to ${clean}?`,
          `Where do credible sources or experts disagree regarding ${clean}?`,
        ];

  const merged = [...seed, ...extras];
  const seen = new Set<string>();
  const out: ResearchSubQuestion[] = [];
  for (const q of merged) {
    const t = q.trim();
    const k = t.toLowerCase();
    if (!t || seen.has(k)) continue;
    seen.add(k);
    out.push({ id: `sq_${out.length + 1}`, question: t });
    if (out.length >= 4) break;
  }
  while (out.length < 3) {
    out.push({
      id: `sq_${out.length + 1}`,
      question: `${clean} — key aspect ${out.length + 1}`,
    });
  }
  return out.slice(0, 8);
}

/* ============================================================
   TASK 1: RESEARCH PLANNER (3 to 8 sub-questions)
   ============================================================ */
export async function planResearchQuery(opts: {
  userId: string;
  query: string;
  language?: string;
  providerId?: string;
  signal?: AbortSignal;
  llmRunner?: ResearchLlmRunner;
}): Promise<ResearchPlan> {
  const query = String(opts.query || '').trim();
  if (!query) throw new Error('Research query is required.');
  const settings = ensureUserSettings(opts.userId);
  const language = detectQueryLanguage(query, opts.language || settings.responseLanguage);
  const runner = opts.llmRunner || defaultLlmRunner;

  let subQuestions: ResearchSubQuestion[] = [];
  let providerName = '';
  let model = '';
  let tokensUsedCost = 0;

  try {
    const plannerPrompt = [
      `Break the following research question into 3 to 6 focused, non-overlapping sub-questions for web investigation.`,
      `Keep sub-questions in natural "${language === 'bn' ? 'Bengali / mixed search-friendly' : language}" language (include concise English search keywords in parentheses if helpful for Bengali topics).`,
      `Return STRICT JSON only: {"subQuestions":[{"question":"...","angle":"overview|evidence|comparison|risks|recent"}]}`,
      `User question: ${query}`,
    ].join('\n');

    const res = await runner({
      userId: opts.userId,
      providerId: opts.providerId,
      systemPrompt:
        'You are Beru Research Planner. Decompose complex user questions into 3 to 8 clear, searchable sub-questions. Respond with valid JSON only.',
      prompt: plannerPrompt,
      maxTokens: 700,
      temperature: 0.2,
      signal: opts.signal || AbortSignal.timeout(15_000),
    });
    providerName = res.providerName;
    model = res.model;
    tokensUsedCost = estimateLlmCostUsd(res.tokensIn, res.tokensOut);

    const parsed = parseJsonSafe<{ subQuestions?: Array<{ question?: string; angle?: string } | string> }>(res.reply);
    if (Array.isArray(parsed?.subQuestions)) {
      const seen = new Set<string>();
      for (const item of parsed.subQuestions) {
        const text = (typeof item === 'string' ? item : item?.question || '').trim();
        const k = text.toLowerCase();
        if (!text || text.length < 6 || seen.has(k)) continue;
        seen.add(k);
        subQuestions.push({
          id: `sq_${subQuestions.length + 1}`,
          question: text.slice(0, 220),
          angle: typeof item === 'object' && item?.angle ? String(item.angle).slice(0, 40) : undefined,
        });
        if (subQuestions.length >= 8) break;
      }
    }
  } catch {
    // Fallback cleanly to deterministic planner
  }

  if (subQuestions.length < 3) {
    const fallback = buildFallbackPlanQuestions(query, language);
    const seen = new Set(subQuestions.map((s) => s.question.toLowerCase()));
    for (const item of fallback) {
      if (!seen.has(item.question.toLowerCase())) {
        subQuestions.push({ id: `sq_${subQuestions.length + 1}`, question: item.question });
        seen.add(item.question.toLowerCase());
      }
      if (subQuestions.length >= 4) break;
    }
  }

  subQuestions = subQuestions.slice(0, 8).map((s, idx) => ({
    ...s,
    id: s.id || `sq_${idx + 1}`,
  }));

  const estimatedCostUsd = Number(
    Math.min(
      settings.researchMaxCostUsd,
      Math.max(0.01, tokensUsedCost + subQuestions.length * 0.008 + settings.researchMaxSources * 0.003)
    ).toFixed(4)
  );

  return {
    query,
    language,
    subQuestions,
    estimatedCostUsd,
    maxTimeoutSec: settings.researchTimeoutSec,
    maxSources: settings.researchMaxSources,
    providerName,
    model,
  };
}

/* ============================================================
   TASK 4: ANALYSIS & CROSS-CHECKING
   ============================================================ */
function sortAndRankSources(sources: ResearchSourceRecord[], maxSources: number): ResearchSourceRecord[] {
  const rank = (s: ResearchSourceRecord) => {
    const rel = s.reliability === 'high' ? 30 : s.reliability === 'medium' ? 20 : 5;
    const textBonus = s.readStatus === 'read' && (s.textLength || 0) > 200 ? 15 : 0;
    const yearMatch = String(s.publishedAt || '').match(/\b(202[4-9]|203\d)\b/);
    const recency = yearMatch ? Number(yearMatch[1]) - 2020 : 0;
    return rel + textBonus + recency;
  };
  return [...sources].sort((a, b) => rank(b) - rank(a)).slice(0, maxSources);
}

export async function analyzeSubQuestions(opts: {
  userId: string;
  query: string;
  language: string;
  subQuestions: ResearchSubQuestion[];
  sources: ResearchSourceRecord[];
  providerId?: string;
  signal?: AbortSignal;
  llmRunner?: ResearchLlmRunner;
}): Promise<{
  findings: ResearchFindingRecord[];
  tokensIn: number;
  tokensOut: number;
  providerName: string;
  model: string;
  fallbackUsed: boolean;
}> {
  const runner = opts.llmRunner || defaultLlmRunner;
  const usableSources = opts.sources.filter(
    (s) => (s.extractedText && s.extractedText.length >= 40) || (s.snippet && s.snippet.length >= 30)
  );
  if (usableSources.length === 0) {
    return {
      findings: [],
      tokensIn: 0,
      tokensOut: 0,
      providerName: '',
      model: '',
      fallbackUsed: false,
    };
  }

  const sourceCatalog = opts.sources
    .map((s, idx) => {
      const content = (s.extractedText || s.excerpt || s.snippet || '').slice(0, 1600);
      if (!content) return '';
      return `[${idx + 1}] Title: ${s.title} | Domain: ${s.domain || 'web'} | Reliability: ${
        s.reliability || 'medium'
      }${s.publishedAt ? ` | Date: ${s.publishedAt}` : ''} | URL: ${s.url}\nContent: ${content}`;
    })
    .filter(Boolean)
    .join('\n\n---\n\n');

  const subQList = opts.subQuestions.map((sq, i) => `${i + 1}. (${sq.id}) ${sq.question}`).join('\n');

  const prompt = [
    `Analyze the extracted source texts for each sub-question below.`,
    `Original topic: ${opts.query}`,
    `Sub-questions:\n${subQList}`,
    `Extracted Sources (use 1-based numbers [1..${opts.sources.length}]):\n${sourceCatalog}`,
    `Rules:`,
    `- Every claim MUST cite at least one source index from 1..${opts.sources.length}.`,
    `- Prefer recent and primary/high-reliability sources.`,
    `- Detect and describe any conflicts/disagreements between sources in "conflictNote".`,
    `- Classify each finding status strictly as "confirmed", "uncertain", or "opinion".`,
    `Return STRICT JSON only:`,
    `{"findings":[{"subQuestionId":"sq_1","claim":"...","status":"confirmed|uncertain|opinion","citationIndices":[1,2],"conflictNote":"","recencyNote":""}]}`,
  ].join('\n\n');

  let findings: ResearchFindingRecord[] = [];
  let tokensIn = 0;
  let tokensOut = 0;
  let providerName = '';
  let model = '';
  let fallbackUsed = false;

  try {
    const res = await runner({
      userId: opts.userId,
      providerId: opts.providerId,
      systemPrompt:
        'You are Beru Deep Research Analyst. Extract verified, conflict-checked claims strictly grounded in the provided sources. Output valid JSON only.',
      prompt,
      maxTokens: 2200,
      temperature: 0.15,
      signal: opts.signal,
    });
    tokensIn = res.tokensIn;
    tokensOut = res.tokensOut;
    providerName = res.providerName;
    model = res.model;
    fallbackUsed = Boolean(res.failoverFrom);

    const parsed = parseJsonSafe<{
      findings?: Array<{
        subQuestionId?: string;
        claim?: string;
        status?: string;
        citationIndices?: number[];
        conflictNote?: string;
        recencyNote?: string;
      }>;
    }>(res.reply);

    const sqMap = new Map(opts.subQuestions.map((s) => [s.id, s.question]));
    if (Array.isArray(parsed?.findings)) {
      for (const f of parsed.findings) {
        const claim = String(f.claim || '').trim();
        if (!claim) continue;
        const validIndices = Array.isArray(f.citationIndices)
          ? Array.from(
              new Set(
                f.citationIndices
                  .map((n) => Number(n))
                  .filter((n) => Number.isInteger(n) && n >= 1 && n <= opts.sources.length)
              )
            )
          : [];
        if (validIndices.length === 0) continue;
        const sqId = f.subQuestionId && sqMap.has(f.subQuestionId) ? f.subQuestionId : opts.subQuestions[0]?.id || 'sq_1';
        const status: ResearchFindingRecord['status'] =
          f.status === 'uncertain' || f.status === 'opinion' ? f.status : 'confirmed';
        findings.push({
          subQuestionId: sqId,
          subQuestion: sqMap.get(sqId) || opts.query,
          claim,
          status,
          citationIndices: validIndices,
          conflictNote: f.conflictNote ? String(f.conflictNote).trim() : undefined,
          recencyNote: f.recencyNote ? String(f.recencyNote).trim() : undefined,
        });
      }
    }
  } catch {
    // Fallback to deterministic synthesis below
  }

  if (findings.length === 0) {
    for (let i = 0; i < Math.min(opts.sources.length, 6); i++) {
      const s = opts.sources[i];
      const text = (s.extractedText || s.snippet || '').trim();
      if (!text) continue;
      const sq = opts.subQuestions.find((q) => q.id === s.subQuestionId) || opts.subQuestions[i % opts.subQuestions.length];
      findings.push({
        subQuestionId: sq?.id || 'sq_1',
        subQuestion: sq?.question || opts.query,
        claim: `${s.title}: ${text.slice(0, 220)}`,
        status: s.reliability === 'high' ? 'confirmed' : s.reliability === 'medium' ? 'uncertain' : 'opinion',
        citationIndices: [i + 1],
        recencyNote: s.publishedAt || undefined,
      });
    }
  }

  return { findings, tokensIn, tokensOut, providerName, model, fallbackUsed };
}

/* ============================================================
   TASK 5: CITATION CHECKER & REPORT WRITER
   ============================================================ */
export function auditReportCitations(
  reportMarkdown: string,
  sources: Array<Pick<Citation, 'url' | 'title'>>
): ResearchCitationAudit {
  const md = String(reportMarkdown || '');
  const brokenSet = new Set<number>();
  const validCitedSet = new Set<number>();

  // Match both [1](https://...) and [1] style numbered citations
  const refMatches = md.matchAll(/\[(\d+)\](?:\((https?:\/\/[^\s)]+)\))?/g);
  for (const m of refMatches) {
    const idx = Number(m[1]);
    const inlineUrl = m[2];
    if (!Number.isInteger(idx) || idx < 1 || idx > sources.length) {
      if (idx > 0) brokenSet.add(idx);
      continue;
    }
    const target = sources[idx - 1];
    if (!target || !/^https?:\/\//i.test(target.url)) {
      brokenSet.add(idx);
      continue;
    }
    if (inlineUrl && canonicalUrlKey(inlineUrl) !== canonicalUrlKey(target.url)) {
      brokenSet.add(idx);
      continue;
    }
    validCitedSet.add(idx);
  }

  const lines = md
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => {
      if (!l || l.length < 32) return false;
      if (/^#{1,6}\s/.test(l)) return false;
      if (/^[-*]{3,}$/.test(l)) return false;
      if (/^\[\d+\]\(https?:\/\//.test(l) || /^\[\d+\]\s+\[/.test(l)) return false;
      if (/^(?:Summary|Short Summary|Recommendation|Sources|Unreadable|সংক্ষিপ্ত সারসংক্ষেপ|সুপারিশ|সূত্র)/i.test(l.replace(/[*#:]/g, '').trim())) {
        return false;
      }
      return true;
    });

  let citedClaims = 0;
  let uncitedClaims = 0;
  for (const line of lines) {
    if (/\[\d+\]/.test(line)) {
      citedClaims += 1;
    } else {
      uncitedClaims += 1;
    }
  }

  const validUrls = sources.filter((s) => /^https?:\/\//i.test(String(s.url || ''))).length;
  const brokenCitationRefs = Array.from(brokenSet).sort((a, b) => a - b);
  const warnings: string[] = [];
  if (brokenCitationRefs.length > 0) {
    warnings.push(`Broken citation reference(s): ${brokenCitationRefs.map((n) => `[${n}]`).join(', ')}`);
  }
  if (validCitedSet.size === 0 && sources.length > 0) {
    warnings.push('No valid source citations found in report body.');
  }
  if (uncitedClaims > citedClaims && sources.length > 0) {
    warnings.push(`${uncitedClaims} statement(s) in body lack inline numbered citations.`);
  }

  return {
    totalClaimsChecked: citedClaims + uncitedClaims,
    citedClaims,
    uncitedClaims,
    brokenCitationRefs,
    validUrls,
    passed: brokenCitationRefs.length === 0 && (sources.length === 0 || validCitedSet.size > 0),
    warnings,
  };
}

/**
 * Ensures every bare [n] citation in the markdown becomes a clickable markdown link [n](url)
 * pointing to the verified source URL, and removes invalid out-of-range references.
 */
export function linkifyNumberedCitations(
  markdown: string,
  sources: Array<Pick<Citation, 'url' | 'title'>>
): string {
  return String(markdown || '').replace(/\[(\d+)\](?!\()/g, (full, numStr) => {
    const idx = Number(numStr);
    const src = Number.isInteger(idx) && idx >= 1 && idx <= sources.length ? sources[idx - 1] : null;
    if (!src || !/^https?:\/\//i.test(src.url)) return '';
    return `[${idx}](${src.url})`;
  });
}

function buildDeterministicReport(opts: {
  query: string;
  language: string;
  subQuestions: ResearchSubQuestion[];
  sources: ResearchSourceRecord[];
  findings: ResearchFindingRecord[];
  unreadableSources: Array<{ url: string; title: string; reason: string }>;
}): string {
  const isBn = opts.language === 'bn';
  const summaryHeading = isBn ? '## সংক্ষিপ্ত সারসংক্ষেপ' : '## Short Summary';
  const detailsHeading = isBn ? '## বিস্তারিত বিশ্লেষণ' : '## Detailed Findings';
  const recHeading = isBn ? '## সুপারিশ' : '## Recommendation';
  const unreadHeading = isBn ? '## যে সোর্সগুলো পড়া যায়নি' : '## Unreadable / Skipped Sources';

  const topFindings = opts.findings.slice(0, 3);
  const summaryBody = topFindings.length
    ? topFindings
        .map((f) => `- ${f.claim} ${f.citationIndices.map((n) => `[${n}](${opts.sources[n - 1]?.url || ''})`).join(' ')}`)
        .join('\n')
    : isBn
      ? `প্রাপ্ত তথ্যগুলো যাচাই করে নিচে উপস্থাপন করা হয়েছে।`
      : `Findings synthesized from the retrieved and verified sources are detailed below.`;

  const bySubQ = new Map<string, ResearchFindingRecord[]>();
  for (const f of opts.findings) {
    const list = bySubQ.get(f.subQuestionId) || [];
    list.push(f);
    bySubQ.set(f.subQuestionId, list);
  }

  const sections = opts.subQuestions
    .map((sq) => {
      const list = bySubQ.get(sq.id) || [];
      const lines = list.length
        ? list.map((f) => {
            const tag =
              f.status === 'confirmed'
                ? isBn
                  ? 'নিশ্চিত'
                  : 'Confirmed'
                : f.status === 'uncertain'
                  ? isBn
                    ? 'অনিশ্চিত'
                    : 'Uncertain'
                  : isBn
                    ? 'মতামত'
                    : 'Opinion';
            const cites = f.citationIndices
              .filter((n) => opts.sources[n - 1]?.url)
              .map((n) => `[${n}](${opts.sources[n - 1].url})`)
              .join(' ');
            const conflict = f.conflictNote
              ? ` (${isBn ? 'ভিন্নমত' : 'Source conflict'}: ${f.conflictNote})`
              : '';
            return `- **[${tag}]** ${f.claim}${conflict} ${cites}`;
          })
        : [
            isBn
              ? `- এই উপ-প্রশ্নটির ওপর সরাসরি পর্যাপ্ত নিশ্চিত তথ্য পাওয়া যায়নি।`
              : `- Insufficient confirmed evidence was retrieved specifically for this sub-question.`,
          ];
      return `### ${sq.question}\n${lines.join('\n')}`;
    })
    .join('\n\n');

  const topRefs = opts.sources
    .slice(0, 2)
    .map((s, idx) => `[${idx + 1}](${s.url})`)
    .join(' ');
  const recBody = isBn
    ? `নিশ্চিতকৃত তথ্য ও প্রাইমারি সোর্স ${topRefs || ''} অনুসারে সিদ্ধান্ত নিন এবং অনিশ্চিত বা মতামত হিসেবে চিহ্নিত অংশগুলো নিজস্ব প্রেক্ষাপটে যাচাই করুন।`
    : `Base key decisions on the findings marked **Confirmed** from primary sources ${topRefs || ''}, and verify items marked **Uncertain** before acting.`;

  const parts = [summaryHeading, summaryBody, detailsHeading, sections, recHeading, recBody];

  if (opts.unreadableSources.length > 0) {
    const unreadLines = opts.unreadableSources
      .map((u) => `- ${u.title || u.url} (${u.url}) — ${u.reason}`)
      .join('\n');
    parts.push(`${unreadHeading}\n${unreadLines}`);
  }

  return parts.join('\n\n');
}

export async function writeResearchReport(opts: {
  userId: string;
  query: string;
  language: string;
  subQuestions: ResearchSubQuestion[];
  sources: ResearchSourceRecord[];
  findings: ResearchFindingRecord[];
  unreadableSources: Array<{ url: string; title: string; reason: string }>;
  partialNote?: string;
  providerId?: string;
  signal?: AbortSignal;
  llmRunner?: ResearchLlmRunner;
  onDelta?: (text: string) => void;
}): Promise<{
  markdown: string;
  audit: ResearchCitationAudit;
  tokensIn: number;
  tokensOut: number;
  providerName: string;
  model: string;
  fallbackUsed: boolean;
}> {
  const runner = opts.llmRunner || defaultLlmRunner;
  const settings = ensureUserSettings(opts.userId);
  const isBn = opts.language === 'bn';

  if (opts.sources.length === 0 || opts.findings.length === 0) {
    const fallbackMd = buildDeterministicReport({
      query: opts.query,
      language: opts.language,
      subQuestions: opts.subQuestions,
      sources: opts.sources,
      findings: opts.findings,
      unreadableSources: opts.unreadableSources,
    });
    const linked = linkifyNumberedCitations(fallbackMd, opts.sources);
    return {
      markdown: linked,
      audit: auditReportCitations(linked, opts.sources),
      tokensIn: 0,
      tokensOut: 0,
      providerName: 'System',
      model: 'deterministic',
      fallbackUsed: false,
    };
  }

  const findingsBlock = opts.findings
    .map(
      (f, i) =>
        `${i + 1}. [${f.subQuestionId} | ${f.subQuestion}] Status=${f.status.toUpperCase()} | Claim: ${
          f.claim
        } | Sources: ${f.citationIndices.map((n) => `[${n}]`).join(',')}${
          f.conflictNote ? ` | Conflict: ${f.conflictNote}` : ''
        }${f.recencyNote ? ` | Date: ${f.recencyNote}` : ''}`
    )
    .join('\n');

  const sourceListBlock = opts.sources
    .map(
      (s, idx) =>
        `[${idx + 1}] ${s.title} (${s.url}) [${s.domain || 'web'}, reliability=${s.reliability || 'medium'}${
          s.publishedAt ? `, date=${s.publishedAt}` : ''
        }]`
    )
    .join('\n');

  const unreadBlock = opts.unreadableSources.length
    ? `\nUnreadable sources (mention clearly at the end so the user knows what could not be read):\n${opts.unreadableSources
        .map((u) => `- ${u.title || u.url} (${u.url}): ${u.reason}`)
        .join('\n')}`
    : '';

  const systemPrompt = [
    buildSystemPrompt(
      { ...settings, responseLanguage: opts.language },
      [],
      { deepResearch: true, webSearch: true, intent: 'analysis' }
    ),
    `Write the Deep Research report in ${isBn ? 'natural Bengali (keeping technical/app terms in English where natural)' : `language "${opts.language}"`}.`,
    `STRICT REPORT STRUCTURE:`,
    `1. Short Summary first (2-4 crisp sentences or bullets).`,
    `2. Detailed Sections covering every investigated sub-question, explicitly tagging findings as Confirmed / Uncertain / Opinion (or নিশ্চিত / অনিশ্চিত / মতামত in Bengali) and highlighting source conflicts.`,
    `3. Concrete Recommendation at the end.`,
    `4. If any sources could not be read, include a brief transparent note at the bottom listing what failed.`,
    `5. CRITICAL CITATION RULE: Every factual claim MUST have a clickable numbered markdown citation like [1](URL) or [1] using ONLY indices 1..${opts.sources.length}. Never invent claims or URLs without a source.`,
  ].join('\n');

  const prompt = [
    `Main Question: ${opts.query}`,
    opts.partialNote ? `Partial Run Notice: ${opts.partialNote}` : '',
    `Verified Findings:\n${findingsBlock}`,
    `Numbered Source Catalog:\n${sourceListBlock}`,
    unreadBlock,
  ]
    .filter(Boolean)
    .join('\n\n');

  let rawMarkdown = '';
  let tokensIn = 0;
  let tokensOut = 0;
  let providerName = '';
  let model = '';
  let fallbackUsed = false;

  try {
    const res = await runner({
      userId: opts.userId,
      providerId: opts.providerId,
      systemPrompt,
      prompt,
      maxTokens: Math.max(2400, settings.maxTokens),
      temperature: 0.2,
      signal: opts.signal,
      onDelta: opts.onDelta,
    });
    rawMarkdown = res.reply.trim();
    tokensIn = res.tokensIn;
    tokensOut = res.tokensOut;
    providerName = res.providerName;
    model = res.model;
    fallbackUsed = Boolean(res.failoverFrom);
  } catch {
    rawMarkdown = buildDeterministicReport({
      query: opts.query,
      language: opts.language,
      subQuestions: opts.subQuestions,
      sources: opts.sources,
      findings: opts.findings,
      unreadableSources: opts.unreadableSources,
    });
    providerName = 'Beru Fallback Synthesizer';
    model = 'deterministic-fallback';
    fallbackUsed = true;
  }

  let linked = linkifyNumberedCitations(rawMarkdown, opts.sources);
  let audit = auditReportCitations(linked, opts.sources);
  if (audit.validUrls > 0 && audit.citedClaims === 0) {
    // Ensure report always has grounded citations if model omitted inline refs
    linked = buildDeterministicReport({
      query: opts.query,
      language: opts.language,
      subQuestions: opts.subQuestions,
      sources: opts.sources,
      findings: opts.findings,
      unreadableSources: opts.unreadableSources,
    });
    audit = auditReportCitations(linked, opts.sources);
  }

  return {
    markdown: linked,
    audit,
    tokensIn,
    tokensOut,
    providerName,
    model,
    fallbackUsed,
  };
}

/* ============================================================
   ROW SERIALIZER & STREAM RUNNER (Background + Stop + Notify)
   ============================================================ */
export function serializeResearchRow(row: ResearchReportRow): ResearchReportRunView {
  const sources = safeJsonParse<ResearchSourceRecord[]>(row.sources_json, []).map(({ extractedText: _drop, ...rest }) => rest);
  return {
    id: row.id,
    user_id: row.user_id,
    folder_id: row.folder_id ?? null,
    conversation_id: row.conversation_id ?? null,
    query: row.query,
    language: row.language,
    stage: (row.stage || 'planning') as ResearchStage,
    status: (row.status || 'running') as ResearchReportRunView['status'],
    background: Boolean(row.background),
    subQuestions: safeJsonParse<ResearchSubQuestion[]>(row.sub_questions_json, []),
    sources,
    findings: safeJsonParse<ResearchFindingRecord[]>(row.findings_json, []),
    unreadableSources: safeJsonParse<Array<{ url: string; title: string; reason: string }>>(
      row.unreadable_sources_json,
      []
    ),
    reportMarkdown: row.report_markdown || '',
    citationAudit: safeJsonParse<ResearchCitationAudit | null>(row.citation_audit_json, null),
    followUps: safeJsonParse<ResearchFollowUpMessage[]>(row.follow_ups_json, []),
    providerName: row.provider_name || '',
    model: row.model || '',
    fallbackUsed: Boolean(row.fallback_used),
    estimatedCostUsd: Number(row.estimated_cost_usd || 0),
    elapsedMs: Number(row.elapsed_ms || 0),
    error: row.error || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function emitRunEvent(userId: string, runId: string, event: ResearchStreamEvent): void {
  const ctrl = activeResearchRuns.get(runId);
  if (ctrl) {
    for (const fn of ctrl.listeners) {
      try {
        fn(event);
      } catch {
        // ignore listener error
      }
    }
  }
  try {
    broadcastToUser(userId, { type: 'research:event', runId, event });
  } catch {
    // ignore realtime broadcast failure
  }
}

export function subscribeResearchRun(
  runId: string,
  listener: (ev: ResearchStreamEvent) => void
): () => void {
  const ctrl = activeResearchRuns.get(runId);
  if (!ctrl) return () => {};
  ctrl.listeners.add(listener);
  return () => {
    ctrl.listeners.delete(listener);
  };
}

export function stopDeepResearchRun(userId: string, runId: string): ResearchReportRunView | null {
  const row = getResearchReportRecord(userId, runId);
  if (!row) return null;
  const ctrl = activeResearchRuns.get(runId);
  if (ctrl) {
    ctrl.controller.abort(new Error('Stopped by user'));
  }
  if (row.status === 'running') {
    const updated = updateResearchReportRecord(userId, runId, {
      stage: 'stopped',
      status: 'stopped',
      error: 'Stopped by user.',
    });
    const view = updated ? serializeResearchRow(updated) : serializeResearchRow(row);
    emitRunEvent(userId, runId, { type: 'stopped', run: view });
    return view;
  }
  return serializeResearchRow(row);
}

export function setResearchRunBackground(userId: string, runId: string, background: boolean): ResearchReportRunView | null {
  const updated = updateResearchReportRecord(userId, runId, { background });
  return updated ? serializeResearchRow(updated) : null;
}

export async function executeDeepResearchRun(opts: {
  runId: string;
  userId: string;
  query: string;
  language?: string;
  subQuestions?: ResearchSubQuestion[];
  providerId?: string;
  background?: boolean;
  llmRunner?: ResearchLlmRunner;
  pageReader?: typeof readWebPage;
}): Promise<ResearchReportRunView> {
  const settings = ensureUserSettings(opts.userId);
  const language = detectQueryLanguage(opts.query, opts.language || settings.responseLanguage);
  const maxTimeoutMs = settings.researchTimeoutSec * 1000;
  const maxCostUsd = settings.researchMaxCostUsd;
  const maxSources = settings.researchMaxSources;

  const controller = new AbortController();
  const existingCtrl = activeResearchRuns.get(opts.runId);
  const listeners = existingCtrl?.listeners || new Set<(ev: ResearchStreamEvent) => void>();
  activeResearchRuns.set(opts.runId, { controller, listeners });

  const startedAt = Date.now();
  let totalCostUsd = 0;
  let totalTokensIn = 0;
  let totalTokensOut = 0;
  let usedProvider = '';
  let usedModel = '';
  let anyFallback = false;

  const timeoutHandle = setTimeout(() => {
    controller.abort(new Error('Research timeout limit reached'));
  }, maxTimeoutMs);

  let subQuestions = (opts.subQuestions || []).filter((s) => s.question?.trim()).slice(0, 8);
  let sources: ResearchSourceRecord[] = [];
  let findings: ResearchFindingRecord[] = [];
  const unreadableSources: Array<{ url: string; title: string; reason: string }> = [];

  const syncProgress = (stage: ResearchStage, status: ResearchReportRunView['status'] = 'running') => {
    const elapsedMs = Date.now() - startedAt;
    updateResearchReportRecord(opts.userId, opts.runId, {
      stage,
      status,
      sub_questions_json: JSON.stringify(subQuestions),
      sources_json: JSON.stringify(sources.map(({ extractedText: _drop, ...rest }) => rest)),
      findings_json: JSON.stringify(findings),
      unreadable_sources_json: JSON.stringify(unreadableSources),
      provider_name: usedProvider,
      model: usedModel,
      fallback_used: anyFallback,
      estimated_cost_usd: Number(totalCostUsd.toFixed(5)),
      elapsed_ms: elapsedMs,
    });
  };

  try {
    // 1. Planning (if caller didn't pass already-edited subQuestions)
    if (subQuestions.length === 0) {
      syncProgress('planning');
      emitRunEvent(opts.userId, opts.runId, {
        type: 'stage',
        stage: 'planning',
        message: 'Breaking question into sub-questions…',
        elapsedMs: Date.now() - startedAt,
        estimatedCostUsd: totalCostUsd,
      });
      const plan = await planResearchQuery({
        userId: opts.userId,
        query: opts.query,
        language,
        providerId: opts.providerId,
        llmRunner: opts.llmRunner,
      });
      subQuestions = plan.subQuestions;
      if (plan.providerName) usedProvider = plan.providerName;
      if (plan.model) usedModel = plan.model;
    }

    emitRunEvent(opts.userId, opts.runId, { type: 'plan', subQuestions });
    if (controller.signal.aborted) throw controller.signal.reason || new Error('Stopped by user');

    // 2. Parallel Search
    syncProgress('searching');
    emitRunEvent(opts.userId, opts.runId, {
      type: 'stage',
      stage: 'searching',
      message: `Searching across ${subQuestions.length} sub-questions…`,
      elapsedMs: Date.now() - startedAt,
      estimatedCostUsd: totalCostUsd,
    });

    const seenKeys = new Set<string>();
    const searchRes = await searchSubQuestionsParallel(subQuestions, opts.userId, {
      concurrency: 3,
      minIntervalMs: 100,
      maxResultsPerQuery: 6,
      timeoutMs: Math.min(10_000, Math.max(4_000, Math.floor(maxTimeoutMs / 3))),
      signal: controller.signal,
      onSubQuestionDone: (sq, hits) => {
        for (const h of hits) {
          const key = canonicalUrlKey(h.url);
          if (seenKeys.has(key)) continue;
          seenKeys.add(key);
          const item: ResearchSourceRecord = {
            ...h,
            id: uid('src'),
            subQuestionId: sq.id,
            readStatus: 'queued',
          };
          sources.push(item);
          const { extractedText: _drop, ...publicSrc } = item;
          emitRunEvent(opts.userId, opts.runId, { type: 'source_found', source: publicSrc });
        }
      },
    });

    for (const fq of searchRes.failedQueries) {
      unreadableSources.push({
        url: 'search://' + fq.id,
        title: `Search failed: ${fq.question}`,
        reason: fq.reason,
      });
    }

    // Rank & cap sources cleanly
    sources = sortAndRankSources(sources, maxSources);
    if (controller.signal.aborted) throw controller.signal.reason || new Error('Stopped by user');

    // 3. Clean Page Reader (HTML & PDF) with retries & partial failure tracking
    syncProgress('reading');
    emitRunEvent(opts.userId, opts.runId, {
      type: 'stage',
      stage: 'reading',
      message: `Reading ${sources.length} candidate sources…`,
      elapsedMs: Date.now() - startedAt,
      estimatedCostUsd: totalCostUsd,
    });

    const readConcurrency = 4;
    let readCursor = 0;
    const readTimeoutMs = Math.min(8_000, Math.max(3_000, Math.floor((maxTimeoutMs - (Date.now() - startedAt)) / 2)));

    async function readWorker(): Promise<void> {
      while (readCursor < sources.length) {
        if (controller.signal.aborted) break;
        const elapsed = Date.now() - startedAt;
        if (elapsed > maxTimeoutMs * 0.65) break;

        const idx = readCursor++;
        const src = sources[idx];
        if (!src) continue;
        src.readStatus = 'reading';
        emitRunEvent(opts.userId, opts.runId, {
          type: 'source_update',
          source: (({ extractedText: _d, ...r }) => r)(src),
        });

        const readerFn = opts.pageReader || readWebPage;
        const page = await readerFn(src.url, {
          maxChars: 5500,
          timeoutMs: readTimeoutMs,
          retries: 1,
          signal: controller.signal,
        });

        if (page.ok && page.text) {
          src.readStatus = 'read';
          src.extractedText = page.text;
          src.excerpt = page.text.slice(0, 600);
          src.textLength = page.text.length;
          src.contentType = page.contentType === 'pdf' ? 'pdf' : 'html';
          if (page.title && (!src.title || src.title === src.url)) src.title = page.title;
          if (page.publishedAt && !src.publishedAt) src.publishedAt = page.publishedAt;
        } else {
          src.readStatus = 'failed';
          src.readError = page.reason || 'Could not extract main text';
          unreadableSources.push({
            url: src.url,
            title: src.title || src.url,
            reason: src.readError,
          });
          if (src.snippet && src.snippet.length >= 40) {
            src.extractedText = src.snippet;
            src.contentType = 'snippet';
          }
        }

        emitRunEvent(opts.userId, opts.runId, {
          type: 'source_update',
          source: (({ extractedText: _d, ...r }) => r)(src),
        });
      }
    }

    await Promise.all(Array.from({ length: Math.min(readConcurrency, sources.length || 1) }, () => readWorker()));

    // Keep sources that yielded readable text or substantial snippet first
    sources = sources.filter((s) => Boolean(s.extractedText || s.snippet));
    if (controller.signal.aborted) throw controller.signal.reason || new Error('Stopped by user');

    // 4. Analysis & Cross-Checking (check cost & time budget before calling LLM)
    syncProgress('analyzing');
    emitRunEvent(opts.userId, opts.runId, {
      type: 'stage',
      stage: 'analyzing',
      message: 'Cross-checking facts and conflicts across sources…',
      elapsedMs: Date.now() - startedAt,
      estimatedCostUsd: totalCostUsd,
    });

    if (totalCostUsd < maxCostUsd) {
      const analysis = await analyzeSubQuestions({
        userId: opts.userId,
        query: opts.query,
        language,
        subQuestions,
        sources,
        providerId: opts.providerId,
        signal: controller.signal,
        llmRunner: opts.llmRunner,
      });
      findings = analysis.findings;
      totalTokensIn += analysis.tokensIn;
      totalTokensOut += analysis.tokensOut;
      totalCostUsd += estimateLlmCostUsd(analysis.tokensIn, analysis.tokensOut);
      if (analysis.providerName) usedProvider = analysis.providerName;
      if (analysis.model) usedModel = analysis.model;
      if (analysis.fallbackUsed) anyFallback = true;
      emitRunEvent(opts.userId, opts.runId, { type: 'findings', findings });
    }

    if (controller.signal.aborted) throw controller.signal.reason || new Error('Stopped by user');

    // 5. Report Writer
    syncProgress('writing');
    emitRunEvent(opts.userId, opts.runId, {
      type: 'stage',
      stage: 'writing',
      message: 'Writing cited report…',
      elapsedMs: Date.now() - startedAt,
      estimatedCostUsd: totalCostUsd,
    });

    const partialNote =
      totalCostUsd >= maxCostUsd
        ? `Cost limit ($${maxCostUsd.toFixed(2)}) reached; synthesized from collected findings.`
        : unreadableSources.length > 0
          ? `${unreadableSources.length} source(s) could not be read and were disclosed transparently.`
          : undefined;

    const written = await writeResearchReport({
      userId: opts.userId,
      query: opts.query,
      language,
      subQuestions,
      sources,
      findings,
      unreadableSources,
      partialNote,
      providerId: opts.providerId,
      signal: controller.signal,
      llmRunner: opts.llmRunner,
      onDelta: (text) => emitRunEvent(opts.userId, opts.runId, { type: 'report_delta', text }),
    });

    totalTokensIn += written.tokensIn;
    totalTokensOut += written.tokensOut;
    totalCostUsd += estimateLlmCostUsd(written.tokensIn, written.tokensOut);
    if (written.providerName) usedProvider = written.providerName;
    if (written.model) usedModel = written.model;
    if (written.fallbackUsed) anyFallback = true;

    const elapsedMs = Date.now() - startedAt;
    const savedRow = updateResearchReportRecord(opts.userId, opts.runId, {
      stage: 'completed',
      status: 'completed',
      sub_questions_json: JSON.stringify(subQuestions),
      sources_json: JSON.stringify(sources.map(({ extractedText: _drop, ...rest }) => rest)),
      findings_json: JSON.stringify(findings),
      unreadable_sources_json: JSON.stringify(unreadableSources),
      report_markdown: written.markdown,
      citation_audit_json: JSON.stringify(written.audit),
      provider_name: usedProvider,
      model: usedModel,
      fallback_used: anyFallback,
      estimated_cost_usd: Number(totalCostUsd.toFixed(5)),
      elapsed_ms: elapsedMs,
      error: '',
    })!;

    recordUsage(opts.userId, {
      providerName: usedProvider || 'Beru Research',
      model: usedModel || 'deep-research',
      action: 'research',
      latencyMs: elapsedMs,
      tokensIn: totalTokensIn,
      tokensOut: totalTokensOut,
    });

    const view = serializeResearchRow(savedRow);
    emitRunEvent(opts.userId, opts.runId, { type: 'done', run: view });

    // Notify user when research completes (especially useful in Background mode)
    const isBn = language === 'bn';
    void dispatchUserNotification(opts.userId, {
      category: 'agent_runs',
      title: isBn ? 'ডিপ রিসার্চ রিপোর্ট তৈরি হয়েছে' : 'Deep Research Ready',
      body: `${opts.query.slice(0, 100)} (${sources.length} ${isBn ? 'টি সোর্স' : 'sources'})`,
      url: `/?view=research&runId=${encodeURIComponent(opts.runId)}`,
      priority: view.background ? 'high' : 'normal',
    }).catch(() => {});

    return view;
  } catch (err) {
    const isAborted = controller.signal.aborted;
    const reasonText =
      isAborted && controller.signal.reason instanceof Error
        ? controller.signal.reason.message
        : err instanceof Error
          ? formatAiError(err)
          : 'Research failed.';

    // Preserve partial report on stop/timeout when any sources/findings exist
    let partialMd = '';
    let partialAudit: ResearchCitationAudit | null = null;
    if ((sources.length > 0 || findings.length > 0) && isAborted) {
      partialMd = buildDeterministicReport({
        query: opts.query,
        language,
        subQuestions,
        sources,
        findings,
        unreadableSources,
      });
      partialMd = linkifyNumberedCitations(partialMd, sources);
      partialAudit = auditReportCitations(partialMd, sources);
    }

    const finalStatus: ResearchReportRunView['status'] = isAborted && !/timeout/i.test(reasonText) ? 'stopped' : 'error';
    const finalStage: ResearchStage = finalStatus === 'stopped' ? 'stopped' : 'error';
    const savedRow = updateResearchReportRecord(opts.userId, opts.runId, {
      stage: finalStage,
      status: finalStatus,
      sub_questions_json: JSON.stringify(subQuestions),
      sources_json: JSON.stringify(sources.map(({ extractedText: _drop, ...rest }) => rest)),
      findings_json: JSON.stringify(findings),
      unreadable_sources_json: JSON.stringify(unreadableSources),
      report_markdown: partialMd,
      citation_audit_json: JSON.stringify(partialAudit),
      provider_name: usedProvider,
      model: usedModel,
      fallback_used: anyFallback,
      estimated_cost_usd: Number(totalCostUsd.toFixed(5)),
      elapsed_ms: Date.now() - startedAt,
      error: reasonText,
    });
    const view = savedRow ? serializeResearchRow(savedRow) : serializeResearchRow(getResearchReportRecord(opts.userId, opts.runId)!);
    emitRunEvent(
      opts.userId,
      opts.runId,
      finalStatus === 'stopped' ? { type: 'stopped', run: view } : { type: 'error', error: reasonText, run: view }
    );
    return view;
  } finally {
    clearTimeout(timeoutHandle);
    activeResearchRuns.delete(opts.runId);
  }
}

export async function startDeepResearchJob(opts: {
  userId: string;
  query: string;
  language?: string;
  subQuestions?: ResearchSubQuestion[];
  providerId?: string;
  background?: boolean;
  folderId?: string | null;
  waitForCompletion?: boolean;
  llmRunner?: ResearchLlmRunner;
  pageReader?: typeof readWebPage;
}): Promise<ResearchReportRunView> {
  const query = String(opts.query || '').trim();
  if (!query) throw new Error('Research query is required.');
  const language = detectQueryLanguage(query, opts.language);

  const row = createResearchReportRecord({
    userId: opts.userId,
    query,
    language,
    subQuestions: opts.subQuestions || [],
    background: opts.background,
    folderId: opts.folderId || null,
  });

  const promise = executeDeepResearchRun({
    runId: row.id,
    userId: opts.userId,
    query,
    language,
    subQuestions: opts.subQuestions,
    providerId: opts.providerId,
    background: opts.background,
    llmRunner: opts.llmRunner,
    pageReader: opts.pageReader,
  });

  if (opts.waitForCompletion) {
    return await promise;
  }

  // Fire asynchronously and keep controller registered synchronously
  void promise.catch(() => {});
  return serializeResearchRow(row);
}

export function getResearchRunView(userId: string, runId: string): ResearchReportRunView | null {
  const row = getResearchReportRecord(userId, runId);
  return row ? serializeResearchRow(row) : null;
}

export function listResearchRunViews(userId: string, limit = 25): ResearchReportRunView[] {
  return listResearchReportRecords(userId, limit).map(serializeResearchRow);
}

/* ============================================================
   TASK 7: SAVE TO PROJECT FOLDER & FOLLOW-UP QUESTIONS
   ============================================================ */
export function saveResearchReportToFolder(
  userId: string,
  runId: string,
  folderId: string | null
): { run: ResearchReportRunView; conversationId: string } {
  const row = getResearchReportRecord(userId, runId);
  if (!row) throw new Error('Research report not found.');
  const view = serializeResearchRow(row);
  const d = getDb();

  if (folderId) {
    const valid = d.prepare('SELECT id FROM folders WHERE id = ? AND user_id = ?').get(folderId, userId);
    if (!valid) throw new Error('Target project folder not found.');
  }

  let conversationId = row.conversation_id;
  const ts = nowIso();
  if (!conversationId) {
    conversationId = uid('cnv');
    const title = `Research: ${view.query}`.slice(0, 64);
    d.prepare(
      'INSERT INTO conversations (id, user_id, title, summary, folder_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(conversationId, userId, title, `Deep Research report (${view.sources.length} sources)`, folderId, ts, ts);

    d.prepare(
      `INSERT INTO messages (id, conversation_id, user_id, role, content, citations_json, created_at)
       VALUES (?, ?, ?, 'user', ?, '[]', ?)`
    ).run(uid('msg'), conversationId, userId, view.query, ts);

    d.prepare(
      `INSERT INTO messages (id, conversation_id, user_id, role, content, provider_name, model, citations_json, created_at)
       VALUES (?, ?, ?, 'assistant', ?, ?, ?, ?, ?)`
    ).run(
      uid('msg'),
      conversationId,
      userId,
      view.reportMarkdown || '(Research in progress)',
      view.providerName,
      view.model,
      JSON.stringify(view.sources),
      ts
    );
  } else {
    d.prepare('UPDATE conversations SET folder_id = ?, updated_at = ? WHERE id = ? AND user_id = ?').run(
      folderId,
      ts,
      conversationId,
      userId
    );
  }

  const updated = updateResearchReportRecord(userId, runId, {
    folder_id: folderId,
    conversation_id: conversationId,
  })!;
  const updatedView = serializeResearchRow(updated);
  broadcastToUser(userId, {
    type: 'conversation:upsert',
    conversation: d.prepare('SELECT * FROM conversations WHERE id = ?').get(conversationId),
  });
  return { run: updatedView, conversationId };
}

export async function askResearchFollowUp(opts: {
  userId: string;
  runId: string;
  question: string;
  providerId?: string;
  llmRunner?: ResearchLlmRunner;
}): Promise<{
  run: ResearchReportRunView;
  answer: string;
  followUps: ResearchFollowUpMessage[];
  providerName: string;
  model: string;
}> {
  const q = String(opts.question || '').trim();
  if (!q) throw new Error('Follow-up question is required.');
  const row = getResearchReportRecord(opts.userId, opts.runId);
  if (!row) throw new Error('Research report not found.');
  const view = serializeResearchRow(row);
  const runner = opts.llmRunner || defaultLlmRunner;

  const sourceList = view.sources
    .map((s, idx) => `[${idx + 1}] ${s.title} (${s.url}) — ${s.snippet || s.excerpt || ''}`)
    .join('\n');

  const history: ChatHistoryTurn[] = view.followUps.slice(-8).map((m) => ({
    role: m.role,
    content: m.content,
  }));

  const res = await runner({
    userId: opts.userId,
    providerId: opts.providerId,
    systemPrompt: [
      'You are Beru (বেরু), answering follow-up questions about a completed Deep Research report.',
      'Ground every factual claim in the report and numbered sources below using clickable citations [1](URL).',
      'Reply in the language of the follow-up question (Bengali, English, or natural mix).',
      'If the report/sources do not cover a detail, say clearly what is unknown instead of inventing facts.',
    ].join('\n'),
    history,
    prompt: [
      `Original Research Question: ${view.query}`,
      `Completed Report:\n${view.reportMarkdown.slice(0, 7000)}`,
      `Sources:\n${sourceList}`,
      `Follow-up Question: ${q}`,
    ].join('\n\n'),
    maxTokens: 1600,
    temperature: 0.2,
  });

  const linkedAnswer = linkifyNumberedCitations(res.reply.trim(), view.sources);
  const now = nowIso();
  const nextFollowUps: ResearchFollowUpMessage[] = [
    ...view.followUps,
    { id: uid('rfq'), role: 'user', content: q, createdAt: now },
    {
      id: uid('rfa'),
      role: 'assistant',
      content: linkedAnswer,
      createdAt: nowIso(),
      providerName: res.providerName,
      model: res.model,
    },
  ];

  const updatedRow = updateResearchReportRecord(opts.userId, opts.runId, {
    follow_ups_json: JSON.stringify(nextFollowUps),
  });
  const updatedRun = updatedRow ? serializeResearchRow(updatedRow) : { ...view, followUps: nextFollowUps };

  return {
    run: updatedRun,
    answer: linkedAnswer,
    followUps: nextFollowUps,
    providerName: res.providerName,
    model: res.model,
  };
}
