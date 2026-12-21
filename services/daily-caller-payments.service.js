import { formatYmdInAppTz, startOfAppDay, startOfNextAppDay } from '../utils/appDayBounds.js';

// Forfait du point appelant, indépendant de l'acompte effectivement payé par le client.
const expressPerParcel = 1000;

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
    express: { count: 0, amount: 0, unitAmount: expressPerParcel },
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

export async function paymentsByCaller(tx, day, from = day, closedDays = new Set()) {
  // Une seule recherche pour les périodes encore ouvertes. Les montants des
  // jours clôturés viennent uniquement de leur instantané.
  const periods = [];
  let start = startOfAppDay(from);
  for (const closed of [...closedDays].sort()) {
    const end = startOfAppDay(closed);
    if (start < end) periods.push({ createdAt: { gte: start, lt: end } });
    start = startOfNextAppDay(closed);
  }
  periods.push({ createdAt: { gte: start, lt: startOfNextAppDay(day) } });
  // Un colis ne compte qu'à son premier encaissement, toutes dates confondues.
  const orders = await tx.order.findMany({
    where: { statusHistory: { some: { AND: [paymentFilter, { OR: periods }] } } },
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
  const past = [];
  for (const order of orders) {
    const event = firstPayment(order.statusHistory);
    if (!event) continue;
    const date = formatYmdInAppTz(event.createdAt);
    if (date < from || date > day || closedDays.has(date)) continue;
    // Une commande validée compte pour un colis, même si elle contient plusieurs articles.
    // Appliquer le même tarif au dû du jour et aux reports des journées ouvertes.
    const amount = event.newStatus === 'EXPRESS' ? expressPerParcel : event.amount;
    if (date < day) {
      past.push({ day: date, callerId: event.changedBy, billed: amount });
      continue;
    }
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
  return { payments: result, past };
}
