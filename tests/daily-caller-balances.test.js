import test from 'node:test';
import assert from 'node:assert/strict';
import { computeCarry } from '../services/daily-caller-balances.service.js';

const row = (day, billed, received = 0, callerId = 1) => ({ day, callerId, billed, received });
const sunday = '2026-12-20';
const monday = '2026-12-21';
const tuesday = '2026-12-22';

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
