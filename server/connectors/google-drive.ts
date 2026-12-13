import {
  pickGoogleAccessToken,
  type AppConnector,
  type ConnectorActionResult,
  type ConnectorExecutionContext,
} from './types.ts';

export const googleDriveConnector: AppConnector = {
  id: 'google_drive',
  name: { en: 'Google Drive', bn: 'গুগল ড্রাইভ' },
  description: {
    en: 'List, read, create, and upload files in Google Drive, or trigger workflows on new files.',
    bn: 'গুগল ড্রাইভে ফাইল তালিকা দেখুন, পড়ুন, তৈরি বা আপলোড করুন এবং নতুন ফাইলে ট্রিগার চালু করুন।',
  },
  authType: 'google_oauth',
  requiredScopes: [
    'https://www.googleapis.com/auth/drive.readonly',
    'https://www.googleapis.com/auth/drive.file',
  ],
  credentialFields: [],
  triggers: [
    {
      id: 'new_file',
      kind: 'app_event',
      label: { en: 'New File in Google Drive', bn: 'গুগল ড্রাইভে নতুন ফাইল' },
      description: {
        en: 'Fires when a new file appears in Google Drive or inside a specific folder.',
        bn: 'গুগল ড্রাইভ বা নির্দিষ্ট ফোল্ডারে নতুন ফাইল এলে ট্রিগার হয়।',
      },
      configFields: [
        {
          key: 'folderId',
          label: { en: 'Folder ID (optional)', bn: 'ফোল্ডার আইডি (ঐচ্ছিক)' },
          type: 'string',
          placeholder: 'root',
        },
      ],
      samplePayload: {
        fileId: 'drive-file-101',
        name: 'April-Price-List.csv',
        mimeType: 'text/csv',
        createdTime: new Date().toISOString(),
      },
    },
  ],
  actions: [
    {
      id: 'list_files',
      label: { en: 'List Drive Files', bn: 'ড্রাইভ ফাইল তালিকা' },
      description: {
        en: 'List files and folders from Google Drive with optional query filter.',
        bn: 'গুগল ড্রাইভ থেকে ফাইল এবং ফোল্ডার তালিকাভুক্ত করে।',
      },
      inputFields: [
        {
          key: 'folderId',
          label: { en: 'Folder ID (optional)', bn: 'ফোল্ডার আইডি (ঐচ্ছিক)' },
          type: 'string',
        },
        {
          key: 'query',
          label: { en: 'Search Name / Filter', bn: 'সার্চ নাম / ফিল্টার' },
          type: 'string',
        },
        {
          key: 'limit',
          label: { en: 'Max files', bn: 'সর্বোচ্চ ফাইল' },
          type: 'number',
          defaultValue: 20,
        },
      ],
      outputFields: ['files', 'count'],
    },
    {
      id: 'read_file',
      label: { en: 'Read File Content', bn: 'ফাইলের কন্টেন্ট পড়ুন' },
      description: {
        en: 'Read metadata and text/CSV content of a Google Drive file (exports Workspace Docs/Sheets automatically).',
        bn: 'গুগল ড্রাইভ ফাইলের মেটাডাটা এবং টেক্সট/CSV কন্টেন্ট পড়ে।',
      },
      inputFields: [
        {
          key: 'fileId',
          label: { en: 'File ID', bn: 'ফাইল আইডি' },
          type: 'string',
          required: true,
        },
      ],
      outputFields: ['fileId', 'name', 'mimeType', 'content', 'truncated'],
    },
    {
      id: 'create_file',
      label: { en: 'Create Drive File / Folder', bn: 'নতুন ফাইল / ফোল্ডার তৈরি' },
      description: {
        en: 'Create a new Google Doc, Sheet, Folder, or empty file metadata entry in Google Drive.',
        bn: 'গুগল ড্রাইভে নতুন ডক, শিট বা ফোল্ডার তৈরি করে।',
      },
      risky: true,
      riskCategory: 'workspace_mutation',
      inputFields: [
        {
          key: 'name',
          label: { en: 'File / Folder Name', bn: 'ফাইল / ফোল্ডারের নাম' },
          type: 'string',
          required: true,
        },
        {
          key: 'mimeType',
          label: { en: 'MIME Type', bn: 'ফাইলের ধরন' },
          type: 'select',
          defaultValue: 'text/plain',
          options: [
            { value: 'text/plain', label: 'Plain Text (text/plain)' },
            { value: 'application/vnd.google-apps.document', label: 'Google Doc' },
            { value: 'application/vnd.google-apps.spreadsheet', label: 'Google Sheet' },
            { value: 'application/vnd.google-apps.folder', label: 'Google Drive Folder' },
          ],
        },
        {
          key: 'parentId',
          label: { en: 'Parent Folder ID (optional)', bn: 'প্যারেন্ট ফোল্ডার আইডি' },
          type: 'string',
        },
      ],
      outputFields: ['id', 'name', 'mimeType', 'webViewLink'],
    },
    {
      id: 'upload_file',
      label: { en: 'Upload File Content', bn: 'ফাইল আপলোড করুন' },
      description: {
        en: 'Upload text, JSON, CSV, or markdown content directly to a new file in Google Drive.',
        bn: 'গুগল ড্রাইভে সরাসরি টেক্সট, JSON বা CSV কন্টেন্ট আপলোড করে।',
      },
      risky: true,
      riskCategory: 'workspace_mutation',
      inputFields: [
        {
          key: 'name',
          label: { en: 'Filename', bn: 'ফাইলের নাম' },
          type: 'string',
          required: true,
          placeholder: 'order-summary.txt',
        },
        {
          key: 'mimeType',
          label: { en: 'MIME Type', bn: 'ফাইলের ধরন' },
          type: 'string',
          defaultValue: 'text/plain',
        },
        {
          key: 'content',
          label: { en: 'File Content', bn: 'ফাইলের কন্টেন্ট' },
          type: 'string',
          required: true,
        },
        {
          key: 'parentId',
          label: { en: 'Parent Folder ID (optional)', bn: 'প্যারেন্ট ফোল্ডার আইডি' },
          type: 'string',
        },
      ],
      outputFields: ['id', 'name', 'mimeType', 'size', 'webViewLink'],
    },
  ],

  async executeAction(
    actionId: string,
    params: Record<string, unknown>,
    ctx: ConnectorExecutionContext
  ): Promise<ConnectorActionResult> {
    const token = pickGoogleAccessToken(ctx);
    if (!token) {
      throw new Error('Google account is not connected. Sign in with Google to authorize Google Drive access.');
    }
    const fetcher = ctx.fetchImpl || fetch;
    const timeoutMs = ctx.timeoutMs || 12_000;

    if (actionId === 'list_files') {
      const limit = Math.min(100, Math.max(1, Number(params.limit) || 20));
      const clauses = ['trashed = false'];
      const folderId = String(params.folderId || '').trim().replace(/'/g, "\\'");
      if (folderId) clauses.push(`'${folderId}' in parents`);
      const query = String(params.query || '').trim().replace(/'/g, "\\'");
      if (query) clauses.push(`name contains '${query}'`);
      const url = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(clauses.join(' and '))}&pageSize=${limit}&orderBy=modifiedTime desc&fields=files(id,name,mimeType,size,createdTime,modifiedTime,webViewLink)`;
      const res = await fetcher(url, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new Error(`Google Drive list failed (HTTP ${res.status}): ${body.slice(0, 200)}`);
      }
      const data = (await res.json()) as { files?: Array<Record<string, unknown>> };
      const files = data.files || [];
      return { ok: true, data: { files, count: files.length }, summary: `Listed ${files.length} Drive file(s)` };
    }

    if (actionId === 'read_file') {
      const fileId = String(params.fileId || '').trim();
      if (!fileId) throw new Error('fileId is required for Google Drive read_file.');

      const metaRes = await fetcher(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?fields=id,name,mimeType,size,webViewLink`,
        {
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(timeoutMs),
        }
      );
      if (!metaRes.ok) {
        const body = await metaRes.text().catch(() => '');
        throw new Error(`Google Drive file metadata failed (HTTP ${metaRes.status}): ${body.slice(0, 200)}`);
      }
      const meta = (await metaRes.json()) as { id: string; name: string; mimeType: string; webViewLink?: string };

      let contentUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`;
      if (meta.mimeType === 'application/vnd.google-apps.document') {
        contentUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/export?mimeType=text/plain`;
      } else if (meta.mimeType === 'application/vnd.google-apps.spreadsheet') {
        contentUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/export?mimeType=text/csv`;
      }

      const contentRes = await fetcher(contentUrl, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!contentRes.ok) {
        const body = await contentRes.text().catch(() => '');
        throw new Error(`Google Drive download failed (HTTP ${contentRes.status}): ${body.slice(0, 200)}`);
      }
      const fullText = await contentRes.text();
      const maxLen = 40_000;
      const truncated = fullText.length > maxLen;
      return {
        ok: true,
        data: {
          fileId: meta.id,
          name: meta.name,
          mimeType: meta.mimeType,
          webViewLink: meta.webViewLink || '',
          content: fullText.slice(0, maxLen),
          truncated,
        },
        summary: `Read file "${meta.name}" (${fullText.length} chars)`,
      };
    }

    if (actionId === 'create_file') {
      const name = String(params.name || '').trim();
      if (!name) throw new Error('name is required for Google Drive create_file.');
      const mimeType = String(params.mimeType || 'text/plain').trim();
      const metadata: Record<string, unknown> = { name, mimeType };
      const parentId = String(params.parentId || '').trim();
      if (parentId) metadata.parents = [parentId];

      const res = await fetcher(
        'https://www.googleapis.com/drive/v3/files?fields=id,name,mimeType,webViewLink',
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(metadata),
          signal: AbortSignal.timeout(timeoutMs),
        }
      );
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new Error(`Google Drive create failed (HTTP ${res.status}): ${body.slice(0, 200)}`);
      }
      const created = (await res.json()) as Record<string, unknown>;
      return { ok: true, data: created, summary: `Created "${name}" in Google Drive` };
    }

    if (actionId === 'upload_file') {
      const name = String(params.name || '').trim();
      const content = String(params.content ?? '');
      if (!name) throw new Error('name is required for Google Drive upload_file.');
      const mimeType = String(params.mimeType || 'text/plain').trim();
      const metadata: Record<string, unknown> = { name, mimeType };
      const parentId = String(params.parentId || '').trim();
      if (parentId) metadata.parents = [parentId];

      const boundary = `beru_drive_boundary_${Date.now().toString(16)}`;
      const multipartBody = [
        `--${boundary}`,
        'Content-Type: application/json; charset=UTF-8',
        '',
        JSON.stringify(metadata),
        `--${boundary}`,
        `Content-Type: ${mimeType}; charset=UTF-8`,
        '',
        content,
        `--${boundary}--`,
      ].join('\r\n');

      const res = await fetcher(
        'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,mimeType,size,webViewLink',
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': `multipart/related; boundary=${boundary}`,
          },
          body: multipartBody,
          signal: AbortSignal.timeout(timeoutMs),
        }
      );
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new Error(`Google Drive upload failed (HTTP ${res.status}): ${body.slice(0, 200)}`);
      }
      const uploaded = (await res.json()) as Record<string, unknown>;
      return { ok: true, data: uploaded, summary: `Uploaded "${name}" to Google Drive` };
    }

    throw new Error(`Unsupported Google Drive action "${actionId}".`);
  },

  async checkTrigger(triggerId, config, cursor, ctx) {
    if (triggerId !== 'new_file') return { events: [], nextCursor: cursor };
    if (!pickGoogleAccessToken(ctx)) return { events: [], nextCursor: cursor };
    const listed = await googleDriveConnector.executeAction(
      'list_files',
      { folderId: config.folderId || '', limit: 15 },
      ctx
    );
    const files = Array.isArray(listed.data.files) ? (listed.data.files as Array<Record<string, unknown>>) : [];
    const seen = new Set(cursor ? cursor.split(',').filter(Boolean) : []);
    if (seen.size === 0) {
      return {
        events: [],
        nextCursor: files.map((f) => String(f.id || '')).filter(Boolean).slice(0, 50).join(','),
      };
    }
    const fresh = files.filter((f) => f.id && !seen.has(String(f.id)));
    const nextIds = Array.from(new Set([...files.map((f) => String(f.id || '')), ...seen])).filter(Boolean).slice(0, 50);
    return {
      events: fresh.map((f) => ({
        eventId: `drive_file_${String(f.id)}`,
        payload: {
          fileId: f.id,
          name: f.name,
          mimeType: f.mimeType,
          createdTime: f.createdTime,
          webViewLink: f.webViewLink,
        },
      })),
      nextCursor: nextIds.join(','),
    };
  },
};
