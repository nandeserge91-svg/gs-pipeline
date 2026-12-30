import type { Order, Product } from '@/types';
import { calculatePriceByQuantity, REMISE_RETARGETING } from './priceByQuantity';
import { options, type Selection } from './productOptions';

export type DraftLine = Selection & { productId: number; quantite: number };

function previousPrices(order: Order) {
  const prices = new Map<number, { quantite: number; montant: number }>();
  for (const line of order.articles?.length ? order.articles : [order]) {
    if (!line.productId) return undefined;
    const entry = prices.get(line.productId) ?? { quantite: 0, montant: 0 };
    entry.quantite += line.quantite;
    entry.montant += line.montant;
    prices.set(line.productId, entry);
  }
  return prices;
}

// Prix dégressif par fiche, même lorsque la couleur ou la taille diffère.
// La répartition des arrondis suit utils/order-articles.js sur le serveur.
export function priceArticles(products: Product[], draft: DraftLine[], order?: Order) {
  const catalog = new Map(products.map(p => [p.id, p]));
  const previousLines = order?.articles?.length ? order.articles : order ? [order] : [];
  const groups = new Map<number, { total: number; units: number; allocated: number }>();
  const lines = draft.map(line => {
    const product = catalog.get(line.productId);
    const missing: string[] = [];
    const selection: Selection = {};
    for (const { list, field, label } of options) {
      const values = product?.[list];
      const value = line[field];
      // Conserver une option historique retirée du catalogue, sur sa fiche d’origine uniquement.
      if (value && (values?.includes(value) ||
        previousLines.some(old => old.productId === line.productId && old[field] === value))) {
        selection[field] = value;
      } else if (values?.length) missing.push(label.toLowerCase());
    }
    const validQty = Number.isInteger(line.quantite) && line.quantite > 0;
    const group = groups.get(line.productId) ?? {total: 0, units: 0, allocated: 0};
    if (validQty) group.total += line.quantite;
    groups.set(line.productId, group);
    return { product, group, validQty, missing, selection,
      article: {productId: line.productId, quantite: line.quantite, ...selection} };
  });
  // Répartir les variantes autrement ne doit pas remplacer le tarif du tunnel.
  // Si une fiche ou sa quantité change, recalculer l'ensemble de la commande.
  const previous = order && previousPrices(order);
  const preservedPrice = !!previous && previous.size === groups.size &&
    [...previous].every(([id, line]) => groups.get(id)?.total === line.quantite);
  let total = 0;
  let units = 0;
  let grouped = false;
  const priced = lines.map(line => {
    const { group, product, validQty, article, missing } = line;
    const price = product && validQty
      ? preservedPrice ? previous.get(article.productId)!.montant : calculatePriceByQuantity(product, group.total)
      : 0;
    // Une remise antérieure peut avoir couvert une ligne entière.
    const validPrice = price > 0 || (preservedPrice && !!product && validQty && price === 0);
    const valid = !!product && validQty && !missing.length && validPrice;
    let amount = 0;
    if (validPrice) {
      if (group.units) grouped = true;
      group.units += article.quantite;
      const subtotal = group.units === group.total ? price : Math.round(price * group.units / group.total);
      amount = subtotal - group.allocated;
      group.allocated = subtotal;
      total += amount;
      units += article.quantite;
    }
    return { ...line, amount, valid };
  });
  let discount = 0;
  if (order && !preservedPrice && String(order.sourceCampagne || '').toLowerCase().includes('retarget')) {
    discount = Math.min(total, REMISE_RETARGETING);
    let remaining = discount;
    for (const line of priced) {
      if (!remaining) break;
      const deduction = Math.min(line.amount, remaining);
      line.amount -= deduction;
      remaining -= deduction;
    }
    total -= discount;
  }
  const complete = priced.every(line => line.valid) && (!order || (
    Number.isFinite(total) && total > 0 && (!preservedPrice || Math.abs(total - order.montant) <= 0.000001)
  ));
  return { lines: priced, total, units, grouped, complete, preservedPrice, discount };
}
