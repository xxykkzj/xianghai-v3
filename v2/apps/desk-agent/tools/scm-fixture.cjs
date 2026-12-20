// DEV-01 disposable acceptance payload. Never included in the production bundle.
'use strict';
/* eslint-disable @typescript-eslint/no-require-imports -- Node SEA's injected CommonJS fixture only loads built-in modules. */
const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { isSea } = require('node:sea');
if (process.argv.includes('--fixture-grandchild')) {
  setInterval(() => {}, 1000);
} else {
  const data = process.argv[process.argv.indexOf('--data-dir') + 1];
  if (!data || !process.argv.includes('--service-child')) process.exit(2);
  const modePath = path.join(data, 'test-mode');
  const mode = fs.existsSync(modePath) ? fs.readFileSync(modePath, 'utf8').trim() : 'normal';
  const child = spawn(process.execPath, isSea() ? ['--fixture-grandchild'] : [__filename, '--fixture-grandchild'], { stdio: 'ignore', windowsHide: true });
  const installProbe = path.join(path.dirname(process.execPath), 'must-not-write');
  let installWritable = false;
  try {
    if (process.platform !== 'win32') throw new Error('Windows ACL probe only');
    fs.writeFileSync(installProbe, 'failure', { flag: 'wx' });
    fs.unlinkSync(installProbe);
    installWritable = true;
  } catch { /* Expected: service SID has read/execute, no write. */ }
  const secretProbe = path.join(data, 'credentials', 'synthetic-owner-probe');
  fs.writeFileSync(secretProbe, 'synthetic-not-a-real-secret');
  const aclChange = process.platform === 'win32'
    ? spawnSync(path.join(process.env.SystemRoot, 'System32', 'icacls.exe'), [secretProbe, '/grant', '*S-1-1-0:(R)'], { stdio: 'ignore', windowsHide: true })
    : { status: null };
  const credentialAclMutable = aclChange.status === 0;
  fs.writeFileSync(path.join(data, 'journal', 'scm-probe.json'), JSON.stringify({
    pid: process.pid, grandchild: child.pid, node: process.versions.node, sea: isSea(), installWritable, credentialAclMutable,
  }));
  const timer = setInterval(() => {}, 1000);
  let stopped = false;
  const stop = () => {
    if (stopped || mode === 'ignore-stop') return;
    stopped = true;
    fs.writeFileSync(path.join(data, 'journal', 'stopped'), 'STOP received; no hardware involved');
    clearInterval(timer);
    // Descendant is deliberately left to the native job cleanup.
    process.exit(0);
  };
  let input = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => { input += chunk; if (input.includes('STOP\n')) stop(); });
  process.stdin.on('end', stop);
  if (mode !== 'no-ready') process.stdout.write('READY\n');
}
