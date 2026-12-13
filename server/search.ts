import { decryptSecret } from './crypto.ts';
import { getDb } from './db.ts';
import { extractPdfText } from './docparse.ts';
import { validateProviderUrl } from './security.ts';
import type { Citation, ProviderRecord } from './ai.ts';

/* ============================================================
   REAL WEB SEARCH & PAGE READER LAYER
   Common swappable SearchProvider interface (Tavily, Brave, Serper,
   DuckDuckGo HTML, Wikipedia, or custom registered providers),
   rate-limited parallel sub-question search, spam/low-quality
   domain filtering, and SSRF-safe HTML + PDF clean text reader.
   ============================================================ */

export type Reliability = 'high' | 'medium' | 'low';

export interface SearchHit extends Citation {
  domain: string;
  reliability: Reliability;
  excerpt?: string;
  publishedAt?: string;
  retrievedAt: string;
}

export interface SearchProviderOptions {
  maxResults?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface SearchProvider {
  id: string;
  name: string;
  search: (query: string, opts?: SearchProviderOptions) => Promise<SearchHit[]>;
}

export interface WebPageReadResult {
  ok: boolean;
  url: string;
  title?: string;
  publishedAt?: string;
  text: string;
  contentType?: 'html' | 'pdf' | 'text';
  reason?: string;
}

const HIGH_DOMAINS = [
  'wikipedia.org', 'who.int', 'nih.gov', 'cdc.gov', 'nasa.gov', 'nature.com', 'science.org',
  'reuters.com', 'apnews.com', 'bbc.com', 'bbc.co.uk', 'un.org', 'worldbank.org', 'imf.org',
  'developer.mozilla.org', 'docs.python.org', 'nodejs.org', 'github.com', 'arxiv.org',
  'britannica.com', 'nytimes.com', 'theguardian.com', 'bloomberg.com', 'ft.com',
  'ieee.org', 'acm.org', 'mit.edu', 'stanford.edu', 'harvard.edu', 'oecd.org',
  'prothomalo.com', 'thedailystar.net', 'bdnews24.com', 'bangladesh.gov.bd',
];

const LOW_DOMAINS = [
  'quora.com', 'pinterest.com', 'facebook.com', 'instagram.com', 'tiktok.com', 'x.com',
  'twitter.com', 'medium.com', 'blogspot.com', 'wordpress.com', 'reddit.com', 'answers.com',
];

const SPAM_DOMAINS = [
  'doubleclick.net',
  'googleadservices.com',
  'adservice.google.com',
  'pinterest.com',
  'answers.com',
  'ask.com',
  'ehow.com',
  'wikifeed',
  'coupon',
  'linktree',
];

let customSearchProviders: SearchProvider[] | null = null;

/**
 * Swap or override search providers at runtime or in tests.
 * Pass `null` (or call `resetSearchProviders()`) to restore built-in providers.
 */
export function registerSearchProviders(providers: SearchProvider[] | null): void {
  customSearchProviders = providers ? [...providers] : null;
}

export function resetSearchProviders(): void {
  customSearchProviders = null;
}

export function domainOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

export function canonicalUrlKey(url: string): string {
  try {
    const u = new URL(url);
    const trackingParams = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'fbclid', 'gclid', 'ref'];
    for (const p of trackingParams) u.searchParams.delete(p);
    u.hash = '';
    const pathname = u.pathname.replace(/\/+$/, '') || '/';
    const search = u.searchParams.toString();
    return `${u.hostname.toLowerCase().replace(/^www\./, '')}${pathname}${search ? `?${search}` : ''}`;
  } catch {
    return String(url || '')
      .replace(/[#?].*$/, '')
      .replace(/\/+$/, '')
      .toLowerCase();
  }
}

export function scoreReliability(url: string): Reliability {
  const host = domainOf(url);
  if (!host) return 'low';
  const matches = (list: string[]) => list.some((d) => host === d || host.endsWith('.' + d));
  if (/\.(gov|edu|mil|ac)(\.[a-z]{2})?$/.test(host) || host.endsWith('.ac.uk')) return 'high';
  if (matches(HIGH_DOMAINS)) return 'high';
  if (matches(LOW_DOMAINS)) return 'low';
  return 'medium';
}

export function isSpamOrLowQualityUrl(url: string, opts: { strictLowQuality?: boolean } = {}): boolean {
  const raw = String(url || '').trim();
  if (!/^https?:\/\//i.test(raw)) return true;
  if (/duckduckgo\.com\/y\.js/i.test(raw)) return true;
  const host = domainOf(raw);
  if (!host) return true;
  if (SPAM_DOMAINS.some((s) => host === s || host.endsWith('.' + s) || host.includes(s))) {
    return true;
  }
  if (opts.strictLowQuality && scoreReliability(raw) === 'low') {
    return true;
  }
  return false;
}

function toHit(
  raw: { title?: string; url?: string; snippet?: string; publishedAt?: string },
  source: string
): SearchHit | null {
  const url = String(raw.url || '').trim();
  if (!/^https?:\/\//i.test(url)) return null;
  if (isSpamOrLowQualityUrl(url)) return null;
  return {
    title: (raw.title || url).replace(/\s+/g, ' ').trim().slice(0, 180),
    url,
    snippet: (raw.snippet || '').replace(/\s+/g, ' ').trim().slice(0, 360),
    source,
    domain: domainOf(url),
    reliability: scoreReliability(url),
    publishedAt: raw.publishedAt,
    retrievedAt: new Date().toISOString(),
  };
}

function getVendorKey(userId: string | undefined, vendor: string, envName: string): string {
  if (userId) {
    try {
      const row = getDb()
        .prepare(`SELECT * FROM providers WHERE user_id = ? AND vendor = ? AND enabled = 1 LIMIT 1`)
        .get(userId, vendor) as unknown as ProviderRecord | undefined;
      if (row?.encrypted_key) return decryptSecret(row.encrypted_key);
    } catch {
      /* fall through to env */
    }
  }
  return (process.env[envName] || '').trim();
}

function combinedSignal(timeoutMs: number, externalSignal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  if (!externalSignal) return timeout;
  if (typeof AbortSignal.any === 'function') {
    return AbortSignal.any([timeout, externalSignal]);
  }
  return externalSignal;
}

async function searchTavily(q: string, key: string, opts: SearchProviderOptions = {}): Promise<SearchHit[]> {
  const r = await fetch('https://api.tavily.com/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      query: q,
      max_results: Math.min(10, Math.max(3, opts.maxResults || 8)),
      include_answer: false,
    }),
    signal: combinedSignal(opts.timeoutMs || 9000, opts.signal),
  });
  if (!r.ok) throw new Error(`Tavily HTTP ${r.status}`);
  const data = (await r.json()) as {
    results?: Array<{ title?: string; url?: string; content?: string; published_date?: string }>;
  };
  return (data.results || [])
    .map((i) => toHit({ title: i.title, url: i.url, snippet: i.content, publishedAt: i.published_date }, 'Tavily'))
    .filter((x): x is SearchHit => Boolean(x));
}

async function searchBrave(q: string, key: string, opts: SearchProviderOptions = {}): Promise<SearchHit[]> {
  const count = Math.min(10, Math.max(3, opts.maxResults || 8));
  const r = await fetch(`https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(q)}&count=${count}`, {
    headers: { Accept: 'application/json', 'X-Subscription-Token': key },
    signal: combinedSignal(opts.timeoutMs || 9000, opts.signal),
  });
  if (!r.ok) throw new Error(`Brave HTTP ${r.status}`);
  const data = (await r.json()) as {
    web?: { results?: Array<{ title?: string; url?: string; description?: string; age?: string }> };
  };
  return (data.web?.results || [])
    .map((i) => toHit({ title: i.title, url: i.url, snippet: stripTags(i.description || ''), publishedAt: i.age }, 'Brave'))
    .filter((x): x is SearchHit => Boolean(x));
}

async function searchSerper(q: string, key: string, opts: SearchProviderOptions = {}): Promise<SearchHit[]> {
  const r = await fetch('https://google.serper.dev/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-API-KEY': key },
    body: JSON.stringify({ q, num: Math.min(10, Math.max(3, opts.maxResults || 8)) }),
    signal: combinedSignal(opts.timeoutMs || 9000, opts.signal),
  });
  if (!r.ok) throw new Error(`Serper HTTP ${r.status}`);
  const data = (await r.json()) as {
    organic?: Array<{ title?: string; link?: string; snippet?: string; date?: string }>;
  };
  return (data.organic || [])
    .map((i) => toHit({ title: i.title, url: i.link, snippet: i.snippet, publishedAt: i.date }, 'Google (Serper)'))
    .filter((x): x is SearchHit => Boolean(x));
}

