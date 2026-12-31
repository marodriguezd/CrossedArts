import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ArrowLeft, BookOpen, Check, File, FileText, Info, Loader2, Music, Video } from 'lucide-react';
import {
  loadDuplicateCopy,
  type DuplicateAsset,
  type DuplicateCopy,
  type DuplicateProgress,
  type DuplicateResource,
  type DuplicateStore
} from '../platform/duplicate.ts';
import { getConfiguredBackendClient, type BackendClient } from '../platform/backend.ts';
import { HostPlayback } from './HostPlayback.tsx';
import { HostWake } from './HostWake.tsx';
import { formatLocalDateTime } from '../services/localDate.ts';
import { useLanguage } from '../hooks/useLanguage.ts';
import { Alert, Badge, Button, Card, CardContent, CardHeader, CardTitle } from '../components/ui/index.tsx';

export interface DuplicateBrowseProps {
  onBack: () => void;
  /** Injectable copy store (stories/tests); undefined = default. */
  store?: DuplicateStore;
  /** The linked backend client (V5b: host playback); `undefined`
   * resolves the configured one, `null` means unlinked — browsing
   * the copy works the same, but no asset offers «Ver en el
   * anfitrión»: there is no host to stream from. */
  client?: BackendClient | null;
}

const COVER_MIME_BY_EXTENSION: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif'
};

