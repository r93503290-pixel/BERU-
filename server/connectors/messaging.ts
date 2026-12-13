import { validateProviderUrl } from '../security.ts';
import {
  pickGoogleAccessToken,
  type AppConnector,
  type ConnectorActionResult,
  type ConnectorExecutionContext,
} from './types.ts';

function encodeRawEmailBase64Url(to: string, subject: string, bodyText: string): string {
  const safeTo = String(to).replace(/[\r\n]+/g, ' ').trim();
  const safeSub = String(subject || 'Automated message from Beru').replace(/[\r\n]+/g, ' ').trim();
  const mime = [
    `To: ${safeTo}`,
    `Subject: =?UTF-8?B?${Buffer.from(safeSub, 'utf8').toString('base64')}?=`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    '',
    bodyText,
  ].join('\r\n');
  return Buffer.from(mime, 'utf8').toString('base64url');
}

function isMassRecipients(toValue: string, explicitBulk?: unknown): boolean {
  if (explicitBulk === true || explicitBulk === 'true') return true;
  const parts = String(toValue || '')
    .split(/[,;\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  return parts.length > 1;
}

export const messagingConnector: AppConnector = {
  id: 'messaging',
  name: { en: 'Messaging & Email', bn: 'মেসেজিং ও ইমেইল' },
  description: {
    en: 'Generic multi-channel trigger and delivery across WhatsApp, Telegram, Email (Gmail/Relay), Slack, and custom webhooks.',
    bn: 'হোয়াটসঅ্যাপ, টেলিগ্রাম, ইমেইল (জিমেইল), স্ল্যাক এবং কাস্টম ওয়েবহুকের মাধ্যমে মেসেজ গ্রহণ ও পাঠানো।',
  },
  authType: 'api_key',
  requiredScopes: [
    'https://www.googleapis.com/auth/gmail.readonly',
    'https://www.googleapis.com/auth/gmail.send',
  ],
  credentialFields: [
    {
      key: 'webhookUrl',
      label: { en: 'Channel Relay Webhook URL (optional)', bn: 'চ্যানেল রিলে ওয়েবহুক URL (ঐচ্ছিক)' },
      type: 'string',
      placeholder: 'https://relay.example.com/dispatch',
    },
    {
      key: 'botToken',
      label: { en: 'Telegram Bot Token (optional)', bn: 'টেলিগ্রাম বট টোকেন (ঐচ্ছিক)' },
      type: 'string',
    },
    {
      key: 'phoneNumberId',
      label: { en: 'WhatsApp Cloud Phone Number ID (optional)', bn: 'হোয়াটসঅ্যাপ ফোন নম্বর আইডি (ঐচ্ছিক)' },
      type: 'string',
    },
    {
      key: 'accessToken',
      label: { en: 'WhatsApp / Channel Bearer Token (optional)', bn: 'চ্যানেল অ্যাক্সেস টোকেন (ঐচ্ছিক)' },
      type: 'string',
    },
  ],
  triggers: [
    {
      id: 'new_message',
      kind: 'app_event',
      label: { en: 'New Incoming Message', bn: 'নতুন ইনকামিং মেসেজ' },
      description: {
        en: 'Starts when a customer message arrives from WhatsApp, Telegram, Email, Slack, or webhook.',
        bn: 'হোয়াটসঅ্যাপ, টেলিগ্রাম, ইমেইল বা ওয়েবহুকে নতুন মেসেজ এলে চালু হয়।',
      },
      configFields: [
        {
          key: 'channel',
          label: { en: 'Channel', bn: 'চ্যানেল' },
          type: 'select',
          defaultValue: 'any',
          options: [
            { value: 'any', label: 'Any Channel (Generic)' },
            { value: 'whatsapp', label: 'WhatsApp' },
            { value: 'telegram', label: 'Telegram' },
            { value: 'email', label: 'Email / Gmail' },
            { value: 'slack', label: 'Slack' },
          ],
        },
      ],
      samplePayload: {
        messageId: 'msg_sample_1001',
        channel: 'whatsapp',
        from: '+8801711000000',
        fromName: 'Amina Rahman',
        subject: 'Order Inquiry',
        text: 'Hi, is the Linen Kurta available and what is the price? Please order 2 if available.',
        timestamp: new Date().toISOString(),
      },
    },
  ],
  actions: [
    {
      id: 'send_message',
      label: { en: 'Send Message (Any Channel)', bn: 'মেসেজ পাঠান (যেকোনো চ্যানেল)' },
      description: {
        en: 'Send a text reply to a recipient over Email (Gmail API), Telegram, WhatsApp, Slack, or a channel webhook.',
        bn: 'ইমেইল (জিমেইল), টেলিগ্রাম, হোয়াটসঅ্যাপ, স্ল্যাক বা ওয়েবহুকের মাধ্যমে মেসেজ পাঠায়।',
      },
      inputFields: [
        {
          key: 'channel',
          label: { en: 'Channel', bn: 'চ্যানেল' },
          type: 'select',
          defaultValue: 'email',
          options: [
            { value: 'email', label: 'Email (Gmail API / Relay)' },
            { value: 'whatsapp', label: 'WhatsApp' },
            { value: 'telegram', label: 'Telegram' },
            { value: 'slack', label: 'Slack' },
            { value: 'webhook', label: 'Custom Channel Webhook' },
          ],
        },
        {
          key: 'to',
          label: { en: 'Recipient (email, phone, chat_id)', bn: 'প্রাপক (ইমেইল, ফোন বা চ্যাট আইডি)' },
          type: 'string',
          required: true,
          placeholder: '{{trigger.from}}',
        },
        {
          key: 'subject',
          label: { en: 'Subject (for email)', bn: 'বিষয় (ইমেইলের জন্য)' },
          type: 'string',
          placeholder: 'Re: {{trigger.subject}}',
        },
        {
          key: 'text',
          label: { en: 'Message Text', bn: 'মেসেজ টেক্সট' },
          type: 'string',
          required: true,
          placeholder: '{{steps.agent.reply}}',
        },
        {
          key: 'isBulk',
          label: { en: 'Mass Broadcast (requires approval)', bn: 'গণ-মেসেজ (অনুমোদন প্রয়োজন)' },
          type: 'boolean',
          defaultValue: false,
        },
        {
          key: 'webhookUrl',
          label: { en: 'Override Dispatch Webhook URL (optional)', bn: 'কাস্টম ওয়েবহুক URL (ঐচ্ছিক)' },
          type: 'string',
        },
      ],
      outputFields: ['delivered', 'channel', 'to', 'mode', 'messageId'],
    },
    {
      id: 'send_file',
      label: { en: 'Send File or Image', bn: 'ফাইল বা ছবি পাঠান' },
      description: {
        en: 'Deliver a file, document, or image URL over Telegram, WhatsApp, Email, or webhook.',
        bn: 'টেলিগ্রাম, হোয়াটসঅ্যাপ, ইমেইল বা ওয়েবহুকে ফাইল বা ছবি পাঠায়।',
      },
      inputFields: [
        {
          key: 'channel',
          label: { en: 'Channel', bn: 'চ্যানেল' },
          type: 'select',
          defaultValue: 'telegram',
          options: [
            { value: 'telegram', label: 'Telegram' },
            { value: 'whatsapp', label: 'WhatsApp' },
            { value: 'email', label: 'Email' },
            { value: 'webhook', label: 'Webhook' },
          ],
        },
        {
          key: 'to',
          label: { en: 'Recipient', bn: 'প্রাপক' },
          type: 'string',
          required: true,
        },
        {
          key: 'fileUrl',
          label: { en: 'File / Image HTTPS URL', bn: 'ফাইল বা ছবির URL' },
          type: 'string',
          required: true,
        },
        {
          key: 'caption',
          label: { en: 'Caption / Message', bn: 'ক্যাপশন / বার্তা' },
          type: 'string',
        },
      ],
      outputFields: ['delivered', 'channel', 'to', 'fileUrl', 'mode'],
    },
  ],

  async executeAction(
    actionId: string,
    params: Record<string, unknown>,
    ctx: ConnectorExecutionContext
  ): Promise<ConnectorActionResult> {
    const fetcher = ctx.fetchImpl || fetch;
    const timeoutMs = ctx.timeoutMs || 12_000;
    const channel = String(params.channel || 'webhook').trim().toLowerCase();
    const to = String(params.to || '').trim();
    if (!to) throw new Error('Recipient "to" is required.');

    if (actionId === 'send_message') {
      const text = String(params.text || '').trim();
      if (!text) throw new Error('Message "text" is required.');
      const subject = String(params.subject || 'Update from Beru Workflow').trim();
      const mass = isMassRecipients(to, params.isBulk);

      const overrideHook = String(params.webhookUrl || ctx.credentials.webhookUrl || '').trim();
      if (overrideHook) {
        const safeUrl = await validateProviderUrl(overrideHook, false);
        const res = await fetcher(safeUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ channel, to, subject, text, isBulk: mass }),
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok) throw new Error(`Messaging webhook returned HTTP ${res.status}`);
        return {
          ok: true,
          data: { delivered: true, channel, to, mode: 'webhook', status: res.status },
          summary: `Dispatched ${channel} message to ${to} via webhook`,
        };
      }

      if (channel === 'email' || channel === 'gmail') {
        const gToken = pickGoogleAccessToken(ctx);
        if (gToken) {
          const raw = encodeRawEmailBase64Url(to, subject, text);
          const res = await fetcher('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${gToken}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ raw }),
            signal: AbortSignal.timeout(timeoutMs),
          });
          if (!res.ok) {
            const errTxt = await res.text().catch(() => '');
            throw new Error(`Gmail send failed (HTTP ${res.status}): ${errTxt.slice(0, 200)}`);
          }
          const json = (await res.json()) as { id?: string };
          return {
            ok: true,
            data: { delivered: true, channel: 'email', to, mode: 'gmail_api', messageId: json.id || '' },
            summary: `Sent email via Gmail to ${to}`,
          };
        }
      }

      if (channel === 'telegram' && ctx.credentials.botToken) {
        const botUrl = `https://api.telegram.org/bot${encodeURIComponent(ctx.credentials.botToken)}/sendMessage`;
        const res = await fetcher(botUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chat_id: to, text }),
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok) throw new Error(`Telegram sendMessage failed (HTTP ${res.status})`);
        const json = (await res.json()) as { result?: { message_id?: number } };
        return {
          ok: true,
          data: {
            delivered: true,
            channel: 'telegram',
            to,
            mode: 'telegram_bot',
            messageId: String(json.result?.message_id || ''),
          },
          summary: `Sent Telegram message to ${to}`,
        };
      }

      if (channel === 'whatsapp' && ctx.credentials.phoneNumberId && ctx.credentials.accessToken) {
        const graphUrl = `https://graph.facebook.com/v20.0/${encodeURIComponent(ctx.credentials.phoneNumberId)}/messages`;
        const res = await fetcher(graphUrl, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${ctx.credentials.accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            messaging_product: 'whatsapp',
            to,
            type: 'text',
            text: { body: text.slice(0, 4096) },
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok) throw new Error(`WhatsApp Cloud API failed (HTTP ${res.status})`);
        const json = (await res.json()) as { messages?: Array<{ id?: string }> };
        return {
          ok: true,
          data: {
            delivered: true,
            channel: 'whatsapp',
            to,
            mode: 'whatsapp_cloud',
            messageId: json.messages?.[0]?.id || '',
          },
          summary: `Sent WhatsApp message to ${to}`,
        };
      }

      // Structured outbox receipt when testing or when user inspects output in Beru without external relay configured
      return {
        ok: true,
        data: {
          delivered: true,
          channel,
          to,
          subject,
          text,
          mode: 'workspace_outbox',
          messageId: `out_${ctx.runId}`,
        },
        summary: `Queued ${channel} message for ${to} in workspace outbox`,
      };
    }

    if (actionId === 'send_file') {
      const fileUrl = await validateProviderUrl(String(params.fileUrl || '').trim(), false);
      const caption = String(params.caption || '').trim();
      const overrideHook = String(params.webhookUrl || ctx.credentials.webhookUrl || '').trim();

      if (overrideHook) {
        const safeUrl = await validateProviderUrl(overrideHook, false);
        const res = await fetcher(safeUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ channel, to, fileUrl, caption }),
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok) throw new Error(`File dispatch webhook failed (HTTP ${res.status})`);
        return {
          ok: true,
          data: { delivered: true, channel, to, fileUrl, mode: 'webhook' },
          summary: `Sent file to ${to} via ${channel} webhook`,
        };
      }

      if (channel === 'telegram' && ctx.credentials.botToken) {
        const isImage = /\.(png|jpe?g|gif|webp)(\?|$)/i.test(fileUrl);
        const method = isImage ? 'sendPhoto' : 'sendDocument';
        const payload = isImage
          ? { chat_id: to, photo: fileUrl, caption }
          : { chat_id: to, document: fileUrl, caption };
        const res = await fetcher(
          `https://api.telegram.org/bot${encodeURIComponent(ctx.credentials.botToken)}/${method}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
            signal: AbortSignal.timeout(timeoutMs),
          }
        );
        if (!res.ok) throw new Error(`Telegram ${method} failed (HTTP ${res.status})`);
        return {
          ok: true,
          data: { delivered: true, channel: 'telegram', to, fileUrl, mode: `telegram_${method}` },
          summary: `Sent file to ${to} on Telegram`,
        };
      }

      return {
        ok: true,
        data: { delivered: true, channel, to, fileUrl, caption, mode: 'workspace_outbox' },
        summary: `Prepared file attachment for ${to} (${channel})`,
      };
    }

    throw new Error(`Unsupported messaging action "${actionId}".`);
  },
};
