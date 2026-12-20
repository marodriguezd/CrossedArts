import React from 'react';
import { ArrowUpRight, Brain, Link2 } from 'lucide-react';
import type { Course, UnorganizedResource } from '../../types/models.ts';
import { Badge, Button, Panel } from '../ui/index.tsx';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '../ui/select.tsx';
import { useLanguage } from '../../hooks/useLanguage.ts';

export interface UnorganizedResourcesSectionProps {
  unorganized: UnorganizedResource[];
  organizeFeedback: string | null;
  organizeTarget: Record<string, string>;
  onOrganizeTargetChange: (resourceId: string, courseId: string) => void;
  onOrganizeResource: (resourceId: string) => void;
  courses: Course[];
  onOpenResource?: (resourceId: string) => void;
  onStudyResource?: (resourceId: string, mode?: 'flashcards' | 'practice' | 'mixed') => void;
  /** Ids de recurso marcados como demo en demo_manifest. */
  demoResourceIds?: string[];
}

export const UnorganizedResourcesSection: React.FC<UnorganizedResourcesSectionProps> = ({
  unorganized,
  organizeFeedback,
  organizeTarget,
  onOrganizeTargetChange,
  onOrganizeResource,
  courses,
  onOpenResource,
  onStudyResource,
  demoResourceIds = []
}) => {
  const { t } = useLanguage();
  const demoResourceIdSet = new Set(demoResourceIds);
  if (unorganized.length === 0) return null;

  return (
    <Panel className="border-warning/40 p-4">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h2 className="type-micro flex items-center gap-2 text-warning">
          <Link2 size={13} aria-hidden="true" />
          Recursos sin organizar ({unorganized.length})
        </h2>
        {organizeFeedback && <span className="type-meta min-w-0 break-words">{organizeFeedback}</span>}
      </div>
      <p className="type-meta">Documentos importados que aún no están asociados a ningún curso, libro o concepto.</p>
      <ul className="mt-3 space-y-2">
        {unorganized.map((item) => (
          <li
            key={item.resource.id}
            className="flex flex-col gap-2 rounded-lg border border-line bg-canvas p-3 sm:flex-row sm:items-center"
          >
            <div className="min-w-0 flex-1">
              <p className="flex items-center gap-1.5 truncate text-meta font-semibold text-ink">
                <span className="truncate">{item.resource.title}</span>
                {demoResourceIdSet.has(item.resource.id) && <Badge tone="accent">{t('demo.badge')}</Badge>}
              </p>
              <p className="type-meta">{item.noteCount} fragmentos de estudio · sin conexiones</p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                size="sm"
                variant="outline"
                className="min-h-[40px]"
                onClick={() => onOpenResource?.(item.resource.id)}
                aria-label={`Abrir recurso ${item.resource.title}`}
              >
                <ArrowUpRight size={12} aria-hidden="true" /> Abrir
              </Button>
              <Button
                size="sm"
                variant="outline"
                className="min-h-[40px]"
                onClick={() => onStudyResource?.(item.resource.id, 'mixed')}
                aria-label={`Estudiar recurso ${item.resource.title}`}
              >
                <Brain size={12} aria-hidden="true" /> Estudiar
              </Button>
              <Select
                value={organizeTarget[item.resource.id] || undefined}
                onValueChange={(value) => onOrganizeTargetChange(item.resource.id, value)}
              >
                <SelectTrigger
                  aria-label={`Asociar ${item.resource.title} a un curso`}
                  className="min-h-[40px] w-full rounded-lg bg-canvas px-2 text-meta sm:w-auto"
                >
                  <SelectValue placeholder={`Elegir curso…`} />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {courses.map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {c.title}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
              <Button
                size="sm"
                variant="solid"
                className="min-h-[40px]"
                onClick={() => onOrganizeResource(item.resource.id)}
                disabled={!organizeTarget[item.resource.id]}
              >
                Asociar
              </Button>
            </div>
          </li>
        ))}
      </ul>
    </Panel>
  );
};
