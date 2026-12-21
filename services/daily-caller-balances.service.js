import { paymentsByCaller } from './daily-caller-payments.service.js';

export const carryFrom = '2026-12-20';

// Chaque ligne décrit uniquement l'activité de sa date. Un reçu peut solder
// plusieurs jours, sans créer d'avance ni compenser le solde d'un collègue.
export function computeCarry(day, movements) {
  const byCaller = new Map();
  for (const { day: date, callerId, billed = 0, received = 0 } of movements) {
    if (date < carryFrom || date >= day || (!billed && !received)) continue;
    if (!byCaller.has(callerId)) byCaller.set(callerId, new Map());
    const days = byCaller.get(callerId);
    if (!days.has(date)) days.set(date, { billed: 0, received: 0 });
    const row = days.get(date);
    row.billed += billed;
    row.received += received;
  }
  const balances = new Map();
  for (const [id, days] of byCaller) {
    const carryDays = [];
    for (const date of [...days.keys()].sort()) {
      const { billed, received } = days.get(date);
      if (billed) carryDays.push({ day: date, amount: billed });
      let available = received;
      while (available > 0 && carryDays.length) {
        const oldest = carryDays[0];
        const paid = Math.min(available, oldest.amount);
        oldest.amount -= paid;
        available -= paid;
        if (!oldest.amount) carryDays.shift();
      }
    }
    const carryIn = carryDays.reduce((total, row) => total + row.amount, 0);
    if (carryIn) balances.set(id, { carryIn, carryDays });
  }
  return balances;
}

export async function loadCallerBalances(tx, day) {
  if (day <= carryFrom) {
    const { payments } = await paymentsByCaller(tx, day);
    return { payments, balances: new Map() };
  }

  // Ne charger des archives que les montants du jour, jamais le dû cumulé.
  // Le LEFT JOIN conserve aussi les dates clôturées sans aucun appelant.
  const archives = await tx.$queryRaw`
    SELECT c.day, (a.item->>'id')::int AS "callerId",
           a.item->'payments'->>'total' AS billed, a.item->>'amount' AS received
    FROM daily_closures c
    LEFT JOIN LATERAL jsonb_array_elements(c.snapshot->'callers') AS a(item) ON TRUE
    WHERE c.day >= ${carryFrom} AND c.day < ${day}`;
  const closed = new Set(archives.map(a => a.day));
  const { payments, past } = await paymentsByCaller(tx, day, carryFrom, closed);
  const receipts = await tx.dailyCallerTotal.findMany({
    where: { day: { gte: carryFrom, lt: day } },
    distinct: ['day', 'callerId'], orderBy: { id: 'desc' },
    select: { day: true, callerId: true, amount: true },
  });
  for (const { day, callerId, amount } of receipts) {
    if (!closed.has(day)) past.push({ day, callerId, received: amount });
  }
  for (const { day, callerId, billed, received } of archives) {
    if (callerId) past.push({ day, callerId, billed: Number(billed), received: Number(received) });
  }
  return { payments, balances: computeCarry(day, past) };
}
