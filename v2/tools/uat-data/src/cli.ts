import { generateDataset, importSyntheticData, initializeUatEnvironment, type SyntheticMode } from './index.js';

async function main(): Promise<void> {
  const modeArgument = process.argv[2];
  const mode: SyntheticMode = modeArgument === 'empty' || modeArgument === 'scenario' || modeArgument === 'team'
    ? modeArgument : (() => { throw new Error('SYNTHETIC_MODE_REQUIRED'); })();
  const command = process.argv[3] ?? '--manifest';
  if (command === '--manifest') {
    process.stdout.write(`${JSON.stringify(generateDataset(mode), null, 2)}\n`);
    return;
  }
  const connectionString = process.env['V2_UAT_DATABASE_URL'];
  const markerToken = process.env['V2_UAT_MARKER'];
  if (!connectionString || !markerToken) throw new Error('UAT_CONFIGURATION_REQUIRED');
  if (command === '--initialize-environment') {
    await initializeUatEnvironment({ connectionString, markerToken });
    process.stdout.write('已从空库完成迁移并初始化 UAT 环境标记；尚未导入数据。\n');
  } else if (command === '--import') {
    process.stdout.write(`${JSON.stringify(await importSyntheticData({ connectionString, markerToken, mode }))}\n`);
  } else { throw new Error('SYNTHETIC_COMMAND_INVALID'); }
}

main().catch(() => {
  // Driver exceptions can include credentials; neither the error nor URL is printed.
  process.stderr.write('SYNTHETIC_CLI_FAILED: 请核对合成模式、专用 UAT 空库、迁移和环境标记。\n');
  process.exitCode = 1;
});
