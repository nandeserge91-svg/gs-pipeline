import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';

test('listes de livraison réservées à l’administration, à la gestion et au stock', async t => {
  const previous = { DATABASE_URL: process.env.DATABASE_URL, JWT_SECRET: process.env.JWT_SECRET };
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  // Aucune connexion réelle, y compris pour le nettoyage des photos.
  process.env.DATABASE_URL = 'postgresql://test@127.0.0.1:1/no_database';
  process.env.JWT_SECRET = randomUUID();
  const { default: router } = await import('../routes/delivery.routes.js');
  const { default: prisma } = await import('../config/prisma.js');
  const roles = ['APPELANT', 'LIVREUR', 'ADMIN', 'GESTIONNAIRE', 'GESTIONNAIRE_STOCK'];
  // Les méthodes de Prisma sont construites à la demande par un proxy.
  function stub(model, method, implementation) {
    const original = model[method];
    t.after(() => { model[method] = original; });
    model[method] = t.mock.fn(implementation);
    return model[method];
  }
  stub(prisma.user, 'findUnique', async ({ where: { id } }) => ({ id, actif: true, role: roles[id - 1] }));
  const cleanup = stub(prisma.order, 'updateMany', async () => ({ count: 0 }));
  const lists = stub(prisma.deliveryList, 'findMany', async () => [{ id: 7 }]);

  const read = role => new Promise((resolve, reject) => {
    const headers = {};
    if (role) headers.authorization = 'Bearer ' + jwt.sign({ userId: roles.indexOf(role) + 1 }, process.env.JWT_SECRET);
    const req = { method: 'GET', url: '/lists?delivererId=3', query: { delivererId: '3' }, headers };
    const res = {
      statusCode: 200,
      status(code) { this.statusCode = code; return this; },
      json(body) { resolve({ code: this.statusCode, body }); },
    };
    router.handle(req, res, error => reject(error ?? new Error('Route introuvable')));
  });

  assert.equal((await read()).code, 401);
  for (const role of ['APPELANT', 'LIVREUR']) assert.equal((await read(role)).code, 403, role);
  assert.equal(cleanup.mock.callCount(), 0);
  assert.equal(lists.mock.callCount(), 0);
  for (const role of ['ADMIN', 'GESTIONNAIRE', 'GESTIONNAIRE_STOCK']) {
    assert.deepEqual(await read(role), { code: 200, body: { lists: [{ id: 7 }] } }, role);
  }
});
