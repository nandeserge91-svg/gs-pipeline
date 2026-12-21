import test from 'node:test';
import assert from 'node:assert/strict';
import { deliveryLine, loadDailyDrivers } from '../services/daily-deliveries.service.js';

const day = '2026-12-21';
const start = new Date('2026-12-21T00:00:00Z');
const end = new Date('2026-12-22T00:00:00Z');
const before = new Date(+start - 1);
const late = new Date(+end - 1);
const driver = { id: 1, role: 'LIVREUR', prenom: 'Test', nom: 'Un' };
const other = { ...driver, id: 2, nom: 'Deux' };

function handover(id, orders, changes = {}) {
  return {
    deliveryListId: id, colisRemisConfirme: true, colisRemisAt: start, colisRemis: orders.length,
    colisRetourConfirme: false, colisRetourAt: null, colisRetour: 0,
    deliveryList: { deliverer: driver, orders },
    ...changes
  };
}

function order(id, changes = {}) {
  return {
    id, orderReference: 'T-' + id, produitNom: 'Article', montant: 7500, quantite: 3,
    deliveryType: 'LOCAL', status: 'ASSIGNEE', delivererId: driver.id,
    statusHistory: [], ...changes
  };
}

function delivered(id, changes = {}) {
  return order(id, { status: 'LIVREE', deliveredAt: late, ...changes });
}

// Simule les prédicats Prisma sur des dates réelles et vérifie qu'aucune
// donnée client n'est nécessaire au calcul.
function database(stocks, selected = day) {
  return {
    deliveryList: { findMany: async ({ where, select }) => {
      const midnight = new Date(selected + 'T00:00:00Z');
      assert.deepEqual(where, { date: { gte: midnight, lt: new Date(+midnight + 86400000) } });
      assert.doesNotMatch(JSON.stringify(select), /telephone|clientNom|clientAdresse/i);
      assert.equal(select.date, true);
      for (const key of ['id', 'delivererId', 'status', 'deliveryType', 'orderReference', 'produitNom',
        'montant', 'montantPaye', 'montantRestant', 'deliveredAt']) {
        assert.equal(select.orders.select[key], true, key);
      }
      const history = select.orders.select.statusHistory.where;
      assert.equal(history.newStatus, 'RETOURNE');
      assert.match(history.comment, /réceptionné physiquement/);
      return stocks.map(s => ({ ...s.deliveryList, id: s.deliveryListId, date: s.date ?? start, tourneeStock: s }))
        .filter(list => list.date >= where.date.gte && list.date < where.date.lt);
    } }
  };
}

test('jour Abidjan strict, sans lecture pour une date impossible', async () => {
  for (const wrong of ['2026-02-29', '21/12/2026', '2026-13-01', null]) {
    await assert.rejects(loadDailyDrivers({}, wrong), RangeError);
  }
  assert.deepEqual(await loadDailyDrivers(database([]), day), []);
});

test('tournée du 19 livrée le 21, montant dû uniquement le 19, sans doublon ni multiplication par la quantité', async () => {
  const earlierDay = '2026-12-19';
  const earlierDate = new Date(earlierDay + 'T09:00:00Z');
  const stock = handover(4, [order(1), order(2)]);
  const earlier = delivered(8, { delivererId: other.id, deliveredAt: start });
  const first = handover(2, [earlier], { date: earlierDate, colisRemisAt: before });
  first.deliveryList.deliverer = other;
  const records = [first, first, stock, stock, handover(3, [delivered(7)], { date: end })];
  assert.deepEqual(await loadDailyDrivers(database(records), day), [
    { id: 1, name: 'Test Un', given: 2, returned: 0, open: 2, tour: { given: 2, delivered: 0, remaining: 2 }, deliveries: [], warnings: [] }
  ]);
  assert.deepEqual(await loadDailyDrivers(database(records, earlierDay), earlierDay), [
    { id: 2, name: 'Test Deux', given: 1, returned: 0, open: 0, warnings: [],
      tour: { given: 1, delivered: 1, remaining: 0 },
      deliveries: [{ id: 8, ref: 'T-8', product: 'Article', amount: 7500, prepaid: 0, deliveryDay: day, tourDay: earlierDay }] }
  ]);
});

