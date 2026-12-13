process.env.BERU_DB_PATH = ':memory:';
process.env.MASTER_KEY = 'beru-test-master-key-minimum-32-bytes!!';

import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { createApp } from '../server.ts';
import { googleDriveConnector } from '../server/connectors/google-drive.ts';
import { googleSheetsConnector } from '../server/connectors/google-sheets.ts';
import { httpWebhookConnector } from '../server/connectors/http-webhook.ts';
import { messagingConnector } from '../server/connectors/messaging.ts';
import { getConnector, listConnectorDescriptors, registerConnector } from '../server/connectors/registry.ts';
import {
  deleteConnectorConnection,
  getValidConnectorCredentials,
  saveConnectorConnection,
} from '../server/connectors/token-vault.ts';
import { getPathValue, resolveTemplateValue, type AppConnector } from '../server/connectors/types.ts';
import { closeDb, getDb } from '../server/db.ts';
import {
  approveWorkflowRun,
  buildOrderAssistantWorkflowTemplate,
  enqueueWorkflowRun,
  EnqueueError,
  generateWorkflowWebhookSecret,
  normalizeWorkflowDefinition,
  processDueWorkflowJobs,
  processWorkflowRun,
  rejectWorkflowRun,
} from '../server/workflow-engine.ts';

let server: http.Server;
let baseUrl = '';
let userAToken = '';
let userAId = '';
let userBToken = '';

async function apiJson(
  path: string,
  opts: { method?: string; token?: string; body?: unknown; headers?: Record<string, string> } = {}
): Promise<{ status: number; data: Record<string, any> }> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(opts.headers || {}),
  };
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  const res = await fetch(`${baseUrl}${path}`, {
    method: opts.method || 'GET',
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, any>;
  return { status: res.status, data };
}

function makeMockResponse(status: number, body: unknown): Response {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return new Response(text, {
    status,
    headers: { 'Content-Type': typeof body === 'string' ? 'text/plain' : 'application/json' },
  });
}

before(async () => {
  getDb();
  const app = createApp();
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Failed to bind workflow test server');
  baseUrl = `http://127.0.0.1:${addr.port}`;

  const regA = await apiJson('/api/auth/register', {
    method: 'POST',
    body: { email: 'wf-alice@example.com', password: 'strong-password-wf-1', name: 'Workflow Alice' },
  });
  assert.equal(regA.status, 201);
  userAToken = regA.data.token;
  userAId = regA.data.user.id;

  const regB = await apiJson('/api/auth/register', {
    method: 'POST',
    body: { email: 'wf-bob@example.com', password: 'strong-password-wf-2', name: 'Workflow Bob' },
  });
  assert.equal(regB.status, 201);
  userBToken = regB.data.token;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  closeDb();
});

describe('Connector registry, template resolver, and AES-256-GCM OAuth token vault', () => {
  it('resolves template paths safely without prototype pollution', () => {
    const scope = {
      trigger: {
        from: '+8801711223344',
        text: 'Order 2 Cotton Panjabi',
        items: [{ sku: 'CP-01', price: 1250 }],
      },
      steps: {
        agent: { reply: 'Confirmed for 2500 BDT' },
      },
    };

    const resolved = resolveTemplateValue(
      {
        to: '{{trigger.from}}',
        msg: 'Reply: {{steps.agent.reply}} (SKU {{trigger.items[0].sku}})',
        safeProto: '{{trigger.__proto__}}',
        badCtor: '{{steps.constructor}}',
      },
      scope
    ) as Record<string, unknown>;

    assert.equal(resolved.to, '+8801711223344');
    assert.equal(resolved.msg, 'Reply: Confirmed for 2500 BDT (SKU CP-01)');
    assert.equal(resolved.safeProto, '');
    assert.equal(resolved.badCtor, '');
    assert.equal(getPathValue(scope, 'trigger.items.0.price'), 1250);
  });

  it('encrypts credentials at rest and auto-refreshes expiring OAuth2 tokens', async () => {
    const expiredAt = new Date(Date.now() - 30_000).toISOString();
    const saved = saveConnectorConnection(userAId, {
      connectorId: 'google_workspace',
      authType: 'google_oauth',
      accountLabel: 'Alice Workspace',
      accountEmail: 'alice@gmail.com',
      scopes: ['https://www.googleapis.com/auth/spreadsheets'],
      expiresAt: expiredAt,
      credentials: {
        accessToken: 'ya29.old-expired-token',
        refreshToken: '1//refresh-secret-abc',
        tokenUrl: 'https://oauth2.googleapis.com/token',
        clientId: 'client-id-123',
        clientSecret: 'client-secret-456',
        expiresAt: expiredAt,
      },
    });
    assert.equal(saved.status, 'connected');
    assert.equal(saved.has_credentials, true);
    assert.equal(saved.has_refresh_token, true);

    const rawRow = getDb()
      .prepare('SELECT encrypted_credentials FROM connector_connections WHERE user_id = ? AND connector_id = ?')
      .get(userAId, 'google_workspace') as { encrypted_credentials: string };
    assert.ok(rawRow.encrypted_credentials.startsWith('v1:'));
    assert.equal(rawRow.encrypted_credentials.includes('ya29.old-expired-token'), false);
    assert.equal(rawRow.encrypted_credentials.includes('1//refresh-secret-abc'), false);

    let refreshedCalled = false;
    const creds = await getValidConnectorCredentials(userAId, 'google_sheets', {
      fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
        if (String(url) === 'https://oauth2.googleapis.com/token') {
          refreshedCalled = true;
          assert.equal(init?.method, 'POST');
          assert.ok(String(init?.body || '').includes('grant_type=refresh_token'));
          return makeMockResponse(200, {
            access_token: 'ya29.fresh-refreshed-token',
            expires_in: 3600,
          });
        }
        throw new Error(`Unexpected URL: ${String(url)}`);
      }) as typeof fetch,
    });

    assert.equal(refreshedCalled, true);
    assert.equal(creds.accessToken, 'ya29.fresh-refreshed-token');
    assert.equal(deleteConnectorConnection(userAId, 'google_workspace'), true);
  });

  it('allows registering a new app connector without modifying the workflow engine', () => {
    const notionLikeConnector: AppConnector = {
      id: 'custom_crm',
      name: { en: 'Custom CRM', bn: 'কাস্টম সিআরএম' },
      description: { en: 'Pluggable CRM app', bn: 'প্লাগেবল সিআরএম' },
      authType: 'api_key',
      credentialFields: [],
      triggers: [],
      actions: [
        {
          id: 'create_lead',
          label: { en: 'Create Lead', bn: 'লিড তৈরি করুন' },
          description: { en: 'Create lead', bn: 'লিড তৈরি করুন' },
          inputFields: [{ key: 'name', label: { en: 'Name', bn: 'নাম' }, type: 'string', required: true }],
          outputFields: ['id'],
        },
      ],
      async executeAction(_actionId, params) {
        return { ok: true, data: { id: 'lead_42', name: params.name }, summary: 'Lead created' };
      },
    };
    registerConnector(notionLikeConnector);
    assert.ok(getConnector('custom_crm'));
    assert.ok(listConnectorDescriptors().some((d) => d.id === 'custom_crm'));
  });
});

