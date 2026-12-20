import { z } from 'zod';
import { BridgeError } from './safety.js';
/** One shared configuration definition for pairing, the protected vault and the factory. */
export const adapterFields = {
  adapter: z.enum(['DISABLED', 'SIMULATOR', 'BELINE']),
  belineTimeZone: z.literal('Asia/Shanghai').optional(),
};
export type AdapterSettings = z.infer<z.ZodObject<typeof adapterFields>>;
export function validateAdapterSettings(input: AdapterSettings, testMode: boolean): void {
  if ((input.adapter === 'SIMULATOR' && !testMode) || (input.adapter === 'BELINE' && testMode) ||
    (input.adapter === 'BELINE' ? input.belineTimeZone !== 'Asia/Shanghai' : input.belineTimeZone !== undefined)) {
    throw new BridgeError('CONFIG_INVALID');
  }
}
