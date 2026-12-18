// Comptage local des commandes créées dans les sept derniers jours, toutes sources confondues.
// Aucun montant ni renseignement sur les clients n'est lu. LIVREE ne prouve pas l'encaissement.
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
  return { since, until: now, counts };
}
