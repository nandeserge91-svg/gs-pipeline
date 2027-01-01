import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import express from 'express';
import { PrismaClient } from '@prisma/client';
import { googleSheetHandlers } from '../routes/webhook.routes.js';
import { CFA_TUNNEL, verifyCfaOrigin } from '../services/cfa-signature.service.js';
import { getMetaObservation } from '../services/meta-observation.service.js';

const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const ref = 'CF-20261218-120000-AB12';
const telephone = '0700000000';

function signedOrder(fields = {}) {
  const uid = randomUUID();
  const origin = {
    v: 1, uid, ref, source: 'facebook', medium: 'paid_social', metaClick: true,
    campaignId: '120000000000000001', adsetId: '120000000000000002', adId: '120000000000000003',
    ...fields
  };
  const encoded = Buffer.from(JSON.stringify(origin)).toString('base64url');
  const message = ['afgestion:comble-fente-auto:v1', encoded, telephone].join('\n');
  const signature = sign(null, Buffer.from(message), privateKey).toString('base64url');
  return {
    uid,
    body: {
      nom: 'cfa-test-' + uid, telephone, ville: 'Abidjan x noir', offre: 'Comble_fente',
      tag: 'Comble_fente', quantite: 1, montant_total: '4900', order_id: ref,
      cfa_origin: encoded + '.' + signature
    }
  };
}

// Passage dans les vrais middlewares Express, sans écoute réseau ni fournisseur SMS.
function fixture(t, db) {
  for (const key of ['SMS_ENABLED', 'SMS_ORDER_CREATED']) {
    const original = process.env[key];
    process.env[key] = 'true';
    t.after(() => {
      if (original === undefined) delete process.env[key];
      else process.env[key] = original;
    });
  }
  const messages = [];
  const router = express.Router();
  router.post('/google-sheet', googleSheetHandlers({
    db,
    verifyOrigin: body => verifyCfaOrigin(body, publicKey),
    templates: { orderCreated: async () => 'Confirmation simulée' },
    sendMessage: async (_phone, _message, metadata) => {
      messages.push(metadata);
      return { success: true };
    }
  }));
  const post = body => new Promise((resolve, reject) => {
    const response = {
      statusCode: 200,
      status(code) { this.statusCode = code; return this; },
      json(data) { resolve({ status: this.statusCode, data }); }
    };
    router.handle({ method: 'POST', url: '/google-sheet', body, headers: {} }, response,
      error => reject(error ?? new Error('Route absente')));
  });
  return { post, messages };
}

function fakeDatabase() {
  const writes = [];
  return {
    writes,
    product: { findFirst: async () => ({ id: 4, nom: 'Comble-Fente', prixUnitaire: 6900 }) },
    orderAttribution: { findUnique: async ({ where }) =>
      writes.find(data => data.attribution?.create.uid === where.uid) ?? null },
    order: { create: async ({ data }) => {
      writes.push(data);
      return { id: writes.length, orderReference: 'interne', ...data };
    } }
  };
}

test('Commandes v2 des cinq pages : conserver la quantité, le prix, la variante et la référence catalogue', async t => {
  for (const [slug, id, code, option, amount] of [
    ['photogray4455', 'PHOTOGRAY_M2', 'PHOTOGRAY', 'M2', 7900],
    ['habillage-volant', 'HABILLAGE-VOLANT_R4', 'HABILLAGE-VOLANT', 'R4', 19000],
    ['lampe-solaire', 'Lampe-Solaire-A', 'LAMPE-SOLAIRE-A', '', 9500],
    ['lampe-solaire', 'Lampe-Solaire-B', 'LAMPE-SOLAIRE-B', '', 9500],
    ['joker-auto', 'Joker-Auto', 'JOKER-AUTO', '', 9800],
    ['spray-verrue', 'TagRecede', 'TAGRECEDE', '', 16900],
    ['autre', 'PHOTOGRAY_M2', 'PHOTOGRAY_M2', '', 3000]
  ]) {
    const db = fakeDatabase();
    db.product.findFirst = async ({ where }) => {
      assert.equal(where.code.equals, code);
      return { id: 7, code, nom: code, codesModele: ['R4'], prixUnitaire: 1 };
    };
    const { post, messages } = fixture(t, db);
    const quantite = code === 'PHOTOGRAY' ? 1 : 2;
    const tag = quantite + '_' + id;
    const origin = { v: 2, uid: randomUUID(), ref: 'AF-835', source: 'facebook', medium: 'paid_social',
      metaClick: true, campaignId: null, adsetId: null, adId: '12345678',
      tunnelUrl: 'https://africastoresh.site/' + slug + '/', pixelId: '12345678', tag, amount };
    const encoded = Buffer.from(JSON.stringify(origin)).toString('base64url');
    const signature = sign(null, Buffer.from(['afgestion:tunnel:origin:v2', encoded, telephone].join('\n')), privateKey);
    const body = { nom: 'Test', ville: 'Man', telephone, tag, quantite, montant_total: String(amount),
      order_id: origin.ref, cfa_origin: encoded + '.' + signature.toString('base64url'), notes: 'Variante: N/A' };
    assert.equal((await post({ ...body, tag: tag + 'X' })).status, 400);
    for (const duplicate of [false, true]) {
      assert.deepEqual((await post(body)).data, { success: true, cfa_uid: origin.uid, duplicate });
    }
    assert.equal(messages.length, 1);
    const order = db.writes[0];
    assert.equal(order.attribution.create.originProductCode, code);
    assert.equal(order.clientVille, 'Man');
    assert.equal(order.quantite, quantite);
    assert.equal(order.montant, amount);
    if (code === 'PHOTOGRAY') assert.equal(order.noteGestionnaire, 'Variante: ' + option);
    if (code === 'HABILLAGE-VOLANT') assert.equal(order.codeModele, option);
  }
});

