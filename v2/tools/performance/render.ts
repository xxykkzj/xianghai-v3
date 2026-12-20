/// <reference lib="dom" />
import type { Page } from '@playwright/test';
import type { Room } from './fixture.js';
import { requireFact } from './metrics.js';
export type PerformanceFloor = { id: string; name: string; rooms: Room[] };
export async function waitFloor(page: Page, floor: PerformanceFloor) {
 await page.waitForFunction(({ name, count }) => {
  const image = document.querySelector<HTMLImageElement>('.floor-plan img');
  return document.querySelector('[data-testid="current-floor"]')?.textContent?.includes(name) && document.querySelectorAll('.floor-plan .plan-room').length === count && image?.complete && image.naturalWidth > 0;
 }, { name: floor.name, count: floor.rooms.length }, { timeout: 10000 });
}
/** Browser clock starts at the native select change and stops after target facts + decoded image paint. */
export const measureFloorOpening=(page:Page,floor:PerformanceFloor)=>measureFloor(page,floor,'OPEN');
export const measureFloorSwitch=(page:Page,floor:PerformanceFloor)=>measureFloor(page,floor,'SWITCH');
async function measureFloor(page:Page,floor:PerformanceFloor,action:'OPEN'|'SWITCH'):Promise<number>{
 const control=action==='OPEN'?page.getByRole('link',{name:'楼层房态',exact:true}):page.getByLabel('楼层',{exact:true});
 if(action==='SWITCH')requireFact(await control.inputValue()!==floor.id,'PERFORMANCE_FLOOR_NOT_SWITCHED');
 return control.evaluate((element, input) => new Promise<number>((resolve, reject) => {
  if (!(input.action==='SWITCH'?element instanceof HTMLSelectElement:element instanceof HTMLAnchorElement)) { reject(new Error('PERFORMANCE_FLOOR_CONTROL')); return; }
  let finished = false, checkingPaint = false;
  const started = performance.now();
  // Object methods retain their native names without tsx injecting a closure-external __name helper.
  const checks = {
  cleanup() { observer.disconnect(); listeners.abort(); clearTimeout(deadline); },
  valid() {
   const title = document.querySelector('[data-testid="current-floor"]');
   const cards = Array.from(document.querySelectorAll('.floor-plan .plan-room'));
   const names = cards.map(card => card.querySelector('strong')?.textContent ?? '').sort();
   const image = document.querySelector<HTMLImageElement>('.floor-plan img');
   return document.querySelector<HTMLSelectElement>('select[aria-label="楼层"]')?.value === input.id && title?.textContent?.includes(input.name) && names.length === input.names.length && names.every((name, i) => name === input.names[i]) && cards.every(card => card.textContent?.includes('已入住')) && image?.complete && image.naturalWidth > 0;
  },
  inspect() {
   if (finished || checkingPaint || !checks.valid()) return;
   const image = document.querySelector<HTMLImageElement>('.floor-plan img'); if (!image) return;
   checkingPaint = true;
   void image.decode().then(() => {
    requestAnimationFrame(() => requestAnimationFrame(() => {
     checkingPaint = false;
     if (finished) return;
     if (!checks.valid()) { checks.inspect(); return; }
     finished = true; const elapsed = performance.now() - started; checks.cleanup(); resolve(elapsed);
    }));
   }, () => { if (!finished) { finished = true; checks.cleanup(); reject(new Error('PERFORMANCE_PLAN_DECODE_FAILED')); } });
  }
  };
  const listeners = new AbortController();
  const observer = new MutationObserver(() => checks.inspect());
  const deadline = setTimeout(() => { if (!finished) { finished = true; checks.cleanup(); reject(new Error('PERFORMANCE_FLOOR_NOT_RENDERED')); } }, 10000);
  observer.observe(document.querySelector('main') ?? document.body, { childList: true, subtree: true, characterData: true });
  document.addEventListener('load', () => checks.inspect(), { capture: true, signal: listeners.signal });
  if(input.action==='SWITCH'&&element instanceof HTMLSelectElement){element.value=input.id;element.dispatchEvent(new Event('change',{bubbles:true}));}else if(element instanceof HTMLAnchorElement)element.click();checks.inspect();
 }), { action,id: floor.id, name: floor.name, names: floor.rooms.map(room => room.number).sort() });
}
