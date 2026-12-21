import { createHash } from 'node:crypto';
import { loadDailyDrivers, deliveryLine } from './daily-deliveries.service.js';
import { emptyPayments } from './daily-caller-payments.service.js';
import { carryFrom, loadCallerBalances } from './daily-caller-balances.service.js';
import { startOfAppDay } from '../utils/appDayBounds.js';

const driverKinds = ['RECEIPT', 'DIRECT', 'DEDUCTION'];
const outflows = ['SHIPPING', 'NANDE', 'EXPENSE'];
const modes = ['Espèces', 'Wave', 'Orange Money', 'Mobile Money', 'Dépôt bancaire', 'Autre'];
const kinds = [...driverKinds, ...outflows, 'UTB', 'INCOME'];
// Espace d'UUID réservé aux déductions liées à un versement. L'identifiant
// unique du reçu permet de retrouver ses frais lors d'un nouvel envoi,
// indépendamment du texte de la note ou des autres déductions du livreur.
const feePrefix = '00000000-0000-8000-8000-';
const feeRequestId = receiptId => feePrefix + String(receiptId).padStart(12, '0');
const feeLabel = 'Frais de livraison';
// Début du suivi financier, borne incluse à minuit à Abidjan.
const trackingFrom = '2026-12-19';
const revision = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const sum = (rows, get) => rows.reduce((total, item) => total + get(item), 0);
const fullName = user => (user.prenom + ' ' + user.nom).trim();
const actorInfo = user => ({ actorId: user.id, actor: fullName(user) });

export class DailyPointError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function requireValid(ok, message, status) {
  if (!ok) throw new DailyPointError(message, status);
}

function validateDay(day, today) {
  const date = startOfAppDay(day);
  requireValid(date && date.toISOString().slice(0, 10) === day && day <= today,
    'Choisissez une date valide, au plus tard aujourd’hui à Abidjan.');
}

function validateTrackedDay(day, today) {
  validateDay(day, today);
  requireValid(day >= trackingFrom, 'Le suivi commence le 19 décembre 2026. Les dates antérieures sont en lecture seule.');
}

function field(value, length, required = false) {
  if (value === undefined && !required) return '';
  requireValid(typeof value === 'string' && value.trim().length <= length &&
    (!required || value.trim()) && !value.includes(String.fromCharCode(0)),
    'Vérifiez les champs obligatoires et la longueur de la saisie.');
  return value.trim();
}

function checkRevision(input, current) {
  requireValid(input.revision === current, 'Le point a changé. Vérifiez les montants actualisés avant de confirmer.', 409);
}

// Du lendemain de la tournée au jour courant inclus, à minuit à Abidjan.
export function driverReminderAge(day, today) {
  const start = startOfAppDay(day);
  const elapsed = Math.max(0, (startOfAppDay(today) - start) / 86400000);
  const sundays = Math.floor((start.getUTCDay() + elapsed) / 7);
  return elapsed - sundays;
}

function driverAmounts({ deliveries, entries }) {
  const gross = sum(deliveries, item => item.amount);
  const prepaid = sum(deliveries, item => item.prepaid);
  const subtotal = kind => sum(entries, e => e.kind === kind ? e.value : 0);
  const direct = subtotal('DIRECT');
  const deduction = subtotal('DEDUCTION');
  const paid = subtotal('RECEIPT');
  const due = gross - prepaid - direct - deduction;
  return { gross, prepaid, direct, deduction, due, paid, left: due - paid };
}

