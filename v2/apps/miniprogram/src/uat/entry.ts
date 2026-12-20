import { MiniClient } from '../core/runtime.js';
import { wxPlatform } from '../core/wx-platform.js';
import { createUatPlatform } from './platform.js';
import { isUatOrigin } from './config.js';
export const syntheticUat = true;
export function createApi(): MiniClient {
  return new MiniClient(createUatPlatform(wxPlatform, { baseUrl: __HMS_API_BASE__, uatKey: __HMS_UAT_KEY__ }), __HMS_API_BASE__, isUatOrigin);
}
