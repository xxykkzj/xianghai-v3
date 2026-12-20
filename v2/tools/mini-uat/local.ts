import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
export interface MiniUatCredentials {version:1;databasePassword:string;marker:string;developmentKey:string;uatKey:string;wechatHmacKey:string;identityEncryptionKey:string;identityHmacKey:string;draftEncryptionKey:string}
const fields=['databasePassword','marker','developmentKey','uatKey','wechatHmacKey','identityEncryptionKey','identityHmacKey','draftEncryptionKey'] as const;
// Windows uses inherited ACLs, which Node's POSIX mode bits cannot represent.
const hasPosixPermissions = process.platform !== 'win32';
function missing(error:unknown){return error instanceof Error&&'code'in error&&error.code==='ENOENT';}
async function privateDirectory(path:string){
 await mkdir(path,{mode:0o700}).catch(error=>{if(!(error instanceof Error&&'code'in error&&error.code==='EEXIST'))throw error;});
 const info=await lstat(path);if(!info.isDirectory()||info.isSymbolicLink()||(hasPosixPermissions&&(info.mode&0o077)!==0)||(process.getuid&&info.uid!==process.getuid()))throw new Error('MINI_UAT_PRIVATE_DIRECTORY_REQUIRED');
}
export async function miniUatCredentials(root:string,allowCreate=true):Promise<MiniUatCredentials> {
 const runtime=join(root,'.runtime'),directory=join(runtime,'mini-uat'),path=join(directory,'credentials.json');
 if(!allowCreate){try{await lstat(path);}catch(error){if(missing(error))throw new Error('MINI_UAT_CREDENTIALS_MISSING');throw error;}}
 await privateDirectory(runtime);await privateDirectory(directory);
 try{await lstat(path);}catch(error){if(!missing(error))throw error;if(!allowCreate)throw new Error('MINI_UAT_CREDENTIALS_MISSING');
  const value={version:1,...Object.fromEntries(fields.map(field=>[field,randomBytes(32).toString('hex')]))};
  const file=await open(path,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);try{await file.writeFile(JSON.stringify(value)+'\n');}finally{await file.close();}
 }
 const info=await lstat(path);if(!info.isFile()||info.isSymbolicLink()||(hasPosixPermissions&&(info.mode&0o077)!==0)||(process.getuid&&info.uid!==process.getuid()))throw new Error('MINI_UAT_PRIVATE_FILE_REQUIRED');
 const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);let value:unknown;
 try{const opened=await file.stat();if(opened.ino!==info.ino||opened.dev!==info.dev||opened.size>4096)throw new Error('MINI_UAT_PRIVATE_FILE_REQUIRED');try{value=JSON.parse(await file.readFile('utf8'));}catch{throw new Error('MINI_UAT_CREDENTIALS_INVALID');}}finally{await file.close();}
 if(typeof value!=='object'||value===null||!('version'in value)||value.version!==1)throw new Error('MINI_UAT_CREDENTIALS_INVALID');const entries=value as Record<string,unknown>;
 if(Object.keys(entries).length!==9||!fields.every(field=>typeof entries[field]==='string'&&/^[a-f0-9]{64}$/.test(entries[field] as string))||new Set(fields.map(field=>entries[field])).size!==fields.length)throw new Error('MINI_UAT_CREDENTIALS_INVALID');
 return value as MiniUatCredentials;
}
export async function assertPortsAvailable(host:string,ports:readonly number[]):Promise<void>{
 const servers:ReturnType<typeof createServer>[]=[];
 try{for(const port of ports){const server=createServer();servers.push(server);await new Promise<void>((resolve,reject)=>{server.once('error',()=>reject(new Error('MINI_UAT_PORT_OCCUPIED')));server.listen({host,port,exclusive:true},resolve);});}}
 finally{await Promise.all(servers.filter(server=>server.listening).map(server=>new Promise<void>(resolve=>server.close(()=>resolve()))));}
}