// Ne jamais affecter un surplus d'un livreur à la dette d'un autre.
export function calculatePoint(day, sources, entries, callers = []) {
  const drivers = new Map(sources.map(row => [row.id, { ...row, warnings: [...row.warnings], entries: [] }]));
  for (const e of entries) {
    if (e.day !== day || e.driverId == null) continue;
    // Une réaffectation dans le pipeline ne doit pas faire disparaître un versement déjà saisi.
    if (!drivers.has(e.driverId)) {
      drivers.set(e.driverId, {
        id: e.driverId, name: e.driverName, given: 0, returned: 0, open: 0,
        deliveries: [], entries: [], warnings: ['Écriture sans tournée ni livraison correspondante.'],
      });
    }
    drivers.get(e.driverId).entries.push(e);
  }
  const rows = [...drivers.values()].map(d => {
    const amounts = driverAmounts(d);
    if (amounts.due < 0) d.warnings.push('Les acomptes et déductions dépassent les livraisons. Vérifiez les commandes.');
    return { ...d, ...amounts };
  });
  // Les acomptes préexistants n'ont pas de date d'encaissement fiable. Seules
  // les entrées datées de ce journal alimentent la caisse de cette journée.
  const cash = entries.filter(e => e.booked === day && e.kind !== 'DEDUCTION');
  // Les totaux des appelants sont saisis à part. Ne pas reprendre les montants
  // des commandes, qui peuvent inclure le solde payé au retrait en agence.
  const callerTotal = sum(callers, c => c.amount);
  const totalIn = sum(cash, e => outflows.includes(e.kind) ? 0 : e.value) + callerTotal;
  const totalOut = sum(cash, e => outflows.includes(e.kind) ? e.value : 0);
  const point = {
    day, drivers: rows, due: sum(rows, r => r.due), paid: sum(rows, r => r.paid),
    left: sum(rows, r => Math.max(0, r.left)), excess: sum(rows, r => Math.max(0, -r.left)),
    callers, callerTotal, cash, totalIn, totalOut, net: totalIn - totalOut, warnings: [],
  };
  requireValid([point.due, point.paid, point.left, point.excess, callerTotal, totalIn, totalOut, point.net]
    .every(Number.isSafeInteger), 'Un montant est hors limites. Vérifiez les commandes.');
  // La comparaison automatique ne constitue pas une écriture de caisse.
  const manual = callers.filter(c => c.history?.length || c.amount)
    .map(({ id, amount, history }) => ({ id, amount, history })).sort((a, b) => a.id - b.id);
  return { ...point, revision: revision({ ...point, callers: manual }) };
}

function publicEntry({ requestId, actorId, beforeClose, ...e }) {
  if (e.kind === 'DEDUCTION' && (e.note === feeLabel || e.note.startsWith(feeLabel + ' · '))) {
    e.isDeliveryFee = true;
  }
  return { ...e, createdAt: e.createdAt.toISOString() };
}

function callerDue(payments, balance) {
  const { carryIn, carryDays } = balance ?? { carryIn: 0, carryDays: [] };
  const due = carryIn + (payments?.total ?? 0);
  requireValid(Number.isSafeInteger(due), 'Vérifiez les montants de cet appelant.');
  return { carryIn, carryDays, due };
}

async function loadDailyCallers(tx, day, includePayments) {
  const { payments, balances } = includePayments
    ? await loadCallerBalances(tx, day) : { payments: new Map(), balances: new Map() };
  const users = await tx.user.findMany({
    where: { role: 'APPELANT', OR: [{ actif: true }, { id: { in: [...payments.keys(), ...balances.keys()] } }] },
    select: { id: true, nom: true, prenom: true, actif: true },
    orderBy: [{ prenom: 'asc' }, { nom: 'asc' }, { id: 'asc' }],
  });
  const rows = new Map(users.map(u => [u.id, {
    id: u.id, name: fullName(u), active: u.actif, amount: 0, history: [],
    payments: payments.get(u.id) ?? emptyPayments(),
  }]));
  const versions = await tx.dailyCallerTotal.findMany({ where: { day }, orderBy: { id: 'desc' } });
  for (const { id, callerId, callerName, amount, actor, createdAt } of versions) {
    // Un changement de rôle ou la désactivation d'un compte ne retire pas sa recette.
    if (!rows.has(callerId)) rows.set(callerId, {
      id: callerId, name: callerName, active: false, history: [], payments: emptyPayments(),
    });
    const row = rows.get(callerId);
    if (!row.history.length) row.amount = amount;
    row.history.push({ id, amount, actor, createdAt: createdAt.toISOString() });
  }
  if (includePayments && day >= carryFrom) {
    for (const row of rows.values()) {
      const amounts = callerDue(row.payments, balances.get(row.id));
      Object.assign(row, amounts, { remaining: Math.max(0, amounts.due - row.amount) });
    }
  }
  return [...rows.values()];
}

