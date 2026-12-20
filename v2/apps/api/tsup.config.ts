import { cp } from 'node:fs/promises';
import { defineConfig } from 'tsup';
export default defineConfig({ entry: { production: 'src/production.ts', worker: 'src/worker.ts', 'migrate-cli': 'src/migrate-cli.ts', ops: '../../tools/ops/src/cli.ts', 'uat-accounts': 'src/uat-accounts-cli.ts', 'account-provision': 'src/account-provision-cli.ts' }, format: ['esm'], target: 'node24', clean: true, splitting: false, sourcemap: false,
  noExternal: [/^@hms\//u], external: ['pg', 'zod'], async onSuccess() { await cp('../../packages/db/migrations', 'dist/migrations', { recursive: true }); } });
