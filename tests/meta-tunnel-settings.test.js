import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign, verify } from 'node:crypto';
import { CFA_TUNNEL } from '../services/cfa-signature.service.js';
import { manageTunnel, TunnelError } from '../services/meta-tunnel.service.js';

const url = 'https://africastoresh.site/serum-or/';
const pixelId = '1234567890123456';
const productCode = 'SERUM-OR';
test('Le tunnel de lampes exige les deux références actives sur le même pixel', async () => {
  const url = 'https://africastoresh.site/lampe-solaire/';
  const products = [{ product: { code: 'LAMPE-SOLAIRE-A', actif: true } }];
  const db = { metaPixel: { findUnique: async () => ({ pixelId, tunnels: [{ url }], observe: true, products }) } };
  const inspect = () => manageTunnel(db, 5, { url, action: 'inspect' }, async () => (
    { url, pixelId, productCode: 'LAMPE-SOLAIRE-A', ready: true, revision: 0, mode: 'legacy' }
  ));
  assert.match((await inspect()).reason, /LAMPE-SOLAIRE-B/);
  products.push({ product: { code: 'LAMPE-SOLAIRE-B', actif: false } });
  assert.equal((await inspect()).ready, false);
  products[1].product.actif = true;
  assert.equal((await inspect()).ready, true);
  assert.equal((await inspect()).productCode, 'LAMPE-SOLAIRE-A / LAMPE-SOLAIRE-B');
});
const inspect = { url, action: 'inspect' };
const activate = { url, action: 'activate', revision: 0 };
const pause = { url, action: 'pause', revision: 1 };
const rawPublic = key => Buffer.from(key.export({ format: 'jwk' }).x, 'base64url').toString('base64');

function fixture(t) {
  const app = generateKeyPairSync('ed25519');
  const site = generateKeyPairSync('ed25519');
  const before = process.env.CFA_ORIGIN_PUBLIC_KEY;
  t.after(() => {
    if (before === undefined) delete process.env.CFA_ORIGIN_PUBLIC_KEY;
    else process.env.CFA_ORIGIN_PUBLIC_KEY = before;
  });
  process.env.CFA_ORIGIN_PUBLIC_KEY = rawPublic(site.publicKey);
  const pixel = {
    pixelId, observe: true, tunnels: [{ url }],
    products: [{ product: { code: 'Serum-Or', actif: true } }, { product: { code: 'AUTRE', actif: true } }]
  };
  const db = {
    cfaNoticeKey: { findUnique: async () => ({
      privateKey: app.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'),
      publicKey: rawPublic(app.publicKey)
    }) },
    metaPixel: { findUnique: async ({ where }) => where.id === 5 ? pixel : null }
  };
  const actions = [];
  const state = { url, pixelId, productCode, mode: 'legacy', revision: 0, ready: true };
  const response = {};
  t.mock.method(globalThis, 'fetch', async (destination, options) => {
    assert.equal(destination, 'https://africastoresh.site/wp-json/afg-meta/v1/settings');
    assert.equal(options.method, 'POST');
    assert.equal(options.redirect, 'error');
    const request = JSON.parse(options.body);
    const msg = JSON.parse(Buffer.from(request.payload, 'base64url'));
    assert.ok(verify(null, Buffer.from('afgestion:tunnel:settings:v2\n' + request.payload),
      app.publicKey, Buffer.from(request.signature, 'base64url')));
    assert.deepEqual(Object.keys(msg).sort(), ['action', 'pixelId', 'productCode', 'revision', 'timestamp', 'url']);
    assert.equal(msg.url, url);
    assert.equal(msg.pixelId, pixelId);
    actions.push(msg.action);
    if (response.http) return Response.json({ error: 'secret' }, { status: response.http });
    if (msg.action !== 'inspect') {
      assert.equal(msg.productCode, productCode);
      assert.equal(msg.revision, state.revision);
      state.revision++;
      state.mode = msg.action === 'activate' ? 'direct' : 'paused';
    }
    const payload = Buffer.from(JSON.stringify({ ...state, ignored: 'secret' })).toString('base64url');
    const signature = sign(null, Buffer.from(['afgestion:tunnel:state:v2', response.foreign ? 'foreign' : request.signature,
      payload].join('\n')), site.privateKey).toString('base64url');
    return Response.json({ payload, signature });
  });
  return { pixel, state, response, actions, request: (body, id = 5) => manageTunnel(db, id, body) };
}

test('activation et pause signées par URL, sans requête automatique ni répétition de la bascule', async t => {
  const { actions, state, request } = fixture(t);
  assert.deepEqual(await request(inspect), { ...state, reason: null });
  assert.deepEqual(actions, ['inspect']);
  assert.equal((await request(activate)).mode, 'direct');
  await assert.rejects(request(activate), { status: 409 });
  state.ready = false;
  assert.equal((await request(pause)).mode, 'paused');
  assert.deepEqual(actions, ['inspect', 'inspect', 'activate', 'inspect', 'inspect', 'pause']);
  assert.equal(state.revision, 2);
});

test('une autre page, un produit inactif ou un pixel partagé incorrect ne déclenchent aucune activation', async t => {
  const { pixel, state, request, actions } = fixture(t);
  for (const body of [null, { ...inspect, url: CFA_TUNNEL }, { ...inspect, url: 'https://example.org/' },
    { ...inspect, url: url + '?a=1' }, { ...activate, revision: -1 }, { ...activate, price: 123 },
    { ...activate, productCode }, { ...inspect, action: 'legacy' }]) {
    await assert.rejects(request(body), TunnelError);
  }
  await assert.rejects(request(inspect, 9), { status: 404 });
  await assert.rejects(request({ ...inspect, url: 'https://africastoresh.site/independant/' }), { status: 404 });
  assert.deepEqual(actions, []);
  for (const setup of [
    () => { state.pixelId = '12345'; },
    () => { state.pixelId = pixelId; pixel.observe = false; },
    () => { pixel.observe = true; pixel.products[0].product.actif = false; },
    () => { pixel.products.shift(); }
  ]) {
    setup();
    assert.equal((await request(inspect)).ready, false);
    await assert.rejects(request(activate), { status: 409 });
  }
  assert.ok(actions.every(action => action === 'inspect'));
});

test('pas de confirmation en cas de clé incorrecte, de réponse périmée ou de site incompatible', async t => {
  const { request, response } = fixture(t);
  response.foreign = true;
  await assert.rejects(request(inspect), { status: 502 });
  for (const [http, status] of [[404, 422], [409, 409], [500, 502]]) {
    response.http = http;
    await assert.rejects(request(inspect), e => e.status === status && !e.message.includes('secret'));
  }
});
