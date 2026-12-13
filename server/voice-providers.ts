import type { UserSettings } from '../src/types.ts';

export type VoiceGender = 'female' | 'male';

export interface ResolvedVoiceSpec {
  providerId: string;
  providerLabel: string;
  voiceId: string;
  voiceLabel: string;
  gender: VoiceGender;
  language: string;
  fallbackUsed: boolean;
  fallbackReason?: string;
}

export interface VoiceProviderCatalogEntry {
  id: string;
  label: string;
  kind: 'tts' | 'live';
  configured: boolean;
  voices: Record<VoiceGender, { voiceId: string; label: string }>;
}

export interface VoiceProviderDefinition {
  id: string;
  label: string;
  kind: 'tts' | 'live';
  voices: Record<VoiceGender, { voiceId: string; label: string }>;
  isConfigured: (ctx: { hasGemini: boolean; hasOpenAiAudio: boolean }) => boolean;
}

const BUILTIN_VOICE_PROVIDERS: VoiceProviderDefinition[] = [
  {
    id: 'gemini-tts',
    label: 'Gemini TTS',
    kind: 'tts',
    voices: {
      female: { voiceId: 'Kore', label: 'Gemini Kore (Female)' },
      male: { voiceId: 'Fenrir', label: 'Gemini Fenrir (Male)' },
    },
    isConfigured: ({ hasGemini }) => hasGemini,
  },
  {
    id: 'openai-tts',
    label: 'OpenAI TTS',
    kind: 'tts',
    voices: {
      female: { voiceId: 'nova', label: 'OpenAI Nova (Female)' },
      male: { voiceId: 'onyx', label: 'OpenAI Onyx (Male)' },
    },
    isConfigured: ({ hasOpenAiAudio }) => hasOpenAiAudio,
  },
  {
    id: 'gemini-live',
    label: 'Gemini Live',
    kind: 'live',
    voices: {
      female: { voiceId: 'Zephyr', label: 'Gemini Live Zephyr (Female)' },
      male: { voiceId: 'Fenrir', label: 'Gemini Live Fenrir (Male)' },
    },
    isConfigured: ({ hasGemini }) => hasGemini,
  },
];

const customVoiceProviders: VoiceProviderDefinition[] = [];

/**
 * Registers an additional voice provider into the runtime catalog so new TTS
 * or Live voice engines can be added without modifying caller code.
 */
export function registerVoiceProvider(provider: VoiceProviderDefinition): void {
  const existingIdx = customVoiceProviders.findIndex((p) => p.id === provider.id);
  if (existingIdx >= 0) {
    customVoiceProviders[existingIdx] = provider;
  } else {
    customVoiceProviders.push(provider);
  }
}

export function listRegisteredVoiceProviders(): VoiceProviderDefinition[] {
  return [...BUILTIN_VOICE_PROVIDERS, ...customVoiceProviders];
}

export function normalizeVoiceGender(raw: unknown, fallback: VoiceGender = 'female'): VoiceGender {
  if (raw === 'male') return 'male';
  if (raw === 'female') return 'female';
  return fallback;
}

export function resolveVoiceForProvider(
  providerId: string,
  gender: VoiceGender,
  language = 'en-US'
): ResolvedVoiceSpec {
  const def = listRegisteredVoiceProviders().find((p) => p.id === providerId);
  if (!def) {
    return {
      providerId,
      providerLabel: providerId,
      voiceId: gender === 'male' ? 'Fenrir' : 'Kore',
      voiceLabel: gender === 'male' ? 'Default Male Voice' : 'Default Female Voice',
      gender,
      language,
      fallbackUsed: true,
      fallbackReason: `Unknown voice provider "${providerId}"; using standard ${gender} preset.`,
    };
  }
  const chosen = def.voices[gender];
  return {
    providerId: def.id,
    providerLabel: def.label,
    voiceId: chosen.voiceId,
    voiceLabel: chosen.label,
    gender,
    language,
    fallbackUsed: false,
  };
}

export function getVoiceProviderCatalog(ctx: {
  hasGemini: boolean;
  hasOpenAiAudio: boolean;
  settings?: Pick<UserSettings, 'voiceGender' | 'voiceLang' | 'ttsEngine'>;
}): {
  providers: VoiceProviderCatalogEntry[];
  activeTts: ResolvedVoiceSpec | null;
  activeLive: ResolvedVoiceSpec | null;
} {
  const gender = normalizeVoiceGender(ctx.settings?.voiceGender, 'female');
  const lang = ctx.settings?.voiceLang || 'en-US';
  const providers: VoiceProviderCatalogEntry[] = listRegisteredVoiceProviders().map((p) => ({
    id: p.id,
    label: p.label,
    kind: p.kind,
    configured: p.isConfigured(ctx),
    voices: {
      female: { ...p.voices.female },
      male: { ...p.voices.male },
    },
  }));

  // Prefer Gemini TTS when Gemini is available (consistent across English, Bengali & mixed speech),
  // otherwise OpenAI TTS when available.
  const ttsProvider =
    providers.find((p) => p.kind === 'tts' && p.id === 'gemini-tts' && p.configured) ||
    providers.find((p) => p.kind === 'tts' && p.configured) ||
    null;
  const liveProvider = providers.find((p) => p.kind === 'live' && p.configured) || null;

  return {
    providers,
    activeTts: ttsProvider ? resolveVoiceForProvider(ttsProvider.id, gender, lang) : null,
    activeLive: liveProvider ? resolveVoiceForProvider(liveProvider.id, gender, lang) : null,
  };
}
