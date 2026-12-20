import { Body, Controller, Get, Inject, Param, Post, Put, Query, Req, Res } from '@nestjs/common';
import { RouteConfig } from '@nestjs/platform-fastify';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { IdSchema, ApprovalProcessingStateSchema, ApprovalsResponseSchema, CreateApprovalCorrectionSchema, SaveApprovalCorrectionSchema, ApprovalRetrySchema, ApprovalIgnoreSchema, SaveApprovalMappingSchema, CreateApprovalBackfillSchema, type ApprovalSummary } from '@hms/contracts';
import { RUNTIME, type Runtime } from './runtime.js';
import { Access } from './policy.js';
import { ApiFailure } from './errors.js';
import { requireApprovals } from './approval-common.js';
import { approvalProgress, approvalSummary, approvalResponse } from './approval-read.js';
import { createCorrection, correctionResponse, saveCorrection } from './approval-corrections.js';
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
  let q=db.selectFrom('approval_inbox').selectAll().where('scope_id','=',requireApprovals(this.runtime).scopeId);
  if(input.state)q=q.where('processing_state','=',input.state);else q=q.where('processing_state','!=','IGNORED');
  if(input.needsAttention==='true')q=q.where('source_state','=','AGREED');
  const approvals:ApprovalSummary[]=[];
  const batchSize=input.needsAttention===undefined?input.limit+1:Math.max(50,input.limit+1);
  let cursor=input.cursor;
  // Encrypted rosters are counted before matching and slicing the requested page.
  while(approvals.length<=input.limit){
   const rows=await (cursor?q.where('id','>',cursor):q).orderBy('id').limit(batchSize).execute();
   const progress=await approvalProgress(db,this.runtime,rows);
   const summaries=await Promise.all(rows.map(row=>approvalSummary(db,row,progress.get(row.id)!)));
   approvals.push(...summaries.filter(summary=>input.needsAttention===undefined||summary.needsAttention===(input.needsAttention==='true')));
   if(rows.length<batchSize)break;
   cursor=rows.at(-1)!.id;
  }
  const page=approvals.slice(0,input.limit);
  return ApprovalsResponseSchema.parse({approvals:page,nextCursor:approvals.length>input.limit?page.at(-1)!.id:null});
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
