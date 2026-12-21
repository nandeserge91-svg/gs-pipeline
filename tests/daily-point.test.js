import test from 'node:test';
import assert from 'node:assert/strict';
import { calculatePoint, readDailyPoint, addDailyEntry, driverReminderAge } from '../services/daily-point.service.js';

const day = '2026-12-20';
const driver = { id: 1, name: 'Un', given: 1, returned: 0, open: 0, warnings: [],
  deliveries: [{ id: 21, ref: 'A', amount: 11000, prepaid: 1000 }] };
const entry = (kind, value, driverId = null) => ({ day, booked: day, kind, value, driverId });

test('les relances commencent le lendemain de la tournée, dimanche exclu', () => {
  const saturday = '2026-12-19';
  assert.equal(driverReminderAge(saturday, saturday), 0);
  assert.equal(driverReminderAge(saturday, '2026-12-20'), 0);
  assert.equal(driverReminderAge(saturday, '2026-12-21'), 1);
  assert.equal(driverReminderAge('2026-12-20', '2026-12-21'), 1);
  assert.equal(driverReminderAge('2026-12-18', saturday), 1);
  assert.equal(driverReminderAge('2026-12-18', '2026-12-20'), 1);
  assert.equal(driverReminderAge('2026-12-21', '2026-12-22'), 1);
  assert.equal(driverReminderAge(saturday, '2027-01-02'), 12);
});

test('les excédents ne compensent pas les dettes et les acomptes ne rentrent pas deux fois en caisse', () => {
  const other = { ...driver, id: 2, name: 'Deux', deliveries: [{ id: 22, amount: 6000, prepaid: 0 }] };
  const p = calculatePoint(day, [driver, other], [
    entry('RECEIPT', 11000, 1), entry('DIRECT', 500, 2), entry('DEDUCTION', 1000, 2),
    entry('NANDE', 2000), entry('SHIPPING', 300), entry('UTB', 500), entry('EXPENSE', 100), entry('INCOME', 200),
    { ...entry('RECEIPT', 2000, 1), day: '2026-12-19' },
  ]);
  assert.deepEqual([p.due, p.paid, p.left, p.excess], [14500, 11000, 4500, 1000]);
  assert.deepEqual([p.totalIn, p.totalOut, p.net], [14200, 2400, 11800]);
  assert.equal(p.drivers[0].entries.length, 1);
  assert.equal(p.cash.length, 8);
});

test('les frais réduisent la dette du livreur sans modifier les espèces reçues', () => {
  const tour = { ...driver, deliveries: [{ id: 21, ref: 'A', amount: 27400, prepaid: 0 }] };
  for (const [fees, debt] of [[0, 2400], [1000, 1400], [2400, 0]]) {
    const entries = [entry('RECEIPT', 25000, driver.id)];
    if (fees) entries.push({ ...entry('DEDUCTION', fees, driver.id), isDeliveryFee: true });
    const point = calculatePoint(day, [tour], entries);
    assert.equal(point.left, debt);
    assert.equal(point.drivers[0].left, debt);
    assert.deepEqual([point.totalIn, point.totalOut, point.net], [25000, 0, 25000]);
    assert.deepEqual(point.cash, [entries[0]]);
  }
});

test('le total manuel des appelants alimente la caisse sans changer les soldes livreurs', () => {
  const entries = [entry('RECEIPT', 3500, 1), entry('NANDE', 2000)];
  const initial = calculatePoint(day, [driver], entries);
  const caller = { id: 7, amount: 12000, history: [{ id: 3, amount: 12000 }, { id: 1, amount: 8000 }] };
  const p = calculatePoint(day, [driver], entries, [caller, { id: 8, amount: 0, history: [] }]);
  assert.deepEqual([p.callerTotal, p.totalIn, p.totalOut, p.net], [12000, 15500, 2000, 13500]);
  assert.deepEqual([p.due, p.left, p.paid, p.excess], [10000, 6500, 3500, 0]);
  assert.deepEqual(p.drivers, initial.drivers);
  assert.notEqual(p.revision, initial.revision);
  assert.equal(calculatePoint(day, [driver], entries, [caller]).revision, p.revision);
});

test('un versement reste visible si la commande a changé de livreur', () => {
  const p = calculatePoint(day, [], [{ ...entry('RECEIPT', 300, 5), driverName: 'Cinq' }]);
  assert.equal(p.net, 300);
  assert.equal(p.excess, 300);
  assert.equal(p.drivers[0].name, 'Cinq');
  assert.ok(p.drivers[0].warnings.length);
});

test('les dates invalides, futures et les saisies incomplètes sont rejetées avant la première requête', async () => {
  const invalid = error => error.status === 400;
  for (const date of [undefined, '2026-12-21', '2026-02-29', '2026-12-20T00:00:00Z', ['2026-12-20']]) {
    await assert.rejects(readDailyPoint({}, date, day), invalid);
  }
  const base = { ...entry('RECEIPT', 1000, 1), requestId: 'b4d94f14-f18d-4b85-84be-819b600cffac',
    mode: 'Wave', receiver: 'Bureau' };
  for (const fields of [{ value: -1 }, { value: 1.5 }, { value: '1000' }, { receiver: '' }, { mode: 'X' },
    { receiver: undefined }, { mode: undefined }, { receiver: undefined, mode: undefined, driverId: null },
    { kind: 'DIRECT' }, { kind: 'DEDUCTION' }, { kind: 'NANDE' }, { kind: 'X' }, { booked: '2026-12-16' }]) {
    await assert.rejects(addDailyEntry({}, { ...base, ...fields }, {}, day), invalid);
  }
});
