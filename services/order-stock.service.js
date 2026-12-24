import { orderProducts } from '../utils/order-articles.js';

// À appeler dans la transaction de changement de statut. L'ordre des écritures
// est stable même pour deux paniers contenant les mêmes produits en ordre inverse.
export async function moveOrderStock(tx, order, effectuePar, type, motif, {
  field = 'stockActuel', minimumZero = false, linkOrder = true
} = {}) {
  const products = orderProducts(order).filter(line => line.productId).sort((a, b) => a.productId - b.productId);
  for (const { productId, quantite } of products) {
    const delta = ['RETOUR', 'CORRECTION'].includes(type) ? quantite : -quantite;
    const data = { [field]: { increment: delta } };
    if (type === 'RESERVATION_EXPRESS') data.stockExpress = { increment: quantite };
    const product = await tx.product.update({ where: { id: productId }, data,
      select: { stockActuel: true, stockExpress: true } });
    const stockAvant = product[field] - delta;
    let stockApres = product[field];
    if (minimumZero && stockApres < 0) {
      stockApres = 0;
      await tx.product.update({ where: { id: productId }, data: { [field]: stockApres } });
    }
    await tx.stockMovement.create({ data: {
      productId, type, stockAvant, stockApres, effectuePar, motif,
      quantite: type === 'RESERVATION_EXPRESS' || minimumZero ? quantite : delta,
      ...(linkOrder && { orderId: order.id })
    } });
  }
}
