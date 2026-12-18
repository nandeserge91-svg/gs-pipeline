import { CFA_TUNNEL } from './cfa-signature.service.js';

export const PAID_EVENT_NAME = 'Purchase';
const paidEventId = uid => 'cfa-livree-' + uid;
const sevenDaysMs = 7 * 86400000;

export function observesCfa(pixel) {
  return pixel?.observe === true && pixel.productIds?.length > 0 && pixel.tunnelUrls?.includes(CFA_TUNNEL);
}

// Seul le tunnel authentifié peut consulter la vente. Produit, pixel et page
// doivent encore être associés dans le même réglage au moment de la lecture.
export async function readCfaPurchase(db, { uid, ref, pixelId }, now = new Date()) {
  const order = await db.order.findFirst({
    where: {
      deliveryType: 'LOCAL',
      status: 'LIVREE',
      attribution: { is: { uid, ref, tunnelUrl: CFA_TUNNEL } },
      product: { is: {
        metaPixelLink: { is: {
          metaPixel: { is: { pixelId, observe: true, tunnels: { some: { url: CFA_TUNNEL } } } }
        } }
      } }
    },
    select: { deliveredAt: true, montant: true }
  });

  // Ne jamais inventer de date ou de prix, même si le produit a un tarif.
  const time = order?.deliveredAt?.getTime();
  if (!Number.isFinite(time) || time > now.getTime() || time <= now.getTime() - sevenDaysMs ||
      !Number.isSafeInteger(order.montant) || order.montant <= 0) {
    return { uid, ref, pixelId, eligible: false };
  }
  return {
    uid, ref, pixelId, eligible: true, eventName: PAID_EVENT_NAME, eventId: paidEventId(uid),
    eventTime: Math.floor(time / 1000), value: order.montant, currency: 'XOF'
  };
}

// Lecture locale uniquement. Une attribution signée correspond à une seule commande.
// Le statut peut être corrigé sans que deliveredAt soit effacé. Il est donc vérifié
// à chaque lecture, indépendamment de la date, du clic et du reversement du livreur.
export async function listCfaPaidDeliveries(db, pixel, period) {
  if (!observesCfa(pixel)) return [];

  const orders = await db.order.findMany({
    where: {
      deliveryType: 'LOCAL',
      status: 'LIVREE',
      productId: { in: pixel.productIds },
      attribution: { is: { tunnelUrl: CFA_TUNNEL } },
      ...(period && {
        OR: [
          { deliveredAt: { gte: period.since, lte: period.until } },
          { deliveredAt: null },
        ],
      }),
    },
    select: {
      id: true, deliveredAt: true,
      attribution: { select: {
        uid: true, ref: true, metaClick: true, adId: true,
        notice: { select: { status: true } },
      } },
    },
    orderBy: [{ deliveredAt: 'desc' }, { id: 'desc' }],
  });

  return orders.map(({ id, deliveredAt, attribution }) => ({
    orderId: id, ref: attribution.ref,
    eventName: PAID_EVENT_NAME,
    // Même identifiant en cas de double validation ou de retour au statut LIVREE.
    eventId: paidEventId(attribution.uid),
    deliveredAt, metaClick: attribution.metaClick, adId: attribution.adId,
    ...(attribution.notice && { noticeStatus: attribution.notice.status }),
  }));
}

// La période porte sur les livraisons. Une vente sans date reste encaissée,
// mais on ne lui invente pas une date pour l'ajouter au bilan de la semaine.
export function summarizeCfaPaidDeliveries(deliveries) {
  const dated = deliveries.filter(item => item.deliveredAt !== null);
  return {
    total: dated.length,
    withAd: dated.filter(item => item.adId).length,
    withClick: dated.filter(item => item.metaClick).length,
    undated: deliveries.length - dated.length,
    recent: dated.slice(0, 10).map(({ orderId, ref, deliveredAt, adId, noticeStatus }) => ({
      orderId, ref, deliveredAt, adId,
      ...(noticeStatus !== undefined && { noticeStatus }),
    })),
  };
}
