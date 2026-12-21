import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';

const testUrl = process.env.DAILY_POINT_TEST_DATABASE_URL;
const beforeCarry = '2026-12-19';
const previousDay = '2026-12-20';
const day = '2026-12-21';

function checkDatabase() {
  let url;
  try { url = new URL(testUrl); } catch { throw new Error('URL PostgreSQL de test invalide.'); }
  if (process.env.DATABASE_URL !== testUrl ||
      !['postgresql:', 'postgres:'].includes(url.protocol) || url.hostname !== '127.0.0.1' ||
      url.pathname !== '/meta_test' || url.hash ||
      (url.search !== '' && url.search !== '?schema=public')) {
    throw new Error('DATABASE_URL et DAILY_POINT_TEST_DATABASE_URL doivent désigner la même base PostgreSQL de test 127.0.0.1/meta_test.');
  }
}

// Appel direct sans serveur. Chaque compte conserve le même jeton après désactivation.
function call(router, user, method, url, body = {}) {
  return new Promise((resolve, reject) => {
    const req = {
      method, url, body, query: Object.fromEntries(new URL(url, 'http://127.0.0.1').searchParams),
      headers: user ? { authorization: 'Bearer ' + user.token } : {}
    };
    const res = {
      statusCode: 200,
      set() { return this; },
      status(code) { this.statusCode = code; return this; },
      json(data) { resolve({ status: this.statusCode, data: JSON.parse(JSON.stringify(data)) }); }
    };
    router.handle(req, res, error => reject(error ?? new Error('Route introuvable ' + method + ' ' + url)));
  });
}

