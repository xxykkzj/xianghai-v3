import { reconcileDeviceCommandWrite } from './device-command-reconciliation.js';
import { Body, Controller, Get, Inject, Param, Post, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { CreateDeviceCommandSchema, ReconcileDeviceCommandSchema, IdSchema } from '@hms/contracts';
import { RUNTIME, type Runtime } from './runtime.js';
import { Access } from './policy.js';
import { parseInput } from './inventory-controller.js';
import { ApiFailure } from './errors.js';
import { deviceCommandReceipt, deviceCommandWrite, readOwnDeviceCommand } from './device-command-business.js';
@Controller('api/device-commands')
export class DeviceCommandController {
 constructor(@Inject(RUNTIME) private readonly runtime:Runtime) {}
 @Post() @Access('devices.commands',true)
 async create(@Body() body:unknown,@Req() request:FastifyRequest,@Res() reply:FastifyReply) {const outcome=await deviceCommandWrite(this.runtime,request,parseInput(CreateDeviceCommandSchema,body));return reply.status(outcome.status).send(outcome.body);}
 @Post(':id/reconciliations') @Access('devices.commands',true)
 async reconcile(@Param('id') id:string,@Body() body:unknown,@Req() request:FastifyRequest,@Res() reply:FastifyReply) {const result=await reconcileDeviceCommandWrite(this.runtime,request,parseInput(IdSchema,id),parseInput(ReconcileDeviceCommandSchema,body));return reply.status(result.status).send(result.body);}
 @Get('operations/:key') @Access('devices.commands')
 receipt(@Param('key') key:string,@Req() request:FastifyRequest) {return deviceCommandReceipt(this.runtime,request,parseInput(IdSchema,key));}
 @Get(':id') @Access('devices.commands')
 read(@Param('id') id:string,@Req() request:FastifyRequest) {if(!request.actor)throw new ApiFailure(401,'AUTH_REQUIRED');return readOwnDeviceCommand(this.runtime.db,request.actor.id,parseInput(IdSchema,id));}
}
