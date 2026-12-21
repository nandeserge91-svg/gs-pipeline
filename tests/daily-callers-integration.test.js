import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';

const testUrl = process.env.DAILY_POINT_TEST_DATABASE_URL;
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
  t.after(async () => {
    try {
      if (!ids.length) return;
      const actors = { actorId: { in: ids } };
      await db.$transaction([
        db.dailyCallerTotal.deleteMany({ where: actors }),
        db.dailyEntry.deleteMany({ where: actors }),
        db.dailyClosure.deleteMany({ where: actors }),
        db.user.deleteMany({ where: { id: { in: ids } } })
      ]);
    } finally {
      await db.$disconnect();
    }
  });
  const { default: router } = await import('../routes/daily-point.routes.js');
  assert.deepEqual(await Promise.all([
    db.dailyCallerTotal.count({ where: { day } }),
    db.dailyClosure.count({ where: { day } }),
    db.dailyEntry.count({ where: { OR: [{ day }, { booked: day }] } }),
    db.deliveryList.count({ where: { date: {
      gte: new Date(day + 'T00:00:00Z'), lt: new Date('2026-12-22T00:00:00Z')
    } } })
  ]), [0, 0, 0, 0], 'La journée de test doit être libre.');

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
  const former = await account('APPELANT', 'Ancien', false);

  async function request(user, method, path, body, expected = 200) {
    const { status, data } = await call(router, user, method, path, body);
    assert.equal(status, expected, `${method} ${path} — ${status} ${data?.error || ''}`);
    return data;
  }
  const point = () => request(admin, 'GET', '/?day=' + day);
  const sheet = (user, status, date = day) => request(user, 'GET', '/callers?day=' + date, {}, status);
  const entry = (changes = {}) => ({
    day, callerId: first.id, amount: 12000, previousId: null, requestId: randomUUID(), ...changes
  });
  const record = (user, data, status) => request(user, 'POST', '/callers', data, status);
  const close = (revision, verified, status) => request(admin, 'POST', '/close', { day, revision, verified }, status);
  const setActive = (user, actif) => db.user.update({ where: { id: user.id }, data: { actif } });
  const row = (data, user) => data.callers.find(c => c.id === user.id);

  for (const user of [null, stock, first, driver, manager]) {
    const denied = user ? 403 : 401;
    if (user !== manager) {
      await sheet(user, denied);
      await record(user, entry(), denied);
    }
    for (const [method, path] of [['GET', '/?day=' + day], ['POST', '/entries'], ['POST', '/close']]) {
      await request(user, method, path, {}, denied);
    }
  }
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
  await record(admin, entry({ callerId: second.id, amount: 5000, previousId: zero.id }));
  await setActive(first, false);
  const disabled = row(await sheet(manager), first);
  assert.equal(disabled.active, false);
  assert.deepEqual(disabled.history, current.history);
  await record(manager, entry({ previousId: current.history[0].id }), 400);
  const corrected = await point();
  const total = current.amount + 5000;
  assert.deepEqual([corrected.callerTotal, corrected.totalIn, corrected.net], [total, total, total]);

  // Révoquer l'accès doit aussi empêcher le rejeu d'une requête déjà acceptée.
  await setActive(manager, false);
  await sheet(manager, 401);
  await record(manager, firstEntry, 401);

  await request(admin, 'POST', '/entries', {
    requestId: randomUUID(), revision: corrected.revision, day, booked: day, kind: 'UTB', value: 3500
  });
  const final = await point();
  const net = total + 3500;
  assert.deepEqual([final.callerTotal, final.cash.length, final.totalIn, final.net], [total, 1, net, net]);
  await close(final.revision, net);
  const closed = await sheet(other);
  assert.equal(closed.closed, true);
  assert.deepEqual(closed.callers, final.callers);
  assert.deepEqual(Object.keys(closed).sort(), ['callers', 'closed', 'day', 'today', 'trackingFrom']);
  assert.doesNotMatch(JSON.stringify(closed), /requestId|actorId|password|email|telephone|UTB/i);
  await record(other, entry({ callerId: second.id, previousId: row(closed, second).history[0].id }), 409);
  await setActive(second, false);
  assert.deepEqual((await sheet(other)).callers, closed.callers);
  assert.equal((await point()).net, net);

  // Simuler une archive sans appelants en remplaçant uniquement notre instantané fictif.
  const legacy = await db.dailyClosure.updateMany({ where: { day, actorId: admin.id }, data: {
    verified: 7000n, note: '',
    snapshot: { day, drivers: [], warnings: [], cash: [], totalIn: 7000, totalOut: 0, net: 7000 }
  } });
  assert.equal(legacy.count, 1);
  const old = await point();
  assert.deepEqual([old.callers, old.callerTotal, old.net], [[], 0, 7000]);
  assert.deepEqual((await sheet(other)).callers, []);
  await record(admin, entry(), 409);
});