describe('Connector unit tests (Google Sheets, Google Drive, Messaging, Core HTTP)', () => {
  it('google_sheets supports list_spreadsheets, read_range, append_row, update_row, and new_row polling', async () => {
    const calls: Array<{ method: string; url: string; body?: string }> = [];
    let sheetValues: unknown[][] = [
      ['SKU', 'Name', 'Price', 'Stock'],
      ['CP-01', 'Cotton Panjabi', '1250', '10'],
      ['LK-02', 'Linen Kurta', '1400', '5'],
    ];

    const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method || 'GET').toUpperCase();
      calls.push({ method, url, body: init?.body ? String(init.body) : undefined });

      if (url.includes('drive/v3/files')) {
        return makeMockResponse(200, {
          files: [{ id: 'sheet-cat-1', name: 'Shop Catalog' }],
        });
      }
      if (url.includes('fields=properties.title,sheets.properties.title')) {
        return makeMockResponse(200, {
          properties: { title: 'Shop Catalog' },
          sheets: [{ properties: { title: 'Catalog' } }],
        });
      }
      if (url.includes(':append')) {
        sheetValues.push(['CP-01', 'Cotton Panjabi', '1250', '8']);
        return makeMockResponse(200, {
          spreadsheetId: 'sheet-cat-1',
          updates: { updatedRange: 'Catalog!A4:D4', updatedRows: 1, updatedCells: 4 },
        });
      }
      if (method === 'PUT' && url.includes('/values/')) {
        return makeMockResponse(200, {
          spreadsheetId: 'sheet-cat-1',
          updatedRange: 'Catalog!D2:D2',
          updatedRows: 1,
          updatedCells: 1,
        });
      }
      if (url.includes('/values/')) {
        return makeMockResponse(200, { range: 'Catalog!A1:D10', values: sheetValues });
      }
      return makeMockResponse(404, { error: 'Not mocked' });
    }) as typeof fetch;

    const ctx = {
      userId: userAId,
      workflowId: 'wf_test',
      runId: 'run_test',
      language: 'en' as const,
      credentials: { accessToken: 'ya29.test-sheets' },
      fetchImpl: mockFetch,
    };

    const listed = await googleSheetsConnector.executeAction('list_spreadsheets', { query: 'Catalog' }, ctx);
    assert.equal(listed.data.count, 1);

    const read = await googleSheetsConnector.executeAction('read_range', { spreadsheetId: 'sheet-cat-1', range: 'A1:D10' }, ctx);
    assert.equal(read.data.range, 'Catalog!A1:D10');
    assert.equal(read.data.rowCount, 2);
    assert.deepEqual((read.data.rows as Array<Record<string, string>>)[0], {
      SKU: 'CP-01',
      Name: 'Cotton Panjabi',
      Price: '1250',
      Stock: '10',
    });

    const appended = await googleSheetsConnector.executeAction(
      'append_row',
      { spreadsheetId: 'sheet-cat-1', range: 'Catalog!A:D', values: ['CP-01', 'Cotton Panjabi', '1250', '8'] },
      ctx
    );
    assert.equal(appended.data.updatedRows, 1);

    const updated = await googleSheetsConnector.executeAction(
      'update_row',
      { spreadsheetId: 'sheet-cat-1', range: 'Catalog!D2:D2', values: [['8']] },
      ctx
    );
    assert.equal(updated.data.updatedCells, 1);

    // Trigger polling initializes cursor cleanly then emits new row
    sheetValues = [
      ['SKU', 'Name', 'Price', 'Stock'],
      ['CP-01', 'Cotton Panjabi', '1250', '10'],
    ];
    const poll1 = await googleSheetsConnector.checkTrigger!('new_row', { spreadsheetId: 'sheet-cat-1' }, '', ctx);
    assert.equal(poll1.events.length, 0);
    assert.equal(poll1.nextCursor, '1');

    sheetValues.push(['LK-02', 'Linen Kurta', '1400', '5']);
    const poll2 = await googleSheetsConnector.checkTrigger!(
      'new_row',
      { spreadsheetId: 'sheet-cat-1' },
      poll1.nextCursor,
      ctx
    );
    assert.equal(poll2.events.length, 1);
    assert.equal((poll2.events[0].payload as any).row.Name, 'Linen Kurta');
    assert.equal(poll2.nextCursor, '2');
  });

  it('google_drive supports list_files, read_file (with Doc export), create_file, upload_file, and new_file trigger', async () => {
    let driveFiles = [{ id: 'f_doc_1', name: 'Catalog Policy', mimeType: 'application/vnd.google-apps.document', createdTime: '2026-12-10T00:00:00Z' }];
    let sawUploadMultipart = false;

    const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method || 'GET').toUpperCase();

      if (url.includes('upload/drive/v3/files') && method === 'POST') {
        const bodyText = String(init?.body || '');
        sawUploadMultipart = bodyText.includes('order-summary.txt') && bodyText.includes('Order #101');
        return makeMockResponse(200, { id: 'f_up_1', name: 'order-summary.txt', mimeType: 'text/plain', size: '10' });
      }
      if (url.includes('drive/v3/files?') && method === 'POST') {
        return makeMockResponse(200, { id: 'f_new_1', name: 'Orders', mimeType: 'application/vnd.google-apps.folder' });
      }
      if (url.includes('/export?mimeType=text/plain')) {
        return makeMockResponse(200, 'Store returns allowed within 7 days.');
      }
      if (url.includes('/files/f_doc_1?fields=')) {
        return makeMockResponse(200, driveFiles[0]);
      }
      if (url.includes('drive/v3/files?q=')) {
        return makeMockResponse(200, { files: driveFiles });
      }
      return makeMockResponse(404, { error: 'Not mocked' });
    }) as typeof fetch;

    const ctx = {
      userId: userAId,
      workflowId: 'wf_test',
      runId: 'run_test',
      language: 'en' as const,
      credentials: { accessToken: 'ya29.test-drive' },
      fetchImpl: mockFetch,
    };

    const listed = await googleDriveConnector.executeAction('list_files', { limit: 10 }, ctx);
    assert.equal(listed.data.count, 1);

    const read = await googleDriveConnector.executeAction('read_file', { fileId: 'f_doc_1' }, ctx);
    assert.equal(read.data.content, 'Store returns allowed within 7 days.');

    const created = await googleDriveConnector.executeAction(
      'create_file',
      { name: 'Orders', mimeType: 'application/vnd.google-apps.folder' },
      ctx
    );
    assert.equal(created.data.id, 'f_new_1');

    const uploaded = await googleDriveConnector.executeAction(
      'upload_file',
      { name: 'order-summary.txt', mimeType: 'text/plain', content: 'Order #101 confirmed' },
      ctx
    );
    assert.equal(uploaded.data.id, 'f_up_1');
    assert.equal(sawUploadMultipart, true);

    const p1 = await googleDriveConnector.checkTrigger!('new_file', {}, '', ctx);
    assert.equal(p1.events.length, 0);
    driveFiles = [
      { id: 'f_csv_2', name: 'StockUpdate.csv', mimeType: 'text/csv', createdTime: '2026-12-10T01:00:00Z' },
      ...driveFiles,
    ];
    const p2 = await googleDriveConnector.checkTrigger!('new_file', {}, p1.nextCursor, ctx);
    assert.equal(p2.events.length, 1);
    assert.equal((p2.events[0].payload as any).name, 'StockUpdate.csv');
  });

  it('messaging connector sends across Gmail API, Telegram, WhatsApp Cloud, webhooks, outbox, and send_file', async () => {
    const sentUrls: string[] = [];
    const mockFetch = (async (input: string | URL | Request) => {
      const url = String(input);
      sentUrls.push(url);
      if (url.includes('gmail.googleapis.com')) return makeMockResponse(200, { id: 'gmail_msg_1' });
      if (url.includes('api.telegram.org')) return makeMockResponse(200, { result: { message_id: 99 } });
      if (url.includes('graph.facebook.com')) return makeMockResponse(200, { messages: [{ id: 'wamid.123' }] });
      if (url.includes('hooks.example.com')) return makeMockResponse(200, { accepted: true });
      return makeMockResponse(404, { error: 'Unknown' });
    }) as typeof fetch;

    const gmailRes = await messagingConnector.executeAction(
      'send_message',
      { channel: 'email', to: 'buyer@example.com', subject: 'Order Update', text: 'Your order is confirmed!' },
      {
        userId: userAId,
        workflowId: 'wf1',
        runId: 'run1',
        language: 'en',
        credentials: { accessToken: 'ya29.gmail' },
        fetchImpl: mockFetch,
      }
    );
    assert.equal(gmailRes.data.mode, 'gmail_api');
    assert.equal(gmailRes.data.messageId, 'gmail_msg_1');

    const tgRes = await messagingConnector.executeAction(
      'send_message',
      { channel: 'telegram', to: '123456', text: 'Confirmed!' },
      {
        userId: userAId,
        workflowId: 'wf1',
        runId: 'run2',
        language: 'en',
        credentials: { botToken: '123:ABC' },
        fetchImpl: mockFetch,
      }
    );
    assert.equal(tgRes.data.mode, 'telegram_bot');

    const waRes = await messagingConnector.executeAction(
      'send_message',
      { channel: 'whatsapp', to: '+8801711223344', text: 'Order confirmed via WhatsApp' },
      {
        userId: userAId,
        workflowId: 'wf1',
        runId: 'run3',
        language: 'en',
        credentials: { phoneNumberId: '998877', accessToken: 'wa-token' },
        fetchImpl: mockFetch,
      }
    );
    assert.equal(waRes.data.mode, 'whatsapp_cloud');

    const fileRes = await messagingConnector.executeAction(
      'send_file',
      { channel: 'telegram', to: '123456', fileUrl: 'https://cdn.example.com/invoice.png', caption: 'Receipt' },
      {
        userId: userAId,
        workflowId: 'wf1',
        runId: 'run4',
        language: 'en',
        credentials: { botToken: '123:ABC' },
        fetchImpl: mockFetch,
      }
    );
    assert.equal(fileRes.data.mode, 'telegram_sendPhoto');

    const outboxRes = await messagingConnector.executeAction(
      'send_message',
      { channel: 'whatsapp', to: '+8801711223344', text: 'Outbox fallback message' },
      {
        userId: userAId,
        workflowId: 'wf1',
        runId: 'run5',
        language: 'en',
        credentials: {},
        fetchImpl: mockFetch,
      }
    );
    assert.equal(outboxRes.data.mode, 'workspace_outbox');
    assert.ok(sentUrls.some((u) => u.includes('sendPhoto')));
  });

  it('core httpWebhookConnector executes safe HTTPS requests and blocks SSRF internal targets', async () => {
    const ctx = {
      userId: userAId,
      workflowId: 'wf_core',
      runId: 'run_core',
      language: 'en' as const,
      credentials: {},
      fetchImpl: (async () => makeMockResponse(201, { orderId: 'ORD-77' })) as typeof fetch,
    };

    const okRes = await httpWebhookConnector.executeAction(
      'http_request',
      { method: 'POST', url: 'https://api.example.com/orders', body: { item: 'Scarf' } },
      ctx
    );
    assert.equal(okRes.data.status, 201);
    assert.equal((okRes.data.json as any).orderId, 'ORD-77');

    await assert.rejects(() =>
      httpWebhookConnector.executeAction(
        'http_request',
        { method: 'GET', url: 'http://169.254.169.254/latest/meta-data/' },
        ctx
      )
    );
  });
});

