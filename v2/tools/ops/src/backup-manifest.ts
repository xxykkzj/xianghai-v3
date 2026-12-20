import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { EncryptedIdentity } from '@hms/domain/server';
import type { DatabasePurpose } from '@hms/db/safety';
import type { PersonalDataConfig } from '../../../apps/api/src/personal-data.js';
import type { ProtectedProbe } from './protected-probes.js';
export const TABLE_ALGORITHM='HMAC-SHA256-C-JSON-LENGTH-V2' as const;
export interface LegacyTableDigest {schema:string;table:string;rows:string[];count:number}
export interface TableDigest {schema:string;table:string;algorithm:typeof TABLE_ALGORITHM;digest:string;count:number}
export interface IdentityProbe {personId:string;documentType:string;encrypted:EncryptedIdentity;fingerprint:string}
export type KeyFamily='identity-encryption'|'protected-payload-encryption'|'personal-hmac';
export interface KeyConfirmation {family:KeyFamily;keyVersion:string;digest:string}
interface CommonManifest {id:string;createdAt:string;sourcePurpose:DatabasePurpose;sourceMarkerHash:string;archiveSha:string;nonce:string;tag:string}
export interface LegacyManifest extends CommonManifest {version:1;tables:LegacyTableDigest[];identityProbes:IdentityProbe[];protectedProbes:ProtectedProbe[]}
export interface CurrentManifest extends CommonManifest {version:2;tables:TableDigest[];keyChallenge:string;keyConfirmations:KeyConfirmation[]}
export type BackupManifest=LegacyManifest|CurrentManifest;
const hex=/^[a-f0-9]{64}$/u,version=/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u;
export function object(value:unknown):Record<string,unknown>{if(!value||typeof value!=='object'||Array.isArray(value))throw new Error();return value as Record<string,unknown>;}
export function exact(value:Record<string,unknown>,keys:readonly string[]){if(Object.keys(value).length!==keys.length||keys.some(key=>!Object.hasOwn(value,key)))throw new Error();}
function text(value:unknown):string{if(typeof value!=='string'||!value.length)throw new Error();return value;}
export function base64(value:unknown,length?:number):string{const raw=text(value),buffer=Buffer.from(raw,'base64url');if(!/^[A-Za-z0-9_-]+$/u.test(raw)||buffer.toString('base64url')!==raw||(length!==undefined&&buffer.length!==length))throw new Error();return raw;}
function digest(value:unknown):string{const raw=text(value);if(!hex.test(raw))throw new Error();return raw;}
function keyVersion(value:unknown):string{const raw=text(value);if(!version.test(raw))throw new Error();return raw;}
function count(value:unknown):number{if(typeof value!=='number'||!Number.isSafeInteger(value)||value<0)throw new Error();return value;}
function list<T>(value:unknown,parse:(entry:unknown)=>T):T[]{if(!Array.isArray(value))throw new Error();return value.map(parse);}
function envelope(value:unknown):EncryptedIdentity{const item=object(value);exact(item,['algorithm','keyVersion','nonce','ciphertext','tag']);if(item['algorithm']!=='AES-256-GCM')throw new Error();return {algorithm:'AES-256-GCM',keyVersion:keyVersion(item['keyVersion']),nonce:base64(item['nonce'],12),ciphertext:base64(item['ciphertext']),tag:base64(item['tag'],16)};}
function tableIdentity(item:Record<string,unknown>){const schema=text(item['schema']),table=text(item['table']);if(!['public','m0_jobs'].includes(schema)||Buffer.byteLength(table)>63||table.includes('\0'))throw new Error();return {schema,table,count:count(item['count'])};}
function legacyTable(value:unknown):LegacyTableDigest{const item=object(value);exact(item,['schema','table','rows','count']);const identity=tableIdentity(item),rows=list(item['rows'],digest);if(rows.length!==identity.count||rows.some((row,index)=>index>0&&row<rows[index-1]!))throw new Error();return {...identity,rows};}
function currentTable(value:unknown):TableDigest{const item=object(value);exact(item,['schema','table','count','algorithm','digest']);if(item['algorithm']!==TABLE_ALGORITHM)throw new Error();return {...tableIdentity(item),algorithm:TABLE_ALGORITHM,digest:digest(item['digest'])};}
function uniqueTables(tables:readonly {schema:string;table:string;count:number}[]){const seen=new Set<string>();let total=0;for(const table of tables){const id=JSON.stringify([table.schema,table.table]);if(seen.has(id))throw new Error();seen.add(id);total+=table.count;if(!Number.isSafeInteger(total))throw new Error();}}
function identityProbe(value:unknown):IdentityProbe{const item=object(value);exact(item,['personId','documentType','encrypted','fingerprint']);return {personId:text(item['personId']),documentType:text(item['documentType']),encrypted:envelope(item['encrypted']),fingerprint:base64(item['fingerprint'],32)};}
function protectedProbe(value:unknown):ProtectedProbe{const item=object(value);exact(item,['kind','envelope','identifiers']);const kind=item['kind'];if(kind!=='draft'&&kind!=='roster'&&kind!=='blacklist'&&kind!=='export'&&kind!=='reason'&&kind!=='approval')throw new Error();const identifiers=list(item['identifiers'],text);if(identifiers.length!==(kind==='approval'?4:kind==='roster'?3:2))throw new Error();return {kind,envelope:envelope(item['envelope']),identifiers};}
function confirmation(value:unknown):KeyConfirmation{const item=object(value);exact(item,['family','keyVersion','digest']);const family=item['family'];if(family!=='identity-encryption'&&family!=='protected-payload-encryption'&&family!=='personal-hmac')throw new Error();const parsed=keyVersion(item['keyVersion']);if(family==='personal-hmac'&&parsed!=='unversioned')throw new Error();return {family,keyVersion:parsed,digest:digest(item['digest'])};}
/** Authenticated bytes still require a strict, versioned grammar. Unknown formats
 * must not silently downgrade reconciliation or key checks. */
