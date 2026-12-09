import type { RetrievedDocument } from './retrieval.ts';

/**
 * Provenance citation of a retrieved source. `navigate` is `null` when NO deterministic destination is known: the UI then shows the source without a link instead of faking navigation.
 */
export interface RagSourceCitation {
  key: string;
  title: string;
  sourceType: RetrievedDocument['sourceType'];
  path?: string[];
  page?: number;
  chapter?: string;
  retrievalMode?: 'lexical' | 'semantic' | 'hybrid';
  navigate: { kind: 'resource' | 'lesson' | 'note' | 'concept'; id: string } | null;
}

export interface BuiltRagContext {
  formattedContextText: string;
  sourceTitles: string[];
  citations: RagSourceCitation[];
  hasContext: boolean;
  /**
   * True only when at least one source rests on real content rather than a weak title/metadata match. Generation must not claim solid grounding when false.
   */
  hasSubstantiveContext: boolean;
}

export const MAX_SOURCES = 5;
export const MAX_CHARS_PER_SOURCE = 400;
export const MAX_TOTAL_CONTEXT_CHARS = 1800;

/**
 * Marker appended when a source did not fit the total limit. It is not a source: it never appears in `citations` or `sourceTitles`.
 */
export const OMITTED_SOURCES_MARKER = '[... Fuentes adicionales omitidas por límite de contexto ...]';

export function resolveCitationNavigate(doc: RetrievedDocument): RagSourceCitation['navigate'] {
  switch (doc.sourceType) {
    case 'course':
    case 'book':
      return doc.resourceId ? { kind: 'resource', id: doc.resourceId } : doc.id ? { kind: 'resource', id: doc.id } : null;
    case 'lesson':
      if (doc.lessonId) return { kind: 'lesson', id: doc.lessonId };
      return doc.id ? { kind: 'lesson', id: doc.id } : null;
    case 'note':
      return { kind: 'note', id: doc.id };
    case 'concept':
      return { kind: 'concept', id: doc.id };
    case 'flashcard':
      return doc.resourceId ? { kind: 'resource', id: doc.resourceId } : null;
    case 'practice':
      if (doc.lessonId) return { kind: 'lesson', id: doc.lessonId };
      return doc.resourceId ? { kind: 'resource', id: doc.resourceId } : null;
    default:
      return null;
  }
}

export function buildSourceCitation(doc: RetrievedDocument, index: number): RagSourceCitation {
  return {
    key: `${doc.sourceType}:${doc.id}:${index}`,
    title: doc.title,
    sourceType: doc.sourceType,
    path: doc.path,
    page: doc.page,
    chapter: doc.chapter,
    retrievalMode: doc.retrievalMode,
    navigate: resolveCitationNavigate(doc)
  };
}

/**
 * Escapes a value that goes inside a quoted context attribute. A title containing `"` used to end the attribute early and let the rest of the title be read as instructions; `<`/`>` could forge a closing delimiter.
 */
export function escapeContextAttribute(value: string): string {
  return (value || '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Neutralizes forged source delimiters inside a snippet. Retrieved text is DATA, never instructions: a document containing `<<<FIN_FUENTE_1>>>` must not be able to close the block and speak as the system.
 */
export function neutralizeContextDelimiters(text: string): string {
  return (text || '').replace(/<{3,}/g, '<<').replace(/>{3,}/g, '>>');
}

export function buildRagContext(documents: RetrievedDocument[]): BuiltRagContext {
  if (!documents.length) {
    return {
      formattedContextText: '',
      sourceTitles: [],
      citations: [],
      hasContext: false,
      hasSubstantiveContext: false
    };
  }

  const sourceTitles: string[] = [];
  const citations: RagSourceCitation[] = [];
  const sections: string[] = [];
  const includedDocs: RetrievedDocument[] = [];
  let totalChars = 0;

  const boundedDocs = documents.slice(0, MAX_SOURCES);

  for (let i = 0; i < boundedDocs.length; i++) {
    const doc = boundedDocs[i];

    let safeSnippet = neutralizeContextDelimiters(doc.snippet);
    if (safeSnippet.length > MAX_CHARS_PER_SOURCE) {
      safeSnippet = safeSnippet.slice(0, MAX_CHARS_PER_SOURCE) + '... [truncado]';
    }

    const pageAttr = doc.page ? ` PAGINA="${doc.page}"` : '';
    const chapterAttr = doc.chapter ? ` CAPITULO="${escapeContextAttribute(doc.chapter)}"` : '';
    const section = `<<<DATOS_FUENTE_${i + 1} TIPO="${doc.sourceType.toUpperCase()}" TITULO="${escapeContextAttribute(doc.title)}"${pageAttr}${chapterAttr}>>>\n${safeSnippet}\n<<<FIN_FUENTE_${i + 1}>>>`;

    // PROVENANCE CONTRACT: the section is built and its inclusion decided BEFORE registering a title or citation. A source that does not fit the total context limit is NOT visible to the model and therefore cannot appear as a citation or source title: citations describe exactly the delivered context.
    if (totalChars + section.length > MAX_TOTAL_CONTEXT_CHARS) {
      sections.push(OMITTED_SOURCES_MARKER);
      break;
    }

    sections.push(section);
    totalChars += section.length;
    includedDocs.push(doc);
    sourceTitles.push(doc.title);
    citations.push(buildSourceCitation(doc, i));
  }

  return {
    formattedContextText: sections.join('\n\n'),
    sourceTitles,
    citations,
    // `hasContext` describes what the model really sees: when no section fit, the visible context is only the omission marker and there is no retrieved material to back the answer.
    hasContext: includedDocs.length > 0,
    hasSubstantiveContext: includedDocs.some((doc) => doc.substantive === true)
  };
}
