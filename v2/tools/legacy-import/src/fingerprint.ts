import {createHmac} from 'node:crypto';
import {MigrationError} from './model.js';
export function canonical(value:unknown):string {
 if(value===null||typeof value==='string'||typeof value==='boolean') return JSON.stringify(value);
 if(typeof value==='number'&&Number.isFinite(value)) return JSON.stringify(value);
 if(Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
 if(typeof value==='object'&&value!==null) return `{${Object.entries(value).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>`${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
 throw new MigrationError('SOURCE_VALUE_INVALID');
}
export function fingerprint(key:Uint8Array,value:unknown):string {if(key.length!==32)throw new MigrationError('FINGERPRINT_KEY_INVALID');return createHmac('sha256',key).update(canonical(value)).digest('hex');}
export function stableId(namespace:string,kind:string,key:string,secret:Uint8Array):string {
 if(!/^[a-z][a-z0-9_-]{2,63}$/.test(namespace)||!kind||!key)throw new MigrationError('SOURCE_NAMESPACE_INVALID');
 const hex=fingerprint(secret,['hms.legacy.id.v1',namespace,kind,key]);return `${hex.slice(0,8)}-${hex.slice(8,12)}-8${hex.slice(13,16)}-a${hex.slice(17,20)}-${hex.slice(20,32)}`;
}