test('CFA signé : nouvel enregistrement atomique, rejeu sans double SMS et aucune trace du contenu', async t => {
  const db = fakeDatabase();
  const { post, messages } = fixture(t, db);
  const { body, uid } = signedOrder();
  const logs = ['log', 'error', 'warn'].map(key => t.mock.method(console, key, () => {}));
  for (const duplicate of [false, true]) {
    assert.deepEqual(await post(body), { status: 200, data: { success: true, cfa_uid: uid, duplicate } });
  }
  assert.equal(db.writes.length, 1);
  const order = db.writes[0];
  assert.deepEqual(order.attribution.create, verifyCfaOrigin(body, publicKey));
  assert.equal(order.montant, 4900);
  assert.equal(order.status, 'NOUVELLE');
  assert.equal(order.sourceCampagne, 'Facebook Ads');
  assert.equal(order.sourcePage, 'Comble_fente');
  assert.equal(order.noteGestionnaire, null);
  assert.deepEqual(messages, [{ orderId: 1, type: 'ORDER_CREATED' }]);
  for (const log of logs) assert.equal(log.mock.callCount(), 0);
});

test('CFA invalide : aucune création, aucune donnée sensible en réponse, aucun repli historique', async t => {
  const { body } = signedOrder();
  const db = fakeDatabase();
  const { post, messages } = fixture(t, db);
  for (const change of [
    { tag: 'Autre' }, { tag: 'comble_fente' }, { tag: null }, { telephone: '' },
    { telephone: '0700000001' }, { order_id: 'CF-20261218-120000-AB13' }, { order_id: null },
    { cfa_origin: '' }, { cfa_origin: [] }, { cfa_origin: null }, { cfa_origin: 'refusé' }
  ]) {
    const result = await post({ ...body, ...change });
    assert.deepEqual(result, { status: 400, data: { success: false, error: 'Données invalides' } });
  }
  assert.equal(db.writes.length, 0);
  assert.equal(messages.length, 0);
});

test('deux UID distincts avec le même téléphone et la même référence restent deux commandes', async t => {
  const db = fakeDatabase();
  const { post, messages } = fixture(t, db);
  process.env.SMS_ORDER_CREATED = 'false';
  const first = signedOrder();
  const second = signedOrder({
    source: null, medium: null, metaClick: false, campaignId: null, adsetId: null, adId: null
  });
  for (const { body, uid } of [first, second]) {
    assert.deepEqual(await post(body), { status: 200, data: { success: true, cfa_uid: uid, duplicate: false } });
  }
  assert.equal(db.writes.length, 2);
  assert.equal(db.writes[1].attribution.create.source, null);
  assert.equal(db.writes[1].attribution.create.metaClick, false);
  assert.equal(messages.length, 0);
});

test('un conflit concurrent ne devient un accusé de réception que si le même UID existe', async t => {
  const { uid, body } = signedOrder();
  const db = fakeDatabase();
  let found = null;
  let concurrent = false;
  db.orderAttribution.findUnique = async () => found;
  db.order.create = async () => {
    if (concurrent) found = { uid };
    throw Object.assign(new Error('conflit simulé'), { code: 'P2002' });
  };
  const { post, messages } = fixture(t, db);
  assert.deepEqual(await post(body), { status: 500, data: { success: false, error: 'Erreur serveur' } });
  concurrent = true;
  assert.deepEqual(await post(body), { status: 200, data: { success: true, cfa_uid: uid, duplicate: true } });
  assert.equal(messages.length, 0);
});

test('sans cfa_origin le format et la notification existants restent inchangés', async t => {
  const db = fakeDatabase();
  const { post, messages } = fixture(t, db);
  t.mock.method(console, 'log', () => {});
  const { body } = signedOrder();
  delete body.cfa_origin;
  const result = await post(body);
  assert.equal(result.status, 200);
  assert.deepEqual(result.data, {
    success: true, order_id: 1, order_reference: 'interne', message: 'Commande ajoutée dans "À appeler"'
  });
  assert.equal(db.writes[0].montant, 4900);
  assert.equal('attribution' in db.writes[0], false);
  assert.deepEqual(messages, [{ orderId: 1, type: 'ORDER_CREATED' }]);
});

