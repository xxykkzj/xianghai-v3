import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {createDatabase} from '@hms/db';
import {applyPlan,reconcilePlan,type TargetConfig} from './apply.js';
import {buildPlan} from './plan.js';
import {readMysqlSnapshot} from './source-mysql.js';
import {parseSupplement} from './supplement.js';
import {MigrationError} from './model.js';
function env(name:string):string{const value=process.env[name];if(!value)throw new MigrationError('CONFIGURATION_REQUIRED');return value;}
function key(name:string):Buffer{const value=env(name),bytes=Buffer.from(value,'base64url');if(bytes.length!==32||bytes.toString('base64url')!==value)throw new MigrationError('KEY_CONFIGURATION_INVALID');return bytes;}
async function main(){
 const args=process.argv.slice(2),mode=args[0]??'--dry-run';if(!['--inspect','--dry-run','--apply','--reconcile'].includes(mode)||args.length>2)throw new MigrationError('COMMAND_INVALID');
 const fingerprintKey=key('LEGACY_FINGERPRINT_KEY');const source=await readMysqlSnapshot({url:env('LEGACY_SOURCE_URL'),markerToken:env('LEGACY_SOURCE_MARKER_TOKEN'),fingerprintKey});
 if(mode==='--inspect'){process.stdout.write(JSON.stringify({serverVersion:source.serverVersion,profile:source.profile,snapshotFingerprint:source.fingerprint,schemaFingerprint:source.schemaFingerprint,counts:Object.fromEntries(Object.entries(source.tables).map(([table,rows])=>[table,rows.length]))})+'\n');return;}
 if(!args[1])throw new MigrationError('SUPPLEMENT_REQUIRED');const supplement=parseSupplement(JSON.parse(await readFile(args[1],'utf8')) as unknown);const plan=buildPlan(source,supplement,env('LEGACY_NAMESPACE'),fingerprintKey);
 if(mode==='--dry-run'){process.stdout.write(JSON.stringify({state:plan.differences.some(d=>d.severity==='BLOCKING')?'BLOCKED':plan.differences.length?'NEEDS_REVIEW':'READY',sourceCounts:plan.sourceCounts,targetCount:plan.entities.length,differences:plan.differences})+'\n');if(plan.differences.length)process.exitCode=2;return;}
 const purpose=env('LEGACY_TARGET_PURPOSE');if(purpose!=='TEST'&&purpose!=='UAT')throw new MigrationError('TARGET_PURPOSE_REJECTED');const token=env('LEGACY_TARGET_MARKER_TOKEN');if(token.length<24)throw new MigrationError('TARGET_MARKER_REJECTED');const connectionString=env('LEGACY_TARGET_URL'),version=env('LEGACY_IDENTITY_KEY_VERSION');const config:TargetConfig={connectionString,purpose,markerHash:createHash('sha256').update(token).digest('hex'),fingerprintKey,identity:{activeKeyVersion:version,encryptionKeys:{[version]:key('LEGACY_IDENTITY_KEY')},hmacKey:key('LEGACY_IDENTITY_HMAC_KEY')}};
 // Validate before the pool can make its first connection. Actual name/marker are verified again inside TX.
 const url=new URL(connectionString);if(!['127.0.0.1','localhost','[::1]'].includes(url.hostname))throw new MigrationError('TARGET_NOT_LOCAL');
 const target=createDatabase(connectionString);try{const result=mode==='--apply'?await applyPlan(target.pool,plan,config):await reconcilePlan(target.pool,plan,config);process.stdout.write(JSON.stringify(result)+'\n');if('state'in result&&result.state==='NEEDS_REVIEW'||'differences'in result&&Array.isArray(result.differences)&&result.differences.length)process.exitCode=2;}finally{await target.destroy();}
}
void main().catch((error:unknown)=>{process.stderr.write(JSON.stringify({code:error instanceof MigrationError?error.code:'LEGACY_IMPORT_FAILED'})+'\n');process.exitCode=1;});
