import test from 'node:test';
import assert from 'node:assert/strict';
import { aiService, DEFAULT_GEMINI_MODEL } from '../src/ai/aiService.ts';
import * as geminiProviderModule from '../src/ai/providers/geminiProvider.ts';
import {
  GeminiProviderStrategy,
  resolveGeminiEndpoint,
  resolveVertexExpressEndpoint,
  buildGeminiRequestBody,
  extractGeminiReplyText
} from '../src/ai/providers/geminiProvider.ts';
import { buildRagContext } from '../src/lib/localRag/contextBuilder.ts';
import proxyWorker from '../../workers/gemini-proxy/src/index.ts';

function makeReq(overrides: Partial<Parameters<GeminiProviderStrategy['execute']>[0]> = {}) {
  const ragContext = buildRagContext([]);
  return {
    messages: [{ role: 'user' as const, content: '¿Qué es el algoritmo SM-2?' }],
    combinedContext: 'Repaso espaciado SM-2 con factor de facilidad >= 1.30.',
    settings: aiService.getSettings(),
    ragContext,
    hasSubstantiveContext: true,
    retrievalMode: 'lexical' as const,
    ...overrides
  };
}

test('GEM-1: default settings use gemini and gemini-3.5-flash-lite with empty secret key', () => {
  const settings = aiService.getSettings();
  assert.equal(DEFAULT_GEMINI_MODEL, 'gemini-3.5-flash-lite');
  assert.equal(settings.provider, 'gemini');
  assert.equal(settings.geminiModel, 'gemini-3.5-flash-lite');
  assert.equal(settings.apiKey, '');
  // No hay clave demo integrada: el proveedor ya no expone ningún lector de
  // clave desde el entorno del build (antes `VITE_GEMINI_API_KEY` quedaba
  // incrustada en el bundle público). Si alguien lo reintroduce, este test
  // lo caza por el nombre de la exportación.
  assert.equal('readEnvGeminiApiKey' in geminiProviderModule, false);
  assert.equal('hasBuiltInGeminiDemoKey' in geminiProviderModule, false);
});

test('GEM-2: resolveGeminiEndpoint uses v1beta primary for AQ.* and AIza* and provides Vertex Express fallback URL', () => {
  assert.equal(
    resolveGeminiEndpoint('AQ.fake-express-key', 'gemini-3.5-flash-lite'),
    'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent'
  );
  assert.equal(
    resolveGeminiEndpoint('AIza-fake-studio-key', 'gemini-3.5-flash-lite'),
    'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent'
  );
  assert.equal(
    resolveVertexExpressEndpoint('gemini-3.5-flash-lite'),
    'https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-3.5-flash-lite:generateContent'
  );
});

test('GEM-3: buildGeminiRequestBody formats systemInstruction without role and extractGeminiReplyText skips thought parts', () => {
  const body = buildGeminiRequestBody(
    [
      { role: 'system', content: 'Instrucción extra del tutor' },
      { role: 'assistant', content: '¡Hola! Soy tu tutor pedagógico de CrossedArts.' },
      { role: 'user', content: 'Primera duda' },
      { role: 'user', content: 'Seguimiento inmediato' },
      { role: 'assistant', content: 'Respuesta modelo' },
      { role: 'user', content: 'Segunda duda' }
    ],
    'Material sobre grafos de conocimiento.'
  );

  assert.equal('role' in (body.systemInstruction as Record<string, unknown>), false);
  assert.ok(body.systemInstruction.parts[0].text.includes('Instrucción extra del tutor'));
  assert.ok(body.systemInstruction.parts[0].text.includes('Material sobre grafos de conocimiento.'));

  assert.equal(body.contents.length, 3);
  assert.equal(body.contents[0].role, 'user');
  assert.equal(body.contents[0].parts[0].text, 'Primera duda\n\nSeguimiento inmediato');
  assert.equal(body.contents[1].role, 'model');
  assert.equal(body.contents[2].role, 'user');

  const extracted = extractGeminiReplyText({
    candidates: [
      {
        content: {
          parts: [
            { thought: true, text: 'Razonamiento interno oculto.' },
            { text: 'Respuesta visible final.' }
          ]
        }
      }
    ]
  });
  assert.equal(extracted, 'Respuesta visible final.');
});

