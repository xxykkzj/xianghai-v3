import { Body, Controller, Inject, Param, Post, Req, Res } from '@nestjs/common';
import { RouteConfig } from '@nestjs/platform-fastify';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { IdSchema, LedgerImportCommitSchema, UploadFileSchema } from '@hms/contracts';
import { parseInput } from './inventory-controller.js';
import { createLedgerPreview, readLedgerPreview, commitLedgerImport } from './ledger-import.js';
import { Access } from './policy.js';
import { reservationWrite } from './reservation-common.js';
import { RUNTIME, type Runtime } from './runtime.js';

@Controller('api/card-batches/imports')
export class LedgerImportController {
  constructor(@Inject(RUNTIME) private readonly runtime: Runtime) {}

  @Post('preview') @Access('inventory.manage', true) @RouteConfig({ inventoryUpload: true })
  async preview(@Body() body: unknown, @Req() request: FastifyRequest, @Res() reply: FastifyReply) {
    const input = parseInput(UploadFileSchema, body);
    const result = await reservationWrite(this.runtime, request, 'reservation.ledger.import.preview', input,
      (db, actor) => createLedgerPreview(db, this.runtime, actor, input), 'inventory.manage');
    if (result.status !== 200) return reply.status(result.status).send(result.body);
    const { previewId } = result.body as { previewId: string };
    const { preview } = await readLedgerPreview(this.runtime.db, this.runtime, request.actor!.id, previewId);
    return reply.status(200).send(preview);
  }

  @Post(':id/commit') @Access('inventory.manage', true) @RouteConfig({ inventoryUpload: true })
  async commit(@Param('id') rawId: string, @Body() body: unknown, @Req() request: FastifyRequest, @Res() reply: FastifyReply) {
    const id = parseInput(IdSchema, rawId).toLowerCase();
    const input = parseInput(LedgerImportCommitSchema, body);
    const result = await reservationWrite(this.runtime, request, `reservation.ledger.import.committed:${id}`, input,
      (db, actor) => commitLedgerImport(db, this.runtime, actor, id, input, request.id), 'inventory.manage');
    return reply.status(result.status).send(result.body);
  }
}
