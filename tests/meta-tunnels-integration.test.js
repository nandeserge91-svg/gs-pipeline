import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomInt, randomUUID, sign, verify } from 'node:crypto';
import express from 'express';
import { PrismaClient } from '@prisma/client';
import { googleSheetHandlers } from '../routes/webhook.routes.js';
import { CFA_TUNNEL, cfaPublicKey, verifyCfaOrigin } from '../services/cfa-signature.service.js';
import { enqueueCfaDelivery, dispatchCfaDelivery } from '../services/cfa-delivery-notice.service.js';
import { getCfaNoticePublicKey } from '../services/cfa-notice-signature.service.js';
import { getMetaObservation } from '../services/meta-observation.service.js';
import { readCfaPurchase } from '../services/meta-paid-delivery.service.js';

const testUrl = process.env.META_TEST_DATABASE_URL;

function localDatabase(raw) {
  let url;
  try { url = new URL(raw); } catch { throw new Error('Adresse PostgreSQL de test invalide.'); }
  if (!['postgresql:', 'postgres:'].includes(url.protocol) ||
      !['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname) ||
      url.pathname !== '/meta_test' || url.hash ||
      [...url.searchParams].some(([key, value]) => key !== 'schema' || value !== 'public')) {
    throw new Error('Le test exige une base PostgreSQL locale nommée meta_test.');
  }
  if (url.hostname === 'localhost') url.hostname = '127.0.0.1';
  return url.href;
}

function webhook(tx, publicKey) {
  const router = express.Router();
  router.post('/google-sheet', googleSheetHandlers({
    db: tx, verifyOrigin: body => verifyCfaOrigin(body, publicKey),
    templates: { orderCreated: async () => 'Message simulé' },
    sendMessage: async () => ({ success: true })
  }));
  return body => new Promise((resolve, reject) => {
    const res = {
      statusCode: 200,
      status(code) { this.statusCode = code; return this; },
      json(data) { resolve({ status: this.statusCode, data }); }
    };
    router.handle({ method: 'POST', url: '/google-sheet', body, headers: {} }, res,
      error => reject(error ?? new Error('Route introuvable')));
  });
}

test('PostgreSQL local : deux tunnels signés sur un pixel, du formulaire au reçu de livraison', {
  skip: !testUrl && 'META_TEST_DATABASE_URL absente'
}, async t => {
  const db = new PrismaClient({ datasources: { db: { url: localDatabase(testUrl) } } });
  t.after(() => db.$disconnect());

  // Le routeur Express est appelé en mémoire. Même la fonction de transport
  // de production s'arrête à ce faux destinataire, sans contacter la boutique.
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const envelope = JSON.parse(options.body);
    const event = JSON.parse(Buffer.from(envelope.payload, 'base64url'));
    requests.push({ path: new URL(url).pathname, method: options.method, envelope, event });
    return Response.json({ status: 'sent', eventId: event.eventId });
  });

  // Le rollback retire aussi la clé de notification éventuellement créée.
  const rollback = new Error('Fin des données fictives');
  await assert.rejects(db.$transaction(async tx => {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const post = webhook(tx, publicKey);
    const id = randomUUID();
    const pixelId = String(randomInt(10_000_000, 90_000_000));
    const page = code => new URL('/test-' + code + '-' + id + '/', CFA_TUNNEL).href;
    const pages = [page('a'), page('b')];
    const products = [];
    for (const label of ['Alpha', 'Beta']) {
      const code = label + '-' + id;
      products.push(await tx.product.create({
        data: { code, nom: code, prixUnitaire: 3100, prix2: 5900 }
      }));
    }
    const productIds = products.map(p => p.id);
    const setting = await tx.metaPixel.create({ data: {
      name: 'Test v2 ' + id, pixelId, observe: true,
      products: { create: productIds.map(productId => ({ productId })) },
      tunnels: { create: pages.map(url => ({ url })) }
    } });
    const pixel = { id: setting.id, pixelId, observe: true, productIds, tunnelUrls: pages };
    const now = new Date(Date.now() + 30_000);
    const deliveredAt = new Date(now.getTime() - 5000);
    const summary = (config = pixel) => getMetaObservation(tx, [config], now);
    const notice = uid => tx.cfaDeliveryNotice.findUnique({ where: { uid } });
    const send = uid => dispatchCfaDelivery(tx, uid, { clock: () => now });

    let sequence = 0;
    async function submit(index, extra = {}) {
      const product = products[index];
      const data = {
        v: 2, uid: randomUUID(), ref: 'AF-' + (++sequence), tunnelUrl: pages[index],
        pixelId, tag: '2_' + product.code, amount: 12900,
        source: 'facebook', medium: 'paid_social', metaClick: true,
        campaignId: '75000001', adsetId: '75000002', adId: '75000003', ...extra
      };
      const telephone = '+225 07 00 00 00 00';
      const payload = Buffer.from(JSON.stringify(data)).toString('base64url');
      const message = ['afgestion:tunnel:origin:v2', payload, telephone.replace(/\D/g, '')].join('\n');
      const signature = sign(null, Buffer.from(message), privateKey).toString('base64url');
      const body = {
        nom: 'Test ' + data.uid, telephone, ville: 'Ville fictive', tag: data.tag,
        offre: product.nom, quantite: 2, montant_total: String(data.amount),
        order_id: data.ref, cfa_origin: payload + '.' + signature
      };
      for (const change of [{ quantite: 1 }, { montant_total: '5900' }, { tag: '2_Inconnu' }]) {
        assert.equal((await post({ ...body, ...change })).status, 400);
      }
      for (const duplicate of [false, true]) {
        assert.deepEqual(await post(body), {
          status: 200, data: { success: true, duplicate, cfa_uid: data.uid }
        });
      }
      const link = await tx.orderAttribution.findUniqueOrThrow({
        where: { uid: data.uid }, include: { order: true }
      });
      assert.equal(link.tunnelUrl, data.tunnelUrl);
      assert.equal(link.originPixelId, data.pixelId);
      assert.equal(link.originProductCode, product.code.toUpperCase());
      assert.equal(link.order.productId, product.id);
      assert.equal(link.order.quantite, 2);
      assert.equal(link.order.montant, data.amount);
      assert.equal(link.order.status, 'NOUVELLE');
      assert.equal(await tx.order.count({ where: { clientNom: body.nom } }), 1);
      return link;
    }

    async function change(link, status, patch = {}) {
      const order = await tx.order.update({
        where: { id: link.orderId }, data: { status, ...(status === 'LIVREE' && { deliveredAt }), ...patch }
      });
      return enqueueCfaDelivery(tx, order, now);
    }
    const purchase = link => readCfaPurchase(tx, { ...link, pixelId }, now);

    const first = await submit(0);
    const second = await submit(1, {
      source: null, medium: null, metaClick: false, campaignId: null, adsetId: null, adId: null
    });
    assert.equal(await change(second, 'ANNULEE'), false);
    assert.equal(await notice(second.uid), null);
    const initial = await summary();
    assert.deepEqual(initial.counts[setting.id], { total: 2, ongoing: 1, cancelled: 1, delivered: 0 });
    const origins = initial.origins[setting.id];
    assert.equal(origins.linked, 2);
    assert.equal(origins.unknown, 1);
    assert.equal(origins.clicks, 1);
    assert.equal(origins.withAd, 1);
    assert.equal(origins.paid.total, 0);
    for (const [index, order] of [first, second].entries()) {
      const single = await summary({ ...pixel, tunnelUrls: [pages[index]] });
      assert.deepEqual(single.origins[setting.id].recent.map(row => row.ref), [order.ref]);
    }

    assert.equal(await change(first, 'LIVREE'), true);
    assert.equal(await change(first, 'LIVREE'), false);
    assert.equal((await notice(first.uid)).status, 'pending');
    const publicNoticeKey = cfaPublicKey(await getCfaNoticePublicKey(tx));
    assert.equal(await send(first.uid), 'sent');
    assert.equal(await send(first.uid), 'skipped');
    assert.equal(requests.length, 1);
    const { path, method, envelope, event } = requests[0];
    assert.equal(path, '/wp-json/afg-meta/v1/delivery');
    assert.equal(method, 'POST');
    assert.deepEqual(Object.keys(envelope).sort(), ['payload', 'signature']);
    assert.ok(verify(null, Buffer.from('afgestion:tunnel:purchase:v2\n' + envelope.payload),
      publicNoticeKey, Buffer.from(envelope.signature, 'base64url')));
    assert.deepEqual(event, {
      uid: first.uid, ref: first.ref, pixelId, tunnelUrl: pages[0], eventName: 'Purchase',
      eventId: 'afg-livree-' + first.uid, eventTime: Math.floor(+deliveredAt / 1000),
      value: 12900, currency: 'XOF', timestamp: Math.floor(+now / 1000)
    });
    const paid = (await summary()).origins[setting.id].paid;
    assert.equal(paid.total, 1);
    assert.equal(paid.recent[0].noticeStatus, 'sent');
    assert.equal((await notice(first.uid)).nextAttemptAt, null);
    assert.equal(await change(first, 'REFUSEE'), false);
    assert.equal((await summary()).origins[setting.id].paid.total, 0);
    assert.equal(await change(first, 'LIVREE'), false); // un envoi confirmé est définitif

    // Un autre pixel ou une autre page ne suffit pas, même pour le bon produit.
    for (const mismatch of [{ pixelId: pixelId + '1' }, { tunnelUrl: page('hors-pilote') }]) {
      const wrong = await submit(0, mismatch);
      assert.equal(await change(wrong, 'LIVREE'), false);
      assert.equal((await purchase(wrong)).eligible, false);
      assert.equal(await notice(wrong.uid), null);
    }
    assert.equal((await summary()).origins[setting.id].linked, 2);
    const wrongProduct = await submit(0);
    assert.equal(await change(wrongProduct, 'LIVREE', { productId: products[1].id }), false);
    assert.equal((await purchase(wrongProduct)).eligible, false);
    assert.equal(await notice(wrongProduct.uid), null);
    const corrected = (await summary()).origins[setting.id];
    assert.equal(corrected.linked, 2);
    assert.equal(corrected.paid.total, 1);
    assert.deepEqual(corrected.paid.recent.map(row => row.ref), [first.ref]);

    // Revoir l'éligibilité après chaque modification survenue pendant l'attente.
    assert.equal(await change(second, 'LIVREE'), true);
    assert.equal(await change(second, 'REFUSEE'), false);
    assert.equal(await send(second.uid), 'ineligible');
    assert.equal(await change(second, 'LIVREE'), true);
    await tx.metaPixel.update({ where: { id: pixel.id }, data: { observe: false } });
    assert.equal(await send(second.uid), 'ineligible');
    await tx.metaPixel.update({ where: { id: pixel.id }, data: { observe: true } });
    assert.equal(await change(second, 'LIVREE'), true);
    await tx.order.update({ where: { id: second.orderId }, data: { productId: products[0].id } });
    assert.equal(await send(second.uid), 'ineligible');
    assert.equal(requests.length, 1);
    assert.equal((await summary()).origins[setting.id].linked, 1);
    assert.equal(await change(second, 'LIVREE', { productId: products[1].id }), true);
    assert.equal(await send(second.uid), 'sent');
    assert.equal(requests.length, 2);
    assert.equal(requests[1].event.tunnelUrl, pages[1]);
    assert.equal(requests[1].event.eventId, 'afg-livree-' + second.uid);
    const final = (await summary()).origins[setting.id];
    assert.equal(final.linked, 2);
    assert.equal(final.paid.total, 2);
    assert.equal(final.paid.recent.every(row => row.noticeStatus === 'sent'), true);
    throw rollback;
  }, { timeout: 30000 }), error => {
    if (error !== rollback) throw error;
    return true;
  });
});
