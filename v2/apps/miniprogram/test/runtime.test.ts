import { describe, expect, it } from 'vitest';
import { MiniClient, MiniFailure, LatestRead, NativeOperation, createOperationId, type NativePlatform, type HttpInput } from '../src/core/runtime.js';
const okSchema = { parse(value: unknown) { if (!value || typeof value !== 'object' || !('ok' in value) || value.ok !== true) throw new Error('invalid'); return { ok: true as const }; } };
function platform() {
  const values = new Map<string,string>(); const requests: HttpInput[] = []; let response = { statusCode: 200, data: { ok: true } as unknown };
  const adapter: NativePlatform = {
    login: async () => 'synthetic-code', randomBytes: async () => new Uint8Array(16).fill(7),
    confirm: async () => true, storage: { get: key => values.get(key) ?? null, set: (key,value) => {values.set(key,value);}, remove: key => {values.delete(key);} },
    http: input => { requests.push(input); return { promise: Promise.resolve(response), cancel() {} }; },
  };
  return { adapter, requests, values, setResponse(value: typeof response) { response=value; } };
}
describe('IAM-03 HK-06 native request boundary', () => {
  it('treats HTTP 403 in the native success callback as rejection and only sends bearer to mini routes', async () => {
    const p=platform(); const client=new MiniClient(p.adapter,'https://synthetic.example.test'); client.setToken('a'.repeat(64));
    p.setResponse({statusCode:403,data:{code:'FORBIDDEN',message:'当前岗位无权操作。',requestId:'synthetic'}});
    await expect(client.read('/api/mini/tasks',okSchema).promise).rejects.toMatchObject({kind:'rejected',code:'FORBIDDEN'});
    expect(p.requests[0]?.headers['Authorization']).toBe('Bearer '+'a'.repeat(64));
    expect(()=>client.read('/api/reservations',okSchema)).toThrow(MiniFailure); expect(p.requests).toHaveLength(1);
    expect(p.values.size).toBe(0);
  });
  it('does not call malformed server output success or expose provider errors', async () => {
    const p=platform(); const client=new MiniClient(p.adapter,'https://synthetic.example.test'); p.setResponse({statusCode:200,data:{secret:'must-not-echo'}});
    await expect(client.send('/api/mini/auth/login',{},okSchema,'a-key')).rejects.toMatchObject({kind:'unknown',code:'RESPONSE_UNRECOGNIZED'});
  });
  it('clears credentials without writing them to storage', () => {const p=platform();const client=new MiniClient(p.adapter,'https://synthetic.example.test');client.setToken('a'.repeat(64));client.clear();expect(client.hasToken()).toBe(false);expect(p.values.size).toBe(0);});
  it('creates UUIDv4 with native secure randomness and rejects absent randomness',async()=>{const p=platform();expect(await createOperationId(p.adapter)).toMatch(/^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/);p.adapter.randomBytes=async()=>{throw new Error('unsupported');};await expect(createOperationId(p.adapter)).rejects.toMatchObject({code:'RANDOM_UNAVAILABLE'});});
  it('cancels an old read and never applies its late data',async()=>{let resolveOld:(value:string)=>void=()=>{};const old=new Promise<string>(resolve=>{resolveOld=resolve;});let cancelled=false;const accepted:string[]=[];const latest=new LatestRead();const first=latest.run({promise:old,cancel(){cancelled=true;}},value=>{accepted.push(value);});await latest.run({promise:Promise.resolve('new'),cancel(){}},value=>{accepted.push(value);});resolveOld('old');await first;expect(cancelled).toBe(true);expect(accepted).toEqual(['new']);});
});

