import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { registerHooks } from 'node:module';
import express from 'express';
import jwt from 'jsonwebtoken';
import { CFA_TUNNEL } from '../services/cfa-signature.service.js';

// Remplacer uniquement le client partagé avant que le routeur et le middleware
// JWT le chargent. Aucun .env, aucune connexion Prisma, aucune écoute réseau.
const prismaUrl = new URL('../config/prisma.js', import.meta.url).href;
const hooks = registerHooks({
  load(url, context, next) {
    if (url === prismaUrl) return { format: 'module', source: 'export default {};', shortCircuit: true };
    return next(url, context);
  }
});
const [{ default: db }, { default: orders }, { cfaNoticeDispatcher }] = await Promise.all([
  import('../config/prisma.js'), import('../routes/order.routes.js'), import('../jobs/cfaDeliveryNotices.js')
]).finally(() => hooks.deregister());

const api = express.Router();
api.use('/api/orders', orders);
const secret = randomUUID();
const original = { JWT_SECRET: process.env.JWT_SECRET, SMS_ENABLED: process.env.SMS_ENABLED };
process.env.JWT_SECRET = secret;
process.env.SMS_ENABLED = 'false';
after(() => {
  for (const [name, value] of Object.entries(original)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

const uid = randomUUID();
const pixelId = '1234567890123456';
const courier = 6;

function put(status = 'LIVREE', userId = courier) {
  const token = jwt.sign({ userId }, secret, { expiresIn: '1m' });
  const req = {
    method: 'PUT', url: '/api/orders/41/status', headers: { authorization: 'Bearer ' + token },
    body: { status, note: 'Essai livraison' }
  };
  return new Promise((resolve, reject) => {
    const res = {
      statusCode: 200,
      status(code) { this.statusCode = code; return this; },
      json(body) { resolve({ status: this.statusCode, body }); }
    };
    api.handle(req, res, error => reject(error ?? new Error('Route PUT introuvable')));
  });
}

function fixture(t, { deliveryType = 'LOCAL', role = 'LIVREUR', rollback = false,
  linked = true, simultaneous = false } = {}) {
  for (const key of ['log', 'error']) t.mock.method(console, key, () => {});
  const trace = [];
  const state = {
    order: {
      id: 41, status: 'ASSIGNEE', deliveryType, delivererId: courier, orderReference: 'TEST-41',
      clientNom: 'Client test', productId: 5, montant: 4900, quantite: 1, deliveredAt: null
    },
    stock: 10, notices: []
  };
  t.mock.method(cfaNoticeDispatcher, 'wake', () => { trace.push('wake'); });
  db.user = { findUnique: async ({ where }) => ({ id: where.id, actif: true, role }) };
  db.statusHistory = { create: async () => ({}) };
  db.deliveryStatistic = { findFirst: async () => null, create: async () => ({}) };

  // Dans le scénario concurrent, les deux requêtes ont lu ASSIGNEE avant la
  // première écriture. Chaque UPDATE vérifie ensuite le statut en base.
  let readers = 0, release;
  const barrier = new Promise(resolve => { release = resolve; });
  db.order = {
    async findUnique({ where }) {
      assert.equal(where.id, state.order.id);
      const snapshot = { ...state.order };
      if (simultaneous && ++readers <= 2) {
        if (readers === 2) release();
        await barrier;
      }
      return snapshot;
    }
  };

  let queue = Promise.resolve();
  db.$transaction = callback => {
    const result = queue.then(async () => {
      const draft = structuredClone(state);
      const tx = {
        order: {
          async update({ where, data }) {
            if (where.id !== draft.order.id ||
                (where.status && where.status !== draft.order.status) ||
                (where.deliveryType && where.deliveryType !== draft.order.deliveryType) ||
                (where.delivererId != null && where.delivererId !== draft.order.delivererId)) {
              throw Object.assign(new Error('État concurrent'), { code: 'P2025' });
            }
            Object.assign(draft.order, data);
            return { ...draft.order };
          }
        },
        product: {
          findUnique: async () => ({ id: 5, nom: 'Produit test', stockActuel: draft.stock }),
          update: async ({ data }) => {
            draft.stock += data.stockActuel.increment;
            return { stockActuel: draft.stock };
          }
        },
        stockMovement: { create: async () => ({}) },
        orderAttribution: {
          async findFirst({ where }) {
            assert.equal(where.orderId, draft.order.id);
            if (!linked) return null;
            return { uid, tunnelUrl: CFA_TUNNEL, order: { product: { metaPixelLink: {
              metaPixel: { pixelId, observe: true, tunnels: [{ url: CFA_TUNNEL }] }
            } } } };
          }
        },
        cfaDeliveryNotice: {
          async createMany({ data, skipDuplicates }) {
            assert.equal(skipDuplicates, true);
            if (draft.notices.length) return { count: 0 };
            assert.equal(data.length, 1);
            draft.notices.push({ uid: data[0].uid, pixelId: data[0].pixelId });
            trace.push('enqueue');
            return { count: 1 };
          },
          async updateMany({ where }) {
            assert.equal(where.status, 'ineligible');
            return { count: 0 };
          }
        }
      };
      const output = await callback(tx);
      if (rollback) {
        trace.push('rollback');
        throw new Error('Échec simulé du commit');
      }
      Object.assign(state, draft);
      trace.push('commit');
      return output;
    });
    queue = result.catch(() => {});
    return result;
  };
  return { state, trace };
}

for (const role of ['LIVREUR', 'ADMIN', 'GESTIONNAIRE']) {
  test('CFA ' + role + ' : seule une livraison validée réveille le traitement après commit', async t => {
    const { state, trace } = fixture(t, { role });
    const response = await put('LIVREE', role === 'LIVREUR' ? courier : 9);
    assert.equal(response.status, 200);
    assert.equal(response.body.order.status, 'LIVREE');
    assert.equal(JSON.stringify(response.body).includes(uid), false);
    assert.deepEqual(state.notices, [{ uid, pixelId }]);
    assert.equal(state.stock, 9);
    assert.deepEqual(trace, ['enqueue', 'commit', 'wake']);
  });
}

test('CFA : un autre livreur ne peut pas valider ni notifier la livraison', async t => {
  const { state, trace } = fixture(t);
  assert.equal((await put('LIVREE', courier + 1)).status, 403);
  assert.equal(state.order.status, 'ASSIGNEE');
  assert.deepEqual(trace, []);
});

test('CFA : un rollback annule la livraison, le mouvement de stock et la notification', async t => {
  const { state, trace } = fixture(t, { rollback: true });
  assert.equal((await put()).status, 500);
  assert.equal(state.order.status, 'ASSIGNEE');
  assert.equal(state.stock, 10);
  assert.deepEqual(state.notices, []);
  assert.deepEqual(trace, ['enqueue', 'rollback']);
});

test('CFA : deux validations concurrentes, un seul retrait de stock et un seul réveil', async t => {
  const { state, trace } = fixture(t, { simultaneous: true });
  const results = await Promise.all([put(), put()]);
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
  assert.equal(state.stock, 9);
  assert.deepEqual(state.notices, [{ uid, pixelId }]);
  assert.deepEqual(trace, ['enqueue', 'commit', 'wake']);
});

test('CFA : une nouvelle validation après commit conserve la date et ne réveille pas le traitement', async t => {
  const { state, trace } = fixture(t);
  assert.equal((await put()).status, 200);
  const deliveredAt = state.order.deliveredAt;
  assert.ok(deliveredAt instanceof Date);
  assert.equal((await put()).status, 200);
  assert.deepEqual(state.order.deliveredAt, deliveredAt);
  assert.equal(state.stock, 9);
  assert.deepEqual(state.notices, [{ uid, pixelId }]);
  assert.equal(trace.filter(step => step === 'wake').length, 1);
});

for (const [label, status, options] of [
  ['refus du client', 'REFUSEE', {}],
  ['commande Express', 'LIVREE', { deliveryType: 'EXPRESS' }],
  ['produit sans rattachement au pilote', 'LIVREE', { linked: false }]
]) {
  test('CFA : aucun signal pour ' + label, async t => {
    const { state, trace } = fixture(t, options);
    assert.equal((await put(status)).status, 200);
    assert.equal(state.order.status, status);
    assert.deepEqual(trace, ['commit']);
    assert.deepEqual(state.notices, []);
  });
}
