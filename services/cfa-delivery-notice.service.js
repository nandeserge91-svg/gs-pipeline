import { randomUUID } from 'node:crypto';
import { CFA_TUNNEL } from './cfa-signature.service.js';
import { signCfaNotice } from './cfa-notice-signature.service.js';
import { readCfaPurchase } from './meta-paid-delivery.service.js';

const destination = 'https://africastoresh.site/wp-json/comble-fente-auto/v1/delivery';
const retrySeconds = [30, 120, 600, 3600, 21600, 86400];
const leaseMs = 60000;

// Transaction locale seulement. Une annulation de la transaction annule également la notification.
export async function enqueueCfaDelivery(tx, order, now = new Date()) {
  if (order.status !== 'LIVREE' || order.deliveryType !== 'LOCAL' || !order.productId) return false;
  const link = await tx.orderAttribution.findFirst({
    where: {
      orderId: order.id, tunnelUrl: CFA_TUNNEL,
      order: { is: {
        product: { is: { metaPixelLink: { is: {
          metaPixel: { is: { observe: true, tunnels: { some: { url: CFA_TUNNEL } } } }
        } } } }
      } }
    },
    select: {
      uid: true,
      order: { select: { product: { select: { metaPixelLink: { select: {
        metaPixel: { select: { pixelId: true } }
      } } } } } }
    },
  });
  const pixelId = link?.order?.product?.metaPixelLink?.metaPixel?.pixelId;
  if (!pixelId) return false;

  const created = await tx.cfaDeliveryNotice.createMany({
    data: [{ uid: link.uid, pixelId, nextAttemptAt: now }], skipDuplicates: true
  });
  if (created.count) return true;
  // Seul un envoi abandonné avant transmission (par ex. correction du statut)
  // peut repartir après une nouvelle validation. Les reçus et les incertitudes sont définitifs.
  const restored = await tx.cfaDeliveryNotice.updateMany({
    where: { uid: link.uid, pixelId, status: 'ineligible' },
    data: { status: 'pending', attempts: 0, nextAttemptAt: now, lastHttp: null }
  });
  return restored.count === 1;
}

export async function postCfaNotice(body) {
  const response = await fetch(destination, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body)
  });
  let ack;
  if (response.headers.get('content-type')?.includes('application/json')) {
    try { ack = await response.json(); } catch { /* Une réponse incomplète ne valide pas la vente. */ }
  }
  return { http: response.status, ack };
}

function noticeStatus({ http, ack }, eventId) {
  if (ack?.eventId !== eventId) return 'retry';
  if (http === 200 && ['sent', 'already_sent'].includes(ack.status)) return 'sent';
  if (http === 200 && ack.status === 'ignored') return 'ignored';
  if (http === 409 && ack.status === 'uncertain') return 'uncertain';
  if (http === 422 && ack.status === 'rejected') return 'rejected';
  return 'retry';
}

// La boutique garde son verrou par commande, y compris en cas de perte de sa réponse.
// Une tentative de transport vers WordPress ne signifie pas un nouvel achat chez Meta.
export async function dispatchCfaDelivery(db, uid, {
  clock = () => new Date(), post = postCfaNotice, sign = signCfaNotice
} = {}) {
  const now = clock();
  const claimId = randomUUID();
  const claim = await db.cfaDeliveryNotice.updateMany({
    where: { uid, status: { in: ['pending', 'retry', 'sending'] }, nextAttemptAt: { lte: now } },
    data: { claimId, attempts: { increment: 1 }, status: 'sending', nextAttemptAt: new Date(+now + leaseMs) }
  });
  if (!claim.count) return 'skipped';
  const row = await db.cfaDeliveryNotice.findFirst({
    where: { uid, claimId },
    select: { attempts: true, pixelId: true, attribution: { select: { ref: true } } }
  });
  if (!row) return 'skipped';

  let lastHttp = null;
  let status = 'retry';
  try {
    // Une seule lecture locale à l'envoi. La boutique n'interroge plus AFGestion.
    const purchase = await readCfaPurchase(db, { uid, ref: row.attribution.ref, pixelId: row.pixelId }, now);
    if (!purchase.eligible) {
      status = 'ineligible';
    } else {
      const result = await post(await sign(db, purchase, clock()));
      lastHttp = result.http;
      status = noticeStatus(result, purchase.eventId);
    }
  } catch {
    // Le corps, les clés et la réponse de transport ne doivent jamais être journalisés.
    status = 'retry';
  }

  const delay = retrySeconds[row.attempts - 1];
  if (status === 'retry' && !delay) status = 'failed';
  const nextAttemptAt = status === 'retry' ? new Date(+clock() + delay * 1000) : null;
  const saved = await db.cfaDeliveryNotice.updateMany({
    where: { uid, claimId, status: 'sending' },
    data: { status, lastHttp, nextAttemptAt, claimId: null }
  });
  return saved.count ? status : 'skipped';
}
