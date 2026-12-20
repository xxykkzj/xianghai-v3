import { buildPerformanceWeb } from './assets.js';
import { startDiagnostics } from './diagnostics.js';
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { arch, cpus, freemem, platform, totalmem } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium, type Browser } from '@playwright/test';
import { prepareTestDatabase } from '@hms/db/testing';
import { ApiErrorSchema, ReservationResponseSchema, RoomResponseSchema, FloorRoomsResponseSchema, BuildingsResponseSchema } from '@hms/contracts';
import { createApplication } from '../../apps/api/src/application.js';
import { actor, API_ORIGIN, catalog, createOrder, day, ORIGIN, peakOccupancy, preview, write, type Actor, type Room } from './fixture.js';
import { checkBudgets, checkRace, PERFORMANCE_LIMITS, PerformanceFailure, requireFact, summary } from './metrics.js';
import { measureFloorSwitch, measureFloorOpening } from './render.js';

const args=process.argv.slice(2),diagnostic=args.includes('--diagnostic');
const browserName=args.includes('--browser=msedge')?'msedge':'chromium';
const validArguments=args.length===new Set(args).size&&args.every(arg=>['--browser=chromium','--browser=msedge','--diagnostic'].includes(arg))&&!(args.includes('--browser=chromium')&&args.includes('--browser=msedge'));
const abort = new AbortController();
const interrupt = () => abort.abort();
process.once('SIGINT', interrupt); process.once('SIGTERM', interrupt);
const actors: Actor[] = [];
let database: Awaited<ReturnType<typeof prepareTestDatabase>> | undefined;
let application: Awaited<ReturnType<typeof createApplication>> | undefined;
let web: ChildProcess | undefined;
let browser: Browser | undefined;
let browserActor:Actor|undefined;
let phase = 'initialization';
const report: Record<string, unknown> = {
 schemaVersion: 1, generatedAt: new Date().toISOString(), browser: browserName,
 buildMode: 'PRODUCTION_WEB_WITH_SOURCE_API_IN_ISOLATED_TEST', limits: PERFORMANCE_LIMITS,
 machine: { node: process.version, platform: platform(), arch: arch(), logicalCpus: cpus().length, cpuModel: cpus()[0]?.model ?? 'unknown', totalMemoryBytes: totalmem(), freeMemoryBytesAtStart: freemem() },
 observed: false, passed: false, diagnostic,
};
function checkpoint() { if (abort.signal.aborted) throw new PerformanceFailure('PERFORMANCE_INTERRUPTED'); }
async function available(port: number) {
 await new Promise<void>((resolve, reject) => {
  const server = createServer(); server.once('error', () => reject(new PerformanceFailure('PERFORMANCE_PORT_IN_USE')));
  server.listen(port, '127.0.0.1', () => server.close(error => error ? reject(new PerformanceFailure('PERFORMANCE_PORT_CHECK_FAILED')) : resolve()));
 });
}
async function stopWeb() {
 if (!web || !web.pid || web.exitCode !== null || web.signalCode !== null) return;
 const exited = once(web, 'exit'); web.kill('SIGTERM');
 const force = setTimeout(() => { web?.kill('SIGKILL'); }, 5000);
 try { await exited; } finally { clearTimeout(force); }
}
async function readiness() {
 const deadline = performance.now() + 60000;
 while (performance.now() < deadline) {
  checkpoint(); requireFact(web?.exitCode === null && web.signalCode === null, 'PERFORMANCE_WEB_EXITED');
  try { const result = await fetch(ORIGIN, { signal: AbortSignal.timeout(1000), redirect: 'error' }); if (result.ok) return; } catch { /* Only waits for this owned server's startup, never a measured action retry. */ }
  await delay(100, undefined, { signal: abort.signal });
 }
 throw new PerformanceFailure('PERFORMANCE_WEB_NOT_READY');
}
async function verifyOrders(who: Actor, ids: string[], expected: number, roomIds: string[]) {
 let count = 0; const occupied: string[] = [];
 for (const id of ids) {
  const response = await who.client.get('/api/reservations/'+id); requireFact(response.status() === 200, 'PERFORMANCE_ORDER_READ_FAILED');
  const order = ReservationResponseSchema.parse(await response.json()).reservation;
  for (const stay of order.stays.filter(stay => stay.status === 'RESERVED')) { count++; occupied.push(stay.roomId); requireFact(stay.occupants?.length === 1, 'PERFORMANCE_OCCUPANT_COUNT'); }
 }
 requireFact(count === expected && new Set(occupied).size === expected, 'PERFORMANCE_DUPLICATE_ALLOCATION');
 for (const roomId of roomIds) {
  const response = await who.client.get(`/api/rooms/${roomId}?date=${day(30)}`); requireFact(response.status() === 200, 'PERFORMANCE_ROOM_READ_FAILED');
  const state = RoomResponseSchema.parse(await response.json()).room.state;
  requireFact(state.baseState === 'HELD' && state.heldBeds === 1 && state.occupiedBeds === 0, 'PERFORMANCE_ROOM_FACT_MISMATCH');
 }
 return { committedStays: count, distinctRooms: new Set(occupied).size, verifiedOrders: ids.length };
}
async function race(kind: 'DISTINCT' | 'SAME', rooms: Room[]) {
 const period = { from: day(30), to: day(33) };
 const orders = await Promise.all(actors.map(who => createOrder(who, 1, period)));
 const bodies = await Promise.all(actors.map((who, i) => preview(who, orders[i]!, rooms[kind === 'DISTINCT' ? i : 0]!)));
 let release: () => void = () => {};
 const gate = new Promise<void>(resolve => { release = resolve; });
 const pending = actors.map(async (who, i) => { await gate; return write(who, `/reservations/${orders[i]!.id}/allocation/commit`, bodies[i]!); });
 const observation=diagnostic&&application&&database?await startDiagnostics(application.app.getHttpServer(),database.pool,application.runtime.pool):null;
 let outcomes:Awaited<ReturnType<typeof write>>[];
 try{release();outcomes=await Promise.all(pending);}finally{if(observation)report[kind==='DISTINCT'?'distinctDiagnostics':'sameDiagnostics']=await observation.stop();}
 const statuses = outcomes.map(result => result.status), times = outcomes.map(result => result.elapsedMs);
 report[kind === 'DISTINCT' ? 'distinctRoomRace' : 'sameRoomRace'] = { actors: 10, statuses, elapsed: summary(times), dispatchSpreadMs: Math.max(...outcomes.map(result => result.started)) - Math.min(...outcomes.map(result => result.started)) };
 requireFact(checkRace(kind, statuses), 'PERFORMANCE_CONCURRENT_RESULT_MISMATCH');
 for (const result of outcomes) {
  if (result.status === 200) ReservationResponseSchema.parse(result.body);
  else requireFact(['ALLOCATION_CONFLICT', 'STALE_VERSION'].includes(ApiErrorSchema.parse(result.body).code), 'PERFORMANCE_UNEXPECTED_REJECTION');
 }
 const verified = await verifyOrders(actors[0]!, orders.map(order => order.id), kind === 'DISTINCT' ? 10 : 1, rooms.map(room => room.id));
 report[kind === 'DISTINCT' ? 'distinctRoomFacts' : 'sameRoomFacts'] = verified;
 return times;
}
async function main() {
 const started = performance.now();
 requireFact(validArguments, 'PERFORMANCE_ARGUMENTS_INVALID');
 // An inherited external TEST URL is not accepted: this runner always owns its disposable container.
 requireFact(!process.env['V2_TEST_DATABASE_URL'], 'PERFORMANCE_EXTERNAL_DATABASE_FORBIDDEN');
 await Promise.all([available(4310), available(5173)]); checkpoint();
 phase='production-web-build';const assets=await buildPerformanceWeb();report['productionAssetsSha256']=assets.hashes;checkpoint();
 phase = 'test-database'; database = await prepareTestDatabase(); checkpoint();
 phase = 'synthetic-fixture'; const inventory = await catalog(database); checkpoint();
 application = await createApplication({ connectionString: database.connectionString, origin: ORIGIN, secureCookies: false, personalData: { activeKeyVersion: 'performance-v1', encryptionKeys: { 'performance-v1': randomBytes(32) }, hmacKey: randomBytes(32), draftEncryptionKeys: { 'performance-v1': randomBytes(32) } } });
 await application.app.listen({ host: '127.0.0.1', port: new URL(API_ORIGIN).port ? Number(new URL(API_ORIGIN).port) : 4310 }); checkpoint();
 web = spawn(process.execPath, [assets.viteEntry, 'preview', '--outDir', assets.outDir, '--host', '127.0.0.1', '--port', '5173', '--strictPort'], { cwd: assets.cwd, env: { ...process.env, V2_DEV_API_URL: API_ORIGIN }, stdio: ['ignore', 'pipe', 'pipe'] });
 // Do not persist raw child output, URLs, cookies, or personal request data.
 web.stdout?.on('data', () => {}); web.stderr?.on('data', () => {});
 web.on('error', () => abort.abort());
 await readiness(); report['startupMs'] = performance.now() - started;
 for (let i = 0; i < 10; i++) { actors.push(await actor(database, i + 1)); checkpoint(); }
 requireFact(new Set(actors.map(who => who.id)).size === 10, 'PERFORMANCE_TEN_ACTORS_REQUIRED');
 const fixtureStart = performance.now();
 await peakOccupancy(actors[0]!, inventory.peakRooms); checkpoint();
 for (const floor of inventory.floors) {
  const response = await actors[0]!.client.get(`/api/floors/${floor.id}/rooms?date=${day()}`); requireFact(response.status() === 200, 'PERFORMANCE_FLOOR_READ_FAILED');
  const facts = FloorRoomsResponseSchema.parse(await response.json()); requireFact(facts.totals.rooms === 50 && facts.totals.people === 250 && facts.totals.inHouse === 50, 'PERFORMANCE_PEAK_FLOOR_MISMATCH');
 }
 report['fixture'] = { actualPeople: 500, occupiedRooms: 100, roomsPerMeasuredFloor: 50, spareRooms: 12, totalGuestRooms: 160, totalBeds: 620, setupHttpMs: performance.now() - fixtureStart };
 phase = 'browser-floor';
 browser = await chromium.launch({ ...(browserName === 'msedge' ? { channel: 'msedge', ...(process.env['V2_TEST_EDGE_EXECUTABLE'] ? { executablePath: process.env['V2_TEST_EDGE_EXECUTABLE'] } : {}) } : {}) });
 report['browserVersion'] = browser.version();
 browserActor=await actor(database,11,'ADMIN');
 const page = await browser.newPage({ viewport: { width: 1440, height: 1000 },storageState:await browserActor.client.storageState() });
 const browserErrors: string[] = []; page.on('pageerror', () => browserErrors.push('PAGE_ERROR'));
 const buildingResponse=await actors[0]!.client.get('/api/buildings');requireFact(buildingResponse.status()===200&&BuildingsResponseSchema.parse(await buildingResponse.json()).buildings[0]?.id===inventory.buildingId,'PERFORMANCE_DEFAULT_BUILDING_MISMATCH');
 const initial=performance.now();await page.goto(ORIGIN+'/');await page.getByRole('button',{name:'退出登录',exact:true}).waitFor();report['authenticatedWorkbenchNavigationMs']=performance.now()-initial;
 requireFact(await page.getByRole('button',{name:'使用合成身份进入',exact:true}).count()===0,'PERFORMANCE_PRODUCTION_IDENTITY_BOUNDARY');
 const firstOpenMs=await measureFloorOpening(page,inventory.floors[0]!);report['firstOpenMs']=firstOpenMs;
 const floorMs: number[] = [];
 for (let i = 0; i < 5; i++) { checkpoint(); floorMs.push(await measureFloorSwitch(page, inventory.floors[(i + 1) % 2]!)); report['floor'] = summary(floorMs); }
 requireFact(browserErrors.length === 0, 'PERFORMANCE_BROWSER_ERROR');
 phase = 'single-allocation-http';
 const single = await createOrder(actors[0]!, 1, { from: day(30), to: day(33) }), spare = inventory.spareRooms[0]!;
 const body = await preview(actors[0]!, single, spare);
 const singleResult = await write(actors[0]!, `/reservations/${single.id}/allocation/commit`, body);
 report['singleAllocation'] = { elapsedMs: singleResult.elapsedMs, status: singleResult.status };
 requireFact(singleResult.status === 200, 'PERFORMANCE_SINGLE_ALLOCATION_REJECTED'); ReservationResponseSchema.parse(singleResult.body);
 await verifyOrders(actors[0]!, [single.id], 1, [spare.id]); checkpoint();
 phase = 'ten-distinct-room-http'; const distinct = await race('DISTINCT', inventory.spareRooms.slice(1, 11)); checkpoint();
 phase = 'ten-same-room-http'; const same = await race('SAME', [inventory.spareRooms[11]!]); checkpoint();
 // Retain all timings, including the nine safe conflict responses, rather than selecting fast winners.
 const allocations = [singleResult.elapsedMs, ...distinct, ...same];
 report['allocation'] = summary(allocations); report['observed'] = true;
 const failures = checkBudgets(floorMs, allocations, firstOpenMs); report['budgetFailures'] = failures;
 requireFact(failures.length === 0, 'PERFORMANCE_BUDGET_EXCEEDED'); report['passed'] = true;
}
try { await main(); }
catch (error: unknown) { report['failure'] = { phase, code: error instanceof PerformanceFailure ? error.code : abort.signal.aborted ? 'PERFORMANCE_INTERRUPTED' : 'PERFORMANCE_RUN_FAILED' }; process.exitCode = 1; }
finally {
 const cleanupFailures: string[] = [];
 try { await browser?.close(); } catch { cleanupFailures.push('BROWSER_CLOSE'); }
 if(browserActor)try{await browserActor.client.dispose();}catch{cleanupFailures.push('BROWSER_SESSION_CLOSE');}
 for (const who of actors) try { await who.client.dispose(); } catch { cleanupFailures.push('CLIENT_CLOSE'); }
 try { await stopWeb(); } catch { cleanupFailures.push('WEB_CLOSE'); }
 try { await application?.close(); } catch { cleanupFailures.push('API_CLOSE'); }
 try { await database?.close(); } catch { cleanupFailures.push('DATABASE_CLOSE'); }
 if (cleanupFailures.length) { process.exitCode = 1; report['passed'] = false; }
 report['cleanupFailures'] = cleanupFailures;
 process.off('SIGINT', interrupt); process.off('SIGTERM', interrupt);
 const sources = ['tools/performance/assets.ts','tools/performance/diagnostics.ts', 'tools/performance/run.ts', 'tools/performance/fixture.ts', 'tools/performance/render.ts', 'tools/performance/metrics.ts', 'apps/web/src/views/RoomsView.vue', 'apps/api/src/reservation-allocation.ts'];
 const hashes: Record<string, string> = {};
 for (const path of sources) hashes[path] = createHash('sha256').update(await readFile(new URL('../../'+path, import.meta.url))).digest('hex');
 report['sourceSha256'] = hashes;
 const directory = new URL('../../.runtime/m10-performance/', import.meta.url); await mkdir(directory, { recursive: true });
 const name = `${new Date().toISOString().replaceAll(':', '-')}-${browserName}.json`;
 await writeFile(new URL(name, directory), JSON.stringify(report, null, 2)+'\n', { mode: 0o600 });
 console.info(JSON.stringify({ event: 'SYNTHETIC_PERFORMANCE_COMPLETE', browser: browserName, observed: report['observed'], passed: report['passed'], failure: report['failure'] ?? null, cleanupFailures, report: name }));
}
