import type { Product } from '@/types';
import { calculatePriceByQuantity } from './priceByQuantity';
import { options, type Selection } from './productOptions';

export type DraftLine = Selection & { productId: number; quantite: number };

// Prix dégressif par fiche, même lorsque la couleur ou la taille diffère.
// La répartition des arrondis suit utils/order-articles.js sur le serveur.
export function priceArticles(products: Product[], draft: DraftLine[]) {
  const catalog = new Map(products.map(p => [p.id, p]));
  const groups = new Map<number, { total: number; units: number; allocated: number }>();
  const lines = draft.map(line => {
    const product = catalog.get(line.productId);
    const missing: string[] = [];
    const selection: Selection = {};
    for (const { list, field, label } of options) {
      const values = product?.[list];
      if (!values?.length) continue;
      const value = line[field];
      if (value && values.includes(value)) selection[field] = value;
      else missing.push(label.toLowerCase());
    }
    const validQty = Number.isInteger(line.quantite) && line.quantite > 0;
    const group = groups.get(line.productId) ?? {total: 0, units: 0, allocated: 0};
    if (validQty) group.total += line.quantite;
    groups.set(line.productId, group);
    return { product, group, validQty, missing, selection,
      article: {productId: line.productId, quantite: line.quantite, ...selection} };
  });
  let total = 0;
  let units = 0;
  let grouped = false;
  const priced = lines.map(line => {
    const { group, product, validQty, article, missing } = line;
    const price = product && validQty ? calculatePriceByQuantity(product, group.total) : 0;
    const valid = !!product && validQty && !missing.length && price > 0;
    let amount = 0;
    if (price > 0) {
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
  return { lines: priced, total, units, grouped, complete: priced.every(line => line.valid) };
}