async function openPoint(tx, day, includePayments = true) {
  const drivers = await loadDailyDrivers(tx, day);
  const ids = drivers.flatMap(d => d.deliveries.map(o => o.id));
  if (ids.length) {
    const previous = await tx.closedDelivery.findMany({ where: { orderId: { in: ids } } });
    const alreadyCounted = new Map(previous.map(row => [row.orderId, row.day]));
    for (const d of drivers) {
      d.deliveries = d.deliveries.filter(order => {
        if (!alreadyCounted.has(order.id)) return true;
        d.warnings.push(order.ref + ' déjà comptabilisée le ' + alreadyCounted.get(order.id) + ', montant exclu.');
        return false;
      });
    }
  }
  // Les versements affectés à la tournée et ceux reçus en caisse le jour
  // sélectionné peuvent différer. Une même écriture ne ressort qu'une fois.
  const entries = await tx.dailyEntry.findMany({
    where: { OR: [{ booked: day }, { day }] }, orderBy: { id: 'asc' },
  });
  return calculatePoint(day, drivers, entries.map(publicEntry), await loadDailyCallers(tx, day, includePayments));
}

// Ces relances sont indépendantes de la date affichée. Une clôture fait passer
// le solde dans les dettes, sans l'ajouter aux tournées d'une autre journée.
async function listOverdueDrivers(tx, today) {
  if (!driverReminderAge(trackingFrom, today)) return [];
  const orders = await tx.$queryRaw`
    SELECT l."date" AS "tourDate", l."delivererId" AS "driverId", u."prenom", u."nom",
           o."id", o."montant", o."montantPaye"
      FROM "delivery_lists" l
      JOIN "orders" o ON o."deliveryListId" = l."id" AND o."delivererId" = l."delivererId"
      JOIN "users" u ON u."id" = l."delivererId"
     WHERE l."date" >= ${startOfAppDay(trackingFrom)} AND l."date" < ${startOfAppDay(today)}
       AND o."deliveryType" = 'LOCAL' AND o."status" = 'LIVREE' AND u."role" = 'LIVREUR'
       AND NOT EXISTS (SELECT 1 FROM daily_closures c WHERE c.day = to_char(l."date", 'YYYY-MM-DD'))
       AND NOT EXISTS (SELECT 1 FROM closed_deliveries cd WHERE cd."orderId" = o."id")`;
  const groups = new Map();
  const dates = new Set();
  const key = (day, id) => day + '/' + id;
  for (const order of orders) {
    const day = order.tourDate.toISOString().slice(0, 10);
    const id = key(day, order.driverId);
    if (!groups.has(id)) {
      const age = driverReminderAge(day, today);
      if (!age) continue;
      dates.add(day);
      groups.set(id, {
        day, driverId: order.driverId, driverName: fullName(order), age, deliveries: [], entries: [],
      });
    }
    groups.get(id).deliveries.push(deliveryLine(order, []));
  }
  if (!dates.size) return [];
  const payments = await tx.dailyEntry.groupBy({
    by: ['day', 'driverId', 'kind'], _sum: { value: true },
    where: { day: { in: [...dates] }, driverId: { not: null }, kind: { in: driverKinds } },
  });
  for (const payment of payments) {
    groups.get(key(payment.day, payment.driverId))?.entries.push({ kind: payment.kind, value: payment._sum.value });
  }
  const overdue = [];
  for (const group of groups.values()) {
    const { due, paid, left } = driverAmounts(group);
    const { day, driverId, driverName, age } = group;
    if (left > 0) overdue.push({ day, driverId, driverName, due, paid, left, age });
  }
  return overdue.sort((a, b) => a.day.localeCompare(b.day) || a.driverId - b.driverId);
}

