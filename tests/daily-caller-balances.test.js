import test from 'node:test';
import assert from 'node:assert/strict';
import { computeCarry, loadCallerBalances } from '../services/daily-caller-balances.service.js';

const row = (day, billed, received = 0, callerId = 1) => ({ day, callerId, billed, received });
const sunday = '2026-12-20';
const monday = '2026-12-21';
const tuesday = '2026-12-22';

test('Express à 1 000 F par colis validé, avec reports ouverts et clôture à l’ancien tarif', async () => {
  const express = (day, amount) => ({
    newStatus: 'EXPRESS', changedBy: 1, createdAt: new Date(day + 'T12:00:00Z'),
    comment: `EXPRESS - Acompte: ${amount} FCFA via Wave`,
  });
  const tx = {
    $queryRaw: async () => [row(sunday, 1500, 1000)],
    dailyCallerTotal: { findMany: async () => [{ day: monday, callerId: 1, amount: 800 }] },
    order: { findMany: async () => [
      { orderReference: 'A', statusHistory: [express(sunday, 1500), express(tuesday, 1500)] },
      { orderReference: 'B', statusHistory: [express(monday, 800)] },
      { orderReference: 'C', statusHistory: [express(tuesday, 800), express(tuesday, 800)] },
      { orderReference: 'D', statusHistory: [express(tuesday, 2500)] },
      { orderReference: 'E', statusHistory: [express(tuesday, 0)] },
    ] },
  };
  const { payments, balances } = await loadCallerBalances(tx, tuesday);
  const today = payments.get(1);
  assert.deepEqual(today.express, { count: 2, amount: 2000, unitAmount: 1000 });
  assert.deepEqual(today.items.map(i => [i.ref, i.amount]), [['C', 1000], ['D', 1000]]);
  assert.equal(today.total, 2000);
  // Les 800 F reçus lundi soldent les 500 F de dimanche, puis 300 F du forfait de lundi.
  assert.deepEqual(balances.get(1), {
    carryIn: 700, carryDays: [{ day: monday, amount: 700 }],
  });
});

test('le cumul commence le dimanche 20 et s’arrête à la veille de la date choisie', () => {
  const entries = [
    row('2026-12-19', 2800), row(sunday, 4100), row(sunday, 900),
    row(monday, 7300), row(tuesday, 0, 12300),
  ];
  assert.equal(computeCarry(sunday, entries).size, 0);
  assert.deepEqual(computeCarry(monday, entries).get(1), {
    carryIn: 5000, carryDays: [{ day: sunday, amount: 5000 }],
  });
  assert.deepEqual(computeCarry(tuesday, entries).get(1), {
    carryIn: 12300, carryDays: [{ day: sunday, amount: 5000 }, { day: monday, amount: 7300 }],
  });
  assert.equal(computeCarry('2026-12-23', entries).size, 0);
});

test('un reçu partiel solde d’abord les journées les plus anciennes du même appelant', () => {
  const entries = [
    row(tuesday, 2500), row(monday, 0, 11500), row(sunday, 10000),
    row(sunday, 3000, 0, 2), row(monday, 6000), row(monday, 1000, 0, 2),
  ];
  const result = computeCarry('2027-01-01', entries);
  assert.deepEqual(result.get(1), {
    carryIn: 7000, carryDays: [{ day: monday, amount: 4500 }, { day: tuesday, amount: 2500 }],
  });
  assert.deepEqual(result.get(2), {
    carryIn: 4000, carryDays: [{ day: sunday, amount: 3000 }, { day: monday, amount: 1000 }],
  });
});

test('un surplus ne crée ni crédit futur ni compensation entre appelants', () => {
  const entries = [
    row(sunday, 1000, 9000), row(sunday, 4500, 0, 2), row(monday, 3500),
    row(monday, 0, 0, 2), row(tuesday, 0, 4500, 2),
  ];
  const result = computeCarry(tuesday, entries);
  assert.equal(result.get(1).carryIn, 3500);
  assert.equal(result.get(2).carryIn, 4500);
  assert.equal(computeCarry('2026-12-23', entries).has(2), false);
});
