import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Timer, Play, Pause, RotateCcw, SkipForward, Coffee, Brain, X } from 'lucide-react';
import {
  PomodoroPhase,
  PomodoroState,
  formatCountdown,
  getPomodoroRemaining,
  loadPomodoro,
  pausePomodoro,
  resetPomodoro,
  savePomodoro,
  skipPomodoroPhase,
  startPomodoro,
  tickPomodoro
} from '../../services/pomodoro.ts';
import { useLanguage } from '../../hooks/useLanguage.ts';
import { cn } from '../ui/index.tsx';

/** Soft chime generated with the Web Audio API (no external files). */
function playSoftChime(): void {
  try {
    const Ctx = window.AudioContext || (window as any).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const notes = [660, 880];
    notes.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const start = ctx.currentTime + i * 0.28;
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.12, start + 0.04);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.55);
      osc.connect(gain).connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.6);
    });
    setTimeout(() => void ctx.close().catch(() => {}), 1500);
  } catch {
    // No audio available (blocked or unsupported): the visual alert suffices.
  }
}

const PHASE_LABEL: Record<PomodoroPhase, string> = { focus: 'Enfoque', break: 'Descanso' };

export const PomodoroTimer: React.FC = () => {
  const { t } = useLanguage();
  const [state, setState] = useState<PomodoroState>(() => loadPomodoro());
  const [now, setNow] = useState(() => Date.now());
  const [alert, setAlert] = useState<PomodoroPhase | null>(null);
  const stateRef = useRef(state);
  stateRef.current = state;

  const commit = useCallback((next: PomodoroState) => {
    setState(next);
    savePomodoro(next);
  }, []);

  // Clock: ticks only while running, refreshing the display and detecting phase end.
  useEffect(() => {
    if (state.status !== 'running') return;
    const id = setInterval(() => {
      const t = Date.now();
      setNow(t);
      const result = tickPomodoro(stateRef.current, t);
      if (result.finished) {
        commit(result.state);
        setAlert(result.finished);
        playSoftChime();
      }
    }, 500);
    return () => clearInterval(id);
  }, [state.status, commit]);

  // Accessible cue: sync the tab title with the countdown.
  useEffect(() => {
    const original = document.title;
    if (state.status === 'running') {
      document.title = `${formatCountdown(getPomodoroRemaining(state, now))} · ${PHASE_LABEL[state.phase]}`;
    }
    return () => {
      document.title = original;
    };
  }, [state, now]);

  const remaining = getPomodoroRemaining(state, now);
  const running = state.status === 'running';
  const PhaseIcon = state.phase === 'focus' ? Brain : Coffee;

  const toggle = () => {
    const t = Date.now();
    setNow(t);
    setAlert(null);
    commit(running ? pausePomodoro(state, t) : startPomodoro(state, t));
  };

  const btn =
    'inline-flex h-11 w-11 items-center justify-center rounded-md text-muted transition-colors hover:bg-accent-soft/60 hover:text-ink';

  return (
    <div className="relative">
      <div
        className={cn(
          'flex h-11 items-center gap-1.5 rounded-lg border px-2',
          running ? 'border-accent/50 bg-accent-soft/50' : 'border-line bg-surface'
        )}
        role="group"
        aria-label="Temporizador Pomodoro"
      >
        <PhaseIcon size={14} className={running ? 'text-accent' : 'text-muted'} aria-hidden="true" />
        <span
          className="min-w-[3.1rem] text-center font-mono text-secondary font-semibold text-ink"
          aria-live="off"
          title={`${PHASE_LABEL[state.phase]} · ciclos completados: ${state.completedFocus}`}
        >
          {formatCountdown(remaining)}
        </span>
        <button
          type="button"
          onClick={toggle}
          className={btn}
          aria-label={running ? 'Pausar temporizador' : `Iniciar ${PHASE_LABEL[state.phase].toLowerCase()}`}
          title={running ? 'Pausar' : `Iniciar ${PHASE_LABEL[state.phase].toLowerCase()}`}
        >
          {running ? <Pause size={13} aria-hidden="true" /> : <Play size={13} aria-hidden="true" />}
        </button>
        <button
          type="button"
          onClick={() => {
            setAlert(null);
            commit(resetPomodoro(state));
          }}
          className={cn(btn, 'hidden md:inline-flex')}
          aria-label="Reiniciar fase"
          title="Reiniciar fase"
        >
          <RotateCcw size={12} aria-hidden="true" />
        </button>
        <button
          type="button"
          onClick={() => {
            setAlert(null);
            commit(skipPomodoroPhase(state));
          }}
          className={cn(btn, 'hidden md:inline-flex')}
          aria-label={`Saltar a ${state.phase === 'focus' ? 'descanso' : 'enfoque'}`}
          title="Saltar fase"
        >
          <SkipForward size={12} aria-hidden="true" />
        </button>
      </div>

      {alert && (
        <div
          role="status"
          aria-live="assertive"
          className="fixed inset-x-4 top-16 z-50 flex items-start gap-2 rounded-lg border border-accent/40 bg-raised p-3 shadow-pop animate-fade-in sm:absolute sm:inset-x-auto sm:right-0 sm:top-12 sm:w-64"
        >
          <Timer size={16} className="mt-0.5 shrink-0 text-accent" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <p className="text-secondary font-semibold text-ink">
              {alert === 'focus' ? t('pomodoro.focusDone') : t('pomodoro.breakDone')}
            </p>
            <p className="type-meta mt-0.5">
              {alert === 'focus' ? t('pomodoro.takeBreak') : t('pomodoro.nextRound')}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setAlert(null)}
            className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-muted hover:text-ink"
            aria-label="Cerrar aviso"
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
};
