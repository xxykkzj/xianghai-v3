import { mkdtemp, readFile, stat, chmod, writeFile, mkdir, symlink, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from 'node:net';
import { afterEach, expect, it } from 'vitest';
import { miniUatCredentials, assertPortsAvailable } from './local.js';
const roots:string[]=[];
async function root(){const value=await mkdtemp(join(tmpdir(),'mini-uat-unit-'));roots.push(value);return value;}
afterEach(async()=>{await Promise.all(roots.splice(0).map(value=>rm(value,{recursive:true,force:true})));});
it('HK-02 IAM-05 C3 private UAT keys persist independently and never rotate on restart',async()=>{
 const directory=await root(),first=await miniUatCredentials(directory),path=join(directory,'.runtime/mini-uat/credentials.json');
 expect(first.version).toBe(1);const keys=Object.values(first).filter(value=>typeof value==='string');expect(keys).toHaveLength(8);expect(new Set(keys).size).toBe(8);for(const key of keys)expect(key).toMatch(/^[a-f0-9]{64}$/);
 expect(await miniUatCredentials(directory)).toEqual(first);
 expect(JSON.parse(await readFile(path,'utf8'))).toEqual(first);
});
// Windows ACLs are not represented by modes 0600 and 0700.
it.skipIf(process.platform === 'win32')('HK-02 IAM-05 C3 creates owner-only credential files and directories', async () => {
  const directory = await root();
  await miniUatCredentials(directory);
  expect((await stat(join(directory, '.runtime/mini-uat/credentials.json'))).mode & 0o777).toBe(0o600);
  expect((await stat(join(directory, '.runtime/mini-uat'))).mode & 0o777).toBe(0o700);
});
it('HK-02 IAM-05 C3 existing Docker data cannot silently obtain newly generated credentials',async()=>{const directory=await root();await expect(miniUatCredentials(directory,false)).rejects.toThrow('MINI_UAT_CREDENTIALS_MISSING');});
// Windows chmod cannot set a separate group/other read permission.
it.skipIf(process.platform === 'win32')('HK-02 IAM-05 C3 rejects permissive credentials', async () => {
  const directory = await root(), path = join(directory, '.runtime/mini-uat/credentials.json');
  await miniUatCredentials(directory);
  await chmod(path, 0o644);
  await expect(miniUatCredentials(directory)).rejects.toThrow('MINI_UAT_PRIVATE_FILE_REQUIRED');
});
it('HK-02 IAM-05 C3 rejects corrupt credentials without replacing them', async () => {
  const directory = await root(), path = join(directory, '.runtime/mini-uat/credentials.json');
  await miniUatCredentials(directory);
  await writeFile(path, 'not-json');
  await expect(miniUatCredentials(directory)).rejects.toThrow('MINI_UAT_CREDENTIALS_INVALID');
  expect(await readFile(path, 'utf8')).toBe('not-json');
});
it('HK-02 IAM-05 C3 rejects a redirected credentials directory', async () => {
  const directory = await root(), target = join(directory, 'target');
  await mkdir(target);
  await symlink(target, join(directory, '.runtime'), process.platform === 'win32' ? 'junction' : 'dir');
  await expect(miniUatCredentials(directory)).rejects.toThrow('MINI_UAT_PRIVATE_DIRECTORY_REQUIRED');
});
it('HK-02 C3 occupied port is refused while the unrelated listener remains intact',async()=>{
 const server=createServer();await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const address=server.address();if(!address||typeof address==='string')throw new Error('TEST_LISTENER');
 try{await expect(assertPortsAvailable('127.0.0.1',[address.port])).rejects.toThrow('MINI_UAT_PORT_OCCUPIED');expect(server.listening).toBe(true);}finally{await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
});
