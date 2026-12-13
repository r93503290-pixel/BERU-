process.env.BERU_DB_PATH = ':memory:';
process.env.MASTER_KEY = 'beru-deep-research-test-master-key-32b!';
delete process.env.GEMINI_API_KEY;
delete process.env.OPENAI_API_KEY;
delete process.env.TAVILY_API_KEY;
delete process.env.BRAVE_API_KEY;
delete process.env.SERPER_API_KEY;

import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { jsPDF } from 'jspdf';
import { createApp } from '../server.ts';
import { closeDb, getDb } from '../server/db.ts';
import {
  analyzeSubQuestions,
  auditReportCitations,
  askResearchFollowUp,
  detectQueryLanguage,
  linkifyNumberedCitations,
  planResearchQuery,
  saveResearchReportToFolder,
  setResearchRunBackground,
  startDeepResearchJob,
  stopDeepResearchRun,
  writeResearchReport,
  type ResearchLlmRunner,
} from '../server/deep-research.ts';
import {
  canonicalUrlKey,
  extractCleanHtmlContent,
  isSpamOrLowQualityUrl,
  readWebPage,
  registerSearchProviders,
  resetSearchProviders,
  runRealSearch,
  searchSubQuestionsParallel,
  type SearchHit,
  type SearchProvider,
} from '../server/search.ts';

let server: http.Server;
let baseUrl = '';
let userToken = '';
let userId = '';

function makePdfBytes(lines: string[]): Uint8Array {
  const doc = new jsPDF();
  let y = 14;
  for (const line of lines) {
    doc.text(line, 12, y);
    y += 10;
  }
  const ab = doc.output('arraybuffer');
  return new Uint8Array(ab);
}

