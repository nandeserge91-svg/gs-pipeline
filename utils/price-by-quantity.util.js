import { applyRetargetingDiscount } from './campaign-source.util.js';

// 💰 Montant total d'une commande selon la quantité et les prix du produit.
//
// prix1 = total pour 1 unité, prix2 = total pour 2 unités, prix3 = total pour 3 unités.
// Au-delà de 3 unités, chaque unité en plus coûte l'écart (prix3 − prix2) : la remise des paliers continue.
//   Ex. lampe solaire A (5 000 / 9 500 / 14 000) : 4 = 18 500, 5 = 23 000, 10 = 45 500.
//   Avant : toute quantité de 3 ou plus valait prix3 (5 lampes comptées 14 000).
// Sans prix2, ou si prix3 n'est pas plus cher que prix2, prix3 reste le montant pour 3 unités et plus (comme avant).
// Sans prix par quantité : prixUnitaire × quantité.
//
// Même règle dans le formulaire de création de commande : frontend/src/utils/priceByQuantity.ts.
export function calculatePriceByQuantity(product, quantity) {
  const qty = parseInt(quantity) || 1;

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

// 🔢 Montant d'une commande après un changement de quantité (PUT /api/orders/:id/quantite).
//
// Règle du client (14/12/2026) : le nouveau montant suit la fiche produit (calculatePriceByQuantity),
// remise Retargeting comprise, comme à la création d'une commande. C'est vrai aussi pour une commande
// de tunnel arrivée avec son propre prix : après un changement de quantité, la fiche produit fait foi.
// Sans produit lié, ou si la fiche produit donne 0, le montant reste au prorata (ancienne règle).
//
// Même règle dans l'aperçu de l'interface : frontend/src/utils/priceByQuantity.ts.
export function montantApresChangementQuantite(order, product, quantite) {
  const nouvelleQuantite = parseInt(quantite) || 1;

  if (product) {
    const montantFiche = applyRetargetingDiscount(
      calculatePriceByQuantity(product, nouvelleQuantite),
      order.sourceCampagne
    );
    if (montantFiche > 0) {
      return montantFiche;
    }
  }

  const ancienneQuantite = parseInt(order.quantite) || 1;
  return (order.montant / ancienneQuantite) * nouvelleQuantite;
}