// Les livraisons confirmées après clôture restent dues sur la tournée initiale.
// Elles sont calculées en lecture seule et figées au premier règlement associé.
// La clé primaire de closed_deliveries empêche une double imputation.
async function listDebts(tx, today) {
  const groups = new Map();
  const key = (day, driverId) => day + '/' + driverId;
  function group(day, driverId, driverName) {
    const k = key(day, driverId);
    if (!groups.has(k)) groups.set(k, {
      day, driverId, driverName, initial: 0, entries: [], lateDeliveries: [],
    });
    return groups.get(k);
  }
  const rows = await tx.dailyDebt.findMany({ where: { day: { gte: trackingFrom } } });
  for (const r of rows) group(r.day, r.driverId, r.driverName).initial = Number(r.initial);

  // Une seule lecture pour toutes les tournées clôturées. Les dates Prisma
  // sont stockées en UTC, identique au jour calendaire d'Abidjan.
  const pending = await tx.$queryRaw`
    SELECT c."day", l."date" AS "tourDate", l."delivererId" AS "driverId",
           u."prenom", u."nom", o."id", o."orderReference", o."produitNom",
           o."montant", o."montantPaye", o."montantRestant", o."deliveredAt"
      FROM "daily_closures" c
      JOIN "delivery_lists" l ON l."date" >= c."day"::date
                               AND l."date" < c."day"::date + INTERVAL '1 day'
      JOIN "orders" o ON o."deliveryListId" = l."id" AND o."delivererId" = l."delivererId"
      JOIN "users" u ON u."id" = l."delivererId"
      LEFT JOIN "closed_deliveries" cd ON cd."orderId" = o."id"
     WHERE c."day" >= ${trackingFrom} AND cd."orderId" IS NULL
       AND o."deliveryType" = 'LOCAL' AND o."status" = 'LIVREE' AND u."role" = 'LIVREUR'
  `;
  for (const o of pending) {
    const line = deliveryLine({ ...o, deliveryList: { date: o.tourDate } }, []);
    if (line.amount <= line.prepaid) continue;
    const g = group(o.day, o.driverId, (o.prenom + ' ' + o.nom).trim());
    g.lateDeliveries.push({ ...line, tourDay: o.day });
  }
  const recorded = await tx.$queryRaw`
    SELECT "day", "supplement" FROM "closed_deliveries"
    WHERE "day" >= ${trackingFrom} AND "supplement" IS NOT NULL
  `;
  for (const { day, supplement: s } of recorded) {
    group(day, s.driverId, s.driverName).lateDeliveries.push(s.line);
  }
  if (!groups.size) return [];

  const payments = await tx.dailyEntry.findMany({
    where: {
      day: { gte: trackingFrom }, kind: 'RECEIPT',
      booked: { gt: tx.dailyEntry.fields.day }, beforeClose: false,
    },
    orderBy: [{ booked: 'asc' }, { id: 'asc' }],
  });
  for (const p of payments) groups.get(key(p.day, p.driverId))?.entries.push(publicEntry(p));
  return [...groups.values()].map(g => {
    g.lateDeliveries.sort((a, b) => a.id - b.id);
    const supplement = sum(g.lateDeliveries, o => o.amount - o.prepaid);
    const left = g.initial + supplement - sum(g.entries, e => e.value);
    const age = Math.floor((Date.parse(today) - Date.parse(g.day)) / 86400000);
    return {
      ...g, supplement, left, age, businessAge: driverReminderAge(g.day, today),
      revision: revision([g.day, g.driverId, g.initial, g.entries.map(e => e.id),
        g.lateDeliveries.map(o => [o.id, o.amount, o.prepaid])]),
    };
  }).sort((a, b) => a.day.localeCompare(b.day) || a.driverId - b.driverId);
}