export function parseBackupManifest(value:unknown,id:string):BackupManifest{
 const item=object(value),commonKeys=['version','id','createdAt','sourcePurpose','sourceMarkerHash','tables','archiveSha','nonce','tag'];
 if(item['id']!==id)throw new Error();const sourcePurpose=item['sourcePurpose'];if(sourcePurpose!=='test'&&sourcePurpose!=='uat'&&sourcePurpose!=='production')throw new Error();
 const createdAt=text(item['createdAt']);if(!Number.isFinite(Date.parse(createdAt)))throw new Error();
 const common:CommonManifest={id,createdAt,sourcePurpose,sourceMarkerHash:digest(item['sourceMarkerHash']),archiveSha:digest(item['archiveSha']),nonce:base64(item['nonce'],12),tag:base64(item['tag'],16)};
 if(item['version']===1){exact(item,[...commonKeys,'identityProbes','protectedProbes']);const tables=list(item['tables'],legacyTable);uniqueTables(tables);return {...common,version:1,tables,identityProbes:list(item['identityProbes'],identityProbe),protectedProbes:list(item['protectedProbes'],protectedProbe)};}
 if(item['version']!==2)throw new Error();exact(item,[...commonKeys,'keyChallenge','keyConfirmations']);
 const tables=list(item['tables'],currentTable);uniqueTables(tables);const keyConfirmations=list(item['keyConfirmations'],confirmation),seen=new Set<string>();
 for(const proof of keyConfirmations){const key=JSON.stringify([proof.family,proof.keyVersion]);if(seen.has(key))throw new Error();seen.add(key);}
 if(!seen.has(JSON.stringify(['personal-hmac','unversioned'])))throw new Error();
 return {...common,version:2,tables,keyChallenge:base64(item['keyChallenge'],32),keyConfirmations};
}
function confirmationKey(config:PersonalDataConfig,family:KeyFamily,version:string):Uint8Array|undefined{return family==='identity-encryption'?config.encryptionKeys[version]:family==='protected-payload-encryption'?config.draftEncryptionKeys[version]:config.hmacKey;}
function keyProof(key:Uint8Array,id:string,challenge:string,family:KeyFamily,version:string):Buffer{
 const separated=createHmac('sha256',key).update('hms.ops.backup-key-confirmation.v2').digest();
 return createHmac('sha256',separated).update(JSON.stringify(['hms.ops.backup.v2',id,challenge,family,version]),'utf8').digest();
}
export function createKeyConfirmations(id:string,config:PersonalDataConfig,identities:readonly string[],protectedVersions:readonly string[]){
 const keyChallenge=randomBytes(32).toString('base64url'),keyConfirmations:KeyConfirmation[]=[];
 const required:Array<[KeyFamily,string]>=[...identities.map(version=>['identity-encryption',version] as [KeyFamily,string]),...protectedVersions.map(version=>['protected-payload-encryption',version] as [KeyFamily,string]),['personal-hmac','unversioned']];
 for(const [family,version] of required){const key=confirmationKey(config,family,version);if(!key||key.byteLength!==32)throw new Error('BACKUP_PERSONAL_KEYS_REQUIRED');keyConfirmations.push({family,keyVersion:version,digest:keyProof(key,id,keyChallenge,family,version).toString('hex')});}
 return {keyChallenge,keyConfirmations};
}
export function verifyKeyConfirmations(manifest:CurrentManifest,config:PersonalDataConfig){
 for(const proof of manifest.keyConfirmations){const key=confirmationKey(config,proof.family,proof.keyVersion);if(!key||key.byteLength!==32||!timingSafeEqual(keyProof(key,manifest.id,manifest.keyChallenge,proof.family,proof.keyVersion),Buffer.from(proof.digest,'hex')))throw new Error(proof.family==='protected-payload-encryption'?'RESTORE_PROTECTED_DATA_INTEGRITY_FAILED':'RESTORE_IDENTITY_INTEGRITY_FAILED');}
}
