import { Body, Controller, Get, Inject, Param, Post, Req, Res } from '@nestjs/common';
import type { FastifyRequest, FastifyReply } from 'fastify';
import { PrepareDeviceMoveSchema, RecoverDeviceMoveCardSchema, ReconcileDeviceMoveSchema, ReissueDeviceMoveSchema, IdSchema } from '@hms/contracts';
import { Access } from './policy.js';
import { RUNTIME, type Runtime } from './runtime.js';
import { parseInput } from './inventory-controller.js';
import { ApiFailure } from './errors.js';
import { deviceMoveReceipt, deviceMoveWrite } from './device-move-write.js';
import { readMovePreparation } from './device-move.js';
const uuid=(s:string)=>parseInput(IdSchema,s);
@Controller('api')
export class DeviceMoveController{
 constructor(@Inject(RUNTIME) private readonly runtime:Runtime){}
 @Post('reservations/:id/stays/:stayId/device-move-preparations') @Access('devices.commands',true)
 async prepare(@Param('id') id:string,@Param('stayId') stayId:string,@Body() body:unknown,@Req() req:FastifyRequest,@Res() reply:FastifyReply){const out=await deviceMoveWrite(this.runtime,req,{kind:'PREPARE',reservationId:uuid(id),stayId:uuid(stayId),input:parseInput(PrepareDeviceMoveSchema,body)});return reply.status(out.status).send(out.body);}
 @Post('device-move-preparations/:id/commands') @Access('devices.commands',true)
 async reissue(@Param('id') id:string,@Body() body:unknown,@Req() req:FastifyRequest,@Res() reply:FastifyReply){const out=await deviceMoveWrite(this.runtime,req,{kind:'REISSUE',id:uuid(id),input:parseInput(ReissueDeviceMoveSchema,body)});return reply.status(out.status).send(out.body);}
 @Post('device-move-preparations/:id/reconciliations') @Access('devices.commands',true)
 async reconcile(@Param('id') id:string,@Body() body:unknown,@Req() req:FastifyRequest,@Res() reply:FastifyReply){const out=await deviceMoveWrite(this.runtime,req,{kind:'RECONCILE',id:uuid(id),input:parseInput(ReconcileDeviceMoveSchema,body)});return reply.status(out.status).send(out.body);}
 @Post('device-move-preparations/:id/recoveries') @Access('devices.commands',true)
 async recover(@Param('id') id:string,@Body() body:unknown,@Req() req:FastifyRequest,@Res() reply:FastifyReply){const out=await deviceMoveWrite(this.runtime,req,{kind:'RECOVER',id:uuid(id),input:parseInput(RecoverDeviceMoveCardSchema,body)});return reply.status(out.status).send(out.body);}
 @Get('device-move-preparations/:id') @Access('devices.commands')
 read(@Param('id') id:string,@Req() req:FastifyRequest){if(!req.actor)throw new ApiFailure(401,'AUTH_REQUIRED');return readMovePreparation(this.runtime.db,req.actor.id,uuid(id));}
 @Get('device-move-operations/:key') @Access('devices.commands')
 receipt(@Param('key') key:string,@Req() req:FastifyRequest){return deviceMoveReceipt(this.runtime,req,uuid(key));}
}
