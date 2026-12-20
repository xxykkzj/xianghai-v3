import { spawn } from 'node:child_process';

// Both processes share loopback. Only Vite's port is published, to host loopback.
const children = [];
let stopping = false;
let exitCode = 0;
function stop(code) {
  if (stopping) return;
  stopping = true;
  exitCode = code;
  for (const child of children) child.kill('SIGTERM');
  const timeout = setTimeout(() => {
    for (const child of children) child.kill('SIGKILL');
  }, 8000);
  timeout.unref();
}
function launch(args) {
  const child = spawn('pnpm', args, { stdio: 'inherit', env: process.env });
  children.push(child);
  child.once('error', () => {
    process.stderr.write('本机合成服务进程无法启动。\n');
    stop(1);
  });
  child.once('exit', (code) => {
    if (!stopping) stop(code === 0 ? 1 : (code ?? 1));
    if (children.every((process) => process.exitCode !== null || process.signalCode !== null)) process.exit(exitCode);
  });
}
process.once('SIGINT', () => stop(0));
process.once('SIGTERM', () => stop(0));
launch(['exec', 'tsx', 'apps/api/src/development.ts']);
launch(['--filter', '@hms/web', 'exec', 'vite', '--host', '0.0.0.0', '--port', '5173', '--strictPort']);
