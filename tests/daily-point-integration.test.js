import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';

const testUrl = process.env.DAILY_POINT_TEST_DATABASE_URL;
const day = '2026-12-19';
const nextDay = '2026-12-20';
const start = new Date(day + 'T00:00:00Z');
const end = new Date('2026-12-21T00:00:00Z');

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

// Appel direct du routeur monté sous /api/accounting/daily-point. Pas de port
// ouvert, pas de démarrage du serveur, des tâches planifiées ou des notifications.
function call(router, token, method, url, body) {
  return new Promise((resolve, reject) => {
    const req = {
      method, url, body, query: Object.fromEntries(new URL(url, 'http://127.0.0.1').searchParams),
      headers: token ? { authorization: 'Bearer ' + token } : {}
    };
    const res = {
      statusCode: 200,
      set() { return this; },
      setHeader() { return this; },
      status(code) { this.statusCode = code; return this; },
      json(data) { resolve({ status: this.statusCode, data: JSON.parse(JSON.stringify(data)) }); },
      end() { resolve({ status: this.statusCode }); }
    };
    router.handle(req, res, error => reject(error ?? new Error('Route introuvable ' + method + ' ' + url)));
  });
}

function success(response) {
  assert.ok(response.status >= 200 && response.status < 300,
    `Réponse inattendue ${response.status} — ${response.data?.error || ''}`);
  return response.data;
}

