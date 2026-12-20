/** Display only: the complete reference remains the source for links and hover text. */
export function shortReference(reference: string): string {
  return reference.startsWith('XH-') ? `XH-${reference.slice(3, 11).toUpperCase()}` : reference;
}
