import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { registerHooks } from 'node:module';
import jwt from 'jsonwebtoken';

// Exercices du routeur sans réseau, sans base de production et sans SMS.
const prismaUrl = new URL('../config/prisma.js', import.meta.url).href;
const hooks = registerHooks({
  load(url, context, next) {
    if (url === prismaUrl) return { format: 'module', source: 'export default {};', shortCircuit: true };
    return next(url, context);
  }
});
const [{ default: db }, { default: router }] = await Promise.all([
  import('../config/prisma.js'), import('../routes/order.routes.js')
]).finally(() => hooks.deregister());
const original = { JWT_SECRET: process.env.JWT_SECRET, SMS_ENABLED: process.env.SMS_ENABLED };
process.env.JWT_SECRET = randomUUID();
process.env.SMS_ENABLED = 'false';
after(() => {
  for (const [key, value] of Object.entries(original)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

const product = { id: 1, nom: 'Réveil', actif: true, prixUnitaire: 5000 };
const client = { clientNom: 'Exemple', clientTelephone: '0100000000', clientVille: 'Cocody' };
const oldForm = { produitNom: product.nom, quantite: 1, montant: 5000, status: 'A_APPELER' };

async function create(t, role, fields) {
  t.mock.method(console, 'log', () => {});
  const records = [], stats = [];
  db.user = { findUnique: async () => ({ id: 12, actif: true, role }) };
  db.product = { findUnique: async () => product, findMany: async () => [product] };
  db.webInboxThread = { findFirst: async ({where}) => where.account === 'test' && where.id === 9 ? {id:9} : null };
  const order = { create: async ({ data }) => { records.push(data); return data; } };
  db.order = order;
  db.$transaction = async fn => fn({ order, callStatistic: {
    findFirst: async () => null, create: async ({ data }) => stats.push(data)
  } });
  const token = jwt.sign({ userId: 12 }, process.env.JWT_SECRET, { expiresIn: '1m' });
  const response = await new Promise((resolve, reject) => {
    const req = { method: 'POST', url: '/', headers: { authorization: 'Bearer ' + token }, body: { ...client, ...fields } };
    req.app = { locals: { webInbox: { state: 'ready', account: 'test' } } };
    const res = {
      sendStatus(code) { resolve({code}); },
      status(code) { this.code = code; return this; },
      json(body) { resolve({ code: this.code, body }); }
    };
    router.handle(req, res, err => reject(err || new Error('POST commandes introuvable')));
  });
  return { ...response, records, stats };
}

test('Commande WhatsApp liée au bon fil et validée par son appelant', async t => {
  const inboxLink = {threadId:9,requestId:randomUUID()};
  const {code,records,stats} = await create(t,'APPELANT',{inboxLink,articles:[{productId:1,quantite:1}]});
  assert.equal(code,201);
  assert.deepEqual(records[0].inboxLink,{create:inboxLink});
  assert.equal(records[0].status,'VALIDEE');
  assert.equal(records[0].callerId,12);
  assert.equal(stats.length,1);
});

for (const [role, threadId, expected] of [['GESTIONNAIRE',9,403],['ADMIN',10,409],['APPELANT',0,400]]) {
  test('Lien de commande refusé sans écriture · '+role, async t => {
    const inboxLink = {threadId,requestId:randomUUID()};
    const {code,records,stats} = await create(t,role,{inboxLink,articles:[{productId:1,quantite:1}]});
    assert.equal(code,expected);
    assert.equal(records.length + stats.length,0);
  });
}

test('Un panier manuel est validé et attribué à son appelant une seule fois', async t => {
  const { code, records, stats } = await create(t, 'APPELANT', {
    status: 'A_APPELER', articles: [{ productId: 1, quantite: 2 }, { productId: 1, quantite: 1 }]
  });
  assert.equal(code, 201);
  assert.equal(records.length, 1);
  const [order] = records;
  assert.equal(order.status, 'VALIDEE');
  assert.ok(order.validatedAt instanceof Date);
  assert.equal(order.calledAt, order.validatedAt);
  assert.equal(order.callerId, 12);
  assert.equal(order.sourcePage, 'CREATION_MANUELLE');
  assert.equal(order.delivererId, undefined);
  assert.equal(order.statusHistory.create.newStatus, 'VALIDEE');
  assert.equal(order.statusHistory.create.changedBy, 12);
  assert.deepEqual(stats.map(s => [s.userId, s.totalAppels, s.totalValides]), [[12, 1, 1]]);
});

for (const role of ['ADMIN', 'GESTIONNAIRE']) {
  test(role + ' · un ancien formulaire est validé sans attribution à un appelant', async t => {
    const { code, records, stats } = await create(t, role, { ...oldForm, productId: 1, sourcePage: 'CREATION_MANUELLE' });
    assert.equal(code, 201);
    assert.equal(records[0].status, 'VALIDEE');
    assert.ok(records[0].validatedAt instanceof Date);
    assert.equal(records[0].callerId, undefined);
    assert.equal(records[0].calledAt, undefined);
    assert.equal(stats.length, 0);
  });
}

test('Une source externe conserve le statut en attente', async t => {
  const { code, records, stats } = await create(t, 'ADMIN', { ...oldForm, sourcePage: 'PAGE_VENTE' });
  assert.equal(code, 201);
  assert.equal(records[0].status, 'A_APPELER');
  assert.equal(records[0].validatedAt, undefined);
  assert.equal(stats.length, 0);
});

test('Aucune commande ni statistique si le panier est incomplet', async t => {
  const { code, records, stats } = await create(t, 'APPELANT', { articles: [] });
  assert.equal(code, 400);
  assert.deepEqual([records.length, stats.length], [0, 0]);
});
