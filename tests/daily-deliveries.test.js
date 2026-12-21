import test from 'node:test';
import assert from 'node:assert/strict';
import { loadDailyDrivers } from '../services/daily-deliveries.service.js';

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
    deliveryType: 'LOCAL', status: 'ASSIGNEE', deliverer: driver, delivererId: driver.id,
    statusHistory: [], ...changes
  };
}

function delivered(id, changes = {}) {
  return order(id, {
    status: 'LIVREE', deliveredAt: late, deliveryList: { deliverer: driver, tourneeStock: {
      colisRemisConfirme: true, colisRemisAt: start, colisRemis: 1
    } }, ...changes
  });
}

// Simule les prédicats Prisma sur des dates réelles et vérifie qu'aucune
// donnée client n'est nécessaire au calcul.
function database(stocks, orders) {
  return {
    tourneeStock: { findMany: async ({ where, select }) => {
      assert.deepEqual(where, { colisRemisConfirme: true, colisRemisAt: { gte: start, lt: end } });
      assert.doesNotMatch(JSON.stringify(select), /telephone|clientNom|clientAdresse/i);
      const history = select.deliveryList.select.orders.select.statusHistory.where;
      assert.equal(history.newStatus, 'RETOURNE');
      assert.match(history.comment, /réceptionné physiquement/);
      assert.deepEqual(history.createdAt, where.colisRemisAt);
      return stocks.filter(s => s.colisRemisConfirme && s.colisRemisAt >= start && s.colisRemisAt < end);
    } },
    order: { findMany: async ({ where, select }) => {
      assert.deepEqual(where, { status: 'LIVREE', deliveryType: 'LOCAL', deliveredAt: { gte: start, lt: end } });
      assert.doesNotMatch(JSON.stringify(select), /telephone|clientNom|clientAdresse/i);
      return orders.filter(o => o.status === where.status && o.deliveryType === where.deliveryType &&
        o.deliveredAt >= start && o.deliveredAt < end);
    } }
  };
}

test('jour Abidjan strict, sans lecture pour une date impossible', async () => {
  for (const wrong of ['2026-02-29', '21/12/2026', '2026-13-01', null]) {
    await assert.rejects(loadDailyDrivers({}, wrong), RangeError);
  }
  assert.deepEqual(await loadDailyDrivers(database([], []), day), []);
});

test('remise seule et livraison d’une tournée antérieure, sans doublon ni multiplication par la quantité', async () => {
  const stock = handover(4, [order(1), order(2)]);
  const earlier = delivered(8, {
    deliverer: other, delivererId: other.id, deliveredAt: start,
    deliveryList: { deliverer: other, tourneeStock: { colisRemis: 1, colisRemisConfirme: true, colisRemisAt: before } }
  });
  const results = await loadDailyDrivers(database([
    handover(1, [order(6)], { colisRemisConfirme: false }),
    handover(2, [earlier], { colisRemisAt: before }), stock, stock,
    handover(3, [order(7)], { colisRemisAt: end })
  ], [earlier, earlier]), day);
  assert.deepEqual(results, [
    { id: 1, name: 'Test Un', given: 2, returned: 0, open: 2, deliveries: [], warnings: [] },
    { id: 2, name: 'Test Deux', given: 0, returned: 0, open: 0, warnings: [],
      deliveries: [{ id: 8, ref: 'T-8', product: 'Article', amount: 7500, prepaid: 0 }] }
  ]);
});

