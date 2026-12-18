import { CFA_TUNNEL } from './cfa-signature.service.js';
import { listCfaPaidDeliveries, observedOrigins, summarizeCfaPaidDeliveries } from './meta-paid-delivery.service.js';

// Comptage local des commandes créées dans les sept derniers jours, toutes sources confondues.
// Le bilan des encaissements des tunnels signés est distinct des statistiques générales.
const closedWithoutDelivery = new Set(['ANNULEE', 'REFUSEE', 'ANNULEE_LIVRAISON', 'RETOURNE']);

export async function getMetaObservation(db, pixels, now = new Date()) {
  const since = new Date(now.getTime() - 7 * 86400000);
  const byProduct = new Map();
  const counts = {};
  for (const pixel of pixels) {
    if (!pixel.observe) continue;
    counts[pixel.id] = { total: 0, delivered: 0, cancelled: 0, ongoing: 0 };
    for (const id of pixel.productIds) byProduct.set(id, pixel.id);
  }
  if (byProduct.size) {
    const groups = await db.order.groupBy({
      by: ['productId', 'status'],
      where: {
        productId: { in: [...byProduct.keys()] },
        deliveryType: 'LOCAL',
        createdAt: { gte: since, lte: now },
      },
      _count: { _all: true },
    });
    for (const { productId, status, _count } of groups) {
      const totals = counts[byProduct.get(productId)];
      totals.total += _count._all;
      if (status === 'LIVREE') totals.delivered += _count._all;
      else if (closedWithoutDelivery.has(status)) totals.cancelled += _count._all;
      else totals.ongoing += _count._all;
    }
  }
  // Une source par défaut sur la commande ne renseigne ni le tunnel ni le clic.
  const origins = {};
  for (const pilot of pixels) {
    const origin = observedOrigins(pilot);
    if (!origin) continue;
    const multi = origin.tunnelUrl !== CFA_TUNNEL;
    const linked = await db.orderAttribution.findMany({
      where: {
        ...origin,
        order: { is: {
          productId: { in: pilot.productIds }, deliveryType: 'LOCAL', createdAt: { gte: since, lte: now },
        } },
      },
      select: {
        ref: true, source: true, medium: true, metaClick: true, campaignId: true, adsetId: true, adId: true,
        ...(multi && { originProductCode: true }),
        order: { select: { id: true, status: true, ...(multi && { product: { select: { code: true } } }) } },
      },
      orderBy: [{ createdAt: 'desc' }, { orderId: 'desc' }],
    });
    const rows = linked.filter(row => !row.originProductCode || row.originProductCode === row.order.product?.code.toUpperCase());
    origins[pilot.id] = {
      paid: summarizeCfaPaidDeliveries(await listCfaPaidDeliveries(db, pilot, { since, until: now })),
      linked: rows.length,
      clicks: rows.filter(row => row.metaClick).length,
      withAd: rows.filter(row => row.adId).length,
      unknown: rows.filter(row => !row.source && !row.metaClick && !row.adId && !row.adsetId && !row.campaignId).length,
      recent: rows.slice(0, 10).map(({ originProductCode, order: { id, status }, ...rest }) => ({
        ...rest, order: { id, status }
      })),
    };
  }
  return { since, until: now, counts, origins };
}
