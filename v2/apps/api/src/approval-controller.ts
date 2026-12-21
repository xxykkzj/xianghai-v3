import { Body, Controller, Get, Inject, Param, Post, Put, Query, Req, Res } from '@nestjs/common';
import { RouteConfig } from '@nestjs/platform-fastify';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { IdSchema, ApprovalProcessingStateSchema, ApprovalsResponseSchema, CreateApprovalCorrectionSchema, SaveApprovalCorrectionSchema, ApprovalRetrySchema, ApprovalIgnoreSchema, SaveApprovalMappingSchema, CreateApprovalBackfillSchema, ApprovalClosureSchema } from '@hms/contracts';
import { RUNTIME, type Runtime } from './runtime.js';
import { Access } from './policy.js';
import { ApiFailure } from './errors.js';
import { readStreamStatus } from './approval-stream.js';
import { requireApprovals } from './approval-common.js';
import { approvalRows, approvalSummary, approvalResponse } from './approval-read.js';
import { createCorrection, correctionResponse, saveCorrection } from './approval-corrections.js';
import { approvalMappings, saveApprovalMapping, retryApproval, ignoreApproval, setApprovalClosure, approvalReceipt } from './approval-management.js';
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
  const source = approvalRows(db, requireApprovals(this.runtime).scopeId);
  let query = db.selectFrom(source.as('inbox'));
  query = input.state ? query.where('processing_state','=',input.state) : query.where('processing_state','!=','IGNORED');
  const pending = query.where('needsAttention','=',true);
  const {pendingCount} = input.needsAttention === 'false' ? {pendingCount:0}
   : await pending.select(eb => eb.fn.countAll().as('pendingCount')).executeTakeFirstOrThrow();
  if (input.needsAttention === 'true') query = pending;
  if (input.needsAttention === 'false') query = query.where('needsAttention','=',false);
  if (input.cursor) query = query.where('id','>',input.cursor);
  const rows = await query.selectAll().orderBy('id').limit(input.limit+1).execute();
  const approvals = await Promise.all(rows.slice(0,input.limit).map(row=>approvalSummary(db,row)));
  return ApprovalsResponseSchema.parse({approvals,pendingCount:Number(pendingCount),nextCursor:rows.length>input.limit?approvals.at(-1)!.id:null});
 });}

 @Get('approvals/:id') @Access('approvals.read')
 read(@Param('id')id:string){return this.runtime.db.transaction().setIsolationLevel('repeatable read').execute(db=>approvalResponse(db,this.runtime,uuid(id)));}
 @Post('approvals/:id/correction-drafts') @Access('approvals.manage',true)
 async createDraft(@Param('id')id:string,@Body()body:unknown,@Req()request:FastifyRequest,@Res()reply:FastifyReply){const result=await createCorrection(this.runtime,request,uuid(id),parse(CreateApprovalCorrectionSchema,body));return reply.status(result.status).send(result.body);}
 @Get('approval-correction-drafts/:draftId') @Access('approvals.manage')
 readDraft(@Param('draftId')id:string,@Req()request:FastifyRequest){if(!request.actor)throw new ApiFailure(401,'AUTH_REQUIRED');return correctionResponse(this.runtime.db,this.runtime,uuid(id),request.actor.id);}
 @Put('approval-correction-drafts/:draftId') @Access('approvals.manage',true) @RouteConfig({reservationBatch:true})
 async saveDraft(@Param('draftId')id:string,@Body()body:unknown,@Req()request:FastifyRequest,@Res()reply:FastifyReply){const result=await saveCorrection(this.runtime,request,uuid(id),parse(SaveApprovalCorrectionSchema,body));return reply.status(result.status).send(result.body);}
 @Post('approvals/:id/retry') @Access('approvals.manage',true)
 async retry(@Param('id')id:string,@Body()body:unknown,@Req()request:FastifyRequest,@Res()reply:FastifyReply){const result=await retryApproval(this.runtime,request,uuid(id),parse(ApprovalRetrySchema,body));return reply.status(result.status).send(result.body);}
 @Post('approvals/:id/closure') @Access('approvals.manage',true)
 async closure(@Param('id')id:string,@Body()body:unknown,@Req()request:FastifyRequest,@Res()reply:FastifyReply){
  const result=await setApprovalClosure(this.runtime,request,uuid(id),parse(ApprovalClosureSchema,body));
  return reply.status(result.status).send(result.body);
 }
 @Post('approvals/:id/ignore') @Access('approvals.manage',true)
 async ignore(@Param('id')id:string,@Body()body:unknown,@Req()request:FastifyRequest,@Res()reply:FastifyReply){const result=await ignoreApproval(this.runtime,request,uuid(id),parse(ApprovalIgnoreSchema,body));return reply.status(result.status).send(result.body);}
 @Get('approval-stream-status') @Access('approval.mappings.manage')
 streamStatus(){return readStreamStatus(this.runtime.db, this.runtime.approvals?.stream ? this.runtime.approvals.scopeId : undefined);}
 @Get('approval-mappings') @Access('approval.mappings.manage')
 mappings(){return approvalMappings(this.runtime);}
 @Put('approval-mappings/:id') @Access('approval.mappings.manage',true)
 async saveMapping(@Param('id')id:string,@Body()body:unknown,@Req()request:FastifyRequest,@Res()reply:FastifyReply){const result=await saveApprovalMapping(this.runtime,request,uuid(id),parse(SaveApprovalMappingSchema,body));return reply.status(result.status).send(result.body);}
 @Post('approval-backfills') @Access('approval.backfill.manage',true)
 async backfill(@Body()body:unknown,@Req()request:FastifyRequest,@Res()reply:FastifyReply){const result=await createBackfill(this.runtime,request,parse(CreateApprovalBackfillSchema,body));return reply.status(result.status).send(result.body);}
 @Get('approval-backfills/:id') @Access('approval.backfill.manage')
 backfillRead(@Param('id')id:string){return backfillResponse(this.runtime.db,this.runtime,uuid(id));}
}
