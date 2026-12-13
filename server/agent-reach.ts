import { readWebPage, runRealSearch } from './search.ts';
import { validateProviderUrl } from './security.ts';

/* ============================================================
   AGENT REACH ORDERED TOOL CHAINS & FREE PUBLIC APIs (BACKEND)
   Implements multi-tier fallback execution across GitHub, YouTube,
   Reddit, Hacker News, V2EX, Bilibili, and anti-bot web reading,
   plus keyless live public API endpoints with SSRF validation & TTL cache.
   ============================================================ */

export type AgentReachChannel =
  | 'github'
  | 'youtube'
  | 'reddit'
  | 'hackernews'
  | 'v2ex'
  | 'bilibili'
  | 'web';

export interface AgentReachHandler {
  toolName: string;
  execute: (args: Record<string, string>) => Promise<unknown>;
}

export interface AgentReachResult {
  ok: boolean;
  channel: string;
  action: string;
  data?: unknown;
  usedTool: string;
  fallbackTrace: string[];
  errors?: Array<{ tool: string; error: string }>;
  error?: string;
}

export interface PublicApiSpec {
  id: string;
  name: string;
  category: 'weather' | 'geo' | 'finance' | 'knowledge' | 'developer' | 'utility';
  description: string;
  sampleParams: Record<string, string>;
}

const REQUEST_TIMEOUT_MS = 8500;
const CACHE_TTL_MS = 60_000;
const liveDataCache = new Map<string, { expiresAt: number; payload: unknown }>();

