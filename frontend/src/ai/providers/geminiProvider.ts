import type { AIProviderStrategy, ProviderExecutionRequest } from './types.ts';
import type { AIChatMessage, AssistantResponse } from '../types.ts';

export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';

export interface GeminiContentPart {
  text: string;
}

export interface GeminiContentTurn {
  role: 'user' | 'model';
  parts: GeminiContentPart[];
}

export interface GeminiRequestBody {
  systemInstruction: {
    parts: GeminiContentPart[];
  };
  contents: GeminiContentTurn[];
}

/**
 * Primary Gemini REST endpoint (`generativelanguage.googleapis.com`),
 * supporting both Google AI Studio (`AIza*`) and Gemini API keys (`AQ.*`).
 */
export function resolveGeminiEndpoint(_apiKey: string, model: string): string {
  const safeModel = encodeURIComponent((model || DEFAULT_GEMINI_MODEL).trim() || DEFAULT_GEMINI_MODEL);
  return `https://generativelanguage.googleapis.com/v1beta/models/${safeModel}:generateContent`;
}

/** Vertex AI Express Mode fallback endpoint for `AQ.*` keys bound to aiplatform. */
export function resolveVertexExpressEndpoint(model: string): string {
  const safeModel = encodeURIComponent((model || DEFAULT_GEMINI_MODEL).trim() || DEFAULT_GEMINI_MODEL);
  return `https://aiplatform.googleapis.com/v1/publishers/google/models/${safeModel}:generateContent`;
}

/**
 * Formats conversation history + RAG context into Gemini's strict alternating
 * `user` / `model` `contents` plus merged `systemInstruction`.
 */
export function buildGeminiRequestBody(
  messages: AIChatMessage[],
  combinedContext: string
): GeminiRequestBody {
  const systemParts: string[] = [];
  for (const msg of messages) {
    if (msg.role === 'system' && msg.content?.trim()) {
      systemParts.push(msg.content.trim());
    }
  }
  const trimmedContext = combinedContext.trim();
  systemParts.push(trimmedContext ? `Tutor de CrossedArts. Contexto:\n${trimmedContext}` : 'Tutor de CrossedArts.');

  const contents: GeminiContentTurn[] = [];
  for (const msg of messages) {
    if (msg.role === 'system') continue;
    const role: 'user' | 'model' = msg.role === 'assistant' ? 'model' : 'user';
    const text = msg.content || '';
    if (!text.trim()) continue;
    // Gemini expects conversations to start with a user turn (skip UI greeting).
    if (contents.length === 0 && role === 'model') continue;

    const prev = contents[contents.length - 1];
    if (prev && prev.role === role) {
      prev.parts[0].text = `${prev.parts[0].text}\n\n${text}`;
    } else {
      contents.push({ role, parts: [{ text }] });
    }
  }

  if (contents.length === 0) {
    contents.push({
      role: 'user',
      parts: [{ text: trimmedContext || 'Resume o explica el material disponible.' }]
    });
  }

  return {
    systemInstruction: {
      parts: [{ text: systemParts.join('\n\n') }]
    },
    contents
  };
}

/** Extracts visible text from either proxy `{ text }` payloads or native Gemini responses (skipping thinking parts). */
export function extractGeminiReplyText(data: any): string {
  if (data && typeof data.text === 'string') {
    return data.text.trim();
  }
  const parts = data?.candidates?.[0]?.content?.parts;
  if (Array.isArray(parts)) {
    const visibleParts = parts.filter((part: any) => part?.thought !== true);
    const chosen = visibleParts.length > 0 ? visibleParts : parts;
    return chosen
      .map((part: any) => (typeof part?.text === 'string' ? part.text : ''))
      .join('')
      .trim();
  }
  return '';
}

