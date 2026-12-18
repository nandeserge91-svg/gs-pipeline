import test from 'node:test';
import assert from 'node:assert/strict';
import { randomInt, randomUUID, verify } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { CFA_TUNNEL, cfaPublicKey } from '../services/cfa-signature.service.js';
import { enqueueCfaDelivery, dispatchCfaDelivery } from '../services/cfa-delivery-notice.service.js';
import { getCfaNoticePublicKey } from '../services/cfa-notice-signature.service.js';
import { getMetaObservation } from '../services/meta-observation.service.js';
import { listCfaPaidDeliveries, readCfaPurchase } from '../services/meta-paid-delivery.service.js';

const testUrl = process.env.META_TEST_DATABASE_URL;

test('PostgreSQL local : livraisons payées Comble-Fente, corrections et période de livraison', {
  skip: !testUrl && 'META_TEST_DATABASE_URL absente'
}, async t => {
  // Ne jamais ouvrir la base de l'application, même si un .env est présent.
  const url = new URL(testUrl);
  if (!['postgresql:', 'postgres:'].includes(url.protocol) ||
      !['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname) || url.pathname !== '/meta_test' ||
      url.hash || [...url.searchParams].some(([k, v]) => k !== 'schema' || v !== 'public')) {
    throw new Error('Le test exige une base PostgreSQL locale nommée meta_test.');
  }
  if (url.hostname === 'localhost') url.hostname = '127.0.0.1';
  const db = new PrismaClient({ datasources: { db: { url: url.href } } });
  t.after(() => db.$disconnect());

  // Un rollback explicite retire toutes les données fictives, y compris les marqueurs orphelins.
  const rollback = new Error('Fin du jeu de données temporaire');
  await assert.rejects(db.$transaction(async tx => {
    const until = new Date('2026-12-18T10:00:00Z');
    const since = new Date('2026-12-11T10:00:00Z');
    const createdAt = new Date('2026-12-01T08:00:00Z');
    const period = { since, until };
    const adId = '120000000000000003';
    const otherUrl = 'https://example.org/autre/';
    const createProduct = () => tx.product.create({
      data: { code: 'cfa-paid-' + randomUUID(), nom: 'Article test', prixUnitaire: 4900 }
    });
    const product = await createProduct();
    const other = await createProduct();
    const pixel = { id: 42, observe: true, productIds: [product.id], tunnelUrls: [CFA_TUNNEL] };
    const list = () => listCfaPaidDeliveries(tx, pixel, period);
    const observation = async () => (await getMetaObservation(tx, [pixel], until)).origins[pixel.id];

    let sequence = 0;
    async function createOrder(values = {}, origin = {}) {
      const uid = randomUUID();
      const ref = 'CF-20261201-080000-' + String(++sequence).padStart(4, '0');
      const order = await tx.order.create({
        data: {
          clientNom: 'Client fictif', clientTelephone: '0700000000', clientVille: 'Ville test',
          produitNom: product.nom, productId: product.id, montant: 4900, quantite: 1,
          status: 'LIVREE', deliveryType: 'LOCAL', createdAt, deliveredAt: until,
          ...values,
          ...(origin !== null && { attribution: { create: {
            uid, ref, tunnelUrl: CFA_TUNNEL, metaClick: true, adId, createdAt, ...origin
          } } })
        },
        select: { id: true }
      });
      return { id: order.id, uid, ref };
    }

    const first = await createOrder({ status: 'ASSIGNEE', deliveredAt: null });
    const update = data => tx.order.update({ where: { id: first.id }, data, select: { deliveredAt: true } });
    assert.deepEqual(await list(), []);
    await update({ status: 'LIVREE', deliveredAt: since });
    const [event] = await list();
    // Liste exhaustive des champs publics. Pas de prix, téléphone, nom, adresse ni note.
    assert.deepEqual(event, {
      orderId: first.id, ref: first.ref, eventName: 'Purchase',
      eventId: 'cfa-livree-' + first.uid, deliveredAt: since, metaClick: true, adId
    });
    await update({ status: 'LIVREE', deliveredAt: until });
    assert.deepEqual(await list(), [{ ...event, deliveredAt: until }]);
    // Une correction ne remet pas forcément deliveredAt à null.
    assert.deepEqual(await update({ status: 'REFUSEE' }), { deliveredAt: until });
    assert.deepEqual(await list(), []);
    assert.equal((await observation()).paid.total, 0);
    await update({ status: 'LIVREE', deliveredAt: until });
    assert.deepEqual(await list(), [{ ...event, deliveredAt: until }]);

    const second = await createOrder({ deliveredAt: since }, { adId: null });
    const middle = new Date('2026-12-15T10:00:00Z');
    const untracked = await createOrder({ deliveredAt: middle }, { metaClick: false, adId: null });
    const noDate = await createOrder({ deliveredAt: null });
    const expired = await createOrder({ deliveredAt: new Date(since.getTime() - 1) });
    const future = await createOrder({ deliveredAt: new Date(until.getTime() + 1) });
    const wrongProduct = await createOrder({ productId: other.id });
    const wrongPage = await createOrder({}, { tunnelUrl: otherUrl });
    const prepaid = await createOrder({ deliveryType: 'EXPEDITION' });
    const express = await createOrder({ deliveryType: 'EXPRESS' });
    for (const status of ['NOUVELLE', 'A_APPELER', 'VALIDEE', 'ANNULEE', 'INJOIGNABLE',
      'ASSIGNEE', 'REFUSEE', 'ANNULEE_LIVRAISON', 'RETOURNE', 'EXPEDITION',
      'EXPRESS', 'EXPRESS_ARRIVE', 'EXPRESS_LIVRE']) {
      await createOrder({ status });
    }
    await createOrder({}, null);
    const removed = await createOrder();
    await tx.order.delete({ where: { id: removed.id } });
    const orphan = await tx.orderAttribution.findUnique({ where: { uid: removed.uid }, select: { orderId: true } });
    assert.deepEqual(orphan, { orderId: null });

    const current = await list();
    assert.deepEqual(current.map(row => row.orderId).sort((a, b) => a - b),
      [first.id, second.id, untracked.id, noDate.id]);
    assert.equal(new Set(current.map(row => row.eventId)).size, 4);
    assert.equal(current.find(row => row.orderId === noDate.id).deliveredAt, null);
    assert.ok((await listCfaPaidDeliveries(tx, pixel)).some(row => row.orderId === expired.id));
    assert.deepEqual(await listCfaPaidDeliveries(tx, { ...pixel, observe: false }), []);
    assert.deepEqual(await listCfaPaidDeliveries(tx, { ...pixel, tunnelUrls: [otherUrl] }), []);
    const stats = await observation();
    assert.equal(stats.linked, 0); // Commandes créées avant le début de la fenêtre.
    assert.deepEqual(stats.paid, {
      total: 3, withAd: 1, withClick: 2, undated: 1,
      recent: [
        { orderId: first.id, ref: first.ref, deliveredAt: until, adId },
        { orderId: untracked.id, ref: untracked.ref, deliveredAt: middle, adId: null },
        { orderId: second.id, ref: second.ref, deliveredAt: since, adId: null }
      ]
    });

    // Dans la transaction de test uniquement, rattacher le tunnel à un pixel
    // éphémère. Le rollback restaure aussi son éventuelle configuration initiale.
    const pixelId = String(randomInt(10_000_000_000_000, 100_000_000_000_000));
    const configured = await tx.metaPixel.create({
      data: { name: 'Test CFA', pixelId, observe: true, products: { create: { productId: product.id } } }
    });
    const purchase = ({ uid, ref }, fields = {}) => readCfaPurchase(tx, { uid, ref, pixelId, ...fields }, until);
    assert.equal((await purchase(first)).eligible, false);
    await tx.metaPixelTunnel.upsert({
      where: { url: CFA_TUNNEL },
      update: { metaPixelId: configured.id },
      create: { url: CFA_TUNNEL, metaPixelId: configured.id }
    });
    for (const item of [wrongProduct, wrongPage, prepaid, express, removed, noDate, second, expired, future]) {
      assert.deepEqual(await purchase(item), { uid: item.uid, ref: item.ref, pixelId, eligible: false });
    }
    assert.equal((await purchase(first, { ref: second.ref })).eligible, false);
    assert.equal((await purchase(first, { uid: randomUUID() })).eligible, false);
    assert.equal((await purchase(first, { pixelId: pixelId + '1' })).eligible, false);
    assert.equal((await purchase(untracked)).eligible, true);
    for (const montant of [0, -4900, 4.5]) {
      await update({ montant });
      assert.equal((await purchase(first)).eligible, false);
    }
    await update({ montant: 7350 });
    const accepted = {
      uid: first.uid, ref: first.ref, pixelId, eligible: true, eventName: 'Purchase', eventId: event.eventId,
      eventTime: Math.floor(until.getTime() / 1000), value: 7350, currency: 'XOF'
    };
    assert.deepEqual(await purchase(first), accepted);
    const enqueue = async item => enqueueCfaDelivery(tx, await tx.order.findUniqueOrThrow({
      where: { id: item.id }, select: { id: true, status: true, deliveryType: true, productId: true }
    }), until);
    for (const item of [wrongProduct, wrongPage, prepaid, express]) {
      assert.equal(await enqueue(item), false);
    }
    assert.equal(await enqueue(first), true);
    assert.equal(await enqueue(first), false);
    const publicKey = cfaPublicKey(await getCfaNoticePublicKey(tx));
    const clock = () => until;
    let transfers = 0;
    const post = async ({ payload, signature }) => {
      transfers++;
      assert.ok(verify(null, Buffer.from('afgestion:comble-fente-auto:purchase:v1\n' + payload),
        publicKey, Buffer.from(signature, 'base64url')));
      const { eligible, ...wanted } = accepted;
      assert.deepEqual(JSON.parse(Buffer.from(payload, 'base64url')), { ...wanted, timestamp: accepted.eventTime });
      return { http: 200, ack: { status: 'sent', eventId: event.eventId } };
    };
    const run = (item, transport = post) => dispatchCfaDelivery(tx, item.uid, { clock, post: transport });
    const concurrent = await Promise.all([run(first), run(first)]);
    assert.deepEqual(concurrent.sort(), ['sent', 'skipped']);
    assert.equal(transfers, 1);
    assert.equal((await observation()).paid.recent.find(x => x.orderId === first.id).noticeStatus, 'sent');
    const notice = await tx.cfaDeliveryNotice.findUniqueOrThrow({ where: { uid: first.uid } });
    assert.equal(notice.status, 'sent');
    assert.equal(notice.attempts, 1);
    assert.equal(notice.lastHttp, 200);
    assert.equal(notice.nextAttemptAt, null);
    await update({ status: 'REFUSEE' });
    assert.equal((await purchase(first)).eligible, false);
    await update({ status: 'LIVREE' });
    assert.deepEqual(await purchase(first), accepted);
    assert.equal(await enqueue(first), false);
    assert.equal(await run(first), 'skipped');
    assert.equal(transfers, 1);
    // Une correction avant la transmission, ou avant une reprise, doit empêcher l'achat.
    assert.equal(await enqueue(untracked), true);
    await tx.order.update({ where: { id: untracked.id }, data: { status: 'REFUSEE' } });
    assert.equal(await run(untracked), 'ineligible');
    await tx.order.update({ where: { id: untracked.id }, data: { status: 'LIVREE' } });
    assert.equal(await enqueue(untracked), true);
    assert.equal(await run(untracked, async () => { throw new Error('Réseau indisponible'); }), 'retry');
    assert.equal(await run(untracked), 'skipped');
    const retryAt = new Date(+until + 30000);
    await tx.metaPixel.update({ where: { id: configured.id }, data: { observe: false } });
    assert.equal(await dispatchCfaDelivery(tx, untracked.uid, { clock: () => retryAt, post }), 'ineligible');
    assert.equal(transfers, 1);
    assert.equal((await purchase(first)).eligible, false);
    throw rollback;
  }, { timeout: 30000 }), error => error === rollback);
});
