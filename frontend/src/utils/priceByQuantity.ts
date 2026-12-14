// Montant total selon la quantité : même règle que le serveur (utils/price-by-quantity.util.js).
// prix1 / prix2 / prix3 = total pour 1 / 2 / 3 unités ; au-delà de 3, chaque unité en plus coûte (prix3 − prix2).
// Ex. 5 000 / 9 500 / 14 000 : 4 unités = 18 500, 10 unités = 45 500.
// Sans prix2, ou si prix3 n'est pas plus cher que prix2, prix3 reste le montant pour 3 unités et plus.
// Sans prix par quantité : prixUnitaire × quantité.
export interface PrixParQuantite {
  prixUnitaire: number;
  prix1?: number | null;
  prix2?: number | null;
  prix3?: number | null;
}

export function calculatePriceByQuantity(product: PrixParQuantite, quantity: number): number {
  const qty = Math.floor(Number(quantity)) || 1;

  if (product.prix1 || product.prix2 || product.prix3) {
    if (qty === 1 && product.prix1) {
      return product.prix1;
    } else if (qty === 2 && product.prix2) {
      return product.prix2;
    } else if (qty >= 3 && product.prix3) {
      const prixUnitePlus = product.prix2 ? product.prix3 - product.prix2 : 0;
      return prixUnitePlus > 0 ? product.prix3 + (qty - 3) * prixUnitePlus : product.prix3;
    }
  }

  return product.prixUnitaire * qty;
}

// Remise Retargeting retirée une fois du total : même valeur que RETARGETING_DISCOUNT_AMOUNT (utils/campaign-source.util.js).
export const REMISE_RETARGETING = 1000;

// Montant après un changement de quantité : même règle que le serveur (montantApresChangementQuantite,
// utils/price-by-quantity.util.js). La fiche produit fait foi, remise Retargeting comprise, même pour une
// commande de tunnel arrivée avec son propre prix. Sans fiche produit (ou si elle donne 0) : au prorata.
export function montantApresChangementQuantite(
  order: { montant: number; quantite: number; sourceCampagne?: string | null },
  product: PrixParQuantite | null | undefined,
  quantite: number
): number {
  const nouvelleQuantite = Math.floor(Number(quantite)) || 1;

  if (product) {
    const base = calculatePriceByQuantity(product, nouvelleQuantite);
    const remise = String(order.sourceCampagne || '').toLowerCase().includes('retarget') ? REMISE_RETARGETING : 0;
    const montantFiche = Math.max(0, base - remise);
    if (montantFiche > 0) {
      return montantFiche;
    }
  }

  const ancienneQuantite = Math.floor(Number(order.quantite)) || 1;
  return (order.montant / ancienneQuantite) * nouvelleQuantite;
}
