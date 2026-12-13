process.env.BERU_DB_PATH = ':memory:';
process.env.MASTER_KEY = 'beru-test-master-key-minimum-32-bytes!!';

import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { createApp } from '../server.ts';
import { closeDb, getDb } from '../server/db.ts';
import { attachLiveVoiceWebSocket } from '../server/live-voice.ts';
import {
  getVoiceProviderCatalog,
  normalizeVoiceGender,
  registerVoiceProvider,
  resolveVoiceForProvider,
} from '../server/voice-providers.ts';

let server: http.Server;
let baseUrl = '';
let userToken = '';
let userId = '';

describe('Voice gender registry, settings persistence, and Live Conversation history sync', () => {
  before(async () => {
    getDb();
    const app = createApp();
    server = http.createServer(app);
    attachLiveVoiceWebSocket(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Failed to bind test server');
    baseUrl = `http://127.0.0.1:${addr.port}`;

    const regRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Voice Sync Tester',
        email: 'voicesync@beru.local',
        password: 'TestPassword123!',
      }),
    });
    const regData = (await regRes.json()) as { token?: string; user?: { id: string } };
    assert.equal(regRes.status, 201);
    assert.ok(regData.token);
    userToken = regData.token;
    userId = regData.user?.id || '';
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    closeDb();
  });

  it('maps Male and Female voices to distinct authentic identifiers per provider and supports extension', () => {
    assert.equal(normalizeVoiceGender('male'), 'male');
    assert.equal(normalizeVoiceGender('female'), 'female');
    assert.equal(normalizeVoiceGender('invalid', 'female'), 'female');

    const gTtsMale = resolveVoiceForProvider('gemini-tts', 'male', 'en-US');
    const gTtsFemale = resolveVoiceForProvider('gemini-tts', 'female', 'bn-BD');
    assert.equal(gTtsMale.voiceId, 'Fenrir');
    assert.equal(gTtsFemale.voiceId, 'Kore');
    assert.notEqual(gTtsMale.voiceId, gTtsFemale.voiceId);
    assert.equal(gTtsMale.fallbackUsed, false);

    const oTtsMale = resolveVoiceForProvider('openai-tts', 'male', 'en-US');
    const oTtsFemale = resolveVoiceForProvider('openai-tts', 'female', 'en-US');
    assert.equal(oTtsMale.voiceId, 'onyx');
    assert.equal(oTtsFemale.voiceId, 'nova');
    assert.notEqual(oTtsMale.voiceId, oTtsFemale.voiceId);

    const gLiveMale = resolveVoiceForProvider('gemini-live', 'male', 'bn-BD');
    const gLiveFemale = resolveVoiceForProvider('gemini-live', 'female', 'bn-BD');
    assert.equal(gLiveMale.voiceId, 'Fenrir');
    assert.equal(gLiveFemale.voiceId, 'Zephyr');
    assert.notEqual(gLiveMale.voiceId, gLiveFemale.voiceId);

    // Extensible future provider registration
    registerVoiceProvider({
      id: 'elevenlabs-test',
      label: 'ElevenLabs Test',
      kind: 'tts',
      voices: {
        female: { voiceId: 'Rachel', label: 'ElevenLabs Rachel (Female)' },
        male: { voiceId: 'Adam', label: 'ElevenLabs Adam (Male)' },
      },
      isConfigured: () => true,
    });
    const customResolved = resolveVoiceForProvider('elevenlabs-test', 'male', 'bn-BD');
    assert.equal(customResolved.voiceId, 'Adam');
    assert.equal(customResolved.gender, 'male');

    const catalog = getVoiceProviderCatalog({
      hasGemini: true,
      hasOpenAiAudio: true,
      settings: { voiceGender: 'male', voiceLang: 'bn-BD', ttsEngine: 'auto' },
    });
    assert.ok(catalog.providers.some((p) => p.id === 'elevenlabs-test'));
    assert.equal(catalog.activeTts?.voiceId, 'Fenrir');
    assert.equal(catalog.activeLive?.voiceId, 'Fenrir');
  });

  it('persists Male/Female voice settings across requests and reflects them immediately in /api/voice/status', async () => {
    const putMale = await fetch(`${baseUrl}/api/settings`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userToken}`,
      },
      body: JSON.stringify({
        voiceGender: 'male',
        voiceLang: 'bn-BD',
        ttsEngine: 'cloud',
        sttEngine: 'server',
      }),
    });
    assert.equal(putMale.status, 200);
    const maleBody = (await putMale.json()) as { settings: { voiceGender: string; voiceLang: string } };
    assert.equal(maleBody.settings.voiceGender, 'male');
    assert.equal(maleBody.settings.voiceLang, 'bn-BD');

    const bootRes = await fetch(`${baseUrl}/api/bootstrap`, {
      headers: { Authorization: `Bearer ${userToken}` },
    });
    assert.equal(bootRes.status, 200);
    const bootData = (await bootRes.json()) as { settings: { voiceGender: string; voiceLang: string } };
    assert.equal(bootData.settings.voiceGender, 'male');
    assert.equal(bootData.settings.voiceLang, 'bn-BD');

    const statusMaleRes = await fetch(`${baseUrl}/api/voice/status`, {
      headers: { Authorization: `Bearer ${userToken}` },
    });
    assert.equal(statusMaleRes.status, 200);
    const statusMale = (await statusMaleRes.json()) as {
      providers?: Array<{ id: string }>;
      activeTts?: { gender: string; voiceId: string } | null;
      activeLive?: { gender: string; voiceId: string } | null;
    };
    assert.ok(Array.isArray(statusMale.providers));
    if (statusMale.activeTts) {
      assert.equal(statusMale.activeTts.gender, 'male');
      assert.equal(statusMale.activeTts.voiceId, 'Fenrir');
    }
    if (statusMale.activeLive) {
      assert.equal(statusMale.activeLive.gender, 'male');
      assert.equal(statusMale.activeLive.voiceId, 'Fenrir');
    }

    // Switch back to female and confirm immediate update
    const putFemale = await fetch(`${baseUrl}/api/settings`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userToken}`,
      },
      body: JSON.stringify({ voiceGender: 'female', voiceLang: 'en-US' }),
    });
    assert.equal(putFemale.status, 200);

    const statusFemaleRes = await fetch(`${baseUrl}/api/voice/status`, {
      headers: { Authorization: `Bearer ${userToken}` },
    });
    const statusFemale = (await statusFemaleRes.json()) as {
      activeTts?: { gender: string; voiceId: string } | null;
      activeLive?: { gender: string; voiceId: string } | null;
    };
    if (statusFemale.activeTts) {
      assert.equal(statusFemale.activeTts.gender, 'female');
      assert.equal(statusFemale.activeTts.voiceId, 'Kore');
    }
    if (statusFemale.activeLive) {
      assert.equal(statusFemale.activeLive.gender, 'female');
      assert.equal(statusFemale.activeLive.voiceId, 'Zephyr');
    }
  });

  it('persists live voice turns (English, Bengali, mixed Bn-En) immediately, deduplicates retries, and mixes voice + text cleanly', async () => {
    // 1. Turn 1: English spoken turn creates conversation
    const t1Res = await fetch(`${baseUrl}/api/live/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userToken}`,
      },
      body: JSON.stringify({
        clientTurnId: 'turn_en_1',
        userText: 'Check my sprint notes for today',
        assistantText: 'You have two tasks left: voice testing and UI verification.',
        inputMode: 'voice',
        engine: 'gemini-live',
        voiceGender: 'male',
        voiceLang: 'en-US',
        voiceLabel: 'Gemini Live Fenrir (Male)',
      }),
    });
    assert.equal(t1Res.status, 200);
    const t1 = (await t1Res.json()) as {
      conversationId: string;
      deduplicated?: boolean;
      userMessage: { id: string; role: string; input_mode: string; content: string; created_at: string };
      assistantMessage: { id: string; role: string; input_mode: string; content: string; created_at: string };
    };
    assert.ok(t1.conversationId);
    assert.equal(t1.deduplicated, false);
    assert.equal(t1.userMessage.role, 'user');
    assert.equal(t1.userMessage.input_mode, 'voice');
    assert.equal(t1.assistantMessage.role, 'assistant');
    assert.equal(t1.assistantMessage.input_mode, 'voice');
    assert.ok(t1.userMessage.created_at < t1.assistantMessage.created_at);

    // 2. Idempotent retry with identical clientTurnId must NOT duplicate rows
    const retryRes = await fetch(`${baseUrl}/api/live/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userToken}`,
      },
      body: JSON.stringify({
        conversationId: t1.conversationId,
        clientTurnId: 'turn_en_1',
        userText: 'Check my sprint notes for today',
        assistantText: 'You have two tasks left: voice testing and UI verification.',
        inputMode: 'voice',
      }),
    });
    assert.equal(retryRes.status, 200);
    const retryData = (await retryRes.json()) as { deduplicated?: boolean; userMessage: { id: string } };
    assert.equal(retryData.deduplicated, true);
    assert.equal(retryData.userMessage.id, t1.userMessage.id);

    // 3. Turn 2: Bengali spoken turn appended to same conversation
    const t2Res = await fetch(`${baseUrl}/api/live/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userToken}`,
      },
      body: JSON.stringify({
        conversationId: t1.conversationId,
        clientTurnId: 'turn_bn_2',
        userText: 'আজকে আমার কোডিং প্রজেক্ট শেষ করতে হবে',
        assistantText: 'ঠিক আছে, আমরা ধাপে ধাপে বাকি কাজগুলো শেষ করব।',
        inputMode: 'voice',
        engine: 'gemini-live',
        voiceGender: 'male',
        voiceLang: 'bn-BD',
      }),
    });
    assert.equal(t2Res.status, 200);

    // 4. Turn 3: Mixed Bengali-English typed turn inside Live Mode (inputMode: 'text')
    const t3Res = await fetch(`${baseUrl}/api/live/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userToken}`,
      },
      body: JSON.stringify({
        conversationId: t1.conversationId,
        clientTurnId: 'turn_mix_3',
        userText: 'Project টা deploy করার আগে tests run করব',
        assistantText: 'অবশ্যই, আগে npm test চালানো যাক।',
        inputMode: 'text',
        engine: 'turn',
        voiceGender: 'male',
        voiceLang: 'bn-BD',
      }),
    });
    assert.equal(t3Res.status, 200);

    // 5. Simulate restart / history reload via GET /api/conversations/:id
    const convRes = await fetch(`${baseUrl}/api/conversations/${encodeURIComponent(t1.conversationId)}`, {
      headers: { Authorization: `Bearer ${userToken}` },
    });
    assert.equal(convRes.status, 200);
    const convData = (await convRes.json()) as {
      conversation: {
        id: string;
        messages: Array<{
          id: string;
          role: 'user' | 'assistant';
          content: string;
          input_mode: 'voice' | 'text';
          voice_meta?: { voiceGender?: string; voiceLang?: string };
          created_at: string;
        }>;
      };
    };

    const msgs = convData.conversation.messages;
    assert.equal(msgs.length, 6, 'Expected exactly 3 turns (6 messages) with zero duplicates');
    assert.deepEqual(
      msgs.map((m) => [m.role, m.input_mode]),
      [
        ['user', 'voice'],
        ['assistant', 'voice'],
        ['user', 'voice'],
        ['assistant', 'voice'],
        ['user', 'text'],
        ['assistant', 'voice'],
      ]
    );
    assert.equal(msgs[2].content, 'আজকে আমার কোডিং প্রজেক্ট শেষ করতে হবে');
    assert.equal(msgs[4].content, 'Project টা deploy করার আগে tests run করব');
    assert.equal(msgs[1].voice_meta?.voiceGender, 'male');

    // Strict chronological timestamps
    for (let i = 1; i < msgs.length; i += 1) {
      assert.ok(msgs[i - 1].created_at <= msgs[i].created_at);
    }

    // 6. Incognito live turn must never persist to SQLite
    const countBefore = (
      getDb().prepare('SELECT COUNT(*) AS c FROM messages WHERE user_id = ?').get(userId) as { c: number }
    ).c;
    const incRes = await fetch(`${baseUrl}/api/live/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userToken}`,
      },
      body: JSON.stringify({
        clientTurnId: 'turn_incognito_1',
        userText: 'Secret incognito voice test',
        assistantText: 'Not saved.',
        inputMode: 'voice',
        incognito: true,
      }),
    });
    assert.equal(incRes.status, 200);
    const incBody = (await incRes.json()) as { incognito?: boolean };
    assert.equal(incBody.incognito, true);
    const countAfter = (
      getDb().prepare('SELECT COUNT(*) AS c FROM messages WHERE user_id = ?').get(userId) as { c: number }
    ).c;
    assert.equal(countAfter, countBefore);
  });
});
