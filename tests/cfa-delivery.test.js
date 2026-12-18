import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import router, { cfaDeliveryHandler } from '../routes/webhook.routes.js';
import { CFA_TUNNEL, verifyCfaDelivery } from '../services/cfa-signature.service.js';
import { readCfaPurchase } from '../services/meta-paid-delivery.service.js';

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const now = new Date('2026-12-18T10:00:00Z');
const timestamp = Math.floor(now.getTime() / 1000);
const ids = { uid: randomUUID(), ref: 'CF-20261218-081530-AB12', pixelId: '1234567890123456789' };

function signed(changes = {}, domain = 'afgestion:comble-fente-auto:delivery:v1') {
  const data = { ...ids, timestamp, ...changes };
  const message = [domain, data.uid, data.ref, data.pixelId, String(data.timestamp)].join('\n');
  return { ...data, signature: sign(null, Buffer.from(message), privateKey).toString('base64url') };
}

function post(body, db) {
  return new Promise((resolve, reject) => {
    const req = { method: 'POST', url: '/cfa-delivery', headers: {}, body };
    const res = {
      code: 200, headers: {},
      status(code) { this.code = code; return this; },
      set(name, value) { this.headers[name] = value; return this; },
      json(data) { resolve({ code: this.code, cache: this.headers['Cache-Control'], data }); }
    };
    if (!db) return router.handle(req, res, error => reject(error ?? new Error('Route absente')));
    cfaDeliveryHandler({ db, publicKey, clock: () => now })(req, res).catch(reject);
  });
}

test('la signature couvre les trois identifiants et la date à 120 secondes près', () => {
  for (const delta of [-120, 0, 120]) {
    assert.deepEqual(verifyCfaDelivery(signed({ timestamp: timestamp + delta }), publicKey, now), ids);
  }
  for (const changes of [
    { uid: '1234' }, { uid: ids.uid.slice(0, 14) + '5' + ids.uid.slice(15) }, { ref: 'CF-ABCD' },
    { pixelId: 12345 }, { pixelId: '01234' }, { pixelId: '1234' }, { pixelId: '1'.repeat(26) },
    { timestamp: timestamp - 121 }, { timestamp: timestamp + 121 }, { timestamp: timestamp + 0.1 },
    { timestamp: String(timestamp) }, { timestamp: now.getTime() }
  ]) {
    assert.throws(() => verifyCfaDelivery(signed(changes), publicKey, now));
  }
  assert.throws(() => verifyCfaDelivery(signed(), privateKey, now));
  assert.throws(() => verifyCfaDelivery(signed(), generateKeyPairSync('ed25519').publicKey, now));
});

test('la route refuse les contenus modifiés avant toute recherche, sans mise en cache', async () => {
  const denied = { code: 401, cache: 'no-store', data: { error: 'Requête non autorisée.' } };
  assert.deepEqual(await post({}), denied);
  let queries = 0;
  const db = { order: { findFirst: async () => { queries++; } } };
  const data = signed();
  for (const body of [
    undefined, null, [], ids, signed({}, 'afgestion:comble-fente-auto:v1'),
    { ...data, uid: randomUUID() }, { ...data, ref: 'CF-20261218-081530-AB13' },
    { ...data, pixelId: '12345' }, { ...data, timestamp: timestamp + 1 },
    { ...data, signature: data.signature + '=' }, { ...data, signature: 'A'.repeat(86) },
    { ...data, value: 1 }, { ...data, montant: 5000 }, { ...data, publicKey: 'autre' }
  ]) {
    assert.deepEqual(await post(body, db), denied);
  }
  assert.equal(queries, 0);
});

test('seule la commande livrée du tunnel associé au pixel observé fournit sa date et son montant', async () => {
  const deliveredAt = new Date(now.getTime() - 4321);
  const db = { order: { findFirst: async query => {
    assert.deepEqual(query, {
      where: {
        deliveryType: 'LOCAL', status: 'LIVREE',
        attribution: { is: { uid: ids.uid, ref: ids.ref, tunnelUrl: CFA_TUNNEL } },
        product: { is: { metaPixelLink: { is: { metaPixel: { is: {
          pixelId: ids.pixelId, observe: true, tunnels: { some: { url: CFA_TUNNEL } }
        } } } } } }
      },
      select: { deliveredAt: true, montant: true }
    });
    return { deliveredAt, montant: 7350 };
  } } };
  const expected = {
    code: 200, cache: 'no-store',
    data: {
      ...ids, eligible: true, eventName: 'Purchase', eventId: 'cfa-livree-' + ids.uid,
      eventTime: Math.floor(deliveredAt.getTime() / 1000), value: 7350, currency: 'XOF'
    }
  };
  assert.deepEqual(await post(signed(), db), expected);
  assert.deepEqual(await post(signed({ timestamp: timestamp - 10 }), db), expected);
});

test('aucun prix ni date de remplacement pour une vente inadmissible', async () => {
  const cutoff = now.getTime() - 7 * 86400000;
  const query = row => ({ order: { findFirst: async () => row } });
  const excluded = [
    null, { deliveredAt: null, montant: 4900 }, { deliveredAt: new Date(NaN), montant: 4900 },
    { deliveredAt: new Date(cutoff), montant: 4900 },
    { deliveredAt: new Date(now.getTime() + 1), montant: 4900 },
    ...[undefined, null, '4900', 0, -4900, 4900.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]
      .map(montant => ({ deliveredAt: now, montant }))
  ];
  for (const row of excluded) {
    assert.deepEqual(await post(signed(), query(row)), {
      code: 200, cache: 'no-store', data: { ...ids, eligible: false }
    });
  }
  for (const deliveredAt of [now, new Date(cutoff + 1)]) {
    const result = await readCfaPurchase(query({ deliveredAt, montant: 6200 }), ids, now);
    assert.equal(result.eligible, true);
    assert.equal(result.value, 6200);
  }
});

test('une panne de lecture renvoie une erreur générique distincte du refus de vente', async () => {
  const db = { order: { findFirst: async () => { throw new Error('détail privé'); } } };
  assert.deepEqual(await post(signed(), db), {
    code: 500, cache: 'no-store', data: { error: 'Vérification de livraison indisponible.' }
  });
});
