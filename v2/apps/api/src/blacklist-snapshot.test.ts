import { describe,it,expect } from 'vitest';
import { isBlacklistCleared } from './reservation-read.js';
const id='88888888-8888-4888-8888-888888888888',other='99999999-9999-4999-8999-999999999999';
const match={id,version:1,kind:'POSSIBLE' as const};const member={blacklist_override_by:id,blacklist_override_matches:[match],blacklist_override_person_version:2};
describe('IDC-03 exact blacklist clearance snapshot',()=>{
 it('accepts the same current identity revision and complete matching set',()=>expect(isBlacklistCleared(member,[match],2)).toBe(true));
 it('rejects legacy only-ID or malformed snapshots',()=>{expect(isBlacklistCleared({...member,blacklist_override_matches:[]},[match],2)).toBe(false);expect(isBlacklistCleared({...member,blacklist_override_matches:[{id}]},[match],2)).toBe(false);});
 it('rejects a new match, a removed match, same-ID upgrade and same-ID edited reason revision',()=>{expect(isBlacklistCleared(member,[match,{...match,id:other}],2)).toBe(false);expect(isBlacklistCleared(member,[],2)).toBe(false);expect(isBlacklistCleared(member,[{...match,kind:'EXACT'}],2)).toBe(false);expect(isBlacklistCleared(member,[{...match,version:2}],2)).toBe(false);});
 it('rejects changed person identity revision and missing actor',()=>{expect(isBlacklistCleared(member,[match],3)).toBe(false);expect(isBlacklistCleared({...member,blacklist_override_by:null},[match],2)).toBe(false);});
});
