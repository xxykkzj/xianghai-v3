import { Body, Controller, Get, Inject, Param, Post, Req, Res } from '@nestjs/common';
import { RouteConfig } from '@nestjs/platform-fastify';
import type { FastifyRequest, FastifyReply } from 'fastify';
import { IdSchema, ImportCommitSchema, UploadFileSchema } from '@hms/contracts';
import { createInventoryWorkbookTemplate } from '@hms/domain/server';
import { RUNTIME, type Runtime } from './runtime.js';
import { Access } from './policy.js';
import { INVENTORY_FACTS, type InventoryFactsSource } from './inventory-facts.js';
import { inventoryWrite } from './inventory-common.js';
import { parseInput } from './inventory-controller.js';
import { commitImport, previewImport } from './inventory-imports.js';
@Controller('api')
export class InventoryImportController {
  constructor(@Inject(RUNTIME) private readonly runtime: Runtime, @Inject(INVENTORY_FACTS) private readonly facts: InventoryFactsSource) {}
  @Get('inventory/imports/template') @Access('inventory.manage')
  async template(@Res() reply: FastifyReply) { return reply.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').header('content-disposition', 'attachment; filename="inventory-template.xlsx"').send(Buffer.from(await createInventoryWorkbookTemplate())); }
  @Post('inventory/imports/preview') @Access('inventory.manage', true) @RouteConfig({ inventoryUpload: true })
  async preview(@Body() body: unknown, @Req() request: FastifyRequest, @Res() reply: FastifyReply) {
    const input = parseInput(UploadFileSchema, body); const result = await inventoryWrite(this.runtime, request, 'inventory.manage', 'inventory.import.preview', input, (db, actor) => previewImport(db, actor, input));
    return reply.status(result.status).send(result.body);
  }
  @Post('inventory/imports/:batchId/commit') @Access('inventory.manage', true)
  async commit(@Param('batchId') batchId: string, @Body() body: unknown, @Req() request: FastifyRequest, @Res() reply: FastifyReply) {
    parseInput(IdSchema, batchId); const input = parseInput(ImportCommitSchema, body);
    const result = await inventoryWrite(this.runtime, request, 'inventory.manage', `inventory.import.committed:${batchId}`, input, (db, actor) => commitImport(db, this.facts, actor, batchId, input.contentHash, request.id));
    return reply.status(result.status).send(result.body);
  }
}
