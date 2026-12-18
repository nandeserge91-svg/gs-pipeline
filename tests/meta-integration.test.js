import test from 'node:test';
import assert from 'node:assert/strict';
import { randomInt, randomUUID } from 'node:crypto';
import { once } from 'node:events';

const testUrl = process.env.META_TEST_DATABASE_URL;

// Ne jamais reprendre la connexion du .env de l'application. Les paramètres
// PostgreSQL tels que "host" peuvent contourner l'hôte indiqué dans l'URL.
function localDatabase(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('META_TEST_DATABASE_URL invalide.');
  }
  if (!['postgresql:', 'postgres:'].includes(url.protocol) ||
      !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
      url.pathname !== '/meta_test' || url.hash ||
      [...url.searchParams].some(([key, value]) => key !== 'schema' || value !== 'public')) {
    throw new Error('Le test exige une base PostgreSQL locale nommée meta_test.');
  }
  if (url.hostname === 'localhost') url.hostname = '127.0.0.1';
  return url.href;
}

test('Réglages Meta sur PostgreSQL local', {
  skip: !testUrl && 'META_TEST_DATABASE_URL absente, intégration désactivée'
}, async t => {
  const databaseUrl = localDatabase(testUrl);
  const original = { DATABASE_URL: process.env.DATABASE_URL, JWT_SECRET: process.env.JWT_SECRET };
  const secret = randomUUID();
  process.env.DATABASE_URL = databaseUrl;
  process.env.JWT_SECRET = secret;
  function restoreEnvironment() {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }

  // Importer le client partagé et le routeur uniquement après le contrôle de l'URL.
  const [{ default: express }, { default: jwt }, { default: prisma }, { default: router }] =
    await Promise.all([
      import('express'), import('jsonwebtoken'),
      import('../config/prisma.js'), import('../routes/meta-settings.routes.js')
    ]).catch(error => {
      restoreEnvironment();
      throw error;
    });
  const label = `meta-test-${randomUUID()}`;
  const people = ['ADMIN', 'GESTIONNAIRE'].map(role => ({
    email: `${role}-${label}@example.invalid`, password: randomUUID(), role, nom: label, prenom: role
  }));
  const articles = ['A', 'B'].map(suffix => ({
    code: `${label}-${suffix}`, nom: `${label} ${suffix}`, prixUnitaire: 7900,
    prix1: 7900, prix2: 13900, prix3: 18900, stockActuel: 15, stockExpress: 2
  }));
  const prefix = String(randomInt(10_000_000_000_000, 100_000_000_000_000));
  const pixelIds = [prefix + '1', prefix + '2', prefix + '3'];
  const codes = articles.map(article => article.code);
  const app = express();
  app.use(express.json());
  app.use('/api/meta-settings', router);
  const server = app.listen(0, '127.0.0.1');
  t.after(async () => {
    try {
      if (server.listening) {
        await new Promise(resolve => {
          server.close(resolve);
          server.closeAllConnections?.();
        });
      }
      await prisma.$transaction([
        prisma.metaPixel.deleteMany({ where: { name: { startsWith: label }, pixelId: { in: pixelIds } } }),
        prisma.product.deleteMany({ where: { code: { in: codes } } }),
        prisma.user.deleteMany({ where: { email: { in: people.map(person => person.email) } } })
      ]);
    } finally {
      await prisma.$disconnect().finally(restoreEnvironment);
    }
  });
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/meta-settings`;
  const [admin, manager, first, second] = await prisma.$transaction([
    ...people.map(data => prisma.user.create({ data })),
    ...articles.map(data => prisma.product.create({ data }))
  ]);

  function client(user) {
    const token = user && jwt.sign({ userId: user.id }, secret, { expiresIn: '5m' });
    return async (method, path, status, body) => {
      const headers = { 'Content-Type': 'application/json' };
      if (token) headers.Authorization = `Bearer ${token}`;
      const response = await fetch(base + path, {
        method, headers, body: JSON.stringify(body), redirect: 'error'
      });
      const text = await response.text();
      assert.equal(response.status, status, `${method} ${path} a renvoyé HTTP ${response.status}`);
      if (status === 204) return assert.equal(text, '');
      return JSON.parse(text);
    };
  }

  const request = client(admin);
  const list = () => request('GET', '/', 200);
  const urlA = `https://example.org/${label}/page-a/`;
  const urlB = `https://example.org/${label}/page-b/`;
  const urlC = `https://example.org/${label}/page-c/`;
  const pixel = {
    name: `${label} A`, pixelId: pixelIds[0], productIds: [first.id], observe: true,
    tunnelUrls: [urlA, urlB]
  };
  const other = {
    name: `${label} B`, pixelId: pixelIds[1], productIds: [second.id], observe: false,
    tunnelUrls: [urlC]
  };
  const created = await request('POST', '/pixels', 201, pixel);
  assert.deepEqual(created, { id: created.id, ...pixel });
  assert.ok(Number.isInteger(created.id) && created.id > 0);
  const path = `/pixels/${created.id}`;

  await t.test('les quatre routes exigent un administrateur', async () => {
    for (const [user, status] of [[null, 401], [manager, 403]]) {
      const denied = client(user);
      await denied('GET', '/', status);
      await denied('POST', '/pixels', status, other);
      await denied('PUT', path, status, other);
      await denied('DELETE', path, status);
    }
    const state = await list();
    assert.equal(state.eventName, 'CommandeLivreePayee');
    assert.equal(state.transmission, false);
    assert.equal(state.includeValue, false);
    assert.deepEqual(state.pixels.filter(p => pixelIds.includes(p.pixelId)), [created]);
    assert.deepEqual(state.products.filter(p => codes.includes(p.code)),
      [first, second].map(({ id, code, nom, actif }) => ({ id, code, nom, actif })));
  });

  await t.test('les prix, les jetons et les sélections invalides sont rejetés', async () => {
    for (const extra of [
      { prix: 1 }, { prixUnitaire: 1 }, { token: 'fictif' }, { accessToken: 'fictif' },
      { observe: 'true' }, { productIds: [second.id, second.id] }, { productIds: [], observe: true },
      { tunnelUrls: [] }, { tunnelUrls: [urlA, urlA.slice(0, -1)] }, { tunnelUrls: [urlC + '?token=test'] }
    ]) {
      await request('POST', '/pixels', 400, { ...other, ...extra });
      await request('PUT', path, 400, { ...other, ...extra });
    }
    assert.deepEqual((await list()).pixels.filter(p => pixelIds.includes(p.pixelId)), [created]);
  });

  await t.test('les doublons de produit et de tunnel préservent les deux associations', async () => {
    const missingProduct = await prisma.product.findUnique({ where: { id: 2147483647 } });
    if (!missingProduct) await request('PUT', path, 400, { ...pixel, productIds: [2147483647] });
    const normalized = await request('PUT', path, 200, {
      ...pixel, tunnelUrls: [urlB, urlA.slice(0, -1)]
    });
    assert.deepEqual(normalized, created);
    await request('POST', '/pixels', 409, { ...other, pixelId: pixel.pixelId });
    await request('POST', '/pixels', 409, { ...other, productIds: [first.id] });
    const duplicateUrl = await request('POST', '/pixels', 409, { ...other, tunnelUrls: [urlA.slice(0, -1)] });
    assert.match(duplicateUrl.error, /tunnel.*autre pixel/);
    const draft = await request('POST', '/pixels', 201, other);
    assert.deepEqual(draft, { id: draft.id, ...other });
    await request('PUT', path, 409, { ...pixel, pixelId: other.pixelId });
    await request('PUT', path, 409, { ...pixel, productIds: [second.id] });
    await request('PUT', path, 409, { ...pixel, productIds: [], observe: false, tunnelUrls: [urlC] });
    assert.deepEqual((await list()).pixels.filter(p => pixelIds.includes(p.pixelId)), [created, draft]);
    await request('DELETE', `/pixels/${draft.id}`, 204);
  });

  await t.test('la modification persiste et la suppression libère le produit et les tunnels', async () => {
    const replacement = { ...other, name: `${label} C`, pixelId: pixelIds[2] };
    const expected = { id: created.id, ...replacement };
    assert.deepEqual(await request('PUT', path, 200, replacement), expected);
    assert.deepEqual((await list()).pixels.filter(p => pixelIds.includes(p.pixelId)), [expected]);
    const links = () => prisma.metaPixelProduct.findMany({
      where: { productId: { in: [first.id, second.id] } }
    });
    const tunnels = () => prisma.metaPixelTunnel.findMany({
      where: { url: { in: [urlA, urlB, urlC] } }
    });
    assert.deepEqual(await links(), [{ productId: second.id, metaPixelId: created.id }]);
    assert.deepEqual(await tunnels(), [{ url: urlC, metaPixelId: created.id }]);
    await request('DELETE', path, 204);
    assert.deepEqual(await links(), []);
    assert.deepEqual(await tunnels(), []);
    assert.equal(await prisma.metaPixel.findUnique({ where: { id: created.id } }), null);
    await request('DELETE', path, 404);
    assert.deepEqual(await prisma.product.findMany({
      where: { code: { in: codes } }, orderBy: { code: 'asc' }
    }), [first, second]);
  });
});
