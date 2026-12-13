import type http from 'node:http';
import { Modality, ThinkingLevel, type LiveServerMessage } from '@google/genai';
import { WebSocketServer, WebSocket } from 'ws';
import { hashToken } from './crypto.ts';
import { ensureUserSettings, getDb, getSessionAuth, recordUsage } from './db.ts';
import { isAllowedWebSocketOrigin, parseCookies } from './security.ts';
import { buildSystemPrompt, formatAiError, getGeminiLiveClient, searchRelevantMemories } from './ai.ts';
import { normalizeVoiceGender, resolveVoiceForProvider } from './voice-providers.ts';

const activeLiveWss = new Set<WebSocketServer>();

const REALTIME_VOICE_SYSTEM_ADDENDUM = [
  'REAL-TIME CONVERSATIONAL VOICE MODE:',
  '- Speak in short, natural sentences matching the user’s mood and energy. Start answering immediately with no long introductions.',
  '- Dynamically adapt to user interruptions (barge-in): if cut off mid-sentence, stop immediately and listen/respond directly to the new input without apologies or repeating prior text.',
  '- Output plain conversational prose only: NO markdown headings, asterisks, bullet symbols, emojis, symbols, or code read aloud.',
  '- Read numbers, dates, and English technical or app terms inside Bengali sentences naturally as spoken aloud.',
].join('\n');

function loadConversationContextSummary(userId: string, conversationId: string): string {
  if (!conversationId) return '';
  try {
    const db = getDb();
    const conv = db
      .prepare('SELECT id, title FROM conversations WHERE id = ? AND user_id = ?')
      .get(conversationId, userId) as { id: string; title: string } | undefined;
    if (!conv) return '';
    const rows = db
      .prepare(
        'SELECT role, content FROM messages WHERE conversation_id = ? AND user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 10'
      )
      .all(conversationId, userId) as Array<{ role: string; content: string }>;
    if (!rows.length) return '';
    const ordered = rows.reverse();
    const formatted = ordered
      .map((r) => `${r.role === 'user' ? 'User' : 'Assistant'}: ${String(r.content || '').trim().slice(0, 360)}`)
      .filter(Boolean)
      .join('\n');
    return formatted ? `ACTIVE CHAT CONTEXT (${conv.title || 'Current Thread'}):\n${formatted}` : '';
  } catch {
    return '';
  }
}

