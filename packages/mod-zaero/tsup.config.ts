import { defineConfig } from 'tsup';
import { createLibraryConfig } from '../../build-config/tsup.factory';

export default defineConfig(
  createLibraryConfig({
    globalName: 'Quake2ModZaero',
    browserBundle: false,
    external: [/@quake2ts\/.*/],
  }),
);