describe('HK-03 STAY-09 native confirmation and operation recovery',()=>{
  const receiptSchema={parse(value:unknown){if(!value||typeof value!=='object'||!('state'in value))throw new Error('receipt');return value as {state:'NOT_FOUND'}|{state:'COMPLETED';status:number;body:unknown};}};
  it('cancelled native confirmation sends no write or stored operation',async()=>{const p=platform();p.adapter.confirm=async()=>false;const {NativeOperation}=await import('../src/core/runtime.js');const op=new NativeOperation(new MiniClient(p.adapter,'https://synthetic.example.test'),'op',key=>`/api/mini/tasks/one/operations/${key}`,receiptSchema,()=>{},()=>{});await op.run('/api/mini/tasks/one/complete',{expectedVersion:2,confirmed:true},okSchema,{title:'确认完成',message:'房间'});expect(p.requests).toHaveLength(0);expect(p.values.size).toBe(0);});
  it('unavailable storage refuses writes before transmission',async()=>{const p=platform();p.adapter.storage.set=()=>{throw new Error('quota');};const {NativeOperation}=await import('../src/core/runtime.js');const op=new NativeOperation(new MiniClient(p.adapter,'https://synthetic.example.test'),'op',key=>`/api/mini/tasks/one/operations/${key}`,receiptSchema,()=>{},()=>{});await op.run('/api/mini/tasks/one/complete',{expectedVersion:2,confirmed:true},okSchema);expect(p.requests).toHaveLength(0);expect(op.failure?.code).toBe('RECOVERY_UNAVAILABLE');});
  it('double tap writes once and only stores UUID; lost reply recovers receipt after restart',async()=>{const p=platform();let calls=0;p.adapter.http=input=>{p.requests.push(input);++calls;return{promise:Promise.reject(new Error('network lost')),cancel(){}};};const {NativeOperation}=await import('../src/core/runtime.js');const api=new MiniClient(p.adapter,'https://synthetic.example.test');const op=new NativeOperation(api,'op',key=>`/api/mini/tasks/one/operations/${key}`,receiptSchema,()=>{},()=>{});await Promise.all([op.run('/api/mini/tasks/one/complete',{expectedVersion:2,confirmed:true},okSchema),op.run('/api/mini/tasks/one/complete',{expectedVersion:2,confirmed:true},okSchema)]);expect(calls).toBe(1);const key=p.values.get('op');expect(key).toMatch(/^[\da-f-]{36}$/);expect(op.failure?.kind).toBe('unknown');let accepted=0;p.adapter.http=input=>{p.requests.push(input);return{promise:Promise.resolve({statusCode:200,data:{state:'COMPLETED',status:200,body:{ok:true}}}),cancel(){}};};const restored=new NativeOperation(api,'op',key=>`/api/mini/tasks/one/operations/${key}`,receiptSchema,()=>{accepted++;},()=>{});await restored.reconcile();expect(accepted).toBe(1);expect(p.requests.at(-1)?.method).toBe('GET');expect(p.values.size).toBe(0);});
  it('missing receipt cannot release the original operation UUID',async()=>{const p=platform();p.values.set('op','00000000-0000-4000-8000-000000000001');p.setResponse({statusCode:200,data:{state:'NOT_FOUND'}});const {NativeOperation}=await import('../src/core/runtime.js');const op=new NativeOperation(new MiniClient(p.adapter,'https://synthetic.example.test'),'op',key=>`/api/mini/tasks/one/operations/${key}`,receiptSchema,()=>{},()=>{});await op.reconcile();expect(op.pending).not.toBeNull();expect(op.failure?.kind).toBe('unknown');expect(op.blocked).toBe(true);});

  const taskId = '70000000-0000-4000-8000-000000000001';
  const taskPath = '/api/mini/tasks/' + taskId;
  const completePath = taskPath + '/complete';
  const original = { expectedVersion: 4, confirmed: true };
  const taskResponse = {
    task: { id: taskId, version: 5, type: 'CLEANING', status: 'DONE', description: '合成清扫',
      room: { id: taskId, number: '101', buildingId: taskId, buildingName: '合成楼', floorId: taskId, floorName: '合成层' },
      assignee: { id: taskId, name: '合成人员' }, createdAt: '2026-10-01T00:00:00Z', completedAt: '2026-10-01T01:00:00Z',
      completedBy: { id: taskId, name: '合成人员' }, allowedActions: [], blockedReasons: [] },
    roomState: { baseState: 'AVAILABLE', needsVerification: false, verificationReasons: [], people: 0, occupiedBeds: 0, heldBeds: 0, unknownReason: null },
  };
  const openTask = (api: MiniClient, accept: (value: unknown) => void) =>
    new NativeOperation(api, 'task', key => taskPath + '/operations/' + key, receiptSchema, accept, () => {}, completePath);
  it.each(['receipt', 'replay'] as const)('HK-03 INV-G checks the original completion key first and resolves through %s', async route => {
    const p = platform(), api = new MiniClient(p.adapter, 'https://synthetic.example.test');
    const op = openTask(api, () => {});
    p.adapter.http = input => {
      p.requests.push(input);
      if (p.requests.length === 1) return { promise: Promise.reject(new Error('network lost')), cancel() {} };
      const data = input.method === 'POST' ? taskResponse : route === 'replay' ? { state: 'NOT_FOUND' } : { state: 'COMPLETED', status: 200, body: taskResponse };
      return { promise: Promise.resolve({ statusCode: 200, data }), cancel() {} };
    };
    await op.run(completePath, original, okSchema, { title: '确认', message: '合成楼和房间' }, taskResponse.task.room);
    const key = op.pending;
    expect(key).toBe(p.requests[0]?.headers['idempotency-key']);
    expect(JSON.parse(p.values.get('task')!)).toEqual({ key, action: 'complete', roomNumber: '101', buildingName: '合成楼', at: expect.any(String), expectedVersion: 4 });
    const accepted: unknown[] = [];
    const restored = openTask(api, value => { accepted.push(value); });
    expect(restored.pending).toBe(key);
    expect(restored.roomLabel).toBe('合成楼 101');
    await restored.reconcile();
    expect(p.requests[1]).toMatchObject({ method: 'GET', url: 'https://synthetic.example.test' + taskPath + '/operations/' + key });
    if (route === 'replay') expect(p.requests[2]).toMatchObject({ method: 'POST', body: original, headers: { 'idempotency-key': key } });
    else expect(p.requests).toHaveLength(2);
    expect(accepted).toEqual([taskResponse]);
    expect(restored.blocked).toBe(false);
    expect(p.values.size).toBe(0);
  });
  it('HK-03 INV-G seals a legacy completion with no receipt and releases the local key', async () => {
    const p = platform(), api = new MiniClient(p.adapter, 'https://synthetic.example.test');
    const key = '00000000-0000-4000-8000-000000000001';
    p.values.set('task', key);
    const message = '上次操作没有送达，请重新办理';
    p.adapter.http = input => {
      p.requests.push(input);
      const data = input.method === 'GET' ? { state: 'NOT_FOUND' } : { state: 'COMPLETED', status: 409, body: { code: 'OPERATION_ABANDONED', message: '已放弃', requestId: 'synthetic' } };
      return { promise: Promise.resolve({ statusCode: 200, data }), cancel() {} };
    };
    const restored = openTask(api, () => { throw new Error('unexpected success'); });
    expect(restored.pending).toBe(key);
    await restored.reconcile();
    expect(p.requests.map(request => request.method)).toEqual(['GET', 'POST']);
    expect(p.requests[1]).toMatchObject({ url: 'https://synthetic.example.test' + taskPath + '/operations/' + key + '/abandon', headers: { 'idempotency-key': key } });
    expect(restored.failure?.message).toBe(message);
    expect(restored.blocked).toBe(false);
    expect(p.values.size).toBe(0);
  });
});

it('IAM-03 an old 401 cannot invalidate a newer login token', async () => {
  const p=platform(); let release:(value:{statusCode:number;data:unknown})=>void=()=>{};
  p.adapter.http=()=>({promise:new Promise(resolve=>{release=resolve;}),cancel(){}});
  const api=new MiniClient(p.adapter,'https://synthetic.example.test');let invalidations=0;api.onSessionInvalidated(()=>{invalidations++;});api.setToken('a'.repeat(64));
  const old=api.read('/api/mini/tasks',okSchema).promise;api.clear();api.setToken('b'.repeat(64));
  release({statusCode:401,data:{code:'SESSION_EXPIRED',message:'登录会话已失效，请重新登录。',requestId:'synthetic'}});
  await expect(old).rejects.toMatchObject({status:401});expect(api.hasToken()).toBe(true);expect(invalidations).toBe(0);
});
