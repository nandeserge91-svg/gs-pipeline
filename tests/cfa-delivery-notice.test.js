import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { dispatchCfaDelivery, postCfaNotice } from '../services/cfa-delivery-notice.service.js';
import { createCfaNoticeDispatcher } from '../jobs/cfaDeliveryNotices.js';

const now = new Date('2026-12-19T12:00:00Z');
const uid = randomUUID();
const eventId = 'cfa-livree-' + uid;

function fixture(attempts = 0) {
  const row = {
    attempts, uid, nextAttemptAt: now, status: 'pending', pixelId: '1234567890123456',
    attribution: { ref: 'CF-20261219-090000-TEST' }
  };
  const db = {
    cfaDeliveryNotice: {
      async updateMany({ where, data }) {
        assert.equal(where.uid, uid);
        if (where.status.in) {
          if (!where.status.in.includes(row.status) || !row.nextAttemptAt || row.nextAttemptAt > where.nextAttemptAt.lte) {
            return { count: 0 };
          }
          const attempts = row.attempts + data.attempts.increment;
          Object.assign(row, data, { attempts });
        } else {
          assert.equal(where.claimId, row.claimId);
          Object.assign(row, data);
        }
        return { count: 1 };
      },
      async findFirst() { return { ...row }; }
    },
    order: { findFirst: async () => ({ montant: 8600, deliveredAt: new Date(+now - 60000) }) }
  };
  const send = post => dispatchCfaDelivery(db, uid, {
    sign: async (_, purchase) => { assert.equal(purchase.eventId, eventId); return { signature: 'test', payload: 'test' }; },
    post, clock: () => now
  });
  return { row, send };
}

test('la notification HTTPS vise uniquement la boutique connue et ne suit aucune redirection', async t => {
  const request = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ status: 'sent', eventId }));
  const envelope = { payload: 'test', signature: 'signature-fictive' };
  assert.deepEqual(await postCfaNotice(envelope), { http: 200, ack: { status: 'sent', eventId } });
  const [url, options] = request.mock.calls[0].arguments;
  assert.equal(url, 'https://africastoresh.site/wp-json/comble-fente-auto/v1/delivery');
  assert.equal(options.redirect, 'error');
  assert.equal(options.method, 'POST');
  assert.deepEqual(JSON.parse(options.body), envelope);
  assert.ok(options.signal instanceof AbortSignal);
});

test('accusé exact, refus, perte de réponse et absence de renvoi après un résultat incertain', async () => {
  for (const [http, status, expected, id = eventId] of [
    [200, 'sent', 'sent'], [200, 'already_sent', 'sent'], [200, 'ignored', 'ignored'],
    [409, 'uncertain', 'uncertain'], [422, 'rejected', 'rejected'],
    [200, 'sent', 'retry', 'mauvais-identifiant'], [503, 'retry', 'retry'],
    [500, 'sent', 'retry'], [401, 'rejected', 'retry'], [200, 'inconnu', 'retry']
  ]) {
    const { row, send } = fixture();
    let calls = 0;
    const post = async () => { calls++; return { http, ack: { status, eventId: id } }; };
    assert.equal(await send(post), expected);
    assert.equal(row.status, expected);
    assert.equal(row.lastHttp, http);
    assert.equal(row.claimId, null);
    assert.deepEqual(row.nextAttemptAt, expected === 'retry' ? new Date(+now + 30000) : null);
    assert.equal(await send(post), 'skipped');
    assert.equal(calls, 1);
  }
  const { row, send } = fixture(6);
  assert.equal(await send(async () => { throw new Error('panne'); }), 'failed');
  assert.equal(row.nextAttemptAt, null);
});

test('file vide sans minuterie, reprise uniquement à échéance et réveil immédiat à la livraison', async () => {
  const timers = new Map();
  let timerId = 0;
  const queue = [];
  const received = [];
  const db = { cfaDeliveryNotice: {
    findMany: async () => [...queue].sort((a, b) => a.nextAttemptAt - b.nextAttemptAt)
  } };
  const worker = createCfaNoticeDispatcher(db, {
    clock: () => now,
    schedule(callback, delay) { const id = ++timerId; timers.set(id, { callback, delay }); return id; },
    cancel(id) { timers.delete(id); },
    send: async (db, id) => {
      received.push(id);
      queue.splice(queue.findIndex(item => item.uid === id), 1);
    }
  });
  const advance = async delay => {
    assert.equal(timers.size, 1);
    const [[id, item]] = timers;
    assert.equal(item.delay, delay);
    timers.delete(id);
    await item.callback();
  };
  worker.wake();
  await advance(0);
  assert.equal(timers.size, 0);
  queue.push({ uid: 'ancien', nextAttemptAt: new Date(+now + 60000) });
  worker.wake();
  await advance(0);
  assert.equal([...timers.values()][0].delay, 60000);
  queue.push({ uid, nextAttemptAt: now });
  worker.wake();
  await advance(0);
  assert.deepEqual(received, [uid]);
  await advance(0);
  assert.equal([...timers.values()][0].delay, 60000);
  queue.length = 0;
  await advance(60000);
  assert.equal(timers.size, 0);
});