export function attachLiveVoiceWebSocket(httpServer: http.Server): WebSocketServer {
  const wss = new WebSocketServer({ noServer: true });
  activeLiveWss.add(wss);

  httpServer.on('upgrade', (req, socket, head) => {
    let url: URL;
    try {
      url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    } catch {
      return;
    }

    if (url.pathname !== '/ws/live') {
      return;
    }

    if (!isAllowedWebSocketOrigin(req)) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }

    const cookies = parseCookies(typeof req.headers.cookie === 'string' ? req.headers.cookie : undefined);
    const authHeader = typeof req.headers.authorization === 'string' ? req.headers.authorization : '';
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const queryToken = url.searchParams.get('token')?.trim() || '';
    const token = bearer || cookies.beru_session || queryToken;

    if (!token) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }

    const auth = getSessionAuth(hashToken(token));
    if (!auth) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }

    wss.handleUpgrade(req, socket, head, async (clientWs) => {
      const userId = auth.user.id;
      const liveEntry = getGeminiLiveClient(userId);
      if (!liveEntry) {
        if (clientWs.readyState === WebSocket.OPEN) {
          clientWs.send(
            JSON.stringify({
              type: 'error',
              error: 'Gemini Live requires GEMINI_API_KEY or a Gemini key in API Manager.',
              fallbackRecommended: true,
            })
          );
          clientWs.close(1008, 'Gemini Live unavailable');
        }
        return;
      }

      const settings = ensureUserSettings(userId);
      const genderParam = url.searchParams.get('gender');
      const langParam = url.searchParams.get('lang')?.trim();
      const conversationId = url.searchParams.get('conversationId')?.trim() || '';
      const incognito = url.searchParams.get('incognito') === '1';
      const voiceGender = normalizeVoiceGender(genderParam, normalizeVoiceGender(settings.voiceGender, 'female'));
      const voiceLang = langParam || settings.voiceLang || 'en-US';
      const voiceSpec = resolveVoiceForProvider('gemini-live', voiceGender, voiceLang);
      const voiceName = voiceSpec.voiceId;
      const silentMemories =
        !incognito && settings.memoryEnabled !== false
          ? searchRelevantMemories(userId, '', { limit: 6 }).map((m) => m.content)
          : [];
      const baseInstruction = buildSystemPrompt(
        { ...settings, voiceLang, voiceGender },
        silentMemories,
        {
          voiceMode: true,
          incognito,
          memoryEnabled: settings.memoryEnabled,
          directMode: Boolean(settings.directMode || settings.rawMode),
          reasoning: false,
          intent: 'general',
        }
      );
      const threadContext = loadConversationContextSummary(userId, conversationId);
      const langGuidance = `Preferred voice language: ${voiceLang}. Support English, Bengali (বাংলা), and natural Bengali-English mixing seamlessly.`;
      const systemInstruction = [baseInstruction, REALTIME_VOICE_SYSTEM_ADDENDUM, langGuidance, threadContext]
        .filter(Boolean)
        .join('\n\n');

      let session: Awaited<ReturnType<typeof liveEntry.client.live.connect>> | null = null;
      let closed = false;
      const startedAt = Date.now();
      let audioFramesIn = 0;

      const safeSend = (payload: Record<string, unknown>) => {
        if (closed || clientWs.readyState !== WebSocket.OPEN) return;
        try {
          clientWs.send(JSON.stringify(payload));
        } catch {
          // ignore closed write
        }
      };

      const cleanup = () => {
        if (closed) return;
        closed = true;
        try {
          session?.close();
        } catch {
          // ignore
        }
        session = null;
        if (audioFramesIn > 0) {
          try {
            recordUsage(userId, {
              providerName: 'Gemini Live',
              model: 'gemini-4-live',
              action: 'live_voice_ws',
              latencyMs: Date.now() - startedAt,
              tokensIn: audioFramesIn,
              tokensOut: 1,
            });
          } catch {
            // ignore stats error
          }
        }
      };

      clientWs.on('close', cleanup);
      clientWs.on('error', cleanup);

      clientWs.on('message', (raw) => {
        if (closed) return;
        try {
          const msg = JSON.parse(String(raw)) as {
            type?: string;
            data?: string;
            mimeType?: string;
            text?: string;
            ts?: number;
            systemInstruction?: string;
          };
          if (msg.type === 'ping') {
            safeSend({ type: 'pong', ts: msg.ts, serverTime: Date.now() });
            return;
          }
          if (!session) return;
          if (msg.type === 'audio' && typeof msg.data === 'string' && msg.data.length > 0) {
            audioFramesIn++;
            session.sendRealtimeInput({
              audio: { data: msg.data, mimeType: msg.mimeType || 'audio/pcm;rate=16000' },
            });
            return;
          }
          if (msg.type === 'video' && typeof msg.data === 'string' && msg.data.length > 0) {
            session.sendRealtimeInput({
              video: { data: msg.data, mimeType: msg.mimeType || 'image/jpeg' },
            });
            return;
          }
          if (msg.type === 'text' && typeof msg.text === 'string' && msg.text.trim()) {
            session.sendRealtimeInput({ text: msg.text.trim() });
            return;
          }
          if (msg.type === 'context_update' && typeof msg.systemInstruction === 'string' && msg.systemInstruction.trim()) {
            session.sendContextUpdate({
              systemInstruction: [systemInstruction, msg.systemInstruction.trim()].join('\n\n'),
            });
          }
        } catch {
          // ignore malformed client frame
        }
      });

      try {
        session = await liveEntry.client.live.connect({
          model: 'gemini-4-live',
          config: {
            responseModalities: [Modality.AUDIO],
            thinkingConfig: {
              thinkingLevel: ThinkingLevel.MINIMAL,
            },
            inputAudioTranscription: {},
            outputAudioTranscription: {},
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: { voiceName },
              },
            },
            systemInstruction,
          },
          callbacks: {
            onmessage: (message: LiveServerMessage) => {
              const content = message.serverContent;
              if (!content) return;

              if (content.interimInputTranscription?.text) {
                safeSend({
                  type: 'interim_input_transcript',
                  text: content.interimInputTranscription.text,
                });
              }
              if (content.inputTranscription?.text || content.inputTranscription?.finished) {
                safeSend({
                  type: 'input_transcript',
                  text: content.inputTranscription.text || '',
                  finished: Boolean(content.inputTranscription.finished),
                });
              }
              if (content.outputTranscription?.text || content.outputTranscription?.finished) {
                safeSend({
                  type: 'output_transcript',
                  text: content.outputTranscription.text || '',
                  finished: Boolean(content.outputTranscription.finished),
                });
              }
              for (const part of content.modelTurn?.parts ?? []) {
                if (part.inlineData?.data) {
                  safeSend({
                    type: 'audio',
                    data: part.inlineData.data,
                    mimeType: part.inlineData.mimeType || 'audio/pcm;rate=24000',
                  });
                } else if (part.text && !(part as { thought?: boolean }).thought) {
                  safeSend({ type: 'text', text: part.text });
                }
              }
              if (content.interrupted) {
                safeSend({ type: 'interrupted' });
              }
              if (content.generationComplete) {
                safeSend({ type: 'generation_complete' });
              }
              if (content.turnComplete) {
                safeSend({
                  type: 'turn_complete',
                  interactionStatus: content.interactionStatus,
                });
              }
            },
            onerror: (err: unknown) => {
              safeSend({
                type: 'error',
                error: formatAiError(err),
                fallbackRecommended: true,
              });
            },
            onclose: (ev?: { code?: number; reason?: string }) => {
              if (!closed && ev?.code && ev.code !== 1000 && ev.code !== 1001) {
                safeSend({
                  type: 'error',
                  error: ev.reason || `Gemini Live session closed (code ${ev.code}).`,
                  fallbackRecommended: true,
                });
              }
              if (!closed && clientWs.readyState === WebSocket.OPEN) {
                try {
                  clientWs.close(1000, 'Live session ended');
                } catch {
                  // ignore
                }
              }
              cleanup();
            },
          },
        });

        if (closed) {
          try {
            session.close();
          } catch {
            // ignore
          }
          return;
        }

        safeSend({
          type: 'ready',
          model: 'gemini-4-live',
          voiceName,
          voiceGender,
          voiceLabel: voiceSpec.voiceLabel,
          voiceLang,
          source: liveEntry.source,
          hasThreadContext: Boolean(threadContext),
        });
      } catch (err) {
        safeSend({
          type: 'error',
          error: formatAiError(err),
          fallbackRecommended: true,
        });
        try {
          clientWs.close(1011, 'Gemini Live setup failed');
        } catch {
          // ignore
        }
        cleanup();
        return;
      }
    });
  });

  httpServer.once('close', () => {
    activeLiveWss.delete(wss);
    try {
      wss.close();
    } catch {
      // ignore
    }
  });

  return wss;
}
