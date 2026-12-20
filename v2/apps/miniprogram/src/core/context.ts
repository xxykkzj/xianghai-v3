import { NativeAuth } from './auth.js';
import { createApi, syntheticUat } from '#native-platform';
export function createServices(){const api=createApi();const subscribers=new Set<()=>void>();const auth=new NativeAuth(api,()=>{for(const listener of subscribers)listener();});return{api,auth,syntheticUat,subscribeAuth(listener:()=>void):()=>void{subscribers.add(listener);return()=>subscribers.delete(listener);}};}
export type NativeApp={globalData:{services:ReturnType<typeof createServices>}};
