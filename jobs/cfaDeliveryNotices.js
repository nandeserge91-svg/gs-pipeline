import prisma from '../config/prisma.js';
import { dispatchCfaDelivery } from '../services/cfa-delivery-notice.service.js';

// Aucun balayage périodique. Réveil au démarrage, à la validation d'une livraison
// ou à l'échéance précise d'une reprise. Une file vide ne garde aucun minuteur.
export function createCfaNoticeDispatcher(db, {
  send = dispatchCfaDelivery, clock = () => new Date(), schedule = setTimeout, cancel = clearTimeout
} = {}) {
  let active = false;
  let requested = false;
  let timer = null;
  function plan(delay) {
    if (timer !== null) cancel(timer);
    timer = schedule(run, delay);
    timer?.unref?.();
  }
  function wake() {
    if (active) requested = true;
    else plan(0);
  }
  async function run() {
    if (active) { requested = true; return; }
    active = true;
    timer = null;
    requested = false;
    try {
      const pending = await db.cfaDeliveryNotice.findMany({
        where: { nextAttemptAt: { not: null } },
        orderBy: { nextAttemptAt: 'asc' },
        select: { uid: true, nextAttemptAt: true },
        take: 5
      });
      if (!pending.length) return;
      const now = clock();
      const due = pending.filter(item => item.nextAttemptAt <= now);
      if (!due.length) {
        plan(Math.min(+pending[0].nextAttemptAt - +now, 2147483647));
        return;
      }
      const results = await Promise.allSettled(due.map(item => send(db, item.uid)));
      if (results.some(r => r.status === 'rejected')) throw new Error('Enregistrement indisponible');
      requested = true;
    } catch {
      console.error('Notification de livraison Comble-Fente momentanément indisponible.');
      plan(30000);
    } finally {
      active = false;
      if (requested) plan(0);
    }
  }
  return { wake };
}

export const cfaNoticeDispatcher = createCfaNoticeDispatcher(prisma);
