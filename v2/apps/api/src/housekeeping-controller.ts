import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query, Req, Res } from '@nestjs/common';
import type { FastifyRequest, FastifyReply } from 'fastify';
import { z } from 'zod';
import { IdSchema, TaskQuerySchema, TaskCreateSchema, TaskVersionSchema, TaskCompleteSchema, TaskAssignSchema, TaskCancelSchema } from '@hms/contracts';
import { RUNTIME, type Runtime } from './runtime.js';
import { Access, MiniAccess } from './policy.js';
import { ApiFailure } from './errors.js';
import { INVENTORY_FACTS, type InventoryFactsSource } from './inventory-facts.js';
import { initialTaskActor } from './task-authorization.js';
import { taskOptions, taskPage, taskResponse } from './housekeeping-read.js';
import { writeTask, taskReceipt, abandonTaskOperation } from './housekeeping-write.js';
function parse<T>(schema: z.ZodType<T>, input: unknown): T { const value = schema.safeParse(input); if (!value.success) throw new ApiFailure(400, 'VALIDATION_ERROR'); return value.data; }
const uuid = (id: string) => parse(IdSchema, id);
@Controller('api/tasks')
export class HousekeepingController {
  constructor(@Inject(RUNTIME) private readonly runtime: Runtime, @Inject(INVENTORY_FACTS) private readonly facts: InventoryFactsSource) {}
  @Get() @Access('tasks.read')
  list(@Query() query: unknown, @Req() request: FastifyRequest) { const input = parse(TaskQuerySchema, query); return this.runtime.db.transaction().setIsolationLevel('repeatable read').execute(db => taskPage(db, initialTaskActor(request), input)); }
  @Get('options') @Access('tasks.read')
  options(@Req() request: FastifyRequest) { return taskOptions(this.runtime.db, initialTaskActor(request)); }
  @Get('operations/:key') @Access('tasks.manage')
  createReceipt(@Param('key') key: string, @Req() request: FastifyRequest) { return taskReceipt(this.runtime, request, uuid(key)); }
  @Post() @Access('tasks.manage', true)
  async create(@Body() body: unknown, @Req() request: FastifyRequest, @Res() reply: FastifyReply) { const result = await writeTask(this.runtime, this.facts, request, 'create', parse(TaskCreateSchema, body)); return reply.status(result.status).send(result.body); }
  @Get(':id/operations/:key') @Access('tasks.read')
  receipt(@Param('id') id: string, @Param('key') key: string, @Req() request: FastifyRequest) { return taskReceipt(this.runtime, request, uuid(key), uuid(id)); }
  @Get(':id') @Access('tasks.read')
  read(@Param('id') id: string, @Req() request: FastifyRequest) { uuid(id); return this.runtime.db.transaction().setIsolationLevel('repeatable read').execute(db => taskResponse(db, this.facts, id, initialTaskActor(request))); }
  @Post(':id/claim') @Access('tasks.claim', true)
  async claim(@Param('id') id: string, @Body() body: unknown, @Req() request: FastifyRequest, @Res() reply: FastifyReply) { uuid(id); const result = await writeTask(this.runtime, this.facts, request, 'claim', parse(TaskVersionSchema, body), id); return reply.status(result.status).send(result.body); }
  @Post(':id/start') @Access('tasks.start', true)
  async start(@Param('id') id: string, @Body() body: unknown, @Req() request: FastifyRequest, @Res() reply: FastifyReply) { uuid(id); const result = await writeTask(this.runtime, this.facts, request, 'start', parse(TaskVersionSchema, body), id); return reply.status(result.status).send(result.body); }
  @Post(':id/complete') @Access('tasks.read', true)
  async complete(@Param('id') id: string, @Body() body: unknown, @Req() request: FastifyRequest, @Res() reply: FastifyReply) { uuid(id); const result = await writeTask(this.runtime, this.facts, request, 'complete', parse(TaskCompleteSchema, body), id); return reply.status(result.status).send(result.body); }
  @Post(':id/assign') @Access('tasks.manage', true)
  async assign(@Param('id') id: string, @Body() body: unknown, @Req() request: FastifyRequest, @Res() reply: FastifyReply) { uuid(id); const result = await writeTask(this.runtime, this.facts, request, 'assign', parse(TaskAssignSchema, body), id); return reply.status(result.status).send(result.body); }
  @Post(':id/cancel') @Access('tasks.manage', true)
  async cancel(@Param('id') id: string, @Body() body: unknown, @Req() request: FastifyRequest, @Res() reply: FastifyReply) { uuid(id); const result = await writeTask(this.runtime, this.facts, request, 'cancel', parse(TaskCancelSchema, body), id); return reply.status(result.status).send(result.body); }
}
@Controller('api/mini/tasks')
export class MiniHousekeepingController {
  constructor(@Inject(RUNTIME) private readonly runtime: Runtime, @Inject(INVENTORY_FACTS) private readonly facts: InventoryFactsSource) {}
  @Get() @MiniAccess('tasks.read')
  list(@Query() query: unknown, @Req() request: FastifyRequest) { const input = parse(TaskQuerySchema, query); return this.runtime.db.transaction().setIsolationLevel('repeatable read').execute(db => taskPage(db, initialTaskActor(request), input)); }
  @Get('options') @MiniAccess('tasks.read')
  options(@Req() request: FastifyRequest) { return taskOptions(this.runtime.db, initialTaskActor(request)); }
  @Get(':id/operations/:key') @MiniAccess('tasks.read')
  receipt(@Param('id') id: string, @Param('key') key: string, @Req() request: FastifyRequest) { return taskReceipt(this.runtime, request, uuid(key), uuid(id)); }
  @Post(':id/operations/:key/abandon') @HttpCode(200) @MiniAccess('tasks.read', true)
  abandon(@Param('id') id: string, @Param('key') key: string, @Req() request: FastifyRequest) { return abandonTaskOperation(this.runtime, request, uuid(key), uuid(id)); }
  @Get(':id') @MiniAccess('tasks.read')
  read(@Param('id') id: string, @Req() request: FastifyRequest) { uuid(id); return this.runtime.db.transaction().setIsolationLevel('repeatable read').execute(db => taskResponse(db, this.facts, id, initialTaskActor(request))); }
  @Post(':id/claim') @MiniAccess('tasks.claim', true)
  async claim(@Param('id') id: string, @Body() body: unknown, @Req() request: FastifyRequest, @Res() reply: FastifyReply) { uuid(id); const result = await writeTask(this.runtime, this.facts, request, 'claim', parse(TaskVersionSchema, body), id); return reply.status(result.status).send(result.body); }
  @Post(':id/start') @MiniAccess('tasks.start', true)
  async start(@Param('id') id: string, @Body() body: unknown, @Req() request: FastifyRequest, @Res() reply: FastifyReply) { uuid(id); const result = await writeTask(this.runtime, this.facts, request, 'start', parse(TaskVersionSchema, body), id); return reply.status(result.status).send(result.body); }
  @Post(':id/complete') @MiniAccess('tasks.read', true)
  async complete(@Param('id') id: string, @Body() body: unknown, @Req() request: FastifyRequest, @Res() reply: FastifyReply) { uuid(id); const result = await writeTask(this.runtime, this.facts, request, 'complete', parse(TaskCompleteSchema, body), id); return reply.status(result.status).send(result.body); }
}
