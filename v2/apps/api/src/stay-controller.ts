import { previewDepartureDevices } from './departure-device-preview.js';
import { Body, Controller, Get, HttpCode, Inject, Param, Post, Put, Query, Req, Res } from '@nestjs/common';
import { RouteConfig } from '@nestjs/platform-fastify';
import type { FastifyRequest, FastifyReply } from 'fastify';
import { StayWorklistQuerySchema, DepartureDevicePreviewRequestSchema, CheckInSchema, CheckOutSchema, ExtendStaySchema, MoveStaySchema, RecordManualCardsSchema, RecordCardReturnSchema, RecordCardVoidSchema, RecordCardLostSchema, RecordCardPrintedNumberSchema, UpdateStaySettingsSchema, IdSchema, type Capability } from '@hms/contracts';
import { RUNTIME, type Runtime } from './runtime.js';
import { Access } from './policy.js';
import { parseInput } from './inventory-controller.js';
import { operationReceipt, reservationWrite, type ReservationTransaction, type ReservationChange } from './reservation-common.js';
import { checkInStays, checkOutStays } from './stay-operations.js';
import { extendStay, moveStay, previewStayAmendment } from './stay-amendments.js';
import { readCards, recordManualCards, mutateCard } from './stay-cards.js';
import { recordCardPrintedNumber } from './card-identity.js';
import { readStaySettings, updateStaySettings, stayWorklist } from './stay-settings.js';
const uuid=(s:string)=>parseInput(IdSchema,s);
@Controller('api')
export class StayController{
 constructor(@Inject(RUNTIME) private readonly runtime:Runtime){}
 private async write(req:FastifyRequest,reply:FastifyReply,operation:string,input:unknown,perform:(db:ReservationTransaction,actor:string)=>Promise<ReservationChange>,capability:Capability='reservations.manage'){const result=await reservationWrite(this.runtime,req,operation,input,perform,capability);return reply.status(result.status).send(result.body);}
 @Post('reservations/:id/departure-device-preview') @HttpCode(200) @Access('reservations.manage',true) @RouteConfig({reservationBatch:true})
 departureDevices(@Param('id') id:string,@Body() body:unknown){return previewDepartureDevices(this.runtime.db,uuid(id),parseInput(DepartureDevicePreviewRequestSchema,body));}
 @Post('reservations/:id/stays/check-in') @Access('reservations.manage',true) @RouteConfig({reservationBatch:true})
 checkin(@Param('id') id:string,@Body() body:unknown,@Req() req:FastifyRequest,@Res() reply:FastifyReply){uuid(id);const input=parseInput(CheckInSchema,body);return this.write(req,reply,`reservation.stays.checked_in:${id}`,input,(db,actor)=>checkInStays(db,id,actor,input));}
 @Post('reservations/:id/stays/check-out') @Access('reservations.manage',true) @RouteConfig({reservationBatch:true})
 checkout(@Param('id') id:string,@Body() body:unknown,@Req() req:FastifyRequest,@Res() reply:FastifyReply){uuid(id);const input=parseInput(CheckOutSchema,body);return this.write(req,reply,`reservation.stays.checked_out:${id}`,input,(db,actor)=>checkOutStays(db,id,actor,input));}
 @Post('reservations/:id/stays/:stayId/extend/preview') @Access('reservations.manage',true)
 extendPreview(@Param('id') id:string,@Param('stayId') stayId:string,@Body() body:unknown,@Req() req:FastifyRequest,@Res() reply:FastifyReply){uuid(id);uuid(stayId);const input=parseInput(ExtendStaySchema,body);return this.write(req,reply,`reservation.stay.extend.preview:${id}:${stayId}`,input,db=>previewStayAmendment(db,id,stayId,input,'EXTEND'));}
 @Post('reservations/:id/stays/:stayId/extend') @Access('reservations.manage',true)
 extend(@Param('id') id:string,@Param('stayId') stayId:string,@Body() body:unknown,@Req() req:FastifyRequest,@Res() reply:FastifyReply){uuid(id);uuid(stayId);const input=parseInput(ExtendStaySchema,body);return this.write(req,reply,`reservation.stay.extended:${id}:${stayId}`,input,(db,actor)=>extendStay(db,id,stayId,actor,input));}
 @Post('reservations/:id/stays/:stayId/move/preview') @Access('reservations.manage',true)
 movePreview(@Param('id') id:string,@Param('stayId') stayId:string,@Body() body:unknown,@Req() req:FastifyRequest,@Res() reply:FastifyReply){uuid(id);uuid(stayId);const input=parseInput(MoveStaySchema,body);return this.write(req,reply,`reservation.stay.move.preview:${id}:${stayId}`,input,(db,actor)=>previewStayAmendment(db,id,stayId,input,'MOVE',undefined,actor));}
 @Post('reservations/:id/stays/:stayId/move') @Access('reservations.manage',true)
 move(@Param('id') id:string,@Param('stayId') stayId:string,@Body() body:unknown,@Req() req:FastifyRequest,@Res() reply:FastifyReply){uuid(id);uuid(stayId);const input=parseInput(MoveStaySchema,body);return this.write(req,reply,`reservation.stay.moved:${id}:${stayId}`,input,(db,actor)=>moveStay(db,id,stayId,actor,input));}
 @Post('reservations/:id/stays/:stayId/manual-cards') @Access('reservations.manage',true)
 cards(@Param('id') id:string,@Param('stayId') stayId:string,@Body() body:unknown,@Req() req:FastifyRequest,@Res() reply:FastifyReply){uuid(id);uuid(stayId);const input=parseInput(RecordManualCardsSchema,body);return this.write(req,reply,`reservation.cards.recorded:${id}:${stayId}`,input,(db,actor)=>recordManualCards(db,id,stayId,actor,input));}
 @Get('key-cards') @Access('reservations.read')
 cardList(@Query('reservationId') reservationId?:string,@Query('stayId') stayId?:string,@Query('pendingReturn') pendingReturn?:string){return readCards(this.runtime.db,{...(reservationId?{reservationId:uuid(reservationId)}:{}),...(stayId?{stayId:uuid(stayId)}:{}),...(pendingReturn==='true'?{pendingReturn:true}:{})});}
 @Post('key-cards/:cardId/printed-number') @Access('reservations.manage',true)
 printedNumber(@Param('cardId') id:string,@Body() body:unknown,@Req() req:FastifyRequest,@Res() reply:FastifyReply){uuid(id);const input=parseInput(RecordCardPrintedNumberSchema,body);return this.write(req,reply,`reservation.card.printed-number:${id}`,input,(db,actor)=>recordCardPrintedNumber(db,id,actor,input));}
 @Post('key-cards/:cardId/record-return') @Access('reservations.manage',true)
 returnCard(@Param('cardId') id:string,@Body() body:unknown,@Req() req:FastifyRequest,@Res() reply:FastifyReply){uuid(id);const input=parseInput(RecordCardReturnSchema,body);return this.write(req,reply,`reservation.card.returned:${id}`,input,(db,actor)=>mutateCard(db,id,actor,'RETURN',input));}
 @Post('reservation-operations/:key/abandon-card') @HttpCode(200) @Access('reservations.manage',true)
 abandonCard(@Param('key') key:string,@Req() req:FastifyRequest){return operationReceipt(this.runtime,req,uuid(key),true);}
 @Post('key-cards/:cardId/record-void') @Access('reservations.manage',true)
 voidCard(@Param('cardId') id:string,@Body() body:unknown,@Req() req:FastifyRequest,@Res() reply:FastifyReply){uuid(id);const input=parseInput(RecordCardVoidSchema,body);return this.write(req,reply,`reservation.card.revoked:${id}`,input,(db,actor)=>mutateCard(db,id,actor,'VOID',input));}
 @Post('key-cards/:cardId/record-lost') @Access('reservations.manage',true)
 lostCard(@Param('cardId') id:string,@Body() body:unknown,@Req() req:FastifyRequest,@Res() reply:FastifyReply){uuid(id);const input=parseInput(RecordCardLostSchema,body);return this.write(req,reply,`reservation.card.lost:${id}`,input,(db,actor)=>mutateCard(db,id,actor,'LOST',input));}
 @Get('stay-settings') @Access('reservations.read')
 settings(){return readStaySettings(this.runtime.db);}
 @Put('stay-settings') @Access('stay.settings.manage',true)
 saveSettings(@Body() body:unknown,@Req() req:FastifyRequest,@Res() reply:FastifyReply){const input=parseInput(UpdateStaySettingsSchema,body);return this.write(req,reply,'reservation.stay_settings.updated',input,(db,actor)=>updateStaySettings(db,actor,input),'stay.settings.manage');}
 @Get('stay-worklist') @Access('reservations.read')
 worklist(@Query() query:unknown){return stayWorklist(this.runtime,parseInput(StayWorklistQuerySchema,query));}
}
