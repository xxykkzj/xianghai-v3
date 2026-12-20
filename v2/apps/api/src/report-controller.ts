import { Body, Controller, Get, Inject, Param, Post, Query, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { BusinessDateSchema, IdSchema, ReportQuerySchema, ReportRangeQuerySchema, ReportExportInputSchema } from '@hms/contracts';
import { RUNTIME, type Runtime } from './runtime.js';
import { Access } from './policy.js';
import { ApiFailure } from './errors.js';
import { INVENTORY_FACTS, type InventoryFactsSource } from './inventory-facts.js';
import { dashboardReport, reportToday, usageReport } from './report-query.js';
import { createReportExport, downloadReportExport, reportReceipt } from './report-export.js';
function parse<T>(schema: z.ZodType<T>, value: unknown): T { const result = schema.safeParse(value); if (!result.success) throw new ApiFailure(400, 'VALIDATION_ERROR'); return result.data; }
const uuid = (value: string) => parse(IdSchema, value);
function rejectExcessiveRange(value: unknown): void {
  if (typeof value !== 'object' || value === null || !('from' in value) || !('to' in value)) return;
  const from = BusinessDateSchema.safeParse(value.from), to = BusinessDateSchema.safeParse(value.to);
  if (from.success && to.success && (Date.parse(`${to.data}T00:00:00Z`) - Date.parse(`${from.data}T00:00:00Z`)) / 86400000 > 366) throw new ApiFailure(413, 'REPORT_TOO_LARGE');
}
const dashboardInput = ReportQuerySchema.extend({ date: ReportQuerySchema.shape.date.optional() });
@Controller('api/reports')
export class ReportController {
  constructor(@Inject(RUNTIME) private readonly runtime: Runtime, @Inject(INVENTORY_FACTS) private readonly facts: InventoryFactsSource) {}
  @Get('dashboard') @Access('reports.read')
  async dashboard(@Query() query: unknown) {
    const input = parse(dashboardInput, query);
    return this.runtime.db.transaction().setIsolationLevel('repeatable read').execute(async db => dashboardReport(db, this.facts, { ...input, date: input.date ?? await reportToday(db) }));
  }
  @Get('usage') @Access('reports.read')
  usage(@Query() query: unknown) { rejectExcessiveRange(query); const input = parse(ReportRangeQuerySchema, query); return this.runtime.db.transaction().setIsolationLevel('repeatable read').execute(db => usageReport(db, this.facts, input)); }
  @Get('operations/:key') @Access('reports.export')
  receipt(@Param('key') key: string, @Req() request: FastifyRequest) { return reportReceipt(this.runtime, request, uuid(key)); }
  @Post('exports') @Access('reports.export', true)
  async create(@Body() body: unknown, @Req() request: FastifyRequest, @Res() reply: FastifyReply) { if (typeof body === 'object' && body !== null && 'kind' in body && body.kind === 'USAGE' && 'query' in body) rejectExcessiveRange(body.query); const result = await createReportExport(this.runtime, this.facts, request, parse(ReportExportInputSchema, body)); return reply.status(result.status).send(result.body); }
  @Get('exports/:key/file') @Access('reports.export')
  async download(@Param('key') key: string, @Req() request: FastifyRequest, @Res() reply: FastifyReply) {
    const file = await downloadReportExport(this.runtime, request, uuid(key));
    return reply.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').header('content-disposition', `attachment; filename="${file.filename}"`).send(file.buffer);
  }
}
