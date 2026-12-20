import { defineConfig } from 'tsup';
export default defineConfig({
  entry: { 'desk-agent': 'src/index.ts' }, format: ['cjs'], platform: 'node', target: 'node24',
  outDir: 'dist', clean: true, sourcemap: false, splitting: false, bundle: true, removeNodeProtocol: false, noExternal: [/.*/],
  external: [/^node:/], outExtension: () => ({ js: '.cjs' }),
  metafile: true,
});
