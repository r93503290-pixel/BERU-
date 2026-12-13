/* ============================================================
   AGENT REACH ORDERED TOOL CHAIN & FALLBACK MODULE
   Implements multi-tier fallback execution for platform channels
   (GitHub, YouTube, Reddit, Hacker News, V2EX, Bilibili, Web)
   and connects cleanly to the backend /api/agent-reach/execute API.
   ============================================================ */

export interface ToolExecutionResult {
  ok: boolean;
  channel: string;
  action: string;
  data?: unknown;
  usedTool: string;
  fallbackTrace: string[];
  errors?: Array<{ tool: string; error: string }>;
  error?: string;
}

export interface PlatformToolHandler {
  toolName: string;
  execute: (args: Record<string, string>) => Promise<unknown>;
}

/**
 * Executes platform actions with ordered fallback chains.
 * If tool 1 fails, automatically pivots to tool 2 without erroring to user.
 */
export async function executeWithOrderedFallback(
  channel: string,
  action: string,
  handlers: PlatformToolHandler[],
  args: Record<string, string>
): Promise<ToolExecutionResult> {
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
      const message = err instanceof Error ? err.message : 'Tool execution failed';
      errors.push({ tool: handler.toolName, error: message });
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

/** Calls the authenticated backend Agent Reach ordered fallback endpoint. */
export async function executeBackendAgentReach(
  channel: string,
  action = 'search',
  args: Record<string, string> = {},
  headers: Record<string, string> = {}
): Promise<ToolExecutionResult> {
  const res = await fetch('/api/agent-reach/execute', {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...headers,
    },
    body: JSON.stringify({ channel, action, args }),
  });
  const payload = (await res.json().catch(() => ({}))) as ToolExecutionResult & { error?: string };
  if (!res.ok) {
    throw new Error(payload.error || `HTTP ${res.status}`);
  }
  return payload;
}

// Client-accessible ordered fallback handlers (real endpoints + Jina Reader fallback; zero fake placeholders)
export function getAgentReachHandlers(channel: string, action: string): PlatformToolHandler[] {
  switch (channel) {
    case 'github':
      return [
        {
          toolName: 'github_official_api',
          execute: async (args) => {
            const query = args.query || args.repo || 'beru-ai';
            const res = await fetch(
              `https://api.github.com/search/repositories?q=${encodeURIComponent(query)}&per_page=5`
            );
            if (!res.ok) throw new Error(`GitHub API HTTP ${res.status}`);
            return await res.json();
          },
        },
        {
          toolName: 'github_jina_reader_fallback',
          execute: async (args) => {
            const target = args.url || `https://github.com/search?q=${encodeURIComponent(args.query || 'ai')}`;
            const res = await fetch(`https://r.jina.ai/${target}`);
            if (!res.ok) throw new Error(`Jina Reader HTTP ${res.status}`);
            return { text: (await res.text()).slice(0, 6000) };
          },
        },
      ];
    case 'youtube':
      return [
        {
          toolName: 'youtube_public_oembed',
          execute: async (args) => {
            const url =
              args.url ||
              (args.videoId ? `https://www.youtube.com/watch?v=${encodeURIComponent(args.videoId)}` : '');
            if (!url) throw new Error('YouTube URL or videoId is required');
            const res = await fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(url)}&format=json`);
            if (!res.ok) throw new Error(`YouTube oEmbed HTTP ${res.status}`);
            return await res.json();
          },
        },
        {
          toolName: 'youtube_jina_reader_fallback',
          execute: async (args) => {
            const url =
              args.url ||
              (args.videoId ? `https://www.youtube.com/watch?v=${encodeURIComponent(args.videoId)}` : '');
            if (!url) throw new Error('YouTube URL or videoId is required');
            const res = await fetch(`https://r.jina.ai/${url}`);
            if (!res.ok) throw new Error(`Jina Reader HTTP ${res.status}`);
            return { text: (await res.text()).slice(0, 6000) };
          },
        },
      ];
    case 'v2ex':
      return [
        {
          toolName: 'v2ex_api_v2',
          execute: async () => {
            const res = await fetch('https://www.v2ex.com/api/v2/topics/latest');
            if (!res.ok) throw new Error(`V2EX API v2 HTTP ${res.status}`);
            return await res.json();
          },
        },
        {
          toolName: 'v2ex_api_v1_fallback',
          execute: async () => {
            const endpoint =
              action === 'hot'
                ? 'https://www.v2ex.com/api/topics/hot.json'
                : 'https://www.v2ex.com/api/topics/latest.json';
            const res = await fetch(endpoint);
            if (!res.ok) throw new Error(`V2EX API v1 HTTP ${res.status}`);
            return await res.json();
          },
        },
      ];
    case 'hackernews':
      return [
        {
          toolName: 'hn_algolia_api',
          execute: async (args) => {
            const q = args.query || '';
            const url = q
              ? `https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(q)}&hitsPerPage=6`
              : 'https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=6';
            const res = await fetch(url);
            if (!res.ok) throw new Error(`HN Algolia HTTP ${res.status}`);
            return await res.json();
          },
        },
        {
          toolName: 'hn_firebase_official_api',
          execute: async () => {
            const res = await fetch('https://hacker-news.firebaseio.com/v0/topstories.json');
            if (!res.ok) throw new Error(`HN Firebase HTTP ${res.status}`);
            return await res.json();
          },
        },
      ];
    default:
      return [
        {
          toolName: 'duckduckgo_instant_api',
          execute: async (args) => {
            const q = args.q || args.query || 'BERU AI';
            const res = await fetch(`https://api.duckduckgo.com/?q=${encodeURIComponent(q)}&format=json`);
            if (!res.ok) throw new Error(`DuckDuckGo HTTP ${res.status}`);
            return await res.json();
          },
        },
        {
          toolName: 'jina_web_reader_fallback',
          execute: async (args) => {
            if (!args.url) throw new Error('URL required for Jina Reader fallback');
            const res = await fetch(`https://r.jina.ai/${args.url}`);
            if (!res.ok) throw new Error(`Jina Reader HTTP ${res.status}`);
            return { text: (await res.text()).slice(0, 6000) };
          },
        },
      ];
  }
}
