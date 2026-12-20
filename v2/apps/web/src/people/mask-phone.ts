/** Display-only copy of the domain maskPhone. */
export function maskPhone(value: string): string {
  if (value.length <= 7) return '[已隐藏]';
  return `${value.slice(0, 3)}${'*'.repeat(value.length - 7)}${value.slice(-4)}`;
}