test('Point journalier PostgreSQL, de la livraison au recouvrement après clôture', {
  skip: !testUrl && 'DAILY_POINT_TEST_DATABASE_URL absente',
  timeout: 60000
}, async t => {
  // Vérifier les deux URL avant tout import qui chargerait dotenv ou un client.
  checkDatabase();
  const previousSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = randomUUID();
  t.after(() => {
    if (previousSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousSecret;
  });
  const { PrismaClient } = await import('@prisma/client');
  const db = new PrismaClient({ datasources: { db: { url: testUrl } } });
  const { default: apiDb } = await import('../config/prisma.js');
  const tag = randomUUID();
  let admin, manager, driver, list, order, lateOrder, feeList, feeOrder;
  // Le routeur ouvre ses propres transactions. Nettoyer uniquement les objets
  // de cette exécution, y compris après un échec d'assertion.
  t.after(async () => {
    try {
      const cleanup = [];
      const actorId = { in: [admin, manager].filter(Boolean).map(user => user.id) };
      cleanup.push(db.dailyEntry.deleteMany({ where: { actorId } }));
      const ids = [order, lateOrder, feeOrder].filter(Boolean).map(o => o.id);
      if (ids.length) cleanup.push(db.closedDelivery.deleteMany({ where: { orderId: { in: ids } } }));
      const days = { in: [day, nextDay] };
      if (driver) cleanup.push(db.dailyDebt.deleteMany({ where: { day: days, driverId: driver.id } }));
      cleanup.push(db.dailyClosure.deleteMany({ where: { day: days, actorId } }));
      if (ids.length) cleanup.push(db.order.deleteMany({ where: { id: { in: ids } } }));
      const listIds = [list, feeList].filter(Boolean).map(l => l.id);
      if (listIds.length) cleanup.push(
        db.tourneeStock.deleteMany({ where: { deliveryListId: { in: listIds } } }),
        db.deliveryList.deleteMany({ where: { id: { in: listIds } } })
      );
      const emails = ['ADMIN', 'GESTIONNAIRE', 'LIVREUR'].map(role => `${role}-${tag}@example.invalid`);
      cleanup.push(db.user.deleteMany({ where: { email: { in: emails } } }));
      await db.$transaction(cleanup);
    } finally {
      await Promise.all([db.$disconnect(), apiDb.$disconnect()]);
    }
  });

  // Les deux tests du journal utilisent la caisse du 20 dans meta_test.
  // Le verrou de test est libéré par $disconnect après le nettoyage.
  await db.$executeRaw`SELECT pg_advisory_lock(210612, 99)`;
  const { default: router } = await import('../routes/daily-point.routes.js');
  const { readDailyPoint, addDailyEntry, closeDailyPoint } = await import('../services/daily-point.service.js');
  const dates = { in: [day, nextDay] };
  const range = { gte: start, lt: end };
  assert.deepEqual(await Promise.all([
    db.dailyClosure.count({ where: { day: dates } }),
    db.dailyEntry.count({ where: { OR: [{ day: dates }, { booked: dates }] } }),
    db.order.count({ where: { deliveredAt: range } }),
    db.tourneeStock.count({ where: { colisRemisAt: range } }),
    db.deliveryList.count({ where: { date: range } })
  ]), [0, 0, 0, 0, 0], 'Les deux journées fictives doivent être libres.');

  const createUser = (role, prenom) => db.user.create({ data: {
    role, actif: true, email: `${role}-${tag}@example.invalid`, password: randomUUID(),
    nom: 'Fictif', prenom
  } });
  admin = await createUser('ADMIN', 'Caisse');
  manager = await createUser('GESTIONNAIRE', 'Gestion');
  driver = await createUser('LIVREUR', 'Livreur');
  list = await db.deliveryList.create({ data: {
    nom: 'Test ' + tag, date: start, delivererId: driver.id,
    tourneeStock: { create: {
      colisRemis: 2, colisRemisConfirme: true, colisRemisAt: new Date(day + 'T08:00:00Z'), colisRemisBy: admin.id
    } }
  } });
  const localOrder = {
    clientNom: 'Client fictif', clientVille: 'Ville fictive', clientTelephone: '0000000000',
    produitNom: 'Article test', deliveryType: 'LOCAL',
    delivererId: driver.id, deliveryListId: list.id, deliveryDate: start,
  };
  order = await db.order.create({ data: {
    ...localOrder, quantite: 2, montant: 10000,
    status: 'LIVREE', deliveredAt: new Date(nextDay + 'T13:00:00Z')
  } });
  lateOrder = await db.order.create({ data: {
    ...localOrder, quantite: 1, montant: 4500, status: 'ASSIGNEE'
  } });

  const token = user => jwt.sign({ userId: user.id }, process.env.JWT_SECRET, { expiresIn: '5m' });
  const adminToken = token(admin);
  const managerToken = token(manager);
  const managerName = manager.prenom + ' ' + manager.nom;
  const adminName = admin.prenom + ' ' + admin.nom;
  const get = async (date = day, auth = adminToken) => success(await call(router, auth, 'GET', '/?day=' + date));
  const add = (body, auth = adminToken) => call(router, auth, 'POST', '/entries', body);
  const close = (revision, verified, auth = adminToken) => call(router, auth, 'POST', '/close', {
    day, revision, verified, note: 'Contrôle de caisse fictif'
  });
  const entry = (revision, kind, value, booked = day) => ({
    requestId: randomUUID(), day, booked, kind, value, revision, note: 'Opération fictive',
    ...(['DIRECT', 'RECEIPT', 'DEDUCTION'].includes(kind) && { driverId: driver.id }),
    ...(['DIRECT', 'RECEIPT'].includes(kind) && { receiver: 'Caisse test', mode: 'Espèces' })
  });

  for (const [method, url] of [['GET', '/?day=' + day], ['POST', '/entries'], ['POST', '/close']]) {
    assert.equal((await call(router, null, method, url, {})).status, 401);
    assert.equal((await call(router, token(driver), method, url, {})).status, 403);
  }
  const before = '2026-12-18';
  const history = await get(before);
  assert.equal(history.trackingFrom, day);
  assert.equal(history.left, 0);
  assert.deepEqual(history.debts, []);
  assert.equal((await add({ ...entry(history.revision, 'NANDE', 30, before), day: before })).status, 400);
  assert.equal((await call(router, adminToken, 'POST', '/close', {
    day: before, verified: 0, revision: history.revision,
  })).status, 400);
  const initial = await get();
  assert.deepEqual(await get(day, managerToken), initial);
  assert.equal(initial.trackingFrom, day);
  assert.equal(initial.closure, null);
  assert.equal(initial.drivers.length, 1);
  const [source] = initial.drivers;
  assert.deepEqual([source.id, source.given, source.open, source.gross, source.left], [driver.id, 2, 1, 10000, 10000]);
  assert.equal(source.deliveries[0].ref, order.orderReference);
  assert.deepEqual(source.tour, { given: 2, delivered: 1, remaining: 1 });
  assert.deepEqual([source.deliveries[0].deliveryDay, source.deliveries[0].tourDay], [nextDay, day]);
  assert.deepEqual((await get(nextDay)).drivers, []);
  assert.ok(initial.revision);

  // La relance dépend du jour réel à Abidjan et de la date de tournée,
  // même si la livraison a été validée le dimanche.
  const monday = '2026-12-21';
  const asOf = (selected, today = monday) =>
    db.$transaction(tx => readDailyPoint(tx, selected, today), { isolationLevel: 'RepeatableRead' });
  const overdue = p => p.overdueDrivers.filter(d => d.driverId === driver.id);
  const expected = (due, paid) => [{
    day, driverId: driver.id, driverName: source.name, due, paid, left: due - paid, age: 1
  }];
  assert.deepEqual(overdue(await asOf(day, nextDay)), []);
  for (const selected of [day, nextDay, monday]) {
    const view = await asOf(selected);
    assert.deepEqual(overdue(view), expected(10000, 0));
    if (selected !== monday) assert.equal(view.net, 0);
    if (selected === day) assert.equal(view.revision, initial.revision);
  }

  // Le 19 est ouvert. Les deux encaissements du 20 diminuent le solde de la
  // tournée du 19 sans alimenter sa caisse ni constituer des recouvrements.
  const direct = entry(initial.revision, 'DIRECT', 1000, nextDay);
  success(await add(direct));
  success(await add(direct)); // Même requête reçue deux fois, un seul paiement.
  assert.equal((await add({ ...direct, value: 1100 })).status, 409);
  assert.equal((await add(entry(initial.revision, 'DEDUCTION', 500))).status, 409);
  const afterDirect = await get();
  assert.deepEqual([afterDirect.totalIn, afterDirect.due, afterDirect.left], [0, 9000, 9000]);
  assert.deepEqual(overdue(await asOf(nextDay)), expected(9000, 0));
  success(await add(entry(afterDirect.revision, 'DEDUCTION', 500)));
  assert.deepEqual(overdue(await asOf(day)), expected(8500, 0));
  // Les anciens versements détaillés conservent leur date d'encaissement.
  const receipt = entry((await get()).revision, 'RECEIPT', 6500, nextDay);
  // Un encaissement décalé ne peut pas convertir le solde en frais.
  assert.equal((await add({ ...receipt, deliveryFee: 2000 }, managerToken)).status, 400);
  success(await add(receipt, managerToken));
  success(await add(receipt, managerToken));
  assert.equal((await add(receipt)).status, 409, 'Un autre compte ne peut pas rejouer le même versement.');
  const beforeClose = await get();
  assert.deepEqual(await get(day, managerToken), beforeClose);
  assert.equal(beforeClose.drivers[0].entries.find(e => e.kind === 'RECEIPT').actor, managerName);
  assert.deepEqual([beforeClose.totalIn, beforeClose.paid, beforeClose.left], [0, 6500, 2000]);
  assert.deepEqual(beforeClose.cash, []);
  assert.deepEqual(overdue(await asOf(monday)), expected(8500, 6500));
  // Solder dans la transaction, puis retirer uniquement cette écriture fictive
  // pour conserver le scénario de clôture avec un reste de 2 000.
  await db.$transaction(async tx => {
    const payment = await addDailyEntry(tx, entry(beforeClose.revision, 'RECEIPT', 2000, nextDay), admin, monday);
    const settledOpen = await readDailyPoint(tx, day, monday);
    assert.equal(settledOpen.left, 0);
    assert.deepEqual(overdue(settledOpen), []);
    await tx.dailyEntry.delete({ where: { id: payment.id } });
  });
  const booked = await get(nextDay);
  assert.deepEqual(booked.drivers, []);
  assert.deepEqual(booked.cash.map(e => [e.kind, e.day, e.booked, e.value]), [
    ['DIRECT', day, nextDay, 1000], ['RECEIPT', day, nextDay, 6500]
  ]);
  assert.equal(booked.totalIn, 7500);
  assert.deepEqual(booked.cash.map(e => [e.receiver, e.mode]), [['Caisse test', 'Espèces'], ['Caisse test', 'Espèces']]);
  assert.deepEqual([booked.cash[1].driverId, booked.cash[1].driverName, booked.cash[1].actor],
    [driver.id, source.name, managerName]);
  assert.equal(booked.cash[0].actor, adminName);
  // Alimenter la caisse du 19 par une recette indépendante de la tournée.
  success(await add(entry(beforeClose.revision, 'INCOME', 7500), managerToken));

  // Deux opérations distinctes portant sur la même révision, une seule doit passer.
  const revision = (await get()).revision;
  const concurrent = await Promise.all([add(entry(revision, 'NANDE', 2000)), add(entry(revision, 'NANDE', 2000))]);
  assert.equal(concurrent.filter(r => r.status >= 200 && r.status < 300).length, 1);
  assert.equal(concurrent.filter(r => r.status === 409).length, 1);
  const point = await get();
  const [line] = point.drivers;
  assert.deepEqual([line.direct, line.deduction, line.due, line.paid, line.left], [1000, 500, 8500, 6500, 2000]);
  assert.deepEqual([point.totalIn, point.totalOut, point.net], [7500, 2000, 5500]);
  assert.deepEqual(point.cash.map(e => e.kind), ['INCOME', 'NANDE']);
  assert.deepEqual(point.cash.map(e => e.actor), [managerName, adminName]);
  assert.equal((await close(revision, 5500)).status, 409);
  assert.equal((await close(point.revision, 5501)).status, 400);
  assert.equal((await call(router, adminToken, 'POST', '/close', {
    day, verified: 5500, revision: point.revision, note: '  '
  })).status, 400);
  assert.equal((await get()).closure, null);
  success(await close(point.revision, 5500, managerToken));

  const frozen = await get();
  assert.deepEqual(await get(day, managerToken), frozen);
  assert.equal(frozen.closure.actor, managerName);
  assert.equal((await db.dailyClosure.findUniqueOrThrow({ where: { day } })).actorId, manager.id);
  assert.equal(frozen.closure.verified, 5500);
  assert.equal(frozen.left, 2000);
  assert.deepEqual(overdue(frozen), []);
  assert.equal((await add(entry(frozen.revision, 'NANDE', 1))).status, 409);
  assert.equal((await close(frozen.revision, 5500)).status, 409);
  // Une correction de date ne doit ni rouvrir le point, ni créer une seconde dette.
  await db.order.update({ where: { id: order.id }, data: {
    montant: 99000, deliveredAt: new Date(nextDay + 'T11:00:00Z')
  } });

  const findDebt = p => {
    const matches = p.debts.filter(d => d.day === day && d.driverId === driver.id);
    assert.equal(matches.length, 1, 'Une seule dette pour la tournée du 19 et ce livreur.');
    return matches[0];
  };
  for (const [today, age, businessAge] of [[nextDay, 1, 0], [monday, 2, 1]]) {
    const view = await asOf(nextDay, today);
    assert.deepEqual(overdue(view), []);
    const closedDebt = findDebt(view);
    assert.deepEqual([closedDebt.age, closedDebt.businessAge, closedDebt.left], [age, businessAge, 2000]);
  }
  const tomorrow = await get(nextDay);
  assert.equal(tomorrow.net, 7500);
  assert.equal(tomorrow.due, 0);
  assert.deepEqual(tomorrow.drivers, []);
  assert.deepEqual(tomorrow.cash, booked.cash);
  const debt = findDebt(tomorrow);
  assert.deepEqual([debt.initial, debt.left], [2000, 2000]);
  assert.deepEqual(debt.entries, []);
  assert.ok(debt.revision);
  assert.equal((await add(entry(debt.revision, 'RECEIPT', 2001, nextDay))).status, 400);
  success(await add(entry(debt.revision, 'RECEIPT', 1200, nextDay), managerToken));
  assert.equal((await add(entry(debt.revision, 'RECEIPT', 1, nextDay))).status, 409);
  const partial = await get(nextDay);
  assert.deepEqual(await get(nextDay, managerToken), partial);
  assert.equal(findDebt(partial).entries[0].actor, managerName);
  assert.deepEqual([partial.net, findDebt(partial).left], [8700, 800]);
  const lastPayment = entry(findDebt(partial).revision, 'RECEIPT', 800, nextDay);
  success(await add(lastPayment));
  success(await add(lastPayment));
  const settled = await get(nextDay);
  assert.equal(findDebt(settled).left, 0);
  assert.deepEqual(overdue(await asOf(nextDay)), []);
  assert.equal(findDebt(settled).entries.length, 2);
  assert.deepEqual(findDebt(settled).entries.map(e => e.actor), [managerName, adminName]);
  const managed = await db.dailyEntry.findMany({
    where: { actorId: manager.id }, select: { kind: true, value: true }, orderBy: { id: 'asc' }
  });
  assert.deepEqual(managed.map(e => [e.kind, e.value]), [['RECEIPT', 6500], ['INCOME', 7500], ['RECEIPT', 1200]]);
  assert.deepEqual([settled.totalIn, settled.totalOut, settled.net], [9500, 0, 9500]);

  // Le dernier colis de cette même tournée passe à LIVREE après la clôture
  // et le règlement du solde initial. Le bilan du 19 doit rester inchangé.
  await db.order.update({ where: { id: lateOrder.id }, data: {
    status: 'LIVREE', deliveredAt: new Date(nextDay + 'T16:00:00Z')
  } });
  const checkSupplement = (point, left, payments) => {
    const d = findDebt(point);
    assert.deepEqual([d.initial, d.supplement, d.left], [2000, 4500, left]);
    assert.deepEqual(d.lateDeliveries.map(o => [o.id, o.amount]), [[lateOrder.id, 4500]]);
    assert.deepEqual(d.entries.map(e => e.value), payments);
    assert.equal(d.left, d.initial + d.supplement - d.entries.reduce((sum, e) => sum + e.value, 0));
    return d;
  };
  const reopened = await get(nextDay);
  assert.deepEqual(overdue(await asOf(day)), []);
  assert.deepEqual(reopened.drivers, []);
  assert.deepEqual(reopened.cash, settled.cash);
  const increased = checkSupplement(reopened, 4500, [1200, 800]);
  checkSupplement(await get(nextDay), 4500, [1200, 800]);
  const payment = entry(increased.revision, 'RECEIPT', 4500, nextDay);
  success(await add(payment));
  success(await add(payment));
  const paid = await get(nextDay);
  checkSupplement(paid, 0, [1200, 800, 4500]);
  assert.deepEqual([paid.totalIn, paid.totalOut, paid.net, paid.cash.length], [14000, 0, 14000, 5]);
  checkSupplement(await get(nextDay), 0, [1200, 800, 4500]);
  const archive = await get();
  assert.ok(archive.warnings.length > 0, 'Signaler la correction de livraison intervenue après clôture.');
  assert.deepEqual(archive.drivers, frozen.drivers);
  assert.deepEqual(archive.cash, frozen.cash);
  assert.deepEqual(archive.closure, frozen.closure);
  assert.deepEqual([archive.net, archive.left], [5500, 2000]);

  // Tournée distincte du 20. Les encaissements du 19 en caisse le 20 ne
  // réduisent pas le montant que le même livreur doit pour cette tournée.
  const tourDate = new Date(nextDay + 'T00:00:00Z');
  feeList = await db.deliveryList.create({ data: {
    nom: 'Frais ' + tag, date: tourDate, delivererId: driver.id,
    tourneeStock: { create: {
      colisRemis: 1, colisRemisConfirme: true, colisRemisAt: new Date(nextDay + 'T08:00:00Z'), colisRemisBy: admin.id
    } }
  } });
  feeOrder = await db.order.create({ data: {
    ...localOrder, deliveryListId: feeList.id, deliveryDate: tourDate,
    montant: 10000, status: 'LIVREE', deliveredAt: new Date(nextDay + 'T10:00:00Z')
  } });
  const open = await get(nextDay);
  assert.deepEqual([open.left, open.net], [10000, paid.net]);
  const first = {
    requestId: randomUUID(), day: nextDay, booked: nextDay, driverId: driver.id,
    kind: 'RECEIPT', value: 3000, revision: open.revision
  };
  const feesOnly = { ...first, requestId: randomUUID(), value: 0, deliveryFee: 800, note: 'Trajet' };
  assert.equal((await add({ ...feesOnly, deliveryFee: 0 })).status, 400);
  assert.equal((await add({ ...feesOnly, deliveryFee: 10001 })).status, 400);
  assert.equal((await add({ ...feesOnly, requestId: '00000000-0000-8000-8000-000000000001' })).status, 400);
  // Sans versement, seuls les frais sont comptabilisés. Ne pas conserver
  // l'essai pour que le test suivant reparte du même solde.
  const undoFees = new Error('Fin de la simulation sans versement');
  await assert.rejects(db.$transaction(async tx => {
    const result = await addDailyEntry(tx, feesOnly, manager, monday);
    assert.deepEqual(await addDailyEntry(tx, feesOnly, manager, monday), result);
    const view = await readDailyPoint(tx, nextDay, monday);
    assert.deepEqual(view.cash, open.cash);
    assert.deepEqual([view.net, view.left, view.paid], [open.net, 9200, 0]);
    assert.deepEqual(view.drivers[0].entries.map(e => [e.kind, e.value, e.isDeliveryFee, e.note]),
      [['DEDUCTION', 800, true, 'Frais de livraison · Trajet']]);
    throw undoFees;
  }), error => error === undoFees);
  const firstPayment = success(await add({ ...first, deliveryFee: 0 }));
  assert.deepEqual(success(await add(first)), firstPayment);
  assert.equal((await add({ ...first, deliveryFee: 7000 })).status, 409);
  const pending = await get(nextDay);
  assert.deepEqual([pending.left, pending.paid, pending.net], [7000, 3000, paid.net + 3000]);
  assert.deepEqual(overdue(await asOf(nextDay)).map(d => [d.day, d.left]), [[nextDay, 7000]]);

  // Après le premier versement, les frais sont plafonnés à 7 000 - 6 500.
  const withFee = { ...first, requestId: randomUUID(), revision: pending.revision, value: 6500, deliveryFee: 200 };
  for (const patch of [
    { deliveryFee: '500' }, { deliveryFee: true }, { deliveryFee: null },
    { deliveryFee: -1 }, { deliveryFee: 200.5 }, { deliveryFee: 501 }, { deliveryFee: 3500 },
    { value: 7000 }, { value: 7100, note: 'Surplus fictif' },
    { kind: 'DEDUCTION', note: 'Ajustement fictif' }, { kind: 'DIRECT', note: 'Paiement direct fictif' }
  ]) {
    const invalid = await add({ ...withFee, requestId: randomUUID(), ...patch });
    assert.equal(invalid.status, 400, JSON.stringify(patch));
  }
  assert.equal((await add({ ...withFee, revision: open.revision })).status, 409);
  assert.deepEqual(await get(nextDay), pending, 'Aucune écriture partielle après un refus.');

  const combined = success(await add(withFee));
  assert.deepEqual(success(await add(withFee)), combined);
  const { deliveryFee, ...withoutFee } = withFee;
  assert.equal((await add(withoutFee)).status, 409);
  assert.equal((await add({ ...withFee, deliveryFee: deliveryFee + 1 })).status, 409);
  // Les 200 F de frais réduisent le manque de 500 F à 300 F, sans sortie de caisse.
  const remainder = await get(nextDay);
  assert.deepEqual([remainder.due, remainder.paid, remainder.left, remainder.net], [9800, 9500, 300, paid.net + 9500]);
  assert.deepEqual(overdue(await asOf(nextDay)).map(d => [d.day, d.left]), [[nextDay, 300]]);
  // Vérifier aussi la dette si la journée s'arrête ici, sans conserver cette clôture.
  const rollback = new Error('Fin de la simulation de clôture partielle');
  await assert.rejects(db.$transaction(async tx => {
    await closeDailyPoint(tx, {
      day: nextDay, revision: remainder.revision, verified: remainder.net, note: 'Solde fictif'
    }, admin, monday);
    const snapshot = await readDailyPoint(tx, nextDay, monday);
    const remainingDebt = snapshot.debts.filter(d => d.day === nextDay && d.driverId === driver.id);
    assert.deepEqual(remainingDebt.map(d => [d.initial, d.left]), [[300, 300]]);
    assert.deepEqual(overdue(snapshot), []);
    throw rollback;
  }), error => error === rollback);

  // Le dernier versement couvre exactement le solde avec 100 F de frais.
  const last = success(await add({
    ...first, requestId: randomUUID(), revision: remainder.revision, value: 200, deliveryFee: 100
  }));
  const cleared = await get(nextDay);
  const [driverLine] = cleared.drivers;
  assert.deepEqual([driverLine.gross, driverLine.deduction, driverLine.due, driverLine.paid, driverLine.left],
    [10000, 300, 9700, 9700, 0]);
  assert.deepEqual(driverLine.entries.map(e => [e.kind, e.value]), [
    ['RECEIPT', 3000], ['RECEIPT', 6500], ['DEDUCTION', 200], ['RECEIPT', 200], ['DEDUCTION', 100]
  ]);
  for (const [fee, linked] of [[driverLine.entries[2], combined], [driverLine.entries[4], last]]) {
    assert.deepEqual([fee.day, fee.booked, fee.driverId, fee.actor, fee.isDeliveryFee, fee.note],
      [nextDay, nextDay, driver.id, adminName, true, 'Frais de livraison · Versement n°' + linked.id]);
  }
  assert.deepEqual(cleared.cash.filter(e => e.day === nextDay).map(e => e.id), [firstPayment.id, combined.id, last.id]);
  assert.deepEqual([cleared.totalIn, cleared.totalOut, cleared.net], [paid.net + 9700, 0, paid.net + 9700]);
  assert.deepEqual([cleared.left, cleared.excess, cleared.warnings, driverLine.warnings], [0, 0, [], []]);
  assert.deepEqual(overdue(await asOf(nextDay)), []);

  // Une journée soldée par les frais peut être clôturée sans justification.
  const closure = success(await call(router, adminToken, 'POST', '/close', {
    day: nextDay, revision: cleared.revision, verified: cleared.net
  }));
  assert.equal(closure.debts, 0);
  const feeArchive = await get(nextDay);
  assert.deepEqual(feeArchive.drivers, cleared.drivers);
  assert.deepEqual(feeArchive.cash, cleared.cash);
  assert.equal(feeArchive.debts.some(d => d.day === nextDay && d.driverId === driver.id), false);
  assert.deepEqual(overdue(feeArchive), []);
});
