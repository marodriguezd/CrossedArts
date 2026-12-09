import React from 'react';
import { Mountain } from 'lucide-react';
import { useLanguage } from '../../hooks/useLanguage.ts';
import { Panel, cn } from '../ui/index.tsx';
import {
  MOUNTAIN_TRAIL,
  clampPercent,
  computeOverallProgress,
  pointAtPercent,
  resolveMilestones,
  toPolylinePoints,
  type MountainStageDefinition,
  type ProgressSource
} from '../../services/mountainPath.ts';

interface MountainProgressProps {
  /** Real resources whose average drives the climb (global view). */
  resources?: ProgressSource[];
  /** Progress precomputed by the caller (scoped view): takes priority over `resources` so the
   * SAME trail math is reused — no second mountain implementation. */
  progress?: number;
  /** Milestones to show; without them the library generics are used. */
  stages?: readonly MountainStageDefinition[];
  title?: string;
  subtitle?: string;
  scopeLabel?: string;
  className?: string;
}

/** Mountain progress over REAL average progress; the accessible label describes the exact
 * position. No synthetic data: without resources progress is 0 and an empty message says so. */
export const MountainProgress: React.FC<MountainProgressProps> = ({
  resources = [],
  progress: progressOverride,
  stages,
  title = 'Camino a la cima',
  subtitle,
  scopeLabel = 'la biblioteca',
  className
}) => {
  const { t } = useLanguage();
  const progress =
    typeof progressOverride === 'number' ? clampPercent(Math.round(progressOverride)) : computeOverallProgress(resources);
  const hasCustomStages = Array.isArray(stages) && stages.length > 0;
  const milestones = resolveMilestones(progress, hasCustomStages ? stages : undefined);
  const marker = pointAtPercent(MOUNTAIN_TRAIL, progress);
  const reached = milestones.filter((milestone) => milestone.reached);

  return (
    <Panel className={cn('p-5', className)}>
      <div className="flex items-center gap-2">
        <Mountain size={16} className="text-accent" aria-hidden="true" />
        <h2 className="type-title text-ink">{title}</h2>
      </div>
      <p className="type-secondary mt-1">
        {subtitle ?? 'Progreso medio de tu biblioteca, de la base a la cumbre.'}
      </p>

      <div className="mt-4 flex items-center justify-between">
        <span className="text-2xl font-semibold text-ink">{progress}%</span>
        <span className="type-meta">
          {!hasCustomStages && typeof progressOverride !== 'number' && resources.length === 0
            ? t('mountain.empty')
            : `${reached.length}/${milestones.length} hitos alcanzados`}
        </span>
      </div>

      <svg
        viewBox="0 0 100 100"
        className="mt-3 h-44 w-full text-accent"
        role="img"
        aria-label={`Progreso de ${scopeLabel}: ${progress} por ciento del camino a la cumbre`}
      >
        <path
          d="M0 100 L8 92 L24 78 L34 82 L50 48 L64 42 L82 12 L92 48 L100 70 L100 100 Z"
          className="fill-accent-soft"
        />

        <polyline
          points={toPolylinePoints([{ x: 82, y: 12 }, { x: 74, y: 32 }])}
          className="stroke-line"
          fill="none"
          strokeWidth="1.2"
          strokeLinecap="round"
        />

        <polyline
          points={toPolylinePoints(MOUNTAIN_TRAIL)}
          className="stroke-ink/50"
          fill="none"
          strokeWidth="1.4"
          strokeDasharray="3 2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />

        {milestones
          .filter((milestone) => milestone.reached && milestone.percent > 0)
          .map((milestone) => {
            const point = pointAtPercent(MOUNTAIN_TRAIL, milestone.percent);
            return (
              <circle
                key={milestone.percent}
                cx={point.x}
                cy={point.y}
                r="1.8"
                className="fill-success"
              />
            );
          })}

        <circle cx={marker.x} cy={marker.y} r="3.4" className="fill-accent" />
        <circle cx={marker.x} cy={marker.y} r="1.3" className="fill-on-accent" />
      </svg>

      {/* Milestones as text: readable without relying on the SVG. */}
      <ol className="mt-3 space-y-1.5" aria-label="Hitos del camino">
        {milestones.map((milestone) => (
          <li key={milestone.percent} className="flex items-start justify-between gap-3">
            <div className="flex min-w-0 items-start gap-2">
              <span
                aria-hidden="true"
                className={cn(
                  'mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full',
                  milestone.reached ? 'bg-success' : 'bg-line'
                )}
              />
              <span
                className={cn(
                  'type-meta break-words',
                  milestone.reached ? 'font-semibold text-ink' : 'text-muted'
                )}
              >
                {milestone.label}
              </span>
            </div>
            <span className="type-meta shrink-0 text-faint">{milestone.percent}%</span>
          </li>
        ))}
      </ol>
    </Panel>
  );
};