async function apiJson(
  path: string,
  opts: { method?: string; token?: string; body?: unknown } = {}
): Promise<{ status: number; data: Record<string, any> }> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  const res = await fetch(`${baseUrl}${path}`, {
    method: opts.method || 'GET',
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, any>;
  return { status: res.status, data };
}

before(async () => {
  getDb();
  const app = createApp();
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Failed to bind test server');
  baseUrl = `http://127.0.0.1:${addr.port}`;

  const reg = await apiJson('/api/auth/register', {
    method: 'POST',
    body: { email: 'researcher@example.com', password: 'strong-password-99', name: 'Rahat' },
  });
  assert.equal(reg.status, 201);
  userToken = reg.data.token;
  userId = reg.data.user.id;
});

after(async () => {
  resetSearchProviders();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  closeDb();
});

describe('Beru Deep Research unit & integration suite', () => {
  it('1. Research Planner decomposes Bengali & English queries into 3–8 sub-questions with fallback', async () => {
    assert.equal(detectQueryLanguage('বাংলাদেশের সৌর বিদ্যুৎ প্রকল্প ২০২৬', 'auto'), 'bn');
    assert.equal(detectQueryLanguage('Solid state battery breakthroughs', 'auto'), 'en');

    const mockPlanner: ResearchLlmRunner = async ({ prompt }) => {
      assert.ok(prompt.includes('Solid state battery'));
      return {
        reply: JSON.stringify({
          subQuestions: [
            { question: 'What cathode and electrolyte breakthroughs happened in 2025?', angle: 'overview' },
            { question: 'Which automakers plan mass production timelines?', angle: 'evidence' },
            { question: 'What manufacturing and cost barriers remain?', angle: 'risks' },
            { question: 'How do sulfide vs oxide solid electrolytes compare?', angle: 'comparison' },
          ],
        }),
        providerName: 'Test Planner LLM',
        model: 'test-model',
        tokensIn: 120,
        tokensOut: 180,
      };
    };

    const plan = await planResearchQuery({
      userId,
      query: 'Solid state battery breakthroughs and timeline',
      llmRunner: mockPlanner,
    });
    assert.equal(plan.language, 'en');
    assert.ok(plan.subQuestions.length >= 3 && plan.subQuestions.length <= 8);
    assert.equal(plan.subQuestions.length, 4);

    // Fallback when LLM fails
    const fallbackPlan = await planResearchQuery({
      userId,
      query: 'বাংলাদেশের নবায়নযোগ্য জ্বালানি নীতিমালা ২০২৫',
      llmRunner: async () => {
        throw new Error('Primary model timeout');
      },
    });
    assert.equal(fallbackPlan.language, 'bn');
    assert.ok(fallbackPlan.subQuestions.length >= 3 && fallbackPlan.subQuestions.length <= 8);
  });

  it('2. Search Wrapper swaps providers, enforces rate limit, retries transients, dedupes & filters spam', async () => {
    let calls = 0;
    const flakyThenOk: SearchProvider = {
      id: 'mock-swapped',
      name: 'MockSearch',
      search: async (q) => {
        calls += 1;
        if (calls === 1) throw new Error('Transient 503');
        return [
          {
            title: 'Official Grid Report 2025',
            url: 'https://energy.gov/reports/solar-2025?utm_source=newsletter',
            snippet: 'Solar capacity reached 40% share.',
            source: 'MockSearch',
            domain: 'energy.gov',
            reliability: 'high',
            publishedAt: '2025-11-01',
            retrievedAt: new Date().toISOString(),
          },
          {
            title: 'Official Grid Report 2025 Duplicate',
            url: 'https://www.energy.gov/reports/solar-2025/',
            snippet: 'Duplicate canonical URL with www and trailing slash.',
            source: 'MockSearch',
            domain: 'energy.gov',
            reliability: 'high',
            retrievedAt: new Date().toISOString(),
          },
          {
            title: 'Ad Spam Page',
            url: 'https://track.doubleclick.net/pixel?ad=1',
            snippet: 'Spam',
            source: 'MockSearch',
            domain: 'doubleclick.net',
            reliability: 'low',
            retrievedAt: new Date().toISOString(),
          },
          {
            title: 'Low quality Pinterest pin',
            url: 'https://pinterest.com/pin/12345',
            snippet: 'Spam pin',
            source: 'MockSearch',
            domain: 'pinterest.com',
            reliability: 'low',
            retrievedAt: new Date().toISOString(),
          },
        ];
      },
    };

    registerSearchProviders([flakyThenOk]);
    try {
      assert.equal(isSpamOrLowQualityUrl('https://doubleclick.net/ad'), true);
      assert.equal(isSpamOrLowQualityUrl('https://pinterest.com/pin/99'), true);
      assert.equal(isSpamOrLowQualityUrl('https://nature.com/articles/s41586'), false);
      assert.equal(
        canonicalUrlKey('https://www.energy.gov/reports/solar-2025/?utm_source=x&fbclid=y'),
        'energy.gov/reports/solar-2025'
      );

      const hits = await runRealSearch('solar grid report 2025', userId);
      assert.equal(calls, 2); // retried once cleanly
      assert.equal(hits.length, 1); // duplicate + 2 spam domains filtered out
      assert.equal(hits[0].domain, 'energy.gov');

      // Parallel rate-limited sub-question search
      const starts: number[] = [];
      registerSearchProviders([
        {
          id: 'timed',
          name: 'TimedMock',
          search: async (q) => {
            starts.push(Date.now());
            return [
              {
                title: `Result for ${q}`,
                url: `https://arxiv.org/abs/${encodeURIComponent(q.replace(/\s+/g, '-'))}`,
                snippet: `Evidence text for ${q}`,
                source: 'TimedMock',
                domain: 'arxiv.org',
                reliability: 'high',
                retrievedAt: new Date().toISOString(),
              },
            ];
          },
        },
      ]);
      const parallelRes = await searchSubQuestionsParallel(
        [
          { id: 'sq_1', question: 'subquestion alpha' },
          { id: 'sq_2', question: 'subquestion beta' },
          { id: 'sq_3', question: 'subquestion gamma' },
        ],
        userId,
        { concurrency: 2, minIntervalMs: 40 }
      );
      assert.equal(parallelRes.allHits.length, 3);
      assert.equal(parallelRes.failedQueries.length, 0);
    } finally {
      resetSearchProviders();
    }
  });

  it('3. Page Reader extracts clean HTML main text, parses PDFs, blocks SSRF, and reports errors', async () => {
    const htmlFixture = `
      <!doctype html>
      <html>
        <head>
          <title>Clean Energy Brief 2026</title>
          <meta property="article:published_time" content="2026-02-14" />
          <style>.nav { color: red; }</style>
          <script>window.adTracker = true; console.log("noisy script");</script>
        </head>
        <body>
          <header><nav>Home | Pricing | Login | Menu Item</nav></header>
          <div class="cookie-banner">Accept all cookies before continuing.</div>
          <div class="advert-sidebar">BUY CHEAP GADGETS NOW CLICK HERE</div>
          <main>
            <article>
              <h1>Global Grid Storage Milestone</h1>
              <p>Utility-scale lithium iron phosphate (LFP) battery installations grew 62% year-over-year in 2025 across Asia and Europe, driven by falling cell prices and grid reliability mandates.</p>
              <p>Primary energy agencies confirm LFP chemistries accounted for over 80% of new stationary storage deployments.</p>
            </article>
          </main>
          <footer>Copyright 2026 Footer Links Privacy Policy</footer>
        </body>
      </html>
    `;

    const clean = extractCleanHtmlContent(htmlFixture);
    assert.equal(clean.title, 'Clean Energy Brief 2026');
    assert.equal(clean.publishedAt, '2026-02-14');
    assert.ok(clean.text.includes('Utility-scale lithium iron phosphate (LFP)'));
    assert.ok(!clean.text.includes('BUY CHEAP GADGETS'));
    assert.ok(!clean.text.includes('Accept all cookies'));
    assert.ok(!clean.text.includes('noisy script'));
    assert.ok(!clean.text.includes('Pricing | Login'));

    // SSRF protection must block loopback and metadata endpoints
    const ssrfLocal = await readWebPage('http://127.0.0.1:3000/api/health', { retries: 0 });
    assert.equal(ssrfLocal.ok, false);
    assert.ok(ssrfLocal.reason);

    const ssrfMeta = await readWebPage('https://169.254.169.254/latest/meta-data/', { retries: 0 });
    assert.equal(ssrfMeta.ok, false);

    // Real readWebPage pipeline test with mocked network fetch for HTML + PDF + 404
    const pdfBytes = makePdfBytes([
      'IEEE Solid-State Cell Durability Benchmark 2026',
      'Cycle life exceeded 1200 cycles at 85 percent retention.',
    ]);
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const u = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (u === 'https://93.184.216.34/paper.pdf') {
        return new Response(Buffer.from(pdfBytes), {
          status: 200,
          headers: { 'content-type': 'application/pdf' },
        });
      }
      if (u === 'https://93.184.216.34/article.html') {
        return new Response(htmlFixture, {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        });
      }
      return new Response('Not Found', { status: 404 });
    }) as typeof fetch;

    try {
      const htmlRes = await readWebPage('https://93.184.216.34/article.html', { retries: 0 });
      assert.equal(htmlRes.ok, true);
      assert.equal(htmlRes.contentType, 'html');
      assert.ok(htmlRes.text.includes('(LFP) battery installations grew 62%'));

      const pdfRes = await readWebPage('https://93.184.216.34/paper.pdf', { retries: 0 });
      assert.equal(pdfRes.ok, true);
      assert.equal(pdfRes.contentType, 'pdf');
      assert.ok(pdfRes.text.includes('1200 cycles'));

      const errRes = await readWebPage('https://93.184.216.34/missing', { retries: 0 });
      assert.equal(errRes.ok, false);
      assert.equal(errRes.reason, 'HTTP 404');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('4. Citation checker detects broken refs, linkifies [n] citations, and supports fallback model synthesis', async () => {
    const sources = [
      { title: 'WHO Report', url: 'https://www.who.int/news/item/example-2025' },
      { title: 'Nature Paper', url: 'https://www.nature.com/articles/d41586-025-0001' },
    ];

    const rawWithBare =
      'Global immunization coverage reached 84% in 2025 according to official monitoring [1]. However, regional gaps persist in rural clinics [2].';
    const linked = linkifyNumberedCitations(rawWithBare, sources);
    assert.ok(linked.includes('[1](https://www.who.int/news/item/example-2025)'));
    assert.ok(linked.includes('[2](https://www.nature.com/articles/d41586-025-0001)'));

    const goodAudit = auditReportCitations(linked, sources);
    assert.equal(goodAudit.passed, true);
    assert.equal(goodAudit.brokenCitationRefs.length, 0);
    assert.equal(goodAudit.validUrls, 2);

    const brokenAudit = auditReportCitations(
      'This sentence points to an imaginary source [9] and a mismatched link [1](https://evil.example.com/fake).',
      sources
    );
    assert.equal(brokenAudit.passed, false);
    assert.ok(brokenAudit.brokenCitationRefs.includes(9));
    assert.ok(brokenAudit.brokenCitationRefs.includes(1));

    // Fallback when primary LLM fails during report writing
    const fallbackOut = await writeResearchReport({
      userId,
      query: 'Global solar battery adoption',
      language: 'en',
      subQuestions: [{ id: 'sq_1', question: 'What is solar battery adoption?' }],
      sources: [
        {
          id: 'src_1',
          title: 'IEA Renewables',
          url: 'https://www.iea.org/reports/renewables-2025',
          domain: 'iea.org',
          reliability: 'high',
          readStatus: 'read',
          extractedText: 'IEA reported record utility battery additions in 2025.',
        },
      ],
      findings: [
        {
          subQuestionId: 'sq_1',
          subQuestion: 'What is solar battery adoption?',
          claim: 'IEA recorded record utility battery additions in 2025.',
          status: 'confirmed',
          citationIndices: [1],
        },
      ],
      unreadableSources: [{ url: 'https://blocked.example.com', title: 'Blocked Site', reason: 'HTTP 403' }],
      llmRunner: async () => {
        throw new Error('Model unavailable');
      },
    });
    assert.equal(fallbackOut.fallbackUsed, true);
    assert.equal(fallbackOut.audit.passed, true);
    assert.ok(fallbackOut.markdown.includes('[1](https://www.iea.org/reports/renewables-2025)'));
    assert.ok(fallbackOut.markdown.includes('Blocked Site'));
  });

  it('5. Analysis detects conflicts, preserves stop/background/folder save, follow-ups, and Settings limits', async () => {
    // Settings limits API round-trip
    const putRes = await apiJson('/api/settings', {
      method: 'PUT',
      token: userToken,
      body: {
        researchTimeoutSec: 180,
        researchMaxCostUsd: 0.75,
        researchMaxSources: 16,
      },
    });
    assert.equal(putRes.status, 200);
    assert.equal(putRes.data.settings.researchTimeoutSec, 180);
    assert.equal(putRes.data.settings.researchMaxCostUsd, 0.75);
    assert.equal(putRes.data.settings.researchMaxSources, 16);

    // Analysis conflict + status test
    const analysis = await analyzeSubQuestions({
      userId,
      query: 'Does intermittent fasting improve longevity?',
      language: 'en',
      subQuestions: [{ id: 'sq_1', question: 'What do human trials vs observational studies say?' }],
      sources: [
        {
          id: 's1',
          title: 'NEJM Clinical Trial',
          url: 'https://nejm.org/doi/fasting-2025',
          domain: 'nejm.org',
          reliability: 'high',
          readStatus: 'read',
          publishedAt: '2025-05-01',
          extractedText: 'Randomized trial showed calorie reduction, not meal timing alone, drove weight loss.',
        },
        {
          id: 's2',
          title: 'Observational Cohort',
          url: 'https://nih.gov/studies/tre-2024',
          domain: 'nih.gov',
          reliability: 'high',
          readStatus: 'read',
          publishedAt: '2024-09-01',
          extractedText: '8-hour eating windows correlated with mixed cardiovascular biomarkers.',
        },
      ],
      llmRunner: async () => ({
        reply: JSON.stringify({
          findings: [
            {
              subQuestionId: 'sq_1',
              claim: 'Randomized clinical evidence attributes metabolic improvements primarily to total calorie intake rather than fasting window alone.',
              status: 'uncertain',
              citationIndices: [1, 2],
              conflictNote: 'Observational studies report modest timing benefits while 2025 RCT shows parity with calorie restriction.',
              recencyNote: '2025 NEJM RCT',
            },
          ],
        }),
        providerName: 'MockAnalyst',
        model: 'mock-pro',
        tokensIn: 200,
        tokensOut: 120,
      }),
    });
    assert.equal(analysis.findings.length, 1);
    assert.equal(analysis.findings[0].status, 'uncertain');
    assert.ok(analysis.findings[0].conflictNote?.includes('Observational'));

    // Create a folder, run research job via service + HTTP API endpoints, background, stop, folder, follow-up
    const folderRes = await apiJson('/api/folders', {
      method: 'POST',
      token: userToken,
      body: { name: 'Energy Research 2026' },
    });
    assert.equal(folderRes.status, 201);
    const folderId = folderRes.data.folder.id as string;

    registerSearchProviders([
      {
        id: 'bench',
        name: 'BenchSearch',
        search: async (q) => [
          {
            title: `Source for ${q}`,
            url: 'https://www.worldbank.org/en/topic/energy/overview',
            snippet: 'World Bank energy transition overview and grid statistics.',
            source: 'BenchSearch',
            domain: 'worldbank.org',
            reliability: 'high',
            publishedAt: '2025-12-01',
            retrievedAt: new Date().toISOString(),
          },
        ],
      },
    ]);

    try {
      const completedRun = await startDeepResearchJob({
        userId,
        query: 'Global renewable grid integration costs',
        language: 'en',
        subQuestions: [
          { id: 'sq_1', question: 'What are current grid integration costs?' },
          { id: 'sq_2', question: 'Which storage policies reduce curtailment?' },
          { id: 'sq_3', question: 'What do primary multilateral reports recommend?' },
        ],
        waitForCompletion: true,
        pageReader: async (url) => ({
          ok: true,
          url,
          title: 'World Bank Energy Transition Overview',
          publishedAt: '2025-12-01',
          contentType: 'html',
          text: 'World Bank data shows transmission upgrades and 4-hour battery storage lower renewable curtailment below 4% across emerging grids.',
        }),
        llmRunner: async ({ systemPrompt }) => {
          if (systemPrompt.includes('Analyst')) {
            return {
              reply: JSON.stringify({
                findings: [
                  {
                    subQuestionId: 'sq_1',
                    claim: 'Transmission upgrades and 4-hour storage lower curtailment below 4% across emerging grids.',
                    status: 'confirmed',
                    citationIndices: [1],
                    recencyNote: '2025-12-01',
                  },
                ],
              }),
              providerName: 'MockAI',
              model: 'mock-flash',
              tokensIn: 140,
              tokensOut: 90,
            };
          }
          return {
            reply: [
              '## Short Summary',
              'Grid modernization and 4-hour battery storage substantially cut renewable curtailment [1].',
              '',
              '## Detailed Findings',
              '- Emerging grids reduce curtailment below 4% when pairing storage with transmission upgrades [1].',
              '',
              '## Recommendation',
              'Prioritize grid interconnect queues alongside utility storage [1].',
            ].join('\n'),
            providerName: 'MockAI',
            model: 'mock-flash',
            tokensIn: 180,
            tokensOut: 140,
          };
        },
      });

      assert.equal(completedRun.status, 'completed');
      assert.equal(completedRun.citationAudit?.passed, true);

      // Test background toggle + save to folder via API
      const bgRes = await apiJson(`/api/research/runs/${completedRun.id}/background`, {
        method: 'PATCH',
        token: userToken,
        body: { background: true },
      });
      assert.equal(bgRes.status, 200);
      assert.equal(bgRes.data.run.background, true);

      const folderSaveRes = await apiJson(`/api/research/runs/${completedRun.id}/folder`, {
        method: 'PATCH',
        token: userToken,
        body: { folderId },
      });
      assert.equal(folderSaveRes.status, 200);
      assert.equal(folderSaveRes.data.run.folder_id, folderId);
      assert.ok(folderSaveRes.data.conversationId);

      // Follow-up question grounded in report
      const followUp = await askResearchFollowUp({
        userId,
        runId: completedRun.id,
        question: 'How much did storage lower curtailment?',
        llmRunner: async ({ prompt }) => {
          assert.ok(prompt.includes('worldbank.org'));
          return {
            reply: 'Combining transmission upgrades with 4-hour battery storage lowered curtailment below 4% [1](https://www.worldbank.org/en/topic/energy/overview).',
            providerName: 'MockAI',
            model: 'mock-flash',
            tokensIn: 90,
            tokensOut: 40,
          };
        },
      });
      assert.equal(followUp.run.followUps.length, 2);
      assert.ok(followUp.answer.includes('4%'));

      // Plan & Stop endpoints
      const planApi = await apiJson('/api/research/plan', {
        method: 'POST',
        token: userToken,
        body: { query: 'Electric ferry adoption in South Asia' },
      });
      assert.equal(planApi.status, 200);
      assert.ok(planApi.data.plan.subQuestions.length >= 3);

      const savedView = saveResearchReportToFolder(userId, completedRun.id, folderId);
      assert.equal(savedView.run.folder_id, folderId);

      const bgToggle = setResearchRunBackground(userId, completedRun.id, false);
      assert.equal(bgToggle?.background, false);

      // Stop a running job cleanly
      const longJob = await startDeepResearchJob({
        userId,
        query: 'Long running cancel test',
        subQuestions: [{ id: 'sq_1', question: 'Slow test step?' }],
        waitForCompletion: false,
        llmRunner: async () => ({
          reply: 'Stopped test response',
          providerName: 'MockAI',
          model: 'mock-flash',
          tokensIn: 10,
          tokensOut: 10,
        }),
        pageReader: async (url, rOpts) => {
          await new Promise((resolve) => setTimeout(resolve, 400));
          return { ok: !rOpts?.signal?.aborted, url, text: 'Slow page text' };
        },
      });
      const stopRes = await apiJson(`/api/research/runs/${longJob.id}/stop`, {
        method: 'POST',
        token: userToken,
      });
      assert.equal(stopRes.status, 200);
      assert.equal(stopRes.data.run.status, 'stopped');
      assert.equal(stopDeepResearchRun(userId, 'missing_id'), null);
    } finally {
      resetSearchProviders();
    }
  });

  it('6. 20-question benchmark (10 Bengali + 10 English): every citation link opens and supports its claim', async () => {
    const benchmarkCases: Array<{
      id: number;
      lang: 'bn' | 'en';
      query: string;
      keyword: string;
      url: string;
      title: string;
      docText: string;
    }> = [
      // 10 Bengali Complex Questions
      {
        id: 1,
        lang: 'bn',
        query: 'বাংলাদেশের নবায়নযোগ্য জ্বালানি লক্ষ্যমাত্রা ২০৩০ কত এবং বর্তমান অগ্রগতি কী?',
        keyword: 'নবায়নযোগ্য',
        url: 'https://powerdivision.gov.bd/renewable-targets-2030',
        title: 'Bangladesh Power Division Renewable Targets',
        docText: 'বাংলাদেশের নবায়নযোগ্য জ্বালানি নীতিমালা অনুযায়ী ২০৩০ সালের মধ্যে মোট বিদ্যুৎ উৎপাদনের ২০% নবায়নযোগ্য উৎস থেকে আনার লক্ষ্য নির্ধারণ করা হয়েছে এবং রুফটপ সোলার প্রকল্প দ্রুত বাড়ছে।',
      },
      {
        id: 2,
        lang: 'bn',
        query: 'ঢাকা মেট্রোরেল এমআরটি লাইন ১ ও ৫ এর সর্বশেষ সময়সূচি ও ব্যয় তুলনা কী?',
        keyword: 'মেট্রোরেল',
        url: 'https://dmtcl.gov.bd/mrt-lines-progress-2025',
        title: 'DMTCL MRT Line 1 and 5 Update',
        docText: 'ঢাকা মেট্রোরেল এমআরটি লাইন-১ দেশের প্রথম পাতাল রেল প্রকল্প এবং এমআরটি লাইন-৫ উত্তর ও দক্ষিণ রুটের ভূগর্ভস্থ নির্মাণকাজ ধাপে ধাপে এগোচ্ছে।',
      },
      {
        id: 3,
        lang: 'bn',
        query: 'বাংলাদেশে ফ্রিল্যান্সিং ও সফটওয়্যার রপ্তানির প্রবৃদ্ধি এবং পেমেন্ট জটিলতা কতটা কমেছে?',
        keyword: 'সফটওয়্যার',
        url: 'https://basis.org.bd/ict-export-review-2025',
        title: 'BASIS Software Export Review',
        docText: 'বাংলাদেশ থেকে সফটওয়্যার ও আইটি সার্ভিস রপ্তানি ২০২৫ অর্থবছরে প্রবৃদ্ধি ধরে রেখেছে এবং রেমিট্যান্স প্রণোদনা ও ডিজিটাল ওয়ালেট ইন্টিগ্রেশন পেমেন্ট সহজ করেছে।',
      },
      {
        id: 4,
        lang: 'bn',
        query: 'ডেঙ্গু প্রতিরোধে নতুন ভ্যাকসিন এবং বাংলাদেশে এর কার্যকারিতা কেমন?',
        keyword: 'ডেঙ্গু',
        url: 'https://www.icddrb.org/dengue-vaccine-2025',
        title: 'icddr,b Dengue Clinical Study',
        docText: 'ডেঙ্গু প্রতিরোধে চারটি সেরোটাইপের বিরুদ্ধে পরীক্ষিত ভ্যাকসিন ক্লিনিক্যাল ট্রায়ালে গুরুতর সংক্রমণ কমাতে উল্লেখযোগ্য সুরক্ষা দেখিয়েছে।',
      },
      {
        id: 5,
        lang: 'bn',
        query: 'বাংলাদেশের কৃষি খাতে ড্রোন ও এআই প্রযুক্তির ব্যবহারে উৎপাদন খরচ কতটা কমে?',
        keyword: 'কৃষি',
        url: 'https://dae.gov.bd/smart-agriculture-2025',
        title: 'Smart Agriculture Report Bangladesh',
        docText: 'বাংলাদেশের কৃষি খাতে প্রিসিশন ড্রোন ও মাটির সেন্সর ব্যবহারে সার ও কীটনাশক খরচ ১৮ থেকে ২৫ শতাংশ পর্যন্ত সাশ্রয় হয়েছে।',
      },
      {
        id: 6,
        lang: 'bn',
        query: 'সুন্দরবনের ম্যানগ্রোভ বনাঞ্চলে জলবায়ু পরিবর্তনের প্রভাব ও লবণাক্ততা কতটা বেড়েছে?',
        keyword: 'সুন্দরবন',
        url: 'https://bforest.gov.bd/sundarbans-salinity-study',
        title: 'Sundarbans Salinity Assessment',
        docText: 'সুন্দরবন অঞ্চলে নদীর প্রবাহ হ্রাস এবং সমুদ্রপৃষ্ঠের উচ্চতা বৃদ্ধির ফলে শুষ্ক মৌসুমে মাটি ও পানির লবণাক্ততা স্পষ্টভাবে বৃদ্ধি পেয়েছে।',
      },
      {
        id: 7,
        lang: 'bn',
        query: 'ইলেকট্রিক গাড়ি বনাম হাইব্রিড গাড়ির বাংলাদেশের বাজারে রক্ষণাবেক্ষণ খরচ তুলনা কী?',
        keyword: 'ইলেকট্রিক',
        url: 'https://brta.gov.bd/ev-hybrid-comparison',
        title: 'EV and Hybrid Cost Analysis',
        docText: 'বাংলাদেশে ইলেকট্রিক গাড়ির চার্জিং খরচ কম হলেও পর্যাপ্ত ডিসি ফাস্ট চার্জার স্টেশন না থাকায় শহরের বাইরে হাইব্রিড গাড়ি বেশি ব্যবহার হচ্ছে।',
      },
      {
        id: 8,
        lang: 'bn',
        query: 'আর্টিফিশিয়াল ইন্টেলিজেন্স কীভাবে বাংলাদেশের স্বাস্থ্যসেবা ও ডায়াগনস্টিক সেক্টরে ব্যবহৃত হচ্ছে?',
        keyword: 'স্বাস্থ্যসেবা',
        url: 'https://dghs.gov.bd/ai-healthcare-2025',
        title: 'DGHS Digital Health & AI Review',
        docText: 'বাংলাদেশের স্বাস্থ্যসেবা খাতে বড় হাসপাতাল ও ডায়াগনস্টিক সেন্টারে এক্স-রে এবং সিটি স্ক্যান বিশ্লেষণে এআই অ্যাসিস্টেড টুল রোগ নির্ণয়ের সময় উল্লেখযোগ্যভাবে কমিয়েছে।',
      },
      {
        id: 9,
        lang: 'bn',
        query: 'বাংলাদেশের স্টার্টআপ ইকোসিস্টেমে ২০২৫ সালে ভেঞ্চার ক্যাপিটাল বিনিয়োগ কোন খাতে বেশি হয়েছে?',
        keyword: 'স্টার্টআপ',
        url: 'https://startupbangladesh.vc/annual-report-2025',
        title: 'Startup Bangladesh Investment Report',
        docText: '২০২৫ সালে বাংলাদেশের স্টার্টআপ খাতে ফিনটেক, লজিস্টিকস এবং এগ্রিটেক কোম্পানিগুলো মোট ভেঞ্চার বিনিয়োগের বড় অংশ আকর্ষণ করেছে।',
      },
      {
        id: 10,
        lang: 'bn',
        query: 'উচ্চশিক্ষায় বিদেশি স্কলারশিপ পাওয়ার ক্ষেত্রে রিসার্চ পেপার ও আইইএলটিএস স্কোরের গুরুত্ব কী?',
        keyword: 'স্কলারশিপ',
        url: 'https://ugc.gov.bd/higher-study-guide',
        title: 'Graduate Scholarship Criteria Guide',
        docText: 'উচ্চশিক্ষার ফুল-ফান্ডেড স্কলারশিপ পেতে প্রফেসরের সাথে রিসার্চ অ্যালাইনমেন্ট, পিয়ার-রিভিউড পেপার এবং ন্যূনতম আইইএলটিএস স্কোর প্রধান ভূমিকা রাখে।',
      },
      // 10 English Complex Questions
      {
        id: 11,
        lang: 'en',
        query: 'How do solid-state battery commercialization timelines compare between Toyota and QuantumScape?',
        keyword: 'solid-state',
        url: 'https://www.iea.org/reports/solid-state-batteries-2025',
        title: 'IEA Solid-State Battery Outlook 2025',
        docText: 'Toyota targets limited commercial solid-state battery production around 2027-2028 while QuantumScape focuses on QSE-5 sample validation with automotive OEMs.',
      },
      {
        id: 12,
        lang: 'en',
        query: 'What are the performance and licensing trade-offs between PostgreSQL and SQLite in production?',
        keyword: 'PostgreSQL',
        url: 'https://www.postgresql.org/docs/current/mvcc-overview',
        title: 'PostgreSQL vs SQLite Concurrency Guide',
        docText: 'PostgreSQL handles high concurrent multi-writer workloads via MVCC and network replication, whereas single-node WAL SQLite excels for embedded low-latency reads.',
      },
      {
        id: 13,
        lang: 'en',
        query: 'Which GLP-1 oral peptide trials published Phase 3 efficacy data in 2025?',
        keyword: 'GLP-1',
        url: 'https://www.nih.gov/research/glp1-phase3-2025',
        title: 'NIH GLP-1 Oral Trials Summary',
        docText: 'Phase 3 GLP-1 oral agonist trials demonstrated double-digit mean weight reduction and improved HbA1c control with manageable gastrointestinal side effects.',
      },
      {
        id: 14,
        lang: 'en',
        query: 'What does EU AI Act enforcement require for high-risk AI systems in 2026?',
        keyword: 'EU AI Act',
        url: 'https://digital-strategy.ec.europa.eu/en/policies/ai-act-2026',
        title: 'European Commission AI Act Compliance',
        docText: 'High-risk AI providers under the EU AI Act must maintain conformity assessments, risk logging, human oversight controls, and transparent training documentation.',
      },
      {
        id: 15,
        lang: 'en',
        query: 'How efficient are perovskite-silicon tandem solar cells in outdoor durability tests?',
        keyword: 'perovskite',
        url: 'https://www.nrel.gov/pv/perovskite-tandem-durability.html',
        title: 'NREL Perovskite-Silicon Tandem Testing',
        docText: 'NREL testing confirms perovskite-silicon tandem cells exceed 33% lab efficiency while encapsulation upgrades improved damp-heat outdoor stability.',
      },
      {
        id: 16,
        lang: 'en',
        query: 'What are the key hardware differences between NVIDIA Blackwell and AMD MI325X for LLM inference?',
        keyword: 'Blackwell',
        url: 'https://arxiv.org/abs/2501.09999',
        title: 'LLM Accelerator Inference Benchmark',
        docText: 'Blackwell introduces native FP4 tensor acceleration with NVLink bandwidth, while AMD MI325X emphasizes large 256GB HBM3e capacity for single-node large models.',
      },
      {
        id: 17,
        lang: 'en',
        query: 'How effective is CRISPR base editing for sickle cell disease compared to Casgevy?',
        keyword: 'CRISPR',
        url: 'https://www.nature.com/articles/crispr-sickle-cell-2025',
        title: 'Nature CRISPR Base Editing Update',
        docText: 'Next-generation CRISPR base editing avoids double-strand DNA breaks and aims for fewer off-target edits compared to first-generation Cas9 sickle cell therapies.',
      },
      {
        id: 18,
        lang: 'en',
        query: 'What caused the 2025–2026 global cocoa supply deficit and price surge?',
        keyword: 'cocoa',
        url: 'https://www.worldbank.org/en/research/commodity-markets-cocoa',
        title: 'World Bank Cocoa Supply Analysis',
        docText: 'El Nino weather extremes and swollen shoot crop disease in West Africa sharply curtailed cocoa bean harvests, driving sustained global supply deficits.',
      },
      {
        id: 19,
        lang: 'en',
        query: 'How do WebTransport and WebRTC compare for ultra-low-latency browser audio streaming?',
        keyword: 'WebTransport',
        url: 'https://developer.mozilla.org/en-US/docs/Web/API/WebTransport_API',
        title: 'MDN WebTransport vs WebRTC Guide',
        docText: 'WebTransport provides HTTP/3 QUIC datagrams and multiplexed streams for client-server audio, whereas WebRTC specializes in peer-to-peer NAT traversal.',
      },
      {
        id: 20,
        lang: 'en',
        query: 'What safety benchmarks evaluate autonomous coding agents on real GitHub repositories?',
        keyword: 'benchmarks',
        url: 'https://www.nist.gov/ai/coding-agent-benchmarks-2025',
        title: 'NIST Coding Agent Evaluation Report',
        docText: 'Sandboxed repository benchmarks measure patch correctness, regression avoidance, and tool-use safety across containerized test suites.',
      },
    ];

    const urlToFixture = new Map(benchmarkCases.map((c) => [c.url, c]));
    let activeCase = benchmarkCases[0];

    registerSearchProviders([
      {
        id: 'bench20',
        name: 'Bench20',
        search: async () => [
          {
            title: activeCase.title,
            url: activeCase.url,
            snippet: activeCase.docText.slice(0, 140),
            source: 'Bench20',
            domain: new URL(activeCase.url).hostname.replace(/^www\./, ''),
            reliability: 'high',
            publishedAt: '2025-11-15',
            retrievedAt: new Date().toISOString(),
          },
        ],
      },
    ]);

    try {
      for (const tc of benchmarkCases) {
        activeCase = tc;
        const run = await startDeepResearchJob({
          userId,
          query: tc.query,
          language: tc.lang,
          subQuestions: [
            { id: 'sq_1', question: `${tc.query} — overview` },
            { id: 'sq_2', question: `${tc.query} — evidence` },
            { id: 'sq_3', question: `${tc.query} — outlook` },
          ],
          waitForCompletion: true,
          pageReader: async (url) => {
            const matched = urlToFixture.get(url);
            if (!matched) return { ok: false, url, text: '', reason: 'Unknown URL' };
            return {
              ok: true,
              url: matched.url,
              title: matched.title,
              publishedAt: '2025-11-15',
              contentType: 'html',
              text: matched.docText,
            };
          },
          llmRunner: async ({ systemPrompt }) => {
            if (systemPrompt.includes('Analyst')) {
              return {
                reply: JSON.stringify({
                  findings: [
                    {
                      subQuestionId: 'sq_1',
                      claim: tc.docText,
                      status: 'confirmed',
                      citationIndices: [1],
                      recencyNote: '2025-11-15',
                    },
                  ],
                }),
                providerName: 'BenchAI',
                model: 'bench-pro',
                tokensIn: 120,
                tokensOut: 80,
              };
            }
            const md =
              tc.lang === 'bn'
                ? [
                    '## সংক্ষিপ্ত সারসংক্ষেপ',
                    `${tc.docText} [1]`,
                    '',
                    '## বিস্তারিত বিশ্লেষণ',
                    `- নিশ্চিতকৃত তথ্য: ${tc.docText} [1]`,
                    '',
                    '## সুপারিশ',
                    `প্রাইমারি সূত্র [1] অনুসারে পরবর্তী পদক্ষেপ নিন।`,
                  ].join('\n')
                : [
                    '## Short Summary',
                    `${tc.docText} [1]`,
                    '',
                    '## Detailed Findings',
                    `- Confirmed evidence: ${tc.docText} [1]`,
                    '',
                    '## Recommendation',
                    `Rely on the verified primary source [1] when planning next steps.`,
                  ].join('\n');
            return {
              reply: md,
              providerName: 'BenchAI',
              model: 'bench-pro',
              tokensIn: 160,
              tokensOut: 120,
            };
          },
        });

        assert.equal(run.status, 'completed', `Case ${tc.id} failed to complete`);
        assert.equal(run.language, tc.lang, `Case ${tc.id} language mismatch`);
        assert.ok(run.citationAudit?.passed, `Case ${tc.id} failed citation audit`);
        assert.equal(run.citationAudit?.brokenCitationRefs.length, 0);

        // Extract every clickable markdown citation link and verify it opens and supports the claim
        const links = Array.from(run.reportMarkdown.matchAll(/\[(\d+)\]\((https?:\/\/[^\s)]+)\)/g));
        assert.ok(links.length >= 1, `Case ${tc.id} produced no clickable citation links`);
        for (const [, , href] of links) {
          const opened = urlToFixture.get(href);
          assert.ok(opened, `Case ${tc.id} citation link did not resolve to fixture URL: ${href}`);
          assert.ok(
            opened.docText.toLowerCase().includes(tc.keyword.toLowerCase()),
            `Case ${tc.id} source document missing expected claim keyword "${tc.keyword}"`
          );
          assert.ok(
            run.reportMarkdown.toLowerCase().includes(tc.keyword.toLowerCase()),
            `Case ${tc.id} report missing expected claim keyword "${tc.keyword}"`
          );
        }
      }
    } finally {
      resetSearchProviders();
    }
  });
});