describe('Workflow Engine execution, Shop Order Assistant e2e, safety gates & reliability', () => {
  function insertWorkflowForTest(name: string, def: ReturnType<typeof normalizeWorkflowDefinition>, lang: 'en' | 'bn' = 'en'): string {
    const id = `wfl_test_${Date.now()}_${Math.random().toString(16).slice(2, 7)}`;
    const now = new Date().toISOString();
    getDb()
      .prepare(
        `INSERT INTO workflows (
           id, user_id, name, description, language, enabled, definition_json, webhook_secret,
           trigger_cursor, next_run_at, created_at, updated_at
         ) VALUES (?, ?, ?, '', ?, 1, ?, ?, '', '', ?, ?)`
      )
      .run(id, userAId, name, lang, JSON.stringify(def), generateWorkflowWebhookSecret(), now, now);
    return id;
  }

  it('runs Shop Order Assistant end-to-end: message -> Google Sheet catalog lookup -> save order row -> reply', async () => {
    const tpl = buildOrderAssistantWorkflowTemplate({
      catalogSheetId: 'cat-sheet-1',
      ordersSheetId: 'ord-sheet-1',
      language: 'en',
    });
    const wfId = insertWorkflowForTest(tpl.name, tpl.definition, 'en');

    const appendedOrders: unknown[][] = [];
    const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('cat-sheet-1/values/')) {
        return makeMockResponse(200, {
          range: 'Catalog!A1:F3',
          values: [
            ['SKU', 'Item', 'Price', 'Stock'],
            ['CP-01', 'Cotton Panjabi', '1250', '10'],
            ['MK-09', 'Muslin Kurta', '2100', '0'],
          ],
        });
      }
      if (url.includes('ord-sheet-1') && url.includes(':append')) {
        const parsedBody = JSON.parse(String(init?.body || '{}')) as { values: unknown[][] };
        appendedOrders.push(...parsedBody.values);
        return makeMockResponse(200, {
          spreadsheetId: 'ord-sheet-1',
          updates: { updatedRange: 'Orders!A2:H2', updatedRows: 1, updatedCells: 8 },
        });
      }
      return makeMockResponse(404, { error: 'Unexpected Google API URL' });
    }) as typeof fetch;

    const { run } = enqueueWorkflowRun(userAId, wfId, {
      triggerType: 'manual',
      payload: tpl.definition.trigger.samplePayload,
    });

    let turn = 0;
    const processed = await processWorkflowRun(run.id, {
      fetchImpl: mockFetch,
      runtimeGoogleAccessToken: 'ya29.runtime-google-token',
      customAgentTurn: async ({ messages }) => {
        turn++;
        if (turn === 1) {
          return {
            functionCalls: [
              { id: 'c1', name: 'google_sheets__read_range', args: { spreadsheetId: 'cat-sheet-1', range: 'Catalog!A1:F200' } },
            ],
          };
        }
        if (turn === 2) {
          const catalogMsg = messages.find((m) => m.toolName === 'google_sheets__read_range');
          assert.ok(catalogMsg);
          return {
            functionCalls: [
              {
                id: 'c2',
                name: 'google_sheets__append_row',
                args: {
                  spreadsheetId: 'ord-sheet-1',
                  range: 'Orders!A:H',
                  values: [['2026-12-10', 'Amina Rahman', 'whatsapp', 'Cotton Panjabi', '2', '1250', '2500', 'Confirmed']],
                },
              },
            ],
          };
        }
        return {
          text: 'Your order for 2 Cotton Panjabi at 1,250 BDT each (Total: 2,500 BDT) is confirmed and saved!',
        };
      },
    });

    assert.equal(processed.run.status, 'completed');
    assert.equal(appendedOrders.length, 1);
    assert.deepEqual(appendedOrders[0], [
      '2026-12-10',
      'Amina Rahman',
      'whatsapp',
      'Cotton Panjabi',
      '2',
      '1250',
      '2500',
      'Confirmed',
    ]);
    assert.equal(processed.steps.length, 3); // trigger, agent, reply action
    assert.equal(processed.steps[0].step_type, 'trigger');
    assert.equal(processed.steps[1].step_type, 'agent');
    assert.equal(processed.steps[1].status, 'completed');
    assert.equal(processed.steps[2].step_type, 'action');
    assert.equal(processed.steps[2].status, 'completed');
    const replyOut = JSON.parse(processed.steps[2].output_json);
    assert.equal(replyOut.to, '+8801711223344');
    assert.ok(String(replyOut.text).includes('Total: 2,500 BDT'));
  });

  it('hands off to human when item is missing from catalog and blocks unauthorized agent tool calls', async () => {
    const tpl = buildOrderAssistantWorkflowTemplate({
      catalogSheetId: 'cat-sheet-2',
      ordersSheetId: 'ord-sheet-2',
      language: 'bn',
    });
    const wfId = insertWorkflowForTest(tpl.name, tpl.definition, 'bn');

    const mockFetch = (async (input: string | URL | Request) => {
      if (String(input).includes('cat-sheet-2/values/')) {
        return makeMockResponse(200, {
          range: 'Catalog!A1:D2',
          values: [
            ['SKU', 'Item', 'Price', 'Stock'],
            ['CP-01', 'Cotton Panjabi', '1250', '10'],
          ],
        });
      }
      return makeMockResponse(404, {});
    }) as typeof fetch;

    const { run } = enqueueWorkflowRun(userAId, wfId, {
      triggerType: 'manual',
      payload: {
        channel: 'whatsapp',
        from: '+8801811000000',
        subject: 'Unknown item',
        text: 'Do you sell Silk Sherwani?',
      },
    });

    let turn = 0;
    const processed = await processWorkflowRun(run.id, {
      fetchImpl: mockFetch,
      runtimeGoogleAccessToken: 'ya29.test',
      customAgentTurn: async () => {
        turn++;
        if (turn === 1) {
          // Agent tries an unauthorized destructive tool + a valid catalog lookup
          return {
            functionCalls: [
              { id: 'c_bad', name: 'core__delete_data', args: { url: 'https://example.com/item' } },
              { id: 'c_ok', name: 'google_sheets__read_range', args: { spreadsheetId: 'cat-sheet-2', range: 'Catalog!A1:F200' } },
            ],
          };
        }
        return {
          functionCalls: [
            {
              id: 'c_handoff',
              name: 'handoff_to_human',
              args: {
                reason: 'Silk Sherwani is not listed in the catalog Google Sheet.',
                customerMessage: 'দুঃখিত, এই পণ্যটি ক্যাটালগে পাওয়া যায়নি। আমাদের প্রতিনিধি শীঘ্রই আপনাকে সাহায্য করবেন।',
              },
            },
          ],
        };
      },
    });

    assert.equal(processed.run.status, 'completed');
    const agentStep = processed.steps.find((s) => s.step_type === 'agent');
    assert.ok(agentStep);
    assert.equal(agentStep.status, 'handoff');
    const agentOut = JSON.parse(agentStep.output_json);
    assert.equal(agentOut.handoffRequired, true);
    assert.deepEqual(agentOut.blockedTools, ['core__delete_data']);

    // Notification created for human handoff
    const notifs = getDb()
      .prepare('SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 5')
      .all(userAId) as Array<{ category: string; title: string }>;
    assert.ok(notifs.some((n) => n.title.includes('Human handoff needed')));
  });

  it('pauses risky actions for human approval, handles reject, and resumes on approve', async () => {
    const def = normalizeWorkflowDefinition({
      trigger: {
        connectorId: 'core',
        triggerId: 'manual',
        samplePayload: { customer: 'Rahim', refundUrl: 'https://payments.example.com/refund', amount: '500 BDT' },
      },
      actions: [
        {
          id: 'step_refund',
          name: 'Refund Customer',
          connectorId: 'core',
          actionId: 'send_payment',
          inputTemplate: {
            recipient: '{{trigger.customer}}',
            amount: '{{trigger.amount}}',
            url: '{{trigger.refundUrl}}',
          },
        },
        {
          id: 'step_notify',
          name: 'Send Confirmation',
          connectorId: 'messaging',
          actionId: 'send_message',
          inputTemplate: {
            channel: 'email',
            to: 'rahim@example.com',
            text: 'Refund submitted for {{steps.step_refund.amount}}',
          },
        },
      ],
      reliability: { maxRetries: 1, retryBackoffMs: 20, stepTimeoutMs: 5000, rateLimitRpm: 30, dedupeWindowSec: 0, notifyOnFailure: true },
    });
    const wfId = insertWorkflowForTest('Refund Approval Flow', def);

    // 1) Pause and Reject flow
    const first = enqueueWorkflowRun(userAId, wfId, { triggerType: 'manual' });
    const paused1 = await processWorkflowRun(first.run.id);
    assert.equal(paused1.run.status, 'waiting_approval');
    const rejected = rejectWorkflowRun(userAId, first.run.id, 'Incorrect refund amount');
    assert.equal(rejected.status, 'cancelled');

    // 2) Pause and Approve -> Resumes at exact step and completes downstream step
    const second = enqueueWorkflowRun(userAId, wfId, { triggerType: 'manual' });
    const paused2 = await processWorkflowRun(second.run.id);
    assert.equal(paused2.run.status, 'waiting_approval');
    assert.equal(paused2.run.resume_step_index, 1);

    let paymentPosted = false;
    const resumed = await approveWorkflowRun(userAId, second.run.id, {
      fetchImpl: (async (url: string | URL | Request) => {
        if (String(url) === 'https://payments.example.com/refund') {
          paymentPosted = true;
          return makeMockResponse(200, { ok: true });
        }
        return makeMockResponse(404, {});
      }) as typeof fetch,
    });
    assert.equal(paymentPosted, true);
    assert.equal(resumed.run.status, 'completed');
    const notifyLog = resumed.steps.find((s) => s.step_id === 'step_notify');
    assert.ok(notifyLog);
    assert.ok(notifyLog.output_json.includes('Refund submitted for 500 BDT'));
  });

  it('retries failed steps with exponential backoff, handles timeouts, and notifies user on permanent failure', async () => {
    const def = normalizeWorkflowDefinition({
      trigger: { connectorId: 'core', triggerId: 'manual', samplePayload: { url: 'https://flaky.example.com/hook' } },
      actions: [
        {
          id: 'step_http',
          name: 'Call External Webhook',
          connectorId: 'core',
          actionId: 'http_request',
          inputTemplate: { method: 'POST', url: '{{trigger.url}}', body: { hello: 'world' } },
          timeoutMs: 1000,
        },
      ],
      reliability: { maxRetries: 1, retryBackoffMs: 25, stepTimeoutMs: 1000, rateLimitRpm: 30, dedupeWindowSec: 0, notifyOnFailure: true },
    });
    const wfId = insertWorkflowForTest('Flaky Webhook Retry', def);
    const { run } = enqueueWorkflowRun(userAId, wfId, { triggerType: 'manual' });

    // Attempt 1 fails -> schedules retry
    const attempt1 = await processWorkflowRun(run.id, {
      fetchImpl: (async () => makeMockResponse(503, 'Service unavailable')) as typeof fetch,
    });
    assert.equal(attempt1.retryScheduled, true);
    assert.equal(attempt1.run.status, 'retrying');

    // Attempt 2 fails permanently -> status failed + notification emitted
    const attempt2 = await processWorkflowRun(run.id, {
      fetchImpl: (async () => makeMockResponse(503, 'Still unavailable')) as typeof fetch,
    });
    assert.equal(attempt2.retryScheduled, false);
    assert.equal(attempt2.run.status, 'failed');

    const failNotifs = getDb()
      .prepare('SELECT title FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 5')
      .all(userAId) as Array<{ title: string }>;
    assert.ok(failNotifs.some((n) => n.title.includes('Workflow failed: Flaky Webhook Retry')));

    // Timeout enforcement check
    const timeoutDef = normalizeWorkflowDefinition({
      trigger: { connectorId: 'core', triggerId: 'manual', samplePayload: {} },
      actions: [
        {
          id: 'step_slow',
          name: 'Slow Step',
          connectorId: 'core',
          actionId: 'http_request',
          inputTemplate: { method: 'GET', url: 'https://slow.example.com/wait' },
          timeoutMs: 1000,
        },
      ],
      reliability: { maxRetries: 0, retryBackoffMs: 20, stepTimeoutMs: 200, rateLimitRpm: 30, dedupeWindowSec: 0, notifyOnFailure: true },
    });
    const wfTimeoutId = insertWorkflowForTest('Timeout Test', timeoutDef);
    const tRun = enqueueWorkflowRun(userAId, wfTimeoutId, { triggerType: 'manual' });
    // Override timeoutMs to 50ms for fast unit test
    getDb()
      .prepare('UPDATE workflows SET definition_json = ? WHERE id = ?')
      .run(
        JSON.stringify({
          ...timeoutDef,
          actions: [{ ...timeoutDef.actions[0], timeoutMs: 50 }],
        }),
        wfTimeoutId
      );
    const timedOut = await processWorkflowRun(tRun.run.id, {
      fetchImpl: (async () => new Promise<Response>(() => {})) as typeof fetch,
    });
    assert.equal(timedOut.run.status, 'failed');
    assert.match(timedOut.run.error, /timed out/i);
  });

  it('enforces deduplication, rate limits, and processes queued background jobs', async () => {
    const def = normalizeWorkflowDefinition({
      trigger: { connectorId: 'core', triggerId: 'webhook_event', samplePayload: {} },
      actions: [
        {
          id: 'step_msg',
          name: 'Outbox Log',
          connectorId: 'messaging',
          actionId: 'send_message',
          inputTemplate: { channel: 'webhook', to: 'ops@example.com', text: 'Event {{trigger.eventId}}' },
        },
      ],
      reliability: { maxRetries: 0, retryBackoffMs: 20, stepTimeoutMs: 2000, rateLimitRpm: 2, dedupeWindowSec: 120, notifyOnFailure: false },
    });
    const wfId = insertWorkflowForTest('Dedupe & Rate Limit Flow', def);

    const e1 = enqueueWorkflowRun(userAId, wfId, {
      triggerType: 'webhook',
      payload: { eventId: 'evt_dup_1' },
    });
    assert.equal(e1.deduplicated, false);

    // Duplicate event within dedupeWindowSec returns existing run without creating new row
    const e1Dup = enqueueWorkflowRun(userAId, wfId, {
      triggerType: 'webhook',
      payload: { eventId: 'evt_dup_1' },
    });
    assert.equal(e1Dup.deduplicated, true);
    assert.equal(e1Dup.run.id, e1.run.id);

    // Distinct second event succeeds (2nd run in 60s)
    const e2 = enqueueWorkflowRun(userAId, wfId, {
      triggerType: 'webhook',
      payload: { eventId: 'evt_unique_2' },
    });
    assert.equal(e2.deduplicated, false);

    // 3rd run in same minute hits rateLimitRpm = 2
    assert.throws(
      () => enqueueWorkflowRun(userAId, wfId, { triggerType: 'webhook', payload: { eventId: 'evt_over_3' } }),
      (err: unknown) => err instanceof EnqueueError && err.statusCode === 429
    );

    // Background job worker drains queued jobs cleanly
    const processedCount = await processDueWorkflowJobs(10);
    assert.ok(processedCount >= 2);
  });
});

