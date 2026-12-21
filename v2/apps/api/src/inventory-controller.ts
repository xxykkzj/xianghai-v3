import { Body, Controller, Get, Inject, Param, Post, Put, Query, Req, Res } from '@nestjs/common';
import { RouteConfig } from '@nestjs/platform-fastify';
import type { FastifyRequest, FastifyReply } from 'fastify';
import { z } from 'zod';
import { ArchiveSchema, BusinessDateSchema, CancelClosureSchema, ClosureInputSchema, CreateBuildingSchema, CreateFloorSchema, CreateRoomSchema, CreateRoomTypeSchema, IdSchema,
  UpdateBedsSchema, UpdateBuildingSchema, UpdateFloorSchema, UpdateRoomSchema, UpdateRoomTypeSchema, UploadPlanSchema } from '@hms/contracts';
import { businessDateAt } from '@hms/domain';
import { RUNTIME, type Runtime } from './runtime.js';
import { Access } from './policy.js';
import { ApiFailure } from './errors.js';
import { inventoryWrite, asJson } from './inventory-common.js';
import { INVENTORY_FACTS, type InventoryFactsSource } from './inventory-facts.js';
import { archiveCatalog, saveBeds, saveBuilding, saveFloor, saveRoom, saveRoomType } from './inventory-catalog.js';
import { buildingDto, buildingFloors, floorRooms, roomDetail, roomOptions, typeDto } from './inventory-read.js';
import { roomCurrent } from './room-current.js';
import { cancelClosure, closurePreview, createClosure } from './inventory-closures.js';
import { saveFloorPlan } from './inventory-assets.js';
export function parseInput<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body); if (!parsed.success) throw new ApiFailure(400, 'VALIDATION_ERROR', { fields: parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })) }); return parsed.data;
}
const uuid = (id: string) => parseInput(IdSchema, id);
@Controller('api')
export class InventoryController {
  constructor(@Inject(RUNTIME) private readonly runtime: Runtime, @Inject(INVENTORY_FACTS) private readonly facts: InventoryFactsSource) {}
  @Get('buildings') @Access('rooms.summary.read')
  async buildings() {
    const rows = await this.runtime.db.selectFrom('building').selectAll()
      .select(eb => eb.selectFrom('floor as f').innerJoin('room as r', 'r.floor_id', 'f.id')
        .select('f.id').whereRef('f.building_id', '=', 'building.id')
        .where('f.archived_at', 'is', null).where('r.archived_at', 'is', null)
        .orderBy('f.sort_order').orderBy('f.name').limit(1).as('firstRoomFloorId'))
      .where('archived_at', 'is', null).orderBy('name').execute();
    return { buildings: rows.map(row => ({ ...buildingDto(row), firstRoomFloorId: row.firstRoomFloorId })) };
  }
  @Get('buildings/:id/floors') @Access('rooms.summary.read')
  async floors(@Param('id') id: string) { return { floors: await buildingFloors(this.runtime.db, uuid(id)) }; }
  @Get('room-types') @Access('rooms.summary.read')
  async types() { return { roomTypes: (await this.runtime.db.selectFrom('room_type').selectAll().where('archived_at', 'is', null).orderBy('name').execute()).map(typeDto) }; }
  @Get('floors/:id/rooms') @Access('rooms.summary.read')
  async rooms(@Param('id') id: string, @Query('date') date?: string) { return this.runtime.db.transaction().setIsolationLevel('repeatable read').execute((db) => floorRooms(db, this.facts, uuid(id), parseInput(BusinessDateSchema, date ?? businessDateAt(new Date())))); }
  @Get('room-options') @Access('rooms.summary.read')
  async options(@Query('date') date: string) {
    const day = parseInput(BusinessDateSchema, date);
    return this.runtime.db.transaction().setIsolationLevel('repeatable read').execute(db => roomOptions(db, this.facts, day));
  }
  @Get('rooms/:id') @Access('rooms.detail.read')
  async room(@Param('id') id: string, @Query('date') date?: string) {
    const today = businessDateAt(new Date());
    const day = parseInput(BusinessDateSchema, date ?? today);
    return this.runtime.db.transaction().setIsolationLevel('repeatable read').execute(async db => {
      const room = await roomDetail(db, this.facts, uuid(id), day);
      if (day !== today || room.archived || room.kind !== 'GUEST') return { room };
      return { room: { ...room, current: await roomCurrent(db, room.id) } };
    });
  }
  @Get('plan-assets/:id') @Access('rooms.summary.read')
  async asset(@Param('id') id: string, @Res() reply: FastifyReply) { const asset = await this.runtime.db.selectFrom('plan_asset').select(['data']).where('id', '=', uuid(id)).executeTakeFirst(); if (!asset) throw new ApiFailure(404, 'NOT_FOUND'); return reply.type('image/png').header('x-content-type-options', 'nosniff').header('content-disposition', 'inline; filename="floor-plan.png"').send(asset.data); }
  @Post('buildings') @Access('inventory.manage', true)
  async createBuilding(@Body() body: unknown, @Req() request: FastifyRequest, @Res() reply: FastifyReply) { const input = parseInput(CreateBuildingSchema, body); const result = await inventoryWrite(this.runtime, request, 'inventory.manage', 'inventory.building.created', input, (db) => saveBuilding(db, input)); return reply.status(result.status).send(result.body); }
  @Put('buildings/:id') @Access('inventory.manage', true)
  async updateBuilding(@Param('id') id: string, @Body() body: unknown, @Req() request: FastifyRequest, @Res() reply: FastifyReply) { uuid(id); const input = parseInput(UpdateBuildingSchema, body); const result = await inventoryWrite(this.runtime, request, 'inventory.manage', `inventory.building.updated:${id}`, input, (db) => saveBuilding(db, input, id)); return reply.status(result.status).send(result.body); }
  @Post('floors') @Access('inventory.manage', true)
  async createFloor(@Body() body: unknown, @Req() request: FastifyRequest, @Res() reply: FastifyReply) { const input = parseInput(CreateFloorSchema, body); const result = await inventoryWrite(this.runtime, request, 'inventory.manage', 'inventory.floor.created', input, (db) => saveFloor(db, input)); return reply.status(result.status).send(result.body); }
  @Put('floors/:id') @Access('inventory.manage', true)
  async updateFloor(@Param('id') id: string, @Body() body: unknown, @Req() request: FastifyRequest, @Res() reply: FastifyReply) { uuid(id); const input = parseInput(UpdateFloorSchema, body); const result = await inventoryWrite(this.runtime, request, 'inventory.manage', `inventory.floor.updated:${id}`, input, (db) => saveFloor(db, input, id)); return reply.status(result.status).send(result.body); }
  @Put('floors/:id/plan') @Access('inventory.manage', true) @RouteConfig({ inventoryUpload: true })
  async uploadPlan(@Param('id') id: string, @Body() body: unknown, @Req() request: FastifyRequest, @Res() reply: FastifyReply) { uuid(id); const input = parseInput(UploadPlanSchema, body); const result = await inventoryWrite(this.runtime, request, 'inventory.manage', `inventory.floor.plan:${id}`, input, (db, actor) => saveFloorPlan(db, id, input, actor)); return reply.status(result.status).send(result.body); }
  @Post('room-types') @Access('inventory.manage', true)
  async createType(@Body() body: unknown, @Req() request: FastifyRequest, @Res() reply: FastifyReply) { const input = parseInput(CreateRoomTypeSchema, body); const result = await inventoryWrite(this.runtime, request, 'inventory.manage', 'inventory.room_type.created', input, (db) => saveRoomType(db, this.facts, input)); return reply.status(result.status).send(result.body); }
  @Put('room-types/:id') @Access('inventory.manage', true)
  async updateType(@Param('id') id: string, @Body() body: unknown, @Req() request: FastifyRequest, @Res() reply: FastifyReply) { uuid(id); const input = parseInput(UpdateRoomTypeSchema, body); const result = await inventoryWrite(this.runtime, request, 'inventory.manage', `inventory.room_type.updated:${id}`, input, (db) => saveRoomType(db, this.facts, input, id)); return reply.status(result.status).send(result.body); }
  @Post('rooms') @Access('inventory.manage', true)
  async createRoom(@Body() body: unknown, @Req() request: FastifyRequest, @Res() reply: FastifyReply) { const input = parseInput(CreateRoomSchema, body); const result = await inventoryWrite(this.runtime, request, 'inventory.manage', 'inventory.room.created', input, (db) => saveRoom(db, this.facts, input, undefined, input.bedCount === undefined ? undefined : Array.from({ length: input.bedCount }, (_, i) => `${i + 1}号床`))); return reply.status(result.status).send(result.body); }
  @Put('rooms/:id') @Access('inventory.manage', true)
  async updateRoom(@Param('id') id: string, @Body() body: unknown, @Req() request: FastifyRequest, @Res() reply: FastifyReply) { uuid(id); const input = parseInput(UpdateRoomSchema, body); const result = await inventoryWrite(this.runtime, request, 'inventory.manage', `inventory.room.updated:${id}`, input, (db) => saveRoom(db, this.facts, input, id)); return reply.status(result.status).send(result.body); }
  @Put('rooms/:id/beds') @Access('inventory.manage', true)
  async beds(@Param('id') id: string, @Body() body: unknown, @Req() request: FastifyRequest, @Res() reply: FastifyReply) { uuid(id); const input = parseInput(UpdateBedsSchema, body); const result = await inventoryWrite(this.runtime, request, 'inventory.manage', `inventory.room.beds:${id}`, input, (db) => saveBeds(db, this.facts, id, input)); return reply.status(result.status).send(result.body); }
  @Post('rooms/:id/closures/preview') @Access('rooms.closure.manage', true)
  async previewClosure(@Param('id') id: string, @Body() body: unknown, @Req() request: FastifyRequest, @Res() reply: FastifyReply) { uuid(id); const input = parseInput(ClosureInputSchema, body); const result = await inventoryWrite(this.runtime, request, 'rooms.closure.manage', `inventory.closure.preview:${id}`, input, async (db) => { const preview = await closurePreview(db, this.facts, id, input); return { status: 200, body: asJson(preview), entityType: 'room', entityId: id, beforeAfter: { preview: true, allowed: preview.allowed }, notify: false }; }); return reply.status(result.status).send(result.body); }
  @Post('rooms/:id/closures') @Access('rooms.closure.manage', true)
  async closure(@Param('id') id: string, @Body() body: unknown, @Req() request: FastifyRequest, @Res() reply: FastifyReply) { uuid(id); const input = parseInput(ClosureInputSchema, body); const result = await inventoryWrite(this.runtime, request, 'rooms.closure.manage', `inventory.closure.created:${id}`, input, (db, actor) => createClosure(db, this.facts, id, input, actor)); return reply.status(result.status).send(result.body); }
  @Post('closures/:id/cancel') @Access('rooms.closure.manage', true)
  async cancel(@Param('id') id: string, @Body() body: unknown, @Req() request: FastifyRequest, @Res() reply: FastifyReply) { uuid(id); const input = parseInput(CancelClosureSchema, body); const result = await inventoryWrite(this.runtime, request, 'rooms.closure.manage', `inventory.closure.cancelled:${id}`, input, (db, actor) => cancelClosure(db, id, input, actor)); return reply.status(result.status).send(result.body); }
  private async archive(table: 'building' | 'floor' | 'room_type' | 'room', id: string, body: unknown, request: FastifyRequest, reply: FastifyReply) { uuid(id); const input = parseInput(ArchiveSchema, body); const result = await inventoryWrite(this.runtime, request, 'inventory.manage', `inventory.${table}.archived:${id}`, input, (db) => archiveCatalog(db, this.facts, table, id, input.expectedVersion)); return reply.status(result.status).send(result.body); }
  @Post('buildings/:id/archive') @Access('inventory.manage', true)
  archiveBuilding(@Param('id') id: string, @Body() body: unknown, @Req() request: FastifyRequest, @Res() reply: FastifyReply) { return this.archive('building', id, body, request, reply); }
  @Post('floors/:id/archive') @Access('inventory.manage', true)
  archiveFloor(@Param('id') id: string, @Body() body: unknown, @Req() request: FastifyRequest, @Res() reply: FastifyReply) { return this.archive('floor', id, body, request, reply); }
  @Post('room-types/:id/archive') @Access('inventory.manage', true)
  archiveType(@Param('id') id: string, @Body() body: unknown, @Req() request: FastifyRequest, @Res() reply: FastifyReply) { return this.archive('room_type', id, body, request, reply); }
  @Post('rooms/:id/archive') @Access('inventory.manage', true)
  archiveRoom(@Param('id') id: string, @Body() body: unknown, @Req() request: FastifyRequest, @Res() reply: FastifyReply) { return this.archive('room', id, body, request, reply); }
}
