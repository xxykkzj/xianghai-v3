export function requiredEnvironment(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`CONFIG_REQUIRED: ${name}`);
  return value;
}
export function safeLog(entry: Record<string, unknown>): void { process.stdout.write(`${JSON.stringify(entry)}\n`); }
export function reportStartupFailure(): void {
  // Third-party connection errors may embed credentials. Keep terminal diagnostics bounded.
  process.stderr.write('STARTUP_FAILED: 请核对隔离数据库、迁移、环境标记和服务配置。\n');
  process.exitCode = 1;
}
