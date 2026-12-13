import {
  pickGoogleAccessToken,
  type AppConnector,
  type ConnectorActionResult,
  type ConnectorExecutionContext,
} from './types.ts';

function normalizeSheetRows(values: unknown[][]): { headers: string[]; rows: Array<Record<string, string>> } {
  if (!Array.isArray(values) || values.length === 0) {
    return { headers: [], rows: [] };
  }
  const headerRow = Array.isArray(values[0]) ? values[0].map((c, idx) => String(c || `col_${idx + 1}`).trim()) : [];
  const rows: Array<Record<string, string>> = [];
  for (let i = 1; i < values.length; i++) {
    const raw = Array.isArray(values[i]) ? values[i] : [];
    const obj: Record<string, string> = {};
    for (let c = 0; c < headerRow.length; c++) {
      const key = headerRow[c] || `col_${c + 1}`;
      obj[key] = raw[c] !== undefined && raw[c] !== null ? String(raw[c]) : '';
    }
    rows.push(obj);
  }
  return { headers: headerRow, rows };
}

async function resolveDefaultSheetTitle(
  spreadsheetId: string,
  accessToken: string,
  fetcher: typeof fetch,
  timeoutMs: number
): Promise<string> {
  const metaRes = await fetcher(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}?fields=properties.title,sheets.properties.title`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(timeoutMs),
    }
  );
  if (!metaRes.ok) {
    const txt = await metaRes.text().catch(() => '');
    throw new Error(`Google Sheets metadata failed (HTTP ${metaRes.status}): ${txt.slice(0, 200)}`);
  }
  const meta = (await metaRes.json()) as { sheets?: Array<{ properties?: { title?: string } }> };
  const firstTitle = meta.sheets?.[0]?.properties?.title;
  if (!firstTitle) {
    throw new Error('Spreadsheet has no sheets.');
  }
  return firstTitle;
}

async function resolveRangeWithSheetTab(
  spreadsheetId: string,
  rawRange: string,
  accessToken: string,
  fetcher: typeof fetch,
  timeoutMs: number
): Promise<string> {
  const clean = String(rawRange || '').trim();
  if (clean && clean.includes('!')) return clean;
  const tabTitle = await resolveDefaultSheetTitle(spreadsheetId, accessToken, fetcher, timeoutMs);
  const quoted = tabTitle.includes(' ') ? `'${tabTitle.replace(/'/g, "''")}'` : tabTitle;
  return clean ? `${quoted}!${clean}` : `${quoted}!A1:Z500`;
}

function parseValuesArray(raw: unknown): unknown[][] {
  if (Array.isArray(raw)) {
    if (raw.length === 0) return [];
    if (Array.isArray(raw[0])) return raw as unknown[][];
    return [raw];
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed.startsWith('[')) {
      const parsed = JSON.parse(trimmed) as unknown;
      return parseValuesArray(parsed);
    }
    return [trimmed.split(',').map((s) => s.trim())];
  }
  if (raw && typeof raw === 'object') {
    return [Object.values(raw as Record<string, unknown>)];
  }
  return [[raw]];
}

