import {describe,it,expect} from 'vitest';
import {inspectSourceUrl,resolveProfile,sourceColumns} from '../src/source-mysql.js';
describe('[OPS-02] explicit synthetic source boundary',()=>{
 it('rejects remote production, override query and unmarked names before connection',()=>{for(const url of ['mysql://localhost/hms','mysql://db.example/hms_legacy_test_x','mysql://127.0.0.1/hms_legacy_test_x?database=prod'])expect(()=>inspectSourceUrl(url)).toThrow('SOURCE_TARGET_REJECTED');});
 it('recognizes only one guest relationship and optional tasks',()=>{const single={...sourceColumns,guests:[...sourceColumns['guests']!,'booking_item_id']};delete (single as Record<string,unknown>)['booking_item_guests'];expect(resolveProfile(single)).toBe('SINGLE_FK');expect(()=>resolveProfile({...single,booking_item_guests:sourceColumns['booking_item_guests']!})).toThrow('SOURCE_RELATIONSHIP_AMBIGUOUS');expect(()=>resolveProfile({...single,rooms:['room_id']})).toThrow('SOURCE_SCHEMA_UNKNOWN');});
 it.each(['bookings','guests','legacy_source_marker'])('rejects an unverified extra column on %s instead of silently omitting source facts',table=>{
  const columns:Record<string,readonly string[]>={...sourceColumns,guests:[...sourceColumns['guests']!,'booking_item_id'],legacy_source_marker:['purpose','token_hash']};delete columns['booking_item_guests'];columns[table]=[...columns[table]!,'unverified_fact'];expect(()=>resolveProfile(columns)).toThrow('SOURCE_SCHEMA_UNKNOWN');
 });
 it('accepts existing explicit optional columns and the exact marker shape',()=>{
  const columns:Record<string,readonly string[]>={...sourceColumns,guests:[...sourceColumns['guests']!,'booking_item_id','preference_tags','remarks'],bookings:[...sourceColumns['bookings']!,'team_id','referrer_name','remarks','room_managed','booking_source'],booking_items:[...sourceColumns['booking_items']!,'stay_start_date','stay_end_date','card_activated','card_activated_time','release_kind','moved_to_item_id','card_revoke_pending'],legacy_source_marker:['purpose','token_hash']};delete columns['booking_item_guests'];expect(resolveProfile(columns)).toBe('SINGLE_FK');
 });
});