test('GEM-4: GeminiProviderStrategy proxy mode sends no API key header and delivers chunk delta', async () => {
  const strategy = new GeminiProviderStrategy();
  const originalFetch = globalThis.fetch;
  let capturedUrl = '';
  let capturedHeaders: Record<string, string> = {};
  let capturedBody: any = null;
  let streamed = '';

  globalThis.fetch = async (url: any, init: any) => {
    capturedUrl = String(url);
    capturedHeaders = Object.fromEntries(new Headers(init?.headers || {}).entries());
    capturedBody = JSON.parse(String(init?.body || '{}'));
    return new Response(JSON.stringify({ text: 'SM-2 ajusta el intervalo usando el factor de facilidad.' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    });
  };

  try {
    const res = await strategy.execute(
      makeReq({
        settings: {
          ...aiService.getSettings(),
          provider: 'gemini',
          geminiProxyUrl: 'https://proxy.example.workers.dev',
          geminiModel: 'gemini-3.5-flash-lite',
          apiKey: ''
        },
        onChunk: (chunk) => {
          streamed += chunk;
        }
      })
    );

    assert.equal(capturedUrl, 'https://proxy.example.workers.dev');
    assert.equal(capturedHeaders['x-goog-api-key'], undefined);
    assert.equal(capturedBody.model, 'gemini-3.5-flash-lite');
    assert.ok(Array.isArray(capturedBody.contents));
    assert.equal(res.providerUsed, 'gemini');
    assert.equal(res.modelUsed, 'gemini-3.5-flash-lite');
    assert.equal(res.isLocalOnDevice, false);
    assert.equal(res.answer, 'SM-2 ajusta el intervalo usando el factor de facilidad.');
    assert.equal(streamed, res.answer);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('GEM-5: direct mode calls v1beta first, falls back to Vertex Express on 403 for AQ.*, redacts errors, and keeps key in memory', async () => {
  const strategy = new GeminiProviderStrategy();
  const originalFetch = globalThis.fetch;
  const calledUrls: string[] = [];
  let capturedHeaders: Record<string, string> = {};

  const secretKey = 'AQ.dummy-direct-secret-value';
  globalThis.fetch = async (url: any, init: any) => {
    const urlStr = String(url);
    calledUrls.push(urlStr);
    capturedHeaders = Object.fromEntries(new Headers(init?.headers || {}).entries());
    if (calledUrls.length === 1) {
      return new Response(JSON.stringify({ error: { message: 'forbidden on generativelanguage' } }), {
        status: 403,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    return new Response(
      JSON.stringify({
        candidates: [
          {
            content: {
              parts: [
                { thought: true, text: 'Paso mental' },
                { text: 'Respuesta Vertex Express' }
              ]
            }
          }
        ]
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };

  try {
    const okRes = await strategy.execute(
      makeReq({
        settings: {
          ...aiService.getSettings(),
          provider: 'gemini',
          geminiProxyUrl: '',
          geminiModel: 'gemini-3.5-flash-lite',
          apiKey: secretKey
        }
      })
    );

    assert.deepEqual(calledUrls, [
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent',
      'https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-3.5-flash-lite:generateContent'
    ]);
    assert.equal(calledUrls.some((u) => u.includes(secretKey)), false, 'API key must never go in query string');
    assert.equal(capturedHeaders['x-goog-api-key'], secretKey);
    assert.equal(okRes.answer, 'Respuesta Vertex Express');

    // Verify thrown errors redact key
    globalThis.fetch = async () => {
      throw new Error(`Fallo upstream usando clave ${secretKey}`);
    };
    const errRes = await strategy.execute(
      makeReq({
        settings: {
          ...aiService.getSettings(),
          provider: 'gemini',
          geminiProxyUrl: '',
          geminiModel: 'gemini-3.5-flash-lite',
          apiKey: secretKey
        }
      })
    );
    assert.equal(errRes.answer.includes(secretKey), false, 'Error message must redact API key');
    assert.ok(errRes.answer.includes('[clave]'));
  } finally {
    globalThis.fetch = originalFetch;
  }

  // Verify localStorage memory-only contract for Gemini keys
  const store = new Map<string, string>();
  const prevStorage = (globalThis as any).localStorage;
  (globalThis as any).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, v),
    removeItem: (k: string) => store.delete(k),
    clear: () => store.clear()
  };

  const previous = aiService.getSettings();
  try {
    aiService.saveSettings({
      ...previous,
      provider: 'gemini',
      apiKey: 'AQ.in-memory-only',
      persistApiKey: false
    });
    assert.equal(aiService.getSettings().apiKey, 'AQ.in-memory-only');
    assert.equal((store.get('crossedarts_ai_settings') || '').includes('AQ.in-memory-only'), false);
    aiService.clearApiKey();
    assert.equal(aiService.getSettings().apiKey, '');
  } finally {
    if (prevStorage === undefined) {
      delete (globalThis as any).localStorage;
    } else {
      (globalThis as any).localStorage = prevStorage;
    }
    aiService.saveSettings(previous);
  }
});

test('GEM-6: unconfigured and offline guards execute zero fetch requests', async () => {
  const strategy = new GeminiProviderStrategy();
  const originalFetch = globalThis.fetch;
  let fetchCount = 0;
  globalThis.fetch = async () => {
    fetchCount += 1;
    throw new Error('Must not fetch');
  };

  try {
    const unconfigured = await strategy.execute(
      makeReq({
        settings: {
          ...aiService.getSettings(),
          provider: 'gemini',
          geminiProxyUrl: '',
          apiKey: ''
        }
      })
    );
    assert.equal(fetchCount, 0);
    assert.equal(unconfigured.providerUsed, 'gemini');
    assert.ok(unconfigured.answer.includes('proxy') || unconfigured.answer.includes('clave'));

    const origDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { onLine: false }
    });
    try {
      const offline = await strategy.execute(
        makeReq({
          settings: {
            ...aiService.getSettings(),
            provider: 'gemini',
            geminiProxyUrl: 'https://proxy.example.workers.dev',
            apiKey: ''
          }
        })
      );
      assert.equal(fetchCount, 0);
      assert.ok(offline.answer.includes('conexión'));
    } finally {
      if (origDescriptor) {
        Object.defineProperty(globalThis, 'navigator', origDescriptor);
      } else {
        delete (globalThis as any).navigator;
      }
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('GEM-8: without proxy and without a user-entered key there is no direct call at all', async () => {
  // Regresión de la clave demo embebida: antes, sin proxy, el proveedor
  // llamaba directo a Google con la clave del build (`VITE_GEMINI_API_KEY`).
  // Ahora no existe ninguna fuente de clave integrada, así que sin proxy y
  // sin clave escrita por el usuario no puede haber ninguna llamada directa.
  const strategy = new GeminiProviderStrategy();
  const originalFetch = globalThis.fetch;
  let fetchCount = 0;
  globalThis.fetch = async () => {
    fetchCount += 1;
    throw new Error('Must not fetch');
  };

  try {
    const res = await strategy.execute(
      makeReq({
        settings: {
          ...aiService.getSettings(),
          provider: 'gemini',
          geminiProxyUrl: '',
          geminiModel: 'gemini-3.5-flash-lite',
          apiKey: ''
        }
      })
    );
    assert.equal(fetchCount, 0);
    assert.equal(res.providerUsed, 'gemini');
    assert.ok(res.answer.includes('proxy') || res.answer.includes('clave'));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('GEM-7: Cloudflare Worker proxy validates origin/model/size, calls v1beta primary with Vertex Express fallback, skips thoughts, and redacts errors', async () => {
  const env = {
    GEMINI_API_KEY: 'AQ.worker-secret-token',
    ALLOWED_ORIGINS: 'https://marodriguezd.github.io',
    ALLOWED_MODELS: 'gemini-3.5-flash-lite'
  };

  // Disallowed origin -> 403
  const forbiddenRes = await proxyWorker.fetch(
    new Request('https://worker.example/', {
      method: 'POST',
      headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'gemini-3.5-flash-lite', contents: [{ role: 'user', parts: [{ text: 'hi' }] }] })
    }),
    env
  );
  assert.equal(forbiddenRes.status, 403);

  // OPTIONS preflight -> 204 + CORS headers
  const preflightRes = await proxyWorker.fetch(
    new Request('https://worker.example/', {
      method: 'OPTIONS',
      headers: { Origin: 'https://marodriguezd.github.io' }
    }),
    env
  );
  assert.equal(preflightRes.status, 204);
  assert.equal(preflightRes.headers.get('Access-Control-Allow-Origin'), 'https://marodriguezd.github.io');

  // Disallowed model -> 400
  const badModelRes = await proxyWorker.fetch(
    new Request('https://worker.example/', {
      method: 'POST',
      headers: { Origin: 'https://marodriguezd.github.io', 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'gemini-2.5-pro', contents: [{ role: 'user', parts: [{ text: 'hi' }] }] })
    }),
    env
  );
  assert.equal(badModelRes.status, 400);

  // Oversized payload -> 413
  const oversizedRes = await proxyWorker.fetch(
    new Request('https://worker.example/', {
      method: 'POST',
      headers: { Origin: 'https://marodriguezd.github.io', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'gemini-3.5-flash-lite',
        contents: [{ role: 'user', parts: [{ text: 'a'.repeat(70000) }] }]
      })
    }),
    env
  );
  assert.equal(oversizedRes.status, 413);

  // Valid request -> tries v1beta primary, falls back to Vertex Express on 403 for AQ.*, clamps tokens, and filters thought parts
  const originalFetch = globalThis.fetch;
  const upstreamUrls: string[] = [];
  let upstreamKey = '';
  let upstreamPayload: any = null;
  globalThis.fetch = async (url: any, init: any) => {
    upstreamUrls.push(String(url));
    upstreamKey = new Headers(init?.headers || {}).get('x-goog-api-key') || '';
    upstreamPayload = JSON.parse(String(init?.body || '{}'));
    if (upstreamUrls.length === 1) {
      return new Response(JSON.stringify({ error: { message: 'try vertex' } }), {
        status: 403,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    return new Response(
      JSON.stringify({
        candidates: [
          {
            content: {
              parts: [
                { thought: true, text: 'Pensamiento interno' },
                { text: 'Respuesta desde Gemini 3.5 Flash-Lite' }
              ]
            }
          }
        ]
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };

  try {
    const okRes = await proxyWorker.fetch(
      new Request('https://worker.example/', {
        method: 'POST',
        headers: { Origin: 'https://marodriguezd.github.io', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: 'gemini-3.5-flash-lite',
          systemInstruction: { role: 'system', parts: [{ text: 'Tutor' }] },
          contents: [{ role: 'user', parts: [{ text: 'Explica SM-2' }] }],
          generationConfig: { maxOutputTokens: 99999 }
        })
      }),
      env
    );
    assert.equal(okRes.status, 200);
    assert.deepEqual(upstreamUrls, [
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent',
      'https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-3.5-flash-lite:generateContent'
    ]);
    assert.equal(upstreamKey, 'AQ.worker-secret-token');
    assert.equal(upstreamPayload.generationConfig.maxOutputTokens, 2048);
    assert.equal('role' in upstreamPayload.systemInstruction, false);
    const data = await okRes.json();
    assert.deepEqual(data, {
      text: 'Respuesta desde Gemini 3.5 Flash-Lite',
      model: 'gemini-3.5-flash-lite'
    });

    // Upstream error redacts secret
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ error: { message: 'bad key AQ.worker-secret-token rejected' } }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' }
      });
    const errRes = await proxyWorker.fetch(
      new Request('https://worker.example/', {
        method: 'POST',
        headers: { Origin: 'https://marodriguezd.github.io', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: 'gemini-3.5-flash-lite',
          contents: [{ role: 'user', parts: [{ text: 'Hola' }] }]
        })
      }),
      env
    );
    assert.equal(errRes.status, 401);
    const errText = await errRes.text();
    assert.equal(errText.includes('AQ.worker-secret-token'), false);
    assert.ok(errText.includes('[redacted]'));
  } finally {
    globalThis.fetch = originalFetch;
  }
});
