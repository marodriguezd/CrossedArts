import type { StorybookConfig } from '@storybook/react-vite';

const config: StorybookConfig = {
  stories: ['../src/**/*.stories.@(ts|tsx)'],
  framework: {
    name: '@storybook/react-vite',
    options: {}
  },
  // The app ships its sql.js WASM and its shell service worker from public/;
  // the web adapter cannot open the database unless the WASM is served at
  // the root, exactly as in the real build.
  staticDirs: ['../public'],
  viteFinal: async (viteConfig) => {
    // The service-worker manifest injector lists the APP build's chunks for
    // precache. In Storybook that list would be wrong and the worker itself
    // is neutralised by the preview harness, so only that plugin is dropped;
    // every other app plugin (React, Tailwind, locale split, ORT runtime)
    // stays, so stories build with the app's real pipeline.
    const plugins = (viteConfig.plugins ?? [])
      .flat()
      .filter(
        (plugin) =>
          !(
            plugin &&
            typeof plugin === 'object' &&
            'name' in plugin &&
            (plugin as { name?: string }).name === 'crossedarts:inject-sw-manifest'
          )
      );
    return { ...viteConfig, plugins };
  }
};

export default config;
