import test from 'node:test';
import assert from 'node:assert/strict';
import { getMetaObservation } from '../services/meta-observation.service.js';

test('aucune lecture de commandes sans produit observé', async () => {
  const result = await getMetaObservation({}, [{ id: 1, observe: false, productIds: [1] }]);
  assert.deepEqual(result.counts, {});
});

test('observation par pixel limitée aux commandes locales, sans prix ni données client', async () => {
  const now = new Date('2026-12-18T10:00:00Z');
  const db = { order: { groupBy: async query => {
    assert.deepEqual(query, {
      by: ['productId', 'status'],
      where: { productId: { in: [1, 2, 3] }, deliveryType: 'LOCAL',
        createdAt: { gte: new Date('2026-12-11T10:00:00Z'), lte: now } },
      _count: { _all: true },
    });
    return [
      [1, 'LIVREE', 3], [1, 'ANNULEE', 1], [1, 'ANNULEE_LIVRAISON', 1],
      [2, 'REFUSEE', 2], [2, 'RETOURNE', 1], [2, 'VALIDEE', 1], [3, 'ASSIGNEE', 2],
    ].map(([productId, status, n]) => ({ productId, status, _count: { _all: n } }));
  } } };
  const result = await getMetaObservation(db, [
    { id: 1, observe: true, productIds: [1, 2] },
    { id: 2, observe: true, productIds: [3] },
    { id: 3, observe: false, productIds: [4] },
  ], now);
  assert.deepEqual(result.counts, {
    1: { total: 9, delivered: 3, cancelled: 5, ongoing: 1 },
    2: { total: 2, delivered: 0, cancelled: 0, ongoing: 2 },
  });
});
