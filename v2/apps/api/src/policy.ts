import { SetMetadata, RequestMethod, type Type } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants.js';
import type { Capability, MiniCapability } from '@hms/contracts';
export const POLICY = Symbol('hms-route-policy');
export type Policy = { audience: 'DEVICE'; write: true } | { audience: 'DEVICE_PAIR'; write: true } | { audience: 'MINIPROGRAM'; capability: Capability; write: boolean } | { audience: 'MINI_PUBLIC'; write: boolean } | { audience: 'MINI_CREDENTIAL'; write: true; allowRevoked: boolean; capability?: 'session.read' } | { capability: Capability; write: boolean; logout?: true } | { public: true; write: boolean };
export const BridgeEndpoint = () => SetMetadata(POLICY, { audience: 'DEVICE', write: true } satisfies Policy);
export const BridgePairEndpoint = () => SetMetadata(POLICY, { audience: 'DEVICE_PAIR', write: true } satisfies Policy);
export const MiniAccess = (capability: MiniCapability, write = false) => SetMetadata(POLICY, { audience: 'MINIPROGRAM', capability, write } satisfies Policy);
export const MiniPublicEndpoint = () => SetMetadata(POLICY, { audience: 'MINI_PUBLIC', write: true } satisfies Policy);
export const MiniCredentialEndpoint = (logout = false) => SetMetadata(POLICY, { audience: 'MINI_CREDENTIAL', write: true, allowRevoked: logout, ...(logout ? { capability: 'session.read' as const } : {}) } satisfies Policy);
export const Access = (capability: Capability, write = false) => SetMetadata(POLICY, { capability, write } satisfies Policy);
export const LogoutEndpoint = () => SetMetadata(POLICY, { capability: 'session.read', write: true, logout: true } satisfies Policy);
export const PublicEndpoint = (write = false) => SetMetadata(POLICY, { public: true, write } satisfies Policy);
export function assertControllerPolicies(controllers: readonly Type<unknown>[]): void {
  for (const controller of controllers) {
    const prototype = controller.prototype as Record<string, unknown>;
    for (const name of Object.getOwnPropertyNames(prototype)) {
      const method = prototype[name];
      if (typeof method !== 'function') continue;
      const verb: RequestMethod | undefined = Reflect.getMetadata(METHOD_METADATA, method);
      if (verb === undefined) continue;
      const policy: Policy | undefined = Reflect.getMetadata(POLICY, method);
      const write = [RequestMethod.POST, RequestMethod.PUT, RequestMethod.PATCH, RequestMethod.DELETE].includes(verb);
      if (!policy || policy.write !== write) throw new Error(`ROUTE_POLICY_MISSING: ${controller.name}.${name}`);
      if ('logout' in policy && (verb !== RequestMethod.POST || Reflect.getMetadata(PATH_METADATA, method) !== 'logout')) throw new Error('LOGOUT_POLICY_RESTRICTED');
      if ('audience' in policy && policy.audience === 'MINI_PUBLIC' && (Reflect.getMetadata(PATH_METADATA, controller) !== 'api/mini' || Reflect.getMetadata(PATH_METADATA, method) !== 'auth/login' || verb !== RequestMethod.POST)) throw new Error('MINI_PUBLIC_RESTRICTED');
      if ('audience' in policy && policy.audience === 'MINI_CREDENTIAL') {
        const path = Reflect.getMetadata(PATH_METADATA, method);
        if (Reflect.getMetadata(PATH_METADATA, controller) !== 'api/mini' || verb !== RequestMethod.POST || !['binding','logout'].includes(path) || policy.allowRevoked !== (path === 'logout')) throw new Error('MINI_CREDENTIAL_RESTRICTED');
      }
      if ('audience' in policy && (policy.audience === 'DEVICE' || policy.audience === 'DEVICE_PAIR')) {
        const path = Reflect.getMetadata(PATH_METADATA, method);
        const allowed = policy.audience === 'DEVICE_PAIR' ? ['pair'] : ['heartbeat', 'commands/claim', 'commands/:id/result'];
        if (Reflect.getMetadata(PATH_METADATA, controller) !== 'api/bridge' || verb !== RequestMethod.POST || !allowed.includes(path)) throw new Error('BRIDGE_POLICY_RESTRICTED');
      }
      if (verb === RequestMethod.ALL) throw new Error(`ROUTE_METHOD_UNBOUNDED: ${controller.name}.${name}`);
    }
  }
}