// Ne jamais reprendre la connexion de l'application, même si un .env est présent.
const testUrl = process.env.META_TEST_DATABASE_URL;
test('PostgreSQL local : deux créations simultanées puis rejeu après suppression', {
  skip: !testUrl && 'META_TEST_DATABASE_URL absente'
}, async t => {
  const url = new URL(testUrl);
  if (!['postgresql:', 'postgres:'].includes(url.protocol) ||
      !['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname) || url.pathname !== '/meta_test' ||
      url.hash || [...url.searchParams].some(([k, v]) => k !== 'schema' || v !== 'public')) {
    throw new Error('Le test exige une base PostgreSQL locale nommée meta_test.');
  }
  if (url.hostname === 'localhost') url.hostname = '127.0.0.1';
  const db = new PrismaClient({ datasources: { db: { url: url.href } } });
  const { body, uid } = signedOrder();
  const { post, messages } = fixture(t, db);
  const where = { clientNom: body.nom };
  const code = 'cfa-observation-' + uid;
  t.after(async () => {
    try {
      await db.order.deleteMany({ where });
      await db.orderAttribution.deleteMany({ where: { uid } });
      await db.product.deleteMany({ where: { code } });
    } finally {
      await db.$disconnect();
    }
  });
  const replies = await Promise.all([post(body), post(body)]);
  replies.sort((a, b) => Number(a.data.duplicate) - Number(b.data.duplicate));
  assert.deepEqual(replies, [false, true].map(duplicate => ({
    status: 200, data: { success: true, cfa_uid: uid, duplicate }
  })));
  const orders = await db.order.findMany({ where });
  assert.equal(orders.length, 1);
  assert.equal('attribution' in orders[0], false);
  assert.equal(orders[0].montant, 4900);
  const marker = () => db.orderAttribution.findUnique({ where: { uid } });
  const link = await marker();
  assert.deepEqual(link, {
    ...verifyCfaOrigin(body, publicKey), originPixelId: null, originProductCode: null,
    orderId: orders[0].id, createdAt: link.createdAt
  });

  // Isoler le comptage de tout produit préexistant dans la base temporaire.
  const product = await db.product.create({ data: { code, nom: code, prixUnitaire: 4900 } });
  const orderId = orders[0].id;
  const createdAt = orders[0].createdAt;
  const lastInstant = new Date(createdAt.getTime() + 7 * 86400000);
  const pixels = [{ id: 1, observe: true, productIds: [product.id], tunnelUrls: [CFA_TUNNEL] }];
  const observe = (now = createdAt) => getMetaObservation(db, pixels, now);
  assert.equal((await observe()).origins[1].linked, 0);
  await db.order.update({ where: { id: orderId }, data: { productId: product.id } });
  const expected = {
    linked: 1, clicks: 1, withAd: 1, unknown: 0,
    paid: { total: 0, withClick: 0, withAd: 0, undated: 0, recent: [] },
    recent: [{
      ref, source: 'facebook', medium: 'paid_social', metaClick: true,
      campaignId: '120000000000000001', adsetId: '120000000000000002', adId: '120000000000000003',
      order: { id: orderId, status: 'NOUVELLE' }
    }]
  };
  for (const date of [createdAt, lastInstant]) {
    const result = await observe(date);
    assert.deepEqual(result.origins[1], expected);
    assert.deepEqual(result.counts[1], { total: 1, ongoing: 1, delivered: 0, cancelled: 0 });
  }
  assert.equal((await observe(new Date(createdAt.getTime() - 1))).origins[1].linked, 0);
  assert.equal((await observe(new Date(lastInstant.getTime() + 1))).origins[1].linked, 0);
  await db.order.update({ where: { id: orderId }, data: { deliveryType: 'EXPRESS' } });
  assert.equal((await observe()).origins[1].linked, 0);
  await db.order.update({ where: { id: orderId }, data: { deliveryType: 'LOCAL' } });
  await db.orderAttribution.update({ where: { uid }, data: { tunnelUrl: 'https://example.org/autre/' } });
  assert.equal((await observe()).origins[1].linked, 0);
  await db.orderAttribution.update({ where: { uid }, data: { tunnelUrl: CFA_TUNNEL } });
  await db.order.delete({ where: { id: orders[0].id } });
  assert.equal((await marker()).orderId, null);
  assert.equal((await observe()).origins[1].linked, 0);
  assert.deepEqual(await post(body), { status: 200, data: { success: true, cfa_uid: uid, duplicate: true } });
  assert.equal(await db.order.count({ where }), 0);
  assert.deepEqual(messages, [{ orderId: orders[0].id, type: 'ORDER_CREATED' }]);
});
