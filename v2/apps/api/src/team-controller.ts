import { createTeamRosterWorkbookTemplate } from '@hms/domain/server';
import { previewTeamImport,ownTeamImport,commitTeamImport } from './team-imports.js';
import { updateTeamRoster } from './team-roster.js';
import { RouteConfig } from '@nestjs/platform-fastify';
import { asJson } from './inventory-common.js';
import { teamRoomAddPreview,addTeamRooms,removeTeamRoom,teamAllocationRecommendation,teamRoomRecommendation } from './team-rooms.js';
import { Body,Controller,Get,Inject,Param,Post,Put,Req,Res } from '@nestjs/common';
import type { FastifyRequest,FastifyReply } from 'fastify';
import { TeamRosterImportPreviewSchema,TeamRosterImportCommitSchema,IdSchema,CreateTeamCategorySchema,UpdateTeamCategorySchema,ArchiveTeamCategorySchema,UpdateTeamRosterSchema,TeamRoomAddSchema,TeamRoomRemoveSchema,TeamAllocationRecommendationSchema,TeamRoomRecommendationSchema,type Capability } from '@hms/contracts';
import { Access } from './policy.js';
import { RUNTIME,type Runtime } from './runtime.js';
import { parseInput } from './inventory-controller.js';
import { reservationWrite,type ReservationChange,type ReservationTransaction } from './reservation-common.js';
import { teamCategories,saveTeamCategory,archiveTeamCategory } from './team-categories.js';
const uuid=(value:string)=>parseInput(IdSchema,value);
@Controller('api')
export class TeamController {
 constructor(@Inject(RUNTIME) private readonly runtime:Runtime){}
 private async write(request:FastifyRequest,reply:FastifyReply,operation:string,input:unknown,perform:(db:ReservationTransaction,actor:string)=>Promise<ReservationChange>,capability:Capability='reservations.manage'){
  const result=await reservationWrite(this.runtime,request,operation,input,perform,capability);return reply.status(result.status).send(result.body);
 }
 @Post('reservations/:id/team-rooms/add/preview') @Access('reservations.manage',true) @RouteConfig({reservationBatch:true})
 previewRooms(@Param('id') id:string,@Body() body:unknown,@Req() req:FastifyRequest,@Res() reply:FastifyReply){uuid(id);const input=parseInput(TeamRoomAddSchema,body);return this.write(req,reply,`reservation.team-rooms.preview:${id}`,input,async db=>({status:200,body:asJson(await teamRoomAddPreview(db,id,input)),entityType:'reservation',entityId:id,audit:{placements:input.placements.length},notify:false}));}
 @Post('reservations/:id/team-rooms/add') @Access('reservations.manage',true) @RouteConfig({reservationBatch:true})
 addRooms(@Param('id') id:string,@Body() body:unknown,@Req() req:FastifyRequest,@Res() reply:FastifyReply){uuid(id);const input=parseInput(TeamRoomAddSchema,body);return this.write(req,reply,`reservation.team-rooms.added:${id}`,input,(db,actor)=>addTeamRooms(db,id,actor,input));}
 @Post('reservations/:id/team-rooms/:stayId/remove') @Access('reservations.manage',true)
 removeRoom(@Param('id') id:string,@Param('stayId') stayId:string,@Body() body:unknown,@Req() req:FastifyRequest,@Res() reply:FastifyReply){uuid(id);uuid(stayId);const input=parseInput(TeamRoomRemoveSchema,body);return this.write(req,reply,`reservation.team-room.removed:${id}:${stayId}`,input,(db,actor)=>removeTeamRoom(db,id,stayId,actor,input));}
 @Post('reservations/:id/team-allocation/recommend') @Access('reservations.manage',true) @RouteConfig({reservationBatch:true})
 recommendPeople(@Param('id') id:string,@Body() body:unknown,@Req() req:FastifyRequest,@Res() reply:FastifyReply){uuid(id);const input=parseInput(TeamAllocationRecommendationSchema,body);return this.write(req,reply,`reservation.team-allocation.recommend:${id}`,input,async db=>({status:200,body:asJson(await teamAllocationRecommendation(db,id,input)),entityType:'reservation',entityId:id,audit:{selectedCount:input.memberIds.length},notify:false}));}
 @Post('reservations/:id/team-rooms/recommend') @Access('reservations.manage',true) @RouteConfig({reservationBatch:true})
 recommendRooms(@Param('id') id:string,@Body() body:unknown,@Req() req:FastifyRequest,@Res() reply:FastifyReply){uuid(id);const input=parseInput(TeamRoomRecommendationSchema,body);return this.write(req,reply,`reservation.team-rooms.recommend:${id}`,input,async db=>({status:200,body:asJson(await teamRoomRecommendation(db,id,input)),entityType:'reservation',entityId:id,audit:{groups:input.groups.length},notify:false}));}
 @Put('reservations/:id/team-roster') @Access('reservations.manage',true)
 updateRoster(@Param('id') id:string,@Body() body:unknown,@Req() req:FastifyRequest,@Res() reply:FastifyReply){uuid(id);const input=parseInput(UpdateTeamRosterSchema,body);return this.write(req,reply,`reservation.team-roster.updated:${id}`,input,(db,actor)=>updateTeamRoster(db,this.runtime,id,actor,input));}
 @Get('team-roster-imports/template') @Access('reservations.manage')
 async importTemplate(@Res() reply:FastifyReply){return reply.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').header('content-disposition','attachment; filename="team-roster-template.xlsx"').send(Buffer.from(await createTeamRosterWorkbookTemplate()));}
 @Put('team-roster-imports/:batchId') @Access('reservations.manage',true) @RouteConfig({inventoryUpload:true})
 previewImport(@Param('batchId') id:string,@Body() body:unknown,@Req() req:FastifyRequest,@Res() reply:FastifyReply){uuid(id);const input=parseInput(TeamRosterImportPreviewSchema,body);return this.write(req,reply,`reservation.team-import.preview:${id}`,input,(db,actor)=>previewTeamImport(db,this.runtime,id,actor,input));}
 @Get('team-roster-imports/:batchId') @Access('reservations.manage')
 readImport(@Param('batchId') id:string,@Req() req:FastifyRequest){return this.runtime.db.transaction().setIsolationLevel('repeatable read').execute(db=>ownTeamImport(db,this.runtime,uuid(id),req.actor!.id));}
 @Post('team-roster-imports/:batchId/commit') @Access('reservations.manage',true)
 commitImport(@Param('batchId') id:string,@Body() body:unknown,@Req() req:FastifyRequest,@Res() reply:FastifyReply){uuid(id);const input=parseInput(TeamRosterImportCommitSchema,body);return this.write(req,reply,`reservation.team-import.committed:${id}`,input,(db,actor)=>commitTeamImport(db,this.runtime,id,actor,input));}
 @Get('team-categories') @Access('reservations.read')
 categories(){return teamCategories(this.runtime.db);}
 @Post('team-categories') @Access('team.categories.manage',true)
 createCategory(@Body() body:unknown,@Req() req:FastifyRequest,@Res() reply:FastifyReply){const input=parseInput(CreateTeamCategorySchema,body);return this.write(req,reply,'reservation.team-category.created',input,db=>saveTeamCategory(db,input),'team.categories.manage');}
 @Put('team-categories/:id') @Access('team.categories.manage',true)
 updateCategory(@Param('id') id:string,@Body() body:unknown,@Req() req:FastifyRequest,@Res() reply:FastifyReply){uuid(id);const input=parseInput(UpdateTeamCategorySchema,body);return this.write(req,reply,`reservation.team-category.updated:${id}`,input,db=>saveTeamCategory(db,input,id),'team.categories.manage');}
 @Post('team-categories/:id/archive') @Access('team.categories.manage',true)
 archiveCategory(@Param('id') id:string,@Body() body:unknown,@Req() req:FastifyRequest,@Res() reply:FastifyReply){uuid(id);const input=parseInput(ArchiveTeamCategorySchema,body);return this.write(req,reply,`reservation.team-category.archived:${id}`,input,db=>archiveTeamCategory(db,id,input.expectedVersion),'team.categories.manage');}
}
