import { Body,Controller,Get,Inject,Param,Post,Put,Query,Req,Res } from '@nestjs/common';
import { RouteConfig } from '@nestjs/platform-fastify';
import type { FastifyRequest,FastifyReply } from 'fastify';
import { IdSchema,BlacklistListQuerySchema,CreateBlacklistEntrySchema,UpdateBlacklistEntrySchema,UploadBlacklistImportSchema,CommitBlacklistImportSchema } from '@hms/contracts';
import { createBlacklistWorkbookTemplate } from '@hms/domain/server';
import { RUNTIME,type Runtime } from './runtime.js';
import { Access } from './policy.js';
import { parseInput } from './inventory-controller.js';
import { blacklistWrite,blacklistReceipt } from './blacklist-common.js';
import { listBlacklistEntries,readBlacklistEntry,saveBlacklistEntry } from './blacklist-entries.js';
import { previewBlacklistImport,readBlacklistImport,commitBlacklistImport } from './blacklist-imports.js';
import type { ReservationChange,ReservationTransaction } from './reservation-common.js';
const uuid=(value:string)=>parseInput(IdSchema,value).toLowerCase();
@Controller('api')
export class BlacklistController{
 constructor(@Inject(RUNTIME) private readonly runtime:Runtime){}
 private async write(req:FastifyRequest,reply:FastifyReply,operation:string,input:unknown,fn:(db:ReservationTransaction,actor:string)=>Promise<ReservationChange>){const result=await blacklistWrite(this.runtime,req,operation,input,fn);return reply.status(result.status).send(result.body);}
 @Get('blacklist-entries') @Access('blacklist.manage')
 list(@Query() query:unknown){return listBlacklistEntries(this.runtime.db,parseInput(BlacklistListQuerySchema.omit({search:true}),query));}
 @Post('blacklist-entries/search') @Access('blacklist.manage',true)
 async search(@Body() body:unknown,@Res() reply:FastifyReply){return reply.status(200).send(await listBlacklistEntries(this.runtime.db,parseInput(BlacklistListQuerySchema,body)));}
 @Get('blacklist-entries/:id') @Access('blacklist.manage')
 entry(@Param('id') id:string){return readBlacklistEntry(this.runtime.db,uuid(id));}
 @Post('blacklist-entries') @Access('blacklist.manage',true)
 create(@Body() body:unknown,@Req() req:FastifyRequest,@Res() reply:FastifyReply){const input=parseInput(CreateBlacklistEntrySchema,body);return this.write(req,reply,'blacklist.created',input,(db,actor)=>saveBlacklistEntry(db,this.runtime,actor,input));}
 @Put('blacklist-entries/:id') @Access('blacklist.manage',true)
 update(@Param('id') id:string,@Body() body:unknown,@Req() req:FastifyRequest,@Res() reply:FastifyReply){id=uuid(id);const input=parseInput(UpdateBlacklistEntrySchema,body);return this.write(req,reply,`blacklist.updated:${id}`,input,(db,actor)=>saveBlacklistEntry(db,this.runtime,actor,input,id));}
 @Get('blacklist-operations/:key') @Access('blacklist.manage')
 receipt(@Param('key') key:string,@Req() req:FastifyRequest){return blacklistReceipt(this.runtime,req,uuid(key));}
 @Get('blacklist-template.xlsx') @Access('blacklist.manage')
 async template(@Res() reply:FastifyReply){return reply.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').header('content-disposition','attachment; filename="blacklist-template.xlsx"').send(Buffer.from(await createBlacklistWorkbookTemplate()));}
 @Put('blacklist-imports/:id') @Access('blacklist.manage',true) @RouteConfig({inventoryUpload:true})
 preview(@Param('id') id:string,@Body() body:unknown,@Req() req:FastifyRequest,@Res() reply:FastifyReply){id=uuid(id);const input=parseInput(UploadBlacklistImportSchema,body);return this.write(req,reply,`blacklist.import.preview:${id}`,input,(db,actor)=>previewBlacklistImport(db,this.runtime,id,actor,input));}
 @Get('blacklist-imports/:id') @Access('blacklist.manage')
 importView(@Param('id') id:string,@Req() req:FastifyRequest){return this.runtime.db.transaction().setIsolationLevel('repeatable read').execute(db=>readBlacklistImport(db,this.runtime,uuid(id),req.actor!.id));}
 @Post('blacklist-imports/:id/commit') @Access('blacklist.manage',true)
 commit(@Param('id') id:string,@Body() body:unknown,@Req() req:FastifyRequest,@Res() reply:FastifyReply){id=uuid(id);const input=parseInput(CommitBlacklistImportSchema,body);return this.write(req,reply,`blacklist.import.committed:${id}`,input,(db,actor)=>commitBlacklistImport(db,this.runtime,id,actor,input));}
}
