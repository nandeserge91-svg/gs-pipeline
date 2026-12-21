import test from 'node:test';
import assert from 'node:assert/strict';
import { tourneeCounts } from '../services/tournee-counts.service.js';

const ordersFor = (...statuses) => statuses.map((status, id) => ({ id, status, deliveryType: 'LOCAL' }));

test('les trois compteurs du 19 se calculent par tournée puis se cumulent', () => {
  const lists = [[24, 11], [30, 16], [26, 8]].map(([count, delivered]) => ({
    orders: Array.from({ length: count }, (_, i) => ({
      status: i < delivered ? 'LIVREE' : 'ASSIGNEE', quantite: 2
    })),
    tourneeStock: { colisRemis: count, colisRemisConfirme: true }
  }));
  const counts = lists.map(tourneeCounts);
  const total = key => counts.reduce((n, row) => n + row[key], 0);
  assert.deepEqual([total('given'), total('delivered'), total('remaining')], [80, 35, 45]);
});

test('les statuts VALIDEE et ANNULEE sont exclus sans modifier la liste d’origine', () => {
  const orders = ordersFor('VALIDEE', 'REFUSEE', 'ANNULEE', 'ANNULEE_LIVRAISON', 'RETOURNE', 'LIVREE', 'ASSIGNEE');
  const initial = structuredClone(orders);
  const result = tourneeCounts({ orders, tourneeStock: { colisRemis: 7, colisRetour: 3 } });
  assert.deepEqual(result, {
    orders: [orders[1], orders[3], orders[4], orders[5], orders[6]],
    given: 5, delivered: 1, remaining: 3
  });
  assert.deepEqual(orders, initial);
});

test('tous les types de colis sont remis, seul LIVREE alimente le compteur des livraisons', () => {
  const orders = [
    { status: 'LIVREE', deliveryType: 'EXPEDITION' },
    { status: 'EXPRESS_LIVRE', deliveryType: 'EXPRESS' },
    { status: 'EXPRESS_ARRIVE', deliveryType: 'EXPRESS' },
    { status: 'RETOURNE', deliveryType: 'LOCAL' },
    { status: 'LIVREE', deliveryType: 'LOCAL' }
  ];
  assert.deepEqual(tourneeCounts({ orders }), { orders, given: 5, delivered: 2, remaining: 2 });
});

test('une remise absente ou nulle reprend le nombre de commandes, même sans confirmation', () => {
  const orders = ordersFor('ASSIGNEE', 'NOUVELLE', 'A_APPELER', 'INJOIGNABLE');
  for (const tourneeStock of [null, {}, { colisRemis: 0, colisRemisConfirme: true }]) {
    assert.deepEqual(tourneeCounts({ orders, tourneeStock }), { orders, given: 4, delivered: 0, remaining: 4 });
  }
});

test('remise partielle, reliquat plancher à zéro et aucune limitation du nombre de livraisons', () => {
  const orders = ordersFor('LIVREE', 'LIVREE', 'RETOURNE', 'ASSIGNEE');
  const result = tourneeCounts({ orders, tourneeStock: { colisRemis: 1, colisRemisConfirme: false } });
  assert.deepEqual(result, { orders, given: 1, delivered: 2, remaining: 0 });
});

test('seule la confirmation du retour solde tous les colis restants', () => {
  const orders = ordersFor('REFUSEE', 'ANNULEE_LIVRAISON');
  assert.equal(tourneeCounts({ orders, tourneeStock: { colisRetourAt: new Date(), colisRetour: 2 } }).remaining, 2);
  assert.equal(tourneeCounts({ orders, tourneeStock: { colisRetourConfirme: true } }).remaining, 0);
});

test('une liste vide ou entièrement réaffectée conserve des compteurs nuls', () => {
  for (const orders of [[], ordersFor('VALIDEE', 'ANNULEE')]) {
    assert.deepEqual(tourneeCounts({ orders, tourneeStock: { colisRemis: 5 } }), {
      orders: [], given: 0, delivered: 0, remaining: 0
    });
  }
});
