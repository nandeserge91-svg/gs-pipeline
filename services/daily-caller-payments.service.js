import { startOfAppDay, startOfNextAppDay } from '../utils/appDayBounds.js';

// Les routes d'encaissement consignent le montant réel avant que le retrait
// Express ne modifie montantPaye. Une assignation peut aussi porter le statut
// EXPRESS, mais n'a pas ce libellé d'encaissement.
const prefixes = {
  EXPEDITION: 'EXPÉDITION - Paiement total: ',
  EXPRESS: 'EXPRESS - Acompte: ',
};
const paymentFilter = {
  OR: Object.entries(prefixes).map(([newStatus, startsWith]) => ({
    newStatus, comment: { startsWith },
  })),
};

export function emptyPayments() {
  return {
    expedition: { count: 0, amount: 0 },
    express: { count: 0, amount: 0 },
    total: 0, items: [],
  };
}

function firstPayment(history) {
  for (const { newStatus, comment, changedBy, createdAt } of history) {
    const prefix = prefixes[newStatus];
    if (!prefix || !comment?.startsWith(prefix)) continue;
    const match = /^(\d+(?:\.\d+)?) FCFA via /.exec(comment.slice(prefix.length));
    if (!match) continue;
    const amount = Math.round(Number(match[1]));
    if (Number.isSafeInteger(amount) && amount > 0) return { newStatus, changedBy, createdAt, amount };
  }
}

export async function paymentsByCaller(tx, day) {
  const period = { gte: startOfAppDay(day), lt: startOfNextAppDay(day) };
  // Une commande vaut un colis. Rechercher les candidats du jour, puis leur
  // premier encaissement toutes dates confondues, y compris la veille.
  const orders = await tx.order.findMany({
    where: { statusHistory: { some: { ...paymentFilter, createdAt: period } } },
    select: {
      orderReference: true,
      statusHistory: {
        where: paymentFilter,
        select: { changedBy: true, newStatus: true, createdAt: true, comment: true },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      },
    },
    orderBy: { id: 'asc' },
  });
  const result = new Map();
  for (const order of orders) {
    const event = firstPayment(order.statusHistory);
    if (!event || event.createdAt < period.gte || event.createdAt >= period.lt) continue;
    const { amount } = event;
    // L'auteur du paiement peut différer de l'appelant actuellement affecté.
    if (!result.has(event.changedBy)) result.set(event.changedBy, emptyPayments());
    const payments = result.get(event.changedBy);
    const group = event.newStatus === 'EXPRESS' ? payments.express : payments.expedition;
    group.count++;
    group.amount += amount;
    payments.total += amount;
    payments.items.push({
      ref: order.orderReference, type: event.newStatus, amount, at: event.createdAt.toISOString(),
    });
  }
  for (const entry of result.values()) entry.items.sort((a, b) => a.at.localeCompare(b.at));
  return result;
}
