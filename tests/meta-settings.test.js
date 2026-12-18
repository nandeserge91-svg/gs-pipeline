import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import prisma from '../config/prisma.js';
import router from '../routes/meta-settings.routes.js';

// Le routeur et les contrôles de rôle sont exercés sans serveur ni base de données.
const initialSecret = process.env.JWT_SECRET;
process.env.JWT_SECRET = 'test-local-meta-settings';
after(() => {
  if (initialSecret === undefined) delete process.env.JWT_SECRET;
  else process.env.JWT_SECRET = initialSecret;
});

const admin = jwt.sign({ userId: 1 }, process.env.JWT_SECRET);
const manager = jwt.sign({ userId: 2 }, process.env.JWT_SECRET);
const draft = {
  name: 'Boutique', pixelId: '1234567890123456789', productIds: [], observe: false,
  tunnelUrls: ['https://example.org/lampe/']
};

function stub(object, key, method) {
  const original = object[key];
  object[key] = method;
  after(() => { object[key] = original; });
}

stub(prisma.user, 'findUnique', async ({ where }) => ({
  actif: true, role: where.id === 1 ? 'ADMIN' : 'GESTIONNAIRE'
}));
stub(prisma, '$transaction', queries => Promise.all(queries));
stub(prisma.metaPixel, 'findMany', async () => [{
  id: 1, ...draft, products: [], tunnels: draft.tunnelUrls.map(url => ({ url }))
}]);
stub(prisma.product, 'findMany', async ({ select }) => {
  assert.deepEqual(select, { id: true, code: true, nom: true, actif: true });
  return [{ id: 4, code: 'LAMPE', nom: 'Lampe', actif: true }];
});
stub(prisma.metaPixel, 'create', async ({ data }) => {
  if (data.pixelId === '99999') {
    throw Object.assign(new Error('détail interne'), { code: 'P2002', meta: { target: ['pixelId'] } });
  }
  const tunnels = data.tunnels.createMany.data;
  if (tunnels.some(t => t.url === 'https://example.org/reserve/')) {
    throw { code: 'P2002', meta: { target: ['url'] } };
  }
  return { ...data, id: 1, products: data.products.createMany?.data ?? [], tunnels };
});
stub(prisma.metaPixel, 'update', async ({ where, data }) => {
  assert.deepEqual(data.products.deleteMany, {});
  assert.deepEqual(data.tunnels.deleteMany, {});
  const products = data.products.createMany?.data ?? [];
  if (products.some(p => p.productId === 5)) throw { code: 'P2002', meta: { target: ['productId'] } };
  if (products.some(p => p.productId === 6)) throw { code: 'P2003' };
  return { ...data, id: where.id, products, tunnels: data.tunnels.createMany.data };
});
stub(prisma.metaPixel, 'delete', async ({ where }) => {
  if (where.id !== 1) throw { code: 'P2025' };
});

function request(method, url, body, token = admin) {
  const headers = token ? { authorization: 'Bearer ' + token } : {};
  return new Promise((resolve, reject) => {
    const res = {
      statusCode: 200,
      status(code) { this.statusCode = code; return this; },
      json(value) { resolve({ status: this.statusCode, body: value }); },
      end() { resolve({ status: this.statusCode }); }
    };
    router.handle({ method, url, body, headers }, res, () => reject(new Error('Route absente')));
  });
}

test('toutes les routes de suivi exigent un administrateur connecté', async () => {
  for (const [method, url] of [['GET', '/'], ['POST', '/pixels'], ['PUT', '/pixels/1'], ['DELETE', '/pixels/1'],
    ['POST', '/pixels/1/delivery']]) {
    assert.equal((await request(method, url, draft, null)).status, 401);
    assert.equal((await request(method, url, draft, manager)).status, 403);
  }
});

test('la lecture indique la valeur prévue pour Purchase et aucun envoi direct', async () => {
  const { status, body } = await request('GET', '/');
  assert.equal(status, 200);
  assert.deepEqual(body.pixels, [{ id: 1, ...draft }]);
  assert.equal(body.products[0].id, 4);
  assert.deepEqual(body.observation.counts, {});
  assert.equal(body.eventName, 'Purchase');
  assert.equal(body.transmission, false);
  assert.equal(body.includeValue, true);
});