describe('Workflow HTTP REST routes, webhook trigger, export/import & user isolation', () => {
  it('supports connector CRUD, workflow CRUD/export/import, webhook trigger, approvals & strict isolation', async () => {
    const connList = await apiJson('/api/connectors', { token: userAToken });
    assert.equal(connList.status, 200);
    assert.ok((connList.data.connectors as Array<any>).some((c) => c.id === 'google_sheets'));
    assert.ok((connList.data.connectors as Array<any>).some((c) => c.id === 'google_drive'));
    assert.ok((connList.data.connectors as Array<any>).some((c) => c.id === 'messaging'));
    assert.ok((connList.data.connectors as Array<any>).some((c) => c.id === 'core'));

    const tplRes = await apiJson('/api/workflows/template/order-assistant?lang=bn', { token: userAToken });
    assert.equal(tplRes.status, 200);
    assert.equal(tplRes.data.template.language, 'bn');

    // Connect messaging outbox credentials
    const connectMsg = await apiJson('/api/connectors/messaging/connect', {
      method: 'POST',
      token: userAToken,
      body: {
        accountLabel: 'Shop Relay',
        credentials: { webhookUrl: 'https://169.254.169.254/bad' },
      },
    });
    assert.equal(connectMsg.status, 400); // SSRF blocked on connector webhookUrl

    const createdWf = await apiJson('/api/workflows', {
      method: 'POST',
      token: userAToken,
      body: {
        name: 'API Webhook Order Relay',
        language: 'en',
        definition: {
          trigger: { connectorId: 'core', triggerId: 'webhook_event', config: {} },
          actions: [
            {
              id: 'step_reply',
              name: 'Send Confirmation',
              connectorId: 'messaging',
              actionId: 'send_message',
              inputTemplate: {
                channel: 'whatsapp',
                to: '{{trigger.from}}',
                text: 'Received order: {{trigger.item}}',
              },
            },
          ],
          reliability: { maxRetries: 1, retryBackoffMs: 100, stepTimeoutMs: 5000, rateLimitRpm: 10, dedupeWindowSec: 60, notifyOnFailure: true },
        },
      },
    });
    assert.equal(createdWf.status, 201);
    const wf = createdWf.data.workflow;
    assert.ok(wf.webhook_secret.startsWith('wfsec_'));

    // JSON Export + Import round-trip
    const exported = await apiJson(`/api/workflows/${wf.id}/export`, { token: userAToken });
    assert.equal(exported.status, 200);
    const imported = await apiJson('/api/workflows/import', {
      method: 'POST',
      token: userAToken,
      body: { workflow: exported.data.workflow },
    });
    assert.equal(imported.status, 201);
    assert.notEqual(imported.data.workflow.id, wf.id);

    // Public webhook security: missing / invalid token rejected, valid token executes + deduplicates
    const unauthHook = await apiJson(`/api/webhooks/workflows/${wf.id}`, {
      method: 'POST',
      body: { from: '+8801711000001', item: 'Canvas Bag' },
    });
    assert.equal(unauthHook.status, 401);

    const badHook = await apiJson(`/api/webhooks/workflows/${wf.id}`, {
      method: 'POST',
      headers: { 'X-Webhook-Secret': 'wrong-secret' },
      body: { from: '+8801711000001', item: 'Canvas Bag' },
    });
    assert.equal(badHook.status, 403);

    const okHook = await apiJson(`/api/webhooks/workflows/${wf.id}`, {
      method: 'POST',
      headers: { 'X-Webhook-Secret': wf.webhook_secret, 'X-Idempotency-Key': 'hook-order-101' },
      body: { from: '+8801711000001', item: 'Canvas Bag' },
    });
    assert.equal(okHook.status, 200);
    assert.equal(okHook.data.ok, true);
    assert.equal(okHook.data.status, 'completed');
    assert.equal(okHook.data.output.step_reply.to, '+8801711000001');

    const dupHook = await apiJson(`/api/webhooks/workflows/${wf.id}`, {
      method: 'POST',
      headers: { 'X-Webhook-Secret': wf.webhook_secret, 'X-Idempotency-Key': 'hook-order-101' },
      body: { from: '+8801711000001', item: 'Canvas Bag' },
    });
    assert.equal(dupHook.status, 200);
    assert.equal(dupHook.data.deduplicated, true);

    // Run history and step logs API
    const runsRes = await apiJson(`/api/workflows/${wf.id}/runs`, { token: userAToken });
    assert.equal(runsRes.status, 200);
    assert.equal(runsRes.data.runs.length, 1);

    const logsRes = await apiJson(`/api/workflow-runs/${okHook.data.runId}/logs`, { token: userAToken });
    assert.equal(logsRes.status, 200);
    assert.equal(logsRes.data.steps.length, 2);

    // Strict per-user isolation: User B cannot inspect, modify, trigger manually, or delete User A's workflow
    assert.equal((await apiJson(`/api/workflows/${wf.id}/export`, { token: userBToken })).status, 404);
    assert.equal((await apiJson(`/api/workflows/${wf.id}/runs`, { token: userBToken })).status, 404);
    assert.equal((await apiJson(`/api/workflow-runs/${okHook.data.runId}/logs`, { token: userBToken })).status, 404);
    assert.equal((await apiJson(`/api/workflows/${wf.id}`, { method: 'DELETE', token: userBToken })).status, 404);
  });
});