export const googleSheetsConnector: AppConnector = {
  id: 'google_sheets',
  name: { en: 'Google Sheets', bn: 'গুগল শিটস' },
  description: {
    en: 'Read catalog rows, append new orders, update cells, list spreadsheets, and watch for new rows.',
    bn: 'ক্যাটালগ শিট পড়ুন, নতুন অর্ডার যোগ করুন, সারি আপডেট করুন এবং নতুন সারির ট্রিগার চালু করুন।',
  },
  authType: 'google_oauth',
  requiredScopes: [
    'https://www.googleapis.com/auth/spreadsheets',
    'https://www.googleapis.com/auth/drive.readonly',
  ],
  credentialFields: [],
  triggers: [
    {
      id: 'new_row',
      kind: 'app_event',
      label: { en: 'New Row in Google Sheet', bn: 'গুগল শিটে নতুন সারি' },
      description: {
        en: 'Fires whenever a new row is appended to the monitored spreadsheet range.',
        bn: 'নির্ধারিত শিটে নতুন কোনো সারি যোগ হলে স্বয়ংক্রিয়ভাবে চালু হয়।',
      },
      configFields: [
        {
          key: 'spreadsheetId',
          label: { en: 'Spreadsheet ID', bn: 'স্প্রেডশিট আইডি' },
          type: 'string',
          required: true,
          placeholder: '1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms',
        },
        {
          key: 'range',
          label: { en: 'Range (optional tab & cells)', bn: 'রেঞ্জ (ঐচ্ছিক)' },
          type: 'string',
          placeholder: 'Orders!A1:F500',
        },
      ],
      samplePayload: {
        spreadsheetId: 'demo-sheet-id',
        rowNumber: 4,
        row: { Customer: 'Rahim', Item: 'Cotton T-Shirt', Qty: '2', Total: '900 BDT' },
      },
    },
  ],
  actions: [
    {
      id: 'list_spreadsheets',
      label: { en: 'List Spreadsheets', bn: 'স্প্রেডশিট তালিকা দেখুন' },
      description: {
        en: 'List Google Spreadsheets accessible in the user Google Drive.',
        bn: 'ব্যবহারকারীর গুগল ড্রাইভে থাকা স্প্রেডশিটগুলো তালিকাভুক্ত করে।',
      },
      inputFields: [
        {
          key: 'query',
          label: { en: 'Name filter (optional)', bn: 'নাম ফিল্টার (ঐচ্ছিক)' },
          type: 'string',
          placeholder: 'Catalog',
        },
        {
          key: 'limit',
          label: { en: 'Max results', bn: 'সর্বোচ্চ ফলাফল' },
          type: 'number',
          defaultValue: 20,
        },
      ],
      outputFields: ['files', 'count'],
    },
    {
      id: 'read_range',
      label: { en: 'Read Sheet Rows', bn: 'শিটের ডেটা পড়ুন' },
      description: {
        en: 'Read rows from a Google Sheet tab or range and return structured JSON objects.',
        bn: 'গুগল শিট থেকে সারি পড়ে স্ট্রাকচার্ড JSON ডেটা হিসেবে দেয়।',
      },
      inputFields: [
        {
          key: 'spreadsheetId',
          label: { en: 'Spreadsheet ID', bn: 'স্প্রেডশিট আইডি' },
          type: 'string',
          required: true,
        },
        {
          key: 'range',
          label: { en: 'Range (e.g. Catalog!A1:E200)', bn: 'রেঞ্জ (যেমন: Catalog!A1:E200)' },
          type: 'string',
          placeholder: 'A1:Z200',
        },
      ],
      outputFields: ['range', 'headers', 'rows', 'values', 'rowCount'],
    },
    {
      id: 'append_row',
      label: { en: 'Append Row to Sheet', bn: 'শিটে নতুন সারি যোগ করুন' },
      description: {
        en: 'Append one or more new rows (such as confirmed customer orders) to a Google Sheet.',
        bn: 'গুগল শিটে এক বা একাধিক নতুন সারি (যেমন অর্ডার রেকর্ড) যোগ করে।',
      },
      risky: true,
      riskCategory: 'workspace_mutation',
      inputFields: [
        {
          key: 'spreadsheetId',
          label: { en: 'Spreadsheet ID', bn: 'স্প্রেডশিট আইডি' },
          type: 'string',
          required: true,
        },
        {
          key: 'range',
          label: { en: 'Target Range (e.g. Orders!A:F)', bn: 'টার্গেট রেঞ্জ (যেমন: Orders!A:F)' },
          type: 'string',
          placeholder: 'A:Z',
        },
        {
          key: 'values',
          label: { en: 'Row Values (JSON array or comma-separated)', bn: 'সারির মান (JSON অ্যারে)' },
          type: 'json',
          required: true,
          placeholder: '["{{trigger.from}}", "{{steps.agent.answer}}"]',
        },
      ],
      outputFields: ['spreadsheetId', 'updatedRange', 'updatedRows'],
    },
    {
      id: 'update_row',
      label: { en: 'Update Sheet Range', bn: 'শিটের সারি আপডেট করুন' },
      description: {
        en: 'Overwrite/update an existing range in a Google Sheet.',
        bn: 'গুগল শিটের নির্দিষ্ট সেল বা সারি আপডেট করে।',
      },
      risky: true,
      riskCategory: 'workspace_mutation',
      inputFields: [
        {
          key: 'spreadsheetId',
          label: { en: 'Spreadsheet ID', bn: 'স্প্রেডশিট আইডি' },
          type: 'string',
          required: true,
        },
        {
          key: 'range',
          label: { en: 'Exact Range (e.g. Orders!A2:F2)', bn: 'সঠিক রেঞ্জ (যেমন: Orders!A2:F2)' },
          type: 'string',
          required: true,
        },
        {
          key: 'values',
          label: { en: 'Values (JSON 2D array)', bn: 'মান (JSON 2D অ্যারে)' },
          type: 'json',
          required: true,
        },
      ],
      outputFields: ['spreadsheetId', 'updatedRange', 'updatedCells'],
    },
  ],

  async executeAction(
    actionId: string,
    params: Record<string, unknown>,
    ctx: ConnectorExecutionContext
  ): Promise<ConnectorActionResult> {
    const token = pickGoogleAccessToken(ctx);
    if (!token) {
      throw new Error('Google account is not connected. Sign in with Google to authorize Google Sheets access.');
    }
    const fetcher = ctx.fetchImpl || fetch;
    const timeoutMs = ctx.timeoutMs || 12_000;

    if (actionId === 'list_spreadsheets') {
      const limit = Math.min(100, Math.max(1, Number(params.limit) || 20));
      const filter = String(params.query || '').trim().replace(/'/g, "\\'");
      const q = filter
        ? `mimeType='application/vnd.google-apps.spreadsheet' and trashed=false and name contains '${filter}'`
        : `mimeType='application/vnd.google-apps.spreadsheet' and trashed=false`;
      const url = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&pageSize=${limit}&fields=files(id,name,modifiedTime,webViewLink)`;
      const res = await fetcher(url, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new Error(`Google Sheets list failed (HTTP ${res.status}): ${body.slice(0, 200)}`);
      }
      const data = (await res.json()) as { files?: Array<{ id: string; name: string; modifiedTime?: string }> };
      const files = data.files || [];
      return { ok: true, data: { files, count: files.length }, summary: `Listed ${files.length} spreadsheets` };
    }

    const spreadsheetId = String(params.spreadsheetId || '').trim();
    if (!spreadsheetId) {
      throw new Error('spreadsheetId is required for Google Sheets action.');
    }

    if (actionId === 'read_range') {
      const targetRange = await resolveRangeWithSheetTab(
        spreadsheetId,
        String(params.range || ''),
        token,
        fetcher,
        timeoutMs
      );
      const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(targetRange)}`;
      const res = await fetcher(url, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new Error(`Google Sheets read failed (HTTP ${res.status}): ${body.slice(0, 200)}`);
      }
      const json = (await res.json()) as { range?: string; values?: unknown[][] };
      const rawValues = Array.isArray(json.values) ? json.values : [];
      const { headers, rows } = normalizeSheetRows(rawValues);
      return {
        ok: true,
        data: {
          spreadsheetId,
          range: json.range || targetRange,
          headers,
          rows,
          values: rawValues,
          rowCount: rows.length,
        },
        summary: `Read ${rows.length} rows from ${json.range || targetRange}`,
      };
    }

    if (actionId === 'append_row') {
      const targetRange = await resolveRangeWithSheetTab(
        spreadsheetId,
        String(params.range || 'A:Z'),
        token,
        fetcher,
        timeoutMs
      );
      const values = parseValuesArray(params.values);
      const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(targetRange)}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`;
      const res = await fetcher(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ values }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new Error(`Google Sheets append failed (HTTP ${res.status}): ${body.slice(0, 200)}`);
      }
      const json = (await res.json()) as {
        spreadsheetId?: string;
        updates?: { updatedRange?: string; updatedRows?: number; updatedCells?: number };
      };
      return {
        ok: true,
        data: {
          spreadsheetId: json.spreadsheetId || spreadsheetId,
          updatedRange: json.updates?.updatedRange || targetRange,
          updatedRows: json.updates?.updatedRows ?? values.length,
          updatedCells: json.updates?.updatedCells ?? 0,
        },
        summary: `Appended ${json.updates?.updatedRows ?? values.length} row(s) to ${json.updates?.updatedRange || targetRange}`,
      };
    }

    if (actionId === 'update_row') {
      const rawRange = String(params.range || '').trim();
      if (!rawRange) throw new Error('range is required for update_row.');
      const targetRange = await resolveRangeWithSheetTab(spreadsheetId, rawRange, token, fetcher, timeoutMs);
      const values = parseValuesArray(params.values);
      const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(targetRange)}?valueInputOption=USER_ENTERED`;
      const res = await fetcher(url, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ range: targetRange, majorDimension: 'ROWS', values }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new Error(`Google Sheets update failed (HTTP ${res.status}): ${body.slice(0, 200)}`);
      }
      const json = (await res.json()) as {
        spreadsheetId?: string;
        updatedRange?: string;
        updatedRows?: number;
        updatedCells?: number;
      };
      return {
        ok: true,
        data: {
          spreadsheetId: json.spreadsheetId || spreadsheetId,
          updatedRange: json.updatedRange || targetRange,
          updatedRows: json.updatedRows ?? values.length,
          updatedCells: json.updatedCells ?? 0,
        },
        summary: `Updated ${json.updatedCells ?? 0} cell(s) in ${json.updatedRange || targetRange}`,
      };
    }

    throw new Error(`Unsupported Google Sheets action "${actionId}".`);
  },

  async checkTrigger(triggerId, config, cursor, ctx) {
    if (triggerId !== 'new_row') return { events: [], nextCursor: cursor };
    const spreadsheetId = String(config.spreadsheetId || '').trim();
    if (!spreadsheetId || !pickGoogleAccessToken(ctx)) {
      return { events: [], nextCursor: cursor };
    }
    const readRes = await googleSheetsConnector.executeAction(
      'read_range',
      { spreadsheetId, range: config.range || '' },
      ctx
    );
    const rows = Array.isArray(readRes.data.rows) ? (readRes.data.rows as Array<Record<string, string>>) : [];
    const prevCount = Number(cursor || 0);
    if (!Number.isFinite(prevCount) || prevCount <= 0) {
      // First baseline poll initializes cursor without replaying historical rows
      return { events: [], nextCursor: String(rows.length) };
    }
    if (rows.length <= prevCount) {
      return { events: [], nextCursor: String(rows.length) };
    }
    const newRows = rows.slice(prevCount);
    const events = newRows.map((row, idx) => {
      const rowNumber = prevCount + idx + 2;
      return {
        eventId: `sheet_${spreadsheetId}_row_${rowNumber}`,
        payload: {
          spreadsheetId,
          range: readRes.data.range,
          rowNumber,
          row,
        },
      };
    });
    return { events, nextCursor: String(rows.length) };
  },
};
