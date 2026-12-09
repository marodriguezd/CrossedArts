import type { SemanticSourceType } from '../../lib/localEmbeddings/chunking.ts';

/** Indexable artifact types. Reuses `SemanticSourceType` so a `KnowledgeDocument` is assignable to the chunking input with no conversion: the semantic boundary admits no type chunking cannot handle. */
export type KnowledgeSourceType = SemanticSourceType;

/**
 * Derived canonical representation of a domain entity for semantic indexing.
 * Invariants: read-time derived, NEVER the source of truth; duplicates no
 * SQLite persistence; preserves provenance back to the original artifact;
 * `contentHash` (SHA-256) invalidates vectors at exact granularity.
 */
export interface KnowledgeDocument {
  id: string;

  sourceType: KnowledgeSourceType;

  sourceId: string;

  resourceId?: string;

  moduleId?: string;

  lessonId?: string;

  title: string;

  headerText: string;

  bodyText: string;

  text: string;

  path?: string[];

  page?: number;

  chapter?: string;

  metadata?: Record<string, string | number | boolean | null>;

  substantive: boolean;

  contentHash: string;
}

export interface DomainKnowledgeEntities {
  courses?: Array<{
    id: string;
    title: string;
    category?: string;
    description?: string | null;
    modules?: Array<{
      id: string;
      title: string;
      lessons?: Array<{
        id: string;
        title: string;
        content?: string | null;
        duration_minutes?: number;
      }>;
    }>;
  }>;
  books?: Array<{
    id: string;
    title: string;
    author?: string | null;
    category?: string;
    description?: string | null;
    reading_percentage?: number;
  }>;
  notes?: Array<{
    id: string;
    title: string;
    content?: string | null;
    tags?: string | null;
    resource_id?: string | null;
    lesson_id?: string | null;
  }>;
  flashcards?: Array<{
    id: string;
    front: string;
    back: string;
    resource_id?: string | null;
    lesson_id?: string | null;
  }>;
  concepts?: Array<{
    id: string;
    name: string;
    description?: string | null;
  }>;
  practiceWork?: Array<{
    id: string;
    title: string;
    description?: string | null;
    content?: string | null;
    notes?: string | null;
    kind?: string | null;
    resource_id?: string | null;
    lesson_id?: string | null;
  }>;
}
