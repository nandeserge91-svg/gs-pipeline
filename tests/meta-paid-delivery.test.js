import test from 'node:test';
import assert from 'node:assert/strict';
import { CFA_TUNNEL } from '../services/cfa-signature.service.js';
import { listCfaPaidDeliveries, summarizeCfaPaidDeliveries } from '../services/meta-paid-delivery.service.js';

const pixel = { id: 9, observe: true, productIds: [15], tunnelUrls: [CFA_TUNNEL] };
const period = { since: new Date('2026-12-11T12:00:00Z'), until: new Date('2026-12-18T12:00:00Z') };

test('aucune recherche de ventes hors du pilote local actif', async () => {
  for (const config of [
    null, { ...pixel, observe: false }, { ...pixel, productIds: [] },
    { ...pixel, tunnelUrls: [CFA_TUNNEL + 'autre/'] },
  ]) assert.deepEqual(await listCfaPaidDeliveries({}, config), []);
});

test('le statut actuel seul confirme le paiement, aucune lecture de montant, de client ou de caisse', async () => {
  const uid = 'fef32c32-1c55-4d36-b9f2-f30925fb992b';
  const db = { order: { findMany: async query => {
    assert.deepEqual(query, {
      where: {
        status: 'LIVREE', deliveryType: 'LOCAL', productId: { in: [15] },
        attribution: { is: { tunnelUrl: CFA_TUNNEL } },
      },
      select: {
        id: true, deliveredAt: true,
        attribution: { select: {
          uid: true, ref: true, metaClick: true, adId: true,
          notice: { select: { status: true } },
        } },
      },
      orderBy: [{ deliveredAt: 'desc' }, { id: 'desc' }],
    });
    return [{ id: 10, deliveredAt: null, attribution: { uid, ref: 'test', metaClick: false, adId: null } }];
  } } };
  const results = await listCfaPaidDeliveries(db, pixel);
  assert.deepEqual(results, [{
    orderId: 10, eventName: 'Purchase', eventId: 'cfa-livree-' + uid,
    ref: 'test', metaClick: false, adId: null, deliveredAt: null,
  }]);
  assert.deepEqual(await listCfaPaidDeliveries(db, pixel), results);
  assert.deepEqual(summarizeCfaPaidDeliveries(results), {
    total: 0, withClick: 0, withAd: 0, undated: 1, recent: [],
  });
});

test('bilan à la date de livraison, indépendant de la création et des dix dernières lignes', async () => {
  const db = { order: { findMany: async ({ where }) => {
    assert.deepEqual(where.OR, [
      { deliveredAt: { gte: period.since, lte: period.until } },
      { deliveredAt: null },
    ]);
    assert.equal('createdAt' in where, false);
    return Array.from({ length: 14 }, (_, i) => ({
      id: 14 - i, deliveredAt: i ? period.until : null,
      attribution: { uid: 'confidentiel-' + i, ref: 'CF-' + i, metaClick: i % 2 === 0, adId: i < 3 ? '12345' : null },
    }));
  } } };
  const sales = await listCfaPaidDeliveries(db, pixel, period);
  const counts = summarizeCfaPaidDeliveries(sales);
  assert.equal(counts.total, 13);
  assert.equal(counts.withClick, 6);
  assert.equal(counts.withAd, 2);
  assert.equal(counts.undated, 1);
  assert.equal(counts.recent.length, 10);
  assert.deepEqual(counts.recent[0], { orderId: 13, ref: 'CF-1', deliveredAt: period.until, adId: '12345' });
  assert.doesNotMatch(JSON.stringify(counts), /confidentiel|eventId|uid/);
});

test('les dix ventes récentes exposent uniquement le statut disponible, sans modifier l’historique', async () => {
  const states = ['pending', 'sending', 'retry', 'sent', 'ignored', 'rejected', 'uncertain', 'ineligible', 'failed', null];
  const db = { order: { findMany: async () => states.map((status, index) => ({
    id: index + 1, deliveredAt: period.until,
    attribution: {
      uid: 'privé-' + index, ref: 'CF-' + index, adId: null, metaClick: false,
      notice: status ? { status, claimId: 'privé', attempts: 3, lastHttp: 200 } : null
    }
  })) } };
  const sales = await listCfaPaidDeliveries(db, pixel, period);
  const result = summarizeCfaPaidDeliveries(sales);
  assert.equal(result.total, 10);
  assert.equal(result.recent.length, 10);
  for (const rows of [sales, result.recent]) {
    assert.deepEqual(rows.slice(0, 9).map(row => row.noticeStatus), states.slice(0, 9));
    assert.equal(Object.hasOwn(rows[9], 'noticeStatus'), false);
    assert.doesNotMatch(JSON.stringify(rows), /claimId|attempts|lastHttp/);
  }
  assert.doesNotMatch(JSON.stringify(result), /privé/);
});
