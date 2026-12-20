import { AccountController } from './account-controller.js';
import { UatPasswordController } from './uat-password-controller.js';
import { PeopleController } from './people-controller.js';
import { BlacklistController } from './blacklist-controller.js';
import { RoomCheckoutController } from './room-checkout-controller.js';
import { DeviceCommandController } from './device-command-controller.js';
import { BridgeController, DeviceController } from './device-controller.js';
import { ReportController } from './report-controller.js';
import { backfillApprovalTotals } from './approval-backfills.js';
import { ApprovalController } from './approval-controller.js';
import { NotificationController } from './notification-controller.js';
import { DingTalkController } from './dingtalk-controller.js';
import { HousekeepingController, MiniHousekeepingController } from './housekeeping-controller.js';
import { WechatController, MiniIdentityController } from './wechat-controller.js';
import { TeamController } from './team-controller.js';
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { Module, type Provider, type Type } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import { RUNTIME, createRuntime, type RuntimeOptions } from './runtime.js';
import { InventoryImportController } from './inventory-import-controller.js';
import { StayController } from './stay-controller.js';
import { LedgerController } from './ledger-controller.js';
import { ReservationController } from './reservation-controller.js';
import { InventoryController } from './inventory-controller.js';
import { INVENTORY_FACTS, type InventoryFactsSource } from './inventory-facts.js';
import { reservationInventoryFacts } from './reservation-inventory-facts.js';
import { FoundationController } from './controllers.js';
import { AccessGuard } from './guard.js';
import { ApiErrorFilter } from './error-filter.js';
import { assertControllerPolicies } from './policy.js';
import { LedgerImportController } from './ledger-import-controller.js';
export const productionControllers = [AccountController,UatPasswordController, PeopleController,BlacklistController,RoomCheckoutController, DeviceCommandController, DeviceController, BridgeController, ReportController, ApprovalController, NotificationController, DingTalkController, HousekeepingController, MiniHousekeepingController, WechatController, MiniIdentityController, TeamController, FoundationController, InventoryController, InventoryImportController, LedgerController, LedgerImportController, ReservationController, StayController];
export interface ApplicationOptions extends RuntimeOptions { inventoryFacts?: InventoryFactsSource; controllers?: Type<unknown>[]; providers?: Provider[] }
export async function createApplication(options: ApplicationOptions) {
  const controllers = [...productionControllers, ...(options.controllers ?? [])];
  assertControllerPolicies(controllers);
  const runtime = await createRuntime(options);
  @Module({ controllers, providers: [{ provide: INVENTORY_FACTS, useValue: options.inventoryFacts ?? reservationInventoryFacts }, { provide: RUNTIME, useValue: runtime }, ...(options.providers ?? [])] })
  class ApplicationModule {}
  let app: NestFastifyApplication | undefined;
  try {
    if (runtime.approvals) await backfillApprovalTotals(runtime);
    app = await NestFactory.create<NestFastifyApplication>(ApplicationModule, new FastifyAdapter({ logger: false, bodyLimit: 3 * 1024 * 1024, genReqId: () => randomUUID(), requestIdHeader: false, trustProxy: false }), { logger: false, abortOnError: false });
    app.getHttpAdapter().getInstance().addHook('onRoute', (route) => {
      route.bodyLimit = route.config && (('inventoryUpload' in route.config && route.config.inventoryUpload === true) || ('reservationBatch' in route.config && route.config.reservationBatch === true)) ? 3 * 1024 * 1024 : 64 * 1024;
    });
    await app.register(cookie);
    await app.register(helmet, { contentSecurityPolicy: false });
    app.getHttpAdapter().getInstance().addHook('onRequest', async (request, reply) => {
      reply.header('cache-control', 'no-store').header('x-request-id', request.id);
    });
    app.getHttpAdapter().getInstance().addHook('onResponse', async (request, reply) => {
      runtime.log({ level: 'info', requestId: request.id, method: request.method, route: request.routeOptions.url ?? 'unmatched', status: reply.statusCode });
    });
    app.useGlobalGuards(new AccessGuard(runtime));
    app.useGlobalFilters(new ApiErrorFilter(runtime));
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    const application = app;
    return { app: application, runtime, close: async () => { try { await application.close(); } finally { await runtime.close(); } } };
  } catch (error) { await app?.close(); await runtime.close(); throw error; }
}
