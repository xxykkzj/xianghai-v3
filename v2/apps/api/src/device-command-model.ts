import type { Selectable } from 'kysely';
import type { DeviceCommandTable } from '@hms/db';
export type { Database } from '@hms/db';
export type SelectableDeviceCommand = Selectable<DeviceCommandTable>;
