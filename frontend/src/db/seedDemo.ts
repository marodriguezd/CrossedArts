export const SEED_SQL = `
-- Demo courses
INSERT INTO learning_resource (id, title, description, cover_path, category, status, type)
VALUES 
  ('c1-react', 'React 18 & TypeScript Masterclass', 'Aprende arquitectura moderna de componentes, hooks personalizados y rendimiento en el frontend.', NULL, 'Desarrollo Web', 'IN_PROGRESS', 'course'),
  ('c2-python', 'Python para Inteligencia Artificial y Datos', 'De cero a modelos predictivos con NumPy, Pandas, Scikit-Learn y Transformers.', NULL, 'Inteligencia Artificial', 'IN_PROGRESS', 'course'),
  ('c3-sqlite', 'Bases de Datos Relacionales y SQL Avanzado', 'Optimización de consultas, índices B-Tree, transacciones ACID y SQLite embebido.', NULL, 'Bases de Datos', 'COMPLETED', 'course');

INSERT INTO course (id, instructor, difficulty, total_duration_minutes, total_lessons, completed_lessons)
VALUES
  ('c1-react', 'Dan Abramov & Kent C. Dodds', 'INTERMEDIATE', 360, 6, 2),
  ('c2-python', 'Andrew Ng', 'ADVANCED', 480, 8, 3),
  ('c3-sqlite', 'Richard Hipp', 'INTERMEDIATE', 240, 4, 4);

-- Demo books
INSERT INTO learning_resource (id, title, description, cover_path, category, status, type)
VALUES
  ('b1-deepwork', 'Deep Work: Rules for Focused Success', 'Estrategias y hábitos para alcanzar concentración profunda en un mundo lleno de distracciones.', NULL, 'Productividad', 'IN_PROGRESS', 'book'),
  ('b2-pragmatic', 'The Pragmatic Programmer: 20th Edition', 'El manual clásico del artesano del software, refactorización y mentalidad profesional.', NULL, 'Ingeniería de Software', 'IN_PROGRESS', 'book'),
  ('b3-atomic', 'Atomic Habits', 'Cómo pequeños cambios diarios generan resultados transformadores a largo plazo.', NULL, 'Desarrollo Personal', 'COMPLETED', 'book');

-- Imported resources that are neither course nor book. They exist to exercise
-- the local ingestion path and, above all, to give Ctrl+K something to find: an
-- imported PDF used to be reachable only through Library search.
INSERT INTO learning_resource (id, title, description, cover_path, category, status, type)
VALUES
  ('r1-srs', 'Spaced Repetition Systems: Teoría y práctica', 'Notas sobre el algoritmo SuperMemo-2, la programación de revisiones y la retención a largo plazo.', NULL, 'Aprendizaje', 'IN_PROGRESS', 'pdf'),
  ('r2-sql', 'Consultas SQL para SQLite', 'Referencia de SELECT, índices y preparación de sentencias sobre bases de datos en el navegador.', NULL, 'Programación', 'NOT_STARTED', 'md');
INSERT INTO book (id, author, isbn, page_count, current_page, reading_percentage)
VALUES
  ('b1-deepwork', 'Cal Newport', '978-1455586691', 304, 106, 34.8),
  ('b2-pragmatic', 'David Thomas, Andrew Hunt', '978-0135957059', 352, 180, 51.1),
  ('b3-atomic', 'James Clear', '978-0735211292', 320, 320, 100.0);

-- Course modules and lessons
INSERT INTO module (id, course_id, title, order_index)
VALUES
  ('m1-react', 'c1-react', 'Módulo 1: Fundamentos y Modelo Concurrente', 1),
  ('m2-react', 'c1-react', 'Módulo 2: State Management & Redux Toolkit', 2);

INSERT INTO lesson (id, module_id, title, content, order_index, duration_minutes, lesson_type, media_url, is_completed)
VALUES
  ('l1', 'm1-react', '01. Introducción al Virtual DOM y Fiber', 'El Virtual DOM es una representación ligera en memoria del árbol DOM. React lo reconcilia con el DOM real usando el algoritmo de "diffing".\n\nFiber es el motor de reconciliación que permite dividir el trabajo en unidades pequeñas e interrumpibles, habilitando renderizado concurrente.', 1, 25, 'VIDEO', '01-virtual-dom-fiber.mp4', 1),
  ('l2', 'm1-react', '02. useTransition y useDeferredValue en la práctica', 'useTransition marca actualizaciones de estado como no urgentes para no bloquear la interfaz. useDeferredValue aplaza un valor derivado para priorizar interacciones críticas.', 2, 35, 'VIDEO', '02-usetransition-deferred.mp4', 1),
  ('l3', 'm1-react', '03. Arquitectura Server Components vs Client Components', 'Los Server Components se ejecutan en el servidor y no envían su código al cliente; los Client Components se hidratan en el navegador para manejar interactividad.', 3, 40, 'VIDEO', '03-server-components.mp4', 0),
  ('l4', 'm2-react', '04. Creando Custom Hooks con TypeScript estricto', 'Un custom hook es una función que empieza por "use" y puede llamar a otros hooks. Con TypeScript estricto tipamos su retorno como una tupla o un objeto para consumirlo de forma segura.', 1, 30, 'VIDEO', '04-custom-hooks-typescript.mp4', 0);

-- Learning sessions (Pomodoro / study history)
-- The scope column is explicit and coherent with the anchors.
-- Every completed session carries ended_at = started_at +
-- duration_minutes (the canonical "counts as study" predicate requires
-- status = 'completed' AND ended_at IS NOT NULL). The sessions are spread
-- over the last few days, NEVER today: demo history dated "now" fabricated
-- same-day activity and streak for a user who had not studied yet. Each
-- ended_at derives from its own started_at, so the pair stays coherent.
INSERT INTO learning_session (id, resource_id, lesson_id, scope, started_at, ended_at, duration_minutes, inactive_seconds, mode, cards_reviewed, questions_answered, correct_answers, status)
VALUES
  ('s1', 'c1-react', NULL, 'resource', datetime('now', '-1 day'), datetime('now', '-1 day', '+45 minutes'), 45, 120, 'flashcards', 12, 0, 0, 'completed'),
  ('s2', 'c1-react', NULL, 'resource', datetime('now', '-2 days'), datetime('now', '-2 days', '+60 minutes'), 60, 30, 'mixed', 8, 6, 4, 'completed'),
  ('s3', 'b1-deepwork', NULL, 'resource', datetime('now', '-3 days'), datetime('now', '-3 days', '+50 minutes'), 50, 0, 'practice', 0, 8, 6, 'completed'),
  ('s4', 'c2-python', NULL, 'resource', datetime('now', '-5 days'), datetime('now', '-5 days', '+90 minutes'), 90, 180, 'flashcards', 20, 0, 0, 'completed'),
  -- Cross-cutting review (explicit global scope, no anchors).
  ('s5', NULL, NULL, 'global', datetime('now', '-7 days'), datetime('now', '-7 days', '+25 minutes'), 25, 0, 'mixed', 9, 4, 3, 'completed');

-- Flashcards for active recall and the SM-2 algorithm
INSERT INTO flashcard (id, resource_id, front, back, card_type, extra_data, repetition_count, interval_days, ease_factor, due_date)
VALUES
  ('f1', 'c1-react', '¿Qué diferencia a useMemo de useCallback?', 'useMemo memoriza el valor de retorno computado, mientras que useCallback memoriza la referencia a la función en sí misma.', 'standard', NULL, 2, 6, 2.6, datetime('now')),
  ('f2', 'b1-deepwork', '¿Qué es el principio del "Drenaje de Atención"?', 'Cuando alternas rápidamente entre tareas complejas, una fracción de tu foco mental queda rezagada en la tarea anterior.', 'standard', NULL, 1, 1, 2.5, datetime('now')),
  ('f3', 'c3-sqlite', '¿Qué significa el modo WAL en SQLite?', 'Write-Ahead Logging: permite lectores concurrentes sin bloquear a los escritores y mejora sustancialmente el rendimiento.', 'standard', NULL, 3, 12, 2.7, datetime('now', '+2 days')),
  ('f4', 'c2-python', '¿Qué es la similitud del coseno en embeddings vectoriales?', 'Mide el coseno del ángulo entre dos vectores multidimensionales, variando de -1 a 1, indicando afinidad semántica independiente de la magnitud.', 'standard', NULL, 0, 1, 2.5, datetime('now')),
  ('f5-occlusion', 'c1-react', 'Identifica los componentes clave de la arquitectura React', 'Virtual DOM y Fiber Reconciler', 'image_occlusion', '{"imageUrl":"data:image/svg+xml;utf8,<svg xmlns=''http://www.w3.org/2000/svg'' width=''600'' height=''300'' viewBox=''0 0 600 300''><rect width=''600'' height=''300'' fill=''%2318181b''/><text x=''300'' y=''50'' font-family=''sans-serif'' font-size=''20'' fill=''%23fafafa'' text-anchor=''middle''>Arquitectura React</text><rect x=''50'' y=''100'' width=''220'' height=''120'' rx=''8'' fill=''%230284c7''/><text x=''160'' y=''165'' font-family=''sans-serif'' font-size=''18'' fill=''%23ffffff'' text-anchor=''middle'' font-weight=''bold''>Virtual DOM</text><rect x=''330'' y=''100'' width=''220'' height=''120'' rx=''8'' fill=''%237c3aed''/><text x=''440'' y=''165'' font-family=''sans-serif'' font-size=''18'' fill=''%23ffffff'' text-anchor=''middle'' font-weight=''bold''>Fiber Reconciler</text></svg>","mode":"hide_all_reveal_one","masks":[{"id":"m1","x":8.33,"y":33.33,"width":36.66,"height":40.0,"label":"Virtual DOM","orderIndex":1},{"id":"m2","x":55.0,"y":33.33,"width":36.66,"height":40.0,"label":"Fiber Reconciler","orderIndex":2}]}', 0, 1, 2.5, datetime('now'));

-- Knowledge graph (concepts and connections)
INSERT INTO concept (id, name, description)
VALUES
  ('cp1', 'React 18', 'Biblioteca de renderizado reactivo y UI declarativa'),
  ('cp2', 'Virtual DOM', 'Representación ligera en memoria del árbol DOM nativo'),
  ('cp3', 'TypeScript', 'Superset tipado estáticamente para JavaScript'),
  ('cp4', 'SQLite WASM', 'Motor relacional de base de datos compilado a WebAssembly'),
  ('cp5', 'Active Recall', 'Técnica de aprendizaje de recuperación activa para potenciar memoria'),
  ('cp6', 'Algoritmo SM-2', 'Modelo matemático de repetición espaciada SuperMemo');

INSERT INTO knowledge_connection (id, source_id, target_id, connection_type, weight)
VALUES
  ('kc1', 'cp1', 'cp2', 'references', 1.0),
  ('kc2', 'cp1', 'cp3', 'requires', 0.8),
  ('kc3', 'cp5', 'cp6', 'contains', 1.0),
  ('kc4', 'cp4', 'cp3', 'related_to', 0.7);

-- Practice work (learner-produced artifacts linked to resources and concepts).
-- Inserted LAST: its foreign keys point at resources, lessons, and concepts that
-- must already exist (foreign_keys=ON). Covers all three statuses so the UI can
-- be exercised from the first launch without inventing metrics.
INSERT INTO practice_work (id, title, description, resource_id, lesson_id, concept_id, kind, status, artifact_url, notes, self_rating, completed_at)
VALUES
  ('pw1', 'Refactorizar un componente a custom hooks', 'Extrae la lógica de estado de un componente de clase a un custom hook tipado.', 'c1-react', 'l4', 'cp3', 'code', 'DONE', NULL, 'Me costó tipar el retorno como tupla const.', 4, datetime('now', '-3 days')),
  ('pw2', 'Implementar una consulta con índice B-Tree', 'Escribe una consulta que aproveche un índice y compara el plan antes y después.', 'c3-sqlite', NULL, 'cp4', 'exercise', 'IN_PROGRESS', NULL, 'Pendiente de medir tiempos con EXPLAIN QUERY PLAN.', NULL, NULL),
  ('pw3', 'Ensayo: atención y trabajo profundo', 'Relaciona el drenaje de atención con tus propias rutinas de estudio.', 'b1-deepwork', NULL, 'cp5', 'essay', 'PLANNED', NULL, 'Bosquejo de 300 palabras.', NULL, NULL);

-- Study notes
INSERT INTO note (id, resource_id, title, content, tags)
VALUES
  ('n1', 'c1-react', 'Patrones de Rendimiento en React 18', 'Evitar recreación de objetos inline en props cuando se usan componentes memoizados. Usar useId para accesibilidad garantizada.', 'react, performance, hooks'),
  ('n2', 'b1-deepwork', 'Las 4 Disciplinas de la Ejecución (4DX)', '1. Concentrarse en lo sumamente importante. 2. Medir las medidas de predicción. 3. Llevar un tablero de resultados convincente. 4. Crear una cadencia de rendición de cuentas.', 'enfoque, productividad, habitos');

-- Sample learning goal (the last INSERTs come at the end: their foreign keys
-- point at resources that must already exist). Goal PROGRESS is not persisted:
-- it derives from the course lessons on every read.
INSERT INTO learning_goal (id, title, description, kind, resource_id, target_value, target_date, status, created_at, updated_at)
VALUES
  ('g1-course', 'Terminar el curso de React 18', 'Completar todas las lecciones del máster antes de final de trimestre.', 'course', 'c1-react', NULL, date('now', '+21 days'), 'active', datetime('now', '-5 days'), datetime('now', '-5 days'));
`;
