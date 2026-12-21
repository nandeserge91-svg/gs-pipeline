import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const testUrl = process.env.DAILY_POINT_TEST_DATABASE_URL;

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

// Dates distinctes des tests de clôture. Chaque scénario possède ses propres
// livreurs et s'exécute entièrement dans une transaction annulée à la fin.
const firstDay = '2027-01-19';
const deliveryDay = '2027-01-21';
for (const secondDay of [firstDay, '2027-01-20']) {
  const period = secondDay === firstDay ? 'le même jour' : 'le lendemain';
  test(`Réaffectation d’un colis à un autre livreur ${period} sans reliquat chez le premier`, {
    skip: !testUrl && 'DAILY_POINT_TEST_DATABASE_URL absente',
    timeout: 45000
  }, async t => {
    checkDatabase();
    const { PrismaClient } = await import('@prisma/client');
    const { loadDailyDrivers } = await import('../services/daily-deliveries.service.js');
    const { calculatePoint, readDailyPoint, addDailyEntry } = await import('../services/daily-point.service.js');
    const db = new PrismaClient({ datasources: { db: { url: testUrl } } });
    t.after(() => db.$disconnect());
    const rollback = new Error('Fin du scénario fictif');
    const tag = randomUUID();
    await assert.rejects(db.$transaction(async tx => {
      const createDriver = prenom => tx.user.create({ data: {
        role: 'LIVREUR', prenom, nom: 'Fictif', password: randomUUID(),
        email: `${prenom}-${tag}@example.invalid`
      } });
      const a = await createDriver('A');
      const b = await createDriver('B');
      const tour = (driver, day, hour) => tx.deliveryList.create({ data: {
        delivererId: driver.id, nom: `Tournée ${driver.prenom} ${tag}`, date: new Date(day + 'T00:00:00Z'),
        tourneeStock: { create: {
          colisRemis: 1, colisRemisConfirme: true, colisRemisAt: new Date(day + 'T' + hour + ':00:00Z')
        } }
      } });
      async function point(day) {
        const rows = await loadDailyDrivers(tx, day);
        return calculatePoint(day, rows.filter(d => d.id === a.id || d.id === b.id), []);
      }
      const first = await tour(a, firstDay, '08');
      const parcel = await tx.order.create({ data: {
        clientNom: 'Client fictif', clientTelephone: '0000000000', clientVille: 'Ville fictive',
        produitNom: 'Article test', quantite: 2, montant: 9500, deliveryType: 'LOCAL',
        status: 'ASSIGNEE', delivererId: a.id, deliveryDate: first.date, deliveryListId: first.id
      } });
      const where = { id: parcel.id };
      const initial = await point(firstDay);
      assert.deepEqual(initial.drivers.map(d => [d.id, d.given, d.open, d.due]), [[a.id, 1, 1, 0]]);

      // La remise historique subsiste en stock après le retour aux commandes validées.
      await tx.order.update({ where, data: {
        status: 'VALIDEE', delivererId: null, deliveryDate: null, deliveryListId: null
      } });
      const stale = await tx.tourneeStock.findUniqueOrThrow({ where: { deliveryListId: first.id } });
      assert.equal(stale.colisRemisConfirme, true);
      assert.equal(stale.colisRemis, 1);
      const detached = await point(firstDay);
      assert.deepEqual(detached.drivers, [], 'Une tournée vidée ne doit produire ni ligne ni alerte.');
      assert.deepEqual(detached.warnings, []);
      assert.equal(detached.due, 0);

      const second = await tour(b, secondDay, '11');
      await tx.order.update({ where, data: {
        status: 'ASSIGNEE', delivererId: b.id, deliveryDate: second.date, deliveryListId: second.id
      } });
      const assigned = await point(secondDay);
      assert.deepEqual(assigned.drivers.map(d => [d.id, d.given, d.open, d.due]), [[b.id, 1, 1, 0]]);
      assert.deepEqual(assigned.drivers[0].warnings, []);
      if (secondDay !== firstDay) assert.deepEqual((await point(firstDay)).drivers, []);

      await tx.order.update({ where, data: {
        status: 'LIVREE', deliveredAt: new Date(deliveryDay + 'T14:00:00Z')
      } });
      const final = await point(secondDay);
      assert.deepEqual(final.drivers.map(d => d.id), [b.id]);
      const [recipient] = final.drivers;
      assert.deepEqual(recipient.tour, { given: 1, delivered: 1, remaining: 0 });
      assert.deepEqual(recipient.warnings, []);
      assert.deepEqual(recipient.deliveries.map(line => [line.id, line.tourDay, line.deliveryDay, line.amount]),
        [[parcel.id, secondDay, deliveryDay, 9500]]);
      assert.deepEqual([recipient.given, recipient.open, recipient.due, final.due], [1, 0, 9500, 9500]);
      if (secondDay !== firstDay) assert.deepEqual((await point(firstDay)).drivers, []);
      assert.deepEqual((await point(deliveryDay)).drivers, [], 'Aucun second débit le jour de la livraison.');

      // Saisie rapide le 21 sur le point ouvert du 19 ou du 20.
      const cashier = await tx.user.create({ data: {
        role: 'ADMIN', prenom: 'Caisse', nom: 'Test', password: randomUUID(),
        email: `admin-${tag}@example.invalid`
      } });
      const read = day => readDailyPoint(tx, day, deliveryDay);
      const before = await read(secondDay);
      const entry = {
        day: secondDay, booked: secondDay, kind: 'RECEIPT', driverId: b.id, value: 8000,
        requestId: randomUUID(), revision: before.revision,
      };
      const save = data => addDailyEntry(tx, data, cashier, deliveryDay);
      await assert.rejects(save({ ...entry, booked: deliveryDay }), /caisse du point sélectionné/);
      const saved = await save(entry);
      assert.deepEqual(await save(entry), saved);
      const after = await read(secondDay);
      const payment = after.cash.find(e => e.id === saved.id);
      assert.deepEqual([payment.booked, payment.driverName, payment.actor, payment.mode, payment.receiver],
        [secondDay, 'B Fictif', 'Caisse Test', '', '']);
      assert.equal(after.net - before.net, 8000);
      assert.equal(after.drivers.find(d => d.id === b.id).left, 1500);
      assert.ok(!(await read(deliveryDay)).cash.some(e => e.id === saved.id));
      throw rollback;
    }, { timeout: 30000 }), error => {
      if (error !== rollback) throw error;
      return true;
    });
  });
}