/** Segundos → `m:ss` (o `h:mm:ss`): el reloj del progreso, sin copia. */
function formatMediaClock(totalSeconds: number): string {
  const safe = Number.isFinite(totalSeconds) && totalSeconds > 0 ? Math.floor(totalSeconds) : 0;
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  const mm = hours > 0 ? String(minutes).padStart(2, '0') : String(minutes);
  const ss = String(seconds).padStart(2, '0');
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

const MediaIcon: React.FC<{ mediaType: string }> = ({ mediaType }) => {
  if (mediaType === 'video') return <Video size={15} aria-hidden="true" />;
  if (mediaType === 'audio') return <Music size={15} aria-hidden="true" />;
  if (mediaType === 'pdf' || mediaType === 'epub' || mediaType === 'document') {
    return <FileText size={15} aria-hidden="true" />;
  }
  return <File size={15} aria-hidden="true" />;
};

/** Una fila de activo de la copia: metadatos, progreso y subtítulo —
 * y al tocarla, la verdad del duplicado: el archivo no está aquí, se
 * emite desde el anfitrión. Con enlace, un activo de vídeo/audio
 * ofrece además la emisión de verdad (V5b, `HostPlayback`); sin
 * enlace, la fila se queda en la nota, como siempre. */
const AssetRow: React.FC<{
  asset: DuplicateAsset;
  progress: DuplicateProgress | null;
  hasSubtitles: boolean;
  selected: boolean;
  onSelect: (assetId: string | null) => void;
  playbackClient: BackendClient | null;
  /** La generación de despertar (V7b): cuando el anfitrión despierta
   * tras estar dormido, el reproductor se remonta y vuelve a pedir el
   * plan en vez de quedarse con el error del intento dormido. */
  playbackGeneration: number;
}> = ({ asset, progress, hasSubtitles, selected, onSelect, playbackClient, playbackGeneration }) => {
  const { t } = useLanguage();
  const mediaLabel =
    asset.mediaType === 'video'
      ? t('backendDuplicate.mediaVideo')
      : asset.mediaType === 'audio'
        ? t('backendDuplicate.mediaAudio')
        : asset.mediaType === 'pdf' || asset.mediaType === 'epub' || asset.mediaType === 'document'
          ? t('backendDuplicate.mediaDocument')
          : t('backendDuplicate.mediaFile');
  return (
    <li>
      <button
        type="button"
        onClick={() => onSelect(selected ? null : asset.id)}
        aria-expanded={selected}
        className="flex w-full flex-wrap items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-accent/5"
      >
        <span className="text-muted">
          <MediaIcon mediaType={asset.mediaType} />
        </span>
        <span className="min-w-0 flex-1 truncate text-body text-ink">{asset.fileName}</span>
        <Badge tone="neutral">{mediaLabel}</Badge>
        {hasSubtitles && <Badge tone="accent">{t('backendDuplicate.subtitlesBadge')}</Badge>}
        {progress?.isWatched && (
          <Badge tone="success">
            <Check size={12} aria-hidden="true" />
            {t('backendDuplicate.watched')}
          </Badge>
        )}
        {progress && !progress.isWatched && progress.lastPosition > 0 && (
          <span className="text-meta text-muted">
            {t('backendDuplicate.progressLine', {
              position: formatMediaClock(progress.lastPosition),
              duration: formatMediaClock(progress.duration)
            })}
          </span>
        )}
      </button>
      {selected && (
        <div className="space-y-2">
          <Alert tone="info" className="mt-1 ml-2">
            <Info size={14} className="shrink-0" aria-hidden="true" />
            <span>{t('backendDuplicate.streamNote')}</span>
          </Alert>
          {playbackClient !== null && (asset.mediaType === 'video' || asset.mediaType === 'audio') && (
            <HostPlayback key={playbackGeneration} client={playbackClient} asset={asset} progress={progress} />
          )}
        </div>
      )}
    </li>
  );
};

/** El hojeo de solo lectura de la copia ligera (V4b): cursos y libros
 * con sus portadas (desde la propia copia, sin llamar al anfitrión),
 * la estructura de lecciones, el progreso por activo y los subtítulos
 * disponibles — rotulado siempre con la fecha de la copia. La copia
 * no se mezcla con el estado propio de la app: es referencia. Desde
 * V5b, con el backend enlazado, los activos de vídeo/audio se emiten
 * desde el anfitrión (`HostPlayback`); sin enlace, el hojeo no llama
 * a nadie, como siempre. Desde V7b, si el enlace existe pero el
 * anfitrión no responde y su MAC se aprendió en vida, la cabecera
 * ofrece despertarlo (`HostWake`): dormido se hojea la copia, que es
 * exactamente el trato de la visión. */
export const DuplicateBrowse: React.FC<DuplicateBrowseProps> = ({ onBack, store, client: clientProp }) => {
  const { t } = useLanguage();
  // El cliente se captura una vez (como en la sección de la copia):
  // su identidad estable mantiene quietos los efectos de la vista.
  const [client] = useState<BackendClient | null>(() =>
    clientProp !== undefined ? clientProp : getConfiguredBackendClient()
  );
  const [copy, setCopy] = useState<DuplicateCopy | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [selectedAssetId, setSelectedAssetId] = useState<string | null>(null);
  const [wakeGeneration, setWakeGeneration] = useState(0);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const { copy: loaded, error } = await loadDuplicateCopy(store);
      if (cancelled) return;
      setCopy(loaded);
      setLoadFailed(error !== null);
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [store]);

  // Portadas como object URLs desde los bytes de la propia copia;
  // se revocan al salir, como manda la disciplina de la casa.
  const coverUrls = useMemo(() => {
    const urls = new Map<string, string>();
    if (!copy || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return urls;
    for (const [entry, bytes] of copy.covers) {
      const dot = entry.lastIndexOf('.');
      const mime = COVER_MIME_BY_EXTENSION[dot >= 0 ? entry.slice(dot).toLowerCase() : ''] ?? 'image/jpeg';
      urls.set(entry, URL.createObjectURL(new Blob([bytes.slice()], { type: mime })));
    }
    return urls;
  }, [copy]);

  useEffect(() => {
    return () => {
      if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        for (const url of coverUrls.values()) URL.revokeObjectURL(url);
      }
    };
  }, [coverUrls]);

  const progressByAsset = useMemo(() => {
    const map = new Map<string, DuplicateProgress>();
    for (const row of copy?.progress ?? []) map.set(row.mediaAssetId, row);
    return map;
  }, [copy]);

  const assetsByLesson = useMemo(() => {
    const map = new Map<string, DuplicateAsset[]>();
    for (const asset of copy?.assets ?? []) {
      if (!asset.lessonId) continue;
      const list = map.get(asset.lessonId) ?? [];
      list.push(asset);
      map.set(asset.lessonId, list);
    }
    return map;
  }, [copy]);

  const assetsByResource = useMemo(() => {
    const map = new Map<string, DuplicateAsset[]>();
    for (const asset of copy?.assets ?? []) {
      if (asset.lessonId) continue;
      const list = map.get(asset.resourceId) ?? [];
      list.push(asset);
      map.set(asset.resourceId, list);
    }
    return map;
  }, [copy]);

  const renderAsset = (asset: DuplicateAsset) => (
    <AssetRow
      key={asset.id}
      asset={asset}
      progress={progressByAsset.get(asset.id) ?? null}
      hasSubtitles={copy?.subtitles.has(asset.id) ?? false}
      selected={selectedAssetId === asset.id}
      onSelect={setSelectedAssetId}
      playbackClient={client}
      playbackGeneration={wakeGeneration}
    />
  );

  const renderCover = (resource: DuplicateResource) => {
    const url = resource.coverEntry ? coverUrls.get(resource.coverEntry) : undefined;
    if (!url) return null;
    return <img src={url} alt="" className="h-20 w-16 shrink-0 rounded-md object-cover" loading="lazy" />;
  };

  const courses = (copy?.resources ?? []).filter((resource) => resource.type === 'course');
  const books = (copy?.resources ?? []).filter((resource) => resource.type === 'book');

  return (
    <div className="mx-auto max-w-4xl animate-fade-in space-y-6">
      <header className="space-y-3 border-b border-line pb-5">
        <Button variant="quiet" size="sm" onClick={onBack} className="min-h-[36px] -ml-2">
          <ArrowLeft size={15} aria-hidden="true" />
          {t('backendDuplicate.browseBack')}
        </Button>
        <div>
          <h1 className="type-display text-ink">{t('backendDuplicate.browseTitle')}</h1>
          {copy && (
            <p className="mt-1">
              <Badge tone="accent">
                {t('backendDuplicate.browseLabel', { date: formatLocalDateTime(copy.manifest.generatedAt) })}
              </Badge>
            </p>
          )}
        </div>
        {client && <HostWake client={client} onAwake={() => setWakeGeneration((generation) => generation + 1)} />}
      </header>

      {loading ? (
        <p className="flex items-center gap-2 text-meta text-muted">
          <Loader2 size={14} className="animate-spin" aria-hidden="true" />
          {t('backendDuplicate.loading')}
        </p>
      ) : loadFailed ? (
        <Alert tone="error">
          <AlertTriangle size={14} className="shrink-0" aria-hidden="true" />
          <span>{t('backendDuplicate.errorStored')}</span>
        </Alert>
      ) : !copy ? (
        <Card>
          <CardContent className="pt-4">
            <p className="text-body text-muted">{t('backendDuplicate.browseEmpty')}</p>
          </CardContent>
        </Card>
      ) : (
        <>
          <section aria-labelledby="duplicate-courses" className="space-y-4">
            <h2 id="duplicate-courses" className="type-section text-ink">
              {t('backendDuplicate.coursesTitle')}
            </h2>
            {courses.length === 0 && <p className="text-body text-muted">{t('backendDuplicate.noCourses')}</p>}
            <ul className="space-y-3">
              {courses.map((course) => {
                const modules = (copy.modules ?? [])
                  .filter((module) => module.courseId === course.id)
                  .sort((a, b) => a.orderIndex - b.orderIndex);
                const lessonCount = (copy.lessons ?? []).filter((lesson) =>
                  modules.some((module) => module.id === lesson.moduleId)
                ).length;
                return (
                  <li key={course.id}>
                    <Card>
                      <CardHeader>
                        <div className="flex gap-3">
                          {renderCover(course)}
                          <div className="min-w-0 space-y-1">
                            <CardTitle>{course.title}</CardTitle>
                            {course.description && <p className="text-body text-muted">{course.description}</p>}
                            <p className="text-meta text-muted">
                              {t('backendDuplicate.lessonsCount', { count: lessonCount })}
                            </p>
                          </div>
                        </div>
                      </CardHeader>
                      <CardContent className="space-y-4">
                        {modules.map((module) => {
                          const lessons = (copy.lessons ?? [])
                            .filter((lesson) => lesson.moduleId === module.id)
                            .sort((a, b) => a.orderIndex - b.orderIndex);
                          return (
                            <div key={module.id} className="space-y-1.5">
                              <h3 className="text-body font-semibold text-ink">{module.title}</h3>
                              <ul className="space-y-1">
                                {lessons.map((lesson) => (
                                  <li key={lesson.id} className="space-y-1">
                                    <div className="flex flex-wrap items-center gap-2 px-2">
                                      <span className="text-body text-ink">{lesson.title}</span>
                                      {lesson.isCompleted && (
                                        <Badge tone="success">
                                          <Check size={12} aria-hidden="true" />
                                          {t('backendDuplicate.completedBadge')}
                                        </Badge>
                                      )}
                                    </div>
                                    <ul className="space-y-0.5">
                                      {(assetsByLesson.get(lesson.id) ?? []).map(renderAsset)}
                                    </ul>
                                  </li>
                                ))}
                              </ul>
                            </div>
                          );
                        })}
                        {(assetsByResource.get(course.id) ?? []).length > 0 && (
                          <ul className="space-y-0.5">{(assetsByResource.get(course.id) ?? []).map(renderAsset)}</ul>
                        )}
                      </CardContent>
                    </Card>
                  </li>
                );
              })}
            </ul>
          </section>

          <section aria-labelledby="duplicate-books" className="space-y-4">
            <h2 id="duplicate-books" className="type-section text-ink">
              {t('backendDuplicate.booksTitle')}
            </h2>
            {books.length === 0 && <p className="text-body text-muted">{t('backendDuplicate.noBooks')}</p>}
            <ul className="space-y-3">
              {books.map((book) => (
                <li key={book.id}>
                  <Card>
                    <CardContent className="space-y-3 pt-4">
                      <div className="flex gap-3">
                        {renderCover(book)}
                        <div className="min-w-0 space-y-1">
                          <p className="flex items-center gap-2 text-body font-semibold text-ink">
                            <BookOpen size={15} aria-hidden="true" />
                            {book.title}
                          </p>
                          {book.author && <p className="text-body text-muted">{book.author}</p>}
                          {book.description && <p className="text-body text-muted">{book.description}</p>}
                          {typeof book.readingPercentage === 'number' && (
                            <p className="text-meta text-muted">
                              {t('backendDuplicate.bookProgress', { percent: Math.round(book.readingPercentage) })}
                            </p>
                          )}
                        </div>
                      </div>
                      {(assetsByResource.get(book.id) ?? []).length > 0 && (
                        <ul className="space-y-0.5">{(assetsByResource.get(book.id) ?? []).map(renderAsset)}</ul>
                      )}
                    </CardContent>
                  </Card>
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
    </div>
  );
};
