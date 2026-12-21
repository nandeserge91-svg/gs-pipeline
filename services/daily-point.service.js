import { createHash } from 'node:crypto';
import { loadDailyDrivers } from './daily-deliveries.service.js';
import { startOfAppDay } from '../utils/appDayBounds.js';

const driverKinds = ['RECEIPT', 'DIRECT', 'DEDUCTION'];
const outflows = ['SHIPPING', 'NANDE', 'EXPENSE'];
const modes = ['Espèces', 'Wave', 'Orange Money', 'Mobile Money', 'Dépôt bancaire', 'Autre'];
const kinds = [...driverKinds, ...outflows, 'UTB', 'INCOME'];
// Début du suivi financier, borne incluse à minuit à Abidjan.
const trackingFrom = '2026-12-19';
const revision = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const sum = (rows, get) => rows.reduce((total, item) => total + get(item), 0);
const actorInfo = user => ({ actorId: user.id, actor: (user.prenom + ' ' + user.nom).trim() });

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

// Ne jamais affecter un surplus d'un livreur à la dette d'un autre.
export function calculatePoint(day, sources, entries) {
  const drivers = new Map(sources.map(row => [row.id, { ...row, warnings: [...row.warnings], entries: [] }]));
  for (const e of entries) {
    if (e.day !== day || e.booked !== day || e.driverId == null) continue;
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
    const gross = sum(d.deliveries, item => item.amount);
    const prepaid = sum(d.deliveries, item => item.prepaid);
    const subtotal = kind => sum(d.entries, e => e.kind === kind ? e.value : 0);
    const direct = subtotal('DIRECT');
    const deduction = subtotal('DEDUCTION');
    const paid = subtotal('RECEIPT');
    const due = gross - prepaid - direct - deduction;
    if (due < 0) d.warnings.push('Les acomptes et déductions dépassent les livraisons. Vérifiez les commandes.');
    return { ...d, gross, prepaid, direct, deduction, due, paid, left: due - paid };
  });
  // Les acomptes préexistants n'ont pas de date d'encaissement fiable. Seules
  // les entrées datées de ce journal alimentent la caisse de cette journée.
  const cash = entries.filter(e => e.booked === day && e.kind !== 'DEDUCTION');
  const totalIn = sum(cash, e => outflows.includes(e.kind) ? 0 : e.value);
  const totalOut = sum(cash, e => outflows.includes(e.kind) ? e.value : 0);
  const point = {
    day, drivers: rows, due: sum(rows, r => r.due), paid: sum(rows, r => r.paid),
    left: sum(rows, r => Math.max(0, r.left)), excess: sum(rows, r => Math.max(0, -r.left)),
    cash, totalIn, totalOut, net: totalIn - totalOut, warnings: [],
  };
  requireValid([point.due, point.paid, point.left, point.excess, totalIn, totalOut, point.net]
    .every(Number.isSafeInteger), 'Un montant est hors limites. Vérifiez les commandes.');
  return { ...point, revision: revision(point) };
}

function publicEntry({ requestId, actorId, ...e }) {
  return { ...e, createdAt: e.createdAt.toISOString() };
}

async function openPoint(tx, day) {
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
  const entries = await tx.dailyEntry.findMany({ where: { booked: day }, orderBy: { id: 'asc' } });
  return calculatePoint(day, drivers, entries.map(publicEntry));
}

function debtDetail(debt, entries, today) {
  const initial = Number(debt.initial);
  const left = initial - sum(entries, e => e.value);
  return {
    ...debt, initial, left, entries,
    age: Math.floor((Date.parse(today) - Date.parse(debt.day)) / 86400000),
    revision: revision([debt.day, debt.driverId, initial, entries.map(e => e.id)]),
  };
}

