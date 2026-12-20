import { disabledAdapter, normalizedSimulator, type DeviceAdapter } from './adapter.js';
import { BelineAdapter } from './beline-adapter.js';
import { BelineHttpTransport } from './beline-transport.js';
import { validateAdapterSettings, type AdapterSettings } from './adapter-settings.js';
export function createDeviceAdapter(settings: AdapterSettings | null, testMode: boolean, fetcher: typeof fetch = globalThis.fetch): DeviceAdapter {
  if (!settings) return disabledAdapter;
  validateAdapterSettings(settings, testMode);
  switch (settings.adapter) {
    case 'DISABLED': return disabledAdapter;
    case 'SIMULATOR': return normalizedSimulator(testMode);
    case 'BELINE': return new BelineAdapter(new BelineHttpTransport(fetcher), settings.belineTimeZone!);
  }
}