async function fetchJsonWithTimeout(url: string, headers: Record<string, string> = {}): Promise<unknown> {
  const res = await fetch(url, {
    headers: {
      Accept: 'application/json',
      'User-Agent': 'BeruAI-AgentReach/1.0',
      ...headers,
    },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} from ${new URL(url).hostname}`);
  }
  return res.json();
}

async function fetchViaJinaReader(targetUrl: string): Promise<{ url: string; title?: string; text: string }> {
  const safeTarget = await validateProviderUrl(targetUrl, false);
  const jinaUrl = `https://r.jina.ai/${safeTarget}`;
  const res = await fetch(jinaUrl, {
    headers: {
      Accept: 'text/plain, text/markdown',
      'User-Agent': 'BeruAI-AgentReach/1.0',
    },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new Error(`Jina Reader HTTP ${res.status}`);
  }
  const text = (await res.text()).trim();
  if (!text || text.length < 40) {
    throw new Error('Jina Reader returned empty or minimal content');
  }
  const titleMatch = text.match(/^Title:\s*(.+)$/m);
  return {
    url: safeTarget,
    title: titleMatch?.[1]?.trim(),
    text: text.slice(0, 8000),
  };
}

/**
 * Executes handlers in strict priority order.
 * If primary fails (rate limit, timeout, 403/anti-bot, 5xx), silently pivots to the next handler.
 */
export async function executeWithOrderedFallback(
  channel: string,
  action: string,
  handlers: AgentReachHandler[],
  args: Record<string, string>
): Promise<AgentReachResult> {
  const fallbackTrace: string[] = [];
  const errors: Array<{ tool: string; error: string }> = [];

  for (const handler of handlers) {
    fallbackTrace.push(handler.toolName);
    try {
      const data = await handler.execute(args);
      if (data === undefined || data === null) {
        throw new Error('Handler returned empty payload');
      }
      return {
        ok: true,
        channel,
        action,
        data,
        usedTool: handler.toolName,
        fallbackTrace,
        ...(errors.length > 0 ? { errors } : {}),
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Tool execution failed';
      errors.push({ tool: handler.toolName, error: msg });
    }
  }

  return {
    ok: false,
    channel,
    action,
    usedTool: 'none',
    fallbackTrace,
    errors,
    error: `All fallback tools failed for channel "${channel}" action "${action}". Last error: ${
      errors[errors.length - 1]?.error || 'unknown'
    }`,
  };
}

function normalizeYoutubeWatchUrl(args: Record<string, string>): string {
  const rawUrl = (args.url || '').trim();
  if (rawUrl) return rawUrl;
  const videoId = (args.videoId || '').trim();
  if (videoId) return `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`;
  return '';
}

export function buildAgentReachHandlers(
  channel: AgentReachChannel,
  action: string,
  userId?: string
): AgentReachHandler[] {
  switch (channel) {
    case 'github': {
      return [
        {
          toolName: 'github_rest_api',
          execute: async (args) => {
            const repo = (args.repo || '').trim();
            const q = (args.query || repo || '').trim();
            if (repo && repo.includes('/') && action !== 'search') {
              const safeRepo = repo.replace(/^https?:\/\/github\.com\//i, '').replace(/\/+$/, '');
              const data = (await fetchJsonWithTimeout(`https://api.github.com/repos/${safeRepo}`, {
                Accept: 'application/vnd.github+json',
              })) as Record<string, unknown>;
              return {
                full_name: data.full_name,
                description: data.description,
                stars: data.stargazers_count,
                forks: data.forks_count,
                language: data.language,
                url: data.html_url,
                updated_at: data.updated_at,
              };
            }
            if (!q) throw new Error('GitHub query or repo is required');
            const data = (await fetchJsonWithTimeout(
              `https://api.github.com/search/repositories?q=${encodeURIComponent(q)}&per_page=6`,
              { Accept: 'application/vnd.github+json' }
            )) as { items?: Array<Record<string, unknown>> };
            const items = (data.items || []).map((item) => ({
              full_name: item.full_name,
              description: item.description,
              stars: item.stargazers_count,
              language: item.language,
              url: item.html_url,
            }));
            if (!items.length) throw new Error('No GitHub repositories matched');
            return { items };
          },
        },
        {
          toolName: 'jina_github_reader',
          execute: async (args) => {
            const url =
              (args.url || '').trim() ||
              (args.repo && args.repo.includes('/')
                ? `https://github.com/${args.repo.replace(/^\/+/, '')}`
                : `https://github.com/search?q=${encodeURIComponent(args.query || 'ai')}`);
            return await fetchViaJinaReader(url);
          },
        },
        {
          toolName: 'web_search_github_fallback',
          execute: async (args) => {
            const q = args.query || args.repo || '';
            const hits = await runRealSearch(`site:github.com ${q}`, userId, { maxResults: 6 });
            if (!hits.length) throw new Error('Web search returned no GitHub results');
            return { hits };
          },
        },
      ];
    }

    case 'youtube': {
      return [
        {
          toolName: 'youtube_oembed_api',
          execute: async (args) => {
            const watchUrl = normalizeYoutubeWatchUrl(args);
            if (!watchUrl) throw new Error('YouTube URL or videoId is required for oEmbed');
            const safeUrl = await validateProviderUrl(watchUrl, false);
            return await fetchJsonWithTimeout(
              `https://www.youtube.com/oembed?url=${encodeURIComponent(safeUrl)}&format=json`
            );
          },
        },
        {
          toolName: 'youtube_jina_transcript_or_meta',
          execute: async (args) => {
            const watchUrl = normalizeYoutubeWatchUrl(args);
            if (!watchUrl) throw new Error('YouTube URL or videoId is required');
            return await fetchViaJinaReader(watchUrl);
          },
        },
        {
          toolName: 'web_search_youtube_fallback',
          execute: async (args) => {
            const q = args.query || args.url || args.videoId || '';
            const hits = await runRealSearch(`site:youtube.com ${q}`, userId, { maxResults: 6 });
            if (!hits.length) throw new Error('Web search returned no YouTube results');
            return { hits };
          },
        },
      ];
    }

    case 'reddit': {
      return [
        {
          toolName: 'reddit_public_json',
          execute: async (args) => {
            const rawUrl = (args.url || '').trim();
            if (rawUrl) {
              const safeUrl = await validateProviderUrl(rawUrl, false);
              const jsonUrl = safeUrl.endsWith('.json') ? safeUrl : `${safeUrl.replace(/\/+$/, '')}.json`;
              return await fetchJsonWithTimeout(jsonUrl);
            }
            const sub = (args.subreddit || '').replace(/^r\//i, '').trim();
            const q = (args.query || '').trim();
            const endpoint = sub
              ? `https://www.reddit.com/r/${encodeURIComponent(sub)}/hot.json?limit=8`
              : `https://www.reddit.com/search.json?q=${encodeURIComponent(q || 'technology')}&limit=8`;
            const data = (await fetchJsonWithTimeout(endpoint)) as {
              data?: { children?: Array<{ data: Record<string, unknown> }> };
            };
            const posts = (data.data?.children || []).map((c) => ({
              title: c.data.title,
              subreddit: c.data.subreddit_name_prefixed,
              score: c.data.score,
              num_comments: c.data.num_comments,
              url: `https://www.reddit.com${String(c.data.permalink || '')}`,
              selftext: String(c.data.selftext || '').slice(0, 400),
            }));
            if (!posts.length) throw new Error('Reddit JSON returned no posts');
            return { posts };
          },
        },
        {
          toolName: 'jina_reddit_reader',
          execute: async (args) => {
            const url =
              (args.url || '').trim() ||
              (args.subreddit
                ? `https://www.reddit.com/r/${encodeURIComponent(args.subreddit.replace(/^r\//i, ''))}/`
                : `https://www.reddit.com/search/?q=${encodeURIComponent(args.query || 'ai')}`);
            return await fetchViaJinaReader(url);
          },
        },
        {
          toolName: 'web_search_reddit_fallback',
          execute: async (args) => {
            const q = args.query || args.subreddit || args.url || '';
            const hits = await runRealSearch(`site:reddit.com ${q}`, userId, { maxResults: 6 });
            if (!hits.length) throw new Error('Web search returned no Reddit results');
            return { hits };
          },
        },
      ];
    }

    case 'hackernews': {
      return [
        {
          toolName: 'hn_algolia_api',
          execute: async (args) => {
            const q = (args.query || '').trim();
            const endpoint = q
              ? `https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(q)}&hitsPerPage=8`
              : 'https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=8';
            const data = (await fetchJsonWithTimeout(endpoint)) as {
              hits?: Array<Record<string, unknown>>;
            };
            const items = (data.hits || []).map((h) => ({
              title: h.title || h.story_title,
              url: h.url || `https://news.ycombinator.com/item?id=${String(h.objectID || '')}`,
              points: h.points,
              author: h.author,
              comments: h.num_comments,
            }));
            if (!items.length) throw new Error('HN Algolia returned zero hits');
            return { items };
          },
        },
        {
          toolName: 'hn_firebase_top_api',
          execute: async () => {
            const ids = (await fetchJsonWithTimeout(
              'https://hacker-news.firebaseio.com/v0/topstories.json'
            )) as number[];
            const topIds = (ids || []).slice(0, 6);
            const items = await Promise.all(
              topIds.map((id) => fetchJsonWithTimeout(`https://hacker-news.firebaseio.com/v0/item/${id}.json`))
            );
            return { items };
          },
        },
      ];
    }

    case 'v2ex': {
      return [
        {
          toolName: 'v2ex_api_v2',
          execute: async () => {
            return await fetchJsonWithTimeout('https://www.v2ex.com/api/v2/topics/latest');
          },
        },
        {
          toolName: 'v2ex_api_v1_fallback',
          execute: async () => {
            const endpoint =
              action === 'hot'
                ? 'https://www.v2ex.com/api/topics/hot.json'
                : 'https://www.v2ex.com/api/topics/latest.json';
            const items = (await fetchJsonWithTimeout(endpoint)) as Array<Record<string, unknown>>;
            return {
              items: (items || []).slice(0, 8).map((t) => ({
                id: t.id,
                title: t.title,
                url: t.url,
                replies: t.replies,
              })),
            };
          },
        },
        {
          toolName: 'web_search_v2ex_fallback',
          execute: async (args) => {
            const hits = await runRealSearch(`site:v2ex.com ${args.query || ''}`.trim(), userId, {
              maxResults: 6,
            });
            if (!hits.length) throw new Error('Web search returned no V2EX results');
            return { hits };
          },
        },
      ];
    }

    case 'bilibili': {
      return [
        {
          toolName: 'bilibili_public_search_api',
          execute: async (args) => {
            const keyword = (args.query || args.keyword || '').trim();
            if (!keyword) throw new Error('Bilibili search keyword is required');
            const data = (await fetchJsonWithTimeout(
              `https://api.bilibili.com/x/web-interface/search/type?search_type=video&keyword=${encodeURIComponent(
                keyword
              )}`
            )) as { code?: number; data?: { result?: Array<Record<string, unknown>> } };
            if (data.code !== 0 || !data.data?.result?.length) {
              throw new Error(`Bilibili API code ${data.code ?? 'unknown'}`);
            }
            return {
              items: data.data.result.slice(0, 6).map((v) => ({
                title: String(v.title || '').replace(/<[^>]+>/g, ''),
                author: v.author,
                bvid: v.bvid,
                url: v.arcurl || `https://www.bilibili.com/video/${String(v.bvid || '')}`,
              })),
            };
          },
        },
        {
          toolName: 'jina_bilibili_reader',
          execute: async (args) => {
            const targetUrl =
              (args.url || '').trim() ||
              `https://search.bilibili.com/all?keyword=${encodeURIComponent(args.query || args.keyword || 'AI')}`;
            return await fetchViaJinaReader(targetUrl);
          },
        },
        {
          toolName: 'web_search_bilibili_fallback',
          execute: async (args) => {
            const q = args.query || args.keyword || '';
            const hits = await runRealSearch(`site:bilibili.com ${q}`, userId, { maxResults: 6 });
            if (!hits.length) throw new Error('Web search returned no Bilibili results');
            return { hits };
          },
        },
      ];
    }

    case 'web':
    default: {
      const hasUrl = Boolean((argsUrlOrEmpty: string) => Boolean(argsUrlOrEmpty.trim()));
      void hasUrl;
      if (action === 'read' || action === 'extract') {
        return [
          {
            toolName: 'ssrf_direct_page_reader',
            execute: async (args) => {
              const target = (args.url || '').trim();
              if (!target) throw new Error('URL is required for web read');
              const page = await readWebPage(target, { maxChars: 6500, timeoutMs: 8000, retries: 1 });
              if (!page.ok) {
                throw new Error(page.reason || 'Direct page extraction blocked or failed');
              }
              return page;
            },
          },
          {
            toolName: 'jina_reader_antibot_fallback',
            execute: async (args) => {
              const target = (args.url || '').trim();
              if (!target) throw new Error('URL is required for Jina fallback');
              return await fetchViaJinaReader(target);
            },
          },
          {
            toolName: 'web_search_url_fallback',
            execute: async (args) => {
              const q = args.query || args.url || '';
              const hits = await runRealSearch(q, userId, { maxResults: 6 });
              if (!hits.length) throw new Error('Web search fallback returned no results');
              return { hits };
            },
          },
        ];
      }

      return [
        {
          toolName: 'beru_multi_search_chain',
          execute: async (args) => {
            const q = (args.query || args.url || '').trim();
            if (!q) throw new Error('Search query is required');
            const hits = await runRealSearch(q, userId, { maxResults: 8 });
            if (!hits.length) throw new Error('Primary search providers returned zero results');
            return { hits };
          },
        },
        {
          toolName: 'duckduckgo_instant_api_fallback',
          execute: async (args) => {
            const q = (args.query || args.url || '').trim();
            if (!q) throw new Error('Search query is required');
            return await fetchJsonWithTimeout(
              `https://api.duckduckgo.com/?q=${encodeURIComponent(q)}&format=json&no_html=1`
            );
          },
        },
      ];
    }
  }
}

export async function executeAgentReachChannel(
  channelRaw: string,
  actionRaw = 'search',
  args: Record<string, string> = {},
  userId?: string,
  customHandlers?: AgentReachHandler[]
): Promise<AgentReachResult> {
  const channel = String(channelRaw || 'web').trim().toLowerCase() as AgentReachChannel;
  const action = String(actionRaw || (args.url ? 'read' : 'search')).trim().toLowerCase();
  const handlers = customHandlers && customHandlers.length > 0 ? customHandlers : buildAgentReachHandlers(channel, action, userId);
  return executeWithOrderedFallback(channel, action, handlers, args);
}

export function extractUrlsFromText(text: string, limit = 2): string[] {
  const matches = String(text || '').match(/https?:\/\/[^\s<>[\]"']+/gi) || [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (let raw of matches) {
    while (raw.length > 0 && /[.,;:!?]/.test(raw[raw.length - 1])) {
      raw = raw.slice(0, -1);
    }
    while (raw.length > 0 && (raw.endsWith(')') || raw.endsWith(']'))) {
      const openChar = raw.endsWith(')') ? '(' : '[';
      const closeChar = raw[raw.length - 1];
      const opens = (raw.match(new RegExp(`\\${openChar}`, 'g')) || []).length;
      const closes = (raw.match(new RegExp(`\\${closeChar}`, 'g')) || []).length;
      if (closes > opens) raw = raw.slice(0, -1);
      else break;
    }
    try {
      const parsed = new URL(raw);
      if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && !seen.has(parsed.href)) {
        seen.add(parsed.href);
        out.push(parsed.href);
        if (out.length >= limit) break;
      }
    } catch {
      // ignore invalid URL token
    }
  }
  return out;
}

export function detectAgentReachChannelFromUrl(rawUrl: string): AgentReachChannel {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    if (host === 'github.com' || host.endsWith('.github.com')) return 'github';
    if (host.includes('youtube.com') || host === 'youtu.be') return 'youtube';
    if (host.includes('reddit.com') || host === 'redd.it') return 'reddit';
    if (host === 'news.ycombinator.com') return 'hackernews';
    if (host.includes('v2ex.com')) return 'v2ex';
    if (host.includes('bilibili.com') || host === 'b23.tv') return 'bilibili';
  } catch {
    // fallback to generic web
  }
  return 'web';
}

export interface PromptUrlCitation {
  title: string;
  url: string;
  snippet?: string;
  excerpt?: string;
  source?: string;
  reliability?: 'high' | 'medium' | 'low';
}

export async function extractContextForPromptUrls(
  prompt: string,
  userId?: string,
  customExecutor?: (channel: AgentReachChannel, url: string) => Promise<AgentReachResult>
): Promise<{ citations: PromptUrlCitation[]; contextText: string }> {
  const urls = extractUrlsFromText(prompt, 2);
  if (!urls.length) return { citations: [], contextText: '' };

  const citations: PromptUrlCitation[] = [];
  const contextBlocks: string[] = [];

  for (const url of urls) {
    let safeUrl: string;
    try {
      safeUrl = await validateProviderUrl(url, false);
    } catch {
      continue;
    }

    const channel = detectAgentReachChannelFromUrl(safeUrl);
    const githubRepo =
      channel === 'github'
        ? (() => {
            const m = safeUrl.match(/^https?:\/\/github\.com\/([^/]+\/[^/?#]+)/i);
            return m?.[1] || '';
          })()
        : '';

    const result = customExecutor
      ? await customExecutor(channel, safeUrl)
      : await executeAgentReachChannel(
          channel,
          'read',
          githubRepo ? { url: safeUrl, repo: githubRepo } : { url: safeUrl },
          userId
        );

    if (!result.ok || !result.data) continue;

    const payload = result.data as Record<string, unknown>;
    const title =
      (typeof payload.title === 'string' && payload.title.trim()) ||
      (typeof payload.full_name === 'string' && payload.full_name.trim()) ||
      safeUrl;
    const rawExcerpt =
      (typeof payload.text === 'string' && payload.text) ||
      (typeof payload.description === 'string' && payload.description) ||
      JSON.stringify(payload).slice(0, 2400);
    const excerpt = rawExcerpt.replace(/\s+/g, ' ').trim().slice(0, 2800);

    citations.push({
      title,
      url: safeUrl,
      snippet: excerpt.slice(0, 320),
      excerpt,
      source: `AgentReach (${result.usedTool})`,
      reliability: 'medium',
    });
    contextBlocks.push(
      `[${citations.length}] Title: ${title}\nURL: ${safeUrl}\nExtraction Tool: ${result.usedTool} (fallback trace: ${result.fallbackTrace.join(' -> ')})\nContent:\n${excerpt}`
    );
  }

  if (!contextBlocks.length) return { citations: [], contextText: '' };

  return {
    citations,
    contextText: `\n\nExtracted web/platform page context:\n${contextBlocks.join('\n\n')}\n\nWhen helpful, cite sources as [n] and include verified clickable markdown links [Title](url).`,
  };
}

/* ============================================================
   KEYLESS PUBLIC LIVE DATA APIs
   ============================================================ */

export const PUBLIC_API_CATALOG: PublicApiSpec[] = [
  {
    id: 'open_meteo',
    name: 'Open-Meteo Weather & Forecast',
    category: 'weather',
    description: 'Live current weather and forecast by latitude/longitude (no API key).',
    sampleParams: { lat: '23.8103', lon: '90.4125' },
  },
  {
    id: 'frankfurter',
    name: 'Frankfurter Currency Exchange Rates',
    category: 'finance',
    description: 'Real-time ECB foreign exchange rates between major currencies.',
    sampleParams: { from: 'USD', to: 'EUR,GBP,JPY' },
  },
  {
    id: 'coingecko',
    name: 'CoinGecko Crypto Market Prices',
    category: 'finance',
    description: 'Live cryptocurrency prices and 24h changes.',
    sampleParams: { ids: 'bitcoin,ethereum', vs_currencies: 'usd' },
  },
  {
    id: 'rest_countries',
    name: 'REST Countries Geo Data',
    category: 'geo',
    description: 'Country capital, population, languages, currencies, and borders.',
    sampleParams: { name: 'Bangladesh' },
  },
  {
    id: 'duckduckgo',
    name: 'DuckDuckGo Instant Answer',
    category: 'knowledge',
    description: 'Instant factual abstracts, definitions, and related topic links.',
    sampleParams: { q: 'TypeScript' },
  },
  {
    id: 'wikipedia',
    name: 'Wikipedia REST Summary',
    category: 'knowledge',
    description: 'Structured Wikipedia article extract and canonical URL.',
    sampleParams: { topic: 'Artificial intelligence' },
  },
  {
    id: 'hn_top',
    name: 'Hacker News Live Search / Top',
    category: 'developer',
    description: 'Live Hacker News stories via Algolia search.',
    sampleParams: { query: 'AI' },
  },
  {
    id: 'npm_registry',
    name: 'npm Package Registry Metadata',
    category: 'developer',
    description: 'Inspect latest npm package versions, license, and description.',
    sampleParams: { pkg: 'react' },
  },
  {
    id: 'advice_slip',
    name: 'Advice Slip',
    category: 'utility',
    description: 'Random practical advice quote.',
    sampleParams: {},
  },
  {
    id: 'joke_api',
    name: 'Jokes API (Multi-Provider Fallback)',
    category: 'utility',
    description: 'Random programming or general joke with automatic provider fallback.',
    sampleParams: {},
  },
  {
    id: 'useless_facts',
    name: 'Useless Facts Live API',
    category: 'knowledge',
    description: 'Verified daily or random fact via Useless Facts v2.',
    sampleParams: {},
  },
];

export async function fetchPublicLiveData(
  apiIdRaw: string,
  params: Record<string, string> = {}
): Promise<{ ok: boolean; apiId: string; cached: boolean; data?: unknown; error?: string }> {
  const apiId = String(apiIdRaw || '').trim().toLowerCase();
  const cacheKey = `${apiId}:${JSON.stringify(params)}`;
  const cached = liveDataCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return { ok: true, apiId, cached: true, data: cached.payload };
  }

  try {
    let payload: unknown;
    switch (apiId) {
      case 'open_meteo': {
        const lat = Number.isFinite(Number(params.lat)) ? Number(params.lat) : 23.8103;
        const lon = Number.isFinite(Number(params.lon)) ? Number(params.lon) : 90.4125;
        payload = await fetchJsonWithTimeout(
          `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,relative_humidity_2m,wind_speed_10m,weather_code&daily=temperature_2m_max,temperature_2m_min&timezone=auto`
        );
        break;
      }
      case 'frankfurter': {
        const from = encodeURIComponent((params.from || 'USD').toUpperCase());
        const to = params.to ? `&to=${encodeURIComponent(params.to.toUpperCase())}` : '';
        payload = await fetchJsonWithTimeout(`https://api.frankfurter.app/latest?from=${from}${to}`);
        break;
      }
      case 'coingecko': {
        const ids = encodeURIComponent(params.ids || 'bitcoin,ethereum');
        const vs = encodeURIComponent(params.vs_currencies || 'usd');
        payload = await fetchJsonWithTimeout(
          `https://api.coingecko.com/api/v3/simple/price?ids=${ids}&vs_currencies=${vs}&include_24hr_change=true`
        );
        break;
      }
      case 'rest_countries': {
        const name = encodeURIComponent((params.name || 'Bangladesh').trim());
        payload = await fetchJsonWithTimeout(
          `https://restcountries.com/v3.1/name/${name}?fields=name,capital,population,region,currencies,languages`
        );
        break;
      }
      case 'duckduckgo': {
        const q = encodeURIComponent((params.q || params.query || 'Beru AI').trim());
        payload = await fetchJsonWithTimeout(`https://api.duckduckgo.com/?q=${q}&format=json&no_html=1`);
        break;
      }
      case 'wikipedia': {
        const topic = encodeURIComponent((params.topic || params.q || 'Artificial_intelligence').trim().replace(/\s+/g, '_'));
        payload = await fetchJsonWithTimeout(`https://en.wikipedia.org/api/rest_v1/page/summary/${topic}`);
        break;
      }
      case 'hn_top': {
        const q = (params.query || '').trim();
        const url = q
          ? `https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(q)}&hitsPerPage=6`
          : 'https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=6';
        payload = await fetchJsonWithTimeout(url);
        break;
      }
      case 'npm_registry': {
        const pkg = (params.pkg || params.package || 'react').trim();
        if (!/^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/i.test(pkg)) {
          throw new Error('Invalid npm package name.');
        }
        const raw = (await fetchJsonWithTimeout(`https://registry.npmjs.org/${pkg}`)) as Record<string, unknown>;
        const distTags = (raw['dist-tags'] || {}) as Record<string, string>;
        payload = {
          name: raw.name,
          description: raw.description,
          latest: distTags.latest,
          license: raw.license,
          homepage: raw.homepage,
        };
        break;
      }
      case 'advice_slip': {
        payload = await fetchJsonWithTimeout('https://api.adviceslip.com/advice');
        break;
      }
      case 'joke_api': {
        try {
          payload = await fetchJsonWithTimeout('https://official-joke-api.appspot.com/random_joke');
        } catch {
          try {
            const raw = (await fetchJsonWithTimeout('https://v2.jokeapi.dev/joke/Any?safe-mode')) as Record<string, unknown>;
            payload = {
              type: raw.category || 'general',
              setup: raw.setup || '',
              punchline: raw.delivery || raw.joke || '',
              joke: raw.joke || (raw.setup ? `${raw.setup} ${raw.delivery || ''}`.trim() : ''),
              source: 'v2.jokeapi.dev',
            };
          } catch {
            const dad = (await fetchJsonWithTimeout('https://icanhazdadjoke.com/', {
              Accept: 'application/json',
            })) as Record<string, unknown>;
            payload = {
              type: 'dad-joke',
              joke: dad.joke || '',
              source: 'icanhazdadjoke.com',
            };
          }
        }
        break;
      }
      case 'useless_facts': {
        try {
          payload = await fetchJsonWithTimeout('https://uselessfacts.jsph.pl/api/v2/facts/today');
        } catch {
          payload = await fetchJsonWithTimeout('https://uselessfacts.jsph.pl/api/v2/facts/random');
        }
        break;
      }
      default:
        return {
          ok: false,
          apiId,
          cached: false,
          error: `Unsupported public API "${apiId}". Available: ${PUBLIC_API_CATALOG.map((a) => a.id).join(', ')}`,
        };
    }

    liveDataCache.set(cacheKey, { expiresAt: Date.now() + CACHE_TTL_MS, payload });
    return { ok: true, apiId, cached: false, data: payload };
  } catch (err) {
    return {
      ok: false,
      apiId,
      cached: false,
      error: err instanceof Error ? err.message : 'Public API request failed',
    };
  }
}
