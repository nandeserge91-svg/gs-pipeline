import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';

test('Connexion par journée à Abidjan et compatibilité des autres clients', async t => {
  const previous = { DATABASE_URL: process.env.DATABASE_URL, JWT_SECRET: process.env.JWT_SECRET };
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  process.env.DATABASE_URL = 'postgresql://test@127.0.0.1:1/no_database';
  process.env.JWT_SECRET = randomUUID();
  const { default: router } = await import('../routes/auth.routes.js');
  const { default: prisma } = await import('../config/prisma.js');
  const user = { id: 17, email: 'test@example.invalid', nom: 'Fictif', prenom: 'Test', role: 'APPELANT' };
  const credentials = { email: user.email, password: randomUUID() };
  const account = { ...user, actif: true, password: await bcrypt.hash(credentials.password, 4) };
  const original = prisma.user.findUnique;
  t.after(() => { prisma.user.findUnique = original; });
  const lookup = t.mock.fn(async ({ where, select }) => {
    if (where.id !== user.id && where.email !== user.email) return null;
    if (!select) return account;
    return Object.fromEntries(Object.keys(select).map(key => [key, account[key]]));
  });
  prisma.user.findUnique = lookup;
  let now;
  t.mock.method(Date, 'now', () => now);

  // Exercer les vrais contrôleurs et le middleware sans serveur ni base.
  function call(method, url, body, token) {
    return new Promise((resolve, reject) => {
      const req = { method, url, body, headers: token ? { authorization: 'Bearer ' + token } : {} };
      const res = {
        statusCode: 200,
        set() { return this; },
        status(code) { this.statusCode = code; return this; },
        json(data) { resolve({ status: this.statusCode, data }); }
      };
      router.handle(req, res, error => reject(error ?? new Error('Route introuvable')));
    });
  }
  const login = (options = {}) => call('POST', '/login', { ...credentials, ...options });
  const me = token => call('GET', '/me', undefined, token);

  await t.test('session day valide jusqu’à la dernière milliseconde de la journée', async () => {
    for (const [issued, midnight] of [
      ['2024-02-28T12:47:00.123Z', '2024-02-29T00:00:00Z'],
      ['2024-02-29T00:00:00.000Z', '2024-03-01T00:00:00Z'],
      ['2026-12-31T23:59:59.999Z', '2027-01-01T00:00:00Z'],
    ]) {
      now = Date.parse(issued);
      const { status, data } = await login({ session: 'day' });
      assert.equal(status, 200);
      assert.deepEqual(data, { user, token: data.token });
      assert.deepEqual(jwt.verify(data.token, process.env.JWT_SECRET), {
        userId: user.id, role: user.role, iat: Math.floor(now / 1000), exp: Date.parse(midnight) / 1000
      });
      now = Date.parse(midnight) - 1;
      assert.equal((await me(data.token)).status, 200);
      const calls = lookup.mock.callCount();
      now += 1;
      assert.equal((await me(data.token)).status, 401);
      assert.equal(lookup.mock.callCount(), calls, 'Jeton expiré rejeté avant la recherche du compte');
    }
  });

  await t.test('24 heures pour les clients ne demandant pas explicitement day', async () => {
    for (const options of [{}, { session: 'DAY' }, { session: true }]) {
      now = Date.parse('2026-12-31T23:59:59.999Z');
      const { status, data } = await login(options);
      assert.equal(status, 200);
      const { iat, exp } = jwt.verify(data.token, process.env.JWT_SECRET);
      assert.equal(iat, Math.floor(now / 1000));
      assert.equal(exp - iat, 86400);
      now = exp * 1000 - 1;
      assert.equal((await me(data.token)).status, 200);
      now += 1;
      assert.equal((await me(data.token)).status, 401);
    }
  });

  await t.test('la session journalière respecte la désactivation du compte', async () => {
    now = Date.parse('2026-12-21T08:00:00Z');
    const { data } = await login({ session: 'day' });
    assert.equal((await me(data.token)).status, 200);
    account.actif = false;
    assert.equal((await me(data.token)).status, 401);
    assert.equal((await login({ session: 'day' })).status, 401);
  });
});
