import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vite';

// The OAuth client metadata (/client-metadata.json) is served by a Pages
// Function, functions/client-metadata.json.ts, from each request's origin.
export default defineConfig({
  plugins: [svelte()],
  // The loopback OAuth client must be served from 127.0.0.1, not localhost.
  server: { host: '127.0.0.1', port: 5173 },
  preview: { host: '127.0.0.1', port: 4173 },
});