test('seules les commandes locales actuellement livrées de la tournée alimentent le dû', async () => {
  const today = delivered(2);
  const tomorrow = delivered(3, { deliveredAt: end });
  const corrected = delivered(4, { status: 'REFUSEE' });
  const expedition = delivered(5, { deliveryType: 'EXPEDITION', montantPaye: 7500 });
  const express = delivered(6, { deliveryType: 'EXPRESS', status: 'EXPRESS_LIVRE' });
  const [row] = await loadDailyDrivers(database([
    handover(1, [today, tomorrow, corrected]), handover(2, [expedition]), handover(3, [express])
  ]), day);
  assert.deepEqual(row.deliveries.map(o => o.id), [2, 3]);
  // L'expédition LIVREE reste dans les compteurs physiques de la tournée.
  assert.deepEqual(row.tour, { given: 5, delivered: 3, remaining: 2 });
  assert.deepEqual([row.given, row.returned, row.open], [5, 0, 2]);
});

test('un refus, une annulation et un retour déclaré par le livreur restent ouverts sans réception magasin', async () => {
  const noon = new Date('2026-12-21T12:00:00Z');
  const received = order(1, { status: 'RETOURNE', retourneAt: noon, statusHistory: [
    { changedBy: 12, createdAt: noon }, { changedBy: 13, createdAt: noon }
  ] });
  const declared = order(2, { status: 'RETOURNE', retourneAt: late, statusHistory: [{ changedBy: 1, createdAt: late }] });
  const refused = order(3, { status: 'REFUSEE' });
  const cancelled = order(4, { status: 'ANNULEE_LIVRAISON' });
  const partial = handover(1, [received, declared, refused, cancelled], { colisRetour: 2 });
  const [row] = await loadDailyDrivers(database([partial]), day);
  assert.deepEqual([row.returned, row.open], [1, 2]);
  assert.match(row.warnings.join(), /sans réception/);
  const closed = { ...partial, colisRetourAt: late, colisRetourConfirme: true, colisRetour: 4 };
  const [full] = await loadDailyDrivers(database([closed]), day);
  assert.deepEqual([full.returned, full.open], [4, 0]);
  const [later] = await loadDailyDrivers(database([{ ...closed, colisRetourAt: end }]), day);
  assert.deepEqual([later.returned, later.open], [4, 0]);
});

test('une clôture automatique par retour individuel ne confirme pas les déclarations du livreur', async () => {
  const declared = order(1, { status: 'RETOURNE', retourneAt: new Date(+start + 5000) });
  const received = order(2, { status: 'RETOURNE', retourneAt: late, statusHistory: [{ changedBy: 12, createdAt: late }] });
  const automatic = handover(1, [declared, received], { colisRetourAt: late, colisRetourConfirme: true, colisRetour: 2 });
  const [row] = await loadDailyDrivers(database([automatic]), day);
  assert.deepEqual([row.returned, row.open], [1, 0]);
  assert.match(row.warnings.join(), /sans réception/);
});

test('aucun reliquat négatif ni compensation entre tournées, même en cas de remise nulle', async () => {
  const [row] = await loadDailyDrivers(database([
    handover(1, [delivered(1)], { colisRemis: 0 }),
    handover(2, [order(2), order(3)], { colisRemis: 1 })
  ]), day);
  assert.deepEqual([row.given, row.open], [2, 1]);
  assert.match(row.warnings.join(), /0 colis confirmés/);
});