test('brouillon sans produit, observation avec produits, puis retrait des associations', async () => {
  const created = await request('POST', '/pixels', { ...draft, name: '  Boutique  ' });
  assert.deepEqual(created, { status: 201, body: { id: 1, ...draft } });
  const active = { ...draft, productIds: [1, 4], observe: true };
  assert.deepEqual(await request('PUT', '/pixels/1', active), { status: 200, body: { id: 1, ...active } });
  assert.deepEqual(await request('PUT', '/pixels/1', draft), { status: 200, body: { id: 1, ...draft } });
  assert.equal((await request('DELETE', '/pixels/1')).status, 204);
});

test('refus des paramètres inconnus ou invalides, des doublons et des identifiants tronqués', async () => {
  const invalid = [
    { name: '  ' }, { name: 'x'.repeat(101) }, { pixelId: 12345 }, { pixelId: '00001' },
    { pixelId: '1234' }, { pixelId: '1'.repeat(26) }, { pixelId: 'abcde' },
    { observe: true }, { observe: 'false' }, { productIds: [4, 4] }, { productIds: ['4'] },
    { productIds: [0] }, { productIds: [1.2] }, { productIds: [2147483648] },
    { transmission: true }, { includeValue: true }, { accessToken: 'refusé' }
  ];
  for (const body of [null, [], {}, ...invalid.map(values => ({ ...draft, ...values }))]) {
    assert.equal((await request('POST', '/pixels', body)).status, 400);
  }
  for (const id of ['-1', '0', '3x', '1.2', '2147483648']) {
    assert.equal((await request('PUT', '/pixels/' + id, draft)).status, 400);
    assert.equal((await request('DELETE', '/pixels/' + id)).status, 400);
  }
});

test('les conflits sont distingués des produits ou pixels absents', async () => {
  const duplicate = await request('POST', '/pixels', { ...draft, pixelId: '99999' });
  assert.equal(duplicate.status, 409);
  assert.match(duplicate.body.error, /identifiant/);
  assert.doesNotMatch(duplicate.body.error, /détail interne/);
  const occupied = await request('PUT', '/pixels/1', { ...draft, productIds: [5] });
  assert.equal(occupied.status, 409);
  assert.match(occupied.body.error, /autre pixel/);
  assert.equal((await request('PUT', '/pixels/1', { ...draft, productIds: [6] })).status, 400);
  assert.equal((await request('DELETE', '/pixels/99')).status, 404);
});

test('plusieurs tunnels sont acceptés, normalisés et lus sans paramètre de suivi', async () => {
  const tunnelUrls = ['https://EXAMPLE.ORG:443/%6campe', 'https://boutique.example.com/produits/café///'];
  const expected = ['https://example.org/lampe/', 'https://boutique.example.com/produits/caf%C3%A9/'];
  const response = await request('POST', '/pixels', { ...draft, tunnelUrls });
  assert.equal(response.status, 201);
  assert.deepEqual(response.body.tunnelUrls, expected);
  const updated = await request('PUT', '/pixels/1', { ...draft, tunnelUrls: ['https://example.org'] });
  assert.deepEqual(updated.body.tunnelUrls, ['https://example.org/']);
  const taken = await request('POST', '/pixels', { ...draft, tunnelUrls: ['https://example.org/reserve'] });
  assert.equal(taken.status, 409);
  assert.match(taken.body.error, /tunnel.*autre pixel/);
});

test('un tunnel public distinct est obligatoire à la création et à la modification', async () => {
  const invalidUrls = [
    null, 0, '', 'http://example.org/', 'https://localhost/', 'https://site.local/',
    'https://127.0.0.1/', 'https://[::1]/', 'https://2130706433/', 'https://10.0.0.5/',
    'https://user:pass@example.org/', 'https://example.org/?a=b', 'https://example.org/#ancre',
    'https://example.org/page?', 'https://example.org/#', 'https://example.org/page 2/',
    'https://example.org/page%202', 'https://example.org/access_token/abc',
    'https://example.org/%74oken/abc', 'https://example.org/p%3Ftoken%3Dx',
    'https://example.org/%', 'https://example.org/' + 'vente-'.repeat(84)
  ];
  const repeated = [draft.tunnelUrls[0], 'https://EXAMPLE.ORG/lampe'];
  for (const tunnelUrls of [[], null, 'https://example.org/', repeated, ...invalidUrls.map(url => [url])]) {
    const body = { ...draft, tunnelUrls };
    assert.equal((await request('POST', '/pixels', body)).status, 400);
    assert.equal((await request('PUT', '/pixels/1', body)).status, 400);
  }
});