export function decodeEntities(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, num) => String.fromCharCode(Number(num) || 32));
}

export function stripTags(s: string): string {
  return decodeEntities(String(s || '').replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

/** Keyless fallback: parse DuckDuckGo's HTML results page. */
async function searchDuckDuckGoHtml(q: string, opts: SearchProviderOptions = {}): Promise<SearchHit[]> {
  const r = await fetch('https://html.duckduckgo.com/html/', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': 'Mozilla/5.0 (compatible; BeruAI/1.0)',
    },
    body: new URLSearchParams({ q }).toString(),
    signal: combinedSignal(opts.timeoutMs || 9000, opts.signal),
  });
  if (!r.ok) throw new Error(`DuckDuckGo HTTP ${r.status}`);
  const html = await r.text();
  const hits: SearchHit[] = [];
  const re =
    /<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?(?:class="result__snippet"[^>]*>([\s\S]*?)<\/(?:a|td|div)>)?/g;
  let m: RegExpExecArray | null;
  const max = opts.maxResults || 8;
  while ((m = re.exec(html)) && hits.length < max) {
    let href = decodeEntities(m[1]);
    if (href.startsWith('//')) href = 'https:' + href;
    try {
      const u = new URL(href, 'https://duckduckgo.com');
      const target = u.searchParams.get('uddg');
      if (target) href = decodeURIComponent(target);
    } catch {
      continue;
    }
    const hit = toHit({ title: stripTags(m[2]), url: href, snippet: m[3] ? stripTags(m[3]) : '' }, 'DuckDuckGo');
    if (hit) hits.push(hit);
  }
  return hits;
}

