import React from 'react';
import type { Preview } from '@storybook/react-vite';
import '../src/index.css';
import { setThemeMode, type ThemeMode } from '../src/hooks/useTheme.ts';
import { bootCrossedArts } from '../src/stories/harness.ts';

// The app registers its shell service worker in production builds. Inside
// Storybook that worker would cache the preview itself and serve stale
// prototypes, so the harness hides the API before the app boots: the updater
// then reports 'unsupported', exactly as on a browser without service-worker
// support. Everything else about the boot is the app's real one.
if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
  try {
    Object.defineProperty(navigator, 'serviceWorker', { value: undefined, configurable: true });
  } catch {
    // The property could not be redefined: previews still render; the worker
    // simply stays available, as it does in the deployed app.
  }
}

const preview: Preview = {
  globalTypes: {
    theme: {
      description: 'CrossedArts theme (house tokens via data-theme)',
      defaultValue: 'light',
      toolbar: {
        title: 'Theme',
        icon: 'circlehollow',
        items: [
          { value: 'light', title: 'Light' },
          { value: 'dark', title: 'Dark' }
        ],
        dynamicTitle: true
      }
    }
  },
  // Every story boots the real app environment first (locale + database +
  // demo seed), so no story renders against an uninitialised shell.
  loaders: [
    async () => {
      await bootCrossedArts();
      return {};
    }
  ],
  decorators: [
    (Story, context) => {
      setThemeMode((context.globals.theme as ThemeMode | undefined) ?? 'light');
      return React.createElement(
        'div',
        {
          style: {
            background: 'rgb(var(--c-canvas))',
            color: 'rgb(var(--c-ink))',
            minHeight: '100vh'
          }
        },
        Story()
      );
    }
  ],
  parameters: {
    layout: 'fullscreen'
  }
};

export default preview;
