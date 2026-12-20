import { Body,Controller,Get,Inject,Param,Post,Put,Query,Req,Res } from '@nestjs/common';
import type { FastifyRequest,FastifyReply } from 'fastify';
import { z } from 'zod';
import { IdSchema,PeopleListQuerySchema,PeopleSearchSchema,CreatePersonSchema,UpdatePersonSchema,ArchivePersonSchema,PersonIdentityInputSchema,PersonalExportInputSchema,PeopleSettingsInputSchema,IdentityRotationInputSchema,StayHistorySearchSchema } from '@hms/contracts';
import { Access } from './policy.js';
import { RUNTIME,type Runtime } from './runtime.js';
import { parseInput } from './inventory-controller.js';
import { peopleReceipt } from './people-common.js';
import { searchPeople,readPerson,personVisits } from './people-read.js';
import { searchStayHistory } from './stay-history-read.js';
import { createPerson,updatePerson,archivePerson,readPersonIdentity } from './people-write.js';
import { createPersonalExport,downloadPersonalExport } from './people-export.js';
import { readPeopleSettings,updatePeopleSettings,rotatePeopleIdentities } from './people-settings.js';
import type { Outcome } from './mutations.js';
const uuid=(value:string)=>parseInput(IdSchema,value);
@Controller('api/people')
export class PeopleController{
 constructor(@Inject(RUNTIME) private readonly runtime:Runtime){}
 private async send(reply:FastifyReply,result:Promise<Outcome>){const outcome=await result;return reply.status(outcome.status).send(outcome.body);}
 @Get() @Access('people.read')
 list(@Query() query:unknown,@Req() req:FastifyRequest){const input=parseInput(PeopleListQuerySchema,query);return searchPeople(this.runtime,req,{query:'',archived:input.archived==='true',...(input.after?{after:input.after}:{})});}
 @Post('search') @Access('people.read',true)
 async search(@Body() body:unknown,@Req() req:FastifyRequest,@Res() reply:FastifyReply){return reply.status(200).send(await searchPeople(this.runtime,req,parseInput(PeopleSearchSchema,body)));}
 @Post('stay-history/search') @Access('people.read',true)
 async stayHistory(@Body() body:unknown,@Req() req:FastifyRequest,@Res() reply:FastifyReply){
  const result=await searchStayHistory(this.runtime,req,parseInput(StayHistorySearchSchema,body));
  return reply.header('cache-control','no-store').status(200).send(result);
 }
 @Post() @Access('people.manage',true)
 create(@Body() body:unknown,@Req() req:FastifyRequest,@Res() reply:FastifyReply){return this.send(reply,createPerson(this.runtime,req,parseInput(CreatePersonSchema,body)));}
 @Get('operations/:key') @Access('people.read')
 receipt(@Param('key') key:string,@Req() req:FastifyRequest){return peopleReceipt(this.runtime,req,uuid(key));}
 @Get('settings') @Access('people.settings.manage')
 settings(@Req() req:FastifyRequest){return readPeopleSettings(this.runtime,req);}
 @Put('settings') @Access('people.settings.manage',true)
 saveSettings(@Body() body:unknown,@Req() req:FastifyRequest,@Res() reply:FastifyReply){return this.send(reply,updatePeopleSettings(this.runtime,req,parseInput(PeopleSettingsInputSchema,body)));}
 @Post('identity-rotation') @Access('people.settings.manage',true)
 rotation(@Body() body:unknown,@Req() req:FastifyRequest,@Res() reply:FastifyReply){return this.send(reply,rotatePeopleIdentities(this.runtime,req,parseInput(IdentityRotationInputSchema,body)));}
 @Post('exports') @Access('people.export',true)
 export(@Body() body:unknown,@Req() req:FastifyRequest,@Res() reply:FastifyReply){return this.send(reply,createPersonalExport(this.runtime,req,parseInput(PersonalExportInputSchema,body)));}
 @Get('exports/:key/file') @Access('people.export')
 async download(@Param('key') key:string,@Req() req:FastifyRequest,@Res() reply:FastifyReply){const result=await downloadPersonalExport(this.runtime,req,uuid(key));return reply.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').header('content-disposition',`attachment; filename="${result.filename}"`).send(result.buffer);}
 @Get(':id') @Access('people.read')
 person(@Param('id') id:string,@Req() req:FastifyRequest){return readPerson(this.runtime,req,uuid(id));}
 @Put(':id') @Access('people.manage',true)
 update(@Param('id') id:string,@Body() body:unknown,@Req() req:FastifyRequest,@Res() reply:FastifyReply){return this.send(reply,updatePerson(this.runtime,req,uuid(id),parseInput(UpdatePersonSchema,body)));}
 @Post(':id/archive') @Access('people.manage',true)
 archive(@Param('id') id:string,@Body() body:unknown,@Req() req:FastifyRequest,@Res() reply:FastifyReply){return this.send(reply,archivePerson(this.runtime,req,uuid(id),parseInput(ArchivePersonSchema,body),true));}
 @Post(':id/restore') @Access('people.manage',true)
 restore(@Param('id') id:string,@Body() body:unknown,@Req() req:FastifyRequest,@Res() reply:FastifyReply){return this.send(reply,archivePerson(this.runtime,req,uuid(id),parseInput(ArchivePersonSchema,body),false));}
 @Post(':id/identity') @Access('people.identity.read',true)
 async identity(@Param('id') id:string,@Body() body:unknown,@Req() req:FastifyRequest,@Res() reply:FastifyReply){return reply.status(200).send(await readPersonIdentity(this.runtime,req,uuid(id),parseInput(PersonIdentityInputSchema,body).reason));}
 @Get(':id/visits') @Access('people.read')
 visits(@Param('id') id:string,@Query() query:unknown,@Req() req:FastifyRequest){return personVisits(this.runtime,req,uuid(id),parseInput(z.strictObject({after:IdSchema.optional()}),query).after);}
}
