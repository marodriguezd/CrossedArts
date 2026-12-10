import { setDaoLanguage } from './daoLanguage.ts';
import { sessionDao } from './dao/sessions.ts';
import { noteDao } from './dao/notes.ts';
import { practiceWorkDao } from './dao/practiceWork.ts';
import { goalDao } from './dao/goals.ts';
import { courseDao } from './dao/courses.ts';
import { flashcardDao } from './dao/flashcards.ts';
import { graphDao } from './dao/graph.ts';
import { searchDao } from './dao/search.ts';
import { resourceDao } from './dao/resources.ts';
import { demoDataDao } from './dao/demoData.ts';

export {
  setDaoLanguage,
  sessionDao,
  noteDao,
  practiceWorkDao,
  goalDao,
  courseDao,
  flashcardDao,
  graphDao,
  searchDao,
  resourceDao,
  demoDataDao
};

// Fachada: compone los módulos por dominio de dao/ en la API única dao.
export const dao = {
  ...sessionDao,
  ...noteDao,
  ...practiceWorkDao,
  ...goalDao,
  ...courseDao,
  ...flashcardDao,
  ...graphDao,
  ...searchDao,
  ...resourceDao,
  ...demoDataDao
};
