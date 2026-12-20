import { safeReservationPersonalView } from './reservation-personal-view.js';
import { Body, Controller, Get, Inject, Param, Post, Put, Query, Req, Res } from '@nestjs/common';
import { RouteConfig } from '@nestjs/platform-fastify';
import type { FastifyRequest, FastifyReply } from 'fastify';
import { IdSchema, SaveReservationDraftSchema, CreateReservationSchema, UpdateReservationSchema, CreateReservationDraftFromReservationSchema,
  AllocationPreviewSchema, AllocationCommitSchema, AllocationRecommendationSchema, CancelReservationSchema, RestoreReservationSchema,
  MarkStayUnusedSchema, AcknowledgeWarningsSchema, BlacklistClearanceSchema, WalkInSchema } from '@hms/contracts';
import { RUNTIME, type Runtime } from './runtime.js';
import { Access } from './policy.js';
import { parseInput } from './inventory-controller.js';
import { asJson } from './inventory-common.js';
import { reservationWrite, operationReceipt, type ReservationTransaction, type ReservationChange } from './reservation-common.js';
import { ownDraft, saveDraft } from './reservation-drafts.js';
import { createReservation, editReservationDraft, updateReservation } from './reservation-orders.js';
import { reservationList, reservationView } from './reservation-read.js';
import { allocationPreview, allocationRecommendation, commitAllocation } from './reservation-allocation.js';
import { lockReservation } from './reservation-locks.js';
import { cancelReservation, restoreReservation, acknowledgeWarnings, clearBlacklist } from './reservation-lifecycle.js';
import { markUnusedStay } from './stay-operations.js';
import { walkIn } from './reservation-walk-in.js';
const uuid = (value: string) => parseInput(IdSchema, value);
@Controller('api')
export class ReservationController {
  constructor(@Inject(RUNTIME) private readonly runtime: Runtime) {}
  private async write(request: FastifyRequest, reply: FastifyReply, operation: string, input: unknown, perform: (db: ReservationTransaction, actor: string) => Promise<ReservationChange>) {
    const result = await reservationWrite(this.runtime, request, operation, input, perform, 'reservations.manage');
    return reply.status(result.status).send(result.body);
  }
  @Get('reservations') @Access('reservations.read')
  list(@Query('after') after?: string) { return this.runtime.db.transaction().setIsolationLevel('repeatable read').execute(async db=>safeReservationPersonalView(db,this.runtime,asJson(await reservationList(db,after===undefined?undefined:uuid(after))))); }
  @Get('reservations/:id') @Access('reservations.read')
  read(@Param('id') id: string) { return this.runtime.db.transaction().setIsolationLevel('repeatable read').execute(async (db) => safeReservationPersonalView(db,this.runtime,asJson(await reservationView(db,uuid(id))))); }
  @Get('reservation-drafts/:id') @Access('reservations.manage')
  draft(@Param('id') id: string, @Req() request: FastifyRequest) { return ownDraft(this.runtime.db, this.runtime, uuid(id), request.actor!.id); }
  @Get('reservation-operations/:operationId') @Access('reservations.manage')
  receipt(@Param('operationId') id: string, @Req() request: FastifyRequest) { return operationReceipt(this.runtime, request, uuid(id)); }
  @Put('reservation-drafts/:id') @Access('reservations.manage', true) @RouteConfig({ reservationBatch: true })
  save(@Param('id') id: string, @Body() body: unknown, @Req() request: FastifyRequest, @Res() reply: FastifyReply) { uuid(id); const input = parseInput(SaveReservationDraftSchema, body); return this.write(request, reply, `reservation.draft.saved:${id}`, input, (db, actor) => saveDraft(db, this.runtime, id, actor, input)); }
  @Post('reservations') @Access('reservations.manage', true)
  create(@Body() body: unknown, @Req() request: FastifyRequest, @Res() reply: FastifyReply) { const input = parseInput(CreateReservationSchema, body); return this.write(request, reply, 'reservation.created', input, (db, actor) => createReservation(db, this.runtime, actor, input)); }
  @Post('reservations/:id/draft') @Access('reservations.manage', true)
  editDraft(@Param('id') id: string, @Body() body: unknown, @Req() request: FastifyRequest, @Res() reply: FastifyReply) { uuid(id); const input = parseInput(CreateReservationDraftFromReservationSchema, body); return this.write(request, reply, `reservation.draft.created:${id}`, input, (db, actor) => editReservationDraft(db, this.runtime, id, actor, input)); }
  @Put('reservations/:id') @Access('reservations.manage', true)
  update(@Param('id') id: string, @Body() body: unknown, @Req() request: FastifyRequest, @Res() reply: FastifyReply) { uuid(id); const input = parseInput(UpdateReservationSchema, body); return this.write(request, reply, `reservation.updated:${id}`, input, (db, actor) => updateReservation(db, this.runtime, id, actor, input)); }
  @Post('reservations/:id/allocation/preview') @Access('reservations.manage', true) @RouteConfig({ reservationBatch: true })
  preview(@Param('id') id: string, @Body() body: unknown, @Req() request: FastifyRequest, @Res() reply: FastifyReply) { uuid(id); const input = parseInput(AllocationPreviewSchema, body); return this.write(request, reply, `reservation.allocation.preview:${id}`, input, async (db) => { await lockReservation(db, id, input.expectedVersion, input.placements.map((p) => p.roomId)); const result = await allocationPreview(db, id, input.placements); return { status: 200, body: asJson(result), entityType: 'reservation', entityId: id, audit: { allowed: result.allowed, placements: input.placements.length }, notify: false }; }); }
  @Post('reservations/:id/allocation/recommend') @Access('reservations.manage', true) @RouteConfig({ reservationBatch: true })
  recommend(@Param('id') id: string, @Body() body: unknown, @Req() request: FastifyRequest, @Res() reply: FastifyReply) { uuid(id); const input = parseInput(AllocationRecommendationSchema, body); return this.write(request, reply, `reservation.allocation.recommend:${id}`, input, async (db) => { await lockReservation(db, id, input.expectedVersion); const result = await allocationRecommendation(db, id, input); return { status: 200, body: asJson(result), entityType: 'reservation', entityId: id, audit: { allowed: result.allowed, strategy: input.strategy }, notify: false }; }); }
  @Post('reservations/:id/allocation/commit') @Access('reservations.manage', true) @RouteConfig({ reservationBatch: true })
  allocate(@Param('id') id: string, @Body() body: unknown, @Req() request: FastifyRequest, @Res() reply: FastifyReply) { uuid(id); const input = parseInput(AllocationCommitSchema, body); return this.write(request, reply, `reservation.allocated:${id}`, input, (db, actor) => commitAllocation(db, id, input.expectedVersion, input.placements, actor, input.cardRiskConfirmation)); }
  @Post('reservations/:id/cancel') @Access('reservations.manage', true)
  cancel(@Param('id') id: string, @Body() body: unknown, @Req() request: FastifyRequest, @Res() reply: FastifyReply) { uuid(id); const input = parseInput(CancelReservationSchema, body); return this.write(request, reply, `reservation.cancelled:${id}`, input, (db, actor) => cancelReservation(db, this.runtime, id, actor, input)); }
  @Post('reservations/:id/restore') @Access('reservations.manage', true)
  restore(@Param('id') id: string, @Body() body: unknown, @Req() request: FastifyRequest, @Res() reply: FastifyReply) { uuid(id); const input = parseInput(RestoreReservationSchema, body); return this.write(request, reply, `reservation.restored:${id}`, input, (db, actor) => restoreReservation(db, id, actor, input)); }
  @Post('reservations/:id/stays/:stayId/unused') @Access('reservations.manage', true)
  unused(@Param('id') id: string, @Param('stayId') stayId: string, @Body() body: unknown, @Req() request: FastifyRequest, @Res() reply: FastifyReply) { uuid(id); uuid(stayId); const input = parseInput(MarkStayUnusedSchema, body); return this.write(request, reply, `reservation.stay.unused:${id}:${stayId}`, input, (db, actor) => markUnusedStay(db, id, stayId, actor, input)); }
  @Post('reservations/:id/acknowledge-warnings') @Access('reservations.manage', true) @RouteConfig({ reservationBatch: true })
  acknowledge(@Param('id') id: string, @Body() body: unknown, @Req() request: FastifyRequest, @Res() reply: FastifyReply) { uuid(id); const input = parseInput(AcknowledgeWarningsSchema, body); return this.write(request, reply, `reservation.warnings.acknowledged:${id}`, input, (db, actor) => acknowledgeWarnings(db, id, actor, input)); }
  @Post('reservations/:id/members/:memberId/blacklist-clearance') @Access('reservations.manage', true)
  clearance(@Param('id') id: string, @Param('memberId') memberId: string, @Body() body: unknown, @Req() request: FastifyRequest, @Res() reply: FastifyReply) { uuid(id); uuid(memberId); const input = parseInput(BlacklistClearanceSchema, body); return this.write(request, reply, `reservation.blacklist.cleared:${id}:${memberId}`, input, (db, actor) => clearBlacklist(db, this.runtime, id, memberId, actor, input)); }
  @Post('walk-ins') @Access('reservations.manage', true) @RouteConfig({ reservationBatch: true })
  walkIn(@Body() body: unknown, @Req() request: FastifyRequest, @Res() reply: FastifyReply) { const input = parseInput(WalkInSchema, body); return this.write(request, reply, 'reservation.walk_in', input, (db, actor) => walkIn(db, this.runtime, actor, input)); }
}
