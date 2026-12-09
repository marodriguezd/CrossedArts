import type { RagSourceCitation } from '../lib/localRag/contextBuilder.ts';
import type { RetrievedDocument } from '../lib/localRag/retrieval.ts';

export type AIProvider = 'gemini' | 'demo' | 'local' | 'ollama' | 'openai';

export interface AIChatMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
}

export interface AISettings {
  provider: AIProvider;
  ollamaUrl: string;
  ollamaModel: string;
  /**
   * Remote API key (OpenAI or optional direct Gemini). Kept IN MEMORY ONLY
   * by default (see `saveSettings`): never written to `localStorage` unless
   * the user explicitly enables it via `persistApiKey`.
   */
  apiKey: string;
  apiModel: string;
  geminiModel?: string;
  geminiProxyUrl?: string;
  localModelId: string;
  localAiEnabled: boolean;
  /**
   * Explicit opt-in to persist the remote API key in `localStorage`.
   * Defaults to `false`. See the `saveSettings` security note.
   */
  persistApiKey?: boolean;
}

export interface AssistantResponse {
  answer: string;
  sources: string[];
  providerUsed: AIProvider;
  isLocalOnDevice: boolean;
  retrievalMode?: 'hybrid' | 'lexical' | 'semantic';
  /** Citations for the sources ACTUALLY retrieved. Empty list (not absent) when no material was used: the UI tells that apart from "no information". */
  citations?: RagSourceCitation[];
  modelUsed?: string;
  /**
   * False when retrieved context rests only on weak title/metadata matches:
   * the answer must not pose as solidly grounded even with citations.
   */
  hasSubstantiveContext?: boolean;
  /**
   * `true` when the final anti-hallucination gate replaced the answer with a
   * controlled message. The UI may render it as a warning instead of an answer.
   */
  groundedAnswerRejected?: boolean;
}

export interface AskTutorOptions {
  /**
   * Caller-ALREADY-retrieved context. When provided, generation uses exactly
   * those sources and citations: NO second retrieval runs, so ranking cannot
   * shift between first and second search and citations match the model-supplied
   * context precisely.
   */
  prebuiltContext?: {
    documents: RetrievedDocument[];
    retrievalMode?: 'hybrid' | 'lexical' | 'semantic';
    hasSubstantiveContext?: boolean;
    totalCandidates?: number;
    diversifiedCandidates?: number;
  };
  /**
   * Disables RAG retrieval entirely. Used when the authoritative source is the
   * caller's own text (e.g. summarizing a passage) and a global search would
   * pollute the answer with foreign material.
   */
  disableRetrieval?: boolean;
  /** Cancels the in-flight generation (the drawer stops on close). */
  signal?: AbortSignal;
  /** Replacement event of the streaming contract: text already delivered was rewritten, so the caller discards it and renders `text`. It lives in the options (not a positional parameter) to keep the `askTutor` signature stable; ignoring it is valid — `AssistantResponse.answer` is authoritative. */
  onReplace?: (text: string) => void;
}