export async function readDailyPoint(tx, day, today) {
  validateDay(day, today);
  if (day < trackingFrom) {
    // L'historique opérationnel reste lisible sans inventer de restes à payer.
    const sources = await loadDailyDrivers(tx, day);
    const history = calculatePoint(day, sources, []);
    return {
      ...history, today, trackingFrom, due: 0, left: 0,
      drivers: history.drivers.map(d => ({ ...d, due: 0, left: 0 })),
      closure: null, debts: [], archives: [], overdueDrivers: [],
    };
  }
  const closed = await tx.dailyClosure.findUnique({ where: { day } });
  const point = closed?.snapshot ?? await openPoint(tx, day);
  const archives = await tx.dailyClosure.findMany({
    where: { day: { gte: trackingFrom } },
    select: { day: true, verified: true }, orderBy: { day: 'desc' },
  });
  const warnings = [...point.warnings];
  const debts = archives.length ? await listDebts(tx, today) : [];
  if (closed) {
    // Un changement opérationnel après la clôture est signalé sans réécrire le bilan.
    const current = await loadDailyDrivers(tx, day);
    const amounts = rows => rows.flatMap(d => d.deliveries.map(o =>
      [o.id, d.id, o.amount, o.prepaid])).sort((a, b) => a[0] - b[0]);
    const expected = [...point.drivers, ...debts.filter(d => d.day === day)
      .map(d => ({ id: d.driverId, deliveries: d.lateDeliveries }))];
    if (JSON.stringify(amounts(current)) !== JSON.stringify(amounts(expected))) {
      warnings.push('Les livraisons ont changé depuis la clôture. Rapprochez les commandes du bilan figé.');
    }
  }
  return {
    ...point, today, trackingFrom, warnings,
    callers: point.callers ?? [], callerTotal: point.callerTotal ?? 0,
    closure: closed ? {
      note: closed.note, actor: closed.actor, createdAt: closed.createdAt, verified: Number(closed.verified),
    } : null,
    archives: archives.map(c => ({ day: c.day, net: Number(c.verified) })),
    debts, overdueDrivers: await listOverdueDrivers(tx, today),
  };
}

function validateRequestId(requestId) {
  requireValid(typeof requestId === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(requestId),
    'Identifiant de saisie manquant ou incorrect.');
}

const validId = id => Number.isInteger(id) && id > 0 && id <= 2147483647;

// La vue des appelants reste disponible pour les versions antérieures de l’interface.
export async function readCallerSheet(tx, day, today) {
  validateTrackedDay(day, today);
  const closed = await tx.dailyClosure.findUnique({ where: { day }, select: { snapshot: true } });
  const callers = closed ? closed.snapshot.callers ?? [] : await loadDailyCallers(tx, day, true);
  return { day, today, trackingFrom, callers, closed: !!closed };
}

export async function saveCallerTotal(tx, input, user, today) {
  const { day, callerId, amount, previousId, requestId } = input;
  validateTrackedDay(day, today);
  validateRequestId(requestId);
  requireValid(validId(callerId) && (previousId === null || validId(previousId)), 'Appelant ou version incorrecte.');
  requireValid(Number.isInteger(amount) && amount >= 0 && amount <= 999999999,
    'Saisissez un montant entier de 0 à 999 999 999 FCFA.');
  const data = { day, callerId, amount, previousId, requestId: requestId.toLowerCase() };
  const old = await tx.dailyCallerTotal.findUnique({ where: { requestId: data.requestId } });
  if (old) {
    requireValid(old.actorId === user.id && Object.keys(data).every(key => old[key] === data[key]),
      'Cette référence correspond déjà à une autre saisie.', 409);
    return { id: old.id };
  }
  const closed = await tx.dailyClosure.findUnique({ where: { day }, select: { day: true } });
  requireValid(!closed, 'La caisse de cette journée est clôturée.', 409);
  const caller = await tx.user.findUnique({
    where: { id: callerId }, select: { nom: true, prenom: true, actif: true, role: true },
  });
  requireValid(caller?.actif && caller.role === 'APPELANT', 'Sélectionnez un appelant actif.');
  const latest = await tx.dailyCallerTotal.findFirst({
    where: { day, callerId }, orderBy: { id: 'desc' }, select: { id: true },
  });
  requireValid(previousId === (latest?.id ?? null), 'Le total de cet appelant a changé. Vérifiez la dernière saisie.', 409);
  // Une correction remplace le reçu entier. Comparer au dû avant ce reçu,
  // recalculé côté serveur même si le client n'envoie aucun montant attendu.
  const { payments, balances } = await loadCallerBalances(tx, day);
  const { due, carryIn } = callerDue(payments.get(callerId), balances.get(callerId));
  requireValid(input.expectedCarryIn === undefined || input.expectedCarryIn === carryIn,
    'Le report de cet appelant a changé. Vérifiez le nouveau montant dû avant de confirmer.', 409);
  requireValid(input.expectedDue === undefined || input.expectedDue === due,
    'Le montant dû par cet appelant a changé. Vérifiez le nouveau total avant de confirmer.', 409);
  requireValid(amount >= due, `Le versement de cet appelant doit être d’au moins ${due.toLocaleString('fr-FR')} FCFA.`);
  return tx.dailyCallerTotal.create({
    data: { ...data, callerName: fullName(caller), ...actorInfo(user) }, select: { id: true },
  });
}

