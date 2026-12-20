import { Body, Controller, Get, Inject, Post, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { DingTalkChallengeInputSchema, DingTalkChallengeResponseSchema, DingTalkConfigSchema, DingTalkExchangeInputSchema, DingTalkExchangeResponseSchema } from '@hms/contracts';
import { PublicEndpoint } from './policy.js';
import { RUNTIME, type Runtime } from './runtime.js';
import { ApiFailure } from './errors.js';
import { createDingTalkChallenge, exchangeDingTalk, DINGTALK_BROWSER_COOKIE } from './dingtalk-auth.js';
import { SESSION_COOKIE, CSRF_COOKIE } from './authentication.js';
@Controller('api/auth/dingtalk')
export class DingTalkController {
 constructor(@Inject(RUNTIME) private readonly runtime: Runtime) {}
 @Get('config') @PublicEndpoint()
 config() { return DingTalkConfigSchema.parse(this.runtime.dingtalk?.exposed ?? { configured: false, environment: 'UNCONFIGURED', flows: [], corpId: null, clientId: null, redirectUri: null }); }
 @Post('challenges') @PublicEndpoint(true)
 async challenge(@Body() body: unknown, @Req() request: FastifyRequest, @Res() reply: FastifyReply) {
  const input = DingTalkChallengeInputSchema.safeParse(body); if (!input.success) throw new ApiFailure(400, 'VALIDATION_ERROR');
  const result = await createDingTalkChallenge(this.runtime, request, input.data.flow);
  reply.setCookie(DINGTALK_BROWSER_COOKIE, result.browser, { httpOnly: true, secure: this.runtime.secureCookies, sameSite: 'lax', path: '/api/auth/dingtalk', maxAge: 300 });
  return reply.status(201).send(DingTalkChallengeResponseSchema.parse(result.body));
 }
 @Post('exchange') @PublicEndpoint(true)
 async exchange(@Body() body: unknown, @Req() request: FastifyRequest, @Res() reply: FastifyReply) {
  const input = DingTalkExchangeInputSchema.safeParse(body); if (!input.success) throw new ApiFailure(400, 'VALIDATION_ERROR');
  const result = await exchangeDingTalk(this.runtime, request, input.data);
  if (result.credentials) {
   const options = { httpOnly: true, secure: this.runtime.secureCookies, sameSite: 'strict' as const, path: '/', maxAge: 8 * 3600 };
   reply.setCookie(SESSION_COOKIE, result.credentials.token, options).setCookie(CSRF_COOKIE, result.credentials.csrf, options);
  }
  return reply.status(result.status).send(DingTalkExchangeResponseSchema.parse(result.body));
 }
}
