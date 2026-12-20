import { applyDeviceCommandResult } from './device-command-business.js';
import { setTimeout as delay } from 'node:timers/promises';
import { claimCommandOnce, recordDeviceCommandResult } from './device-command-broker.js';
import { deviceReceipt } from './device-receipts.js';
import { Body, Controller, Get, HttpCode, Inject, Param, Post, Put, Req, Res } from '@nestjs/common';
import type { FastifyRequest, FastifyReply } from 'fastify';
import { CreateDeskSchema, UpdateDeskSchema, CreateDevicePairingSchema, RevokeDeviceSchema, RevokeDevicePairingSchema, PairDeviceSchema, DeviceHeartbeatSchema, IdSchema, PairDeviceResponseSchema, DeviceResponseSchema, DesksResponseSchema, DevicesResponseSchema, DevicePairingsResponseSchema, DeviceClaimSchema, DeviceClaimResponseSchema, DeviceCommandResultSchema, DeviceCommandAcceptedSchema } from '@hms/contracts';
import { RUNTIME, type Runtime } from './runtime.js';
import { Access, BridgeEndpoint, BridgePairEndpoint } from './policy.js';
import { parseInput } from './inventory-controller.js';
import { ApiFailure } from './errors.js';
import { createDesk, updateDesk, readDesks, readDevices, readDevicePairings, createDevicePairing, revokeDevice, revokeDevicePairing, pairDevice, heartbeatDevice, deviceAdminWrite } from './device-control.js';
const uuid = (value: string) => parseInput(IdSchema, value);
function operationKey(request: FastifyRequest): string {
  const key = request.headers['idempotency-key'];
  if (typeof key !== 'string') throw new ApiFailure(400, 'IDEMPOTENCY_REQUIRED');
  return key;
}
@Controller('api')
export class DeviceController {
  constructor(@Inject(RUNTIME) private readonly runtime: Runtime) {}
  @Get('devices/operations/:key') @Access('devices.manage')
  receipt(@Param('key') key: string, @Req() request: FastifyRequest) { return deviceReceipt(this.runtime, request, uuid(key)); }
  @Get('desks') @Access('devices.read')
  async desks(@Req() request: FastifyRequest) {
    if (!request.actor) throw new ApiFailure(401, 'AUTH_REQUIRED');
    return DesksResponseSchema.parse(await readDesks(this.runtime.db, request.actor));
  }
  @Post('desks') @Access('devices.manage', true)
  async create(@Body() body: unknown, @Req() request: FastifyRequest, @Res() reply: FastifyReply) {
    const input = parseInput(CreateDeskSchema, body);
    const result = await deviceAdminWrite(this.runtime, request, 'device.desk.created', input, (db, actor) => createDesk(db, actor, input), input.staffIds);
    return reply.status(result.status).send(result.body);
  }
  @Put('desks/:id') @Access('devices.manage', true)
  async update(@Param('id') id: string, @Body() body: unknown, @Req() request: FastifyRequest, @Res() reply: FastifyReply) {
    uuid(id); const input = parseInput(UpdateDeskSchema, body);
    const result = await deviceAdminWrite(this.runtime, request, `device.desk.updated:${id}`, input, (db, actor) => updateDesk(db, id, actor, input), input.staffIds);
    return reply.status(result.status).send(result.body);
  }
  @Get('devices') @Access('devices.read')
  async devices(@Req() request: FastifyRequest) {
    if (!request.actor) throw new ApiFailure(401, 'AUTH_REQUIRED');
    return DevicesResponseSchema.parse(await readDevices(this.runtime.db, request.actor));
  }
  @Post('devices/:id/revoke') @Access('devices.manage', true)
  async revoke(@Param('id') id: string, @Body() body: unknown, @Req() request: FastifyRequest, @Res() reply: FastifyReply) {
    uuid(id); const input = parseInput(RevokeDeviceSchema, body);
    const result = await deviceAdminWrite(this.runtime, request, `device.revoked:${id}`, input, (db, actor) => revokeDevice(db, id, actor, input));
    return reply.status(result.status).send(result.body);
  }
  @Get('device-pairings') @Access('devices.manage')
  async pairings(@Req() request: FastifyRequest) {
    if (!request.actor) throw new ApiFailure(401, 'AUTH_REQUIRED');
    return DevicePairingsResponseSchema.parse(await readDevicePairings(this.runtime.db, request.actor));
  }
  @Post('device-pairings') @Access('devices.manage', true)
  async createPairing(@Body() body: unknown, @Req() request: FastifyRequest, @Res() reply: FastifyReply) {
    const input = parseInput(CreateDevicePairingSchema, body);
    const result = await createDevicePairing(this.runtime, request, input);
    return reply.status(result.status).send(result.body);
  }
  @Post('device-pairings/:id/revoke') @Access('devices.manage', true)
  async revokePairing(@Param('id') id: string, @Body() body: unknown, @Req() request: FastifyRequest, @Res() reply: FastifyReply) {
    uuid(id); const input = parseInput(RevokeDevicePairingSchema, body);
    const result = await deviceAdminWrite(this.runtime, request, `device.pairing.revoked:${id}`, input, (db, actor) => revokeDevicePairing(db, id, actor, input));
    return reply.status(result.status).send(result.body);
  }
}
@Controller('api/bridge')
export class BridgeController {
  constructor(@Inject(RUNTIME) private readonly runtime: Runtime) {}
  @Post('pair') @HttpCode(200) @BridgePairEndpoint()
  async pair(@Body() body: unknown, @Req() request: FastifyRequest) {
    const input = parseInput(PairDeviceSchema, body);
    const result = await this.runtime.db.transaction().execute(db => pairDevice(db, input, operationKey(request)));
    return PairDeviceResponseSchema.parse(result);
  }
  @Post('commands/claim') @HttpCode(200) @BridgeEndpoint()
  async claim(@Body() body: unknown, @Req() request: FastifyRequest) {
    parseInput(DeviceClaimSchema, body); const key = operationKey(request), until = Date.now() + 20000;
    for (;;) {
      const finished = Date.now() >= until || request.raw.aborted;
      const result = await claimCommandOnce(this.runtime.db, request.headers.authorization, key, finished);
      if (result.command || finished) return DeviceClaimResponseSchema.parse(result);
      await delay(Math.min(1000, Math.max(0, until - Date.now())));
    }
  }
  @Post('commands/:id/result') @HttpCode(200) @BridgeEndpoint()
  async result(@Param('id') id: string, @Body() body: unknown, @Req() request: FastifyRequest) {
    const result = await recordDeviceCommandResult(this.runtime.db, request.headers.authorization, uuid(id), operationKey(request), parseInput(DeviceCommandResultSchema, body));
    // Physical facts have committed before attempting a recoverable business binding.
    await applyDeviceCommandResult(this.runtime.db, uuid(id));
    return DeviceCommandAcceptedSchema.parse(result);
  }
  @Post('heartbeat') @HttpCode(200) @BridgeEndpoint()
  async heartbeat(@Body() body: unknown, @Req() request: FastifyRequest) {
    const input = parseInput(DeviceHeartbeatSchema, body);
    const result = await this.runtime.db.transaction().execute(db => heartbeatDevice(db, request.headers.authorization, operationKey(request), input));
    return DeviceResponseSchema.parse(result);
  }
}
