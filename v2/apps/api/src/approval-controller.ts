import { Body, Controller, Get, Inject, Param, Post, Put, Query, Req, Res } from '@nestjs/common';
import { RouteConfig } from '@nestjs/platform-fastify';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { sql } from 'kysely';
import { z } from 'zod';
import { IdSchema, ApprovalProcessingStateSchema, ApprovalsResponseSchema, CreateApprovalCorrectionSchema, SaveApprovalCorrectionSchema, CreateReservationFromApprovalSchema, ApprovalRetrySchema, ApprovalIgnoreSchema, SaveApprovalMappingSchema, CreateApprovalBackfillSchema } from '@hms/contracts';
import { RUNTIME, type Runtime } from './runtime.js';
import { Access } from './policy.js';
import { ApiFailure } from './errors.js';
import { requireApprovals } from './approval-common.js';
import { approvalSummary, approvalResponse } from './approval-read.js';
import { createCorrection, correctionResponse, saveCorrection, createFromCorrection } from './approval-corrections.js';
import { approvalMappings, saveApprovalMapping, retryApproval, ignoreApproval, approvalReceipt } from './approval-management.js';
import { backfillResponse, createBackfill } from './approval-backfills.js';
function parse<T>(schema:z.ZodType<T>,value:unknown):T{const parsed=schema.safeParse(value);if(!parsed.success)throw new ApiFailure(400,'VALIDATION_ERROR');return parsed.data;}
const uuid=(value:string)=>parse(IdSchema,value);
const QuerySchema=z.strictObject({cursor:IdSchema.optional(),limit:z.coerce.number().int().min(1).max(100).default(50),state:ApprovalProcessingStateSchema.optional(),needsAttention:z.enum(['true','false']).optional()});
@Controller('api')
export class ApprovalController {
 constructor(@Inject(RUNTIME)private readonly runtime:Runtime){}
 @Get('approvals/operations/:key') @Access('approvals.read')
 receipt(@Param('key')key:string,@Req()request:FastifyRequest){return approvalReceipt(this.runtime,request,uuid(key));}
 @Get('approvals') @Access('approvals.read')
 async list(@Query()query:unknown){const input=parse(QuerySchema,query);return this.runtime.db.transaction().setIsolationLevel('repeatable read').execute(async db=>{
  let q=db.selectFrom('approval_inbox').selectAll().where('scope_id','=',requireApprovals(this.runtime).scopeId);if(input.cursor)q=q.where('id','>',input.cursor);if(input.state)q=q.where('processing_state','=',input.state);else q=q.where('processing_state','!=','IGNORED');
  if(input.needsAttention){const attention=sql<boolean>`(approval_inbox.processing_state <> 'IGNORED' and jsonb_array_length(approval_inbox.issues)>0 and exists(select 1 from approval_mapping m where m.scope_id=approval_inbox.scope_id and m.template_id=approval_inbox.template_id and m.enabled))`;q=q.where(attention,'=',input.needsAttention==='true');}
  const rows=await q.orderBy('id').limit(input.limit+1).execute(),page=rows.slice(0,input.limit);return ApprovalsResponseSchema.parse({approvals:await Promise.all(page.map(row=>approvalSummary(db,row))),nextCursor:rows.length>input.limit?page.at(-1)!.id:null});
 });}

 @Get('approvals/:id') @Access('approvals.read')
 read(@Param('id')id:string){return this.runtime.db.transaction().setIsolationLevel('repeatable read').execute(db=>approvalResponse(db,this.runtime,uuid(id)));}
 @Post('approvals/:id/correction-drafts') @Access('approvals.manage',true)
 async createDraft(@Param('id')id:string,@Body()body:unknown,@Req()request:FastifyRequest,@Res()reply:FastifyReply){const result=await createCorrection(this.runtime,request,uuid(id),parse(CreateApprovalCorrectionSchema,body));return reply.status(result.status).send(result.body);}
 @Get('approval-correction-drafts/:draftId') @Access('approvals.manage')
 readDraft(@Param('draftId')id:string,@Req()request:FastifyRequest){if(!request.actor)throw new ApiFailure(401,'AUTH_REQUIRED');return correctionResponse(this.runtime.db,this.runtime,uuid(id),request.actor.id);}
 @Put('approval-correction-drafts/:draftId') @Access('approvals.manage',true) @RouteConfig({reservationBatch:true})
 async saveDraft(@Param('draftId')id:string,@Body()body:unknown,@Req()request:FastifyRequest,@Res()reply:FastifyReply){const result=await saveCorrection(this.runtime,request,uuid(id),parse(SaveApprovalCorrectionSchema,body));return reply.status(result.status).send(result.body);}
 @Post('approvals/:id/create-reservation') @Access('approvals.manage',true)
 async createOrder(@Param('id')id:string,@Body()body:unknown,@Req()request:FastifyRequest,@Res()reply:FastifyReply){const result=await createFromCorrection(this.runtime,request,uuid(id),parse(CreateReservationFromApprovalSchema,body));return reply.status(result.status).send(result.body);}
 @Post('approvals/:id/retry') @Access('approvals.manage',true)
 async retry(@Param('id')id:string,@Body()body:unknown,@Req()request:FastifyRequest,@Res()reply:FastifyReply){const result=await retryApproval(this.runtime,request,uuid(id),parse(ApprovalRetrySchema,body));return reply.status(result.status).send(result.body);}
 @Post('approvals/:id/ignore') @Access('approvals.manage',true)
 async ignore(@Param('id')id:string,@Body()body:unknown,@Req()request:FastifyRequest,@Res()reply:FastifyReply){const result=await ignoreApproval(this.runtime,request,uuid(id),parse(ApprovalIgnoreSchema,body));return reply.status(result.status).send(result.body);}
 @Get('approval-mappings') @Access('approval.mappings.manage')
 mappings(){return approvalMappings(this.runtime);}
 @Put('approval-mappings/:id') @Access('approval.mappings.manage',true)
 async saveMapping(@Param('id')id:string,@Body()body:unknown,@Req()request:FastifyRequest,@Res()reply:FastifyReply){const result=await saveApprovalMapping(this.runtime,request,uuid(id),parse(SaveApprovalMappingSchema,body));return reply.status(result.status).send(result.body);}
 @Post('approval-backfills') @Access('approval.backfill.manage',true)
 async backfill(@Body()body:unknown,@Req()request:FastifyRequest,@Res()reply:FastifyReply){const result=await createBackfill(this.runtime,request,parse(CreateApprovalBackfillSchema,body));return reply.status(result.status).send(result.body);}
 @Get('approval-backfills/:id') @Access('approval.backfill.manage')
 backfillRead(@Param('id')id:string){return backfillResponse(this.runtime.db,this.runtime,uuid(id));}
}
