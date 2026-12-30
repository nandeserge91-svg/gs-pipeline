import { orderOptions, ProductOptionError } from './product-options.js';
import { calculatePriceByQuantity } from './price-by-quantity.util.js';
import { applyRetargetingDiscount } from './campaign-source.util.js';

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

// Une option retirée du catalogue ou propre à WhatsApp peut rester sur sa
// fiche d'origine. Ne jamais étendre la palette du produit pour les autres lignes.
function choicesForLine(product, line, previousOrder) {
  if (!previousOrder) return orderOptions(product, line);
  const previous = orderLines(previousOrder).filter(item => item.productId === product.id);
  const allowed = { ...product };
  for (const [field, list] of [['codeModele', 'codesModele'], ['couleur', 'couleurs'], ['taille', 'tailles']]) {
    const value = line[field];
    if (typeof value === 'string' && value && previous.some(item => item[field] === value)) {
      allowed[list] = [value];
    }
  }
  return orderOptions(allowed, line);
}

export async function manualArticles(db, input, { whatsapp = false, previousOrder } = {}) {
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
      return { productId, produitNom: product.nom, quantite, ...choicesForLine(product, line, previousOrder) };
    } catch (error) {
      if (!(error instanceof ProductOptionError)) throw error;
      throw new ProductOptionError('Article ' + (i + 1) + ' · ' + error.message);
    }
  });

  // Une correction de modèle, couleur ou taille ne doit pas remplacer le prix
  // du tunnel. Comparer les quantités par fiche, même si les lignes ont changé.
  const previous = previousOrder && orderProducts(previousOrder);
  const keepPrice = previous && previous.length === counts.size &&
    previous.every(line => counts.get(line.productId) === line.quantite);

  // Même tarif par quantité pour toutes les variantes de la fiche. Attribuer
  // les arrondis en FCFA par cumul pour que les lignes donnent le total exact.
  let montant = 0;
  for (const [id, qty] of counts) {
    const price = keepPrice
      ? previous.find(line => line.productId === id).montant
      : calculatePriceByQuantity(byId.get(id), qty);
    // Une remise antérieure peut avoir absorbé la totalité d'une ligne.
    if (!Number.isFinite(price) || price < 0 || (!keepPrice && !price)) {
      throw new ProductOptionError('Vérifiez le prix de ' + byId.get(id).nom + '.');
    }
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
  if (keepPrice) {
    if (Math.abs(montant - previousOrder.montant) > 0.000001) {
      throw new ProductOptionError('Les montants des articles ne correspondent pas au total de la commande.');
    }
    montant = previousOrder.montant;
  } else if (previousOrder) {
    const discounted = applyRetargetingDiscount(montant, previousOrder.sourceCampagne);
    let remaining = montant - discounted;
    for (const line of articles) {
      if (!remaining) break;
      const deduction = Math.min(line.montant, remaining);
      line.montant -= deduction;
      remaining -= deduction;
    }
    montant = discounted;
  }
  if (!Number.isFinite(montant) || montant <= 0) throw new ProductOptionError('Le total de la commande doit être positif.');
  if (articles.length === 1) return articles[0];
  return { articles, quantite, montant, produitNom: articles.map(articleName).join(' + '), productId: null };
}
