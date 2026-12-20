import { Body,Controller,Get,HttpCode,Inject,Param,Post,Put,Query,Req,Res } from '@nestjs/common';
import type { FastifyRequest,FastifyReply } from 'fastify';
import { z } from 'zod';
import { IdSchema,NotificationStateSchema,NotificationTopicSchema,RetryNotificationSchema,SaveNotificationSettingsSchema,SaveNotificationTemplateSchema,PreviewNotificationTemplateSchema } from '@hms/contracts';
import { SYNTHETIC_NOTIFICATION_VARIABLES } from '@hms/domain';
import { RUNTIME,type Runtime } from './runtime.js';
import { ApiFailure } from './errors.js';
import { Access } from './policy.js';
import { notificationPage,notificationResponse,notificationSettings,notificationTemplates } from './notification-read.js';
import { notificationWrite,notificationReceipt,retryNotification,saveNotificationSettings,saveNotificationTemplate } from './notification-write.js';
import { renderWorkNotification } from './notification-render.js';
function parse<T>(schema:z.ZodType<T>,value:unknown):T{const result=schema.safeParse(value);if(!result.success)throw new ApiFailure(400,'VALIDATION_ERROR');return result.data;}
const uuid=(value:string)=>parse(IdSchema,value);
@Controller('api')
export class NotificationController{
 constructor(@Inject(RUNTIME)private readonly runtime:Runtime){}
 @Get('notifications') @Access('notifications.manage')
 list(@Query() query:unknown){return notificationPage(this.runtime.db,parse(z.strictObject({cursor:IdSchema.optional(),state:NotificationStateSchema.optional(),limit:z.coerce.number().int().min(1).max(100).optional()}),query));}
 @Get('notifications/operations/:key') @Access('notifications.manage')
 receipt(@Param('key') key:string,@Req() req:FastifyRequest){return notificationReceipt(this.runtime,req,uuid(key));}
 @Get('notifications/:id') @Access('notifications.manage')
 read(@Param('id') id:string){return notificationResponse(this.runtime.db,uuid(id));}
 @Post('notifications/:id/retry') @Access('notifications.manage',true)
 async retry(@Param('id') id:string,@Body() body:unknown,@Req() req:FastifyRequest,@Res() reply:FastifyReply){uuid(id);const input=parse(RetryNotificationSchema,body);const result=await notificationWrite(this.runtime,req,`notification.retry:${id}`,input,db=>retryNotification(this.runtime,db,id,input.expectedVersion));return reply.status(result.status).send(result.body);}
 @Get('notification-settings') @Access('notifications.manage')
 settings(){return notificationSettings(this.runtime.db,this.runtime.notifications?.corpId);}
 @Put('notification-settings') @Access('notifications.manage',true)
 async settingsWrite(@Body() body:unknown,@Req() req:FastifyRequest,@Res() reply:FastifyReply){const input=parse(SaveNotificationSettingsSchema,body);const result=await notificationWrite(this.runtime,req,'notification.settings',input,(db,actor)=>saveNotificationSettings(this.runtime,db,actor,input));return reply.status(result.status).send(result.body);}
 @Get('notification-templates') @Access('notifications.manage')
 templates(){return notificationTemplates(this.runtime.db);}
 @Put('notification-templates/:topic') @Access('notifications.manage',true)
 async templateWrite(@Param('topic') raw:string,@Body() body:unknown,@Req() req:FastifyRequest,@Res() reply:FastifyReply){const topic=parse(NotificationTopicSchema,raw),input=parse(SaveNotificationTemplateSchema,body);const result=await notificationWrite(this.runtime,req,`notification.template:${topic}`,input,(db,actor)=>saveNotificationTemplate(db,actor,topic,input));return reply.status(result.status).send(result.body);}
 @Post('notification-templates/:topic/preview') @HttpCode(200) @Access('notifications.manage',true)
 preview(@Param('topic') raw:string,@Body() body:unknown){parse(NotificationTopicSchema,raw);const input=parse(PreviewNotificationTemplateSchema,body);try{return {text:renderWorkNotification(input.text,SYNTHETIC_NOTIFICATION_VARIABLES)};}catch{throw new ApiFailure(400,'NOTIFICATION_TEMPLATE_INVALID');}}
}
