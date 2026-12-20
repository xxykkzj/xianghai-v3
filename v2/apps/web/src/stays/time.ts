const shanghai = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
export function instantToShanghaiInput(instant: string): string {
  const date = new Date(instant);
  if (!Number.isFinite(date.getTime())) throw new Error('请填写有效的北京时间。');
  return shanghai.format(date).replace(' ', 'T');
}
export function shanghaiInputToInstant(value: string): string {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) throw new Error('请填写完整的北京时间。');
  const date = new Date(`${value}:00+08:00`);
  if (!Number.isFinite(date.getTime()) || instantToShanghaiInput(date.toISOString()) !== value) throw new Error('请填写有效的北京时间。');
  return date.toISOString();
}
export function describeActualUse(actualIn: string | null, actualOut: string | null): string {
  if (!actualIn) return '尚未登记实际入住';
  if (!actualOut) return '实际在住';
  const from = instantToShanghaiInput(actualIn).slice(0, 10);
  const to = instantToShanghaiInput(actualOut).slice(0, 10);
  const nights = Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
  return nights === 0 ? '同日实际使用 · 0 晚' : `实际使用 ${nights} 晚`;
}
export function displayInstant(value: string | null): string { return value ? `${instantToShanghaiInput(value).replace('T', ' ')}（北京时间）` : '未登记'; }
