export const PERFORMANCE_LIMITS = { floorMs: 1000, allocationMs: 500, actors: 10 } as const;
export function summary(samples: readonly number[]) {
 if (!samples.length || samples.some(value => !Number.isFinite(value) || value < 0)) throw new Error('INVALID_METRICS');
 return { count: samples.length, minMs: Math.min(...samples), maxMs: Math.max(...samples), samplesMs: [...samples] };
}
export function checkBudgets(floor: readonly number[], allocation: readonly number[], firstOpenMs?:number): string[] {
 const failures: string[] = [];
 if(firstOpenMs!==undefined&&summary([firstOpenMs]).maxMs>=PERFORMANCE_LIMITS.floorMs)failures.push('FLOOR_OPEN_OVER_BUDGET');
 if (summary(floor).maxMs >= PERFORMANCE_LIMITS.floorMs) failures.push('FLOOR_RENDER_OVER_BUDGET');
 if (summary(allocation).maxMs >= PERFORMANCE_LIMITS.allocationMs) failures.push('ALLOCATION_HTTP_OVER_BUDGET');
 return failures;
}
export function checkRace(kind: 'DISTINCT' | 'SAME', statuses: readonly number[]) {
 if (statuses.length !== PERFORMANCE_LIMITS.actors) return false;
 return kind === 'DISTINCT' ? statuses.every(status => status === 200)
  : statuses.filter(status => status === 200).length === 1 && statuses.filter(status => status === 409).length === 9;
}
export class PerformanceFailure extends Error {
 constructor(readonly code: string) { super(code); }
}
export function requireFact(ok: boolean, code: string): asserts ok { if (!ok) throw new PerformanceFailure(code); }