test('le statut courant reste nécessaire, seuls les flux locaux livrés dans la journée sont encaissables', async () => {
  const today = delivered(2);
  const tomorrow = delivered(3, { deliveredAt: end });
  const corrected = delivered(4, { status: 'REFUSEE' });
  const expedition = delivered(5, { deliveryType: 'EXPEDITION' });
  const express = delivered(6, { deliveryType: 'EXPRESS', status: 'EXPRESS_LIVRE' });
  const [row] = await loadDailyDrivers(database([
    handover(1, [today, tomorrow, corrected]), handover(2, [expedition]), handover(3, [express])
  ], [today, tomorrow, corrected, expedition, express, delivered(7, { deliveredAt: before })]), day);
  assert.deepEqual(row.deliveries.map(o => o.id), [2]);
  assert.deepEqual([row.given, row.returned, row.open], [3, 0, 2]);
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
  const [row] = await loadDailyDrivers(database([partial], []), day);
  assert.deepEqual([row.returned, row.open], [1, 3]);
  assert.match(row.warnings.join(), /sans réception/);
  const closed = { ...partial, colisRetourAt: late, colisRetourConfirme: true, colisRetour: 4 };
  const [full] = await loadDailyDrivers(database([closed], []), day);
  assert.deepEqual([full.returned, full.open], [4, 0]);
  const [later] = await loadDailyDrivers(database([{ ...closed, colisRetourAt: end }], []), day);
  assert.deepEqual([later.returned, later.open], [1, 3]);
});

test('une clôture automatique par retour individuel ne confirme pas les déclarations du livreur', async () => {
  const declared = order(1, { status: 'RETOURNE', retourneAt: new Date(+start + 5000) });
  const received = order(2, { status: 'RETOURNE', retourneAt: late, statusHistory: [{ changedBy: 12, createdAt: late }] });
  const automatic = handover(1, [declared, received], { colisRetourAt: late, colisRetourConfirme: true, colisRetour: 2 });
  const [row] = await loadDailyDrivers(database([automatic], []), day);
  assert.deepEqual([row.returned, row.open], [1, 1]);
  assert.match(row.warnings.join(), /sans réception/);
});

test('aucun reliquat négatif ni compensation entre tournées, même en cas de remise nulle', async () => {
  const [row] = await loadDailyDrivers(database([
    handover(1, [delivered(1)], { colisRemis: 0 }),
    handover(2, [order(2), order(3)], { colisRemis: 1 })
  ], [delivered(1)]), day);
  assert.deepEqual([row.given, row.open], [1, 1]);
  assert.match(row.warnings.join(), /écart/);
});

test('remises détachées ou mixtes visibles à part sans créer de créance ni de fausse alerte à zéro', async () => {
  const [row] = await loadDailyDrivers(database([
    handover(1, [delivered(1)]),
    handover(2, [], { colisRemis: 3 }),
    handover(3, [order(3), order(4, { deliveryType: 'EXPRESS' })]),
    handover(4, []),
  ], [delivered(1)]), day);
  assert.equal(row.unmatched, 5);
  assert.equal(row.warnings.length, 2);
  assert.equal(row.given, 1);
  assert.equal(row.open, 0);
  assert.equal(row.deliveries.length, 1);
  assert.deepEqual(await loadDailyDrivers(database([handover(5, [])], []), day), []);
});

test('une seule avance explicite, même avec un solde, et aucun encaissement négatif', async () => {
  const orders = [
    delivered(4, { montantPaye: 10000 }),
    delivered(3, { montantPaye: -10, montant: 0 }),
    delivered(2, { montantRestant: 6000 }),
    delivered(1, { montantPaye: 1500, montantRestant: 6000 })
  ];
  const [row] = await loadDailyDrivers(database([], orders), day);
  assert.deepEqual(row.deliveries.map(o => [o.id, o.amount, o.prepaid]), [
    [1, 7500, 1500], [2, 7500, 0], [3, 0, 0], [4, 7500, 7500]
  ]);
  assert.match(row.warnings.join(), /plafonnée/);
  assert.match(row.warnings.join(), /solde enregistré incohérent/);
  assert.deepEqual(await loadDailyDrivers(database([], orders.reverse()), day), [row]);
});

test('les anomalies de rattachement restent visibles, sans attribuer la dette à un autre livreur', async () => {
  const [row] = await loadDailyDrivers(database([], [
    delivered(1, { deliveryList: null }), delivered(2, { deliverer: null }),
    delivered(3, { deliverer: { ...other, role: 'ADMIN' } })
  ]), day);
  assert.deepEqual(row.deliveries.map(o => o.id), [1]);
  assert.match(row.warnings.join(), /sans remise confirmée/);
  assert.equal(row.warnings.filter(w => w.includes('montant exclu')).length, 2);
});
