import test from 'node:test';
import assert from 'node:assert/strict';
import { createPublicKey, randomUUID, verify } from 'node:crypto';
import { getCfaNoticePublicKey, signCfaNotice } from '../services/cfa-notice-signature.service.js';
import { cfaNoticeKeyHandler } from '../routes/webhook.routes.js';

const now = new Date('2026-12-18T10:00:00.123Z');
const timestamp = Math.floor(now.getTime() / 1000);
const uid = randomUUID();
const purchase = {
  uid, ref: 'CF-20261218-080000-AB12', pixelId: '1234567890123456789', eligible: true,
  eventName: 'Purchase', eventId: 'cfa-livree-' + uid, eventTime: timestamp - 60,
  value: 7350, currency: 'XOF'
};

// Plusieurs clients partagent une ligne fictive. Une transaction ne voit la création
// d'une autre transaction qu'après libération de son verrou de premier démarrage.
function store(initial = null) {
  let row = initial;
  let nextLock = Promise.resolve();
  const stats = { reads: 0, creates: 0, locks: 0 };
  const findUnique = async ({ where }) => {
    assert.deepEqual(where, { id: 1 });
    stats.reads++;
    return row;
  };
  const connect = () => ({
    cfaNoticeKey: { findUnique },
    async $transaction(work, options) {
      assert.equal(options.isolationLevel, 'ReadCommitted');
      let unlock, pending;
      const tx = {
        async $queryRaw([query]) {
          assert.match(query, /pg_advisory_xact_lock/);
          stats.locks++;
          const previous = nextLock;
          nextLock = new Promise(resolve => { unlock = resolve; });
          await previous;
        },
        cfaNoticeKey: {
          findUnique,
          async create({ data }) {
            stats.creates++;
            assert.ok(unlock && !row && !pending);
            assert.equal(data.id, 1);
            pending = data;
            return data;
          }
        }
      };
      try {
        const result = await work(tx);
        if (pending) row = pending;
        return result;
      } finally {
        unlock?.();
      }
    }
  });
  return { connect, stats, saved: () => row };
}

function publicKey(raw) {
  assert.match(raw, /^[A-Za-z0-9+/]{43}=$/);
  const bytes = Buffer.from(raw, 'base64');
  assert.equal(bytes.length, 32);
  return createPublicKey({ format: 'jwk', key: { kty: 'OKP', crv: 'Ed25519', x: bytes.toString('base64url') } });
}

function valid(raw, { payload, signature }, domain = 'afgestion:comble-fente-auto:purchase:v1') {
  return verify(null, Buffer.from(domain + '\n' + payload), publicKey(raw), Buffer.from(signature, 'base64url'));
}

async function getKey(db) {
  const response = {
    statusCode: 200,
    headers: {},
    set(key, value) { this.headers[key] = value; return this; },
    status(code) { this.statusCode = code; return this; },
    json(data) { return { status: this.statusCode, cache: this.headers['Cache-Control'], data }; }
  };
  return cfaNoticeKeyHandler(db)({}, response);
}

test('premières lectures et signatures simultanées : une seule paire persistée pour tous les clients', async () => {
  const db = store();
  const results = await Promise.all(Array.from({ length: 16 }, (_, i) => i % 2 === 0
    ? getCfaNoticePublicKey(db.connect())
    : signCfaNotice(db.connect(), purchase, now)));
  const raw = results[0];
  assert.ok(db.stats.locks > 1);
  assert.equal(db.stats.creates, 1);
  for (const result of results) {
    if (typeof result === 'string') assert.equal(result, raw);
    else assert.ok(valid(raw, result));
  }
  // Un redémarrage avec la ligne existante ne doit ni écrire ni prendre un verrou.
  const restart = store(db.saved());
  assert.deepEqual(await getKey(restart.connect()), {
    status: 200, cache: 'no-store', data: { publicKey: raw }
  });
  assert.ok(valid(raw, await signCfaNotice(restart.connect(), purchase, now)));
  assert.equal(restart.stats.creates, 0);
  assert.equal(restart.stats.locks, 0);
});

