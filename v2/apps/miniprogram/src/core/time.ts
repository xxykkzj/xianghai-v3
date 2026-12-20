/** Business time is fixed to Beijing; native runtimes need no Intl timezone database. */
export function displayBeijingInstant(value: string): string {
  const instant = Date.parse(value);
  if (!Number.isFinite(instant)) return '时间待核对';
  return new Date(instant + 8 * 60 * 60 * 1000).toISOString().slice(0, 16).replace('T', ' ') + '（北京时间）';
}
