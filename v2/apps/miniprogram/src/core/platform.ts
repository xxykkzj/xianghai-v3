import { MiniClient } from './runtime.js';
import { wxPlatform } from './wx-platform.js';
export const syntheticUat = false;
export function createApi(): MiniClient { return new MiniClient(wxPlatform, __HMS_API_BASE__); }