async function searchWikipediaOpensearch(q: string, opts: SearchProviderOptions = {}): Promise<SearchHit[]> {
  const limit = Math.min(6, Math.max(2, opts.maxResults || 4));
  const url = `https://en.wikipedia.org/w/api.php?action=opensearch&search=${encodeURIComponent(q)}&limit=${limit}&namespace=0&format=json`;
  const res = await fetch(url, { signal: combinedSignal(opts.timeoutMs || 6000, opts.signal) });
  if (!res.ok) return [];
  const arr = (await res.json()) as [string, string[], string[], string[]];
  const titles = arr[1] || [];
  const descs = arr[2] || [];
  const links = arr[3] || [];
  return titles
    .map((title, i) =>
      toHit(
        {
          title,
          url: links[i] || `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/\s+/g, '_'))}`,
          snippet: descs[i] || '',
        },
        'Wikipedia'
      )
    )
    .filter((c): c is SearchHit => Boolean(c));
}

/** Build the ordered, swappable provider chain for the current user. */
export function getConfiguredSearchProviders(userId?: string): SearchProvider[] {
  if (customSearchProviders && customSearchProviders.length > 0) {
    return customSearchProviders;
  }
  const chain: SearchProvider[] = [];
  const tavily = getVendorKey(userId, 'tavily', 'TAVILY_API_KEY');
  if (tavily) {
    chain.push({ id: 'tavily', name: 'Tavily', search: (q, opts) => searchTavily(q, tavily, opts) });
  }
  const brave = getVendorKey(userId, 'brave', 'BRAVE_API_KEY');
  if (brave) {
    chain.push({ id: 'brave', name: 'Brave Search', search: (q, opts) => searchBrave(q, brave, opts) });
  }
  const serper = getVendorKey(userId, 'serper', 'SERPER_API_KEY');
  if (serper) {
    chain.push({ id: 'serper', name: 'Google (Serper)', search: (q, opts) => searchSerper(q, serper, opts) });
  }
  chain.push({ id: 'duckduckgo', name: 'DuckDuckGo', search: (q, opts) => searchDuckDuckGoHtml(q, opts) });
  chain.push({ id: 'wikipedia', name: 'Wikipedia', search: (q, opts) => searchWikipediaOpensearch(q, opts) });
  return chain;
}

