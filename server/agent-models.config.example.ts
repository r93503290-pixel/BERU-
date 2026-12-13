/**
 * Default-agent models template.
 * Copy this file to `server/agent-models.config.ts` (gitignored) or configure keys
 * directly in the app's API Manager or environment Secrets (`GEMINI_API_KEY`, `OPENAI_API_KEY`).
 * NEVER paste or commit live API keys into this example file.
 */
export const AGENT_MODELS = {
  primary: {
    vendor: 'google',
    apiKey: process.env.GEMINI_AGENT_API_KEY || '',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    defaultModel: process.env.GEMINI_AGENT_MODEL || '🔑SET_GEMINI_MODEL_NAME_HERE',
  },
  backup: {
    vendor: 'openai',
    apiKey: process.env.OPENAI_AGENT_API_KEY || '',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: process.env.OPENAI_AGENT_MODEL || '🔑SET_OPENAI_MODEL_NAME_HERE',
  },
} as const;

/**
 * Which model family to try first per kind of question.
 * Keys: general | coding | search | analysis | creative | tool_call | vision | translation
 */
export type AgentFamily = 'google' | 'openai';
export const AGENT_ROUTING_TABLE: Record<string, AgentFamily[]> = {
  general: ['google', 'openai'],
  coding: ['google', 'openai'],
  search: ['google', 'openai'],
  analysis: ['google', 'openai'],
  creative: ['google', 'openai'],
  tool_call: ['google', 'openai'],
  vision: ['google', 'openai'],
  translation: ['google', 'openai'],
};