export class GeminiProviderStrategy implements AIProviderStrategy {
  async execute(req: ProviderExecutionRequest): Promise<AssistantResponse> {
    const { messages, combinedContext, settings, ragContext, hasSubstantiveContext, retrievalMode, onChunk } = req;
    const model = (settings.geminiModel || DEFAULT_GEMINI_MODEL).trim() || DEFAULT_GEMINI_MODEL;
    const proxyUrl = (settings.geminiProxyUrl || '').trim();
    // Sin clave integrada: el build de despliegue ya no inyecta ninguna clave
    // de Gemini (antes `VITE_GEMINI_API_KEY` quedaba incrustada en el bundle
    // público, extraíble y con cuota compartida). El único camino integrado
    // es el proxy serverless; la llamada directa solo existe con una clave
    // que el usuario escribe en Ajustes, que vive solo en memoria salvo
    // opt-in explícito (ver `aiService.saveSettings`).
    const effectiveApiKey = (settings.apiKey || '').trim();

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return {
        answer: `No hay conexión a internet para consultar Google Gemini (${model}). Activa IA local en tu dispositivo o cambia a Modo demostración en Ajustes.`,
        sources: ragContext.sourceTitles,
        citations: ragContext.citations,
        hasSubstantiveContext,
        providerUsed: 'gemini',
        isLocalOnDevice: false,
        retrievalMode,
        modelUsed: model
      };
    }

    if (!proxyUrl && !effectiveApiKey) {
      return {
        answer: `Gemini (${model}) está seleccionado pero no hay un proxy ni una clave de API configurada. Configura la URL del proxy o introduce tu clave en Ajustes, o cambia a Modo demostración / IA local.`,
        sources: ragContext.sourceTitles,
        citations: ragContext.citations,
        hasSubstantiveContext,
        providerUsed: 'gemini',
        isLocalOnDevice: false,
        retrievalMode,
        modelUsed: model
      };
    }

    const payload = buildGeminiRequestBody(messages, combinedContext);

    try {
      let res: Response;
      if (proxyUrl) {
        res = await fetch(proxyUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ model, ...payload }),
          signal: req.signal
        });
      } else {
        const directInit: RequestInit = {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': effectiveApiKey
          },
          body: JSON.stringify(payload),
          signal: req.signal
        };
        res = await fetch(resolveGeminiEndpoint(effectiveApiKey, model), directInit);
        if (effectiveApiKey.startsWith('AQ.') && (res.status === 401 || res.status === 403)) {
          res = await fetch(resolveVertexExpressEndpoint(model), directInit);
        }
      }

      if (!res.ok) {
        let detail = `HTTP ${res.status}`;
        try {
          const errJson = await res.json();
          const msg = errJson?.error?.message || errJson?.error || errJson?.message;
          if (typeof msg === 'string' && msg.trim()) {
            detail = `${detail}: ${msg.trim()}`;
          }
        } catch {
          /* non-JSON error body */
        }
        throw new Error(detail);
      }

      const data = await res.json();
      const reply = extractGeminiReplyText(data) || 'Sin respuesta de Gemini.';
      if (onChunk) onChunk(reply);

      return {
        answer: reply,
        sources: ragContext.sourceTitles,
        citations: ragContext.citations,
        hasSubstantiveContext,
        providerUsed: 'gemini',
        isLocalOnDevice: false,
        retrievalMode,
        modelUsed: model
      };
    } catch (err: any) {
      if (req.signal?.aborted || err?.name === 'AbortError') {
        throw err;
      }
      const rawMessage = String(err?.message || 'fallo de red');
      const safeMessage = effectiveApiKey ? rawMessage.split(effectiveApiKey).join('[clave]') : rawMessage;
      return {
        answer: `Error Gemini: ${safeMessage}`,
        sources: ragContext.sourceTitles,
        citations: ragContext.citations,
        hasSubstantiveContext,
        providerUsed: 'gemini',
        isLocalOnDevice: false,
        retrievalMode,
        modelUsed: model
      };
    }
  }
}
