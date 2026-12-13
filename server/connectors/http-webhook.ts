import { validateProviderUrl } from '../security.ts';
import type { AppConnector, ConnectorActionResult, ConnectorExecutionContext } from './types.ts';

export const httpWebhookConnector: AppConnector = {
  id: 'core',
  name: { en: 'Webhook, Schedule & HTTP', bn: 'ওয়েবহুক, সময়সূচী ও HTTP' },
  description: {
    en: 'Generic webhook triggers, cron schedules, manual test runs, outbound HTTP requests, and safety-gated operations.',
    bn: 'জেনেরিক ওয়েবহুক, ক্রন সময়সূচী, ম্যানুয়াল রান এবং নিরাপদ HTTP রিকোয়েস্ট।',
  },
  authType: 'none',
  credentialFields: [],
  triggers: [
    {
      id: 'webhook_event',
      kind: 'webhook',
      label: { en: 'Incoming Webhook', bn: 'ইনকামিং ওয়েবহুক' },
      description: {
        en: 'Starts a workflow whenever an authenticated HTTPS POST arrives at the workflow webhook URL.',
        bn: 'ওয়েবহুক URL-এ অনুমোদিত POST রিকোয়েস্ট এলে ওয়ার্কফ্লো শুরু হয়।',
      },
      configFields: [],
      samplePayload: {
        eventId: 'evt_sample_1',
        source: 'storefront',
        customer: 'Tariq Hasan',
        message: 'Check availability of Merino Scarf',
      },
    },
    {
      id: 'schedule',
      kind: 'schedule',
      label: { en: 'Schedule (Cron)', bn: 'সময়সূচী (ক্রন)' },
      description: {
        en: 'Run automatically on a cron schedule or recurring interval.',
        bn: 'নির্ধারিত ক্রন বা সময় ব্যবধানে স্বয়ংক্রিয়ভাবে চলে।',
      },
      configFields: [
        {
          key: 'schedule',
          label: { en: 'Schedule or Cron Expression', bn: 'সময়সূচী বা ক্রন এক্সপ্রেশন' },
          type: 'string',
          required: true,
          defaultValue: 'Daily 09:00',
          placeholder: '0 9 * * * or Every 15 minutes',
        },
      ],
      samplePayload: {
        scheduledAt: new Date().toISOString(),
        schedule: 'Daily 09:00',
      },
    },
    {
      id: 'manual',
      kind: 'manual',
      label: { en: 'Manual / Test Run', bn: 'ম্যানুয়াল / টেস্ট রান' },
      description: {
        en: 'Run manually from the workflow builder or API with sample trigger data.',
        bn: 'ওয়ার্কফ্লো বিল্ডার থেকে স্যাম্পল ডেটা দিয়ে ম্যানুয়ালি চালান।',
      },
      configFields: [],
      samplePayload: {
        triggeredBy: 'manual',
        text: 'Hello, can I order 1 Blue Denim Jacket?',
        from: 'customer@example.com',
        channel: 'email',
      },
    },
  ],
  actions: [
    {
      id: 'http_request',
      label: { en: 'HTTP Request', bn: 'HTTP রিকোয়েস্ট' },
      description: {
        en: 'Call any external HTTPS API endpoint with custom method, headers, and JSON payload.',
        bn: 'যেকোনো বাহ্যিক HTTPS API এন্ডপয়েন্টে কাস্টম মেথড ও JSON ডেটা পাঠায়।',
      },
      inputFields: [
        {
          key: 'method',
          label: { en: 'HTTP Method', bn: 'মেথড' },
          type: 'select',
          defaultValue: 'POST',
          options: [
            { value: 'GET', label: 'GET' },
            { value: 'POST', label: 'POST' },
            { value: 'PUT', label: 'PUT' },
            { value: 'PATCH', label: 'PATCH' },
            { value: 'DELETE', label: 'DELETE' },
          ],
        },
        {
          key: 'url',
          label: { en: 'HTTPS Endpoint URL', bn: 'HTTPS URL' },
          type: 'string',
          required: true,
          placeholder: 'https://api.example.com/v1/orders',
        },
        {
          key: 'headers',
          label: { en: 'Headers (JSON object, optional)', bn: 'হেডার (JSON)' },
          type: 'json',
        },
        {
          key: 'body',
          label: { en: 'Request Body (JSON or text)', bn: 'বডি (JSON বা টেক্সট)' },
          type: 'json',
        },
      ],
      outputFields: ['status', 'ok', 'body', 'json'],
    },
    {
      id: 'delete_data',
      label: { en: 'Delete Record / Data (Approval Required)', bn: 'ডেটা ডিলিট (অনুমোদন প্রয়োজন)' },
      description: {
        en: 'Execute a protected deletion against an HTTPS resource after explicit user approval.',
        bn: 'ব্যবহারকারীর সুস্পষ্ট অনুমোদনের পর সংরক্ষিত ডেটা ডিলিট করে।',
      },
      risky: true,
      riskCategory: 'destructive',
      inputFields: [
        {
          key: 'targetLabel',
          label: { en: 'Resource Description', bn: 'রিসোর্সের বিবরণ' },
          type: 'string',
          required: true,
        },
        {
          key: 'url',
          label: { en: 'DELETE Endpoint URL', bn: 'DELETE URL' },
          type: 'string',
          required: true,
        },
      ],
      outputFields: ['deleted', 'status', 'targetLabel'],
    },
    {
      id: 'send_payment',
      label: { en: 'Send Payment / Refund (Approval Required)', bn: 'পেমেন্ট / রিফান্ড (অনুমোদন প্রয়োজন)' },
      description: {
        en: 'Submit a payment or refund webhook call — strictly requires human approval before execution.',
        bn: 'পেমেন্ট বা রিফান্ড রিকোয়েস্ট পাঠায় — চালানোর আগে অবশ্যই ব্যবহারকারীর অনুমোদন নেয়।',
      },
      risky: true,
      riskCategory: 'financial',
      inputFields: [
        {
          key: 'recipient',
          label: { en: 'Recipient', bn: 'প্রাপক' },
          type: 'string',
          required: true,
        },
        {
          key: 'amount',
          label: { en: 'Amount & Currency', bn: 'পরিমাণ ও মুদ্রা' },
          type: 'string',
          required: true,
        },
        {
          key: 'url',
          label: { en: 'Payment API Webhook URL', bn: 'পেমেন্ট API URL' },
          type: 'string',
          required: true,
        },
      ],
      outputFields: ['submitted', 'status', 'recipient', 'amount'],
    },
  ],

  async executeAction(
    actionId: string,
    params: Record<string, unknown>,
    ctx: ConnectorExecutionContext
  ): Promise<ConnectorActionResult> {
    const fetcher = ctx.fetchImpl || fetch;
    const timeoutMs = ctx.timeoutMs || 12_000;

    if (actionId === 'http_request') {
      const method = String(params.method || 'GET').trim().toUpperCase();
      if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'].includes(method)) {
        throw new Error(`Unsupported HTTP method "${method}".`);
      }
      const safeUrl = await validateProviderUrl(String(params.url || '').trim(), false);
      const rawHeaders =
        params.headers && typeof params.headers === 'object' && !Array.isArray(params.headers)
          ? (params.headers as Record<string, unknown>)
          : typeof params.headers === 'string' && params.headers.trim().startsWith('{')
            ? (JSON.parse(params.headers) as Record<string, unknown>)
            : {};

      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(rawHeaders)) {
        if (typeof k === 'string' && v !== undefined && v !== null) {
          headers[k] = String(v);
        }
      }

      let bodyStr: string | undefined;
      if (method !== 'GET' && method !== 'HEAD' && params.body !== undefined && params.body !== null && params.body !== '') {
        if (typeof params.body === 'string') {
          bodyStr = params.body;
        } else {
          bodyStr = JSON.stringify(params.body);
          if (!headers['Content-Type'] && !headers['content-type']) {
            headers['Content-Type'] = 'application/json';
          }
        }
      }

      const res = await fetcher(safeUrl, {
        method,
        headers,
        body: bodyStr,
        signal: AbortSignal.timeout(timeoutMs),
      });
      const text = (await res.text()).slice(0, 32_000);
      let json: unknown = null;
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
      if (!res.ok) {
        throw new Error(`HTTP ${method} ${safeUrl} failed with status ${res.status}: ${text.slice(0, 200)}`);
      }
      return {
        ok: true,
        data: { status: res.status, ok: res.ok, body: text, json },
        summary: `${method} ${new URL(safeUrl).hostname} -> HTTP ${res.status}`,
      };
    }

    if (actionId === 'delete_data') {
      const targetLabel = String(params.targetLabel || 'target resource').trim();
      const safeUrl = await validateProviderUrl(String(params.url || '').trim(), false);
      const res = await fetcher(safeUrl, {
        method: 'DELETE',
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) {
        throw new Error(`Delete endpoint returned HTTP ${res.status}`);
      }
      return {
        ok: true,
        data: { deleted: true, status: res.status, targetLabel },
        summary: `Deleted "${targetLabel}" (HTTP ${res.status})`,
      };
    }

    if (actionId === 'send_payment') {
      const recipient = String(params.recipient || '').trim();
      const amount = String(params.amount || '').trim();
      const safeUrl = await validateProviderUrl(String(params.url || '').trim(), false);
      if (!recipient || !amount) throw new Error('recipient and amount are required.');
      const res = await fetcher(safeUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ recipient, amount, runId: ctx.runId }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) {
        throw new Error(`Payment endpoint returned HTTP ${res.status}`);
      }
      return {
        ok: true,
        data: { submitted: true, status: res.status, recipient, amount },
        summary: `Submitted payment ${amount} to ${recipient} (HTTP ${res.status})`,
      };
    }

    throw new Error(`Unsupported core action "${actionId}".`);
  },
};
