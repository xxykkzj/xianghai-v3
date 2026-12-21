import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Query, Req, Res } from '@nestjs/common';
import type { FastifyRequest, FastifyReply } from 'fastify';
import { CardBatchQuerySchema, CreateCardBatchSchema, EditCardBatchRoomsSchema, IdSchema, ReturnCardsSchema } from '@hms/contracts';
import { RUNTIME, type Runtime } from './runtime.js';
import { Access } from './policy.js';
import { parseInput } from './inventory-controller.js';
import { reservationWrite } from './reservation-common.js';
import { listBatches } from './ledger-read.js';
import { createBatch, editBatchRooms, returnCards } from './ledger-write.js';

@Controller('api/card-batches')
export class LedgerController {
  constructor(@Inject(RUNTIME) private readonly runtime: Runtime) {}

  @Get() @Access('reservations.read')
  list(@Query() query: unknown) {
    const input = parseInput(CardBatchQuerySchema, query);
    return this.runtime.db.transaction().setIsolationLevel('repeatable read').execute(db => listBatches(db, input));
  }

  @Post('search') @HttpCode(200) @Access('reservations.read', true)
  search(@Body() body: unknown) {
    return this.list(body);
  }

  @Post() @Access('reservations.manage', true)
  async create(@Body() body: unknown, @Req() request: FastifyRequest, @Res() reply: FastifyReply) {
    const input = parseInput(CreateCardBatchSchema, body);
    const result = await reservationWrite(this.runtime, request, 'reservation.ledger.created', input,
      (db, actor) => createBatch(db, this.runtime, actor, input));
    return reply.status(result.status).send(result.body);
  }

  @Post(':id/returns') @Access('reservations.manage', true)
  async collect(@Param('id') raw: string, @Body() body: unknown, @Req() request: FastifyRequest, @Res() reply: FastifyReply) {
    const id = parseInput(IdSchema, raw).toLowerCase();
    const input = parseInput(ReturnCardsSchema, body);
    const result = await reservationWrite(this.runtime, request, 'reservation.ledger.returned:' + id, input,
      (db, actor) => returnCards(db, actor, id, input));
    return reply.status(result.status).send(result.body);
  }

  @Patch(':id/rooms') @Access('reservations.manage', true)
  async rooms(@Param('id') raw: string, @Body() body: unknown, @Req() request: FastifyRequest, @Res() reply: FastifyReply) {
    const id = parseInput(IdSchema, raw).toLowerCase();
    const input = parseInput(EditCardBatchRoomsSchema, body);
    const result = await reservationWrite(this.runtime, request, 'reservation.ledger.rooms:' + id, input,
      (db, actor) => editBatchRooms(db, this.runtime, actor, id, input));
    return reply.status(result.status).send(result.body);
  }
}
