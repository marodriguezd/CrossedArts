import { DEFAULT_LOCAL_MODEL_ID, getLocalModelById } from './registry.ts';

/**
 * Chat-history budget for the local model. The drawer used to send the WHOLE conversation to a model with a 2k-4k context window: after a dozen turns the prompt overflowed, the model truncated it silently, or generation failed.
 */
export interface ChatTurn {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface TrimResult {
  messages: ChatTurn[];
  omitted: number;
  usedTokens: number;
  budgetTokens: number;
}

/**
 * Conservative tokens-per-character estimate. There is no tokenizer in the browser for the local models, so the budget is measured in characters with a safety margin (Spanish text runs ~3.5 chars per token; 3 is used).
 */
export const CHARS_PER_TOKEN = 3;

export function estimateTokens(text: string): number {
  return Math.ceil((text || '').length / CHARS_PER_TOKEN);
}

export function resolveContextBudget(modelId?: string | null): number {
  const def = getLocalModelById(modelId || DEFAULT_LOCAL_MODEL_ID);
  const windowSize = def?.contextWindowSize ?? 2048;
  const reserveForAnswer = Math.max(256, Math.floor(windowSize * 0.25));
  return Math.max(256, windowSize - reserveForAnswer);
}

/**
 * Fits `history` into `budgetTokens`, keeping the system turn and the newest turns. Turns are dropped from the OLDEST first: recent exchanges are what the model needs to follow the conversation.
 */
export function trimChatHistory(history: ChatTurn[], budgetTokens: number): TrimResult {
  // The system turn is always kept: it carries the tutor's pedagogical rules.
  const systemIndexes = new Set<number>();
  const conversationalIndexes: number[] = [];
  history.forEach((turn, index) => {
    if (turn.role === 'system') systemIndexes.add(index);
    else conversationalIndexes.push(index);
  });

  let used = 0;
  for (const index of systemIndexes) {
    used += estimateTokens(history[index].content);
  }

  const kept = new Set<number>();
  for (let i = conversationalIndexes.length - 1; i >= 0; i--) {
    const index = conversationalIndexes[i];
    const cost = estimateTokens(history[index].content);
    // The newest turn is always kept: dropping the question would be absurd.
    if (kept.size > 0 && used + cost > budgetTokens) break;
    kept.add(index);
    used += cost;
  }

  return {
    messages: history.filter(
      (_, index) => systemIndexes.has(index) || kept.has(index)
    ),
    omitted: conversationalIndexes.length - kept.size,
    usedTokens: used,
    budgetTokens
  };
}

export function describeTrimNotice(result: TrimResult): string | null {
  if (result.omitted <= 0) return null;
  const noun = result.omitted === 1 ? 'mensaje antiguo' : 'mensajes antiguos';
  return `Se ${result.omitted === 1 ? 'ha' : 'han'} omitido ${result.omitted} ${noun} para no superar el contexto del modelo local.`;
}