test('une remise sans colis rattaché ne crée ni ligne, ni alerte, ni créance', async () => {
  const [row] = await loadDailyDrivers(database([
    handover(1, [delivered(1)]),
    handover(2, [], { colisRemis: 3 }),
    handover(3, [order(3), order(4, { deliveryType: 'EXPRESS' })]),
    handover(4, []),
  ]), day);
  assert.deepEqual(row.warnings, []);
  assert.equal(row.given, 3);
  assert.equal(row.open, 2);
  assert.equal(row.deliveries.length, 1);
  assert.deepEqual(await loadDailyDrivers(database([
    handover(5, [], { colisRemis: 3 }),
    handover(6, [order(6, { status: 'VALIDEE' }), order(7, { status: 'ANNULEE' })])
  ]), day), []);
});

test('après un retrait partiel, seule la nouvelle tournée compte le colis réaffecté', async () => {
  const first = handover(1, [delivered(1), order(2)], { colisRemis: 3 });
  const second = handover(2, [delivered(3, { delivererId: other.id })]);
  second.deliveryList.deliverer = other;
  const [a, b] = await loadDailyDrivers(database([first, second]), day);
  assert.deepEqual(a.tour, { given: 2, delivered: 1, remaining: 1 });
  assert.deepEqual(b.tour, { given: 1, delivered: 1, remaining: 0 });
  assert.deepEqual(a.deliveries.map(o => o.id), [1]);
  assert.deepEqual(b.deliveries.map(o => o.id), [3]);
  assert.deepEqual([...a.warnings, ...b.warnings], []);
  const returned = { ...first, colisRetourConfirme: true, colisRetourAt: late, colisRetour: 1 };
  const [closed] = await loadDailyDrivers(database([returned, second]), day);
  assert.deepEqual([closed.returned, closed.open, closed.warnings], [1, 0, []]);
});

test('une seule avance explicite, même avec un solde, et aucun encaissement négatif', async () => {
  const orders = [
    delivered(4, { montantPaye: 10000 }),
    delivered(3, { montantPaye: -10, montant: 0 }),
    delivered(2, { montantRestant: 6000 }),
    delivered(1, { montantPaye: 1500, montantRestant: 6000 })
  ];
  const [row] = await loadDailyDrivers(database([handover(1, orders)]), day);
  assert.deepEqual(row.deliveries.map(o => [o.id, o.amount, o.prepaid]), [
    [1, 7500, 1500], [2, 7500, 0], [3, 0, 0], [4, 7500, 7500]
  ]);
  assert.match(row.warnings.join(), /plafonnée/);
  assert.match(row.warnings.join(), /solde enregistré incohérent/);
  assert.deepEqual(await loadDailyDrivers(database([handover(1, orders.reverse())]), day), [row]);
});

test('les anomalies de rattachement restent visibles, sans attribuer la dette à un autre livreur', async () => {
  const mixed = handover(1, [
    delivered(1), delivered(2, { delivererId: null }), delivered(3, { delivererId: other.id })
  ], { colisRemisConfirme: false });
  const admin = handover(2, [delivered(4, { delivererId: other.id })]);
  admin.deliveryList.deliverer = { ...other, role: 'ADMIN' };
  const [row, invalid] = await loadDailyDrivers(database([mixed, admin]), day);
  assert.deepEqual(row.deliveries.map(o => o.id), [1]);
  assert.match(row.warnings.join(), /sans remise confirmée/);
  assert.equal(row.warnings.filter(w => w.includes('montant exclu')).length, 2);
  assert.equal(invalid.deliveries.length, 0);
  assert.match(invalid.warnings.join(), /montant exclu/);
});

test('une livraison sans horodatage reste au jour de la tournée avec un avertissement', async () => {
  const item = delivered(9, { deliveredAt: null });
  const [row] = await loadDailyDrivers(database([handover(2, [item])]), day);
  assert.deepEqual(row.deliveries, [deliveryLine({ ...item, deliveryList: { date: start } }, [])]);
  assert.equal(row.deliveries[0].tourDay, day);
  assert.equal(row.deliveries[0].deliveryDay, null);
  assert.match(row.warnings.join(), /sans date/);
});
