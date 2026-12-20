import { watch } from 'vue';
import { operationsHealthSchema } from '@hms/contracts';
import { useLatestRead } from '../integrations/read';
import { useSession } from '../stores/session';
export function useOperationsHealth() {
 const session = useSession(), epoch = session.epoch, reader = useLatestRead(operationsHealthSchema);
 async function refresh() {
  reader.value.value = null;
  if (session.epoch !== epoch || !session.has('audit.read')) return;
  await reader.load('/api/operations/health');
 }
 watch(() => [session.epoch, session.has('audit.read')], () => {
  if (session.epoch !== epoch || !session.has('audit.read')) { reader.invalidate(); reader.value.value = null; }
 }, { flush: 'sync' });
 return { ...reader, refresh };
}