async function listDebts(tx, today) {
  const rows = await tx.dailyDebt.findMany({
    where: { day: { gte: trackingFrom } }, orderBy: [{ day: 'asc' }, { driverId: 'asc' }],
  });
  if (!rows.length) return [];
  const payments = await tx.dailyEntry.findMany({
    where: { day: { gte: trackingFrom }, kind: 'RECEIPT', booked: { gt: tx.dailyEntry.fields.day } },
    orderBy: [{ booked: 'asc' }, { id: 'asc' }],
  });
  const byOrigin = new Map();
  for (const p of payments) {
    const key = p.day + '/' + p.driverId;
    if (!byOrigin.has(key)) byOrigin.set(key, []);
    byOrigin.get(key).push(publicEntry(p));
  }
  return rows.map(d => debtDetail(d, byOrigin.get(d.day + '/' + d.driverId) || [], today));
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
      closure: null, debts: [], archives: [],
    };
  }
  const closed = await tx.dailyClosure.findUnique({ where: { day } });
  const point = closed?.snapshot ?? await openPoint(tx, day);
  const archives = await tx.dailyClosure.findMany({
    where: { day: { gte: trackingFrom } },
    select: { day: true, verified: true }, orderBy: { day: 'desc' },
  });
  const warnings = [...point.warnings];
  if (closed) {
    // Un changement opérationnel après la clôture est signalé sans réécrire le bilan.
    const current = await loadDailyDrivers(tx, day);
    const amounts = rows => rows.flatMap(d =>
      d.deliveries.map(o => [o.id, d.id, o.amount, o.prepaid]));
    if (JSON.stringify(amounts(current)) !== JSON.stringify(amounts(point.drivers))) {
      warnings.push('Les livraisons ont changé depuis la clôture. Rapprochez les commandes du bilan figé.');
    }
  }
  return {
    ...point, today, trackingFrom, warnings,
    closure: closed ? {
      note: closed.note, actor: closed.actor, createdAt: closed.createdAt, verified: Number(closed.verified),
    } : null,
    archives: archives.map(c => ({ day: c.day, net: Number(c.verified) })),
    debts: await listDebts(tx, today),
  };
}

function validatedEntry(input, today) {
  const { day, booked, kind, driverId, value, requestId } = input;
  validateTrackedDay(day, today);
  validateTrackedDay(booked, today);
  requireValid(typeof requestId === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(requestId),
    'Identifiant de saisie manquant ou incorrect.');
  requireValid(kinds.includes(kind), 'Nature de l’écriture inconnue.');
  requireValid(driverKinds.includes(kind)
    ? Number.isSafeInteger(driverId) && driverId > 0 && driverId <= 2147483647
    : driverId == null, 'Livreur invalide pour cette opération.');
  requireValid(booked === day || (kind === 'RECEIPT' && booked > day), 'Date de réception incorrecte.');
  requireValid(Number.isSafeInteger(value) && value >= 1 && value <= 999999999,
    'Saisissez un montant entier positif en FCFA.');
  const isPayment = kind === 'RECEIPT' || kind === 'DIRECT';
  const receiver = isPayment ? field(input.receiver, 80, true) : '';
  const mode = isPayment ? field(input.mode, 32, true) : '';
  requireValid(!isPayment || modes.includes(mode), 'Mode de versement invalide.');
  const note = field(input.note, 250, ['DIRECT', 'DEDUCTION', 'INCOME', 'EXPENSE'].includes(kind));
  return { requestId: requestId.toLowerCase(), day, booked, driverId: driverId ?? null, kind, value, receiver, mode, note };
}

async function checkRepayment(tx, entry, input, today) {
  const { day, driverId } = entry;
  const debt = await tx.dailyDebt.findUnique({ where: { day_driverId: { day, driverId } } });
  requireValid(debt, 'Aucune dette clôturée pour ce livreur à cette date.', 409);
  const history = await tx.dailyEntry.findMany({
    where: { day, driverId, kind: 'RECEIPT', booked: { gt: day } },
    orderBy: [{ booked: 'asc' }, { id: 'asc' }],
  });
  const current = debtDetail(debt, history.map(publicEntry), today);
  checkRevision(input, current.revision);
  requireValid(entry.value <= current.left, 'Le règlement dépasse la dette restante.');
  return debt.driverName;
}

export async function addDailyEntry(tx, input, user, today) {
  const entry = validatedEntry(input, today);
  const old = await tx.dailyEntry.findUnique({ where: { requestId: entry.requestId } });
  if (old) {
    requireValid(old.actorId === user.id && Object.keys(entry).every(k => entry[k] === old[k]),
      'Cette référence correspond déjà à une autre saisie.', 409);
    return { id: old.id };
  }
  const closed = await tx.dailyClosure.findUnique({ where: { day: entry.booked }, select: { day: true } });
  requireValid(!closed, 'La caisse de cette journée est clôturée.', 409);
  let driverName = '';
  if (entry.booked !== entry.day) {
    driverName = await checkRepayment(tx, entry, input, today);
  } else {
    const point = await openPoint(tx, entry.day);
    checkRevision(input, point.revision);
    if (entry.driverId) {
      const driver = point.drivers.find(d => d.id === entry.driverId);
      requireValid(driver && driver.left > 0, 'Ce livreur n’a aucun solde à remettre pour ce jour.');
      requireValid(entry.value <= driver.left || (entry.kind === 'RECEIPT' && entry.note),
        'Montant supérieur au reste dû. Seul un surplus de versement justifié est accepté.');
      driverName = driver.name;
    }
  }
  return tx.dailyEntry.create({ data: { ...entry, driverName, ...actorInfo(user) }, select: { id: true } });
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
