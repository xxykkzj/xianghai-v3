import { TeamAllocationRecommendationSchema, TeamRoomAddSchema, TeamRoomRecommendationSchema, type AllocationIssue, type AllocationPreviewResponse, type NewRoomBlockPlacement, type TeamAllocationRecommendation, type TeamRoomRecommendation } from '@hms/contracts';
import { generateAllocationProposal, validateAllocation, type AllocationContext } from './allocation.js';
function failure(context:AllocationContext,code:AllocationIssue['code'],message:string):AllocationPreviewResponse {
  return {...validateAllocation(context,[],'APPEND'),allowed:false,issues:[{code,message,clientId:null,roomId:null,roomNumber:null,memberIds:[],reservationId:null,reservationReference:null,during:null}]};
}
/** Adds only the submitted claims; existing facts stay effective, including this order's reserved cards. */
export function validateAdditionalTeamRooms(context:AllocationContext,placements:readonly NewRoomBlockPlacement[]):AllocationPreviewResponse {
  if(context.reservation.mode!=='ROOM_BLOCK')return failure(context,'RESERVATION_STATE_CONFLICT','只有团队按房管理可以使用新增房间，请核对订单方式。');
  if(!TeamRoomAddSchema.safeParse({expectedVersion:1,placements}).success)return failure(context,'MEMBER_INVALID','请提交非空且不含原住宿段编号的新增房间方案。');
  return validateAllocation(context,placements,'APPEND');
}
/** Selected IDs are one explicit batch. Gender groups share the same candidate/held-bed state. */
export function recommendTeamAllocation(context:AllocationContext,input:TeamAllocationRecommendation):AllocationPreviewResponse {
  const parsed=TeamAllocationRecommendationSchema.safeParse(input);
  if(!parsed.success)return failure(context,'MEMBER_INVALID','请核对本批所选成员、日期和分组人数。');
  return generateAllocationProposal(context,parsed.data,{policy:'APPEND',splitByGender:true});
}
/** Roster size never becomes physical people or bed facts in ROOM_BLOCK proposals. */
export function recommendTeamRooms(context:AllocationContext,input:TeamRoomRecommendation):AllocationPreviewResponse {
  const parsed=TeamRoomRecommendationSchema.safeParse(input);
  if(context.reservation.mode!=='ROOM_BLOCK'||!parsed.success)return failure(context,'MEMBER_INVALID','请按团队按房方式填写本批男女房间数量和日期。');
  const placements:NewRoomBlockPlacement[]=[];
  for(const group of parsed.data.groups){
    const candidates=[...context.rooms].sort((a,b)=>{
      const preferred=(type:string|null)=>group.preferredRoomTypeId!==null&&type===group.preferredRoomTypeId?0:1;
      const tags=(values:readonly string[])=>group.preferredTags.filter(tag=>values.includes(tag)).length;
      return preferred(a.roomTypeId)-preferred(b.roomTypeId)||tags(b.tags)-tags(a.tags)||a.number.localeCompare(b.number,'zh-CN')||a.id.localeCompare(b.id);
    });
    for(let n=0;n<group.roomCount;n++){
      let accepted=false;let issues:AllocationIssue[]=[];
      for(const room of candidates){
        if(placements.some(row=>row.roomId===room.id))continue;
        const row:NewRoomBlockPlacement={clientId:room.id,mode:'ROOM_BLOCK',roomId:room.id,roomVersion:room.version,during:parsed.data.during,allocationMode:'EXCLUSIVE',gender:group.gender};
        const preview=validateAllocation(context,[...placements,row],'APPEND');
        if(preview.allowed){placements.push(row);accepted=true;break;}
        if(!issues.length)issues=preview.issues;
      }
      if(!accepted){const result=validateAllocation(context,placements,'APPEND');return {...result,allowed:false,issues:issues.length?issues:failure(context,'ALLOCATION_CAPACITY','没有足够的合适房间，已保留本批需求，请调整房数或日期。').issues};}
    }
  }
  return validateAdditionalTeamRooms(context,placements);
}
