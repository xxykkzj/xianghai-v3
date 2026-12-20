import { Controller, Inject, Get, Post, Req, Res, Body, Param } from '@nestjs/common';
import type { FastifyRequest, FastifyReply } from 'fastify';
import { z } from 'zod';
import {
 IdSchema, CreateWechatInvitationSchema, RevokeWechatInvitationSchema, RevokeWechatBindingSchema,
 WechatBindingsResponseSchema, WechatInvitationsResponseSchema, WechatOperationReceiptSchema,
 MiniLoginRequestSchema, MiniLoginResponseSchema, MiniBindRequestSchema, MiniLogoutSchema,
} from '@hms/contracts';
import { RUNTIME, type Runtime } from './runtime.js';
import { Access, MiniAccess, MiniPublicEndpoint, MiniCredentialEndpoint } from './policy.js';
import { ApiFailure } from './errors.js';
import { bindingView, invitationView, createWechatInvitation, revokeWechatBinding, revokeWechatInvitation, wechatOperationReceipt } from './wechat-invitations.js';
import { miniSessionDto } from './mini-authentication.js';
import { miniLogin } from './mini-login.js';
import { bindMiniSession, logoutMini } from './mini-binding.js';
function parse<T>(schema:z.ZodType<T>,input:unknown):T{const result=schema.safeParse(input);if(!result.success)throw new ApiFailure(400,'VALIDATION_ERROR');return result.data;}
@Controller('api/wechat')
export class WechatController {
 constructor(@Inject(RUNTIME) private readonly runtime:Runtime){}
 @Get('bindings') @Access('wechat.bindings.manage')
 async bindings(){const rows=await this.runtime.db.selectFrom('wechat_binding').select('id').orderBy('created_at','desc').orderBy('id').limit(100).execute();return WechatBindingsResponseSchema.parse({bindings:await Promise.all(rows.map(row=>bindingView(this.runtime.db,row.id)))});}
 @Get('invitations') @Access('wechat.bindings.manage')
 async invitations(){const rows=await this.runtime.db.selectFrom('invitation').select('id').orderBy('created_at','desc').orderBy('id').limit(100).execute();return WechatInvitationsResponseSchema.parse({invitations:await Promise.all(rows.map(row=>invitationView(this.runtime.db,row.id)))});}
 @Post('invitations') @Access('wechat.bindings.manage',true)
 async invite(@Body() body:unknown,@Req() request:FastifyRequest,@Res() reply:FastifyReply){const input=parse(CreateWechatInvitationSchema,body),result=await createWechatInvitation(this.runtime,request,input.staffId);return reply.status(result.status).send(result.body);}
 @Post('invitations/:id/revoke') @Access('wechat.bindings.manage',true)
 async revokeInvite(@Param('id') id:string,@Body() body:unknown,@Req() request:FastifyRequest,@Res() reply:FastifyReply){parse(IdSchema,id);parse(RevokeWechatInvitationSchema,body);const result=await revokeWechatInvitation(this.runtime,request,id);return reply.status(result.status).send(result.body);}
 @Post('bindings/:id/revoke') @Access('wechat.bindings.manage',true)
 async revokeBinding(@Param('id') id:string,@Body() body:unknown,@Req() request:FastifyRequest,@Res() reply:FastifyReply){parse(IdSchema,id);const input=parse(RevokeWechatBindingSchema,body),result=await revokeWechatBinding(this.runtime,request,id,input.expectedVersion);return reply.status(result.status).send(result.body);}
 @Get('operations/:key') @Access('wechat.bindings.manage')
 async receipt(@Param('key') key:string,@Req() request:FastifyRequest){parse(IdSchema,key);return WechatOperationReceiptSchema.parse(await wechatOperationReceipt(this.runtime,request,key));}
}
@Controller('api/mini')
export class MiniIdentityController {
 constructor(@Inject(RUNTIME) private readonly runtime:Runtime){}
 @Post('auth/login') @MiniPublicEndpoint()
 async login(@Body() body:unknown,@Req() request:FastifyRequest,@Res() reply:FastifyReply){const input=parse(MiniLoginRequestSchema,body);const result=await miniLogin(this.runtime,request,input.code);return reply.status(result.state==='REAUTHENTICATE'?200:201).send(MiniLoginResponseSchema.parse(result));}
 @Get('session') @MiniAccess('session.read')
 session(@Req() request:FastifyRequest){if(!request.miniActor)throw new ApiFailure(401,'AUTH_REQUIRED');return{session:miniSessionDto(request.miniActor)};}
 @Post('binding') @MiniCredentialEndpoint()
 async bind(@Body() body:unknown,@Req() request:FastifyRequest,@Res() reply:FastifyReply){const input=parse(MiniBindRequestSchema,body),result=await bindMiniSession(this.runtime,request,input.invitationCode);return reply.status(result.status).send(result.body);}
 @Post('logout') @MiniCredentialEndpoint(true)
 async logout(@Body() body:unknown,@Req() request:FastifyRequest,@Res() reply:FastifyReply){parse(MiniLogoutSchema,body);return reply.status(200).send(await logoutMini(this.runtime,request));}
}
