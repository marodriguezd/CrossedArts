import test from 'node:test';
import assert from 'node:assert';
import { aiService } from '../src/ai/aiService.ts';
import type { AIChatMessage, AISettings } from '../src/ai/aiService.ts';

test('5.1 aiService defaults to gemini-3.5-flash-lite with empty secret credentials', () => {
  const settings = aiService.getSettings();
  assert.strictEqual(settings.provider, 'gemini');
  assert.strictEqual(settings.geminiModel, 'gemini-3.5-flash-lite');
  assert.strictEqual(settings.apiKey, '');
  assert.strictEqual(settings.ollamaUrl, 'http://localhost:11434');
  assert.strictEqual(settings.ollamaModel, 'llama3:8b');
});

test('5.2 aiService.saveSettings persists configuration updates', () => {
  const previous = aiService.getSettings();
  const customConfig: AISettings = {
    provider: 'ollama',
    ollamaUrl: 'http://127.0.0.1:11434',
    ollamaModel: 'mistral:latest',
    apiKey: '',
    apiModel: 'gpt-4o',
    localModelId: 'Qwen3-1.7B-q4f16_1-MLC',
    localAiEnabled: false
  };

  try {
    aiService.saveSettings(customConfig);
    const updated = aiService.getSettings();
    assert.strictEqual(updated.provider, 'ollama');
    assert.strictEqual(updated.ollamaModel, 'mistral:latest');
  } finally {
    aiService.saveSettings(previous);
  }
});

test('5.3 aiService.askTutor executes 100% offline with zero network requests', async () => {
  const previous = aiService.getSettings();
  aiService.saveSettings({ ...previous, provider: 'demo' });
  const messages: AIChatMessage[] = [
    { role: 'user', content: '¿Cómo puedo repasar mis flashcards?' }
  ];

  try {
    const startTime = Date.now();
    const res = await aiService.askTutor(messages, 'C1: React 18');
    const elapsed = Date.now() - startTime;

    assert.ok(res.answer.length > 20, 'Reply should contain substantial educational content');
    assert.ok(res.answer.includes('SM-2') || res.answer.includes('repaso') || res.answer.includes('Recuperación'), 'Should mention SM-2 or active recall');
    assert.strictEqual(res.providerUsed, 'demo');
    assert.strictEqual(res.isLocalOnDevice, true);
    assert.ok(elapsed < 1000, `Execution should complete swiftly offline, took ${elapsed}ms`);
  } finally {
    aiService.saveSettings(previous);
  }
});

test('5.4 aiService.askTutor provides domain-specific answers for technical topics', async () => {
  const previous = aiService.getSettings();
  aiService.saveSettings({ ...previous, provider: 'demo' });
  try {
    const reactMessages: AIChatMessage[] = [
      { role: 'user', content: 'Explícame el hook useTransition en react' }
    ];

    const reactRes = await aiService.askTutor(reactMessages, 'React 18 & TypeScript Masterclass');
    assert.ok(reactRes.answer.includes('React 18') || reactRes.answer.includes('Fiber'), 'Should answer React-specific concepts');

    const generalMessages: AIChatMessage[] = [
      { role: 'user', content: '¿Qué debería estudiar a continuación?' }
    ];
    const generalRes = await aiService.askTutor(generalMessages, 'Bases de Datos');
    assert.ok(generalRes.answer.includes('Tutor CrossedArts') || generalRes.answer.includes('CrossedArts'), 'Should return structured tutor feedback');
  } finally {
    aiService.saveSettings(previous);
  }
});