function validatedEntry(input, today) {
  const { day, booked, kind, driverId, value, requestId, deliveryFee } = input;
  validateTrackedDay(day, today);
  validateTrackedDay(booked, today);
  validateRequestId(requestId);
  requireValid(!requestId.startsWith(feePrefix), 'Identifiant réservé aux frais de livraison.');
  requireValid(kinds.includes(kind), 'Nature de l’écriture inconnue.');
  requireValid(driverKinds.includes(kind)
    ? validId(driverId)
    : driverId == null, 'Livreur invalide pour cette opération.');
  requireValid(booked === day || (['RECEIPT', 'DIRECT'].includes(kind) && booked > day), 'Date de réception incorrecte.');
  if (deliveryFee !== undefined) {
    requireValid(kind === 'RECEIPT' && booked === day,
      'Les frais de livraison ne sont possibles que sur le versement du livreur dans la journée ouverte.');
    requireValid(Number.isSafeInteger(deliveryFee) && deliveryFee >= 0 && deliveryFee <= 999999999,
      'Montant des frais de livraison incorrect.');
  }
  const feeOnly = value === 0 && deliveryFee > 0;
  requireValid(Number.isSafeInteger(value) && (value >= 1 || feeOnly) && value <= 999999999,
    'Saisissez un montant entier positif en FCFA.');
  const isPayment = kind === 'RECEIPT' || kind === 'DIRECT';
  // En saisie rapide, le livreur et l'auteur sont déjà identifiés. Ne pas
  // inventer un mode de paiement ou un bénéficiaire pour compléter la fiche.
  const detailed = isPayment && (input.receiver !== undefined || input.mode !== undefined);
  requireValid(!isPayment || detailed || booked === day,
    'Le versement doit être enregistré dans la caisse du point sélectionné. Actualisez le point.');
  const receiver = detailed ? field(input.receiver, 80, true) : '';
  const mode = detailed ? field(input.mode, 32, true) : '';
  requireValid(!detailed || modes.includes(mode), 'Mode de versement invalide.');
  const note = field(input.note, 250, ['DIRECT', 'DEDUCTION', 'INCOME', 'EXPENSE'].includes(kind));
  const entry = { requestId: requestId.toLowerCase(), day, booked, driverId: driverId ?? null, kind, value, receiver, mode, note };
  if (!feeOnly) return entry;
  // Zéro reçu : seule la déduction est réelle. Aucune ligne à zéro en caisse.
  return {
    ...entry, kind: 'DEDUCTION', value: deliveryFee, receiver: '', mode: '',
    note: field(note ? feeLabel + ' · ' + note : feeLabel, 250),
  };
}

async function checkRepayment(tx, entry, input, today) {
  const { day, driverId } = entry;
  requireValid(entry.kind === 'RECEIPT', 'Cette tournée est clôturée. Enregistrez un règlement de dette.', 409);
  const current = (await listDebts(tx, today)).find(d => d.day === day && d.driverId === driverId);
  requireValid(current, 'Aucune dette clôturée pour ce livreur à cette date.', 409);
  checkRevision(input, current.revision);
  requireValid(entry.value <= current.left, 'Le règlement dépasse la dette restante.');
  if (current.lateDeliveries.length) {
    await tx.closedDelivery.createMany({
      data: current.lateDeliveries.map(line => ({
        day, orderId: line.id, supplement: { driverId, driverName: current.driverName, line },
      })),
      skipDuplicates: true,
    });
  }
  return current.driverName;
}

