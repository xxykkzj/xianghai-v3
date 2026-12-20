import 'reflect-metadata';
import { Controller, Get, Post } from '@nestjs/common';
import { expect, it } from 'vitest';
import { capabilitiesForRoles, miniCapabilitiesForRoles } from '@hms/contracts';
import { BridgeEndpoint, BridgePairEndpoint, assertControllerPolicies } from './policy.js';

it('DEV-02 DEV-05 IAM-02: bridge credentials only authorize the bounded outbound protocol routes', () => {
  @Controller('api/bridge') class Bridge {
    @Post('pair') @BridgePairEndpoint() pair() { return {}; }
    @Post('heartbeat') @BridgeEndpoint() heartbeat() { return {}; }
    @Post('commands/claim') @BridgeEndpoint() claim() { return {}; }
    @Post('commands/:id/result') @BridgeEndpoint() result() { return {}; }
  }
  expect(() => assertControllerPolicies([Bridge])).not.toThrow();
  @Controller('api') class WrongAudience { @Post('staff') @BridgeEndpoint() staff() { return {}; } }
  @Controller('api/bridge') class WrongRoute { @Post('desks') @BridgeEndpoint() desks() { return {}; } }
  @Controller('api/bridge') class PairWrongRoute { @Post('heartbeat') @BridgePairEndpoint() heartbeat() { return {}; } }
  @Controller('api/bridge') class WrongMethod { @Get('heartbeat') @BridgeEndpoint() heartbeat() { return {}; } }
  expect(() => assertControllerPolicies([WrongAudience])).toThrow('BRIDGE_POLICY_RESTRICTED');
  expect(() => assertControllerPolicies([WrongRoute])).toThrow('BRIDGE_POLICY_RESTRICTED');
  expect(() => assertControllerPolicies([PairWrongRoute])).toThrow('BRIDGE_POLICY_RESTRICTED');
  expect(() => assertControllerPolicies([WrongMethod])).toThrow('ROUTE_POLICY_MISSING');
});

it('DEV-02 DEV-04 DEV-05 IAM-02: front desk can see and use assigned devices but cannot administer credentials', () => {
  const front = capabilitiesForRoles(['FRONT_DESK']);
  expect(front).toContain('devices.read'); expect(front).toContain('devices.commands'); expect(front).not.toContain('devices.manage');
  expect(capabilitiesForRoles(['ADMIN'])).toContain('devices.manage');
  for (const capabilities of [capabilitiesForRoles(['HOUSEKEEPING']), miniCapabilitiesForRoles(['ADMIN']), capabilitiesForRoles([])]) {
    expect(capabilities.some(value => value.startsWith('devices.'))).toBe(false);
  }
});
