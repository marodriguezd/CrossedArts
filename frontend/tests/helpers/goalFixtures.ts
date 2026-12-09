import type { GoalProgressContext } from '../../src/services/goals.ts';
import type { LearningGoal } from '../../src/types/models.ts';

export function makeGoal(overrides: Partial<LearningGoal> & { id: string }): LearningGoal {
  return {
    title: 'Meta de prueba',
    kind: 'custom',
    status: 'active',
    ...overrides
  };
}

export function makeGoalContext(overrides: Partial<GoalProgressContext> = {}): GoalProgressContext {
  return {
    courses: new Map(),
    books: new Map(),
    practice: [],
    studyMinutesByGoal: new Map(),
    ...overrides
  };
}