test('la notification signée expose exactement les champs prévus sans donnée client ni clé', async () => {
  const db = store().connect();
  const notice = await signCfaNotice(db, {
    ...purchase, eligible: true, clientNom: 'Fictif', clientTelephone: 'Inconnu', notes: 'privé'
  }, now);
  assert.deepEqual(Object.keys(notice).sort(), ['payload', 'signature']);
  assert.match(notice.payload, /^[A-Za-z0-9_-]+$/);
  assert.match(notice.signature, /^[A-Za-z0-9_-]{86}$/);
  const expected = JSON.stringify({
    uid, ref: purchase.ref, pixelId: purchase.pixelId, eventName: 'Purchase',
    eventId: 'cfa-livree-' + uid, eventTime: timestamp - 60, value: 7350, currency: 'XOF', timestamp
  });
  assert.equal(notice.payload, Buffer.from(expected, 'utf8').toString('base64url'));
  const raw = await getCfaNoticePublicKey(db);
  assert.ok(valid(raw, notice));
  assert.equal(valid(raw, notice, 'afgestion:comble-fente-auto:delivery:v1'), false);
  const payload = Buffer.from(expected.replace('7350', '7351')).toString('base64url');
  assert.equal(valid(raw, { ...notice, payload }), false);
  assert.equal(valid(await getCfaNoticePublicKey(store().connect()), notice), false);
});

test('aucune génération ni signature en cas de vente invalide, non éligible ou périmée', async () => {
  const db = store();
  const invalid = [
    { eligible: false }, { eligible: 1 }, { uid: 'erroné' }, { ref: 'autre' },
    { pixelId: 12345 }, { pixelId: '00001' }, { eventName: 'Lead' }, { eventId: 'cfa-livree-' + randomUUID() },
    { value: null }, { value: '7350' }, { value: 0 }, { value: -1 }, { value: 1.5 },
    { value: Number.MAX_SAFE_INTEGER + 1 }, { currency: 'EUR' }, { eventTime: null },
    { eventTime: timestamp + 1 }, { eventTime: timestamp - 0.5 }, { eventTime: timestamp - 7 * 86400 }
  ];
  for (const data of [null, {}, ...invalid.map(values => ({ ...purchase, ...values }))]) {
    await assert.rejects(signCfaNotice(db.connect(), data, now), /non admissible/);
  }
  await assert.rejects(signCfaNotice(db.connect(), purchase, new Date(NaN)), /non admissible/);
  assert.equal(db.stats.reads, 0);
  assert.equal(db.stats.creates, 0);
});

test('clé incohérente ou illisible : refus sans rotation, sans fuite et sans journalisation', async t => {
  const logs = ['log', 'warn', 'error'].map(level => t.mock.method(console, level, () => {}));
  const first = store();
  await getCfaNoticePublicKey(first.connect());
  const other = await getCfaNoticePublicKey(store().connect());
  for (const invalid of [{ publicKey: other }, { privateKey: 'illisible' }, { privateKey: null }]) {
    const db = store({ ...first.saved(), ...invalid });
    await assert.rejects(signCfaNotice(db.connect(), purchase, now), { message: 'Clé de signature indisponible.' });
    assert.deepEqual(await getKey(db.connect()), {
      status: 500, cache: 'no-store', data: { error: 'Clé publique indisponible.' }
    });
    assert.equal(db.stats.creates, 0);
  }
  const failure = { cfaNoticeKey: { findUnique: async () => { throw new Error('détail confidentiel'); } } };
  await assert.rejects(getCfaNoticePublicKey(failure), { message: 'Clé de signature indisponible.' });
  for (const log of logs) assert.equal(log.mock.callCount(), 0);
});
