import type { Decorator } from '@storybook/react-vite';
import { dao } from '../db/dao.ts';
import { ensureLocaleLoaded, translateKey } from '../i18n/dictionaries.ts';
import { resolveAppLanguage } from '../i18n/resolveAppLanguage.ts';
import { platformAdapter } from '../platform/index.ts';

/** Ids of the seeded demo content, resolved once per preview session. */
export interface DemoIds {
  courseId?: string;
  lessonId?: string;
  resourceId?: string;
  noteId?: string;
  goalId?: string;
}

let bootPromise: Promise<DemoIds> | null = null;

/**
 * Boots CrossedArts exactly like `src/main.tsx` does — active locale loaded,
 * web adapter database opened — and, when the database is still empty, seeds
 * it with the app's own demo preset (`full`, the adapter's default: the
 * «Desarrollo & IA» courses plus the reading content, notes, goals and
 * flashcards). Stories therefore render the real code over the real demo
 * data, never mock fixtures. The promise is cached: every story in the
 * session shares the one database, like tabs of the real app.
 */
export function bootCrossedArts(): Promise<DemoIds> {
  bootPromise ??= doBoot();
  return bootPromise;
}

async function doBoot(): Promise<DemoIds> {
  try {
    // Deterministic catalog language: Spanish, the project's first locale,
    // set through the app's own persisted setting only when the visitor has
    // not chosen one yet (the Settings screen can change it afterwards).
    if (window.localStorage.getItem('crossedarts-language') === null) {
      window.localStorage.setItem('crossedarts-language', 'es');
    }
  } catch {
    // Storage unavailable: boot continues with the resolved language.
  }

  await ensureLocaleLoaded(resolveAppLanguage());
  await platformAdapter.openDatabase();
  if (!(await dao.hasAnyData())) {
    await platformAdapter.loadDemoPreset('full');
  }

  const [courses, books, notes, resources, goals] = await Promise.all([
    dao.getCourses(),
    dao.getBooks(),
    dao.getNotes(),
    dao.getLearningResources(),
    dao.getGoals()
  ]);

  const courseId = courses[0]?.id;
  let lessonId: string | undefined;
  if (courseId) {
    const fullCourse = await dao.getCourseById(courseId);
    lessonId = fullCourse?.modules?.flatMap((module) => module.lessons ?? [])[0]?.id;
  }

  return {
    courseId,
    lessonId,
    resourceId: resources[0]?.id ?? books[0]?.id,
    noteId: notes[0]?.id,
    goalId: goals[0]?.id
  };
}

/** Story `loaders` entry: exposes the demo ids as `context.loaded.demoIds`. */
export const demoIdsLoader = async (): Promise<{ demoIds: DemoIds }> => ({
  demoIds: await bootCrossedArts()
});

/**
 * Real UI copy for story example content, read from the app's own loaded
 * dictionaries (never literals typed into the story): the catalog shows the
 * same strings the app renders, in the session's active language.
 */
export function storyT(key: string): string {
  return translateKey(resolveAppLanguage(), key);
}

/**
 * Decorator factory for full-screen stories: points the app's real router —
 * the URL hash state that `App` reads on mount — at the requested view
 * BEFORE the story mounts, so the story is the real `App` at that route.
 */
export function appRoute(hash: string | ((ids: DemoIds) => string)): Decorator {
  return (Story, context) => {
    const ids = (context.loaded.demoIds as DemoIds | undefined) ?? {};
    window.location.hash = typeof hash === 'function' ? hash(ids) : hash;
    return Story();
  };
}
