import { orderOptions, ProductOptionError } from './product-options.js';
import { calculatePriceByQuantity } from './price-by-quantity.util.js';

export function orderLines(order) {
  return order.articles?.length ? order.articles : [order];
}

// Une fiche peut apparaître sur plusieurs lignes (couleurs, tailles ou modèles).
// Compter une seule commande et un seul mouvement par fiche.
export function orderProducts(order) {
  if (!order.articles?.length) return [order];
  const products = new Map();
  for (const line of order.articles) {
    const item = products.get(line.productId);
    if (item) {
      item.quantite += line.quantite;
      item.montant += line.montant;
    }
    else products.set(line.productId, { ...line });
  }
  return [...products.values()];
}

function articleName(line) {
  return [line.quantite + ' × ' + line.produitNom, line.codeModele && 'Modèle ' + line.codeModele,
    line.couleur, line.taille && 'Taille ' + line.taille].filter(Boolean).join(' · ');
}

const positiveInt = value => Number.isInteger(value) && value > 0 && value <= 2147483647;

const orderFields = { id: true, nom: true, couleurs: true, codesModele: true, tailles: true,
  prixUnitaire: true, prix1: true, prix2: true, prix3: true };

export const inboxOrderFields = { ...orderFields, code: true, inboxCard: { select: {
  published: true, colors: { select: { label: true }, orderBy: { id: 'asc' } }
} } };

// Le produit d'origine reste intact. Seules les commandes liées à WhatsApp
// peuvent employer la palette de la fiche lorsque le produit n'en a pas.
export function inboxOrderProduct({inboxCard, ...product}) {
  if (!product.couleurs?.length && inboxCard?.published) {
    return { ...product, couleurs: inboxCard.colors.map(color => color.label) };
  }
  return product;
}

export async function manualArticles(db, input, { whatsapp = false } = {}) {
  if (!Array.isArray(input) || !input.length || input.length > 100) {
    throw new ProductOptionError('Indiquez de 1 à 100 articles.');
  }
  const counts = new Map();
  let quantite = 0;
  for (const [i, line] of input.entries()) {
    if (!positiveInt(line?.productId) || !positiveInt(line?.quantite)) {
      throw new ProductOptionError('Article ' + (i + 1) + ' · Vérifiez le produit et la quantité.');
    }
    quantite += line.quantite;
    if (!positiveInt(quantite)) throw new ProductOptionError('Quantité totale trop élevée.');
    counts.set(line.productId, (counts.get(line.productId) || 0) + line.quantite);
  }
  const products = await db.product.findMany({
    where: { id: { in: [...counts.keys()] }, actif: true },
    select: whatsapp ? inboxOrderFields : orderFields
  });
  const byId = new Map(products.map(product => [product.id, whatsapp ? inboxOrderProduct(product) : product]));
  const articles = input.map((line, i) => {
    const { productId, quantite } = line;
    const product = byId.get(productId);
    if (!product) throw new ProductOptionError('Article ' + (i + 1) + ' · Produit indisponible.');
    try {
      return { productId, produitNom: product.nom, quantite, ...orderOptions(product, line) };
    } catch (error) {
      if (!(error instanceof ProductOptionError)) throw error;
      throw new ProductOptionError('Article ' + (i + 1) + ' · ' + error.message);
    }
  });

  // Même tarif par quantité pour toutes les variantes de la fiche. Attribuer
  // les arrondis en FCFA par cumul pour que les lignes donnent le total exact.
  let montant = 0;
  for (const [id, qty] of counts) {
    const price = calculatePriceByQuantity(byId.get(id), qty);
    if (!Number.isFinite(price) || price <= 0) throw new ProductOptionError('Vérifiez le prix de ' + byId.get(id).nom + '.');
    montant += price;
    let units = 0;
    let allocated = 0;
    for (const line of articles) {
      if (line.productId !== id) continue;
      units += line.quantite;
      const subtotal = units === qty ? price : Math.round(price * units / qty);
      line.montant = subtotal - allocated;
      allocated = subtotal;
    }
  }
  if (articles.length === 1) return articles[0];
  return { articles, quantite, montant, produitNom: articles.map(articleName).join(' + '), productId: null };
}
