import React from 'react';
import { Volume2, VolumeX } from 'lucide-react';
import type { SpeechSettings } from '../../services/speechService.ts';
import { Button, SectionHeading, cn } from '../ui/index.tsx';
import { Label } from '../ui/label.tsx';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '../ui/select.tsx';
import { Switch } from '../ui/switch.tsx';
import { useLanguage } from '../../hooks/useLanguage.ts';

/* The old INPUT_CLS metrics restored over the shadcn Select (same pattern
   as CourseDetail and GoalsView in passes 2–3). */
const SELECT_CLS = 'w-full rounded-lg border-line bg-canvas text-body shadow-none dark:bg-canvas';
const LABEL_CLS = 'mb-1 block text-meta font-medium leading-normal text-ink';

/** Sentinel value for the voice Select: Radix rejects `value=""`, and the
 * empty option (automatic voice) must stay selectable to keep parity with
 * the native <select> (same pattern as ReviewConfigPanel in pass 4). */
const VOICE_AUTO = '__none__';

export interface VoiceSectionProps {
  speechConfig: SpeechSettings;
  availableVoices: SpeechSynthesisVoice[];
  onUpdateSpeech: (patch: Partial<SpeechSettings>) => void;
  onTestVoice: () => void;
  isTestingVoice: boolean;
}

export const VoiceSection: React.FC<VoiceSectionProps> = ({
  speechConfig,
  availableVoices,
  onUpdateSpeech,
  onTestVoice,
  isTestingVoice
}) => {
  const { t } = useLanguage();

  return (
    <section aria-labelledby="settings-speech" className="space-y-4">
      <SectionHeading id="settings-speech" title={t('settings.voice.title')} description={t('settings.voice.desc')} />

      <div className="space-y-4 rounded-xl border border-line bg-surface p-4 shadow-card sm:p-5">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <Label className={LABEL_CLS} htmlFor="speech-rate">
              {t('settings.voice.rateLabel', { rate: speechConfig.rate })}
            </Label>
            <div className="flex items-center gap-2">
              {[0.8, 1.0, 1.25, 1.5].map((r) => (
                <button
                  key={r}
                  type="button"
                  onClick={() => onUpdateSpeech({ rate: r })}
                  className={cn(
                    'min-h-[44px] min-w-[44px] px-3 py-1.5 rounded-lg border text-meta transition-colors cursor-pointer',
                    speechConfig.rate === r
                      ? 'border-accent bg-accent-soft font-semibold text-accent'
                      : 'border-line bg-canvas text-muted hover:text-ink'
                  )}
                >
                  {r}x
                </button>
              ))}
            </div>
          </div>

          <div>
            <Label className={LABEL_CLS} htmlFor="speech-voice">
              {t('settings.voice.voiceLabel')}
            </Label>
            <Select
              value={speechConfig.voiceUri || VOICE_AUTO}
              onValueChange={(value) => onUpdateSpeech({ voiceUri: value === VOICE_AUTO ? '' : value })}
            >
              <SelectTrigger id="speech-voice" className={cn(SELECT_CLS, 'min-h-[44px]')}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectItem value={VOICE_AUTO}>{t('settings.voice.autoVoice')}</SelectItem>
                  {availableVoices.map((v) => (
                    <SelectItem key={v.voiceURI} value={v.voiceURI}>
                      {v.name} ({v.lang})
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-4 border-t border-line pt-4">
          <div className="flex items-center gap-3">
            <Switch
              id="speech-auto-read"
              checked={speechConfig.autoReadFlashcards}
              onCheckedChange={(checked) => onUpdateSpeech({ autoReadFlashcards: checked })}
            />
            <Label
              htmlFor="speech-auto-read"
              className="cursor-pointer text-secondary font-normal leading-normal text-ink"
            >
              {t('settings.voice.autoReadFlashcards')}
            </Label>
          </div>

          <Button
            size="sm"
            variant="outline"
            type="button"
            onClick={onTestVoice}
            disabled={isTestingVoice}
            className="min-h-[44px]"
          >
            {isTestingVoice ? <VolumeX size={14} className="text-accent animate-pulse" /> : <Volume2 size={14} />}
            <span>{isTestingVoice ? t('settings.voice.testing') : t('settings.voice.testVoice')}</span>
          </Button>
        </div>
      </div>
    </section>
  );
};
