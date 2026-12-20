import { Body, Controller, Get, Inject, Param, Post, Put, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AccountAdminPasswordSchema, AccountCreateSchema, AccountLoginSchema, AccountPasswordMutationSchema, AccountProfileMutationSchema } from '@hms/contracts';
import { Access, PublicEndpoint } from './policy.js';
import { RUNTIME, type Runtime } from './runtime.js';
import { ApiFailure } from './errors.js';
import { CSRF_COOKIE, SESSION_COOKIE } from './authentication.js';
import { requireAccounts } from './account-security.js';
import { accountProfile, changeAccountName, changeAccountPassword, createAccount, loginAccount, logoutAllAccounts } from './account-service.js';

function parse<T>(schema: z.ZodType<T>, value: unknown): T { const result = schema.safeParse(value); if (!result.success) throw new ApiFailure(400,'VALIDATION_ERROR'); return result.data; }
function clear(reply: FastifyReply) { reply.clearCookie(SESSION_COOKIE,{ path: '/' }).clearCookie(CSRF_COOKIE,{ path: '/' }); }
function id(value: string) { return parse(z.uuid(),value); }
@Controller('api')
export class AccountController {
  constructor(@Inject(RUNTIME) private readonly runtime: Runtime) {}
  @Get('auth/password/config') @PublicEndpoint()
  config() { return { configured: this.runtime.accountsEnabled }; }
  @Post('auth/password/login') @PublicEndpoint(true)
  async login(@Body() body: unknown, @Req() request: FastifyRequest, @Res() reply: FastifyReply) {
    const result = await loginAccount(this.runtime,parse(AccountLoginSchema,body),request.id);
    const options = { httpOnly: true, secure: this.runtime.secureCookies, sameSite: 'strict' as const, path: '/', maxAge: result.maxAge };
    reply.setCookie(SESSION_COOKIE,result.token,options).setCookie(CSRF_COOKIE,result.csrf,options);
    return reply.status(201).send(result.body);
  }
  @Get('account') @Access('session.read')
  profile(@Req() request: FastifyRequest) { return accountProfile(this.runtime.db,request.actor!.id); }
  @Put('account/name') @Access('session.read',true)
  async name(@Body() body: unknown, @Req() request: FastifyRequest, @Res() reply: FastifyReply) {
    const result = await changeAccountName(this.runtime,request,request.actor!.id,parse(AccountProfileMutationSchema,body).name);
    return reply.status(result.status).send(result.body);
  }
  @Put('account/password') @Access('session.read',true)
  async password(@Body() body: unknown, @Req() request: FastifyRequest, @Res() reply: FastifyReply) {
    const input = parse(AccountPasswordMutationSchema,body);
    const result = await changeAccountPassword(this.runtime,request,request.actor!.id,input.newPassword,input.currentPassword);
    clear(reply); return reply.status(result.status).send(result.body);
  }
  @Get('account/sessions') @Access('session.read')
  async sessions(@Req() request: FastifyRequest) {
    const actor = request.actor!;
    const web = await this.runtime.db.selectFrom('session').select(['id','created_at','expires_at']).where('staff_id','=',actor.id).where('revoked_at','is',null).where('expires_at','>',new Date()).orderBy('created_at','desc').execute();
    const mini = await this.runtime.db.selectFrom('mini_session as s').innerJoin('wechat_binding as b','b.id','s.binding_id').select(['s.id','s.created_at','s.expires_at']).where('b.staff_id','=',actor.id).where('b.revoked_at','is',null).where('s.revoked_at','is',null).where('s.expires_at','>',new Date()).execute();
    return { sessions: [...web.map(s=>({ id:s.id,audience:'WEB',current:s.id===actor.sessionId,createdAt:s.created_at.toISOString(),expiresAt:s.expires_at.toISOString() })), ...mini.map(s=>({ id:s.id,audience:'MINIPROGRAM',current:false,createdAt:s.created_at.toISOString(),expiresAt:s.expires_at.toISOString() }))] };
  }
  @Post('account/logout-all') @Access('session.read',true)
  async logoutAll(@Req() request: FastifyRequest, @Res() reply: FastifyReply) {
    const result = await logoutAllAccounts(this.runtime,request); clear(reply); return reply.status(result.status).send(result.body);
  }
  @Get('accounts') @Access('staff.read')
  async accounts() {
    requireAccounts(this.runtime);
    const rows = await this.runtime.db.selectFrom('employee_account as a').innerJoin('staff as s','s.id','a.staff_id').select(['a.staff_id','a.username','a.must_change_password','s.name','s.status']).orderBy('a.username').execute();
    const accounts = [];
    for (const row of rows) {
      const roles = (await this.runtime.db.selectFrom('staff_role').select('role').where('staff_id','=',row.staff_id).orderBy('role').execute()).map(r=>r.role);
      accounts.push({ staffId:row.staff_id,username:row.username,name:row.name,enabled:row.status==='ACTIVE',mustChangePassword:row.must_change_password,roles });
    }
    return { accounts };
  }
  @Post('accounts') @Access('staff.manage',true)
  async create(@Body() body: unknown, @Req() request: FastifyRequest, @Res() reply: FastifyReply) {
    const result = await createAccount(this.runtime,request,parse(AccountCreateSchema,body));
    return reply.status(result.status).send(result.body);
  }
  @Put('accounts/:id/name') @Access('staff.manage',true)
  async adminName(@Param('id') target: string, @Body() body: unknown, @Req() request: FastifyRequest, @Res() reply: FastifyReply) {
    const result = await changeAccountName(this.runtime,request,id(target),parse(AccountProfileMutationSchema,body).name,true);
    return reply.status(result.status).send(result.body);
  }
  @Put('accounts/:id/password') @Access('staff.manage',true)
  async reset(@Param('id') target: string, @Body() body: unknown, @Req() request: FastifyRequest, @Res() reply: FastifyReply) {
    const result = await changeAccountPassword(this.runtime,request,id(target),parse(AccountAdminPasswordSchema,body).password);
    return reply.status(result.status).send(result.body);
  }
}
