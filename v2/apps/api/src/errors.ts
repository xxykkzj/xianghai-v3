import type { ErrorCode } from '@hms/contracts';
export class ApiFailure extends Error {
  constructor(readonly status: number, readonly code: ErrorCode, readonly details?: Record<string, unknown>) { super(code); }
}
