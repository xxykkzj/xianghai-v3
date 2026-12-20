import { Body, Controller, Get, Inject, Post, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { SessionResponseSchema, UatPasswordConfigSchema, UatPasswordLoginSchema } from '@hms/contracts';
import { PublicEndpoint } from './policy.js';
import { RUNTIME, type Runtime } from './runtime.js';
import { ApiFailure } from './errors.js';
import { loginUatPassword } from './uat-password-auth.js';
import { SESSION_COOKIE, CSRF_COOKIE } from './authentication.js';
@Controller('api/auth/uat-password')
export class UatPasswordController {
  constructor(@Inject(RUNTIME) private readonly runtime: Runtime) {}
  @Get('config') @PublicEndpoint()
  config() { return UatPasswordConfigSchema.parse({ configured: this.runtime.uatPasswords !== undefined }); }
  @Post('login') @PublicEndpoint(true)
  async login(@Body() body: unknown, @Req() request: FastifyRequest, @Res() reply: FastifyReply) {
    const parsed = UatPasswordLoginSchema.safeParse(body);
    if (!parsed.success) throw new ApiFailure(400, 'VALIDATION_ERROR');
    const result = await loginUatPassword(this.runtime, parsed.data, request.id);
    const options = { httpOnly: true, secure: this.runtime.secureCookies, sameSite: 'strict' as const, path: '/', maxAge: result.maxAge };
    reply.setCookie(SESSION_COOKIE, result.token, options).setCookie(CSRF_COOKIE, result.csrf, options);
    return reply.status(201).send(SessionResponseSchema.parse(result.body));
  }
}