test('Point appelants PostgreSQL, droits, corrections, contrôle de caisse et archives', {
  skip: !testUrl && 'DAILY_POINT_TEST_DATABASE_URL absente',
  timeout: 60000
}, async t => {
  checkDatabase();
  const oldSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = randomUUID();
  t.after(() => {
    if (oldSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = oldSecret;
  });
  const { default: db } = await import('../config/prisma.js');
  const ids = [];
  const orderIds = [];
  t.after(async () => {
    try {
      if (!ids.length) return;
      const actors = { actorId: { in: ids } };
      await db.$transaction([
        db.dailyCallerTotal.deleteMany({ where: actors }),
        db.dailyEntry.deleteMany({ where: actors }),
        db.dailyClosure.deleteMany({ where: actors }),
        db.order.deleteMany({ where: { id: { in: orderIds } } }),
        db.user.deleteMany({ where: { id: { in: ids } } })
      ]);
    } finally {
      await db.$disconnect();
    }
  });
  // Les deux tests du journal utilisent la caisse du 20 dans meta_test.
  // Le verrou de test est libéré par $disconnect après le nettoyage.
  await db.$executeRaw`SELECT pg_advisory_lock(210612, 99)`;
  const { default: router } = await import('../routes/daily-point.routes.js');
  const callerDays = { in: [beforeCarry, previousDay, day] };
  assert.deepEqual(await Promise.all([
    db.dailyCallerTotal.count({ where: { day: callerDays } }),
    db.dailyClosure.count({ where: { day: callerDays } }),
    db.dailyEntry.count({ where: { OR: [{ day }, { booked: day }] } }),
    db.deliveryList.count({ where: { date: {
      gte: new Date(day + 'T00:00:00Z'), lt: new Date('2026-12-22T00:00:00Z')
    } } })
  ]), [0, 0, 0, 0], 'Les feuilles appelants du 19 au 21 et la caisse du 21 doivent être libres.');

  async function account(role, prenom, actif = true) {
    const { id } = await db.user.create({
      data: { role, prenom, nom: 'Fictif', actif, email: randomUUID() + '@example.invalid', password: randomUUID() },
      select: { id: true }
    });
    ids.push(id);
    return { id, token: jwt.sign({ userId: id, role }, process.env.JWT_SECRET, { expiresIn: '5m' }) };
  }
  const admin = await account('ADMIN', 'Administration');
  const manager = await account('GESTIONNAIRE', 'Saisie');
  const other = await account('GESTIONNAIRE', 'Relève');
  const driver = await account('LIVREUR', 'Livraison');
  const stock = await account('GESTIONNAIRE_STOCK', 'Stock');
  const first = await account('APPELANT', 'Premier');
  const second = await account('APPELANT', 'Deuxième');
  const third = await account('APPELANT', 'Troisième');
  const former = await account('APPELANT', 'Ancien', false);

  const at = time => new Date(day + 'T' + time + 'Z');
  const event = (createdAt, newStatus, comment, user = second, oldStatus = 'A_APPELER') =>
    ({ createdAt, oldStatus, newStatus, changedBy: user.id, comment });
  const paid = (time, user) => event(time, 'EXPEDITION',
    'EXPÉDITION - Paiement total: 15000 FCFA via Wave - Réf: TEST-PRIVE | Stock réduit: 3', user);
  async function parcel(history, changes = {}) {
    const order = await db.order.create({ data: {
      clientNom: 'TEST-PRIVE', clientVille: 'Ville fictive', clientTelephone: '0000000000',
      produitNom: 'Article fictif', callerId: first.id, quantite: 3, montant: 15000,
      deliveryType: 'EXPEDITION', status: 'EXPEDITION', montantPaye: 15000, montantRestant: 0,
      expedieAt: at('11:00:00'), ...(history.length && { statusHistory: { create: history } }), ...changes
    }, select: { id: true, orderReference: true } });
    orderIds.push(order.id);
    return order.orderReference;
  }

  async function request(user, method, path, body, expected = 200) {
    const { status, data } = await call(router, user, method, path, body);
    assert.equal(status, expected, `${method} ${path} — ${status} ${data?.error || ''}`);
    return data;
  }
  const point = (user = admin) => request(user, 'GET', '/?day=' + day);
  const sheet = (user, status, date = day) => request(user, 'GET', '/callers?day=' + date, {}, status);
  const entry = (changes = {}) => ({
    day, callerId: first.id, amount: 12000, previousId: null, requestId: randomUUID(), ...changes
  });
  const record = (user, data, status) => request(user, 'POST', '/callers', data, status);
  const close = (revision, verified, status) => request(admin, 'POST', '/close', { day, revision, verified }, status);
  const setActive = (user, actif) => db.user.update({ where: { id: user.id }, data: { actif } });
  const row = (data, user) => data.callers.find(c => c.id === user.id);
  function balance(caller, opening, due, remaining) {
    const days = opening ? [{ day: previousDay, amount: opening }] : [];
    assert.deepEqual([caller.carryIn, caller.carryDays, caller.due, caller.remaining], [opening, days, due, remaining]);
  }

  async function deniedEverywhere(user, denied, data = entry()) {
    await sheet(user, denied);
    await record(user, data, denied);
    for (const [method, path] of [['GET', '/?day=' + day], ['POST', '/entries'], ['POST', '/close']]) {
      await request(user, method, path, {}, denied);
    }
  }
  await deniedEverywhere(null, 401);
  for (const user of [stock, first, driver]) await deniedEverywhere(user, 403);
  const initial = await sheet(manager);
  assert.deepEqual(await sheet(admin), initial);
  assert.equal(initial.closed, false);
  assert.ok(row(initial, first)?.active);
  assert.equal(row(initial, former), undefined);
  await sheet(manager, 400, '2026-12-18');
  for (const patch of [
    { day: '2026-12-18' }, { day: '2026-02-30' }, { requestId: 'invalide' }, { previousId: 0 },
    { callerId: manager.id }, { callerId: former.id }, { callerId: 0 },
    { amount: -1 }, { amount: 1.5 }, { amount: '1000' }, { amount: null },
    { amount: 1000000000 }, { amount: undefined }
  ]) await record(manager, entry(patch), 400);

  const original = await point();
  const firstEntry = entry();
  const receipt = await record(manager, firstEntry);
  assert.deepEqual(await record(manager, firstEntry), receipt);
  await record(manager, { ...firstEntry, amount: 3000 }, 409);
  await record(other, firstEntry, 409);
  await record(manager, entry(), 409);
  await close(original.revision, 12000, 409);
  const after = await point();
  assert.notEqual(after.revision, original.revision);
  assert.deepEqual([after.callerTotal, after.totalIn, after.net, after.cash.length], [12000, 12000, 12000, 0]);

  // Deux gestionnaires corrigent la même version. Une seule correction remplace la recette.
  const changes = [8500, 9000].map(amount => entry({ previousId: receipt.id, amount }));
  const results = await Promise.all([manager, other].map((user, i) => call(router, user, 'POST', '/callers', changes[i])));
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
  const winner = results.findIndex(r => r.status === 200);
  const current = row(await sheet(manager), first);
  assert.equal(current.amount, changes[winner].amount);
  assert.deepEqual(current.history.map(h => h.id), [results[winner].data.id, receipt.id]);
  assert.deepEqual(current.history.map(h => h.amount), [current.amount, firstEntry.amount]);
  assert.equal(current.history[0].actor, ['Saisie Fictif', 'Relève Fictif'][winner]);
  assert.equal((await point()).net, current.amount);
  const maximum = await record(admin, entry({ callerId: second.id, amount: 999999999 }));
  const zero = await record(other, entry({ callerId: second.id, amount: 0, previousId: maximum.id }));
  assert.equal((await point()).net, current.amount);
  // Ces versements ont précédé les paiements clients. Leur historique reste
  // consultable même si le dû a augmenté depuis.
  const earlier = entry({ callerId: second.id, amount: 5000, previousId: zero.id });
  const earlierReceipt = await record(admin, earlier);

  // Les paiements appartiennent à l'auteur de la saisie, même si callerId diffère.
  const manual = await point();
  const shipping = await parcel([paid(at('00:00:00')), paid(at('10:00:00'), first)], {
    status: 'LIVREE', deliveredAt: at('11:00:00')
  });
  const express = await parcel([
    event(at('07:59:59'), 'EXPRESS', 'EXPRESS - Acompte: non confirmé'),
    event(at('08:00:00'), 'EXPRESS', 'EXPRESS - Acompte: 800 FCFA via Wave | Restant: 9200 FCFA | Agence: TEST-PRIVE'),
    event(at('09:00:00'), 'EXPRESS', 'EXPRESS assignée au livreur fictif.', first, 'EXPRESS'),
    event(at('10:00:00'), 'EXPRESS_LIVRE', 'Paiement final: 9200 FCFA via Wave | Total payé: 10000 FCFA', manager, 'EXPRESS_ARRIVE')
  ], { deliveryType: 'EXPRESS', status: 'EXPRESS_LIVRE', montant: 10000, montantPaye: 10000, quantite: 1 });
  await parcel([paid(new Date('2026-12-19T23:59:59.999Z'))]);
  await parcel([paid(new Date('2026-12-20T00:00:00Z'), first)]);
  await parcel([paid(new Date('2026-12-20T23:59:59.999Z')), paid(at('01:00:00'))]);
  await parcel([paid(at('12:00:00'), manager)]);
  await parcel([event(at('13:00:00'), 'EXPEDITION', 'EXPÉDITION - Paiement total: 15000 FCFA à vérifier')]);
  await parcel([]);
  const overview = await sheet(manager);
  assert.deepEqual(await sheet(admin), overview);
  assert.equal(row(overview, manager), undefined);
  assert.deepEqual(row(overview, first).payments, {
    expedition: { count: 0, amount: 0 }, express: { count: 0, amount: 0, unitAmount: 1000 }, total: 0, items: []
  });
  const payments = row(overview, second).payments;
  assert.deepEqual(payments, {
    expedition: { count: 1, amount: 15000 }, express: { count: 1, amount: 1000, unitAmount: 1000 }, total: 16000,
    items: [
      { ref: shipping, type: 'EXPEDITION', amount: 15000, at: at('00:00:00').toISOString() },
      { ref: express, type: 'EXPRESS', amount: 1000, at: at('08:00:00').toISOString() }
    ]
  });
  assert.doesNotMatch(JSON.stringify(overview), /clientNom|clientTelephone|TEST-PRIVE|0000000000|comment|referencePayment/i);
  const indicative = await point();
  assert.deepEqual(indicative.callers, overview.callers);
  assert.deepEqual([indicative.revision, indicative.net, indicative.cash], [manual.revision, manual.net, manual.cash]);

  // Le 20 ouvre à zéro, sans impayé du 19. Le versement du 21 réduit le
  // restant de son auteur sans effacer le détail du report à l'ouverture.
  const saturday = row(await sheet(manager, 200, beforeCarry), second);
  assert.equal(saturday.payments.total, 15000);
  assert.equal(saturday.carryIn, undefined);
  const previous = await sheet(manager, 200, previousDay);
  for (const user of [first, second]) balance(row(previous, user), 0, 15000, 15000);
  balance(row(overview, first), 15000, 15000, 15000 - current.amount);
  balance(row(overview, second), 15000, 31000, 26000);
  assert.deepEqual(await record(admin, earlier), earlierReceipt);

  // Le 19, la règle porte sur les paiements du jour même sans champ carryIn.
  await parcel([paid(new Date('2026-12-19T12:00:00Z'), third)]);
  const saturdayEntry = (amount, previousId = null) => entry({ day: beforeCarry, callerId: third.id, amount, previousId });
  await record(manager, saturdayEntry(0), 400);
  await record(admin, saturdayEntry(14999), 400);
  const exact = await record(manager, saturdayEntry(15000));
  await record(admin, saturdayEntry(14999, exact.id), 400);
  await record(admin, saturdayEntry(16000, exact.id));
  assert.equal(row(await sheet(manager, 200, beforeCarry), third).amount, 16000);

  // Un trop-perçu du 20 ne crée aucun crédit le 21. La dernière correction
  // remplace le versement et ne modifie que le report de cet appelant.
  const settle = (amount, previousId = null) => record(other, entry({
    day: previousDay, callerId: second.id, amount, previousId
  }));
  const excess = await settle(18000);
  balance(row(await sheet(manager, 200, previousDay), second), 0, 15000, 0);
  balance(row(await sheet(manager), second), 0, 16000, 11000);
  await record(manager, entry({ day: previousDay, callerId: second.id, amount: 7000, previousId: excess.id }), 400);
  // Reconstituer une ancienne correction partielle, désormais refusée par l'API.
  const partial = await db.dailyCallerTotal.create({ data: {
    day: previousDay, callerId: second.id, callerName: 'Deuxième Fictif', amount: 7000,
    actorId: other.id, actor: 'Relève Fictif', previousId: excess.id, requestId: randomUUID()
  } });
  await record(other, entry({
    callerId: second.id, previousId: earlierReceipt.id, expectedCarryIn: 0, amount: 0
  }), 409);
  await record(admin, entry({ callerId: second.id, previousId: zero.id, amount: 0 }), 409);
  await record(manager, entry({ callerId: second.id, previousId: earlierReceipt.id, amount: 23999 }), 400);
  await record(admin, entry({ previousId: current.history[0].id, amount: 14999 }), 400);
  balance(row(await sheet(manager, 200, previousDay), second), 0, 15000, 8000);
  const revised = await point();
  assert.deepEqual(await point(manager), revised);
  assert.deepEqual(revised.callers, (await sheet(manager)).callers);
  assert.deepEqual(row(revised, first), row(overview, first));
  balance(row(revised, second), 8000, 24000, 19000);
  assert.deepEqual(row(revised, second).history, row(overview, second).history);
  assert.deepEqual([revised.callerTotal, revised.net, revised.cash], [manual.callerTotal, manual.net, manual.cash]);

  // Un colis Express de trois articles ajoute 1 000 F au report du 20, quel que
  // soit l'acompte. Le 21, un autre colis Express ajoute à nouveau 1 000 F.
  await parcel([event(new Date('2026-12-20T09:00:00Z'), 'EXPRESS',
    'EXPRESS - Acompte: 2500 FCFA via Wave | Restant: 22500 FCFA | Agence: Test', third)],
    { deliveryType: 'EXPRESS', status: 'EXPRESS', montant: 25000, montantPaye: 2500, montantRestant: 22500 });
  await parcel([paid(new Date('2026-12-20T12:00:00Z'), third)]);
  const priorExpress = row(await sheet(admin, 200, previousDay), third);
  assert.deepEqual(priorExpress.payments.express, { count: 1, amount: 1000, unitAmount: 1000 });
  const opened = row(await sheet(admin), third);
  balance(opened, 16000, 16000, 16000);
  await parcel([event(at('14:00:00'), 'EXPRESS', 'EXPRESS - Acompte: 800 FCFA via Wave | Restant: 9200 FCFA | Agence: Test', third)],
    { deliveryType: 'EXPRESS', status: 'EXPRESS', montant: 10000, montantPaye: 800, montantRestant: 9200 });
  const refreshed = row(await sheet(manager), third);
  balance(refreshed, 16000, 17000, 17000);
  const cumulative = (amount, previousId = null) => entry({
    callerId: third.id, expectedCarryIn: opened.carryIn, expectedDue: refreshed.due, amount, previousId
  });
  // Le nouveau paiement invalide le formulaire même si la somme proposée suffit.
  await record(admin, { ...cumulative(17000), expectedDue: opened.due }, 409);
  for (const user of [admin, manager]) {
    await record(user, cumulative(0), 400);
    await record(user, cumulative(16999), 400);
  }
  const full = await record(admin, cumulative(17000));
  await record(admin, cumulative(0, full.id), 400);
  await record(manager, cumulative(16999, full.id), 400);
  const higher = await record(manager, cumulative(17001, full.id));
  const settled = row(await sheet(other), third);
  balance(settled, 16000, 17000, 0);
  assert.deepEqual(settled.history.map(h => h.id), [higher.id, full.id]);
  assert.equal(settled.amount, 17001);

  await setActive(first, false);
  const disabled = row(await sheet(manager), first);
  assert.equal(disabled.active, false);
  assert.deepEqual(disabled.history, current.history);
  await record(manager, entry({ previousId: current.history[0].id, amount: 15000 }), 400);
  const corrected = await point();
  const total = current.amount + 5000 + settled.amount;
  assert.deepEqual([corrected.callerTotal, corrected.totalIn, corrected.net], [total, total, total]);

  // Révoquer l'accès doit aussi empêcher le rejeu d'une requête déjà acceptée.
  await setActive(manager, false);
  await deniedEverywhere(manager, 401, firstEntry);

  await request(admin, 'POST', '/entries', {
    requestId: randomUUID(), revision: corrected.revision, day, booked: day, kind: 'UTB', value: 3500
  });
  const final = await point();
  const net = total + 3500;
  assert.deepEqual([final.callerTotal, final.cash.length, final.totalIn, final.net], [total, 1, net, net]);
  await close(final.revision, net);
  // Le 20 reste modifiable, mais sa correction ne réécrit pas le point figé du 21.
  await settle(15000, partial.id);
  balance(row(await sheet(other, 200, previousDay), second), 0, 15000, 0);
  await parcel([paid(at('16:00:00'))]);
  const closed = await sheet(other);
  assert.equal(closed.closed, true);
  balance(row(closed, second), 8000, 24000, 19000);
  assert.deepEqual(row(closed, second).payments, payments);
  assert.deepEqual(closed.callers, final.callers);
  const archived = await point();
  assert.deepEqual(await point(other), archived);
  assert.deepEqual(archived.callers, final.callers);
  assert.equal(archived.closure.actor, 'Administration Fictif');
  assert.deepEqual(Object.keys(closed).sort(), ['callers', 'closed', 'day', 'today', 'trackingFrom']);
  assert.doesNotMatch(JSON.stringify(closed), /requestId|actorId|password|email|telephone|UTB/i);
  await record(other, entry({ callerId: second.id, previousId: row(closed, second).history[0].id }), 409);
  await setActive(second, false);
  assert.deepEqual((await sheet(other)).callers, closed.callers);
  assert.equal((await point()).net, net);

  // L'archive du 21 contient déjà un report du 20. Le 22, ne reprendre
  // du 21 que ses paiements et sa recette, sans le colis ajouté après clôture.
  const { readCallerSheet } = await import('../services/daily-point.service.js');
  const next = await db.$transaction(tx => readCallerSheet(tx, '2026-12-22', '2026-12-22'));
  const carryOnly = row(next, second);
  assert.equal(carryOnly.active, false);
  assert.deepEqual(carryOnly.carryDays, [{ day, amount: 11000 }]);
  assert.deepEqual([carryOnly.carryIn, carryOnly.due, carryOnly.remaining, carryOnly.amount, carryOnly.payments.total],
    [11000, 11000, 11000, 0, 0]);

  // Simuler une archive sans appelants en remplaçant uniquement notre instantané fictif.
  const legacy = await db.dailyClosure.updateMany({ where: { day, actorId: admin.id }, data: {
    verified: 7000n, note: '',
    snapshot: { day, drivers: [], warnings: [], cash: [], totalIn: 7000, totalOut: 0, net: 7000 }
  } });
  assert.equal(legacy.count, 1);
  const old = await point();
  assert.deepEqual([old.callers, old.callerTotal, old.net], [[], 0, 7000]);
  assert.deepEqual((await sheet(other)).callers, []);
  const afterLegacy = await db.$transaction(tx => readCallerSheet(tx, '2026-12-22', '2026-12-22'));
  assert.equal(row(afterLegacy, second), undefined);
  await record(admin, entry(), 409);
});
