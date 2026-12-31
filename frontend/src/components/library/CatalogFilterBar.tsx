import React from 'react';
import { Plus, FileUp, FolderOpen, Import, Loader2 } from 'lucide-react';
import { Button, SearchInput } from '../ui/index.tsx';
import { ToggleGroup, ToggleGroupItem } from '../ui/toggle-group.tsx';
import { useLanguage } from '../../hooks/useLanguage.ts';

export type LibraryFilterMode = 'all' | 'courses' | 'books';

export interface CatalogFilterBarProps {
  query: string;
  onQueryChange: (q: string) => void;
  filter: LibraryFilterMode;
  onFilterChange: (f: LibraryFilterMode) => void;
  onCreateCourse: () => void;
  onImportDocuments: () => void;
  onMountLocalFolder: () => void;
  /** Opens the host-backend import section (V2b); absent = not offered. */
  onOpenBackendImport?: () => void;
  isImporting: boolean;
  fileInputRef: React.RefObject<HTMLInputElement | null>;
  onFilesSelected: (e: React.ChangeEvent<HTMLInputElement>) => void;
  children?: React.ReactNode;
}

export const CatalogFilterBar: React.FC<CatalogFilterBarProps> = ({
  query,
  onQueryChange,
  filter,
  onFilterChange,
  onCreateCourse,
  onImportDocuments,
  onMountLocalFolder,
  onOpenBackendImport,
  isImporting,
  fileInputRef,
  onFilesSelected,
  children
}) => {
  const { t } = useLanguage();

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="type-display text-ink">{t('library.title')}</h1>
          <p className="type-secondary mt-1">{t('library.subtitle')}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Hidden file-selection input */}
          <input
            type="file"
            ref={fileInputRef}
            onChange={onFilesSelected}
            multiple
            accept=".txt,.md,.markdown,.pdf,.epub"
            className="hidden"
          />

          <Button
            variant="outline"
            onClick={onCreateCourse}
            title="Crear un curso estructurado"
            className="min-h-[44px] w-full sm:w-auto"
          >
            <Plus size={15} aria-hidden="true" />
            Crear curso
          </Button>

          <Button
            variant="outline"
            onClick={onImportDocuments}
            disabled={isImporting}
            title="Importar documentos locales (.txt, .md, .pdf, .epub)"
            className="min-h-[44px] w-full sm:w-auto"
          >
            {isImporting ? (
              <Loader2 size={15} className="animate-spin" aria-hidden="true" />
            ) : (
              <FileUp size={15} aria-hidden="true" />
            )}
            {isImporting ? 'Importando…' : 'Importar documentos'}
          </Button>

          <Button
            variant="outline"
            onClick={onMountLocalFolder}
            title="Escanear carpeta local con File System Access API"
            className="min-h-[44px] w-full sm:w-auto"
          >
            <FolderOpen size={15} aria-hidden="true" />
            Vincular carpeta local
          </Button>

          {onOpenBackendImport && (
            <Button variant="outline" onClick={onOpenBackendImport} className="min-h-[44px] w-full sm:w-auto">
              <Import size={15} aria-hidden="true" />
              {t('library.backendImport')}
            </Button>
          )}
        </div>
      </div>

      {children}

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <SearchInput
          label={t('library.searchLabel')}
          placeholder={t('library.searchPlaceholder')}
          value={query}
          onChange={onQueryChange}
          className="w-full sm:w-80"
        />
        <ToggleGroup
          type="single"
          variant="pill"
          size="sm"
          value={filter}
          onValueChange={(value) => {
            if (value) onFilterChange(value as LibraryFilterMode);
          }}
          aria-label="Filtrar por tipo"
          className="flex-wrap gap-1.5"
        >
          {(['all', 'courses', 'books'] as const).map((mode) => (
            <ToggleGroupItem key={mode} value={mode}>
              {mode === 'all' ? 'Todo' : mode === 'courses' ? 'Cursos' : 'Libros'}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>
    </div>
  );
};
