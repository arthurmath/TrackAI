import { mergeConfig } from 'vite';
import base from './vite.config';

/** Server of the end-to-end tests. Its own cache lets it run beside the development server. */
export default mergeConfig(base, {
  cacheDir: 'node_modules/.vite-e2e',
  server: { open: false },
});