export function dedupeSearchHits(hits: SearchHit[]): SearchHit[] {
  const seenUrls = new Set<string>();
  const seenTitles = new Set<string>();
  const out: SearchHit[] = [];
  for (const h of hits) {
    if (isSpamOrLowQualityUrl(h.url)) continue;
    const key = canonicalUrlKey(h.url);
    const titleKey = (h.title || '').toLowerCase().replace(/[^a-z0-9\u0980-\u09ff]+/g, ' ').trim();
    if (seenUrls.has(key)) continue;
    if (titleKey && titleKey.length > 18 && seenTitles.has(`${h.domain}:${titleKey}`)) continue;
    seenUrls.add(key);
    if (titleKey) seenTitles.add(`${h.domain}:${titleKey}`);
    out.push(h);
  }
  return out;
}

/** Runs the swappable provider chain with 1 retry per transient failure. Returns [] if nothing real found. */
export async function runRealSearch(
  query: string,
  userId?: string,
  opts: SearchProviderOptions = {}
): Promise<SearchHit[]> {
  const q = query.trim();
  if (!q) return [];
  const providers = getConfiguredSearchProviders(userId);
  for (const provider of providers) {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (opts.signal?.aborted) return [];
      try {
        const hits = await provider.search(q, opts);
        const filtered = dedupeSearchHits(hits);
        if (filtered.length > 0) {
          return filtered.slice(0, opts.maxResults || 8);
        }
        break;
      } catch (err) {
        if (opts.signal?.aborted) return [];
        if (attempt === 0) {
          await new Promise((r) => setTimeout(r, 150));
          continue;
        }
        void err;
      }
    }
  }
  return [];
}

/**
 * Parallel rate-limited search across multiple sub-questions.
 * Enforces concurrency cap, min interval spacing, per-query timeouts, and partial-failure collection.
 */
export async function searchSubQuestionsParallel<T extends { id: string; question: string }>(
  subQuestions: T[],
  userId?: string,
  opts: {
    concurrency?: number;
    minIntervalMs?: number;
    maxResultsPerQuery?: number;
    timeoutMs?: number;
    signal?: AbortSignal;
    onSubQuestionDone?: (sq: T, hits: SearchHit[]) => void;
  } = {}
): Promise<{
  hitsBySubQuestion: Map<string, SearchHit[]>;
  allHits: SearchHit[];
  failedQueries: Array<{ id: string; question: string; reason: string }>;
}> {
  const concurrency = Math.max(1, Math.min(5, opts.concurrency ?? 3));
  const minIntervalMs = Math.max(0, opts.minIntervalMs ?? 120);
  const hitsBySubQuestion = new Map<string, SearchHit[]>();
  const failedQueries: Array<{ id: string; question: string; reason: string }> = [];
  const rawAll: SearchHit[] = [];

  let cursor = 0;
  let lastStartedAt = 0;

  async function worker(): Promise<void> {
    while (cursor < subQuestions.length) {
      if (opts.signal?.aborted) break;
      const idx = cursor++;
      const sq = subQuestions[idx];
      if (!sq) continue;

      if (minIntervalMs > 0) {
        const waitMs = Math.max(0, lastStartedAt + minIntervalMs - Date.now());
        if (waitMs > 0) await new Promise((r) => setTimeout(r, waitMs));
      }
      lastStartedAt = Date.now();
      if (opts.signal?.aborted) break;

      try {
        const hits = await runRealSearch(sq.question, userId, {
          maxResults: opts.maxResultsPerQuery ?? 6,
          timeoutMs: opts.timeoutMs ?? 9000,
          signal: opts.signal,
        });
        hitsBySubQuestion.set(sq.id, hits);
        rawAll.push(...hits);
        opts.onSubQuestionDone?.(sq, hits);
      } catch (err) {
        hitsBySubQuestion.set(sq.id, []);
        failedQueries.push({
          id: sq.id,
          question: sq.question,
          reason: err instanceof Error ? err.message : 'Search failed',
        });
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, subQuestions.length || 1) }, () => worker()));

  const deduped = dedupeSearchHits(rawAll);
  const explicitlyTargetsCommunity = subQuestions.some((sq) =>
    /\b(reddit|site:reddit\.com|forum|x\.com|twitter|medium|quora)\b/i.test(sq.question)
  );
  const highOrMedium = deduped.filter((h) => h.reliability !== 'low');
  // Skip low-quality UGC domains unless the query explicitly targets community sources or fewer than 3 higher-reliability hits exist
  const curated = !explicitlyTargetsCommunity && highOrMedium.length >= 3 ? highOrMedium : deduped;

  return {
    hitsBySubQuestion,
    allHits: curated,
    failedQueries,
  };
}

