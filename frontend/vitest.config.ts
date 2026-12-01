import { defineConfig } from 'vitest/config';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import path from 'path';

const alias = {
  $lib: path.resolve(__dirname, 'src/lib'),
  // SvelteKit's virtual modules don't exist outside its build; the stub is what
  // lets a module that reads `browser`/`dev`/`version` be unit tested at all.
  '$app/environment': path.resolve(__dirname, 'test/stubs/app-environment.ts'),
  '$app/navigation': path.resolve(__dirname, 'test/stubs/app-navigation.ts'),
};

// The welcome tour's text is a docs page (src/lib/content/welcome.ts imports it
// with ?raw). This config doesn't load vite.config.ts, so the jsdom project's
// transform needs it allowed here too. A directory, not the file: Vite also checks
// the id with its query (welcome.md?raw), which only a directory prefix matches.
const fsAllow = [__dirname, path.resolve(__dirname, '../docs-site/src/content/docs')];

export default defineConfig({
  test: {
    projects: [
      {
        // Plain unit tests (node environment). Rune modules are excluded: they
        // need the Svelte compiler, so their tests run in the project below.
        test: {
          name: 'unit',
          include: ['src/**/*.test.ts'],
          exclude: ['src/**/*.component.test.ts', 'src/**/*.svelte.test.ts'],
        },
        resolve: { alias },
      },
      {
        // Everything that needs the Svelte compiler, in jsdom: components mounted
        // from .svelte files, and the rune-based stores/hooks in .svelte.ts modules
        // (an uncompiled $state() is just an undefined identifier).
        plugins: [svelte({ hot: false })],
        test: {
          name: 'component',
          include: ['src/**/*.component.test.ts', 'src/**/*.svelte.test.ts'],
          environment: 'jsdom',
          // jsdom alone isn't enough on current Node — see the setup file.
          setupFiles: ['./test/setup/browser-storage.ts'],
        },
        resolve: { alias, conditions: ['browser'] },
        server: { fs: { allow: fsAllow } },
      },
    ],
  },
});
