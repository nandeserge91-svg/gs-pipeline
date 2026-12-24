import { orderLines } from '../utils/order-articles.js';

const names = new Intl.Collator('fr', { numeric: true, sensitivity: 'base' });
const label = value => value?.normalize('NFC').trim().replace(/\s+/gu, ' ') || '';
const key = value => label(value).toLocaleLowerCase('fr');
const compare = (a, b) => b.units - a.units || names.compare(a.name, b.name);

// La liste est déjà filtrée par la page. Aucun autre mouvement ni niveau de stock
// n'entre dans les quantités à préparer.
export function validatedOrdersPayload(orders, role) {
  if (role !== 'ADMIN') return { orders };

  const products = new Map();
  let units = 0;
  for (const order of orders) {
    const seen = new Set();
    for (const line of orderLines(order)) {
      const name = label(line.produitNom) || 'Produit non renseigné';
      const id = line.productId ?? key(name);
      if (!products.has(id)) {
        products.set(id, { name, productId: line.productId ?? null, orders: 0, units: 0, choices: new Map() });
      }
      const product = products.get(id);
      const model = label(line.codeModele);
      const color = label(line.couleur);
      const size = label(line.taille);
      const choiceKey = JSON.stringify([model, color, size].map(key));
      if (!product.choices.has(choiceKey)) {
        const detail = [model && 'Modèle ' + model, color, size && 'Taille ' + size].filter(Boolean).join(' · ');
        product.choices.set(choiceKey, { name: detail, units: 0, orders: 0 });
      }
      const choice = product.choices.get(choiceKey);
      if (!seen.has(choice)) choice.orders++;
      seen.add(choice);
      choice.units += line.quantite;
      if (!seen.has(product)) product.orders++;
      seen.add(product);
      product.units += line.quantite;
      units += line.quantite;
    }
  }

  const items = Array.from(products.values(), ({ choices, ...product }) => {
    const details = Array.from(choices.values());
    // Un article simple n'a pas besoin d'une ligne de détail identique au total.
    if (details.length === 1 && !details[0].name) details.length = 0;
    for (const detail of details) if (!detail.name) detail.name = 'Caractéristiques non précisées';
    return { ...product, details: details.sort(compare) };
  }).sort(compare);
  return { orders, preparation: { orders: orders.length, units, items } };
}
