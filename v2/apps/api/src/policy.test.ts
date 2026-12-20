import 'reflect-metadata';
import { Controller, Get, Post } from '@nestjs/common';
import { expect, it } from 'vitest';
import { Access, MiniPublicEndpoint, PublicEndpoint, assertControllerPolicies } from './policy.js';
it('IAM-02 INV-L: every route declares capability/public and every write declares mutation policy', () => {
  @Controller() class Missing { @Get() read() { return {}; } }
  @Controller() class MissingWrite { @Post() @Access('staff.manage') write() { return {}; } }
  @Controller() class Explicit { @Get() @PublicEndpoint() health() { return {}; } @Post() @Access('staff.manage', true) write() { return {}; } }
  expect(() => assertControllerPolicies([Missing])).toThrow('ROUTE_POLICY_MISSING');
  expect(() => assertControllerPolicies([MissingWrite])).toThrow('ROUTE_POLICY_MISSING');
  expect(() => assertControllerPolicies([Explicit])).not.toThrow();
});

it('IAM-02 IAM-05: OpenAPI routes and capability metadata match the actual production controller', async () => {
  const { openApiDocument } = await import('@hms/contracts/openapi');
  const { productionControllers } = await import('./application.js');
  const { METHOD_METADATA, PATH_METADATA } = await import('@nestjs/common/constants.js');
  const { RequestMethod } = await import('@nestjs/common');
  const { POLICY } = await import('./policy.js');
  const actual: string[] = [];
  for (const controller of productionControllers) {
  const prototype = controller.prototype as unknown as Record<string, unknown>;
  for (const name of Object.getOwnPropertyNames(prototype)) {
    const method = prototype[name];
    if (typeof method !== 'function') continue;
    const verb: number | undefined = Reflect.getMetadata(METHOD_METADATA, method);
    if (verb === undefined) continue;
    const path: string = Reflect.getMetadata(PATH_METADATA, method);
    const prefix: string = Reflect.getMetadata(PATH_METADATA, controller) ?? '';
    const url = `/${[prefix,path].filter(part => part && part !== '/').join('/').replace(/:([A-Za-z]+)/gu, '{$1}')}`;
    const verbName = RequestMethod[verb]?.toLowerCase();
    actual.push(`${verbName} ${url}`);
    const paths: Record<string, Record<string, unknown>> = openApiDocument.paths;
    const operation = paths[url]?.[verbName ?? ''] as Record<string, unknown> | undefined;
    expect(operation, verbName + ' ' + url).toBeDefined();
    const policy: { capability?: string; audience?: string; public?: true } = Reflect.getMetadata(POLICY, method);
    expect(operation?.['x-capability']).toBe(policy.capability);
    if (policy.audience === 'DEVICE' || policy.audience === 'DEVICE_PAIR') {
      expect(operation?.['x-audience']).toBe(policy.audience);
      expect(operation?.['security']).toEqual(policy.audience === 'DEVICE_PAIR' ? [] : [{ DeviceCredential: [] }]);
    } else if (policy.audience) {
      expect(operation?.['x-audience']).toBe('MINIPROGRAM');
      expect(operation?.['security']).toEqual(policy.audience === 'MINI_PUBLIC' ? [] : [{ MiniBearer: [] }]);
    } else if (policy.public) expect(operation?.['security']).toEqual([]);
  }
  }
  const documented = Object.entries(openApiDocument.paths).flatMap(([path, operations]) => Object.keys(operations).map((verb) => `${verb} ${path}`));
  expect(actual.sort()).toEqual(documented.sort());
});

it('IAM-03 HK-02: anonymous mini policy is restricted to the login exchange endpoint', () => {
  @Controller('api/mini') class UnsafeMini { @Post('tasks') @MiniPublicEndpoint() write() { return {}; } }
  expect(() => assertControllerPolicies([UnsafeMini])).toThrow('MINI_PUBLIC_RESTRICTED');
});
