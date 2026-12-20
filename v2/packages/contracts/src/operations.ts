import { z } from 'zod';
const operationState = z.enum(['RUNNING','SUCCEEDED','FAILED']).nullable();
export const operationalCheckpointSchema = z.strictObject({
 lastSucceededAt: z.iso.datetime({ offset: true }).nullable(), lastAttemptAt: z.iso.datetime({ offset: true }).nullable(),
 lastState: operationState, due: z.boolean(),
});
export const operationalStatusSchema = z.strictObject({
 backup: operationalCheckpointSchema, restore: operationalCheckpointSchema,
 alerts: z.array(z.enum(['BACKUP_MISSING','BACKUP_OVERDUE','BACKUP_FAILED','BACKUP_STALLED','RESTORE_MISSING','RESTORE_OVERDUE','RESTORE_FAILED','RESTORE_STALLED'])),
 automaticDeletionEnabled: z.literal(false), recoveryRequired: z.boolean(),
});
