import React from 'react';
import { Palette, Sun, Moon, PanelLeft, PanelBottom, Navigation } from 'lucide-react';
import { SectionHeading, cn } from '../ui/index.tsx';
import { Label } from '../ui/label.tsx';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '../ui/select.tsx';
import { useLanguage } from '../../hooks/useLanguage.ts';
import { useNavTheme, type NavTheme } from '../../hooks/useNavTheme.ts';
import { AUTO_LANGUAGE, SUPPORTED_LANGUAGES } from '../../i18n/languages.ts';
import { getTheme, setTheme, type ThemeMode } from '../../services/theme.ts';

/* The old INPUT_CLS metrics restored over the shadcn Select (same pattern
   as CourseDetail and GoalsView in passes 2–3). */
const SELECT_CLS = 'w-full rounded-lg border-line bg-canvas text-body shadow-none dark:bg-canvas';

export interface AppearanceSectionProps {
  theme: ThemeMode;
  onThemeChange: (theme: ThemeMode) => void;
}

export const ThemeToggle: React.FC = () => {
  const { t } = useLanguage();
  const [currentTheme, setCurrentTheme] = React.useState<ThemeMode>(getTheme());

  const handleSelect = (mode: ThemeMode) => {
    setTheme(mode);
    setCurrentTheme(mode);
  };

  return (
    <div
      role="radiogroup"
      aria-label={t('settings.theme.label')}
      className="inline-flex rounded-lg border border-line bg-canvas p-1"
    >
      <button
        type="button"
        role="radio"
        aria-checked={currentTheme === 'light'}
        onClick={() => handleSelect('light')}
        className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-md px-3 py-1.5 text-meta font-medium transition-colors ${
          currentTheme === 'light' ? 'bg-surface text-ink shadow-sm' : 'text-muted hover:text-ink'
        }`}
      >
        <Sun size={14} aria-hidden="true" />
        <span>{t('settings.theme.light')}</span>
      </button>
      <button
        type="button"
        role="radio"
        aria-checked={currentTheme === 'dark'}
        onClick={() => handleSelect('dark')}
        className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-md px-3 py-1.5 text-meta font-medium transition-colors ${
          currentTheme === 'dark' ? 'bg-surface text-ink shadow-sm' : 'text-muted hover:text-ink'
        }`}
      >
        <Moon size={14} aria-hidden="true" />
        <span>{t('settings.theme.dark')}</span>
      </button>
    </div>
  );
};

export const NavThemeToggle: React.FC = () => {
  const { t } = useLanguage();
  const [navTheme, setNavTheme] = useNavTheme();

  const optionCls = (value: NavTheme) =>
    `inline-flex min-h-[44px] items-center gap-1.5 rounded-md px-3 py-1.5 text-meta font-medium transition-colors ${
      navTheme === value ? 'bg-surface text-ink shadow-sm' : 'text-muted hover:text-ink'
    }`;

  return (
    <div
      role="radiogroup"
      aria-label={t('settings.navTheme.label')}
      className="inline-flex rounded-lg border border-line bg-canvas p-1"
    >
      <button
        type="button"
        role="radio"
        aria-checked={navTheme === 'legacy'}
        onClick={() => setNavTheme('legacy')}
        className={optionCls('legacy')}
      >
        <PanelLeft size={14} aria-hidden="true" />
        <span>{t('settings.navTheme.legacy')}</span>
      </button>
      <button
        type="button"
        role="radio"
        aria-checked={navTheme === 'new'}
        onClick={() => setNavTheme('new')}
        className={optionCls('new')}
      >
        <PanelBottom size={14} aria-hidden="true" />
        <span>{t('settings.navTheme.new')}</span>
      </button>
    </div>
  );
};

export const AppearanceSection: React.FC<AppearanceSectionProps> = () => {
  const { t, language, setLanguage } = useLanguage();

  return (
    <div className="space-y-6">
      <section aria-labelledby="settings-nav-theme" className="space-y-4">
        <SectionHeading
          id="settings-nav-theme"
          title={t('settings.navTheme.title')}
          description={t('settings.navTheme.desc')}
        />
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-line bg-surface p-4 shadow-card sm:p-5">
          <div className="flex items-start gap-3">
            <Navigation size={17} className="mt-0.5 text-accent" aria-hidden="true" />
            <div>
              <p className="text-item text-ink">{t('settings.navTheme.label')}</p>
              <p className="type-meta mt-0.5 max-w-md">{t('settings.navTheme.desc')}</p>
            </div>
          </div>
          <NavThemeToggle />
        </div>
      </section>

      <section aria-labelledby="settings-theme" className="space-y-4">
        <SectionHeading
          id="settings-theme"
          title={t('settings.appearance.title')}
          description={t('settings.appearance.desc')}
        />
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-line bg-surface p-4 shadow-card sm:p-5">
          <div className="flex items-start gap-3">
            <Palette size={17} className="mt-0.5 text-accent" aria-hidden="true" />
            <div>
              <p className="text-item text-ink">{t('settings.appearance.themeLabel')}</p>
              <p className="type-meta mt-0.5 max-w-md">
                <strong className="text-muted">{t('settings.appearance.lightName')}</strong>{' '}
                {t('settings.appearance.lightDesc')}{' '}
                <strong className="text-muted">{t('settings.appearance.darkName')}</strong>{' '}
                {t('settings.appearance.darkDesc')}
              </p>
            </div>
          </div>
          <ThemeToggle />
        </div>
      </section>

      <section aria-labelledby="settings-language" className="space-y-4">
        <SectionHeading
          id="settings-language"
          title={t('settings.language.title')}
          description={t('settings.language.desc')}
        />
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-line bg-surface p-4 shadow-card sm:p-5">
          <Label className="text-item text-ink" htmlFor="app-language">
            {t('settings.language.title')}
          </Label>
          <Select value={language} onValueChange={(value) => setLanguage(value as typeof language)}>
            <SelectTrigger id="app-language" className={cn(SELECT_CLS, 'min-h-[44px] w-auto')}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem value={AUTO_LANGUAGE}>{t('settings.language.auto')}</SelectItem>
                {SUPPORTED_LANGUAGES.map((lang) => (
                  <SelectItem key={lang.code} value={lang.code}>
                    {lang.nativeName}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </div>
      </section>
    </div>
  );
};
