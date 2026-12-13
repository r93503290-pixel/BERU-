process.env.BERU_DB_PATH = ':memory:';
process.env.MASTER_KEY = 'beru-test-master-key-minimum-32-bytes!!';
process.env.GEMINI_AGENT_API_KEY = 'test-gemini-key-value';
process.env.OPENAI_AGENT_API_KEY = 'test-openai-key-value';

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isConfiguredValue, routeAgentCandidates } from '../server/agent-router.ts';

const gemini = { id: 'agent:primary', vendor: 'google', name: 'Gemini', capabilities: ['chat', 'vision'], dedicated: true };
const openai = { id: 'agent:backup', vendor: 'openai', name: 'OpenAI', capabilities: ['chat', 'vision'], dedicated: true };
const textOnly = { id: 'helper', vendor: 'deepseek', name: 'DeepSeek', capabilities: ['chat'], dedicated: false };
const healthy = () => true;
const table = { general: ['google', 'openai'], coding: ['openai', 'google'], vision: ['google', 'openai'] };

describe('agent router', () => {
  it('treats placeholders and empty values as not configured', () => {
    assert.equal(isConfiguredValue('🔑PASTE_GEMINI_KEY_HERE'), false);
    assert.equal(isConfiguredValue('   '), false);
    assert.equal(isConfiguredValue(undefined), false);
    assert.equal(isConfiguredValue('real-looking-key'), true);
  });

  it('puts Gemini first, OpenAI second by default', () => {
    const out = routeAgentCandidates([openai, gemini], { intent: 'general', isHealthy: healthy, table });
    assert.deepEqual(out.map((c) => c.id), ['agent:primary', 'agent:backup']);
  });

  it('follows the owner routing table for coding', () => {
    const out = routeAgentCandidates([gemini, openai], { intent: 'coding', isHealthy: healthy, table });
    assert.equal(out[0].id, 'agent:backup');
    assert.match(out[0].reason, /routing table/);
  });

  it('keeps dedicated models ahead of API Manager helpers', () => {
    const out = routeAgentCandidates([textOnly, gemini, openai], { intent: 'general', isHealthy: healthy, table });
    assert.equal(out[2].id, 'helper');
  });

  it('excludes candidates without vision when an image is present', () => {
    const out = routeAgentCandidates([textOnly, gemini], { intent: 'general', hasImage: true, isHealthy: healthy, table });
    assert.deepEqual(out.map((c) => c.id), ['agent:primary']);
  });

  it('moves a cooling-down model to last resort and says why', () => {
    const out = routeAgentCandidates([gemini, openai], {
      intent: 'general',
      isHealthy: (id) => id !== 'agent:primary',
      table,
    });
    assert.equal(out[0].id, 'agent:backup');
    assert.match(out[1].reason, /cooling down/);
  });
});

describe('default agent chain', () => {
  it('uses the dedicated models and never exposes key material in status', async () => {
    const ai = await import('../server/ai.ts');
    const status = ai.getDedicatedAgentStatus();
    assert.equal(status.primary.configured, true);
    assert.equal(status.backup.configured, true);
    assert.ok(!JSON.stringify(status).includes('test-gemini-key-value'));
    assert.ok(!JSON.stringify(status).includes('test-openai-key-value'));
    const chain = ai.getDedicatedAgentCandidates();
    assert.deepEqual(chain.map((c) => c.provider.id), ['agent:primary', 'agent:backup']);
  });
});
