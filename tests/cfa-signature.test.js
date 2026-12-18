import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { cfaPublicKey, verifyCfaOrigin, CFA_TUNNEL } from '../services/cfa-signature.service.js';

const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const raw = Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url').toString('base64');
const ref = 'CF-20261218-012345-A5J9';
const meta = {
  uid: randomUUID(), ref, source: null, medium: null, metaClick: false,
  campaignId: null, adsetId: null, adId: null,
};
function request(overrides = {}) {
  const msg = Buffer.from(JSON.stringify({ v: 1, ...meta, ...overrides })).toString('base64url');
  const data = Buffer.from('afgestion:comble-fente-auto:v1\n' + msg + '\n2250700000000');
  return { telephone: '+225 07 00 00 00 00', tag: 'Comble_fente', order_id: ref,
    cfa_origin: msg + '.' + sign(null, data, privateKey).toString('base64url') };
}

test('clé publique brute et origine inconnue valable, sans source supposée', () => {
  assert.deepEqual(verifyCfaOrigin(request(), cfaPublicKey(raw)), { ...meta, tunnelUrl: CFA_TUNNEL });
  for (const invalid of ['invalid', '', raw.slice(1), null]) assert.throws(() => cfaPublicKey(invalid));
  assert.throws(() => verifyCfaOrigin(request(), generateKeyPairSync('ed25519').publicKey));
  assert.throws(() => verifyCfaOrigin(request(), privateKey));
});

test('enveloppe signée strictement limitée aux champs annoncés', () => {
  for (const bad of [{ v: 2 }, { uid: '1234' }, { ref: 'autre' }, { source: 'texte libre' }, { medium: 'email' },
    { metaClick: 'true' }, { adId: 1234567 }, { adsetId: '{{adset.id}}' }, { campaignId: '01' },
    { adId: '12345\n' }, { source: undefined }, { cookie: 'interdit' }]) {
    assert.throws(() => verifyCfaOrigin(request(bad), publicKey));
  }
});

test('la clé publique de déploiement est indépendante du formulaire', () => {
  const prior = process.env.CFA_ORIGIN_PUBLIC_KEY;
  try {
    delete process.env.CFA_ORIGIN_PUBLIC_KEY;
    assert.throws(() => verifyCfaOrigin({ ...request(), publicKey: raw }));
    process.env.CFA_ORIGIN_PUBLIC_KEY = raw;
    const order = request({ source: 'audience_network', medium: 'paid', adId: '120000000000000007' });
    assert.equal(verifyCfaOrigin(order).adId, '120000000000000007');
    assert.throws(() => verifyCfaOrigin({ ...order, cfa_origin: order.cfa_origin + '=' }));
    assert.throws(() => verifyCfaOrigin({ ...order, telephone: '0700000000' }));
  } finally {
    if (prior === undefined) delete process.env.CFA_ORIGIN_PUBLIC_KEY;
    else process.env.CFA_ORIGIN_PUBLIC_KEY = prior;
  }
});
