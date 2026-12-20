import { Body, Controller, Get, Inject, Param, Post, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { ConfirmRoomCheckoutSchema, DispatchRoomCheckoutSchema, IdSchema } from '@hms/contracts';
import { roomCheckoutWrite, roomCheckoutReceipt } from './room-checkout-write.js';
import { parseInput } from './inventory-controller.js';
import { Access } from './policy.js';
import { RUNTIME, type Runtime } from './runtime.js';
import { previewRoomCheckout, readRoomCheckouts } from './room-checkout.js';
const uuid=(id:string)=>parseInput(IdSchema,id);
@Controller('api/rooms')
export class RoomCheckoutController {
 constructor(@Inject(RUNTIME) private readonly runtime:Runtime) {}
 @Get('checkout-operations/:key') @Access('reservations.manage')
 receipt(@Param('key') key:string,@Req() req:FastifyRequest){return roomCheckoutReceipt(this.runtime,req,uuid(key));}
 @Get(':roomId/checkout-intents') @Access('reservations.read')
 list(@Param('roomId') roomId:string){return readRoomCheckouts(this.runtime.db,uuid(roomId));}
 @Get(':roomId/lock-checkout-preview') @Access('reservations.read')
 preview(@Param('roomId') roomId:string){return previewRoomCheckout(this.runtime.db,uuid(roomId));}
 @Post(':roomId/checkout-intents/:id/dispatch') @Access('devices.commands',true)
 async dispatch(@Param('roomId') roomId:string,@Param('id') id:string,@Body() body:unknown,@Req() req:FastifyRequest,@Res() reply:FastifyReply){uuid(roomId);uuid(id);const input=parseInput(DispatchRoomCheckoutSchema,body);const result=await roomCheckoutWrite(this.runtime,req,roomId,{kind:'DISPATCH',id,input});return reply.status(result.status).send(result.body);}
 @Post(':roomId/confirm-lock-checkout') @Access('reservations.manage',true)
 async confirm(@Param('roomId') roomId:string,@Body() body:unknown,@Req() req:FastifyRequest,@Res() reply:FastifyReply){uuid(roomId);const input=parseInput(ConfirmRoomCheckoutSchema,body);const result=await roomCheckoutWrite(this.runtime,req,roomId,{kind:'CONFIRM',input});return reply.status(result.status).send(result.body);}
}
