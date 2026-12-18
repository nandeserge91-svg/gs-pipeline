import test from 'node:test';
import assert from 'node:assert/strict';
import { getMetaObservation } from '../services/meta-observation.service.js';
import { CFA_TUNNEL } from '../services/cfa-signature.service.js';

const noSales = { total: 0, withAd: 0, withClick: 0, undated: 0, recent: [] };

test('aucune lecture de commandes sans produit observé', async () => {
  const result = await getMetaObservation({}, [{ id: 1, observe: false, productIds: [1] }]);
  assert.deepEqual(result.counts, {});
  assert.deepEqual(result.origins, {});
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
  assert.deepEqual(result.origins, {});
});

test('aucune lecture d’origine sans tunnel pilote exact, actif et associé à un produit', async () => {
  const db = { order: { groupBy: async () => [] } };
  const result = await getMetaObservation(db, [
    { id: 1, observe: false, productIds: [11], tunnelUrls: [CFA_TUNNEL] },
    { id: 2, observe: true, productIds: [], tunnelUrls: [CFA_TUNNEL] },
    { id: 3, observe: true, productIds: [33], tunnelUrls: [CFA_TUNNEL + 'autre/'] }
  ]);
  assert.deepEqual(result.origins, {});
});

test('seules les origines du bon tunnel et de ses produits locaux sur sept jours sont lues', async () => {
  const now = new Date('2026-12-18T10:00:00Z');
  const since = new Date('2026-12-11T10:00:00Z');
  const rows = Array.from({ length: 12 }, (_, index) => ({
    ref: 'CF-' + (12 - index),
    source: index === 1 ? 'instagram' : null,
    medium: index === 1 ? 'social' : null,
    metaClick: [0, 3, 10].includes(index),
    campaignId: index === 4 ? '12345' : null,
    adsetId: index === 5 ? '23456' : null,
    adId: [2, 3, 11].includes(index) ? '34567' : null,
    order: { id: 12 - index, status: 'LIVREE' }
  }));
  const db = {
    order: { groupBy: async () => [], findMany: async () => [] },
    orderAttribution: { findMany: async query => {
      // Liste exhaustive des champs lus. Ni données client, ni prix, ni identifiant de clic.
      assert.deepEqual(query, {
        where: {
          tunnelUrl: CFA_TUNNEL,
          order: { is: {
            productId: { in: [22, 23] }, deliveryType: 'LOCAL', createdAt: { gte: since, lte: now }
          } }
        },
        select: {
          ref: true, source: true, medium: true, metaClick: true,
          campaignId: true, adsetId: true, adId: true,
          order: { select: { id: true, status: true } }
        },
        orderBy: [{ createdAt: 'desc' }, { orderId: 'desc' }]
      });
      return rows;
    } }
  };
  const result = await getMetaObservation(db, [
    { id: 1, observe: true, productIds: [11], tunnelUrls: ['https://example.org/page/'] },
    { id: 2, observe: true, productIds: [22, 23], tunnelUrls: ['https://example.org/autre/', CFA_TUNNEL] },
    { id: 3, observe: false, productIds: [33], tunnelUrls: [CFA_TUNNEL] }
  ], now);
  assert.deepEqual(result.since, since);
  assert.deepEqual(result.until, now);
  assert.deepEqual(result.origins, {
    2: { linked: 12, clicks: 3, withAd: 3, unknown: 4, recent: rows.slice(0, 10), paid: noSales }
  });
});

test('le total par produit ne suffit pas à attribuer une commande historique au tunnel', async () => {
  const db = {
    order: { groupBy: async () => [{ productId: 7, status: 'LIVREE', _count: { _all: 4 } }], findMany: async () => [] },
    orderAttribution: { findMany: async () => [] }
  };
  const result = await getMetaObservation(db, [
    { id: 1, observe: true, productIds: [7], tunnelUrls: [CFA_TUNNEL] }
  ]);
  assert.equal(result.counts[1].delivered, 4);
  assert.deepEqual(result.origins[1], { linked: 0, clicks: 0, withAd: 0, unknown: 0, recent: [], paid: noSales });
});