export async function addDailyEntry(tx, input, user, today) {
  const entry = validatedEntry(input, today);
  const fee = entry.kind === 'RECEIPT' ? input.deliveryFee ?? 0 : 0;
  const old = await tx.dailyEntry.findUnique({ where: { requestId: entry.requestId } });
  if (old) {
    requireValid(old.actorId === user.id && Object.keys(entry).every(k => entry[k] === old[k]),
      'Cette référence correspond déjà à une autre saisie.', 409);
    if (old.kind === 'RECEIPT' && old.day === old.booked) {
      const linkedFee = await tx.dailyEntry.findUnique({
        where: { requestId: feeRequestId(old.id) }, select: { value: true },
      });
      requireValid((linkedFee?.value ?? 0) === fee,
        'Le traitement de l’écart diffère du versement déjà enregistré.', 409);
    }
    return { id: old.id };
  }
  const closed = await tx.dailyClosure.findUnique({ where: { day: entry.booked }, select: { day: true } });
  requireValid(!closed, 'La caisse de cette journée est clôturée.', 409);
  let driverName = '';
  const originClosed = entry.booked !== entry.day && await tx.dailyClosure.findUnique({
    where: { day: entry.day }, select: { day: true },
  });
  if (originClosed) {
    driverName = await checkRepayment(tx, entry, input, today);
  } else {
    const point = await openPoint(tx, entry.day, false);
    checkRevision(input, point.revision);
    if (entry.driverId) {
      const driver = point.drivers.find(d => d.id === entry.driverId);
      requireValid(driver && driver.left > 0, 'Ce livreur n’a aucun solde à remettre pour ce jour.');
      requireValid(!fee || fee <= driver.left - entry.value,
        'Les frais de livraison dépassent le solde disponible après le versement.');
      requireValid(entry.value <= driver.left || (entry.kind === 'RECEIPT' && entry.note),
        'Montant supérieur au reste dû. Seul un surplus de versement justifié est accepté.');
      driverName = driver.name;
    }
  }
  const data = { ...entry, driverName, beforeClose: !originClosed, ...actorInfo(user) };
  const receipt = await tx.dailyEntry.create({ data, select: { id: true } });
  if (fee) {
    // Même transaction que le reçu. Les frais réduisent le solde sans mouvement de caisse.
    await tx.dailyEntry.create({
      data: {
        ...data, requestId: feeRequestId(receipt.id), kind: 'DEDUCTION', value: fee,
        mode: '', receiver: '', note: `${feeLabel} · Versement n°${receipt.id}`,
      },
    });
  }
  return receipt;
}

export async function closeDailyPoint(tx, input, user, today) {
  const { day, verified } = input;
  validateTrackedDay(day, today);
  const prior = await tx.dailyClosure.findUnique({ where: { day }, select: { day: true } });
  requireValid(!prior, 'Cette journée est déjà clôturée.', 409);
  const point = await openPoint(tx, day);
  checkRevision(input, point.revision);
  requireValid(Number.isSafeInteger(verified) && point.net === verified,
    'Écart de caisse. Vérifiez le net constaté et les mouvements du jour.');
  requireValid(point.drivers.every(d => d.due >= 0), 'Corrigez les montants incohérents avant la clôture.');
  const note = field(input.note, 250);
  const exceptions = point.left || point.excess || point.warnings.length ||
    point.drivers.some(d => d.open || d.warnings.length);
  requireValid(!exceptions || note, 'Justifiez les soldes ou les anomalies avant de clôturer.');
  const debts = point.drivers.filter(d => d.left > 0).map(d =>
    ({ day, driverId: d.id, driverName: d.name, initial: BigInt(d.left) }));
  const deliveries = point.drivers.flatMap(d => d.deliveries.map(o => ({ day, orderId: o.id })));
  await tx.dailyClosure.create({ data: {
    day, verified: BigInt(verified), snapshot: point, note, ...actorInfo(user),
  } });
  if (debts.length) await tx.dailyDebt.createMany({ data: debts });
  if (deliveries.length) await tx.closedDelivery.createMany({ data: deliveries });
  return { day, net: point.net, debts: debts.length };
}