/* ============================================================
   CLEAN MAIN-TEXT EXTRACTOR (HTML + PDF)
   Removes ads, cookie banners, navs, footers, scripts, and menus.
   ============================================================ */
export function extractCleanHtmlContent(
  html: string,
  opts: { maxChars?: number; fallbackTitle?: string } = {}
): { title: string; publishedAt?: string; text: string } {
  const maxChars = opts.maxChars ?? 6000;
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  const title = (titleMatch ? stripTags(titleMatch[1]) : opts.fallbackTitle || '').slice(0, 180);

  const datePatterns = [
    /<meta[^>]+(?:property|name)=["'](?:article:published_time|og:updated_time|date|pubdate|publishdate|dc\.date\.issued|datePublished)["'][^>]+content=["']([^"']+)["']/i,
    /<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["'](?:article:published_time|og:updated_time|date|pubdate|publishdate|dc\.date\.issued|datePublished)["']/i,
    /"datePublished"\s*:\s*"([^"]+)"/i,
    /<time[^>]+datetime=["']([^"']+)["']/i,
  ];
  let publishedAt: string | undefined;
  for (const pat of datePatterns) {
    const m = html.match(pat);
    if (m?.[1]?.trim()) {
      publishedAt = m[1].trim().slice(0, 40);
      break;
    }
  }

  // Strip noise tags cleanly before looking for main/article containers
  let cleaned = html
    .replace(/<(script|style|noscript|svg|nav|footer|header|aside|form|iframe|button)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(div|section|aside)[^>]*(?:class|id)=["'][^"']*(?:cookie|consent|advert|adsbox|promo|newsletter|sidebar|popup|modal|share-buttons|social-share|menu|breadcrumb)[^"']*["'][^>]*>[\s\S]*?<\/\1>/gi, ' ');

  // Prefer <main>, <article>, or [role="main"] if it holds substantial text
  const mainMatch =
    cleaned.match(/<main[^>]*>([\s\S]*?)<\/main>/i) ||
    cleaned.match(/<article[^>]*>([\s\S]*?)<\/article>/i) ||
    cleaned.match(/<div[^>]+role=["']main["'][^>]*>([\s\S]*?)<\/div>/i);

  if (mainMatch) {
    const candidateText = stripTags(mainMatch[1]);
    if (candidateText.length >= 220) {
      return { title, publishedAt, text: candidateText.slice(0, maxChars) };
    }
  }

  const bodyMatch = cleaned.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
  if (bodyMatch) cleaned = bodyMatch[1];

  return {
    title,
    publishedAt,
    text: stripTags(cleaned).slice(0, maxChars),
  };
}

/**
 * SSRF-safe page reader supporting both HTML and PDF documents,
 * with redirect validation, retries, and clean main-text extraction.
 */
export async function readWebPage(
  url: string,
  opts: { maxChars?: number; timeoutMs?: number; retries?: number; signal?: AbortSignal } = {}
): Promise<WebPageReadResult> {
  const maxChars = opts.maxChars ?? 6000;
  const timeoutMs = opts.timeoutMs ?? 8000;
  const maxAttempts = Math.max(1, (opts.retries ?? 1) + 1);

  let lastReason = 'Unreadable response';
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (opts.signal?.aborted) {
      return { ok: false, url, text: '', reason: 'Aborted by user or timeout' };
    }
    try {
      let current = url;
      for (let hop = 0; hop < 4; hop++) {
        const safe = await validateProviderUrl(current, false);
        const res = await fetch(safe, {
          redirect: 'manual',
          headers: {
            'User-Agent': 'Mozilla/5.0 (compatible; BeruAI/1.0)',
            Accept: 'text/html,application/xhtml+xml,application/pdf,text/plain;q=0.9',
          },
          signal: combinedSignal(timeoutMs, opts.signal),
        });

        if (res.status >= 300 && res.status < 400) {
          const loc = res.headers.get('location');
          if (!loc) return { ok: false, url, text: '', reason: 'Empty redirect target' };
          current = new URL(loc, safe).toString();
          continue;
        }
        if (!res.ok) {
          lastReason = `HTTP ${res.status}`;
          if (res.status >= 500 && attempt + 1 < maxAttempts) break;
          return { ok: false, url, text: '', reason: lastReason };
        }

        const type = (res.headers.get('content-type') || '').toLowerCase();
        const isPdfType = type.includes('application/pdf') || /\.pdf(?:[?#]|$)/i.test(current);
        const isHtmlOrText =
          type.includes('text/html') || type.includes('application/xhtml') || type.includes('text/plain') || !type;

        if (!isPdfType && !isHtmlOrText) {
          return { ok: false, url, text: '', reason: `Unsupported content-type (${type || 'unknown'})` };
        }

        const reader = res.body?.getReader();
        if (!reader) return { ok: false, url, text: '', reason: 'Empty response stream' };
        const maxBytes = isPdfType ? 1_500_000 : 450_000;
        const chunks: Uint8Array[] = [];
        let total = 0;
        while (total < maxBytes) {
          const { done, value } = await reader.read();
          if (done || !value) break;
          chunks.push(value);
          total += value.byteLength;
        }
        try {
          await reader.cancel();
        } catch {
          /* ignore */
        }

        const buf = Buffer.concat(chunks);
        const looksLikePdf =
          isPdfType || (buf.length > 4 && buf[0] === 0x25 && buf[1] === 0x50 && buf[2] === 0x44 && buf[3] === 0x46);

        if (looksLikePdf) {
          const extracted = await extractPdfText(new Uint8Array(buf));
          if (!extracted.textContent) {
            return {
              ok: false,
              url,
              text: '',
              contentType: 'pdf',
              reason: extracted.warning || 'PDF contained no extractable text',
            };
          }
          return {
            ok: true,
            url: current,
            title: decodeURIComponent(current.split('/').pop() || 'PDF Document'),
            text: extracted.textContent.slice(0, maxChars),
            contentType: 'pdf',
          };
        }

        const rawHtml = buf.toString('utf8');
        if (type.includes('text/plain')) {
          return {
            ok: true,
            url: current,
            text: rawHtml.replace(/\s+/g, ' ').trim().slice(0, maxChars),
            contentType: 'text',
          };
        }

        const parsed = extractCleanHtmlContent(rawHtml, { maxChars });
        if (!parsed.text || parsed.text.length < 40) {
          return { ok: false, url, text: '', contentType: 'html', reason: 'Page contained too little readable text' };
        }
        return {
          ok: true,
          url: current,
          title: parsed.title,
          publishedAt: parsed.publishedAt,
          text: parsed.text,
          contentType: 'html',
        };
      }
    } catch (err) {
      lastReason = err instanceof Error ? err.message : 'Fetch error';
      if (attempt + 1 < maxAttempts && !opts.signal?.aborted) {
        await new Promise((r) => setTimeout(r, 200 * (attempt + 1)));
        continue;
      }
      return { ok: false, url, text: '', reason: lastReason };
    }
  }
  return { ok: false, url, text: '', reason: lastReason };
}

/** Backwards-compatible excerpt helper wrapping `readWebPage`. */
export async function fetchPageExcerpt(url: string, maxChars = 2200): Promise<string> {
  const res = await readWebPage(url, { maxChars, retries: 0 });
  return res.ok ? res.text : '';
}

/** Adds real page excerpts to the top results. Failures just leave the snippet as-is. */
export async function enrichWithExcerpts(hits: SearchHit[], limit = 3): Promise<SearchHit[]> {
  const top = hits.slice(0, limit);
  const excerpts = await Promise.all(
    top.map(async (h) => {
      try {
        return await fetchPageExcerpt(h.url);
      } catch {
        return '';
      }
    })
  );
  return hits.map((h, i) => (i < limit && excerpts[i] ? { ...h, excerpt: excerpts[i] } : h));
}
