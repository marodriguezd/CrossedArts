export interface GeminiProxyEnv {
  GEMINI_API_KEY?: string;
  ALLOWED_ORIGINS?: string;
  ALLOWED_MODELS?: string;
}

export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';

export const DEFAULT_ALLOWED_ORIGINS = [
  'https://marodriguezd.github.io',
  'http://localhost:5173',
  'http://127.0.0.1:4173',
  'http://localhost:4173'
];

export const DEFAULT_ALLOWED_MODELS = [DEFAULT_GEMINI_MODEL];

const MAX_BODY_BYTES = 65536;
const MAX_OUTPUT_TOKENS = 2048;

function parseCsvSet(raw: string | undefined, fallback: string[]): Set<string> {
  const source = raw && raw.trim()
    ? raw.split(',').map((item) => item.trim()).filter(Boolean)
    : fallback;
  return new Set(source);
}

function buildCorsHeaders(origin: string): Record<string, string> {
  const headers: Record<string, string> = {
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin'
  };
  if (origin) {
    headers['Access-Control-Allow-Origin'] = origin;
  }
  return headers;
}

function jsonResponse(status: number, body: unknown, origin: string): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...buildCorsHeaders(origin)
    }
  });
}

function sanitizeSecret(text: string, secret: string): string {
  return secret ? text.split(secret).join('[redacted]') : text;
}

export function resolveGoogleEndpoint(_apiKey: string, model: string): string {
  const safeModel = encodeURIComponent(model);
  return `https://generativelanguage.googleapis.com/v1beta/models/${safeModel}:generateContent`;
}

export function resolveVertexExpressEndpoint(model: string): string {
  const safeModel = encodeURIComponent(model);
  return `https://aiplatform.googleapis.com/v1/publishers/google/models/${safeModel}:generateContent`;
}

function extractCandidateText(data: any): string {
  const parts = data?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) return '';
  const visibleParts = parts.filter((part: any) => part?.thought !== true);
  const chosen = visibleParts.length > 0 ? visibleParts : parts;
  return chosen
    .map((part: any) => (typeof part?.text === 'string' ? part.text : ''))
    .join('')
    .trim();
}

export default {
  async fetch(request: Request, env: GeminiProxyEnv): Promise<Response> {
    const allowedOrigins = parseCsvSet(env.ALLOWED_ORIGINS, DEFAULT_ALLOWED_ORIGINS);
    const origin = request.headers.get('Origin') || '';

    if (!origin || !allowedOrigins.has(origin)) {
      return jsonResponse(403, { error: 'Origen no autorizado.' }, '');
    }

    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: buildCorsHeaders(origin)
      });
    }

    if (request.method !== 'POST') {
      return jsonResponse(405, { error: 'Método no permitido.' }, origin);
    }

    const apiKey = (env.GEMINI_API_KEY || '').trim();
    if (!apiKey) {
      return jsonResponse(503, { error: 'Proxy de Gemini no configurado.' }, origin);
    }

    const contentLength = Number(request.headers.get('Content-Length') || '0');
    if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
      return jsonResponse(413, { error: 'Petición demasiado grande.' }, origin);
    }

    const rawBody = await request.text();
    if (new TextEncoder().encode(rawBody).byteLength > MAX_BODY_BYTES) {
      return jsonResponse(413, { error: 'Petición demasiado grande.' }, origin);
    }

    let parsed: any;
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      return jsonResponse(400, { error: 'JSON inválido.' }, origin);
    }

    const allowedModels = parseCsvSet(env.ALLOWED_MODELS, DEFAULT_ALLOWED_MODELS);
    const model =
      typeof parsed?.model === 'string' && parsed.model.trim()
        ? parsed.model.trim()
        : DEFAULT_GEMINI_MODEL;

    if (!allowedModels.has(model)) {
      return jsonResponse(400, { error: `Modelo no permitido: ${model}` }, origin);
    }

    if (!Array.isArray(parsed?.contents) || parsed.contents.length === 0) {
      return jsonResponse(400, { error: 'Se requiere contents no vacío.' }, origin);
    }

    const rawConfig =
      parsed.generationConfig && typeof parsed.generationConfig === 'object'
        ? parsed.generationConfig
        : {};
    const requestedTokens = Number(rawConfig.maxOutputTokens);
    const maxOutputTokens =
      Number.isFinite(requestedTokens) && requestedTokens > 0
        ? Math.min(Math.floor(requestedTokens), MAX_OUTPUT_TOKENS)
        : MAX_OUTPUT_TOKENS;

    const upstreamPayload: Record<string, unknown> = {
      contents: parsed.contents,
      generationConfig: {
        ...rawConfig,
        maxOutputTokens
      }
    };
    if (parsed.systemInstruction?.parts) {
      upstreamPayload.systemInstruction = { parts: parsed.systemInstruction.parts };
    }

    try {
      const upstreamInit: RequestInit = {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey
        },
        body: JSON.stringify(upstreamPayload)
      };

      let upstreamRes = await fetch(resolveGoogleEndpoint(apiKey, model), upstreamInit);
      if (apiKey.startsWith('AQ.') && (upstreamRes.status === 401 || upstreamRes.status === 403)) {
        upstreamRes = await fetch(resolveVertexExpressEndpoint(model), upstreamInit);
      }

      const upstreamText = await upstreamRes.text();
      if (!upstreamRes.ok) {
        let message = sanitizeSecret(upstreamText.slice(0, 600), apiKey);
        try {
          const errObj = JSON.parse(upstreamText);
          const rawMsg = errObj?.error?.message || errObj?.message;
          if (typeof rawMsg === 'string' && rawMsg.trim()) {
            message = sanitizeSecret(rawMsg.trim(), apiKey);
          }
        } catch {
          /* plain text upstream error */
        }
        return jsonResponse(upstreamRes.status, { error: message || `HTTP ${upstreamRes.status}` }, origin);
      }

      const data = JSON.parse(upstreamText);
      const text = extractCandidateText(data);
      return jsonResponse(200, { text, model }, origin);
    } catch (err: any) {
      const safeErr = sanitizeSecret(String(err?.message || 'Error de red con Gemini'), apiKey);
      return jsonResponse(502, { error: safeErr }, origin);
    }
  }
};
