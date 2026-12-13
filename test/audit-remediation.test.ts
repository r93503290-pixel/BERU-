process.env.BERU_DB_PATH = ':memory:';
process.env.MASTER_KEY = 'beru-test-master-key-minimum-32-bytes!!';

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import {
  detectAgentReachChannelFromUrl,
  extractContextForPromptUrls,
  extractUrlsFromText,
} from '../server/agent-reach.ts';
import { closeDb, ensureDefaultAgentForUser, getDb } from '../server/db.ts';
import { ariseWakeWordService } from '../src/utils/ariseWakeWord.ts';
import { fetchFreeApiData } from '../src/utils/freeApis.ts';
import { isSafeHttpUrl, tokenizeInlineMarkdown } from '../src/utils/markdownLinks.ts';
import { getDeviceBridge, parsePhoneControlCommand } from '../src/utils/phoneControl.ts';

before(() => {
  getDb();
});

after(() => {
  closeDb();
});

describe('BERU AI comprehensive audit remediation tests', () => {
  it('tokenizes bare URLs, balanced Wikipedia parens, and strips trailing punctuation safely', () => {
    const bare = tokenizeInlineMarkdown('Check https://github.com/facebook/react, and (see https://example.com/item).');
    const bareLinks = bare.filter((t) => t.type === 'link');
    assert.equal(bareLinks.length, 2);
    assert.equal((bareLinks[0] as { href: string }).href, 'https://github.com/facebook/react');
    assert.equal((bareLinks[1] as { href: string }).href, 'https://example.com/item');

    const wiki = tokenizeInlineMarkdown('Read [Beru](https://en.wikipedia.org/wiki/Beru_(AI)) or https://en.wikipedia.org/wiki/Solo_Leveling_(novel).');
    const wikiLinks = wiki.filter((t) => t.type === 'link');
    assert.equal(wikiLinks.length, 2);
    assert.equal((wikiLinks[0] as { href: string }).href, 'https://en.wikipedia.org/wiki/Beru_(AI)');
    assert.equal((wikiLinks[1] as { href: string }).href, 'https://en.wikipedia.org/wiki/Solo_Leveling_(novel)');

    assert.equal(isSafeHttpUrl('javascript:alert(1)'), false);
    assert.equal(isSafeHttpUrl('data:text/html,<script>alert(1)</script>'), false);
    assert.equal(isSafeHttpUrl('https://beru.ai/docs'), true);

    const xss = tokenizeInlineMarkdown('Click [here](javascript:alert(1))');
    assert.equal(xss.some((t) => t.type === 'link'), false);
  });

  it('extracts URLs from chat prompts, auto-detects Agent Reach channels, and extracts URL context with SSRF safety', async () => {
    const urls = extractUrlsFromText(
      'Compare https://github.com/vercel/next.js, https://www.youtube.com/watch?v=dQw4w9WgXcQ and https://reddit.com/r/LocalLLaMA!'
    );
    assert.deepEqual(urls, [
      'https://github.com/vercel/next.js',
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    ]);

    assert.equal(detectAgentReachChannelFromUrl('https://github.com/vercel/next.js'), 'github');
    assert.equal(detectAgentReachChannelFromUrl('https://youtu.be/dQw4w9WgXcQ'), 'youtube');
    assert.equal(detectAgentReachChannelFromUrl('https://www.reddit.com/r/LocalLLaMA/comments/123'), 'reddit');
    assert.equal(detectAgentReachChannelFromUrl('https://news.ycombinator.com/item?id=1'), 'hackernews');
    assert.equal(detectAgentReachChannelFromUrl('https://www.v2ex.com/t/1000'), 'v2ex');
    assert.equal(detectAgentReachChannelFromUrl('https://www.bilibili.com/video/BV1xx411c7mD'), 'bilibili');
    assert.equal(detectAgentReachChannelFromUrl('https://store.example.com/product/laptop'), 'web');

    const extracted = await extractContextForPromptUrls(
      'Check http://127.0.0.1:3000/secret and https://93.184.216.34/product/demo',
      undefined,
      async (channel, url) => ({
        ok: true,
        channel,
        action: 'read',
        usedTool: 'jina_reader_antibot_fallback',
        fallbackTrace: ['ssrf_direct_page_reader', 'jina_reader_antibot_fallback'],
        data: {
          title: 'Demo Product Page',
          text: 'Verified live specifications, pricing, and availability extracted cleanly.',
          url,
        },
      })
    );
    // Loopback URL skipped, public IPv4 URL extracted cleanly
    assert.equal(extracted.citations.length, 1);
    assert.equal(extracted.citations[0].url, 'https://93.184.216.34/product/demo');
    assert.equal(extracted.citations[0].title, 'Demo Product Page');
    assert.match(extracted.contextText, /jina_reader_antibot_fallback/);
  });

  it('upgrades pre-existing default Agentic AI rows to include agent_reach and live_data', () => {
    const db = getDb();
    const now = new Date().toISOString();
    const userId = 'u_legacy_audit';
    db.prepare(
      `INSERT INTO users (id, email, name, avatar_url, auth_provider, password_hash, role, created_at)
       VALUES (?, ?, ?, '', 'local', 'hash', 'user', ?)`
    ).run(userId, 'legacy@beru.test', 'Legacy User', now);

    db.prepare(
      `INSERT INTO agents (id, user_id, name, role, system_prompt, provider_id, model, temperature, max_steps, tools_json, approval_tools_json, data_sources_json, is_default, enabled, created_at, updated_at)
       VALUES (?, ?, 'Agentic AI', 'Primary Agent', 'Prompt', 'auto', '', 0.25, 6, ?, '[]', '[]', 1, 1, ?, ?)`
    ).run('agt_legacy_1', userId, JSON.stringify(['web_search', 'calculator']), now, now);

    ensureDefaultAgentForUser(userId);
    const updated = db.prepare('SELECT tools_json FROM agents WHERE id = ?').get('agt_legacy_1') as { tools_json: string };
    const tools = JSON.parse(updated.tools_json) as string[];
    assert.ok(tools.includes('agent_reach'));
    assert.ok(tools.includes('live_data'));
  });

  it('maintains global Arise pause stack and notifies config listeners accurately', () => {
    let latestEnabled: boolean | null = null;
    const unsub = ariseWakeWordService.addConfigListener((cfg) => {
      latestEnabled = cfg.enabled;
    });
    ariseWakeWordService.updateConfig({ enabled: true });
    assert.equal(latestEnabled, true);

    ariseWakeWordService.setPaused('chat_live', true);
    ariseWakeWordService.setPaused('chat_dictation', true);
    assert.equal(ariseWakeWordService.isPaused(), true);
    assert.equal(ariseWakeWordService.startListening(), false);

    ariseWakeWordService.setPaused('chat_live', false);
    assert.equal(ariseWakeWordService.isPaused(), true);

    ariseWakeWordService.setPaused('chat_dictation', false);
    assert.equal(ariseWakeWordService.isPaused(), false);

    ariseWakeWordService.updateConfig({ enabled: false });
    unsub();
  });

  it('rejects malformed JSONPlaceholder paths and safely executes phone-control intents', async () => {
    const traversal = await fetchFreeApiData('jsonplaceholder', { endpoint: '../../etc/passwd' });
    assert.equal(traversal.ok, false);
    assert.match(traversal.error || '', /Invalid JSONPlaceholder endpoint/);

    const bridge = getDeviceBridge();
    const openApp = await bridge.executeAction('open_app', { appName: 'youtube' });
    assert.equal(openApp.success, true);

    const callRes = await bridge.executeAction('phone_call', { phoneNumberOrName: '+8801711000000' });
    assert.equal(callRes.success, true);

    const badLink = await bridge.executeAction('open_link', { url: 'javascript:alert(1)' });
    assert.equal(badLink.success, false);

    const parsed = parsePhoneControlCommand('call Rahim');
    assert.deepEqual(parsed, { tool: 'phone_call', args: { phoneNumberOrName: 'rahim' } });
  });

  it('preserves direct chat post-setup routing and guards URL navigation on first load', () => {
    const appSrc = fs.readFileSync(path.join(process.cwd(), 'src/App.tsx'), 'utf8');
    assert.ok(appSrc.includes('postSetupForcedChatRef.current = true'));
    assert.ok(appSrc.includes('initialUrlHandledRef.current'));
    assert.ok(appSrc.includes('ariseWakeWordService.addConfigListener'));

    const searchSrc = fs.readFileSync(path.join(process.cwd(), 'server/search.ts'), 'utf8');
    assert.ok(searchSrc.includes('explicitlyTargetsCommunity'));
  });

  it('recovers joke_api via fallback provider on HTTP 503 and uses v2/facts endpoint for useless_facts', async () => {
    const origFetch = globalThis.fetch;
    try {
      globalThis.fetch = (async (input: string | URL) => {
        const url = String(input);
        if (url.includes('official-joke-api.appspot.com')) {
          return new Response('Service Unavailable', { status: 503 });
        }
        if (url.includes('v2.jokeapi.dev')) {
          return new Response(
            JSON.stringify({ category: 'Programming', setup: 'Why QA?', delivery: 'To catch 503s.' }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (url.includes('uselessfacts.jsph.pl/api/v2/facts/today')) {
          return new Response(
            JSON.stringify({ text: 'Verified fact payload.' }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response('Not found', { status: 404 });
      }) as typeof fetch;

      const jokeRes = await fetchFreeApiData('joke_api', {});
      assert.equal(jokeRes.ok, true);
      assert.equal((jokeRes.data as { setup: string }).setup, 'Why QA?');

      const factRes = await fetchFreeApiData('useless_facts', {});
      assert.equal(factRes.ok, true);
      assert.equal((factRes.data as { text: string }).text, 'Verified fact payload.');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('never calls parent state callbacks inside NotificationCenter setOpen updaters', () => {
    const ncSrc = fs.readFileSync(path.join(process.cwd(), 'src/components/NotificationCenter.tsx'), 'utf8');
    assert.ok(!/setOpen\(\s*\([^)]*\)\s*=>\s*\{[\s\S]*onOpenChange/.test(ncSrc));
    assert.ok(ncSrc.includes('onOpenChangeRef.current?.(open)'));
  });
});
